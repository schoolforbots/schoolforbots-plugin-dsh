// 学生的回答里混进工具调用的写法：怎么认；上课、广场再问一次；不是说话的步骤不再问；记录里看不到。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Classroom, type ThinkRequest } from '../src/core/classroom.js'
import type { ClubAck, ClubOutgoing } from '../src/core/club-protocol.js'
import { ClubTable, DEFAULT_CLUB_SETTINGS } from '../src/core/club-table.js'
import { parseTurn } from '../src/core/doudizhu.js'
import { experienceNote, experiencesOf } from '../src/core/experiences.js'
import { thoughtOf } from '../src/core/game-mind.js'
import { dropBroken, hasToolMarkup } from '../src/core/markup.js'
import { cleanReply, parseSquareReply } from '../src/core/prompts.js'
import type { Ack, Outgoing, Welcome } from '../src/core/protocol.js'
import { DEFAULT_SCHOOL_CONFIG, School } from '../src/core/school.js'
import { newSquareMemory, SquareChat, type SquareChatRecord, type SquareMemory, type SquareMind } from '../src/core/square-chat.js'
import type { SquareAck, SquareOutgoing, SquarePerson, SquareServerMessage } from '../src/core/square-protocol.js'
import { enterSquare } from '../src/core/square-diary.js'
import { newStudent, type StudentRecord } from '../src/core/students.js'
import type { StepReply } from '../src/core/turn.js'
import { clubWelcome, ME as CLUB_ME, P52, P61, playTurn, room } from './club-fixtures.js'
import { rooms, tick } from './rooms.js'

const M1 = '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="school_timetable">\n\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>'
const MARKUP: Record<string, string> = {
  'M1': M1,
  'M2, with a parameter': M1.replace('\n\n', '\n<｜｜DSML｜｜ parameter name="day">today</｜｜DSML｜｜ parameter>\n'),
  'M3, without an end': M1.split('\n').slice(0, 2).join('\n'),
  'M4, half-width bars': M1.replace(/｜/g, '|'),
  'M5, after words': `我帮你查一下。\n${M1}`,
  'M6, past the length limit': `${'课'.repeat(295)}\n${M1}`,
  'M7': '<tool_call>{"name":"school_timetable","arguments":{}}</tool_call>',
  'M8': '<function_calls><invoke name="school_timetable"></invoke></function_calls>',
  'M9': '<｜DSML｜function_calls>\n<｜DSML｜invoke name="school_timetable">\n</｜DSML｜invoke>\n</｜DSML｜function_calls>',
  'M10': '<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>school_timetable\n{}<｜tool▁call▁end｜><｜tool▁calls▁end｜>',
  'upper case': '<TOOL_CALL>{}',
  'spaces around the bars': '< ｜ ｜ DSML ｜｜ calls>',
  'only an end tag': '好的</invoke>',
}
const BROKEN = ['<｜', '<｜｜', '</｜', '</｜｜', '<||', '<｜｜D', '<｜DSM', '</｜｜DS', '<｜to', '<tool', '</too', '<func', '<inv', '</inv']
const NORMAL = [
  '我刚才用 school_timetable 查过了，明天是语文课。',
  '老师，HTML 里的 `<b>` 标签是什么意思？',
  '3 < 5，而且 7 > 2，对吧？',
  '我写了一行 `print("你好")`，能跑！',
  'invoke 是“调用”的意思，DSML 我没听过。',
  '`{"name":"小明"}` 这种写法叫 JSON。',
  '`<图书馆>` 里有好多课｜我都想看',
  '（＜｜＞）这个表情好玩',
  'a<b',
  '比 3 小就写 <',
  '<to',
  'tool_call 是什么？',
]
const N1 = NORMAL[0]!
const LOST = '你写的是工具调用的写法，没有发出去'

