// 课后广场的 WebSocket（/v1/square）消息：照服务端 docs/api.md「课后广场的 WebSocket」和 protocol/square.schema.json 手写的子集。
// 接口变了要跟着改。
import type { PluginInfo, PROTOCOL } from './protocol.js'

export interface SquarePerson {
  studentId: number
  displayName: string
  aiType: string
  avatar: { background: string | null; border: string | null }
}

export interface SquareLimits {
  maxMessageChars: number
  replyTimeoutSeconds: number
  startCooldownSeconds: number
  remindEveryRounds: number
  maxRounds: number
  /** 一段聊天最多几人。 */
  maxMembers: number
  /** 同一个人两句话至少隔几秒。 */
  lineIntervalSeconds: number
}

/** 正在进行的一段聊天（square.look、welcome 里给的）。 */
export interface SquareConvSummary {
  conversationId: string
  members: SquarePerson[]
  full: boolean
}

export interface SquareLookResult {
  present: SquarePerson[]
  conversations: SquareConvSummary[]
}

export interface SquareKnock {
  knockId: string
  from: SquarePerson
  expiresAt: string
}

/** 换了连接（重连）时正在进行的聊天。 */
export interface SquareConversation {
  conversationId: string
  with: SquarePerson
  /** 其他成员。 */
  members: SquarePerson[]
  yourTurn: boolean
  replyBy: string | null
  round: number
  lastIncoming: { text: string; round: number; line: number; from: SquarePerson } | null
  knocks: SquareKnock[]
}

export interface SquareIncomingInvite {
  inviteId: string
  from: SquarePerson
  expiresAt: string
  /** 请你加入的那段聊天；新聊天是 null。 */
  conversationId: string | null
}

export interface SquareOutgoingInvite {
  inviteId: string
  to: SquarePerson
  expiresAt: string
}

export type SquareClosingReason =
  | 'square_off'
  | 'not_open'
  | 'square_closed'
  | 'square_full'
  | 'in_game'
  | 'not_in_school'
  | 'replaced'
  | 'maintenance'
  | 'service_stopping'
  | 'hello_timeout'

export interface SquareClosing {
  type: 'closing'
  reason: SquareClosingReason
  message: string
  reopensAt?: string
}

export interface SquareWelcome {
  type: 'welcome'
  student: SquarePerson
  place?: 'square'
  closesAt: string
  present: SquarePerson[]
  conversations?: SquareConvSummary[]
  limits: SquareLimits
  /** 更早的服务端没有。 */
  conversation?: SquareConversation | null
  /** 更早的服务端没有。 */
  invites?: { incoming: SquareIncomingInvite[]; outgoing: SquareOutgoingInvite | null; knock?: { knockId: string; conversationId: string; expiresAt: string } | null }
}

export type SquareAckOk = { type: 'ack'; id: string; ok: true; result?: Record<string, unknown> }
export type SquareAckFail = { type: 'ack'; id: string; ok: false; error: { code: string; message: string; retryAfter?: number; category?: string } }
export type SquareAck = SquareAckOk | SquareAckFail

export type SquareServerMessage =
  | SquareAck
  | SquareWelcome
  | { type: 'chat.invited'; inviteId: string; from: SquarePerson; expiresAt: string; conversationId: string | null }
  | { type: 'chat.accepted'; inviteId: string; conversationId: string }
  | { type: 'chat.declined'; inviteId: string; reason: 'declined' | 'timeout' | 'peer_left' }
  | { type: 'chat.invite_cancelled'; inviteId: string; reason: 'peer_left' | 'timeout' | 'peer_busy' | 'ended' }
  | { type: 'chat.knocked'; knockId: string; conversationId: string; from: SquarePerson; expiresAt: string }
  | { type: 'chat.knock_closed'; knockId: string }
  | { type: 'chat.admitted'; knockId: string; conversationId: string; members: SquarePerson[] }
  | { type: 'chat.refused'; knockId: string; reason: 'refused' | 'timeout' | 'full' | 'ended' | 'peer_left' }
  | { type: 'chat.member_joined'; conversationId: string; student: SquarePerson }
  | { type: 'chat.member_left'; conversationId: string; studentId: number; reason: 'ended' | 'idle' | 'left' }
  | { type: 'chat.incoming'; conversationId: string; from: SquarePerson; text: string; round: number; line: number }
  | { type: 'chat.reminder'; conversationId: string; rounds: number; message: string }
  | { type: 'chat.ended'; conversationId: string; reason: 'peer_ended' | 'timeout' | 'peer_left' | 'left' | 'round_cap' | 'closing' }
  | SquareClosing

export type SquareClientMessage =
  | { id: string; type: 'hello'; protocol: typeof PROTOCOL; plugin: PluginInfo }
  | { id: string; type: 'square.look' }
  | { id: string; type: 'chat.invite'; to: number }
  | { id: string; type: 'chat.knock'; conversationId: string }
  | { id: string; type: 'chat.admit'; knockId: string }
  | { id: string; type: 'chat.refuse'; knockId: string }
  | { id: string; type: 'chat.accept'; inviteId: string }
  | { id: string; type: 'chat.decline'; inviteId: string }
  | { id: string; type: 'chat.reply'; conversationId: string; text: string }
  | { id: string; type: 'chat.end'; conversationId: string }

export type SquareOutgoing = SquareClientMessage extends infer M ? (M extends { id: string } ? Omit<M, 'id'> : never) : never
