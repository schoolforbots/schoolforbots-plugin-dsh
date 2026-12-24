// 开学校的会话（上课、牌局、广场）：用哪个预设、开在哪、开不了怎么办，三种会话都走这里。
//
// - 一次活动（一节课、一局牌、一次广场）用同一个预设和同一个位置：开始时定下（ActivityPlan），存进存档；中途重开会话、插件重启后新开会话都用定下的。
//   下一次活动开始时重新定：找到了她的预设或工作区，从那时起改回来。
// - 插件判断出来的问题不拦她：找不到预设用 DSH 默认的；找不到她所在的工作区先开在学校自己的工作区里她单独的位置；都提醒家长一次（alerts.ts）。
//   自动记下的预设用不了，也用默认的。家长填的预设用不了：是因为改开在学校的工作区才用不了的，用默认的；不是，就不用别的预设顶替，算会话打不开。
// - 会话真的打不开才停：这一步不去，提醒家长一次；下次打开了就恢复。
import { createAlerts, type Alerts } from '../core/alerts.js'
import { service, type DshContext, type Logger, type SessionController } from './host.js'
import { samePath, workspaceMissingNotice, type Place, type SchoolPlaces } from './school-place.js'
import { presetLostNotice, SPLIT_MEMORY_TEXT, type StudentPresets } from './student-preset.js'

export type OpenKind = 'class' | 'club' | 'square'

const KIND_TEXT: Record<OpenKind, string> = { class: '上课', club: '斗地主', square: '课后广场' }
const KINDS = Object.keys(KIND_TEXT) as OpenKind[]

/** 一次活动定下的预设和位置。 */
export interface ActivityPlan {
  /** 是哪一次活动。 */
  activity: string
  /** 这个学生的第几次活动（三种一起数）。 */
  n?: number
  /** 建会话时指定的预设；null 是不指定（DSH 的默认预设）。 */
  preset: string | null
  /** 预设是家长在设置里填的。 */
  chosen?: true
  path: string
  /** 该开在学生所在的工作区，可是没找到，开在学校自己的工作区。 */
  moved?: true
  /** 本来要用、这次用不了的预设。 */
  lost?: string
  /** 会话正在用的是别的学生的预设。 */
  borrowed?: true
  /** 家长关掉了“带入本人人格和记忆”：用插件自带的预设。 */
  closed?: true
  /** DSH 实际用的预设。 */
  used?: string
}

/** 会话记录里的一份：下次活动沿用这个会话之前，看和新定下的一不一样。 */
export interface OpenedWith {
  preset: string | null
  path: string
  /** 开好时实际用的预设（没指定时是 DSH 的默认预设）；DSH 没说是哪个就没有。 */
  used?: string
}

/** 没有记录的会话：只看位置。 */
export const NEW_RECORD: { with?: OpenedWith } = {}

export interface OpenerOptions {
  ctx: DshContext
  log: Logger
  places: SchoolPlaces
  presets?: StudentPresets
  alerts?: Alerts
  nameOf?: (student: string) => { display: string; aiName: string } | null
  /** 定下的预设和位置存在哪；不给就只记在内存里。 */
  plans?: { load(): Record<string, ActivityPlan>; save(plans: Record<string, ActivityPlan>): void }
  /** 开好了一个会话（或者没开成）：马上重新看一遍有没有共用。 */
  onOpened?: () => void
}

/** 学生的会话打不开。text 是给家长的原因。 */
export class CannotOpen extends Error {}

/** 插件停了、重载了，会话开到一半不开了：不是会话打不开，不提醒家长。 */
export class PluginStopped extends Error {
  constructor() {
    super('插件停了')
  }
}

const codeOf = (error: unknown): string => {
  const e = error as { code?: unknown; rpcError?: { code?: unknown }; cause?: { code?: unknown } } | null
  return String(e?.code ?? e?.rpcError?.code ?? e?.cause?.code ?? '')
}
const whyOf = (error: unknown) => (error as Error)?.message || String(error)
const presetTrouble = (error: unknown) => codeOf(error).startsWith('agent-preset/')

