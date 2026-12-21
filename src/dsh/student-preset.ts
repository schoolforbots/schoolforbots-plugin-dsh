// 上课、社团和广场的会话用学生自己的 DSH 预设（agent preset）：家长常把学生的人设放在自己建的预设里，
// 插件开会话时不带预设，DSH 就用默认预设，人设就丢了。
//
// 选哪个预设，按顺序：
// 1. 设置「上课、社团和广场用的预设」里填了名字，用它（家长在面板上给这个学生单独设了，用她的；单独设成空就和没填一样自己找）。
// 2. 学生绑定了主会话（binding.home）：用主会话正在用的预设。主会话开着时用 agentPresets.presetForSession 读；
//    没开着时用上次读到的（binding.homePreset，连同是从哪个主会话读的 homePresetFrom，换了主会话就不算）。
// 3. 用家长最近一次亲手发消息的那个会话正在用的预设（binding.recentPreset）。家长亲手发起一轮时（owner-turn.ts）顺手读：
//    只有一个学生时记给它；有好几个学生时只记给绑定了这个会话的那个，没绑定就不猜。
// 4. 都拿不到：只带了一个学生时，不指定预设（DSH 用它的默认预设），和以前一样，并提醒家长一次（存进 binding.presetMissingTold，重启后不再提醒）。
//    带了几个学生时，DSH 的默认预设不是她：她先不去上课、社团和课后广场（away），提醒家长一次（binding.presetAwayTold），
//    设置里填了预设、或者绑定的主会话读到了预设，马上再去。绑定的主会话读到的就是 DSH 自带的 standard（人格靠按工作区生效的插件）：
//    那就是她自己用的，能去（和只有一个学生时一样不指定预设；记在 binding.homeStandardFrom）。插件自己的预设仍然不算她的。
//    带了几个学生时不用“家长最近亲手聊天的会话”（recentPreset、recentWorkspace）：那时它们只是主会话的副本，
//    主会话换了（改绑）以后可能是别的学生的。只认设置和绑定的主会话。
// 带了几个学生时，绑定的主会话读到的预设正好是别的学生现在在用的（她绑定的会话里读到、记下的 homePreset；
//    她没绑定会话时，是她还是唯一的学生时记下的 recentPreset）：不跟着换，
//    这个学生继续用原来记下的自己的预设；原来没记下过就没有她自己的预设（away）。提醒家长一次（binding.presetClash：会话 + 预设，
//    换回去或改好以后清掉）。家长在那个会话里打 /school @她 bind 确认：就让她用这个会话现在的预设（binding.sharedPresetOk：
//    会话 + 预设，会话或预设变了就失效）。设置里填的预设是大家共用的，不算别的学生的。
// 绑定的主会话换了预设（新的不是别的学生在用的）：跟着换，告诉家长一次（第一次读到不算换）。
// DSH 自带的 standard 和插件自己的预设不算学生自己的预设：读到了也不记、不用。
// 记下的值都在 binding 里（存档），重启后还在。
//
// 学生所在的工作区（设置「学校会话开在哪」选了“学生所在的工作区”时用，school-place.ts）：顺序和找预设一样，
// 绑定的主会话所在的目录（homeWorkspace，连同从哪个主会话读的 homeWorkspaceFrom）> 家长最近亲手聊天的会话所在的目录（recentWorkspace，
// 只有一个学生时记给它；好几个学生时只记给绑定了这个会话的那个）。和预设一起记，在插件自己的目录下的（学校的工作区）不算。
//
// 预设不存在、建会话失败（DSH 的 sessionController.create 抛 agent-preset/not-found、agent-preset/invalid，这时不会建出会话）：
// 不指定预设再建一次，同一个学生、同一个预设只提醒家长一次（用上了以后再坏，再提醒一次）。
//
// 出处：deepseek-harness 的 packages/preset/agent-preset-registry/src/index.ts（AgentPresetRegistry：
// presetForSession(session) 同步读会话记录的预设 id，没记录时是 null；会话创建时不带预设也会记下默认预设的 id）。
import { resolve as resolvePath } from 'node:path'
import { service, type Agent, type DshContext, type Logger, type Session, type SessionController } from './host.js'

