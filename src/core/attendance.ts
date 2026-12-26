// 一个学生的上学循环：查身份 → 查校历 → 等到开门 → 连上去上课 → 断了按规矩重连 → 下课 → 等下一节。
// 断开原因怎么处理照接口文档"连不上学校时怎么办"和"断开原因"两节。
import { clock } from './clock.js'
import { ClassLink, type LinkEnd } from './class-link.js'
import { Classroom, type ClassroomDeps } from './classroom.js'
import { readStatusFile, SchoolError, type SchoolHttp } from './http.js'
import type { Me, PluginInfo, SchoolCalendar, Summary } from './protocol.js'
import { atLocal, nextLesson, zoneOffsetMinutes, type LessonWindow, type TimetableOptions } from './timetable.js'
import type { LinkEndInfo } from './replay.js'

/** 学校时区里某一天的零点。时区不认识就按北京时间。 */
export function schoolMidnight(date: string, timeZone?: string | null): number {
  const noon = Date.parse(`${date}T12:00:00Z`)
  const offset = (timeZone ? zoneOffsetMinutes(timeZone, noon) : null) ?? 480
  return atLocal(date, '00:00', offset)
}

export type Phase =
  | 'starting'
  | 'no-key'
  | 'unauthorized'
  | 'waiting-assignment' // 待分班、排队
  | 'left' // 已退学或被开除
  | 'suspended'
  | 'maintenance'
  | 'on-break'
  | 'waiting' // 等下一节课
  | 'in-class'
  | 'replaced'
  | 'offline' // 连不上学校
  | 'stopped'

export interface AttendanceStatus {
  phase: Phase
  /** 给机器人的主人看的一句话。 */
  message: string
  nextLessonAt: number | null
  /**
   * 下一节课（或者正在上的这一节）开门的时刻：等下一节课（waiting）、在上课（in-class，包括课上断线重连）、
   * 学校在维护、这节课被别处顶替时有，别的时候是 null。
   * 插件按它算"快上课了"：这之前把斗地主这局打完、在广场上道别，不能一边在教室、一边在牌桌上或者广场上。
   */
  opensAt: number | null
  /**
   * 知不知道下一节课几点：插件刚启动、还没读到课表时不知道，算出过一次就知道，查明不用上课（放假、退学、等分班、停课）也算知道。
   * 不知道时先不去课后广场、不开新的牌局：可能正好在上课。
   */
  known: boolean
  me: Me | null
  updatedAt: number
}

export interface ResumePoint {
  date: string
  sessionId: number
  lastSeq: number
}

export interface Hold {
  until: number
  reason: string
}

export interface AttendanceDeps {
  http: SchoolHttp
  /** wss://<学校>/v1/class */
  classUrl: string
  /** 状态文件的地址；没有就不读。 */
  statusUrl?: string | null
  plugin: PluginInfo
  maxRounds: () => number
  getKey: () => Promise<string | null>
  /** 每节课开始时调一次：classroom 用的 think、设置等。 */
  classroom: (lesson: LessonWindow) => Omit<ClassroomDeps, 'send'>
  /** 返回存下来的那一份（去掉了同学的原话）。 */
  onSummary: (summary: Summary, sessionId: number) => Summary | void
  onStatus?: (s: AttendanceStatus) => void
  /** 要告诉机器人的主人的事（被顶替、被停课……）。 */
  onAlert?: (text: string) => void
  loadResume: () => ResumePoint | null
  saveResume: (r: ResumePoint | null) => void
  /** 到什么时刻以前不要连学校（被顶替、停课、放假）。要存进档案：热重载、poke 以后还要记得。 */
  loadHold?: () => Hold | null
  saveHold?: (h: Hold | null) => void
  /** 已经存下的小结编号，用来补拉下课时没收到的小结。 */
  knownSummaries: () => number[]
  /**
   * 进教室前问一句：她现在还在别处吗（坐在斗地主的牌桌上、在课后广场上）。返回原因就先不进，过几秒再看；
   * 不能一边在教室上课，一边在别处。课上断线重连不问。
   */
  busy?: () => string | null
  /** 进教室前先把这节课的会话真正打开：打不开返回 false，先不进，一分钟后再试。课上断线重连不问。 */
  ready?: (lesson: LessonWindow) => Promise<boolean>
  /** 完整上课记录：每节课开始时要一个录制器，这节课结束时（下课、被断开不再回来、插件停了）调 done。不提供或返回 null 就不录。 */
  recorder?: (lesson: LessonWindow) => { tap: (dir: 'in' | 'out', frame: unknown) => void; linkEnded: (end: LinkEndInfo) => void; done: () => void } | null
  timetable?: () => TimetableOptions
  now?: () => number
  random?: () => number
  log?: (msg: string) => void
}

