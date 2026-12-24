// standard（或者她自己的预设）用不了：用默认的照常去；默认的也打不开才停，修好了接着去。
import { describe, expect, it } from 'vitest'
import { clock } from '../src/core/clock.js'
import { ACTS, countsOf, DEFAULTS, expectCell, HOW, onStandard, world, type Act, type Cell, type World } from './standard-world.js'

/** 同一次活动里再试一次能不能去。 */
function retry(w: World, act: Act, who = 'ai1') {
  const at = clock.now()
  return () => (act === 'class' ? w.h.brain.ready(who, at) : act === 'club' ? w.h.room.mindFor(who).ready!() : w.h.square.ready(who, 'v'))
}
const others = ['hers', 'nobody', 'old'] as const

describe('when standard itself cannot be used', () => {
  it.each(['chat on standard', 'own chat'] as const)('2.7 does not call it broken when the default one is the same and was repaired just then: %s', async (from) => {
    const def = from === 'own chat' ? 'old' : 'standard'
    const w = await world({ who: { ai1: from, ai2: 'own chat' }, def })
    const controller = w.dsh.ctx.sessionController!
    const real = controller.create
    controller.create = (r) => (r.agentPreset ? Promise.reject(Object.assign(new Error('Invalid agent preset'), { code: 'agent-preset/invalid' })) : real.call(controller, r))
    expect(await w.go('class', 'ai1')).toBe(true)
    expect(w.used('class', 'ai1')).toBe(DEFAULTS[def])
    expect(w.trouble('ai1')).toBe(0)
    expect(w.status('ai1')).not.toContain('用不了')
  })

  it.each(others.flatMap((def) => HOW.flatMap((how) => ACTS.map((act) => [def, how, act] as const))))('2.1 uses the default one and tells the parent once, default: %s, %s, %s', async (def, how, act) => {
    const w = await world({ who: { ai1: 'chat on standard', ai2: 'own chat' }, def })
    const shared = def === 'hers' ? 1 : 0
    let times = 0
    for (const next of ACTS) {
      times++
      w.break('standard', how)
      const cell: Cell = { used: DEFAULTS[def], mine: times, shared: shared * times, real: '查不出', persona: times > 1 ? 1 : 0 }
      for (const s of ['ai1', 'ai2']) expect(await w.go(act, s)).toBe(true)
      expectCell(w, act, cell)
      expect(w.status('ai1')).toMatch(/她自己的「standard」.*用不了/)
      expect(w.counts()).toEqual(countsOf(cell))
      w.settle()
      w.restart()
      for (const s of ['ai1', 'ai2']) expect(await w.go(act, s)).toBe(true)
      expect(w.counts()).toEqual(countsOf(cell))
      // 修好了：下一次活动用回 standard，提醒清掉
      w.fix('standard', how)
      expect(await w.go(next, 'ai1')).toBe(true)
      expectCell(w, next, onStandard)
      w.settle()
      expect(w.open('ai1')).toEqual(['persona'])
      expect(w.counts()).toEqual({ ...countsOf(cell), persona: 1 })
    }
  })

  it.each(HOW.flatMap((how) => ACTS.flatMap((act) => ([['2.1', false], ['2.2', true]] as const).map(([no, both]) => [no, how, act, both] as const))))('%s stops when the default one is standard too: %s, %s', async (_no, how, act, both) => {
    const w = await world({ who: { ai1: 'chat on standard', ai2: both ? 'chat on standard' : 'own chat' }, def: 'standard' })
    const shared = both ? 1 : 0
    const blocked = both ? 2 : 1
    w.break('standard', how)
    // 每分钟再试：不重复提醒
    for (let i = 0; i < 2; i++) for (const s of ['ai1', 'ai2']) expect(await w.go(act, s)).toBe(s === 'ai2' && !both)
    expect(w.sent('session', 'ai1')).toHaveLength(1)
    expect(w.counts()).toEqual({ mine: 0, hers: 0, shared, persona: 0, blocked })
    // 修好了：能去了，不再说用不了
    w.fix('standard', how)
    for (const s of ['ai1', 'ai2']) expect(await w.go(act, s)).toBe(true)
    expectCell(w, act, onStandard)
    w.settle()
    expect(w.open('ai1')).toEqual(both ? ['persona', 'shared-preset'] : ['persona'])
    expect(w.counts()).toEqual({ mine: 0, hers: 0, shared, persona: 1, blocked })
  })

  it.each((['nobody', 'old'] as const).flatMap((def) => HOW.flatMap((how) => ACTS.map((act) => [def, how, act] as const))))('2.2 both of them, default: %s, %s, %s', async (def, how, act) => {
    const w = await world({ who: { ai1: 'chat on standard', ai2: 'chat on standard' }, def })
    // 去学校之前两人就在共用 standard
    expect(w.groups()).toEqual([['ai1', 'ai2']])
    w.break('standard', how)
    for (const s of ['ai1', 'ai2']) {
      expect(await w.go(act, s)).toBe(true)
      w.settle()
    }
    expectCell(w, act, { used: DEFAULTS[def], real: '查不出' })
    expect(w.counts()).toEqual({ mine: 1, hers: 1, shared: 1, persona: 0, blocked: 0 })
    expect(w.open('ai1')).toEqual(['preset'])
    w.restart()
    for (const s of ['ai1', 'ai2']) expect(await w.go(act, s)).toBe(true)
    expect(w.counts()).toEqual({ mine: 1, hers: 1, shared: 1, persona: 0, blocked: 0 })
    // 4.9 两人都修好、又一起用 standard：再提醒共用 1 次，先后隔 1 分钟以上回来也只有 1 次
    w.fix('standard', how)
    for (const s of ['ai1', 'ai2']) {
      expect(await w.go(act, s)).toBe(true)
      w.settle()
    }
    expect(w.groups()).toEqual([['ai1', 'ai2'], ['ai1', 'ai2']])
    expect(w.open('ai1')).toEqual(['persona', 'shared-preset'])
  })

  describe('2.2b both of them, default: the third student\'s', () => {
    const start = async () => {
      const w = await world({ who: { ai1: 'chat on standard', ai2: 'chat on standard', ai3: 'own chat' }, def: 'p-tuanzi', unseen: true })
      w.break('standard')
      return w
    }
    const all = ['ai1', 'ai2', 'ai3']
    it.each(ACTS)('found at the same look: one notice names all three (%s)', async (act) => {
      const w = await start()
      // 三人都开好了会话才一起看
      const review = w.h.watch.review
      w.h.watch.review = () => {}
      for (const s of all) expect(await w.go(act, s)).toBe(true)
      w.h.watch.review = review
      w.h.watch.review()
      expect(w.used(act, 'ai1')).toBe('p-tuanzi')
      expect(w.counts()).toMatchObject({ mine: 1, hers: 1 })
      expect(w.groups().filter((g) => g.includes('ai3'))).toEqual([all])
    })
    it.each(ACTS)('more than a minute apart: the second notice names all three (%s)', async (act) => {
      const w = await start()
      for (const s of all) {
        expect(await w.go(act, s)).toBe(true)
        w.settle()
      }
      const third = () => w.groups().filter((g) => g.includes('ai3'))
      expect(third()).toEqual([all, ['ai1', 'ai3']])
      w.restart()
      for (const s of all) expect(await w.go(act, s)).toBe(true)
      w.settle()
      expect(third()).toEqual([all, ['ai1', 'ai3']])
      expect(w.counts()).toMatchObject({ mine: 1, hers: 1 })
    })
    // 已知不符合：按说明应该再提醒 1 次，现在没有；状态里三个人都对
    it('known gap: less than a minute apart, the one who joins later is not told about again', async () => {
      const w = await start()
      w.h.watch.review()
      for (const s of all) expect(await w.go('class', s)).toBe(true)
      w.settle()
      expect(w.groups().filter((g) => g.includes('ai3'))).toEqual([['ai1', 'ai3']])
      expect(w.open('ai2')).toContain('shared-preset')
    })
  })

  it.each((['standard', ...others] as const).flatMap((def) => ACTS.map((act) => [def, act] as const)))('2.3 stops when the parent named standard for her, default: %s, %s', async (def, act) => {
    const w = await world({ who: { ai1: 'set to standard', ai2: 'own chat' }, def })
    w.break('standard')
    for (let i = 0; i < 2; i++) expect(await w.go(act, 'ai1')).toBe(false)
    expect(w.sent('session', 'ai1')[0]!.text).toMatch(/「standard」用不了.*不用别的预设顶替/)
    expect(w.counts()).toEqual({ mine: 0, hers: 0, shared: 0, persona: 0, blocked: 1 })
    w.fix('standard')
    expect(await w.go(act, 'ai1')).toBe(true)
    expectCell(w, act, onStandard)
    expect(w.open('ai1')).toEqual(['persona'])
  })

  it.each((['standard', ...others] as const).flatMap((def) => ACTS.map((act) => [def, act] as const)))('2.4 standard works, but her workspace is unknown, default: %s, %s', async (def, act) => {
    const w = await world({ who: { ai1: 'chat on standard', ai2: 'own chat' }, def, place: 'student', lost: ['ai1'] })
    for (let i = 0; i < 2; i++) {
      for (const s of ['ai1', 'ai2']) expect(await w.go(act, s)).toBe(true)
      expectCell(w, act, onStandard)
      expect(w.counts()).toEqual({ mine: 1, hers: 0, shared: 0, persona: 0, blocked: 0 })
      expect(w.sent('workspace', 'ai1')[0]!.text).not.toContain('用不了')
      w.settle()
      w.restart()
    }
  })

  it.each((['chat on standard', 'set to standard'] as const).flatMap((from) => (['standard', ...others] as const).flatMap((def) => ACTS.map((act) => [from === 'set to standard' ? '2.6' : '2.5', from, def, act] as const))))('%s neither standard nor her workspace: %s, default: %s, %s', async (_no, from, def, act) => {
    const w = await world({ who: { ai1: from, ai2: 'own chat' }, def, place: 'student', lost: ['ai1'] })
    w.break('standard')
    if (def === 'standard') {
      for (let i = 0; i < 2; i++) expect(await w.go(act, 'ai1')).toBe(false)
      expect(w.counts()).toEqual({ mine: 0, hers: 0, shared: 0, persona: 0, blocked: 1 })
      return
    }
    const cell: Cell = { used: DEFAULTS[def], mine: 1, shared: def === 'hers' ? 1 : 0, real: '查不出' }
    for (let i = 0; i < 2; i++) {
      for (const s of ['ai1', 'ai2']) expect(await w.go(act, s)).toBe(true)
      expectCell(w, act, cell)
      expect(w.counts()).toEqual(countsOf(cell))
      expect(w.sent('workspace', 'ai1')[0]!.text).toMatch(/在哪个工作区.*「standard」在那里也用不了/)
      w.settle()
      w.restart()
    }
    if (from !== 'set to standard') return
    // 找到工作区了：先试 standard；还是用不了，就停
    await w.chat('ai1', 'p-third', true)
    expect(await w.go(act, 'ai1')).toBe(false)
    expect(w.counts()).toMatchObject({ mine: 1, blocked: 1 })
    w.fix('standard')
    expect(await w.go(act, 'ai1')).toBe(true)
    expectCell(w, act, onStandard)
  })
})

