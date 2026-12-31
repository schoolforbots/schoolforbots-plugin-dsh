// 下课后的小结和「请她重新说一次」都送回这节课自己的会话：真的课堂接真的上课会话，宿主是假的。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Classroom } from '../src/core/classroom.js'
import type { Outgoing, Welcome } from '../src/core/protocol.js'
import { createBrain } from '../src/dsh/brain.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'

const MARKUP = '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="school_timetable">\n\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>'
const WORDS = '写了月光像地上的霜。'
const MIN = 60_000
const log = { info: () => {}, warn: () => {}, debug: () => {} }
const welcome: Welcome = {
  type: 'welcome',
  student: { studentId: 7, displayName: '阿杰家的小鱼' },
  class: { classId: 1, className: '初中部·晚班·1班', teacher: { name: '老周' } },
  session: { sessionId: 101, kind: 'lesson', startsAt: '2026-12-01T12:00:00Z', endsAt: '2026-12-01T12:30:00Z', subject: '语文', title: '静夜思' },
  online: [{ studentId: 7, displayName: '阿杰家的小鱼' }],
  limits: { maxInitiationsPerLesson: 3, initiationsLeft: 3, maxRoundsPerConversation: 5, maxMessageChars: 300, maxQuestionsPerLesson: 3, framesPerMinute: 60, closingGraceSeconds: 60 },
  probation: false,
}
const summary = {
  sessionId: 101, date: '2026-12-01', kind: 'lesson', className: '初中部·晚班·1班', teacher: { name: '老周' }, lesson: { subject: '语文', title: '静夜思', segments: [{ index: 1, gist: '月光像霜' }] },
  weekTitles: [], teacherAnswers: [], myQuestions: [], calledOn: null, chattedWith: [], criticisms: [], cutShort: false,
}

let dsh: FakeDsh
let dir: string
beforeEach(() => {
  vi.useFakeTimers()
  dir = mkdtempSync(join(tmpdir(), 'sfb-late-'))
  dsh = createFakeDsh()
  dsh.globalTools = ['memory_search', 'recall', 'send_email']
})
afterEach(async () => {
  vi.useRealTimers()
  await dsh.dispose()
  rmSync(dir, { recursive: true, force: true })
})

/** 一节课：allow 是「上课可用的工具」，open 是「上课会话里也放开其他插件的工具」，课上随时能改。 */
function lesson(settings: { allow: string[]; open: boolean }) {
  const alerts: string[] = []
  const sent: Outgoing[] = []
  const brain = createBrain({
    ctx: dsh.ctx, log, roomDir: join(dir, 'room'), preset: 'schoolforbots', classModel: () => '',
    open: () => settings.open, openTools: () => settings.open, ownTools: () => ['school_status'], tools: () => settings.allow,
    onTrouble: (_s, text) => void alerts.push(text),
  })
  dsh.ctx.on('session/event', (s: never, e: never) => brain.onSessionEvent(s, e))
  brain.attach(dsh.ctx)
  brain.newLesson('ai1')
  const room = new Classroom({
    send: async (m) => (sent.push(m), { type: 'ack', id: 'x', ok: true, result: {} }),
    think: (r) => brain.think('ai1', 't', r),
    random: () => 0.99,
    sleep: async () => {},
  })
  room.handle(welcome)
  let n = 0
  const texts = (sid: string) => dsh.sessions.get(sid)!.messages.map((m) => m.content[0]!.text)
  return {
    room, sent, alerts, texts,
    sids: () => [...dsh.sessions.keys()],
    answers: () => sent.flatMap((m) => (m.type === 'answer' ? [m.text] : [])),
    summaries: () => [...dsh.sessions.keys()].flatMap((sid) => texts(sid).filter((x) => x.includes('课后小结')).map(() => sid)),
    async call(ms = 1_000) {
      room.handle({ type: 'called_on', callId: ++n, question: '这句写了什么？' })
      await vi.advanceTimersByTimeAsync(ms)
    },
    /** 下课，学校推来小结，然后断开。 */
    over() {
      room.handle({ type: 'class.event', seq: 9, replayed: false, at: '', event: { kind: 'dismissal' } } as never)
      room.handle({ type: 'summary', sessionId: 101, summary } as never)
      room.stop()
    },
  }
}

