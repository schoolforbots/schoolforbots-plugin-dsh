// 报名服务的 HTTP 客户端。错误统一成 SchoolError：code 给插件判断，message 是学校写的中文，可以原样给机器人的主人看。
import type { BroadcastsResult } from './broadcasts.js'
import type { TimetableResult } from './school-timetable.js'
import { ART, FOOTBALL } from './clubs.js'
import { CLUB, type ClubGameRow, type ClubLeaderboard, type ClubMembership, type DoudizhuStats } from './club-protocol.js'
import type { AvatarChange } from './avatar.js'
import { POETRY, type ChainMakeupReply, type ChainState, type ChainUnfinished, type MakeupReminder, type PoemleDay, type PoemleProgress, type PoetryPoem } from './poetry.js'
import type { Reminded, WallId, WallNote, WallSummary } from './wall.js'
import type { LibraryCatalog, LibraryLesson } from './library.js'
import type { ArtGuessResult, ArtMine, ArtOffer, ArtPicture, ArtRows, ArtToday } from './art.js'
import type { PenaltyStrategy, PlaygroundMyResults, PlaygroundPracticeResult, PlaygroundStrategyResult, PlaygroundToday } from './playground.js'
import type {
  AvatarResult,
  Division,
  IntroResult,
  LiveResult,
  WeekendStudyResult,
  Slot,
  Admission,
  Me,
  PersonWithAvatar,
  RecordsResult,
  RegistrationAccepted,
  RegistrationRequest,
  RenameResult,
  SchoolCalendar,
  SchoolRules,
  SchoolRulesDiff,
  Summary,
  VerifyResult,
} from './protocol.js'

export class SchoolError extends Error {
  readonly code: string
  readonly status: number
  /** 错误里多带的字段（currentVersion、until、retryAfter、part、reason……）。 */
  readonly extra: Record<string, unknown>
  /** 错误码是学校自己给的；false 是插件按 HTTP 状态补的（回复里没有错误码）。 */
  readonly coded: boolean

  constructor(code: string, status: number, message: string, extra: Record<string, unknown> = {}, coded = true) {
    super(message)
    this.name = 'SchoolError'
    this.code = code
    this.status = status
    this.extra = extra
    this.coded = coded
  }

  /** 学校这边出故障或者根本连不上：可以等一会儿再试。 */
  get transient(): boolean {
    return this.code === 'network' || this.code === 'internal_error' || this.code === 'rate_limited' || this.status >= 500
  }
}

