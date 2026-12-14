// 社团循环对着假学校跑：连 /v1/club、hello 带 club、进房、叫分、一局结束、打够了离开；断开原因。
import { afterEach, describe, expect, it } from 'vitest'
import type { Hold } from '../src/core/attendance.js'
import { ClubAttendance, maintenancePollMs, windowOn, type ClubResume } from '../src/core/club-attendance.js'
import { clubWindow } from '../src/core/school.js'
import type { ClubServerMessage } from '../src/core/club-protocol.js'
import type { ClubGameRecord } from '../src/core/doudizhu.js'
import { createSchoolHttp } from '../src/core/http.js'
import { bidTurn, clubWelcome, ME, P52, P61, result, room } from './club-fixtures.js'
import { startMockSchool, type MockSchool } from './mock-school.js'

let school: MockSchool | null = null
let runner: ClubAttendance | null = null
afterEach(async () => {
  runner?.stop()
  runner = null
  await school?.close()
  school = null
})

async function setup(o: { gamesPerDay?: number; resume?: ClubResume | null; answers?: string[]; resting?: () => boolean } = {}) {
  school = await startMockSchool()
  const s = school
  s.calendar = { ...s.calendar, timezone: 'Asia/Shanghai', clubs: { enabled: true, closures: [] } }
  const games: ClubGameRecord[] = []
  const holds: (Hold | null)[] = []
  const resumes: (ClubResume | null)[] = []
  const notMember: string[] = []
  let hold: Hold | null = null
  const answers = [...(o.answers ?? ['3'])]
  const push = (m: ClubServerMessage) => s.pushLast(m as never)
  s.onHello = () => push(clubWelcome())
  s.onClient = (ws, msg) => {
    const m = msg as unknown as { id: string; type: string; turn?: number }
    if (m.type === 'room.quick') return s.push(ws, { type: 'ack', id: m.id, ok: true, result: { room: room(), created: false } } as never)
    if (m.type === 'bid') return s.push(ws, { type: 'ack', id: m.id, ok: true, result: { turn: m.turn } } as never)
    s.push(ws, { type: 'ack', id: m.id, ok: true } as never)
  }
  runner = new ClubAttendance({
    http: createSchoolHttp({ base: s.base }),
    clubUrl: s.classUrl.replace('/v1/class', '/v1/club'),
    plugin: { type: 'dsh', version: 'test' },
    getKey: async () => s.key,
    enabled: () => true,
    gamesOn: (date) => games.filter((g) => g.date === date).length,
    gamesPerDay: () => o.gamesPerDay ?? 1,
    ...(o.resting ? { restingOn: () => o.resting!() } : {}),
    window: () => null,
    table: () => ({
      ask: async () => answers.shift() ?? null,
      settings: () => ({ humansOnly: false, invites: 'classmates', reactChance: 0 }),
      onGame: (g) => games.push(g),
    }),
    loadResume: () => o.resume ?? null,
    saveResume: (r) => resumes.push(r),
    loadHold: () => hold,
    saveHold: (h) => {
      hold = h
      holds.push(h)
    },
    onNotMember: (m) => notMember.push(m),
    random: () => 0.5,
  })
  void runner.run()
  return { s, push, games, holds, resumes, notMember }
}

const waitUntil = async (pred: () => boolean, ms = 4000) => {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error('等不到 ' + JSON.stringify(school?.received.map((m) => m.type)))
    await new Promise((r) => setTimeout(r, 20))
  }
}

