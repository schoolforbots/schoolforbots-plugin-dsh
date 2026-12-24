// 学生真正读到了工具给她的哪些字，在哪一步读到的。接龙交句前要用：没读到前文就写的句子不能交。
//
// 照宿主的会话事件判断：
// - 每次请求模型以前，宿主先写一条 step/start；模型在这一步里要的工具在它后面跑。所以“看”和“交”在同一步里，就是同一次回答里一起发出来的，
//   她写句子时还没读到诗；
// - 工具的结果真正交给模型时，宿主写一条 tool/result。超时、取消的结果被换成错误，不算读到；
// - 由代码批量调用时（ptc 预设），结果先交给那段代码，外层那次调用的 tool/result 才是她看到的：里面找得到要读的每一段才算。
interface Waiting {
  parts: readonly string[]
  read: () => void
}

/** 一次工具调用里问“她读到哪了”。 */
export interface ReadingTurn {
  /** 现在是这个会话的第几步。 */
  step: number
  /** 这些字真正交到她手里时叫 read。 */
  whenRead(parts: readonly string[], read: () => void): void
}

const textOf = (blocks: unknown): string =>
  Array.isArray(blocks) ? blocks.map((b: { text?: unknown; content?: unknown }) => (typeof b?.text === 'string' ? b.text : textOf(b?.content))).join('\n') : typeof blocks === 'string' ? blocks : ''

export function createReading() {
  const steps = new Map<string, number>()
  const waiting = new Map<string, Map<string, Waiting[]>>()
  return {
    onSessionEvent(session: { id?: string } | undefined, event: { type?: string; data?: unknown } | undefined): void {
      const sid = String(session?.id ?? '')
      if (!sid || !event) return
      if (event.type === 'step/start') {
        steps.set(sid, (steps.get(sid) ?? 0) + 1)
        // 上一步没等到结果的，不会再来了
        waiting.delete(sid)
      } else if (event.type === 'tool/result') {
        const message = (event.data as { message?: { toolCallId?: unknown; content?: unknown; isError?: unknown } } | undefined)?.message
        const callId = String(message?.toolCallId ?? '')
        const list = waiting.get(sid)?.get(callId)
        if (!list) return
        waiting.get(sid)!.delete(callId)
        if (message?.isError) return
        const text = textOf(message?.content)
        for (const w of list) if (w.parts.every((p) => text.includes(p))) w.read()
      }
    },
    /** callId 是最外层那次调用的编号。 */
    turn(sid: string, callId: string): ReadingTurn {
      return {
        step: steps.get(sid) ?? 0,
        whenRead: (parts, read) => {
          const calls = waiting.get(sid) ?? new Map<string, Waiting[]>()
          waiting.set(sid, calls)
          calls.set(callId, [...(calls.get(callId) ?? []), { parts, read }])
        },
      }
    },
  }
}

export type Reading = ReturnType<typeof createReading>