describe('2.7 the same activity, tried again after it stopped', () => {
  const cases = [
    ['2.1', { who: { ai1: 'chat on standard', ai2: 'own chat' }, def: 'standard' }, 'standard', onStandard],
    ['2.2', { who: { ai1: 'chat on standard', ai2: 'chat on standard' }, def: 'standard' }, 'standard', onStandard],
    ['2.5', { who: { ai1: 'chat on standard', ai2: 'own chat' }, def: 'standard', place: 'student', lost: ['ai1'] }, 'standard', onStandard],
    ['2.6', { who: { ai1: 'set to standard', ai2: 'own chat' }, def: 'standard', place: 'student', lost: ['ai1'] }, 'standard', onStandard],
    ['her own is the default one', { who: { ai1: 'own chat', ai2: 'own chat' }, def: 'old' }, 'p-xiaoyu', { used: 'p-xiaoyu' }],
  ] as const
  it.each(cases.flatMap(([no, setup, preset, cell]) => HOW.flatMap((how) => ACTS.map((act) => [no, how, act, setup, preset, cell] as const))))('%s: goes on with it once it is fixed, and does not say it cannot be used (%s, %s)', async (_no, how, act, setup, preset, cell) => {
    const w = await world(setup)
    w.break(preset, how)
    const again = retry(w, act)
    for (let i = 0; i < 2; i++) expect(await again()).toBe(false)
    expect(w.open('ai1').filter((r) => r !== 'shared-preset')).toEqual(['session'])
    w.restart()
    w.fix(preset, how)
    expect(await again()).toBe(true)
    expect(w.record(act, 'ai1')!.with).toMatchObject({ preset: cell.used, used: cell.used })
    expect(w.open('ai1').filter((r) => r !== 'shared-preset')).toEqual('lost' in setup ? ['workspace'] : [])
    expect(w.sent('preset', 'ai1')).toEqual([])
    expect(w.sent('session', 'ai1')).toHaveLength(1)
    expect(w.sent('workspace', 'ai1').every((a) => !a.text.includes('用不了'))).toBe(true)
    expect(w.status('ai1')).not.toContain('用不了')
  })

  it.each(ACTS)('uses the default one when only that was fixed (%s)', async (act) => {
    const w = await world({ who: { ai1: 'chat on standard', ai2: 'own chat' }, def: 'nobody' })
    w.break('standard')
    w.break('p-third')
    const again = retry(w, act)
    for (let i = 0; i < 2; i++) expect(await again()).toBe(false)
    w.fix('p-third')
    expect(await again()).toBe(true)
    expect(w.record(act, 'ai1')!.with).toMatchObject({ preset: null, used: 'p-third' })
    expect(w.counts()).toEqual({ mine: 1, hers: 0, shared: 0, persona: 0, blocked: 1 })
    expect(w.open('ai1')).toEqual(['preset'])
  })
})
