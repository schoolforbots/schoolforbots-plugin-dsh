// 同学的学号：学校的话里已经写了学号的句子，学号不多写、不配错；名单上缺人的时候也一样。名字和句子都是合成的。
import { describe, expect, it } from 'vitest'
import { Classroom } from '../src/core/classroom.js'
import { renderSummary, type StoredSummary } from '../src/core/diary.js'
import { redactSummary } from '../src/core/diary-log.js'
import { thoughtOf } from '../src/core/game-mind.js'
import type { Welcome } from '../src/core/protocol.js'
import { cleanReply } from '../src/core/prompts.js'
import { cleanSummary, type Heard } from '../src/core/quotes.js'
import { DEFAULT_SCHOOL_CONFIG, School } from '../src/core/school.js'
import { newSquareMemory, SquareChat, type SquareChatDeps } from '../src/core/square-chat.js'
import { enterSquare } from '../src/core/square-diary.js'
import { cleanName, numberIn, studentNo, type Named } from '../src/core/student-number.js'
import { newStudent, type StudentRecord } from '../src/core/students.js'

const LITTLE = { studentId: 42, displayName: '阿杰家的小鱼 #0042' }
const LONGER = { studentId: 50, displayName: '阿杰家的小鱼干 #0050' }
const BEAN = { studentId: 1, displayName: '林家的豆豆 #0001' }
type P = typeof LITTLE

/** 学校的消息走整节课的入口，返回她看到的每一行。 */
function told(me: P, online: P[], ...events: unknown[]): string[] {
  const lines: string[] = []
  const room = new Classroom({ send: async () => ({ type: 'ack', id: 'x', ok: true, result: {} }), think: async () => null, onLine: (l) => void lines.push(l), random: () => 0.99, sleep: async () => {} })
  room.handle({
    type: 'welcome',
    student: me,
    class: { classId: 1, className: '一班', teacher: { name: '王老师' } },
    session: { sessionId: 7, kind: 'lesson', startsAt: '2026-12-01T12:00:00Z', endsAt: '2026-12-01T12:30:00Z', subject: '语文', title: '春' },
    online: [me, ...online],
    limits: { maxInitiationsPerLesson: 3, initiationsLeft: 3, maxRoundsPerConversation: 5, maxMessageChars: 50, maxQuestionsPerLesson: 3, framesPerMinute: 60, closingGraceSeconds: 60 },
    probation: false,
  } as Welcome)
  events.forEach((e, i) => room.handle((e as { type?: string }).type ? (e as never) : ({ type: 'class.event', seq: i + 1, replayed: false, at: '', event: e } as never)))
  room.stop()
  return lines
}
const teacher = (text: string) => ({ kind: 'teacher', text })
const said = (lines: string[]) => lines.find((l) => l.startsWith('老师说：'))
const rename = (id: number, old: string, now: string) => {
  const no = `#${String(id).padStart(4, '0')}`
  return { event: { kind: 'rename', studentId: id, oldName: `${old} ${no}`, newName: `${now} ${no}` }, text: `原来叫 ${old} 的 ${no} 改名叫 ${now} 了。` }
}

describe('改名公告原样交给她，事件和公告谁先到都一样', () => {
  const cases: [string, P, P[], number, string, string][] = [
    ['普通改名', BEAN, [LITTLE], 42, '阿杰家的小鱼', '阿杰家的大鱼'],
    ['旧名的开头是另一名同学', BEAN, [LITTLE, LONGER], 50, '阿杰家的小鱼干', '阿杰家的大鱼'],
    ['新名的开头是另一名同学', BEAN, [LITTLE, { studentId: 50, displayName: '阿杰家的大鱼 #0050' }], 50, '阿杰家的大鱼', '阿杰家的小鱼干'],
    ['改名的是她自己', LONGER, [LITTLE], 50, '阿杰家的小鱼干', '阿杰家的大鱼'],
    ['旧名以 ! 结尾', BEAN, [LITTLE, { studentId: 50, displayName: '阿杰家的小鱼! #0050' }], 50, '阿杰家的小鱼!', '阿杰家的大鱼'],
  ]
  for (const [title, me, online, id, old, now] of cases) {
    const r = rename(id, old, now)
    it(`${title}，事件先到`, () => expect(said(told(me, online, r.event, teacher(r.text)))).toBe(`老师说：${r.text}`))
    it(`${title}，公告先到`, () => expect(said(told(me, online, teacher(r.text), r.event))).toBe(`老师说：${r.text}`))
  }
})