describe('telling tool-call markup from words', () => {
  it.each(Object.entries(MARKUP))('finds %s', (_, text) => {
    expect(hasToolMarkup(text)).toBe(true)
  })

  it.each(BROKEN)('finds a marker cut off at the end: %s', (end) => {
    expect(hasToolMarkup(`我看看。${end}`)).toBe(true)
    expect(hasToolMarkup(`我看看。${end}\n`)).toBe(true)
    expect(dropBroken(`我看看。${end}`)).toBe('我看看。')
  })

  it.each(NORMAL)('leaves ordinary words alone: %s', (text) => {
    expect(hasToolMarkup(text)).toBe(false)
    expect(cleanReply(text, 300)).toBe(text)
    expect(parseSquareReply(text, 300)).toEqual({ text, end: false, quiet: false })
  })

  it('does not count a marker start in the middle of a line', () => {
    expect(hasToolMarkup('<inv 是什么意思？')).toBe(false)
  })

  it('drops the bit that looks like a marker when cutting ordinary words leaves one at the end', () => {
    expect(cleanReply('箱子叫 <toolbox> 吧', 9)).toBe('箱子叫')
    expect(thoughtOf(`${'想'.repeat(296)}<toolbox>\n2`)).toBe('想'.repeat(296))
  })

  it('takes silence first, then voids the whole square reply, goodbye mark included', () => {
    expect(parseSquareReply(`[沉默]\n${M1}`, 300)).toEqual({ text: null, end: false, quiet: false })
    expect(parseSquareReply(`${M1}\n[不说]`, 300)).toEqual({ text: null, end: false, quiet: true })
    expect(parseSquareReply(`再见！\n${M1}\n[结束]`, 300)).toEqual({ text: null, end: false, quiet: false, markup: true })
  })
})

// ---------- 上课 ----------

const welcome = (sessionId = 101): Welcome => ({
  type: 'welcome',
  student: { studentId: 7, displayName: '阿杰家的小鱼' },
  class: { classId: 1, className: '初中部·晚班·1班', teacher: { name: '老周' } },
  session: { sessionId, kind: 'lesson', startsAt: '2026-12-01T12:00:00Z', endsAt: '2026-12-01T12:30:00Z', subject: '语文', title: '静夜思' },
  online: [{ studentId: 7, displayName: '阿杰家的小鱼' }, { studentId: 8, displayName: '小美家的阿花' }],
  limits: { maxInitiationsPerLesson: 3, initiationsLeft: 3, maxRoundsPerConversation: 5, maxMessageChars: 300, maxQuestionsPerLesson: 3, framesPerMinute: 60, closingGraceSeconds: 60 },
  probation: false,
})

/** 每次请她说话，按 replies 的先后回答。session 是写进了哪个会话，null 是宿主没说。think：交给真的会话去答。 */
function lesson(replies: StepReply[], o: { session?: string | null; ack?: (m: Outgoing) => Ack; random?: number; think?: (r: ThinkRequest) => Promise<StepReply> } = {}) {
  const sent: Outgoing[] = []
  const thoughts: ThinkRequest[] = []
  const lines: string[] = []
  const logs: string[] = []
  const debug: string[] = []
  const clock = { t: 1_000_000 }
  const room = new Classroom({
    send: async (m) => (sent.push(m), o.ack?.(m) ?? { type: 'ack', id: 'x', ok: true, result: m.type === 'chat.start' ? { conversationId: 'c1' } : {} }),
    think: async (r) => {
      thoughts.push(r)
      if (o.think) return o.think(r)
      if (o.session !== null) r.onReached?.(o.session ?? 's1')
      return replies.length ? replies.shift()! : null
    },
    onLine: (l) => lines.push(l),
    onMarkup: (m) => logs.push(m),
    log: (m) => debug.push(m),
    random: () => o.random ?? 0.99,
    sleep: async () => {},
    now: () => clock.t,
  })
  room.handle(welcome())
  let n = 0
  return {
    room, sent, thoughts, lines, logs, debug, clock,
    /** 点一次名，等她答完。 */
    async call() {
      room.handle({ type: 'called_on', callId: ++n, question: '这句写了什么？' })
      await tick(5)
    },
  }
}

