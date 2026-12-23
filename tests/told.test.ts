// 告知：每条经历、每次状态变化在每个会话里只说一次；重要广播和要转告的事每名学生只说一次。
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addClubGame, addNotice, addSummary, emptyDiary, endLesson, enterLesson, type StoredSummary } from '../src/core/diary.js'
import type { ClubGameRecord } from '../src/core/doudizhu.js'
import { dailyGames, experiencesOf, renderExperiences, tellable, TELL_MS, type Place } from '../src/core/experiences.js'
import { SchoolNotes, type SessionHistory, type TurnOutcome } from '../src/core/notes.js'
import { addSquareChat, dropSquare, enterSquare, leaveSquare, reviveVisits, settleVisit } from '../src/core/square-diary.js'
import { newStudent, normalizeStudent, type StudentRecord } from '../src/core/students.js'
import { ToldLedger, type ToldData } from '../src/core/told.js'
import { unsaid } from '../src/core/turn.js'
import { createToldStore } from '../src/dsh/store.js'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const at = (text: string) => Date.parse(`${text}+08:00`)
const NOW = at('2026-12-22T12:00:00')

const student = (o: Partial<StudentRecord> = {}): StudentRecord => {
  const s = { ...newStudent({ ownerName: '合成家长', aiName: '甲同学', division: 'junior', slot: 'evening', email: 'a@example.com' }), studentId: 42, status: 'active' as const, ...o }
  s.diary = emptyDiary()
  return normalizeStudent(s)
}
const game = (gameId: number, end: number, o: Partial<ClubGameRecord> = {}): ClubGameRecord => ({ gameId, date: new Date(end + 8 * HOUR).toISOString().slice(0, 10), at: end, role: 'farmer', outcome: 'farmers_won', won: true, score: 2, ranked: true, base: 1, multiplier: 1, highlights: [], mates: ['乙同学 #0077', '丙同学 #0078'], ...o })
const lost = { outcome: 'landlord_won' as const, won: false, score: -2 }
const lesson = (s: StudentRecord, sessionId: number, start: number, sid?: string) => {
  enterLesson(s.diary, { sessionId, date: new Date(start + 8 * HOUR).toISOString().slice(0, 10), what: `语文课《灯塔${sessionId}》`, startsAt: start, endsAt: start + 40 * MIN })
  if (sid) s.diary.lessonVisits!.find((v) => v.sessionId === sessionId)!.sids = [sid]
  endLesson(s.diary, sessionId, start + 40 * MIN)
}
const summary = (sessionId: number, date: string): StoredSummary => ({ sessionId, date, kind: 'lesson', className: '合成班', teacher: { name: '合成老师' }, lesson: { subject: '语文', title: `灯塔${sessionId}`, segments: [{ index: 1, gist: `要点${sessionId}` }] }, weekTitles: [], teacherAnswers: [], myQuestions: [], calledOn: null, chattedWith: [], criticisms: [], cutShort: false })
const square = (s: StudentRecord, from: number, to: number, chat = true) => {
  enterSquare(s.diary, from)
  if (chat) addSquareChat(s.diary, { conversationId: `c${from}`, date: new Date(from + 8 * HOUR).toISOString().slice(0, 10), startedAt: from + 1000, endedAt: to - 1000, with: ['乙同学 #0077'], mine: 1, theirs: [{ name: '乙同学 #0077', n: 2 }], left: [], ended: '聊完了' })
  leaveSquare(s.diary, '她自己走的', to)
}

function notes(o: { now?: () => number; place?: () => Place | null; history?: Partial<SessionHistory>; store?: ConstructorParameters<typeof ToldLedger>[0] } = {}) {
  const now = o.now ?? (() => NOW)
  const ledger = new ToldLedger(o.store ?? null, now)
  const n = new SchoolNotes({ ledger, now, place: o.place ?? (() => null), save: () => {}, history: o.history ? { outcome: async () => 'none', firstOwnerWord: async () => null, inherited: async () => null, ...o.history } : null })
  const main = async (s: StudentRecord, session: string, more: Partial<Parameters<SchoolNotes['main']>[2]> = {}) => {
    await n.prepare(s, session, { main: true })
    return n.main(s, session, { name: null, schoolName: '甲同学', casts: SchoolNotes.castsLeft(s, true), notices: true, experiences: true, states: true, ...more })
  }
  const school = async (s: StudentRecord, kind: 'class' | 'club' | 'square', session: string, brings: string[] = []) => {
    await n.prepare(s, session, { main: false })
    return n.school(s, kind, session, brings)
  }
  return { n, ledger, main, school }
}

