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
// - 会话开不了、出错、超时：返回 null，学生这一步不说（不用别的模型顶替她，见 core/school.ts）。
// - 聊天记录：每段聊天结束时追加一行到插件目录的 square-chats.jsonl（只存本机，5 MB 换新文件，留一个 .1）。
import { clock } from '../core/clock.js'
import { appendFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { SquareChatRecord, SquareMind } from '../core/square-chat.js'
import { replyText } from './brain.js'
import { createSender } from './deliver.js'
import { isArchived, isOwnerTyped, service, type Agent, type DshContext, type Logger, type PreStepDecision, type PreStepPayload, type SessionController, type SessionEvent, type WorkspaceRegistry } from './host.js'
import { createSchoolPlaces, KEEP_PER_KIND, sessionTitle, type SchoolPlaces } from './school-place.js'
import { modelLabel, type Choice, type Models } from './models.js'
import { gateToolCall, openAllTools } from './open-tools.js'
import type { StudentPresets } from './student-preset.js'
import type { TokenUsage, UsageLog } from './usage-log.js'

export const SQUARE_LOG_FILE = 'square-chats.jsonl'
const MAX_BYTES = 5 * 1024 * 1024
export const SQUARE_SOURCE_KIND = 'schoolforbots'
/** 每个学生最多留几个广场会话不归档。 */
export const SQUARE_KEEP = KEEP_PER_KIND
/** 一步最多调几次工具。 */
export const SQUARE_TOOL_LIMIT = 3
/** 取消了一步以后，最多等这么久等那一轮结束；等不到就换新会话。 */
const SETTLE_MS = 10_000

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
  /**
   * 学校说明放在系统提示词那一段时（frameInSystem），会话开好以后核对一下这一段真的在（预设把人设设成完整的系统提示词时会被压掉）。
   * 返回 false（被压掉了、核对不了）：这个会话改把说明放进第一条消息。不给就不核对。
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
  msgId: string
  armed: boolean
  turn: number | null
  text: string
  choice: Choice
  resolve: (text: string | null) => void
  timer: NodeJS.Timeout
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
  const pending = new Map<string, Pending>()
  const toolCalls = new Map<string, number>()
  /** 取消了的一步：那一轮结束时 resolve。 */
  const settling = new Map<string, { done: Promise<void>; resolve: () => void }>()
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
    createSchoolPlaces({ ctx: o.ctx, log: o.log, dir: o.dir, mode: () => 'school', presets: { workspace: () => null, locate: async () => null }, binding: () => null, save: () => {}, notify: () => {} })
  const sender = createSender({ ctx: o.ctx, log: o.log, kind: SQUARE_SOURCE_KIND, ...(o.asUser ? { asUser: o.asUser } : {}) })
  const controller = () => service<SessionController>(o.ctx, 'sessionController')
  const registry = () => service<WorkspaceRegistry>(o.ctx, 'workspaceRegistry')
  const recordOf = (sid: string) => records.find((r) => r.sid === sid)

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

  /** 会话在不在该在的工作区里（以前的版本开在 square/、家长改了「学校会话开在哪」的，不再用）。读不到目录时当作在。 */
  function inOwnWorkspace(student: string, agent: Agent): boolean {
    return places.fits(student, agent.session?.header?.cwd)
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
  async function current(student: string): Promise<{ sid: string; agent: Agent; fresh: boolean }> {
    const day = squareDay(now())
    const where = await places.where(student)
    if (!where) throw new Error('还不知道学生所在的工作区，不去课后广场')
    let seat = seats.get(student)
    if (!seat || (seat.day !== day && !where.student)) {
      // 过了零点（或者插件刚启动）：今天已经有会话（重启前开的）就接着用；学生所在的工作区里接着用那一个
      const kept = records
        .filter((r) => r.student === student && !lost.has(r.sid) && (where.student ? r.stay : r.day === day))
        .sort((a, b) => b.openedAt - a.openedAt)[0]
      seat = { sid: kept?.sid ?? null, day, fresh: !kept }
      seats.set(student, seat)
    }
    if (seat.sid && !lost.has(seat.sid)) {
      try {
        const agent = await agentOf(seat.sid)
        if (isArchived(o.ctx, seat.sid)) o.log.info('广场会话被归档了，换一个新会话')
        else if (!inOwnWorkspace(student, agent)) o.log.info('广场会话不在该在的工作区里，换一个新会话')
        else if (openTools(agent)) {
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
    const ws = where
    // 用学生自己的预设；拿不到就不指定（DSH 的默认预设），家长的人格等插件照常生效
    // 带了几个学生、还不知道她自己的预设：不用 DSH 的默认预设顶替她，这一步不去（上学循环那边也已经让她先不去）
    if (o.presets?.away?.(student)) throw new Error('带了几个学生，还不知道她自己的预设，不去课后广场')
    const preset = o.presets?.pick(student)
    const r = o.presets ? await o.presets.create(controller()!, student, { workspaceId: ws.id }, preset) : await controller()!.create({ workspaceId: ws.id })
    const sid = String(r.sessionId)
    ours.add(sid)
    records.push({ sid, student, day, openedAt: now(), ...(ws.student ? { stay: true as const } : {}) })
    save()
    if (disposed) throw new Error('插件已卸载')
    const agent = await agentOf(sid)
    if (agent.session?.header?.isSeeded || !openTools(agent)) {
      retire(sid)
      throw new Error('广场会话藏不住机器人校园自己的工具（DSH 版本不支持 tools.restrict）')
    }
    if (o.checkFrame && !(await o.checkFrame(agent, sid, { student, ...(preset ? { preset } : {}), open: true })) && o.frameInSystem?.()) {
      const rec = recordOf(sid)
      if (rec) rec.frameInMessage = true
      save()
    }
    seat.sid = sid
    seat.fresh = true
    seat.day = day
    await controller()!.rename({ sessionId: sid, title: sessionTitle('广场', now(), info.aiName) }).catch(() => undefined)
    void tidy(student)
    return { sid, agent, fresh: true }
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

  /** 每个学生留最近 SQUARE_KEEP 个（正在用的也算），更早的、换掉的、以前版本留下的归档；让给家长的、正在用的不动。 */
  async function tidy(only?: string): Promise<void> {
    if (disposed) return
    const inUse = new Set([...[...seats.values()].map((s) => s.sid), ...pending.keys()].filter((x): x is string => !!x))
    for (const student of new Set(records.map((r) => r.student))) {
      if (only && student !== only) continue
      const mine = records.filter((r) => r.student === student && !r.ownerTook)
      // 正在用的那个一定算一个；剩下的按开的先后，留最新的几个（家长归档了的不再记着，也不占名额）
      const keep = new Set([...mine.filter((r) => inUse.has(r.sid)), ...mine.filter((r) => !r.retired && r.day && !inUse.has(r.sid) && !isArchived(o.ctx, r.sid)).sort((a, b) => b.openedAt - a.openedAt)].slice(0, SQUARE_KEEP).map((r) => r.sid))
      const due = mine.filter((r) => !inUse.has(r.sid) && (r.retired || !r.day || !keep.has(r.sid)))
      for (const r of due) await archive(r.sid)
    }
  }

  /** 上一步取消了还没结束：等它结束（最多 SETTLE_MS）；等不到就换掉这个会话。返回能不能接着用。 */
  async function settled(sid: string, deadline: number): Promise<boolean> {
    const s = settling.get(sid)
    if (!s) return true
    const wait = Math.min(SETTLE_MS, deadline - clock.now() - 2_000)
    if (wait > 0) await Promise.race([s.done, new Promise((r) => setTimeout(r, wait).unref?.())])
    if (!settling.has(sid)) return true
    settling.delete(sid)
    o.log.info('广场会话上一步一直没结束，换新会话')
    retire(sid)
    return false
  }

  async function converse(student: string, req: { prompt: string; context: string; deadline: number }): Promise<string | null> {
    if (disposed || req.deadline - clock.now() < 2_000) return null
    let cur = await current(student)
    if (!(await settled(cur.sid, req.deadline))) cur = await current(student)
    const { sid, agent, fresh } = cur
    if (disposed || req.deadline - clock.now() < 2_000) return null
    const seat = seats.get(student)!
    const head: string[] = []
    if (fresh) {
      const frame = o.frameInSystem?.() && !recordOf(sid)?.frameInMessage ? '' : o.frame(student)
      if (frame) head.push(frame, '')
      if (req.context) head.push(req.context)
      seat.fresh = false
    }
    const aware = o.aware?.(student, sid)
    if (aware) head.push(aware, '')
    const choice = await o.picker.choose(student, o.models(student))
    if (choice.sel) {
      try {
        agent.model?.select?.(choice.sel)
      } catch (error) {
        o.log.warn('广场会话换模型失败（用默认模型）：', (error as Error)?.message)
      }
    }
    const msg = sender.prepare([...head, req.prompt].join('\n'))
    const left = req.deadline - clock.now()
    const done = new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => {
        if (pending.get(sid)?.msgId !== msg.key) return
        pending.delete(sid)
        toolCalls.delete(sid)
        // 取消这一步，下一步等它真正结束再发（会话接着用，前面的事都还在）
        let end = () => {}
        const wait = new Promise<void>((r) => (end = r))
        settling.set(sid, { done: wait, resolve: end })
        try {
          controller()?.cancel?.({ sessionId: sid })
        } catch {
          // 取消不了：下一步等不到它结束，会换新会话
        }
        o.log.info('广场会话没在时限内答完，这一步不等了')
        resolve(null)
      }, left)
      pending.set(sid, { student, msgId: msg.key, armed: false, turn: null, text: '', choice, resolve, timer })
      toolCalls.set(sid, 0)
    })
    sender.send(agent, sid, msg).catch((error) => {
      const p = pending.get(sid)
      if (p?.msgId !== msg.key) return
      o.log.warn('广场会话送不进消息：', (error as Error)?.message ?? error)
      retire(sid)
      settle(sid, p, null)
    })
    return done
  }

  function settle(sid: string, p: Pending, text: string | null): void {
    pending.delete(sid)
    toolCalls.delete(sid)
    clearTimeout(p.timer)
    p.resolve(text)
  }

  /** 家长在广场会话里打字了：会话让给家长，今天剩下的广场活动换新会话。 */
  function ownerTook(sid: string): void {
    if (lost.has(sid) && recordOf(sid)?.ownerTook) return
    retire(sid, true)
    const p = pending.get(sid)
    if (p) settle(sid, p, null)
    settling.get(sid)?.resolve()
    settling.delete(sid)
    o.log.warn('家长在课后广场的会话里说话了：这个会话让给家长，今天剩下的广场活动换到新会话')
  }

  function mindFor(student: string): SquareMind {
    return {
      step(req) {
        if (disposed || !available()) return Promise.resolve(null)
        const prev = chains.get(student) ?? Promise.resolve()
        const run = prev
          .then(() => converse(student, req))
          .catch((error) => {
            o.log.warn('广场会话这一步没答上，直接问模型：', (error as Error)?.message ?? error)
            return null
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
          if (!pending.has(sid)) return { kind: 'deny', reason: '这个课后广场的会话现在不能用工具。' }
          const n = (toolCalls.get(sid) ?? 0) + 1
          toolCalls.set(sid, n)
          return gateToolCall({
            calls: n,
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
      const d = (event.data ?? {}) as Record<string, unknown> & { turn?: number; reason?: { kind?: string; error?: { code?: string } } }
      if (event.type === 'user/message') {
        const m = ((d as { message?: unknown }).message ?? d) as { id?: string; source?: { kind: string; [k: string]: unknown } }
        if (isOwnerTyped(m.source)) return ownerTook(sid)
        const p = pending.get(sid)
        if (p && sender.matches(m, p.msgId)) p.armed = true
        return
      }
      if (event.type === 'turn/end' && settling.has(sid) && !pending.has(sid)) {
        // 取消了的那一步结束了：下一步可以发了
        settling.get(sid)!.resolve()
        settling.delete(sid)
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
        if (p.turn === null && typeof d.turn === 'number') p.turn = d.turn
        // 带工具调用的那条不算回答，但用量照算
        const text = replyText((d as { message?: unknown }).message)
        if (text) p.text = text
        const usage = (d as { usage?: TokenUsage }).usage
        if (usage) o.usage?.record({ kind: 'square', student: p.student, model: p.choice.sel ? modelLabel(p.choice.sel) : '', usage })
      } else if (event.type === 'turn/end') {
        const kind = d.reason?.kind
        if (!kind || kind === 'completed') return settle(sid, p, p.text || null)
        o.log.warn(`广场会话这一轮没正常结束：${kind}${d.reason?.error?.code ? ` ${d.reason.error.code}` : ''}`)
        // 设置里填的模型出错：下一步换 DSH 的默认模型（会话接着用）
        if (kind === 'error' && p.choice.custom && p.choice.sel) o.picker.failed(p.student, p.choice.sel, p.choice.what, d.reason?.error?.code ?? '')
        settle(sid, p, null)
      }
    },
    dispose() {
      disposed = true
      for (const [sid, p] of pending) settle(sid, p, null)
      for (const s of settling.values()) s.resolve()
      settling.clear()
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