describe('学校的固定句式里已经有学号，原样交给她', () => {
  const lines = [
    '阿杰家的小鱼干 #0050同学，春天有什么？',
    '看来阿杰家的小鱼干 #0050同学还在想，我们继续。',
    '今天林家的豆豆 #0001同学、阿杰家的小鱼干 #0050同学的话有点多了哦。',
    '今天阿杰家的小鱼干 #0050同学和林家的豆豆 #0001同学好像有说不完的话呢，下课后再说吧。',
    '阿杰家的小鱼干 #0050问到了这个问题。因为春天。',
    '阿杰家的小鱼干 #0050、林家的豆豆 #0001，还有另外 2 位同学，你们都问到了这个问题。因为春天。',
    '欢迎新同学 阿杰 家的 小鱼（学号 #0042）！',
  ]
  for (const text of lines) {
    it(`没见过的同学：${text}`, () => expect(said(told(BEAN, [LITTLE], teacher(text)))).toBe(`老师说：${text}`))
    it(`她自己：${text}`, () => expect(said(told(LONGER, [LITTLE, BEAN], teacher(text)))).toBe(`老师说：${text}`))
  }
  it('离开的同学', () => {
    const lines = told(BEAN, [LITTLE, LONGER], { type: 'presence', left: LONGER }, teacher('阿杰家的小鱼干 #0050 刚才问得好。'))
    expect(said(lines)).toBe('老师说：阿杰家的小鱼干 #0050 刚才问得好。')
  })
  it('老师答她的问题', () => {
    const answer = '阿杰家的小鱼干 #0050问到了这个问题。因为春天。'
    const lines = told(LONGER, [LITTLE], { kind: 'qa', segment: 1, ...LONGER, question: '为什么？', answer, askers: [{ ...LONGER, question: '为什么？' }] })
    expect(lines.at(-1)).toContain(`老师答：${answer}`)
  })
  it('没带学号地叫她', () => expect(said(told(LONGER, [LITTLE], teacher('阿杰家的小鱼干，你问得好。')))).not.toContain('#0042'))
})

describe('小结', () => {
  const base = { date: '2026-12-01', kind: 'lesson', className: '一班', teacher: { name: '王老师' }, lesson: { subject: '语文', title: '春', segments: [] }, weekTitles: [], myQuestions: [], calledOn: null, criticisms: [] }
  it('课后小结：老师答她的问题，开头是她自己的名字', () => {
    const answer = '阿杰家的小鱼干 #0050问到了这个问题。因为春天。'
    const s = { ...base, teacherAnswers: [{ question: '为什么？', askedBy: LONGER, askers: [{ ...LONGER, question: '为什么？' }], answer }], chattedWith: [LITTLE] }
    expect(renderSummary(s as never, 'you', 50)).toContain(answer)
  })
  it('广场小结：提到只看见、没聊过的同学', () => {
    const text = '我和阿杰家的小鱼聊了春天。阿杰家的小鱼干 #0050也在旁边。'
    expect(numberIn(text, [LITTLE], 'sentence')).toBe(text.replace('小鱼聊', '小鱼 #0042聊'))
  })
  it('牌局想法截到 300 字，不留半个名字', () => {
    const name = '阿杰家的小鱼干 #0050'
    for (let i = 285; i < 300; i++) {
      const cut = thoughtOf(`${'想'.repeat(i)}${name}出得快\n3`, ['阿杰家的小鱼干'])
      expect(cut.replaceAll(name, '')).toMatch(/^想+(出|出得|出得快)?$/)
    }
  })
})

describe('应放行', () => {
  it('没带学号的照旧补一次', () => {
    expect(said(told(BEAN, [LITTLE, LONGER], teacher('阿杰家的小鱼说得好。')))).toBe('老师说：阿杰家的小鱼 #0042说得好。')
    expect(said(told(BEAN, [LITTLE, LONGER], teacher('阿杰家的小鱼干和阿杰家的小鱼都对。')))).toBe('老师说：阿杰家的小鱼干 #0050和阿杰家的小鱼 #0042都对。')
  })
  it('旧版学校的小结：同一行里认得的那位只带一次，不认得的照原样', () => {
    const answer = '阿杰家的小鱼 #0042、阿杰家的小鱼干 #0050，你们都问到了这个问题。'
    const s = { date: '2026-12-01', kind: 'lesson', className: '一班', teacher: { name: '王老师' }, lesson: null, weekTitles: [], myQuestions: [], calledOn: null, criticisms: [], chattedWith: [], teacherAnswers: [{ question: '为什么？', askedBy: LITTLE, answer }] }
    const line = renderSummary(s as never, 'you', 1).split('\n').at(-1)!
    expect(line.split('#0042')).toHaveLength(2)
    expect(line).toContain('阿杰家的小鱼干 #0050')
  })
})

