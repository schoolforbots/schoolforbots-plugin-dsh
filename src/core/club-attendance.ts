// 一个学生的社团循环：查身份 → 查校历（社团开没开、什么时候关门）→ 机器人的主人设的时间段、今天打够了没有 → 连上去打牌 →
// 断了按断开原因等或者重连。断开原因照接口文档"社团的断开原因"一节。
// 社团按校历的 clubs.closures 关门：周一到周五的上课时间（每个时段从开门到收尾）、每天夜里；周末的自习不关社团。插件自己也守着：快上课了（paused）不开新的一局，
// 正在打的这局打完、还没开打的离开牌桌，上学循环等她离开牌桌再进教室，不会一边上课一边打牌。
import { clock } from './clock.js'
import { schoolMidnight, backoffMs, maintenanceText, type Hold } from './attendance.js'
import { ClubLink, type ClubLinkEnd } from './club-link.js'
import { ClubTable, type ClubTableDeps } from './club-table.js'
import type { TableWhere } from './live-status.js'
import type { GameJournal } from './game-journal.js'
import { SchoolError, type SchoolHttp } from './http.js'
import type { Me, PluginInfo, SchoolCalendar } from './protocol.js'
import { atLocal, zoneOffsetMinutes } from './timetable.js'
import type { LinkEndInfo } from './replay.js'

export type ClubPhase = 'starting' | 'off' | 'not-eligible' | 'closed' | 'waiting' | 'playing' | 'done-today' | 'maintenance' | 'offline' | 'stopped'

export interface ClubStatus {
  phase: ClubPhase
  message: string
  updatedAt: number
}

export interface ClubResume {
  roomId: string
  lastSeq: number
}

export interface ClubAttendanceDeps {
  http: SchoolHttp
  /** wss://<学校>/v1/club */
  clubUrl: string
  plugin: PluginInfo
  getKey: () => Promise<string | null>
  /** 机器人的主人打开了入社开关。 */
  enabled: () => boolean
  /**
   * 现在先不去（比如还不知道把她的会话开在哪、快上课了）：返回原因。正在打的这一局打完再走，不中途离桌；
   * 坐在牌桌上但还没开打的，poke 时离开牌桌。变了要 poke。
   */
  paused?: () => string | null
  /**
   * 还不知道下一节课几点：返回原因。先不开新的一局，正在打的照常打完；还坐在牌桌上的（断线、重启回来）照样回去。
   * 不算离开社团。知道了要 poke。
   */
  unsure?: () => string | null
  /** 去社团前先把下一局的会话真正打开：打不开返回 false，先不去，一分钟后再试。还坐在牌桌上（重连）时不问。 */
  ready?: () => Promise<boolean>
  /** 学校时区的这一天已经打了几局。 */
  gamesOn: (date: string) => number
  gamesPerDay: () => number
  /** 机器人的主人让它这一天（学校时区）休息：不去社团，还是社员。 */
  restingOn?: (date: string) => boolean
  /** 机器人的主人设的社团活动时间段（学校时区的 HH:MM-HH:MM）；null 是社团开门就去。 */
  /** 社团活动时间段：null 是没有限制；error 是设置写错了，不去（不当成没有限制）。 */
  window: () => { start: string; end: string } | null | { error: string }
  /** 进了社团（断线重连回来也调一次）。 */
  onEnter?: () => void
  /** 每次连上时调一次：牌桌要的 ask、设置、记一局的地方。 */
  table: (today: () => string) => Omit<ClubTableDeps, 'send' | 'onRoom' | 'onDone' | 'wantMore' | 'today'>
  loadResume: () => ClubResume | null
  saveResume: (r: ClubResume | null) => void
  loadHold: () => Hold | null
  saveHold: (h: Hold | null) => void
  /** 学校说不是社员：把机器人的主人的入社开关关掉。 */
  onNotMember?: (message: string) => void
  onStatus?: (s: ClubStatus) => void
  onAlert?: (text: string) => void
  /** 完整对局记录：连接上收发的每条消息、连接断开。一局一局怎么切由 table 的 onGame 管。 */
  recorder?: { tap: (dir: 'in' | 'out', frame: unknown) => void; linkEnded: (end: LinkEndInfo) => void }
  now?: () => number
  random?: () => number
  log?: (msg: string) => void
}

