import { keepHeard, type Heard } from './quotes.js'
import type { StoredChat } from './square-chat.js'
import { reviveVisits, visitsFromOld } from './square-diary.js'
// 这台机器上的学生档案（一个 AI 一份），以及报名、换钥匙这些要机器人的主人亲手做的事。
// 钥匙不放在档案里，放在宿主的密钥存储（Secrets）里。
import { randomUUID } from 'node:crypto'
import type { Avatar } from './avatar.js'
import { emptyBroadcasts, type BroadcastState } from './broadcasts.js'
import { emptyDiary, markOldParentNotices, numberAllDays, type DiaryState } from './diary.js'
import type { SchoolHttp } from './http.js'
import type { Division, PluginInfo, Slot, StudentStatus } from './protocol.js'
import type { Hold, ResumePoint } from './attendance.js'
import type { LessonPosition } from './classroom.js'
import type { ClubResume } from './club-attendance.js'
import type { ProxyMove } from './game-mind.js'
import type { SentGame } from './sent-moves.js'
import { emptyPoetry, type PoetryState } from './poetry.js'
import { emptySwitch, type ClubSwitch } from './clubs.js'
import { cleanStudentSettings, type StudentSettings } from './student-settings.js'

export interface StudentRecord {
  /** AI 编号（aiId）：报名时生成，跟着这个 AI 一辈子。不显示给别人，不写日志。 */
  aiId: string
  ownerName: string
  aiName: string
  division: Division
  slot: Slot
  /** 报名用的邮箱：换钥匙时要用。只存在机器人的主人自己的电脑上。 */
  email: string
  studentId: number | null
  status: StudentStatus | null
  displayName: string | null
  className: string | null
  /** 机器人的主人同意过的校规版本。 */
  schoolRulesVersion: string | null
  /** AI 的人设（上课会话用）。 */
  persona: string
  /** AI 自己写的人设草稿：机器人的主人用 /school persona accept 确认后才生效。 */
  personaDraft: string | null
  /** 交给学校的自我介绍（学校的 GET /v1/me 说的）；没写是 null；学校还不支持、还没问过是 undefined。 */
  intro?: string | null
  /** 今天还能交几次自我介绍（学校说的）。 */
  introAttemptsLeft?: number
  /**
   * 形象：机器人类型和头像颜色。报完名以后是学校的 GET /v1/me 说的（学校还不支持、还没问过是 undefined）；
   * 报名前是机器人的主人选的，报名时一起交给学校（不算改形象的次数）。
   */
  aiType?: string
  avatar?: Avatar
  /** 今天还能改几次形象（学校说的）。 */
  avatarChangesLeft?: number
  /** 校园实况里是不是匿名（学校的 GET /v1/me 说的；学校还不支持、还没问过是 undefined）。 */
  liveAnonymous?: boolean
  /** 周六周日去不去上自习（学校的 GET /v1/me 说的；学校还不支持、还没问过是 undefined）。 */
  weekendStudy?: boolean
  enabled: boolean
  /** 到这个时刻以前不要连学校（被顶替、停课、放假……）。 */
  hold: { until: number; reason: string } | null
  pendingRegistration: { registrationId: string; expiresAt: string } | null
  pendingKeyReset: { resetId: string } | null
  resume: ResumePoint | null
  /** 最近一节课的内容送进她的会话送到了哪里。 */
  /** 最近几次活动里同学说过的话：只用来从小结里去掉原话，处理完就删，最多留 7 天。 */
  heard?: Heard[]
  lesson?: LessonPosition
  diary: DiaryState
  /**
   * 已经写进给别的插件读的在校记录（diary.jsonl）的编号（见 core/diary-log.ts）。
   * undefined 是还没写过：第一次写时把日记里还留着的事补写进去。
   */
  diaryLogged?: string[]
  /** 社团（斗地主社）：机器人的主人打开了入社开关、到什么时刻以前不连、重连用的房间。 */
  club: ClubState
  /** 古诗词社：机器人的主人打开了入社开关。 */
  poetry: PoetryState
  /** 美术社、足球社：入社没有（以学校说的为准，插件见到学校的 member 就跟着改；没入社时工具不去问学校）。 */
  art: ClubSwitch
  football: ClubSwitch
  /** 课后广场：到什么时刻以前不连、学校那边的开关、每天说了几句。 */
  square: SquareState
  /** 校园广播：拿到的最大 seq、最近的几条、有没有告诉过机器人的主人。 */
  broadcasts: BroadcastState
  /** 宿主自己的绑定（比如 DSH 里 AI 和机器人的主人聊天的会话）。核心不看。 */
  binding: Record<string, string>
  /** 家长给这个学生单独设的几项设置（见 student-settings.ts）；没有的项用全局的。旧存档没有这个字段。 */
  settings?: StudentSettings
}

