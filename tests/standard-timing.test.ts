// 换默认预设、换会话、过一天、人数变化：什么时候换、用的是哪个、状态怎么写。
import { describe, expect, it } from 'vitest'
import { SPLIT_MEMORY_TEXT } from '../src/dsh/student-preset.js'
import { ACTS, countsOf, DEFAULTS, expectCell, later, onStandard, world, type Act, type Cell, type Source, type World } from './standard-world.js'

const places = ['school', 'student'] as const
const both = ['ai1', 'ai2'] as const
const goBoth = async (w: World, act: Act) => {
  for (const s of both) expect(await w.go(act, s)).toBe(true)
}

describe('the parent changes the preset DSH uses by default', () => {
  it.each(ACTS)('4.5b tries standard again, then uses the new default one (%s)', async (act) => {
    const w = await world({ who: { ai1: 'chat on standard', ai2: 'own chat' }, def: 'hers' })
    w.break('standard')
    await goBoth(w, act)
    expectCell(w, act, { used: 'p-ahua', real: '查不出' })
    expect(w.open('ai1')).toEqual(['preset', 'shared-preset'])
    w.dsh.defaultPreset = 'p-third'
    await goBoth(w, act)
    expectCell(w, act, { used: 'p-third', real: '查不出' })
    w.settle()
    expect(w.open('ai1')).toEqual(['preset'])
    expect(w.counts()).toEqual({ mine: 1, hers: 0, shared: 1, persona: 0, blocked: 0 })
  })

  const missing: [string, Source, Source?][] = [['1.11', 'no chat, standard known', 'chat on standard'], ['1.12', 'never named'], ['1.12', 'same chat as hers'], ['1.12', 'chat on a plugin preset']]
  it.each(missing.flatMap(([no, from, third]) => places.flatMap((place) => ACTS.map((act) => [no, from, place, act, third] as const))))('4.5c, 4.5d a student whose own preset was not found uses the new one from the next activity on: %s %s, sessions in the %s workspace, %s', async (_no, from, place, act, third) => {
    const w = await world({ who: { ai1: from, ai2: 'own chat', ...(third ? { ai3: third } : {}) }, def: 'hers', place })
    // 不知道她在哪个工作区的，开在学校自己的工作区：「找不到」合成一条
    await goBoth(w, act)
    expect(w.used(act, 'ai1')).toBe('p-ahua')
    expect(w.counts()).toMatchObject({ mine: 1, shared: 1 })
    const first = w.record(act, 'ai1')!.sid
    // 默认的没换过：照旧接着用
    await goBoth(w, act)
    const kept = w.record(act, 'ai1')!.sid
    if (act === 'square') expect(kept).toBe(first)
    // 换成没人用的：还没去，状态不变；下一次活动换新会话、用新的，共用清掉
    w.dsh.defaultPreset = 'p-third'
    w.restart()
    expect(w.status('ai1')).toContain('p-ahua')
    await goBoth(w, act)
    expect(w.record(act, 'ai1')!.sid).not.toBe(kept)
    expectCell(w, act, { used: 'p-third', real: '查不出' })
    w.settle()
    expect(w.open('ai1')).not.toContain('shared-preset')
    expect(w.counts()).toMatchObject({ mine: 1, shared: 1 })
    // 又换回阿花的：再提醒共用 1 次，「找不到」不多提醒
    w.dsh.defaultPreset = 'p-ahua'
    await goBoth(w, act)
    expectCell(w, act, { used: 'p-ahua', real: '查不出' })
    expect(w.counts()).toEqual({ mine: 1, hers: 0, shared: 2, persona: 0, blocked: 0 })
  })

  it.each(places)('4.5c carries on when it cannot tell which one is the default now, or which one the session used (%s)', async (place) => {
    const w = await world({ who: { ai1: 'same chat as hers', ai2: 'own chat' }, def: 'nobody', place })
    for (const act of ACTS) expect(await w.go(act, 'ai1')).toBe(true)
    const { sid } = w.record('square', 'ai1')!
    w.dsh.defaultPreset = undefined as never
    expect(await w.go('square', 'ai1')).toBe(true)
    expect(w.record('square', 'ai1')!.sid).toBe(sid)
    w.dsh.defaultPreset = 'p-ahua'
    delete w.record('square', 'ai1')!.with!.used
    expect(await w.go('square', 'ai1')).toBe(true)
    expect(w.record('square', 'ai1')!.sid).toBe(sid)
  })

  const inside: Record<Act, (w: World) => () => Promise<unknown>> = {
    class: (w) => {
      const at = later()
      return () => (w.h.brain.newLesson('ai1', at), w.h.think('ai1'))
    },
    club: (w) => () => w.turn('ai1', 7),
    square: (w) => async () => {
      await w.h.square.ready('ai1', 'v')
      return w.h.step('ai1')
    },
  }
  it.each((['never named', 'chat on standard'] as const).flatMap((from) => ACTS.flatMap((act) => [false, true].map((cold) => [from, act, cold] as const))))('4.5d, 4.6 stays with this activity\'s preset, also in a new session after a restart: %s, %s, DSH restarted: %s', async (from, act, cold) => {
    const w = await world({ who: { ai1: from, ai2: 'own chat' }, def: 'hers' })
    const used = from === 'never named' ? 'p-ahua' : 'standard'
    const step = inside[act](w)
    expect(await step()).toBe('好的')
    expect(w.used(act, 'ai1')).toBe(used)
    w.dsh.defaultPreset = 'p-third'
    expect(await step()).toBe('好的')
    const { sid } = w.record(act, 'ai1')!
    w.restart(cold)
    expect(await step()).toBe('好的')
    // 牌局开在学校的工作区：重启后换新会话，用的还是这一局开始时的那个
    expect(w.record(act, 'ai1')!.sid === sid).toBe(act !== 'club')
    expect(w.used(act, 'ai1')).toBe(used)
    // 原来的会话被家长归档了：另开的也是
    w.dsh.archived.push(w.record(act, 'ai1')!.sid)
    expect(await step()).toBe('好的')
    expect(w.used(act, 'ai1')).toBe(used)
    if (act === 'club') await w.after('ai1', 7)
    expect(await w.go(act, 'ai1')).toBe(true)
    expect(w.used(act, 'ai1')).toBe(from === 'never named' ? 'p-third' : 'standard')
    expect(w.trouble('ai1')).toBe(from === 'never named' ? 1 : 0)
  })

  it('4.5d stops this turn when the session cannot be opened for another reason, instead of using the new default one', async () => {
    const w = await world({ who: { ai1: 'never named', ai2: 'chat on standard' }, def: 'hers' })
    expect(await w.turn('ai1', 7)).toBe('好的')
    w.dsh.defaultPreset = 'p-third'
    w.restart()
    const controller = w.dsh.ctx.sessionController!
    const real = controller.create
    controller.create = (r) => (r.agentPreset ? Promise.reject(new Error('disk full')) : real.call(controller, r))
    const before = w.record('club', 'ai1')!.sid
    expect(await w.turn('ai1', 7)).not.toBe('好的')
    expect(w.record('club', 'ai1')!.sid).toBe(before)
    expect(w.sent('session', 'ai1')).toHaveLength(1)
    controller.create = real
    expect(await w.turn('ai1', 7)).toBe('好的')
    expect(w.used('club', 'ai1')).toBe('p-ahua')
  })

  it('5.1 a student on her own opens the next session with the default one of now, as before', async () => {
    const w = await world({ who: { ai1: 'never named' }, def: 'hers' })
    expect(await w.turn('ai1', 7)).toBe('好的')
    w.dsh.defaultPreset = 'p-third'
    w.dsh.archived.push(w.record('club', 'ai1')!.sid)
    expect(await w.turn('ai1', 7)).toBe('好的')
    expect(w.used('club', 'ai1')).toBe('p-third')
  })

  it('4.5d uses the default one of now when the one from the start of the game is gone, and does not call that a broken preset of hers', async () => {
    const w = await world({ who: { ai1: 'never named', ai2: 'chat on standard' }, def: 'nobody' })
    expect(await w.turn('ai1', 7)).toBe('好的')
    w.dsh.defaultPreset = 'p-xiaoyu'
    w.break('p-third')
    w.restart()
    expect(await w.turn('ai1', 7)).toBe('好的')
    expect(w.used('club', 'ai1')).toBe('p-xiaoyu')
    expect(w.status('ai1')).toBe('没找到她自己的，用的是 DSH 默认的「p-xiaoyu」')
    expect(w.sent('preset', 'ai1')).toHaveLength(1)
    expect(w.sent('preset', 'ai1')[0]!.text).not.toContain('用不了')
  })
})

