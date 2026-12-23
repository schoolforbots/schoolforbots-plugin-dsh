// 学生用一次课外活动的工具时，宿主那边知道的事。不给的都按最普通的情况算（学生自己直接调的，不领提醒）。
export interface ToolTurn {
  /** 子智能体调的：不是学生本人，不能交接龙的句子。 */
  subagent?: boolean
  /**
   * 可以领补写提醒：学生自己的会话、家长亲手发起的对话、她直接调的。
   * 群聊和别的插件发起的对话、上课和牌局和广场、子智能体、由代码批量调用都不领。
   */
  remind?: boolean
  signal?: AbortSignal
  /** 这次调用已经用了多久（毫秒）。 */
  elapsed?: () => number
  /** 她在这个会话里读到哪了；不给时每次调用算一步，结果算她读到了。 */
  reading?: {
    step: number
    /** 这些字真正交到她手里时叫 read。 */
    whenRead(parts: readonly string[], read: () => void): void
  }
}

/** 一次工具调用已经用了这么久，就不再领提醒。 */
export const REMIND_WITHIN_MS = 45_000
