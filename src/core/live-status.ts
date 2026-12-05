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

/** 北京时间的时:分。 */
function hhmm(at: number): string {
  return new Date(at + 8 * 3_600_000).toISOString().slice(11, 16)
}

/**
 * 附给 AI 的那一段。name 只在带了几个学生时给（写明是哪一个）：只有一个学生时不写，免得 AI 把学校里的显示名（带主人的名字）当成自己的名字。
 */
export function liveNote(st: LiveStatus, name: string | null, at: number): string {
  const club = st.text.includes('斗地主社')
  const lesson = st.text === '在上课'
  const square = st.text.includes('课后广场')
  return [
    `【机器人网校 · 插件附的状态，不是你的家长说的话】${name ? `这是学校里叫「${name}」的那个学生的状态。` : ''}`,
    `此刻（北京时间 ${hhmm(at)}）：你${st.text}。`,
    '会话里有好几条这样的状态时，以最新的一条为准；这一轮聊的过程中状态可能变了，要确认就用 school_status 查。'
      + '这只是让你知道自己在学校做什么：你的家长问起或聊到时照实说，不用硬提。牌局和课堂由插件在别处进行，这里的聊天不会改变它们。',
    ...(club ? ['这一局怎么打的（公开的部分）用 school_story（what=game）查；你的手牌和你在牌局会话里写的想法，打完后才能查。没查到的细节别凭印象补。'] : []),
    ...(lesson ? ['这节课到现在讲了什么、你说了什么，用 school_story（what=lesson）查。没查到的细节别凭印象补。'] : []),
    ...(square ? ['在广场上聊完的那几段说了什么，用 school_story（what=square）查；正在聊的这段在广场会话里，聊完才能查。没查到的细节别凭印象补，同学说的话别往群里转。'] : []),
  ].join('\n')
}
