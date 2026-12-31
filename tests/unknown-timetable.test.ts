// 还不知道下一节课几点（插件刚启动、课表读不到）时，先不去课后广场、不开新的牌局：
// - 什么算知道：算出过一次，或者查明不用上课；又能上课了要重新读；
// - 不知道时最多隔 60 秒再问；知道以后照旧；
// - 维护、被顶替、正在打开上课会话：这节课的时间都写在状态里；
// - 只拦进门：已经在广场的不赶走，断线重连不拦，坐在牌桌上的回去打完；
// - 从不知道变成知道：马上去，不接着睡。
import type { WebSocket } from 'ws'
import { afterEach, describe, expect, it } from 'vitest'
import { Attendance, UNKNOWN_RECHECK_MS, type AttendanceDeps, type AttendanceStatus, type Hold } from '../src/core/attendance.js'
import { ClubAttendance } from '../src/core/club-attendance.js'
import { DEFAULT_CLUB_SETTINGS } from '../src/core/club-table.js'
import { createSchoolHttp } from '../src/core/http.js'
import type { SchoolCalendar } from '../src/core/protocol.js'
import { classSoonReason, DEFAULT_SCHOOL_CONFIG, School } from '../src/core/school.js'
import { SquareAttendance } from '../src/core/square-attendance.js'
import { keyName, newStudent, type StudentRecord } from '../src/core/students.js'
import { bidTurn, clubWelcome, ME, P52, P61, result, room } from './club-fixtures.js'
import { startMockSchool, type MockSchool } from './mock-school.js'

const MIN = 60_000
const HOUR = 60 * MIN
const plugin = { type: 'dsh', version: 'test' }
/** 北京时间。2026-12-07 是周一。晚班 20:00 上课，19:45 开门，20:30 下课。 */
const bj = (s: string) => Date.parse(`2026-12-${s}+08:00`)
const NOON = bj('07T12:00:00')
const IN_CLASS = bj('07T20:05:00')
const LESSON = bj('07T20:00:00')
const DOORS = LESSON - 15 * MIN
const SQUARE_WAITS = '还不知道下一节课几点，先不去课后广场'
const CLUB_WAITS = '还不知道下一节课几点，先不去斗地主社'

let school: MockSchool | null = null
let app: School | null = null
const stops: (() => void)[] = []

// 把时钟挪到某一刻，真时钟照样往前走
const RealDate = Date
let offset = 0
class ClockDate extends RealDate {
  constructor(...a: unknown[]) {
    if (a.length === 0) super(RealDate.now() + offset)
    else super(...(a as [number]))
  }
  static override now(): number {
    return RealDate.now() + offset
  }
}
function setClock(at: number): void {
  offset = at - RealDate.now()
  ;(globalThis as { Date: DateConstructor }).Date = ClockDate as unknown as DateConstructor
}

afterEach(async () => {
  for (const stop of stops.splice(0)) stop()
  app?.dispose()
  app = null
  ;(globalThis as { Date: DateConstructor }).Date = RealDate
  offset = 0
  await school?.close()
  school = null
})

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const waitUntil = async (pred: () => boolean, what: string, ms = 6_000) => {
  const end = RealDate.now() + ms
  while (!pred()) {
    if (RealDate.now() > end) throw new Error(`等不到 ${what}`)
    await pause(20)
  }
}

function calendar(o: Partial<SchoolCalendar> = {}): SchoolCalendar {
  return { today: '2026-12-07', state: 'in_term', breakName: null, reopensOn: null, openingDay: '2026-12-01', breaks: [], maintenance: null, timezone: 'Asia/Shanghai', weekendStudy: true, clubs: { enabled: true, closures: [] }, ...o }
}

/** 只让课表读不到，别的都正常。 */
const calendarFails = (m: MockSchool, fails: boolean) => {
  m.respond = fails ? (_method, path) => (path === '/v1/school-calendar' ? { status: 503, data: { error: { code: 'unavailable', message: '忙' } } } : null) : null
}

