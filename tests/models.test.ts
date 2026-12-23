// 上课、社团用的模型：先查能不能用，用不了就用 DSH 的默认模型；出错了换默认模型再问一次，并告诉机器人的主人。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createBrain } from '../src/dsh/brain.js'
import { createGameRoom } from '../src/dsh/game-room.js'
import type { DshContext } from '../src/dsh/host.js'
import { createModels } from '../src/dsh/models.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'
import { said } from './said.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }
const DEFAULT = { provider: 'deepseek-official', model: 'deepseek-flash' }

/** DSH 的模型列表：provider -> 模型（空数组表示这个 provider 没列模型）。 */
function catalog(ctx: Record<string, unknown>, list: Record<string, string[]>) {
  const calls = { providers: 0, models: 0 }
  ctx.llm = {
    ...(ctx.llm as object),
    listProviders: () => (calls.providers++, Object.keys(list).map((id) => ({ id, name: id }))),
    listModels: async (p: string) => (calls.models++, (list[p] ?? []).map((id) => ({ provider: p, id, name: id }))),
  }
  ctx.agentDefaultModel = { currentSelection: () => DEFAULT }
  return calls
}

describe('checking a model before using it', () => {
  function picker(list: Record<string, string[]> | null) {
    const ctx: Record<string, unknown> = {}
    if (list) catalog(ctx, list)
    else ctx.agentDefaultModel = { currentSelection: () => DEFAULT }
    const notices: string[] = []
    const m = createModels({ ctx: ctx as unknown as DshContext, log, onNotice: (_s, t) => notices.push(t) })
    return { m, notices }
  }

  it('uses the model when DSH lists it, or when DSH cannot tell', async () => {
    const { m } = picker({ deepseek: ['deepseek-pro'], other: [] })
    expect(await m.choose('a', [['deepseek/deepseek-pro', '上课用的模型']])).toEqual({ sel: { provider: 'deepseek', model: 'deepseek-pro' }, custom: true, what: '上课用的模型' })
    // provider 没列模型：不拦
    expect((await m.choose('a', [['other/x', '上课用的模型']])).custom).toBe(true)
    // 根本查不了模型列表：不拦
    expect((await picker(null).m.choose('a', [['other/x', '上课用的模型']])).custom).toBe(true)
  })

  it('falls back to the default model when the provider or the model is not there, and tells the owner once', async () => {
    const { m, notices } = picker({ deepseek: ['deepseek-pro'] })
    expect(await m.choose('a', [['nope/x', '上课用的模型']])).toEqual({ sel: DEFAULT, custom: false, what: '' })
    expect(await m.choose('a', [['nope/x', '上课用的模型']])).toEqual({ sel: DEFAULT, custom: false, what: '' })
    expect(notices).toEqual(['上课用的模型「nope/x」用不了（DSH 里没有 nope 这个模型服务），先用 DSH 的默认模型。'])
    await m.choose('a', [['deepseek/typo', '社团用的模型']])
    expect(notices.at(-1)).toBe('社团用的模型「deepseek/typo」用不了（deepseek 的模型列表里没有 typo），先用 DSH 的默认模型。')
    // 另一个学生的主人也要告诉
    await m.choose('b', [['nope/x', '上课用的模型']])
    expect(notices).toHaveLength(3)
  })

  it('takes the first setting that is filled in, and uses the default model when none is', async () => {
    const { m } = picker({ deepseek: ['deepseek-pro'] })
    expect((await m.choose('a', [['', '社团用的模型'], ['deepseek/deepseek-pro', '上课用的模型']])).what).toBe('上课用的模型')
    expect(await m.choose('a', [['', '社团用的模型'], ['', '上课用的模型']])).toEqual({ sel: DEFAULT, custom: false, what: '' })
  })

  it('keeps away from a model for a while after it fails', async () => {
    const { m, notices } = picker({ deepseek: ['deepseek-pro'] })
    m.failed('a', { provider: 'deepseek', model: 'deepseek-pro' }, '上课用的模型', 'AUTH_FAILED')
    expect(notices[0]).toContain('上课用的模型「deepseek/deepseek-pro」调用出错：AUTH_FAILED')
    expect((await m.choose('a', [['deepseek/deepseek-pro', '上课用的模型']])).custom).toBe(false)
    expect(notices).toHaveLength(1)
  })

  describe('after DSH restarts', () => {
    const PRO: [string, string][] = [['deepseek/deepseek-pro', '上课用的模型']]
    const sel = { provider: 'deepseek', model: 'deepseek-pro' }
    /** 档案存在 disk 里；每次 start 是一次重启。 */
    function machine() {
      let disk = '[]'
      let at = 1_800_000_000_000
      const notices: string[] = []
      const ctx: Record<string, unknown> = {}
      catalog(ctx, { deepseek: ['deepseek-pro'] })
      const start = () => createModels({ ctx: ctx as unknown as DshContext, log, now: () => at, onNotice: (s, t) => notices.push(`${s}：${t}`), load: () => JSON.parse(disk) as never, save: (l) => (disk = JSON.stringify(l)) })
      return { start, notices, pass: (min: number) => (at += min * 60_000), write: (s: string) => (disk = s), disk: () => JSON.parse(disk) as unknown[] }
    }

    it('keeps to the default model for the rest of the half hour, and does not remind the parent again within six hours', async () => {
      const t = machine()
      t.start().failed('a', sel, '上课用的模型', 'AUTH_FAILED')
      expect(t.notices).toHaveLength(1)
      t.pass(20)
      expect((await t.start().choose('a', PRO)).sel).toEqual(DEFAULT)
      // 别的学生不受影响
      expect((await t.start().choose('b', PRO)).custom).toBe(true)
      t.pass(11)
      const again = t.start()
      expect((await again.choose('a', PRO)).custom).toBe(true)
      again.failed('a', sel, '上课用的模型', 'AUTH_FAILED')
      expect((await t.start().choose('a', PRO)).custom).toBe(false)
      expect(t.notices).toHaveLength(1)
      t.pass(5 * 60 + 30)
      t.start().failed('a', sel, '上课用的模型', 'AUTH_FAILED')
      expect(t.notices).toHaveLength(2)
    })

    it('does not remind again about a model that is not in DSH', async () => {
      const t = machine()
      for (let i = 0; i < 3; i++) expect((await t.start().choose('a', [['nope/x', '上课用的模型']])).sel).toEqual(DEFAULT)
      expect(t.notices).toHaveLength(1)
    })

    it('keeps nothing for a passing problem, and nothing that has run out', () => {
      const t = machine()
      t.start().failed('a', sel, '上课用的模型', 'RATE_LIMIT')
      expect(t.disk()).toEqual([])
      t.start().failed('a', sel, '上课用的模型', 'AUTH_FAILED')
      t.pass(7 * 60)
      t.start().failed('b', sel, '上课用的模型', 'AUTH_FAILED')
      expect(t.disk()).toMatchObject([{ student: 'b' }])
    })

    it('starts over when the record makes no sense, or the clock was set back', async () => {
      const t = machine()
      for (const bad of ['{}', 'null', '[null, 3, {"student":"a"}]']) {
        t.write(bad)
        expect((await t.start().choose('a', PRO)).custom).toBe(true)
      }
      t.start().failed('a', sel, '上课用的模型', 'AUTH_FAILED')
      t.pass(-24 * 60)
      expect((await t.start().choose('a', PRO)).custom).toBe(true)
      t.start().failed('a', sel, '上课用的模型', 'AUTH_FAILED')
      expect(t.notices).toHaveLength(2)
    })
  })
})

