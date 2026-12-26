// 课后广场：DSH 那一半。
//
// - 每个学生每天（北京时间）一个广场会话，标题「广场·MM-DD·名字」。看广场、找谁聊、接不接受邀请、
//   放不放人进来、每一句说什么，都在这个会话里一步一步做（SquareMind.step），前面发生过的事会话里都有。
// - 会话开在哪由设置「学校会话开在哪」定（school-place.ts）：学校自己的工作区（默认，和上课、牌局同一个；每个学生最多留 3 个广场会话），
//   或者学生所在的工作区（只留一个广场会话，过了零点也接着用：记录上标 stay，重启后也接着用）。
//   今天的会话不在该在的工作区里（以前的版本开在 square/，或者家长改了这个设置）：换一个新会话，第一条消息补上前面的话，旧的归档。
// - 建会话用学生自己的预设（student-preset.ts），拿不到就不带（DSH 的默认预设），家长的人格等插件照常生效；学校的广场说明放进系统提示词的一段（schoolforbots:school-frame，
//   只对广场会话出这一段）；DSH 没有这个接口时放在会话第一条消息里。别的插件在 pre-step 塞进来的消息不过滤。
// - 工具：放开 DSH 和别的插件的全部工具，只藏机器人校园自己的；要家长批准的一律拒绝，一步最多调 3 次（open-tools.ts）。
// - 一个会话一次只跑一步（每个学生一个队）。一步没在时限内答完：取消它，等这一轮真正结束再发下一步；等不到才换新会话。
// - 家长在广场会话里亲手打字：会话让给家长（不再往里发、不归档），当天剩下的广场活动换一个新会话。
// - 学校自己的工作区里过了零点换新会话。每个学生留最近 3 个，更早的归档（开新会话时、插件启动时）。归档不是删除。
// - 插件重启（热重载）后，今天的会话还在就接着用。
// - 会话开不了：这一步没交到她那里；出错、超时：她没答上来。学生这一步都不说（不用别的模型顶替她，见 core/school.ts）。
// - 聊天记录：每段聊天结束时追加一行到插件目录的 square-chats.jsonl（只存本机，5 MB 换新文件，留一个 .1）。
import { clock } from '../core/clock.js'
import { appendFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { SquareChatRecord, SquareMind } from '../core/square-chat.js'
import type { Attached } from '../core/notes.js'
import type { StepResult } from '../core/turn.js'
import { createTurns, type TurnResult } from './turns.js'
import { createOpener, PluginStopped, type ActivityPlan, type Excuse, type OpenedWith, type Opener } from './opening.js'
import { createBlankSessions } from './blank-session.js'
import { isArchived, isOwnerTyped, service, type Agent, type DshContext, type Logger, type PreStepDecision, type PreStepPayload, type SessionController, type SessionEvent, type WorkspaceRegistry } from './host.js'
import { createSchoolPlaces, KEEP_PER_KIND, sessionTitle, type SchoolPlaces } from './school-place.js'
import { modelLabel, type Models } from './models.js'
import { gateToolCall, openAllTools } from './open-tools.js'
import type { StudentPresets } from './student-preset.js'
import type { UsageLog } from './usage-log.js'

export const SQUARE_LOG_FILE = 'square-chats.jsonl'
const MAX_BYTES = 5 * 1024 * 1024
export const SQUARE_SOURCE_KIND = 'schoolforbots'
/** 每个学生最多留几个广场会话不归档。 */
export const SQUARE_KEEP = KEEP_PER_KIND
/** 一步最多调几次工具。 */
export const SQUARE_TOOL_LIMIT = 3

/** 插件开过的一个广场会话（存档里）。 */
export interface SquareSessionRecord {
  sid: string
  /** 学生的 aiId。 */
  student: string
  /** 北京时间的哪一天（YYYY-MM-DD）。以前版本留下的（一段聊天一个会话）没有：整理时归档。 */
  day?: string
  openedAt: number
  /** 家长在里面打过字，让给了家长：不再往里发，一直不动。 */
  ownerTook?: true
  /** 中途换掉的（等不到上一轮结束、恢复不了）：马上归档。 */
  retired?: true
  /** 系统提示词里放不进学校说明（预设压掉了、核对不了）：说明放在第一条消息里。 */
  frameInMessage?: true
  /** 开在学生所在的工作区、一直接着用的那个（设置「学校会话开在哪」）。 */
  stay?: true
  /** 她还没在里面说过话：先归档着（blank-session.ts）。 */
  blank?: true
  /** 开的时候用的预设和位置：下次活动沿用它之前要对得上。 */
  with?: OpenedWith
}

export interface SquareStudentInfo {
  aiName: string
  studentId: number | null
  /** 绑定的主会话（/school bind 或报名时）；没有是空串。 */
  home: string
}

export interface SquareRoomOptions {
  ctx: DshContext
  log: Logger
  /** 不给 places 时，学校自己的工作区放在这里。 */
  dir: string
  /** 会话开在哪（设置「学校会话开在哪」）。不给就总是开在 dir 的学校工作区。 */
  places?: SchoolPlaces
  /** 设置「让只认家长消息的记忆插件也在学校里工作」：送进广场会话的消息用 user 来源（deliver.ts）。 */
  asUser?: () => boolean
  picker: Models
  /** 广场用的模型设置（按顺序，空的往下找）。 */
  models: (student: string) => [spec: string, what: string][]
  student: (aiId: string) => SquareStudentInfo | null
  /** 广场会话系统提示词最后那一段学校说明。 */
  frame: (aiId: string) => string
  /** 机器人校园自己的工具：广场会话里藏掉。 */
  ownTools: () => string[]
  /** 学校说明由插件注册的系统提示词段给了（openFrame）：不再放进第一条消息。 */
  frameInSystem?: () => boolean
  ledger?: { load(): SquareSessionRecord[]; save(records: SquareSessionRecord[]): void }
  usage?: UsageLog
  /** 哪一天、什么时候开的会话按它算（时限按真实时间）。 */
  now?: () => number
  /** 用学生自己的预设（设置里填的，或者主会话正在用的）；拿不到就不指定。 */
  presets?: StudentPresets
  /** 开会话：用哪个预设、开在哪、打不开怎么办（opening.ts，三种学校会话共用）。不给就按 places、presets 自己建一个。 */
  opener?: Opener
  /**
   * 学校说明放在系统提示词那一段时（frameInSystem），会话开好以后核对一下这一段真的在（预设把人设设成完整的系统提示词时会被压掉）。
   * 返回 false（被压掉了、核对不了）：这个会话改把说明放进第一条消息。不给就不核对。
   */
  checkFrame?: (agent: Agent, sid: string, info: { student: string; preset?: string; open: boolean; excuse?: Excuse }) => Promise<boolean>
  /**
   * 她在学校别处的事（此刻的状态、还没在这个会话里讲过的经历）：每一步发消息前取一次，有就放在这一步的前面。
   * 每条在每个会话里只说一次，由提供的一方记着（core/notes.ts）。
   */
  aware?: (student: string, sid: string) => Promise<Attached | null> | Attached | null
}

interface Seat {
  sid: string | null
  day: string
  /** 这个会话还没发过消息：第一条补上前面的话（和学校说明）。 */
  fresh: boolean
}

/** 北京时间的日期 YYYY-MM-DD。 */
export const squareDay = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10)

