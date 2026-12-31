// 「连着几次没说成」只算这一次活动里的：离开广场、下课以后才到的结果，不算进下一次。真的广场循环，对着假学校。
import './daytime.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WebSocket } from 'ws'
import { Classroom, type ThinkRequest } from '../src/core/classroom.js'
import { createSchoolHttp } from '../src/core/http.js'
import type { Welcome } from '../src/core/protocol.js'
import { DEFAULT_SCHOOL_CONFIG, School } from '../src/core/school.js'
import { SquareAttendance } from '../src/core/square-attendance.js'
import type { SquareMind } from '../src/core/square-chat.js'
import { openVisit } from '../src/core/square-diary.js'
import type { SquarePerson } from '../src/core/square-protocol.js'
import { newStudent, type StudentRecord } from '../src/core/students.js'
import type { StepReply } from '../src/core/turn.js'
import { startMockSchool, type MockSchool } from './mock-school.js'

const MARKUP = '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="school_timetable">\n\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>'
const LOST = '你写的是工具调用的写法，没有发出去'
const AGAIN = '请你重新说'
const person = (studentId: number, displayName: string): SquarePerson => ({ studentId, displayName, aiType: 'deepseek', avatar: { background: null, border: null } })
const P8 = person(8, '小美家的阿花')
const LIMITS = { maxMessageChars: 300, replyTimeoutSeconds: 180, startCooldownSeconds: 60, remindEveryRounds: 20, maxRounds: 200, maxMembers: 4, lineIntervalSeconds: 0 }
const inChat = (id: string) => ({
  type: 'welcome', student: person(7, '阿杰家的小鱼'), place: 'square', closesAt: new Date(Date.now() + 3_600_000).toISOString(), present: [P8], conversations: [], limits: LIMITS,
  conversation: { conversationId: id, with: P8, members: [P8], yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] }, invites: { incoming: [], outgoing: null, knock: null },
})
const until = (f: () => unknown) => vi.waitFor(() => expect(f()).toBeTruthy(), { timeout: 8_000, interval: 5 })
const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms))

const stops: (() => unknown)[] = []
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s()
})

/** 她的广场会话：第一次都写成工具调用；hold 以后，「重新说」的结果扣着，release 才给。 */
function slowMind() {
  const prompts: string[] = []
  let holding = false
  let give: ((r: StepReply) => void) | null = null
  const mind: SquareMind = {
    step: (r) => {
      prompts.push(r.prompt)
      if (!r.session) r.onSession?.('q1')
      if (holding && r.prompt.includes(AGAIN)) return new Promise<StepReply>((resolve) => (give = resolve))
      return Promise.resolve(MARKUP)
    },
  }
  return {
    mind, prompts,
    hold: () => void (holding = true),
    held: () => give !== null,
    release: async (r: StepReply = MARKUP) => {
      holding = false
      give!(r)
      give = null
      await settle()
    },
  }
}

/** 假学校的广场：每次连上都正在和同学聊；say 让同学说一句。 */
async function squareSchool() {
  const m: MockSchool = await startMockSchool()
  stops.push(() => m.close())
  m.square = true
  const sockets: WebSocket[] = []
  const at = { chat: 'c1' }
  let line = 0
  m.onHello = (ws) => {
    sockets.push(ws)
    m.push(ws, inChat(at.chat) as never)
  }
  return {
    m, sockets, at,
    say: () => {
      line += 2
      m.push(sockets.at(-1)!, { type: 'chat.incoming', conversationId: at.chat, from: P8, text: `在吗 ${line}`, line, round: line / 2 } as never)
    },
    close: (reason: string) => {
      const ws = sockets.at(-1)!
      m.push(ws, { type: 'closing', reason, message: '先离开。' } as never)
      ws.close()
    },
  }
}

/** 她连着三次机会都没说成时，每次各问了几遍（第一遍加上「重新说」）。 */
async function chances(q: { say: () => void }, prompts: string[], n: number): Promise<number[]> {
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const before = prompts.length
    q.say()
    await until(() => prompts.length > before)
    await settle()
    out.push(prompts.length - before)
  }
  return out
}

