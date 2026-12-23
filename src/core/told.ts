// 告知记录：学校里的每条经历、每次状态变化，在哪个会话里告知过她。每名学生一份，单独存一个文件（宿主给的 store），重启后还在。
//
// - 经历和状态按"编号 × 会话"记；重要广播、普通广播和要转告的事按"编号 × 学生"记（once）。
// - 附上之前先写成"占用"（held），那一轮模型正常回答了才写成"已告知"（told），没成就删掉占用，下次再附。
//   占用写不进磁盘，这一轮就不附，宁可晚一点说，不重复说。
// - "不用告知"（skip）：她就是在那个会话里经历的，或者那个会话是在这条经历告诉过主会话以后才新开的。
// - 查询（工具、家长自己看）不读也不改这里。
import { clock } from './clock.js'

export interface ToldMark {
  s: 'held' | 'told' | 'skip'
  at: number
  /** 占用它的那条消息（宿主的消息编号）：没等到结果时凭它去会话历史里查。 */
  ref?: string
  /** 按学生记的：占用它的是哪个会话。 */
  session?: string
}

export interface ToldSession {
  /** 家长在这个会话里说第一句话的时刻（只有主会话有）。 */
  first?: number
  marks: Record<string, ToldMark>
}

export interface ToldStudent {
  sessions: Record<string, ToldSession>
  once: Record<string, ToldMark>
}

export interface ToldData {
  version: 1
  students: Record<string, ToldStudent>
}

export interface ToldStore {
  load(): unknown
  /** 写进磁盘；写不进去返回 false。 */
  save(data: ToldData): boolean
}

/** 告知过的记录留多久：比经历的保留时间长，经历删掉以前记录一定还在。 */
const KEEP_MARK_MS = 21 * 86_400_000
/** 每名学生最多记多少个会话（按最近一次有动静的先后）。 */
const KEEP_SESSIONS = 400

const isRecord = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)

/** 读进来的内容不认识就当没有：学生照常上学。 */
export function readTold(raw: unknown): ToldData {
  const out: ToldData = { version: 1, students: {} }
  if (!isRecord(raw) || !isRecord(raw.students)) return out
  const marks = (x: unknown): Record<string, ToldMark> => {
    const m: Record<string, ToldMark> = {}
    if (isRecord(x)) for (const [id, v] of Object.entries(x)) if (isRecord(v) && (v.s === 'held' || v.s === 'told' || v.s === 'skip') && typeof v.at === 'number') m[id] = v as unknown as ToldMark
    return m
  }
  for (const [aiId, s] of Object.entries(raw.students)) {
    if (!isRecord(s)) continue
    const st: ToldStudent = { sessions: {}, once: marks(s.once) }
    if (isRecord(s.sessions)) for (const [sid, v] of Object.entries(s.sessions)) if (isRecord(v)) st.sessions[sid] = { ...(typeof v.first === 'number' ? { first: v.first } : {}), marks: marks(v.marks) }
    out.students[aiId] = st
  }
  return out
}

export class ToldLedger {
  private readonly data: ToldData

  constructor(
    private readonly store: ToldStore | null,
    private readonly now: () => number = clock.now,
  ) {
    this.data = readTold(store?.load())
  }

  private student(aiId: string): ToldStudent {
    return (this.data.students[aiId] ??= { sessions: {}, once: {} })
  }

  private session(aiId: string, session: string): ToldSession {
    return (this.student(aiId).sessions[session] ??= { marks: {} })
  }

  private save(): boolean {
    this.prune()
    return this.store ? this.store.save(this.data) : true
  }

  private prune(): void {
    const old = this.now() - KEEP_MARK_MS
    for (const st of Object.values(this.data.students)) {
      for (const [id, m] of Object.entries(st.once)) if (m.at < old) delete st.once[id]
      for (const [sid, s] of Object.entries(st.sessions)) {
        for (const [id, m] of Object.entries(s.marks)) if (m.at < old) delete s.marks[id]
        if (s.first === undefined && !Object.keys(s.marks).length) delete st.sessions[sid]
      }
      const list = Object.entries(st.sessions)
      if (list.length > KEEP_SESSIONS) {
        const last = (s: ToldSession) => Math.max(s.first ?? 0, ...Object.values(s.marks).map((m) => m.at))
        for (const [sid] of list.sort((a, b) => last(b[1]) - last(a[1])).slice(KEEP_SESSIONS)) delete st.sessions[sid]
      }
    }
  }

  /** 这名学生退学、删掉了：记录一起删。 */
  forget(aiId: string): void {
    if (!this.data.students[aiId]) return
    delete this.data.students[aiId]
    this.save()
  }

  mark(aiId: string, session: string, id: string): ToldMark | undefined {
    return this.data.students[aiId]?.sessions[session]?.marks[id]
  }

  once(aiId: string, id: string): ToldMark | undefined {
    return this.data.students[aiId]?.once[id]
  }

  /** 家长第一次在这个会话里说话的时刻；没记过是 undefined。 */
  firstWord(aiId: string, session: string): number | undefined {
    return this.data.students[aiId]?.sessions[session]?.first
  }

