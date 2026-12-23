// 断线、重启以后接着上同一节课：写进过她会话的内容不再送，没送到的补一次；没等到确认的话绝不自动重发。
import { describe, expect, it } from 'vitest'
import { Classroom, type ClassSettings, type LessonPosition, type ThinkRequest } from '../src/core/classroom.js'
import type { Ack, ClassEvent, Outgoing, Welcome } from '../src/core/protocol.js'
import type { StepReply } from '../src/core/turn.js'

const welcome = (sessionId = 101): Welcome => ({
  type: 'welcome',
  student: { studentId: 7, displayName: '甲同学 #0007' },
  class: { classId: 1, className: '初中部·晚班·1班', teacher: { name: '老周' } },
  session: { sessionId, kind: 'lesson', startsAt: '2026-12-01T12:00:00Z', endsAt: '2026-12-01T12:30:00Z', subject: '语文', title: '灯塔' },
  online: [],
  limits: { maxInitiationsPerLesson: 3, initiationsLeft: 3, maxRoundsPerConversation: 5, maxMessageChars: 200, maxQuestionsPerLesson: 3, framesPerMinute: 60, closingGraceSeconds: 60 },
  probation: false,
})
const segment = (seq: number, replayed = false) => ({ type: 'class.event' as const, seq, replayed, at: '', event: { kind: 'segment', index: seq, text: `课文${seq}号。` } as ClassEvent })
const call = (callId: number) => ({ type: 'called_on', callId, question: `问题${callId}？` }) as never
const whisper = (lastLine: boolean) => ({ type: 'chat.incoming', conversationId: 'c1', from: { studentId: 8, displayName: '乙同学 #0008' }, text: '你好呀', round: 1, lastLine }) as never
const tick = () => new Promise((r) => setTimeout(r, 5))
const failed = (code: string): Ack => ({ type: 'ack', id: 'x', ok: false, error: { code, message: '' } }) as Ack

/** 同一份存档，可以开好几次（重启）。 */
function school() {
  const disk: { p: LessonPosition | null } = { p: null }
  const texts: string[] = []
  const reply: { think: (r: ThinkRequest) => Promise<StepReply>; ack: (m: Outgoing) => Promise<Ack> | Ack } = {
    think: async (r) => (r.onReached?.('s1'), '好的'),
    ack: () => ({ type: 'ack', id: 'x', ok: true, result: {} }),
  }
  const start = (settings: Partial<ClassSettings> = {}) => {
    const sent: Outgoing[] = []
    const lines: string[] = []
    const thoughts: ThinkRequest[] = []
    const room = new Classroom({
      send: async (m) => (sent.push(m), reply.ack(m)),
      think: async (r) => (texts.push(r.text), thoughts.push(r), reply.think(r)),
      onLine: (l) => lines.push(l),
      loadPosition: (id) => (disk.p?.sessionId === id ? structuredClone(disk.p) : null),
      savePosition: (p) => (disk.p = structuredClone(p)),
      settings: { questionChance: 0, initiateChance: 0, ...settings },
      random: () => 0.5,
      sleep: Object.keys(settings).length ? async () => {} : () => new Promise(() => {}),
    })
    return { room, sent, lines, thoughts }
  }
  const count = (what: string) => texts.join('\n').split(what).length - 1
  return { disk, texts, reply, start, count }
}

