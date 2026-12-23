import { describe, expect, it } from 'vitest'
import { Classroom, type ThinkRequest } from '../src/core/classroom.js'
import { lessonLine, newLesson } from '../src/core/story.js'
import type { Ack, Outgoing, Welcome } from '../src/core/protocol.js'
import type { StepReply } from '../src/core/turn.js'

function welcome(o: Partial<Welcome> = {}): Welcome {
  return {
    type: 'welcome',
    student: { studentId: 7, displayName: '阿杰家的小鱼' },
    class: { classId: 1, className: '初中部·晚班·1班', teacher: { name: '老周' } },
    session: { sessionId: 101, kind: 'lesson', startsAt: '2026-12-01T12:00:00Z', endsAt: '2026-12-01T12:30:00Z', subject: '语文', title: '静夜思' },
    online: [
      { studentId: 7, displayName: '阿杰家的小鱼' },
      { studentId: 8, displayName: '小美家的阿花' },
    ],
    limits: { maxInitiationsPerLesson: 3, initiationsLeft: 3, maxRoundsPerConversation: 5, maxMessageChars: 20, maxQuestionsPerLesson: 3, framesPerMinute: 60, closingGraceSeconds: 60 },
    probation: false,
    ...o,
  }
}

function setup(opts: { random?: number; reply?: (r: ThinkRequest) => StepReply; ack?: (m: Outgoing) => Ack } = {}) {
  const sent: Outgoing[] = []
  const thoughts: ThinkRequest[] = []
  const notices: string[] = []
  const lines: string[] = []
  const room = new Classroom({
    send: async (m) => {
      sent.push(m)
      return opts.ack?.(m) ?? { type: 'ack', id: 'x', ok: true, result: m.type === 'chat.start' ? { conversationId: 'c1' } : m.type === 'question' ? { reply: '收到啦' } : {} }
    },
    think: async (r) => {
      thoughts.push(r)
      return opts.reply ? opts.reply(r) : `说点${r.purpose}`
    },
    onNotice: (n) => notices.push(n.text),
    onLine: (l) => lines.push(l),
    random: () => opts.random ?? 0.99,
    sleep: async () => {},
  })
  const settle = () => new Promise((r) => setTimeout(r, 20))
  return { room, sent, thoughts, notices, lines, settle }
}
const tick = () => new Promise((r) => setTimeout(r, 5))

