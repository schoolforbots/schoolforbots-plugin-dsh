// 往学校会话里送一条消息、等这一轮结束：上课、斗地主、广场三种会话共用。
//
// 怎么对上是哪一轮：DSH 的 user/message 事件的 data 就是消息本身，没有 turn。所以先等到我们这条消息的 user/message（armed：
// 写进会话历史了，也就是"交到她那里了"），再认它后面的 assistant/message、turn/end。
// - 送之前先等会话真正空下来（agent.whenIdle）：上一轮的 turn/end 刚出来时会话还没收尾，这时送进去的消息要到下一次才处理。
// - 换模型时宿主可能先要压缩上下文，压不了就直接 turn/start → turn/end（error），没有 user/message：也认成这一步的，算没交到。
// - 到点没说完：取消这一轮，会话接着用；下一步等它真正结束再送。迟到的回答作废。
// - completed 和 max-tokens 都算这一轮成了；但她一个字没写、也没调用工具的（empty），附上的事不算告诉过，下一步再附。
// - 插件停了的时候还没答完的：占用留着，下次启动按消息编号去会话历史里查，宿主可能接着把它答完。
import type { Attached } from '../core/notes.js'
import type { StepResult } from '../core/turn.js'
import { clock } from '../core/clock.js'
import { createSender } from './deliver.js'
import { answered, isResponse } from './history.js'
import { service, type Agent, type DshContext, type Logger, type MessageSource, type SessionController, type SessionEvent } from './host.js'
import type { Choice } from './models.js'
import type { TokenUsage } from './usage-log.js'

export interface TurnRequest {
  student: string
  sid: string
  agent: Agent
  /** 消息正文；aware 是要附的"别处的事"（占用没写成时是空的）。 */
  text: (aware: string) => string
  notes: Attached | null
  /** 占用写不进磁盘时这一步就不送了（正文本身就是要告知的事）。 */
  mustClaim?: boolean
  choice: Choice
  /** 绝对时刻。 */
  deadline: number
  /** 就要送了：把会话准备好（取消归档、核对预设，见 blank-session.ts）。返回 false：这个会话不能用，算送不进去。 */
  wake?: () => Promise<boolean>
  /** 写进会话历史的那一刻。ref 是这条消息。 */
  onReached?: (ref: string) => void
}

export interface TurnResult extends StepResult {
  /** 这一轮成了（可能什么都没写，见 empty）。 */
  ok: boolean
  /** 没成的原因：timeout 到点了；error 模型或宿主出错；stuck 上一轮一直没结束；send 送不进去；taken 会话让给家长了；off 插件停了。 */
  why?: 'timeout' | 'error' | 'stuck' | 'send' | 'taken' | 'off' | 'claim'
  /** error 时的错误码。 */
  code?: string
}

interface Pending {
  student: string
  key: string
  armed: boolean
  /** 送出去以后看到了 turn/start。 */
  started: boolean
  turn: number | null
  /** 她最后说的话。 */
  text: string
  /** 她写过字，或者调用过工具。 */
  responded: boolean
  req: TurnRequest
  resolve: (r: TurnResult) => void
  timer: NodeJS.Timeout
}

export interface TurnsOptions {
  ctx: DshContext
  log: Logger
  /** 插件自己的消息来源名。 */
  kind: string
  /** 日志里叫什么：上课会话、牌局会话、广场会话。 */
  label: string
  asUser?: () => boolean
  /** 一次模型回答的用量（带工具调用的也算）。 */
  onAnswer?: (student: string, choice: Choice, usage: TokenUsage | undefined) => void
  now?: () => number
}

/** 上一轮取消了以后最多等它这么久。 */
const SETTLE_MS = 10_000
/** 剩下不到这么久就不送了。 */
const MIN_LEFT_MS = 2_000