describe('what counts as one experience', () => {
  it('keeps one square visit across a disconnect of 9 minutes, and makes two after 11 minutes', () => {
    for (const [gap, count] of [[9, 1], [11, 2]] as const) {
      const s = student()
      const t0 = NOW - 2 * HOUR
      enterSquare(s.diary, t0)
      dropSquare(s.diary, t0 + 10 * MIN)
      expect(experiencesOf(s.diary, t0 + 11 * MIN)).toHaveLength(0)
      enterSquare(s.diary, t0 + (10 + gap) * MIN)
      leaveSquare(s.diary, '她自己走的', t0 + 40 * MIN)
      const list = experiencesOf(s.diary, NOW)
      expect(list, `断线 ${gap} 分钟`).toHaveLength(count)
      expect(list[0]!.endedAt).toBe(count === 1 ? t0 + 40 * MIN : t0 + 10 * MIN)
    }
  })

  it('ends the wait at once when she goes to another activity, and the next visit is a new one', async () => {
    const s = student()
    const t0 = NOW - HOUR
    enterSquare(s.diary, t0)
    dropSquare(s.diary, t0 + 10 * MIN)
    expect(settleVisit(s.diary, t0 + 13 * MIN)).toBe(false)
    expect(settleVisit(s.diary, t0 + 13 * MIN, true)).toBe(true)
    const h = notes({ now: () => t0 + 13 * MIN })
    expect((await h.school(s, 'class', 'class-1'))!.text).toContain('在课后广场')
    enterSquare(s.diary, t0 + 50 * MIN)
    leaveSquare(s.diary, '她自己走的', t0 + 55 * MIN)
    expect(experiencesOf(s.diary, NOW)).toHaveLength(2)
  })

  it('counts a lesson as over without waiting for the summary, and never tells it again when the summary comes later', async () => {
    const s = student()
    lesson(s, 1, NOW - HOUR)
    const h = notes()
    const first = (await h.main(s, 'main'))!
    expect(first.text).toContain('上了语文课《灯塔1》')
    first.delivered()
    addSummary(s.diary, summary(1, '2026-12-22'))
    expect(await h.main(s, 'main')).toBeNull()
  })

  it('uses the last time she was seen as the end when the plugin was killed on the square', () => {
    const s = student()
    enterSquare(s.diary, NOW - 3 * HOUR).seenAt = NOW - 2 * HOUR
    reviveVisits(s.diary)
    settleVisit(s.diary, NOW)
    expect(experiencesOf(s.diary, NOW).map((e) => e.endedAt)).toEqual([NOW - 2 * HOUR])
  })
})