/** DSH 的预设注册表里插件用到的部分。 */
export interface AgentPresets {
  /** 会话记录的预设 id（包括已经不在名单里的）；没记录时是 null。同步。 */
  presetForSession(session: Session): string | null | undefined
}

/** 会话建在哪：和 sessionController.create 的参数一样，预设另给。 */
export interface CreateRequest {
  workspaceId?: string
  cwd?: string
}

/** 预设从哪来：设置里填的、绑定的主会话、家长最近亲手聊天的会话。 */
export type PresetSource = 'setting' | 'home' | 'recent'

const SOURCE_TEXT: Record<PresetSource, string> = { setting: '设置', home: '绑定的会话', recent: '最近亲手聊天的会话' }

/** DSH 自带的默认预设：不算学生自己的预设。 */
export const DSH_STANDARD_PRESET = 'standard'

export const PRESET_MISSING_NOTICE = '没找到学生自己的预设，上课、斗地主、课后广场用的是 DSH 默认的预设。可以在设置「上课、社团和广场用的预设」里填上预设的名字。'

/** 带了几个学生、还不知道这个学生自己的预设时，给家长的话（也是状态里写的原因）。 */
/** 带了几个学生、全局的预设填着时，补在“还不知道她的预设”后面。 */
export const GLOBAL_PRESET_IGNORED = '设置里填的「上课、社团和广场用的预设」在带了几个学生时不起作用：一个预设就是一个人格，不能让几个学生共用。要几个学生用同一个预设，就在面板上给每个学生都单独设成它。'

export const presetAwayNotice = (display: string, aiName: string) =>
  `带了几个学生时，要知道「${display}」自己用的预设才能送她去学校，现在还不知道，先不去上课、社团和课后广场。到她自己的会话里打 /school @${aiName} bind，或者在面板上给她单独设预设。`

export interface StudentPresets {
  /** 这个学生现在该用哪个预设、从哪来；拿不到是 null。只读，不提醒。 */
  resolve(student: string): { preset: string; from: PresetSource } | null
  /** 只读主会话当前的预设。显式指定上学预设时也要核对主会话的记忆归属。 */
  homePreset?(student: string): string | undefined
  /** 开会话时用：resolve 的预设名；拿不到是 undefined（不指定），并提醒家长一次。 */
  pick(student: string): string | undefined
  /** 用 preset 建会话；建不了就抛错（不用 DSH 的默认预设顶替她），并提醒家长（每个预设一次）。preset 是 undefined 时直接建。 */
  create(controller: SessionController, student: string, req: CreateRequest, preset: string | undefined): Promise<{ sessionId: string }>
  /** 家长在会话 sid 里亲手发起了一轮：读这个会话正在用的预设，记下来。 */
  learn(sid: string, agent?: Agent): void
  /** 看到主会话的事件：顺手记下它正在用的预设（换了预设、开始新一轮）。 */
  onSessionEvent(session: { id?: string } | undefined, event: { type?: string; data?: unknown } | undefined): void
  /** 给家长看的一行（/school 状态、面板）。 */
  describe(student: string): string
  /** 学生所在的工作区（目录）、从哪来；不知道是 null。只读。 */
  workspace(student: string): { path: string; from: Exclude<PresetSource, 'setting'> } | null
  /** 和 workspace 一样，不知道时再看一眼绑定的主会话在哪个目录（sessionController.list，不唤醒会话）。 */
  locate(student: string): Promise<{ path: string; from: Exclude<PresetSource, 'setting'> } | null>
  /**
   * 带了几个学生、还不知道这个学生自己的预设（resolve 是 null）时，她不能去学校的原因；能去是 null。
   * 第一次发现时提醒家长一次（存进 binding.presetAwayTold，重启后不再提醒；找到了预设清掉）。只带一个学生时总是 null。
   */
  away(student: string): string | null
  /**
   * 家长在会话 sid 里打了 /school bind（confirmed：带了“确认”）。带“确认”时记下：这个学生就用这个会话现在的预设，
   * 哪怕和别的学生一样（会话或预设变了就失效）。返回要加在回复后面的话（没有是空串）。
   */
  bound(student: string, sid: string, confirmed: boolean): string
}