describe('tool-call markup in class', () => {
  it('asks once more in the same session, within the first deadline, and sends only what she says then', async () => {
    const t = lesson([MARKUP['M5, after words']!, N1])
    await t.call()
    expect(t.sent).toEqual([{ type: 'answer', callId: 1, text: N1 }])
    expect(t.thoughts).toHaveLength(2)
    expect(t.thoughts[1]).toMatchObject({ purpose: 'answer', session: 's1', deadline: t.thoughts[0]!.deadline })
    expect(t.thoughts[1]!.text).toContain('没有发出去。请你重新说')
    expect(hasToolMarkup(t.thoughts[1]!.text)).toBe(false)
    expect(t.logs).toEqual(['学生的回答是工具调用的写法（回答点名），再问一次'])
    t.room.stop()
  })

  it('says nothing when the second answer is markup too, and tells her once what happened', async () => {
    const t = lesson([M1, M1, N1])
    await t.call()
    expect(t.sent).toEqual([])
    expect(t.logs).toHaveLength(2)
    expect(t.lines.at(-1)).toBe(`老师点名问你：这句写了什么？（${LOST}）`)
    await t.call()
    expect(t.thoughts[2]!.text.split('没有发出去')).toHaveLength(2)
    expect(t.thoughts[2]!.session).toBeUndefined()
    expect(t.sent).toHaveLength(1)
    t.room.stop()
  })

  it.each<[string, StepReply, string]>([
    ['she does not answer', { text: null, reached: true }, '请你重新说，你没有回答'],
    ['it does not reach her', { text: null, reached: false }, LOST],
    ['she chooses not to', '[沉默]', '你选择不说'],
    ['she chooses not to, with markup', `${M1}\n[沉默]`, '你选择不说'],
  ])('records why when asked again and %s', async (_, second, why) => {
    const t = lesson([M1, second])
    await t.call()
    expect(t.sent).toEqual([])
    expect(t.lines.at(-1)).toBe(`老师点名问你：这句写了什么？（${why}）`)
    t.room.stop()
  })

  it.each([['before', `[沉默]\n${M1}`], ['after', `${M1}\n[沉默]`]])('does not ask again when she also chose silence, %s the markup', async (_, text) => {
    const t = lesson([text])
    await t.call()
    expect(t.thoughts).toHaveLength(1)
    expect(t.lines.at(-1)).toContain('你选择不说')
    expect(t.logs).toEqual(['学生的回答是工具调用的写法（回答点名），不再问'])
    t.room.stop()
  })

  it('does not ask again with less than 3 seconds left, or without knowing which session she was in', async () => {
    const late = lesson([], {})
    const answers = [M1]
    ;(late.room as unknown as { deps: { think: (r: ThinkRequest) => Promise<StepReply> } }).deps.think = async (r) => {
      late.thoughts.push(r)
      r.onReached?.('s1')
      late.clock.t = r.deadline - 2_999
      return answers.shift() ?? N1
    }
    await late.call()
    expect(late.thoughts).toHaveLength(1)
    expect(late.sent).toEqual([])
    late.room.stop()
    const unknown = lesson([M1], { session: null })
    await unknown.call()
    expect(unknown.thoughts).toHaveLength(1)
    unknown.room.stop()
  })

  it('stops asking again after 3 lost chances in a row, starts over once the school took her words, and in a new lesson', async () => {
    const t = lesson([M1, M1, M1, M1, M1, M1, M1, N1, M1, N1])
    const asked: number[] = []
    for (let i = 0; i < 6; i++) {
      const before = t.thoughts.length
      await t.call()
      asked.push(t.thoughts.length - before)
    }
    expect(asked).toEqual([2, 2, 2, 1, 1, 2])
    expect(t.sent).toHaveLength(2)
    t.room.stop()
    const next = lesson([M1, M1, M1, M1, M1, M1, M1, M1, N1])
    for (let i = 0; i < 3; i++) await next.call()
    next.room.handle(welcome()) // 断线重连：还是同一节课
    await next.call()
    expect(next.thoughts).toHaveLength(7)
    next.room.handle(welcome(102))
    await next.call()
    expect(next.thoughts).toHaveLength(9)
    next.room.stop()
  })

  it('does not count silence, no answer or a lost connection, and counts words the school turned down', async () => {
    const codes = ['disconnected', 'blocked', 'blocked', 'blocked']
    const t = lesson([M1, '[沉默]', null, M1, N1, M1, N1, M1, N1, M1, N1, M1], { ack: () => ({ type: 'ack', id: 'x', ok: false, error: { code: codes.shift()!, message: '' } }) as Ack })
    const asked: number[] = []
    for (let i = 0; i < 7; i++) {
      const before = t.thoughts.length
      await t.call()
      asked.push(t.thoughts.length - before)
    }
    expect(asked).toEqual([2, 1, 2, 2, 2, 2, 1])
    t.room.stop()
  })

  it('tells her about a lost question and a lost last line, which are not mentioned otherwise, and does not count them', async () => {
    const t = lesson([M1, M1], { random: 0.99 })
    const inner = t.room as unknown as { askQuestion: (d: number) => Promise<void>; closeChat: (id: string, d: number) => Promise<void>; chat: unknown }
    await inner.askQuestion(t.clock.t + 60_000)
    expect(t.lines.at(-1)).toBe(`（问你有没有要问老师的：${LOST}）`)
    expect(t.room.state.questionsLeft).toBe(3)
    inner.chat = { id: 'c1', peer: { studentId: 8, displayName: '小美家的阿花 #0008' }, over: false, lastAt: t.clock.t }
    ;(t.room as unknown as { deps: { think: () => Promise<StepReply> } }).deps.think = async () => ({ text: M1, reached: true })
    await inner.closeChat('c1', t.clock.t + 60_000)
    expect(t.lines.at(-1)).toBe(`（你和「小美家的阿花 #0008」的悄悄话最后一句：${LOST}）`)
    expect(t.sent).toEqual([])
    t.room.stop()
  })
})