describe('her chat moves on, the next day', () => {
  it('4.7 keeps this lesson as it is and follows her chat from the next activity on', async () => {
    const w = await world({ who: { ai1: 'chat on standard', ai2: 'own chat' }, def: 'hers' })
    expect(await w.go('class', 'ai1')).toBe(true)
    const { sid } = w.record('class', 'ai1')!
    await w.turnTo('ai1', 'p-xiaoyu')
    expect(await w.h.think('ai1')).toBe('好的')
    expect(w.record('class', 'ai1')!.sid).toBe(sid)
    for (const act of ACTS) {
      expect(await w.go(act, 'ai1')).toBe(true)
      expectCell(w, act, { used: 'p-xiaoyu' })
    }
    expect(w.open('ai1')).toEqual([])
    await w.turnTo('ai1', 'standard')
    for (const act of ACTS) {
      expect(await w.go(act, 'ai1')).toBe(true)
      expectCell(w, act, onStandard)
    }
    expect(w.trouble('ai1')).toBe(0)
  })

  it.each(places)('4.8 carries on with the same square session on the same day, sessions in the %s workspace', async (place) => {
    const w = await world({ who: { ai1: 'chat on standard', ai2: 'own chat' }, def: 'hers', place })
    expect(await w.go('square', 'ai1')).toBe(true)
    const { sid } = w.record('square', 'ai1')!
    w.restart(true)
    expect(await w.go('square', 'ai1')).toBe(true)
    expect(w.record('square', 'ai1')!.sid).toBe(sid)
    w.settle(24 * 3_600_000)
    expect(await w.go('square', 'ai1')).toBe(true)
    expect(w.record('square', 'ai1')!.sid === sid).toBe(place === 'student')
    expectCell(w, 'square', onStandard)
    expect(w.counts()).toEqual(countsOf(onStandard))
  })

  it.each((['standard', 'nobody'] as const).flatMap((def) => ACTS.map((act) => [def, act] as const)))('4.9 tells the parent again when she comes back to standard after a while, default: %s, %s', async (def, act) => {
    const w = await world({ who: { ai1: 'chat on standard', ai2: 'chat on standard' }, def })
    await goBoth(w, act)
    await w.turnTo('ai1', 'p-xiaoyu')
    await goBoth(w, act)
    w.settle()
    expect(w.open('ai2')).toEqual(['persona'])
    await w.turnTo('ai1', 'standard')
    for (const s of both) {
      expect(await w.go(act, s)).toBe(true)
      w.settle()
    }
    w.restart()
    expect(w.groups()).toEqual([['ai1', 'ai2'], ['ai1', 'ai2']])
  })
})