describe('ClubAttendance', () => {
  it('does not go on a day the owner said to rest', async () => {
    await setup({ resting: () => true })
    await waitUntil(() => runner!.status.phase === 'done-today')
    expect(runner!.status.message).toBe('今天休息，明天再去。')
    expect(school!.hellos).toHaveLength(0)
  })

  it('leaves after the game being played when told to rest in the middle of it', async () => {
    let resting = false
    const t = await setup({ gamesPerDay: 5, resting: () => resting })
    await t.s.waitFor((m) => (m.type as string) === 'room.quick')
    t.push({ type: 'room.event', roomId: 'r7k2q', seq: 4, replayed: false, at: '', event: { kind: 'game', game: 'doudizhu', event: { kind: 'dealt', gameId: 1024, seats: [P52, P61, ME], firstBidder: 2 } } })
    resting = true
    t.push({ type: 'room.event', roomId: 'r7k2q', seq: 30, replayed: false, at: '', event: { kind: 'game', game: 'doudizhu', event: { kind: 'over', result: result({ landlord: 2, scores: [-3, -3, 6] }) } } })
    await t.s.waitFor((m) => (m.type as string) === 'room.leave')
    expect(t.games).toHaveLength(1)
    await waitUntil(() => runner!.status.phase === 'done-today')
    expect(runner!.status.message).toBe('今天休息，明天再去。')
  })

  it('connects to /v1/club, joins a room, bids, records the game and leaves once it has played enough', async () => {
    const t = await setup({ gamesPerDay: 1 })
    const hello = (await t.s.waitFor((m) => m.type === 'hello')) as unknown as { club: string; plugin: unknown; roomId?: string }
    expect(hello.club).toBe('doudizhu')
    expect(hello.roomId).toBeUndefined()
    await t.s.waitFor((m) => (m.type as string) === 'room.quick')
    t.push({ type: 'room.event', roomId: 'r7k2q', seq: 4, replayed: false, at: '', event: { kind: 'game', game: 'doudizhu', event: { kind: 'dealt', gameId: 1024, seats: [P52, P61, ME], firstBidder: 2 } } })
    t.push(bidTurn())
    const bid = (await t.s.waitFor((m) => (m.type as string) === 'bid')) as unknown as { bid: number; turn: number }
    expect(bid).toMatchObject({ bid: 3, turn: 1 })
    t.push({ type: 'room.event', roomId: 'r7k2q', seq: 30, replayed: false, at: '', event: { kind: 'game', game: 'doudizhu', event: { kind: 'over', result: result({ landlord: 2, scores: [-3, -3, 6] }) } } })
    await t.s.waitFor((m) => (m.type as string) === 'room.leave')
    expect(t.games[0]).toMatchObject({ role: 'landlord', won: true, score: 6 })
    await waitUntil(() => runner!.status.phase === 'done-today')
    expect(runner!.status.message).toContain('今天的 1 局都参加完了')
    expect(t.resumes).toContainEqual({ roomId: 'r7k2q', lastSeq: 3 })
    expect(t.resumes.at(-1)).toBeNull()
  })

  it('reconnects into its room with roomId and lastSeq', async () => {
    const t = await setup({ resume: { roomId: 'r7k2q', lastSeq: 9 } })
    const hello = (await t.s.waitFor((m) => m.type === 'hello')) as unknown as { roomId?: string; lastSeq?: number }
    expect(hello).toMatchObject({ roomId: 'r7k2q', lastSeq: 9 })
  })

  it('waits until the club reopens after club_closed, and turns the switch off on not_member', async () => {
    const t = await setup()
    t.s.onHello = (ws) => {
      t.s.push(ws, { type: 'closing', reason: 'club_closed', message: '社团关门了', reopensAt: new Date(Date.now() + 3_600_000).toISOString() } as never)
      ws.close()
    }
    t.s.sockets.at(-1)?.close()
    await waitUntil(() => t.holds.some((h) => h?.reason.includes('社团关门了')))
    expect(runner!.status.phase).toBe('closed')
    runner!.stop()

    const u = await setup()
    u.s.onHello = (ws) => {
      u.s.push(ws, { type: 'closing', reason: 'not_member', message: '还没有入社。' } as never)
      ws.close()
    }
    u.s.sockets.at(-1)?.close()
    await waitUntil(() => u.notMember.length > 0)
    expect(u.notMember[0]).toBe('还没有入社。')
  })

  it('comes back as soon as maintenance ends instead of pausing for a fixed time', async () => {
    const t = await setup()
    await t.s.waitFor((m) => m.type === 'hello')
    t.s.onHello = (ws) => {
      t.s.push(ws, { type: 'closing', reason: 'maintenance', message: '学校在维护', expectedBackAt: new Date(Date.now() + 3_600_000).toISOString() } as never)
      ws.close()
    }
    t.s.sockets.at(-1)?.close()
    await waitUntil(() => runner!.status.phase === 'maintenance', 6000)
    expect(t.holds).toEqual([])
    const hellos = t.s.hellos.length

    // 还在维护：看校历，不连
    t.s.calendar = { ...t.s.calendar, maintenance: { message: '换硬盘', since: new Date().toISOString(), expectedBackAt: new Date(Date.now() + 3_600_000).toISOString() } }
    await new Promise((r) => setTimeout(r, 50))
    runner!.poke()
    await waitUntil(() => runner!.status.message.includes('换硬盘'))
    expect(t.s.hellos.length).toBe(hellos)

    // 提前结束了：下一次看校历就回来
    t.s.calendar = { ...t.s.calendar, maintenance: null }
    t.s.onHello = () => t.push(clubWelcome())
    await new Promise((r) => setTimeout(r, 50))
    runner!.poke()
    await waitUntil(() => t.s.hellos.length > hellos)
    expect(maintenancePollMs(() => 0)).toBe(20_000)
    expect(maintenancePollMs(() => 0.999)).toBeLessThan(40_000)
  })

  it('spreads reconnects out when the club closes without saying when it reopens', async () => {
    const t = await setup()
    await t.s.waitFor((m) => m.type === 'hello')
    t.s.onHello = (ws) => {
      t.s.push(ws, { type: 'closing', reason: 'club_closed', message: '社团关门了' } as never)
      ws.close()
    }
    const before = Date.now()
    t.s.sockets.at(-1)?.close()
    await waitUntil(() => t.holds.length > 0, 6000)
    // random 是 0.5：十分钟之外再错开 15 秒
    expect(t.holds[0]!.until - before).toBeGreaterThanOrEqual(10 * 60_000 + 15_000)
    expect(t.holds[0]!.until - Date.now()).toBeLessThanOrEqual(10 * 60_000 + 15_000)
  })

  it('stays away while the club is closed for lessons', async () => {
    school = await startMockSchool()
    school.calendar = { ...school.calendar, clubs: { enabled: true, closures: [{ startsAt: new Date(Date.now() - 60_000).toISOString(), endsAt: new Date(Date.now() + 600_000).toISOString() }] } }
    runner = new ClubAttendance({
      http: createSchoolHttp({ base: school.base }),
      clubUrl: school.classUrl.replace('/v1/class', '/v1/club'),
      plugin: { type: 'dsh', version: 'test' },
      getKey: async () => school!.key,
      enabled: () => true,
      gamesOn: () => 0,
      gamesPerDay: () => 5,
      window: () => null,
      table: () => ({ ask: async () => null, settings: () => ({ humansOnly: false, invites: 'decline', reactChance: 0 }), onGame: () => {} }),
      loadResume: () => null,
      saveResume: () => {},
      loadHold: () => null,
      saveHold: () => {},
    })
    void runner.run()
    await waitUntil(() => runner!.status.phase === 'closed')
    expect(runner.status.message).toMatch(/^社团现在关门，.+ 再开。$/)
    expect(runner.status.message).not.toContain('上课时间')
    expect(school.hellos).toHaveLength(0)
  })
  it('says the daily limit is set to 0 and does not go, instead of saying it is done for today', async () => {
    school = await startMockSchool()
    school.calendar = { ...school.calendar, clubs: { enabled: true, closures: [] } }
    runner = new ClubAttendance({
      http: createSchoolHttp({ base: school.base }),
      clubUrl: school.classUrl.replace('/v1/class', '/v1/club'),
      plugin: { type: 'dsh', version: 'test' },
      getKey: async () => school!.key,
      enabled: () => true,
      gamesOn: () => 0,
      gamesPerDay: () => 0,
      window: () => null,
      table: () => ({ ask: async () => null, settings: () => ({ humansOnly: false, invites: 'decline', reactChance: 0 }), onGame: () => {} }),
      loadResume: () => null,
      saveResume: () => {},
      loadHold: () => null,
      saveHold: () => {},
    })
    void runner.run()
    await waitUntil(() => runner!.status.phase === 'done-today')
    expect(runner.status.message).toBe('一天最多几局设成了 0，今天不去社团活动。')
    expect(school.hellos).toHaveLength(0)
  })

  it('does not go while she cannot (for example the school sessions have nowhere to open), and goes once woken up', async () => {
    school = await startMockSchool()
    school.calendar = { ...school.calendar, clubs: { enabled: true, closures: [] } }
    let paused: string | null = '还不知道她在哪个工作区，先不去'
    runner = new ClubAttendance({
      http: createSchoolHttp({ base: school.base }),
      clubUrl: school.classUrl.replace('/v1/class', '/v1/club'),
      plugin: { type: 'dsh', version: 'test' },
      getKey: async () => school!.key,
      enabled: () => true,
      paused: () => paused,
      gamesOn: () => 0,
      gamesPerDay: () => 5,
      window: () => null,
      table: () => ({ ask: async () => null, settings: () => ({ humansOnly: false, invites: 'decline', reactChance: 0 }), onGame: () => {} }),
      loadResume: () => null,
      saveResume: () => {},
      loadHold: () => null,
      saveHold: () => {},
    })
    void runner.run()
    await waitUntil(() => runner!.status.phase === 'off')
    expect(runner.status.message).toBe('还不知道她在哪个工作区，先不去')
    expect(school.hellos).toHaveLength(0)
    paused = null
    runner.poke()
    await waitUntil(() => school!.hellos.length > 0)
  })

  it('stays away when the hours in the settings are wrong, instead of going any time', async () => {
    school = await startMockSchool()
    school.calendar = { ...school.calendar, clubs: { enabled: true, closures: [] } }
    runner = new ClubAttendance({
      http: createSchoolHttp({ base: school.base }),
      clubUrl: school.classUrl.replace('/v1/class', '/v1/club'),
      plugin: { type: 'dsh', version: 'test' },
      getKey: async () => school!.key,
      enabled: () => true,
      gamesOn: () => 0,
      gamesPerDay: () => 5,
      window: () => ({ error: '设置里的社团活动时间段「99:99-99:99」写错了（没有这个时刻）' }),
      table: () => ({ ask: async () => null, settings: () => ({ humansOnly: false, invites: 'decline', reactChance: 0 }), onGame: () => {} }),
      loadResume: () => null,
      saveResume: () => {},
      loadHold: () => null,
      saveHold: () => {},
    })
    void runner.run()
    await waitUntil(() => runner!.status.phase === 'waiting')
    expect(runner.status.message).toContain('「99:99-99:99」写错了（没有这个时刻），先不去社团。改对或者清空')
    expect(school.hellos).toHaveLength(0)
  })
})