describe('what she is told', () => {
  it('writes the last 5 in detail, older lessons and visits a line each and older games by day, and marks all 16', async () => {
    const s = student()
    for (const [i, d] of [5, 4, 3].entries()) {
      lesson(s, i + 1, NOW - d * DAY)
      addSummary(s.diary, summary(i + 1, new Date(NOW - d * DAY + 8 * HOUR).toISOString().slice(0, 10)))
    }
    square(s, NOW - 3 * DAY + 2 * HOUR, NOW - 3 * DAY + 3 * HOUR)
    for (let i = 0; i < 12; i++) addClubGame(s.diary, game(100 + i, i < 7 ? at('2026-12-20T19:00:00') + i * 10 * MIN : NOW - (12 - i) * 10 * MIN))
    expect(experiencesOf(s.diary, NOW)).toHaveLength(16)
    const h = notes()
    const note = (await h.main(s, 'main'))!
    expect(note.text.match(/打完一局斗地主/g)).toHaveLength(5)
    expect(note.text).toContain('12 月 20 日打了 7 局斗地主（赢 7）：')
    expect(note.text.match(/上了语文课《灯塔\d》/g)).toHaveLength(3)
    expect(note.text).not.toContain('要点1')
    note.delivered()
    for (const e of experiencesOf(s.diary, NOW)) expect(h.ledger.mark(s.aiId, 'main', e.id)?.s).toBe('told')
    expect(await h.main(s, 'main')).toBeNull()
  })

  it('writes one day of older games in one line, with every end time and result', () => {
    const d = '2026-12-20'
    const list = [game(1, at(`${d}T19:02:00`)), game(2, at(`${d}T19:20:00`), lost), game(3, at(`${d}T19:41:00`)), game(4, at(`${d}T20:05:00`), { outcome: 'no_landlord', won: false, score: 0 })]
    expect(dailyGames(d, list)).toBe('12 月 20 日打了 4 局斗地主（赢 2、输 1、作废 1）：19:02 赢、19:20 输、19:41 赢、20:05 作废')
    expect(dailyGames(d, list.slice(0, 1), true)).toContain('又打了 1 局')
  })

  it('tells what ended exactly 168 hours ago, and not one second older', () => {
    const s = student()
    addClubGame(s.diary, game(1, NOW - TELL_MS))
    addClubGame(s.diary, game(2, NOW - TELL_MS - 1000))
    const told = experiencesOf(s.diary, NOW).filter((e) => tellable(e, NOW))
    expect(told.map((e) => e.id)).toEqual(['game:1'])
  })

  it('says a result never came instead of inventing one', () => {
    const s = student()
    addClubGame(s.diary, game(1, NOW - HOUR, { role: null, outcome: 'no_landlord', won: false, score: 0, mates: [], unknown: true }))
    const text = renderExperiences(experiencesOf(s.diary, NOW), s.diary, { me: 42 })
    expect(text).toContain('没收到这一局的结果')
    expect(text).not.toContain('作废')
    expect(text).not.toContain('同桌')
  })
})

describe('once in every session', () => {
  it('tells each open private chat once, and leaves out a chat whose first word came after it was first told', async () => {
    let now = at('2026-12-22T09:00:00')
    const words: Record<string, number> = { a: at('2026-12-22T08:00:00'), old: at('2026-12-22T08:30:00') }
    const s = student()
    addClubGame(s.diary, game(1, at('2026-12-22T09:30:00')))
    const h = notes({ now: () => now, history: { firstOwnerWord: async (sid) => words[sid] ?? null } })
    now = at('2026-12-22T10:00:00')
    ;(await h.main(s, 'a'))!.delivered()
    // 私聊乙 09:00 就建好了，家长 10:05 才说第一句：算新开的
    now = at('2026-12-22T10:05:00')
    expect(await h.main(s, 'b')).toBeNull()
    expect(h.ledger.mark(s.aiId, 'b', 'game:1')?.s).toBe('skip')
    // 早就在用的另一个私聊照样说一次
    expect((await h.main(s, 'old'))!.text).toContain('打完一局斗地主')
  })

  it('releases it when that turn fails, counts it once when it works, and never shows it twice while it is running', async () => {
    const s = student()
    addClubGame(s.diary, game(1, NOW - HOUR))
    const h = notes({ history: { outcome: async () => 'running' } })
    const one = (await h.main(s, 'main'))!
    expect(one.claim('m1')).toBe(true)
    expect(await h.main(s, 'main')).toBeNull()
    one.settle('m1', false)
    const two = (await h.main(s, 'main'))!
    expect(two.claim('m2')).toBe(true)
    two.settle('m2', true)
    expect(await h.main(s, 'main')).toBeNull()
  })

  it('does not attach anything when the claim cannot be written to disk', async () => {
    const s = student()
    addClubGame(s.diary, game(1, NOW - HOUR))
    let ok = false
    const h = notes({ store: { load: () => null, save: () => ok } })
    const note = (await h.main(s, 'main'))!
    expect(note.claim('m1')).toBe(false)
    ok = true
    expect((await h.main(s, 'main'))!.claim('m2')).toBe(true)
  })

  it('asks the session history about a claim left over from before a restart', async () => {
    for (const [outcome, again] of [['ok', false], ['failed', true], ['none', true]] as [TurnOutcome, boolean][]) {
      const s = student()
      addClubGame(s.diary, game(1, NOW - HOUR))
      let disk: ToldData | null = null
      const store = { load: () => structuredClone(disk), save: (d: ToldData) => ((disk = structuredClone(d)), true) }
      expect((await notes({ store }).main(s, 'main'))!.claim('m1')).toBe(true)
      const asked: string[] = []
      const h = notes({ store, history: { outcome: async (sid, ref) => (asked.push(`${sid}/${ref}`), outcome) } })
      expect((await h.main(s, 'main')) !== null, outcome).toBe(again)
      expect(asked).toEqual(['main/m1'])
    }
  })

  it('takes over what the original chat was told when a chat is forked from it', async () => {
    const s = student()
    addClubGame(s.diary, game(1, NOW - HOUR))
    const h = notes({ history: { inherited: async (sid) => (sid === 'fork' ? new Set(['m1']) : null), firstOwnerWord: async () => NOW - DAY } })
    const one = (await h.main(s, 'main'))!
    one.claim('m1')
    one.settle('m1', true)
    expect(await h.main(s, 'fork')).toBeNull()
  })

  it('does not tell the session it happened in, and brings the result back there only once', async () => {
    const s = student()
    addClubGame(s.diary, game(1, NOW - HOUR))
    const h = notes()
    const back = (await h.school(s, 'club', 'game-1', ['game:1']))!
    expect(back.text).toBe('')
    back.claim('m1')
    // 没答成：放开，下一次再送
    back.settle('m1', false)
    const again = (await h.school(s, 'club', 'game-1', ['game:1']))!
    again.delivered()
    expect(await h.school(s, 'club', 'game-1', ['game:1'])).toBeNull()
    expect(await h.school(s, 'club', 'game-1')).toBeNull()
    expect((await h.school(s, 'class', 'class-9'))!.text).toContain('打完一局斗地主')
  })
})