describe('how many students there are', () => {
  it.each((['standard', 'hers', 'nobody'] as const).flatMap((def) => ACTS.flatMap((act) => [undefined, 'p-set'].map((global) => [def, act, global] as const))))('5.1–5.3 leaves a student on her own as she was, default: %s, %s, preset in the settings: %s', async (def, act, global) => {
    const w = await world({ who: { ai1: 'chat on standard' }, def, ...(global ? { global } : {}) })
    const alone: Cell = global ? { used: global } : { used: DEFAULTS[def], mine: 1, real: '查不出' }
    expect(await w.go(act, 'ai1')).toBe(true)
    expect(w.record(act, 'ai1')!.with).toMatchObject({ preset: global ?? null, used: alone.used })
    expect(w.used(act, 'ai1')).toBe(alone.used)
    w.settle()
    w.restart()
    expect(await w.go(act, 'ai1')).toBe(true)
    expect(w.counts()).toEqual(countsOf(alone))
    // 又来了一名：从下一次活动起用 standard，「找不到」清掉
    w.h.bindings.set('ai2', {})
    await w.give('ai2', 'own chat')
    await goBoth(w, act)
    expectCell(w, act, onStandard)
    w.settle()
    expect(w.open('ai1')).toEqual(['persona'])
    expect(w.counts()).toEqual({ ...countsOf(alone), persona: 1 })
    // 又只剩一名：和原来一样
    w.h.bindings.delete('ai2')
    expect(await w.go(act, 'ai1')).toBe(true)
    expect(w.used(act, 'ai1')).toBe(alone.used)
    expect(w.trouble('ai1')).toBe(global ? 0 : 2)
  })

  it.each(ACTS)('5.1, 5.2b goes on with the preset known from her chat until the parent talks there again (%s)', async (act) => {
    const w = await world({ who: { ai1: 'chat moved to standard' }, def: 'nobody' })
    expect(await w.go(act, 'ai1')).toBe(true)
    expectCell(w, act, { used: 'p-xiaoyu' })
    w.h.bindings.set('ai2', {})
    await w.give('ai2', 'own chat')
    await goBoth(w, act)
    expectCell(w, act, { used: 'p-xiaoyu' })
    expect(w.counts()).toEqual(countsOf({ used: 'p-xiaoyu' }))
    await w.dsh.ownerSays(w.chats.ai1!, '你好')
    await goBoth(w, act)
    expectCell(w, act, onStandard)
    expect(w.counts()).toEqual(countsOf(onStandard))
  })
})