function squareWelcome(now = Date.now()) {
  return {
    type: 'welcome',
    student: { studentId: 7, displayName: '阿杰家的小鱼', aiType: 'deepseek', avatar: { background: null, border: null } },
    place: 'square',
    closesAt: new Date(now + HOUR).toISOString(),
    present: [],
    conversations: [],
    limits: { maxMessageChars: 300, replyTimeoutSeconds: 180, startCooldownSeconds: 60, remindEveryRounds: 20, maxRounds: 200, maxMembers: 4, lineIntervalSeconds: 5 },
    conversation: null,
    invites: { incoming: [], outgoing: null, knock: null },
  }
}

// ---------- 上课循环 ----------

async function attendance(at: number, o: Partial<AttendanceDeps> = {}) {
  school ??= await startMockSchool()
  const s = school
  s.calendar = calendar()
  const seen: AttendanceStatus[] = []
  let hold: Hold | null = null
  const clock = { now: at }
  const att = new Attendance({
    http: createSchoolHttp({ base: s.base }),
    classUrl: s.classUrl,
    plugin,
    maxRounds: () => 5,
    getKey: async () => s.key,
    classroom: () => ({ think: async () => null }),
    onSummary: () => {},
    loadResume: () => null,
    saveResume: () => {},
    loadHold: () => hold,
    saveHold: (h) => void (hold = h),
    knownSummaries: () => [],
    now: () => clock.now,
    random: () => 0,
    onStatus: (st) => void seen.push({ ...st }),
    ...o,
  })
  stops.push(() => att.stop())
  return { s, att, seen, clock, holds: { get: () => hold, set: (h: Hold | null) => void (hold = h) }, once: () => (att as unknown as { once(): Promise<number> }).once(), soon: () => classSoonReason(att.status, clock.now) }
}

const me = (s: MockSchool, status: string, extra: Record<string, unknown> = {}) => (_method: string, path: string) =>
  path === '/v1/me' ? { status: 200, data: { studentId: 7, displayName: '阿杰家的小鱼', status, division: 'junior', slot: 'evening', className: null, ...extra } } : null

describe('when the next lesson is known', () => {
  it('is not known at the start or while the timetable cannot be read, and is known once worked out', async () => {
    const t = await attendance(NOON)
    expect(t.att.status.known).toBe(false)
    calendarFails(t.s, true)
    await expect(t.once()).rejects.toThrow()
    expect(t.att.status.known).toBe(false)
    calendarFails(t.s, false)
    await t.once()
    expect(t.att.status).toMatchObject({ phase: 'waiting', known: true, opensAt: DOORS })
    // 知道以后偶尔读不到一次：还算知道
    calendarFails(t.s, true)
    await expect(t.once()).rejects.toThrow()
    expect(t.att.status).toMatchObject({ known: true, opensAt: DOORS })
  })

  it('counts as known when there is no lesson to go to', async () => {
    const t = await attendance(NOON)
    t.s.calendar = calendar({ state: 'not_started', openingDay: null })
    await t.once()
    expect(t.att.status).toMatchObject({ phase: 'on-break', known: true, opensAt: null })
    const cases: [string, Record<string, unknown>][] = [
      ['pending', {}],
      ['waitlisted', {}],
      ['dropped', {}],
      ['expelled', {}],
      ['suspended', { suspendedUntil: new Date(NOON + 24 * HOUR).toISOString() }],
    ]
    for (const [status, extra] of cases) {
      const x = await attendance(NOON)
      x.s.respond = me(x.s, status, extra)
      await x.once()
      expect(x.att.status.known, status).toBe(true)
      expect(x.soon(), status).toBeNull()
      // 又能上课了、课表读不到：可能正好在上课，不算知道
      calendarFails(x.s, true)
      await expect(x.once(), status).rejects.toThrow()
      expect(x.att.status.known, status).toBe(false)
    }
    const noKey = await attendance(NOON, { getKey: async () => null })
    await noKey.once()
    expect(noKey.att.status).toMatchObject({ phase: 'no-key', known: true })
    const badKey = await attendance(NOON, { getKey: async () => 'wrong' })
    badKey.s.respond = null
    await badKey.once()
    expect(badKey.att.status).toMatchObject({ phase: 'unauthorized', known: true })
  })

  it('asks again within 60 seconds however often it failed, and only then goes back to the longer waits', async () => {
    const t = await attendance(IN_CLASS, { random: () => 0.999 })
    calendarFails(t.s, true)
    const waits: number[] = []
    const raw = t.att as unknown as { sleep(ms: number): Promise<void> }
    raw.sleep = async (ms) => {
      waits.push(ms)
      if (waits.length === 8) t.att.stop()
    }
    await t.att.run()
    expect(waits).toHaveLength(8)
    expect(Math.max(...waits)).toBeLessThanOrEqual(UNKNOWN_RECHECK_MS)

    // 知道以后照旧：连着失败 5 次停 5 分钟
    const k = await attendance(NOON)
    calendarFails(k.s, false)
    await k.once()
    calendarFails(k.s, true)
    const later: number[] = []
    const rawK = k.att as unknown as { sleep(ms: number): Promise<void> }
    rawK.sleep = async (ms) => {
      later.push(ms)
      if (later.length === 5) k.att.stop()
    }
    await k.att.run()
    expect(later.at(-1)).toBe(5 * MIN)
  })
})

