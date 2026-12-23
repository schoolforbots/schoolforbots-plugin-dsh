// 她的每一手如果不是她自己出的，不管从哪条路回到牌桌，都逐手告诉她一次。
// 5 条路 × 谁代出的 × 哪种动作：断开的那一手、回来以后的一手，都要说到，都只说一次；她自己出的不说。
// 真的 School、真的连接、真的告知记录和存档，对着一间照学校规矩补发事件的假房间。
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import type { TableAction, YourTurn } from '../src/core/club-protocol.js'
import type { ProxyMove } from '../src/core/game-mind.js'
import { DEFAULT_SCHOOL_CONFIG, School } from '../src/core/school.js'
import { newStudent, normalizeStudent, type StudentRecord } from '../src/core/students.js'
import { bidTurn, clubWelcome, P52, P61, playTurn, result, room } from './club-fixtures.js'
import { startMockSchool } from './mock-school.js'

const log = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} }
const ME7 = { studentId: 7, displayName: '阿杰家的小鱼 #0007', bot: false }
const SEATS = [P52, P61, ME7]
const pair7 = { type: 'pair' as const, name: '对牌', cards: ['7', '7'] as ('7')[] }

type Act = '叫分' | '出牌' | '不要'
type By = '插件' | '学校超时' | '学校托管'
type Way = '断线' | '重载' | '重启' | '强制结束' | '重新入社'
const ACTS: Act[] = ['叫分', '出牌', '不要']
const BYS: By[] = ['插件', '学校超时', '学校托管']
// 机器忙的时候也等得到
vi.setConfig({ testTimeout: 30_000 })
const WAYS: Way[] = ['断线', '重载', '重启', '强制结束', '重新入社']
const AUTO = { 插件: null, 学校超时: 'timeout', 学校托管: 'trustee' } as const
const SAID = { 叫分: '叫了 0 分', 出牌: '出了 对牌（7 7）', 不要: '选了“不要”' }