export interface StudentPresetOptions {
  ctx: DshContext
  log: Logger
  /** 这个学生用的设置「上课、社团和广场用的预设」（她单独设了用她的；只带一个学生时没设用全局的）；空就自己找。 */
  setting: (student: string) => string
  /** 全局的设置「上课、社团和广场用的预设」：带了几个学生时它不起作用，填着的话，提醒家长时说一句为什么。 */
  globalSetting?: () => string
  /** 学生的绑定（binding），改了要 save。没有这个学生是 null。 */
  binding: (student: string) => Record<string, string> | null
  /** 所有学生的 aiId。 */
  students: () => string[]
  /** binding 改了：存档。 */
  save: () => void
  /** 提醒家长（只给家长看的诊断，不进学生的备注）。 */
  notify: (student: string, text: string) => void
  /** 插件自己的预设（上课、社团）：不算学生自己的预设。 */
  ownPresets?: () => string[]
  /** 插件自己开的会话（上课、社团、广场）：家长在里面说话时不从这里学。 */
  isSchoolSession?: (sid: string) => boolean
  /** 插件自己的目录：会话在它下面（学校自己的工作区）时，不当成学生所在的工作区。 */
  ownDir?: string
  /** 学到了（或者换了）学生所在的工作区。 */
  onWorkspace?: (student: string) => void
  /** 学校的会话开在学生所在的工作区（设置「学校会话开在哪」）：这时工作区换了也要告诉家长。 */
  workspaceMatters?: () => boolean
  /** 学校的会话开在学校自己的工作区（设置「学校会话开在哪」的默认值）：用预设建会话失败时，建议家长改成学生所在的工作区。 */
  inSchoolWorkspace?: () => boolean
  /** 学生给家长看的名字和 aiName（提醒里用）。 */
  nameOf?: (student: string) => { display: string; aiName: string } | null
  /** 记下的预设变了（读到了绑定的主会话、家长最近亲手聊天的会话用的预设）：几个学生时可能可以去学校了。 */
  onPreset?: (student: string) => void
}

/**
 * 没绑定主会话、只有一个学生时，学校的会话跟着“家长最近亲手聊天的会话”走：家长在别的项目里聊了一句，预设（和工作区）就跟着换了。
 * 换了就告诉家长一次，说清怎么固定下来。
 */
export function driftNotice(change: { preset?: [string, string]; workspace?: [string, string] }): string {
  const what: string[] = []
  if (change.preset) what.push(`用预设「${change.preset[1]}」（原来是「${change.preset[0]}」）`)
  if (change.workspace) what.push(`开在 ${change.workspace[1]}（原来在 ${change.workspace[0]}）`)
  return `学校的会话以后${what.join('，')}：你刚才亲手聊天的那个会话是这样的。如果那不是学生的会话，在她自己的会话里打 /school bind 绑定，以后就只看她的会话。`
}

/**
 * 用学生的预设建学校的会话失败时给家长的话。学校的会话开在学校自己的工作区时，直说预设在那里用不了，建议改设置
 * （按工作区登记的预设，在别的工作区里可能找不到）。
 */
export function presetFailedNotice(preset: string, why: string, inSchoolWorkspace: boolean): string {
  const head = `用预设「${preset}」开学校的会话失败（${why}）。插件没有用 DSH 默认的预设顶替她：这一步她不去（上课这一步不说话，社团这一手交保底动作，课后广场这一步不去），这个预设能用了就照常。`
  if (inSchoolWorkspace) {
    return `${head}学校的会话现在开在学校自己的工作区，预设「${preset}」在那里用不了。如果这个预设是在学生自己的工作区里设的，把设置「学校会话开在哪」改成「学生所在的工作区」；也看看设置「上课、社团和广场用的预设」填得对不对。`
  }
  return `${head}看看设置「上课、社团和广场用的预设」填得对不对，或者这个预设还在不在。`
}

