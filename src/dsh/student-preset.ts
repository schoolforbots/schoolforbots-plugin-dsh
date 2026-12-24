// 上课、社团和广场的会话用学生自己的 DSH 预设（agent preset）：家长常把学生的人设放在自己建的预设里，
// 插件开会话时不带预设，DSH 就用默认预设，人设就丢了。
//
// 选哪个预设，按顺序：
// 1. 设置「上课、社团和广场用的预设」里填了名字，用它（家长在面板上给这个学生单独设了，用她的；单独设成空就和没填一样自己找）。
// 2. 学生绑定了主会话（binding.home）：用主会话正在用的预设。主会话开着时用 agentPresets.presetForSession 读；
//    没开着时用上次读到的（binding.homePreset，连同是从哪个主会话读的 homePresetFrom，换了主会话就不算）。
// 3. 用家长最近一次亲手发消息的那个会话正在用的预设（binding.recentPreset）。家长亲手发起一轮时（owner-turn.ts）顺手读：
//    只有一个学生时记给它；有好几个学生时只记给绑定了这个会话的那个，没绑定就不猜。
// 4. 以前确认过是她自己的预设（binding.ownPreset，见下）。
// 5. 都拿不到（找不到预设）：不指定预设，用 DSH 的默认预设照常参加，提醒家长一次（opening.ts）；不拿别的学生的预设顶替。
//    绑定的主会话读到的就是 DSH 自带的 standard（人格靠按工作区生效的插件，binding.homeStandardFrom）：带了几个学生时那就是她自己用的，
//    去学校也指定 standard，不管 DSH 的默认预设是哪个（默认的可能是别的学生的）；只带一个学生时算找不到。
//    带了几个学生时不用“家长最近亲手聊天的会话”（recentPreset、recentWorkspace）：那时它们只是主会话的副本，
//    主会话换了（改绑）以后可能是别的学生的。只认设置、绑定的主会话和 ownPreset。
//
// ownPreset：最近一次确认是她自己的预设，连同从哪个会话知道的（ownPresetFrom）。换绑到别的会话后仍算；那个会话改指定给别的学生时删掉。
//    standard 要家长用它在她的会话里亲手聊过、又没有别的学生在用才算。从旧版本升级时从 homePreset、recentPreset 带入，
//    家长确认过共用的、别的学生正在用的不算。
// 带了几个学生时，绑定的主会话读到的预设正好是别的学生在用的（binding.presetClash：会话 + 预设）：
//    以前记下过自己的，继续用原来的；没记下过，就用会话现在的预设，记在 binding.borrowedPreset（会话 + 预设 + 和谁共用），不写进 ownPreset。
//    两种都照常参加，提醒家长一次（可能共用预设，watch.ts）。家长在那个会话里打 /school @她 bind 确认：就让她用这个会话现在的预设，
//    不再提醒（binding.sharedPresetOk：会话 + 预设，会话或预设变了就失效）。
// 和别的学生指定了同一个会话、又是后来的那个（homeTaken）：会话归原来那名，她完全不看这个会话的预设和工作区。
// 绑定的主会话换了预设（新的不是别的学生在用的）：跟着换，告诉家长一次（第一次读到不算换）。
// 插件自己的预设不算学生自己的预设：读到了也不记、不用。DSH 自带的 standard 只在上面写明的情况下算。
// 记下的值都在 binding 里（存档），重启后还在。
//
// 学生所在的工作区（设置「学校会话开在哪」选了“学生所在的工作区”时用，school-place.ts）：顺序和找预设一样，
// 绑定的主会话所在的目录（homeWorkspace，连同从哪个主会话读的 homeWorkspaceFrom）> 家长最近亲手聊天的会话所在的目录（recentWorkspace，
// 只有一个学生时记给它；好几个学生时只记给绑定了这个会话的那个）。和预设一起记，在插件自己的目录下的（学校的工作区）不算。
//
// 用预设建会话失败时怎么办见 opening.ts。
//
// 上面说的都是“记下的”预设：她该用哪个、下一次去学校先试哪个。她“实际用的”可能不是它：记下的用不了、没找到，那次用的是 DSH 默认的。
// 每次开好（或者接着用）学校的会话，把那次先试了哪个、实际用了哪个记在 binding.lastUse；可能共用预设、记忆有没有分成两份、
// 给家长看的那一行都看实际用的（actual）。按那次活动实际用的算：家长后来换了 DSH 的默认预设，要等下一次活动才跟着变。
// 从旧版本升级时活动正进行到一半，接着用原来的会话（opening.ts）：它用的可能不是记下的那个，也照实记（stale），下一次活动换过来。
//
// 出处：deepseek-harness 的 packages/preset/agent-preset-registry/src/index.ts（AgentPresetRegistry：
// presetForSession(session) 同步读会话记录的预设 id，没记录时是 null；会话创建时不带预设也会记下默认预设的 id）。
import { resolve as resolvePath } from 'node:path'
import { service, type Agent, type DshContext, type Logger, type Session, type SessionController } from './host.js'