  spoke(aiId: string, session: string, at: number): void {
    const s = this.session(aiId, session)
    if (s.first !== undefined && s.first <= at) return
    s.first = at
    this.save()
  }

  /** 这条经历第一次在主会话（家长说过话的会话）里告知成功的时刻；没有是 null。 */
  firstTold(aiId: string, id: string): number | null {
    let at: number | null = null
    for (const s of Object.values(this.data.students[aiId]?.sessions ?? {})) {
      const m = s.first !== undefined ? s.marks[id] : undefined
      if (m?.s === 'told' && (at === null || m.at < at)) at = m.at
    }
    return at
  }

  /** 占用：ids 按会话记，once 按学生记。写不进磁盘时撤回，返回 false（这一轮不附）。 */
  claim(aiId: string, session: string, ref: string, ids: string[], once: string[] = []): boolean {
    if (!ids.length && !once.length) return true
    const st = this.student(aiId)
    const s = this.session(aiId, session)
    const at = this.now()
    for (const id of ids) s.marks[id] = { s: 'held', at, ref }
    for (const id of once) st.once[id] = { s: 'held', at, ref, session }
    if (this.save()) return true
    for (const id of ids) delete s.marks[id]
    for (const id of once) delete st.once[id]
    return false
  }

  /** 那一轮有结果了：成了写成已告知，没成就放开。返回按学生记的那几条里写成已告知的。 */
  settle(aiId: string, ref: string, ok: boolean): string[] {
    const st = this.data.students[aiId]
    if (!st) return []
    const at = this.now()
    let changed = false
    const each = (marks: Record<string, ToldMark>): string[] => {
      const done: string[] = []
      for (const [id, m] of Object.entries(marks)) {
        if (m.s !== 'held' || m.ref !== ref) continue
        changed = true
        if (ok) {
          marks[id] = { s: 'told', at, ref }
          done.push(id)
        } else delete marks[id]
      }
      return done
    }
    for (const s of Object.values(st.sessions)) each(s.marks)
    const once = each(st.once)
    if (changed) this.save()
    return once
  }

  /** 不用在这个会话里告知。已经告知过的不动。 */
  skip(aiId: string, session: string, ids: string[]): void {
    const s = this.session(aiId, session)
    let changed = false
    for (const id of ids) {
      if (s.marks[id]) continue
      s.marks[id] = { s: 'skip', at: this.now() }
      changed = true
    }
    if (changed) this.save()
  }

  /** 按学生记的一条，不经过会话直接算告知过（旧版本已经说过的）。 */
  skipOnce(aiId: string, ids: string[]): void {
    const st = this.student(aiId)
    const fresh = ids.filter((id) => !st.once[id])
    if (!fresh.length) return
    for (const id of fresh) st.once[id] = { s: 'skip', at: this.now() }
    this.save()
  }

  /** 还占用着、没等到结果的：这个会话自己的，加上按学生记的（可能是别的会话占用的）。 */
  held(aiId: string, session: string): { ref: string; session: string; at: number }[] {
    const st = this.data.students[aiId]
    if (!st) return []
    const out = new Map<string, { ref: string; session: string; at: number }>()
    for (const m of Object.values(st.sessions[session]?.marks ?? {})) if (m.s === 'held' && m.ref) out.set(m.ref, { ref: m.ref, session, at: m.at })
    for (const m of Object.values(st.once)) if (m.s === 'held' && m.ref) out.set(m.ref, { ref: m.ref, session: m.session ?? session, at: m.at })
    return [...out.values()]
  }

  /**
   * 从别的会话分叉出来的会话带着原来的历史：历史里有那条告知（messages 是历史里的消息编号），在这里也算告知过。
   */
  inherit(aiId: string, session: string, messages: ReadonlySet<string>): void {
    const st = this.student(aiId)
    const s = this.session(aiId, session)
    let changed = false
    for (const [sid, from] of Object.entries(st.sessions)) {
      if (sid === session) continue
      for (const [id, m] of Object.entries(from.marks)) {
        if (m.s !== 'told' || !m.ref || !messages.has(m.ref) || s.marks[id]) continue
        s.marks[id] = { ...m }
        changed = true
      }
    }
    if (changed) this.save()
  }

  /** 这个会话里告知过的状态：告诉过她"在"、还没告诉她"已离开"的活动。 */
  openStates(aiId: string, session: string): { kind: string; id: string }[] {
    const marks = this.data.students[aiId]?.sessions[session]?.marks ?? {}
    const out: { kind: string; id: string }[] = []
    for (const [id, m] of Object.entries(marks)) {
      const x = /^state:(\w+):(.+):in$/.exec(id)
      if (x && m.s === 'told' && !marks[`state:${x[1]}:${x[2]}:left`]) out.push({ kind: x[1]!, id: x[2]! })
    }
    return out
  }

  knows(aiId: string, session: string): boolean {
    return !!this.data.students[aiId]?.sessions[session]
  }
}
