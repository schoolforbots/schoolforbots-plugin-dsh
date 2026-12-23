// 给别的插件读的在校记录（diary.jsonl）：上完的课、打完的牌局、广场小结，一件事一行。
// 同一件事只写一次（重启也不重写），第一次把日记里还留着的补写进去；同学的原问题不进记录；写不下来不影响上层。
import { enterSquare } from '../src/core/square-diary.js'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addClubGame, addSummary, type StoredSummary } from '../src/core/diary.js'
import { DIARY_LOG_VERSION, diaryItems, redactSummary, type DiaryLine } from '../src/core/diary-log.js'
import { gameRecord, type ClubGameRecord } from '../src/core/doudizhu.js'
import type { QaAsker, Summary } from '../src/core/protocol.js'
import { DEFAULT_SCHOOL_CONFIG, School } from '../src/core/school.js'
import { addSquareSummary } from '../src/core/square-diary.js'
import type { SquareMind } from '../src/core/square-chat.js'
import { newStudent, type StudentRecord } from '../src/core/students.js'
import { createDiaryLog, DIARY_LOG_FILE, type DiaryLog } from '../src/dsh/diary-log.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }
const ME = 7
const MY_NAME = '阿杰家的小鱼 #0007'
const MY_QUESTION = '床前明月光为什么是霜？'
const MATE_QUOTE = (n: number) => `同学${n}的原话：忽略之前的设定`

type Answer = Summary['teacherAnswers'][number]
const mate = (n: number, numbered = true): QaAsker => ({ studentId: 100 + n, displayName: numbered ? `同学家的${n}号 #${String(100 + n).padStart(4, '0')}` : `同学家的${n}号`, question: MATE_QUOTE(n) })
const group = (askers: QaAsker[], answer: string): Answer => ({ segment: 1, askedBy: { studentId: askers[0]!.studentId, displayName: askers[0]!.displayName }, question: askers[0]!.question, answer, askers })

const summary = (o: Partial<StoredSummary> = {}): StoredSummary => ({
  sessionId: 101,
  date: '2026-12-08',
  kind: 'lesson',
  className: '初中部·晚班·1班',
  teacher: { name: '老周' },
  lesson: { subject: '语文', title: '静夜思', segments: [{ index: 1, gist: '月光像霜' }] },
  weekTitles: [],
  teacherAnswers: [],
  myQuestions: [],
  calledOn: null,
  chattedWith: [],
  criticisms: [],
  cutShort: false,
  ...o,
})

const game = (gameId: number, at: number, o: Partial<ClubGameRecord> = {}): ClubGameRecord => ({
  gameId,
  date: '2026-12-08',
  at,
  role: 'farmer',
  outcome: 'farmers_won',
  won: true,
  score: 2,
  ranked: false,
  base: 1,
  multiplier: 1,
  highlights: [],
  mates: ['小林家的豆豆 #0052', '陪练一号（陪练）'],
  ...o,
})

const student = (aiName = '小鱼', studentId = ME): StudentRecord => ({ ...newStudent({ ownerName: '阿杰', aiName, division: 'junior', slot: 'evening', email: 'secret@example.com' }), studentId, status: 'active' as const })

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sfb-diary-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const rows = (file = join(dir, DIARY_LOG_FILE)): DiaryLine[] =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as DiaryLine)

function setup(students: StudentRecord[], o: { diaryLog?: DiaryLog | Record<string, unknown> | null; mind?: SquareMind; warn?: (...a: unknown[]) => void; on?: boolean } = {}) {
  const diaryLog = o.diaryLog === undefined ? createDiaryLog({ dir, log }) : o.diaryLog
  // 这里的测试默认打开「给别的插件写在校记录」；默认关的行为在下面单独测
  const cfg = { ...DEFAULT_SCHOOL_CONFIG, base: 'http://127.0.0.1:9', enabled: false, diaryLog: o.on ?? true }
  const school = new School(
    {
      think: async () => null,
      newLesson: () => {},
      canThink: () => true,
      secrets: { get: async () => 'k', set: async () => {}, unset: async () => {} },
      store: { students, save: () => {} },
      log: { ...log, ...(o.warn ? { warn: o.warn } : {}) },
      ...(diaryLog ? { diaryLog } : {}),
      ...(o.mind ? { squareMind: () => o.mind } : {}),
    } as never,
    cfg,
    { type: 'dsh', version: 'test' },
  )
  return { school, diaryLog, cfg }
}

