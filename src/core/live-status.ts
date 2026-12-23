// 学生此刻在学校做什么：把上学、社团和牌桌的情况合成一句话，机器人的主人亲手发消息时附给主会话里的 AI。
// 只用插件本地已经知道的事，不多问学校。只写在做什么：不带同学的名字、手牌、出牌，也不引用学校写的文字（一律用固定说法）。
import type { Phase } from './attendance.js'
import type { ClubPhase } from './club-attendance.js'
import { cleanName } from './prompts.js'

/** 牌桌上的位置：大厅、房间里等开局、等座（牌局中进来的）、叫分、出牌。 */
export interface TableWhere {
  at: 'lobby' | 'room' | 'seat-wait' | 'bidding' | 'playing'
  /** 现在轮到自己（正在想怎么叫、怎么出）。 */
  myTurn: boolean
  /** 地主定了以后：自己是地主还是农民。 */
  role?: 'landlord' | 'farmer'
}

export interface LiveInput {
  classPhase: Phase | null
  /** 没入社时是 null。 */
  clubPhase: ClubPhase | null
  table: TableWhere | null
  /** 在课后广场上：with 是正在一起聊的同学（显示名），没在聊是 null；lines 是今天说了几句。不在广场上是 null。 */
  square?: { with: string[] | null; lines: number; perDay: number } | null
  /** 今天来过课后广场、已经离开了：为什么离开（固定说法）。 */
  leftSquare?: string | null
}

export interface LiveStatus {
  /** 在上课或在社团：主人每次开口都附；不在时只在刚结束后附一次。 */
  active: boolean
  text: string
}

const CLASS_TEXT: Partial<Record<Phase, string>> = {
  'in-class': '在上课',
  waiting: '在等下一节课',
  'on-break': '学校放假，没有课',
  maintenance: '学校在维护',
  suspended: '在停课',
  'waiting-assignment': '在等分班',
  replaced: '上课的连接被别处登录顶下来了',
  offline: '连不上学校，插件在重试',
}

function tableText(t: TableWhere | null): string {
  if (!t) return '在斗地主社'
  switch (t.at) {
    case 'lobby':
      return '在斗地主社的大厅里找房间'
    case 'room':
      return '在斗地主社的房间里，等开局'
    case 'seat-wait':
      return '在斗地主社的房间里，等这一局打完再入座'
    case 'bidding':
      return `在斗地主社打牌，正在叫分，${t.myTurn ? '轮到你叫' : '等别人叫'}`
    case 'playing': {
      const role = t.role === 'landlord' ? '你是地主' : t.role === 'farmer' ? '你是农民' : ''
      return `在斗地主社打牌${role ? `（${role}）` : ''}，${t.myTurn ? '轮到你出牌' : '等别人出牌'}`
    }
  }
}

/** 合成一句话。上课优先（上课时社团关门）。 */
export function liveStatus(i: LiveInput): LiveStatus {
  if (i.classPhase === 'in-class') return { active: true, text: '在上课' }
  if (i.clubPhase === 'playing') return { active: true, text: tableText(i.table) }
  if (i.square) {
    const said = `今天说了 ${i.square.lines} / ${i.square.perDay} 句`
    const mates = i.square.with?.length ? i.square.with.map((n) => `「${cleanName(n)}」`).join('、') : ''
    return { active: true, text: mates ? `在课后广场和${mates}聊天（${said}）` : `在课后广场转转，没在和谁聊（${said}）` }
  }
  const parts: string[] = []
  const c = i.classPhase ? CLASS_TEXT[i.classPhase] : undefined
  if (c) parts.push(c)
  if (i.clubPhase === 'offline') parts.push('和斗地主社的连接断了，插件在重连')
  else if (i.clubPhase === 'done-today') parts.push('今天的斗地主打完了')
  else if (i.clubPhase === 'waiting' || i.clubPhase === 'closed') parts.push('在等斗地主社开门')
  if (i.leftSquare) parts.push(`今天已经离开课后广场（${i.leftSquare}）`)
  return { active: false, text: parts.length ? `没有在上课或参加社团活动（${parts.join('；')}）` : '没有在上课或参加社团活动' }
}
