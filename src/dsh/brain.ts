// DSH 那一半的"学生想说什么"：给每节课开一个"上课会话"，把课堂上的一步当一条消息交给她，等这一轮说完拿回她的话。
// 会话开在哪由设置「学校会话开在哪」定（school-place.ts）：学校自己的工作区（默认，每个学生最多留 KEEP_LESSONS 个上课会话），
// 或者学生所在的工作区（只留一个上课会话，一直接着用：记录上标 stay，重启后也接着用）。标题是「上课·MM-DD·名字」。
// 「允许其他插件为上课会话注入提示词和预设」开着时（默认）：用学生自己的预设（带着她本人的人格和记忆，student-preset.ts），
// 不过滤别的插件附的消息，学校的说明和上学人设排在系统提示词的最后，只是补充。关着时（家长有意隔开）：用随插件安装的 schoolforbots 预设
// （只有上学人设，没有工具），别的插件附的消息去掉。
//
// 几条约束：
// - 课堂绝不进机器人的主人的聊天会话：会话是插件自己建的（在学生所在的工作区时也是单独的会话）。
// - 进教室之前先把会话打开，确认打得开；她说第一句话之前这个会话一直归档着，免得被 DSH 的页面接手（blank-session.ts）。每一步发之前都检查会话是不是插件建的、机器人的主人有没有在里面说过话。
// - 上课会话里藏掉所有全局工具，只留机器人的主人在设置里放开的几个（class-tools.ts）：同学的话再怎么写，这个会话也只能用这几个工具。
//   藏不住就不用这个会话；放开的名单变了，换新会话。要机器人的主人批准的调用课上直接拒绝（没人点"允许"），一步最多调 MAX_TOOL_CALLS 次。
// - 关着注入开关时，别的插件在 agent/pre-step 往上课会话里附的消息（比如记忆插件附的记忆）去掉，只留我们自己的和 runtime-context。
// - 开过的上课会话记进存档：这节课中途换掉的马上归档；每个学生只留最近 KEEP_LESSONS 节课的，更早的归档（开新一节课时、插件启动时）；
//   机器人的主人打过字的会话一直不动。归档的会话不在 DSH 侧边栏里显示，能取消归档找回来。
// - 上课用的模型先查能不能用，不能用就用 DSH 的默认模型；这一轮模型出错，时间还够就在原来的会话里换默认模型再问一次（只送这一步的问题），
//   换不了才开新会话。一步出错、超时都留在同一个会话里：送过的课文还在，下一步接着用。
// - 送一条消息、等这一轮结束，见 turns.ts。
import { clock } from '../core/clock.js'
import { join, resolve as resolvePath } from 'node:path'
import type { ThinkRequest } from '../core/classroom.js'
import type { Attached } from '../core/notes.js'
import { fence } from '../core/prompts.js'
import type { StepResult } from '../core/turn.js'
import { createBlankSessions } from './blank-session.js'
import { isArchived, isOwnerTyped, isSchoolRpc, service, type Agent, type DshContext, type Logger, type PreStepDecision, type PreStepPayload, type SessionController, type SessionEvent, type WorkspaceRegistry } from './host.js'
import { createSchoolPlaces, KEEP_PER_KIND, sessionTitle, type SchoolPlaces } from './school-place.js'
import { createModels, modelLabel, type Choice, type Models } from './models.js'
import { createTurns, type TurnResult } from './turns.js'
import { gateToolCall, openAllTools } from './open-tools.js'
import { createOpener, PluginStopped, type ActivityPlan, type Excuse, type Opener } from './opening.js'
import type { ClassSessionRecord } from './store.js'
import type { StudentPresets } from './student-preset.js'
import type { UsageLog } from './usage-log.js'

export const SOURCE_KIND = 'schoolforbots'
/** 上课会话里留下的消息来源：我们自己发的，和 DSH 的运行环境快照。 */
const KEEP_KINDS = new Set([SOURCE_KIND, 'runtime-context'])
/** 同一个学生连续这么多步出错，就告诉机器人的主人。 */
const TROUBLE_AFTER = 3
/** 学校自己的工作区里，每个学生最多留几个上课会话不归档。 */
export const KEEP_LESSONS = KEEP_PER_KIND
/** 一步里最多调几次工具。 */
const MAX_TOOL_CALLS = 3
/** 模型出错以后，至少还剩这么久才换默认模型再问一次。 */
const RETRY_MIN_MS = 3_000

