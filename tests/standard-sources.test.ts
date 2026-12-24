// 小鱼（ai1）的预设从哪来 × DSH 默认的是哪个预设 × 三种活动：去学校实际用哪个、谁的人格、每种提醒几条。
import { describe, expect, it } from 'vitest'
import { ACTS, countsOf, DEFAULTS, expectCell, onStandard, world, type Cell, type Default, type Setup, type Source } from './standard-world.js'

describe('where her preset comes from × which one DSH uses by default', () => {
  /** 找不到她的预设：用默认的。shared：默认的正好有别人在用。 */
  const missing = (def: Default, shared: number): Cell => ({ used: DEFAULTS[def], mine: 1, shared, real: '查不出' })
  const never = (def: Default) => missing(def, def === 'hers' ? 1 : 0)
  const own = (used: string, shared = 0) => (): Cell => ({ used, shared })
  const standard = () => onStandard
  const tuanzi = (from: Source) => ({ who: { ai3: from } })
  const rows: [string, Source, (def: Default) => Cell | null, (Partial<Setup>)?][] = [
    ['1.1', 'set', own('p-set')],
    ['1.2', 'set to standard', standard],
    ['1.3', 'own chat', own('p-xiaoyu')],
    ['1.4', 'chat on standard', standard],
    ['1.4', 'chat moved to standard', standard],
    ['1.5', 'chat reset to standard', own('p-xiaoyu')],
    ['1.5b', 'moved to another chat on standard', standard],
    ['1.6', 'chat on hers, own known', own('p-xiaoyu', 1)],
    ['1.7', 'chat on hers', (def) => (def === 'old' ? null : { used: 'p-ahua', shared: 1, real: '查不出' })],
    ['1.8', 'chat on hers, standard known', () => ({ ...onStandard, shared: 1 })],
    ['1.8b', 'chat on hers, standard known', () => ({ used: 'p-ahua', shared: 1, real: '查不出' }), tuanzi('chat on standard')],
    ['1.9', 'no chat, own known', own('p-xiaoyu')],
    ['1.9', 'same chat as hers, own known', own('p-xiaoyu')],
    ['1.9', 'chat not read yet, own known', own('p-xiaoyu')],
    ['1.9', 'chat on a plugin preset, own known', own('p-xiaoyu')],
    ['1.10', 'no chat, standard known', standard],
    ['1.10', 'same chat as hers, standard known', standard],
    ['1.10', 'chat not read yet, standard known', standard],
    ['1.10', 'chat on a plugin preset, standard known', standard],
    ['1.11', 'no chat, standard known', (def) => missing(def, def === 'standard' || def === 'hers' ? 1 : 0), tuanzi('chat on standard')],
    ['1.12', 'never named', never],
    ['1.12', 'same chat as hers', never],
    ['1.12', 'chat not read yet', never],
    ['1.12', 'chat on a plugin preset', never],
    ['1.14', 'chat on standard', standard, { global: 'p-third' }],
    ['1.15', 'chat on hers, agreed', own('p-ahua')],
    ['1.16', 'set to hers', own('p-ahua', 1)],
    ['1.17', 'no chat, standard known', () => ({ ...onStandard, shared: 1 }), tuanzi('set to standard')],
  ]
  const cells = rows.flatMap(([no, from, cell, more]) => (Object.keys(DEFAULTS) as Default[]).flatMap((def) => {
    const c = cell(def)
    return c ? ACTS.map((act) => [no, from, def, act, c, more ?? {}] as const) : []
  }))
  it.each(cells)('%s %s, default: %s, %s', async (_no, from, def, act, cell, more) => {
    const w = await world({ def, ...more, who: { ai1: from, ai2: 'own chat', ...more.who } })
    const all = [...w.h.bindings.keys()].sort()
    for (const s of all) expect(await w.go(act, s)).toBe(true)
    expectCell(w, act, cell)
    expect(w.used(act, 'ai2')).toBe('p-ahua')
    expect(w.counts()).toEqual(countsOf(cell))
    // 过一会儿、重启、别的活动也去过：都不重复
    w.settle()
    w.restart()
    for (const next of ACTS) {
      if (next !== act) for (const s of all) expect(await w.go(next, s)).toBe(true)
    }
    for (const next of ACTS) expectCell(w, next, cell)
    w.settle()
    expect(w.counts()).toEqual(countsOf(cell))
  })

  // 1.13：上课、打牌用插件自带的；广场没有这个开关，照她自己的来源
  const closed: [Source, (def: Default) => Cell][] = [
    ['chat on standard', standard], ['own chat', own('p-xiaoyu')], ['set', own('p-set')], ['set to standard', standard], ['chat on hers', () => ({ used: 'p-ahua', shared: 1, real: '查不出' })],
    ['no chat, own known', own('p-xiaoyu')], ['no chat, standard known', standard], ['never named', never],
  ]
  it.each(closed.flatMap(([from, cell]) => (['standard', 'hers', 'nobody'] as const).map((def) => [from, def, cell(def)] as const)))('1.13, 1.13b the plugin\'s own preset in class and club when the parent keeps her persona out: %s, default: %s', async (from, def, cell) => {
    const w = await world({ who: { ai1: from, ai2: 'own chat' }, def, closed: true })
    for (const act of ['class', 'club'] as const) for (const s of ['ai1', 'ai2']) expect(await w.go(act, s)).toBe(true)
    expect([w.used('class', 'ai1'), w.used('club', 'ai1')]).toEqual(['schoolforbots', 'schoolforbots-club'])
    expect(w.counts()).toMatchObject({ mine: 0, persona: 0 })
    for (const s of ['ai1', 'ai2']) expect(await w.go('square', s)).toBe(true)
    expectCell(w, 'square', cell)
    w.settle()
    expect(w.counts()).toEqual(countsOf(cell))
  })
})