describe('lost chances on the square', () => {
  async function going() {
    const q = await squareSchool()
    const mind = slowMind()
    const set = { on: true }
    const left: string[] = []
    const missed: string[] = []
    const runner = new SquareAttendance({
      http: createSchoolHttp({ base: q.m.base }), squareUrl: q.m.classUrl.replace('/v1/class', '/v1/square'), plugin: { type: 'dsh', version: 'test' }, getKey: async () => q.m.key,
      enabled: () => set.on, linesOn: () => 0, linesPerDay: () => 40, said: () => {}, loadHold: () => null, saveHold: () => {}, onLeft: (why) => void left.push(why), random: () => 0,
      chat: () => ({ ask: async () => null, mind: mind.mind, onMissed: (x) => void missed.push(x) }),
    })
    stops.push(() => runner.stop())
    void runner.run()
    await until(() => q.sockets.length === 1)
    /** 再去一次（家长改了设置、到了开门的时候）。 */
    const back = async () => {
      set.on = true
      q.at.chat = 'c2'
      runner.poke()
      await until(() => q.sockets.length === 2)
      await settle()
    }
    return { q, ...mind, set, left, missed, runner, back }
  }
  type Going = Awaited<ReturnType<typeof going>>

  const WAYS: [string, (t: Going) => Promise<void>][] = [
    ['the square closes', async (t) => {
      t.q.close('square_closed')
      await until(() => t.left.length === 1)
    }],
    ['the parent switches the square off', async (t) => {
      t.set.on = false
      t.q.close('square_off')
      await until(() => t.left.length === 1)
    }],
    ['the connection has been down for too long', async (t) => {
      t.q.sockets.at(-1)!.terminate()
      await until(() => t.runner.status.phase === 'offline')
      t.runner.closeUp()
    }],
  ]

  for (const when of ['before', 'after'] as const) {
    it.each(WAYS)(`do not carry over when %s and the answer comes ${when} her next visit starts`, async (_, leave) => {
      const t = await going()
      t.hold()
      t.q.say()
      await until(t.held)
      await leave(t)
      if (when === 'before') await t.release()
      await t.back()
      if (when === 'after') await t.release()
      // 新的一次里从头数：三次机会都再问一次，第四次才不问
      const told = t.prompts.length
      expect(await chances(t.q, t.prompts, 4)).toEqual([2, 2, 2, 1])
      // 上一次没说成的那一句照样告诉她本人，只说一次；不算进新的一次的经历
      expect(t.prompts[told]!.split(LOST)).toHaveLength(2)
      expect(t.missed).toHaveLength(4)
    })
  }

  it.each(['before', 'after'] as const)('go on counting over a short disconnect, also when the answer comes %s she is back', async (when) => {
    const t = await going()
    t.hold()
    t.q.say()
    await until(t.held)
    t.q.sockets[0]!.terminate()
    await until(() => t.runner.status.phase === 'offline')
    if (when === 'before') await t.release()
    t.runner.poke()
    await until(() => t.q.sockets.length === 2)
    await settle()
    if (when === 'after') await t.release()
    expect(await chances(t.q, t.prompts, 3)).toEqual([2, 2, 1])
    expect(t.missed).toHaveLength(4)
    expect(t.left).toEqual([])
  })
})

describe('a chance lost in an earlier visit', () => {
  it.each(['off and on again', 'nothing'] as const)('is written into the visit it belongs to: the parent does %s before the answer comes', async (what) => {
    const q = await squareSchool()
    const { mind, hold, held, release } = slowMind()
    const s: StudentRecord = { ...newStudent({ ownerName: '阿杰', aiName: '小鱼', division: 'junior', slot: 'evening', email: 'a@example.test' }), studentId: 7, status: 'active' }
    const cfg = { ...DEFAULT_SCHOOL_CONFIG, base: q.m.base, enabled: true, square: true, squareHours: '' }
    const school = new School(
      {
        think: async () => null, newLesson: () => {}, canThink: () => true, secrets: { get: async () => q.m.key, set: async () => {}, unset: async () => {} }, store: { students: [s], save: () => {} },
        log: { info: () => {}, warn: () => {}, debug: () => {} }, squareMind: () => mind,
      } as never,
      cfg,
      { type: 'dsh', version: 'test' },
    )
    stops.push(() => school.dispose())
    school.sync()
    await until(() => q.sockets.length === 1 && openVisit(s.diary))
    hold()
    q.say()
    await until(held)
    const first = openVisit(s.diary)!
    if (what !== 'nothing') {
      cfg.square = false
      school.sync()
      expect(openVisit(s.diary)).toBeFalsy()
      cfg.square = true
      q.at.chat = 'c2'
      school.sync()
      await until(() => q.sockets.length === 2 && openVisit(s.diary))
    }
    await release()
    const now = openVisit(s.diary)!
    if (what === 'nothing') {
      expect(now).toBe(first)
      expect(now.missed?.map((x) => x.text)).toEqual([expect.stringContaining(LOST)])
    } else {
      expect(now).not.toBe(first)
      expect(now.missed ?? []).toEqual([])
    }
  })
})