describe('the table when the club model fails', () => {
  let dsh: FakeDsh
  beforeEach(() => {
    dsh = createFakeDsh()
    dsh.reply = () => '1'
  })
  afterEach(() => dsh.dispose())

  function setup(clubModel: string) {
    catalog(dsh.ctx as unknown as Record<string, unknown>, { deepseek: ['deepseek-pro'], 'deepseek-official': ['deepseek-flash'] })
    const notices: string[] = []
    const picker = createModels({ ctx: dsh.ctx, log, onNotice: (_s, t) => notices.push(t) })
    const room = createGameRoom({ ctx: dsh.ctx, log, dir: 'tmp-games-test', preset: 'p', picker, models: () => [[clubModel, '社团用的模型'], ['', '上课用的模型']], tools: () => ({ before: [], during: [], after: [] }), keep: () => 3, title: (s) => s, ledger: { load: () => [], save: () => {} } })
    room.attach(dsh.ctx)
    dsh.ctx.on('session/event', (s: never, e: never) => room.onSessionEvent(s, e))
    const turn = (n: number) => said(room.mindFor('a').turn({ gameId: 1, prompt: `第 ${n} 手`, deadline: Date.now() + 5_000 }))
    return { room, notices, turn, sessions: () => [...dsh.sessions.values()] }
  }

  it('uses the default model when the club model is not in DSH', async () => {
    const t = setup('deepseek/typo')
    expect(await t.turn(1)).toBe('1')
    expect(t.sessions()[0]!.models).toEqual(['deepseek-official/deepseek-flash'])
    expect(t.notices).toHaveLength(1)
  })

  it('does not ask again for the same move, and keeps to the default model in her own session after that', async () => {
    const t = setup('deepseek/deepseek-pro')
    dsh.failModel = 'deepseek/deepseek-pro'
    expect(await t.turn(1)).toBeNull()
    expect(t.sessions()[0]!.models).toEqual(['deepseek/deepseek-pro'])
    expect(t.notices).toHaveLength(1)
    expect(t.notices[0]).toContain('社团用的模型「deepseek/deepseek-pro」调用出错：AUTH_FAILED')
    expect(await t.turn(2)).toBe('1')
    expect(t.sessions()).toHaveLength(1)
    expect(t.sessions()[0]!.models).toEqual(['deepseek/deepseek-pro', 'deepseek-official/deepseek-flash'])
    expect(t.notices).toHaveLength(1)
  })

  it('does not ask again when the default model itself fails', async () => {
    const t = setup('')
    dsh.failModel = 'deepseek-official/deepseek-flash'
    expect(await t.turn(1)).toBeNull()
    expect(t.sessions()[0]!.models).toHaveLength(1)
  })
})

