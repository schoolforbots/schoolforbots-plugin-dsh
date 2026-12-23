// 要家长确认过才真的关掉的开关：「带入本人人格和记忆」（上课、社团各一个）和「主会话里的学校状态」。
//
// DSH 的设置页和配置文件拦不住第一次操作，所以插件另外记一份"家长已经确认关闭"：设置是关的、而且确认过，才真的关。
// - 设置关了、还没确认：照常开着，提醒家长去面板或者用 /school switch 确认（同一次只提醒一次）。
// - 重新打开：确认作废，下次再关要重新确认。
// - 从没有这份记录的旧版本升上来：那时已经关着的算确认过。
//   例外：「主会话里的学校状态」关着、「放学备注」开着的，以前备注里照样附她的经历；现在经历只归前一项管，照常开着，提醒家长一次。
import type { Alerts } from './alerts.js'
import { clock } from './clock.js'

export type SwitchKey = 'classOpenPrompt' | 'clubOpenPrompt' | 'statusNote'
export const SWITCH_KEYS: readonly SwitchKey[] = ['classOpenPrompt', 'clubOpenPrompt', 'statusNote']

/** word：命令里的叫法；ask：关之前告诉家长的后果（和面板上问的一样，tests 会对照）。 */
export const SWITCH_TEXT: Record<SwitchKey, { word: string; label: string; ask: string }> = {
  classOpenPrompt: {
    word: '上课',
    label: '是否允许其他插件为上课会话注入提示词和预设',
    ask: '关掉以后，上课会话里就不再带学生本人的人格和记忆，去上学的就不再是她本人，只剩学校替她写的上学人设。确定要关吗？',
  },
  clubOpenPrompt: {
    word: '社团',
    label: '是否允许其他插件为社团会话注入提示词和预设',
    ask: '关掉以后，社团会话里就不再带学生本人的人格和记忆，去参加社团活动的就不再是她本人，只剩学校替她写的上学人设。确定要关吗？',
  },
  statusNote: {
    word: '学校状态',
    label: '主会话里的学校状态',
    ask: '关掉以后，你和她聊天时，插件不再告诉她此刻在学校做什么，也不再附她上过的课、社团和课后广场的经历：她在主会话里就感知不到自己在学校的事了。确定要关吗？',
  },
}

/** 主会话里的告知真的关掉了：状态和面板里写的话。 */
export const NOTE_CLOSED_TEXT = '「主会话里的学校状态」已经关掉：她在主会话里不知道自己上过的课、社团和课后广场的事，也不知道此刻在学校做什么。'

/** 开着；设置关了、还没确认（照常开着）；真的关了。 */
export type SwitchState = 'on' | 'pending' | 'off'

/** 存档里的一份。 */
export interface SwitchRecord {
  /** 家长确认过关闭的。 */
  confirmed: SwitchKey[]
  /** 升级时「主会话里的学校状态」按开着处理了：提醒里说清原因。 */
  keptNote?: true
}

export interface SwitchView {
  key: SwitchKey
  word: string
  label: string
  ask: string
  state: SwitchState
}

export interface SwitchesOptions {
  /** 设置里现在的值。 */
  setting: (key: SwitchKey | 'memoryNote') => boolean
  load: () => SwitchRecord | undefined
  save: (record: SwitchRecord) => void
  /** 是从旧版本升上来的（存档里已经有学生）。 */
  upgraded: boolean
  alerts?: () => Alerts | undefined
  students?: () => string[]
  now?: () => number
  wait?: (ms: number) => Promise<void>
}

/** 关了多久还没确认才提醒：面板上是先关、紧接着确认，中间不能冒出一条提醒。 */
export const PENDING_MS = 10_000
/** 确认时设置还没变过来（刚在面板上改）：最多等这么久。 */
const SETTLE_TRIES = 30
const SETTLE_STEP_MS = 100

export function createSwitches(o: SwitchesOptions) {
  const now = o.now ?? clock.now
  const wait = o.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const pendingSince = new Map<SwitchKey, number>()
  const loaded = o.load()
  let record: SwitchRecord
  if (loaded && Array.isArray(loaded.confirmed)) {
    record = { confirmed: SWITCH_KEYS.filter((k) => loaded.confirmed.includes(k)), ...(loaded.keptNote ? { keptNote: true as const } : {}) }
  } else {
    const off = o.upgraded ? SWITCH_KEYS.filter((k) => !o.setting(k)) : []
    const kept = off.includes('statusNote') && o.setting('memoryNote')
    record = { confirmed: off.filter((k) => k !== 'statusNote' || !kept), ...(kept ? { keptNote: true as const } : {}) }
    o.save(record)
  }

  /** 设置开着：以前的确认作废。 */
  function reopened(key: SwitchKey): void {
    pendingSince.delete(key)
    const kept = key === 'statusNote' && !!record.keptNote
    if (!record.confirmed.includes(key) && !kept) return
    record = { confirmed: record.confirmed.filter((k) => k !== key), ...(record.keptNote && !kept ? { keptNote: true as const } : {}) }
    o.save(record)
  }

  function state(key: SwitchKey): SwitchState {
    if (o.setting(key)) {
      reopened(key)
      return 'on'
    }
    return record.confirmed.includes(key) ? 'off' : 'pending'
  }

  function reminder(key: SwitchKey): string {
    const t = SWITCH_TEXT[key]
    const why = key === 'statusNote' && record.keptNote
      ? `「${t.label}」在设置里是关的，不过以前「放学备注」开着时也会附她在学校的经历，现在经历只归「${t.label}」管，所以照常开着`
      : `「${t.label}」在设置里关了，但还没有再确认一次，现在照常开着`
    return `${why}。${t.ask.replace(/确定要关吗？$/, '')}真要关：在面板的设置里点「确定关掉」，或者打 /school switch ${t.word} 关 确认。不想关：把它重新打开。`
  }

  return {
    state,
    /** 现在当开着用。 */
    isOpen: (key: SwitchKey): boolean => state(key) !== 'off',
    list: (): SwitchView[] => SWITCH_KEYS.map((key) => ({ key, ...SWITCH_TEXT[key], state: state(key) })),
    /** 家长再确认一次。设置还没关的不算。 */
    async confirm(key: SwitchKey): Promise<boolean> {
      for (let i = 0; i < SETTLE_TRIES && o.setting(key); i++) await wait(SETTLE_STEP_MS)
      if (o.setting(key)) return false
      if (!record.confirmed.includes(key)) {
        record = { confirmed: SWITCH_KEYS.filter((k) => k === key || record.confirmed.includes(k)), ...(record.keptNote && key !== 'statusNote' ? { keptNote: true as const } : {}) }
        o.save(record)
      }
      pendingSince.delete(key)
      o.alerts?.()?.clearAll(`switch-${key}`)
      return true
    },
    /** 隔几秒看一遍：打开了的作废确认，关了没确认的提醒一次。 */
    review(): void {
      for (const key of SWITCH_KEYS) {
        if (state(key) !== 'pending') {
          pendingSince.delete(key)
          o.alerts?.()?.clearAll(`switch-${key}`)
          continue
        }
        const since = pendingSince.get(key) ?? now()
        pendingSince.set(key, since)
        if (now() - since >= PENDING_MS) o.alerts?.()?.raiseAll(`switch-${key}`, o.students?.() ?? [], reminder(key))
      }
    },
  }
}

export type Switches = ReturnType<typeof createSwitches>