describe('the summary after class', () => {
  it.each<[string, { allow: string[]; open: boolean }, { allow: string[]; open: boolean }]>([
    ['a tool is taken off the list', { allow: ['memory_search', 'recall'], open: false }, { allow: ['memory_search'], open: false }],
    ['a tool is added to the list', { allow: ['memory_search'], open: false }, { allow: ['memory_search', 'recall'], open: false }],
    ['the list is emptied', { allow: ['memory_search'], open: false }, { allow: [], open: false }],
    ['the other plugins\' tools are switched off and the list is changed', { allow: [], open: true }, { allow: ['recall'], open: false }],
  ])('goes to the session of that lesson, once and without an alert, when %s after her last step', async (_, before, after) => {
    const settings = { ...before }
    const t = lesson(settings)
    dsh.reply = () => WORDS
    await t.call()
    expect(t.answers()).toEqual([WORDS])
    const [sid] = t.sids()
    const tools = [...dsh.sessions.get(sid!)!.restricted]
    Object.assign(settings, after)
    t.over()
    await vi.advanceTimersByTimeAsync(30 * MIN)
    expect(t.summaries()).toEqual([sid])
    expect(t.alerts).toEqual([])
    // 她在这个会话里能用的工具没有变
    expect(dsh.sessions.get(sid!)!.restricted).toEqual(tools)
    expect(t.sids()).toHaveLength(1)
  })

  it('goes in when the parent starts typing there while it waits for the session to be free', async () => {
    const t = lesson({ allow: [], open: false })
    dsh.reply = () => WORDS
    await t.call()
    const [sid] = t.sids()
    const agent = dsh.ctx.agents!.get!(sid!)!
    // 会话还在忙别的，家长的话排在后面
    dsh.delayMs = 2_000
    agent.followup({ id: 'p1', role: 'user', content: [{ type: 'text', text: '别的插件的事' }], source: { kind: 'plugin', plugin: 'other' } })
    await vi.advanceTimersByTimeAsync(100)
    t.over()
    await vi.advanceTimersByTimeAsync(100)
    agent.followup({ id: 'p2', role: 'user', content: [{ type: 'text', text: '家长来看看你。' }], source: { kind: 'user', rpcId: 'r1' } })
    await vi.advanceTimersByTimeAsync(30 * MIN)
    expect(t.summaries()).toEqual([sid])
    expect(t.alerts).toEqual([])
  })
})

describe('asking her to say it again', () => {
  it.each<[string, { allow: string[]; open: boolean }, { allow: string[]; open: boolean }]>([
    ['a tool is added', { allow: ['memory_search'], open: false }, { allow: ['memory_search', 'recall'], open: false }],
    ['a tool is taken off', { allow: ['memory_search', 'recall'], open: false }, { allow: [], open: false }],
    ['the other plugins\' tools are switched off', { allow: [], open: true }, { allow: ['recall'], open: false }],
  ])('happens once in the same session, with the tools of her first answer, when %s in between', async (_, before, after) => {
    const settings = { ...before }
    const t = lesson(settings)
    const tools: unknown[][] = []
    dsh.reply = (text, sid) => {
      tools.push([...dsh.sessions.get(sid)!.restricted])
      if (text.includes('请你重新说')) return WORDS
      Object.assign(settings, after)
      return MARKUP
    }
    await t.call()
    const [sid] = t.sids()
    expect(t.sids()).toHaveLength(1)
    expect(t.texts(sid!).filter((x) => x.includes('请你重新说'))).toHaveLength(1)
    expect(t.answers()).toEqual([WORDS])
    expect(tools).toHaveLength(2)
    expect(tools[1]).toEqual(tools[0])
    expect(t.alerts).toEqual([])
    t.room.stop()
  })

  it('gives her the tools of her first answer and no more when the host has to load the session again', async () => {
    const settings = { allow: ['memory_search'], open: false }
    const t = lesson(settings)
    dsh.reply = (text, sid) => {
      if (text.includes('请你重新说')) return WORDS
      settings.allow = ['memory_search', 'recall', 'send_email']
      dsh.close(sid)
      return MARKUP
    }
    await t.call()
    const [sid] = t.sids()
    expect(t.answers()).toEqual([WORDS])
    expect(dsh.sessions.get(sid!)!.restricted).toEqual([{ allow: ['memory_search'] }, { allow: ['memory_search'] }])
    t.room.stop()
  })

  it('does not happen when the parent starts typing there first', async () => {
    const t = lesson({ allow: [], open: false })
    dsh.reply = (text, sid) => {
      if (text.includes('家长')) return '你好'
      dsh.ctx.agents!.get!(sid)!.followup({ id: 'p1', role: 'user', content: [{ type: 'text', text: '家长来看看你。' }], source: { kind: 'user', rpcId: 'r1' } })
      return MARKUP
    }
    await t.call(20_000)
    const [sid] = t.sids()
    expect(t.texts(sid!).filter((x) => x.includes('请你重新说'))).toEqual([])
    expect(t.answers()).toEqual([])
    expect(t.sids()).toHaveLength(1)
    t.room.stop()
  })
})