const MIN = 60_000
const HOUR = 60 * MIN
/**
 * 开门以后各插件随机错开的最长时间：大家算出的开门时刻是同一秒，一起连上来学校要同时处理一大波 hello。
 * 开课前 15 分钟就开门，晚几十秒进教室不耽误上课。维护结束后回来也照样错开。
 */
export const DOOR_SPREAD_MS = 60_000

/** 进教室前她还在别处（busy）：过多久再看一次。 */
export const BUSY_RECHECK_MS = 5_000

/** 还不知道下一节课几点时，最多隔多久再问一次学校。 */
export const UNKNOWN_RECHECK_MS = 60_000

/** 她自己的会话打不开、先没进教室：过多久再试。 */
export const SHUT_RECHECK_MS = 60_000

/**
 * 这个学生周末上不上课：学校周末有自习（校历的 weekendStudy，旧服务器没有当有），而且家长没关掉她的周末自习
 * （GET /v1/me 的 weekendStudy，旧服务器没有当去）。两个都是才去。返回一份改过 weekendStudy 的校历，给 nextLesson 用。
 */
export function studentCalendar(cal: SchoolCalendar, me: Pick<Me, 'weekendStudy'>, opts: TimetableOptions = {}): SchoolCalendar {
  const school = cal.weekendStudy ?? opts.weekendStudy ?? true
  return { ...cal, weekendStudy: school && me.weekendStudy !== false }
}

/** 她现在用不用上课：在读，或者停课已经到期了。 */
const attends = (me: Me, now: number): boolean => me.status === 'active' || (me.status === 'suspended' && !(me.suspendedUntil && Date.parse(me.suspendedUntil) > now))

export function backoffMs(failures: number, random: () => number = Math.random): number {
  const base = Math.min(60_000, 2_000 * 2 ** Math.max(0, failures - 1))
  return Math.round(base * (0.5 + random()))
}

export class Attendance {
  status: AttendanceStatus
  private readonly ac = new AbortController()
  private link: ClassLink | null = null
  /** 最近一节课的课堂：下课后经 HTTP 补拉到这节课的小结时交给它，送进上课会话的最后一步。 */
  private room: Classroom | null = null
  private wake: (() => void) | null = null
  /** 最近一次读到的校历（时区、开门时间）。 */
  private cal: SchoolCalendar | null = null
  /** 这一节课开门以后随机等多久再进教室。 */
  private spread: { opensAt: number; ms: number } | null = null
  /** 到了进教室的时刻她还在别处：这节课。等她的这几秒里不再问学校，只看她忙完没有。 */
  private busyWin: LessonWindow | null = null
  /** 学校在 closing 里告诉的下一节课时刻。 */
  private hint: number | null = null
  /** 上次看时她不用上课（没有钥匙、等分班、停课、不在学校了）：又能上课时要先读到课表，才算知道下一节课几点。 */
  private idle = false
  private readonly now: () => number
  private readonly random: () => number

  constructor(private readonly d: AttendanceDeps) {
    this.now = d.now ?? clock.now
    this.random = d.random ?? Math.random
    this.status = { phase: 'starting', message: '正在启动', nextLessonAt: null, opensAt: null, known: false, me: null, updatedAt: this.now() }
  }

  /** opensAt 没传就清掉，免得下课以后还当成"快上课了"；known 没传就不变。 */
  private set(phase: Phase, message: string, extra: Partial<AttendanceStatus> = {}): void {
    this.status = { ...this.status, phase, message, opensAt: null, ...extra, updatedAt: this.now() }
    this.d.onStatus?.(this.status)
  }

  /** 查明她现在不用上课。 */
  private out(phase: Phase, message: string): void {
    this.idle = true
    this.set(phase, message, { known: true })
  }