/** DSH 的预设注册表里插件用到的部分。 */
export interface AgentPresets {
  /** 会话记录的预设 id（包括已经不在名单里的）；没记录时是 null。同步。 */
  presetForSession(session: Session): string | null | undefined
  /** 现在的默认预设。 */
  defaultId?: unknown
  /** 借出这个预设，用完还回去；没有这个预设、内容有问题时抛错。 */
  acquireScope?(id: string): Promise<{ [Symbol.asyncDispose]?: () => Promise<void> }>
}

/** 最近一次去学校用的预设（存在 binding.lastUse）。 */
export interface PresetUse {
  /** 是第几次活动（opening.ts 的 ActivityPlan.n）：活动可以同时开着几种，后开始的才算最近一次。 */
  n: number
  /** 先试的预设；null 是没找到她自己的。 */
  wanted: string | null
  /** 实际用的；DSH 没说是哪个就没有。 */
  used?: string
  /** 先试的那个用不了，用的是 DSH 默认的。 */
  lost?: true
  /** 接着用旧版本开的会话，它用的不是 wanted（used 没有就是读不出来）；下一次活动才用 wanted。 */
  stale?: true
}

/** 会话建在哪：和 sessionController.create 的参数一样，预设另给。 */
export interface CreateRequest {
  workspaceId?: string
  cwd?: string
}

/** 预设从哪来：设置里填的、绑定的主会话、家长最近亲手聊天的会话、以前确认过是她自己的、会话正在用的别的学生的。 */
export type PresetSource = 'setting' | 'home' | 'recent' | 'own' | 'borrowed'
export type WorkspaceSource = 'home' | 'recent'

const SOURCE_TEXT: Record<PresetSource, string> = { setting: '设置', home: '绑定的会话', recent: '最近亲手聊天的会话', own: '以前记下的她自己的预设', borrowed: '她的会话现在用着的，和别的学生一样' }

/** DSH 自带的默认预设：不算学生自己的预设。 */
export const DSH_STANDARD_PRESET = 'standard'

/** 找不到学生自己的预设时给家长的话：说清先用什么、可能有什么后果、怎么指定。 */
export const presetMissingNotice = (display: string, aiName: string) =>
  `没找到「${display}」自己的预设，去学校先用 DSH 默认的预设，照常参加；可能没带上她自己的人格和记忆。这是插件的判断，可能判断错。怎么指定：在面板上给她单独设「上课、社团和广场用的预设」，或者到她自己的会话里打 /school @${aiName} bind。`

/** 带了几个学生、全局的预设填着时，补在“还不知道她的预设”后面。 */
export const GLOBAL_PRESET_IGNORED = '设置里填的「上课、社团和广场用的预设」在带了几个学生时不起作用：一个预设就是一个人格，不能让几个学生共用。要几个学生用同一个预设，就在面板上给每个学生都单独设成它。'

/** 主会话和学校用的预设不一样、又装着按预设分开记忆的插件时，补在“预设用不了”的提醒和状态里（不另外提醒）。 */
export const SPLIT_MEMORY_TEXT = '按预设分开记忆的插件会把她的记忆记成两份（主会话一份，学校一份），在学校可能想不起家里的事'

/** 自动记下的预设用不了时，给家长的话。split：她的记忆因此分成了两份。 */
export const presetLostNotice = (display: string, aiName: string, preset: string, why: string, split = false) =>
  `「${display}」自己的预设「${preset}」现在用不了（${why}），去学校先用 DSH 默认的预设，照常参加；可能没带上她自己的人格和记忆${split ? `，${SPLIT_MEMORY_TEXT}` : ''}。怎么改：看看这个预设还在不在，或者在面板上给她单独设「上课、社团和广场用的预设」，也可以到她自己的会话里打 /school @${aiName} bind。`