export interface BrainOptions {
  ctx: DshContext
  log: Logger
  /** 不给 places 时，学校自己的工作区放在这里。 */
  roomDir: string
  /** 会话开在哪（设置「学校会话开在哪」）。不给就总是开在 roomDir 的学校工作区。 */
  places?: SchoolPlaces
  /** 学生的名字（会话标题用）。 */
  name?: (student: string) => string
  /** 设置「让只认家长消息的记忆插件也在学校里工作」：送进上课会话的消息用 user 来源（deliver.ts）。 */
  asUser?: () => boolean
  preset: string
  /** "provider/model"：上课单独用的模型；空就用 DSH 的默认模型。 */
  /** 这个学生上课用的模型（她单独设了用她的，没设用全局的）。 */
  classModel: (student: string) => string
  /** 课上 AI 连续说不出话（模型出错之类）：告诉机器人的主人。 */
  onTrouble?: (student: string, text: string) => void
  /** 查模型、换默认模型（和社团共用）。不给就自己建一个（不告诉机器人的主人）。 */
  picker?: Models
  /** 给这个学生开上课会话时放开哪些工具（名字）；不给就一个都不放开。 */
  tools?: (student: string) => string[]
  /** 开过的上课会话记在哪（存档）；不给就只记在内存里。 */
  ledger?: { load(): ClassSessionRecord[]; save(records: ClassSessionRecord[]): void }
  /** 记下每一步的用量和缓存命中。 */
  usage?: UsageLog
  /**
   * 允许别的插件往上课会话里注入（设置，默认开）：开着时新开的上课会话不用插件的预设，用 DSH 的默认预设（主人的人格、记忆等插件照常生效），
   * 也不再去掉别的插件在 pre-step 塞的消息；学校的说明（frame）改放在会话第一条消息里。开关只影响之后新开的会话。
   */
  open?: () => boolean
  /** 开着 open 时这个学生的学校说明（带她的上学人设）：系统提示词最后那一段，放不进去时放在第一条消息里。 */
  frame?: (student: string) => string
  /**
   * 开着 open 时再打开这一级（设置，默认关）：新开的上课会话不再只放开名单里的工具，DSH 和别的插件的工具都能用，
   * 只藏掉 ownTools（机器人校园自己的工具）。要批准的照样拒绝，一步最多调几次照旧。
   */
  openTools?: () => boolean
  ownTools?: () => string[]
  /** 学校说明已经由插件注册的系统提示词段给了（openFrame）：不再放进第一条消息。 */
  frameInSystem?: () => boolean
  /** 开着 open 时用学生自己的预设（设置里填的，或者主会话正在用的）；拿不到就不指定。 */
  presets?: StudentPresets
  /** 开会话：用哪个预设、开在哪、打不开怎么办（opening.ts，三种学校会话共用）。不给就按 places、presets 自己建一个。 */
  opener?: Opener
  /**
   * 学校说明放在系统提示词那一段时（frameInSystem），会话开好以后核对一下这一段真的在（预设把人设设成完整的系统提示词时会被压掉）。
   * 返回 false（被压掉了、核对不了）：这个会话改把说明放进第一条消息。不给就不核对。
   */
  /**
   * 会话开好以后核对：学校说明那一段在不在系统提示词里（学生的预设把人设设成完整的系统提示词时会被压掉），学生本人在不在（presence.ts）。
   * 返回学校说明在不在系统提示词里；open 的会话返回 false 时，说明改放进第一条消息。不给就不核对。
   */
  checkFrame?: (agent: Agent, sid: string, info: { student: string; preset?: string; open: boolean; excuse?: Excuse }) => Promise<boolean>
  /**
   * 她在学校别处的事（此刻的状态、还没在这个会话里讲过的经历）：每一步发消息前取一次，有就放在这一步的前面。
   * 每条在每个会话里只说一次，由提供的一方记着（core/notes.ts）。brings：这一步正文本身就在告诉她的经历。
   */
  aware?: (student: string, sid: string, brings: readonly string[]) => Promise<Attached | null> | Attached | null
}

