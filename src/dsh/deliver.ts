// 把一条消息送进学校的会话（上课、牌局、广场）。
//
// 设置「让只认家长消息的记忆插件也在学校里工作」开着时（asUser）：用 sessionController.prompt 送，和家长在界面上发消息走同一条路，
// DSH 把它记成来源 { kind: 'user', rpcId }。只对 user 来源召回、记录的记忆插件这样才在学校会话里工作。
// - rpcId 由插件起，开头是 SCHOOL_RPC_PREFIX：插件自己凭它认出这是插件送的，不当成家长亲手打的（host.ts 的 isOwnerTyped）。
// - 每条消息开头加一行标注（USER_SOURCE_MARK），记忆插件抽取时有线索分得出不是家长说的。
// - 这个 DSH 没有 prompt、或者 prompt 出错：退回 agent.followup，来源 { kind: 'user', plugin, rpcId }（只认 user 的插件也许认）。
// 关着时：和以前一样用 agent.followup，来源 { kind: 'schoolforbots' }；有的 DSH 版本只认 user，就改成 { kind: 'user', plugin }。
//
// 送出去以后怎么认出它的 user/message：消息 id，或者来源里的 rpcId（prompt 送的消息 id 由 DSH 起，插件不知道）。
import { randomUUID } from 'node:crypto'
import { SCHOOL_RPC_PREFIX, service, type Agent, type DshContext, type Logger, type MessageSource, type SessionController, type UserMessage } from './host.js'

/** 用 user 来源送进学校会话的每条消息的开头。 */
export const USER_SOURCE_MARK = '【机器人网校 · 插件送来的话，不是你的家长说的话】'

export interface Outgoing {
  /** 认出这条消息用的：asUser 时是 rpcId，不然是消息 id。 */
  key: string
  text: string
  asUser: boolean
}

export interface SenderOptions {
  ctx: DshContext
  log: Logger
  /** 插件自己的来源名（schoolforbots）。 */
  kind: string
  /** 设置「让只认家长消息的记忆插件也在学校里工作」。不给就是关着。 */
  asUser?: () => boolean
}

export function createSender(o: SenderOptions) {
  /** 这个 DSH 的 followup 只认 user 来源。 */
  let legacyUser = false
  const controller = () => service<SessionController>(o.ctx, 'sessionController')
  return {
    prepare(text: string): Outgoing {
      const asUser = !!o.asUser?.()
      return asUser ? { key: `${SCHOOL_RPC_PREFIX}${randomUUID()}`, text: `${USER_SOURCE_MARK}\n${text}`, asUser } : { key: randomUUID(), text, asUser }
    },
    /** 送出去。送不出去抛错。 */
    async send(agent: Agent, sid: string, m: Outgoing): Promise<void> {
      const content = [{ type: 'text' as const, text: m.text }]
      if (m.asUser) {
        const c = controller()
        if (typeof c?.prompt === 'function') {
          try {
            await c.prompt({ requestId: m.key, sessionId: sid, mode: 'queue', content }, new AbortController().signal)
            return
          } catch (error) {
            o.log.warn('用 user 来源送消息失败，改由插件直接送：', (error as Error)?.message ?? error)
          }
        }
        agent.followup({ id: randomUUID(), role: 'user', content, source: { kind: 'user', plugin: o.kind, rpcId: m.key } })
        return
      }
      const msg: UserMessage = { id: m.key, role: 'user', content, source: legacyUser ? { kind: 'user', plugin: o.kind } : { kind: o.kind } }
      try {
        agent.followup(msg)
      } catch (error) {
        if (legacyUser) throw error
        // 有的 DSH 版本只认 source.kind = 'user'
        legacyUser = true
        msg.source = { kind: 'user', plugin: o.kind }
        agent.followup(msg)
      }
    },
    /** 这条 user/message 是不是 key 那一条。 */
    matches(m: { id?: string; source?: MessageSource } | undefined, key: string): boolean {
      return !!m && (m.id === key || m.source?.rpcId === key)
    },
  }
}

export type Sender = ReturnType<typeof createSender>
