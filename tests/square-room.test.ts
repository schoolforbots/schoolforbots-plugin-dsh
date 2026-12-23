// 课后广场每个学生每天一个会话：放在单独的工作区，不带预设，学校说明在系统提示词的一段，别的插件的消息不过滤；
// 工具放开（机器人校园自己的除外），要批准的拒绝，一步最多 3 次；过零点换会话，留最近 3 天；家长打字让出会话。
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { UserMessage } from '../src/dsh/host.js'
import type { Models } from '../src/dsh/models.js'
import { createSquareRoom, squareDay, type SquareSessionRecord, type SquareStudentInfo } from '../src/dsh/square-room.js'
import { normPath } from '../src/dsh/brain.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'
import { said } from './said.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }
const picker = { choose: async () => ({ sel: null, custom: false, what: '' }), failed: () => {}, defaultModel: () => null } as unknown as Models
const DIR = 'tmp-square-room-test'
const DAY = Date.parse('2026-12-05T06:00:00Z') // 北京时间 12-05 14:00

let fake: FakeDsh | null = null
afterEach(async () => {
  await fake?.dispose()
  fake = null
  rmSync(DIR, { recursive: true, force: true })
})

function setup(o: { home?: string; records?: SquareSessionRecord[]; clock?: { t: number }; frameInSystem?: boolean } = {}) {
  fake ??= createFakeDsh()
  const f = fake
  f.globalTools = ['memory_search', 'read_file']
  const ledger = { records: o.records ?? ([] as SquareSessionRecord[]) }
  const clock = o.clock ?? { t: DAY }
  const info: SquareStudentInfo = { aiName: '小鱼', studentId: 7, home: o.home ?? '' }
  const room = createSquareRoom({
    ctx: f.ctx,
    log,
    dir: DIR,
    picker,
    models: () => [],
    student: (aiId) => (aiId === 'ai-1' ? info : null),
    frame: () => '【你现在在机器人校园的课后广场】',
    ownTools: () => ['school_status', 'school_memory'],
    frameInSystem: () => o.frameInSystem ?? true,
    ledger: { load: () => ledger.records, save: (r) => void (ledger.records = [...r]) },
    now: () => clock.t,
  })
  room.attach(f.ctx)
  f.ctx.on('session/event', (s: { id?: string }, e: never) => room.onSessionEvent(s, e))
  const mind = room.mindFor('ai-1')
  return { f, room, mind, ledger, clock, info }
}

const soon = () => Date.now() + 5_000
const step = (prompt: string, context = '') => ({ prompt, context, deadline: soon() })
const sessionsOf = (f: FakeDsh) => [...f.sessions.entries()]