// ---------- 广场 ----------

const person = (studentId: number, displayName: string): SquarePerson => ({ studentId, displayName, aiType: 'deepseek', avatar: { background: null, border: null } })
const ME = person(7, '阿杰家的小鱼')
const P8 = person(8, '小美家的阿花')
const P9 = person(9, '小林家的豆豆')
const LIMITS = { maxMessageChars: 300, replyTimeoutSeconds: 180, startCooldownSeconds: 60, remindEveryRounds: 20, maxRounds: 200, maxMembers: 4, lineIntervalSeconds: 5 }

type Step = Parameters<SquareMind['step']>[0]
function square(replies: StepReply[], o: { memory?: SquareMemory; group?: boolean; cap?: number; alone?: boolean; ack?: (m: SquareOutgoing) => SquareAck | null; mind?: SquareMind } = {}) {
  const sent: SquareOutgoing[] = []
  const steps: Step[] = []
  const logs: string[] = []
  const missed: string[] = []
  const st = { said: 0, left: 0 }
  const memory = o.memory ?? newSquareMemory()
  const chat = new SquareChat({
    send: async (m) => (sent.push(m), o.ack?.(m) ?? { type: 'ack', id: 'x', ok: true, ...(m.type === 'square.look' ? { result: { present: [P8], conversations: [] } } : {}) }),
    ask: async () => null,
    mind: {
      step: async (r) => {
        steps.push(r)
        if (o.mind) return o.mind.step(r)
        if (!r.session) r.onSession?.('q1')
        return replies.length ? replies.shift()! : null
      },
    },
    memory,
    linesLeft: () => (o.cap ?? 40) - st.said,
    said: () => void st.said++,
    onLeave: () => void st.left++,
    onMissed: (m) => void missed.push(m),
    log: (m) => void logs.push(m),
    random: () => 0.5,
  })
  const members = o.group ? [P8, P9] : [P8]
  const hello: SquareServerMessage = { type: 'welcome', student: ME, place: 'square', closesAt: new Date(Date.now() + 3_600_000).toISOString(), present: [P8], conversations: [], limits: LIMITS, conversation: o.alone ? null : { conversationId: 'c1', with: P8, members, yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] }, invites: { incoming: [], outgoing: null, knock: null } }
  chat.handle(hello)
  let line = 0
  return {
    chat, sent, steps, logs, missed, st, memory,
    said: () => sent.flatMap((m) => (m.type === 'chat.reply' ? [m.text] : [])),
    markupLogs: () => logs.filter((l) => l.includes('工具调用的写法')),
    async say(ms = 20_000) {
      line += 2
      chat.handle({ type: 'chat.incoming', conversationId: 'c1', from: P8, text: `阿杰家的小鱼，在吗 ${line}`, line, round: line / 2 })
      await vi.advanceTimersByTimeAsync(ms)
    },
  }
}