const MIN = 60_000
const HOUR = 60 * MIN
/** 重新开门时各插件随机错开的最长时间，免得同一时刻一起连上来。 */
const SPREAD_MS = 30_000

/** 维护期间多久看一次校历：20～40 秒，随机错开。维护提前结束也能很快回来。 */
export function maintenancePollMs(random: () => number): number {
  return 20_000 + random() * 20_000
}

/** 学校时区的下一天。 */
function nextDate(date: string): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
}

/** 机器人的主人设的时间段，换成绝对时刻：这一天的开始、结束（结束早于开始表示跨过午夜）。 */
export function windowOn(date: string, w: { start: string; end: string }, timeZone?: string): { from: number; to: number } {
  const noon = Date.parse(`${date}T12:00:00Z`)
  const offset = (timeZone ? zoneOffsetMinutes(timeZone, noon) : null) ?? 480
  const from = atLocal(date, w.start, offset)
  let to = atLocal(date, w.end, offset)
  if (to <= from) to += 86_400_000
  return { from, to }
}

/**
 * 此刻在不在时间段里（today 是学校时区的今天）：在的话给这一段的结束时刻 until，不在的话给下一段的开始时刻 next。
 * 跨过午夜的时间段，昨天开始的那一段也算。
 */
export function windowNow(now: number, today: string, w: { start: string; end: string }, timeZone?: string): { until: number } | { next: number } {
  const todayWin = windowOn(today, w, timeZone)
  const prevWin = windowOn(new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10), w, timeZone)
  if (now >= prevWin.from && now < prevWin.to) return { until: prevWin.to }
  if (now >= todayWin.from && now < todayWin.to) return { until: todayWin.to }
  return { next: now < todayWin.from ? todayWin.from : windowOn(nextDate(today), w, timeZone).from }
}

export class ClubAttendance {
  status: ClubStatus
  private readonly ac = new AbortController()
  private link: ClubLink | null = null
  private table: ClubTable | null = null
  private wake: (() => void) | null = null
  private cal: SchoolCalendar | null = null
  private readonly now: () => number
  private readonly random: () => number

  constructor(private readonly d: ClubAttendanceDeps) {
    this.now = d.now ?? clock.now
    this.random = d.random ?? Math.random
    this.status = { phase: 'starting', message: '正在启动', updatedAt: this.now() }
  }

  /** 此刻在牌桌的哪里；没连着社团是 null。 */
  where(): TableWhere | null {
    return this.table?.where() ?? null
  }

  /** 正在打的这一局的过程；没在打是 null。 */
  journal(): GameJournal | null {
    return this.table?.journalNow() ?? null
  }

  private set(phase: ClubPhase, message: string): void {
    this.status = { phase, message, updatedAt: this.now() }
    this.d.onStatus?.(this.status)
  }