/**
 * 绑定的主会话换了预设，学校的会话跟着换：告诉家长一次，说清不对时怎么改。
 */
export function homeDriftNotice(display: string, aiName: string, from: string, to: string): string {
  return `学校的会话以后用预设「${to}」（原来是「${from}」）：「${display}」绑定的会话换了预设。如果那不是「${display}」的会话，到她自己的会话里打 /school @${aiName} bind。`
}

/**
 * 带了几个学生，绑定的主会话换成了别的学生正在用的预设：插件没跟着换。own 是她原来记下的自己的预设，没有是 null（先不去）。
 */
export function presetClashNotice(me: { display: string; aiName: string }, other: string, preset: string, own: string | null): string {
  const keep = own ? `「${me.display}」还用原来的预设「${own}」` : `「${me.display}」先不去上课、社团和课后广场`
  return `「${me.display}」的会话（她绑定的那个）现在用的是「${other}」正在用的预设「${preset}」。一个学生用别的学生的预设，去学校的就不是她本人了，所以插件没跟着换，${keep}。`
    + `如果这个会话其实是「${other}」的，到「${me.display}」自己的会话里打 /school @${me.aiName} bind；确实要让「${me.display}」用「${preset}」，在这个会话里打 /school @${me.aiName} bind 确认。`
}

/** 家长 bind 确认、让她和别的学生用同一个预设时，回复里加的一句。 */
export const sharedPresetOkText = (display: string, other: string, preset: string) =>
  `「${display}」以后用这个会话现在的预设「${preset}」（和「${other}」一样）。`

/** binding 里记预设的几项：变了告诉 onPreset。 */
const PRESET_KEYS = new Set(['homePreset', 'homePresetFrom', 'recentPreset', 'homeStandardFrom'])