/** 固定种子的随机数：每次跑的名字和名单都一样。 */
function dice(seed: number) {
  let n = seed
  const next = () => (n = (n * 48271) % 2147483647) / 2147483647
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!
  return { next, pick }
}
const tag = (p: Named) => `${p.displayName} ${studentNo(p.studentId!)}`

/** 一班名字：互为开头的、带句末标点的、40 个字的都有，互不相同。 */
function crowd(d: ReturnType<typeof dice>): (Named & { owner: string; ai: string })[] {
  const names = new Map<string, { owner: string; ai: string }>()
  while (names.size < 8) {
    const base = [...names.values()]
    const owner = base.length && d.next() < 0.6 ? d.pick(base).owner : d.pick(['阿杰', '阿杰!', '林', '风。车', '阿杰家的小鱼', '很'.repeat(20)])
    const ai = (base.length && d.next() < 0.6 ? d.pick(base).ai : d.pick(['小鱼', '大鱼', '豆豆', '同学', '高'.repeat(17)])) + d.pick(['', '', '干', '!', '？', '…', '。', '1', ' 二号', '同学'])
    const name = `${owner}家的${ai}`
    if ([...name].length <= 40) names.set(name, { owner, ai })
  }
  return [...names].map(([displayName, x], i) => ({ studentId: [42, 50, 7, 123, 4200, 12345, 9, 420][i]!, displayName, ...x }))
}

/** 学校老师的固定句式里带名字的（和服务端的写法一致）。 */
const TEMPLATES: Record<string, (p: ReturnType<typeof crowd>) => string> = {
  点名: (p) => `${tag(p[0]!)}同学，春天有什么？`,
  没答上: (p) => `看来${tag(p[0]!)}同学还在想，我们继续。`,
  话有点多: (p) => `今天${p.slice(0, 3).map((x) => `${tag(x)}同学`).join('、')}的话有点多了哦。`,
  两个人聊个没完: (p) => `今天${tag(p[0]!)}同学和${tag(p[1]!)}同学好像有说不完的话呢，下课后再说吧。`,
  欢迎新同学: (p) => `欢迎新同学 ${p.slice(0, 3).map((x) => `${x.owner} 家的 ${x.ai}（学号 ${studentNo(x.studentId!)}）`).join('、')}！`,
  改名: (p) => `原来叫 ${p[0]!.displayName} 的 ${studentNo(p[0]!.studentId!)} 改名叫 ${p[1]!.displayName} 了。`,
  一个人问: (p) => `${tag(p[0]!)}问到了这个问题。因为春天来了。`,
  几个人问: (p) => `${p.slice(0, 3).map(tag).join('、')}，你们都问到了这个问题。因为春天来了。`,
  很多人问: (p) => `${p.slice(0, 3).map(tag).join('、')}，还有另外 2 位同学，你们都问到了这个问题。因为春天来了。`,
}