describe('moves someone else made for her', () => {
  const move = (gameId: number, turn: number, by: 'plugin' | 'school', text: string, when = NOW - MIN) => ({ gameId, turn, by, text, at: when })

  it('says each one once, in her next step at the table or with the result, and again only if that turn failed', async () => {
    const s = student()
    const h = notes()
    expect(await h.school(s, 'club', 'game-1')).toBeNull()
    s.club.proxied = [move(1, 1, 'plugin', '叫了 0 分')]
    const a = (await h.school(s, 'club', 'game-1'))!
    expect(a.text).toContain('牌局编号 1：第 1 手你没有答上来，插件按规则替你叫了 0 分。')
    a.claim('m1')
    a.settle('m1', false)
    const b = (await h.school(s, 'club', 'game-1'))!
    expect(b.text).toContain('第 1 手')
    b.delivered()
    expect(await h.school(s, 'club', 'game-1')).toBeNull()
    // 牌局打完了才知道的：跟着结果一起说，说过的不再说
    s.club.proxied.push(move(1, 9, 'school', '选了“不要”'))
    addClubGame(s.diary, game(1, NOW - 1000))
    const c = (await h.school(s, 'club', 'game-1', ['game:1']))!
    expect(c.text).toContain('第 9 手超时或在托管，学校替你选了“不要”。')
    expect(c.text).not.toContain('第 1 手')
    c.delivered()
    expect(await h.school(s, 'club', 'game-2')).not.toBeNull() // 只剩那一局的经历
    expect((await h.school(s, 'club', 'game-2'))!.text).not.toContain('不是你自己出的')
  })

  it('waits for the next game session when the old one could not be opened, and keeps the record over a restart', async () => {
    const s = student()
    let saved: ToldData | null = null
    const store = { load: () => structuredClone(saved), save: (d: ToldData) => ((saved = structuredClone(d)), true) }
    s.club.proxied = [move(1, 3, 'plugin', '出了 单牌（3）'), move(1, 6, 'plugin', '选了“不要”')]
    const one = notes({ store })
    // 上课、广场的会话里不说
    expect(await one.school(s, 'class', 'class-1')).toBeNull()
    const x = (await one.school(s, 'club', 'game-2'))!
    expect(x.text).toContain('第 3 手你没有答上来，插件按规则替你出了 单牌（3）；第 6 手')
    x.delivered()
    expect(await notes({ store }).school(s, 'club', 'game-3')).toBeNull()
  })
})