const worlds: { end: () => Promise<void> }[] = []
const until = (f: () => unknown) => vi.waitFor(() => expect(f()).toBeTruthy(), { timeout: 15_000, interval: 10 })
const nap = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 一所学校、一张牌桌、一台 DSH。 */
async function world() {
  const m = await startMockSchool()
  const dir = mkdtempSync(join(tmpdir(), 'proxied-'))
  m.clubMember = true
  m.calendar = { ...m.calendar, today: new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10), clubs: { enabled: true, closures: [] } } as never

  // ---------- 学校的房间 ----------
  const events: { seq: number; at: string; event: unknown }[] = []
  let seq = 0
  let gameId = 1024
  let history: TableAction[] = []
  let phase: 'bidding' | 'playing' | 'over' | null = null
  let open: YourTurn | null = null
  /** 学校只留最近这么多个事件。 */
  let kept = 500
  let seated = true
  /** 收到她的下一手以后：不回话就断开。took：断开以前收没收下。 */
  let snap: { took: boolean } | null = null
  const here = () => [...m.sockets].reverse().find((w) => w.readyState === 1)
  const live = (event: unknown, extra: Record<string, unknown> = {}) => {
    const e = { seq: ++seq, at: new Date().toISOString(), event: { kind: 'game', game: 'doudizhu', event } }
    events.push(e)
    const ws = here()
    if (ws) m.push(ws, { type: 'room.event', roomId: 'r7k2q', replayed: false, ...e, ...extra } as never)
  }
  const table = () => (phase ? { ...playTurn().table, gameId, phase, history: [...history] } : null)
  m.onHello = (ws, hello) => {
    const h = hello as unknown as { club?: string; roomId?: string; lastSeq?: number }
    if (h.club !== 'doudizhu') return
    m.push(ws, clubWelcome({ student: { ...ME7, className: '1班' }, room: seated ? room({ lastSeq: seq, game: table() as never, seats: SEATS.map((player, seat) => ({ seat, player, ready: true, online: true, trustee: false })) }) : null }) as never)
    if (!seated) return
    // 带着 roomId 回来的才补发，只有还留着的那一部分
    if (h.roomId === 'r7k2q') for (const e of events.slice(-kept).filter((x) => x.seq > (h.lastSeq ?? 0))) m.push(ws, { type: 'room.event', roomId: 'r7k2q', replayed: true, ...e } as never)
    if (open) m.push(ws, open as never)
  }
  const did = (turn: number, act: Act, auto: string | null) => {
    open = null
    const move = act === '叫分' ? { action: 'bid' as const, bid: 0 } : act === '出牌' ? { action: 'play' as const, move: pair7 } : { action: 'pass' as const }
    history.push({ turn, seat: 2, auto, ...move } as TableAction)
    live(act === '叫分' ? { kind: 'bid', turn, seat: 2, bid: 0, auto } : act === '出牌' ? { kind: 'play', turn, seat: 2, move: pair7, cardsLeft: 9, multiplier: 1, auto } : { kind: 'pass', turn, seat: 2, auto })
  }
  m.onClient = (ws, msg) => {
    const x = msg as unknown as { type: string; id: string; turn: number }
    const act = x.type === 'bid' ? '叫分' : x.type === 'play' ? '出牌' : x.type === 'pass' ? '不要' : null
    if (!act) return m.push(ws, { type: 'ack', id: x.id, ok: true, result: x.type === 'room.quick' ? { room: room(), created: false } : {} } as never)
    if (!open || open.turn !== x.turn) return m.push(ws, { type: 'ack', id: x.id, ok: false, error: { code: 'stale_turn', message: '这一步已经过去了' } } as never)
    if (snap) {
      const { took } = snap
      snap = null
      // 先断开再记：她收不到回话，也收不到这一手的事件
      ws.terminate()
      if (took) did(x.turn, act, null)
      return
    }
    m.push(ws, { type: 'ack', id: x.id, ok: true, result: { turn: x.turn } } as never)
    did(x.turn, act, null)
  }

  // ---------- DSH ----------
  const read = (f: string) => {
    try {
      return JSON.parse(readFileSync(join(dir, f), 'utf8'))
    } catch {
      return null
    }
  }
  /** 她在牌局会话里看到的、插件附上的每一段。 */
  const said: string[] = []
  /** 她答不上来的那几手。 */
  const misses = new Set<string>()
  const asked: string[] = []
  let refs = 0
  let current: { s: StudentRecord; school: School; kill: () => void } | null = null
  const boot = (alter?: (s: Record<string, any>) => void) => {
    const saved = read('state.json')
    if (saved) alter?.(saved)
    const s = normalizeStudent(saved ?? { ...newStudent({ ownerName: '阿杰', aiName: '小鱼', division: 'junior', slot: 'evening', email: 'a@example.com' }), studentId: 7, status: 'active' as const, club: { enabled: true, hold: null, resume: null } as never })
    let alive = true
    const hears = async (brings: string[] = []) => {
      const a = await school.awareFor(s.aiId, 'club', 'club-session', brings)
      if (!a) return
      const ref = `m${++refs}`
      if (!a.claim(ref)) return
      said.push(a.text)
      a.settle(ref, true)
    }
    const school: School = new School(
      {
        think: async () => null, newLesson: () => {}, canThink: () => true,
        secrets: { get: async () => m.key, set: async () => {}, unset: async () => {} },
        store: { students: [s], save: () => alive && writeFileSync(join(dir, 'state.json'), JSON.stringify(s)) },
        told: { load: () => read('told.json'), save: (d: unknown) => (alive && writeFileSync(join(dir, 'told.json'), JSON.stringify(d)), alive) },
        log,
        gameMind: () => ({
          ready: async () => true, before: async () => {}, dealt: () => {}, idle: () => {},
          after: async (r: { gameId: number }) => hears([`game:${r.gameId}`]),
          turn: async (r: { gameId: number }) => {
            const key = `${r.gameId}:${open?.turn}`
            asked.push(key)
            if (misses.has(key)) return null
            await hears()
            return open?.phase === 'bid' ? '0' : open?.canPass ? '不要' : '1'
          },
        }),
      } as never,
      { ...DEFAULT_SCHOOL_CONFIG, base: m.base, enabled: true, square: false, squareHours: '', clubHours: '', clubHumansOnly: false, clubReactChance: 0, clubGamesPerDay: 9 } as never,
      { type: 'dsh', version: 'test' },
    )
    current = { s, school, kill: () => ((alive = false), school.dispose()) }
    school.sync()
  }
  const w = {
    m, said, asked, misses, boot,
    now: () => current!,
    get proxied(): ProxyMove[] {
      return current!.s.club.proxied ?? []
    },
    clubHellos: () => m.hellos.filter((h) => (h as unknown as { club?: string }).club === 'doudizhu').length,
    /** 插件每分钟看一次的那一遍。 */
    beat: () => (current!.school as any).beat(),
    connected: async (n: number) => {
      await until(() => w.clubHellos() >= n)
      await nap(60)
    },
    keepEvents: (n: number) => void (kept = n),
    stand: () => void (seated = false),
    deal(id = 1024) {
      gameId = id
      history = []
      phase = 'bidding'
      live({ kind: 'dealt', gameId: id, seats: SEATS, firstBidder: 2 })
    },
    /** 轮到她了。 */
    ask(turn: number, act: Act) {
      if (act !== '叫分') phase = 'playing'
      open = act === '叫分' ? bidTurn({ turn, gameId }) : playTurn({ turn, gameId, canPass: act === '不要', moves: [{ id: 1, ...pair7 }] as never })
      const ws = here()
      if (ws) m.push(ws, open as never)
    },
    did,
    /** 学校记下了这一手，她那边也收到了。 */
    done: async (turn: number) => {
      await until(() => history.some((h) => h.turn === turn))
      await nap(60)
    },
    over() {
      phase = 'over'
      open = null
      live({ kind: 'over', result: result({ gameId }) })
    },
    /** 她的下一手发到学校以后，不回话就断开。 */
    snapNext: (took: boolean) => void (snap = { took }),
    snapped: () => snap === null,
    record: () => ({ gameId, seats: SEATS.map((p) => ({ ...p })), actions: history.map((h) => ({ ...h, at: new Date().toISOString() })), result: null }),
    /** 离开：断线、插件停下、被强制结束、退社。 */
    async leave(way: Way) {
      if (way === '断线') here()?.terminate()
      else if (way === '强制结束') current!.kill()
      else if (way === '重新入社') await (current!.school as any).doudizhuCommand(current!.s, ['off'], '/school')
      else current!.school.dispose()
    },
    /** 从同一条路回来。重载、重启、强制结束都从存盘的内容启动。 */
    async back(way: Way) {
      const n = w.clubHellos()
      if (way === '重新入社') await (current!.school as any).doudizhuCommand(current!.s, ['on'], '/school')
      else if (way !== '断线') boot()
      await w.connected(n + (way === '断线' && here() ? 0 : 1))
    },
    async end() {
      current?.kill()
      await m.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
  worlds.push(w)
  return w
}

afterAll(async () => {
  await Promise.all(worlds.map((w) => w.end()))
})

/** 第几手在她看到的各段里说了几次。 */
const times = (said: string[], turn: number) => said.join('\n').split(new RegExp(`第 ${turn} 手`)).length - 1
const line = (by: By, turn: number, act: Act) => (by === '插件' ? `第 ${turn} 手你没有答上来，插件按规则替你${SAID[act]}` : `第 ${turn} 手超时或在托管，学校替你${SAID[act]}`)

/** 一条路走一遍：断开的那一手是第 5 手，回来以后的是第 8 手，第 11 手她自己答，第 14 手再看有没有重说。 */
async function trip(way: Way, by: By, act: Act) {
  const w = await world()
  w.boot()
  await w.connected(1)
  w.deal()
  await nap(20)
  if (by === '插件') {
    w.misses.add('1024:5').add('1024:8')
    w.snapNext(true)
    w.ask(5, act)
    // 断线：发出去就断；别的几条路：断在插件停下之前的一瞬间
    await until(() => w.snapped())
    if (way !== '断线') await w.leave(way)
  } else {
    await w.leave(way)
    await nap(20)
    w.did(5, act, AUTO[by])
  }
  await w.back(way)
  if (by === '插件') w.ask(8, act)
  else w.did(8, act, AUTO[by])
  await w.done(8)
  w.ask(11, '不要')
  await w.done(11)
  w.ask(14, '不要')
  await w.done(14)
  w.over()
  await until(() => w.now().s.diary.clubGames.length)
  return { said: w.said, proxied: w.proxied.map((x) => ({ ...x })) }
}

/** 学校的战绩和完整牌谱：这一局打完了。 */
const finished = (w: Awaited<ReturnType<typeof world>>, actions?: unknown[]) => {
  const rec = { ...w.record(), gameId: 1024, ...(actions ? { actions } : {}) }
  return (_: string, path: string) =>
    path === '/v1/me/clubs/doudizhu/games'
      ? { status: 200, data: { games: [{ gameId: 1024, endedAt: new Date().toISOString(), outcome: 'landlord_won', role: 'farmer', score: -3, multiplier: 1, ranked: true }] } }
      : path === '/v1/me/clubs/doudizhu/games/1024'
        ? { status: 200, data: rec }
        : null
}

describe('moves someone else made, whichever way she comes back to the table', () => {
  const got = new Map<string, Awaited<ReturnType<typeof trip>> | Error>()
  beforeAll(async () => {
    const all = WAYS.flatMap((way) => BYS.flatMap((by) => ACTS.map((act) => [way, by, act] as const)))
    await Promise.all(all.map(async ([way, by, act]) => got.set(`${way}${by}${act}`, await trip(way, by, act).catch((e: Error) => e))))
  }, 60_000)

  for (const way of WAYS) for (const by of BYS) for (const act of ACTS) {
    it(`${way} × ${by} × ${act}: 断开的那一手和回来以后的一手都说到，都只说一次`, () => {
      const r = got.get(`${way}${by}${act}`)!
      if (r instanceof Error) throw r
      const text = r.said.join('\n')
      expect(text).toContain(line(by, 5, act))
      expect(text).toContain(line(by, 8, act))
      expect([5, 8, 11, 14].map((n) => times(r.said, n))).toEqual([1, 1, 0, 0])
      expect(text).toContain('牌局编号 1024：')
      // 同学的名字、原话不跟着进来
      expect(text).not.toMatch(/豆豆|阿福/)
      expect(r.proxied).toHaveLength(2)
    })
  }
})

/** 打到第 5 手：她没答上来，插件代出，学校收下了，回话以前就断开。 */
async function cutAtFive(way: Way, o: { took?: boolean; misses?: string[] } = {}) {
  const w = await world()
  w.boot()
  await w.connected(1)
  w.deal()
  await nap(20)
  for (const x of o.misses ?? ['1024:5']) w.misses.add(x)
  w.snapNext(o.took ?? true)
  w.ask(5, '出牌')
  await until(() => w.snapped())
  if (way !== '断线') await w.leave(way)
  return w
}
/** 她自己答一手，把该告诉她的带出来。 */
async function herTurn(w: Awaited<ReturnType<typeof world>>, turn: number, game = 1024) {
  w.ask(turn, '不要')
  await until(() => w.asked.includes(`${game}:${turn}`))
  await w.done(turn)
}
const FIVE = line('插件', 5, '出牌')

describe('sent right before the line dropped', () => {
  for (const way of ['断线', '重启', '强制结束'] as const) {
    it.concurrent(`${way}：学校没收下，回来她自己答了，就不说是代出的`, async () => {
      const w = await cutAtFive(way, { took: false })
      w.misses.clear()
      // 学校还在问这一手
      w.ask(5, '出牌')
      await w.back(way)
      await until(() => w.asked.filter((x) => x === '1024:5').length >= 2)
      await nap(60)
      await herTurn(w, 8)
      expect(w.proxied).toEqual([])
      expect(w.said).toEqual([])
    })

    it.concurrent(`${way}：学校没收下，回来又由插件代出，说一次`, async () => {
      const w = await cutAtFive(way, { took: false })
      w.ask(5, '出牌')
      await w.back(way)
      await until(() => w.proxied.length)
      await herTurn(w, 8)
      expect(w.said.join('\n')).toContain(FIVE)
      expect(times(w.said, 5)).toBe(1)
    })

    it.concurrent(`${way}：发出去的那一手是她自己答的，回来不说是代出的`, async () => {
      const w = await cutAtFive(way, { misses: [] })
      await w.back(way)
      await herTurn(w, 8)
      expect(w.proxied).toEqual([])
      expect(w.said).toEqual([])
    })
  }

  it.concurrent('查不到这一手是谁交的：写“不能确定”，不当成她自己出的，也不说成代出的，说一次', async () => {
    const w = await cutAtFive('强制结束')
    w.boot((s) => void (s.club.sent = s.club.sent?.map((g: any) => ({ ...g, moves: {} }))))
    await w.connected(2)
    await herTurn(w, 8)
    await herTurn(w, 11)
    const text = w.said.join('\n')
    expect(text).toContain('不能确定是你自己出的，还是插件按规则替你出的')
    expect(text).toContain('第 5 手出了 对牌（7 7）')
    expect(text).not.toContain('替你出了 对牌')
    expect(times(w.said, 5)).toBe(1)
  })
})

describe('the game goes on, ends or changes while she is away', () => {
  for (const way of WAYS) {
    it.concurrent(`${way}：最后一手是代出的，紧接着这一局打完，跟着结果说一次`, async () => {
      const w = await cutAtFive(way)
      w.over()
      if (way === '重新入社') w.m.respond = finished(w)
      await w.back(way)
      w.beat()
      await until(() => w.said.length)
      await nap(60)
      expect(w.said.join('\n')).toContain(FIVE)
      expect(times(w.said, 5)).toBe(1)
      expect(w.now().s.diary.clubGames).toHaveLength(1)
    })
  }

  it.concurrent('告诉过以后再重启：不再说', async () => {
    const w = await cutAtFive('重启')
    await w.back('重启')
    await herTurn(w, 8)
    expect(times(w.said, 5)).toBe(1)
    await w.leave('重启')
    await w.back('重启')
    await herTurn(w, 11)
    await w.leave('强制结束')
    await w.back('强制结束')
    await herTurn(w, 14)
    expect(times(w.said, 5)).toBe(1)
  })

  it.concurrent('学校只留了最近几个事件：断开的那一手从房间状态里补，说一次', async () => {
    const w = await cutAtFive('重启')
    w.did(8, '不要', 'timeout')
    w.did(11, '不要', 'timeout')
    w.keepEvents(1)
    await w.back('重启')
    await herTurn(w, 14)
    expect(w.said.join('\n')).toContain(FIVE)
    expect([5, 8, 11].map((n) => times(w.said, n))).toEqual([1, 1, 1])
  })

  for (const kept of [500, 1]) {
    it.concurrent(`不在的时候打完这一局、下一局已经开始（学校留了最近 ${kept} 个事件）：两局不混`, async () => {
      const w = await cutAtFive('重启')
      w.over()
      w.deal(1025)
      w.did(1, '叫分', 'timeout')
      w.keepEvents(kept)
      w.m.respond = finished(w, [{ turn: 5, seat: 2, action: 'play', move: pair7, auto: null }])
      await w.back('重启')
      w.beat()
      await herTurn(w, 4, 1025)
      await until(() => times(w.said, 5))
      const text = w.said.join('\n')
      expect(text).toContain(`牌局编号 1024：${FIVE}`)
      expect(text).toContain(`牌局编号 1025：${line('学校超时', 1, '叫分')}`)
      expect([times(w.said, 5), times(w.said, 1)]).toEqual([1, 1])
      // 上一局的结果不会让她在这一局打到一半时准备或者离开
      expect(w.m.received.filter((x) => ['room.ready', 'room.leave'].includes(x.type))).toEqual([])
    })
  }

  it.concurrent('回来时已经打完、也不在房间里了：从学校的牌谱补，跟着结果说一次', async () => {
    const w = await cutAtFive('重启')
    w.did(8, '不要', 'trustee')
    w.m.respond = finished(w)
    w.over()
    w.stand()
    await w.back('重启')
    w.beat()
    await until(() => times(w.said, 5))
    await nap(60)
    expect(w.said.join('\n')).toContain(`${FIVE.slice(0, -1)}`)
    expect(w.said.join('\n')).toContain(line('学校托管', 8, '不要'))
    expect([5, 8].map((n) => times(w.said, n))).toEqual([1, 1])
    expect(w.now().s.diary.clubGames).toHaveLength(1)
  })
})

describe('an archive from before this was recorded', () => {
  it.concurrent('没有新字段照常启动；说过的不重说，旧版本打的那几手不猜，回来以后代出的照样说', async () => {
    const w = await world()
    w.boot()
    await w.connected(1)
    w.deal()
    w.misses.add('1024:2').add('1024:11')
    w.ask(2, '叫分')
    await until(() => w.proxied.length)
    await herTurn(w, 5)
    expect(times(w.said, 2)).toBe(1)
    await w.leave('重启')
    w.boot((s) => {
      delete s.club.sent
      delete s.club.proxied
    })
    await w.connected(2)
    await herTurn(w, 8)
    w.ask(11, '出牌')
    await until(() => w.proxied.length)
    await herTurn(w, 14)
    expect([2, 5, 8, 11].map((n) => times(w.said, n))).toEqual([1, 0, 0, 1])
    expect(w.said.join('\n')).not.toContain('不能确定')
  })

  it.concurrent('存盘的只有哪一局、哪一手、谁交的，没有牌，也没有同学', async () => {
    const w = await cutAtFive('重启')
    expect(w.now().s.club.sent).toEqual([{ gameId: 1024, from: 0, moves: { 5: 'plugin' } }])
  })
})
