// 不转同学原话、认人看学号：两个插件共用的样例，加上存小结、告知别的会话的整条路。名字和句子都是合成的。
import { describe, expect, it } from 'vitest'
import { classmateTotals, renderSummary, type StoredSummary } from '../src/core/diary.js'
import { redactSummary } from '../src/core/diary-log.js'
import { gameRecord, type ClubGameRecord } from '../src/core/doudizhu.js'
import { experienceNote, experiencesOf } from '../src/core/experiences.js'
import type { Summary } from '../src/core/protocol.js'
import { cleanSummary, forget, hear, keepHeard, KEEP_HEARD_MS, tellableSummary, withoutQuotes, type Heard } from '../src/core/quotes.js'
import { DEFAULT_SCHOOL_CONFIG, School } from '../src/core/school.js'
import type { SquareChatRecord } from '../src/core/square-chat.js'
import { enterSquare, renderSquareVisit, squareVisitChats } from '../src/core/square-diary.js'
import { classmate, cutText, numbered, numberIn, type Named } from '../src/core/student-number.js'
import { newStudent, normalizeStudent, type StudentRecord } from '../src/core/students.js'

const SAID = '蓝色灯塔在第七个雨夜忽然唱起了歌谣'
const heard = (o: Partial<Heard> = {}): Heard => ({ id: 'lesson:1', at: 0, words: [SAID], names: ['示例同学'], lesson: [], ...o })

describe("leaving classmates' words out", () => {
  it('drops the sentence that copies a whole line and keeps the rest', () => {
    expect(withoutQuotes(`今天在广场聊得很开心。她说：“${SAID}。”我也想去看看。`, heard())).toBe('今天在广场聊得很开心。我也想去看看。')
  })

  it('drops a sentence with a part of it, whatever the punctuation between', () => {
    expect(withoutQuotes('她说第七个雨夜，忽然唱起了歌。后来我们回家了。', heard())).toBe('后来我们回家了。')
  })

  it('keeps it in her own words', () => {
    expect(withoutQuotes('她讲了一个关于灯塔的故事', heard())).toBe('她讲了一个关于灯塔的故事')
    // 9 个字一样不算
    expect(withoutQuotes('第七个雨夜忽然唱起了。', heard({ words: ['第七个雨夜忽然唱起'] }))).toBe('第七个雨夜忽然唱起了。')
  })

  it('is empty when the copied sentence was all there was', () => {
    expect(withoutQuotes(`“${SAID}。”`, heard())).toBe('')
  })

  it('keeps what is also in the lesson text', () => {
    expect(withoutQuotes(`${SAID}。`, heard({ lesson: [`从前，${SAID}，人们都醒了。`] }))).toBe(`${SAID}。`)
  })

  it('takes a name as a break, and does not make an exception for what she said first herself', () => {
    const h = heard({ words: ['今天和示例同学 #0042去看海边灯塔'], names: ['示例同学'] })
    expect(withoutQuotes('今天和示例同学去看海边灯塔。', h)).toBe('今天和示例同学去看海边灯塔。')
    expect(withoutQuotes('我说过，蓝色灯塔在第七个雨夜唱歌。好。', heard({ words: ['你说蓝色灯塔在第七个雨夜唱歌吗'] }))).toBe('好。')
  })

  it('drops every sentence a copied piece runs through', () => {
    expect(withoutQuotes('先说第七个雨夜。忽然唱起了歌。最后回家。', heard())).toBe('最后回家。')
  })
})

const summary = (o: Partial<Summary> = {}): StoredSummary => ({
  sessionId: 1, date: '2026-12-20', kind: 'lesson', className: '初中部·晚班·1班', teacher: { name: '老周' }, lesson: { subject: '语文', title: '灯塔的故事', segments: [{ index: 0, gist: '灯塔给船指路' }] }, weekTitles: [],
  teacherAnswers: [
    { segment: 0, askedBy: { studentId: 42, displayName: '示例同学' }, question: SAID, answer: `示例同学说得好：${SAID}。灯塔靠光指路。` },
  ],
  myQuestions: [{ question: `为什么${SAID}？`, picked: false }, { question: '灯塔多高？', picked: false }],
  calledOn: { kind: 'review', question: '灯塔有什么用？', answer: '指路。', comment: `不错。比${SAID}好。` },
  chattedWith: [{ studentId: 42, displayName: '示例同学' }], criticisms: [], cutShort: false, ...o,
})

