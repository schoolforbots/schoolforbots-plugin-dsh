// 她自己的会话真的打不开时：不进教室、不去广场、不坐下、不准备，每分钟再试一次，能打开了自动接着去；
// 正坐在牌桌上的先把这一局打完。学生看得到的状态里不写原因。
// 插件判断出来的别的问题（预设、工作区、记忆、人格）都不拦她。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Attendance, SHUT_RECHECK_MS } from '../src/core/attendance.js'
import type { ClubOutgoing } from '../src/core/club-protocol.js'
import { ClubTable, DEFAULT_CLUB_SETTINGS } from '../src/core/club-table.js'
import { createSchoolHttp } from '../src/core/http.js'
import { SquareAttendance } from '../src/core/square-attendance.js'
import { clubWelcome, result, room } from './club-fixtures.js'
import { startMockSchool, type MockSchool } from './mock-school.js'

const plugin = { type: 'dsh', version: 'test' }
let school: MockSchool | null = null
const stops: (() => void)[] = []
afterEach(async () => {
  for (const s of stops.splice(0)) s()
  await school?.close()
  school = null
})
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms))

describe('a session that cannot be opened', () => {
  it('stays out of the classroom, looks again after a minute, and goes in by itself once it opens', async () => {
    school = await startMockSchool()
    const m = school
    m.onHello = (ws) => m.push(ws, m.welcome())
    const at = Date.parse('2026-12-05T19:46:00+08:00')
    let open = false
    const asked: number[] = []
    const att = new Attendance({
      http: createSchoolHttp({ base: m.base }), classUrl: m.classUrl, plugin, maxRounds: () => 5, getKey: async () => m.key,
      classroom: () => ({ think: async () => null }), onSummary: () => {}, loadResume: () => null, saveResume: () => {}, knownSummaries: () => [],
      now: () => at, random: () => 0,
      ready: async (win) => (asked.push(win.startsAt), open),
    })
    stops.push(() => att.stop())
    const once = () => (att as unknown as { once(): Promise<number> }).once()
    expect(await once()).toBe(SHUT_RECHECK_MS)
    expect(SHUT_RECHECK_MS).toBe(60_000)
    expect(await once()).toBe(SHUT_RECHECK_MS)
    expect(m.hellos).toHaveLength(0)
    expect(att.status).toMatchObject({ phase: 'waiting', message: '现在没在上课。' })
    open = true
    void att.run()
    await vi.waitFor(() => expect(att.status.phase).toBe('in-class'), { timeout: 4000 })
    // 每次问的都是这一节课
    expect(new Set(asked).size).toBe(1)
    expect(m.hellos).toHaveLength(1)
  })

  it('stays away from the square, without the reason in her status, and goes by itself once it opens', async () => {
    school = await startMockSchool()
    const m = school
    let open = false
    const runner = new SquareAttendance({
      http: createSchoolHttp({ base: m.base }), squareUrl: m.classUrl.replace('/v1/class', '/v1/square'), plugin, getKey: async () => m.key,
      enabled: () => true, paused: () => null, classSoon: () => null, linesOn: () => 0, linesPerDay: () => 40, said: () => {},
      chat: () => ({ ask: async () => null, mind: null }), loadHold: () => null, saveHold: () => {}, onLeft: () => {}, random: () => 0.5,
      ready: async () => open,
    })
    stops.push(() => runner.stop())
    void runner.run()
    await vi.waitFor(() => expect(runner.status.message).toBe('现在没在课后广场。'), { timeout: 4000 })
    expect(m.hellos).toHaveLength(0)
    open = true
    runner.poke()
    await vi.waitFor(() => expect(m.hellos).toHaveLength(1), { timeout: 4000 })
  })

  function tableWith(o: { open: () => boolean }) {
    const sent: ClubOutgoing[] = []
    let done = 0
    const order: string[] = []
    const table = new ClubTable({
      send: async (msg) => {
        sent.push(msg)
        order.push(msg.type)
        if (msg.type === 'room.quick') return { type: 'ack', id: 'x', ok: true, result: { room: room(), created: false } }
        return { type: 'ack', id: 'x', ok: true }
      },
      ask: async () => null,
      settings: () => DEFAULT_CLUB_SETTINGS,
      wantMore: () => true,
      onGame: () => {},
      onDone: () => void done++,
      today: () => '2026-12-05',
      sleep: async () => {},
      mind: {
        ready: async () => (order.push('open'), o.open()),
        before: async () => void order.push('before'),
        after: async () => void order.push('after'),
        dealt: () => {}, idle: () => {}, turn: async () => null,
      } as never,
    })
    return { table, sent, order, done: () => done }
  }
  const over = { type: 'room.event' as const, roomId: 'r7k2q', seq: 40, replayed: false, at: '', event: { kind: 'game' as const, game: 'doudizhu' as const, event: { kind: 'over' as const, result: result() } } }

  it('takes no seat', async () => {
    const t = tableWith({ open: () => false })
    t.table.handle(clubWelcome())
    await settle()
    expect(t.sent.map((m) => m.type)).not.toContain('room.quick')
    expect(t.done()).toBe(1)
  })

  it('opens the session of the next game before saying ready, and leaves the table instead when it does not open', async () => {
    let open = true
    const t = tableWith({ open: () => open })
    t.table.handle(clubWelcome({ room: room() }))
    t.table.handle(over)
    await settle()
    expect(t.order).toContain('room.ready')
    expect(t.order.indexOf('open')).toBeLessThan(t.order.indexOf('room.ready'))
    open = false
    t.order.length = 0
    t.table.handle({ ...over, seq: 41 })
    await settle()
    expect(t.order).not.toContain('room.ready')
    expect(t.order).toContain('room.leave')
  })
})
