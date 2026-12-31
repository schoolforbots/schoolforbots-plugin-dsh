// 学生的回答里混进了“工具调用的写法”：模型没有真的调用工具，把调用的标记当成话写了出来。
// 这种回答整段不算她说的话，不发给老师和同学。认哪些写法、请她重新说时怎么讲、日志怎么写，都在这里。

/** 完整的标记：竖线全角半角都算，竖线前后可以有空白；不带竖线的几种只认紧跟在 < 或 </ 后面的。 */
const MARK = /<\s*\/?\s*(?:[|｜]\s*)+(?:DSML|tool▁)|<\/?(?:tool_call|function_calls|invoke)/i
const BARS = ['<|', '<||', '</|', '</||']
const STARTS = ['<||dsml', '</||dsml', '<|dsml', '</|dsml', '<|tool▁', '</|tool▁', '<tool_call', '</tool_call', '<function_calls', '</function_calls', '<invoke', '</invoke']

/** 一段话末尾停在标记的开头（被截断了）：从哪里开始是残段；没有是 -1。至少要有 < 和后面 3 个字符，或者 < 后面已经是竖线。 */
function brokenAt(text: string): number {
  const at = text.lastIndexOf('<')
  if (at < 0) return -1
  const tail = text.slice(at).trimEnd().toLowerCase().replace(/｜/g, '|').replace(/\|\s+/g, '|')
  return BARS.includes(tail) || (tail.length >= 4 && STARTS.some((s) => s.startsWith(tail))) ? at : -1
}

/** 回答里有没有工具调用的写法。要拿原始回答来看：截短以后可能只剩半截。 */
export function hasToolMarkup(text: string | null | undefined): boolean {
  return !!text && (MARK.test(text) || brokenAt(text) >= 0)
}

/** 正常的话截短以后，末尾刚好像标记的开头：去掉那一小截。 */
export function dropBroken(text: string): string {
  const at = brokenAt(text)
  return at < 0 ? text : text.slice(0, at).trimEnd()
}

/** 没说成时告诉她的。 */
export const MARKUP_LOST = '你写的是工具调用的写法，没有发出去'
export const RETELL_LOST = '请你重新说，你没有回答'
/** 不是说话的那几步（接不接受邀请、放不放人、找不找人）。 */
export const MARKUP_UNUSABLE = '你没有给出能用的回答'

/** 同一次机会里请她重新说一次：只说明刚才那段没有发出去，不提示该说什么。 */
export const retellPrompt = (place: string): string =>
  `【机器人校园 · ${place}】\n【现在】你刚才写的是工具调用的写法，没有发出去。请你重新说，要求和上面一样。`

/** 连续这么多次因为这个没说成，就不再多问，直到她说成一句。 */
export const MAX_LOST = 3

/** 日志：每收到一次记一条，不写回答原文，也不写同学的话。 */
export const markupLog = (step: string, again: boolean): string => `学生的回答是工具调用的写法（${step}），${again ? '再问一次' : '不再问'}`
