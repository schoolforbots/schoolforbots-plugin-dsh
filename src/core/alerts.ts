// 给家长的提醒，按原因去重：同一个学生（或者共用的那几个学生）的同一个问题只提醒一次，重启后不重来；恢复正常后清掉，再出现时再提醒一次。
//
// 只给家长看：/school 状态、面板。不进学生的任何会话、工具返回和备注。
// - 按学生记的：人格、记忆（聊天里补写接龙诗的另记，见 presence.ts 的 madeUp）、找不到预设、找不到工作区、会话打不开、两份记忆。raise 提醒，clear 恢复。
//   会话打不开的另外记着是哪几种活动（about）：都恢复了、或者她不再参加了，才算恢复。
// - 所有学生共用的一项设置：raiseAll 只提醒一次，列给每个学生；clearAll 恢复。
// - 按共用的那几个学生合成一组记的：可能共用预设、可能共用记忆。share 每次给出现在判断出来的全部分组：
//   有新的学生加进一组才再提醒一次，有人退出不提醒；一直没再判断出来满 SETTLE_MS 才算恢复（刚启动时别的插件还没加载完，不能马上清掉）。
// - DSH 自己的问题（identity.ts）：哪个学生先碰上都是同一件事，几样、几名学生合成一条。raiseShared 有新的一样才再提醒，
//   后来碰上的学生只加进这一条；clearAll 恢复。
import { clock } from './clock.js'

export type AlertReason = 'persona' | 'memory' | 'preset' | 'workspace' | 'session' | 'makeup-persona' | 'makeup-memory' | 'split-memory' | 'shared-preset' | 'shared-memory' | `switch-${string}` | `identity-${string}`
export type SharedReason = 'shared-preset' | 'shared-memory'

export interface Alert {
  reason: AlertReason
  /** 是哪几个学生的（aiId）。 */
  students: string[]
  text: string
  /** 提醒的时刻。 */
  at: number
}

interface OpenAlert extends Alert {
  /** 共用的：每个学生最近一次还这样判断的时刻。 */
  seen?: Record<string, number>
  /** 分活动的：哪几种还没恢复，各是什么说法。 */
  about?: Record<string, string>
  /** DSH 自己的问题：不跟着哪一个学生走，还有别的学生就留着。 */
  host?: true
}

export interface AlertState {
  open: OpenAlert[]
  /** 发过的提醒，新的在前。 */
  sent: Alert[]
}

export interface AlertStore {
  load(): AlertState | null
  save(state: AlertState): void
}

/** 判断不出来、刚启动还没加载完的，持续这么久才提醒；不再判断为共用的，也过这么久才算恢复。 */
export const SETTLE_MS = 60_000
const KEEP_SENT = 50

export interface Alerts {
  /** 提醒一次；这个原因已经提醒过、还没恢复的不再提醒（只把说法换成最新的）。返回这次有没有提醒。 */
  raise(reason: AlertReason, student: string, text: string, about?: string): boolean
  /** 几个原因合成一条提醒：都提醒过的不再提醒。 */
  raiseTogether(reasons: AlertReason[], student: string, text: string): boolean
  /** 恢复正常了。写了 about 的只是这一种恢复了，别的还没恢复就接着留着。 */
  clear(reason: AlertReason, student: string, about?: string): void
  /** 分活动的：她不再参加的那几种不用再等它恢复。 */
  keepOnly(reason: AlertReason, still: (student: string, about: string) => boolean): void
  /** 这个原因还没恢复；不写学生的，哪个学生的都算。 */
  isOpen(reason: AlertReason, student?: string): boolean
  /** 几个学生共用的一项设置：合成一条，恢复以前只提醒一次（后来报名的学生只加进这一条）。返回这次有没有提醒。 */
  raiseAll(reason: AlertReason, students: string[], text: string): boolean
  /**
   * DSH 自己的问题，几样合成一条：reasons 里有哪个学生都还没碰上过的才提醒，都提醒过的只把这个学生加进去。
   * 说法换成最新的：family 是要一起换的（同一类里还没恢复的），不写就是 reasons。返回这次有没有提醒。
   */
  raiseShared(reasons: AlertReason[], student: string, text: string, family?: AlertReason[]): boolean
  clearAll(reason: AlertReason): void
  /** 现在判断出来的全部分组（没有是空数组）；这次查不出来就不要调。 */
  share(reason: SharedReason, groups: { students: string[]; text: string }[]): void
  /** 这个学生身上还没恢复的（共用的也算），同一段话只列一次。 */
  of(student: string): Alert[]
  /** 发过的提醒，新的在前。 */
  sent(): Alert[]
  /** 学生不在了。others：还有没有别的学生（DSH 自己的问题要留着，不然她们会再收到一次）。 */
  forget(student: string, others?: boolean): void
}

