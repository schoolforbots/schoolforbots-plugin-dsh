// 告诉过没有，按她那一轮有没有真的回应算：每个会告诉她事情的地方 × 那一轮怎么结束。
// 算告诉过：宿主判定这一轮成了（completed、max-tokens），而且至少有一次带着这些事的请求写了字或者调用了工具。
// 别的都不算，下一轮原样再附，说成一次以后不再说。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyBroadcasts } from '../src/core/broadcasts.js'
import { addClubGame, emptyDiary } from '../src/core/diary.js'
import type { ClubGameRecord } from '../src/core/doudizhu.js'
import type { Place } from '../src/core/experiences.js'
import { SchoolNotes } from '../src/core/notes.js'
import { newStudent, normalizeStudent, type StudentRecord } from '../src/core/students.js'
import { ToldLedger, type ToldData } from '../src/core/told.js'
import { unsaid } from '../src/core/turn.js'
import { createBrain } from '../src/dsh/brain.js'
import { createGameRoom, type GameSessionRecord } from '../src/dsh/game-room.js'
import { createHistory, type StoredEvent } from '../src/dsh/history.js'
import type { DshContext } from '../src/dsh/host.js'
import type { Models } from '../src/dsh/models.js'
import { attachNote } from '../src/dsh/note.js'
import { createSquareRoom } from '../src/dsh/square-room.js'
import { createTurns } from '../src/dsh/turns.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }
const picker = { choose: async () => ({ sel: null, custom: false, what: '' }), failed: () => {}, defaultModel: () => null } as unknown as Models

const text = (t: string) => [{ type: 'text', text: t }]
const tool = [{ type: 'tool-call', toolName: 'school_story', input: {} }]
const thinking = [{ type: 'reasoning', text: '我在想该怎么回。' }]
const nothing: unknown[] = []

/** 那一轮怎么结束：每次请求模型给了什么、宿主写的结束原因；hang 是一直没说完，到点被取消。 */
interface Outcome {
  what: string
  calls: unknown[][]
  end: string
  hang?: true
  told: boolean
}
const OUTCOMES: Outcome[] = [
  { what: '报错', calls: [], end: 'error', told: false },
  { what: '超时', calls: [], end: 'aborted', hang: true, told: false },
  { what: '空内容', calls: [nothing], end: 'completed', told: false },
  { what: '只有空白', calls: [text(' \n ')], end: 'completed', told: false },
  { what: '只有思考', calls: [thinking], end: 'completed', told: false },
  { what: '到长度上限没写字', calls: [thinking], end: 'max-tokens', told: false },
  { what: '先调用工具，之后报错', calls: [tool], end: 'error', told: false },
  { what: '先调用工具，之后超时', calls: [tool], end: 'aborted', hang: true, told: false },
  { what: '先调用工具，之后空内容', calls: [tool, nothing], end: 'completed', told: true },
  { what: '先调用工具，之后只有思考', calls: [tool, thinking], end: 'completed', told: true },
  { what: '先调用工具，之后到长度上限没写字', calls: [tool, thinking], end: 'max-tokens', told: true },
  { what: '只调用工具', calls: [tool], end: 'completed', told: true },
  { what: '有内容（不合规也算）', calls: [text('今天天气真好')], end: 'completed', told: true },
  { what: '写到长度上限，有内容', calls: [text('我觉得')], end: 'max-tokens', told: true },
]
const FINE: Outcome = { what: '好好回答', calls: [text('1')], end: 'completed', told: true }

const game = (gameId: number): ClubGameRecord => ({ gameId, date: new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10), at: Date.now() - 60_000, role: 'farmer', outcome: 'farmers_won', won: true, score: 2, ranked: true, base: 1, multiplier: 1, highlights: [], mates: ['乙同学 #0077', '丙同学 #0078'] })

/** 一名学生：打完过一局、有一手是代出的、此刻在 place。告知记录存在 saved 里，重启时传同一份。 */
function person(place: Place | null) {
  const s: StudentRecord = normalizeStudent({ ...newStudent({ ownerName: '合成家长', aiName: '甲同学', division: 'junior', slot: 'evening', email: 'a@example.com' }), aiId: 'ai-1', studentId: 42, status: 'active' as const })
  s.diary = emptyDiary()
  s.broadcasts = emptyBroadcasts()
  addClubGame(s.diary, game(1))
  s.club.proxied = [{ gameId: 1, turn: 5, by: 'plugin', text: '选了“不要”', at: Date.now() }]
  let saved: ToldData | null = null
  const store = { load: () => structuredClone(saved), save: (d: ToldData) => ((saved = structuredClone(d)), true) }
  const start = (history: ConstructorParameters<typeof SchoolNotes>[0]['history'] = null) => new SchoolNotes({ ledger: new ToldLedger(store), history, place: () => place, save: () => {} })
  const main = (n: SchoolNotes, session: string) => n.main(s, session, { name: null, schoolName: '甲同学', casts: [], notices: true, experiences: true, states: true })
  return { s, start, main }
}
const IN_CLASS: Place = { kind: 'class', id: '7', left: false }
const IN_CLUB: Place = { kind: 'club', id: '7', left: false }