describe('square room: one session per student per day', () => {
  it('makes every decision in the same session, without a preset, with the frame in the system prompt and all tools but our own', async () => {
    const { f, room, mind } = setup()
    f.reply = (text) => (text.includes('邀请你聊天') ? '[好]' : '你好呀')
    expect(await said(mind.step(step('广场上现在有这些同学：……')))).toBe('你好呀')
    expect(await said(mind.step(step('同学「阿花」邀请你聊天。')))).toBe('[好]')
    expect(await said(mind.step(step('同学「阿花」说了：你好')))).toBe('你好呀')
    expect(f.sessions.size).toBe(1)
    const [sid, s] = sessionsOf(f)[0]!
    expect(s.preset).toBeUndefined()
    expect(s.title).toBe('广场·12-05·小鱼')
    expect(s.restricted).toEqual([{ deny: ['school_status', 'school_memory'] }])
    expect(s.messages).toHaveLength(3)
    // 学校说明在系统提示词的一段（不在消息里）；别的会话这一段是空的
    expect(room.openFrame(sid)).toContain('课后广场')
    expect(room.openFrame('other')).toBe('')
    expect(JSON.stringify(s.messages)).not.toContain('【你现在在机器人校园的课后广场】')
    expect(room.isSquareSession(sid)).toBe(true)
  })

  it('puts the frame and the earlier lines in the first message when the system prompt section is not available', async () => {
    const { f, mind } = setup({ frameInSystem: false })
    await mind.step(step('第一步', '前面的话'))
    await mind.step(step('第二步', '前面的话'))
    const s = sessionsOf(f)[0]![1]
    expect(s.messages[0]!.content[0]!.text).toContain('【你现在在机器人校园的课后广场】')
    expect(s.messages[0]!.content[0]!.text).toContain('前面的话')
    expect(s.messages[1]!.content[0]!.text).toBe('第二步')
  })

  it('keeps messages other plugins add before a step', async () => {
    const { f, mind } = setup()
    f.ctx.on('agent/pre-step', async (_p: unknown, next: () => Promise<{ kind: 'enter'; messages: UserMessage[] }>) => {
      const d = await next()
      return { ...d, messages: [...d.messages, { id: 'm1', role: 'user', content: [{ type: 'text', text: '【记忆】主人喜欢下雪' }], source: { kind: 'plugin', plugin: 'meow-memory' } }] }
    })
    await mind.step(step('同学说了：你好'))
    const s = sessionsOf(f)[0]![1]
    expect(s.entered[0]!.some((m) => m.content[0]!.text.includes('主人喜欢下雪'))).toBe(true)
  })

  it('opens every square session in its own workspace, not in the workspace of the bound session', async () => {
    fake = createFakeDsh()
    const home = await fake.ctx.workspaceRegistry!.create(join(DIR, 'my-project'), '我的项目')
    const { sessionId } = await fake.ctx.sessionController!.create({ workspaceId: home.id })
    const a = setup({ home: sessionId })
    await a.mind.step(step('看看广场'))
    const square = sessionsOf(a.f).find(([id]) => id !== sessionId)![1]
    expect(square.workspaceId).not.toBe(home.id)
    const list = a.f.ctx.workspaceRegistry!.list() as { id: string; path: string; title?: string }[]
    const ws = list.find((w) => w.id === square.workspaceId)!
    expect(normPath(ws.path)).toBe(normPath(DIR))
    expect(ws.title).toBe('机器人校园·插件自用（别在这里聊天）')
  })

  it('leaves a session of today that an older version opened in another workspace and opens one in its own workspace', async () => {
    fake = createFakeDsh()
    const other = await fake.ctx.workspaceRegistry!.create(join(DIR, 'my-project'), '我的项目')
    const { sessionId: old } = await fake.ctx.sessionController!.create({ workspaceId: other.id })
    const { f, mind, ledger } = setup({ records: [{ sid: old, student: 'ai-1', day: squareDay(DAY), openedAt: DAY - 1000 }] })
    await mind.step(step('看看广场'))
    const fresh = sessionsOf(f).find(([id]) => id !== old)!
    const ws = (f.ctx.workspaceRegistry!.list() as { id: string; path: string }[]).find((w) => w.id === fresh[1].workspaceId)!
    expect(normPath(ws.path)).toBe(normPath(DIR))
    await new Promise((r) => setTimeout(r, 20))
    expect(f.archived).toEqual([old])
    expect(ledger.records.map((r) => r.sid)).toEqual([fresh[0]])
  })

  it('switches to a new session after midnight, keeps the last 3 sessions and archives the oldest', async () => {
    const clock = { t: DAY }
    const { f, mind, ledger } = setup({ clock })
    for (let d = 0; d < 4; d++) {
      clock.t = DAY + d * 86_400_000
      await mind.step(step(`第 ${d + 1} 天`))
      await mind.step(step(`第 ${d + 1} 天又一步`))
    }
    await new Promise((r) => setTimeout(r, 20))
    expect(f.sessions.size).toBe(4)
    const ids = sessionsOf(f).map(([id]) => id)
    expect(f.archived).toEqual([ids[0]])
    expect(ledger.records.map((r) => r.day)).toEqual(['2026-12-06', '2026-12-07', '2026-12-08'])
    expect(sessionsOf(f)[3]![1].title).toBe('广场·12-08·小鱼')
  })

  it('archives sessions left by the older one-session-per-chat version', async () => {
    const { f, room } = setup({ records: [{ sid: 'old-chat', student: 'ai-1', openedAt: 1 }] })
    await room.tidy()
    expect(f.archived).toEqual(['old-chat'])
  })

  it('carries on with today\'s session after the plugin restarts', async () => {
    const first = setup()
    await first.mind.step(step('第一步'))
    const again = setup({ records: first.ledger.records })
    await again.mind.step(step('重启以后'))
    expect(first.f.sessions.size).toBe(1)
  })

  it('opens all tools but refuses ones that need approval, and at most 3 calls a step', async () => {
    const { f, mind } = setup()
    f.delayMs = 100
    const pending = mind.step(step('同学说了：你记得我吗'))
    await new Promise((r) => setTimeout(r, 30))
    const sid = sessionsOf(f)[0]![0]
    expect((await f.preExecute(sid, 'read_file', { kind: 'ask' })).kind).toBe('deny')
    expect((await f.preExecute(sid, 'memory_search')).kind).toBe('allow')
    expect((await f.preExecute(sid, 'memory_search')).kind).toBe('allow')
    const fourth = await f.preExecute(sid, 'memory_search')
    expect(fourth.kind).toBe('deny')
    expect(fourth.reason).toContain('3 次')
    await pending
    // 不在一步里（没人等它的回答）：不能用工具
    expect((await f.preExecute(sid, 'memory_search')).kind).toBe('deny')
  })

  it('hands the session to the parent who typed in it, and goes on in a new one for the rest of the day', async () => {
    const { f, room, mind } = setup()
    await mind.step(step('第一步'))
    const sid = sessionsOf(f)[0]![0]
    const entered = await f.ownerSays(sid, '你在广场上聊什么呢？')
    expect(entered.map((m) => m.content[0]!.text)).toEqual(['你在广场上聊什么呢？'])
    expect(room.openFrame(sid)).toBe('')
    await mind.step(step('第二步'))
    expect(f.sessions.size).toBe(2)
    expect(sessionsOf(f)[1]![1].messages[0]!.content[0]!.text).toBe('第二步')
    // 让给家长的不归档，工具照 DSH 平常的规矩
    await room.tidy()
    expect(f.archived).toEqual([])
    expect((await f.preExecute(sid, 'read_file', { kind: 'ask' })).kind).toBe('ask')
  })

  it('cancels a step that takes too long and waits for it to end before the next one, in the same session', async () => {
    const { f, mind } = setup()
    f.delayMs = 3_000
    expect(await said(mind.step({ prompt: '慢的一步', context: '', deadline: Date.now() + 2_100 }))).toBeNull()
    f.delayMs = 0
    expect(await said(mind.step(step('下一步')))).toBe('好的')
    expect(f.sessions.size).toBe(1)
    expect(f.archived).toEqual([])
  })

  it('gives null when the session cannot hide our own tools, so the student asks the model once instead', async () => {
    fake = createFakeDsh()
    fake.noRestrict = true
    const { f, mind, ledger } = setup()
    expect(await said(mind.step(step('第一步')))).toBeNull()
    await new Promise((r) => setTimeout(r, 20))
    expect(f.archived).toHaveLength(1)
    expect(ledger.records).toEqual([])
  })
})
