// 学生在学校的经历，一件事一行，追加进一份公开的记录（DSH 里是插件目录的 diary.jsonl），给别的插件（比如家长装的记忆插件）读，
// 让学生本人的记忆里也有学校的事。格式是对外接口：字段只加不改，改了就升 v（见 README「给别的插件读的在校记录」）。
//
// - 现在记三种：上完一节课拿到的小结（lesson）、斗地主社打完的一局（club）、离开课后广场时学生自己写的小结（square）。
// - 同一件事只写一次：写过的编号记在学生档案里（diaryLogged），重启、重复拿到小结都不重写。
//   第一次写（档案里还没记过）时，把日记里还留着的课、牌局、广场小结按时间顺序补写进去；文件里已经有的（按编号）不再写。
// - 隐私和给学生看的小结守同一条线：老师答的问题里，不是她自己问的原问题写空串（同学的原话不进她的记忆），
//   老师的回答、同学的名字可以留；同学的名字带一次学号。不写钥匙、邮箱、家长名，不写广场聊天的原话。
import type { ClubGameRecord } from './doudizhu.js'
import { DOUDIZHU } from './clubs.js'
import { clubOf, myAsks, type DiaryState, type StoredSummary } from './diary.js'
import type { SquareSummaryEntry } from './square-diary.js'
import { tellableSummary } from './quotes.js'
import { classmate } from './student-number.js'

/** 格式版本。字段只加不改；要改已有字段的意思就升这个数。 */
export const DIARY_LOG_VERSION = 1

interface LineBase {
  v: typeof DIARY_LOG_VERSION
  /** 稳定的编号，在整个文件里唯一：读的一方按它去重。 */
  id: string
  /** 写这一行的时刻（毫秒）。 */
  at: number
  /** 学号。几个学生共用一份记录，靠它分。 */
  studentId: number
  aiName: string
  /**
   * 学生绑定的主会话所在的工作区路径（写这一行那一刻的）；不知道是空串。
   * 几个学生的主会话可能在同一个工作区，那时再按 studentId 分；空串的行只在只有一个学生时才认得出是谁。
   */
  workspace: string
}

export type DiaryLine =
  | (LineBase & { kind: 'lesson'; summary: StoredSummary })
  | (LineBase & { kind: 'club'; game: ClubGameRecord })
  | (LineBase & { kind: 'square'; square: SquareSummaryEntry })

// 编号在整个文件里唯一：几个学生同上一节课、同桌打一局，各是各的编号
export const lessonLineId = (studentId: number, sessionId: number): string => `lesson:${studentId}:${sessionId}`
export const clubLineId = (studentId: number, gameId: number): string => `club:${studentId}:${gameId}`
export const squareLineId = (studentId: number, at: number): string => `square:${studentId}:${at}`

/**
 * 写进记录的小结：和给学生看的小结（renderSummary(s, 'you')）守同一条线。
 * - 老师答的每一类问题：askers 里不是她的那几位，question 写空串；这一类最早那条（question）不是她问的也写空串。
 *   认"是不是她问的"和 renderSummary 一样（myAsks：有 askers 看学号，没有就拿原文和她问过的比）。
 * - 同学的名字（提问的、课上聊过天的）带一次学号。
 */
export function redactSummary(stored: StoredSummary, me: number | null): StoredSummary {
  const s = tellableSummary(stored)
  const copy = structuredClone(s)
  delete copy.unchecked
  delete copy.mentioned
  copy.teacherAnswers = s.teacherAnswers.map((a) => {
    const mine = myAsks(a, s, me)
    const hasAskers = me !== null && Array.isArray(a.askers) && a.askers.length > 0
    // 最早那条是不是她问的：新版学校看学号，旧版看原文
    const firstMine = hasAskers ? a.askedBy.studentId === me : mine.includes(a.question)
    return {
      ...structuredClone(a),
      askedBy: { ...a.askedBy, displayName: classmate(a.askedBy) },
      question: firstMine ? a.question : '',
      ...(Array.isArray(a.askers)
        ? {
            askers: a.askers.map((x) => ({
              ...x,
              displayName: classmate(x),
              question: isMine(x, s, me) ? x.question : '',
            })),
          }
        : {}),
    }
  })
  copy.chattedWith = s.chattedWith.map((p) => ({ ...p, displayName: classmate(p) }))
  return copy
}

