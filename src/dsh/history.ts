// 查 DSH 的会话历史：一条插件送的（或者附上的）消息写进去了没有、那一轮模型答完了没有、家长最早什么时候说过话。
// 开着的会话直接看（session.snapshotEvents），关着的从存档里读（ctx.sessionPersistence），不唤醒会话。
import type { SessionHistory, TurnOutcome } from '../core/notes.js'
import { isOwnerTyped, isSchoolRpc, service, type Agent, type DshContext, type MessageSource } from './host.js'

export interface StoredEvent {
  type: string
  /** 在会话历史里的位置，从 0 起。 */
  seq?: number
  /** 毫秒。 */
  time?: number
  data?: Record<string, unknown>
  /** 模型看得到的事件才有：接在上下文最后，或者换掉上下文里的一段（压缩、清空、改写系统提示词）。 */
  surfaceOp?: 'append' | { op: 'replace'; startSeq: number; endSeq: number }
}

/**
 * 还在模型上下文里的事件，按上下文里的顺序。会话历史只加不删，压缩掉的也还在历史里，要照 DSH 的规则（session/surface 的 foldSurface）
 * 一条条算：replace 的那条占下 startSeq 到 endSeq 那一段的位置。
 */
export function inContext(events: readonly StoredEvent[]): StoredEvent[] {
  const nodes: { seq: number; e: StoredEvent }[] = []
  for (const [i, e] of events.entries()) {
    const op = e.surfaceOp ?? (e.type === 'user/message' || e.type === 'system/message' ? 'append' : undefined)
    if (!op) continue
    const node = { seq: e.seq ?? i, e }
    const from = op === 'append' ? -1 : nodes.findIndex((n) => n.seq === op.startSeq)
    const to = op === 'append' ? -1 : nodes.findIndex((n) => n.seq === op.endSeq)
    if (from >= 0 && to >= from) nodes.splice(from, to - from + 1, node)
    else nodes.push(node)
  }
  return nodes.map((n) => n.e)
}

/** 宿主判定这一轮成了：说完了，或者说到长度上限。她有没有真的回应要另外看（responded）。 */
export const answered = (kind: string | undefined): boolean => !kind || kind === 'completed' || kind === 'max-tokens'

/**
 * 这一条 assistant 消息里她有没有真的回应：写了字，或者调用了工具。
 * 什么都没写、只有思考过程、到了长度上限却一个字没写的，都不算：这一轮附上的事当成没告诉过，下次再附。
 */
export function responded(message: unknown): boolean {
  const content = (message as { content?: unknown } | undefined)?.content
  if (typeof content === 'string') return !!content.trim()
  if (!Array.isArray(content)) return false
  return content.some((b: { type?: string; text?: unknown } | null) => b?.type === 'tool-call' || b?.type === 'tool_use' || (b?.type === 'text' && typeof b.text === 'string' && !!b.text.trim()))
}

/** 会话事件是不是她的一次回应（被打断的不算）。 */
export const isResponse = (e: { type?: string; data?: unknown }): boolean => {
  const d = (e.data ?? {}) as { interrupted?: boolean; message?: unknown }
  return e.type === 'assistant/message' && !d.interrupted && responded(d.message)
}

const messageOf = (e: StoredEvent): { id?: string; source?: MessageSource } | null => {
  if (e.type !== 'user/message') return null
  const d = (e.data ?? {}) as { message?: unknown }
  return (d.message ?? d) as { id?: string; source?: MessageSource }
}

/** 历史里有没有这条消息（消息编号，或者插件起的 rpcId）：返回位置，没有是 -1。 */
export function findMessage(events: readonly StoredEvent[], ref: string): number {
  return events.findIndex((e) => {
    const m = messageOf(e)
    return !!m && (m.id === ref || m.source?.rpcId === ref)
  })
}

/**
 * 这个会话是不是学生自己的私聊。谁发起的这一轮都一样看，家长亲手说话的那一轮也是。
 * 有别人（带 principal 的来源）说过话的不是，压缩掉了、重启过也算说过。是她的主会话、家长亲手在里面说过话、只有 DSH 的定时任务在里面说话的，才算。
 */
export function ownChat(events: readonly StoredEvent[], home: boolean): boolean {
  const from = events.flatMap((e) => messageOf(e)?.source ?? []).filter((s) => (s as { form?: unknown }).form !== 'snapshot' && !isSchoolRpc(s))
  if (from.some((s) => s.principal)) return false
  if (home || from.some(isOwnerTyped)) return true
  return from.some((s) => s.kind === 'schedule') && !from.some((s) => s.kind === 'user' || (s.kind.startsWith('plugin:') && s.kind !== 'plugin:schoolforbots'))
}

export function createHistory(ctx: DshContext): SessionHistory & { has(session: string, ref: string): Promise<boolean>; ownChat(session: string, home: boolean): Promise<boolean> } {
  const live = (sid: string): Agent | undefined => ctx.agents?.get?.(sid)

  async function events(sid: string): Promise<readonly StoredEvent[] | null> {
    const session = live(sid)?.session as { snapshotEvents?: () => readonly StoredEvent[] } | undefined
    if (typeof session?.snapshotEvents === 'function') return session.snapshotEvents()
    const store = service<{ open?(id: string, access: 'read'): Promise<{ read(): Promise<{ events: readonly StoredEvent[] }>; close?(): Promise<unknown> }> }>(ctx, 'sessionPersistence')
    if (typeof store?.open !== 'function') return null
    try {
      const handle = await store.open(sid, 'read')
      try {
        return (await handle.read()).events
      } finally {
        await handle.close?.()
      }
    } catch {
      return null
    }
  }

  return {
    async outcome(session, ref): Promise<TurnOutcome> {
      const list = await events(session)
      const at = list ? findMessage(list, ref) : -1
      if (!list || at < 0) return 'none'
      const after = list.slice(at + 1)
      const end = after.findIndex((e) => e.type === 'turn/end')
      if (end >= 0) return answered((after[end]!.data?.reason as { kind?: string } | undefined)?.kind) && after.slice(0, end).some(isResponse) ? 'ok' : 'failed'
      return live(session)?.status === 'running' ? 'running' : 'failed'
    },
    async ownChat(session, home) {
      const list = await events(session)
      return !!list && ownChat(list, home)
    },
    async has(session, ref) {
      const list = await events(session)
      return !!list && findMessage(list, ref) >= 0
    },
    async firstOwnerWord(session) {
      const first = (await events(session))?.find((e) => isOwnerTyped(messageOf(e)?.source))
      return typeof first?.time === 'number' ? first.time : null
    },
    async inherited(session) {
      if (!live(session)?.session?.header?.isSeeded) return null
      const ids = ((await events(session)) ?? []).map((e) => messageOf(e)?.id).filter((x): x is string => !!x)
      return new Set(ids)
    },
  }
}