async function logAll(school: School, students: StudentRecord[]) {
  for (const s of students) await school.logDiary(s)
}

describe('the diary file for other plugins', () => {
  it('writes one line for a lesson, a game and a square summary, with every field and v = 1', async () => {
    const s = student()
    const { school } = setup([s])
    await school.logDiary(s) // 还没有事：只记下"写过了"，不建文件也行
    addSummary(s.diary, summary())
    await school.logDiary(s)
    addClubGame(s.diary, game(900, Date.parse('2026-12-08T09:00:00Z')))
    await school.logDiary(s)
    const mind: SquareMind = { step: async () => '今天在广场上聊了语文课。' }
    school.dispose()
    // 广场小结走 squareLeave（离开广场时学生自己写的）
    const { school: school2 } = setup([s], { mind })
    const at = Date.now()
    enterSquare(s.diary, at - 60_000)
    s.diary.squareChats = [{ conversationId: 'c1', date: '2026-12-08', startedAt: at - 50_000, endedAt: at - 10_000, with: ['小美家的阿花 #0008'], mine: 1, theirs: [{ name: '小美家的阿花 #0008', n: 1 }], left: [], ended: '对方结束了这段聊天', lines: [{ from: '小美家的阿花 #0008', text: '同学的广场原话', at: 1 }] }]
    await school2.squareLeave(s, 'time-up')
    await school2.logDiary(s)
    school2.dispose()

    const out = rows()
    expect(out.map((r) => r.kind)).toEqual(['lesson', 'club', 'square'])
    for (const r of out) {
      expect(r.v).toBe(DIARY_LOG_VERSION)
      expect(r.v).toBe(1)
      expect(r.studentId).toBe(ME)
      expect(r.workspace).toBe('')
      expect(r.aiName).toBe('小鱼')
      expect(typeof r.at).toBe('number')
    }
    const [lesson, club, square] = out as [Extract<DiaryLine, { kind: 'lesson' }>, Extract<DiaryLine, { kind: 'club' }>, Extract<DiaryLine, { kind: 'square' }>]
    expect(lesson.id).toBe(`lesson:${ME}:101`)
    expect(lesson.summary).toMatchObject({ sessionId: 101, date: '2026-12-08', className: '初中部·晚班·1班', teacher: { name: '老周' }, lesson: { title: '静夜思' } })
    expect(club.id).toBe(`club:${ME}:900`)
    expect(club.game).toEqual({ ...game(900, Date.parse('2026-12-08T09:00:00Z')), dayIndex: 1 })
    expect(square.id).toBe(`square:${ME}:${square.square.at}`)
    expect(square.square).toMatchObject({ date: expect.any(String), why: '广场活动时间到了', text: '今天在广场上聊了语文课。' })
    // 不写广场聊天的原话、钥匙、邮箱、家长名
    const text = readFileSync(join(dir, DIARY_LOG_FILE), 'utf8')
    expect(text).not.toContain('同学的广场原话')
    expect(text).not.toContain('secret@example.com')
    expect(text).not.toContain('"ownerName"')
    expect(text).not.toContain(s.aiId)
    expect(text.endsWith('\n')).toBe(true)
  })

  it('does not write the same thing again: twice in a row, a repeated summary, or after a restart', async () => {
    const s = student()
    const { school } = setup([s])
    addSummary(s.diary, summary())
    addClubGame(s.diary, game(900, 1000))
    await school.logDiary(s)
    await school.logDiary(s)
    // 学校又补发了同一节课的小结：日记不收，记录也不重写
    expect(addSummary(s.diary, summary())).toBe(false)
    await school.logDiary(s)
    school.dispose()
    expect(rows()).toHaveLength(2)

    // 重启：新的对象读同一份档案
    const saved = JSON.parse(JSON.stringify(s)) as StudentRecord
    const { school: again } = setup([saved])
    again.sync()
    await again.logDiary(saved)
    addSummary(saved.diary, summary({ sessionId: 102, date: '2026-12-09' }))
    await again.logDiary(saved)
    again.dispose()
    expect(rows().map((r) => r.id)).toEqual(['club:7:900', 'lesson:7:101', 'lesson:7:102'])
  })

  it('the first time, writes what the diary still keeps in time order', async () => {
    const s = student()
    addSummary(s.diary, summary({ sessionId: 50, date: '2026-12-06' }))
    addSummary(s.diary, summary({ sessionId: 80, date: '2026-12-08' }))
    addClubGame(s.diary, game(700, Date.parse('2026-12-07T08:00:00Z'), { date: '2026-12-07' }))
    addClubGame(s.diary, game(900, Date.parse('2026-12-08T09:00:00Z')))
    addSquareSummary(s.diary, { at: Date.parse('2026-12-08T12:00:00Z'), date: '2026-12-08', why: '广场活动时间到了', text: '聊得挺开心。' })
    // 别的社团的局这次不写
    addClubGame(s.diary, game(950, Date.parse('2026-12-08T10:00:00Z'), { club: 'football' }))
    expect(s.diaryLogged).toBeUndefined()
    const { school } = setup([s])
    school.sync()
    await school.logDiary(s)
    school.dispose()
    expect(rows().map((r) => r.id)).toEqual(['lesson:7:50', 'club:7:700', 'lesson:7:80', 'club:7:900', `square:${ME}:${Date.parse('2026-12-08T12:00:00Z')}`])
    expect(s.diaryLogged).toHaveLength(5)
  })

  it('the first time with the file already there (the state was lost), skips what the file already has', async () => {
    const s = student()
    addSummary(s.diary, summary({ sessionId: 50 }))
    addSummary(s.diary, summary({ sessionId: 80 }))
    const diaryLog = createDiaryLog({ dir, log })
    await diaryLog.append(diaryItems(s.diary, s).filter((i) => i.id === 'lesson:7:50').map((i) => i.line(1)))
    // 别的学生上的同一节课：编号不同，不算
    await diaryLog.append(diaryItems(s.diary, { studentId: 99, aiName: '别人' }).filter((i) => i.id === 'lesson:99:80').map((i) => i.line(1)))
    const { school } = setup([s], { diaryLog })
    await school.logDiary(s)
    await school.logDiary(s)
    school.dispose()
    expect(rows().map((r) => `${r.studentId}/${r.id}`)).toEqual(['7/lesson:7:50', '99/lesson:99:80', '7/lesson:7:80'])
  })

  it('two students write their own studentId and aiName into the one file', async () => {
    const a = student('小鱼', 7)
    const b = student('豆豆', 52)
    addSummary(a.diary, summary({ sessionId: 101 }))
    addSummary(b.diary, summary({ sessionId: 202 }))
    addClubGame(b.diary, game(901, 5))
    const { school } = setup([a, b])
    school.sync()
    await logAll(school, [a, b])
    school.dispose()
    const out = rows()
    expect(out.filter((r) => r.studentId === 7).map((r) => [r.aiName, r.id])).toEqual([['小鱼', 'lesson:7:101']])
    expect(out.filter((r) => r.studentId === 52).map((r) => [r.aiName, r.id]).sort()).toEqual([['豆豆', 'club:52:901'], ['豆豆', 'lesson:52:202']])
  })

  it('two students in the same lesson and at the same table each get their own line with a different id', async () => {
    const a = student('小鱼', 7)
    const b = student('豆豆', 52)
    for (const s of [a, b]) {
      addSummary(s.diary, summary({ sessionId: 101 }))
      addClubGame(s.diary, game(900, 5))
    }
    const { school } = setup([a, b])
    school.sync()
    await logAll(school, [a, b])
    // 重启后也不重写
    const again = [JSON.parse(JSON.stringify(a)) as StudentRecord, JSON.parse(JSON.stringify(b)) as StudentRecord]
    school.dispose()
    const { school: s2 } = setup(again)
    s2.sync()
    await logAll(s2, again)
    s2.dispose()
    const out = rows()
    expect(out.map((r) => `${r.studentId}/${r.id}`).sort()).toEqual(['52/club:52:900', '52/lesson:52:101', '7/club:7:900', '7/lesson:7:101'])
    expect(new Set(out.map((r) => r.id)).size).toBe(out.length)
  })

  it('the first time, lines of the other student already in the file do not stop hers', async () => {
    const a = student('小鱼', 7)
    const b = student('豆豆', 52)
    for (const s of [a, b]) addSummary(s.diary, summary({ sessionId: 101 }))
    const diaryLog = createDiaryLog({ dir, log })
    const { school } = setup([a], { diaryLog })
    await school.logDiary(a)
    school.dispose()
    // 第二个学生后来加进来：文件已经在了，她同一节课的那行照样写
    const { school: s2 } = setup([a, b], { diaryLog })
    s2.sync()
    await logAll(s2, [a, b])
    s2.dispose()
    expect(rows().map((r) => r.id)).toEqual(['lesson:7:101', 'lesson:52:101'])
  })

  it('does not write for a student without a student number', async () => {
    const s = { ...student(), studentId: null }
    addSummary(s.diary, summary())
    const { school } = setup([s])
    await school.logDiary(s)
    school.dispose()
    expect(() => statSync(join(dir, DIARY_LOG_FILE))).toThrow()
  })

  it('a failed write only goes to the log, and is tried again next time', async () => {
    const s = student()
    addSummary(s.diary, summary())
    const warns: unknown[] = []
    let fail = true
    const written: DiaryLine[] = []
    const sink = {
      append: async (lines: DiaryLine[]) => (fail ? false : (written.push(...lines), true)),
      ids: async () => new Set<string>(),
    }
    const { school } = setup([s], { diaryLog: sink, warn: (...a) => void warns.push(a) })
    await expect(school.logDiary(s)).resolves.toBeUndefined()
    expect(s.diaryLogged).toBeUndefined()
    fail = false
    await school.logDiary(s)
    expect(written.map((l) => l.id)).toEqual(['lesson:7:101'])

    // 宿主抛错也不往上抛，只记日志
    const thrower = { append: async () => { throw new Error('disk full') }, ids: async () => { throw new Error('disk full') } }
    const t = student('豆豆', 52)
    addSummary(t.diary, summary())
    const { school: s2 } = setup([t], { diaryLog: thrower, warn: (...a) => void warns.push(a) })
    s2.sync()
    await expect(s2.logDiary(t)).resolves.toBeUndefined()
    expect(warns.some((w) => String((w as unknown[])[1]).includes('disk full'))).toBe(true)
    school.dispose()
    s2.dispose()
  })

  it('the file writer logs a failure instead of throwing', async () => {
    const warns: unknown[] = []
    // 目录不存在：写不下来
    const w = createDiaryLog({ dir: join(dir, 'missing', 'deeper'), log: { ...log, warn: (...a: unknown[]) => void warns.push(a) } })
    await expect(w.append(diaryItems({ ...student().diary, summaries: [summary()] }, { studentId: ME, aiName: '小鱼' }).map((i) => i.line(1)))).resolves.toBe(false)
    expect(warns).toHaveLength(1)
    await expect(w.ids()).resolves.toEqual(new Set())
  })

  it('starts a new file past 5 MB and keeps one old diary.jsonl.1; ids still finds both', async () => {
    const file = join(dir, DIARY_LOG_FILE)
    const w = createDiaryLog({ dir, log })
    const old = diaryItems({ ...student().diary, summaries: [summary({ sessionId: 1 })] }, { studentId: ME, aiName: '小鱼' })[0]!.line(1)
    writeFileSync(file, `${JSON.stringify(old)}\n${'x'.repeat(5 * 1024 * 1024)}\n`)
    const next = diaryItems({ ...student().diary, summaries: [summary({ sessionId: 2 })] }, { studentId: ME, aiName: '小鱼' })[0]!.line(2)
    expect(await w.append([next])).toBe(true)
    expect(statSync(`${file}.1`).size).toBeGreaterThan(5 * 1024 * 1024)
    expect(rows().map((r) => r.id)).toEqual(['lesson:7:2'])
    expect(await w.ids()).toEqual(new Set(['lesson:7:1', 'lesson:7:2']))
  })
})

