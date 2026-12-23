// 允许别的插件往上课会话、牌局会话里注入（设置，默认开；放开全部工具默认关）：开着时用 DSH 的默认预设，学校的说明放在第一条消息里，不过滤别的插件塞的消息。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG } from '../src/dsh/app.js'
import { createBrain } from '../src/dsh/brain.js'
import { createGameRoom } from '../src/dsh/game-room.js'
import type { Models } from '../src/dsh/models.js'
import type { PreStepDecision, UserMessage } from '../src/dsh/host.js'
import type { ClassSessionRecord } from '../src/dsh/store.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }
const picker = { choose: async () => ({ sel: null, custom: false, what: '' }), failed: () => {}, defaultModel: () => null } as unknown as Models

describe('defaults', () => {
  it('lets other plugins and their tools into class and club sessions by default', () => {
    expect(DEFAULT_CONFIG.classOpenPrompt).toBe(true)
    expect(DEFAULT_CONFIG.clubOpenPrompt).toBe(true)
    expect(DEFAULT_CONFIG.classOpenTools).toBe(true)
    expect(DEFAULT_CONFIG.clubOpenTools).toBe(true)
  })
})

describe('letting other plugins into school sessions', () => {
  let dir: string
  let dsh: FakeDsh
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sfb-open-'))
    dsh = createFakeDsh()
    // 一个记忆插件：每一步往会话里塞一条主人的记忆
    dsh.ctx.on('agent/pre-step', async (_p: unknown, next: () => Promise<PreStepDecision>) => {
      const d = await next()
      if (d.kind !== 'enter') return d
      const memory: UserMessage = { id: 'm', role: 'user', content: [{ type: 'text', text: '主人的记忆' }], source: { kind: 'plugin:memory' } }
      return { ...d, messages: [...d.messages, memory] }
    })
  })
  afterEach(async () => {
    await dsh.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  const entered = (sid: string) => dsh.sessions.get(sid)!.entered.flat().map((m) => m.content[0]!.text)

  for (const open of [false, true]) {
    it(`class sessions ${open ? 'use the default preset and keep other plugins' : 'stay closed when turned off'}`, async () => {
      const brain = createBrain({ ctx: dsh.ctx, log, roomDir: join(dir, 'room'), preset: 'schoolforbots', classModel: () => '', open: () => open, frame: () => '学校的说明' })
      dsh.ctx.on('session/event', (s: never, e: never) => brain.onSessionEvent(s, e))
      brain.attach(dsh.ctx)
      brain.newLesson('ai1')
      for (const text of ['第一步', '第二步']) await brain.think('ai1', 't', { purpose: 'answer', text, deadline: Date.now() + 5_000 })
      const [sid, s] = [...dsh.sessions][0]!
      expect(s.preset).toBe(open ? undefined : 'schoolforbots')
      const texts = s.messages.map((m) => m.content[0]!.text)
      expect(texts[0]!.includes('学校的说明')).toBe(open)
      expect(texts[1]).not.toContain('学校的说明')
      expect(entered(sid).includes('主人的记忆')).toBe(open)
    })

    it(`game sessions ${open ? 'use the default preset and keep other plugins' : 'stay closed when turned off'}`, async () => {
      const room = createGameRoom({
        ctx: dsh.ctx, log, dir: join(dir, 'games'), preset: 'schoolforbots-club', picker, models: () => [],
        tools: () => ({ before: [], during: [], after: [] }), keep: () => 3, title: () => 't',
        open: () => open, frame: () => '斗地主社的说明',
      })
      room.attach(dsh.ctx)
      dsh.ctx.on('session/event', (s: never, e: never) => room.onSessionEvent(s, e))
      const mind = room.mindFor('ai1')
      mind.dealt(1)
      for (const prompt of ['叫分', '出牌']) await mind.turn({ gameId: 1, prompt, deadline: Date.now() + 5_000 })
      const [sid, s] = [...dsh.sessions][0]!
      expect(s.preset).toBe(open ? undefined : 'schoolforbots-club')
      const texts = s.messages.map((m) => m.content[0]!.text)
      expect(texts[0]!.includes('斗地主社的说明')).toBe(open)
      expect(texts[1]).not.toContain('斗地主社的说明')
      expect(entered(sid).includes('主人的记忆')).toBe(open)
    })
  }
})

