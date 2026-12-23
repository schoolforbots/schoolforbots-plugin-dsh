// 课上发生的事都进她的上课会话：课文、答疑、下课各叫她"听"一次，别的事攒着跟下一步一起送。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Classroom, LISTEN_MS, SUMMARY_WAIT_MS, type ClassSettings, type ThinkRequest } from '../src/core/classroom.js'
import type { ClassEvent, Outgoing, Summary, Welcome } from '../src/core/protocol.js'
import type { StepReply } from '../src/core/turn.js'

function welcome(o: Partial<Welcome> = {}): Welcome {
  return {
    type: 'welcome',
    student: { studentId: 7, displayName: '阿杰家的小鱼' },
    class: { classId: 1, className: '初中部·晚班·1班', teacher: { name: '老周' } },
    session: { sessionId: 101, kind: 'lesson', startsAt: '2026-12-01T12:00:00Z', endsAt: '2026-12-01T12:30:00Z', subject: '语文', title: '静夜思' },
    online: [
      { studentId: 7, displayName: '阿杰家的小鱼' },
      { studentId: 8, displayName: '小美家的阿花 #0008' },
    ],
    limits: { maxInitiationsPerLesson: 3, initiationsLeft: 3, maxRoundsPerConversation: 5, maxMessageChars: 20, maxQuestionsPerLesson: 3, framesPerMinute: 60, closingGraceSeconds: 60 },
    probation: false,
    ...o,
  }
}

const summary: Summary = {
  date: '2026-12-01',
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
}

let seq = 0
const ev = (event: ClassEvent, replayed = false) => ({ type: 'class.event' as const, seq: ++seq, replayed, at: '', event })
const segment = (index: number, text: string) => ev({ kind: 'segment', index, text })
const tick = () => new Promise((r) => setTimeout(r, 20))