/** 路径比较用：绝对路径、统一分隔符、去掉末尾斜杠；Windows 上不分大小写。 */
export function normPath(p: string): string {
  if (!p) return ''
  const s = resolvePath(p).replace(/[\\/]+/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? s.toLowerCase() : s
}

export function createBrain(o: BrainOptions) {
  const sessions = new Map<string, string>() // 学生的 aiId -> 这节课的会话
  const ours = new Set<string>() // 插件建的会话
  /** 用学生自己的预设开的会话（允许别的插件注入）：sid -> 学生、还没发过第一条消息。 */
  const openSessions = new Map<string, { student: string; first: boolean }>()
  /** 系统提示词里放不进学校说明的会话（预设压掉了、核对不了）：说明放在第一条消息里。 */
  const frameInMessage = new Set<string>()
  /** 连工具也放开的上课会话。 */
  const openToolSessions = new Set<string>()
  const lost = new Set<string>() // 机器人的主人说过话、超时取消过、藏不住工具的会话：以后不再用
  const chains = new Map<string, Promise<unknown>>()
  /** 已经限好工具的会话：放开了哪些（排好序、逗号连起来）。 */
  const restricted = new WeakMap<Agent, string>()
  /** 每个会话真正放开了哪些工具（'*' 是全部放开）：请她重新说时照这一份，不看设置后来改成了什么。 */
  const given = new Map<string, readonly string[] | '*'>()
  const failures = new Map<string, number>()
  /** 这节课已经开过会话的学生：再开新会话时要补上前面的事。 */
  const started = new Set<string>()
  /** 中途换上的新会话，前面的事还没补进去。 */
  const owesRecap = new Set<string>()
  let disposed = false
  /** 开过、还没归档的上课会话。 */
  let records: ClassSessionRecord[] = (() => {
    try {
      return [...(o.ledger?.load() ?? [])]
    } catch {
      return []
    }
  })()
  for (const r of records) ours.add(r.sid)
  const places =
    o.places ??
    createSchoolPlaces({ ctx: o.ctx, log: o.log, dir: o.roomDir, mode: () => 'school', presets: { workspace: () => null, locate: async () => null } })
  const turns = createTurns({
    ctx: o.ctx,
    log: o.log,
    kind: SOURCE_KIND,
    label: '上课会话',
    ...(o.asUser ? { asUser: o.asUser } : {}),
    onAnswer: (student, choice, usage) => {
      if (usage) o.usage?.record({ kind: 'class', student, model: choice.sel ? modelLabel(choice.sel) : '', usage })
    },
  })
  /** 每个学生这节课开始的时刻。 */
  const lessonAt = new Map<string, number>()
  /** 正在归档的会话：别重复归档。 */
  const archiving = new Set<string>()
  const picker = o.picker ?? createModels({ ctx: o.ctx, log: o.log })
  const blanks = createBlankSessions({ ctx: o.ctx, log: o.log, find: (sid) => records.find((r) => r.sid === sid), save: () => saveRecords() })

  const controller = () => service<SessionController>(o.ctx, 'sessionController')
  const registry = () => service<WorkspaceRegistry>(o.ctx, 'workspaceRegistry')

  function available(): boolean {
    return Boolean(controller() && registry())
  }

  async function resolveAgent(sid: string): Promise<Agent> {
    const live = o.ctx.agents?.get?.(sid)
    if (live) return live
    const r = await controller()!.resolveAgent(sid)
    if (r?.agent) return r.agent
    throw new Error(r?.error?.message || '恢复会话失败')
  }

  /**
   * 藏掉全局工具，只留 allow 里的。每个 agent 对象只限一次；藏不住返回 false（这个会话不能用来上课）。
   * 已经限过、但放开的名单不一样了，也返回 false：换新会话。
   */
  function hideTools(agent: Agent, sid: string, allow: readonly string[], all = false): boolean {
    const key = all ? '*' : [...allow].sort().join(',')
    const done = restricted.get(agent)
    if (done !== undefined) return done === key
    const tools = agent.ctx?.tools
    if (typeof tools?.restrict !== 'function') return false
    if (all) {
      // 连工具也放开：只藏机器人校园自己的工具
      try {
        openAllTools(agent, o.ownTools?.() ?? [])
        restricted.set(agent, key)
        given.set(sid, '*')
        return true
      } catch (error) {
        o.log.warn('上课会话放开全部工具失败，改回只放开名单里的：', (error as Error)?.message)
        return hideTools(agent, sid, allow)
      }
    }
    let allowed = allow
    try {
      // 要当方法调：DSH 的 restrict 里用 this.ctx，单独取出来调用会抛错
      tools.restrict({ allow: [...allow] })
    } catch (error) {
      if (!allow.length) {
        o.log.warn('上课会话藏不住工具，这个会话不用：', (error as Error)?.message)
        return false
      }
      // 放开的工具刚好没了（插件卸载之类）：一个都不放开
      o.log.warn('上课会话放开工具失败，这个会话不放开工具：', (error as Error)?.message)
      try {
        tools.restrict({ allow: [] })
        allowed = []
      } catch (again) {
        o.log.warn('上课会话藏不住工具，这个会话不用：', (again as Error)?.message)
        return false
      }
    }
    restricted.set(agent, key)
    given.set(sid, allowed)
    return true
  }

  /** 这一步用哪个模型：设置里填的能用就用它，不然用 DSH 的默认模型（会话里换回来，免得留着上一步的）。 */
  async function chooseModel(student: string): Promise<Choice> {
    return picker.choose(student, [[o.classModel(student), '上课用的模型']])
  }

  const opener = o.opener ?? createOpener({ ctx: o.ctx, log: o.log, places, ...(o.presets ? { presets: o.presets } : {}) })
  /** 这节课的编号：同一节课里用同一个预设和位置（opening.ts）。 */
  const activityOf = (student: string) => `lesson:${lessonAt.get(student) ?? 0}`
  const planOf = (student: string) => opener.plan('class', student, activityOf(student), o.open?.() ? undefined : o.preset)
  /** 核对学校说明和学生本人；核对时出错不影响她上课，按放不进系统提示词处理。 */
  async function check(agent: Agent, sid: string, student: string, p: ActivityPlan): Promise<boolean> {
    if (!o.checkFrame) return true
    const excuse = opener.excuse(student, p)
    try {
      return await o.checkFrame(agent, sid, { student, ...(p.preset ? { preset: p.preset } : {}), open: !p.closed, ...(excuse ? { excuse } : {}) })
    } catch (error) {
      o.log.warn('核对学生本人时出错，照常上课：', (error as Error)?.message ?? error)
      return false
    }
  }

  /** 这个会话还能不能拿来上课：是插件建的、在这节课定下的位置里、机器人的主人没在里面说过话、没被取消过。 */
  function clean(agent: Agent, sid: string, p: ActivityPlan | null): boolean {
    if (!ours.has(sid) || lost.has(sid)) return false
    const ids = [agent.id, agent.session?.id].filter(Boolean).map(String)
    if (ids.some((x) => x !== sid)) return false
    const rec = records.find((r) => r.sid === sid)
    if (p && !opener.matches(p, rec, agent, !!rec && rec.lessonAt === lessonAt.get(rec.student))) return false
    if (agent.session?.header?.isSeeded) return false
    // 家长归档、删除了的：DSH 不让它再跑，换新会话
    if (blanks.gone(sid)) return false
    return true
  }

  /**
   * 接着用以前开的上课会话：这节课插件重启前开的那个，或者学生所在的工作区里一直接着用的那个（stay）。拿得到、还干净就接着用（挪到记录的最后，算最新的）。
   * 重启后内存里的东西没了：重新核对学校说明在不在系统提示词里，不在就放进下一条消息。
   */
  async function reuse(student: string, allow: string[], p: ActivityPlan, stay: boolean): Promise<{ sid: string; agent: Agent } | null> {
    const rec = [...records].reverse().find((r) => r.student === student && (r.lessonAt === lessonAt.get(student) || (stay && r.stay)) && !r.retired && !r.blank && !r.ownerTook && !lost.has(r.sid))
    if (!rec) return null
    try {
      const agent = await resolveAgent(rec.sid)
      if (!clean(agent, rec.sid, p)) {
        retire(rec.sid)
        return null
      }
      const all = !!rec.openTools
      if (all) openToolSessions.add(rec.sid)
      if (!hideTools(agent, rec.sid, allow, all)) {
        retire(rec.sid)
        return null
      }
      // 先记上这个会话要带学校的说明，再看它在不在系统提示词里
      const fresh = !!rec.open && !openSessions.has(rec.sid)
      if (fresh) openSessions.set(rec.sid, { student, first: false })
      await opener.resumed(student, p, rec, agent)
      const landed = await check(agent, rec.sid, student, p)
      if (fresh) {
        if (o.frameInSystem?.() && !landed) frameInMessage.add(rec.sid)
        // 重启后不知道系统提示词里那一段这次在不在：放不进系统提示词的，下一条消息再带上学校的说明
        openSessions.set(rec.sid, { student, first: !rec.framed && (frameInMessage.has(rec.sid) || !o.frameInSystem?.()) })
      }
      rec.lessonAt = lessonAt.get(student) ?? rec.lessonAt
      records = [...records.filter((r) => r !== rec), rec]
      saveRecords()
      return { sid: rec.sid, agent }
    } catch (error) {
      o.log.info(`上课会话恢复不了（${(error as Error).message}），新开一个`)
      retire(rec.sid)
      return null
    }
  }

  const sessionFor = (student: string) => opener.guard('class', student, () => sessionNow(student))

  async function sessionNow(student: string): Promise<{ sid: string; agent: Agent }> {
    const allow = o.tools?.(student) ?? []
    const { plan: p, place } = await planOf(student)
    const existing = sessions.get(student)
    if (existing) {
      try {
        const agent = await resolveAgent(existing)
        if (clean(agent, existing, p) && hideTools(agent, existing, allow, openToolSessions.has(existing))) return { sid: existing, agent }
      } catch (error) {
        o.log.info(`上课会话恢复不了（${(error as Error).message}），新开一个`)
      }
      retire(existing)
    }
    const kept = await reuse(student, allow, p, !!place.student)
    if (kept) {
      sessions.set(student, kept.sid)
      if (started.has(student)) owesRecap.add(kept.sid)
      started.add(student)
      return kept
    }
    // 允许别的插件注入时用学生自己的预设（找不到就用 DSH 默认的）；关着时用插件自带的上课预设
    const r = await opener.open('class', student, activityOf(student), o.open?.() ? undefined : o.preset)
    const open = !r.plan.closed
    const sid = r.sid
    ours.add(sid)
    if (open) openSessions.set(sid, { student, first: true })
    const allTools = open && !!o.openTools?.()
    if (allTools) openToolSessions.add(sid)
    remember({ sid, student, lessonAt: lessonAt.get(student) ?? clock.now(), ...(r.place.student ? { stay: true as const } : {}), ...(open ? { open: true as const } : {}), ...(allTools ? { openTools: true as const } : {}), blank: true, with: r.with })
    sessions.set(student, sid)
    try {
      await blanks.rest(sid)
      return await prepare(student, sid, r.plan, allow, allTools, open)
    } catch (error) {
      // 没准备好的不留着
      retire(sid)
      throw error
    }
  }

  /** 刚开好的会话：限好工具、核对学校说明和学生本人。做不到抛错。 */
  async function prepare(student: string, sid: string, p: ActivityPlan, allow: string[], allTools: boolean, open: boolean): Promise<{ sid: string; agent: Agent }> {
    if (disposed) throw new PluginStopped()
    const agent = await resolveAgent(sid)
    if (!clean(agent, sid, null)) throw new Error('DSH 交回来的不是一个干净的新会话，这一步不答')
    if (!hideTools(agent, sid, allow, allTools)) throw new Error('上课会话藏不住工具（DSH 版本不支持 tools.restrict），这一步不答')
    const landed = await check(agent, sid, student, p)
    if (open && o.frameInSystem?.() && !landed) frameInMessage.add(sid)
    if (started.has(student)) owesRecap.add(sid)
    started.add(student)
    await controller()!.rename({ sessionId: sid, title: sessionTitle('上课', clock.now(), o.name?.(student) || student) }).catch(() => undefined)
    void tidy()
    return { sid, agent }
  }

  /**
   * 这个会话不再用：下一步换新会话（上一轮可能还会迟到地说完）。
   * 换掉的马上归档；让给机器人的主人的（owner）记下来，一直不动。
   */
  function retire(sid: string, owner = false): void {
    lost.add(sid)
    for (const [k, v] of sessions) if (v === sid) sessions.delete(k)
    const rec = records.find((r) => r.sid === sid)
    if (!rec) return
    if (owner) {
      rec.ownerTook = true
      delete rec.retired
    } else if (!rec.ownerTook) rec.retired = true
    saveRecords()
    if (!owner && !rec.ownerTook) void archive(sid)
  }

  function remember(rec: ClassSessionRecord): void {
    records.push(rec)
    saveRecords()
  }

  function saveRecords(): void {
    try {
      o.ledger?.save(records)
    } catch (error) {
      o.log.warn('记不下上课会话：', (error as Error)?.message)
    }
  }

  /** 归档一个上课会话（停掉它还在跑的事），归档了就不再记着。归档失败也不再记着：只是侧边栏里多一个。 */
  async function archive(sid: string): Promise<void> {
    if (archiving.has(sid)) return
    const reg = registry()
    if (typeof reg?.archiveSession !== 'function') return
    archiving.add(sid)
    try {
      await reg.archiveSession(sid, { stopActivity: true })
    } catch (error) {
      o.log.info(`上课会话归档不了（${(error as Error)?.message ?? error}），不再管它`)
    } finally {
      archiving.delete(sid)
      records = records.filter((r) => r.sid !== sid)
      saveRecords()
    }
  }

  /**
   * 把该归档的上课会话归档：中途换掉的、没说过话就结束了的，和每个学生最近 KEEP_LESSONS 个以前的（记录按开的先后排，接着用的挪到最后）。正在用的、让给机器人的主人的不动。
   */
  async function tidy(): Promise<void> {
    if (disposed) return
    const inUse = new Set([...sessions.values(), ...turns.active()])
    const due: ClassSessionRecord[] = []
    for (const student of new Set(records.map((r) => r.student))) {
      // 家长归档了的：不再记着，也不占名额
      const mine = records.filter((r) => r.student === student && !r.ownerTook)
      const keep = new Set(mine.filter((r) => inUse.has(r.sid) || (!r.retired && !r.blank && !isArchived(o.ctx, r.sid))).slice(-KEEP_LESSONS).map((r) => r.sid))
      for (const r of mine) {
        if (inUse.has(r.sid)) continue
        if (r.retired || !keep.has(r.sid)) due.push(r)
      }
    }
    for (const r of due) await archive(r.sid)
  }

  function trouble(student: string, why: string): void {
    const n = (failures.get(student) ?? 0) + 1
    failures.set(student, n)
    if (n === TROUBLE_AFTER) o.onTrouble?.(student, `课上学生连着 ${n} 次没说出话（${why}）。看看上课用的模型设置对不对、余额够不够。`)
  }

  const nothing: StepResult = { text: null, reached: false }

  async function runTurn(student: string, req: ThinkRequest): Promise<StepResult> {
    if (disposed || req.deadline - clock.now() < 2_000) return nothing
    const choice = await chooseModel(student)
    const first = await step(student, req, choice, false)
    if (first.ok) failures.delete(student)
    if (first.ok || first.why === 'taken' || first.why === 'off' || first.why === 'claim') return first
    if (first.why === 'timeout') {
      // 听课这一步不用开口：想得久（比如在用工具记笔记）不算"说不出话"
      if (req.purpose !== 'listen' && first.reached) trouble(student, '想得太久')
      return first
    }
    if (first.why !== 'error' || first.code === undefined || !choice.custom || !choice.sel) {
      trouble(student, `error ${first.code ?? ''}`.trim())
      return first
    }
    // 设置里填的模型出错了：换 DSH 的默认模型再问一次，留在原来的会话里（她的预设、记忆和课文都不变）。
    // 临时的问题（限流、超时……）只是这一步换默认模型，不停用，下一步照用设置里的模型
    const benched = picker.failed(student, choice.sel, choice.what, first.code)
    if (disposed || req.deadline - clock.now() < RETRY_MIN_MS) return first
    const next: Choice = benched === false ? { sel: picker.defaultModel(), custom: false, what: '' } : await chooseModel(student)
    // 读不到默认模型：没法在原会话里换回去，开新会话（DSH 用默认模型）
    if (!next.sel && retelling(req)) return first
    if (!next.sel) dropCurrent(student)
    let again = await step(student, req, next, first.reached && !!next.sel)
    if (!again.ok && !again.reached && again.why === 'error' && next.sel && !retelling(req)) {
      // 原会话换不了模型（比如默认模型的上下文装不下）：开新会话，补上前面的事
      dropCurrent(student)
      again = await step(student, req, next, false)
    }
    if (again.ok) failures.delete(student)
    else trouble(student, `error ${again.code ?? ''}`.trim())
    return { ...again, reached: again.reached || first.reached }
  }

  /** 请她在刚才那个会话里重新说（下课后的小结也送回原会话，但不用她开口）：不另开会话，家长接手了就不送。 */
  const retelling = (req: ThinkRequest): boolean => !!req.session && req.purpose !== 'listen'

  /** 指定的那个会话（下课后把小结送回原会话，或者请她重新说）：用不了就抛错，不另开。 */
  async function pinned(req: ThinkRequest, sid: string): Promise<{ sid: string; agent: Agent }> {
    const agent = await resolveAgent(sid)
    if (!clean(agent, sid, null)) throw new Error('这节课的会话已经不能用了')
    // 重新说的时候，能用的工具和第一次回答时一样：设置这时改了也不换；会话是重新恢复的就照原来那份再限一次
    if (retelling(req) && !restricted.has(agent)) {
      const tools = given.get(sid)
      if (!tools || !hideTools(agent, sid, tools === '*' ? [] : tools, tools === '*')) throw new Error('这节课的会话藏不住工具，不请她重新说')
    }
    return { sid, agent }
  }

  /** 只用来确认打得开的会话：归档，不算换过会话。 */
  function discard(sid: string): void {
    const rec = records.find((r) => r.sid === sid)
    retire(sid)
    if (rec) started.delete(rec.student)
  }

  function dropCurrent(student: string): void {
    const sid = sessions.get(student)
    if (sid) retire(sid)
  }

  /** 送一步。short：这一步的课文已经写进会话了，只再送一遍问题。 */
  async function step(student: string, req: ThinkRequest, choice: Choice, short: boolean): Promise<TurnResult> {
    for (let i = 0; ; i++) {
      const { sid, agent } = req.session ? await pinned(req, req.session) : await sessionFor(student)
      if (disposed) return { ...nothing, ok: false, why: 'off' }
      // 这节课中途换了新会话：把前面的事补上
      const main = short && req.again ? req.again : req.text
      const elsewhere = typeof req.held === 'string' && req.held !== sid
      const body = (owesRecap.has(sid) || elsewhere) && req.recap?.length
        ? ['【这节课前面发生过的事（换了一个新的会话，补给你）】', fence(req.recap.join('\n')), '', main].join('\n')
        : main
      // 用默认预设开的会话：第一条消息先放学校的说明
      const opened = openSessions.get(sid)
      const frame = opened?.first && (!o.frameInSystem?.() || frameInMessage.has(sid)) ? o.frame?.(student) ?? '' : ''
      const brings = req.brings ?? []
      const notes = (await o.aware?.(student, sid, brings)) ?? null
      // 这个会话已经知道了
      if (brings.length && o.aware && !notes) return { text: '', reached: true, ok: true }
      const r = await turns.run({
        student,
        sid,
        agent,
        text: (aware) => [frame, aware, body].filter(Boolean).join('\n\n'),
        notes,
        mustClaim: brings.length > 0,
        choice,
        deadline: req.deadline,
        // 请她重新说的：等会话空下来的时候家长接手了，就不送了
        wake: async () => !(retelling(req) && lost.has(sid)) && (await blanks.wake(agent, sid)),
        onReached: () => {
          owesRecap.delete(sid)
          if (opened) opened.first = false
          const rec = records.find((r) => r.sid === sid)
          if (frame && rec && !rec.framed) {
            rec.framed = true
            saveRecords()
          }
          req.onReached?.(sid)
        },
      })
      // 上一轮一直没结束、送不进去：换新会话，时间还够就再送一次
      if ((r.why === 'stuck' || r.why === 'send') && !disposed) {
        if (req.session) return r
        retire(sid)
        if (i === 0 && req.deadline - clock.now() > RETRY_MIN_MS) continue
      }
      // 没送成、还是空白的：接着归档
      await blanks.rest(sid)
      return r
    }
  }

  return {
    available,
    /**
     * 新的一节课：下一步开新会话；更早的上课会话该归档的归档。
     * startsAt 是课表上这节课开始的时刻：插件在课上重启（热重载）后还是同一节课，接着用重启前开的那个会话。
     */
    newLesson(student: string, startsAt?: number) {
      // 还是这节课（先开好会话再进的教室）：接着用
      if (startsAt !== undefined && lessonAt.get(student) === startsAt && sessions.has(student)) return
      sessions.delete(student)
      failures.delete(student)
      started.delete(student)
      lessonAt.set(student, startsAt ?? clock.now())
      void tidy()
    },
    /** 进教室之前先把这节课的会话打开。打不开返回 false（已经提醒家长），先不进。 */
    async ready(student: string, startsAt: number): Promise<boolean> {
      if (disposed) return false
      this.newLesson(student, startsAt)
      const run = (chains.get(student) ?? Promise.resolve()).then(() => sessionFor(student)).then(
        ({ sid }) => {
          // 不能先归档着：这个会话只用来确认打得开，她说话时再开正式的
          if (!blanks.canKeep() && records.some((r) => r.sid === sid && r.blank)) discard(sid)
          return true
        },
        (error) => {
          o.log.warn('上课会话打不开，先不进教室：', (error as Error)?.message ?? error)
          return false
        },
      )
      chains.set(student, run)
      return run
    },
    /** 插件启动时整理一遍：把关着 DSH 时攒下的旧上课会话归档。 */
    tidy,
    /** 同一个学生一次只想一件事（Classroom 本来也排着队，这里再保一道）。 */
    think(student: string, _title: string, req: ThinkRequest): Promise<StepResult> {
      if (!available() || disposed) return Promise.resolve(nothing)
      const prev = chains.get(student) ?? Promise.resolve()
      const run = prev
        .then(() => runTurn(student, req))
        .catch((error) => {
          if (disposed) return nothing
          o.log.warn('上课会话出错：', (error as Error)?.message ?? error)
          // 会话打不开的已经提醒过家长
          if (!opener.alerts.isOpen('session', student)) trouble(student, (error as Error)?.message ?? '出错')
          return nothing
        })
      chains.set(student, run)
      return run
    },
    isSchoolSession: (sid: string) => ours.has(sid),
    classStudent: (sid: string) => lost.has(sid) ? undefined : turns.studentOf(sid),
    /** 允许别的插件注入的上课会话：系统提示词最后那一段学校说明；别的会话是空的。 */
    openFrame: (sid: string): string => {
      const opened = openSessions.get(sid)
      return opened && !lost.has(sid) && !frameInMessage.has(sid) ? o.frame?.(opened.student) ?? '' : ''
    },
    /**
     * 挂到 agent/pre-step 上：上课会话里只留我们自己的消息和 runtime-context。
     * 挂到 tools/pre-execute 上：上课会话里要批准的调用直接拒绝，一步调工具的次数有上限。
     */
    attach(ctx: DshContext): void {
      ctx.on(
        'tools/pre-execute',
        async (exec: { name?: string; agent?: Agent }, next: () => Promise<{ kind: string }>) => {
          const sid = String(exec?.agent?.session?.id ?? exec?.agent?.id ?? '')
          if (!sid || !ours.has(sid) || lost.has(sid)) return next()
          // 课上没人能点"允许"：等下去只会超时
          return gateToolCall({
            calls: turns.countTool(sid),
            limit: MAX_TOOL_CALLS,
            next,
            tooMany: `这一步已经调了 ${MAX_TOOL_CALLS} 次工具，不能再调了。直接用你现在知道的回答。`,
            needsApproval: '这个工具要你的家长批准才能用，上课时没人批准，这次不调用。直接用你现在知道的回答。',
          })
        },
        { prepend: true },
      )
      ctx.on(
        'agent/pre-step',
        async (payload: PreStepPayload, next: () => Promise<PreStepDecision>) => {
          const decision = await next()
          const sid = String(payload?.agent?.session?.id ?? payload?.agent?.id ?? '')
          if (!sid || !ours.has(sid) || !decision || decision.kind !== 'enter') return decision
          // 已经让给机器人的主人的会话：不再过滤
          if (lost.has(sid)) return decision
          // 机器人的主人在上课会话里打字：让给机器人的主人，这一步原样放行（真 DSH 在 pre-step 之后才写 user/message，
          // 过滤掉的话 onSessionEvent 永远看不到机器人的主人说话）
          const claimed = Array.isArray(payload?.messages) ? payload.messages : decision.messages
          if (claimed.some((m) => isOwnerTyped(m?.source))) {
            retire(sid, true)
            turns.take(sid)
            o.log.warn('家长在上课会话里说话了：这个会话让给家长，课堂换到新会话')
            return decision
          }
          // 主人允许别的插件往上课会话里注入：不过滤
          if (openSessions.has(sid)) return decision
          const kept = decision.messages.filter((m) => KEEP_KINDS.has(String(m?.source?.kind)) || m?.source?.plugin === SOURCE_KIND || isSchoolRpc(m?.source))
          if (kept.length !== decision.messages.length) o.log.debug?.(`上课会话里去掉了 ${decision.messages.length - kept.length} 条别的插件加的消息`)
          return { ...decision, messages: kept }
        },
        { prepend: true },
      )
    },
    onSessionEvent(session: { id?: string } | undefined, event: SessionEvent | undefined) {
      const sid = String(session?.id ?? '')
      if (!sid || !event || !ours.has(sid)) return
      if (event.type === 'user/message') {
        // 真 DSH：data 就是消息本身；兼容 { message } 的写法
        const d = (event.data ?? {}) as Record<string, unknown>
        const m = ((d as { message?: unknown }).message ?? d) as { id?: string; source?: { kind: string; [k: string]: unknown } }
        if (!isOwnerTyped(m.source)) return turns.onUserMessage(sid, m)
        // 机器人的主人在上课会话里说话了：让给机器人的主人，以后不再往里发
        retire(sid, true)
        turns.take(sid)
        o.log.warn('家长在上课会话里说话了：这个会话让给家长，课堂换到新会话')
        return
      }
      if (event.type === 'turn/start') blanks.spoke(sid)
      turns.onEvent(sid, event)
    },
    dispose() {
      disposed = true
      opener.stop()
      turns.dispose()
    },
  }
}

export type Brain = ReturnType<typeof createBrain>

export const roomDirOf = (dir: string) => join(dir, 'room')
