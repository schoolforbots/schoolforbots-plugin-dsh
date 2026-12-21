// 按学生单独设的几项设置：一台 DSH 带几个学生时，家长可以给每个学生单独设预设、模型、工具名单、社团和广场的时间段、社团一天几局。
// 宿主的插件设置只能存一份（按 profile），所以单独设的值存在插件自己的存档里（StudentRecord.settings），只能在面板里改。
//
// 取值的规矩只有一条：这个学生单独设了就用她的，没设就用全局的（插件设置里的）。每次用都重新取，改了马上生效。
// 单独设成空也算单独设（比如全局填了模型，这个学生单独设成空，就用 DSH 的默认模型）。
// 写入时按和全局设置一样的规矩检查，写错不保存。
import { parseClassTools } from './class-tools.js'
import type { SlotTime } from './timetable.js'

/** 能按学生单独设的设置（键名和全局设置一样）。 */
export const STUDENT_SETTING_KEYS = [
  'studentPreset',
  'classModel',
  'clubModel',
  'classTools',
  'clubToolsBefore',
  'clubToolsDuring',
  'clubToolsAfter',
  'clubHours',
  'clubGamesPerDay',
  'squareHours',
] as const

export type StudentSettingKey = (typeof STUDENT_SETTING_KEYS)[number]

export interface StudentSettingValues {
  studentPreset: string
  classModel: string
  clubModel: string
  classTools: string
  clubToolsBefore: string
  clubToolsDuring: string
  clubToolsAfter: string
  clubHours: string
  clubGamesPerDay: number
  squareHours: string
}

/** 一个学生单独设的值：没有的键就是用全局的。 */
export type StudentSettings = Partial<StudentSettingValues>

/** 给家长看的名字（状态、面板、出错时的话）。 */
export const STUDENT_SETTING_LABELS: Record<StudentSettingKey, string> = {
  studentPreset: '上课、社团和广场用的预设',
  classModel: '上课用的模型',
  clubModel: '社团用的模型',
  classTools: '上课可用的工具',
  clubToolsBefore: '社团赛前能用的工具',
  clubToolsDuring: '社团比赛中能用的工具',
  clubToolsAfter: '社团赛后能用的工具',
  clubHours: '社团活动时间段',
  clubGamesPerDay: '社团一天最多几局',
  squareHours: '广场活动时间段',
}

export const isStudentSettingKey = (k: unknown): k is StudentSettingKey => typeof k === 'string' && (STUDENT_SETTING_KEYS as readonly string[]).includes(k)

const TOOL_KEYS = new Set<StudentSettingKey>(['classTools', 'clubToolsBefore', 'clubToolsDuring', 'clubToolsAfter'])
const MODEL_KEYS = new Set<StudentSettingKey>(['classModel', 'clubModel'])
const HOURS_KEYS = new Set<StudentSettingKey>(['clubHours', 'squareHours'])

/** 模型的写法：空的，或者 provider/model（和面板上全局设置的检查一样）。 */
const MODEL = /^(\S+\/\S+)?$/
/** 工具名单最多多长（一行一个，最多放开 10 个，每行的说明最多 100 字）。 */
const MAX_TOOLS_TEXT = 4000
/** 预设 id 最多多长。 */
const MAX_PRESET = 200

/**
 * 设置里的时间段（社团活动时间段、广场活动时间段）：空的是没有限制（开门就去）；"HH:MM-HH:MM"（学校时区，结束早于开始是跨过午夜）；
 * 写错了（格式不对、没有这个时刻、开始和结束一样）给 error，调用方先不去，不当成没有限制。
 */
export function hoursWindow(text: string): SlotTime | null | { error: string } {
  if (!text.trim()) return null
  const m = /^\s*(\d{1,2}):(\d{2})\s*[-~～—]\s*(\d{1,2}):(\d{2})\s*$/.exec(text)
  if (!m) return { error: '格式不对，要写成 HH:MM-HH:MM，比如 15:00-18:00' }
  const [h1, m1, h2, m2] = [m[1], m[2], m[3], m[4]].map(Number) as [number, number, number, number]
  if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) return { error: '没有这个时刻，小时是 0～23，分钟是 0～59' }
  const start = `${String(h1).padStart(2, '0')}:${m[2]}`
  const end = `${String(h2).padStart(2, '0')}:${m[4]}`
  if (start === end) return { error: '开始和结束是同一个时刻；想什么时候都去就清空' }
  return { start, end }
}