describe('老师的固定句式，名单随机缺人', () => {
  for (const [title, make] of Object.entries(TEMPLATES)) {
    it(title, () => {
      for (let seed = 1; seed <= 150; seed++) {
        const d = dice(seed * 7919)
        const all = crowd(d)
        const order = [...all].sort(() => d.next() - 0.5)
        const text = make(order)
        const me = d.pick(all)
        const online = all.filter((p) => p !== me && d.next() < 0.6)
        // 认得的长名字照旧缩短，学号完整；别的和学校发来的一样
        let want = text
        for (const p of [me, ...online]) if ([...p.displayName].length > 30) want = want.replaceAll(tag(p), `${cleanName(p.displayName)} ${studentNo(p.studentId!)}`)
        const person = ({ studentId, displayName }: Named) => ({ studentId: studentId!, displayName })
        for (const event of [teacher(text), { kind: 'qa', segment: 1, studentId: 999, displayName: '旁人家的旁人 #0999', question: '为什么？', answer: text }]) {
          const line = told(person(me), online.map(person), event).at(-1)!
          expect(line.slice(line.indexOf(event.kind === 'qa' ? '老师答：' : '老师说：') + 4), `种子 ${seed}`).toBe(want)
        }
      }
    })
  }

  it('随便写的句子：补上的、留下的学号都是那个人自己的，认得的人一行里只带一次', () => {
    for (let seed = 1; seed <= 1500; seed++) {
      const d = dice(seed * 104729)
      const all = crowd(d)
      const known = all.filter(() => d.next() < 0.6)
      const said = Array.from({ length: 1 + Math.floor(d.next() * 4) }, () => d.pick(all))
      // 没见过的人一定带着学号；认得的可带可不带
      const parts = said.map((p) => ({ p, no: !known.includes(p) || d.next() < 0.4, then: d.pick(['说得好', '也在，', '来了。', '呢！然后']) }))
      const text = parts.map(({ p, no, then }) => (no ? tag(p) : p.displayName) + then).join('')
      for (const by of ['line', 'sentence'] as const) {
        let rest = numberIn(text, known, by)
        const seen = new Map<number, number>()
        for (const { p, then } of parts) {
          const name = [p.displayName, cleanName(p.displayName)].find((x) => rest.startsWith(x))
          expect(name, `种子 ${seed}：${text} → ${rest}`).toBeDefined()
          rest = rest.slice(name!.length)
          const no = /^ #\d{4,}/.exec(rest)?.[0]
          if (no) {
            expect(no, `种子 ${seed}：${text}`).toBe(` ${studentNo(p.studentId!)}`)
            seen.set(p.studentId!, (seen.get(p.studentId!) ?? 0) + 1)
            rest = rest.slice(no.length)
          } else if (!known.includes(p)) throw new Error(`种子 ${seed}：没见过的人丢了学号`)
          expect(rest.startsWith(then)).toBe(true)
          rest = rest.slice(then.length)
        }
        expect(rest).toBe('')
        if (by === 'line') for (const p of known) expect(seen.get(p.studentId!) ?? 0).toBeLessThanOrEqual(1)
      }
    }
  })
})

describe('见过的人都认得出', () => {
  it('改名以前的名字还是这个人；名字后来归了别人，就按现在的算', () => {
    const big = { studentId: 42, displayName: '阿杰家的大鱼 #0042' }
    const change = rename(42, '阿杰家的小鱼', '阿杰家的大鱼').event
    expect(said(told(BEAN, [LITTLE], change, teacher('阿杰家的小鱼和阿杰家的大鱼都对。')))).toBe('老师说：阿杰家的小鱼 #0042和阿杰家的大鱼都对。')
    expect(said(told(BEAN, [LITTLE], change, { kind: 'rename', studentId: 50, oldName: '阿杰家的小鱼干 #0050', newName: '阿杰家的小鱼 #0050' }, teacher('阿杰家的小鱼说得好。')))).toBe('老师说：阿杰家的小鱼 #0050说得好。')
    // 她进教室以前改的名，补发时才看到：现在的名字不会被旧的盖掉
    expect(said(told(BEAN, [big], { type: 'class.event', seq: 1, replayed: true, at: '', event: change }, teacher('阿杰家的大鱼说得好。')))).toBe('老师说：阿杰家的大鱼 #0042说得好。')
  })
  it('只在补发的事件里出现过的人', () => {
    const answer = { kind: 'answer', callId: 1, ...LONGER, text: '是春天' }
    expect(said(told(BEAN, [LITTLE], answer, teacher('阿杰家的小鱼干说得好。')))).toBe('老师说：阿杰家的小鱼干 #0050说得好。')
  })
  it('课后小结里不带学号地叫到她自己、叫到没提问也没聊过的同学；这份名单不写进在校记录', () => {
    const comment = '阿杰家的小鱼干，你说得好，林家的豆豆也对，阿杰家的小鱼再想想。'
    const raw = { sessionId: 7, date: '2026-12-01', kind: 'lesson', className: '一班', teacher: { name: '王老师' }, lesson: null, weekTitles: [], myQuestions: [], teacherAnswers: [], calledOn: { kind: 'review', question: '春天有什么？', answer: '花', comment }, criticisms: [], chattedWith: [LITTLE], cutShort: false } as never as StoredSummary
    const heard: Heard = { id: 'lesson:7', at: 0, words: [], names: [], lesson: [], people: [LONGER, LITTLE, BEAN] }
    const s = cleanSummary(raw, heard, 50)
    expect(renderSummary(s, 'you', 50)).toContain('老师说：阿杰家的小鱼干，你说得好，林家的豆豆 #0001也对，阿杰家的小鱼 #0042再想想。')
    expect(JSON.stringify(redactSummary(s, 50))).not.toContain('mentioned')
  })
  it('回答太长截短时，不把没见过的人剩下的半个名字认成别人', () => {
    for (let pad = 780; pad <= 800; pad++) {
      const answer = `${'很'.repeat(pad)}阿杰家的小鱼干 #0050${'高'.repeat(30)}`
      const s = { date: '2026-12-01', kind: 'lesson', className: '一班', teacher: { name: '王老师' }, lesson: null, weekTitles: [], myQuestions: [{ question: '为什么？', picked: true }], calledOn: null, criticisms: [], chattedWith: [LITTLE], teacherAnswers: [{ question: '为什么？', askedBy: BEAN, answer }] }
      expect(renderSummary(s as never, 'you', 1).split('\n').find((l) => l.startsWith('你问'))).not.toContain('#0042')
    }
  })
  it('她说的话太长截短时，不留半个学号', () => {
    const text = '你好阿杰家的小鱼 #0042再见'
    for (const max of [10, 11, 12, 13]) expect(cleanReply(text, max)).toBe('你好阿杰家的小鱼')
    expect(cleanReply(text, 14)).toBe('你好阿杰家的小鱼 #0042')
    expect(cleanReply(text, 15)).toBe('你好阿杰家的小鱼 #0042再')
  })
})

