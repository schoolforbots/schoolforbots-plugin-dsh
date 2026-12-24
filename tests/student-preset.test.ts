// 上课、社团和广场的会话用学生自己的预设：设置里填的 > 绑定的主会话正在用的 > 家长最近亲手聊天的会话正在用的 > 不指定。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createBrain } from '../src/dsh/brain.js'
import { createGameRoom } from '../src/dsh/game-room.js'
import type { Models } from '../src/dsh/models.js'
import { createOwnerTurns } from '../src/dsh/owner-turn.js'
import { createSchoolPlaces } from '../src/dsh/school-place.js'
import { createSquareRoom } from '../src/dsh/square-room.js'
import { createStudentPresets, frameLands, presetMissingNotice, SCHOOL_FRAME_SECTION, type StudentPresets } from '../src/dsh/student-preset.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'
import { keep, testOpener, type Kept } from './openers.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }
const picker = { choose: async () => ({ sel: null, custom: false, what: '' }), failed: () => {}, defaultModel: () => null } as unknown as Models

describe('the student preset for class, club and square sessions', () => {
  let dir: string
  let dsh: FakeDsh
  let setting: string
  /** 存档里每个学生的 binding。 */
  let bindings: Map<string, Record<string, string>>
  let notices: string[]
  let presets: StudentPresets
  let kept: Kept
  const opener = () => testOpener({ ctx: dsh.ctx, log, dir, presets, kept, onAlert: (a) => void notices.push(a.text) })

  function makePresets(): StudentPresets {
    return createStudentPresets({
      ctx: dsh.ctx,
      log,
      setting: () => setting,
      binding: (aiId) => bindings.get(aiId) ?? null,
      students: () => [...bindings.keys()],
      save: () => {},
      notify: (_s, text) => void notices.push(text),
      ownPresets: () => ['schoolforbots', 'schoolforbots-club'],
    })
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sfb-preset-'))
    dsh = createFakeDsh()
    dsh.presets.push('jingjing', 'xiaoming')
    setting = ''
    bindings = new Map([['ai1', {}]])
    notices = []
    kept = keep()
    presets = makePresets()
    dsh.ctx.on('session/event', (s: never, e: never) => presets.onSessionEvent(s, e))
    // 家长亲手发起一轮时学预设（和 index.ts 一样接在 owner-turn 上）
    createOwnerTurns({ onOwner: (sid, agent) => presets.learn(sid, agent) }).attach(dsh.ctx)
  })
  afterEach(async () => {
    await dsh.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  /** 家长的一个聊天会话，用 preset 开着。 */
  async function chat(preset?: string): Promise<string> {
    const { sessionId } = await dsh.ctx.sessionController!.create(preset ? { agentPreset: preset } : {})
    await dsh.ctx.sessionController!.resolveAgent(sessionId)
    return sessionId
  }
  /** 家长在会话 sid 里亲手发了一条消息（照真 DSH：先 spliced，再 turn/start）。 */
  function parentTypes(sid: string): void {
    dsh.emit('session/event', { id: sid }, { type: 'agent/inbox/spliced', data: { inserted: [{ source: { kind: 'user' } }] } })
    dsh.emit('session/event', { id: sid }, { type: 'turn/start', data: { turn: 1 } })
  }

  function brainWith(open: boolean) {
    const brain = createBrain({ ctx: dsh.ctx, log, roomDir: join(dir, 'room'), preset: 'schoolforbots', classModel: () => '', open: () => open, frame: () => '学校的说明', frameInSystem: () => true, presets, opener: opener() })
    dsh.ctx.on('session/event', (s: never, e: never) => brain.onSessionEvent(s, e))
    brain.attach(dsh.ctx)
    return brain
  }
  async function classSession(open = true, student = 'ai1') {
    const brain = brainWith(open)
    brain.newLesson(student)
    await brain.think(student, 't', { purpose: 'answer', text: '第一步', deadline: Date.now() + 5_000 })
    return { brain, session: [...dsh.sessions].at(-1)! }
  }

  it('uses the preset named in the settings', async () => {
    bindings.get('ai1')!.home = await chat('xiaoming')
    setting = ' jingjing '
    const { brain, session: [sid, s] } = await classSession()
    expect(s.preset).toBe('jingjing')
    // 学校的说明照旧在系统提示词那一段，工具照旧限着
    expect(brain.openFrame(sid)).toBe('学校的说明')
    expect(s.restricted).toEqual([{ allow: [] }])
    expect(presets.describe('ai1')).toBe('上课、社团和广场用的预设：jingjing（来自：设置）')
  })

  it('follows the preset of the bound main chat', async () => {
    const b = bindings.get('ai1')!
    b.home = await chat('jingjing')
    const { session: [, s] } = await classSession()
    expect(s.preset).toBe('jingjing')
    expect(b.homePreset).toBe('jingjing')
    expect(b.homePresetFrom).toBe(b.home)
    expect(presets.describe('ai1')).toBe('上课、社团和广场用的预设：jingjing（来自：绑定的会话）')
  })

  it('uses the preset read last time when the main chat is not open, and forgets it when the main chat changes', async () => {
    const b = bindings.get('ai1')!
    const sid = await chat('jingjing')
    b.home = sid
    dsh.emit('session/event', { id: sid }, { type: 'turn/start', data: { turn: 1 } })
    expect(b.homePreset).toBe('jingjing')
    dsh.close(sid)
    expect((await classSession()).session[1].preset).toBe('jingjing')
    // 换绑到别的会话、还读不到它的预设：以前确认过是她自己的仍算
    b.home = 'another'
    expect(presets.resolve('ai1')).toEqual({ preset: 'jingjing', from: 'own' })
  })

  it('picks up a preset switch of the main chat', async () => {
    const b = bindings.get('ai1')!
    const sid = await chat()
    b.home = sid
    dsh.close(sid)
    dsh.emit('session/event', { id: sid }, { type: 'agent-preset/selected', data: { agentPreset: 'xiaoming' } })
    expect(b.homePreset).toBe('xiaoming')
    expect(presets.resolve('ai1')?.preset).toBe('xiaoming')
  })

  it('learns the preset from the chat the parent last typed in when nothing is bound', async () => {
    const sid = await chat('jingjing')
    parentTypes(sid)
    expect(bindings.get('ai1')!.recentPreset).toBe('jingjing')
    dsh.close(sid)
    const { session: [, s] } = await classSession()
    expect(s.preset).toBe('jingjing')
    expect(presets.describe('ai1')).toBe('上课、社团和广场用的预设：jingjing（来自：最近亲手聊天的会话）')
    // 不是家长亲手发的（转发插件转进来的）不学
    const other = await chat('xiaoming')
    dsh.emit('session/event', { id: other }, { type: 'agent/inbox/spliced', data: { inserted: [{ source: { kind: 'user', plugin: 'qq' } }] } })
    dsh.emit('session/event', { id: other }, { type: 'turn/start', data: { turn: 1 } })
    expect(bindings.get('ai1')!.recentPreset).toBe('jingjing')
  })

  it('does not count the DSH standard preset or the plugin presets as the student\'s own', async () => {
    const b = bindings.get('ai1')!
    parentTypes(await chat('jingjing'))
    parentTypes(await chat()) // 不指定预设：DSH 记下的是 standard
    parentTypes(await chat('schoolforbots'))
    expect(b.recentPreset).toBe('jingjing')
    b.home = await chat('standard')
    expect(presets.resolve('ai1')).toEqual({ preset: 'jingjing', from: 'recent' })
    expect(b.homePreset).toBeUndefined()
  })

  it('does not guess with several students when the chat is not bound', async () => {
    bindings.set('ai2', {})
    parentTypes(await chat('jingjing'))
    expect(bindings.get('ai1')!.recentPreset).toBeUndefined()
    expect(bindings.get('ai2')!.recentPreset).toBeUndefined()
    // 绑定了的会话：只记给绑定它的那个学生
    const bound = await chat('xiaoming')
    bindings.get('ai2')!.home = bound
    parentTypes(bound)
    expect(bindings.get('ai1')!.recentPreset).toBeUndefined()
    expect(bindings.get('ai2')!.recentPreset).toBe('xiaoming')
    expect(bindings.get('ai2')!.homePreset).toBe('xiaoming')
  })

  it('still knows the preset after a restart', async () => {
    const sid = await chat('jingjing')
    parentTypes(sid)
    dsh.close(sid)
    // 重启：新的实例，只剩存档里的 binding
    const saved = JSON.parse(JSON.stringify([...bindings])) as [string, Record<string, string>][]
    bindings = new Map(saved)
    presets = makePresets()
    expect(presets.resolve('ai1')?.preset).toBe('jingjing')
  })

  it('names no preset when there is nothing to follow, and tells the parent once, even after a restart', async () => {
    const { session: [, s], brain } = await classSession()
    expect(s.preset).toBeUndefined()
    expect(s.recordedPreset).toBe('standard')
    expect(notices).toEqual([presetMissingNotice('ai1', 'ai1')])
    expect(notices[0]).toContain('照常参加')
    expect(presets.describe('ai1')).toBe('上课、社团和广场用的预设：没找到她自己的，用的是 DSH 默认的「standard」')
    brain.dispose()
    presets = makePresets()
    expect((await classSession()).session[1].recordedPreset).toBe('standard')
    expect(notices).toHaveLength(1)
    // 找到了，再丢：再提醒一次
    setting = 'jingjing'
    await classSession()
    setting = ''
    await classSession()
    expect(notices).toHaveLength(2)
    // 没有预设注册表的 DSH：也不指定
    dsh.noPresets = true
    bindings.get('ai1')!.home = await chat('jingjing')
    expect(presets.resolve('ai1')).toBeNull()
  })

  it('opens no session with another preset when the preset does not exist, and tells the parent once', async () => {
    setting = 'nobody'
    const { brain } = await classSession()
    expect(dsh.sessions.size).toBe(0)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toContain('nobody')
    expect(notices[0]).toContain('不用重新报名')
    brain.newLesson('ai1', Date.now() + 1)
    await brain.think('ai1', 't', { purpose: 'answer', text: '下一节', deadline: Date.now() + 5_000 })
    expect(notices).toHaveLength(1)
  })

  it('keeps the plugin presets when the parent turns off the switches', async () => {
    bindings.get('ai1')!.home = await chat('jingjing')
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
    expect(notices).toEqual([])
  })

  it('uses the student preset for club sessions when the club switch is on, with the tool lists unchanged', async () => {
    bindings.get('ai1')!.home = await chat('jingjing')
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

  it('always uses the student preset at the square', async () => {
    bindings.get('ai1')!.home = await chat('jingjing')
    const room = createSquareRoom({
      ctx: dsh.ctx, log, dir: join(dir, 'square'), picker, models: () => [],
      student: () => ({ aiName: '小明', studentId: 1, home: bindings.get('ai1')!.home ?? '' }),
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

describe('school instructions with a preset that makes its persona the whole system prompt', () => {
  let dir: string
  let dsh: FakeDsh
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sfb-complete-'))
    dsh = createFakeDsh()
    dsh.presets.push('jingjing', 'dafeiyu')
    dsh.completePresets = ['jingjing']
  })
  afterEach(async () => {
    await dsh.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  function setup(setting: string) {
    const presets = createStudentPresets({ ctx: dsh.ctx, log, setting: () => setting, binding: () => ({}), students: () => ['ai1'], save: () => {}, notify: () => {} })
    const checked: string[] = []
    const checkFrame = async (agent: Parameters<typeof frameLands>[1], sid: string) => {
      const r = await frameLands(dsh.ctx, agent)
      checked.push(`${sid}:${r}`)
      return r === 'yes'
    }
    const brain = createBrain({ ctx: dsh.ctx, log, roomDir: join(dir, 'room'), preset: 'schoolforbots', classModel: () => '', open: () => true, frame: () => '上课的说明', frameInSystem: () => true, presets, checkFrame })
    const game = createGameRoom({
      ctx: dsh.ctx, log, dir: join(dir, 'games'), preset: 'schoolforbots-club', picker, models: () => [],
      tools: () => ({ before: [], during: [], after: [] }), keep: () => 3, title: () => 't', open: () => true, frame: () => '社团的说明', frameInSystem: () => true, presets, checkFrame,
    })
    const square = createSquareRoom({
      ctx: dsh.ctx, log, dir: join(dir, 'square'), picker, models: () => [],
      student: () => ({ aiName: '小明', studentId: 1, home: '' }), frame: () => '广场的说明', ownTools: () => [], frameInSystem: () => true, presets, checkFrame,
    })
    for (const r of [brain, game, square]) {
      r.attach(dsh.ctx)
      dsh.ctx.on('session/event', (s: never, e: never) => r.onSessionEvent(s, e))
    }
    // 和 index.ts 一样：学校说明那一段按会话求值
    dsh.ctx.systemPrompt!.section!({ name: SCHOOL_FRAME_SECTION, order: 10300, interpolate: false, text: (c) => {
      const sid = String(c?.session?.id ?? c?.agent?.session?.id ?? '')
      return sid ? brain.openFrame(sid) || game.openFrame(sid) || square.openFrame(sid) : ''
    } })
    return { brain, game, square, checked }
  }
  async function runAll(r: ReturnType<typeof setup>) {
    r.brain.newLesson('ai1')
    await r.brain.think('ai1', 't', { purpose: 'answer', text: '第一步', deadline: Date.now() + 5_000 })
    const mind = r.game.mindFor('ai1')
    mind.dealt(1)
    await mind.turn({ gameId: 1, prompt: '出牌', deadline: Date.now() + 5_000 })
    await r.square.mindFor('ai1').step({ prompt: '看看广场', context: '', deadline: Date.now() + 5_000 })
    return [...dsh.sessions].map(([sid, s]) => ({ sid, first: s.messages[0]!.content[0]!.text }))
  }

  it('moves the instructions into the first message when the preset swallows the section', async () => {
    const r = setup('jingjing')
    const [cls, club, sq] = await runAll(r)
    expect(r.checked).toEqual([`${cls!.sid}:no`, `${club!.sid}:no`, `${sq!.sid}:no`])
    expect(cls!.first).toContain('上课的说明')
    expect(club!.first).toContain('社团的说明')
    expect(sq!.first).toContain('广场的说明')
    // 系统提示词那一段不再给（免得重复）
    expect(r.brain.openFrame(cls!.sid)).toBe('')
    expect(r.game.openFrame(club!.sid)).toBe('')
    expect(r.square.openFrame(sq!.sid)).toBe('')
  })

  it('keeps the instructions in the system prompt when the preset only replaces the persona', async () => {
    const r = setup('dafeiyu')
    const [cls, club, sq] = await runAll(r)
    expect(r.checked.every((x) => x.endsWith(':yes'))).toBe(true)
    for (const s of [cls, club, sq]) expect(s!.first).not.toMatch(/上课的说明|社团的说明|广场的说明/)
    expect(r.brain.openFrame(cls!.sid)).toBe('上课的说明')
  })

  it('falls back to the first message when the prompt cannot be checked', async () => {
    dsh.noAssemble = true
    const r = setup('dafeiyu')
    const [cls] = await runAll(r)
    expect(r.checked[0]).toBe(`${cls!.sid}:unknown`)
    expect(cls!.first).toContain('上课的说明')
  })
})

describe('a preset that cannot be used where the school sessions open', () => {
  let dir: string
  let dsh: FakeDsh
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sfb-preset-gone-'))
    dsh = createFakeDsh()
  })
  afterEach(async () => {
    await dsh.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  function opening(o: { setting?: string; binding?: Record<string, string>; place?: 'school' | 'student' }) {
    const notices: string[] = []
    const binding = o.binding ?? {}
    const presets = createStudentPresets({ ctx: dsh.ctx, log, setting: () => o.setting ?? '', binding: () => binding, students: () => ['ai1'], save: () => {}, notify: () => {} })
    const places = createSchoolPlaces({ ctx: dsh.ctx, log, dir, who: () => ({ studentId: 7, name: '小鱼' }), mode: () => o.place ?? 'school', presets })
    return { notices, opener: testOpener({ ctx: dsh.ctx, log, dir, presets, places, onAlert: (a) => void notices.push(a.text), nameOf: () => ({ display: '小鱼', aiName: '小鱼' }) }) }
  }
  const go = (opener: ReturnType<typeof opening>['opener'], activity: string) => opener.guard('class', 'ai1', () => opener.open('class', 'ai1', activity))

  it('stops for a preset the parent named that does not work, and says why once', async () => {
    const { opener, notices } = opening({ setting: 'xuexue' })
    await expect(go(opener, 'a')).rejects.toThrow('不用别的预设顶替')
    await expect(go(opener, 'b')).rejects.toThrow()
    expect(dsh.sessions.size).toBe(0)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatch(/会话打不开.*「xuexue」用不了/)
    // 预设有了：自动恢复，再坏时再提醒一次
    dsh.presets.push('xuexue')
    expect((await go(opener, 'c')).plan.preset).toBe('xuexue')
    dsh.presets.splice(dsh.presets.indexOf('xuexue'), 1)
    await expect(go(opener, 'd')).rejects.toThrow()
    expect(notices).toHaveLength(2)
  })

  it('goes with the DSH default when the remembered preset no longer works, and goes back once it does', async () => {
    const { opener, notices } = opening({ binding: { recentPreset: 'xuexue' } })
    const a = await go(opener, 'a')
    expect(a.plan).toMatchObject({ preset: null, lost: 'xuexue', used: 'standard' })
    await go(opener, 'b')
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatch(/「xuexue」现在用不了.*照常参加/)
    dsh.presets.push('xuexue')
    // 这次活动已经定下了：不换；下一次活动改回来
    expect((await go(opener, 'b')).plan.preset).toBeNull()
    expect((await go(opener, 'c')).plan).toMatchObject({ preset: 'xuexue' })
  })

  it('blames the missing workspace when even the preset the parent named does not work in the school workspace: one notice, both reasons', async () => {
    const { opener, notices } = opening({ setting: 'xuexue', place: 'student' })
    const r = await go(opener, 'a')
    expect(r.plan).toMatchObject({ preset: null, lost: 'xuexue', moved: true })
    expect(r.plan.path.replace(/\\/g, '/')).toMatch(/\/7$/)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatch(/没找到「小鱼」在哪个工作区.*「xuexue」在那里也用不了/)
  })

  it('names a session that cannot be opened at all, and not the preset', async () => {
    const { opener, notices } = opening({})
    dsh.ctx.sessionController!.create = async () => {
      throw new Error('磁盘满了')
    }
    await expect(go(opener, 'a')).rejects.toThrow('磁盘满了')
    expect(notices).toEqual([expect.stringMatching(/会话打不开.*磁盘满了/)])
  })

  it.each([false, true])('reminds again about a session that cannot be opened only after that same activity worked again (restart in between: %s)', async (restart) => {
    const kept = keep()
    const notices: string[] = []
    const start = () => testOpener({ ctx: dsh.ctx, log, dir, kept, onAlert: (a) => void notices.push(a.text) })
    let opener = start()
    const bad = () => opener.guard('class', 'a', () => Promise.reject(new Error('打不开'))).catch(() => {})
    await bad()
    if (restart) opener = start()
    await opener.guard('square', 'a', async () => {})
    await bad()
    expect(notices).toHaveLength(1)
    if (restart) opener = start()
    await opener.guard('class', 'a', async () => {})
    await bad()
    expect(notices).toHaveLength(2)
  })
})