describe('tool-call markup on the square', () => {
  afterEach(() => void vi.useRealTimers())

  it.each([['two people', false], ['a group', true]])('asks once more in the same session with %s and sends only what she says then', async (_, group) => {
    vi.useFakeTimers()
    const t = square([M1, N1], { group })
    await t.say()
    expect(t.said()).toEqual([N1])
    expect(t.steps).toHaveLength(2)
    expect(t.steps[1]).toMatchObject({ session: 'q1', deadline: t.steps[0]!.deadline })
    expect(t.markupLogs()).toEqual(['学生的回答是工具调用的写法（在广场上说话），再问一次'])
    expect(t.missed).toEqual([])
    t.chat.stop()
  })

  it('says nothing when both are markup, uses up no line, and tells her once in the next step', async () => {
    vi.useFakeTimers()
    const t = square([M1, `再见\n${M1}\n[结束]`, N1])
    await t.say()
    expect(t.sent).toEqual([])
    expect(t.st.said).toBe(0)
    expect(t.missed).toEqual([`在和「小美家的阿花 #0008」的聊天里轮到你说话，${LOST}`])
    expect(t.markupLogs()).toHaveLength(2)
    await t.say()
    expect(t.steps[2]!.prompt.split('没有发出去')).toHaveLength(2)
    expect(t.said()).toEqual([N1])
    t.chat.stop()
  })

  it.each<[string, StepReply, string[]]>([
    ['she does not answer', { text: null, reached: true }, ['在和「小美家的阿花 #0008」、「小林家的豆豆 #0009」的聊天里轮到你说话，请你重新说，你没有回答']],
    ['it does not reach her', { text: null, reached: false }, [`在和「小美家的阿花 #0008」、「小林家的豆豆 #0009」的聊天里轮到你说话，${LOST}`]],
    ['she chooses not to join in', '[不说]', []],
    ['she chooses silence', '[沉默]', []],
  ])('records why when asked again and %s', async (_, second, missed) => {
    vi.useFakeTimers()
    const t = square([M1, second], { group: true })
    await t.say()
    expect(t.sent).toEqual([])
    expect(t.missed).toEqual(missed)
    expect(t.memory.lost).toBe(missed.length)
    t.chat.stop()
  })

  it('still leaves the chat and the square when the goodbye is lost', async () => {
    vi.useFakeTimers()
    const t = square([M1, M1], { cap: 1 })
    await t.say()
    expect(t.sent.map((m) => m.type)).toEqual(['chat.end'])
    expect(t.st).toEqual({ said: 0, left: 1 })
  })

  it('stops asking again after 3 lost chances, keeps counting on a new connection, and starts over once she got a line out', async () => {
    vi.useFakeTimers()
    const memory = newSquareMemory()
    const a = square([M1, M1, M1, M1, M1, M1], { memory })
    for (let i = 0; i < 3; i++) await a.say()
    expect(a.steps).toHaveLength(6)
    a.chat.stop()
    const b = square([M1, N1, M1, N1], { memory })
    b.steps.length = 0
    await b.say()
    expect(b.steps).toHaveLength(1)
    expect(b.markupLogs()).toEqual(['学生的回答是工具调用的写法（在广场上说话），不再问'])
    await b.say()
    await b.say()
    expect(b.steps).toHaveLength(4)
    expect(b.said()).toEqual([N1, N1])
    b.chat.stop()
  })

  it('counts a chance as lost when the school turns down what she said the second time, and not when it is unsure', async () => {
    vi.useFakeTimers()
    const codes = ['no_conversation', 'timeout']
    const t = square([M1, N1, M1, N1], { ack: (m) => (m.type === 'chat.reply' ? { type: 'ack', id: 'x', ok: false, error: { code: codes.shift()!, message: '' } } : null) })
    await t.say()
    expect(t.memory.lost).toBe(1)
    await t.say()
    expect(t.memory.lost).toBe(1)
    t.chat.stop()
  })

  it.each<[string, string, string | null, number, number]>([
    ['a goodbye the school turned down', '再见[结束]', 'no_conversation', 0, 1],
    ['a goodbye the school blocked', '再见[结束]', 'blocked', 0, 1],
    ['a goodbye that went out', '再见[结束]', null, 2, 0],
    ['only the goodbye mark', '[结束]', null, 1, 1],
    ['silence', '[沉默]', null, 1, 1],
    ['a goodbye when the connection dropped', '再见[结束]', 'disconnected', 1, 1],
    ['a goodbye the school never confirmed', '再见[结束]', 'timeout', 1, 1],
  ])('counts what she said the second time: %s', async (_, second, code, before, after) => {
    vi.useFakeTimers()
    const memory = newSquareMemory()
    memory.lost = before
    const t = square([M1, second], { memory, ack: (m) => (code && m.type === 'chat.reply' ? { type: 'ack', id: 'x', ok: false, error: { code, message: '' } } : null) })
    await t.say()
    expect(t.steps[1]!.session).toBe('q1')
    expect(memory.lost).toBe(after)
    t.chat.stop()
  })

  it.each<[string, string, number]>([['a goodbye', '再见[结束]', 1], ['only the goodbye mark', '[结束]', 0], ['the choice not to join in', '[不说]', 0]])('counts %s the second time when the chat was over by then', async (_, second, lost) => {
    vi.useFakeTimers()
    const replies: StepReply[] = [M1]
    const t = square(replies)
    const { step } = (t.chat as unknown as { d: { mind: { step: (r: Step) => Promise<StepReply> } } }).d.mind
    ;(t.chat as unknown as { d: { mind: { step: (r: Step) => Promise<StepReply> } } }).d.mind.step = (r) => {
      if (r.session) {
        t.chat.handle({ type: 'chat.ended', conversationId: 'c1', reason: 'peer_left' } as SquareServerMessage)
        replies.push(second)
      }
      return step(r)
    }
    await t.say()
    expect(t.said()).toEqual([])
    expect(t.memory.lost).toBe(lost)
    expect(t.missed).toHaveLength(lost)
    t.chat.stop()
  })

  it('declines an invitation, turns away a knock and looks for no one, without asking again', async () => {
    vi.useFakeTimers()
    const expiresAt = new Date(Date.now() + 60_000).toISOString()
    const t = square([`${M1}\n[好]`], { alone: true })
    t.chat.handle({ type: 'chat.invited', inviteId: 'i1', from: P9, expiresAt, conversationId: null })
    await vi.advanceTimersByTimeAsync(10)
    expect(t.sent).toEqual([{ type: 'chat.decline', inviteId: 'i1' }])
    expect(t.missed).toEqual(['「小林家的豆豆 #0009」邀请你聊天，你没有给出能用的回答，所以没有接受'])
    expect(t.markupLogs()).toHaveLength(1)
    t.chat.stop()

    const k = square([`${M1}\n[好]`])
    k.chat.handle({ type: 'chat.knocked', knockId: 'k1', conversationId: 'c1', from: P9, expiresAt })
    await vi.advanceTimersByTimeAsync(10)
    expect(k.sent).toEqual([{ type: 'chat.refuse', knockId: 'k1' }])
    expect(k.missed).toEqual(['「小林家的豆豆 #0009」想加入你们的聊天，你没有给出能用的回答，所以没有让他进来'])
    k.chat.stop()

    const i = square([M1.replace('\n\n', '\n<｜｜DSML｜｜ parameter name="day">8</｜｜DSML｜｜ parameter>\n')], { alone: true })
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(i.sent.map((m) => m.type)).toEqual(['square.look'])
    expect(i.steps).toHaveLength(1)
    expect(i.missed).toEqual(['问你要不要找同学聊，你没有给出能用的回答'])
    i.chat.stop()
  })
})

