// 测试用（standard-pairs-*.test.ts）：小鱼（ai1）用 standard × 别的学生的预设从哪来：和谁共用、谁先去、隔多久、重启、家长换 DSH 默认的预设，次数都不变。
import { describe, expect, it } from 'vitest'
import { ACTS, expectCell, NOTICES, onStandard, PERSONAS, world, type Act, type Setup, type World } from './standard-world.js'

/** 每一格在各种时机下：次数、用的预设都不变。 */
interface Pair {
  no: string
  who: Setup['who']
  def: Setup['def']
  /** 去之前先弄坏的预设。 */
  broken?: string[]
  used: Record<string, string>
  /** 每名学生自己的那条（找不到、用不了）。 */
  trouble: Record<string, number>
  /** 共用的那几组：各是谁。 */
  shared: string[][]
  /** 用的是 standard，和默认的是哪个无关。 */
  steady?: true
}
const BASE: Pair[] = [
  { no: '1.4 default: hers', who: { ai1: 'chat on standard', ai2: 'own chat' }, def: 'hers', used: { ai1: 'standard', ai2: 'p-ahua' }, trouble: {}, shared: [], steady: true },
  { no: '1.4 default: nobody\'s', who: { ai1: 'chat on standard', ai2: 'own chat' }, def: 'nobody', used: { ai1: 'standard', ai2: 'p-ahua' }, trouble: {}, shared: [], steady: true },
  { no: '1.4 default: her old one', who: { ai1: 'chat moved to standard', ai2: 'own chat' }, def: 'old', used: { ai1: 'standard', ai2: 'p-ahua' }, trouble: {}, shared: [], steady: true },
  { no: '3.1 default: standard', who: { ai1: 'chat on standard', ai2: 'chat on standard' }, def: 'standard', used: { ai1: 'standard', ai2: 'standard' }, trouble: {}, shared: [['ai1', 'ai2']], steady: true },
  { no: '3.1 default: nobody\'s', who: { ai1: 'chat on standard', ai2: 'chat on standard' }, def: 'nobody', used: { ai1: 'standard', ai2: 'standard' }, trouble: {}, shared: [['ai1', 'ai2']], steady: true },
  { no: '3.2 default: standard', who: { ai1: 'chat on standard', ai2: 'set to standard' }, def: 'standard', used: { ai1: 'standard', ai2: 'standard' }, trouble: {}, shared: [['ai1', 'ai2']], steady: true },
  { no: '3.2 default: nobody\'s', who: { ai1: 'chat on standard', ai2: 'set to standard' }, def: 'nobody', used: { ai1: 'standard', ai2: 'standard' }, trouble: {}, shared: [['ai1', 'ai2']], steady: true },
  { no: '3.3 default: standard', who: { ai1: 'chat on standard', ai2: 'own chat' }, def: 'standard', used: { ai1: 'standard', ai2: 'p-ahua' }, trouble: {}, shared: [], steady: true },
  { no: '3.4 default: standard', who: { ai1: 'chat on standard', ai2: 'never named' }, def: 'standard', used: { ai1: 'standard', ai2: 'standard' }, trouble: { ai2: 1 }, shared: [['ai1', 'ai2']] },
  { no: '3.4 default: nobody\'s', who: { ai1: 'chat on standard', ai2: 'never named' }, def: 'nobody', used: { ai1: 'standard', ai2: 'p-third' }, trouble: { ai2: 1 }, shared: [] },
  { no: '3.5 default: standard', who: { ai1: 'chat on standard', ai2: 'own chat' }, def: 'standard', broken: ['p-ahua'], used: { ai1: 'standard', ai2: 'standard' }, trouble: { ai2: 1 }, shared: [['ai1', 'ai2']] },
  { no: '3.5 default: nobody\'s', who: { ai1: 'chat on standard', ai2: 'own chat' }, def: 'nobody', broken: ['p-ahua'], used: { ai1: 'standard', ai2: 'p-third' }, trouble: { ai2: 1 }, shared: [] },
  { no: '3.6', who: { ai1: 'chat on standard', ai2: 'chat on standard', ai3: 'chat on standard' }, def: 'nobody', used: { ai1: 'standard', ai2: 'standard', ai3: 'standard' }, trouble: {}, shared: [['ai1', 'ai2', 'ai3']], steady: true },
  { no: '3.7', who: { ai1: 'chat on standard', ai2: 'never named', ai3: 'own chat' }, def: 'p-tuanzi', used: { ai1: 'standard', ai2: 'p-tuanzi', ai3: 'p-tuanzi' }, trouble: { ai2: 1 }, shared: [['ai2', 'ai3']] },
]

/** 默认的是小鱼以前用过的，和默认的谁都没在用一样。 */
const PAIRS = BASE.flatMap((p) => (p.def === 'nobody' && !p.no.startsWith('1.4') ? [p, { ...p, no: p.no.replace('nobody\'s', 'her old one').replace(/^3.6$/, '3.6 default: her old one'), def: 'old' as const, used: Object.fromEntries(Object.entries(p.used).map(([s, u]) => [s, u === 'p-third' ? 'p-xiaoyu' : u])) }] : [p]))

