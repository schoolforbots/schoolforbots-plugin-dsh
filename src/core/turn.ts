// 请学生想一步（说一句话、出一手牌、写一段小结）的结果。三种"没说话"要分清：
// 她明确选择不说；交给她了但没答上来（超时、出错、空的、被打断）；根本没交到她那里（会话打不开、排队等到超时、没写进会话）。

export interface StepResult {
  /** 她的回答，可能是空的；没答上来是 null。 */
  text: string | null
  /** 这一步交到她那里了没有：写进了她的会话历史。 */
  reached: boolean
  /** 这一轮成了，可是她一个字没写、也没调用工具：这一步附上的、正文里要告诉她的事都不算告诉过。 */
  empty?: true
}

/** 宿主可以只给一句话（答上来了）或者 null（交给她了，没答上来）。 */
export type StepReply = StepResult | string | null

export function stepOf(r: StepReply | undefined): StepResult {
  if (typeof r === 'string') return { text: r, reached: true }
  return r ?? { text: null, reached: true }
}

/** 没交到她那里。 */
export const UNTOLD = '插件没有转交给你'

/** 没说话时在记录里怎么写。choseSilence：她回了话，但选了不说。 */
export function unsaid(r: StepResult, choseSilence: boolean): '你选择不说' | '你没有回答' | typeof UNTOLD {
  if (!r.reached) return UNTOLD
  return choseSilence ? '你选择不说' : '你没有回答'
}
