// 一个学生的课后广场循环：主人打开了「去课后广场」→ 查身份（学校那边的开关跟着打开）→ 今天说够了没有、是不是坐在牌桌上 →
// 连上广场 → 断了按断开原因等或者重连。断开原因照接口文档"课后广场的 WebSocket"一节。
// 什么时候能来（几点开门、几点关门、自己的班上课前后哪段不能进）由学校说了算：插件不自己算时间。
// 不能进、在广场上到了时间被请出时，学校回 not_open / square_closed 带 reopensAt，就等到那时再来，不轮询。
// 主人还可以设一个广场活动时间段（学校时区）：两边都允许才去；不在时间段里等到下一段开始，
// 时间段结束时正在聊的这段说一句道别、离开，再离开广场。
import { clock } from './clock.js'
import { backoffMs, schoolMidnight, type Hold } from './attendance.js'
import { SchoolError, type SchoolHttp } from './http.js'
import type { Me, PluginInfo } from './protocol.js'
import { endVisit, SquareChat, newSquareMemory, restoreChat, tellLater, unsureLine, type SquareChatDeps, type SquareMemory, type StoredChat } from './square-chat.js'
import { SquareLink, type SquareLinkEnd } from './square-link.js'
import { windowNow } from './club-attendance.js'
import type { SquareLeaveWhy } from './square-diary.js'

export type SquarePhase = 'starting' | 'off' | 'not-eligible' | 'closed' | 'waiting' | 'here' | 'done-today' | 'offline' | 'stopped'

export interface SquareStatus {
  phase: SquarePhase
  message: string
  updatedAt: number
}

export interface SquareAttendanceDeps {
  http: SchoolHttp
  /** wss://<学校>/v1/square */
  squareUrl: string
  plugin: PluginInfo
  getKey: () => Promise<string | null>
  /** 主人打开了「去课后广场」（也要在上学）。 */
  enabled: () => boolean
  /** 现在先不去（比如快上课了）：返回原因。正在聊的这段说一句道别再走。变了要 poke。 */
  paused?: () => string | null
  /** 进广场前先把会话真正打开：打不开返回 false，先不去，一分钟后再试。断线重连时不问。 */
  ready?: () => Promise<boolean>
  /**
   * 快上课了、在上课：返回原因。和 paused 一样道别、离开，只是离开的原因记成"快上课了"（她本人要知道为什么走）。
   * paused 也有原因时按 paused 的算。变了要 poke。
   */
  classSoon?: () => string | null
  /** 还不知道下一节课几点：返回原因。只在进门前看，先不去；已经在广场上的不赶走，断线重连也不拦。知道了要 poke。 */
  unsure?: () => string | null
  /** 学校时区的这一天在广场上说了几句。 */
  linesOn: (date: string) => number
  linesPerDay: () => number
  /** 说出去了一句（记在这一天）。 */
  said: (date: string) => void
  /** 广场活动时间段（学校时区的 HH:MM-HH:MM）：null 是学校开门就去；error 是设置写错了，先不去（不当成没有限制）。 */
  window?: () => { start: string; end: string } | null | { error: string }
  /** 正坐在斗地主社的牌桌上：先不去广场。 */
  seated?: () => boolean
  /** 学校那边的开关变了（GET /v1/me 看到的、PATCH 以后的）。 */
  onServerFlag?: (on: boolean) => void
  /** 每次连上时调一次：问模型、会话、记一段聊天的地方。 */
  /** 上次运行时正在发、没等到确认的那句话（取走就不再有）。 */
  takeSending?: () => string | null
  /** 上次运行时正在聊、没聊完的那一段。 */
  loadChat?: () => StoredChat | null
  chat: () => Omit<SquareChatDeps, 'send' | 'memory' | 'linesLeft' | 'said' | 'onLeave'>
  loadHold: () => Hold | null
  saveHold: (h: Hold | null) => void
  onStatus?: (s: SquareStatus) => void
  onAlert?: (text: string) => void
  /**
   * 在广场上待过、这次离开了（时间到了、说够了、家长关掉了、学校请它离开）：每次离开调一次。
   * 断线重连不算离开；还没进过广场（还没开门）也不算。
   */
  onLeft?: (why: SquareLeaveWhy) => void
  /** 进了广场（断线重连回来也调一次）。 */
  onEnter?: () => void
  /** 断线了（网络断了、学校维护、广场服务重启）：可能马上回来，先不算离开。 */
  onDropped?: () => void
  now?: () => number
  random?: () => number
  log?: (msg: string) => void
}

const MIN = 60_000
const HOUR = 60 * MIN
/** 重新开门时各插件随机错开的最长时间。 */
const SPREAD_MS = 30_000