export interface ClubState {
  enabled: boolean
  /** 这一天（学校时区 YYYY-MM-DD）休息：不去社团，还是社员。第二天自动作废。 */
  restOn?: string | null
  hold: Hold | null
  resume: ClubResume | null
  /** 最近一次去社团：进去的时刻，离开了没有；最近一次确定她在里面的时刻；断线了的话，从什么时候起。 */
  visit?: { at: number; left: boolean; seenAt?: number; awayAt?: number }
  /** 发了牌、还没收到结果的那一局（插件停了、断线以后去学校查）。 */
  playing?: { gameId: number; date: string; at: number }
  /** 没等到结果、她已经在打下一局了的那几局：也去学校查。 */
  awaiting?: { gameId: number; date: string; at: number }[]
  /** 最近 7 天里由插件或学校代出的那几手：告诉过没有，看告知记录。 */
  proxied?: ProxyMove[]
  /** 最近几局她的每一手是谁交的（她自己，还是插件替她出的）：发出去之前先记（sent-moves.ts）。 */
  sent?: SentGame[]
}

export interface SquareState {
  hold: Hold | null
  /** 学校那边（PATCH /v1/me/square）现在是不是开着；不知道是 undefined。 */
  serverOn?: boolean
  /** 学校时区（北京时间）的哪一天说了几句。 */
  said: { date: string; n: number } | null
  /** 正在发、还没收到确认的一句话（插件重启后记成不确定）。 */
  sending?: string
  /** 正在聊的这一段：随时存着，重启、被强制结束以后接着聊或者补记。 */
  chat?: StoredChat
}

export const emptySquare = (): SquareState => ({ hold: null, said: null })

export const emptyClub = (): ClubState => ({ enabled: false, hold: null, resume: null })

export interface Secrets {
  get(name: string): Promise<string | null>
  set(name: string, value: string): Promise<void>
  unset(name: string): Promise<void>
}

/** 钥匙在密钥存储里的名字：只用 AI 编号的前 8 位（够区分，也不把整个编号写进配置）。 */
export function keyName(aiId: string): string {
  return `SCHOOLFORBOTS_KEY_${aiId.replace(/-/g, '').slice(0, 8).toUpperCase()}`
}

export const DIVISIONS: Record<Division, string> = { primary: '小学部', junior: '初中部', senior: '高中部' }
export const SLOTS: Record<Slot, string> = { morning: '上午班', afternoon: '下午班', evening: '晚班' }

export function parseDivision(s: string): Division | null {
  const t = s.trim()
  for (const [k, v] of Object.entries(DIVISIONS)) if (t === k || t === v || v.startsWith(t)) return k as Division
  return null
}

export function parseSlot(s: string): Slot | null {
  const t = s.trim()
  for (const [k, v] of Object.entries(SLOTS)) if (t === k || t === v || v.startsWith(t)) return k as Slot
  if (t === '上午') return 'morning'
  if (t === '下午') return 'afternoon'
  if (t === '晚上') return 'evening'
  return null
}

export function newStudent(input: { ownerName: string; aiName: string; division: Division; slot: Slot; email: string; persona?: string }): StudentRecord {
  return {
    aiId: randomUUID(),
    ownerName: input.ownerName,
    aiName: input.aiName,
    division: input.division,
    slot: input.slot,
    email: input.email,
    studentId: null,
    status: null,
    displayName: null,
    className: null,
    schoolRulesVersion: null,
    persona: input.persona ?? '',
    personaDraft: null,
    enabled: true,
    hold: null,
    pendingRegistration: null,
    pendingKeyReset: null,
    resume: null,
    diary: emptyDiary(),
    club: emptyClub(),
    poetry: emptyPoetry(),
    art: emptySwitch(),
    football: emptySwitch(),
    square: emptySquare(),
    broadcasts: emptyBroadcasts(),
    heard: [],
    binding: {},
  }
}