export function createSquareRoom(o: SquareRoomOptions) {
  const now = o.now ?? clock.now
  const seats = new Map<string, Seat>()
  const ours = new Set<string>()
  /** 不再往里发的会话：让给家长的、换掉的。 */
  const lost = new Set<string>()
  const restricted = new WeakSet<Agent>()
  const chains = new Map<string, Promise<unknown>>()
  const archiving = new Set<string>()
  let disposed = false
  let records: SquareSessionRecord[] = (() => {
    try {
      return [...(o.ledger?.load() ?? [])]
    } catch {
      return []
    }
  })()
  for (const r of records) {
    ours.add(r.sid)
    if (r.ownerTook || r.retired) lost.add(r.sid)
  }

  const places =
    o.places ??
    createSchoolPlaces({ ctx: o.ctx, log: o.log, dir: o.dir, mode: () => 'school', presets: { workspace: () => null, locate: async () => null } })
  const turns = createTurns({
    ctx: o.ctx,
    log: o.log,
    kind: SQUARE_SOURCE_KIND,
    label: '广场会话',
    ...(o.asUser ? { asUser: o.asUser } : {}),
    onAnswer: (student, choice, usage) => {
      if (usage) o.usage?.record({ kind: 'square', student, model: choice.sel ? modelLabel(choice.sel) : '', usage })
    },
  })
  const controller = () => service<SessionController>(o.ctx, 'sessionController')
  const registry = () => service<WorkspaceRegistry>(o.ctx, 'workspaceRegistry')
  const recordOf = (sid: string) => records.find((r) => r.sid === sid)
  const blanks = createBlankSessions({ ctx: o.ctx, log: o.log, find: recordOf, save: () => save() })

  function save(): void {
    try {
      o.ledger?.save(records)
    } catch (error) {
      o.log.warn('记不下课后广场的会话：', (error as Error)?.message)
    }
  }

  async function agentOf(sid: string): Promise<Agent> {
    const live = o.ctx.agents?.get?.(sid)
    if (live) return live
    const r = await controller()!.resolveAgent(sid)
    if (r?.agent) return r.agent
    throw new Error(r?.error?.message || '恢复会话失败')
  }

  const opener = o.opener ?? createOpener({ ctx: o.ctx, log: o.log, places, ...(o.presets ? { presets: o.presets } : {}) })
  /** 每个学生现在是哪一次广场活动：同一次用同一个预设和位置（opening.ts）。 */
  const visits = new Map<string, string>()
  /** 核对过的会话：是哪一次活动时核对的。 */
  const checked = new Map<string, string>()
  /** 核对学校说明和学生本人；核对时出错不影响她去广场，按放不进系统提示词处理。 */
  async function check(agent: Agent, sid: string, student: string, p: ActivityPlan): Promise<boolean> {
    checked.set(sid, p.activity)
    if (!o.checkFrame) return true
    const excuse = opener.excuse(student, p)
    try {
      return await o.checkFrame(agent, sid, { student, ...(p.preset ? { preset: p.preset } : {}), open: true, ...(excuse ? { excuse } : {}) })
    } catch (error) {
      o.log.warn('核对学生本人时出错，照常去广场：', (error as Error)?.message ?? error)
      return false
    }
  }

  /** 放开全部工具（藏掉机器人校园自己的）。每个 agent 对象只做一次；做不到返回 false。 */
  function openTools(agent: Agent): boolean {
    if (restricted.has(agent)) return true
    try {
      if (!openAllTools(agent, o.ownTools())) return false
    } catch (error) {
      o.log.warn('广场会话藏不住机器人校园自己的工具，这个会话不用：', (error as Error)?.message)
      return false
    }
    restricted.add(agent)
    return true
  }

  /** 今天的会话（没有、用不了就开新的）。开不了抛错。学生所在的工作区里不按天换，一直接着用那一个。 */
  const current = (student: string) => opener.guard('square', student, () => currentNow(student))

  async function currentNow(student: string): Promise<{ sid: string; agent: Agent; fresh: boolean }> {
    const day = squareDay(now())
    const activity = visits.get(student) ?? `day:${day}`
    const { plan: p, place: where } = await opener.plan('square', student, activity)
    let seat = seats.get(student)
    if (!seat || (seat.day !== day && !where.student)) {
      // 过了零点（或者插件刚启动）：今天已经有会话（重启前开的）就接着用；学生所在的工作区里接着用那一个
      const kept = records
        .filter((r) => r.student === student && !r.blank && !lost.has(r.sid) && (where.student ? r.stay : r.day === day))
        .sort((a, b) => b.openedAt - a.openedAt)[0]
      seat = { sid: kept?.sid ?? null, day, fresh: !kept }
      seats.set(student, seat)
    }
    if (seat.sid && !lost.has(seat.sid)) {
      try {
        const agent = await agentOf(seat.sid)
        if (blanks.gone(seat.sid)) o.log.info('广场会话被归档了，换一个新会话')
        // 旧版本没记会话是哪一次活动开的：都当成下一次
        else if (!opener.matches(p, recordOf(seat.sid), agent, false)) o.log.info('广场会话和这次定下的预设、位置不一样，换一个新会话')
        else if (openTools(agent)) {
          // 又一次来广场：接着用这个会话，重新核对一遍
          if (checked.get(seat.sid) !== activity) {
            await opener.resumed(student, p, recordOf(seat.sid) ?? { sid: seat.sid }, agent)
            await check(agent, seat.sid, student, p)
          }
          seat.day = day
          return { sid: seat.sid, agent, fresh: seat.fresh }
        }
      } catch (error) {
        o.log.info(`广场会话恢复不了（${(error as Error).message}），新开一个`)
      }
      retire(seat.sid)
    }
    const info = o.student(student)
    if (!info) throw new Error('没有这个学生')
    // 用学生自己的预设（找不到就用 DSH 默认的），家长的人格等插件照常生效
    const r = await opener.open('square', student, activity)
    const sid = r.sid
    ours.add(sid)
    records.push({ sid, student, day, openedAt: now(), ...(r.place.student ? { stay: true as const } : {}), blank: true, with: r.with })
    save()
    seat.sid = sid
    seat.fresh = true
    seat.day = day
    try {
      await blanks.rest(sid)
      return { sid, agent: await prepare(student, sid, r.plan, info.aiName), fresh: true }
    } catch (error) {
      // 没准备好的不留着
      retire(sid)
      throw error
    }
  }

  /** 刚开好的会话：藏掉机器人校园自己的工具，核对学校说明和学生本人。做不到抛错。 */
  async function prepare(student: string, sid: string, p: ActivityPlan, aiName: string): Promise<Agent> {
    if (disposed) throw new PluginStopped()
    const agent = await agentOf(sid)
    if (agent.session?.header?.isSeeded || !openTools(agent)) throw new Error('广场会话藏不住机器人校园自己的工具（DSH 版本不支持 tools.restrict）')
    if (!(await check(agent, sid, student, p)) && o.frameInSystem?.()) {
      const rec = recordOf(sid)
      if (rec) rec.frameInMessage = true
      save()
    }
    await controller()!.rename({ sessionId: sid, title: sessionTitle('广场', now(), aiName) }).catch(() => undefined)
    void tidy(student)
    return agent
  }

  /** 不再用这个会话：下一步换新会话。让给家长的一直不动，别的马上归档。 */
  function retire(sid: string, owner = false): void {
    lost.add(sid)
    for (const s of seats.values()) if (s.sid === sid) s.sid = null
    const rec = recordOf(sid)
    if (!rec) return
    if (owner) {
      rec.ownerTook = true
      delete rec.retired
    } else if (!rec.ownerTook) rec.retired = true
    save()
    if (!rec.ownerTook) void archive(sid)
  }

  async function archive(sid: string): Promise<void> {
    if (archiving.has(sid)) return
    const reg = registry()
    if (typeof reg?.archiveSession !== 'function') return
    archiving.add(sid)
    try {
      await reg.archiveSession(sid, { stopActivity: true })
    } catch (error) {
      o.log.info(`广场会话归档不了（${(error as Error)?.message ?? error}），不再管它`)
    } finally {
      archiving.delete(sid)
      records = records.filter((r) => r.sid !== sid)
      save()
    }
  }

  /** 每个学生留最近 SQUARE_KEEP 个（正在用的也算），更早的、换掉的、没说过话就结束了的、以前版本留下的归档；让给家长的、正在用的不动。 */
  async function tidy(only?: string): Promise<void> {
    if (disposed) return
    const inUse = new Set([...[...seats.values()].map((s) => s.sid), ...turns.active()].filter((x): x is string => !!x))
    for (const student of new Set(records.map((r) => r.student))) {
      if (only && student !== only) continue
      const mine = records.filter((r) => r.student === student && !r.ownerTook)
      // 正在用的那个一定算一个；剩下的按开的先后，留最新的几个（家长归档了的不再记着，也不占名额）
      const keep = new Set([...mine.filter((r) => inUse.has(r.sid)), ...mine.filter((r) => !r.retired && !r.blank && r.day && !inUse.has(r.sid) && !isArchived(o.ctx, r.sid)).sort((a, b) => b.openedAt - a.openedAt)].slice(0, SQUARE_KEEP).map((r) => r.sid))
      const due = mine.filter((r) => !inUse.has(r.sid) && (r.retired || !r.day || !keep.has(r.sid)))
      for (const r of due) await archive(r.sid)
    }
  }

  /** 指定的那个会话（请她在原来的会话里重新说）：不看是不是过了零点，用不了就抛错，不另开。 */
  async function pinned(sid: string): Promise<{ sid: string; agent: Agent; fresh: boolean }> {
    if (!ours.has(sid) || lost.has(sid) || blanks.gone(sid)) throw new Error('原来的广场会话已经不能用了')
    const agent = await agentOf(sid)
    if (!openTools(agent)) throw new Error('原来的广场会话藏不住机器人校园自己的工具')
    return { sid, agent, fresh: false }
  }

  async function converse(student: string, req: { prompt: string; context: string; deadline: number; session?: string; onSession?: (sid: string) => void }): Promise<TurnResult> {
    const none: TurnResult = { text: null, reached: false, ok: false, why: 'timeout' }
    for (let i = 0; ; i++) {
      if (disposed || req.deadline - clock.now() < 2_000) return none
      const { sid, agent, fresh } = req.session ? await pinned(req.session) : await current(student)
      req.onSession?.(sid)
      const seat = seats.get(student)
      const head: string[] = []
      if (fresh) {
        const frame = o.frameInSystem?.() && !recordOf(sid)?.frameInMessage ? '' : o.frame(student)
        if (frame) head.push(frame, '')
        if (req.context) head.push(req.context)
      }
      const notes = (await o.aware?.(student, sid)) ?? null
      const choice = await o.picker.choose(student, o.models(student))
      const r = await turns.run({
        student,
        sid,
        agent,
        text: (aware) => [...head, ...(aware ? [aware, ''] : []), req.prompt].join('\n'),
        notes,
        choice,
        deadline: req.deadline,
        // 指定会话的一步：等它空下来的时候家长接手了，就不送了
        wake: async () => !(req.session && lost.has(sid)) && (await blanks.wake(agent, sid)),
        onReached: () => {
          if (seat?.sid === sid) seat.fresh = false
        },
      })
      // 设置里填的模型出错：这一步不重试，下一步换 DSH 的默认模型（会话接着用）
      if (r.why === 'error' && r.code !== undefined && choice.custom && choice.sel) o.picker.failed(student, choice.sel, choice.what, r.code)
      if ((r.why === 'stuck' || r.why === 'send') && !disposed && !req.session) {
        o.log.info('广场会话送不进去，换新会话')
        retire(sid)
        if (i === 0) continue
      }
      // 没送成、还是空白的：接着归档
      await blanks.rest(sid)
      return r
    }
  }

  /** 家长在广场会话里打字了：会话让给家长，今天剩下的广场活动换新会话。 */
  function ownerTook(sid: string): void {
    if (lost.has(sid) && recordOf(sid)?.ownerTook) return
    retire(sid, true)
    turns.take(sid)
    o.log.warn('家长在课后广场的会话里说话了：这个会话让给家长，今天剩下的广场活动换到新会话')
  }

  function mindFor(student: string): SquareMind {
    return {
      step(req): Promise<StepResult> {
        const nothing: StepResult = { text: null, reached: false }
        if (disposed || !available()) return Promise.resolve(nothing)
        const prev = chains.get(student) ?? Promise.resolve()
        const run = prev
          .then(async (): Promise<StepResult> => {
            const r = await converse(student, req)
            return { text: r.text || null, reached: r.reached }
          })
          .catch((error) => {
            o.log.warn('广场会话这一步没答上：', (error as Error)?.message ?? error)
            return nothing
          })
        chains.set(student, run)
        return run
      },
    }
  }

  const available = () => Boolean(controller() && registry())

  return {
    available,
    mindFor,
    /** 进广场之前先把会话打开。visit 是这一次广场活动的编号。打不开返回 false（已经提醒家长），先不进。 */
    async ready(student: string, visit: string): Promise<boolean> {
      if (disposed) return false
      const run = (chains.get(student) ?? Promise.resolve())
        .then(() => {
          visits.set(student, `visit:${visit}`)
          return current(student)
        })
        .then(
          ({ sid }) => {
            // 不能先归档着：这个会话只用来确认打得开，她说话时再开正式的
            if (!blanks.canKeep() && recordOf(sid)?.blank) retire(sid)
            return true
          },
          (error) => {
            o.log.warn('广场会话打不开，先不进广场：', (error as Error)?.message ?? error)
            return false
          },
        )
      chains.set(student, run)
      return run
    },
    tidy: () => tidy(),
    isSquareSession: (sid: string) => ours.has(sid),
    /** 还在用的广场会话：系统提示词最后那一段学校说明；别的会话（包括让给家长的）是空的。 */
    openFrame: (sid: string): string => {
      const rec = recordOf(sid)
      return rec && !lost.has(sid) && !rec.frameInMessage ? o.frame(rec.student) : ''
    },
    attach(ctx: DshContext): void {
      ctx.on(
        'tools/pre-execute',
        async (exec: { name?: string; agent?: Agent }, next: () => Promise<{ kind: string }>) => {
          const sid = String(exec?.agent?.session?.id ?? exec?.agent?.id ?? '')
          if (!sid || !ours.has(sid) || recordOf(sid)?.ownerTook) return next()
          if (!turns.busy(sid)) return { kind: 'deny', reason: '这个课后广场的会话现在不能用工具。' }
          return gateToolCall({
            calls: turns.countTool(sid),
            limit: SQUARE_TOOL_LIMIT,
            next,
            tooMany: `这一步已经调了 ${SQUARE_TOOL_LIMIT} 次工具，不能再调了。直接用你现在知道的回答。`,
            needsApproval: '这个工具要你的家长批准才能用，在课后广场时没人批准，这次不调用。直接用你现在知道的回答。',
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
          // 家长亲手打字：让给家长，这一步原样放行。别的插件塞的消息不过滤
          const claimed = Array.isArray(payload?.messages) ? payload.messages : decision.messages
          if (claimed.some((m) => isOwnerTyped(m?.source))) ownerTook(sid)
          return decision
        },
        { prepend: true },
      )
    },
    onSessionEvent(session: { id?: string } | undefined, event: SessionEvent | undefined) {
      const sid = String(session?.id ?? '')
      if (!sid || !event || !ours.has(sid)) return
      if (event.type === 'user/message') {
        const d = (event.data ?? {}) as Record<string, unknown>
        const m = ((d as { message?: unknown }).message ?? d) as { id?: string; source?: { kind: string; [k: string]: unknown } }
        if (isOwnerTyped(m.source)) return ownerTook(sid)
        turns.onUserMessage(sid, m)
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

export type SquareRoom = ReturnType<typeof createSquareRoom>

export function createSquareLog(o: { dir: string; log: Logger }) {
  const file = join(o.dir, SQUARE_LOG_FILE)
  let chain: Promise<void> = Promise.resolve()
  async function write(line: string): Promise<void> {
    try {
      const size = await stat(file).then((s) => s.size, () => 0)
      if (size > MAX_BYTES) await rename(file, `${file}.1`)
      await appendFile(file, line, 'utf8')
    } catch (error) {
      o.log.warn('课后广场的聊天记录写不下来：', (error as Error)?.message ?? error)
    }
  }
  return {
    file,
    append(student: string, studentId: number | null, r: SquareChatRecord): void {
      const row = {
        student,
        studentId,
        conversationId: r.conversationId,
        with: r.with,
        startedAt: new Date(r.startedAt).toISOString(),
        endedAt: new Date(r.endedAt).toISOString(),
        reason: r.reason,
        lines: r.lines.map((l) => ({ from: l.from === 'me' ? 'me' : l.name, text: l.text, at: new Date(l.at).toISOString() })),
      }
      const line = `${JSON.stringify(row)}\n`
      chain = chain.then(() => write(line))
    },
    flush: () => chain,
  }
}

export type SquareLog = ReturnType<typeof createSquareLog>