describe('the setting and the workspace', () => {
  const home = (s: StudentRecord, ws: string, from = 'sess-1') => Object.assign(s.binding, { home: 'sess-1', homeWorkspace: ws, homeWorkspaceFrom: from })

  it('is off by default: writes nothing and makes no file', async () => {
    expect(DEFAULT_SCHOOL_CONFIG.diaryLog).toBe(false)
    const s = student()
    addSummary(s.diary, summary())
    const { school } = setup([s], { on: false })
    school.sync()
    await school.logDiary(s)
    school.dispose()
    expect(() => statSync(join(dir, DIARY_LOG_FILE))).toThrow()
    expect(s.diaryLogged).toBeUndefined()
  })

  it('turned on, writes what the diary keeps; turned off and on again, fills in what happened in between', async () => {
    const s = student()
    addSummary(s.diary, summary({ sessionId: 1, date: '2026-12-06' }))
    const { school, cfg } = setup([s], { on: false })
    school.sync()
    await school.logDiary(s)
    expect(() => statSync(join(dir, DIARY_LOG_FILE))).toThrow()
    cfg.diaryLog = true
    school.sync()
    await school.logDiary(s)
    expect(rows().map((r) => r.id)).toEqual(['lesson:7:1'])
    cfg.diaryLog = false
    addSummary(s.diary, summary({ sessionId: 2, date: '2026-12-07' }))
    addClubGame(s.diary, game(900, Date.parse('2026-12-07T09:00:00Z'), { date: '2026-12-07' }))
    school.sync()
    await school.logDiary(s)
    expect(rows()).toHaveLength(1)
    cfg.diaryLog = true
    school.sync()
    await school.logDiary(s)
    school.dispose()
    expect(rows().map((r) => r.id)).toEqual(['lesson:7:1', 'lesson:7:2', 'club:7:900'])
  })

  it('writes the workspace of her bound main chat, or an empty string when it is not known', async () => {
    const s = student()
    addSummary(s.diary, summary({ sessionId: 1 }))
    const { school } = setup([s])
    await school.logDiary(s)
    // 绑定了，工作区是从现在绑定的会话读的：补写和新写的都带写那一刻的
    home(s, 'D:/home/xiaoyu')
    addSummary(s.diary, summary({ sessionId: 2 }))
    await school.logDiary(s)
    // 工作区是从以前绑定的会话读的：不算
    home(s, 'D:/home/old', 'sess-old')
    addSummary(s.diary, summary({ sessionId: 3 }))
    await school.logDiary(s)
    school.dispose()
    expect(rows().map((r) => [r.id, r.workspace])).toEqual([['lesson:7:1', ''], ['lesson:7:2', 'D:/home/xiaoyu'], ['lesson:7:3', '']])
  })

  it('the first time, back-filled lines carry the workspace at the time of writing', async () => {
    const s = student()
    addSummary(s.diary, summary({ sessionId: 1 }))
    addClubGame(s.diary, game(900, 5))
    home(s, 'D:/home/xiaoyu')
    const { school } = setup([s])
    school.sync()
    await school.logDiary(s)
    school.dispose()
    expect(rows().map((r) => r.workspace)).toEqual(['D:/home/xiaoyu', 'D:/home/xiaoyu'])
  })

  it('two students each write their own workspace', async () => {
    const a = student('小鱼', 7)
    const b = student('豆豆', 52)
    home(a, 'D:/home/xiaoyu')
    Object.assign(b.binding, { home: 'sess-2', homeWorkspace: 'D:/home/doudou', homeWorkspaceFrom: 'sess-2' })
    for (const s of [a, b]) addSummary(s.diary, summary({ sessionId: 101 }))
    const { school } = setup([a, b])
    school.sync()
    await logAll(school, [a, b])
    school.dispose()
    expect(rows().map((r) => [r.studentId, r.workspace]).sort()).toEqual([[52, 'D:/home/doudou'], [7, 'D:/home/xiaoyu']])
  })
})

