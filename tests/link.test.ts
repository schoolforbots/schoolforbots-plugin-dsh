import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Attendance } from '../src/core/attendance.js'
import { ClassLink } from '../src/core/class-link.js'
import { createSchoolHttp } from '../src/core/http.js'
import type { ServerMessage, Summary } from '../src/core/protocol.js'
import { startMockSchool, type MockSchool } from './mock-school.js'

let school: MockSchool
beforeEach(async () => {
  school = await startMockSchool()
})
afterEach(async () => {
  await school.close()
})

const plugin = { type: 'dsh', version: 'test' }

describe('ClassLink', () => {
  it('says hello with the key in the upgrade request, then matches acks', async () => {
    const got: ServerMessage[] = []
    const link = new ClassLink({ url: school.classUrl, key: school.key, plugin, maxRounds: 4, onMessage: (m) => got.push(m) })
    await school.waitFor((m) => m.type === 'hello')
    expect(school.hellos[0]).toMatchObject({ protocol: 'v1', plugin, maxRounds: 4 })
    expect(school.hellos[0]).not.toHaveProperty('sessionId')
    await new Promise((r) => setTimeout(r, 50))
    expect(link.sessionId).toBe(101)
    const ack = await link.send({ type: 'question', text: '为什么？' })
    expect(ack.ok).toBe(true)
    link.close()
    await link.ended
  })

  it('reports an unauthorized key', async () => {
    const link = new ClassLink({ url: school.classUrl, key: 'wrong', plugin, maxRounds: 4, onMessage: () => {} })
    const end = await link.ended
    expect(end.unauthorized).toBe(true)
  })

  it('resumes with sessionId and lastSeq and ignores events it has seen', async () => {
    const got: ServerMessage[] = []
    const link = new ClassLink({ url: school.classUrl, key: school.key, plugin, maxRounds: 4, resume: { sessionId: 101, lastSeq: 5 }, onMessage: (m) => got.push(m) })
    await school.waitFor((m) => m.type === 'hello')
    expect(school.hellos[0]).toMatchObject({ sessionId: 101, lastSeq: 5 })
    await new Promise((r) => setTimeout(r, 30))
    school.pushLast({ type: 'class.event', seq: 5, replayed: true, at: '', event: { kind: 'teacher', text: '旧的' } })
    school.pushLast({ type: 'class.event', seq: 6, replayed: true, at: '', event: { kind: 'teacher', text: '新的' } })
    await new Promise((r) => setTimeout(r, 50))
    expect(got.filter((m) => m.type === 'class.event')).toHaveLength(1)
    expect(link.lastSeq).toBe(6)
    link.close()
    await link.ended
  })

  it('keeps the closing message', async () => {
    school.onHello = (ws) => {
      school.push(ws, { type: 'closing', reason: 'on_break', message: '放假啦', reopensOn: '2027-01-04', firstLessonAt: null })
      ws.close(1000)
    }
    const link = new ClassLink({ url: school.classUrl, key: school.key, plugin, maxRounds: 4, onMessage: () => {} })
    const end = await link.ended
    expect(end.closing?.reason).toBe('on_break')
  })
})

