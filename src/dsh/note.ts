// 放学备注和主会话里的学校状态：机器人的主人亲手开口的那一步附一小段给 AI 看（见 School.noteFor：重要广播、
// 放学备注开着时没讲过的经历、状态开着时此刻在做什么）。每条在每个会话里只附一次。
// 附上之前先占用，那一轮成了、她也真的有回应（写了字或者调用了工具）才算说过；没成就放开，下次再附。这里出任何错，那一轮都照常进行，只是不附。
// 转发插件转进来的消息（比如 QQ 群）不触发；学校的会话不附（app.ts 的 noteSource）。
// 写法照 DSH 自带的 time-context：在 agent/pre-step 里先 await next()，再在消息后面追加一条，不改系统提示词（不破坏缓存），
// 不 prepend、不拒绝、不替换别人的消息——别的人格和记忆插件照常工作。
import { randomUUID } from 'node:crypto'
import type { Attached } from '../core/notes.js'
import { answered, isResponse } from './history.js'
import { isOwnerTyped, type DshContext, type Logger, type PreStepDecision, type PreStepPayload, type UserMessage } from './host.js'

/** DSH 的约定：插件写进会话的消息，来源用 plugin:<插件名>。 */
export const NOTE_KIND = 'plugin:schoolforbots'

export interface NoteSource {
  /** 取备注以前先调：上次附了没等到结果的，去会话历史里查清楚。 */
  prepareNote(session: string): Promise<void>
  /** 这个会话现在该附的备注（开关关着、没有新东西都返回 null）。 */
  noteFor(session: string): Attached | null
}

/** 这一步是不是机器人的主人亲手开口：看这一步认领到的输入（next() 可能在最后追加 runtime-context，不能只看最后一条）。 */
export function ownerSpoke(payload: PreStepPayload | undefined, decision: Extract<PreStepDecision, { kind: 'enter' }>): boolean {
  const claimed = Array.isArray(payload?.messages) ? payload!.messages : decision.messages
  return claimed.some((m) => isOwnerTyped(m?.source))
}

export function attachNote(ctx: DshContext, src: NoteSource, log: Logger): void {
  // 每个会话里附了、那一轮还没结束的
  const pending = new Map<string, { ref: string; note: Attached; responded: boolean }[]>()

  ctx.on('session/event', (session: { id?: string }, event: { type?: string; data?: { reason?: { kind?: string } } }) => {
    const sid = String(session?.id ?? '')
    const list = pending.get(sid)
    if (!list || !event) return
    if (isResponse(event)) for (const x of list) x.responded = true
    if (event.type !== 'turn/end') return
    pending.delete(sid)
    const ok = answered(event.data?.reason?.kind)
    for (const { ref, note, responded } of list) {
      try {
        note.settle(ref, ok && responded)
      } catch (error) {
        log.debug?.('记放学备注的结果出错：', (error as Error)?.message)
      }
    }
  })

  ctx.on('agent/pre-step', async (payload: PreStepPayload, next: () => Promise<PreStepDecision>) => {
    const decision = await next()
    try {
      if (!decision || decision.kind !== 'enter' || payload?.signal?.aborted || payload?.step !== 1) return decision
      const sid = String(payload.agent?.session?.id ?? payload.agent?.id ?? '')
      if (!sid || !ownerSpoke(payload, decision)) return decision
      await src.prepareNote(sid)
      if (payload.signal?.aborted) return decision
      const note = src.noteFor(sid)
      if (!note?.text) return decision
      const message: UserMessage = {
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: note.text }],
        source: { kind: NOTE_KIND, form: 'snapshot', sections: [{ name: 'schoolforbots', text: note.text }] },
      }
      if (!note.claim(message.id)) return decision
      pending.set(sid, [...(pending.get(sid) ?? []), { ref: message.id, note, responded: false }])
      return { ...decision, messages: [...decision.messages, message] }
    } catch (error) {
      log.debug?.('附放学备注出错（这一轮不附）：', (error as Error)?.message)
      return decision
    }
  })
}