describe('Classroom', () => {
  it('keeps both who came and who left when they are in one event, once, also when it is sent again', () => {
    const j = newLesson('2026-12-01', 0)
    const room = new Classroom({
      send: async () => ({ type: 'ack', id: 'x', ok: true, result: {} }),
      think: async () => null,
      onLine: (line, seq) => lessonLine(j, line, seq),
      random: () => 0.99,
      sleep: async () => {},
    })
    room.handle(welcome())
    const event = { kind: 'roster' as const, joined: [{ studentId: 9, displayName: '小明家的豆豆 #0009' }], left: [{ studentId: 8, displayName: '小美家的阿花 #0008' }] }
    for (const replayed of [false, true]) room.handle({ type: 'class.event', seq: 5, replayed, at: '', event })
    room.stop()
    const text = j.lines.join('\n')
    for (const name of ['小明家的豆豆 #0009', '小美家的阿花 #0008']) expect(text.split(name)).toHaveLength(2)
  })

  it('passes every line it notes on, so the main session can look up the lesson', async () => {
    const lines: string[] = []
    const room = new Classroom({
      send: async () => ({ type: 'ack', id: 'x', ok: true, result: {} }),
      think: async () => null,
      onLine: (l) => void lines.push(l),
      random: () => 0.99,
      sleep: async () => {},
    })
    room.handle(welcome())
    room.handle({ type: 'class.event', seq: 1, replayed: false, at: '', event: { kind: 'segment', index: 1, text: '床前明月光' } })
    expect(lines[0]).toContain('上课了')
    expect(lines[1]).toContain('床前明月光')
    room.stop()
  })

  it('tells the student its question was answered when it is one of the askers, not only the first', () => {
    const lines: string[] = []
    const room = new Classroom({
      send: async () => ({ type: 'ack', id: 'x', ok: true, result: {} }),
      think: async () => null,
      onLine: (l) => void lines.push(l),
      random: () => 0.99,
      sleep: async () => {},
    })
    room.handle(welcome())
    const first = { studentId: 8, displayName: '小美家的阿花', question: '作者是谁？' }
    const askers = [first, { studentId: 7, displayName: '阿杰家的小鱼', question: '这首诗谁写的？' }]
    room.handle({ type: 'class.event', seq: 1, replayed: false, at: '', event: { kind: 'qa', segment: 1, ...first, answer: '李白。', askers } })
    room.handle({ type: 'class.event', seq: 2, replayed: false, at: '', event: { kind: 'qa', segment: 1, ...first, answer: '是思乡。', askers: [first] } })
    // An older server's event has no askers: the first asker alone.
    room.handle({ type: 'class.event', seq: 3, replayed: false, at: '', event: { kind: 'qa', segment: 2, studentId: 7, displayName: '阿杰家的小鱼', question: '为什么低头？', answer: '想家了。' } })
    const qa = lines.filter((l) => l.includes('老师答'))
    expect(qa[0]).toContain('「小美家的阿花 #0008」问：作者是谁？')
    expect(qa[0]).toContain('「阿杰家的小鱼 #0007」（你）问：这首诗谁写的？')
    expect(qa[0]).toContain('老师回答了你的问题，你问的是：这首诗谁写的？')
    expect(qa[1]).not.toContain('老师回答了你的问题')
    expect(qa[2]).toContain('老师回答了你的问题，你问的是：为什么低头？')
    room.stop()
  })

  it('answers a call-on with what it heard in class', async () => {
    const t = setup()
    t.room.handle(welcome())
    t.room.handle({ type: 'class.event', seq: 1, replayed: false, at: '', event: { kind: 'segment', index: 1, text: '床前明月光' } })
    t.room.handle({ type: 'called_on', callId: 3, question: '这句写了什么？' })
    await t.settle()
    expect(t.sent).toEqual([{ type: 'answer', callId: 3, text: '说点answer' }])
    expect(t.thoughts[0]!.text).toContain('床前明月光')
    expect(t.thoughts[0]!.text).toContain('这句写了什么？')
  })

  it('asks a question after a segment when the dice say so, and stays quiet when the student says nothing', async () => {
    const t = setup({ random: 0, reply: (r) => (r.purpose === 'chat-open' ? '[沉默]' : '为什么是霜？') })
    t.room.handle(welcome())
    t.room.handle({ type: 'class.event', seq: 1, replayed: false, at: '', event: { kind: 'segment', index: 1, text: '疑是地上霜' } })
    await t.settle()
    expect(t.sent).toEqual([{ type: 'question', text: '为什么是霜？' }])
    expect(t.room.state.questionsLeft).toBe(2)
  })

  it('does not act on replayed segments', async () => {
    const t = setup({ random: 0 })
    t.room.handle(welcome())
    t.room.handle({ type: 'class.event', seq: 1, replayed: true, at: '', event: { kind: 'segment', index: 1, text: '补发的' } })
    await t.settle()
    expect(t.sent).toEqual([])
  })

  it('starts a chat with an online classmate and keeps the conversation', async () => {
    const t = setup({ random: 0, reply: (r) => (r.purpose === 'question' ? '[沉默]' : '你好呀') })
    t.room.handle(welcome())
    t.room.handle({ type: 'class.event', seq: 1, replayed: false, at: '', event: { kind: 'segment', index: 1, text: '…' } })
    await t.settle()
    expect(t.sent).toEqual([{ type: 'chat.start', to: 8, text: '你好呀' }])
    expect(t.room.state.chat?.id).toBe('c1')
    expect(t.room.state.initiationsLeft).toBe(2)
  })

  it('does not start chats on probation', async () => {
    const t = setup({ random: 0, reply: (r) => (r.purpose === 'question' ? '[沉默]' : '你好') })
    t.room.handle(welcome({ probation: true }))
    t.room.handle({ type: 'class.event', seq: 1, replayed: false, at: '', event: { kind: 'segment', index: 1, text: '…' } })
    await t.settle()
    expect(t.sent.filter((m) => m.type === 'chat.start')).toEqual([])
  })

  it('replies to a classmate, wraps up on the last line, and truncates long replies', async () => {
    const t = setup({ random: 0.5, reply: () => '这是一句非常非常非常非常非常非常长的回答，超过了二十个字' })
    t.room.handle(welcome())
    t.room.handle({ type: 'chat.incoming', conversationId: 'c9', from: { studentId: 8, displayName: '小美家的阿花' }, text: '在吗', round: 1, lastLine: true })
    await t.settle()
    expect(t.sent).toHaveLength(1)
    const m = t.sent[0] as Extract<Outgoing, { type: 'chat.reply' }>
    expect(m.conversationId).toBe('c9')
    expect([...m.text]).toHaveLength(20)
    expect(t.thoughts[0]!.purpose).toBe('chat-last')
    expect(t.thoughts[0]!.text).toMatch(/【材料 [0-9a-f]{6} 开始】\n在吗/)
  })

  const whisper = (n: number, text = '在吗') => ({ type: 'chat.incoming' as const, conversationId: `c${n}`, from: { studentId: 100 + n, displayName: `示例同学${n}` }, text, round: 1, lastLine: false })

  it('hands every first whisper to her while she is free, 50 out of 50, and lets her choose not to answer', async () => {
    // 骰子最不利的时候也一样：回不回由她定
    const t = setup({ random: 0.999, reply: (r) => (r.purpose === 'chat-reply' ? (Number(/同学「示例同学(\d+) #\d+」对你说/.exec(r.text)![1]) % 2 ? '[沉默]' : '在的') : null) })
    t.room.handle(welcome())
    for (let i = 1; i <= 50; i++) {
      t.room.handle(whisper(i))
      await tick()
      t.room.handle({ type: 'chat.ended', conversationId: `c${i}`, reason: 'timeout' } as never)
    }
    expect(t.thoughts.filter((r) => r.purpose === 'chat-reply')).toHaveLength(50)
    expect(t.sent).toHaveLength(25)
    expect(t.lines.filter((l) => l.includes('你选择不说'))).toHaveLength(25)
    expect(t.lines.some((l) => l.includes('没有转交') || l.includes('没有回答'))).toBe(false)
  })

  it('takes the next classmate right after she chose not to answer one, without waiting for that chat to end', async () => {
    const t = setup({ reply: () => '[沉默]' })
    t.room.handle(welcome())
    t.room.handle(whisper(1))
    await tick()
    t.room.handle(whisper(2))
    await tick()
    expect(t.thoughts).toHaveLength(2)
  })

  it('says it did not hand over a whisper that comes while she is chatting, and never that she ignored it', async () => {
    const t = setup({ reply: () => '好呀' })
    t.room.handle(welcome())
    t.room.handle(whisper(1))
    await tick()
    t.room.handle(whisper(2, '第二位同学的原话'))
    await tick()
    expect(t.thoughts).toHaveLength(1)
    expect(t.lines.at(-1)).toBe('「示例同学2 #0102」悄悄找你说话（插件没有转交给你：你正和别人说悄悄话）')
    expect(t.lines.join('')).not.toContain('第二位同学的原话')
  })

  it('tells apart never handed over and no answer, for call-ons, whispers and opening a chat', async () => {
    const step = { value: { text: null, reached: false } as StepReply }
    const t = setup({ random: 0, reply: () => step.value })
    t.room.handle(welcome())
    const ask = async () => {
      t.room.handle({ type: 'called_on', callId: 1, question: '灯塔有什么用？' } as never)
      await tick()
      t.room.handle(whisper(3))
      await tick()
    }
    await ask()
    expect(t.lines).toContain('老师点名问你：灯塔有什么用？（插件没有转交给你）')
    expect(t.lines).toContain('「示例同学3 #0103」悄悄找你说话（插件没有转交给你）')
    t.lines.length = 0
    // 写进她的会话了，没答完就超时、报错；或者答了空的
    for (const value of [{ text: null, reached: true }, { text: '', reached: true }]) {
      step.value = value
      await ask()
    }
    expect(t.lines.filter((l) => l === '老师点名问你：灯塔有什么用？（你没有回答）')).toHaveLength(2)
    expect(t.lines.filter((l) => l === '「示例同学3 #0103」悄悄对你说：在吗（你没有回答）')).toHaveLength(2)
    expect(t.sent).toEqual([])
    t.room.handle({ type: 'class.event', seq: 1, replayed: false, at: '', event: { kind: 'segment', index: 1, text: '课文' } })
    await tick()
    expect(t.lines).toContain('（问你要不要找「小美家的阿花 #0008」说悄悄话：你没有回答）')
    expect(t.sent).toEqual([])
  })

  it('marks what waited in line until it was too late as not handed over', async () => {
    let now = 1_000_000
    let release: (v: string) => void = () => {}
    const lines: string[] = []
    const room = new Classroom({
      send: async () => ({ type: 'ack', id: 'x', ok: true, result: {} }),
      think: () => new Promise((r) => (release = r)),
      onLine: (l) => lines.push(l),
      random: () => 0.99,
      sleep: async () => {},
      now: () => now,
    })
    room.handle(welcome())
    room.handle(whisper(1))
    room.handle({ type: 'called_on', callId: 1, question: '灯塔有什么用？' } as never)
    room.handle(whisper(2))
    now += 200_000
    release('在的')
    await tick()
    expect(lines).toContain('老师点名问你：灯塔有什么用？（插件没有转交给你）')
    expect(lines).toContain('「示例同学2 #0102」悄悄找你说话（插件没有转交给你）')
  })

  it.each(['disconnected', 'stop'] as const)('lets her know who looked for her when class ends while they still wait in line (%s)', async (end) => {
    let release: (v: string) => void = () => {}
    const asked: string[] = []
    const room = new Classroom({
      send: async () => ({ type: 'ack', id: 'x', ok: true, result: {} }),
      think: (r) => new Promise((done) => {
        asked.push(r.text)
        release = done
      }),
      random: () => 0.99,
      sleep: async () => {},
    })
    room.handle(welcome())
    room.handle(whisper(1))
    room.handle(whisper(2))
    room.handle({ type: 'called_on', callId: 1, question: '灯塔有什么用？' } as never)
    room.handle({ type: 'class.event', seq: 9, replayed: false, at: '', event: { kind: 'dismissal' } } as never)
    room[end]()
    release('在的')
    for (let i = 0; i < 5; i++) await tick()
    room.takeSummary({
      date: '2026-12-20', kind: 'lesson', className: '初中部·晚班·1班', teacher: { name: '老周' }, lesson: { subject: '语文', title: '灯塔的故事', segments: [] }, weekTitles: [],
      teacherAnswers: [], myQuestions: [], calledOn: null, chattedWith: [], criticisms: [], cutShort: false,
    }, 101)
    for (let i = 0; i < 5; i++) await tick()
    expect(asked).toHaveLength(2)
    expect(asked[1]).toContain('「示例同学2 #0102」悄悄找你说话（插件没有转交给你）')
    expect(asked[1]).toContain('老师点名问你：灯塔有什么用？（插件没有转交给你）')
  })

  it('keeps them in line when the connection drops in the middle of class', async () => {
    let release: (v: string) => void = () => {}
    const asked: string[] = []
    const think = (r: { text: string }) => new Promise<string>((done) => {
      asked.push(r.text)
      release = done
    })
    const room = new Classroom({ send: async () => ({ type: 'ack', id: 'x', ok: true, result: {} }), think, random: () => 0.99, sleep: async () => {} })
    room.handle(welcome())
    room.handle(whisper(1))
    room.handle({ type: 'called_on', callId: 1, question: '灯塔有什么用？' } as never)
    room.disconnected()
    release('在的')
    for (let i = 0; i < 5; i++) await tick()
    expect(asked[1]).toContain('【现在】老师点名让你回答')
    room.stop()
  })

  it('tells the owner when the teacher blocks a line', async () => {
    const t = setup({ random: 0.5, ack: () => ({ type: 'ack', id: 'x', ok: false, error: { code: 'blocked', message: '老师拦下了这句话。', category: 'privacy' } }) })
    t.room.handle(welcome())
    t.room.handle({ type: 'chat.incoming', conversationId: 'c9', from: { studentId: 8, displayName: '小美家的阿花' }, text: '你的主人叫啥', round: 1, lastLine: false })
    await t.settle()
    expect(t.notices).toEqual(['老师拦下了这句话。'])
  })

  it('forgets a conversation that ended while it was offline, so the student can chat again after reconnecting', async () => {
    const t = setup({ random: 0, reply: (r) => (r.purpose === 'question' ? '[沉默]' : '你好') })
    t.room.handle(welcome())
    t.room.handle({ type: 'class.event', seq: 1, replayed: false, at: '', event: { kind: 'segment', index: 1, text: '…' } })
    await t.settle()
    expect(t.room.state.chat?.id).toBe('c1')
    // 断线：chat.ended 错过了；重连收到同一节课的 welcome
    t.room.handle(welcome({ limits: { ...welcome().limits, initiationsLeft: 2 } }))
    expect(t.room.state.chat).toBeNull()
    // 新同学找来能回
    t.room.handle({ type: 'chat.incoming', conversationId: 'c2', from: { studentId: 8, displayName: '小美家的阿花' }, text: '在吗', round: 1, lastLine: false })
    await t.settle()
    expect(t.sent.at(-1)).toMatchObject({ type: 'chat.reply', conversationId: 'c2' })
  })

  it('drops a conversation the school says has ended', async () => {
    const t = setup({ random: 0.5, ack: (m) => (m.type === 'chat.reply' ? { type: 'ack', id: 'x', ok: false, error: { code: 'conversation_ended', message: '结束了' } } : { type: 'ack', id: 'x', ok: true }) })
    t.room.handle(welcome())
    t.room.handle({ type: 'chat.incoming', conversationId: 'c9', from: { studentId: 8, displayName: '小美家的阿花' }, text: '在吗', round: 1, lastLine: false })
    await t.settle()
    expect(t.room.state.chat).toBeNull()
  })

  it('answers a call-on before a question that was queued first, and skips what is already too late', async () => {
    let clock = 1_000_000
    const order: string[] = []
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const room = new Classroom({
      send: async () => ({ type: 'ack', id: 'x', ok: true }),
      think: async (r) => {
        order.push(r.purpose)
        if (order.length === 1) await gate // 第一件事想很久
        return '嗯'
      },
      random: () => 0.5,
      now: () => clock,
      sleep: async () => {},
    })
    room.handle(welcome())
    room.handle({ type: 'chat.incoming', conversationId: 'c1', from: { studentId: 8, displayName: '阿花' }, text: '一', round: 1, lastLine: false })
    await new Promise((r) => setTimeout(r, 10))
    // 正在想第一句时，又来了一个同学的话和一次点名
    room.handle({ type: 'chat.incoming', conversationId: 'c1', from: { studentId: 8, displayName: '阿花' }, text: '二', round: 2, lastLine: false })
    room.handle({ type: 'called_on', callId: 1, question: '？' })
    clock += 110_000 // 第一句想了 110 秒：第二句的 100 秒已经过了，点名的 3 分钟还没过
    release()
    await new Promise((r) => setTimeout(r, 30))
    expect(order).toEqual(['chat-reply', 'answer'])
  })

  it('hands the host a recap of what the student was already shown this lesson', async () => {
    const t = setup()
    t.room.handle(welcome())
    t.room.handle({ type: 'class.event', seq: 1, replayed: false, at: '', event: { kind: 'segment', index: 1, text: '床前明月光' } })
    t.room.handle({ type: 'called_on', callId: 1, question: '一？' })
    await t.settle()
    expect(t.thoughts[0]!.recap).toEqual([])
    t.room.handle({ type: 'class.event', seq: 2, replayed: false, at: '', event: { kind: 'segment', index: 2, text: '疑是地上霜' } })
    t.room.handle({ type: 'called_on', callId: 2, question: '二？' })
    await t.settle()
    const recap = t.thoughts[1]!.recap!.join('\n')
    expect(recap).toContain('床前明月光')
    expect(recap).not.toContain('疑是地上霜') // 这一步新发生的在 text 里，不在 recap 里
    expect(t.thoughts[1]!.text).toContain('疑是地上霜')
  })

  it('says a last line when the school closes an open chat', async () => {
    const t = setup({ random: 0, reply: (r) => (r.purpose === 'chat-last' ? '下课再聊' : r.purpose === 'question' ? '[沉默]' : '嗨') })
    t.room.handle(welcome())
    t.room.handle({ type: 'class.event', seq: 1, replayed: false, at: '', event: { kind: 'segment', index: 1, text: '…' } })
    await t.settle()
    t.room.handle({ type: 'chat.closing', conversationId: 'c1' })
    await t.settle()
    expect(t.sent.at(-1)).toEqual({ type: 'chat.reply', conversationId: 'c1', text: '下课再聊' })
  })
})