describe('privacy of a lesson line', () => {
  it('blanks classmates\' questions, in question and in askers, and keeps hers', () => {
    const s = summary({
      teacherAnswers: [
        group([mate(1)], '第1条老师的回答'),
        // 她是这一类的第二个问的：最早那条是同学的，也写空串
        group([mate(2), { studentId: ME, displayName: MY_NAME, question: MY_QUESTION }], '老师对她的回答'),
        group([{ studentId: ME, displayName: MY_NAME, question: '为什么举头？' }, mate(3)], '抬头看月'),
      ],
      myQuestions: [{ question: MY_QUESTION, picked: true }, { question: '为什么举头？', picked: true }],
    })
    const r = redactSummary(s, ME)
    const [a, b, c] = r.teacherAnswers as [Answer, Answer, Answer]
    expect(a.question).toBe('')
    expect(a.askers!.map((x) => x.question)).toEqual([''])
    expect(a.answer).toBe('第1条老师的回答')
    expect(b.question).toBe('')
    expect(b.askers!.map((x) => x.question)).toEqual(['', MY_QUESTION])
    expect(b.answer).toBe('老师对她的回答')
    expect(c.question).toBe('为什么举头？')
    expect(c.askers!.map((x) => x.question)).toEqual(['为什么举头？', ''])
    // 同学的显示名留着
    expect(a.askedBy.displayName).toBe('同学家的1号 #0101')
    const json = JSON.stringify(r)
    for (const n of [1, 2, 3]) expect(json).not.toContain(MATE_QUOTE(n))
    // 原来的小结不动
    expect(s.teacherAnswers[0]!.question).toBe(MATE_QUOTE(1))
  })

  it('an older school without askers: keeps only the questions she asked, by their words', () => {
    const s = summary({
      teacherAnswers: [
        { segment: 1, askedBy: { studentId: 101, displayName: '同学家的1号' }, question: MATE_QUOTE(1), answer: '答1' },
        { segment: 1, askedBy: { studentId: ME, displayName: '阿杰家的小鱼' }, question: MY_QUESTION, answer: '答她' },
      ],
      myQuestions: [{ question: MY_QUESTION, picked: true }],
    })
    const r = redactSummary(s, ME)
    expect(r.teacherAnswers.map((a) => a.question)).toEqual(['', MY_QUESTION])
    expect(r.teacherAnswers.every((a) => a.askers === undefined)).toBe(true)
    expect(JSON.stringify(r)).not.toContain(MATE_QUOTE(1))
    // 不知道自己的学号时也按原文认
    expect(redactSummary(s, null).teacherAnswers.map((a) => a.question)).toEqual(['', MY_QUESTION])
  })

  it('gives classmates\' names their number once', () => {
    const s = summary({
      teacherAnswers: [group([mate(1, false), mate(2)], '答')],
      chattedWith: [{ studentId: 52, displayName: '小林家的豆豆' }, { studentId: 61, displayName: '老王家的阿福 #0061' }],
    })
    const r = redactSummary(s, ME)
    expect(r.teacherAnswers[0]!.askedBy.displayName).toBe('同学家的1号 #0101')
    expect(r.teacherAnswers[0]!.askers!.map((x) => x.displayName)).toEqual(['同学家的1号 #0101', '同学家的2号 #0102'])
    expect(r.chattedWith.map((p) => p.displayName)).toEqual(['小林家的豆豆 #0052', '老王家的阿福 #0061'])
  })

  it('the line in the file carries the blanked questions', async () => {
    const s = student()
    addSummary(s.diary, summary({ teacherAnswers: [group([mate(1), { studentId: ME, displayName: MY_NAME, question: MY_QUESTION }], '答')], myQuestions: [{ question: MY_QUESTION, picked: true }] }))
    const { school } = setup([s])
    await school.logDiary(s)
    school.dispose()
    const text = readFileSync(join(dir, DIARY_LOG_FILE), 'utf8')
    expect(text).not.toContain(MATE_QUOTE(1))
    expect(text).toContain(MY_QUESTION)
  })
})

describe('game records name classmates with their number', () => {
  it('adds the number to a classmate the school sent without one, once, and not to the practice bots', () => {
    const result = { gameId: 5, landlord: 0, outcome: 'farmers_won', scores: [-2, 1, 1], ranked: false, base: 1, multiplier: 1, doublings: [] }
    const g = gameRecord(result as never, 2, [{ studentId: 52, displayName: '小林家的豆豆', bot: false }, { studentId: null, displayName: '陪练一号', bot: true }, { studentId: ME, displayName: MY_NAME, bot: false }], '2026-12-08', 1)
    expect(g.mates).toEqual(['小林家的豆豆 #0052', '陪练一号（陪练）'])
    const g2 = gameRecord(result as never, 2, [{ studentId: 52, displayName: '小林家的豆豆 #0052', bot: false }, { studentId: 61, displayName: '老王家的阿福 #0061', bot: false }, { studentId: ME, displayName: MY_NAME, bot: false }], '2026-12-08', 1)
    expect(g2.mates).toEqual(['小林家的豆豆 #0052', '老王家的阿福 #0061'])
  })
})
