// 查 DSH 的会话历史：一条插件送的（或者附上的）消息写进去了没有、那一轮模型答完了没有、家长最早什么时候说过话。
// 开着的会话直接看（session.snapshotEvents），关着的从存档里读（ctx.sessionPersistence），不唤醒会话。
import type { SessionHistory, TurnOutcome } from '../core/notes.js'
import { isOwnerTyped, service, type Agent, type DshContext, type MessageSource } from './host.js'

export interface StoredEvent {
  type: string
  /** 毫秒。 */
  time?: number
  data?: Record<string, unknown>
}

/** 这一轮算模型正常回答了：说完了，或者说到长度上限。 */
export const answered = (kind: string | undefined): boolean => !kind || kind === 'completed' || kind === 'max-tokens'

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

export function createHistory(ctx: DshContext): SessionHistory & { has(session: string, ref: string): Promise<boolean> } {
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
      const end = list.slice(at + 1).find((e) => e.type === 'turn/end')
      if (end) return answered((end.data?.reason as { kind?: string } | undefined)?.kind) ? 'ok' : 'failed'
      return live(session)?.status === 'running' ? 'running' : 'failed'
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