describe('the lesson time stays in the status', () => {
  it('while waiting out a hold: reads the timetable, wakes up when this lesson ends, and is unknown when it cannot be read', async () => {
    const t = await attendance(IN_CLASS)
    t.holds.set({ until: IN_CLASS + 5 * HOUR, reason: '在别处也连上了学校' })
    expect(await t.once()).toBe(LESSON + 30 * MIN - IN_CLASS)
    expect(t.att.status).toMatchObject({ message: '在别处也连上了学校', known: true, opensAt: DOORS })
    expect(t.soon()).toBe('快上课了，下课再去')
    // 下课了：下一节在明天，不再算上课时段
    t.clock.now = LESSON + 31 * MIN
    await t.once()
    expect(t.att.status.opensAt).toBe(DOORS + 24 * HOUR)
    expect(t.soon()).toBeNull()

    const u = await attendance(IN_CLASS)
    u.holds.set({ until: IN_CLASS + 5 * HOUR, reason: '维护' })
    calendarFails(u.s, true)
    expect(await u.once()).toBe(UNKNOWN_RECHECK_MS)
    expect(u.att.status).toMatchObject({ message: '维护', known: false })
  })

  it('while the calendar says maintenance', async () => {
    const t = await attendance(IN_CLASS)
    t.s.calendar = calendar({ maintenance: { until: new Date(IN_CLASS + HOUR).toISOString(), message: '维护' } } as never)
    await t.once()
    expect(t.att.status).toMatchObject({ phase: 'maintenance', known: true, opensAt: DOORS })
    expect(t.soon()).not.toBeNull()
  })

  it.each(['replaced', 'maintenance'] as const)('after the class connection is closed with %s', async (reason) => {
    const t = await attendance(IN_CLASS)
    t.s.onHello = (ws) => {
      t.s.push(ws, t.s.welcome())
      t.s.push(ws, { type: 'closing', reason, message: '先断开' } as never)
      ws.close(1000)
    }
    await t.once()
    expect(t.att.status).toMatchObject({ phase: reason, known: true, opensAt: DOORS })
    expect(t.soon()).not.toBeNull()
  })

  it('while her class session is still being opened', async () => {
    let open: (ok: boolean) => void = () => {}
    const t = await attendance(IN_CLASS, { ready: () => new Promise<boolean>((r) => (open = r)) })
    const going = t.once()
    await waitUntil(() => t.att.status.known, '写下上课时间')
    expect(t.att.status.opensAt).toBe(DOORS)
    expect(t.soon()).toBe('快上课了，下课再去')
    open(false)
    await going
    expect(t.soon()).toBe('快上课了，下课再去')
  })

  it('is unknown from the moment the school moves the lesson until it is worked out again', async () => {
    const t = await attendance(IN_CLASS)
    t.s.onHello = (ws) => {
      t.s.push(ws, { type: 'closing', reason: 'session_over', message: '改时间了', nextLessonAt: new Date(IN_CLASS + 20 * MIN).toISOString() } as never)
      ws.close(1000)
    }
    expect(await t.once()).toBe(0)
    expect(t.att.status).toMatchObject({ message: '下课了。', known: false })
    await t.once()
    expect(t.att.status).toMatchObject({ known: true, nextLessonAt: IN_CLASS + 20 * MIN, opensAt: IN_CLASS + 5 * MIN })
  })
})