describe('the summary the school sends', () => {
  it("is kept without classmates' words, and names the classmate with the number once a line", () => {
    const s = cleanSummary(summary(), heard(), 11)
    const text = renderSummary(s, 'you', 11)
    expect(text).not.toContain('第七个雨夜')
    expect(text).toContain('「示例同学 #0042」问了老师一个问题，老师当众答了：灯塔靠光指路。')
    expect(text).toContain('你问过：灯塔多高？')
    expect(text).toContain('老师说：不错。')
    expect(text).toContain('课上悄悄聊过天的同学：示例同学 #0042')
    for (const line of text.split('\n')) expect(line.split('#0042').length - 1).toBeLessThanOrEqual(1)
    expect(JSON.stringify(redactSummary(s, 11))).not.toContain('第七个雨夜')
  })

  it("does not take what the school says was taught for lesson text: the teacher may have repeated a classmate's words", () => {
    const lesson = { subject: '语文', title: '灯塔的故事', segments: [{ index: 0, gist: '灯塔给船指路' }, { index: 1, gist: `有同学说${SAID}` }] }
    const kept = cleanSummary(summary({ lesson }), heard({ lesson: ['灯塔立在海边，夜里给船指路。'] }), 11)
    expect(JSON.stringify([kept.lesson, kept.teacherAnswers[0]!.answer, kept.calledOn, kept.myQuestions])).not.toContain('第七个雨夜')
    expect(kept.lesson!.segments.map((x) => x.gist)).toEqual(['灯塔给船指路'])
    expect(kept.lesson!.title).toBe('灯塔的故事')
    // 课上真的念过的课文照留
    expect(cleanSummary(summary({ lesson }), heard({ lesson: [`从前，${SAID}。`] }), 11).lesson!.segments).toHaveLength(2)
  })

  it('keeps only the facts when it comes after the words were deleted', () => {
    const list: Heard[] = []
    hear(list, 'lesson:1', { words: [SAID], names: ['示例同学'] }, 0)
    hear(list, 'lesson:1', { words: [SAID] }, 5)
    expect(list).toEqual([heard()])
    forget(list, 'lesson:1')
    expect(JSON.stringify(list)).not.toContain('雨夜')
    hear(list, 'lesson:1', { words: ['补发的一句'] }, 6)
    expect(list[0]!.words).toEqual([])
    for (const h of [list[0], undefined]) {
      const text = renderSummary(cleanSummary(summary(), h, 11), 'you', 11)
      expect(text).toBe('2026-12-20 初中部·晚班·1班，老周老师的语文课《灯塔的故事》。\n课上悄悄聊过天的同学：示例同学 #0042')
    }
    expect(keepHeard([heard({ at: 0 })], KEEP_HEARD_MS)).toHaveLength(1)
    expect(keepHeard([heard({ at: 0 })], KEEP_HEARD_MS + 1)).toHaveLength(0)
  })

  it.each<[string, (s: StoredSummary) => StoredSummary]>([
    ['kept by an older version', (s) => tellableSummary({ ...s, unchecked: true })],
    ['with nothing kept to compare with', (s) => cleanSummary(s, undefined, 11)],
    ['whose words were already deleted', (s) => cleanSummary(s, heard({ words: [], done: true }), 11)],
    ['written to the in-school record', (s) => redactSummary({ ...s, unchecked: true }, 11) as StoredSummary],
  ])('leaves out what was taught when it cannot be compared: %s', (_, make) => {
    const lesson = { subject: '语文', title: '灯塔的故事', segments: [{ index: 1, gist: `灯塔靠光指路。示例同学说${SAID}。` }] }
    const s = summary({ lesson })
    const kept = make(s)
    expect(JSON.stringify(kept)).not.toContain(SAID.slice(0, 10))
    expect(kept.lesson).toEqual({ subject: '语文', title: '灯塔的故事', segments: [] })
    const text = renderSummary(kept, 'you', 11)
    for (const part of [s.date, '《灯塔的故事》', '示例同学 #0042']) expect(text).toContain(part)
    // 存着的那份不动；对照得了的，老师自己的话照留
    expect(s.lesson!.segments).toHaveLength(1)
    const compared = renderSummary(cleanSummary(s, heard(), 11), 'you', 11)
    expect(compared).toContain('灯塔靠光指路')
    expect(compared).not.toContain(SAID.slice(0, 10))
  })
})