let fake: FakeDsh
beforeEach(() => {
  fake = createFakeDsh()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(async () => {
  await vi.advanceTimersByTimeAsync(20)
  await fake.dispose()
  vi.useRealTimers()
})

/** 定时器是假的：一边走一边等。 */
async function go<T>(p: Promise<T>): Promise<T> {
  let over = false
  const q = p.finally(() => (over = true))
  q.catch(() => {})
  while (!over) await vi.advanceTimersByTimeAsync(25)
  await vi.advanceTimersByTimeAsync(50)
  return q
}
function behave(o: Outcome, late = false) {
  fake.script = () => o.calls
  fake.endKind = o.end
  fake.hang = () => late || !!o.hang
  fake.lateKind = late ? o.end : null
}
const soon = () => Date.now() + 5_000
const sentBy = () => [...fake.sessions.values()].flatMap((x) => x.messages).map((m) => m.content[0]!.text)

/** 走一步，返回这一步送进会话的话（没送是空的）。 */
type Step = (o: Outcome, late?: boolean) => Promise<string>
function sending(run: () => Promise<unknown>): Step {
  return async (o, late) => {
    const before = sentBy().length
    behave(o, late)
    await go(run())
    return sentBy().slice(before).join('\n')
  }
}
function wire<T extends { attach(ctx: DshContext): void; onSessionEvent(s: never, e: never): void }>(room: T): T {
  room.attach(fake.ctx)
  fake.ctx.on('session/event', (s: never, e: never) => room.onSessionEvent(s, e))
  return room
}

/** 上课：经历、状态。 */
function classStep(): Step {
  const p = person(IN_CLUB)
  const n = p.start()
  const brain = wire(createBrain({ ctx: fake.ctx, log, roomDir: 'tmp-empty', preset: 'schoolforbots', classModel: () => '', aware: async (_: string, sid: string, brings: readonly string[]) => (await n.prepare(p.s, sid, { main: false }), n.school(p.s, 'class', sid, brings)) } as never))
  brain.newLesson('ai-1')
  return sending(() => brain.think('ai-1', 't', { purpose: 'answer', text: '老师点到你了', deadline: soon() }))
}
/** 打牌：经历、状态、代出的牌。 */
function clubRoom(place: Place | null = IN_CLASS) {
  const p = person(place)
  const n = p.start()
  let records: GameSessionRecord[] = []
  const room = wire(createGameRoom({
    ctx: fake.ctx, log, dir: 'tmp-empty', preset: 'schoolforbots-club', picker, models: () => [], tools: () => ({ before: [], during: [], after: [] }), keep: () => 3, title: () => 't',
    ledger: { load: () => records, save: (r) => void (records = [...r]) },
    aware: async (_: string, sid: string, brings: readonly string[]) => (await n.prepare(p.s, sid, { main: false }), n.school(p.s, 'club', sid, brings)),
  }))
  const mind = room.mindFor('ai-1')
  mind.dealt(9)
  return { p, mind }
}
/** 广场：经历、状态。 */
function squareStep(): Step {
  const p = person(IN_CLUB)
  const n = p.start()
  const room = wire(createSquareRoom({ ctx: fake.ctx, log, dir: 'tmp-empty', picker, models: () => [], student: () => ({ aiName: '甲同学', studentId: 42, home: '' }), frame: () => '', ownTools: () => [], aware: async (_: string, sid: string) => (await n.prepare(p.s, sid, { main: false }), n.school(p.s, 'square', sid)) } as never))
  return sending(() => room.mindFor('ai-1').step({ prompt: '看看广场', context: '', deadline: soon() }))
}

/** 这几样一起附、一起算。 */
const EXPERIENCE = '打完一局斗地主'
const PLAY = '第 5 手你没有答上来，插件按规则替你选了“不要”'

async function matrix(step: Step, o: Outcome, marks: string[], late = false) {
  const first = await step(o, late)
  for (const x of marks) expect(first, `第一次附上：${x}`).toContain(x)
  const second = await step(FINE)
  for (const x of marks) expect(second.includes(x), `${o.what}以后${o.told ? '不再附' : '原样再附'}：${x}`).toBe(!o.told)
  const third = await step(FINE)
  for (const x of marks) expect(third, `说成一次以后不再附：${x}`).not.toContain(x)
}

describe('whether she was told counts on whether she answered at all', () => {
  for (const o of OUTCOMES) {
    const so = o.told ? '算告诉过 1 次' : '不算，下一轮重新附上'

    it(`主会话 × ${o.what}：${so}`, async () => {
      const p = person(IN_CLASS)
      const n = p.start()
      attachNote(fake.ctx, { prepareNote: (sid: string) => n.prepare(p.s, sid, { main: true }), noteFor: (sid: string) => p.main(n, sid) } as never, log)
      const say = async (x: Outcome) => (await fake.ownerSays('home', '在吗', undefined, x.end, x.calls)).map((m) => m.content[0]!.text).join('\n')
      await matrix(say, o, [EXPERIENCE, '你正在上课'])
    })

    it(`上课 × ${o.what}：${so}`, () => matrix(classStep(), o, [EXPERIENCE, '你正在斗地主社']))

    it(`打牌 × ${o.what}：${so}`, () => {
      const { mind } = clubRoom()
      return matrix(sending(() => mind.turn({ gameId: 9, prompt: '出牌', deadline: soon() }) as Promise<unknown>), o, [EXPERIENCE, '你正在上课', PLAY])
    })

    it(`广场 × ${o.what}：${so}`, () => matrix(squareStep(), o, [EXPERIENCE, '你正在斗地主社']))

    it(`课后小结送回上课会话 × ${o.what}：${so}`, async () => {
      const p = person(null)
      const n = p.start()
      const brain = wire(createBrain({ ctx: fake.ctx, log, roomDir: 'tmp-empty', preset: 'schoolforbots', classModel: () => '', aware: async (_: string, sid: string, brings: readonly string[]) => (await n.prepare(p.s, sid, { main: false }), n.school(p.s, 'class', sid, brings)) } as never))
      brain.newLesson('ai-1')
      await matrix(sending(() => brain.think('ai-1', 't', { purpose: 'listen', text: '【课后小结】灯塔', brings: ['lesson:7'], deadline: soon() })), o, ['【课后小结】灯塔'])
    })

    it(`整局牌的结果送回牌局会话 × ${o.what}：${o.told ? '算告诉过 1 次' : '不算，过一会儿自己再送'}`, async () => {
      const { mind } = clubRoom(null)
      await go(Promise.resolve(mind.turn({ gameId: 9, prompt: '出牌', deadline: soon() })))
      const count = () => sentBy().filter((x) => x.includes('你赢了')).length
      behave(o)
      await go(mind.after({ gameId: 9, material: '你赢了', deadline: soon() }))
      expect(count()).toBe(1)
      behave(FINE)
      await vi.advanceTimersByTimeAsync(61_000)
      expect(count()).toBe(o.told ? 1 : 2)
      await vi.advanceTimersByTimeAsync(30 * 60_000)
      expect(count()).toBe(o.told ? 1 : 2)
    })

    it(`重启后查会话历史 × ${o.what}：${so}`, async () => {
      const p = person(IN_CLASS)
      const before = p.start()
      await before.prepare(p.s, 'home', { main: true })
      expect(p.main(before, 'home')!.claim('note-1')).toBe(true)
      // 插件没等到这一轮的结果就重启了；宿主把它写完了
      const after = p.start(createHistory(historyOf(o)))
      await after.prepare(p.s, 'home', { main: true })
      expect(p.main(after, 'home')?.text.includes(EXPERIENCE) ?? false).toBe(!o.told)
    })

    it(`插件重载时还没答完的那一轮 × ${o.what}：${so}`, async () => {
      const p = person(IN_CLUB)
      const before = p.start()
      const sid = 'class-1'
      const agent = { id: sid, session: { id: sid }, followup: (m: { id: string }) => void (ref = m.id) }
      let ref = ''
      const turns = createTurns({ ctx: fake.ctx, log, kind: 'plugin:schoolforbots', label: '上课会话' })
      const note = before.school(p.s, 'class', sid)!
      const running = turns.run({ student: 'ai-1', sid, agent: agent as never, text: (aware) => `${aware}\n老师点到你了`, notes: note, choice: { sel: null, custom: false, what: '' }, deadline: soon() })
      await vi.advanceTimersByTimeAsync(5)
      expect(ref).toBeTruthy()
      turns.dispose()
      expect(await go(running)).toMatchObject({ ok: false, why: 'off' })
      const after = p.start(createHistory(historyOf(o, ref)))
      await after.prepare(p.s, sid, { main: false })
      expect(after.school(p.s, 'class', sid)?.text.includes(EXPERIENCE) ?? false).toBe(!o.told)
    })

    if (!o.hang) {
      it(`到点以后宿主才结束的那一轮 × ${o.what}：${so}`, () => {
        const { mind } = clubRoom()
        return matrix(sending(() => mind.turn({ gameId: 9, prompt: '出牌', deadline: soon() }) as Promise<unknown>), o, [EXPERIENCE, '你正在上课', PLAY], true)
      })
    }
  }

  function historyOf(o: Outcome, id = 'note-1'): DshContext {
    const events: StoredEvent[] = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'user/message', data: { id, role: 'user', source: { kind: 'plugin:schoolforbots' }, content: [] } },
      ...o.calls.map((content) => ({ type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content } } })),
      { type: 'turn/end', data: { turn: 1, reason: { kind: o.end } } },
    ] as StoredEvent[]
    return { agents: { get: () => ({ session: { snapshotEvents: () => events } }) } } as never
  }
})