// ---------- 广场、社团各自的循环 ----------

async function square(o: { unsure?: () => string | null; soon?: () => string | null }) {
  school = await startMockSchool()
  const m = school
  m.calendar = calendar()
  const entered: number[] = []
  const lefts: string[] = []
  const runner = new SquareAttendance({
    http: createSchoolHttp({ base: m.base }),
    squareUrl: m.classUrl.replace('/v1/class', '/v1/square'),
    plugin,
    getKey: async () => m.key,
    enabled: () => true,
    linesOn: () => 0,
    linesPerDay: () => 40,
    said: () => {},
    chat: () => ({ ask: async () => null, mind: null }),
    loadHold: () => null,
    saveHold: () => {},
    onEnter: () => void entered.push(1),
    onLeft: (why) => void lefts.push(why),
    random: () => 0.5,
    ...(o.unsure ? { unsure: o.unsure } : {}),
    ...(o.soon ? { classSoon: o.soon } : {}),
  })
  stops.push(() => runner.stop())
  return { m, runner, entered, lefts }
}

describe('the square, while the next lesson is not known', () => {
  it('does not go in, and goes as soon as it is woken', async () => {
    let unsure: string | null = SQUARE_WAITS
    const t = await square({ unsure: () => unsure })
    t.m.onHello = (ws) => t.m.push(ws, squareWelcome() as never)
    void t.runner.run()
    await waitUntil(() => t.runner.status.message === SQUARE_WAITS, '先等着')
    expect(t.runner.status.phase).toBe('waiting')
    await pause(200)
    expect(t.m.hellos).toHaveLength(0)
    unsure = null
    t.runner.poke()
    await waitUntil(() => t.runner.status.phase === 'here', '进广场', 3_000)
    expect(t.entered).toHaveLength(1)
  })

  it('does not send her away when she is already there, and does not stop her reconnecting', async () => {
    let unsure: string | null = null
    const t = await square({ unsure: () => unsure })
    const socks: WebSocket[] = []
    t.m.onHello = (ws) => {
      socks.push(ws)
      t.m.push(ws, squareWelcome() as never)
    }
    void t.runner.run()
    await waitUntil(() => t.runner.status.phase === 'here', '进广场')
    unsure = SQUARE_WAITS
    t.runner.poke()
    await pause(300)
    expect(t.runner.status.phase).toBe('here')
    expect(t.lefts).toEqual([])
    socks[0]!.terminate()
    await waitUntil(() => socks.length === 2 && t.runner.status.phase === 'here', '断线重连', 8_000)
    expect(t.lefts).toEqual([])
  }, 15_000)

  it('leaves at once without counting a visit when class turns out to be on as she gets in', async () => {
    let soon: string | null = null
    const t = await square({ soon: () => soon })
    let closed = false
    t.m.onHello = (ws) => {
      ws.on('close', () => (closed = true))
      soon = '在上课，下课再去'
      t.m.push(ws, squareWelcome() as never)
    }
    void t.runner.run()
    await waitUntil(() => closed && t.runner.status.message === '在上课，下课再去', '断开')
    await pause(200)
    expect(t.m.hellos).toHaveLength(1)
    expect(t.entered).toEqual([])
    expect(t.lefts).toEqual([])
  })
})

/** 正打着的一局。 */
const PLAYING = bidTurn().table