export function createTurns(o: TurnsOptions) {
  const now = o.now ?? clock.now
  const sender = createSender({ ctx: o.ctx, log: o.log, kind: o.kind, ...(o.asUser ? { asUser: o.asUser } : {}) })
  const pending = new Map<string, Pending>()
  /** 取消了、还没结束的那一轮。 */
  const settling = new Map<string, { done: Promise<void>; end: (ok: boolean) => void; key: string; late: (() => void) | null; responded: boolean }>()
  /** 每个会话最近这一步调了几次工具。 */
  const toolCalls = new Map<string, number>()
  let disposed = false

  const controller = () => service<SessionController>(o.ctx, 'sessionController')

  function settle(sid: string, p: Pending, r: TurnResult): void {
    pending.delete(sid)
    clearTimeout(p.timer)
    p.resolve(r)
  }

  /** 等会话真正空下来；等不到返回 false。 */
  async function idle(sid: string, agent: Agent, deadline: number): Promise<boolean> {
    const s = settling.get(sid)
    const waits: Promise<unknown>[] = []
    if (s) waits.push(s.done)
    if (typeof agent.whenIdle === 'function') waits.push(agent.whenIdle())
    if (!waits.length) return true
    const ms = Math.min(SETTLE_MS, deadline - now() - MIN_LEFT_MS)
    if (ms <= 0) return false
    let timer: NodeJS.Timeout | undefined
    const ok = await Promise.race([Promise.all(waits).then(() => true, () => true), new Promise<false>((r) => (timer = setTimeout(() => r(false), ms)))])
    clearTimeout(timer)
    return ok
  }

  async function run(req: TurnRequest): Promise<TurnResult> {
    const { sid, agent } = req
    const none = (why: NonNullable<TurnResult['why']>): TurnResult => ({ text: null, reached: false, ok: false, why })
    if (disposed) return none('off')
    if (pending.has(sid)) return none('stuck')
    if (!(await idle(sid, agent, req.deadline))) {
      if (disposed) return none('off')
      settling.get(sid)?.end(false)
      return none('stuck')
    }
    if (disposed) return none('off')
    if (req.deadline - now() < MIN_LEFT_MS) return none('timeout')
    // 从这里到送出去之间不再等别的事：空白会话露出来的时间越短越好
    if (req.wake && !(await req.wake())) return none('send')
    if (disposed) return none('off')
    const left = req.deadline - now()
    if (left < MIN_LEFT_MS) return none('timeout')
    let notes = req.notes
    let msg = sender.prepare(req.text(notes?.text ?? ''))
    if (notes && !notes.claim(msg.key)) {
      if (req.mustClaim) return none('claim')
      // 告知记录写不进磁盘：这一轮不附
      notes = null
      msg = sender.prepare(req.text(''))
    }
    if (req.choice.sel) {
      try {
        agent.model?.select?.(req.choice.sel)
      } catch (error) {
        o.log.warn(`${o.label}换模型失败（用默认模型）：`, (error as Error)?.message)
      }
    }
    toolCalls.delete(sid)
    const result = await new Promise<TurnResult>((resolve) => {
      const timer = setTimeout(() => {
        const p = pending.get(sid)
        if (p?.key !== msg.key) return
        pending.delete(sid)
        // 取消这一轮：真正结束以后才知道附上的事算不算告知过
        let end = (_ok: boolean) => {}
        const done = new Promise<void>((r) => {
          end = (ok) => {
            if (!settling.delete(sid)) return
            notes?.settle(msg.key, ok)
            r()
          }
        })
        // 到点时还没写进会话历史：之后宿主还是写进去了，也算交到了（回答作废）
        settling.set(sid, { done, end, key: msg.key, late: p.armed ? null : () => req.onReached?.(msg.key), responded: p.responded })
        try {
          controller()?.cancel?.({ sessionId: sid })
        } catch {
          // 取消不了：下一步等不到它结束，会换新会话
        }
        void agent.whenIdle?.().then(() => end(false), () => end(false))
        o.log.info(`${o.label}没在时限内答完，这一步不等了`)
        resolve({ text: null, reached: p.armed, ok: false, why: 'timeout' })
      }, left)
      pending.set(sid, { student: req.student, key: msg.key, armed: false, started: false, turn: null, text: '', responded: false, req, resolve, timer })
      sender.send(agent, sid, msg).catch((error) => {
        const p = pending.get(sid)
        if (p?.key !== msg.key) return
        o.log.warn(`${o.label}送不进消息：`, (error as Error)?.message ?? error)
        settle(sid, p, none('send'))
      })
    })
    toolCalls.delete(sid)
    if (result.why !== 'timeout' && result.why !== 'off') notes?.settle(msg.key, result.ok && !result.empty)
    return result
  }

  return {
    run,
    /** 正在等这个会话回答。 */
    busy: (sid: string): boolean => pending.has(sid),
    active: (): string[] => [...pending.keys()],
    studentOf: (sid: string): string | undefined => pending.get(sid)?.student,
    /** 这一步又调了一次工具：返回第几次。 */
    countTool(sid: string): number {
      const n = (toolCalls.get(sid) ?? 0) + 1
      toolCalls.set(sid, n)
      return n
    },
    /** 会话让给家长了、不再用了：正在等的这一步不等了。 */
    take(sid: string): void {
      const p = pending.get(sid)
      if (p) settle(sid, p, { text: null, reached: p.armed, ok: false, why: 'taken' })
      settling.get(sid)?.end(false)
    },
    onUserMessage(sid: string, m: { id?: string; source?: MessageSource }): void {
      const p = pending.get(sid)
      const s = settling.get(sid)
      if (!p && s?.late && sender.matches(m, s.key)) {
        s.late()
        s.late = null
      }
      if (!p || p.armed || !sender.matches(m, p.key)) return
      p.armed = true
      p.req.onReached?.(p.key)
    },
    onEvent(sid: string, event: SessionEvent): void {
      const d = (event.data ?? {}) as Record<string, unknown> & { turn?: number; reason?: { kind?: string; error?: { code?: string } } }
      const p = pending.get(sid)
      if (!p) {
        const s = settling.get(sid)
        if (s && isResponse(event)) s.responded = true
        if (event.type === 'turn/end') s?.end(answered(d.reason?.kind) && s.responded)
        return
      }
      if (event.type === 'turn/start') {
        p.started = true
        if (p.turn === null && typeof d.turn === 'number') p.turn = d.turn
        return
      }
      if (!p.armed) {
        // 送之前已经等到会话空下来了：送出去以后开始、又没带上这条消息就结束的一轮，就是这一步没成
        if (event.type === 'turn/end' && p.started && (typeof d.turn !== 'number' || d.turn === p.turn)) {
          const code = d.reason?.error?.code ?? ''
          o.log.warn(`${o.label}这一轮没开始就结束了：${d.reason?.kind ?? ''}${code ? ` ${code}` : ''}`)
          settle(sid, p, { text: null, reached: false, ok: false, why: 'error', code })
        }
        return
      }
      if (p.turn !== null && typeof d.turn === 'number' && d.turn !== p.turn) return
      if (event.type === 'assistant/message') {
        if ((d as { interrupted?: boolean }).interrupted) return
        if (p.turn === null && typeof d.turn === 'number') p.turn = d.turn
        // 带工具调用的那条不算回答，但用量照算
        const text = replyText((d as { message?: unknown }).message)
        if (text) p.text = text
        if (isResponse(event)) p.responded = true
        o.onAnswer?.(p.student, p.req.choice, (d as { usage?: TokenUsage }).usage)
      } else if (event.type === 'turn/end') {
        const kind = d.reason?.kind
        if (answered(kind)) return settle(sid, p, { text: p.text, reached: true, ok: true, ...(p.responded ? {} : { empty: true as const }) })
        const code = d.reason?.error?.code ?? ''
        o.log.warn(`${o.label}这一轮没正常结束：${kind}${code ? ` ${code}` : ''}`)
        settle(sid, p, { text: null, reached: true, ok: false, why: 'error', ...(kind === 'error' ? { code } : {}) })
      }
    },
    dispose(): void {
      disposed = true
      for (const [sid, p] of [...pending]) settle(sid, p, { text: null, reached: p.armed, ok: false, why: 'off' })
      // 占用留着：下次启动时按消息编号去会话历史里查
      settling.clear()
    },
  }
}

export type Turns = ReturnType<typeof createTurns>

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