/** 格子多，分成几个文件一起跑：part 是第几份，of 是一共几份。 */
export const pairTests = (part: number, of: number) => describe('who shares a preset with whom, whenever they go', () => {
  const orders = ['one after the other', 'the other way round', 'more than a minute apart', 'more than a minute apart, the other way round', 'the second one never goes'] as const
  function check(w: World, p: Pair, act: Act, went: string[]) {
    for (const s of went) {
      expect(w.used(act, s)).toBe(p.used[s])
      expect(w.row(act, s).prompt).toContain(PERSONAS[p.used[s]!]!)
      expect(w.trouble(s)).toBe(p.trouble[s] ?? 0)
      expect(w.sent('persona', s)).toHaveLength(p.used[s] === 'standard' && !p.trouble[s] ? 1 : 0)
    }
    // 第二名没去过：她自己的「找不到」「用不了」去了才提醒；用不了的，去了才知道和谁共用
    if (!went.includes('ai2')) expect(w.trouble('ai2')).toBe(0)
    expect(w.groups()).toEqual(!went.includes('ai2') && p.broken ? [] : p.shared)
    expect(w.entered()).not.toMatch(NOTICES)
  }
  describe.each(PAIRS.filter((_, i) => i % of === part - 1).map((p) => [p.no, p] as const))('%s', (_no, p) => {
    const begin = async (more: Partial<Setup> = {}) => {
      const w = await world({ who: p.who, def: p.def, ...more, ...(p.broken ? { unseen: true as const } : {}) })
      for (const b of p.broken ?? []) w.break(b)
      return w
    }
    // 事先看没看过共用，和是哪种活动无关：只在上课时交叉
    it.each(ACTS.flatMap((act) => orders.flatMap((order) => (act === 'class' ? [false, true] : [false]).map((unseen) => [act, order, unseen] as const))))('%s, %s, first look only after they went: %s', async (act, order, unseen) => {
      const w = await begin(unseen ? { unseen } : {})
      const all = Object.keys(p.who)
      const list = order.includes('other way round') ? [...all].reverse() : order === 'the second one never goes' ? all.filter((s) => s !== 'ai2') : all
      for (const cold of [false, true]) {
        for (const s of list) {
          expect(await w.go(act, s)).toBe(true)
          if (order.includes('minute')) w.settle()
        }
        check(w, p, act, list)
        w.settle()
        w.restart(cold)
      }
      for (const next of ACTS) for (const s of list) expect(await w.go(next, s)).toBe(true)
      w.settle()
      for (const next of ACTS) check(w, p, next, list)
    })

    if (p.steady) {
      it.each(ACTS)('4.5, 4.6 stays the same whichever preset DSH uses by default later (%s)', async (act) => {
        const w = await begin()
        const all = Object.keys(p.who)
        for (const s of all) expect(await w.go(act, s)).toBe(true)
        for (const def of ['p-ahua', 'p-third', 'standard', 'p-ahua', 'p-third']) {
          w.dsh.defaultPreset = def
          // 正在上的这节课：还是原来的会话
          if (act === 'class') {
            const { sid } = w.record(act, 'ai1')!
            expect(await w.h.think('ai1')).toBe('好的')
            expect(w.record(act, 'ai1')!.sid).toBe(sid)
          }
          w.settle()
          w.restart()
          for (const s of all) expect(await w.go(act, s)).toBe(true)
          w.settle()
          check(w, p, act, all)
        }
      })
    }
  })

  if (part > 1) return

  it('3.3, 3.5 default: hers', async () => {
    for (const broken of [false, true]) {
      const w = await world({ who: { ai1: 'chat on standard', ai2: 'own chat' }, def: 'hers' })
      if (broken) w.break('p-ahua')
      for (const act of ACTS) {
        expect(await w.go(act, 'ai1')).toBe(true)
        expect(await w.go(act, 'ai2')).toBe(!broken)
        expectCell(w, act, onStandard)
        w.settle()
      }
      expect(w.counts()).toEqual({ mine: 0, hers: 0, shared: 0, persona: 1, blocked: broken ? 1 : 0 })
    }
  })

  it('3.8 tells the parent again when a third student moves to standard', async () => {
    const w = await world({ who: { ai1: 'chat on standard', ai2: 'chat on standard', ai3: 'own chat' }, def: 'nobody' })
    for (const s of ['ai1', 'ai2', 'ai3']) expect(await w.go('class', s)).toBe(true)
    expect(w.groups()).toEqual([['ai1', 'ai2']])
    await w.turnTo('ai3', 'standard')
    for (const act of ACTS) expect(await w.go(act, 'ai3')).toBe(true)
    w.settle()
    w.restart()
    expect(w.used('class', 'ai3')).toBe('standard')
    expect(w.groups()).toEqual([['ai1', 'ai2', 'ai3'], ['ai1', 'ai2']])
  })
})
