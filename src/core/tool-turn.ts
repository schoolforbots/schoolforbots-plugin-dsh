// 学生用一次课外活动的工具时，宿主那边知道的事。不给的都按最普通的情况算（学生自己直接调的，不领提醒）。
import type { PresenceLack } from './makeup.js'

export interface ToolTurn {
  /** 子智能体调的：不是学生本人，不能交接龙的句子。 */
  subagent?: boolean
  /**
   * 可以领补写提醒：她自己的私聊里、她直接调的，家长亲手说话、定时任务、别的插件发起的都行。
   * 群聊（家长在群里亲手说话也算）、上课和牌局和广场、子智能体、由代码批量调用都不领。办成了一件事、要领的时候才问。
   */
  remind?: () => Promise<boolean>
  /** 核对这一轮有没有带上这个学生（aiId）本人的人格和记忆。不抛错。 */
  check?: (student: string) => Promise<PresenceLack>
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