/** 检查要写入的值：对了给整理过的值，错了给原因（写给家长看）。 */
export function checkStudentSetting(key: StudentSettingKey, value: unknown): { value: StudentSettingValues[StudentSettingKey] } | { error: string } {
  const label = STUDENT_SETTING_LABELS[key]
  if (key === 'clubGamesPerDay') {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
    if (!Number.isInteger(n) || n < 0 || n > 100) return { error: `「${label}」要填 0～100 之间的整数。` }
    return { value: n }
  }
  if (typeof value !== 'string') return { error: `「${label}」要填文字。` }
  if (TOOL_KEYS.has(key)) {
    // 和全局的名单一样：看不懂的行、DSH 里没有的、插件自己的工具，到用的时候去掉并告诉家长，其余照样放开
    const text = value.replace(/\r\n/g, '\n').trim()
    if (text.length > MAX_TOOLS_TEXT) return { error: `「${label}」太长了（最多 ${MAX_TOOLS_TEXT} 字）。` }
    return { value: text }
  }
  const text = value.trim()
  if (MODEL_KEYS.has(key)) {
    if (!MODEL.test(text) || text.length > MAX_PRESET) return { error: `「${label}」的格式是 provider/model。` }
    return { value: text }
  }
  if (HOURS_KEYS.has(key)) {
    const w = hoursWindow(text)
    return w && 'error' in w ? { error: `「${label}」${w.error}。` } : { value: text }
  }
  // studentPreset：预设的 id，一行
  if (/[\r\n]/.test(text) || text.length > MAX_PRESET) return { error: `「${label}」填预设的 id（一行，最多 ${MAX_PRESET} 字）。` }
  return { value: text }
}

/** 旧存档、手改过的存档：只留认得的键和对得上的值（写错的当成没单独设）。 */
export function cleanStudentSettings(raw: unknown): StudentSettings | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: Record<string, unknown> = {}
  for (const key of STUDENT_SETTING_KEYS) {
    const v = (raw as Record<string, unknown>)[key]
    if (v === undefined) continue
    const r = checkStudentSetting(key, v)
    if ('value' in r) out[key] = r.value
  }
  return out as StudentSettings
}

/**
 * 这个学生现在用的值：她单独设了用她的，没设用全局的。
 * @param global 全局设置（插件设置，每次读都是现在的值）
 */
export function studentSettingOf<K extends StudentSettingKey>(global: Partial<StudentSettingValues>, student: { settings?: StudentSettings } | null | undefined, key: K): StudentSettingValues[K] {
  const own = student?.settings?.[key]
  if (own !== undefined) return own as StudentSettingValues[K]
  return global[key] as StudentSettingValues[K]
}

/**
 * 这个学生的学校会话用的预设（设置里的）：只带一个学生时和别的设置一样（她单独设的 > 全局的）；
 * 带了几个学生时全局的不算，只认她单独设的。一个预设就是一个人格，全局的那一份会让没单独设的几个学生成了同一个人；
 * 要几个学生用同一个预设，家长给每个学生都单独设成它。没有是空串（再按她绑定的会话找）。
 */
export function presetSettingOf(global: Partial<StudentSettingValues>, student: { settings?: StudentSettings } | null | undefined, several: boolean): string {
  if (several) return student?.settings?.studentPreset ?? ''
  return studentSettingOf(global, student, 'studentPreset') ?? ''
}

/** 给家长看的值：空的写明是空的；工具名单只写工具名。 */
export function settingValueText(key: StudentSettingKey, value: unknown): string {
  if (key === 'clubGamesPerDay') return `${value} 局`
  const text = String(value ?? '').trim()
  if (!text) return '空'
  if (TOOL_KEYS.has(key)) {
    const { tools, bad } = parseClassTools(text)
    return [...tools.map((t) => t.name), ...bad].join('、') || '空'
  }
  return text
}

/** 单独设了的几项，写成一行给家长看（/school 状态、面板概况）；没有单独设的是 null。 */
export function ownSettingsLine(settings: StudentSettings | undefined): string | null {
  if (!settings) return null
  const parts = STUDENT_SETTING_KEYS.filter((k) => settings[k] !== undefined).map((k) => `${STUDENT_SETTING_LABELS[k]}（单独设：${settingValueText(k, settings[k])}）`)
  return parts.length ? `单独设了的几项：${parts.join('；')}。其余用全局的设置。` : null
}