export function createAlerts(o: { store?: AlertStore; now?: () => number; onSend?: (a: Alert) => void } = {}): Alerts {
  const now = o.now ?? clock.now
  const loaded = o.store?.load() ?? null
  const state: AlertState = {
    open: Array.isArray(loaded?.open) ? loaded.open.filter((a) => a && Array.isArray(a.students) && typeof a.text === 'string') : [],
    sent: Array.isArray(loaded?.sent) ? loaded.sent.filter((a) => a && Array.isArray(a.students) && typeof a.text === 'string') : [],
  }
  const save = () => o.store?.save(state)

  function send(a: Alert): void {
    const { reason, students, text, at } = a
    state.sent = [{ reason, students: [...students], text, at }, ...state.sent].slice(0, KEEP_SENT)
    o.onSend?.({ reason, students: [...students], text, at })
  }

  const find = (reason: AlertReason, student: string) => state.open.find((a) => a.reason === reason && a.students.includes(student))

  function raiseTogether(reasons: AlertReason[], student: string, text: string): boolean {
    const fresh = reasons.filter((r) => !find(r, student))
    let changed = false
    for (const r of reasons) {
      const a = find(r, student)
      if (a && a.text !== text) {
        a.text = text
        changed = true
      }
    }
    if (fresh.length) {
      const at = now()
      for (const reason of fresh) state.open.push({ reason, students: [student], text, at })
      send({ reason: fresh[0]!, students: [student], text, at })
    }
    if (fresh.length || changed) save()
    return fresh.length > 0
  }

  /** 去掉这几种；一种都不剩就算恢复。旧存档没记是哪几种的，恢复一种就算恢复。 */
  function settle(a: OpenAlert, gone: string[]): void {
    const left = Object.entries(a.about ?? {}).filter(([k]) => !gone.includes(k))
    if (left.length) {
      a.about = Object.fromEntries(left)
      a.text = left.at(-1)![1]
    } else state.open = state.open.filter((x) => x !== a)
    save()
  }

  return {
    raise(reason, student, text, about) {
      const sent = raiseTogether([reason], student, text)
      const a = find(reason, student)
      if (a && about !== undefined && a.about?.[about] !== text) {
        const { [about]: _, ...rest } = a.about ?? {}
        a.about = { ...rest, [about]: text }
        save()
      }
      return sent
    },
    raiseTogether,
    clear(reason, student, about) {
      const a = find(reason, student)
      if (!a) return
      if (about === undefined) {
        state.open = state.open.filter((x) => x !== a)
        save()
      } else if (!a.about || about in a.about) settle(a, [about])
    },
    keepOnly(reason, still) {
      for (const a of [...state.open]) {
        if (a.reason !== reason || !a.about) continue
        const gone = Object.keys(a.about).filter((k) => !a.students.some((s) => still(s, k)))
        if (gone.length) settle(a, gone)
      }
    },
    isOpen: (reason, student) => (student === undefined ? state.open.some((a) => a.reason === reason) : !!find(reason, student)),
    raiseAll(reason, students, text) {
      if (!students.length) return false
      const a = state.open.find((x) => x.reason === reason)
      if (a) {
        const joined = students.filter((x) => !a.students.includes(x))
        if (!joined.length && a.text === text) return false
        a.students.push(...joined)
        a.text = text
        save()
        return false
      }
      const at = now()
      state.open.push({ reason, students: [...students], text, at })
      send({ reason, students, text, at })
      save()
      return true
    },
    raiseShared(reasons, student, text, family = reasons) {
      const at = now()
      const fresh = reasons.filter((r) => !state.open.some((a) => a.reason === r))
      let changed = fresh.length > 0
      for (const a of state.open) {
        if (reasons.includes(a.reason) && !a.students.includes(student)) {
          a.students.push(student)
          changed = true
        }
        if (family.includes(a.reason) && a.text !== text) {
          a.text = text
          changed = true
        }
      }
      for (const reason of fresh) state.open.push({ reason, students: [student], text, at, host: true })
      if (fresh.length) send({ reason: fresh[0]!, students: [student], text, at })
      if (changed) save()
      return fresh.length > 0
    },
    clearAll(reason) {
      if (!state.open.some((a) => a.reason === reason)) return
      state.open = state.open.filter((a) => a.reason !== reason)
      save()
    },
    share(reason, groups) {
      const at = now()
      let changed = false
      for (const g of groups) {
        const old = state.open.filter((a) => a.reason === reason && a.students.some((x) => g.students.includes(x)))
        const known = new Set(old.flatMap((a) => a.students))
        const joined = g.students.some((x) => !known.has(x))
        if (!old.length || joined || old.length > 1) {
          const students = [...new Set([...g.students, ...known])]
          const seen: Record<string, number> = {}
          for (const a of old) Object.assign(seen, a.seen)
          for (const x of g.students) seen[x] = at
          const next: OpenAlert = { reason, students, text: g.text, at: joined || !old.length ? at : old[0]!.at, seen }
          state.open = [...state.open.filter((a) => !old.includes(a)), next]
          if (joined || !old.length) send({ reason, students: g.students, text: g.text, at })
          changed = true
          continue
        }
        const a = old[0]!
        a.seen ??= {}
        for (const x of g.students) {
          // 不用每次都写盘：隔一会儿记一次就够
          if (at - (a.seen[x] ?? 0) >= SETTLE_MS / 4) changed = true
          a.seen[x] = at
        }
        if (a.text !== g.text) {
          a.text = g.text
          changed = true
        }
      }
      for (const a of [...state.open]) {
        if (a.reason !== reason) continue
        // 退出的：满一分钟没再判断出来才算
        const stay = a.students.filter((x) => at - (a.seen?.[x] ?? a.at) < SETTLE_MS || groups.some((g) => g.students.includes(x)))
        if (stay.length === a.students.length) continue
        changed = true
        if (stay.length < 2) state.open = state.open.filter((x) => x !== a)
        else a.students = stay
      }
      if (changed) save()
    },
    of(student) {
      const seen = new Set<string>()
      return state.open.filter((a) => a.students.includes(student) && !seen.has(a.text) && (seen.add(a.text), true)).map(({ reason, students, text, at }) => ({ reason, students, text, at }))
    },
    sent: () => state.sent,
    forget(student, others = false) {
      const left = state.open.flatMap((a) => {
        const students = a.students.filter((x) => x !== student)
        if (a.host) return students.length || others ? [students.length === a.students.length ? a : { ...a, students }] : []
        if (students.length === a.students.length) return [a]
        return a.seen && students.length > 1 ? [{ ...a, students }] : []
      })
      const changed = left.length !== state.open.length || left.some((a, i) => a !== state.open[i])
      state.open = left
      if (changed) save()
    },
  }
}