describe('the school instructions as the last system prompt section', () => {
  it('gives them only to open sessions, and keeps them out of the first message', async () => {
    const dsh = createFakeDsh()
    const dir = mkdtempSync(join(tmpdir(), 'sfb-open2-'))
    try {
      let open = true
      const brain = createBrain({ ctx: dsh.ctx, log, roomDir: join(dir, 'room'), preset: 'schoolforbots', classModel: () => '', open: () => open, frame: () => '学校的说明', frameInSystem: () => true })
      dsh.ctx.on('session/event', (s: never, e: never) => brain.onSessionEvent(s, e))
      brain.attach(dsh.ctx)
      brain.newLesson('ai1')
      await brain.think('ai1', 't', { purpose: 'answer', text: '第一步', deadline: Date.now() + 5_000 })
      const [sid, s] = [...dsh.sessions][0]!
      expect(s.messages[0]!.content[0]!.text).not.toContain('学校的说明')
      expect(brain.openFrame(sid)).toBe('学校的说明')
      expect(brain.openFrame('main-chat')).toBe('')
      // 关掉以后新开的会话没有这一段
      open = false
      brain.newLesson('ai1', Date.now() + 1)
      await brain.think('ai1', 't', { purpose: 'answer', text: '下一节', deadline: Date.now() + 5_000 })
      const second = [...dsh.sessions.keys()][1]!
      expect(brain.openFrame(second)).toBe('')
    } finally {
      await dsh.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the school frame after a restart', () => {
  it('goes along with one message only, also when the plugin restarts during the lesson', async () => {
    const dsh = createFakeDsh()
    const dir = mkdtempSync(join(tmpdir(), 'sfb-open3-'))
    try {
      let saved: ClassSessionRecord[] = []
      for (let i = 0; i < 2; i++) {
        const brain = createBrain({ ctx: dsh.ctx, log, roomDir: join(dir, 'room'), preset: 'schoolforbots', classModel: () => '', open: () => true, frame: () => '学校的说明', ledger: { load: () => saved, save: (r) => (saved = r.map((x) => ({ ...x }))) } })
        const off = dsh.ctx.on('session/event', (s: never, e: never) => brain.onSessionEvent(s, e))
        brain.attach(dsh.ctx)
        brain.newLesson('ai1', 1_000)
        for (const text of ['一', '二']) await brain.think('ai1', 't', { purpose: 'answer', text, deadline: Date.now() + 5_000 })
        brain.dispose()
        if (typeof off === 'function') (off as () => void)()
      }
      expect(dsh.sessions.size).toBe(1)
      const texts = [...dsh.sessions.values()][0]!.messages.map((m) => m.content[0]!.text)
      expect(texts).toHaveLength(4)
      expect(texts.map((t) => t.includes('学校的说明'))).toEqual([true, false, false, false])
    } finally {
      await dsh.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('is still in the system prompt when the plugin restarts during the lesson', async () => {
    const dsh = createFakeDsh()
    const dir = mkdtempSync(join(tmpdir(), 'sfb-open4-'))
    try {
      let saved: ClassSessionRecord[] = []
      const landed: boolean[] = []
      for (let i = 0; i < 2; i++) {
        const brain: ReturnType<typeof createBrain> = createBrain({
          ctx: dsh.ctx, log, roomDir: join(dir, 'room'), preset: 'schoolforbots', classModel: () => '', open: () => true, frame: () => '学校的说明', frameInSystem: () => true,
          checkFrame: async (_a, sid) => (landed.push(brain.openFrame(sid) !== ''), landed.at(-1)!),
          ledger: { load: () => saved, save: (r) => (saved = r.map((x) => ({ ...x }))) },
        })
        dsh.ctx.on('session/event', (s: never, e: never) => brain.onSessionEvent(s, e))
        brain.attach(dsh.ctx)
        brain.newLesson('ai1', 1_000)
        await brain.think('ai1', 't', { purpose: 'answer', text: '一', deadline: Date.now() + 5_000 })
        expect(brain.openFrame([...dsh.sessions.keys()][0]!)).toBe('学校的说明')
        brain.dispose()
      }
      expect(landed).toEqual([true, true])
      expect([...dsh.sessions.values()][0]!.messages.some((m) => m.content[0]!.text.includes('学校的说明'))).toBe(false)
    } finally {
      await dsh.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('opening the tools too', () => {
  it('hides only the school tools in class and club sessions when both levels are on', async () => {
    const dsh = createFakeDsh()
    dsh.globalTools = ['memory_search', 'school_status']
    const dir = mkdtempSync(join(tmpdir(), 'sfb-open3-'))
    try {
      const brain = createBrain({ ctx: dsh.ctx, log, roomDir: join(dir, 'room'), preset: 'schoolforbots', classModel: () => '', tools: () => [], open: () => true, openTools: () => true, ownTools: () => ['school_status'], frame: () => 'x', frameInSystem: () => true })
      dsh.ctx.on('session/event', (s: never, e: never) => brain.onSessionEvent(s, e))
      brain.attach(dsh.ctx)
      brain.newLesson('ai1')
      await brain.think('ai1', 't', { purpose: 'answer', text: '第一步', deadline: Date.now() + 5_000 })
      const [, cls] = [...dsh.sessions][0]!
      expect(cls.restricted).toEqual([{ deny: ['school_status'] }])

      const room = createGameRoom({
        ctx: dsh.ctx, log, dir: join(dir, 'games'), preset: 'schoolforbots-club', picker, models: () => [],
        tools: () => ({ before: [], during: [], after: [] }), keep: () => 3, title: () => 't',
        open: () => true, openTools: () => true, ownTools: () => ['school_status'],
      })
      room.attach(dsh.ctx)
      dsh.ctx.on('session/event', (s: never, e: never) => room.onSessionEvent(s, e))
      const mind = room.mindFor('ai1')
      await mind.before(Date.now() + 5_000) // 名单空着也做赛前
      const [gid, game] = [...dsh.sessions].at(-1)!
      expect(game.restricted).toEqual([{ deny: ['school_status'] }])
      expect(game.messages[0]!.content[0]!.text).toContain('你能用你的家长在 DSH 里装的工具')
      mind.dealt(1)
      dsh.toolSteps = ['memory_search']
      const seen: string[] = []
      const pre = dsh.preExecute
      dsh.preExecute = async (id, name, base) => {
        const d = await pre(id, name, base)
        seen.push(`${name}:${d.kind}`)
        return d
      }
      await mind.turn({ gameId: 1, prompt: '出牌', deadline: Date.now() + 5_000 })
      expect(seen).toEqual(['memory_search:allow'])
      expect(gid).toBeTruthy()
    } finally {
      await dsh.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
