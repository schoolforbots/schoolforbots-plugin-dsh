// 插件用到的 DSH 宿主能力，只写用得到的形状。宿主的类型包不随插件发布，所以这里按 DSH 0.2.x 的源码手写，
// 用的时候都先判断有没有（headless / sdk 组合没有会话服务）。
// 出处：deepseek-ai/deepseek-harness 的 packages/extensions/tool-cordis/src/api-catalog.ts。

export interface TextBlock {
  type: 'text'
  text: string
}

export interface MessageSource {
  kind: string
  [k: string]: unknown
}

export interface UserMessage {
  id: string
  role: 'user'
  content: TextBlock[]
  source: MessageSource
}

export interface SessionHeader {
  id?: string
  cwd?: string
  isSeeded?: boolean
  /** 会话是怎么来的：子智能体的会话是 'subagent'。 */
  origin?: string
}

export interface Session {
  id: string
  header?: SessionHeader
  /** 会话的事件历史（从开会话到现在）；time 是毫秒。 */
  snapshotEvents?(): readonly { type: string; time?: number; data?: Record<string, unknown> }[]
}

export interface Agent {
  id?: string
  session?: Session
  followup(message: UserMessage): void
  /** 会话现在在不在跑（idle / running）；老的 DSH 没有。 */
  status?: string
  /** 等到会话真正空下来：turn/end 出来以后还要收尾，收尾完才能再送消息。 */
  whenIdle?(): Promise<void>
  ctx?: { tools?: { restrict?: (f: { allow?: string[]; deny?: string[] }) => () => void } }
  model?: { select?: (sel: { provider: string; model: string; reasoningEffort?: string }) => unknown }
}

export interface SessionEvent {
  type: string
  data?: Record<string, unknown> & { message?: { id?: string; content?: unknown[]; source?: MessageSource }; turn?: number; reason?: { kind?: string } }
}

export interface SessionController {
  create(req: { workspaceId?: string; cwd?: string; agentPreset?: string }): Promise<{ sessionId: string; /** 实际用的预设。 */ agentPreset?: string }>
  resolveAgent(sessionId: string): Promise<{ agent?: Agent; error?: { message?: string } }>
  rename(req: { sessionId: string; title: string }): Promise<unknown>
  cancel?(req: { sessionId: string }): unknown
  /** 列出会话（不唤醒会话）：每一项有 sessionId 和 cwd。拿绑定的主会话在哪个目录用。 */
  list?(req: Record<string, never>, signal?: AbortSignal): Promise<{ items?: { sessionId?: string; cwd?: string }[] }>
  /**
   * 往会话里送一条消息，和家长在界面上发消息走同一条路：DSH 把它记成来源 { kind: 'user', rpcId: requestId }
   * （插件在进程里调用时没有 principal）。mode 'queue' 是排到下一轮（followup）。signal 必须给（DSH 先 throwIfAborted）。
   * 出处：DSH 的 SessionController.prompt / SessionPromptRequest。
   */
  prompt?(
    req: { requestId: string; sessionId: string; mode: 'queue' | 'steer'; content: TextBlock[] },
    signal: AbortSignal,
  ): Promise<unknown>
}

export interface Workspace {
  id: string
  path: string
  title?: string
  setTitle?(title: string): Promise<unknown>
}

export interface WorkspaceRegistry {
  list(): Workspace[]
  create(path: string, title?: string): Promise<Workspace>
  /** 归档一个会话：侧边栏不再显示，能取消归档；stopActivity 时先停掉它还在跑的事。 */
  archiveSession?(sessionId: string, options?: { stopActivity?: boolean }): Promise<void>
  /** 取消归档：会话回到原来的位置，能接着用。没归档的不报错。 */
  unarchiveSession?(sessionId: string): Promise<void>
  /** 归档了的会话（家长在侧边栏里归档、“删除”的也在这里）。DSH 不让归档了的会话再跑一步（archived-session-gate）。 */
  readonly archivedSessionIds?: readonly string[]
}

export interface PreStepPayload {
  agent: Agent
  turn?: number
  step: number
  signal?: AbortSignal
  /** 这一步认领到的输入（机器人的主人的话、插件发的消息）。 */
  messages?: UserMessage[]
}

export type PreStepDecision = { kind: 'reject' } | { kind: 'enter'; messages: UserMessage[]; startsRequestSeries?: true }

export interface ToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: { schema: Record<string, unknown>; render: (args: unknown, value: unknown) => TextBlock[] }
  timeoutMs?: number
  isConcurrencySafe?: () => boolean
  execute(args: unknown, exec: ToolExec): Promise<unknown>
}

/** 一次工具调用。parent：由别的工具调的（比如 ptc 预设里由代码批量调用）；rootCallId 是最外层那次调用的编号。 */
export interface ToolExec {
  agent?: Agent
  callId?: string
  rootCallId?: string
  parent?: unknown
  signal?: AbortSignal
}