describe('words lost while the parent switches the square off and on again', () => {
  /** 整个学校：第一次答的是工具调用，请她重新说的结果扣着；这时家长关掉广场。 */
  async function closing() {
    const q = await squareSchool()
    const mind = slowMind()
    const s: StudentRecord = { ...newStudent({ ownerName: '阿杰', aiName: '小鱼', division: 'junior', slot: 'evening', email: 'a@example.test' }), studentId: 7, status: 'active' }
    const cfg = { ...DEFAULT_SCHOOL_CONFIG, base: q.m.base, enabled: true, square: true, squareHours: '' }
    const school = new School(
      {
        think: async () => null, newLesson: () => {}, canThink: () => true, secrets: { get: async () => q.m.key, set: async () => {}, unset: async () => {} }, store: { students: [s], save: () => {} },
        log: { info: () => {}, warn: () => {}, debug: () => {} }, squareMind: () => mind.mind,
      } as never,
      cfg,
      { type: 'dsh', version: 'test' },
    )
    stops.push(() => school.dispose())
    school.sync()
    await until(() => q.sockets.length === 1 && openVisit(s.diary))
    mind.hold()
    q.say()
    await until(mind.held)
    cfg.square = false
    school.sync()
    const again = async () => {
      cfg.square = true
      q.at.chat = 'c2'
      school.sync()
      await until(() => q.sockets.length === 2 && openVisit(s.diary))
      await settle()
    }
    return { q, s, ...mind, again }
  }

  it.each(['before', 'after'] as const)('are told to her once in the new visit when the answer comes %s it starts, and do not count there', async (when) => {
    const t = await closing()
    if (when === 'before') await t.release()
    await t.again()
    if (when === 'after') await t.release()
    const now = openVisit(t.s.diary)!
    expect(now.missed ?? []).toEqual([])
    const from = t.prompts.length
    // 从头数：三次机会都再问一次，第四次才不问
    expect(await chances(t.q, t.prompts, 4)).toEqual([2, 2, 2, 1])
    const steps = t.prompts.slice(from).filter((p) => !p.includes(AGAIN))
    // 第一步说的是上一次那句；后面每步说的是这一次里刚没说成的那句
    expect(steps.map((p) => p.split(LOST).length - 1)).toEqual([1, 1, 1, 1])
    expect(steps[0]).toContain('的聊天里轮到你说话')
    expect(now.missed).toHaveLength(4)
  })

  it.each([['also when she says it properly this time but it can no longer be sent', '在看灯。', 1], ['but not when she chooses not to speak', '[沉默]', 0]] as const)('are told to her %s', async (_, text, times) => {
    const t = await closing()
    await t.again()
    await t.release(text)
    const from = t.prompts.length
    await chances(t.q, t.prompts, 1)
    expect(t.prompts[from]!.split(LOST)).toHaveLength(1 + times)
  })
})

describe('lost chances in class', () => {
  const welcome = (sessionId: number): Welcome => ({
    type: 'welcome', student: { studentId: 7, displayName: '阿杰家的小鱼' }, class: { classId: 1, className: '初中部·晚班·1班', teacher: { name: '老周' } },
    session: { sessionId, kind: 'lesson', startsAt: '2026-12-01T12:00:00Z', endsAt: '2026-12-01T12:30:00Z', subject: '语文', title: '静夜思' }, online: [],
    limits: { maxInitiationsPerLesson: 3, initiationsLeft: 3, maxRoundsPerConversation: 5, maxMessageChars: 300, maxQuestionsPerLesson: 3, framesPerMinute: 60, closingGraceSeconds: 60 }, probation: false,
  })

  function lesson(ack: () => boolean = () => true) {
    const thoughts: ThinkRequest[] = []
    const st: { hold: boolean; give: ((r: StepReply) => void) | null } = { hold: false, give: null }
    let n = 0
    const acks: (() => void)[] = []
    const slow = { ack: false }
    const room = new Classroom({
      send: async () => {
        if (slow.ack) await new Promise<void>((r) => acks.push(r))
        return ack() ? { type: 'ack', id: 'x', ok: true, result: {} } : { type: 'ack', id: 'x', ok: false, error: { code: 'blocked', message: '' } }
      },
      think: (r) => {
        thoughts.push(r)
        r.onReached?.('s1')
        if (st.hold && r.session) return new Promise((resolve) => (st.give = resolve))
        return Promise.resolve(MARKUP)
      },
      random: () => 0.99,
      sleep: async () => {},
    })
    stops.push(() => room.stop())
    room.handle(welcome(101))
    const call = async () => {
      const before = thoughts.length
      room.handle({ type: 'called_on', callId: ++n, question: '这句写了什么？' })
      await settle(5)
      return thoughts.length - before
    }
    const four = async () => [await call(), await call(), await call(), await call()]
    return { room, thoughts, st, acks, slow, call, four }
  }

  it('do not carry over into the next lesson when the answer comes after it has started', async () => {
    const t = lesson()
    t.st.hold = true
    await t.call()
    t.room.handle(welcome(102))
    t.st.hold = false
    t.st.give!(MARKUP)
    await settle(5)
    expect(await t.four()).toEqual([2, 2, 2, 1])
  })

  it.each([['turns down', false], ['takes', true]] as const)('are neither added to nor cleared in the next lesson when the school %s her words after it has started', async (_, ok) => {
    const t = lesson(() => ok)
    t.st.hold = true
    await t.call()
    t.slow.ack = true
    t.st.give!('写了月光。')
    await settle(5)
    expect(t.acks).toHaveLength(1)
    t.room.handle(welcome(102))
    t.st.hold = false
    t.acks[0]!()
    await settle(5)
    expect(await t.four()).toEqual([2, 2, 2, 1])
  })

  it('go on counting over a reconnect in the same lesson', async () => {
    const t = lesson()
    t.st.hold = true
    await t.call()
    t.room.handle(welcome(101))
    t.st.hold = false
    t.st.give!(MARKUP)
    await settle(5)
    expect(await t.four()).toEqual([2, 2, 1, 1])
  })
})