  /** 下一节课（或者正在上的这一节）；没有是 null。 */
  private async nextWindow(me: Me): Promise<{ cal: SchoolCalendar; win: LessonWindow | null }> {
    // 刚能上课：读到课表以前，不知道现在是不是正在上课
    if (this.idle) {
      this.idle = false
      this.set(this.status.phase, this.status.message, { known: false })
    }
    const cal = await this.d.http.calendar()
    this.cal = cal
    const now = this.now()
    // 周末上不上：学校有周末自习、家长也没关掉她的周末自习才去（关掉的周末下一节课算到周一）
    const opts = this.d.timetable?.() ?? {}
    const win = nextLesson(now, me.slot, studentCalendar(cal, me, opts), opts)
    if (!win) return { cal, win }
    // 学校上次说过下一节课的时刻（closing 的 nextLessonAt），比自己算的晚：听学校的
    if (this.hint !== null && this.hint <= now) this.hint = null
    if (this.hint === null || win.startsAt >= this.hint - MIN) return { cal, win }
    const doors = (cal.doorsOpenMinutesBefore ?? 15) * MIN
    return { cal, win: { ...win, opensAt: this.hint - doors, startsAt: this.hint, endsAt: this.hint + (win.endsAt - win.startsAt) } }
  }

  /**
   * 先不连学校的这段时间（维护、被顶替……）：也读一次课表，这节课的时段里照样不去广场、不开新的牌局。
   * 读不到就照旧。返回过多久再看。
   */
  private async holding(me: Me, hold: Hold): Promise<number> {
    let lesson: Partial<AttendanceStatus> = { opensAt: this.status.opensAt }
    let endsAt = Infinity
    if (attends(me, this.now())) {
      try {
        const { win } = await this.nextWindow(me)
        lesson = { opensAt: win?.opensAt ?? null, known: true }
        if (win && win.opensAt <= this.now()) endsAt = win.endsAt
      } catch (error) {
        this.log(`读课表失败：${(error as Error)?.message ?? error}`)
      }
    } else {
      this.idle = true
      lesson = { known: true }
    }
    this.set(this.status.phase === 'starting' ? 'waiting' : this.status.phase, hold.reason, { nextLessonAt: null, ...lesson })
    // 一次最多睡一小时：中间学校可能解除（比如撤销误判的停课）；这节课下课了重新算
    const now = this.now()
    return Math.max(0, Math.min(hold.until - now, HOUR, endsAt - now, this.status.known ? HOUR : UNKNOWN_RECHECK_MS))
  }

  private log(msg: string): void {
    this.d.log?.(msg)
  }

  /** 等 ms 毫秒；stop() 或 poke() 会提前叫醒。 */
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

  /** 设置改了、刚报完名：马上重新看一遍。 */
  poke(): void {
    this.wake?.()
  }

  stop(): void {
    this.ac.abort()
    this.link?.close()
    this.set('stopped', '插件停了')
  }

