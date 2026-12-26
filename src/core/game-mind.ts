// 斗地主每局一个会话：牌桌（club-table.ts）在赛前、每一步、赛后找"牌局会话"，
// 会话由宿主开（DSH 在单独的工作区里开，一局一个）。宿主没有、会话开不了、来不及时这一步没有回答，牌桌按规则代出，保证牌局能继续。
//
// 牌桌只管什么时候问、给多少时间；会话怎么开、换、归档，工具按阶段放开哪些，都是宿主的事。

import { dropBroken, hasToolMarkup } from './markup.js'
import { cutText } from './student-number.js'
import type { StepReply } from './turn.js'

/** 她这一局里由别人代出的一手。 */
export interface ProxyMove {
  gameId: number
  /** 这一局里的第几手（学校数的，重新发牌也接着数）。 */
  turn: number
  /** plugin：她没答上来，插件按规则出的；late：她答了，但没有送到学校，时间也不够再问她，插件按规则出的；school：超时或托管，学校出的；unsure：分不出是她自己出的还是插件替她出的。 */
  by: 'plugin' | 'late' | 'school' | 'unsure'
  /** 叫了 0 分 / 出了 对牌（3 3）/ 选了“不要”。 */
  text: string
  at: number
}

export interface GameMind {
  /** 入座、点“准备”之前：先把下一局的会话真正打开。打不开返回 false（宿主已经提醒家长），这一局先不坐。不提供就当能打开。 */
  ready?(): Promise<boolean>
  /**
   * 赛前：开好这一局的会话，主人填了赛前的工具就让 AI 用（比如查以前存的经验）。最多等到 deadline，
   * 出错、超时都照样往下走。同一个会话还没开打（进房后没打成）时不重做。
   */
  before(deadline: number): Promise<void>
  /** 发牌了：知道牌局编号（会话改名）。重新发牌还是同一局。 */
  dealt(gameId: number): void
  /** 一步：返回 AI 的整段回答（想法加最后一行的选择）。会话用不了、来不及返回 null。 */
  /** rules：规则，会话第一条消息开头补上（之后每一步不再带）。 */
  /** names：同桌的名字，截短她写的想法时不从中间切。 */
  /** sofar：这一局到现在打了什么。会话是这一局中途新开的（插件重启、原来的用不了），先说明这些再继续。 */
  turn(req: { gameId: number; prompt: string; rules?: string; sofar?: string; names?: string[]; deadline: number }): Promise<StepReply>
  /** 赛后：把整局的结果送回她的会话，主人填了赛后的工具就让它用（比如存经验）。最多等到 deadline，没送成由宿主隔一会儿再试。 */
  after(req: { gameId: number; material: string; deadline: number }): Promise<void>
  /** 今天不打了（离开社团）：没用上的会话收起来。 */
  idle(): void
}

/** 赛后总结最多等多久。 */
export const AFTER_MS = 60_000
/** 赛前准备最多等多久（和赛后合计最多 90 秒，同桌在等）。 */
export const BEFORE_MS = 30_000

/** 回答里最后一行以前的部分：AI 写的想法（没写、里面有工具调用的写法，都是空串）。太长的截短，names 是同桌的名字，不从中间切。 */
export function thoughtOf(text: string | null | undefined, names: Iterable<string> = []): string {
  if (!text) return ''
  const lines = text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  const thought = lines.slice(0, -1)
  if (hasToolMarkup(thought.join('\n'))) return ''
  return dropBroken(cutText(thought.join(' '), 300, names))
}