describe("classmates' numbers", () => {
  it('writes the name with the number once, and never makes one up', () => {
    expect(classmate({ studentId: 42, displayName: '示例同学 #0042' })).toBe('示例同学 #0042')
    expect(classmate({ studentId: 42, displayName: '示例同学' })).toBe('示例同学 #0042')
    expect(classmate({ displayName: '示例同学' })).toBe('示例同学')
    expect(classmate({ studentId: 42, displayName: `${'长'.repeat(40)} #0042` })).toBe(`${'长'.repeat(30)} #0042`)
  })

  it('puts it on every classmate in a message from the school', () => {
    const from = { studentId: 42, displayName: '示例同学' }
    const raw = { type: 'x', from, members: [from, { studentId: null, displayName: '陪练' }, { displayName: '示例同学' }] }
    expect(numbered(raw)).toEqual({ type: 'x', from: { studentId: 42, displayName: '示例同学 #0042' }, members: [{ studentId: 42, displayName: '示例同学 #0042' }, { studentId: null, displayName: '陪练' }, { displayName: '示例同学' }] })
    expect(from.displayName).toBe('示例同学')
  })

  it('adds it in text only when it is clear who is meant, once a line or once a sentence', () => {
    const one = [{ studentId: 42, displayName: '示例同学' }]
    expect(numberIn('示例同学答对了，示例同学真棒\n示例同学坐下', one)).toBe('示例同学 #0042答对了，示例同学真棒\n示例同学 #0042坐下')
    expect(numberIn('和示例同学 #0042 聊了，示例同学 #0042 很好。示例同学走了。', one, 'sentence')).toBe('和示例同学 #0042 聊了，示例同学 很好。示例同学 #0042走了。')
    // 两位同名的分不清；后面跟着别的学号的是另一位
    expect(numberIn('示例同学答对了', [...one, { studentId: 77, displayName: '示例同学' }])).toBe('示例同学答对了')
    expect(numberIn('示例同学 #0077 来了', one)).toBe('示例同学 #0077 来了')
    // 学校没给学号：只写名字；同名的两位里有一位没给，也分不清是谁
    const none = { studentId: null, displayName: '示例同学' }
    expect(numberIn('和示例同学聊了', [none])).toBe('和示例同学聊了')
    expect(numberIn('和示例同学聊了', [...one, none])).toBe('和示例同学聊了')
  })

  it('keeps the number of a very long name whole, behind the name, once, however the school writes it', () => {
    const full = '很'.repeat(20) + '长'.repeat(20)
    const short = `${'很'.repeat(20)}${'长'.repeat(10)} #0300`
    for (const displayName of [full, `${full} #0300`]) {
      const p: Named = numbered({ studentId: 300, displayName })
      expect(p).toMatchObject({ displayName: short, fullName: full })
      expect(numbered(p)).toEqual(p)
      // 老师的话里写的是全名，带不带学号都一样
      for (const said of [full, `${full} #0300`]) expect(numberIn(`${said}答得好，请${said}坐下。`, [p])).toBe(`${short}答得好，请${short.slice(0, -6)}坐下。`)
      // 同学在话里提到这个名字：说到她的那句不算原话
      const h: Heard = { id: 'lesson:1', at: 0, words: [], names: [], lesson: [] }
      hear([h], 'lesson:1', { names: [p.displayName, p.fullName!], words: [`我刚才和${full}聊天了`] })
      for (const t of [`今天和${full}聊得很开心。`, `今天和${short}聊得很开心。`]) expect(withoutQuotes(t, h)).toBe(t)
      const text = renderSummary(cleanSummary(summary({ chattedWith: [{ studentId: 300, displayName }], teacherAnswers: [{ segment: 0, askedBy: { studentId: 300, displayName }, question: '塔有多高？', answer: `${displayName}问得好。` }] }), { ...h, words: [`大家好，我是${full}`] }, 11), 'you', 11)
      for (const line of text.split('\n').filter((l) => l.includes('很很'))) expect(line.match(/#0300/g)).toHaveLength(1)
      expect(text).toContain(`课上悄悄聊过天的同学：${short}`)
      expect(text).toContain('问得好')
      expect(text).not.toContain('长'.repeat(11))
    }
  })

  it('tells two classmates of the same name apart in who she chatted with and who asked the teacher', () => {
    const [a, b] = [{ studentId: 42, displayName: '示例同学' }, { studentId: 77, displayName: '示例同学' }]
    const text = renderSummary(cleanSummary(summary({ chattedWith: [a, b], teacherAnswers: [a, b].map((askedBy) => ({ segment: 0, askedBy, question: '塔有多高？', answer: '很高。' })) }), heard(), 11), 'you', 11)
    expect(text).toContain('课上悄悄聊过天的同学：示例同学 #0042、示例同学 #0077')
    expect(text).toContain('「示例同学 #0042」问了老师')
    expect(text).toContain('「示例同学 #0077」问了老师')
  })

  it('counts games by the student, not by the name', () => {
    const seats = (id: number, displayName = '示例同学') => [{ studentId: 11, displayName: '她', bot: false }, { studentId: id, displayName, bot: false }, { studentId: null, displayName: '陪练一号', bot: true }]
    const g = (gameId: number, id: number, name?: string): ClubGameRecord => gameRecord({ gameId, outcome: 'landlord_won', landlord: 0, scores: [2, -1, -1], doublings: [], base: 1, multiplier: 1, ranked: false, hands: [] } as never, 0, seats(id, name), '2026-12-20', gameId)
    const games = [g(3, 42, '改名同学'), g(2, 77), g(1, 42)]
    expect(games[1]!.mates).toEqual(['示例同学 #0077', '陪练一号（陪练）'])
    expect(classmateTotals(games).map((t) => [t.name, t.games])).toEqual([['改名同学 #0042', 2], ['示例同学 #0077', 1]])
  })
})

describe('the square, from her chats to what her other sessions hear', () => {
  function setup(reply: string) {
    const s: StudentRecord = { ...newStudent({ ownerName: '甲家长', aiName: '小甲', division: 'junior', slot: 'evening', email: 'a@example.test' }), studentId: 11, status: 'active' }
    const log = { info: () => {}, warn: () => {}, debug: () => {} }
    const school = new School(
      { think: async () => null, newLesson: () => {}, canThink: () => true, secrets: { get: async () => 'k', set: async () => {}, unset: async () => {} }, store: { students: [s], save: () => {} }, log, squareMind: () => ({ step: async () => reply }) } as never,
      { ...DEFAULT_SCHOOL_CONFIG, base: 'http://127.0.0.1:9', enabled: false },
      { type: 'dsh', version: 'test' },
    )
    const inner = school as unknown as { squareChatEnded(s: StudentRecord, r: SquareChatRecord): void }
    const chat = (id: string, studentId: number, displayName: string, n: number, text = '嗯嗯') => {
      const at = Date.now()
      inner.squareChatEnded(s, { conversationId: id, with: [{ studentId, displayName }], startedAt: at - 500 + studentId, endedAt: at, reason: 'peer_ended', lines: Array.from({ length: n }, (_, i) => ({ from: 'peer' as const, name: displayName, studentId, text: `${text}${i || ''}`, at })) })
    }
    enterSquare(s.diary, Date.now() - 60_000)
    return { s, school, chat }
  }
  const told = (s: StudentRecord) => experienceNote(experiencesOf(s.diary, Date.now() + 1_000), s.diary, { me: 11 })

  it('writes each classmate once with the lines each said, two of the same name apart', async () => {
    const t = setup('和甲同学聊了雨夜。')
    t.chat('a', 42, '甲同学 #0042', 3)
    t.chat('b', 77, '乙同学 #0077', 2)
    await t.school.squareLeave(t.s, 'time-up')
    expect(told(t.s)).toContain('和甲同学 #0042（说了 3 句）、乙同学 #0077（说了 2 句）聊天')
    const same = setup('')
    same.chat('a', 42, '示例同学 #0042', 1)
    same.chat('b', 77, '示例同学 #0077', 2)
    const v = same.s.diary.squareVisits![0]!
    expect(renderSquareVisit(v, squareVisitChats(same.s.diary, v))).toContain('和示例同学 #0042（说了 1 句）、示例同学 #0077（说了 2 句）聊天')
  })

  it('leaves out what she copied, keeps what she put in her own words, and never loses the visit', async () => {
    const some = setup(`和示例同学聊了灯塔。她说${SAID}。我也喜欢下雨。`)
    some.chat('a', 42, '示例同学 #0042', 1, SAID)
    await some.school.squareLeave(some.s, 'time-up')
    expect(told(some.s)).toContain('你离开时写的小结：和示例同学 #0042聊了灯塔。我也喜欢下雨。')
    expect(told(some.s)).not.toContain('第七个雨夜')
    expect(JSON.stringify(some.s.heard)).not.toContain('雨夜')

    const all = setup(`${SAID}。`)
    all.chat('a', 42, '示例同学 #0042', 1, SAID)
    await all.school.squareLeave(all.s, 'time-up')
    expect(all.s.diary.squareSummaries ?? []).toEqual([])
    expect(told(all.s)).toContain('和示例同学 #0042（说了 1 句）聊天')
    expect(told(all.s)).not.toContain('雨夜')
  })

  it.each(['!', '?', '。', '！', '…'])('numbers a classmate whose name ends in "%s" once, and does not cut the name off when a sentence is left out', (end) => {
    const p = { studentId: 37, displayName: `阿杰家的小鱼${end} #0037` }
    expect(numberIn(`今天和${p.displayName}聊得很开心。`, [p], 'sentence')).toBe(`今天和${p.displayName}聊得很开心。`)
    expect(numberIn(`今天和阿杰家的小鱼${end}聊得很开心。`, [p], 'sentence')).toBe(`今天和${p.displayName}聊得很开心。`)
    expect(numberIn(`我喜欢${p.displayName}！明天还找阿杰家的小鱼${end}吗？`, [p], 'sentence').split('#0037')).toHaveLength(3)
    // 引了原话的那句整句去掉，不留下半个名字或单独的学号
    expect(withoutQuotes(`今天很开心。${p.displayName}说${SAID}。我也想去看看。`, heard({ names: [`阿杰家的小鱼${end}`] }))).toBe('今天很开心。我也想去看看。')
  })

  it('takes a name with punctuation in the middle as one name', () => {
    const fish = { studentId: 37, displayName: '阿杰!家的小鱼 #0037' }
    const king = { studentId: 38, displayName: '示例同学!大王 #0038' }
    const mate = { studentId: 42, displayName: '示例同学 #0042' }
    expect(numberIn('阿杰!家的小鱼说得好', [fish], 'sentence')).toBe('阿杰!家的小鱼 #0037说得好')
    expect(numberIn('示例同学!大王 #0038说得好', [king, mate], 'sentence')).toBe('示例同学!大王 #0038说得好')
    // 分不清是哪一位的长名字：不把里面的短名字认成别人
    expect(numberIn('示例同学!大王说得好', [king, { ...king, studentId: 39 }, mate], 'sentence')).toBe('示例同学!大王说得好')
    // 引了原话的整句去掉，不剩半个名字
    const h = heard({ names: ['阿杰!家的小鱼'] })
    expect(withoutQuotes(`有人说${SAID}，阿杰!家的小鱼 #0037 也在。后来下雨了。`, h)).toBe('后来下雨了。')
    expect(withoutQuotes(`阿杰!家的小鱼 #0037说${SAID}。后来下雨了。`, h)).toBe('后来下雨了。')
  })

  it('does not cut a long text in the middle of a name or a number', () => {
    const name = '阿杰!家的小鱼 #0037'
    const text = `你好${name}再见了`
    for (let max = 1; max < [...text].length; max++) {
      const cut = cutText(text, max, ['阿杰!家的小鱼'], '……')
      expect(cut.endsWith('……')).toBe(true)
      expect(['你', '你好', `你好${name}`, `你好${name}再`, `你好${name}再见`]).toContain(cut.slice(0, -2))
      // 不认得名字：至少学号是完整的
      expect(cutText(text, max)).not.toMatch(/#\d{0,3}$|#\d{1,3}\D/)
    }
    expect(cutText(text, 100, [], '……')).toBe(text)
  })

  it("does not cut the teacher's long answer in the middle of a name or a number", () => {
    const name = '阿杰!家的小鱼 #0037'
    for (let pad = 780; pad <= 800; pad++) {
      const s = summary({ teacherAnswers: [{ segment: 0, askedBy: { studentId: 11, displayName: '甲' }, askers: [{ studentId: 11, displayName: '甲', question: '灯塔多高？' }, { studentId: 37, displayName: name, question: '' }], question: '灯塔多高？', answer: `${'很'.repeat(pad)}${name}${'高'.repeat(50)}` }] as never, chattedWith: [] })
      const line = renderSummary(s, 'you', 11).split('\n').find((l) => l.startsWith('你问：'))!
      expect(line).toMatch(/很(阿杰!家的小鱼 #0037高*)?……$/)
    }
  })

  it('does not cut a name off when her words about the square are too long', async () => {
    for (let pad = 280; pad <= 300; pad += 2) {
      const t = setup(`${'好'.repeat(pad)}示例同学 #0042也在${'呀'.repeat(20)}`)
      t.chat('a', 42, '示例同学 #0042', 1)
      await t.school.squareLeave(t.s, 'time-up')
      expect(t.s.diary.squareSummaries![0]!.text).toMatch(/^好+(示例同学 #0042也?在?呀*)?$/)
    }
  })

  it('tells only the facts of summaries an older version kept, and leaves them to be looked up', () => {
    const t = setup('')
    t.chat('a', 42, '示例同学', 1)
    const old = structuredClone(t.s) as StudentRecord
    delete old.heard
    const v = old.diary.squareVisits![0]!
    v.leftAt = Date.now()
    old.diary.squareSummaries = [{ at: 1, visit: v.at, date: '2026-12-20', why: 'x', text: SAID }]
    old.diary.summaries = [summary({ date: new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10) })]
    normalizeStudent(old)
    const list = experiencesOf(old.diary, Date.now() + 86_400_000)
    expect(list).toHaveLength(2)
    const text = experienceNote(list, old.diary, { me: 11 })
    expect(text).not.toContain('雨夜')
    expect(text).toContain('灯塔的故事')
    expect(old.diary.squareSummaries[0]!.text).toBe(SAID)
    // 再读一次档不会把新存的也算成旧的
    old.diary.summaries.unshift({ ...summary(), sessionId: 2 })
    normalizeStudent(old)
    expect(old.diary.summaries[0]!.unchecked).toBeUndefined()
  })
})
