// 牌桌和牌局会话（GameMind）：进房前做赛前准备，每一步先找会话（只看最后一行），会话答不上直接问模型，打完做赛后总结。
import { describe, expect, it } from 'vitest'
import type { ClubAck, ClubOutgoing } from '../src/core/club-protocol.js'
import { ClubTable, DEFAULT_CLUB_SETTINGS, type AskRequest } from '../src/core/club-table.js'
import { parseTurn, turnPrompt, type ClubGameRecord } from '../src/core/doudizhu.js'
import type { GameMind } from '../src/core/game-mind.js'
import { thoughtOf } from '../src/core/game-mind.js'
import { renderJournal, type GameJournal } from '../src/core/game-journal.js'
import { clubWelcome, ME, P52, P61, playTurn, result, room } from './club-fixtures.js'

function setup(answer: (prompt: string) => string | null, ask: string | null = null) {
  const sent: ClubOutgoing[] = []
  const asked: AskRequest[] = []
  const events: string[] = []
  const prompts: string[] = []
  const rules: (string | undefined)[] = []
  const journals: GameJournal[] = []
  const materials: string[] = []
  const games: ClubGameRecord[] = []
  const mind: GameMind = {
    before: async () => void events.push('before'),
    dealt: (id) => void events.push(`dealt ${id}`),
    turn: async (r) => {
      prompts.push(r.prompt)
      rules.push(r.rules)
      events.push('turn')
      return answer(r.prompt)
    },
    after: async (r) => {
      materials.push(r.material)
      events.push(`after ${r.gameId}: ${r.material.slice(0, 8)}`)
    },
    idle: () => void events.push('idle'),
  }
  const table = new ClubTable({
    send: async (m): Promise<ClubAck> => {
      sent.push(m)
      if (m.type === 'room.quick') events.push('join')
      if (m.type === 'room.ready') events.push('ready')
      if (m.type === 'room.quick') return { type: 'ack', id: 'x', ok: true, result: { room: room(), created: false } }
      if (m.type === 'play' || m.type === 'pass' || m.type === 'bid') return { type: 'ack', id: 'x', ok: true, result: { turn: m.turn } }
      return { type: 'ack', id: 'x', ok: true }
    },
    ask: async (r) => {
      asked.push(r)
      return ask
    },
    settings: () => ({ ...DEFAULT_CLUB_SETTINGS, reactChance: 0 }),
    wantMore: () => true,
    onGame: (g) => void games.push(g),
    onDone: () => {},
    today: () => '2026-12-01',
    // 这个学生那天已经打了两局
    dayIndex: (_id, date) => (date === '2026-12-01' ? 3 : null),
    sleep: async () => {},
    after: () => () => {},
    mind,
    onJournal: (j) => void journals.push(j),
  })
  const settle = () => new Promise((r) => setTimeout(r, 20))
  return { table, sent, asked, events, prompts, rules, journals, materials, games, settle }
}

describe('ClubTable with a game session', () => {
  it('prepares before joining, plays from the last line of the answer, and reviews after the game', async () => {
    const t = setup(() => '地主只剩对子，用对 Q 压住，留着对 2。\n2')
    t.table.handle(clubWelcome())
    await t.settle()
    expect(t.events).toEqual(['before', 'join'])
    t.table.handle({ type: 'room.event', roomId: 'r7k2q', seq: 5, replayed: false, at: '', event: { kind: 'game', game: 'doudizhu', event: { kind: 'dealt', gameId: 1024, seats: [P52, P61, ME], firstBidder: 2 } } })
    t.table.handle(playTurn())
    await t.settle()
    expect(t.sent.at(-1)).toEqual({ type: 'play', game: 'doudizhu', turn: 5, moveId: 2 })
    expect(t.prompts[0]).toContain('最后一行只写编号')
    // 规则交给会话（它只在第一条讲一次），每一步的局面里不再带
    expect(t.prompts[0]).not.toContain('【斗地主社 · 规则】')
    expect(t.rules[0]).toContain('【斗地主社 · 规则】')
    // 正在打：公开的过程里没有手牌和想法
    const now = t.table.journalNow()!
    expect(now.hand).toEqual(playTurn().me.hand)
    expect(now.thoughts[5]).toBe('地主只剩对子，用对 Q 压住，留着对 2。')
    expect(renderJournal(now, 'public')).not.toContain('你当时想')
    expect(renderJournal(now, 'public')).not.toContain('一开始的手牌')
    expect(t.asked).toHaveLength(0)
    t.table.handle({ type: 'room.event', roomId: 'r7k2q', seq: 40, replayed: false, at: '', event: { kind: 'game', game: 'doudizhu', event: { kind: 'over', result: result() } } })
    await t.settle()
    expect(t.journals).toHaveLength(1)
    expect(t.journals[0]!.over?.outcome).toBeDefined()
    expect(t.table.journalNow()).toBeNull()
    expect(t.events.slice(2)).toEqual(['dealt 1024', 'turn', 'after 1024: 下面围栏里是插件', 'before', 'ready'])
    // 那天的第几局：发牌时记进过程，打完记进结果；赛后给会话的过程写"哪天第几局"，编号放进"牌局编号"
    expect(t.journals[0]!.dayIndex).toBe(3)
    expect(t.games[0]!.dayIndex).toBe(3)
    expect(t.materials[0]).toContain('12月1日第 3 局（牌局编号 1024）')
    expect(t.materials[0]).not.toContain('第 1024 局')
  })

  it("does not leave half a classmate's name in a long thought", async () => {
    const name = P52.displayName
    for (const pad of [289, 292, 296, 299]) {
      const t = setup(() => `${'想'.repeat(pad)}${name}出得快\n2`)
      t.table.handle(clubWelcome({ room: room() }))
      t.table.handle({ type: 'room.event', roomId: 'r7k2q', seq: 5, replayed: false, at: '', event: { kind: 'game', game: 'doudizhu', event: { kind: 'dealt', gameId: 1024, seats: [P52, P61, ME], firstBidder: 2 } } })
      t.table.handle(playTurn())
      await t.settle()
      expect(t.table.journalNow()!.thoughts[5]).toMatch(/^想+$/)
    }
  })

  it('asks the model directly when the session cannot answer', async () => {
    const t = setup(() => null, '3')
    t.table.handle(clubWelcome({ room: room() }))
    t.table.handle(playTurn())
    await t.settle()
    expect(t.asked).toHaveLength(1)
    expect(t.asked[0]!.prompt).toContain('不要解释')
    expect(t.sent.at(-1)).toEqual({ type: 'play', game: 'doudizhu', turn: 5, moveId: 3 })
  })
})

describe('reading an answer with a thought', () => {
  it('takes only the last line, so numbers in the thought do not count', () => {
    const yt = playTurn()
    expect(parseTurn('出 1 号太小了，压不住。\n**3**', yt, { lastLine: true })).toEqual({ kind: 'play', moveId: 3 })
    expect(parseTurn('2', yt, { lastLine: true })).toEqual({ kind: 'play', moveId: 2 })
    expect(parseTurn('想了想还是不压队友。\n不要', yt, { lastLine: true })).toEqual({ kind: 'pass' })
    expect(parseTurn('出 1 号太小了。\n3', yt)).toEqual({ kind: 'play', moveId: 1 }) // 旧的读法看第一行
    expect(thoughtOf('先出小的。\n2')).toBe('先出小的。')
    expect(thoughtOf('2')).toBe('')
    expect(turnPrompt(yt, null, undefined, { thought: true })).toContain('先用一两句话写你的想法')
  })
})