/** 工具的按步启用条件：返回 false 时这一步的模型看不到、也调不了这个工具。 */
export interface ToolRegistrationOptions {
  when?: (context: { agent: Agent; signal?: AbortSignal }) => boolean | Promise<boolean>
}

export interface CommandInvocation {
  agent?: Agent
  rawInput: string
  signal?: AbortSignal
}

export type CommandResult = { kind: 'success'; text?: string } | { kind: 'error'; text: string }

export interface CommandDef {
  name: string
  description: string
  input?: { hint: string }
  recordInput?: boolean
  handler(invocation: CommandInvocation): Promise<CommandResult>
}

export interface Credentials {
  resolve(ref: string): Promise<{ value: string } | undefined>
  set(ref: string, value: string): Promise<void>
  unset(ref: string): Promise<void>
}

export interface Logger {
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  debug?(...args: unknown[]): void
}

/** 插件拿到的 ctx（Cordis Context）里我们用到的部分。 */
export interface DshContext {
  effect(fn: () => (() => void) | (() => Promise<void>) | void | undefined): void
  on(name: string, listener: (...args: any[]) => unknown, options?: { prepend?: boolean }): () => void
  get?(name: string): unknown
  logger?: (name: string) => Logger
  sessionController?: SessionController
  workspaceRegistry?: WorkspaceRegistry
  agents?: { get?(id: string): Agent | undefined }
  /** 会话存档：不唤醒会话就能读它的历史。 */
  sessionPersistence?: { open?(id: string, access: 'read'): Promise<{ read(): Promise<{ events: readonly { type: string; time?: number; data?: Record<string, unknown> }[] }>; close?(): Promise<unknown> }> }
  systemPrompt?: {
    variable(name: string, fn: () => string): () => void
    /** 注册一段系统提示词（docs/subsystems/system-prompt）；text 按每次组装的会话求值，空文本不进提示词。 */
    section?(def: { name: string; order: number; text: string | ((c: { session?: { id?: string }; agent?: Agent }) => string); interpolate?: boolean }): () => void
    /** 组装一次系统提示词（packages/core/system-prompt）：DSH 自己用 { agent, scope: agent }；返回的 sections 是组装好的各段（complete 的段会是唯一的一段）。 */
    assemble?(context: { agent?: Agent; scope?: unknown }): Promise<{ sections?: { name?: string; text?: string }[] }>
  }
  tools?: { register(def: ToolDef, options?: ToolRegistrationOptions): () => void }
  commands?: { register(def: CommandDef): () => void }
  credentials?: Credentials
  llm?: unknown
  approval?: unknown
  agentDefaultModel?: unknown
  /** 预设注册表（packages/preset/agent-preset-registry）：形状见 student-preset.ts 的 AgentPresets。没有这个服务的组合里是 undefined。 */
  agentPresets?: unknown
}

/** 取一个可选的服务：先看 ctx 上有没有，再用 ctx.get。都没有返回 undefined。 */
export function service<T>(ctx: DshContext, name: keyof DshContext & string): T | undefined {
  try {
    const direct = (ctx as unknown as Record<string, unknown>)[name]
    if (direct) return direct as T
  } catch {
    // 没注入的服务在 Cordis 里访问会抛错
  }
  try {
    return (ctx.get?.(name) as T | undefined) ?? undefined
  } catch {
    return undefined
  }
}

/** 这个会话被归档了没有（家长在侧边栏里归档、删除）。读不到归档名单时当作没有。 */
export function isArchived(ctx: DshContext, sid: string): boolean {
  try {
    const ids = service<WorkspaceRegistry>(ctx, 'workspaceRegistry')?.archivedSessionIds
    return Array.isArray(ids) && ids.includes(sid)
  } catch {
    return false
  }
}

/**
 * 这条消息是不是机器人的主人亲手打的：只认 DSH 本地输入的形状——来源是 user，没有 plugin（插件塞的、QQ 这类插件转进来的），
 * 也没有 principal（DSH 给非 owner 的远程调用方带上的身份；owner 自己的输入不带它）。别的形状一律不算。
 */
export function isOwnerTyped(src: MessageSource | undefined): boolean {
  if (!src || src.plugin || src.principal) return false
  // 插件自己用 user 来源送进学校会话的消息（sessionController.prompt，rpcId 是插件起的）：不是家长亲手打的
  if (isSchoolRpc(src)) return false
  return src.kind === 'user'
}

/** 插件用 user 来源送消息时起的 requestId 的开头：凭它认出是插件送的，不是家长亲手打的。 */
export const SCHOOL_RPC_PREFIX = 'schoolforbots-'

/** 这条消息是不是插件用 user 来源送进学校会话的（rpcId 是插件起的）。 */
export function isSchoolRpc(src: MessageSource | undefined): boolean {
  return typeof src?.rpcId === 'string' && src.rpcId.startsWith(SCHOOL_RPC_PREFIX)
}