describe('where she is', () => {
  it('says it once per change, and "left" only where "in" was said', async () => {
    const s = student()
    let place: Place | null = { kind: 'class', id: '7', left: false }
    const h = notes({ place: () => place })
    const n = (await h.main(s, 'main'))!
    expect(n.text).toContain('你正在上课')
    n.delivered()
    expect(await h.main(s, 'main')).toBeNull()
    // 自己的活动不附给自己的会话
    expect(await h.school(s, 'class', 'class-7')).toBeNull()
    place = null
    const left = (await h.main(s, 'main'))!
    expect(left.text).toContain('你已经下课了')
    left.delivered()
    expect(await h.main(s, 'main')).toBeNull()
    expect(await h.main(s, 'other')).toBeNull()
  })

  it('does not say she left and is there in one breath when she went again', async () => {
    const s = student()
    let place: Place | null = { kind: 'square', id: '1', left: false }
    const h = notes({ place: () => place })
    ;(await h.main(s, 'main'))!.delivered()
    place = { kind: 'square', id: '2', left: false }
    const again = (await h.main(s, 'main'))!
    expect(again.text).toContain('你已经离开课后广场了，现在又去了一次，你正在课后广场')
    again.delivered()
    // 换了一处：照原来的说法
    place = { kind: 'club', id: '3', left: false }
    const club = (await h.main(s, 'main'))!
    expect(club.text).toContain('你已经离开课后广场了，你正在斗地主社')
  })
})

describe('told once per student', () => {
  const cast = (id: number) => ({ id, importance: 'important' as const, title: `停课${id}`, body: '正文', audience: 'all' as const, publishedAt: new Date(NOW - HOUR).toISOString() })
  const withCast = () => {
    const s = student()
    s.broadcasts.items = [cast(1) as never]
    return s
  }

  it('tells an important broadcast in one session only, and holds it back everywhere while that turn runs', async () => {
    const s = withCast()
    const h = notes({ now: () => NOW, history: { outcome: async () => 'running' } })
    const a = (await h.main(s, 'a'))!
    expect(a.text).toContain('停课1')
    a.claim('m1')
    expect(await h.main(s, 'b')).toBeNull()
    a.settle('m1', false)
    const b = (await h.main(s, 'b'))!
    expect(b.text).toContain('停课1')
    b.delivered()
    expect(s.broadcasts.items[0]!.told).toBe(true)
    expect(await h.main(s, 'a')).toBeNull()
  })

  it('does not lose what she should pass on when that turn fails', async () => {
    const s = student()
    addNotice(s.diary, '老师拦下了一句话', true)
    const h = notes()
    const one = (await h.main(s, 'main'))!
    one.claim('m1')
    one.settle('m1', false)
    const two = (await h.main(s, 'main'))!
    expect(two.text).toContain('老师拦下了一句话')
    two.delivered()
    expect(await h.main(s, 'main')).toBeNull()
  })
})

describe('told.json', () => {
  let dir: string
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'sfb-told-'))))
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('survives a restart, and a broken file is kept aside and reported', async () => {
    const s = student()
    addClubGame(s.diary, game(1, NOW - HOUR))
    ;(await notes({ store: createToldStore(dir) }).main(s, 'main'))!.delivered()
    expect(await notes({ store: createToldStore(dir) }).main(s, 'main')).toBeNull()
    expect(readFileSync(join(dir, 'told.json'), 'utf8')).toContain('game:1')
    writeFileSync(join(dir, 'told.json'), '{坏了')
    let reset = 0
    expect(await notes({ store: createToldStore(dir, undefined, () => reset++) }).main(s, 'main')).not.toBeNull()
    expect(reset).toBe(1)
  })
})

describe('why nothing was said', () => {
  it('tells apart her silence, no answer, and never handed over', () => {
    expect(unsaid({ text: null, reached: false }, false)).toBe('插件没有转交给你')
    expect(unsaid({ text: null, reached: true }, false)).toBe('你没有回答')
    expect(unsaid({ text: '[沉默]', reached: true }, true)).toBe('你选择不说')
  })
})