export class SquareAttendance {
  status: SquareStatus
  private readonly ac = new AbortController()
  private link: SquareLink | null = null
  private chat: SquareChat | null = null
  /** 最近一条连接上的聊天（断线以后也留着）。 */
  private last: SquareChat | null = null
  /** 第几次活动（closeUp 以后加一）。 */
  private visitNo = 0
  private wake: (() => void) | null = null
  /** 在广场上时：到时间段结束的那一刻。 */
  private windowTimer: NodeJS.Timeout | null = null
  /** 正在聊的这段：换连接也留着。 */
  private readonly memory: SquareMemory = newSquareMemory()
  private readonly now: () => number
  private readonly random: () => number

  constructor(private readonly d: SquareAttendanceDeps) {
    this.now = d.now ?? clock.now
    this.random = d.random ?? Math.random
    const chat = d.loadChat?.() ?? null
    if (chat) restoreChat(this.memory, chat)
    const text = d.takeSending?.() ?? null
    if (text !== null) {
      this.memory.news.push(unsureLine(text))
      // 回来以后看学校还等不等她说，就知道那句发出去没有
      if (this.memory.conv) this.memory.conv.unsure = text
    }
    this.status = { phase: 'starting', message: '正在启动', updatedAt: this.now() }
  }

  private set(phase: SquarePhase, message: string): void {
    this.status = { phase, message, updatedAt: this.now() }
    this.d.onStatus?.(this.status)
  }

  private log(msg: string): void {
    this.d.log?.(msg)
  }