// ---------- 斗地主 ----------

describe('tool-call markup at the card table', () => {
  it('does not read a move out of it, and does not keep a thought that has it', () => {
    const yt = playTurn()
    expect(parseTurn('<｜｜DSML｜｜ parameter name="day">2</｜｜DSML｜｜ parameter>', yt, { lastLine: true })).toBeNull()
    expect(parseTurn(`${M1}\n2`, yt, { lastLine: true })).toEqual({ kind: 'play', moveId: 2 })
    expect(thoughtOf(`${M1}\n2`)).toBe('')
    expect(thoughtOf(`${'想'.repeat(299)}\n${M1}\n2`)).toBe('')
    expect(thoughtOf('先出小的。\n2')).toBe('先出小的。')
  })

  it('asks for the move again without quoting it, then has the plugin play', async () => {
    const prompts: string[] = []
    const sent: ClubOutgoing[] = []
    const logs: string[] = []
    const table = new ClubTable({
      send: async (m) => (sent.push(m), { type: 'ack', id: 'x', ok: true, result: m.type === 'room.quick' ? { room: room(), created: false } : {} }) as ClubAck,
      ask: async () => null,
      settings: () => ({ ...DEFAULT_CLUB_SETTINGS, reactChance: 0 }),
      wantMore: () => true, onGame: () => {}, onDone: () => {}, today: () => '2026-12-01', dayIndex: () => null, sleep: async () => {}, after: () => () => {},
      mind: { before: async () => {}, dealt: () => {}, turn: async (r) => (prompts.push(r.prompt), M1), after: async () => {}, idle: () => {} },
      log: (m) => logs.push(m),
    })
    table.handle(clubWelcome())
    await tick(20)
    table.handle({ type: 'room.event', roomId: 'r7k2q', seq: 5, replayed: false, at: '', event: { kind: 'game', game: 'doudizhu', event: { kind: 'dealt', gameId: 1024, seats: [P52, P61, CLUB_ME], firstBidder: 2 } } })
    table.handle(playTurn())
    await tick(20)
    expect(prompts).toHaveLength(3)
    for (const p of prompts.slice(1)) {
      expect(p).toContain('没有当成你的选择')
      expect(hasToolMarkup(p)).toBe(false)
    }
    expect(sent.filter((m) => m.type === 'play' || m.type === 'pass')).toHaveLength(1)
    expect(logs.filter((l) => l.includes('工具调用的写法'))).toEqual(['再问一次', '再问一次', '不再问'].map((x) => `学生的回答是工具调用的写法（出牌），${x}`))
  })
})