/** askers 里的一位是不是她自己：知道自己的学号就看学号；不知道（还没拿到学号）只能拿原文和她问过的比。 */
function isMine(x: { studentId: number; question: string }, s: StoredSummary, me: number | null): boolean {
  return me !== null ? x.studentId === me : s.myQuestions.some((q) => q.question === x.question)
}

/** 一件事：编号、排序用的时刻、写成一行。 */
export interface DiaryItem {
  id: string
  /** 排序用：牌局、广场小结是那件事的时刻；课只有日期，按那天北京时间 0 点算（同一天先写课）。 */
  sortAt: number
  line(at: number, workspace?: string): DiaryLine
}

const dayStart = (date: string): number => {
  const t = Date.parse(`${date}T00:00:00+08:00`)
  return Number.isFinite(t) ? t : 0
}

/**
 * 日记里还留着的、要写进记录的事，按时间先后。只有斗地主社的局（别的社团以后再加 kind）。
 * 没有学号的学生（还没报完名）什么都不写。
 */
export function diaryItems(d: DiaryState, who: { studentId: number | null; aiName: string }): DiaryItem[] {
  const studentId = who.studentId
  if (studentId === null) return []
  const base = (id: string, at: number, workspace = ''): LineBase => ({ v: DIARY_LOG_VERSION, id, at, studentId, aiName: who.aiName, workspace })
  const items: DiaryItem[] = []
  for (const s of d.summaries) {
    const id = lessonLineId(studentId, s.sessionId)
    items.push({ id, sortAt: dayStart(s.date) + s.sessionId / 1e9, line: (at, ws) => ({ ...base(id, at, ws), kind: 'lesson', summary: redactSummary(s, studentId) }) })
  }
  for (const g of d.clubGames) {
    if (clubOf(g) !== DOUDIZHU) continue
    const id = clubLineId(studentId, g.gameId)
    items.push({ id, sortAt: g.at, line: (at, ws) => ({ ...base(id, at, ws), kind: 'club', game: structuredClone(g) }) })
  }
  for (const { unchecked, ...e } of d.squareSummaries ?? []) {
    if (unchecked) continue
    const id = squareLineId(studentId, e.at)
    items.push({ id, sortAt: e.at, line: (at, ws) => ({ ...base(id, at, ws), kind: 'square', square: { ...e } }) })
  }
  return items.sort((a, b) => a.sortAt - b.sortAt)
}

/**
 * 学生绑定的主会话所在的工作区：宿主记在 binding 里的 homeWorkspace，而且是从现在绑定的那个会话读的（homeWorkspaceFrom === home）才算；
 * 没绑定、还没读到、读的是以前绑定的会话，都是空串。
 */
export function workspaceOf(s: { binding: Record<string, string | undefined> }): string {
  const b = s.binding
  return b.home && b.homeWorkspaceFrom === b.home && typeof b.homeWorkspace === 'string' ? b.homeWorkspace : ''
}

/** 写过的编号最多记这么多（日记里还留着的事的编号总是留着，不算在里面）。 */
export const KEEP_LOGGED_IDS = 200

/** 整理写过的编号：日记里还留着的事一律留着（免得被挤掉以后重写），别的留最近写的几条。 */
export function pruneLogged(logged: string[], current: string[]): string[] {
  const keep = new Set(current)
  const others = logged.filter((id) => !keep.has(id))
  return [...logged.filter((id) => keep.has(id)), ...others.slice(-KEEP_LOGGED_IDS)]
}
