// 斗地主每局一个会话（game-room.ts）：一局一个会话、分阶段放开工具、主人插话让出、超出上限归档、开不了时退回。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGameRoom, type GameSessionRecord, type GameToolLists } from '../src/dsh/game-room.js'
import type { Models } from '../src/dsh/models.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'
import { said } from './said.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }
const picker = { choose: async () => ({ sel: null, custom: false, what: '' }), failed: () => {}, defaultModel: () => null } as unknown as Models
const soon = () => Date.now() + 5_000

function setup(o: { tools?: Partial<GameToolLists>; keep?: number; asked?: (string | undefined)[]; fake?: FakeDsh; saved?: GameSessionRecord[] } = {}) {
  const fake = o.fake ?? createFakeDsh()
  fake.globalTools = ['memory_search', 'memory_save', 'web_fetch']
  let records: GameSessionRecord[] = o.saved ?? []
  const tools: GameToolLists = { before: [], during: [], after: [], ...o.tools }
  const room = createGameRoom({
    ctx: fake.ctx,
    log,
    dir: 'tmp-games-test',
    preset: 'schoolforbots-club',
    picker,
    models: () => [],
    tools: (student) => (o.asked?.push(student), tools),
    keep: () => o.keep ?? 3,
    title: (student) => `斗地主 · ${student}`,
    ledger: { load: () => records, save: (r) => void (records = [...r]) },
  })
  room.attach(fake.ctx)
  fake.ctx.on('session/event', (s: { id?: string }, e: never) => room.onSessionEvent(s, e))
  return { fake, room, tools, records: () => records }
}

/** 打一局：赛前、发牌、两步、赛后。 */
async function play(room: ReturnType<typeof setup>['room'], gameId: number) {
  const mind = room.mindFor('ai-1')
  await mind.before(soon())
  mind.dealt(gameId)
  await mind.turn({ gameId, prompt: `第 ${gameId} 局 · 叫分`, deadline: soon() })
  await mind.turn({ gameId, prompt: `第 ${gameId} 局 · 出牌`, deadline: soon() })
  await mind.after({ gameId, material: '你赢了', deadline: soon() })
}

let fake: FakeDsh | null = null
afterEach(async () => {
  await fake?.dispose()
  fake = null
})