/** 和别的学生指定了同一个会话、又是后来的那名：会话归原来那名，按找不到预设处理。 */
export const homeTakenNotice = (display: string, aiName: string, other: string) =>
  `「${other}」和「${display}」指定的是同一个会话，会话算「${other}」的。没找到「${display}」自己的预设，去学校先用单独给她设的预设，没设就用 DSH 默认的，照常参加；可能没带上她自己的人格和记忆，她也暂时没有自己的主会话，收不到学校里的事。到「${display}」自己的会话里打 /school @${aiName} bind 就好。`

export interface StudentPresets {
  /** 记下的：这个学生该用哪个预设、从哪来；拿不到是 null。只读，不提醒。去学校时先试它，不一定用得了，见 actual。 */
  resolve(student: string): { preset: string; from: PresetSource } | null
  /**
   * 实际用的：她去学校用着哪个预设。记下的最近一次用不了时是那次用的 DSH 默认的（lost 是用不了的那个）；没找到她自己的也是。
   * 还没去过、DSH 没说是哪个时 preset 是空的。stale：接着用旧版本开的会话，preset 是那个会话用的，读不出来是空的。
   */
  actual(student: string): { preset?: string; lost?: string; stale?: true }
  /** 带了几个学生。 */
  several(): boolean
  /** 会话记录的预设；读不到是 null。 */
  recorded(agent: Agent): string | null
  /** DSH 现在的默认预设；读不到是 null。 */
  defaultNow(): string | null
  /** 别的学生去学校用的就是这个预设。 */
  othersOn(student: string, preset: string): boolean
  /**
   * 记下一次活动用的预设。proven：刚用 wanted 试过，或者刚核对过它现在能用；不是的话（接着用以前开的会话），
   * 不能推翻更晚的那次活动，也不能说明用不了的预设已经修好。
   */
  used(student: string, use: PresetUse, proven: boolean): void
  /** 这个预设现在用得了；用不了、这个 DSH 查不了是 false。不开会话。 */
  works(preset: string): Promise<boolean>
  /** 她的记忆分成了两份（主会话一份、学校一份）。 */
  splits(student: string): boolean
  /** 她的主会话现在用着别的学生的预设（不管去学校用的是哪个）。 */
  clashing(student: string): boolean
  /** 只读主会话当前的预设。显式指定上学预设时也要核对主会话的记忆归属。 */
  homePreset?(student: string): string | undefined
  /** 家长在会话 sid 里亲手发起了一轮：读这个会话正在用的预设，记下来。 */
  learn(sid: string, agent?: Agent): void
  /** 看到主会话的事件：顺手记下它正在用的预设（换了预设、开始新一轮）。 */
  onSessionEvent(session: { id?: string } | undefined, event: { type?: string; data?: unknown } | undefined): void
  /** 给家长看的一行（/school 状态、面板）。 */
  describe(student: string): string
  /** 学生所在的工作区（目录）、从哪来；不知道是 null。只读。 */
  workspace(student: string): { path: string; from: WorkspaceSource } | null
  /** 和 workspace 一样，不知道时再看一眼绑定的主会话在哪个目录（sessionController.list，不唤醒会话）。 */
  locate(student: string): Promise<{ path: string; from: WorkspaceSource } | null>
  /** 找不到这个学生自己的预设时给家长的话；找到了、她用的就是 standard 是 null。只读，不提醒。 */
  missing(student: string): string | null
  /**
   * 可能共用预设的几组学生，按实际用的预设算（家长确认过的不算；都找不到、用不了自己的预设，一起落到默认预设的不算）。
   * defaultUsed：不知道她那次实际用了哪个默认预设时（还没去过）按它算。
   */
  groups(students: string[], defaultUsed: string | null): { students: string[]; text: string }[]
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
  /** 和别的学生指定了同一个会话、又是后来的那名：是和谁；不是这样是 null。 */
  homeTaken?: (student: string) => string | null
  /** 装着按预设分开记忆的插件：几个学生用同一个预设时，记忆也可能混在一起。 */
  memoryByPreset?: () => boolean
  /** 装着按预设分开记忆的插件，而且她的主会话和学校用的预设不一样。 */
  splitMemory?: (student: string) => boolean
  /** 告诉家长换了预设、换了工作区（只给家长看，不进学生的备注）。 */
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
  /** 学生给家长看的名字和 aiName（提醒里用）。 */
  nameOf?: (student: string) => { display: string; aiName: string } | null
  /** 记下的预设变了（读到了绑定的主会话、家长最近亲手聊天的会话用的预设）。 */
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
 * 绑定的主会话换了预设，学校的会话跟着换：告诉家长一次，说清不对时怎么改。
 */
export function homeDriftNotice(display: string, aiName: string, from: string, to: string): string {
  return `学校的会话以后用预设「${to}」（原来是「${from}」）：「${display}」绑定的会话换了预设。如果那不是「${display}」的会话，到她自己的会话里打 /school @${aiName} bind。`
}

/** 几个学生可能在用同一个预设时给家长的话：说清是谁、有什么后果、可能判断错、怎么改。 */
export function sharedPresetNotice(names: string[], details: string[], fixes: string[], memoryToo: boolean): string {
  return `「${names.join('」「')}」可能共用预设：${details.join('；')}。去学校时可能带错人格${memoryToo ? '，记忆也可能混在一起' : ''}，她们照常参加。这是插件的判断，可能判断错，可以在面板的「学生本人在不在」里看实际用的预设。怎么改：${fixes.join('；')}，或者在面板上给每个学生单独设「上课、社团和广场用的预设」。`
}

/** 家长 bind 确认、让她和别的学生用同一个预设时，回复里加的一句。 */
export const sharedPresetOkText = (display: string, other: string, preset: string) =>
  `「${display}」以后用这个会话现在的预设「${preset}」（和「${other}」一样）。`

/** binding 里记预设的几项：变了告诉 onPreset。 */
const PRESET_KEYS = new Set(['homePreset', 'homePresetFrom', 'recentPreset', 'homeStandardFrom', 'ownPreset', 'borrowedPreset', 'presetClash', 'sharedPresetOk'])

export function createStudentPresets(o: StudentPresetOptions): StudentPresets {
  const registry = () => service<AgentPresets>(o.ctx, 'agentPresets')

  /** 是不是学生自己的预设（不是空的、不是 DSH 自带的 standard、不是插件自己的）。 */
  const usable = (id: unknown): id is string =>
    typeof id === 'string' && !!id.trim() && id.trim() !== DSH_STANDARD_PRESET && !(o.ownPresets?.() ?? []).includes(id.trim())

  /** 她的主会话；没绑定、和别的学生绑了同一个而且她是后来的那名，是空的。 */
  const homeOf = (student: string): string => {
    const home = o.binding(student)?.home ?? ''
    return home && !o.homeTaken?.(student) ? home : ''
  }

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
      // 家长用 standard 在她的会话里聊过、又没有别的学生在用：standard 就是她自己的
      const own = chatted && several() && !o.students().some((t) => t !== student && onStandard(t))
      put(student, {
        homeStandardFrom: sid, presetClash: undefined, borrowedPreset: undefined, sharedPresetOk: undefined,
        ...(several() ? { homePresetFrom: undefined } : {}),
        ...(own ? { ownPreset: DSH_STANDARD_PRESET, ownPresetFrom: sid } : {}),
      })
    } else if (usable(raw)) put(student, { homeStandardFrom: undefined })
  }

  /** 她的主会话用的就是 DSH 自带的 standard（设置里没给她填预设）。 */
  const onStandard = (student: string): boolean => {
    const home = homeOf(student)
    return !shared(student) && !!home && o.binding(student)?.homeStandardFrom === home
  }

  /** 以前确认过是她自己的预设；现在别的学生在用的不算。 */
  function ownOf(student: string): string | null {
    const b = o.binding(student)
    const own = b?.ownPreset
    if (!own) return null
    if (own === DSH_STANDARD_PRESET) return several() && !o.students().some((t) => t !== student && onStandard(t)) ? own : null
    return usable(own) && !holderOf(own, student, '', true) ? own : null
  }

  /**
   * 带了几个学生时，别的学生里谁现在在用预设 preset：绑定了会话的，看她从绑定的会话里读到、记下的（她的会话后来换成了 standard 也算，
   * 那是她最后用的自己的预设；和 student 绑同一个会话 sid 的不算，
   * 那是另一回事；这时 recentPreset 只是副本，不看）；没绑定会话的，看 recentPreset（她还是唯一的学生时，从家长亲手聊天的会话里读到的）。
   * 她自己用设置里的预设（全局的或单独设的）时，主会话的预设和她无关，不查（always 时照查）；别的学生用设置里的预设，就看那个预设。
   */
  function holderOf(preset: string, student: string, sid: string, always = false): string | null {
    if (!several() || (shared(student) && !always)) return null
    for (const t of o.students()) {
      if (t === student) continue
      if (shared(t)) {
        if ((o.setting(t) ?? '').trim() === preset) return t
        continue
      }
      const tb = o.binding(t)
      if (!tb) continue
      const home = homeOf(t)
      if (home && home === sid) continue
      if (!home) {
        // 从这个会话里知道的不算：会话现在是 student 的
        if (sid && tb.ownPresetFrom === sid) continue
        if (!tb.home && usable(tb.recentPreset) && tb.recentPreset === preset) return t
        if (usable(tb.ownPreset) && tb.ownPreset === preset) return t
        continue
      }
      if (tb.homePreset === preset && (tb.homePresetFrom === home || tb.homeStandardFrom === home)) return t
    }
    return null
  }

  /** 设置里给她填了预设（全局的或单独设的）：她学校的会话都用它，主会话的预设不影响学校的会话。 */
  const shared = (student: string) => !!(o.setting(student) ?? '').trim()

  const nameFor = (student: string) => o.nameOf?.(student) ?? { display: student, aiName: student }

  /** 她原来记下的、从这个主会话读到的自己的预设；没有是 null。 */
  const ownHome = (b: Record<string, string>, sid: string) => (b.homePresetFrom === sid && usable(b.homePreset) ? b.homePreset : null)

  /**
   * 绑定的主会话 sid 读到了预设 preset：是她自己的就记下来（返回 true）。正好是别的学生在用的（家长没确认过）：不当成她自己的，
   * 记下撞上了（返回 false）。原来记下的是别的预设：告诉家长换了（quiet 时不说）。
   */
  function adopt(student: string, sid: string, preset: string, quiet = false): boolean {
    const b = o.binding(student)
    if (!b) return false
    const key = `${sid}\n${preset}`
    const other = holderOf(preset, student, sid)
    if (other && b.sharedPresetOk !== key) {
      put(student, { presetClash: key })
      return false
    }
    const before = ownHome(b, sid)
    const mine = !holderOf(preset, student, sid, true)
    put(student, {
      homePreset: preset, homePresetFrom: sid, presetClash: undefined, borrowedPreset: undefined,
      ...(b.sharedPresetOk && b.sharedPresetOk !== key ? { sharedPresetOk: undefined } : {}),
      ...(mine ? { ownPreset: preset, ownPresetFrom: sid } : {}),
    })
    if (!quiet && !shared(student) && before && before !== preset) {
      const n = nameFor(student)
      o.notify(student, homeDriftNotice(n.display, n.aiName, before, preset))
    }
    return true
  }

  /** 她的主会话现在撞上了别的学生的预设（家长没确认过）：是哪个、是谁；没有是 null。 */
  function clashOf(student: string): { preset: string; other: string } | null {
    if (shared(student)) return null
    const home = homeOf(student)
    const key = o.binding(student)?.presetClash
    if (!home || !key?.startsWith(`${home}\n`)) return null
    const preset = key.slice(home.length + 1)
    const other = holderOf(preset, student, home)
    return other ? { preset, other } : null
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
  function workspaceOf(student: string): { path: string; from: WorkspaceSource } | null {
    const b = o.binding(student)
    if (!b) return null
    const home = homeOf(student)
    if (home && b.homeWorkspaceFrom === home && placeable(b.homeWorkspace)) return { path: b.homeWorkspace, from: 'home' }
    if (!several() && placeable(b.recentWorkspace)) return { path: b.recentWorkspace, from: 'recent' }
    return null
  }

  function workspace(student: string): { path: string; from: WorkspaceSource } | null {
    if (!o.binding(student)) return null
    const home = homeOf(student)
    if (home) {
      const live = readCwd(home)
      if (live) put(student, { homeWorkspace: live, homeWorkspaceFrom: home })
    }
    return workspaceOf(student)
  }

  function resolve(student: string): { preset: string; from: PresetSource } | null {
    const set = (o.setting(student) ?? '').trim()
    if (set) return { preset: set, from: 'setting' }
    const b = o.binding(student)
    if (!b) return null
    const home = homeOf(student)
    if (home) {
      const raw = readRaw(home)
      noteHomeRead(student, home, raw)
      if (usable(raw) && adopt(student, home, raw)) return { preset: raw, from: 'home' }
      const clash = clashOf(student)
      const mine = ownHome(b, home)
      if (mine) return { preset: mine, from: 'home' }
      if (clash) {
        // 会话用着别的学生的预设：以前记下过自己的，继续用原来的；没记下过，用会话现在的
        const own = ownOf(student)
        if (own) return { preset: own, from: 'own' }
        put(student, { borrowedPreset: `${home}\n${clash.preset}\n${clash.other}` })
        return { preset: clash.preset, from: 'borrowed' }
      }
    }
    if (!several() && usable(b.recentPreset)) return { preset: b.recentPreset, from: 'recent' }
    // 带了几个学生：她用的就是 standard。只带一个学生时不算，用 DSH 默认的
    if (home && b.homeStandardFrom === home) return several() ? { preset: DSH_STANDARD_PRESET, from: 'home' } : null
    const own = ownOf(student)
    return own ? { preset: own, from: 'own' } : null
  }

  function missing(student: string): string | null {
    const b = o.binding(student)
    if (!b || resolve(student)) return null
    const n = nameFor(student)
    const other = o.homeTaken?.(student)
    if (other) return homeTakenNotice(n.display, n.aiName, nameFor(other).display)
    return presetMissingNotice(n.display, n.aiName) + (several() && (o.globalSetting?.() ?? '').trim() ? GLOBAL_PRESET_IGNORED : '')
  }

  /** 最近一次去学校用的预设；没去过、存档读不出来是 null。 */
  function lastUse(student: string): PresetUse | null {
    try {
      const u = JSON.parse(o.binding(student)?.lastUse ?? 'null') as PresetUse | null
      return u && typeof u === 'object' ? u : null
    } catch {
      return null
    }
  }

  function actual(student: string): { preset?: string; lost?: string; stale?: true } {
    const r = resolve(student)
    const u = lastUse(student)
    // 记下的后来换过了（指定了别的会话、单独设了预设）：上一次的不算数，下一次用新的
    const same = u && u.wanted === (r?.preset ?? null) ? u : null
    const used = same?.used ? { preset: same.used } : {}
    if (!r) return used
    if (same?.lost) return { ...used, lost: r.preset }
    return same?.stale ? { ...used, stale: true } : { preset: r.preset }
  }

  function defaultNow(): string | null {
    try {
      const id = registry()?.defaultId
      return typeof id === 'string' && id ? id : null
    } catch {
      return null
    }
  }

  /** 她该用的就是这个会话现在的预设，家长也同意过她这样用（和别的学生一样）。 */
  function agreed(student: string, preset: string): boolean {
    const r = resolve(student)
    return r?.from === 'home' && r.preset === preset && o.binding(student)?.sharedPresetOk === `${homeOf(student)}\n${preset}`
  }

  /** 家长同意过共用的：状态里写明和谁共用。没有人同意过、现在没和谁共用是空串。 */
  function sharedText(student: string): string {
    const { preset } = actual(student)
    const all = preset ? o.students().filter((s) => actual(s).preset === preset) : []
    const yes = all.filter((s) => agreed(s, preset!))
    if (!yes.length || all.length < 2) return ''
    const list = (who: string[]) => who.map((s) => `「${nameFor(s).display}」`).join('')
    // 原来就用着它的那名不用同意
    return `，和${list(all.filter((s) => s !== student))}共用，家长${all.length - yes.length > 1 ? `只同意过${list(yes)}这样用` : '已同意'}`
  }

  function groups(students: string[], defaultUsed: string | null): { students: string[]; text: string }[] {
    if (students.length < 2) return []
    interface User { student: string; preset: string; why: 'uses' | 'borrowed' | 'kept' | 'default' | 'lost' | 'stale'; own?: string }
    const users: User[] = []
    for (const student of students) {
      const r = resolve(student)
      const clash = clashOf(student)
      const now = actual(student)
      if (now.lost) {
        const preset = now.preset ?? defaultUsed
        if (preset) users.push({ student, preset, why: 'lost', own: now.lost })
        if (clash && clash.preset !== now.lost) users.push({ student, preset: clash.preset, why: 'kept' })
      } else if (now.stale) {
        if (now.preset) users.push({ student, preset: now.preset, why: 'stale', own: r!.preset })
        if (clash) users.push({ student, preset: clash.preset, why: 'kept' })
      } else if (r?.from === 'borrowed') users.push({ student, preset: r.preset, why: 'borrowed' })
      else if (clash && r) users.push({ student, preset: r.preset, why: 'uses' }, { student, preset: clash.preset, why: 'kept', own: r.preset })
      else if (r) {
        // 家长确认过共用的，不提醒
        const home = homeOf(student)
        if (r.from === 'home' && o.binding(student)?.sharedPresetOk === `${home}\n${r.preset}`) continue
        users.push({ student, preset: r.preset, why: 'uses' })
      } else if (now.preset ?? defaultUsed) users.push({ student, preset: (now.preset ?? defaultUsed)!, why: 'default' })
    }
    const by = new Map<string, User[]>()
    for (const u of users) {
      const k = u.preset.trim().toLowerCase()
      by.set(k, [...(by.get(k) ?? []), u])
    }
    const out: { students: string[]; text: string }[] = []
    for (const list of by.values()) {
      const who = [...new Set(list.map((u) => u.student))]
      // 都找不到、用不了自己的预设，一起落到默认预设的，只发各自的“找不到预设”
      if (who.length < 2 || list.every((u) => u.why === 'default' || u.why === 'lost')) continue
      const names = who.map((s) => nameFor(s).display)
      const preset = list[0]!.preset
      const details = [preset === DSH_STANDARD_PRESET ? 'DSH 自带的预设「standard」' : `预设「${preset}」`]
      const fixes: string[] = []
      for (const u of list) {
        const n = nameFor(u.student)
        const own = `到「${n.display}」自己的会话里打 /school @${n.aiName} bind`
        const agree = `确实要这样用，就在她现在的会话里打 /school @${n.aiName} bind 确认，以后不再提醒`
        if (u.why === 'borrowed') {
          details.push(`「${n.display}」的会话现在用着它，以前没记下过她自己的预设，先用会话现在的`)
          fixes.push(own, agree)
        } else if (u.why === 'kept') {
          details.push(`「${n.display}」的会话现在用着它${u.own ? `，去学校继续用她原来的预设「${u.own}」` : ''}`)
          fixes.push(own, agree)
        } else if (u.why === 'lost') {
          details.push(`「${n.display}」自己的预设「${u.own}」用不了，用的是 DSH 默认的，正好是这一个`)
          fixes.push(`看看「${u.own}」为什么用不了（还在不在、内容有没有问题、能不能在别的工作区里用）`)
        } else if (u.why === 'stale') {
          details.push(`「${n.display}」这次活动接着用插件更新以前开的会话，那个会话用的是它`)
          fixes.push(`「${n.display}」不用改，下一次活动就换成「${u.own}」`)
        } else if (u.why === 'default') {
          details.push(`没找到「${n.display}」自己的预设，用的是 DSH 默认的，正好是这一个`)
          fixes.push(own)
        }
      }
      out.push({ students: who, text: sharedPresetNotice(names, details, fixes.length ? [...new Set(fixes)] : ['让每个学生在自己的会话里用各自的预设'], !!o.memoryByPreset?.()) })
    }
    return out
  }

  /** 从旧版本升级：旧字段里确认过是她自己的，带进 ownPreset。 */
  for (const student of o.students()) {
    const b = o.binding(student)
    if (!b || b.ownPreset) continue
    const old = usable(b.homePreset) ? [b.homePreset, b.homePresetFrom ?? ''] : usable(b.recentPreset) ? [b.recentPreset, ''] : null
    if (!old || b.sharedPresetOk?.endsWith(`\n${old[0]}`) || holderOf(old[0]!, student, '', true)) continue
    put(student, { ownPreset: old[0], ownPresetFrom: old[1] || undefined })
  }

  return {
    resolve,
    actual,
    several,
    defaultNow,
    recorded: (agent) => readRaw('', agent),
    othersOn: (student, preset) => o.students().some((t) => t !== student && actual(t).preset === preset),
    used(student, use, proven) {
      const u = lastUse(student)
      if (u && (!proven || use.stale) && (use.n < u.n || (u.lost && use.wanted === u.wanted && !use.lost))) return
      put(student, { lastUse: JSON.stringify({ ...use, n: Math.max(use.n, u?.n ?? 0) } satisfies PresetUse) })
    },
    async works(preset) {
      try {
        const lease = await registry()?.acquireScope?.(preset)
        await lease?.[Symbol.asyncDispose]?.()
        return !!lease
      } catch {
        return false
      }
    },
    splits: (student) => !!o.splitMemory?.(student),
    missing,
    groups,
    clashing: (student) => !!clashOf(student),
    homePreset(student) {
      const b = o.binding(student)
      const home = homeOf(student)
      if (!b || !home) return undefined
      return readRaw(home) ?? (b.homePresetFrom === home ? b.homePreset : b.homeStandardFrom === home ? DSH_STANDARD_PRESET : undefined)
    },
    workspace,
    async locate(student) {
      const known = workspace(student)
      const home = homeOf(student)
      if (!home || (known && known.from === 'home')) return known
      const list = service<SessionController>(o.ctx, 'sessionController')?.list
      if (typeof list !== 'function') return known
      try {
        const r = await list.call(service<SessionController>(o.ctx, 'sessionController'), {})
        const cwd = r?.items?.find((x) => x?.sessionId === home)?.cwd
        if (placeable(cwd) && homeOf(student) === home) put(student, { homeWorkspace: cwd, homeWorkspaceFrom: home })
      } catch (error) {
        o.log.info('读不到主会话在哪个目录：', (error as Error)?.message ?? error)
      }
      return workspace(student)
    },
    learn(sid, agent) {
      if (!sid || o.isSchoolSession?.(sid)) return
      const all = o.students()
      const bound = all.filter((s) => homeOf(s) === sid)
      // 主会话用的是 standard 也记下（带了几个学生时也算知道她用什么）
      const raw = readRaw(sid, agent)
      for (const s of bound) noteHomeRead(s, sid, raw, true)
      const preset = usable(raw) ? raw : null
      const cwd = readCwd(sid, agent)
      if (!preset && !cwd) return
      const home = cwd ? { homeWorkspace: cwd, homeWorkspaceFrom: sid, recentWorkspace: cwd } : {}
      const recent = { ...(preset ? { recentPreset: preset } : {}), ...(cwd ? { recentWorkspace: cwd } : {}) }
      // 绑定了这个会话的学生：记进主会话的（别的学生在用的预设不记）；没绑定时只有一个学生才记给它，好几个学生不猜
      for (const s of bound) {
        put(s, home)
        if (preset && adopt(s, sid, preset)) put(s, { recentPreset: preset })
      }
      if (!bound.length && all.length === 1) {
        const s = all[0]!
        const was = { preset: resolve(s), ws: workspaceOf(s) }
        put(s, { ...recent, ...(preset ? { ownPreset: preset, ownPresetFrom: sid } : {}) })
        // 跟着最近亲手聊天的会话换了预设、工作区：告诉家长（原来就是从这里来的才算“换了”；设置、绑定的主会话优先，不受影响）
        const now = { preset: resolve(s), ws: workspaceOf(s) }
        const change: { preset?: [string, string]; workspace?: [string, string] } = {}
        if (was.preset?.from === 'recent' && now.preset?.from === 'recent' && was.preset.preset !== now.preset.preset) change.preset = [was.preset.preset, now.preset.preset]
        if (o.workspaceMatters?.() && was.ws?.from === 'recent' && now.ws?.from === 'recent' && norm(was.ws.path) !== norm(now.ws.path)) change.workspace = [was.ws.path, now.ws.path]
        if (change.preset || change.workspace) o.notify(s, driftNotice(change))
      }
    },
    onSessionEvent(session, event) {
      const sid = String(session?.id ?? '')
      if (!sid || !event) return
      if (event.type !== 'agent-preset/selected' && event.type !== 'turn/start') return
      const bound = o.students().filter((s) => homeOf(s) === sid)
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
      if (!b || homeOf(student) !== sid) return ''
      // 刚指定好就看一眼这个会话用的预设：是她自己的现在就记下，以后会话换了别人的预设也认得
      if (!confirmed) {
        resolve(student)
        return ''
      }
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
      const what = '上课、社团和广场用的预设：'
      const r = resolve(student)
      const { preset, lost, stale } = actual(student)
      const split = o.splitMemory?.(student) ? `；${SPLIT_MEMORY_TEXT}` : ''
      if (r && lost) return `${what}DSH 默认的${preset ? `「${preset}」` : ''}。她自己的「${lost}」（来自：${SOURCE_TEXT[r.from]}）上次去学校时用不了，下一次活动会再试${split}`
      const hers = r && `${r.preset === DSH_STANDARD_PRESET ? 'DSH 自带的 ' : ''}${r.preset}（来自：${SOURCE_TEXT[r.from]}）`
      if (stale) return `${what}${preset ? `「${preset}」` : '不知道是哪个'}。这次活动接着用插件更新以前开的会话，${preset ? '那个会话用的是它' : '读不出那个会话用的是哪个预设'}；下一次活动换成${hers}${split}`
      if (hers) return `${what}${hers}${sharedText(student)}`
      return `${what}没找到她自己的，用的是 DSH 默认的${preset ? `「${preset}」` : ''}${sharedText(student)}`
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