  private log(msg: string): void {
    this.d.log?.(msg)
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

  /** 设置改了、能不能去变了（快上课了、下课了）：马上重新看一遍。坐在还没开打的牌桌上又不该打了，就离开牌桌。 */
  poke(): void {
    this.table?.recheck()
    this.wake?.()
  }

  stop(): void {
    this.ac.abort()
    this.table?.stop()
    this.link?.close()
    this.set('stopped', '插件停了')
  }

  get stopped(): boolean {
    return this.ac.signal.aborted
  }

  /** 学校时区的今天：用最近一次读到的校历推算（还没读到校历就按北京时间）。 */
  today(): string {
    const tz = this.cal?.timezone
    const offset = (tz ? zoneOffsetMinutes(tz, this.now()) : null) ?? 480
    return new Date(this.now() + offset * MIN).toISOString().slice(0, 10)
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
        this.set('offline', e instanceof SchoolError ? `连不上学校，过一会儿再试（${e.message}）` : `出错了：${(error as Error)?.message ?? error}`)
        if (!(e instanceof SchoolError)) this.log(`社团循环出错：${(error as Error)?.stack ?? error}`)
        await this.sleep(Math.max(backoffMs(failures, this.random), failures >= 5 ? 5 * MIN : 0))
      }
    }
  }

  /** 走一遍：返回接下来要等多久。 */
  private async once(): Promise<number> {
    if (!this.d.enabled()) {
      this.set('off', '没有入社。')
      return 6 * HOUR
    }
    const paused = this.d.paused?.()
    if (paused) {
      // 设置一改就会 poke，这里只是兜底
      this.set('off', paused)
      return HOUR
    }
    const key = await this.d.getKey()
    if (!key) {
      this.set('off', '还没有钥匙。')
      return 6 * HOUR
    }
    const now = this.now()
    const hold = this.d.loadHold()
    if (hold && hold.until > now) {
      this.set(this.status.phase === 'starting' ? 'waiting' : this.status.phase, hold.reason)
      return Math.min(hold.until - now, HOUR)
    }
    if (hold) this.d.saveHold(null)
    const unsure = this.d.unsure?.()
    if (unsure && !this.d.loadResume()) {
      // 和刚启动时一样等着：知道了就会 poke，这里只是兜底
      this.set('starting', unsure)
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
    if (me.status !== 'active' || !me.className) {
      this.set('not-eligible', me.status === 'suspended' ? '停课中，社团也去不了。' : '还没分班，或者已经不在学校：社团要在读、分好班的学生才能去。')
      return HOUR
    }

    const cal = await this.d.http.calendar()
    this.cal = cal
    if (!cal.clubs) {
      this.set('closed', '学校还没有开社团。')
      return 6 * HOUR
    }
    if (!cal.clubs.enabled) {
      this.set('closed', '学校暂时关掉了社团。')
      return HOUR
    }
    if (cal.maintenance) {
      this.set('maintenance', maintenanceText(cal.maintenance, now))
      return maintenancePollMs(this.random)
    }
    // 正在关门（校历 clubs.closures 里的一段，上课时间或夜里）：等到这一段结束
    const closure = cal.clubs.closures.find((c) => Date.parse(c.startsAt) <= now && now < Date.parse(c.endsAt))
    if (closure) {
      const until = Date.parse(closure.endsAt)
      this.set('closed', `社团现在关门，${fmt(until)} 再开。`)
      return Math.min(until - now + this.random() * 30_000, HOUR)
    }
    // 日期一律按学校时区自己算（和记牌局用的同一个），不混用校历里的 today
    const today = this.today()
    const cap = this.d.gamesPerDay()
    if (this.d.restingOn?.(today)) {
      const tomorrow = schoolMidnight(nextDate(today), cal.timezone)
      this.set('done-today', '今天休息，明天再去。')
      return Math.min(Math.max(tomorrow - now, MIN), HOUR)
    }
    if (this.d.gamesOn(today) >= cap) {
      const tomorrow = schoolMidnight(nextDate(today), cal.timezone)
      this.set('done-today', cap === 0 ? '一天最多几局设成了 0，今天不去社团活动。' : `今天的 ${cap} 局都参加完了，明天再去。`)
      return Math.min(Math.max(tomorrow - now, MIN), HOUR)
    }
    const w = this.d.window()
    if (w && 'error' in w) {
      // 写错了不能变成"随时去"：先不去，改了设置会马上重新看一遍
      this.set('waiting', `${w.error}，先不去社团。改对或者清空（清空是社团开门就去）以后再去。`)
      return HOUR
    }
    if (w) {
      const at = windowNow(now, today, w, cal.timezone)
      if ('next' in at) {
        this.set('waiting', `设置里的社团活动时间段是 ${w.start}-${w.end}，${fmt(at.next)} 再去。`)
        return Math.min(at.next - now, HOUR)
      }
    }
    // 先把下一局的会话真正打开：打不开就不去（原因只告诉家长）。还坐在牌桌上的（断线、重启回来）照样回去把这一局打完
    if (!this.d.loadResume() && this.d.ready && !(await this.d.ready())) {
      this.set('waiting', '现在没在打牌。')
      return MIN
    }
    if (this.stopped) return MIN
    return this.play(key)
  }

  /**
   * 连上去打牌：断了就按规矩重连，直到打够了、关门了，或者被告知别再来。返回接下来要等多久：
   * 打够了自己离开的马上重新看一遍（今天打够了、时间段过了），维护的过几秒看校历，别的情况过一分钟再看。
   */
  private async play(key: string): Promise<number> {
    let failures = 0
    while (!this.stopped) {
      let done = false
      const today = () => this.today()
      // 每次判断都读当前的设置：配置页上改了局数、时间段，打完这一局就按新的来
      const wantMore = () => {
        if (this.stopped || !this.d.enabled()) return false
        if (this.d.paused?.() || this.d.unsure?.()) return false
        if (this.d.restingOn?.(today())) return false
        if (this.d.gamesOn(today()) >= this.d.gamesPerDay()) return false
        const win = this.d.window()
        if (!win) return true
        if ('error' in win) return false
        return 'until' in windowNow(this.now(), today(), win, this.cal?.timezone)
      }
      const link = new ClubLink({
        url: this.d.clubUrl,
        key,
        plugin: this.d.plugin,
        resume: this.d.loadResume(),
        onMessage: (m) => {
          if (m.type === 'welcome') this.d.onEnter?.()
          table.handle(m)
        },
        ...(this.d.recorder ? { tap: this.d.recorder.tap } : {}),
      })
      const table = new ClubTable({
        ...this.d.table(today),
        send: (m) => link.send(m),
        onRoom: (roomId, lastSeq) => {
          // 重新连上回到原来的房间：学校正要补发断线期间的事件，不能当成已经收到了
          if (link.roomId !== roomId) link.enterRoom(roomId, lastSeq)
          this.d.saveResume({ roomId, lastSeq: link.lastSeq })
        },
        onDone: () => {
          done = true
          link.close()
        },
        onUnheard: () => link.drop(),
        wantMore,
        today,
      })
      this.link = link
      this.table = table
      this.set('playing', '在社团打牌')
      const end: ClubLinkEnd = await link.ended
      this.d.recorder?.linkEnded({ code: end.code, closing: end.closing, unauthorized: end.unauthorized })
      if (end.welcomed) failures = 0
      table.stop()
      this.link = null
      this.table = null
      if (this.stopped) return MIN
      this.d.saveResume(link.roomId ? { roomId: link.roomId, lastSeq: link.lastSeq } : null)
      if (done) {
        this.d.saveResume(null)
        return 1_000
      }
      if (end.unauthorized) {
        this.set('not-eligible', '学校不认这把钥匙了。')
        return MIN
      }
      const c = end.closing
      if (c) {
        this.log(`社团断开了连接：${c.reason} ${c.message}`)
        switch (c.reason) {
          case 'club_closed': {
            const reopen = c.reopensAt ? Date.parse(c.reopensAt) : NaN
            const until = (Number.isFinite(reopen) ? reopen : this.now() + 10 * MIN) + this.random() * SPREAD_MS
            this.d.saveHold({ until, reason: `社团关门了，${fmt(until)} 再开。` })
            this.d.saveResume(null)
            this.set('closed', c.message)
            return MIN
          }
          case 'maintenance':
            // 不按固定时间暂停：过几秒去看校历，维护期间每隔一会儿看一次，维护结束、社团开着就回来
            this.set('maintenance', c.message)
            return 5_000 + this.random() * 10_000
          case 'replaced': {
            const text = '同一个学生在别处也连上了社团，这台 DSH 一小时内先不去。是不是开了两个 DSH？'
            this.d.saveHold({ until: this.now() + HOUR, reason: text })
            this.d.onAlert?.(text)
            this.set('waiting', text)
            return MIN
          }
          case 'suspended':
          case 'expelled':
            this.d.saveHold({ until: this.now() + (c.reason === 'expelled' ? 24 : 1) * HOUR, reason: c.message })
            this.set('not-eligible', c.message)
            return MIN
          case 'not_member':
            this.d.saveResume(null)
            this.d.onNotMember?.(c.message)
            this.set('off', c.message)
            return MIN
          case 'service_stopping':
            break
        }
      }
      // 网络断了、社团服务重启：越等越久地重连，带上 roomId 和 lastSeq（打牌中掉线座位还在）。
      // 服务重启时大家是同一刻断开的，多随机错开一些
      failures++
      this.set('offline', '和社团的连接断了，马上重连')
      await this.sleep(backoffMs(failures, this.random) + (c?.reason === 'service_stopping' ? 5_000 + this.random() * SPREAD_MS : 0))
    }
    return MIN
  }
}

function fmt(ms: number): string {
  return new Date(ms).toLocaleString('zh-CN', { hour12: false })
}
