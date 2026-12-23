// 一所照学校规矩补发事件的假学校、一张牌桌、一台 DSH：真的 School、真的连接、真的告知记录和存档。
// 看她离开牌桌再回来、发出去的一手没有确认以后，告诉她什么（proxied-returns、unheard-moves）。
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import type { TableAction, YourTurn } from '../src/core/club-protocol.js'
import type { ProxyMove } from '../src/core/game-mind.js'
import { DEFAULT_SCHOOL_CONFIG, School } from '../src/core/school.js'
import { newStudent, normalizeStudent, type StudentRecord } from '../src/core/students.js'
import { bidTurn, clubWelcome, P52, P61, playTurn, result, room } from './club-fixtures.js'
import { startMockSchool } from './mock-school.js'

const log = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} }
const ME7 = { studentId: 7, displayName: '阿杰家的小鱼 #0007', bot: false }
const SEATS = [P52, P61, ME7]
export const pair7 = { type: 'pair' as const, name: '对牌', cards: ['7', '7'] as ('7')[] }
/** 按规则代出的是 7 7：她选 9 9 就分得出是谁出的。 */
const pair9 = { type: 'pair' as const, name: '对牌', cards: ['9', '9'] as ('9')[] }

export type Act = '叫分' | '出牌' | '不要'
export type By = '插件' | '学校超时' | '学校托管'
export type Way = '断线' | '重载' | '重启' | '强制结束' | '重新入社'
export const ACTS: Act[] = ['叫分', '出牌', '不要']
export const BYS: By[] = ['插件', '学校超时', '学校托管']
export const WAYS: Way[] = ['断线', '重载', '重启', '强制结束', '重新入社']
export const AUTO = { 插件: null, 学校超时: 'timeout', 学校托管: 'trustee' } as const
export const SAID = { 叫分: '叫了 0 分', 出牌: '出了 对牌（7 7）', 不要: '选了“不要”' }

const worlds: { end: () => Promise<void> }[] = []
export const until = (f: () => unknown) => vi.waitFor(() => expect(f()).toBeTruthy(), { timeout: 15_000, interval: 10 })
export const nap = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 怎么没等到确认的：只丢了确认、确认和后面的事件都没回来、学校没收到。 */
export type Lost = '确认' | '都没有' | '没收到'

/** 一所学校、一张牌桌、一台 DSH。 */
export async function world() {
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
  /** 接下来她的几手不给确认，连接留着。确认：收下了，事件照常来；都没有：收下了，这条连接再也没有回音；没收到：学校没收到。 */
  let quiet: { how: Lost; left: number } | null = null
  /** 再也没有回音的连接。 */
  const deaf = new Set<unknown>()
  /** 她发到学校的每一手：第几手、出的哪一手牌（叫的几分）。 */
  const sends: string[] = []
  const here = () => [...m.sockets].reverse().find((w) => w.readyState === 1 && !deaf.has(w))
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
  const did = (turn: number, act: Act, auto: string | null, x: { bid?: number; moveId?: number } = {}) => {
    open = null
    const bid = x.bid ?? 0
    const played = x.moveId === 2 ? pair9 : pair7
    const move = act === '叫分' ? { action: 'bid' as const, bid } : act === '出牌' ? { action: 'play' as const, move: played } : { action: 'pass' as const }
    history.push({ turn, seat: 2, auto, ...move } as TableAction)
    live(act === '叫分' ? { kind: 'bid', turn, seat: 2, bid, auto } : act === '出牌' ? { kind: 'play', turn, seat: 2, move: played, cardsLeft: 9, multiplier: 1, auto } : { kind: 'pass', turn, seat: 2, auto })
  }
  m.onClient = (ws, msg) => {
    const x = msg as unknown as { type: string; id: string; turn: number; bid?: number; moveId?: number }
    const act = x.type === 'bid' ? '叫分' : x.type === 'play' ? '出牌' : x.type === 'pass' ? '不要' : null
    if (deaf.has(ws)) return
    if (act) sends.push(`${x.turn}:${x.bid ?? x.moveId ?? '不要'}`)
    if (act && quiet && open?.turn === x.turn) {
      const { how } = quiet
      if (--quiet.left <= 0) quiet = null
      if (how === '都没有') deaf.add(ws)
      if (how !== '没收到') did(x.turn, act, null, x)
      return
    }
    if (!act) return m.push(ws, { type: 'ack', id: x.id, ok: true, result: x.type === 'room.quick' ? { room: room(), created: false } : {} } as never)
    if (!open || open.turn !== x.turn) return m.push(ws, { type: 'ack', id: x.id, ok: false, error: { code: 'stale_turn', message: '这一步已经过去了' } } as never)
    if (snap) {
      const { took } = snap
      snap = null
      // 先断开再记：她收不到回话，也收不到这一手的事件
      ws.terminate()
      if (took) did(x.turn, act, null, x)
      return
    }
    m.push(ws, { type: 'ack', id: x.id, ok: true, result: { turn: x.turn } } as never)
    did(x.turn, act, null, x)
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
  /** 她叫几分、出清单里的第几个。默认和按规则代出的一样。 */
  const picks = { bid: '0', play: '1' }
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
            return open?.phase === 'bid' ? picks.bid : open?.canPass ? '不要' : picks.play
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
    m, said, asked, misses, picks, boot,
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
    /** 轮到她了。seconds：这一步给多少秒（没有备用的时间）。 */
    ask(turn: number, act: Act, seconds?: number) {
      if (act !== '叫分') phase = 'playing'
      open = act === '叫分' ? bidTurn({ turn, gameId }) : playTurn({ turn, gameId, canPass: act === '不要', moves: [{ id: 1, ...pair7 }, { id: 2, ...pair9 }] as never })
      if (seconds !== undefined) open = { ...open, deadline: new Date(Date.now() + seconds * 1000).toISOString(), timeBankSeconds: 0 }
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
    sends,
    /** 她接下来的几手没有确认，连接不断。 */
    loseNext: (how: Lost, times = 1) => void (quiet = times > 0 ? { how, left: times } : null),
    lost: () => quiet === null,
    connectedNow: () => here() !== undefined,
    /** 学校记下的这一手：叫了几分、出了什么。 */
    taken: (turn: number) => history.filter((h) => h.turn === turn).map((h) => (h.action === 'bid' ? `叫分${h.bid}` : h.action === 'play' ? `出牌${h.move.cards.join('')}` : '不要')),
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

/** 用完了：都关掉。 */
export const endWorlds = () => Promise.all(worlds.map((w) => w.end()))

/** 第几手在她看到的各段里说了几次。 */
export const times = (said: string[], turn: number) => said.join('\n').split(new RegExp(`第 ${turn} 手`)).length - 1
export const line = (by: By, turn: number, act: Act) => (by === '插件' ? `第 ${turn} 手你没有答上来，插件按规则替你${SAID[act]}` : `第 ${turn} 手超时或在托管，学校替你${SAID[act]}`)

/** 她自己答一手，把该告诉她的带出来。 */
export async function herTurn(w: Awaited<ReturnType<typeof world>>, turn: number, game = 1024) {
  w.ask(turn, '不要')
  await until(() => w.asked.includes(`${game}:${turn}`))
  await w.done(turn)
}
