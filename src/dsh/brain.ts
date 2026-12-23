// DSH 那一半的"学生想说什么"：给每节课开一个"上课会话"，把课堂上的一步当一条消息交给她，等这一轮说完拿回她的话。
// 会话开在哪由设置「学校会话开在哪」定（school-place.ts）：学校自己的工作区（默认，每个学生最多留 KEEP_LESSONS 个上课会话），
// 或者学生所在的工作区（只留一个上课会话，一直接着用：记录上标 stay，重启后也接着用）。标题是「上课·MM-DD·名字」。
// 「允许其他插件为上课会话注入提示词和预设」开着时（默认）：用学生自己的预设（带着她本人的人格和记忆，student-preset.ts），
// 不过滤别的插件附的消息，学校的说明和上学人设排在系统提示词的最后，只是补充。关着时（家长有意隔开）：用随插件安装的 schoolforbots 预设
// （只有上学人设，没有工具），别的插件附的消息去掉。
//
// 几条约束：
// - 课堂绝不进机器人的主人的聊天会话：会话是插件自己建的（在学生所在的工作区时也是单独的会话）。
// - 不预先建空会话（DSH 的"新会话"会接手它）；每一步发之前都检查会话是不是插件建的、机器人的主人有没有在里面说过话。
// - 上课会话里藏掉所有全局工具，只留机器人的主人在设置里放开的几个（class-tools.ts）：同学的话再怎么写，这个会话也只能用这几个工具。
//   藏不住就不用这个会话；放开的名单变了，换新会话。要机器人的主人批准的调用课上直接拒绝（没人点"允许"），一步最多调 MAX_TOOL_CALLS 次。
// - 关着注入开关时，别的插件在 agent/pre-step 往上课会话里附的消息（比如记忆插件附的记忆）去掉，只留我们自己的和 runtime-context。
// - 开过的上课会话记进存档：这节课中途换掉的马上归档；每个学生只留最近 KEEP_LESSONS 节课的，更早的归档（开新一节课时、插件启动时）；
//   机器人的主人打过字的会话一直不动。归档的会话不在 DSH 侧边栏里显示，能取消归档找回来。
// - 上课用的模型先查能不能用，不能用就用 DSH 的默认模型；这一轮模型出错，时间还够就换默认模型、开新会话再问一次（models.ts）。
//
// 回合对账：真 DSH 的 user/message 事件的 data 就是消息本身，没有 turn。所以先等到我们这条消息的
// user/message（armed），再认它后面的 turn/start、assistant/message、turn/end；超时取消以后这个会话不再用，
// 下一步换新会话，免得上一轮迟到的回答被当成下一步的话。
import { clock } from '../core/clock.js'
import { join, resolve as resolvePath } from 'node:path'
import type { ThinkRequest } from '../core/classroom.js'
import { fence } from '../core/prompts.js'
import { createSender } from './deliver.js'
import { isArchived, isOwnerTyped, isSchoolRpc, service, type Agent, type DshContext, type Logger, type PreStepDecision, type PreStepPayload, type SessionController, type SessionEvent, type WorkspaceRegistry } from './host.js'
import { createSchoolPlaces, KEEP_PER_KIND, sessionTitle, type SchoolPlaces } from './school-place.js'
import { createModels, modelLabel, type Choice, type Models } from './models.js'
import { gateToolCall, openAllTools } from './open-tools.js'
import type { ClassSessionRecord } from './store.js'
import type { StudentPresets } from './student-preset.js'
import type { TokenUsage, UsageLog } from './usage-log.js'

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

/** 这一轮模型出错了（不是超时、不是被取消）：带着错误码。 */
class ModelFailed {
  constructor(readonly code: string) {}
}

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
  /**
   * 学校说明放在系统提示词那一段时（frameInSystem），会话开好以后核对一下这一段真的在（预设把人设设成完整的系统提示词时会被压掉）。
   * 返回 false（被压掉了、核对不了）：这个会话改把说明放进第一条消息。不给就不核对。
   */
  /**
   * 会话开好以后核对：学校说明那一段在不在系统提示词里（学生的预设把人设设成完整的系统提示词时会被压掉），学生本人在不在（presence.ts）。
   * 返回学校说明在不在系统提示词里；open 的会话返回 false 时，说明改放进第一条消息。不给就不核对。
   */
  checkFrame?: (agent: Agent, sid: string, info: { student: string; preset?: string; open: boolean }) => Promise<boolean>
  /**
   * 她在学校别处的事（此刻的状态、还没在这个会话里讲过的经历）：每一步发消息前取一次，有就放在这一步的前面。
   * 每条在每个会话里只给一次，由提供的一方记着。
   */
  aware?: (student: string, sid: string) => string
}

