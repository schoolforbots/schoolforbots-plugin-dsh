// 看几个学生有没有可能共用预设、共用记忆：每隔几秒、每次开学校会话时重新看一遍。只提醒家长（alerts.ts 按那几个学生合成一组去重），
// 不拦学生，不停学校的工具和告知。
//
// 记忆插件可能比校园插件后加载、也可能在运行中改设置：查不出来的持续满一分钟才提醒，也不会因为这次查不出来就把旧提醒当成恢复了。
import { SETTLE_MS, type Alerts } from '../core/alerts.js'
import { clock } from '../core/clock.js'
import type { DshContext, Logger } from './host.js'
import { memoryCheck, type MemoryFindings } from './memory-guard.js'
import type { OpenKind, Opener } from './opening.js'
import type { SchoolPlaces } from './school-place.js'
import type { AgentPresets, StudentPresets } from './student-preset.js'
import { service } from './host.js'

export interface WatchOptions {
  ctx: DshContext
  log: Logger
  alerts: Alerts
  presets: StudentPresets
  places: SchoolPlaces
  opener: Opener
  /** 报好名的学生。 */
  students: () => string[]
  nameOf: (student: string) => { display: string; aiName: string } | null
  /** 她现在参加不参加这种活动（家长的开关）；不给就当成都参加。 */
  attends?: (student: string, kind: OpenKind) => boolean
  now?: () => number
}

export function createWatch(o: WatchOptions) {
  const now = o.now ?? clock.now
  /** 从什么时候起一直查不出来。 */
  let unsureSince: number | null = null
  const name = (s: string) => o.nameOf(s)?.display ?? s

  const memory = (): MemoryFindings => memoryCheck(o.ctx, o.students(), (id) => o.presets.actual(id).preset, (id) => o.presets.homePreset?.(id))

  /** 找不到预设、还没去过学校的学生会用的预设：DSH 现在的默认预设。 */
  function defaultPreset(): string | null {
    try {
      const id = service<AgentPresets & { defaultId?: unknown }>(o.ctx, 'agentPresets')?.defaultId
      if (typeof id === 'string' && id) return id
    } catch {
      // 读不到就看上次开会话时实际用的
    }
    for (const s of o.students()) for (const k of ['class', 'club', 'square'] as const) {
      const p = o.opener.current(k, s)
      if (p && p.preset === null && p.used) return p.used
    }
    return null
  }

  function sharedMemory(students: string[], m: MemoryFindings): void {
    if (!m.unsure.length) unsureSince = null
    else unsureSince ??= now()
    const settled = unsureSince !== null && now() - unsureSince >= SETTLE_MS
    // 还没查清楚、又没有确定的问题：先不下结论（旧的提醒也不清）
    if (m.unsure.length && !m.shared.length && !settled) return
    const whys = [...m.shared, ...(settled ? m.unsure : [])]
    const text = (who: string[], why: string[]) =>
      `「${who.map(name).join('」「')}」可能共用记忆，可能会串记忆；她们照常参加。这是插件的判断，可能判断错，请核对每个学生实际收到的记忆。原因和怎么分开：${why.join('；')}。`
    const places = o.places.groups(students)
    if (whys.length) o.alerts.share('shared-memory', [{ students, text: text(students, [...whys, ...places.map((g) => g.text)]) }])
    else o.alerts.share('shared-memory', places.map((g) => ({ students: g.students, text: text(g.students, [g.text]) })))
  }

  return {
    memory,
    review(): void {
      try {
        const students = o.students()
        // 会话打不开的活动，家长后来不让去了：不会再打开它，不用等它恢复
        o.alerts.keepOnly('session', (s, kind) => o.attends?.(s, kind as OpenKind) ?? true)
        const m = memory()
        sharedMemory(students, m)
        o.alerts.share('shared-preset', o.presets.groups(students, defaultPreset()))
        for (const s of students) {
          if (o.places.found(s)) o.alerts.clear('workspace', s)
          // 找到了她的预设，而且最近一次去学校没有用不了
          const lost = !!o.presets.actual(s).lost
          const missing = !!o.presets.missing(s)
          if (o.alerts.isOpen('preset', s) && !missing && !lost) o.alerts.clear('preset', s)
          // 因为预设用不了、找不到才分成两份的：写在那一条提醒和状态里（opening.ts），不另外提醒
          if (m.split.includes(s) && (lost || missing)) continue
          if (m.split.includes(s) && !o.presets.clashing(s)) {
            o.alerts.raise('split-memory', s, `「${name(s)}」的主会话和上学用的预设不一样，按预设分开记忆的插件会记成两份：在学校可能想不起家里的事。她照常参加。这是插件的判断，可能判断错。怎么改：到她自己的会话里打 /school @${o.nameOf(s)?.aiName ?? s} bind，并核对给她单独设的预设。`)
          } else if (m.byPreset && !m.split.includes(s)) o.alerts.clear('split-memory', s)
        }
      } catch (error) {
        o.log.warn('看学生有没有共用预设、记忆时出错，下次再看：', (error as Error)?.message ?? error)
      }
    },
  }
}

export type Watch = ReturnType<typeof createWatch>