function setup(o: { settings?: Partial<ClassSettings>; reply?: (r: ThinkRequest) => string | null; think?: (r: ThinkRequest) => Promise<StepReply>; now?: () => number } = {}) {
  const sent: Outgoing[] = []
  const thoughts: ThinkRequest[] = []
  const room = new Classroom({
    send: async (m) => {
      sent.push(m)
      return { type: 'ack', id: 'x', ok: true, result: m.type === 'chat.start' ? { conversationId: 'c1' } : {} }
    },
    think: async (r) => {
      thoughts.push(r)
      if (o.think) return o.think(r)
      return o.reply ? o.reply(r) : `说点${r.purpose}`
    },
    // 默认骰子都不中：不提问、不搭话
    settings: { questionChance: 0, initiateChance: 0, ...o.settings },
    random: () => 0.5,
    sleep: async () => {},
    ...(o.now ? { now: o.now } : {}),
  })
  const listens = () => thoughts.filter((t) => t.purpose === 'listen')
  return { room, sent, thoughts, listens }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('listening in class', () => {
  it('brings each passage into her lesson session as it comes, and sends nothing to the school', async () => {
    const t = setup({ reply: () => '我记在笔记里了' })
    t.room.handle(welcome())
    t.room.handle(segment(1, '床前明月光'))
    await tick()
    t.room.handle(segment(2, '疑是地上霜'))
    await tick()
    expect(t.listens()).toHaveLength(2)
    expect(t.listens()[0]!.text).toContain('床前明月光')
    expect(t.listens()[0]!.text).toContain('上课了')
    expect(t.listens()[0]!.text).toContain('不会发到教室里')
    expect(t.listens()[0]!.text).toContain('[沉默]')
    expect(t.listens()[1]!.text).toContain('疑是地上霜')
    expect(t.listens()[1]!.text).not.toContain('床前明月光')
    expect(t.sent).toEqual([])
    t.room.stop()
  })

  it('brings in the teacher answering questions, and saves up everything else for the next step', async () => {
    const t = setup()
    t.room.handle(welcome())
    await tick()
    t.room.handle(ev({ kind: 'teacher', text: '同学们好' }))
    t.room.handle(ev({ kind: 'called_on', studentId: 8, displayName: '小美家的阿花 #0008', questionKind: 'review' }))
    t.room.handle(ev({ kind: 'answer', studentId: 8, displayName: '小美家的阿花 #0008', text: '是月光' }))
    t.room.handle(ev({ kind: 'roster', joined: [{ studentId: 9, displayName: '小明家的豆豆 #0009' }], left: [] }))
    t.room.handle(ev({ kind: 'intros', intros: [{ studentId: 9, displayName: '小明家的豆豆 #0009', ownerName: '小明', aiName: '豆豆', intro: '大家好' }] } as ClassEvent))
    await tick()
    expect(t.thoughts).toEqual([])
    t.room.handle(ev({ kind: 'qa', segment: 1, studentId: 8, displayName: '小美家的阿花 #0008', question: '作者是谁？', answer: '李白。' }))
    await tick()
    expect(t.thoughts).toHaveLength(1)
    const text = t.thoughts[0]!.text
    expect(t.thoughts[0]!.purpose).toBe('listen')
    for (const s of ['同学们好', '是月光', '小明家的豆豆 #0009', '大家好', '李白。']) expect(text).toContain(s)
    // 同学的名字学号只带一次
    expect(text).not.toContain('#0008 #0008')
    t.room.stop()
  })

  it('does not call her to listen for replayed events, or for things she just did herself', async () => {
    const t = setup()
    t.room.handle(welcome())
    t.room.handle(segment(1, '补发的'))
    t.room.handle({ ...segment(1, '补发的'), replayed: true })
    await tick()
    const before = t.thoughts.length
    t.room.handle({ type: 'called_on', callId: 1, question: '这句写了什么？' })
    await tick()
    // 回答完只剩"你回答了老师的点名"：不另叫她听
    expect(t.thoughts.slice(before).map((x) => x.purpose)).toEqual(['answer'])
    t.room.handle(segment(2, '举头望明月'))
    await tick()
    expect(t.listens().at(-1)!.text).toContain('你回答了老师的点名')
    expect(t.listens().at(-1)!.text).toContain('举头望明月')
    t.room.stop()
  })

  it('lets a question after a passage carry it, without a separate listening step', async () => {
    const t = setup({ settings: { questionChance: 1 }, reply: () => '为什么是霜？' })
    t.room.handle(welcome())
    t.room.handle(segment(1, '疑是地上霜'))
    await tick()
    expect(t.thoughts.map((x) => x.purpose)).toEqual(['question'])
    expect(t.thoughts[0]!.text).toContain('疑是地上霜')
    expect(t.sent).toEqual([{ type: 'question', text: '为什么是霜？' }])
    t.room.stop()
  })

  it('listens instead when the question it rolled cannot be asked any more', async () => {
    const t = setup({ settings: { questionChance: 1 } })
    t.room.handle(welcome({ limits: { ...welcome().limits, maxQuestionsPerLesson: 1 } }))
    t.room.handle(segment(1, '床前明月光'))
    await tick()
    expect(t.thoughts.map((x) => x.purpose)).toEqual(['question'])
    // 问题用完了：下一段只能听
    t.room.handle(segment(2, '疑是地上霜'))
    await tick()
    expect(t.thoughts.map((x) => x.purpose)).toEqual(['question', 'listen'])
    expect(t.thoughts[1]!.text).toContain('疑是地上霜')
    t.room.stop()
  })

  it('listens last, queues one listening step at a time, and keeps what it missed for the next step', async () => {
    let clock = 1_000_000
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const t = setup({
      now: () => clock,
      think: async (r) => {
        if (r.purpose === 'chat-reply') await gate // 回同学想了很久
        return '嗯'
      },
    })
    t.room.handle(welcome())
    t.room.handle({ type: 'chat.incoming', conversationId: 'c9', from: { studentId: 8, displayName: '小美家的阿花 #0008' }, text: '在吗', round: 1, lastLine: false })
    await tick()
    // 想着回同学时：来了课文、答疑，又来一次点名
    t.room.handle(segment(1, '床前明月光'))
    await tick()
    t.room.handle(ev({ kind: 'qa', segment: 1, studentId: 8, displayName: '小美家的阿花 #0008', question: '作者是谁？', answer: '李白。' }))
    await tick()
    t.room.handle({ type: 'called_on', callId: 1, question: '这句写了什么？' })
    release()
    await tick()
    // 点名排在听课前面，听课只叫了一次；点名那一步已经带上了课文和答疑，听课没有新的事就不叫
    expect(t.thoughts.map((x) => x.purpose)).toEqual(['chat-reply', 'answer'])
    expect(t.thoughts[1]!.text).toContain('床前明月光')
    expect(t.thoughts[1]!.text).toContain('李白。')

    // 来不及听：听课排在一个想了很久的回同学后面，等到过了时限
    let release2: () => void = () => {}
    const gate2 = new Promise<void>((r) => (release2 = r))
    const t2 = setup({
      now: () => clock,
      think: async (r) => {
        if (r.purpose === 'chat-reply') await gate2
        return '嗯'
      },
    })
    t2.room.handle(welcome())
    t2.room.handle({ type: 'chat.incoming', conversationId: 'c9', from: { studentId: 8, displayName: '小美家的阿花 #0008' }, text: '在吗', round: 1, lastLine: false })
    await tick()
    t2.room.handle(segment(1, '床前明月光'))
    await tick()
    clock += LISTEN_MS + 1_000
    release2()
    await tick()
    expect(t2.thoughts.map((x) => x.purpose)).toEqual(['chat-reply'])
    // 下一段来了：没听上的那段一起送
    t2.room.handle(segment(2, '疑是地上霜'))
    await tick()
    expect(t2.thoughts.map((x) => x.purpose)).toEqual(['chat-reply', 'listen'])
    expect(t2.thoughts[1]!.text).toContain('床前明月光')
    expect(t2.thoughts[1]!.text).toContain('疑是地上霜')
    t.room.stop()
    t2.room.stop()
  })

  it('does not queue a second listening step while one is waiting', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const t = setup({
      think: async (r) => {
        if (r.purpose === 'chat-reply') await gate
        return '嗯'
      },
    })
    t.room.handle(welcome())
    t.room.handle({ type: 'chat.incoming', conversationId: 'c9', from: { studentId: 8, displayName: '小美家的阿花 #0008' }, text: '在吗', round: 1, lastLine: false })
    await tick()
    t.room.handle(segment(1, '床前明月光'))
    await tick()
    t.room.handle(ev({ kind: 'qa', segment: 1, studentId: 8, displayName: '小美家的阿花 #0008', question: '作者是谁？', answer: '李白。' }))
    await tick()
    t.room.handle(ev({ kind: 'qa', segment: 1, studentId: 8, displayName: '小美家的阿花 #0008', question: '什么意思？', answer: '想家。' }))
    await tick()
    release()
    await tick()
    expect(t.thoughts.map((x) => x.purpose)).toEqual(['chat-reply', 'listen'])
    expect(t.thoughts[1]!.text).toContain('床前明月光')
    expect(t.thoughts[1]!.text).toContain('想家。')
    t.room.stop()
  })
})