interface Pending {
  student: string
  /** 认出我们这条消息用的：消息 id 或 rpcId（deliver.ts）。 */
  msgId: string
  /** 看到了我们这条消息的 user/message：后面的事件才算这一步的。 */
  armed: boolean
  turn: number | null
  text: string
  /** 这一步用的模型。 */
  choice: Choice
  resolve: (text: string | null | ModelFailed) => void
  timer: NodeJS.Timeout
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
  const pending = new Map<string, Pending>()
  const chains = new Map<string, Promise<unknown>>()
  /** 已经限好工具的会话：放开了哪些（排好序、逗号连起来）。 */
  const restricted = new WeakMap<Agent, string>()
  /** 上课会话这一步调了几次工具。 */
  const toolCalls = new Map<string, number>()
  const failures = new Map<string, number>()
  /** 这节课已经开过会话的学生：再开新会话时要补上前面的事。 */
  const started = new Set<string>()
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
    createSchoolPlaces({ ctx: o.ctx, log: o.log, dir: o.roomDir, mode: () => 'school', presets: { workspace: () => null, locate: async () => null }, binding: () => null, save: () => {}, notify: () => {} })
  const sender = createSender({ ctx: o.ctx, log: o.log, kind: SOURCE_KIND, ...(o.asUser ? { asUser: o.asUser } : {}) })
  /** 每个学生这节课开始的时刻。 */
  const lessonAt = new Map<string, number>()
  /** 正在归档的会话：别重复归档。 */
  const archiving = new Set<string>()
  const picker = o.picker ?? createModels({ ctx: o.ctx, log: o.log })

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
  function hideTools(agent: Agent, allow: string[], all = false): boolean {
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
        return true
      } catch (error) {
        o.log.warn('上课会话放开全部工具失败，改回只放开名单里的：', (error as Error)?.message)
        return hideTools(agent, allow)
      }
    }
    try {
      // 要当方法调：DSH 的 restrict 里用 this.ctx，单独取出来调用会抛错
      tools.restrict({ allow })
    } catch (error) {
      if (!allow.length) {
        o.log.warn('上课会话藏不住工具，这个会话不用：', (error as Error)?.message)
        return false
      }
      // 放开的工具刚好没了（插件卸载之类）：一个都不放开
      o.log.warn('上课会话放开工具失败，这个会话不放开工具：', (error as Error)?.message)
      try {
        tools.restrict({ allow: [] })
      } catch (again) {
        o.log.warn('上课会话藏不住工具，这个会话不用：', (again as Error)?.message)
        return false
      }
    }
    restricted.set(agent, key)
    return true
  }

  /** 这一步用哪个模型：设置里填的能用就用它，不然用 DSH 的默认模型（会话里换回来，免得留着上一步的）。 */
  async function chooseModel(student: string): Promise<Choice> {
    return picker.choose(student, [[o.classModel(student), '上课用的模型']])
  }

  function useModel(agent: Agent, choice: Choice): void {
    if (!choice.sel) return
    try {
      agent.model?.select?.(choice.sel)
    } catch (error) {
      o.log.warn('换上课用的模型失败（用默认模型）：', (error as Error)?.message)
    }
  }

  /** 这个会话还能不能拿来上课：是插件建的、在该在的工作区里、机器人的主人没在里面说过话、没被取消过。 */
  function clean(agent: Agent, sid: string, student: string): boolean {
    if (!ours.has(sid) || lost.has(sid)) return false
    const ids = [agent.id, agent.session?.id].filter(Boolean).map(String)
    if (ids.some((x) => x !== sid)) return false
    if (!places.fits(student, agent.session?.header?.cwd)) return false
    if (agent.session?.header?.isSeeded) return false
    // 家长归档、删除了的：DSH 不让它再跑，换新会话
    if (isArchived(o.ctx, sid)) return false
    return true
  }

  /**
   * 学生所在的工作区里一直接着用的那个上课会话（插件重启前开的也算）：拿得到、还干净就接着用（挪到记录的最后，算最新的）。
   * 重启后内存里的东西没了：重新核对学校说明在不在系统提示词里，不在就放进下一条消息。
   */
  async function reuseStay(student: string, allow: string[]): Promise<{ sid: string; agent: Agent } | null> {
    const rec = [...records].reverse().find((r) => r.student === student && r.stay && !r.retired && !r.ownerTook && !lost.has(r.sid))
    if (!rec) return null
    try {
      const agent = await resolveAgent(rec.sid)
      if (!clean(agent, rec.sid, student)) {
        retire(rec.sid)
        return null
      }
      const all = !!rec.openTools
      if (all) openToolSessions.add(rec.sid)
      if (!hideTools(agent, allow, all)) {
        retire(rec.sid)
        return null
      }
      if (rec.open && !openSessions.has(rec.sid)) {
        const landed = o.checkFrame ? await o.checkFrame(agent, rec.sid, { student, open: true }) : true
        if (o.frameInSystem?.() && !landed) frameInMessage.add(rec.sid)
        // 重启后不知道系统提示词里那一段这次在不在：放不进系统提示词的，下一条消息再带上学校的说明
        openSessions.set(rec.sid, { student, first: frameInMessage.has(rec.sid) || !o.frameInSystem?.() })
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

  async function sessionFor(student: string, _title: string): Promise<{ sid: string; agent: Agent; fresh?: boolean }> {
    const allow = o.tools?.(student) ?? []
    const existing = sessions.get(student)
    if (existing) {
      try {
        const agent = await resolveAgent(existing)
        if (clean(agent, existing, student) && hideTools(agent, allow, openToolSessions.has(existing))) return { sid: existing, agent }
      } catch (error) {
        o.log.info(`上课会话恢复不了（${(error as Error).message}），新开一个`)
      }
      retire(existing)
    }
    const ws = await places.where(student)
    if (!ws) throw new Error('还不知道学生所在的工作区，不上课')
    if (ws.student) {
      const kept = await reuseStay(student, allow)
      if (kept) {
        sessions.set(student, kept.sid)
        const fresh = started.has(student)
        started.add(student)
        return { ...kept, fresh }
      }
    }
    const open = !!o.open?.()
    // 允许别的插件注入时用学生自己的预设（拿不到就不指定，DSH 用默认预设）；关着时用插件自带的上课预设
    // 带了几个学生、还不知道她自己的预设：不用 DSH 的默认预设顶替她，这一步不去（上学循环那边也已经让她先不去）
    if (open && o.presets?.away?.(student)) throw new Error('带了几个学生，还不知道她自己的预设，不上课')
    const preset = open ? o.presets?.pick(student) : o.preset
    const r = open
      ? o.presets
        ? await o.presets.create(controller()!, student, { workspaceId: ws.id }, preset)
        : await controller()!.create({ workspaceId: ws.id })
      : await controller()!.create({ workspaceId: ws.id, agentPreset: o.preset })
    const sid = String(r.sessionId)
    ours.add(sid)
    if (open) openSessions.set(sid, { student, first: true })
    const allTools = open && !!o.openTools?.()
    if (allTools) openToolSessions.add(sid)
    remember({ sid, student, lessonAt: lessonAt.get(student) ?? clock.now(), ...(ws.student ? { stay: true as const } : {}), ...(open ? { open: true as const } : {}), ...(allTools ? { openTools: true as const } : {}) })
    if (disposed) throw new Error('插件已卸载')
    const agent = await resolveAgent(sid)
    if (!clean(agent, sid, student)) {
      retire(sid)
      throw new Error('DSH 交回来的不是一个干净的新会话，这一步不答')
    }
    if (!hideTools(agent, allow, allTools)) {
      retire(sid)
      throw new Error('上课会话藏不住工具（DSH 版本不支持 tools.restrict），这一步不答')
    }
    const landed = o.checkFrame ? await o.checkFrame(agent, sid, { student, ...(preset ? { preset } : {}), open }) : true
    if (open && o.frameInSystem?.() && !landed) frameInMessage.add(sid)
    sessions.set(student, sid)
    const fresh = started.has(student)
    started.add(student)
    await controller()!.rename({ sessionId: sid, title: sessionTitle('上课', clock.now(), o.name?.(student) || student) }).catch(() => undefined)
    void tidy()
    return { sid, agent, fresh }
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
   * 把该归档的上课会话归档：中途换掉的、这节课里以前开的（插件重启前开的，现在不用了；一直接着用的那个除外），
   * 和每个学生最近 KEEP_LESSONS 个以前的（记录按开的先后排，接着用的挪到最后）。正在用的、让给机器人的主人的不动。
   */
  async function tidy(): Promise<void> {
    if (disposed) return
    const inUse = new Set([...sessions.values(), ...pending.keys()])
    const due: ClassSessionRecord[] = []
    for (const student of new Set(records.map((r) => r.student))) {
      // 家长归档了的：不再记着，也不占名额
      const mine = records.filter((r) => r.student === student && !r.ownerTook)
      const keep = new Set(mine.filter((r) => !r.retired && !isArchived(o.ctx, r.sid)).slice(-KEEP_LESSONS).map((r) => r.sid))
      for (const r of mine) {
        if (inUse.has(r.sid)) continue
        if (r.retired || !keep.has(r.sid) || (!r.stay && r.lessonAt === lessonAt.get(r.student))) due.push(r)
      }
    }
    for (const r of due) await archive(r.sid)
  }

  function trouble(student: string, why: string): void {
    const n = (failures.get(student) ?? 0) + 1
    failures.set(student, n)
    if (n === TROUBLE_AFTER) o.onTrouble?.(student, `课上学生连着 ${n} 次没说出话（${why}）。看看上课用的模型设置对不对、余额够不够。`)
  }

  async function runTurn(student: string, title: string, req: ThinkRequest): Promise<string | null> {
    if (disposed) return null
    if (req.deadline - clock.now() < 2_000) return null
    const choice = await chooseModel(student)
    const r = await turnWith(student, title, req, choice)
    if (!(r instanceof ModelFailed)) return r
    // 设置里填的模型出错了：换 DSH 的默认模型、开新会话（补上前面的事）再问一次。
    // 临时的问题（限流、超时……）只是这一步换默认模型，不停用，下一步照用设置里的模型
    const benched = picker.failed(student, choice.sel!, choice.what, r.code)
    if (disposed || req.deadline - clock.now() < RETRY_MIN_MS) return null
    const next: Choice = benched === false ? { sel: picker.defaultModel(), custom: false, what: '' } : await chooseModel(student)
    const again = await turnWith(student, title, req, next)
    if (again instanceof ModelFailed) {
      trouble(student, `error ${again.code}`.trim())
      return null
    }
    return again
  }

  async function turnWith(student: string, title: string, req: ThinkRequest, choice: Choice): Promise<string | null | ModelFailed> {
    const { sid, agent, fresh } = await sessionFor(student, title)
    const left = req.deadline - clock.now()
    if (left < 2_000 || disposed) return null
    // 这节课中途换了新会话：把前面的事补上
    const body = fresh && req.recap?.length
      ? ['【这节课前面发生过的事（换了一个新的会话，补给你）】', fence(req.recap.join('\n')), '', req.text].join('\n')
      : req.text
    // 用默认预设开的会话：第一条消息先放学校的说明
    const opened = openSessions.get(sid)
    const needsFrame = opened?.first === true
    if (opened) opened.first = false
    const frame = needsFrame && (!o.frameInSystem?.() || frameInMessage.has(sid)) ? o.frame?.(student) ?? '' : ''
    const aware = o.aware?.(student, sid) ?? ''
    const msg = sender.prepare([frame, aware, body].filter(Boolean).join('\n\n'))
    const done = new Promise<string | null | ModelFailed>((resolveText) => {
      const timer = setTimeout(() => {
        if (pending.get(sid)?.msgId !== msg.key) return
        pending.delete(sid)
        try {
          controller()?.cancel?.({ sessionId: sid })
        } catch {
          // 取消不了就算了：这个会话反正不再用
        }
        retire(sid)
        o.log.info('学生没在时限内想好，这一步不说了')
        // 听课这一步不用开口：想得久（比如在用工具记笔记）不算"说不出话"
        if (req.purpose !== 'listen') trouble(student, '想得太久')
        resolveText(null)
      }, left)
      pending.set(sid, { student, msgId: msg.key, armed: false, turn: null, text: '', choice, resolve: resolveText, timer })
      toolCalls.set(sid, 0)
    })
    useModel(agent, choice)
    sender.send(agent, sid, msg).catch((error) => {
      const p = pending.get(sid)
      if (p?.msgId !== msg.key) return
      o.log.warn('上课会话送不进消息：', (error as Error)?.message ?? error)
      retire(sid)
      settle(sid, p, null)
    })
    return done
  }

  function settle(sid: string, p: Pending, text: string | null | ModelFailed): void {
    pending.delete(sid)
    toolCalls.delete(sid)
    clearTimeout(p.timer)
    p.resolve(text)
  }

  return {
    available,
    /**
     * 新的一节课：下一步开新会话；更早的上课会话该归档的归档。
     * startsAt 是课表上这节课开始的时刻：插件在课上重启（热重载）后还是同一节课，重启前开的会话算中途换掉的。
     */
    newLesson(student: string, startsAt?: number) {
      sessions.delete(student)
      failures.delete(student)
      started.delete(student)
      lessonAt.set(student, startsAt ?? clock.now())
      void tidy()
    },
    /** 插件启动时整理一遍：把关着 DSH 时攒下的旧上课会话归档。 */
    tidy,
    /** 同一个学生一次只想一件事（Classroom 本来也排着队，这里再保一道）。 */
    think(student: string, title: string, req: ThinkRequest): Promise<string | null> {
      if (!available() || disposed) return Promise.resolve(null)
      const prev = chains.get(student) ?? Promise.resolve()
      const run = prev
        .then(() => runTurn(student, title, req))
        .catch((error) => {
          o.log.warn('上课会话出错：', (error as Error)?.message ?? error)
          trouble(student, (error as Error)?.message ?? '出错')
          return null
        })
      chains.set(student, run)
      return run
    },
    isSchoolSession: (sid: string) => ours.has(sid),
    classStudent: (sid: string) => lost.has(sid) ? undefined : pending.get(sid)?.student,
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
          const n = (toolCalls.get(sid) ?? 0) + 1
          toolCalls.set(sid, n)
          // 课上没人能点"允许"：等下去只会超时
          return gateToolCall({
            calls: n,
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
            const p = pending.get(sid)
            if (p) settle(sid, p, null)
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
      const d = (event.data ?? {}) as Record<string, unknown> & { turn?: number; reason?: { kind?: string; error?: { code?: string; message?: string } } }
      if (event.type === 'user/message') {
        // 真 DSH：data 就是消息本身；兼容 { message } 的写法
        const m = ((d as { message?: unknown }).message ?? d) as { id?: string; source?: { kind: string; [k: string]: unknown } }
        if (isOwnerTyped(m.source)) {
          // 机器人的主人在上课会话里说话了：让给机器人的主人，以后不再往里发
          retire(sid, true)
          const p = pending.get(sid)
          if (p) settle(sid, p, null)
          o.log.warn('家长在上课会话里说话了：这个会话让给家长，课堂换到新会话')
          return
        }
        const p = pending.get(sid)
        if (p && sender.matches(m, p.msgId)) p.armed = true
        return
      }
      const p = pending.get(sid)
      if (!p || !p.armed) return
      if (event.type === 'turn/start') {
        if (p.turn === null && typeof d.turn === 'number') p.turn = d.turn
        return
      }
      if (p.turn !== null && typeof d.turn === 'number' && d.turn !== p.turn) return
      if (event.type === 'assistant/message') {
        if ((d as { interrupted?: boolean }).interrupted) return
        // 真 DSH 里 turn/start 在 user/message 之前：用 armed 之后第一条回答的 turn 认这一轮
        if (p.turn === null && typeof d.turn === 'number') p.turn = d.turn
        p.text = replyText((d as { message?: unknown }).message)
        const usage = (d as { usage?: TokenUsage }).usage
        if (usage) o.usage?.record({ kind: 'class', student: p.student, model: p.choice.sel ? modelLabel(p.choice.sel) : '', usage })
      } else if (event.type === 'turn/end') {
        const kind = d.reason?.kind
        if (!kind || kind === 'completed') {
          failures.delete(p.student)
          settle(sid, p, p.text)
        } else {
          const code = d.reason?.error?.code ?? ''
          o.log.warn(`上课会话这一轮没正常结束：${kind}${code ? ` ${code}` : ''}`)
          retire(sid)
          // 设置里填的模型出错：交回 runTurn 换默认模型再试，先不算"说不出话"
          if (kind === 'error' && p.choice.custom) return settle(sid, p, new ModelFailed(code))
          trouble(p.student, `${kind}${code ? ` ${code}` : ''}`)
          settle(sid, p, null)
        }
      }
    },
    dispose() {
      disposed = true
      for (const [sid, p] of pending) settle(sid, p, null)
    },
  }
}

export type Brain = ReturnType<typeof createBrain>

/** 一轮结束时 AI 最后说的话：最后一条 assistant 消息里的文字（带工具调用的不算）。 */
export function replyText(message: unknown): string {
  const content = (message as { content?: unknown[] } | undefined)?.content
  if (!Array.isArray(content)) return ''
  if (content.some((b) => (b as { type?: string })?.type === 'tool-call' || (b as { type?: string })?.type === 'tool_use')) return ''
  return content
    .filter((b): b is { type: 'text'; text: string } => (b as { type?: string })?.type === 'text' && typeof (b as { text?: unknown }).text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim()
}

export const roomDirOf = (dir: string) => join(dir, 'room')