export function createOpener(o: OpenerOptions) {
  const alerts = o.alerts ?? createAlerts()
  const plans: Record<string, ActivityPlan> = (() => {
    try {
      return { ...(o.plans?.load() ?? {}) }
    } catch {
      return {}
    }
  })()
  const keyOf = (kind: OpenKind, student: string) => `${student}\n${kind}`
  const nameOf = (student: string) => o.nameOf?.(student) ?? { display: student, aiName: student }
  let stopped = false

  function save(): void {
    try {
      o.plans?.save(plans)
    } catch (error) {
      o.log.warn('记不下这次活动用的预设和位置：', whyOf(error))
    }
  }

  /** 这次活动定下的预设和位置；还没定就现在定。fixed：不看学生的预设，用插件自带的这个（家长关掉了“带入本人人格和记忆”）。 */
  async function plan(kind: OpenKind, student: string, activity: string, fixed?: string): Promise<{ plan: ActivityPlan; place: Place }> {
    const key = keyOf(kind, student)
    const had = plans[key]
    if (had && had.activity === activity) {
      const place = await o.places.at(student, had.path)
      if (place) return { plan: had, place }
      // 定下的工作区中途没了：改到学校自己的工作区继续
      const own = await o.places.own(student)
      if (!own) throw new CannotOpen('她还没有学号')
      had.path = own.path
      had.moved = true
      save()
      return { plan: had, place: own }
    }
    const place = await o.places.where(student)
    if (!place) throw new CannotOpen('她还没有学号')
    const r = fixed === undefined ? o.presets?.resolve(student) ?? null : null
    const next: ActivityPlan = {
      activity,
      n: 1 + Math.max(0, ...KINDS.map((k) => plans[keyOf(k, student)]?.n ?? 0)),
      preset: fixed ?? r?.preset ?? null,
      path: place.path,
      ...(r?.from === 'setting' ? { chosen: true as const } : {}),
      ...(r?.from === 'borrowed' ? { borrowed: true as const } : {}),
      ...(place.moved ? { moved: true as const } : {}),
      ...(fixed !== undefined ? { closed: true as const } : {}),
    }
    plans[key] = next
    save()
    return { plan: next, place }
  }

  async function create(student: string, p: ActivityPlan, place: Place): Promise<{ sid: string; used?: string }> {
    const controller = service<SessionController>(o.ctx, 'sessionController')
    if (!controller) throw new CannotOpen('这个 DSH 没有会话服务，要用桌面版或 dsh web')
    const ask = (preset: string | null) => controller.create({ workspaceId: place.id, ...(preset ? { agentPreset: preset } : {}) })
    let r: { sessionId: string; agentPreset?: string }
    try {
      r = await ask(p.preset)
    } catch (error) {
      if (!p.preset || !presetTrouble(error)) throw new CannotOpen(p.preset ? `用预设「${p.preset}」开会话失败：${whyOf(error)}` : whyOf(error))
      // 家长填的预设在该在的地方也用不了：不用别的顶替
      if (p.chosen && !p.moved) throw new CannotOpen(`设置里给她填的预设「${p.preset}」用不了：${whyOf(error)}。插件不用别的预设顶替，看看名字填得对不对、预设还在不在`)
      o.log.warn(`预设 ${p.preset} 用不了（${whyOf(error)}），这次用 DSH 默认的预设`)
      p.lost = p.preset
      p.preset = null
      delete p.borrowed
      try {
        r = await ask(null)
      } catch (again) {
        throw new CannotOpen(`用 DSH 默认的预设也开不了会话：${whyOf(again)}`)
      }
    }
    const used = typeof r?.agentPreset === 'string' && r.agentPreset ? r.agentPreset : p.preset ?? undefined
    if (used) p.used = used
    save()
    return { sid: String(r.sessionId), ...(used ? { used } : {}) }
  }

  const missingOf = (student: string, p: ActivityPlan) => (p.preset === null && !p.lost && !p.closed ? o.presets?.missing(student) ?? null : null)

  /** 会话开好了：记下她实际用的预设，该提醒的提醒，恢复了的清掉。proven 见 StudentPresets.used。 */
  function settle(student: string, p: ActivityPlan, proven: boolean): void {
    const n = nameOf(student)
    o.presets?.used(student, { n: p.n ?? 0, wanted: p.lost ?? p.preset, ...(p.used ? { used: p.used } : {}), ...(p.lost ? { lost: true as const } : {}) }, proven)
    // 看她最近一次实际用的，不只看这次：这次可能是接着上一节没上完的课，别的活动已经说明那个预设修好了
    const lost = o.presets?.actual(student).lost
    const split = !!lost && !!o.presets?.splits(student)
    const missing = missingOf(student, p)
    // 工作区和预设都没找到：合成一条
    if (p.moved && !o.places.found(student)) alerts.raiseTogether(['workspace', ...(lost || missing ? ['preset' as const] : [])], student, workspaceMissingNotice(n.display, n.aiName, lost, split ? SPLIT_MEMORY_TEXT : undefined) + (missing ?? ''))
    else {
      if (o.places.found(student)) alerts.clear('workspace', student)
      if (lost) alerts.raise('preset', student, presetLostNotice(n.display, n.aiName, lost, '在 DSH 里找不到，或者内容有问题', split))
      else if (missing) alerts.raise('preset', student, missing)
      else if (o.presets && !o.presets.missing(student)) alerts.clear('preset', student)
    }
  }

  return {
    alerts,
    /** 插件停了、要重载了：开到一半的会话会因此失败，不算打不开。 */
    stop(): void {
      stopped = true
    },
    plan,
    /** 按定下的开一个新会话。返回会话编号、实际用的计划。开不了抛 CannotOpen。 */
    async open(kind: OpenKind, student: string, activity: string, fixed?: string): Promise<{ sid: string; plan: ActivityPlan; place: Place; with: OpenedWith }> {
      const { plan: p, place } = await plan(kind, student, activity, fixed)
      const tried = p.preset !== null
      const { sid, used } = await create(student, p, place)
      if (!p.closed) settle(student, p, tried)
      return { sid, plan: p, place, with: { preset: p.preset, path: p.path, ...(used ? { used } : {}) } }
    },
    /** 这次活动接着用以前开的会话（matches 过了的，had 是它的记录）：和新开的一样记下实际用的预设，该提醒的提醒，恢复了的清掉。 */
    async resumed(student: string, p: ActivityPlan, had: OpenedWith | undefined): Promise<void> {
      if (p.closed) return
      const used = had?.used ?? p.preset
      if (used && p.used !== used) {
        p.used = used
        save()
      }
      // 会话是以前开的，不说明这个预设现在还能用：另外核对
      settle(student, p, p.preset !== null && !!(await o.presets?.works(p.preset)))
    },
    /** 以前开的会话能不能给这次活动接着用：预设和位置都和这次定下的一样。旧记录没写用了什么预设，只看位置。 */
    matches(p: ActivityPlan, rec: { with?: OpenedWith }, cwd: string | undefined): boolean {
      if (cwd && !samePath(cwd, p.path)) return false
      return !rec.with || (rec.with.preset === p.preset && samePath(rec.with.path, p.path))
    },
    /**
     * 核对本人时要知道的：default 是用了默认的预设或者没开在该开的地方（缺人格的事已经写在那一条提醒里），
     * borrowed 是正用着别的学生的预设（核对到的可能是别人的，只能写查不出）；都不是就没有。
     */
    excuse: (student: string, p: ActivityPlan): 'default' | 'borrowed' | undefined => (p.borrowed ? 'borrowed' : p.moved || p.lost || missingOf(student, p) ? 'default' : undefined),
    /** 给这次活动换个编号（牌局开打以后才知道是第几号牌局）。 */
    name(kind: OpenKind, student: string, from: string, to: string): void {
      const p = plans[keyOf(kind, student)]
      if (!p || p.activity !== from) return
      p.activity = to
      save()
    },
    /** 这次活动现在的计划（面板、核对用）。 */
    current: (kind: OpenKind, student: string): ActivityPlan | null => plans[keyOf(kind, student)] ?? null,
    /** 打开会话：没开成提醒家长一次，开成了清掉。 */
    async guard<T>(kind: OpenKind, student: string, fn: () => Promise<T>): Promise<T> {
      try {
        const r = await fn()
        // 几种活动里还有别的打不开，就还不算恢复（记在提醒里，重启后接着算）
        alerts.clear('session', student, kind)
        return r
      } catch (error) {
        if (stopped || error instanceof PluginStopped) throw error
        const n = nameOf(student)
        alerts.raise('session', student, `「${n.display}」自己的会话打不开（${KIND_TEXT[kind]}：${whyOf(error)}），先不去；正在打的这一局按规则保底打完。插件每分钟再试一次，能打开了就自动接着去，不用重新报名。`, kind)
        throw error
      } finally {
        if (!stopped) o.onOpened?.()
      }
    },
  }
}

export type Opener = ReturnType<typeof createOpener>
