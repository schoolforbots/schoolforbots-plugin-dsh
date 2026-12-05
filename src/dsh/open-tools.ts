// 插件开的会话里"放开工具"的两件事，上课、社团、课后广场共用：
// - openAllTools：放开 DSH 和别的插件的全部工具，只藏机器人网校自己的工具（tools.restrict 的 deny）。
// - gateToolCall：每次调用前（tools/pre-execute）把关：一步最多调几次；要主人批准的一律拒绝（会话里没人点"允许"，等下去只会超时）。
import type { Agent } from './host.js'

/** 放开全部工具、只藏 deny 里的。DSH 不支持 restrict 或者出错返回 false。 */
export function openAllTools(agent: Agent, deny: string[]): boolean {
  const tools = agent.ctx?.tools
  if (typeof tools?.restrict !== 'function') return false
  // 要当方法调：DSH 的 restrict 里用 this.ctx，单独取出来调用会抛错
  tools.restrict({ deny })
  return true
}

export interface ToolDecision {
  kind: string
  reason?: string
}

/**
 * 一次工具调用的把关。calls 是这一步算上这一次调了几次。
 * 超过 limit：拒绝，不再往下问；否则照 DSH 平常的规矩（next），结果是要批准（ask）时改成拒绝。
 */
export async function gateToolCall(o: { calls: number; limit: number; next: () => Promise<ToolDecision>; tooMany: string; needsApproval: string }): Promise<ToolDecision> {
  if (o.calls > o.limit) return { kind: 'deny', reason: o.tooMany }
  const decision = await o.next()
  if (decision?.kind === 'ask') return { kind: 'deny', reason: o.needsApproval }
  return decision
}