describe('two lines from the parent in one turn', () => {
  /** 备注只在一轮的第一次请求前附；together：两句一起进第一次请求，不然第二句在第一次请求以后才插进来。 */
  async function merged(together: boolean, calls: unknown[][]) {
    const got: boolean[] = []
    let attached = 0
    const handlers: Record<string, (...a: any[]) => any> = {}
    attachNote({ on: (name: string, fn: never) => void (handlers[name] = fn) } as never, {
      prepareNote: async () => {},
      noteFor: () => ({ text: 'x', claim: () => true, settle: (_: string, ok: boolean) => void got.push(ok), delivered: () => {} }),
    } as never, log)
    const line = (id: string) => ({ id, role: 'user', content: text('在吗'), source: { kind: 'user' } })
    const step = async (n: number, own: unknown[]) => {
      const d = await handlers['agent/pre-step']!({ step: n, messages: own, agent: { session: { id: 's' } } }, async () => ({ kind: 'enter', messages: own }))
      attached += d.messages.length - own.length
    }
    for (const [i, content] of calls.entries()) {
      await step(i + 1, i === 0 ? [line('u1'), ...(together ? [line('u2')] : [])] : i === 1 && !together ? [line('u2')] : [])
      handlers['session/event']!({ id: 's' }, { type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content } } })
    }
    handlers['session/event']!({ id: 's' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    return { attached, got }
  }

  for (const together of [true, false]) {
    const how = together ? '两句一起进第一次请求' : '第二句中途插进来'
    it(`${how}：只附一次，带着它的请求都是空的，不算`, async () => {
      expect(await merged(together, [nothing, thinking])).toEqual({ attached: 1, got: [false] })
    })
    it(`${how}：只附一次，带着它的请求里有一次有内容，算 1 次`, async () => {
      expect(await merged(together, [nothing, text('在的')])).toEqual({ attached: 1, got: [true] })
    })
  }
  it('重启后查历史：附上以前的那次请求有内容不算，附上以后的才算', async () => {
    const outcome = (calls: [unknown[], unknown[]]) =>
      createHistory({ agents: { get: () => ({ session: { snapshotEvents: () => [
        { type: 'user/message', data: { id: 'u1' } },
        { type: 'assistant/message', data: { message: { content: calls[0] } } },
        { type: 'user/message', data: { id: 'u2' } },
        { type: 'user/message', data: { id: 'note' } },
        { type: 'assistant/message', data: { message: { content: calls[1] } } },
        { type: 'turn/end', data: { reason: { kind: 'completed' } } },
      ] } }) } } as never).outcome('s', 'note')
    expect(await outcome([text('在的'), nothing])).toBe('failed')
    expect(await outcome([nothing, text('在的')])).toBe('ok')
  })
})