  get stopped(): boolean {
    return this.ac.signal.aborted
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
        const e = error as SchoolError
        if (e instanceof SchoolError && e.transient) {
          const msg = await this.offlineMessage(failures, e.message)
          // 连不上学校时还记着下一节课什么时候开门：快上课了照样让社团、广场收尾
          this.set('offline', msg, { opensAt: this.status.opensAt })
        } else {
          this.set('offline', `出错了：${(error as Error)?.message ?? error}`, { opensAt: this.status.opensAt })
          this.log(`上学循环出错：${(error as Error)?.stack ?? error}`)
        }
        const wait = Math.max(backoffMs(failures, this.random), failures >= 5 ? 5 * MIN : 0)
        await this.sleep(this.status.known ? wait : Math.min(wait, UNKNOWN_RECHECK_MS))
      }
    }
  }

  private async offlineMessage(failures: number, fallback: string): Promise<string> {
    if (failures < 3 || !this.d.statusUrl) return `连不上学校，过一会儿再试（${fallback}）`
    const s = await readStatusFile(this.d.statusUrl)
    if (s?.status === 'maintenance') return `学校在维护：${s.message ?? ''}`
    if (s?.status === 'down') return `学校的服务器出了故障，正在抢修：${s.message ?? ''}。插件会继续尝试。`
    if (s?.status === 'ok') return '学校那边一切正常，多半是这边到学校的网络有问题。插件会继续尝试。'
    return `连不上学校，过一会儿再试（${fallback}）`
  }

  /** 走一遍：返回接下来要等多久。 */
  private async once(): Promise<number> {
    const key = await this.d.getKey()
    if (!key) {
      this.out('no-key', '还没报名，或者钥匙没存好。用 /school 报名。')
      return 6 * HOUR
    }
    // 在等她离开牌桌、广场：几秒看一次，不每次都问学校（身份、校历几秒里不会变），这节课没下课就接着等
    const waiting = this.busyWin
    this.busyWin = null
    if (waiting && this.now() < waiting.endsAt) return this.enter(key, waiting)
    let me: Me
    try {
      me = await this.d.http.me(key)
    } catch (error) {
      if (error instanceof SchoolError && error.code === 'unauthorized') {
        this.out('unauthorized', '学校不认这把钥匙了（可能换过钥匙）。用 /school key-reset 换一把。')
        return 6 * HOUR
      }
      throw error
    }
    this.status.me = me
    const now = this.now()
    const hold = this.d.loadHold?.() ?? null
    if (hold && hold.until > now) return this.holding(me, hold)
    if (hold) this.d.saveHold?.(null)
    if (me.status === 'pending' || me.status === 'waitlisted') {
      this.out('waiting-assignment', me.status === 'pending' ? '报好名了，等分班：学校每个整点分一次，最晚一小时。' : '这个时段满了，正在排队等位：每个整点有空座就补进去。')
      // 学校每个整点分班、补空座：整点过 1～2 分钟再问，分好了马上知道，赶得上当天还没开门的课
      return HOUR - (now % HOUR) + MIN + this.random() * MIN
    }
    if (me.status === 'dropped' || me.status === 'expelled') {
      this.out('left', me.status === 'dropped' ? '已经退学了。想回来用 /school re-enroll。' : '被学校开除了。')
      return 12 * HOUR
    }
    if (me.status === 'suspended' && me.suspendedUntil && Date.parse(me.suspendedUntil) > now) {
      this.out('suspended', `正在停课，${new Date(me.suspendedUntil).toLocaleString('zh-CN', { hour12: false })} 以后才能回去上课。`)
      return Math.min(6 * HOUR, Date.parse(me.suspendedUntil) - now + MIN)
    }

    const { cal, win } = await this.nextWindow(me)
    if (cal.maintenance) {
      this.set('maintenance', maintenanceText(cal.maintenance, now), { opensAt: win?.opensAt ?? null, known: true })
      return 5 * MIN + this.random() * MIN
    }
    if (!win) {
      this.set('on-break', breakText(cal), { nextLessonAt: null, known: true })
      return 12 * HOUR
    }
    const lesson = { nextLessonAt: win.startsAt, opensAt: win.opensAt, known: true }
    // 开门以后随机等一会儿再进教室（这一节课抽一次，之后醒来不再重抽）
    if (this.spread?.opensAt !== win.opensAt) this.spread = { opensAt: win.opensAt, ms: this.random() * DOOR_SPREAD_MS }
    const enterAt = win.opensAt + this.spread.ms
    if (now < win.opensAt) {
      this.set('waiting', `下一节课在 ${new Date(win.startsAt).toLocaleString('zh-CN', { hour12: false })}。`, lesson)
      // 一次最多睡一小时：中间校历可能变（放假、维护）
      return Math.min(enterAt - now, HOUR)
    }
    if (now < enterAt) {
      this.set('waiting', `开门了，${Math.ceil((enterAt - now) / 1000)} 秒后进教室（各插件错开一点，免得一起挤进去）。`, lesson)
      return enterAt - now
    }
    // 打开上课会话要一会儿：先写下这节课的时间，免得这时候去了广场
    if (!this.status.known || this.status.opensAt !== win.opensAt) this.set('waiting', '正在进教室。', lesson)
    return this.enter(key, win)
  }

  /** 到了进教室的时刻：她还在别处就先等，不然进教室上这节课。返回接下来要等多久。 */
  private async enter(key: string, win: LessonWindow): Promise<number> {
    // 她还在别处（斗地主这局还没打完、还在广场上道别）：先不进，过几秒再看。不能同时在两处
    const busy = this.d.busy?.() ?? null
    if (busy) {
      this.busyWin = win
      this.set('waiting', `${busy}，马上进教室。`, { nextLessonAt: win.startsAt, opensAt: win.opensAt })
      return BUSY_RECHECK_MS
    }
    // 先把这节课的会话真正打开：打不开就先不进，过一会儿再试（原因只告诉家长）
    if (this.d.ready && !(await this.d.ready(win))) {
      if (this.stopped) return MIN
      this.busyWin = win
      this.set('waiting', '现在没在上课。', { nextLessonAt: win.startsAt, opensAt: win.opensAt })
      return SHUT_RECHECK_MS
    }
    if (this.stopped) return MIN
    await this.attend(key, win)
    // 下课了：不再算"在上课"，社团、广场马上能去（学校改了上课时间的，重新算好以前不知道下一节课几点）。
    // 被顶替、停课这些情况 attend 里已经写了状态
    if (!this.stopped && (this.status.phase === 'in-class' || this.status.phase === 'offline')) this.set('waiting', '下课了。', { nextLessonAt: null, known: this.hint === null })
    // 学校刚说了下一节课的时刻：马上按它重新排
    if (this.hint !== null) return 0
    await this.fetchMissedSummaries(key)
    return MIN
  }

  /** 上一节课：断了就按规矩重连，直到下课或者被告知别再来。 */
  private async attend(key: string, win: LessonWindow): Promise<void> {
    const saved = this.d.loadResume()
    // 新的课堂（插件刚启动、热重载过）：前面的事都不记得了，请学校从头补发这节课（lastSeq 0）。
    // 补发的事标着"补发"进了课堂记录，下一步的 AI 就知道这节课前面讲了什么；同一个课堂里断线重连还是接着 lastSeq。
    let resume = saved && saved.date === win.date ? { sessionId: saved.sessionId, lastSeq: 0 } : null
    const room = new Classroom({ ...this.d.classroom(win), send: (m) => this.link?.send(m) ?? Promise.resolve({ type: 'ack', id: '', ok: false, error: { code: 'disconnected', message: '' } }), onSummary: (s, id) => this.d.onSummary(s, id) })
    this.room = room
    let failures = 0
    const rec = this.d.recorder?.(win) ?? null
    try {
      while (!this.stopped) {
        this.set('in-class', '在上课', { nextLessonAt: win.startsAt, opensAt: win.opensAt })
        const link = new ClassLink({
          url: this.d.classUrl,
          key,
          plugin: this.d.plugin,
          maxRounds: this.d.maxRounds(),
          resume,
          onMessage: (m) => {
            // 一进教室就存盘：插件被强制结束后还知道是哪节课，回来请学校补发
            if (m.type === 'welcome') this.d.saveResume({ date: win.date, sessionId: m.session.sessionId, lastSeq: 0 })
            room.handle(m)
          },
          ...(rec ? { tap: rec.tap } : {}),
        })
        this.link = link
        const end: LinkEnd = await link.ended
        room.disconnected()
        rec?.linkEnded({ code: end.code, closing: end.closing, unauthorized: end.unauthorized })
        if (end.welcomed) failures = 0
        this.link = null
        // 插件已经停了（卸载、热重载）：不再写存档，免得把旧的状态写回去
        if (this.stopped) return
        if (link.sessionId !== null) {
          resume = { sessionId: link.sessionId, lastSeq: link.lastSeq }
          this.d.saveResume({ date: win.date, ...resume })
        }
        if (end.unauthorized) {
          this.out('unauthorized', '学校不认这把钥匙了。用 /school key-reset 换一把。')
          return
        }
        const c = end.closing
        if (c) {
          this.log(`学校断开了连接：${c.reason} ${c.message}`)
          switch (c.reason) {
            case 'session_over': {
              // 门还没开：学校告诉了下一节课的时刻（新版服务器才带 nextLessonAt）
              const next = c.nextLessonAt ? Date.parse(c.nextLessonAt) : NaN
              if (!end.welcomed && next > this.now()) {
                // 说的就是这一节（本机的钟快了，或者上课服务开门晚了）：别马上重连，越等越久，最晚到开课再连
                if (next <= win.startsAt + MIN) {
                  failures++
                  await this.sleep(Math.min(backoffMs(failures, this.random), next - this.now() + 1_000 + this.random() * 2_000))
                  continue
                }
                // 说的是更晚的一节（学校改了上课时间）：回去按它重新排
                this.hint = next
                return
              }
              // 下课了，或者门还没开、上课服务在重启：过了下课时间就算这节课结束
              if (this.now() >= win.endsAt) return
              failures++
              await this.sleep(backoffMs(failures, this.random) + (end.welcomed ? 0 : 20_000))
              continue
            }
            case 'replaced': {
              const text = '同一个学生在别处也连上了学校，这台 DSH 这节课先不去了。是不是开了两个 DSH？'
              this.d.saveHold?.({ until: win.endsAt + MIN, reason: text })
              this.set('replaced', text, { opensAt: win.opensAt })
              this.d.onAlert?.(text)
              return
            }
            case 'suspended':
            case 'expelled': {
              // 停到什么时候以 GET /v1/me 为准；查不到就过一会儿再看
              let until = this.now() + (c.reason === 'expelled' ? 24 * HOUR : HOUR)
              if (c.reason === 'suspended') {
                const me = await this.d.http.me(key).catch(() => null)
                const end = me?.suspendedUntil ? Date.parse(me.suspendedUntil) : NaN
                // 学校给的结束时间已经过去、却还说在停课：至少等 5 分钟，免得每分钟连一次
                if (Number.isFinite(end)) until = Math.max(this.now() + 5 * MIN, Math.min(end, this.now() + 6 * HOUR))
              }
              this.d.saveHold?.({ until, reason: c.message })
              this.out(c.reason === 'expelled' ? 'left' : 'suspended', c.message)
              this.d.onAlert?.(c.message)
              return
            }
            case 'on_break': {
              // 用学校的时区和开门时间
              const doors = (this.cal?.doorsOpenMinutesBefore ?? 15) * MIN
              const first = c.firstLessonAt ? Date.parse(c.firstLessonAt) - doors : NaN
              const reopen = c.reopensOn ? schoolMidnight(c.reopensOn, this.cal?.timezone) : NaN
              const until = Number.isFinite(first) ? first : Number.isFinite(reopen) ? reopen : this.now() + 12 * HOUR
              this.d.saveHold?.({ until, reason: c.message })
              this.set('on-break', c.message)
              return
            }
            case 'maintenance':
              // 维护中被断开的插件很多：回来的时刻随机错开
              this.d.saveHold?.({ until: this.now() + 5 * MIN + this.random() * DOOR_SPREAD_MS, reason: c.message })
              this.set('maintenance', c.message, { opensAt: win.opensAt })
              return
          }
        }
        // 网络断了：越等越久地重连，带上 sessionId 和 lastSeq 续课
        if (this.now() >= win.endsAt + 2 * MIN) return
        failures++
        // 课上断线：还算在上课（opensAt 留着），重连回来不用再问她在不在别处
        this.set('offline', await this.offlineMessage(failures, '连接断了'), { nextLessonAt: win.startsAt, opensAt: win.opensAt })
        await this.sleep(backoffMs(failures, this.random))
      }
    } finally {
      // 连接关了：课堂不再做事，只有下课后的最后一步照送（小结还没来的接着等一会儿）
      room.stop()
      try {
        rec?.done()
      } catch {
        // 存不下来不影响上学
      }
    }
  }

  /** 下课时没在线、没收到小结：从 GET /v1/me/summaries 补上。 */
  private async fetchMissedSummaries(key: string): Promise<void> {
    try {
      const known = new Set(this.d.knownSummaries())
      const r = await this.d.http.summaries(key, 3)
      for (const s of r.summaries.slice().reverse()) {
        if (known.has(s.sessionId)) continue
        const kept = this.d.onSummary(s, s.sessionId) ?? s
        // 刚下课的这一节：小结一起送进她的上课会话
        this.room?.takeSummary(kept, s.sessionId)
      }
    } catch (error) {
      this.log(`补拉放学小结失败：${(error as Error).message}`)
    }
  }
}

export function maintenanceText(m: NonNullable<SchoolCalendar['maintenance']>, now: number): string {
  const back = m.expectedBackAt ? Date.parse(m.expectedBackAt) : null
  if (back === null) return `学校在维护：${m.message}`
  if (back <= now) return `学校在维护：${m.message}（维护比预计的久，请稍候）`
  return `学校在维护：${m.message}（预计 ${new Date(back).toLocaleString('zh-CN', { hour12: false })} 恢复）`
}

export function breakText(cal: SchoolCalendar): string {
  if (cal.state === 'not_started') return cal.openingDay ? `还没开学，${cal.openingDay} 开学。` : '还没开学，开学时间另行通知。'
  if (cal.state === 'on_break') return `放${cal.breakName ?? '假'}中，${cal.reopensOn ? `${cal.reopensOn} 开学` : '开学时间另行通知'}。`
  return '近期没有课。'
}