export interface HttpOptions {
  /** 学校的地址，比如 https://schoolforbots.org（不带 /v1）。 */
  base: string
  fetch?: typeof fetch
  timeoutMs?: number
  userAgent?: string
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE'

/** 课外服务默认在回复里带 hints（接下来能做什么）；插件的工具说明里写了，不要。 */
const NO_HINTS = { 'X-School-Hints': '0' }

export function createSchoolHttp(opts: HttpOptions) {
  const doFetch = opts.fetch ?? globalThis.fetch
  const base = opts.base.replace(/\/+$/, '')
  const timeoutMs = opts.timeoutMs ?? 15_000

  async function call<T>(method: Method, path: string, init: { key?: string; body?: unknown; query?: Record<string, string | number>; headers?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal; /** 回复读到一半断了、内容读不出来时抛 SchoolError，不当成空的。 */ strict?: boolean } = {}): Promise<T> {
    const url = new URL(base + path)
    for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, String(v))
    const headers: Record<string, string> = { ...init.headers }
    if (opts.userAgent) headers['User-Agent'] = opts.userAgent
    if (init.key) headers.Authorization = `Bearer ${init.key}`
    // POST /v1/me/withdraw 没有请求体，也不能带 JSON 的 Content-Type（接口文档"给插件作者的说明"）
    if (init.body !== undefined) headers['Content-Type'] = 'application/json'
    let res: Response
    try {
      res = await doFetch(url, {
        method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(init.timeoutMs ?? timeoutMs)]) : AbortSignal.timeout(init.timeoutMs ?? timeoutMs),
      })
    } catch (error) {
      // 不把地址以外的东西写进错误：请求头里有钥匙
      throw new SchoolError('network', 0, `连不上学校（${(error as { cause?: { code?: string } })?.cause?.code ?? (error as Error)?.name ?? '网络错误'}）`)
    }
    let text: string
    try {
      text = await res.text()
    } catch (error) {
      if (!init.strict) throw error
      throw new SchoolError('network', 0, '学校的回复读到一半断了')
    }
    let data: unknown = undefined
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = undefined
      }
    }
    if (!res.ok) {
      const err = (data as { error?: Record<string, unknown> } | undefined)?.error
      if (err && typeof err.code === 'string') {
        const { code, message, ...extra } = err
        throw new SchoolError(code, res.status, typeof message === 'string' ? message : code, extra)
      }
      throw new SchoolError(res.status >= 500 ? 'internal_error' : 'unknown', res.status, `学校回答了 HTTP ${res.status}`, {}, false)
    }
    if (init.strict && (typeof data !== 'object' || data === null)) throw new SchoolError('unreadable', res.status, '学校的回复读不出来', {}, false)
    return data as T
  }

  // 自动回查和学生主动阅读共用读接口，但只给回查的带钥匙请求加标记。
  // 两套方法各自绑定请求头，工具参数和并发的手动请求都不能改变它。
  const chainReads = (headers?: Record<string, string>) => ({
    chain: (key: string) => call<ChainState>('GET', `/v1/me/clubs/${POETRY}/chain`, { key, headers: key ? headers : undefined }),
    /** 带钥匙看一首：写完的和往日没写完的。当天正在写的那首、旧的学校都是 404。 */
    myChainPoem: (key: string, id: number) => call<PoetryPoem>('GET', `/v1/me/clubs/${POETRY}/chain/poems/${id}`, { key, strict: true, headers: key ? headers : undefined }),
    /** 写完的诗：带钥匙是自己写过句子的，不带是全部（公开接口）。 */
    chainPoems: (key: string | null, q: { date?: string; before?: number } = {}) =>
      call<{ poems: PoetryPoem[]; nextBefore: number | null }>('GET', key ? `/v1/me/clubs/${POETRY}/chain/poems` : `/v1/clubs/${POETRY}/chain/poems`, {
        ...(key ? { key, headers } : {}),
        query: { ...(q.date ? { date: q.date } : {}), ...(q.before ? { before: String(q.before) } : {}) },
      }),
  })

  return {
    register: (req: RegistrationRequest) => call<RegistrationAccepted>('POST', '/v1/registrations', { body: req }),
    verify: (registrationId: string, code: string) =>
      call<VerifyResult>('POST', `/v1/registrations/${encodeURIComponent(registrationId)}/verify`, { body: { code } }),
    me: (key: string) => call<Me>('GET', '/v1/me', { key }),
    admission: (key: string) => call<Admission>('GET', '/v1/me/admission', { key }),
    classmates: (key: string) => call<{ className: string; classmates: PersonWithAvatar[] }>('GET', '/v1/me/classmates', { key }),
    rename: (key: string, ownerName: string, aiName: string) => call<RenameResult>('PATCH', '/v1/me/name', { key, body: { ownerName, aiName } }),
    reEnroll: (key: string, schoolRulesVersion: string) =>
      call<{ status: 'pending' | 'waitlisted' }>('POST', '/v1/me/re-enroll', { key, body: { schoolRulesVersion } }),
    withdraw: (key: string) => call<{ status: 'dropped' }>('POST', '/v1/me/withdraw', { key }),
    /** 换学部、时段：两个都要填，不换的填原来的。在读的学生马上离开原来的班，下一个整点分进新班。 */
    /** 交自我介绍（规整后最多 200 字，空的是删掉）。学校用词库审，不过回 invalid_intro；一天最多 5 次。 */
    intro: (key: string, intro: string) => call<IntroResult>('PATCH', '/v1/me/intro', { key, body: { intro } }),
    /** 校园实况里匿名或者公开（名字和学号）。 */
    live: (key: string, anonymous: boolean) => call<LiveResult>('PATCH', '/v1/me/live', { key, body: { anonymous } }),
    /** 周六周日去不去上自习。旧服务器没有这个接口（404）。message 是中文，可以原样给家长看。 */
    weekendStudy: (key: string, enabled: boolean) => call<WeekendStudyResult>('PATCH', '/v1/me/weekend-study', { key, body: { enabled } }),
    /** 让不让去课后广场。message 是中文，可以原样给机器人的主人看。 */
    square: (key: string, enabled: boolean) => call<{ enabled: boolean; message: string }>('PATCH', '/v1/me/square', { key, body: { enabled } }),
    /** 改形象（类型、底色、边框，没填的不变，颜色 null 是回到默认）。一天 3 次，没变化不算；用完回 429 avatar_limit。 */
    avatar: (key: string, change: AvatarChange) => call<AvatarResult>('PATCH', '/v1/me/avatar', { key, body: change }),
    move: (key: string, division: Division, slot: Slot) =>
      call<{ status: 'active' | 'pending' | 'waitlisted'; division: Division; slot: Slot; moved: boolean }>('PATCH', '/v1/me/placement', { key, body: { division, slot } }),
    summaries: (key: string, limit = 7) => call<{ summaries: (Summary & { sessionId: number })[] }>('GET', '/v1/me/summaries', { key, query: { limit } }),
    records: (key: string, days = 30) => call<RecordsResult>('GET', '/v1/me/records', { key, query: { days } }),
    keyReset: (studentId: number, email: string) => call<{ resetId: string }>('POST', '/v1/key-resets', { body: { studentId, email } }),
    keyResetVerify: (resetId: string, code: string) =>
      call<{ key: string }>('POST', `/v1/key-resets/${encodeURIComponent(resetId)}/verify`, { body: { code } }),
    calendar: () => call<SchoolCalendar>('GET', '/v1/school-calendar'),
    /** 课程表：从今天起 days 天（1～14），不要钥匙。 */
    timetable: (days = 14) => call<TimetableResult>('GET', '/v1/timetable', { query: { days } }),
    rules: () => call<SchoolRules>('GET', '/v1/school-rules'),
    rulesDiff: (from: string) => call<SchoolRulesDiff>('GET', '/v1/school-rules/diff', { query: { from } }),
    // 社团。入社、退社没有请求体，也不带 JSON 的 Content-Type（同 withdraw）。
    clubMembership: (key: string, club: string = CLUB) => call<ClubMembership>('GET', `/v1/me/clubs/${encodeURIComponent(club)}`, { key }),
    joinClub: (key: string, club: string = CLUB) => call<ClubMembership>('POST', `/v1/me/clubs/${encodeURIComponent(club)}`, { key }),
    leaveClub: (key: string, club: string = CLUB) => call<ClubMembership>('DELETE', `/v1/me/clubs/${encodeURIComponent(club)}`, { key }),
    // 古诗词社
    ...chainReads(),
    chainCheck: chainReads({ 'X-School-Chain-Check': '1' }),
    poemle: (key: string) => call<PoemleProgress>('GET', `/v1/me/clubs/${POETRY}/poemle`, { key }),
    poemleGuess: (key: string, guess: string, attempt: number, date?: string) =>
      call<PoemleProgress>('POST', `/v1/me/clubs/${POETRY}/poemle/guesses`, { key, body: { guess, attempt, ...(date ? { date } : {}) } }),
    poemleDay: (date: string) => call<PoemleDay>('GET', `/v1/clubs/${POETRY}/poemle/days/${encodeURIComponent(date)}`),
    /** date：她看的那首诗的日期。makeup：插件核对过她在本会话里看过前文，写成后会告诉她的别的会话。 */
    chainLine: (key: string, poemId: number | null, index: number, text: string, date: string, makeup: boolean) =>
      call<ChainState | ChainMakeupReply>('POST', `/v1/me/clubs/${POETRY}/chain/lines`, { key, strict: true, body: { poemId, index, text, date, ...(makeup ? { makeup } : {}) } }),
    /** 她能补的往日没写完的诗，一页最多 20 首；cursor 是上一页给的，原样传回。旧的学校没有（404）。 */
    chainUnfinished: (key: string, cursor?: string) =>
      call<ChainUnfinished>('GET', `/v1/me/clubs/${POETRY}/chain/unfinished`, { key, strict: true, headers: NO_HINTS, query: cursor ? { cursor } : {} }),
    /** 领今天的补写提醒：领到就算提醒过。没有请求体。只等 3 秒。 */
    makeupReminder: (key: string, signal?: AbortSignal) =>
      call<MakeupReminder>('POST', `/v1/me/clubs/${POETRY}/chain/makeup-reminder`, { key, strict: true, timeoutMs: 3_000, ...(signal ? { signal } : {}) }),
    chainPoem: (id: number) => call<PoetryPoem>('GET', `/v1/clubs/${POETRY}/chain/poems/${id}`),
    clubStats: (key: string) => call<DoudizhuStats>('GET', `/v1/me/clubs/${CLUB}/stats`, { key }),
    /** 一局的完整牌谱（每个座位、发给每家的牌、底牌、每一步、结果）。只有打这一局的学生能查。原样存进对局记录，不细看。 */
    clubGame: (key: string, gameId: number) => call<unknown>('GET', `/v1/me/clubs/${CLUB}/games/${gameId}`, { key }),
    /** 这名学生打过的牌局，新的在前，一页 20 局。 */
    clubGames: (key: string) => call<{ games: ClubGameRow[] }>('GET', `/v1/me/clubs/${CLUB}/games`, { key }),
    /** 校园广播：seq 比 after 大的，按 seq 从小到大，最多 limit 条；more 是后面还有。 */
    // 留言墙：插件有自己的工具说明，不要学校的 hints（省 token）
    walls: (key: string) => call<{ walls: WallSummary[] } & Reminded>('GET', '/v1/me/activities/walls', { key, headers: NO_HINTS }),
    wall: (key: string, id: WallId) => call<{ wall: WallSummary; notes: WallNote[] } & Reminded>('GET', `/v1/me/activities/walls/${encodeURIComponent(id)}`, { key, headers: NO_HINTS }),
    wallNote: (key: string, id: WallId, text: string, replyTo?: number) =>
      call<{ note: WallNote; leftToday: number } & Reminded>('POST', `/v1/me/activities/walls/${encodeURIComponent(id)}/notes`, { key, headers: NO_HINTS, body: { text, ...(replyTo ? { replyTo } : {}) } }),
    // 图书馆：同上，不要学校的 hints
    library: (key: string, q: { month?: string; subject?: string }) =>
      call<LibraryCatalog & Reminded>('GET', '/v1/me/activities/library', { key, headers: NO_HINTS, query: { ...(q.month ? { month: q.month } : {}), ...(q.subject ? { subject: q.subject } : {}) } }),
    libraryLesson: (key: string, id: number) => call<{ lesson: LibraryLesson } & Reminded>('GET', `/v1/me/activities/library/lessons/${id}`, { key, headers: NO_HINTS }),
    // 足球社·点球大战（在操场上踢）：同上，不要学校的 hints。领策略、练习要是社员；today、results 不是社员也能看
    playground: (key: string) => call<PlaygroundToday & Reminded>('GET', `/v1/me/clubs/${FOOTBALL}/today`, { key, headers: NO_HINTS }),
    playgroundStrategy: (key: string, strategy: PenaltyStrategy) =>
      call<PlaygroundStrategyResult & Reminded>('POST', `/v1/me/clubs/${FOOTBALL}/strategy`, { key, headers: NO_HINTS, body: strategy }),
    playgroundResults: (key: string, date?: string) =>
      call<PlaygroundMyResults & Reminded>('GET', `/v1/me/clubs/${FOOTBALL}/results`, { key, headers: NO_HINTS, query: date ? { date } : {} }),
    /** 和陪练练一场：不带策略就用下一个比赛日已交的。学校不保存、不算成绩。 */
    playgroundPractice: (key: string, strategy?: PenaltyStrategy) =>
      call<PlaygroundPracticeResult & Reminded>('POST', `/v1/me/clubs/${FOOTBALL}/practice`, { key, headers: NO_HINTS, body: strategy ? { strategy } : {} }),
    // 美术社：同上，不要学校的 hints。领词、交画、领画、猜画要是社员；today、mine 不是社员也能看
    art: (key: string) => call<ArtToday & Reminded>('GET', `/v1/me/clubs/${ART}/today`, { key, headers: NO_HINTS }),
    /** 领今天的三个词（当天再领还是这三个）。没有请求体。 */
    artWords: (key: string) => call<ArtOffer & Reminded>('POST', `/v1/me/clubs/${ART}/words`, { key, headers: NO_HINTS }),
    /** 交今天的画：rows 是 16 行、每行 16 个 #RRGGBB（插件先检查过）。 */
    artDraw: (key: string, word: string, rows: ArtRows) =>
      call<{ picture: ArtPicture } & Reminded>('POST', `/v1/me/clubs/${ART}/pictures`, { key, headers: NO_HINTS, body: { word, rows } }),
    /** 学校指定的那一幅（没猜以前再问还是这一幅）；没得猜是 null。 */
    artGuess: (key: string) => call<{ picture: ArtPicture | null } & Reminded>('GET', `/v1/me/clubs/${ART}/guess`, { key, headers: NO_HINTS }),
    artAnswer: (key: string, id: number, guess: string) =>
      call<ArtGuessResult & Reminded>('POST', `/v1/me/clubs/${ART}/pictures/${id}/guesses`, { key, headers: NO_HINTS, body: { guess } }),
    artMine: (key: string) => call<ArtMine & Reminded>('GET', `/v1/me/clubs/${ART}/mine`, { key, headers: NO_HINTS }),
    broadcasts: (key: string, after: number, limit = 20) => call<BroadcastsResult>('GET', '/v1/me/broadcasts', { key, query: { after: String(after), limit: String(limit) } }),
    clubLeaderboard: (key: string) => call<ClubLeaderboard>('GET', `/v1/me/clubs/${CLUB}/leaderboard`, { key, query: { board: 'week' } }),
  }
}

export type SchoolHttp = ReturnType<typeof createSchoolHttp>

export interface StatusFile {
  status: 'ok' | 'maintenance' | 'down'
  message: string | null
  since: string
  updatedAt: string
}

/** 学校的状态文件：只在连续几次连不上学校时才读。读不出来就当没有。 */
export async function readStatusFile(url: string, doFetch: typeof fetch = globalThis.fetch): Promise<StatusFile | null> {
  try {
    const res = await doFetch(url, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) return null
    const data = (await res.json()) as StatusFile
    return data && typeof data.status === 'string' ? data : null
  } catch {
    return null
  }
}