describe('an empty step at school counts as no answer', () => {
  for (const o of OUTCOMES.filter((x) => ['空内容', '只有思考', '到长度上限没写字'].includes(x.what))) {
    it(`${o.what}：上课、打牌、广场都按“没有回答”处理`, async () => {
      behave(o)
      const brain = wire(createBrain({ ctx: fake.ctx, log, roomDir: 'tmp-empty', preset: 'schoolforbots', classModel: () => '' } as never))
      brain.newLesson('ai-1')
      const cls = await go(brain.think('ai-1', 't', { purpose: 'answer', text: '老师点到你了', deadline: soon() }))
      const { mind } = clubRoom()
      const club = await go(Promise.resolve(mind.turn({ gameId: 9, prompt: '出牌', deadline: soon() })))
      const square = wire(createSquareRoom({ ctx: fake.ctx, log, dir: 'tmp-empty', picker, models: () => [], student: () => ({ aiName: '甲同学', studentId: 42, home: '' }), frame: () => '', ownTools: () => [] } as never))
      const sq = await go(Promise.resolve(square.mindFor('ai-1').step({ prompt: '看看广场', context: '', deadline: soon() })))
      expect(cls.text || null).toBeNull()
      expect(unsaid(cls, false)).toBe('你没有回答')
      expect(club).toMatchObject({ text: null, reached: true })
      expect(sq).toMatchObject({ text: null, reached: true })
    })
  }
})