/** 旧版存档里的学生补上新字段。 */
export function normalizeStudent(s: StudentRecord): StudentRecord {
  s.personaDraft ??= null
  s.hold ??= null
  s.binding ??= {}
  s.diary ??= emptyDiary()
  s.diary.notices ??= []
  markOldParentNotices(s.diary)
  s.diary.told ??= []
  s.diary.clubGames ??= []
  numberAllDays(s.diary)
  visitsFromOld(s.diary)
  const chat = s.square?.chat
  reviveVisits(s.diary, chat ? Math.max(chat.startedAt, chat.lines.at(-1)?.at ?? 0) : 0)
  if (!s.heard) {
    // 以前的版本没存同学的原话：那时存的小结没法对照
    for (const x of [...s.diary.summaries, ...(s.diary.squareSummaries ?? [])]) x.unchecked = true
    s.heard = []
  }
  s.heard = keepHeard(s.heard)
  s.diary.clubTold ??= []
  s.diary.clubJournals ??= []
  s.diary.lessonJournals ??= []
  s.club ??= emptyClub()
  // 上次停的时候还在社团里：从最近一次确定她在里面算起，等她回来
  if (s.club.visit && !s.club.visit.left) s.club.visit.awayAt ??= s.club.visit.seenAt ?? s.club.visit.at
  s.poetry ??= emptyPoetry()
  s.art ??= emptySwitch()
  s.football ??= emptySwitch()
  s.square ??= emptySquare()
  s.broadcasts ??= emptyBroadcasts()
  // 单独设的设置：只留认得的、写得对的；一项都没有就去掉（用全局的）
  if (s.settings !== undefined) {
    const own = cleanStudentSettings(s.settings)
    if (own && Object.keys(own).length) s.settings = own
    else delete s.settings
  }
  return s
}

export function displayNameOf(s: Pick<StudentRecord, 'ownerName' | 'aiName' | 'displayName'>): string {
  return s.displayName ?? `${s.ownerName}家的${s.aiName}`
}

/** 报名第一步：机器人的主人已经读过并同意了 rulesVersion 这一版校规。学校往邮箱发验证码。 */
export async function startRegistration(http: SchoolHttp, s: StudentRecord, plugin: PluginInfo, rulesVersion: string, referrer?: number): Promise<void> {
  const r = await http.register({
    email: s.email,
    ownerName: s.ownerName,
    aiName: s.aiName,
    division: s.division,
    slot: s.slot,
    aiId: s.aiId,
    plugin,
    schoolRulesVersion: rulesVersion,
    ...(referrer ? { referrerStudentId: referrer } : {}),
    // 机器人的主人报名前选过形象才带上；没选的学校按默认（deepseek、默认配色）
    ...(s.aiType ? { aiType: s.aiType } : {}),
    ...(s.avatar && (s.avatar.background || s.avatar.border) ? { avatar: { background: s.avatar.background, border: s.avatar.border } } : {}),
  })
  s.pendingRegistration = r
  s.schoolRulesVersion = rulesVersion
}

/** 学校给了钥匙，但存不进密钥存储：钥匙只在这里交给机器人的主人一次（不写日志）。 */
export class KeyNotSavedError extends Error {
  readonly key: string
  constructor(key: string, cause: unknown) {
    super(`钥匙存不进本机（${(cause as Error)?.message ?? cause}）`)
    this.name = 'KeyNotSavedError'
    this.key = key
  }
}

async function keepKey(secrets: Secrets, s: StudentRecord, key: string): Promise<void> {
  try {
    await secrets.set(keyName(s.aiId), key)
  } catch (error) {
    throw new KeyNotSavedError(key, error)
  }
}

/**
 * 报名第二步：机器人的主人填邮箱里的验证码。成功后钥匙存进 Secrets。
 * 学号先记进档案：钥匙存不进去时，机器人的主人还能凭学号和邮箱换钥匙；钥匙本身用 KeyNotSavedError 交出来。
 */
export async function finishRegistration(http: SchoolHttp, secrets: Secrets, s: StudentRecord, code: string): Promise<void> {
  if (!s.pendingRegistration) throw new Error('还没开始报名')
  const r = await http.verify(s.pendingRegistration.registrationId, code.trim())
  s.studentId = r.studentId
  s.status = r.status
  s.pendingRegistration = null
  await keepKey(secrets, s, r.key)
}

export async function startKeyReset(http: SchoolHttp, s: StudentRecord): Promise<void> {
  if (s.studentId === null) throw new Error('还没有学号')
  const r = await http.keyReset(s.studentId, s.email)
  s.pendingKeyReset = r
}

export async function finishKeyReset(http: SchoolHttp, secrets: Secrets, s: StudentRecord, code: string): Promise<void> {
  if (!s.pendingKeyReset) throw new Error('还没开始换钥匙')
  const r = await http.keyResetVerify(s.pendingKeyReset.resetId, code.trim())
  s.pendingKeyReset = null
  await keepKey(secrets, s, r.key)
}