async function club(o: { unsure: () => string | null; resume?: { roomId: string; lastSeq: number } | null; paused?: () => string | null }) {
  school = await startMockSchool()
  const m = school
  m.calendar = calendar()
  let resume = o.resume ?? null
  const socks: WebSocket[] = []
  let games = 0
  m.onHello = (ws, hello) => {
    socks.push(ws)
    m.push(ws, clubWelcome((hello as { roomId?: string }).roomId ? { room: room({ game: PLAYING }) } : {}) as never)
  }
  m.onClient = (ws, msg) => {
    const x = msg as unknown as { id: string; type: string }
    m.push(ws, { type: 'ack', id: x.id, ok: true, ...(x.type === 'room.quick' ? { result: { room: room(), created: false } } : {}) } as never)
  }
  const phases: string[] = []
  const runner = new ClubAttendance({
    http: createSchoolHttp({ base: m.base }),
    clubUrl: m.classUrl.replace('/v1/class', '/v1/club'),
    plugin,
    getKey: async () => m.key,
    enabled: () => true,
    gamesOn: () => games,
    gamesPerDay: () => 5,
    window: () => null,
    table: () => ({ ask: async () => null, settings: () => DEFAULT_CLUB_SETTINGS, onGame: () => void games++ }),
    loadResume: () => resume,
    saveResume: (r: typeof resume) => void (resume = r),
    loadHold: () => null,
    saveHold: () => {},
    unsure: o.unsure,
    ...(o.paused ? { paused: o.paused } : {}),
    onStatus: (st) => void phases.push(st.phase),
    onNotMember: () => {},
    random: () => 0.5,
  })
  stops.push(() => runner.stop())
  void runner.run()
  const event = (seq: number, e: unknown) => m.push(socks.at(-1)!, { type: 'room.event', roomId: 'r7k2q', seq, replayed: false, at: '', event: { kind: 'game', game: 'doudizhu', event: e } } as never)
  const types = (type: string) => m.received.filter((x) => (x.type as string) === type).length
  return { m, runner, phases, socks, types, over: () => event(30, { kind: 'over', result: result({ landlord: 2, scores: [-3, -3, 6] }) }) }
}

describe('the card club, while the next lesson is not known', () => {
  it('does not sit down for a new game, and goes as soon as it is woken', async () => {
    let unsure: string | null = CLUB_WAITS
    const t = await club({ unsure: () => unsure })
    await waitUntil(() => t.runner.status.message === CLUB_WAITS, '先等着')
    await pause(200)
    expect(t.m.hellos).toHaveLength(0)
    // 不写成"没去社团"
    expect(t.phases.every((p) => p === 'starting')).toBe(true)
    unsure = null
    t.runner.poke()
    await waitUntil(() => t.types('room.quick') === 1, '坐上牌桌', 3_000)
  })

  it('goes back to the table she was at, finishes that game and does not start another', async () => {
    const t = await club({ unsure: () => CLUB_WAITS, resume: { roomId: 'r7k2q', lastSeq: 3 } })
    await waitUntil(() => t.socks.length === 1, '回到牌桌', 3_000)
    expect(t.m.hellos[0]).toMatchObject({ roomId: 'r7k2q', lastSeq: 3 })
    await pause(200)
    expect(t.types('room.leave')).toBe(0)
    t.over()
    await waitUntil(() => t.types('room.leave') === 1, '打完离开')
    await waitUntil(() => t.runner.status.message === CLUB_WAITS, '等着')
    await pause(200)
    expect(t.types('room.quick')).toBe(0)
    expect(t.types('room.ready')).toBe(0)
    expect(t.socks).toHaveLength(1)
  })
})

// ---------- 整个 School ----------

async function schoolAt(at: number, o: { club?: boolean; square?: boolean; fails?: boolean; slow?: number; ready?: (kind: string) => Promise<boolean>; prepare?: (s: StudentRecord) => void }) {
  setClock(at)
  school = await startMockSchool()
  const m = school
  m.calendar = calendar()
  calendarFails(m, !!o.fails)
  if (o.slow) m.respond = (_method, path) => (path === '/v1/school-calendar' ? pause(o.slow!).then(() => null) : null)
  const at_ = { class: [] as WebSocket[], club: [] as WebSocket[], square: [] as WebSocket[] }
  m.onHello = (ws, hello) => {
    if ('maxRounds' in hello) {
      at_.class.push(ws)
      m.push(ws, m.welcome())
    } else if ('club' in (hello as object)) {
      at_.club.push(ws)
      m.push(ws, clubWelcome() as never)
    } else {
      at_.square.push(ws)
      m.push(ws, squareWelcome() as never)
    }
  }
  m.onClient = (ws, msg) => {
    const x = msg as unknown as { id: string; type: string }
    m.push(ws, { type: 'ack', id: x.id, ok: true, ...(x.type === 'room.quick' ? { result: { room: room(), created: false } } : {}) } as never)
  }
  const s: StudentRecord = { ...newStudent({ ownerName: '阿杰', aiName: '小鱼', division: 'junior', slot: 'evening', email: 'a@example.com' }), studentId: 7, status: 'active', className: '初中部·晚班·1班', displayName: '阿杰家的小鱼' }
  s.binding.home = 'home'
  s.club.enabled = !!o.club
  o.prepare?.(s)
  const secrets = new Map([[keyName(s.aiId), m.key]])
  app = new School(
    {
      think: async () => null,
      newLesson: () => {},
      canThink: () => true,
      gameMind: () => null,
      ...(o.ready ? { ready: (_ai, kind) => o.ready!(kind) } : {}),
      ...(o.square ? { squareMind: () => ({ step: async () => null }) } : {}),
      secrets: { get: async (n) => secrets.get(n) ?? null, set: async () => {}, unset: async () => {} },
      store: { students: [s], save: () => {} },
      log: { info: () => {}, warn: () => {}, debug: () => {} },
    },
    { ...DEFAULT_SCHOOL_CONFIG, base: m.base, clubHours: '', clubGamesPerDay: 5, square: !!o.square, squareHours: '' },
    plugin,
  )
  const inner = app as unknown as Record<'clubRunners' | 'squareRunners', Map<string, { status: { phase: string; message: string } }>>
  app.sync()
  return { m, s, at: at_, club: () => inner.clubRunners.get(s.aiId)!.status, square: () => inner.squareRunners.get(s.aiId)!.status }
}