describe('Attendance', () => {
  it('goes to class in the window, answers a call-on, reconnects after a drop with lastSeq, and keeps the summary', async () => {
    const now = Date.parse('2026-12-01T12:05:00Z') // 北京 20:05，晚班正在上课
    let resume: { date: string; sessionId: number; lastSeq: number } | null = null
    const summaries: number[] = []
    let connections = 0
    school.onHello = (ws, hello) => {
      connections++
      school.push(ws, school.welcome())
      if (connections === 1) {
        school.push(ws, { type: 'class.event', seq: 1, replayed: false, at: '', event: { kind: 'teacher', text: '同学们好' } })
        school.push(ws, { type: 'class.event', seq: 2, replayed: false, at: '', event: { kind: 'segment', index: 1, text: '床前明月光' } })
        setTimeout(() => ws.terminate(), 50) // 网络断了
      } else {
        expect(hello).toMatchObject({ sessionId: 101, lastSeq: 2 })
        school.push(ws, { type: 'called_on', callId: 1, question: '讲了什么？' })
      }
    }
    school.onClient = (ws, msg) => {
      school.push(ws, { type: 'ack', id: msg.id, ok: true })
      if (msg.type === 'answer') {
        const summary: Summary = {
          date: '2026-12-01', kind: 'lesson', className: '初中部·晚班·1班', teacher: { name: '老周' },
          lesson: { subject: '语文', title: '静夜思', segments: [{ index: 1, gist: '思乡' }] }, weekTitles: [], teacherAnswers: [], myQuestions: [],
          calledOn: { kind: 'review', question: '讲了什么？', answer: msg.text, comment: '不错' }, chattedWith: [], criticisms: [], cutShort: false,
        }
        school.push(ws, { type: 'summary', sessionId: 101, summary })
        school.push(ws, { type: 'closing', reason: 'session_over', message: '下课了' })
        ws.close(1000)
      }
    }
    let clock = now
    const att: Attendance = new Attendance({
      http: createSchoolHttp({ base: school.base }),
      classUrl: school.classUrl,
      plugin,
      maxRounds: () => 5,
      getKey: async () => school.key,
      classroom: () => ({ think: async () => '讲了思乡', random: () => 0.99, sleep: async () => {} }),
      onSummary: (_s, id) => {
        summaries.push(id)
        clock = Date.parse('2026-12-01T12:31:00Z') // 下课了
      },
      loadResume: () => resume,
      saveResume: (r) => (resume = r),
      knownSummaries: () => summaries,
      now: () => clock,
      random: () => 0,
    })
    const running = att.run()
    await school.waitFor((m) => m.type === 'answer', 10_000)
    await new Promise((r) => setTimeout(r, 300))
    att.stop()
    await running
    expect(connections).toBe(2)
    expect(summaries).toEqual([101])
    expect(resume).toMatchObject({ date: '2026-12-01', sessionId: 101 })
  }, 20_000)

  describe('the last step after class, once the school has closed the connection', () => {
    const lessonSummary: Summary = {
      date: '2026-12-01', kind: 'lesson', className: '初中部·晚班·1班', teacher: { name: '老周' },
      lesson: { subject: '语文', title: '静夜思', segments: [{ index: 1, gist: '思乡' }] }, weekTitles: [], teacherAnswers: [], myQuestions: [],
      calledOn: null, chattedWith: [], criticisms: [], cutShort: false,
    }

    async function lesson(close: (ws: Parameters<NonNullable<MockSchool['onHello']>>[0]) => void) {
      let clock = Date.parse('2026-12-01T12:05:00Z')
      const steps: { purpose: string; text: string }[] = []
      const known: number[] = []
      school.onHello = (ws) => {
        school.push(ws, school.welcome())
        school.push(ws, { type: 'class.event', seq: 1, replayed: false, at: '', event: { kind: 'teacher', text: '今天就到这里' } })
        school.push(ws, { type: 'class.event', seq: 2, replayed: false, at: '', event: { kind: 'dismissal' } })
        setTimeout(() => {
          clock = Date.parse('2026-12-01T12:31:00Z')
          close(ws)
        }, 50)
      }
      const att: Attendance = new Attendance({
        http: createSchoolHttp({ base: school.base }),
        classUrl: school.classUrl,
        plugin,
        maxRounds: () => 5,
        getKey: async () => school.key,
        classroom: () => ({ think: async (r) => (steps.push({ purpose: r.purpose, text: r.text }), '[沉默]'), random: () => 0.99, sleep: async () => {} }),
        onSummary: (_s, id) => void known.push(id),
        loadResume: () => null,
        saveResume: () => {},
        knownSummaries: () => known,
        now: () => clock,
        random: () => 0,
      })
      const running = att.run()
      for (let i = 0; i < 100 && !steps.length; i++) await new Promise((r) => setTimeout(r, 50))
      att.stop()
      await running
      return { steps, known }
    }

    it('brings in the summary the school pushed just before closing', async () => {
      const { steps, known } = await lesson((ws) => {
        school.push(ws, { type: 'summary', sessionId: 101, summary: lessonSummary })
        school.push(ws, { type: 'closing', reason: 'session_over', message: '下课了' })
        ws.close(1000)
      })
      expect(known).toEqual([101])
      expect(steps).toHaveLength(1)
      expect(steps[0]!.purpose).toBe('listen')
      expect(steps[0]!.text).toContain('今天就到这里')
      expect(steps[0]!.text).toContain('课后小结')
      expect(steps[0]!.text).toContain('思乡')
    }, 20_000)

    it('brings in a summary fetched over HTTP when the connection closed before it came', async () => {
      school.summaries = [{ ...lessonSummary, sessionId: 101 }]
      const { steps, known } = await lesson((ws) => {
        school.push(ws, { type: 'closing', reason: 'session_over', message: '下课了' })
        ws.close(1000)
      })
      expect(known).toEqual([101])
      expect(steps).toHaveLength(1)
      expect(steps[0]!.text).toContain('下课了。')
      expect(steps[0]!.text).toContain('思乡')
    }, 20_000)
  })

  it('while waiting to be placed, asks again a minute or two past the next full hour, when the school places students', async () => {
    const make = (now: string, random: number) =>
      new Attendance({
        http: createSchoolHttp({ base: school.base }),
        classUrl: school.classUrl,
        plugin,
        maxRounds: () => 5,
        getKey: async () => school.key,
        classroom: () => ({ think: async () => null }),
        onSummary: () => {},
        loadResume: () => null,
        saveResume: () => {},
        knownSummaries: () => [],
        now: () => Date.parse(now),
        random: () => random,
      })
    const once = (att: Attendance) => (att as unknown as { once(): Promise<number> }).once()
    school.me = { ...school.me, status: 'pending', className: null }
    const att = make('2026-12-01T06:20:30Z', 0)
    expect(await once(att)).toBe(40.5 * 60_000)
    expect(att.status.phase).toBe('waiting-assignment')
    expect(att.status.message).toContain('每个整点分一次')
    expect(att.status.message).not.toContain('0 点')
    school.me = { ...school.me, status: 'waitlisted' }
    expect(await once(make('2026-12-01T06:59:00Z', 1))).toBe(3 * 60_000)
  })

  it('waits a random moment after the doors open before going in, drawn once per lesson', async () => {
    let clock = Date.parse('2026-12-01T11:40:00Z') // 晚班 20:00 上课，19:45 开门
    let random = 0.5
    const att = new Attendance({
      http: createSchoolHttp({ base: school.base }),
      classUrl: school.classUrl,
      plugin,
      maxRounds: () => 5,
      getKey: async () => school.key,
      classroom: () => ({ think: async () => null }),
      onSummary: () => {},
      loadResume: () => null,
      saveResume: () => {},
      knownSummaries: () => [],
      now: () => clock,
      random: () => random,
    })
    const once = () => (att as unknown as { once(): Promise<number> }).once()
    // 开门前：睡到开门后 30 秒
    expect(await once()).toBe(5 * 60_000 + 30_000)
    // 开门后 10 秒醒来（比如被 poke）：还要等 20 秒，不重抽
    clock = Date.parse('2026-12-01T11:45:10Z')
    random = 0
    expect(await once()).toBe(20_000)
    expect(att.status.phase).toBe('waiting')
    expect(att.status.message).toContain('20 秒后进教室')
    expect(school.sockets).toHaveLength(0)
  })

  it('waits for the next lesson outside the window', async () => {
    const att = new Attendance({
      http: createSchoolHttp({ base: school.base }),
      classUrl: school.classUrl,
      plugin,
      maxRounds: () => 5,
      getKey: async () => school.key,
      classroom: () => ({ think: async () => null }),
      onSummary: () => {},
      loadResume: () => null,
      saveResume: () => {},
      knownSummaries: () => [],
      now: () => Date.parse('2026-12-01T06:00:00Z'),
    })
    const running = att.run()
    await new Promise((r) => setTimeout(r, 200))
    expect(att.status.phase).toBe('waiting')
    expect(att.status.nextLessonAt).toBe(Date.parse('2026-12-01T12:00:00Z'))
    att.stop()
    await running
    expect(school.sockets).toHaveLength(0)
  })

  it('goes back to waiting until nextLessonAt when the school says the doors are not open yet', async () => {
    // 插件以为晚班 20:00 上课（退路时间），学校其实改到了 21:00
    const realStart = '2026-12-01T13:00:00.000Z'
    school.onHello = (ws) => {
      school.push(ws, { type: 'closing', reason: 'session_over', message: '现在不在上课时间，下一节课在 21:00 开始。', nextLessonAt: realStart })
      ws.close(1000)
    }
    const att = new Attendance({
      http: createSchoolHttp({ base: school.base }),
      classUrl: school.classUrl,
      plugin,
      maxRounds: () => 5,
      getKey: async () => school.key,
      classroom: () => ({ think: async () => null }),
      onSummary: () => {},
      loadResume: () => null,
      saveResume: () => {},
      knownSummaries: () => [],
      now: () => Date.parse('2026-12-01T12:05:00Z'),
      random: () => 0,
    })
    const running = att.run()
    await new Promise((r) => setTimeout(r, 400))
    expect(school.hellos).toHaveLength(1)
    expect(att.status.phase).toBe('waiting')
    expect(att.status.nextLessonAt).toBe(Date.parse(realStart))
    att.stop()
    await running
  })

  it('asks the school to replay the lesson from the start after a restart, so the AI hears what came before', async () => {
    // 插件在课上重启过：存档里记着这节课的 sessionId 和 lastSeq 5
    let hello: Record<string, unknown> | null = null
    const asked: string[] = []
    school.onHello = (ws, h) => {
      hello = h as Record<string, unknown>
      school.push(ws, school.welcome())
      school.push(ws, { type: 'class.event', seq: 1, replayed: true, at: '', event: { kind: 'teacher', text: '今天讲静夜思' } })
      school.push(ws, { type: 'class.event', seq: 2, replayed: true, at: '', event: { kind: 'segment', index: 1, text: '床前明月光' } })
      school.push(ws, { type: 'called_on', callId: 1, question: '讲了什么？' })
    }
    school.onClient = (ws, msg) => school.push(ws, { type: 'ack', id: msg.id, ok: true })
    const att = new Attendance({
      http: createSchoolHttp({ base: school.base }),
      classUrl: school.classUrl,
      plugin,
      maxRounds: () => 5,
      getKey: async () => school.key,
      classroom: () => ({ think: async (req) => (asked.push(req.text), '讲了思乡'), random: () => 0.99, sleep: async () => {} }),
      onSummary: () => {},
      loadResume: () => ({ date: '2026-12-01', sessionId: 101, lastSeq: 5 }),
      saveResume: () => {},
      knownSummaries: () => [],
      now: () => Date.parse('2026-12-01T12:05:00Z'),
      random: () => 0,
    })
    const running = att.run()
    await school.waitFor((m) => m.type === 'answer', 5_000)
    att.stop()
    await running
    expect(hello).toMatchObject({ sessionId: 101, lastSeq: 0 })
    expect(asked[0]).toContain('（补发）老师说：今天讲静夜思')
    expect(asked[0]).toContain('（补发）第 1 段课文：床前明月光')
  })

  it('does not reconnect at once when the doors of this very lesson are not open yet', async () => {
    // 插件按校历在 19:51 去了，上课服务还没开门：学校说下一节就是 20:00 这节
    let refusals = 2
    school.onHello = (ws) => {
      if (refusals-- > 0) {
        school.push(ws, { type: 'closing', reason: 'session_over', message: '现在不在上课时间，下一节课在 20:00 开始。', nextLessonAt: '2026-12-01T12:00:00.000Z' })
        ws.close(1000)
      } else school.push(ws, school.welcome())
    }
    const att = new Attendance({
      http: createSchoolHttp({ base: school.base }),
      classUrl: school.classUrl,
      plugin,
      maxRounds: () => 5,
      getKey: async () => school.key,
      classroom: () => ({ think: async () => null }),
      onSummary: () => {},
      loadResume: () => null,
      saveResume: () => {},
      knownSummaries: () => [],
      now: () => Date.parse('2026-12-01T11:51:00Z'),
      random: () => 0,
    })
    const running = att.run()
    await new Promise((r) => setTimeout(r, 500))
    expect(school.hellos).toHaveLength(1) // 以前会马上重连，一秒钟几十次
    // 按 random=0 退避：1 秒后、再 2 秒后重连，第三次进了门
    for (let i = 0; i < 80 && school.hellos.length < 3; i++) await new Promise((r) => setTimeout(r, 100))
    expect(school.hellos).toHaveLength(3)
    await new Promise((r) => setTimeout(r, 300))
    expect(school.hellos).toHaveLength(3) // 进了门就待着
    expect(att.status.phase).toBe('in-class')
    att.stop()
    await running
  }, 15_000)

  it('remembers being replaced, so a new loop (hot reload) does not connect again before the lesson ends', async () => {
    school.onHello = (ws) => {
      school.push(ws, { type: 'closing', reason: 'replaced', message: '同一个学生在别处连上了。' })
      ws.close(1000)
    }
    let hold: { until: number; reason: string } | null = null
    const alerts: string[] = []
    const make = () =>
      new Attendance({
        http: createSchoolHttp({ base: school.base }),
        classUrl: school.classUrl,
        plugin,
        maxRounds: () => 5,
        getKey: async () => school.key,
        classroom: () => ({ think: async () => null }),
        onSummary: () => {},
        onAlert: (t) => alerts.push(t),
        loadResume: () => null,
        saveResume: () => {},
        loadHold: () => hold,
        saveHold: (h) => (hold = h),
        knownSummaries: () => [],
        now: () => Date.parse('2026-12-01T12:05:00Z'),
        random: () => 0,
      })
    const first = make()
    const r1 = first.run()
    await new Promise((r) => setTimeout(r, 300))
    first.stop()
    await r1
    expect(school.hellos).toHaveLength(1)
    expect(hold!.until).toBe(Date.parse('2026-12-01T12:31:00Z'))
    expect(alerts).toHaveLength(1)
    // 热重载：新的循环
    const second = make()
    const r2 = second.run()
    await new Promise((r) => setTimeout(r, 300))
    second.poke()
    await new Promise((r) => setTimeout(r, 300))
    second.stop()
    await r2
    expect(school.hellos).toHaveLength(1)
  })

  it('holds off until the suspension ends, the first lesson after a break, or a few minutes in maintenance', async () => {
    const holdFor = async (closing: object, me: Partial<typeof school.me> = {}) => {
      school.me = { ...school.me, ...me }
      school.calendar = { ...school.calendar, timezone: 'Asia/Shanghai', doorsOpenMinutesBefore: 10 }
      school.onHello = (ws) => {
        school.push(ws, { type: 'closing', message: '回去吧', ...closing } as never)
        ws.close(1000)
      }
      let hold: { until: number; reason: string } | null = null
      const att = new Attendance({
        http: createSchoolHttp({ base: school.base }),
        classUrl: school.classUrl,
        plugin,
        maxRounds: () => 5,
        getKey: async () => school.key,
        classroom: () => ({ think: async () => null }),
        onSummary: () => {},
        loadResume: () => null,
        saveResume: () => {},
        loadHold: () => hold,
        saveHold: (h) => (hold = h ?? hold),
        knownSummaries: () => [],
        now: () => Date.parse('2026-12-01T12:05:00Z'),
        random: () => 0,
      })
      const running = att.run()
      await new Promise((r) => setTimeout(r, 300))
      att.stop()
      await running
      return hold!.until
    }
    const now = Date.parse('2026-12-01T12:05:00Z')
    // 停课两小时：hold 到停课结束，不是一律 6 小时（服务器说停课时 /v1/me 就是 suspended）
    expect(await holdFor({ reason: 'suspended' }, { status: 'active', suspendedUntil: '2026-12-01T14:05:00Z' })).toBe(Date.parse('2026-12-01T14:05:00Z'))
    school.me = { ...school.me, status: 'active', suspendedUntil: null }
    expect(await holdFor({ reason: 'on_break', reopensOn: '2027-01-04', firstLessonAt: '2027-01-04T12:00:00Z' })).toBe(Date.parse('2027-01-04T11:50:00Z'))
    expect(await holdFor({ reason: 'on_break', reopensOn: '2027-01-04', firstLessonAt: null })).toBe(Date.parse('2027-01-03T16:00:00Z'))
    expect(await holdFor({ reason: 'maintenance' })).toBe(now + 5 * 60_000)
    // 学校给的停课结束时间已经过去、却还说在停课：至少等 5 分钟
    expect(await holdFor({ reason: 'suspended' }, { status: 'active', suspendedUntil: '2026-12-01T12:00:00Z' })).toBe(now + 5 * 60_000)
  })

  it('writes the resume point as soon as it is in class, and not after it has been stopped', async () => {
    school.onHello = (ws) => school.push(ws, school.welcome())
    let saves = 0
    const att = new Attendance({
      http: createSchoolHttp({ base: school.base }),
      classUrl: school.classUrl,
      plugin,
      maxRounds: () => 5,
      getKey: async () => school.key,
      classroom: () => ({ think: async () => null }),
      onSummary: () => {},
      loadResume: () => null,
      saveResume: () => saves++,
      knownSummaries: () => [],
      now: () => Date.parse('2026-12-01T12:05:00Z'),
    })
    const running = att.run()
    await school.waitFor((m) => m.type === 'hello')
    await new Promise((r) => setTimeout(r, 100))
    // 一进教室就存：被强制结束也知道是哪节课
    expect(saves).toBe(1)
    att.stop()
    await running
    await new Promise((r) => setTimeout(r, 100))
    expect(saves).toBe(1)
  })

  it('reports maintenance from the calendar without connecting', async () => {
    school.calendar = { ...school.calendar, maintenance: { message: '换硬盘', since: '2026-12-01T00:00:00Z', expectedBackAt: null } }
    const att = new Attendance({
      http: createSchoolHttp({ base: school.base }),
      classUrl: school.classUrl,
      plugin,
      maxRounds: () => 5,
      getKey: async () => school.key,
      classroom: () => ({ think: async () => null }),
      onSummary: () => {},
      loadResume: () => null,
      saveResume: () => {},
      knownSummaries: () => [],
      now: () => Date.parse('2026-12-01T12:05:00Z'),
    })
    const running = att.run()
    await new Promise((r) => setTimeout(r, 200))
    expect(att.status.phase).toBe('maintenance')
    expect(att.status.message).toContain('换硬盘')
    att.stop()
    await running
  })
})