export function createStudentPresets(o: StudentPresetOptions): StudentPresets {
  /** 建会话失败提醒过的（学生 + 预设）：不重复提醒。 */
  const told = new Set<string>()
  const registry = () => service<AgentPresets>(o.ctx, 'agentPresets')

  /** 是不是学生自己的预设（不是空的、不是 DSH 自带的 standard、不是插件自己的）。 */
  const usable = (id: unknown): id is string =>
    typeof id === 'string' && !!id.trim() && id.trim() !== DSH_STANDARD_PRESET && !(o.ownPresets?.() ?? []).includes(id.trim())

  /** 这个会话正在用的预设；读不到、不是学生自己的是 null。只读开着的会话（不为了读预设把会话唤醒）。 */
  function readSession(sid: string, agent?: Agent): string | null {
    const id = readRaw(sid, agent)
    return usable(id) ? id : null
  }

  /** 这个会话正在用的预设 id（包括 standard、插件自己的）；读不到是 null。只读开着的会话。 */
  function readRaw(sid: string, agent?: Agent): string | null {
    const reg = registry()
    if (typeof reg?.presetForSession !== 'function') return null
    const live = agent?.session ? agent : o.ctx.agents?.get?.(sid)
    if (!live?.session) return null
    try {
      const id = reg.presetForSession(live.session)
      return typeof id === 'string' && id.trim() ? id.trim() : null
    } catch (error) {
      o.log.info('读不到会话用的预设：', (error as Error)?.message ?? error)
      return null
    }
  }

  /** 带了几个学生：不用 recentPreset、recentWorkspace（只认设置和绑定的主会话）。 */
  const several = () => o.students().length > 1

  /**
   * 主会话 sid 正在用的预设是 standard（不是插件自己的）：记给绑定了它的学生（homeStandardFrom），带了几个学生时也算知道她用什么，能去；
   * 带了几个学生时，原来从这个会话读到的预设作废（她已经换成 standard 了）。是学生自己的预设：清掉 homeStandardFrom。
   * 带了几个学生、她已经从这个会话记下过自己的预设时，只是读到 standard 不算（DSH 的“新会话”按钮会先把空会话重置成 standard）：
   * 家长用 standard 在这个会话里亲手聊了（chatted）才算她换成了 standard。
   */
  function noteHomeRead(student: string, sid: string, raw: string | null, chatted = false): void {
    if (raw === DSH_STANDARD_PRESET) {
      const b = o.binding(student)
      if (several() && !chatted && b && ownHome(b, sid)) return
      put(student, { homeStandardFrom: sid, presetClash: undefined, sharedPresetOk: undefined, ...(several() ? { homePresetFrom: undefined } : {}) })
    } else if (usable(raw)) put(student, { homeStandardFrom: undefined })
  }

  /**
   * 带了几个学生时，别的学生里谁现在在用预设 preset：绑定了会话的，看她从绑定的会话里读到、记下的（她的会话后来换成了 standard 也算，
   * 那是她最后用的自己的预设；和 student 绑同一个会话 sid 的不算，
   * 那是另一回事；这时 recentPreset 只是副本，不看）；没绑定会话的，看 recentPreset（她还是唯一的学生时，从家长亲手聊天的会话里读到的）。
   * 她自己用设置里的预设（全局的或单独设的）时，主会话的预设和她无关，不查；别的学生用设置里的预设，就看那个预设。
   */
  function holderOf(preset: string, student: string, sid: string): string | null {
    if (!several() || shared(student)) return null
    for (const t of o.students()) {
      if (t === student) continue
      if (shared(t)) {
        if ((o.setting(t) ?? '').trim() === preset) return t
        continue
      }
      const tb = o.binding(t)
      if (!tb) continue
      if (!tb.home) {
        if (usable(tb.recentPreset) && tb.recentPreset === preset) return t
        continue
      }
      if (tb.home === sid) continue
      if (tb.homePreset === preset && (tb.homePresetFrom === tb.home || tb.homeStandardFrom === tb.home)) return t
    }
    return null
  }

  /** 设置里给她填了预设（全局的或单独设的）：她学校的会话都用它，主会话的预设不影响学校的会话。 */
  const shared = (student: string) => !!(o.setting(student) ?? '').trim()

  const nameFor = (student: string) => o.nameOf?.(student) ?? { display: student, aiName: student }

  /** 她原来记下的、从这个主会话读到的自己的预设；没有是 null。 */
  const ownHome = (b: Record<string, string>, sid: string) => (b.homePresetFrom === sid && usable(b.homePreset) ? b.homePreset : null)

  /**
   * 绑定的主会话 sid 读到了学生自己的预设 preset：记下来（返回 true）。正好是别的学生在用的（家长没确认过）：不记，提醒家长一次，返回 false。
   * 原来记下的是别的预设：告诉家长换了（quiet 时不说）。
   */
  function adopt(student: string, sid: string, preset: string, quiet = false): boolean {
    const b = o.binding(student)
    if (!b) return false
    const key = `${sid}\n${preset}`
    const other = holderOf(preset, student, sid)
    if (other && b.sharedPresetOk !== key) {
      if (b.presetClash !== key) {
        put(student, { presetClash: key })
        o.notify(student, presetClashNotice(nameFor(student), nameFor(other).display, preset, ownHome(b, sid)))
      }
      return false
    }
    const before = ownHome(b, sid)
    put(student, { homePreset: preset, homePresetFrom: sid, presetClash: undefined, ...(b.sharedPresetOk && b.sharedPresetOk !== key ? { sharedPresetOk: undefined } : {}) })
    if (!quiet && !shared(student) && before && before !== preset) {
      const n = nameFor(student)
      o.notify(student, homeDriftNotice(n.display, n.aiName, before, preset))
    }
    return true
  }

  /** 路径比较用（和 brain.ts 的 normPath 一样，这里不引用 brain.ts）。 */
  const norm = (p: string) => {
    const x = resolvePath(p).replace(/[\\/]+/g, '/').replace(/\/+$/, '')
    return process.platform === 'win32' ? x.toLowerCase() : x
  }
  /** 这个目录能不能算学生所在的工作区：不是空的、不在插件自己的目录下。 */
  const placeable = (cwd: unknown): cwd is string => {
    if (typeof cwd !== 'string' || !cwd.trim()) return false
    if (!o.ownDir) return true
    const own = norm(o.ownDir)
    const p = norm(cwd)
    return p !== own && !p.startsWith(`${own}/`)
  }

  /** 这个会话所在的目录；会话没开着、读不到、是学校的目录是 null。 */
  function readCwd(sid: string, agent?: Agent): string | null {
    const cwd = agent?.session?.header?.cwd ?? o.ctx.agents?.get?.(sid)?.session?.header?.cwd
    return placeable(cwd) ? cwd : null
  }

  /** 改 binding 里的几项；有变化才存档。学生所在的工作区变了告诉 onWorkspace。 */
  function put(student: string, values: Record<string, string | undefined>): void {
    const b = o.binding(student)
    if (!b) return
    const before = workspaceOf(student)?.path
    let changed = false
    let preset = false
    for (const [k, v] of Object.entries(values)) {
      if (v === undefined ? !(k in b) : b[k] === v) continue
      if (v === undefined) delete b[k]
      else b[k] = v
      changed = true
      if (PRESET_KEYS.has(k)) preset = true
    }
    if (!changed) return
    o.save()
    if (preset) {
      try {
        o.onPreset?.(student)
      } catch {
        // 只是通知
      }
    }
    const after = workspaceOf(student)?.path
    if (after && after !== before) {
      try {
        o.onWorkspace?.(student)
      } catch {
        // 只是通知
      }
    }
  }

  /** 记下来的学生所在的工作区（不读开着的会话）。 */
  function workspaceOf(student: string): { path: string; from: 'home' | 'recent' } | null {
    const b = o.binding(student)
    if (!b) return null
    if (b.home && b.homeWorkspaceFrom === b.home && placeable(b.homeWorkspace)) return { path: b.homeWorkspace, from: 'home' }
    if (!several() && placeable(b.recentWorkspace)) return { path: b.recentWorkspace, from: 'recent' }
    return null
  }

  function workspace(student: string): { path: string; from: 'home' | 'recent' } | null {
    const b = o.binding(student)
    if (!b) return null
    if (b.home) {
      const live = readCwd(b.home)
      if (live) put(student, { homeWorkspace: live, homeWorkspaceFrom: b.home })
    }
    return workspaceOf(student)
  }

  /** 找到了预设：以后再找不到时可以再提醒一次。 */
  const found = (student: string) => put(student, { presetMissingTold: undefined })

  function resolve(student: string): { preset: string; from: PresetSource } | null {
    const set = (o.setting(student) ?? '').trim()
    if (set) return { preset: set, from: 'setting' }
    const b = o.binding(student)
    if (!b) return null
    if (b.home) {
      const raw = readRaw(b.home)
      noteHomeRead(student, b.home, raw)
      if (usable(raw) && adopt(student, b.home, raw)) return { preset: raw, from: 'home' }
      if (b.homePresetFrom === b.home && usable(b.homePreset)) return { preset: b.homePreset, from: 'home' }
    }
    if (!several() && usable(b.recentPreset)) return { preset: b.recentPreset, from: 'recent' }
    return null
  }

  return {
    resolve,
    homePreset(student) {
      const b = o.binding(student)
      if (!b?.home) return undefined
      return readRaw(b.home) ?? (b.homePresetFrom === b.home ? b.homePreset : undefined)
    },
    workspace,
    async locate(student) {
      const known = workspace(student)
      const b = o.binding(student)
      if (!b?.home || (known && known.from === 'home')) return known
      const list = service<SessionController>(o.ctx, 'sessionController')?.list
      if (typeof list !== 'function') return known
      try {
        const r = await list.call(service<SessionController>(o.ctx, 'sessionController'), {})
        const cwd = r?.items?.find((x) => x?.sessionId === b.home)?.cwd
        if (placeable(cwd) && o.binding(student)?.home === b.home) put(student, { homeWorkspace: cwd, homeWorkspaceFrom: b.home })
      } catch (error) {
        o.log.info('读不到主会话在哪个目录：', (error as Error)?.message ?? error)
      }
      return workspace(student)
    },
    away(student) {
      const b = o.binding(student)
      if (!b) return null
      // 绑定的主会话用的就是 standard：那是她自己用的，能去（不指定预设，和只有一个学生时一样）
      if (o.students().length <= 1 || resolve(student) || (b.home && b.homeStandardFrom === b.home)) {
        put(student, { presetAwayTold: undefined })
        return null
      }
      const n = nameFor(student)
      // 绑定的主会话用的是别的学生的预设（已经提醒过家长）：原因就是这个，不再另外提醒
      const clash = b.home && b.presetClash?.startsWith(`${b.home}\n`) ? b.presetClash.slice(b.home.length + 1) : null
      const other = clash ? holderOf(clash, student, b.home!) : null
      if (clash && other) {
        put(student, { presetAwayTold: '1' })
        return presetClashNotice(n, nameFor(other).display, clash, null)
      }
      const text = presetAwayNotice(n.display, n.aiName) + ((o.globalSetting?.() ?? '').trim() ? GLOBAL_PRESET_IGNORED : '')
      if (!b.presetAwayTold) {
        put(student, { presetAwayTold: '1' })
        o.notify(student, text)
      }
      return text
    },
    pick(student) {
      const r = resolve(student)
      if (r) {
        found(student)
        return r.preset
      }
      const b = o.binding(student)
      if (b && !b.presetMissingTold) {
        put(student, { presetMissingTold: '1' })
        o.notify(student, PRESET_MISSING_NOTICE)
      }
      return undefined
    },
    async create(controller, student, req, preset) {
      if (!preset) return controller.create(req)
      const key = `${student}\n${preset}`
      try {
        const r = await controller.create({ ...req, agentPreset: preset })
        told.delete(key)
        return r
      } catch (error) {
        const why = (error as Error)?.message ?? String(error)
        o.log.warn(`用预设 ${preset} 开会话失败（${why}），不用 DSH 的默认预设顶替，这一步不去`)
        if (!told.has(key)) {
          told.add(key)
          o.notify(student, presetFailedNotice(preset, why, !!o.inSchoolWorkspace?.()))
        }
        // 不用 DSH 的默认预设顶替她（最高原则）：抛错，上课这一步不答、牌桌交保底动作、广场这一步不去
        throw new Error(`用她的预设「${preset}」开不了会话，不用别的预设顶替`)
      }
    },
    learn(sid, agent) {
      if (!sid || o.isSchoolSession?.(sid)) return
      const all = o.students()
      const bound = all.filter((s) => o.binding(s)?.home === sid)
      // 主会话用的是 standard 也记下（带了几个学生时也算知道她用什么）
      const raw = readRaw(sid, agent)
      for (const s of bound) noteHomeRead(s, sid, raw, true)
      const preset = usable(raw) ? raw : null
      const cwd = readCwd(sid, agent)
      if (!preset && !cwd) return
      const home = cwd ? { homeWorkspace: cwd, homeWorkspaceFrom: sid, recentWorkspace: cwd } : {}
      const recent = { ...(preset ? { recentPreset: preset } : {}), ...(cwd ? { recentWorkspace: cwd } : {}) }
      // 绑定了这个会话的学生：记进主会话的（别的学生在用的预设不记）；没绑定时只有一个学生才记给它，好几个学生不猜
      const took = bound.filter((s) => {
        put(s, home)
        if (!preset || !adopt(s, sid, preset)) return false
        put(s, { recentPreset: preset })
        return true
      })
      if (!bound.length && all.length === 1) {
        const s = all[0]!
        const was = { preset: resolve(s), ws: workspaceOf(s) }
        put(s, recent)
        // 跟着最近亲手聊天的会话换了预设、工作区：告诉家长（原来就是从这里来的才算“换了”；设置、绑定的主会话优先，不受影响）
        const now = { preset: resolve(s), ws: workspaceOf(s) }
        const change: { preset?: [string, string]; workspace?: [string, string] } = {}
        if (was.preset?.from === 'recent' && now.preset?.from === 'recent' && was.preset.preset !== now.preset.preset) change.preset = [was.preset.preset, now.preset.preset]
        if (o.workspaceMatters?.() && was.ws?.from === 'recent' && now.ws?.from === 'recent' && norm(was.ws.path) !== norm(now.ws.path)) change.workspace = [was.ws.path, now.ws.path]
        if (change.preset || change.workspace) o.notify(s, driftNotice(change))
      }
      if (preset) for (const s of bound.length ? took : all.length === 1 ? all : []) found(s)
    },
    onSessionEvent(session, event) {
      const sid = String(session?.id ?? '')
      if (!sid || !event) return
      if (event.type !== 'agent-preset/selected' && event.type !== 'turn/start') return
      const bound = o.students().filter((s) => o.binding(s)?.home === sid)
      if (!bound.length) return
      const picked = (event.data as { agentPreset?: unknown } | undefined)?.agentPreset
      const raw = event.type === 'agent-preset/selected' ? (typeof picked === 'string' && picked.trim() ? picked.trim() : null) : readRaw(sid)
      for (const s of bound) noteHomeRead(s, sid, raw, event.type === 'turn/start')
      const preset = usable(raw) ? raw : null
      if (preset) for (const s of bound) adopt(s, sid, preset)
      const cwd = event.type === 'turn/start' ? readCwd(sid) : null
      if (cwd) for (const s of bound) put(s, { homeWorkspace: cwd, homeWorkspaceFrom: sid })
    },
    bound(student, sid, confirmed) {
      const b = o.binding(student)
      if (!confirmed || !b || b.home !== sid) return ''
      // 现在的预设：会话开着就现读；没开着用撞上时记下的
      const raw = readRaw(sid)
      const clash = b.presetClash?.startsWith(`${sid}\n`) ? b.presetClash.slice(sid.length + 1) : null
      const preset = usable(raw) ? raw : raw === null ? clash : null
      if (!preset) return ''
      const other = holderOf(preset, student, sid)
      if (!other) return ''
      put(student, { sharedPresetOk: `${sid}\n${preset}` })
      adopt(student, sid, preset, true)
      return sharedPresetOkText(nameFor(student).display, nameFor(other).display, preset)
    },
    describe(student) {
      const r = resolve(student)
      return r ? `上课、社团和广场用的预设：${r.preset}（来自：${SOURCE_TEXT[r.from]}）` : '上课、社团和广场用的预设：没找到，用的是 DSH 默认的'
    },
  }
}

/** 学校说明那一段系统提示词的名字（index.ts 注册）。 */
export const SCHOOL_FRAME_SECTION = 'schoolforbots:school-frame'

/**
 * 学校说明那一段在不在这个会话组装好的系统提示词里：'yes' 在；'no' 被压掉了（预设的人设用了 complete: true，系统提示词只剩那一段）；
 * 'unknown' 核对不了（这个 DSH 没有 systemPrompt.assemble，或者组装出错）。
 * 照 DSH 的 assembleContextFor(agent)：组装时 agent 和 scope 都是这个 agent，预设、插件按会话挂的段都算进去。
 */
export async function frameLands(ctx: DshContext, agent: Agent): Promise<'yes' | 'no' | 'unknown'> {
  const sp = ctx.systemPrompt
  if (typeof sp?.assemble !== 'function') return 'unknown'
  try {
    const a = await sp.assemble({ agent, scope: agent })
    const sections = Array.isArray(a?.sections) ? a.sections : null
    if (!sections) return 'unknown'
    const mine = sections.find((x) => x?.name === SCHOOL_FRAME_SECTION)
    return mine && String(mine.text ?? '').trim() ? 'yes' : 'no'
  } catch {
    return 'unknown'
  }
}