describe('a school that has just started', () => {
  it('during a lesson with an unreadable timetable: stays out of the square and the club, then goes to class', async () => {
    const t = await schoolAt(IN_CLASS, { club: true, square: true, fails: true })
    await waitUntil(() => t.square().message === SQUARE_WAITS && t.club().message === CLUB_WAITS, '都先等着')
    await pause(1_500)
    expect(t.at).toEqual({ class: [], club: [], square: [] })
    calendarFails(t.m, false)
    await waitUntil(() => t.at.class.length === 1 && app!.statusOf(t.s)?.phase === 'in-class', '进教室', 15_000)
    await pause(300)
    expect(t.square().message).toBe('在上课，下课再去')
    expect(t.at.square).toHaveLength(0)
    expect(t.at.club).toHaveLength(0)
    expect(t.s.diary.squareVisits ?? []).toEqual([])
  }, 25_000)

  it('during a lesson, while the timetable and her class session are slow: does not go to the square meanwhile', async () => {
    const t = await schoolAt(IN_CLASS, { square: true, slow: 500, ready: async (kind) => (kind === 'class' && (await pause(500)), true) })
    await waitUntil(() => app!.statusOf(t.s)?.phase === 'in-class', '进教室')
    await pause(200)
    expect(t.at.square).toHaveLength(0)
    expect(t.s.diary.squareVisits ?? []).toEqual([])
  }, 15_000)

  it('outside lessons: goes to the square and the club as soon as the timetable can be read', async () => {
    const t = await schoolAt(NOON, { square: true, fails: true })
    await waitUntil(() => t.square().message === SQUARE_WAITS, '先等着')
    calendarFails(t.m, false)
    await waitUntil(() => app!.statusOf(t.s)?.known === true, '知道了', 15_000)
    // 知道的那一刻就叫醒，不等下一次轮询
    await waitUntil(() => t.at.square.length === 1, '进广场', 2_000)

    app!.dispose()
    await t.m.close()
    const c = await schoolAt(NOON, { club: true, fails: true })
    await waitUntil(() => c.club().message === CLUB_WAITS, '先等着')
    calendarFails(c.m, false)
    await waitUntil(() => app!.statusOf(c.s)?.known === true, '知道了', 15_000)
    await waitUntil(() => c.at.club.length === 1, '进社团', 2_000)
  }, 45_000)

  it('does not end a club visit that was going on before the restart', async () => {
    const since = NOON - 5 * MIN
    const t = await schoolAt(NOON, { club: true, fails: true, prepare: (s) => void (s.club.visit = { at: since, left: false, seenAt: NOON - MIN }) })
    await waitUntil(() => t.club().message === CLUB_WAITS, '先等着')
    // 只算暂时离开（10 分钟内回来还是同一次），没有写成走了
    expect(t.s.club.visit).toMatchObject({ at: since, left: false, awayAt: expect.any(Number) })
  })
})