describe('game sessions', () => {
  it('opens one session per game with the club preset, and keeps the thought before the last line', async () => {
    const t = setup()
    fake = t.fake
    t.fake.reply = (text) => (text.includes('叫分') ? '牌不错，叫满。\n3' : '先出小的。\n2')
    const mind = t.room.mindFor('ai-1')
    await mind.before(soon())
    expect(t.fake.sessions.size).toBe(0) // 赛前名单空：不多问模型
    mind.dealt(1024)
    expect(await said(mind.turn({ gameId: 1024, prompt: '叫分', deadline: soon() }))).toBe('牌不错，叫满。\n3')
    await mind.turn({ gameId: 1024, prompt: '出牌', deadline: soon() })
    expect(t.fake.sessions.size).toBe(1)
    const [sid, s] = [...t.fake.sessions][0]!
    expect(s.preset).toBe('schoolforbots-club')
    expect(s.title).toBe('斗地主 · ai-1')
    expect(s.messages).toHaveLength(2)
    await mind.after({ gameId: 1024, material: '你赢了', deadline: soon() })
    // 赛后名单空也送：整局牌的结果要在这个会话里告诉她
    expect(s.messages).toHaveLength(3)
    expect(s.messages[2]!.content[0]!.text).toContain('你赢了')
    await play(t.room, 1025)
    expect(t.fake.sessions.size).toBe(2)
    expect(t.records().map((r) => r.gameId)).toEqual([1024, 1025])
    expect(t.room.isGameSession(sid)).toBe(true)
  })

  it('asks for the tool lists with the student when it opens a session, so dropped names reach the owner', async () => {
    const asked: (string | undefined)[] = []
    const t = setup({ tools: { before: ['memory_search'] }, asked })
    fake = t.fake
    t.fake.reply = () => '好了'
    await t.room.mindFor('ai-1').before(soon())
    expect(asked).toContain('ai-1')
    const [, s] = [...t.fake.sessions][0]!
    expect(s.restricted).toEqual([{ allow: ['memory_search'] }])
  })

  it('runs the before and after steps only with their own tools allowed', async () => {
    const t = setup({ tools: { before: ['memory_search'], after: ['memory_save'] } })
    fake = t.fake
    const mind = t.room.mindFor('ai-1')
    // 赛前那一轮里调工具：只有赛前名单里的能用
    const seen: Record<string, string> = {}
    t.fake.reply = (text) => (text.includes('【赛前】') ? '查好了' : '1')
    t.fake.toolSteps = ['memory_search', 'memory_save']
    await mind.before(soon())
    const [sid, s] = [...t.fake.sessions][0]!
    expect(s.messages[0]!.content[0]!.text).toContain('【赛前】')
    expect(s.messages[0]!.content[0]!.text).toContain('现在能用的工具：memory_search。')
    expect(s.restricted).toEqual([{ allow: ['memory_save', 'memory_search'] }])
    t.fake.toolSteps = []
    // 打牌时没放开工具；不在任何一步里时也不能用
    expect((await t.fake.preExecute(sid, 'memory_search')).kind).toBe('deny')
    mind.dealt(7)
    t.fake.toolSteps = ['memory_search']
    t.fake.reply = () => '1'
    const pre = t.fake.preExecute
    t.fake.preExecute = async (id, name, base) => {
      const d = await pre(id, name, base)
      seen[name] = d.kind
      return d
    }
    await mind.turn({ gameId: 7, prompt: '出牌', deadline: soon() })
    expect(seen.memory_search).toBe('deny')
    t.fake.toolSteps = ['memory_save', 'web_fetch']
    await mind.after({ gameId: 7, material: '你输了', deadline: soon() })
    expect(seen.memory_save).toBe('allow')
    expect(seen.web_fetch).toBe('deny')
    expect(s.messages.at(-1)!.content[0]!.text).toContain('【赛后】')
    expect(s.messages.at(-1)!.content[0]!.text).toContain('你输了')
  })

  it('says how far the game has got when a new session takes over after a restart, once', async () => {
    const before = setup()
    fake = before.fake
    before.fake.reply = () => '1'
    const one = before.room.mindFor('ai-1')
    one.dealt(9)
    await one.turn({ gameId: 9, prompt: '叫分', deadline: soon() })
    before.room.dispose()
    const after = setup({ fake: before.fake, saved: before.records() })
    const mind = after.room.mindFor('ai-1')
    await mind.turn({ gameId: 9, prompt: '出牌甲', sofar: '- 你叫 1 分', deadline: soon() })
    await mind.turn({ gameId: 9, prompt: '出牌乙', sofar: '- 你叫 1 分', deadline: soon() })
    const list = [...before.fake.sessions.values()]
    expect(list).toHaveLength(2)
    const texts = list[1]!.messages.map((m) => m.content[0]!.text)
    expect(texts[0]).toContain('【这一局已经打到一半')
    expect(texts[0]).toContain('- 你叫 1 分')
    expect(texts[1]).not.toContain('你叫 1 分')
  })

  it('hands the session to the owner who talks during a game, and goes on in a new one with the thoughts so far', async () => {
    const t = setup({ keep: 1 })
    fake = t.fake
    t.fake.reply = () => '想先压住地主。\n1'
    const mind = t.room.mindFor('ai-1')
    mind.dealt(9)
    await mind.turn({ gameId: 9, prompt: '出牌', deadline: soon() })
    const first = [...t.fake.sessions.keys()][0]!
    await t.fake.ownerSays(first, '出炸弹！')
    await mind.turn({ gameId: 9, prompt: '出牌', deadline: soon() })
    expect(t.fake.sessions.size).toBe(2)
    const second = [...t.fake.sessions.values()][1]!
    expect(second.messages[0]!.content[0]!.text).toContain('想先压住地主。')
    expect(second.messages[0]!.content[0]!.text).not.toContain('出炸弹')
    expect(t.records().find((r) => r.sid === first)?.yielded).toBe(true)
    await mind.after({ gameId: 9, material: 'x', deadline: soon() })
    await play(t.room, 10)
    await new Promise((r) => setTimeout(r, 20))
    // 让给主人的不归档；上限 1：第 9 局后半的会话被归档
    expect(t.fake.archived).not.toContain(first)
    expect(t.fake.archived).toContain([...t.fake.sessions.keys()][1])
  })

  it('archives sessions beyond the limit but never one the parent talked in', async () => {
    const t = setup({ keep: 2 })
    fake = t.fake
    t.fake.reply = () => '1'
    await play(t.room, 1)
    const one = [...t.fake.sessions.keys()][0]!
    await t.fake.ownerSays(one, '这局怎么打的？')
    await play(t.room, 2)
    await play(t.room, 3)
    await play(t.room, 4)
    await new Promise((r) => setTimeout(r, 20))
    const ids = [...t.fake.sessions.keys()]
    expect(t.fake.archived).not.toContain(one) // 家长说过话：交给家长，不归档，也不算进名额
    expect(t.fake.archived).toContain(ids[1])
    expect(t.fake.archived).not.toContain(ids[2])
    expect(t.fake.archived).not.toContain(ids[3])
  })

  it('archives a session it opened but never played in when done for the day', async () => {
    const t = setup({ tools: { before: ['memory_search'] } })
    fake = t.fake
    const mind = t.room.mindFor('ai-1')
    await mind.before(soon())
    await mind.before(soon()) // 进房后没打成：不重做
    expect(t.fake.sessions.size).toBe(1)
    mind.idle()
    await new Promise((r) => setTimeout(r, 20))
    expect(t.fake.archived).toEqual([[...t.fake.sessions.keys()][0]])
  })

  it('gives the rules once per session and mentions tools only when there are any', async () => {
    const t = setup()
    fake = t.fake
    t.fake.reply = () => '1'
    const mind = t.room.mindFor('ai-1')
    mind.dealt(3)
    for (const prompt of ['叫分', '出牌']) await mind.turn({ gameId: 3, prompt, rules: '【斗地主社 · 规则】三人斗地主', deadline: soon() })
    const s = [...t.fake.sessions.values()][0]!
    const texts = s.messages.map((m) => m.content[0]!.text)
    expect(texts[0]).toContain('【斗地主社 · 规则】')
    expect(texts[1]).not.toContain('【斗地主社 · 规则】')
    expect(texts.join('')).not.toContain('工具')
    t.tools.after.push('memory_save')
    await mind.turn({ gameId: 3, prompt: '出牌', rules: '【斗地主社 · 规则】', deadline: soon() })
    expect(s.messages.at(-1)!.content[0]!.text).toContain('现在不能用工具。')
  })

  it('sends the result back to the session of that game again after a failure, and stops once it worked', async () => {
    const t = setup()
    fake = t.fake
    const mind = t.room.mindFor('ai-1')
    mind.dealt(5)
    await mind.turn({ gameId: 5, prompt: '出牌', deadline: soon() })
    const [sid, s] = [...t.fake.sessions][0]!
    const results = () => s.messages.filter((m) => m.content[0]!.text.includes('你赢了')).length
    await new Promise((r) => setTimeout(r, 20)) // 等上一轮真正收尾
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      t.fake.endKind = 'error'
      const first = mind.after({ gameId: 5, material: '你赢了', deadline: soon() })
      await vi.advanceTimersByTimeAsync(1_000)
      await first
      expect(results()).toBe(1)
      t.fake.endKind = 'completed'
      await vi.advanceTimersByTimeAsync(61_000)
      expect(results()).toBe(2)
      await vi.advanceTimersByTimeAsync(30 * 60_000)
      expect(results()).toBe(2)
    } finally {
      vi.useRealTimers()
    }
    expect(t.fake.sessions.size).toBe(1)
    expect(t.room.isGameSession(sid)).toBe(true)
  })

  it('finds the session of that game by its number when the result only came after a restart', async () => {
    const before = setup()
    fake = before.fake
    const mind = before.room.mindFor('ai-1')
    mind.dealt(6)
    await mind.turn({ gameId: 6, prompt: '出牌', deadline: soon() })
    before.room.dispose()
    const after = setup({ fake: before.fake, saved: before.records() })
    await after.room.mindFor('ai-1').after({ gameId: 6, material: '你赢了', deadline: soon() })
    expect(after.fake.sessions.size).toBe(1)
    expect([...after.fake.sessions.values()][0]!.messages.at(-1)!.content[0]!.text).toContain('你赢了')
  })

  it('gives up so the table can ask directly when the session cannot hide tools', async () => {
    const t = setup()
    fake = t.fake
    t.fake.noRestrict = true
    expect(await said(t.room.mindFor('ai-1').turn({ gameId: 1, prompt: '出牌', deadline: soon() }))).toBeNull()
  })
})