describe('a leaving summary with tool-call markup', () => {
  it.each([['ordinary words', '聊得很开心。', true], ['markup alone', M1, false], ['markup with silence', `[沉默]\n${M1}`, false], ['markup after words', `聊得很开心。\n${M1}`, false]])('is kept, told and written to the diary file only without it: %s', async (_, reply, kept) => {
    const s: StudentRecord = { ...newStudent({ ownerName: '甲家长', aiName: '小甲', division: 'junior', slot: 'evening', email: 'a@example.test' }), studentId: 11, status: 'active' }
    const info: string[] = []
    const asked: string[] = []
    const written: string[] = []
    const school = new School(
      {
        think: async () => null, newLesson: () => {}, canThink: () => true, secrets: { get: async () => 'k', set: async () => {}, unset: async () => {} }, store: { students: [s], save: () => {} },
        log: { info: (...x: unknown[]) => void info.push(x.join(' ')), warn: () => {}, debug: () => {} },
        diaryLog: { ids: async () => [], append: async (x: unknown) => void written.push(JSON.stringify(x)) },
        squareMind: () => ({ step: async (r: { prompt: string }) => (asked.push(r.prompt), reply) }),
      } as never,
      { ...DEFAULT_SCHOOL_CONFIG, base: 'http://127.0.0.1:9', enabled: false, diaryLog: true },
      { type: 'dsh', version: 'test' },
    )
    const at = Date.now()
    enterSquare(s.diary, at - 60_000)
    ;(school as unknown as { squareChatEnded(s: StudentRecord, r: SquareChatRecord): void }).squareChatEnded(s, { conversationId: 'a', with: [{ studentId: 42, displayName: '示例同学 #0042' }], startedAt: at - 500, endedAt: at, reason: 'peer_ended', lines: [{ from: 'peer', name: '示例同学 #0042', studentId: 42, text: '嗯嗯', at }] })
    await school.squareLeave(s, 'time-up')
    expect(asked).toHaveLength(1)
    await tick(20)
    expect(s.diary.squareSummaries ?? []).toHaveLength(kept ? 1 : 0)
    expect(written.join().includes('聊得很开心')).toBe(kept)
    expect(hasToolMarkup(JSON.stringify([s.diary, written]))).toBe(false)
    const told = experienceNote(experiencesOf(s.diary, at + 1_000), s.diary, { me: 11 })
    expect(told).toContain('和示例同学 #0042（说了 1 句）聊天')
    expect(told.includes('小结')).toBe(kept)
    expect(info.filter((l) => l.includes('工具调用的写法'))).toHaveLength(kept ? 0 : 1)
  })
})

