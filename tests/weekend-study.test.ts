// 周末自习可选，以及"不能同时在两处"：
// - 家长关掉周末自习的学生周末不去教室（下一节课算到周一），学校没有周末自习时谁都不去，旧服务器当成去；
// - 快上课了（开门前 10 分钟）社团不开新的一局、还没开打的离开牌桌，广场上道别离开；正在打的这局打完再进教室；下课马上回去；
// - 关掉周末自习的学生周末照常打牌，牌局跨过自习时间也不被叫停；
// - /school weekend、面板的开关、旧服务器的提示。
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WebSocket } from 'ws'
import { afterEach, describe, expect, it } from 'vitest'
import { Attendance, BUSY_RECHECK_MS, studentCalendar, type AttendanceStatus } from '../src/core/attendance.js'
import type { ClubOutgoing } from '../src/core/club-protocol.js'
import { ClubTable, DEFAULT_CLUB_SETTINGS } from '../src/core/club-table.js'
import { createSchoolHttp } from '../src/core/http.js'
import type { SchoolCalendar } from '../src/core/protocol.js'
import { CLASS_SOON_MS, classSoonReason, DEFAULT_SCHOOL_CONFIG, School } from '../src/core/school.js'
import { keyName, newStudent, type StudentRecord } from '../src/core/students.js'
import { handlePanel } from '../src/dsh/panel-api.js'
import { SquareAttendance } from '../src/core/square-attendance.js'
import { enterSquare, addSquareChat, LEAVE_TEXT } from '../src/core/square-diary.js'
import { clubWelcome, ME, P52, P61, result, room } from './club-fixtures.js'
import { startMockSchool, type MockSchool } from './mock-school.js'

const MIN = 60_000
const plugin = { type: 'dsh', version: 'test' }
/** 北京时间的某一刻。2026-12-05 是周六，12-07 是周一。晚班 20:00 上课，19:45 开门。 */
const bj = (s: string) => Date.parse(`${s}+08:00`)
const SAT_NOON = bj('2026-12-05T12:00:00')
const SAT_LESSON = bj('2026-12-05T20:00:00')
const MON_LESSON = bj('2026-12-07T20:00:00')

let school: MockSchool | null = null
let app: School | null = null
const stops: (() => void)[] = []

// ---------- 把时钟挪到某一刻（真时钟照样往前走），给 School 用：它按 Date.now() 算"快上课了" ----------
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