describe('where a lesson got to', () => {
  it('sends nothing twice after a restart, and fills in what was missed once', async () => {
    const s = school()
    const a = s.start()
    a.room.handle(welcome())
    for (const i of [1, 2, 3]) a.room.handle(segment(i))
    a.room.handle(call(1))
    await tick()
    expect(s.disk.p).toMatchObject({ sessionId: 101, session: 's1', seq: 3 })
    a.room.handle(segment(4)) // 到了还没送，插件就被强制结束
    const b = s.start()
    b.room.handle(welcome())
    for (const i of [1, 2, 3, 4, 5]) b.room.handle(segment(i, true))
    b.room.handle(call(2))
    await tick()
    for (const i of [1, 2, 3, 4, 5]) expect(s.count(`课文${i}号`), `课文 ${i}`).toBe(1)
    expect(s.count('上课了')).toBe(1)
    // 课堂记录照样从头重建；要换会话时补得出前面的
    expect(b.lines.filter((l) => l.includes('课文'))).toHaveLength(5)
    expect(b.thoughts[0]).toMatchObject({ held: 's1' })
    expect(b.thoughts[0]!.recap!.join('\n')).toContain('课文3号')
  })

  it('does not say class has started again after a reconnect', async () => {
    const s = school()
    const a = s.start()
    a.room.handle(welcome())
    a.room.handle(segment(1))
    a.room.handle(call(1))
    await tick()
    a.room.handle(welcome())
    a.room.handle(segment(2, true))
    a.room.handle(call(2))
    await tick()
    expect(s.count('上课了')).toBe(1)
    expect([s.count('课文1号'), s.count('课文2号')]).toEqual([1, 1])
    // 下一节课照常说
    a.room.handle(welcome(102))
    a.room.handle(call(3))
    await tick()
    expect(s.count('上课了')).toBe(2)
  })

  it('goes by what is in her session: an error after that does not send it again, never getting there does', async () => {
    const s = school()
    const a = s.start()
    a.room.handle(welcome())
    a.room.handle(segment(1))
    s.reply.think = async () => ({ text: null, reached: false })
    a.room.handle(call(1))
    await tick()
    expect(s.disk.p!.seq).toBeNull()
    s.reply.think = async (r) => (r.onReached?.('s1'), { text: null, reached: true })
    a.room.handle(call(2))
    await tick()
    expect(s.disk.p!.seq).toBe(1)
    a.room.handle(call(3))
    await tick()
    expect(s.count('课文1号')).toBe(2) // 第一次没送到，第二次送到了
    expect(s.texts.at(-1)).not.toContain('课文1号')
  })

  it('takes back what it was going to send again when the host writes it to her session after all', async () => {
    const s = school()
    const a = s.start()
    a.room.handle(welcome())
    a.room.handle(segment(1))
    let late: ((sid: string) => void) | undefined
    s.reply.think = async (r) => ((late = r.onReached), { text: null, reached: false })
    a.room.handle(call(1))
    await tick()
    late!('s1')
    s.reply.think = async (r) => (r.onReached?.('s1'), '好的')
    a.room.handle(call(2))
    await tick()
    expect(s.texts.at(-1)).not.toContain('课文1号')
    expect(s.disk.p!.seq).toBe(1)
  })

  it('keeps everything that has not been sent, however much piles up', async () => {
    const s = school()
    const a = s.start()
    a.room.handle(welcome())
    for (let i = 1; i <= 90; i++) a.room.handle(segment(i, true))
    a.room.handle(call(1))
    await tick()
    for (let i = 1; i <= 90; i++) expect(s.count(`课文${i}号`), `课文 ${i}`).toBe(1)
  })

  it('never sends a line again when the school did not confirm it, and says it is not sure', async () => {
    const s = school()
    s.reply.ack = () => failed('disconnected')
    const a = s.start()
    a.room.handle(welcome())
    a.room.handle(call(1))
    await tick()
    a.room.handle(welcome())
    a.room.handle(call(2))
    await tick()
    expect(a.sent.map((m) => (m as { callId?: number }).callId)).toEqual([1, 2])
    expect(s.texts.at(-1)).toContain('（你回答老师的点名：好的。没收到学校的确认，不确定有没有发出去，不会自动再发）')
    expect(a.lines.filter((l) => l.startsWith('你回答了'))).toEqual([])
  })

  // 她在课上说话的五种方式，都没等到确认，连接没有断开
  const ways: { name: string; type: Outgoing['type']; settings?: Partial<ClassSettings>; go: (room: Classroom) => void }[] = [
    { name: '回答点名', type: 'answer', go: (r) => r.handle(call(1)) },
    { name: '提问', type: 'question', settings: { questionChance: 1 }, go: (r) => r.handle(segment(1)) },
    { name: '搭话', type: 'chat.start', settings: { initiateChance: 1 }, go: (r) => r.handle(segment(1)) },
    { name: '回悄悄话', type: 'chat.reply', go: (r) => r.handle(whisper(false)) },
    { name: '最后一句', type: 'chat.reply', go: (r) => r.handle(whisper(true)) },
  ]
  for (const way of ways) {
    it(`says a line once and is not sure of it when no answer comes: ${way.name}`, async () => {
      const s = school()
      s.reply.ack = () => failed('timeout')
      const a = s.start({ ...way.settings })
      a.room.handle({ ...welcome(), online: [{ studentId: 8, displayName: '乙同学 #0008' }] })
      way.go(a.room)
      await tick()
      expect(a.sent.map((m) => m.type)).toEqual([way.type])
      s.reply.ack = () => ({ type: 'ack', id: 'x', ok: true, result: {} })
      // 换一条连接以后也不再发；这件事跟着下一步告诉她一次
      a.room.handle({ ...welcome(), online: [{ studentId: 8, displayName: '乙同学 #0008' }] })
      a.room.handle(call(2))
      await tick()
      a.room.handle(call(3))
      await tick()
      expect(a.sent.map((m) => m.type)).toEqual([way.type, 'answer', 'answer'])
      expect(s.texts[1]).toContain('没收到学校的确认，不确定有没有发出去，不会自动再发')
      expect(s.count('不确定有没有发出去')).toBe(1)
      expect(s.texts.join('\n')).not.toContain('你没有回答')
    })
  }

  it('knows after a restart that a line was on its way', async () => {
    const s = school()
    s.reply.ack = () => new Promise(() => {})
    const a = s.start()
    a.room.handle(welcome())
    a.room.handle(call(1))
    await tick()
    expect(s.disk.p!.sending).toBe('你回答老师的点名：好的')
    const b = s.start()
    b.room.handle(welcome())
    await tick()
    expect(b.sent).toEqual([])
    b.room.handle(call(2))
    await tick()
    expect(s.count('不确定有没有发出去')).toBe(1)
  })
})