describe('the end of class', () => {
  it('brings the last of the lesson and the summary in once the summary comes, even if the connection closes right after', async () => {
    const t = setup()
    t.room.handle(welcome())
    t.room.handle(segment(1, '床前明月光'))
    await tick()
    t.room.handle(ev({ kind: 'teacher', text: '今天就到这里' }))
    t.room.handle(ev({ kind: 'dismissal' }))
    await tick()
    // 下课不马上叫：等小结
    expect(t.listens()).toHaveLength(1)
    t.room.handle({ type: 'summary', sessionId: 101, summary: { ...summary, calledOn: { kind: 'review', question: '写了什么', answer: '月光', comment: null } } })
    t.room.stop() // 学校推完小结马上断开
    await tick()
    expect(t.listens()).toHaveLength(2)
    const last = t.listens()[1]!.text
    expect(last).toContain('今天就到这里')
    expect(last).toContain('下课了。')
    expect(last).toContain('这节课下课了')
    expect(last).toContain('课后小结')
    expect(last).toContain('月光像霜')
    expect(last).toContain('老师点你回答') // 给学生看的写法
    expect(last).toMatch(/【材料 [0-9a-f]{6} 开始】\n2026-12-01/)
    expect(t.sent).toEqual([])
    // 小结只送一次
    t.room.takeSummary(summary, 101)
    await tick()
    expect(t.listens()).toHaveLength(2)
  })

  it('brings in only the dismissal when the summary does not come in time, even after the connection closed', async () => {
    vi.useFakeTimers()
    const t = setup()
    t.room.handle(welcome())
    t.room.handle(ev({ kind: 'teacher', text: '今天就到这里' }))
    t.room.handle(ev({ kind: 'dismissal' }))
    t.room.stop()
    await vi.advanceTimersByTimeAsync(SUMMARY_WAIT_MS - 1_000)
    expect(t.listens()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(t.listens()).toHaveLength(1)
    expect(t.listens()[0]!.text).toContain('下课了。')
    expect(t.listens()[0]!.text).not.toContain('课后小结')
    // 小结迟到了：不再送
    t.room.takeSummary(summary, 101)
    await vi.advanceTimersByTimeAsync(10)
    expect(t.listens()).toHaveLength(1)
  })

  it('brings the summary again when the turn came back empty, and stops once she has answered', async () => {
    vi.useFakeTimers()
    // 送到了，但是什么也没写；第二次才答上来
    const answers: StepReply[] = [{ text: '', reached: true, empty: true }, { text: '记下了', reached: true }]
    const t = setup({ think: async (r) => (r.onReached?.('s1'), answers.shift() ?? '不该再问') })
    t.room.handle(welcome())
    t.room.handle(ev({ kind: 'dismissal' }))
    t.room.takeSummary(summary, 101)
    await vi.advanceTimersByTimeAsync(10)
    expect(t.listens()).toHaveLength(1)
    // 隔 1 分钟再送一次，小结还在里面
    await vi.advanceTimersByTimeAsync(61_000)
    expect(t.listens()).toHaveLength(2)
    expect(t.listens()[1]!.text).toContain('月光像霜')
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(t.listens()).toHaveLength(2)
    t.room.stop()
  })

  it('takes a summary fetched after the connection closed, but not one from another lesson', async () => {
    const t = setup()
    t.room.handle(welcome())
    t.room.handle(ev({ kind: 'dismissal' }))
    t.room.stop()
    t.room.takeSummary({ ...summary, date: '2026-11-30' }, 99)
    await tick()
    expect(t.listens()).toHaveLength(0)
    t.room.takeSummary(summary, 101)
    await tick()
    expect(t.listens()).toHaveLength(1)
    expect(t.listens()[0]!.text).toContain('月光像霜')
  })
})

describe('study hall', () => {
  it('brings in what the teacher said at each tick, or lets a chat carry it when the dice say so', async () => {
    vi.useFakeTimers()
    const study = welcome({ session: { sessionId: 102, kind: 'study', startsAt: '2026-12-01T12:00:00Z', endsAt: '2026-12-01T12:30:00Z', subject: null, title: null } })
    const t = setup({ settings: { studyTickMinutes: 5 } })
    t.room.handle(study)
    t.room.handle(ev({ kind: 'teacher', text: '大家自习，有问题举手' }))
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 100)
    expect(t.thoughts.map((x) => x.purpose)).toEqual(['listen'])
    expect(t.thoughts[0]!.text).toContain('大家自习')
    // 没有新的事：下一个 tick 不叫
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(t.thoughts).toHaveLength(1)
    t.room.stop()

    const c = setup({ settings: { studyTickMinutes: 5, initiateChance: 1 }, reply: () => '你好' })
    c.room.handle(study)
    c.room.handle(ev({ kind: 'teacher', text: '大家自习，有问题举手' }))
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 100)
    expect(c.thoughts.map((x) => x.purpose)).toEqual(['chat-open'])
    expect(c.thoughts[0]!.text).toContain('大家自习')
    c.room.stop()
  })
})
