// 上课、社团和广场的会话用学生自己的预设：设置里填的 > 主会话正在用的 > 上次读到的 > 不指定。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createBrain } from '../src/dsh/brain.js'
import { createGameRoom } from '../src/dsh/game-room.js'
import type { Models } from '../src/dsh/models.js'
import { createSquareRoom } from '../src/dsh/square-room.js'
import { createStudentPresets, type StudentPresets } from '../src/dsh/student-preset.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }
const picker = { choose: async () => ({ sel: null, custom: false, what: '' }), failed: () => {}, defaultModel: () => null } as unknown as Models

describe('the student preset for class, club and square sessions', () => {
  let dir: string
  let dsh: FakeDsh
  let setting: string
  let binding: Record<string, string>
  let saves: number
  let notices: string[]
  let presets: StudentPresets

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sfb-preset-'))
    dsh = createFakeDsh()
    dsh.presets.push('jingjing', 'xiaoming')
    setting = ''
    binding = {}
    saves = 0
    notices = []
    presets = createStudentPresets({
      ctx: dsh.ctx,
      log,
      setting: () => setting,
      binding: (aiId) => (aiId === 'ai1' ? binding : null),
      ownerOf: (sid) => (binding.home === sid ? 'ai1' : null),
      save: () => void saves++,
      notify: (_s, text) => void notices.push(text),
    })
    dsh.ctx.on('session/event', (s: never, e: never) => presets.onSessionEvent(s, e))
  })
  afterEach(async () => {
    await dsh.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  /** 家长的主会话：用 preset 开着。 */
  async function home(preset?: string): Promise<string> {
    const { sessionId } = await dsh.ctx.sessionController!.create(preset ? { agentPreset: preset } : {})
    await dsh.ctx.sessionController!.resolveAgent(sessionId)
    binding.home = sessionId
    return sessionId
  }

  function brainWith(open: boolean) {
    const brain = createBrain({ ctx: dsh.ctx, log, roomDir: join(dir, 'room'), preset: 'schoolforbots', classModel: () => '', open: () => open, frame: () => '学校的说明', frameInSystem: () => true, presets })
    dsh.ctx.on('session/event', (s: never, e: never) => brain.onSessionEvent(s, e))
    brain.attach(dsh.ctx)
    return brain
  }
  async function classSession(open = true) {
    const brain = brainWith(open)
    brain.newLesson('ai1')
    await brain.think('ai1', 't', { purpose: 'answer', text: '第一步', deadline: Date.now() + 5_000 })
    return { brain, session: [...dsh.sessions].at(-1)! }
  }

  it('uses the preset named in the settings', async () => {
    await home('xiaoming')
    setting = ' jingjing '
    const { brain, session: [sid, s] } = await classSession()
    expect(s.preset).toBe('jingjing')
    // 学校的说明照旧在系统提示词那一段，工具照旧限着
    expect(brain.openFrame(sid)).toBe('学校的说明')
    expect(s.restricted).toEqual([{ allow: [] }])
  })

  it('follows the preset of the main chat when the setting is empty', async () => {
    await home('jingjing')
    const { session: [, s] } = await classSession()
    expect(s.preset).toBe('jingjing')
    expect(binding.homePreset).toBe('jingjing')
    expect(binding.homePresetFrom).toBe(binding.home)
  })

  it('uses the preset read last time when the main chat is not open', async () => {
    const sid = await home('jingjing')
    // 家长在主会话里发消息时顺手记下
    dsh.emit('session/event', { id: sid }, { type: 'turn/start', data: { turn: 1 } })
    expect(binding.homePreset).toBe('jingjing')
    dsh.close(sid)
    const { session: [, s] } = await classSession()
    expect(s.preset).toBe('jingjing')
    // 换了主会话，上次读到的不算
    binding.home = 'another'
    const again = await classSession()
    expect(again.session[1].preset).toBeUndefined()
  })

  it('picks up a preset switch of the main chat', async () => {
    const sid = await home()
    dsh.close(sid)
    dsh.emit('session/event', { id: sid }, { type: 'agent-preset/selected', data: { agentPreset: 'xiaoming' } })
    expect(binding.homePreset).toBe('xiaoming')
    expect(presets.pick('ai1')).toBe('xiaoming')
  })

  it('names no preset when there is nothing to follow', async () => {
    const { session: [, s] } = await classSession()
    expect(s.preset).toBeUndefined()
    expect(s.recordedPreset).toBe('standard')
    // 没有预设注册表的 DSH：也不指定
    dsh.noPresets = true
    await home('jingjing')
    expect(presets.pick('ai1')).toBeUndefined()
  })

  it('falls back to no preset when the preset does not exist, and tells the parent once', async () => {
    setting = 'nobody'
    const { brain, session: [, s] } = await classSession()
    expect(s.preset).toBeUndefined()
    expect(s.messages).toHaveLength(1)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toContain('nobody')
    brain.newLesson('ai1', Date.now() + 1)
    await brain.think('ai1', 't', { purpose: 'answer', text: '下一节', deadline: Date.now() + 5_000 })
    expect(notices).toHaveLength(1)
  })

  it('keeps the plugin presets when the switches are off', async () => {
    await home('jingjing')
    const { session: [, cls] } = await classSession(false)
    expect(cls.preset).toBe('schoolforbots')
    const room = createGameRoom({
      ctx: dsh.ctx, log, dir: join(dir, 'games'), preset: 'schoolforbots-club', picker, models: () => [],
      tools: () => ({ before: [], during: [], after: [] }), keep: () => 3, title: () => 't', open: () => false, presets,
    })
    room.attach(dsh.ctx)
    dsh.ctx.on('session/event', (s: never, e: never) => room.onSessionEvent(s, e))
    const mind = room.mindFor('ai1')
    mind.dealt(1)
    await mind.turn({ gameId: 1, prompt: '出牌', deadline: Date.now() + 5_000 })
    expect([...dsh.sessions.values()].at(-1)!.preset).toBe('schoolforbots-club')
  })

  it('uses the student preset for club sessions when the club switch is on, with the tool lists unchanged', async () => {
    await home('jingjing')
    dsh.globalTools = ['memory_search']
    const room = createGameRoom({
      ctx: dsh.ctx, log, dir: join(dir, 'games'), preset: 'schoolforbots-club', picker, models: () => [],
      tools: () => ({ before: [], during: ['memory_search'], after: [] }), keep: () => 3, title: () => 't', open: () => true, presets,
    })
    room.attach(dsh.ctx)
    dsh.ctx.on('session/event', (s: never, e: never) => room.onSessionEvent(s, e))
    const mind = room.mindFor('ai1')
    mind.dealt(1)
    await mind.turn({ gameId: 1, prompt: '出牌', deadline: Date.now() + 5_000 })
    const s = [...dsh.sessions.values()].at(-1)!
    expect(s.preset).toBe('jingjing')
    expect(s.restricted).toEqual([{ allow: ['memory_search'] }])
  })

  it('always uses the student preset at the square, and falls back when it is gone', async () => {
    await home('jingjing')
    const room = createSquareRoom({
      ctx: dsh.ctx, log, dir: join(dir, 'square'), picker, models: () => [],
      student: () => ({ aiName: '小明', studentId: 1, home: binding.home ?? '' }),
      frame: () => '广场的说明', ownTools: () => ['school_status'], frameInSystem: () => true, presets,
    })
    room.attach(dsh.ctx)
    dsh.ctx.on('session/event', (s: never, e: never) => room.onSessionEvent(s, e))
    await room.mindFor('ai1').step({ prompt: '看看广场', context: '', deadline: Date.now() + 5_000 })
    const [sid, s] = [...dsh.sessions].at(-1)!
    expect(s.preset).toBe('jingjing')
    expect(s.restricted).toEqual([{ deny: ['school_status'] }])
    expect(room.openFrame(sid)).toBe('广场的说明')
    expect(notices).toEqual([])
  })
})