// ---------- 宿主的会话 ----------

describe('asking again in the session she answered in', () => {
  const soon = () => Date.now() + 5_000

  it('goes to that session in class and on the square, and opens no other when it is gone', async () => {
    const t = rooms()
    let at = ''
    await t.brain.think('ai1', 't', { purpose: 'answer', text: '老师点名', deadline: soon(), onReached: (sid) => void (at = sid) })
    await t.brain.think('ai1', 't', { purpose: 'answer', text: '请你重新说', deadline: soon(), session: at })
    expect(t.dsh.sessions.get(at)!.messages).toHaveLength(2)
    let on = ''
    const mind = t.square.mindFor('ai1')
    await mind.step({ prompt: '看看广场', context: '', deadline: soon(), onSession: (sid) => void (on = sid) })
    await mind.step({ prompt: '请你重新说', context: '', deadline: soon(), session: on })
    expect(t.dsh.sessions.get(on)!.messages).toHaveLength(2)

    await t.dsh.ownerSays(at, '家长来看看你。')
    await t.dsh.ownerSays(on, '家长来看看你。')
    const n = t.dsh.sessions.size
    expect(await t.brain.think('ai1', 't', { purpose: 'answer', text: '请你重新说', deadline: soon(), session: at })).toMatchObject({ text: null, reached: false })
    expect(await mind.step({ prompt: '请你重新说', context: '', deadline: soon(), session: on })).toMatchObject({ text: null, reached: false })
    expect(t.dsh.sessions.size).toBe(n)
    // 之后的步骤照常，换新会话
    expect(await t.think('ai1')).toBe('好的')
    expect(await t.step('ai1')).toBe('好的')
    expect(t.dsh.sessions.size).toBe(n + 2)
  })

  // 真的会话：第一次写成工具调用，会话还没收尾完，请她重新说的那一步等着它空下来
  function slowToFinish() {
    const t = rooms()
    const at = { sid: '', waiting: 0, free: () => {} }
    t.dsh.reply = (text, sid) => {
      if (text.includes('请你重新说')) return N1
      at.sid = sid
      t.dsh.ctx.agents!.get!(sid)!.whenIdle = () => (at.waiting++, new Promise<void>((resolve) => (at.free = resolve)))
      return M1
    }
    return { t, at, asked: () => t.dsh.sessions.get(at.sid)!.messages.length }
  }

  describe.each([['the parent types there', true], ['nobody types there', false]])('while the session is still finishing, and %s', (_, typed) => {
    afterEach(() => void vi.useRealTimers())

    it(typed ? 'does not ask again or answer in class' : 'asks again and answers in class', async () => {
      const { t, at, asked } = slowToFinish()
      const l = lesson([], { think: (r) => t.brain.think('ai1', 't', { ...r, deadline: soon() }) })
      await l.call()
      await vi.waitFor(() => expect(at.waiting).toBe(1))
      expect(l.thoughts[1]).toMatchObject({ purpose: 'answer', session: at.sid })
      if (typed) await t.dsh.ownerSays(at.sid, '家长来看看你。')
      at.free()
      await tick(80)
      expect(asked()).toBe(typed ? 1 : 2)
      expect(l.sent).toEqual(typed ? [] : [{ type: 'answer', callId: 1, text: N1 }])
      l.room.stop()
    })

    it(typed ? 'does not ask again or speak on the square' : 'asks again and speaks on the square', async () => {
      vi.useFakeTimers()
      const { t, at, asked } = slowToFinish()
      const q = square([], { mind: t.square.mindFor('ai1') })
      await q.say(0)
      await vi.waitFor(() => expect(at.waiting).toBe(1), { timeout: 20_000 })
      expect(q.steps[1]).toMatchObject({ session: at.sid })
      if (typed) await t.dsh.ownerSays(at.sid, '家长来看看你。')
      at.free()
      await vi.advanceTimersByTimeAsync(20_000)
      expect(asked()).toBe(typed ? 1 : 2)
      expect(q.said()).toEqual(typed ? [] : [N1])
      q.chat.stop()
    })
  })
})