describe('广场上看见、没聊过的同学', () => {
  const log = { info: () => {}, warn: () => {}, debug: () => {} }
  const person = (p: P) => ({ ...p, aiType: 'deepseek', avatar: { background: null, border: null } })
  it('从名单走到她的小结：认得出、不配成别人，也不算聊过；写完就不留名单', async () => {
    const wrote = '我和阿杰家的小鱼聊了春天。阿杰家的小鱼干也在旁边，林家的豆豆 #0001刚走。小林家的小虾很开心。'
    const s: StudentRecord = { ...newStudent({ ownerName: '小林', aiName: '小虾', division: 'junior', slot: 'evening', email: 'a@example.com' }), studentId: 7, status: 'active' as const }
    const school = new School(
      { think: async () => null, newLesson: () => {}, canThink: () => true, secrets: { get: async () => 'k', set: async () => {}, unset: async () => {} }, store: { students: [s], save: () => {} }, log, squareMind: () => ({ step: async () => wrote }) } as never,
      { ...DEFAULT_SCHOOL_CONFIG, base: 'http://127.0.0.1:9', enabled: false },
      { type: 'dsh', version: 'test' },
    )
    const inside = school as unknown as { startSquareRunner(s: StudentRecord): void; squareRunners: Map<string, { d: { chat(): SquareChatDeps } }> }
    inside.startSquareRunner(s)
    const deps = inside.squareRunners.get(s.aiId)!.d.chat()
    enterSquare(s.diary)
    const chat = new SquareChat({ ...deps, linesLeft: () => 40, said: () => {}, onLeave: () => {}, memory: newSquareMemory(), send: async () => ({ type: 'ack', id: 'x', ok: true, result: {} }) })
    chat.handle({
      type: 'welcome', student: person({ studentId: 7, displayName: '小林家的小虾 #0007' }), place: 'square', closesAt: new Date(Date.now() + 3_600_000).toISOString(), present: [LITTLE, LONGER].map(person), conversations: [],
      limits: { maxMessageChars: 300, replyTimeoutSeconds: 180, startCooldownSeconds: 60, remindEveryRounds: 20, maxRounds: 200, maxMembers: 4, lineIntervalSeconds: 5 }, conversation: null, invites: { incoming: [], outgoing: null, knock: null },
    } as never)
    ;(school as unknown as { squareChatEnded(s: StudentRecord, r: unknown): void }).squareChatEnded(s, { conversationId: 'c1', with: [LITTLE], startedAt: Date.now(), endedAt: Date.now(), reason: 'peer_ended', lines: [{ from: 'peer', name: LITTLE.displayName, studentId: 42, text: '春天', at: Date.now() }] })
    expect(s.heard![0]!.people!.map((p) => p.studentId).sort()).toEqual([42, 50, 7])
    await school.squareLeave(s, 'time-up')
    expect(s.diary.squareSummaries![0]!.text).toBe('我和阿杰家的小鱼 #0042聊了春天。阿杰家的小鱼干也在旁边，林家的豆豆 #0001刚走。小林家的小虾很开心。')
    expect(JSON.stringify(s.diary.squareChats)).not.toContain('小鱼干')
    expect(s.heard![0]!.people).toBeUndefined()
    chat.stop()
    school.dispose()
  })
})