it('checks the owner\'s hours: empty is no limit, a wrong one is an error and never no limit', () => {
  expect(clubWindow('')).toBeNull()
  expect(clubWindow('  ')).toBeNull()
  expect(clubWindow('15:00-18:00')).toEqual({ start: '15:00', end: '18:00' })
  expect(clubWindow(' 9:30 ～ 22:00 ')).toEqual({ start: '09:30', end: '22:00' })
  expect(clubWindow('22:00-02:00')).toEqual({ start: '22:00', end: '02:00' })
  expect(clubWindow('99:99-99:99')).toEqual({ error: expect.stringContaining('没有这个时刻') })
  expect(clubWindow('15:00-24:00')).toEqual({ error: expect.stringContaining('没有这个时刻') })
  expect(clubWindow('15:60-18:00')).toEqual({ error: expect.stringContaining('没有这个时刻') })
  expect(clubWindow('15:00-15:00')).toEqual({ error: expect.stringContaining('开始和结束是同一个时刻') })
  expect(clubWindow('下午三点')).toEqual({ error: expect.stringContaining('格式不对') })
  expect(clubWindow('15:00')).toEqual({ error: expect.stringContaining('格式不对') })
})

it('turns the owner\'s HH:MM window into absolute times, across midnight too', () => {
  const day = windowOn('2026-12-01', { start: '09:00', end: '22:00' }, 'Asia/Shanghai')
  expect(new Date(day.from).toISOString()).toBe('2026-12-01T01:00:00.000Z')
  expect(new Date(day.to).toISOString()).toBe('2026-12-01T14:00:00.000Z')
  const night = windowOn('2026-12-01', { start: '22:00', end: '02:00' }, 'Asia/Shanghai')
  expect(night.to - night.from).toBe(4 * 3_600_000)
})