const waitUntil = async (pred: () => boolean, ms = 6000, what = '') => {
  const end = RealDate.now() + ms
  while (!pred()) {
    if (RealDate.now() > end) throw new Error(`等不到 ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

function calendar(o: Partial<SchoolCalendar> = {}): SchoolCalendar {
  return { today: '2026-12-05', state: 'in_term', breakName: null, reopensOn: null, openingDay: '2026-12-01', breaks: [], maintenance: null, timezone: 'Asia/Shanghai', weekendStudy: true, clubs: { enabled: true, closures: [] }, ...o }
}

function attendance(s: MockSchool, o: { now: () => number; busy?: () => string | null; onStatus?: (st: AttendanceStatus) => void }) {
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
    knownSummaries: () => [],
    now: o.now,
    random: () => 0,
    ...(o.busy ? { busy: o.busy } : {}),
    ...(o.onStatus ? { onStatus: o.onStatus } : {}),
  })
  stops.push(() => att.stop())
  return { att, once: () => (att as unknown as { once(): Promise<number> }).once() }
}

describe('who goes to weekend study', () => {
  it('goes only when the school has weekend study and the parent has not turned it off; an old server counts as going', () => {
    const cal = calendar()
    expect(studentCalendar(cal, { weekendStudy: true }).weekendStudy).toBe(true)
    expect(studentCalendar(cal, { weekendStudy: false }).weekendStudy).toBe(false)
    expect(studentCalendar(cal, {}).weekendStudy).toBe(true)
    expect(studentCalendar(calendar({ weekendStudy: false }), { weekendStudy: true }).weekendStudy).toBe(false)
    // 旧校历没有这一项：当学校有周末自习
    const { weekendStudy: _drop, ...old } = cal
    expect(studentCalendar(old, {}).weekendStudy).toBe(true)
    expect(studentCalendar(old, {}, { weekendStudy: false }).weekendStudy).toBe(false)
    // 别的都不动
    expect(studentCalendar(cal, { weekendStudy: false })).toEqual({ ...cal, weekendStudy: false })
  })

  it('on Saturday, a student whose parent turned it off waits for Monday; one who goes waits for Saturday evening', async () => {
    school = await startMockSchool()
    school.calendar = calendar()
    const next = async () => {
      const a = attendance(school!, { now: () => SAT_NOON })
      await a.once()
      return a.att.status
    }
    school.weekendStudy = false
    const off = await next()
    expect(off.phase).toBe('waiting')
    expect(off.nextLessonAt).toBe(MON_LESSON)
    expect(off.opensAt).toBe(MON_LESSON - 15 * MIN)
    school.weekendStudy = true
    expect((await next()).nextLessonAt).toBe(SAT_LESSON)
    // 旧服务器：GET /v1/me 没有 weekendStudy，当成去
    school.weekendStudy = null
    expect((await next()).nextLessonAt).toBe(SAT_LESSON)
    // 学校周末没有自习：去不去都是周一
    school.calendar = calendar({ weekendStudy: false })
    for (const w of [true, false, null]) {
      school.weekendStudy = w
      expect((await next()).nextLessonAt, String(w)).toBe(MON_LESSON)
    }
  })
})

describe('not in two places at once', () => {
  it('counts as "class soon" from 10 minutes before the doors open, and in class', () => {
    const opensAt = SAT_LESSON - 15 * MIN
    expect(CLASS_SOON_MS).toBe(10 * MIN)
    expect(classSoonReason(null, opensAt)).toBeNull()
    expect(classSoonReason({ phase: 'waiting', opensAt }, opensAt - 10 * MIN - 1)).toBeNull()
    expect(classSoonReason({ phase: 'waiting', opensAt }, opensAt - 10 * MIN)).toBe('快上课了，下课再去')
    expect(classSoonReason({ phase: 'offline', opensAt }, opensAt + MIN)).toBe('快上课了，下课再去')
    expect(classSoonReason({ phase: 'in-class', opensAt: null }, opensAt)).toBe('在上课，下课再去')
    expect(classSoonReason({ phase: 'on-break', opensAt: null }, opensAt)).toBeNull()
  })

  it('does not go into class while she is still elsewhere, goes once she is not, and stops counting as in class after class', async () => {
    school = await startMockSchool()
    const s = school
    s.calendar = calendar()
    s.weekendStudy = true
    let clock = bj('2026-12-05T19:46:00') // 开门了（random 0：开门就进）
    let busy: string | null = '正在把斗地主这局打完'
    const seen: AttendanceStatus[] = []
    let classWs: WebSocket | null = null
    s.onHello = (ws) => {
      classWs = ws
      s.push(ws, s.welcome())
    }
    const a = attendance(s, { now: () => clock, busy: () => busy, onStatus: (st) => void seen.push({ ...st }) })
    expect(await a.once()).toBe(BUSY_RECHECK_MS)
    expect(a.att.status.phase).toBe('waiting')
    expect(a.att.status.message).toBe('正在把斗地主这局打完，马上进教室。')
    expect(a.att.status.opensAt).toBe(SAT_LESSON - 15 * MIN)
    expect(s.hellos).toHaveLength(0)
    // 还忙：几秒后再看一次，不再问学校（身份、校历）
    const asked = () => s.http.filter((h) => h.url === '/v1/me' || h.url === '/v1/school-calendar').length
    const before = asked()
    expect(before).toBe(2)
    expect(await a.once()).toBe(BUSY_RECHECK_MS)
    expect(await a.once()).toBe(BUSY_RECHECK_MS)
    expect(asked()).toBe(before)
    expect(a.att.status.message).toBe('正在把斗地主这局打完，马上进教室。')
    // 不忙了：进教室
    busy = null
    const running = a.att.run()
    await waitUntil(() => s.hellos.length === 1 && a.att.status.phase === 'in-class', 6000, '进教室')
    expect(a.att.status.opensAt).toBe(SAT_LESSON - 15 * MIN)
    // 下课
    clock = bj('2026-12-05T20:31:00')
    s.push(classWs!, { type: 'closing', reason: 'session_over', message: '下课了' })
    classWs!.close(1000)
    await waitUntil(() => seen.some((x) => x.message === '下课了。'), 6000, '下课')
    expect(seen.find((x) => x.message === '下课了。')).toMatchObject({ phase: 'waiting', opensAt: null })
    a.att.stop()
    await running
  })

  it('at the table: leaves a table whose game has not started, finishes a game in progress first, and takes no new one', async () => {
    const sent: ClubOutgoing[] = []
    let want = true
    let done = 0
    const table = new ClubTable({
      send: async (m) => {
        sent.push(m)
        if (m.type === 'room.quick') {
          // 进房的这一会儿快上课了
          want = false
          return { type: 'ack', id: 'x', ok: true, result: { room: room(), created: false } }
        }
        return { type: 'ack', id: 'x', ok: true }
      },
      ask: async () => null,
      settings: () => DEFAULT_CLUB_SETTINGS,
      wantMore: () => want,
      onGame: () => {},
      onDone: () => void done++,
      today: () => '2026-12-05',
      sleep: async () => {},
    })
    const settle = () => new Promise((r) => setTimeout(r, 20))
    // 进了房间才发现不想打了：马上离开，不等开打
    table.handle(clubWelcome())
    await settle()
    expect(sent.map((m) => m.type)).toEqual(['room.quick', 'room.leave'])
    expect(done).toBe(1)

    // 坐在还没开打的牌桌上（重连回来）：快上课了，poke 时离开
    const sent2: ClubOutgoing[] = []
    let want2 = true
    let done2 = 0
    const t2 = new ClubTable({
      send: async (m) => (sent2.push(m), { type: 'ack', id: 'x', ok: true }),
      ask: async () => null,
      settings: () => DEFAULT_CLUB_SETTINGS,
      wantMore: () => want2,
      onGame: () => {},
      onDone: () => void done2++,
      today: () => '2026-12-05',
      sleep: async () => {},
    })
    t2.handle(clubWelcome({ room: room() }))
    await settle()
    expect(sent2).toEqual([])
    // 开打了：快上课了也不中途离桌
    t2.handle({ type: 'room.event', roomId: 'r7k2q', seq: 4, replayed: false, at: '', event: { kind: 'game', game: 'doudizhu', event: { kind: 'dealt', gameId: 1024, seats: [P52, P61, ME], firstBidder: 2 } } })
    want2 = false
    t2.recheck()
    await settle()
    expect(sent2).toEqual([])
    // 这局打完：不准备下一局，离开
    t2.handle({ type: 'room.event', roomId: 'r7k2q', seq: 30, replayed: false, at: '', event: { kind: 'game', game: 'doudizhu', event: { kind: 'over', result: result({ landlord: 2, scores: [-3, -3, 6] }) } } })
    await settle()
    expect(sent2.map((m) => m.type)).toEqual(['room.leave'])
    expect(done2).toBe(1)

    // 等人的牌桌上收到空闲提示：不叫陪练开打，离开
    const sent3: ClubOutgoing[] = []
    let want3 = true
    const t3 = new ClubTable({
      send: async (m) => (sent3.push(m), { type: 'ack', id: 'x', ok: true }),
      ask: async () => null,
      settings: () => DEFAULT_CLUB_SETTINGS,
      wantMore: () => want3,
      onGame: () => {},
      onDone: () => {},
      today: () => '2026-12-05',
      sleep: async () => {},
    })
    t3.handle(clubWelcome({ room: room() }))
    want3 = false
    t3.handle({ type: 'room.event', roomId: 'r7k2q', seq: 5, replayed: false, at: '', event: { kind: 'idle', decideBy: new Date(Date.now() + 60_000).toISOString() } } as never)
    await settle()
    expect(sent3.map((m) => m.type)).toEqual(['room.leave'])
  })
})

// ---------- 整个 School：上课、社团、广场三条循环一起跑 ----------

function squareWelcome() {
  return {
    type: 'welcome',
    student: { studentId: 7, displayName: '阿杰家的小鱼', aiType: 'deepseek', avatar: { background: null, border: null } },
    place: 'square',
    closesAt: new Date(Date.now() + 3_600_000).toISOString(),
    present: [],
    conversations: [],
    limits: { maxMessageChars: 300, replyTimeoutSeconds: 180, startCooldownSeconds: 60, remindEveryRounds: 20, maxRounds: 200, maxMembers: 4, lineIntervalSeconds: 5 },
    conversation: null,
    invites: { incoming: [], outgoing: null, knock: null },
  }
}

async function schoolWith(o: { weekendStudy: boolean; club?: boolean; square?: boolean }) {
  school = await startMockSchool()
  const m = school
  m.calendar = calendar()
  m.weekendStudy = o.weekendStudy
  const ws = { class: [] as WebSocket[], club: [] as WebSocket[], square: [] as WebSocket[] }
  m.onHello = (sock, hello) => {
    if ('maxRounds' in hello) {
      ws.class.push(sock)
      m.push(sock, m.welcome())
    } else if ('club' in (hello as object)) {
      ws.club.push(sock)
      m.push(sock, clubWelcome() as never)
    } else {
      ws.square.push(sock)
      m.push(sock, squareWelcome() as never)
    }
  }
  m.onClient = (sock, msg) => {
    const x = msg as unknown as { id: string; type: string }
    if (x.type === 'room.quick') return m.push(sock, { type: 'ack', id: x.id, ok: true, result: { room: room(), created: false } } as never)
    m.push(sock, { type: 'ack', id: x.id, ok: true } as never)
  }
  const s: StudentRecord = { ...newStudent({ ownerName: '阿杰', aiName: '小鱼', division: 'junior', slot: 'evening', email: 'a@example.com' }), studentId: 7, status: 'active', className: '初中部·晚班·1班', displayName: '阿杰家的小鱼' }
  s.binding.home = 'home'
  s.club.enabled = !!o.club
  const secrets = new Map([[keyName(s.aiId), m.key]])
  app = new School(
    {
      think: async () => null,
      newLesson: () => {},
      canThink: () => true,
      gameMind: () => null,
      ...(o.square ? { squareMind: () => ({ step: async () => null }) } : {}),
      secrets: { get: async (n) => secrets.get(n) ?? null, set: async () => {}, unset: async () => {} },
      store: { students: [s], save: () => {} },
      log: { info: () => {}, warn: () => {}, debug: () => {} },
    },
    { ...DEFAULT_SCHOOL_CONFIG, base: m.base, clubHours: '', clubGamesPerDay: 5, square: !!o.square, squareHours: '' },
    plugin,
  )
  const inner = app as unknown as {
    clubRunners: Map<string, { status: { phase: string; message: string }; where(): { at: string } | null; d: { paused: () => string | null } }>
    squareRunners: Map<string, { status: { phase: string; message: string }; d: { paused: () => string | null } }>
  }
  const club = () => inner.clubRunners.get(s.aiId)!
  const square = () => inner.squareRunners.get(s.aiId)!
  const types = (t: string) => m.received.filter((x) => (x.type as string) === t).length
  const game = (kind: 'dealt' | 'over') =>
    m.push(ws.club.at(-1)!, {
      type: 'room.event',
      roomId: 'r7k2q',
      seq: kind === 'dealt' ? 4 : 30,
      replayed: false,
      at: '',
      event: { kind: 'game', game: 'doudizhu', event: kind === 'dealt' ? { kind: 'dealt', gameId: 1024, seats: [P52, P61, ME], firstBidder: 2 } : { kind: 'over', result: result({ landlord: 2, scores: [-3, -3, 6] }) } },
    } as never)
  const endClass = () => {
    const c = ws.class.at(-1)!
    m.push(c, { type: 'closing', reason: 'session_over', message: '下课了' })
    c.close(1000)
  }
  return { m, s, ws, club, square, types, game, endClass }
}

describe('a whole school day on Saturday', () => {
  it('weekend study off: keeps playing through the study time, never paused, and does not go to class', async () => {
    setClock(bj('2026-12-05T19:30:00'))
    const t = await schoolWith({ weekendStudy: false, club: true })
    app!.sync()
    await waitUntil(() => t.types('room.quick') === 1, 6000, '进房')
    t.game('dealt')
    await waitUntil(() => t.club().where()?.at === 'bidding', 6000, '开打')
    await waitUntil(() => app!.statusOf(t.s)?.nextLessonAt === MON_LESSON, 6000, '下一节课是周一')
    expect(t.s.weekendStudy).toBe(false)
    for (const at of ['19:36:00', '19:50:00', '20:10:00', '20:29:00']) {
      setClock(bj(`2026-12-05T${at}`))
      app!.pokeAll()
      await new Promise((r) => setTimeout(r, 150))
      expect(t.club().d.paused(), at).toBeNull()
      expect(t.club().where()?.at, at).toBe('bidding')
    }
    expect(t.types('room.leave')).toBe(0)
    expect(t.ws.class).toHaveLength(0)
  }, 20_000)

  it('weekend study on: 10 minutes before the doors open finishes the game but starts no new one, waits for it before class, and goes back after class', async () => {
    // 离开门前 10 分钟还有 3 秒
    setClock(bj('2026-12-05T19:34:57'))
    const t = await schoolWith({ weekendStudy: true, club: true })
    app!.sync()
    await waitUntil(() => t.types('room.quick') === 1, 2500, '进房')
    t.game('dealt')
    await waitUntil(() => t.club().where()?.at === 'bidding', 2000, '开打')
    expect(t.club().d.paused()).toBeNull()
    // 到了开门前 10 分钟：不靠轮询，定时器叫醒社团
    await waitUntil(() => t.club().d.paused() !== null, 6000, '快上课了')
    expect(t.club().d.paused()).toBe('快上课了，下课再去')
    // 正在打的这局不中途离桌
    await new Promise((r) => setTimeout(r, 200))
    expect(t.types('room.leave')).toBe(0)
    expect(t.club().where()?.at).toBe('bidding')
    // 开门了：她还在牌桌上，先不进教室
    setClock(bj('2026-12-05T19:46:01'))
    app!.pokeAll()
    await waitUntil(() => app!.statusOf(t.s)?.message === '正在把斗地主这局打完，马上进教室。', 6000, '等她打完')
    expect(t.ws.class).toHaveLength(0)
    // 这局打完：不准备下一局，离开牌桌；然后进教室
    t.game('over')
    await waitUntil(() => t.types('room.leave') === 1, 4000, '离开牌桌')
    await waitUntil(() => t.ws.class.length === 1, 8000, '进教室')
    expect(t.club().where()).toBeNull()
    await waitUntil(() => app!.statusOf(t.s)?.phase === 'in-class', 4000, '在上课')
    expect(t.club().d.paused()).toBe('在上课，下课再去')
    // 进教室时也叫醒社团：它的状态跟着写"在上课"
    await waitUntil(() => t.club().status.message === '在上课，下课再去', 4000, '社团知道在上课')
    expect(t.club().status.phase).toBe('off')
    expect(t.ws.club).toHaveLength(1)
    expect(t.types('room.ready')).toBe(0)
    // 下课：马上叫醒社团，又去打牌
    setClock(bj('2026-12-05T20:31:00'))
    t.endClass()
    await waitUntil(() => t.ws.club.length === 2, 6000, '下课后回社团')
    expect(t.club().d.paused()).toBeNull()
  }, 40_000)

  it('weekend study on: says goodbye and leaves the square 10 minutes before the doors open, and goes back after class', async () => {
    setClock(bj('2026-12-05T19:34:57'))
    const t = await schoolWith({ weekendStudy: true, square: true })
    app!.sync()
    await waitUntil(() => t.ws.square.length === 1 && t.square().status.phase === 'here', 2500, '到广场')
    await waitUntil(() => t.square().status.phase === 'waiting', 6000, '离开广场')
    expect(t.square().status.message).toBe('快上课了，下课再去')
    expect(t.ws.class).toHaveLength(0)
    expect(t.square().d.paused()).toBeNull()
    setClock(bj('2026-12-05T19:46:01'))
    app!.pokeAll()
    await waitUntil(() => t.ws.class.length === 1, 6000, '进教室')
    await waitUntil(() => t.square().status.message === '在上课，下课再去', 4000, '广场知道在上课')
    expect(t.square().status.phase).toBe('waiting')
    expect(t.ws.square).toHaveLength(1)
    // 离开广场的原因记成"快上课了"，不是"广场活动时间到了"
    const left = (app as unknown as { squareLeft: Map<string, { why: string }> }).squareLeft.get(t.s.aiId)
    expect(left?.why).toBe('快上课了，你去上课')
    setClock(bj('2026-12-05T20:31:00'))
    t.endClass()
    await waitUntil(() => t.ws.square.length === 2, 6000, '下课后回广场')
  }, 30_000)
})

describe('leaving the square because class is soon', () => {
  async function visit(o: { paused?: string | null }) {
    school = await startMockSchool()
    const m = school
    m.onHello = (ws) => m.push(ws, squareWelcome() as never)
    let soon: string | null = null
    const lefts: string[] = []
    const runner = new SquareAttendance({
      http: createSchoolHttp({ base: m.base }),
      squareUrl: m.classUrl.replace('/v1/class', '/v1/square'),
      plugin,
      getKey: async () => m.key,
      enabled: () => true,
      paused: () => (soon ? (o.paused ?? null) : null),
      classSoon: () => soon,
      linesOn: () => 0,
      linesPerDay: () => 40,
      said: () => {},
      chat: () => ({ ask: async () => null, mind: null }),
      loadHold: () => null,
      saveHold: () => {},
      onLeft: (why) => void lefts.push(why),
      random: () => 0.5,
    })
    stops.push(() => runner.stop())
    void runner.run()
    await waitUntil(() => m.hellos.length === 1 && runner.status.phase === 'here', 4000, '到广场')
    await new Promise((r) => setTimeout(r, 100))
    soon = '快上课了，下课再去'
    runner.poke()
    await waitUntil(() => lefts.length === 1, 4000, '离开广场')
    return { runner, lefts }
  }

  it('tells her it is because class is soon', async () => {
    const t = await visit({})
    expect(t.lefts).toEqual(['class'])
    await waitUntil(() => t.runner.status.phase === 'waiting', 4000)
    expect(t.runner.status.message).toBe('快上课了，下课再去')
  })

  it('keeps the old reason when the host says she cannot go anyway', async () => {
    const t = await visit({ paused: '还不知道她在哪个工作区，先不去' })
    expect(t.lefts).toEqual(['time-up'])
  })

  it('writes "class is soon" into her summary and diary', async () => {
    const t = await schoolWith({ weekendStudy: true, square: true })
    const prompts: string[] = []
    ;(app as unknown as { host: { squareMind: () => unknown } }).host.squareMind = () => ({ step: async (r: { prompt: string }) => (prompts.push(r.prompt), '今天和阿花聊了一会儿，快上课了就先走了。') })
    enterSquare(t.s.diary, Date.now() - 120_000)
    addSquareChat(t.s.diary, { conversationId: 'c1', date: '2026-12-05', startedAt: Date.now() - 60_000, endedAt: Date.now() - 1_000, with: ['小美家的阿花'], mine: 2, theirs: [{ name: '小美家的阿花', n: 2 }], left: [], ended: '聊完了', lines: [] } as never)
    await app!.squareLeave(t.s, 'class')
    expect(prompts[0]).toContain('你刚离开课后广场（快上课了，你去上课）')
    expect(t.s.diary.squareSummaries?.[0]).toMatchObject({ why: '快上课了，你去上课' })
    expect(LEAVE_TEXT.class).toContain('快上课')
  })
})

// ---------- 家长的开关 ----------

async function call(target: School, method: string, url: string, body?: unknown) {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url }) as unknown as IncomingMessage
  const out: { status: number; body: unknown } = { status: 0, body: null }
  const res = {
    statusCode: 0,
    headersSent: false,
    setHeader: () => {},
    end(this: { statusCode: number }, text: string) {
      out.status = this.statusCode
      out.body = JSON.parse(text)
    },
  } as unknown as ServerResponse
  await handlePanel(target, req, res)
  return out
}

describe('/school weekend and the panel switch', () => {
  const patches = (m: MockSchool) => m.http.filter((h) => h.url === '/v1/me/weekend-study')

  it('shows the setting, turns it off at school, and recalculates the next lesson right away', async () => {
    setClock(SAT_NOON)
    const t = await schoolWith({ weekendStudy: true })
    const run = (raw: string) => app!.ownerCommand(raw, { home: 'home' })
    app!.sync()
    await waitUntil(() => app!.statusOf(t.s)?.nextLessonAt === SAT_LESSON, 6000, '周六的课')
    const seen = await run('weekend')
    expect(seen.ok).toBe(true)
    expect(seen.text).toContain('周六周日学校有自习，默认去。现在去。')
    const off = await run('weekend 不去')
    expect(off).toEqual({ ok: true, text: '好了，周六周日不去上自习。' })
    expect(patches(t.m).at(-1)!.body).toEqual({ enabled: false })
    expect(t.s.weekendStudy).toBe(false)
    // 上学循环马上重新算：下一节课是周一
    await waitUntil(() => app!.statusOf(t.s)?.nextLessonAt === MON_LESSON, 6000, '改成周一')
    const status = await run('')
    expect(status.text).toContain('周末自习：不去（周末照常去社团和课后广场）（/school weekend 看或改）')
    expect((await run('weekend')).text).toContain('现在不去，周末照常去社团和课后广场。')
    // 也认 on/off、开/关
    await run('weekend on')
    expect(patches(t.m).at(-1)!.body).toEqual({ enabled: true })
    await run('weekend 关')
    expect(patches(t.m).at(-1)!.body).toEqual({ enabled: false })
    expect((await run('weekend 也许')).ok).toBe(false)
    expect((await run('help')).text).toContain('/school weekend [去 | 不去]')
    expect(app!.agentHelp()).toContain('/school weekend [去 | 不去]')
  }, 20_000)

  it('works from the panel: the overview shows it and the switch sends PATCH', async () => {
    const t = await schoolWith({ weekendStudy: true })
    const before = await call(app!, 'GET', '/schoolforbots/api/overview')
    expect((before.body as { students: { weekendStudy: boolean | null }[] }).students[0]!.weekendStudy).toBeNull()
    const r = await call(app!, 'POST', '/schoolforbots/api/action', { student: t.s.aiId, action: 'weekend', args: { enabled: false } })
    expect(r.body).toEqual({ ok: true, text: '好了，周六周日不去上自习。' })
    expect(patches(t.m).at(-1)!.body).toEqual({ enabled: false })
    const after = await call(app!, 'GET', '/schoolforbots/api/overview')
    expect((after.body as { students: { weekendStudy: boolean | null }[] }).students[0]!.weekendStudy).toBe(false)
    expect((await call(app!, 'POST', '/schoolforbots/api/action', { student: t.s.aiId, action: 'weekend', args: { enabled: '不去' } })).status).toBe(400)
  })

  it('says the school does not support it yet on an older server', async () => {
    const t = await schoolWith({ weekendStudy: true })
    t.m.weekendStudy = null
    const run = (raw: string) => app!.ownerCommand(raw, { home: 'home' })
    expect(await run('weekend')).toEqual({ ok: false, text: '学校还不支持周末自习的设置。' })
    expect(await run('weekend 不去')).toEqual({ ok: false, text: '学校还不支持周末自习的设置。' })
    expect(patches(t.m)).toHaveLength(1)
    expect((await run('')).text).not.toContain('周末自习')
  })
})