describe('1.15b what the status says after the parent agreed to share', () => {
  const plain = 'p-ahua（来自：绑定的会话）'
  it('names the others and that the parent agreed, for each of them', async () => {
    const w = await world({ who: { ai1: 'chat on hers, agreed', ai2: 'own chat' }, def: 'nobody' })
    const says = () => {
      expect(w.status('ai1')).toBe(`${plain}，和「阿杰家的阿花」共用，家长已同意`)
      expect(w.status('ai2')).toBe(`${plain}，和「阿杰家的小鱼」共用，家长已同意`)
    }
    says()
    for (const act of ACTS) await goBoth(w, act)
    w.restart(true)
    says()
    expect(w.counts()).toEqual(countsOf({ used: 'p-ahua' }))
    // 阿花换成了别的：不写共用
    await w.turnTo('ai2', 'p-third')
    expect(w.status('ai1')).toBe(plain)
    expect(w.status('ai2')).toBe('p-third（来自：绑定的会话）')
  })

  it('names all three when another one joins, and whom the parent agreed to', async () => {
    const w = await world({ who: { ai1: 'chat on hers, agreed', ai2: 'own chat' }, def: 'nobody' })
    w.h.bindings.set('ai3', {})
    await w.give('ai3', 'chat on hers')
    for (const s of ['ai1', 'ai2', 'ai3']) expect(await w.go('class', s)).toBe(true)
    const only = '共用，家长只同意过「阿杰家的小鱼」这样用'
    expect(w.status('ai1')).toBe(`${plain}，和「阿杰家的阿花」「阿杰家的团子」${only}`)
    expect(w.status('ai2')).toBe(`${plain}，和「阿杰家的小鱼」「阿杰家的团子」${only}`)
    expect(w.status('ai3')).toContain(`，和「阿杰家的小鱼」「阿杰家的阿花」${only}`)
    // 小鱼的那份不提醒，另外两名照现在的规则提醒
    expect(w.groups()).toEqual([['ai2', 'ai3']])
    // 也同意了：都写已同意
    expect(w.h.presets.bound('ai3', w.chats.ai3!, true)).toContain('p-ahua')
    expect(w.status('ai2')).toBe(`${plain}，和「阿杰家的小鱼」「阿杰家的团子」共用，家长已同意`)
  })

  it('says so of a student who only ended up on that preset because it is the default one', async () => {
    const w = await world({ who: { ai1: 'chat on hers, agreed', ai2: 'own chat', ai3: 'never named' }, def: 'hers' })
    for (const s of ['ai1', 'ai2', 'ai3']) expect(await w.go('class', s)).toBe(true)
    expect(w.status('ai3')).toBe('没找到她自己的，用的是 DSH 默认的「p-ahua」，和「阿杰家的小鱼」「阿杰家的阿花」共用，家长只同意过「阿杰家的小鱼」这样用')
  })

  it.each(['another preset', 'another chat', 'one student left', 'does not work'] as const)('no longer says it once it is not so: %s', async (how) => {
    const w = await world({ who: { ai1: 'chat on hers, agreed', ai2: 'own chat' }, def: 'nobody' })
    await goBoth(w, 'class')
    if (how === 'another preset') await w.turnTo('ai1', 'p-xiaoyu')
    else if (how === 'another chat') await w.chat('ai1', 'p-ahua')
    else if (how === 'one student left') w.h.bindings.delete('ai2')
    else {
      w.break('p-ahua')
      await goBoth(w, 'class')
      expect(w.status('ai1')).toMatch(/^DSH 默认的「p-third」.*「p-ahua」.*用不了/)
    }
    for (const s of w.h.bindings.keys()) expect(w.status(s)).not.toMatch(/共用|同意/)
  })

  it('says nothing when the parent never agreed', async () => {
    const w = await world({ who: { ai1: 'chat on hers', ai2: 'own chat' }, def: 'nobody' })
    await goBoth(w, 'class')
    for (const s of both) expect(w.status(s)).not.toMatch(/共用|同意/)
    // standard 不能这样同意（README 写明）
    const v = await world({ who: { ai1: 'chat on standard', ai2: 'chat on standard' }, def: 'nobody' })
    expect(v.h.presets.bound('ai1', v.chats.ai1!, true)).toBe('')
    expect(v.status('ai1')).toBe('DSH 自带的 standard（来自：绑定的会话）')
    expect(v.groups()).toEqual([['ai1', 'ai2']])
  })
})

describe('memory plugins that keep one memory per preset', () => {
  it.each(ACTS)('7.5 says nothing about two memories while her chat and school are both on standard, and says it with "does not work" otherwise (%s)', async (act) => {
    const w = await world({ who: { ai1: 'chat on standard', ai2: 'own chat' }, def: 'nobody', memento: true })
    await goBoth(w, act)
    w.settle()
    expect(w.sent('split-memory')).toEqual([])
    expect(w.status('ai1')).not.toContain(SPLIT_MEMORY_TEXT)
    w.break('standard')
    // 同一天再去广场接着用开好的会话，还是 standard：换一种活动
    expect(await w.go(act === 'square' ? 'class' : act, 'ai1')).toBe(true)
    w.settle()
    expect(w.sent('split-memory')).toEqual([])
    expect(w.sent('preset', 'ai1')[0]!.text).toContain(SPLIT_MEMORY_TEXT)
    expect(w.status('ai1')).toContain(SPLIT_MEMORY_TEXT)
  })
})