describe('class asks again with the default model', () => {
  let dir: string
  let dsh: FakeDsh
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sfb-models-'))
    dsh = createFakeDsh()
  })
  afterEach(async () => {
    await dsh.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  function setup(classModel: string) {
    catalog(dsh.ctx as unknown as Record<string, unknown>, { deepseek: ['deepseek-pro'], 'deepseek-official': ['deepseek-flash'] })
    const notices: string[] = []
    const troubles: string[] = []
    const picker = createModels({ ctx: dsh.ctx, log, onNotice: (_s, t) => notices.push(t) })
    const brain = createBrain({ ctx: dsh.ctx, log, roomDir: join(dir, 'room'), preset: 'schoolforbots', classModel: () => classModel, picker, onTrouble: (_s, t) => troubles.push(t) })
    dsh.ctx.on('session/event', (s: never, e: never) => brain.onSessionEvent(s, e))
    brain.attach(dsh.ctx)
    const sessions = () => [...dsh.sessions.values()]
    return { brain, notices, troubles, sessions }
  }

  it('gives no answer when both models fail, and says she was asked', async () => {
    const t = setup('deepseek/deepseek-pro')
    dsh.failModel = ['deepseek/deepseek-pro', 'deepseek-official/deepseek-flash']
    expect(await t.brain.think('ai1', 't', { purpose: 'answer', text: '点名', deadline: Date.now() + 5_000 })).toMatchObject({ text: null, reached: true })
    expect(t.sessions()).toHaveLength(1)
    expect(t.sessions()[0]!.models).toEqual(['deepseek/deepseek-pro', 'deepseek-official/deepseek-flash'])
  })

  it('uses the default model when the class model is not in DSH', async () => {
    const t = setup('deepseek/typo')
    expect(await said(t.brain.think('ai1', 't', { purpose: 'answer', text: '点名', deadline: Date.now() + 5_000 }))).toBe('好的')
    expect(t.sessions()[0]!.models).toEqual(['deepseek-official/deepseek-flash'])
    expect(t.notices).toEqual(['上课用的模型「deepseek/typo」用不了（deepseek 的模型列表里没有 typo），先用 DSH 的默认模型。'])
  })

  it('asks again with the default model in the same session when the class model fails, and keeps to the default model after that', async () => {
    const t = setup('deepseek/deepseek-pro')
    dsh.failModel = 'deepseek/deepseek-pro'
    const got = await said(t.brain.think('ai1', 't', { purpose: 'answer', text: '点名', deadline: Date.now() + 5_000, recap: ['老师：同学们好'] }))
    expect(got).toBe('好的')
    // 还是她的这个会话：前面的经过都在，不用另开会话补
    expect(t.sessions()).toHaveLength(1)
    expect(t.sessions()[0]!.models).toEqual(['deepseek/deepseek-pro', 'deepseek-official/deepseek-flash'])
    expect(t.notices[0]).toContain('上课用的模型「deepseek/deepseek-pro」调用出错：AUTH_FAILED')
    expect(t.troubles).toEqual([])
    // 下一步直接用默认模型，不再开新会话
    expect(await said(t.brain.think('ai1', 't', { purpose: 'answer', text: '再点名', deadline: Date.now() + 5_000 }))).toBe('好的')
    expect(t.sessions()).toHaveLength(1)
    expect(t.sessions()[0]!.models.at(-1)).toBe('deepseek-official/deepseek-flash')
  })
})