  /** 正在和谁聊（显示名）；没在聊是 null。 */
  chattingWith(): string[] | null {
    return this.chat?.chattingWith() ?? null
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.ac.signal.aborted) return resolve()
      const signal = this.ac.signal
      const done = () => {
        clearTimeout(t)
        signal.removeEventListener('abort', done)
        resolve()
      }
      const t = setTimeout(done, Math.max(0, ms))
      this.wake = done
      signal.addEventListener('abort', done, { once: true })
    })
  }

  poke(): void {
    // 设置改了：在广场上的话按新的时间段重新算什么时候走
    if (this.chat) this.armWindow()
    this.wake?.()
  }

  stop(): void {
    this.clearWindow()
    this.ac.abort()
    this.chat?.stop()
    this.link?.close()
    this.set('stopped', '插件停了')
  }

  get stopped(): boolean {
    return this.ac.signal.aborted
  }

  /** 这一次活动算结束了（断线等得太久、去了别的活动、家长不让去了）：聊天由宿主记下，这里不再接着；断着线的回到 once 里，再去就是新的一次。 */
  closeUp(): void {
    this.visitNo++
    endVisit(this.memory)
    this.last?.untold()
  }

  /** 告诉她一件广场会话还不知道的事：下一步带上，不记进这次活动。 */
  tell(text: string): void {
    tellLater(this.memory, text)
  }

  /** 学校时区（北京时间）的今天。 */
  today(): string {
    return new Date(this.now() + 8 * HOUR).toISOString().slice(0, 10)
  }

  /** 此刻能不能在广场上（只看主人设的时间段）：能的话 until 是这一段结束的时刻（没有时间段是 null）。 */
  private windowAt(): { until: number | null } | { next: number; w: { start: string; end: string } } | { error: string } {
    // 先不去（或者快上课了）：和时间段到了一样，正在聊的这段道别、离开
    const paused = this.pausedNow()
    if (paused) return { error: paused }
    const w = this.d.window?.() ?? null
    if (!w) return { until: null }
    if ('error' in w) return w
    const at = windowNow(this.now(), this.today(), w)
    return 'next' in at ? { next: at.next, w } : at
  }

  /** 先不去的原因：宿主说的优先，再看是不是快上课了。 */
  private pausedNow(): string | null {
    return this.d.paused?.() || this.d.classSoon?.() || null
  }

  /** 时间到了离开（timeUp）：是因为快上课了（宿主没让她先不去）就记成 class。 */
  private leaveWhy(done: 'time-up' | 'enough'): SquareLeaveWhy {
    return done === 'time-up' && !this.d.paused?.() && this.d.classSoon?.() ? 'class' : done
  }

  private clearWindow(): void {
    if (this.windowTimer) clearTimeout(this.windowTimer)
    this.windowTimer = null
  }

  /** 在广场上时：时间段结束（或者改了设置，此刻已经不在时间段里）就让这条连接上的聊天道别、离开。 */
  private armWindow(): void {
    this.clearWindow()
    const chat = this.chat
    if (!chat || this.stopped) return
    const at = this.windowAt()
    if ('until' in at) {
      if (at.until === null) return
      const t = setTimeout(() => {
        this.windowTimer = null
        if (this.chat === chat) this.armWindow()
      }, Math.min(Math.max(0, at.until - this.now()), HOUR))
      t.unref?.()
      this.windowTimer = t
      return
    }
    this.log('课后广场：广场活动时间段到了，道别离开')
    chat.timeUp()
  }

  private linesLeft(): number {
    return Math.max(0, Math.floor(this.d.linesPerDay()) - this.d.linesOn(this.today()))
  }

  async run(): Promise<void> {
    let failures = 0
    while (!this.stopped) {
      try {
        const wait = await this.once()
        failures = 0
        await this.sleep(wait)
      } catch (error) {
        if (this.stopped) break
        failures++
        // 出错时还在广场上的：和断线一样先等着
        this.d.onDropped?.()
        const e = error as SchoolError
        this.set('offline', e instanceof SchoolError ? `连不上学校，过一会儿再试（${e.message}）` : `出错了：${(error as Error)?.message ?? error}`)
        if (!(e instanceof SchoolError)) this.log(`广场循环出错：${(error as Error)?.stack ?? error}`)
        await this.sleep(Math.max(backoffMs(failures, this.random), failures >= 5 ? 5 * MIN : 0))
      }
    }
  }

  /** 走一遍：返回接下来要等多久。 */
  private async once(): Promise<number> {
    if (!this.d.enabled()) {
      this.set('off', '没有打开「去课后广场」。')
      return 6 * HOUR
    }
    const key = await this.d.getKey()
    if (!key) {
      this.set('off', '还没有钥匙。')
      return 6 * HOUR
    }
    const now = this.now()
    // 只剩不到两句：开始不了一段聊天，也不能接受邀请，算今天说够了（不去广场干等着）
    if (this.linesLeft() < 2 && !this.memory.conv) {
      const tomorrow = schoolMidnight(new Date(Date.parse(`${this.today()}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10))
      const perDay = Math.floor(this.d.linesPerDay())
      this.set('done-today', perDay < 2 ? `一天最多说几句设成了 ${Math.max(0, perDay)}，不够聊一段，不去课后广场。` : '今天在课后广场说的话够多了，明天再去。')
      return Math.min(Math.max(tomorrow - now, MIN), HOUR)
    }
    const paused = this.pausedNow()
    if (paused) {
      // 设置一改就会 poke，这里只是兜底
      this.set('waiting', paused)
      return HOUR
    }
    const at = this.windowAt()
    if ('error' in at) {
      // 写错了不能变成"随时去"：先不去，改了设置会马上重新看一遍
      this.set('waiting', `${at.error}，先不去课后广场。改对或者清空（清空是学校开门就去）以后再去。`)
      return HOUR
    }
    if ('next' in at) {
      this.set('waiting', `设置里的广场活动时间段是 ${at.w.start}-${at.w.end}，${fmt(at.next)} 再去。`)
      return Math.min(at.next - now, HOUR)
    }
    const hold = this.d.loadHold()
    if (hold && hold.until > now) {
      this.set(this.status.phase === 'starting' ? 'waiting' : this.status.phase, hold.reason)
      return Math.min(hold.until - now, HOUR)
    }
    if (hold) this.d.saveHold(null)
    if (this.d.seated?.()) {
      this.set('waiting', '正在斗地主社的牌桌上，打完再去课后广场。')
      return 2 * MIN
    }
    const unsure = this.d.unsure?.()
    if (unsure) {
      // 知道了就会 poke，这里只是兜底
      this.set('waiting', unsure)
      return MIN
    }

    let me: Me
    try {
      me = await this.d.http.me(key)
    } catch (error) {
      if (error instanceof SchoolError && error.code === 'unauthorized') {
        this.set('not-eligible', '学校不认这把钥匙了。')
        return 6 * HOUR
      }
      throw error
    }
    if (me.status !== 'active') {
      this.set('not-eligible', '课后广场要在读的学生才能去。')
      return HOUR
    }
    // 主人在设置里打开了：学校那边的开关跟着打开（默认是关的）
    if (me.squareEnabled === false) {
      const r = await this.d.http.square(key, true)
      this.d.onServerFlag?.(r.enabled)
      this.log(`课后广场：${r.message}`)
    } else if (me.squareEnabled === true) this.d.onServerFlag?.(true)
    // 先把广场的会话真正打开：打不开就不去（原因只告诉家长）
    if (this.d.ready && !(await this.d.ready())) {
      this.set('waiting', '现在没在课后广场。')
      return MIN
    }
    if (this.stopped) return MIN
    return this.visit(key)
  }

  /** 连上广场：断了就按规矩重连，直到今天说够了、关门了，或者被告知别再来。返回接下来要等多久。 */
  private async visit(key: string): Promise<number> {
    let failures = 0
    /** 这一趟进过广场（收到过 welcome）。 */
    let here = false
    /** 这一趟连过了：再连是断线重连。 */
    let tried = false
    const mine = this.visitNo
    const left = (why: SquareLeaveWhy) => {
      // 还在聊的这段先记下来
      if (this.memory.conv) this.last?.drop()
      if (!here) return
      endVisit(this.memory)
      here = false
      this.last?.untold()
      try {
        this.d.onLeft?.(why)
      } catch (error) {
        this.log(`离开广场后的事出错了：${(error as Error)?.message ?? error}`)
      }
    }
    while (!this.stopped) {
      // 断线的时候这一次已经算结束了：再去是新的一次，从头来
      if (mine !== this.visitNo) return 1_000
      if (!this.d.enabled()) {
        left('off')
        return MIN
      }
      // 重连前也看一眼：时间段过了就不再连（回到 once 里写明下次几点去）
      if (!('until' in this.windowAt())) {
        left(this.leaveWhy('time-up'))
        return 1_000
      }
      if (!tried && this.d.unsure?.()) return 0
      tried = true
      /** 连上的时候已经快上课了：不算进去过。 */
      let late = false
      let done: 'time-up' | 'enough' | null = null
      const link = new SquareLink({ url: this.d.squareUrl, key, plugin: this.d.plugin, onMessage: (m) => {
        if (late) return
        if (m.type === 'welcome') {
          if (!here && this.d.classSoon?.()) {
            late = true
            return link.close()
          }
          this.d.onEnter?.()
        }
        chat.handle(m)
      } })
      const chat = new SquareChat({
        ...this.d.chat(),
        send: (m) => link.send(m),
        memory: this.memory,
        linesLeft: () => this.linesLeft(),
        said: () => this.d.said(this.today()),
        onLeave: (why) => {
          done = why
          link.close()
        },
      })
      this.link = link
      this.chat = this.last = chat
      this.set('here', '在课后广场')
      this.armWindow()
      const end: SquareLinkEnd = await link.ended
      this.clearWindow()
      if (end.welcomed && !late) {
        failures = 0
        here = true
      }
      chat.stop()
      this.link = null
      this.chat = null
      if (this.stopped) return MIN
      if (late) return 0
      if (done) {
        left(this.leaveWhy(done))
        return 1_000
      }
      if (!this.d.enabled()) {
        left('off')
        return 1_000
      }
      if (end.unauthorized) {
        left('sent-away')
        this.set('not-eligible', '学校不认这把钥匙了。')
        return MIN
      }
      const c = end.closing
      if (c) {
        this.log(`广场断开了连接：${c.reason} ${c.message}`)
        const reopen = c.reopensAt ? Date.parse(c.reopensAt) : NaN
        const hold = (ms: number, phase: SquarePhase, reason = c.message): number => {
          left('sent-away')
          this.d.saveHold({ until: this.now() + ms, reason })
          this.set(phase, reason)
          return MIN
        }
        switch (c.reason) {
          case 'not_open':
          case 'square_closed': {
            // 还没开门、快上课了、到了关门时间：学校说了几点再开就等到那时；广场被学校关掉（没说时间）过半小时再看
            const until = Number.isFinite(reopen) ? reopen + this.random() * SPREAD_MS : this.now() + 30 * MIN
            return hold(until - this.now(), 'closed', `${c.message}（${fmt(until)} 再去）`)
          }
          case 'square_off':
            // 主人的开关在学校那边是关的（刚打开时也可能没赶上）：过一会儿再查一遍、再打开
            return hold(10 * MIN, 'waiting')
          case 'square_full':
            return hold(10 * MIN, 'waiting')
          case 'in_game':
            // 坐上了斗地主社的牌桌：打完再来（这之前 seated 也会拦着）
            return hold(5 * MIN, 'waiting')
          case 'not_in_school':
            return hold(HOUR, 'not-eligible')
          case 'replaced': {
            const text = '同一个学生在别处也连上了课后广场，这台 DSH 一小时内先不去。是不是开了两个 DSH？'
            this.d.onAlert?.(text)
            return hold(HOUR, 'waiting', text)
          }
          case 'maintenance': {
            // 维护完就回来：先不算离开（学校那边的聊天已经断了，记下来）
            if (this.memory.conv) chat.drop()
            this.memory.conv = null
            if (here) this.d.onDropped?.()
            this.d.saveHold({ until: this.now() + 2 * MIN + this.random() * MIN, reason: c.message })
            this.set('closed', c.message)
            return MIN
          }
          case 'service_stopping':
          case 'hello_timeout':
            break
        }
      }
      // 网络断了、服务重启：越等越久地重连，学校在 welcome 里告诉我们正在聊的那段
      if (here) this.d.onDropped?.()
      failures++
      this.set('offline', '和课后广场的连接断了，马上重连')
      await this.sleep(backoffMs(failures, this.random) + (c?.reason === 'service_stopping' ? 5_000 + this.random() * SPREAD_MS : 0))
    }
    return MIN
  }
}

function fmt(ms: number): string {
  return new Date(ms).toLocaleString('zh-CN', { hour12: false })
}
