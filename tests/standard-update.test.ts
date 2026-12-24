// 从 0.13.0 升级：旧的会话记录没写用了哪个预设。正上到一半的接着用完、照实写，下一次活动换成对的。
import { describe, expect, it } from 'vitest'
import { SPLIT_MEMORY_TEXT } from '../src/dsh/student-preset.js'
import { ACTS, countsOf, DEFAULTS, expectCell, later, onStandard, world, type Act, type Cell, type Default, type Setup, type Source, type World } from './standard-world.js'

const places = ['school', 'student'] as const
type Place = (typeof places)[number]

/** 旧版开的会话：没找到她自己的预设、她用 standard 时没指定预设（用了默认的），记录里也没写用了哪个。 */
async function before(o: Setup, change?: (w: World) => Promise<void> | void) {
  const w = await world({ ...o, unseen: true })
  const controller = w.dsh.ctx.sessionController!
  const real = controller.create
  controller.create = (r) => {
    const { agentPreset, ...rest } = r
    return real.call(controller, agentPreset === 'standard' ? rest : r)
  }
  return {
    w,
    async update() {
      await change?.(w)
      controller.create = real
      for (const l of Object.values(w.h.ledgers)) for (const r of l as { with?: unknown }[]) delete r.with
      for (const b of w.h.bindings.values()) delete b.lastUse
      w.kept.plans = {}
      w.kept.alerts = null
      w.restart(true)
    },
  }
}
const two = (from: Source = 'chat on standard'): Setup['who'] => ({ ai1: from, ai2: 'own chat' })
const sidOf = (w: World, act: Act) => w.record(act, 'ai1')!.sid

/** 正上到一半：升级前走一步，返回再走一步的办法和收尾的办法。 */
function midway(w: World, act: 'class' | 'club') {
  const at = later()
  return {
    step: async () => {
      const said = act === 'class' ? (w.h.brain.newLesson('ai1', at), await w.h.think('ai1')) : await w.turn('ai1', 7)
      w.h.watch.review()
      return said
    },
    end: async () => {
      if (act === 'club') await w.after('ai1', 7)
      w.h.presence!.over('ai1', act)
    },
  }
}
/** 正上到一半的几种：上课两种位置都接着用原来的会话；打牌只有开在学生工作区的接着用。 */
const MID: ['class' | 'club', Place][] = [['class', 'school'], ['class', 'student'], ['club', 'student']]

describe('after an update, a student who uses standard', () => {
  const defs = ['hers', 'nobody'] as const
  it.each(places.flatMap((place) => defs.flatMap((def) => ACTS.map((act) => [place, def, act] as const))))('6.1–6.3, 6.4c, 6.5 uses it from the next activity on, sessions in the %s workspace, default: %s, %s', async (place, def, act) => {
    const { w, update } = await before({ who: two(), def, place })
    for (const a of ACTS) expect(await w.go(a, 'ai1')).toBe(true)
    expect(w.used(act, 'ai1')).toBe(DEFAULTS[def])
    const old = sidOf(w, act)
    await update()
    // 还没去过：写她下一次要用的
    expect(w.status('ai1')).toBe('DSH 自带的 standard（来自：绑定的会话）')
    for (const s of ['ai1', 'ai2']) expect(await w.go(act, s)).toBe(true)
    expect(sidOf(w, act)).not.toBe(old)
    expectCell(w, act, onStandard)
    for (const a of ACTS) for (const s of ['ai1', 'ai2']) expect(await w.go(a, s)).toBe(true)
    for (const a of ACTS) expectCell(w, a, onStandard)
    w.settle()
    expect(w.counts()).toEqual(countsOf(onStandard))
  })

  it.each(MID.flatMap(([act, place]) => defs.map((def) => [act, place, def] as const)))('6.4a, 6.5 finishes in the session it began in, and says so: %s, sessions in the %s workspace, default: %s', async (act, place, def) => {
    const { w, update } = await before({ who: two(), def, place, memento: true })
    const { step, end } = midway(w, act)
    expect(await step()).toBe('好的')
    const sid = sidOf(w, act)
    await update()
    const shared = def === 'hers' ? 1 : 0
    // 这次活动里又重启一次：还是这个会话
    for (let i = 0; i < 2; i++) {
      for (let n = 0; n < 2; n++) expect(await step()).toBe('好的')
      expect(sidOf(w, act)).toBe(sid)
      expectCell(w, act, { used: DEFAULTS[def], real: '查不出' })
      expect(w.status('ai1')).toBe(`「${DEFAULTS[def]}」。这次活动接着用插件更新以前开的会话，那个会话用的是它；下一次活动换成DSH 自带的 standard（来自：绑定的会话）；${SPLIT_MEMORY_TEXT}`)
      expect(w.sent('shared-preset')).toHaveLength(shared)
      w.settle()
      w.restart(true)
    }
    await end()
    for (const next of ACTS) {
      expect(await w.go(next, 'ai1')).toBe(true)
      expectCell(w, next, onStandard)
    }
    w.settle()
    expect(w.open('ai1')).toEqual(['persona'])
    expect(w.sent('split-memory')).toEqual([])
    expect(w.counts()).toEqual({ mine: 0, hers: 0, shared, persona: 1, blocked: 0 })
  })

  it.each(defs)('6.4b, 6.5 goes on with the game in a new session on standard when it was in the school workspace, default: %s', async (def) => {
    const { w, update } = await before({ who: two(), def })
    const { step, end } = midway(w, 'club')
    expect(await step()).toBe('好的')
    const sid = sidOf(w, 'club')
    await update()
    expect(await step()).toBe('好的')
    expect(sidOf(w, 'club')).not.toBe(sid)
    expectCell(w, 'club', onStandard)
    await end()
    w.settle()
    expect(w.counts()).toEqual(countsOf(onStandard))
  })

  it('opens the next session of the same lesson on standard when the old one is gone', async () => {
    const { w, update } = await before({ who: two(), def: 'hers' })
    const { step } = midway(w, 'class')
    expect(await step()).toBe('好的')
    await update()
    expect(await step()).toBe('好的')
    expect(w.status('ai1')).toContain('p-ahua')
    w.dsh.archived.push(sidOf(w, 'class'))
    expect(await step()).toBe('好的')
    expectCell(w, 'class', onStandard)
    expect(w.status('ai1')).toBe('DSH 自带的 standard（来自：绑定的会话）')
  })

  it('does not go back to the old session\'s preset when that lesson is picked up again after a newer activity', async () => {
    const { w, update } = await before({ who: two(), def: 'hers' })
    const { step } = midway(w, 'class')
    expect(await step()).toBe('好的')
    await update()
    expect(await step()).toBe('好的')
    expect(await w.go('square', 'ai1')).toBe(true)
    w.settle()
    w.restart(true)
    expect(await step()).toBe('好的')
    w.settle()
    expect(w.status('ai1')).toBe('DSH 自带的 standard（来自：绑定的会话）')
    expect(w.sent('shared-preset')).toHaveLength(1)
  })
})

describe('after an update, a session that already uses the right preset', () => {
  it.each((['own chat', 'chat on standard'] as const).flatMap((from) => places.map((place) => [from, place] as const)))('6.6 is carried on with: %s, sessions in the %s workspace', async (from, place) => {
    const { w, update } = await before({ who: two(from), def: 'standard', place })
    for (const act of ACTS) expect(await w.go(act, 'ai1')).toBe(true)
    const acts = place === 'student' ? ACTS : (['square'] as const)
    const sids = acts.map((act) => sidOf(w, act))
    await update()
    for (const act of ACTS) expect(await w.go(act, 'ai1')).toBe(true)
    expect(acts.map((act) => sidOf(w, act))).toEqual(sids)
    expect(w.counts()).toEqual(countsOf(from === 'own chat' ? { used: 'p-xiaoyu' } : onStandard))
  })
})

describe('after an update, a student with a preset of her own whose session uses another one', () => {
  /** 旧会话用着 old，她现在自己的是 p-xiaoyu。 */
  const start = (students: 1 | 2, old: string, place: Place, from: 'set' | 'own chat' | 'no chat, own known' = 'own chat') =>
    before({ who: students === 1 ? { ai1: 'set to standard' } : { ai1: 'set to standard', ai2: 'own chat' }, def: old === 'p-ahua' ? 'hers' : 'nobody', place }, async (w) => {
      delete w.setting.ai1
      await w.give('ai1', from)
    })
  const mine = (from: string): Cell => ({ used: from === 'set' ? 'p-set' : 'p-xiaoyu' })
  const cases = ([1, 2] as const).flatMap((students) => (students === 1 ? ['p-third'] : ['p-ahua', 'p-third']).map((old) => [students, old] as const))

  it.each(cases.flatMap(([n, old]) => (['set', 'own chat', 'no chat, own known'] as const).flatMap((from) => ([['student', 'class'], ['student', 'club'], ['student', 'square'], ['school', 'square']] as const).map(([place, act]) => [n, old, from, place, act] as const))))('6.7, 6.9 uses hers from the next activity on: %d students, the old one: %s, hers: %s, sessions in the %s workspace, %s', async (n, old, from, place, act) => {
    const { w, update } = await start(n, old, place, from)
    // 旧会话开在她的工作区里要知道她在哪
    if (place === 'student') await w.chat('ai1', 'p-xiaoyu')
    expect(await w.go(act, 'ai1')).toBe(true)
    expect(w.used(act, 'ai1')).toBe(old)
    const sid = sidOf(w, act)
    await update()
    expect(await w.go(act, 'ai1')).toBe(true)
    expect(sidOf(w, act)).not.toBe(sid)
    expectCell(w, act, mine(from))
    w.settle()
    expect(w.open('ai1').filter((r) => r !== 'workspace')).toEqual([])
    expect(w.counts()).toMatchObject({ shared: 0, persona: 0, blocked: 0 })
  })

  it.each(cases.flatMap(([n, old]) => MID.map(([act, place]) => [n, old, act, place] as const)))('6.7, 6.9 finishes in the session it began in, and says so: %d students, the old one: %s, %s, sessions in the %s workspace', async (n, old, act, place) => {
    const { w, update } = await start(n, old, place)
    await w.chat('ai1', 'p-xiaoyu')
    const { step, end } = midway(w, act)
    expect(await step()).toBe('好的')
    const sid = sidOf(w, act)
    await update()
    expect(await step()).toBe('好的')
    expect(sidOf(w, act)).toBe(sid)
    expectCell(w, act, { used: old, real: old === 'p-ahua' ? '查不出' : '没有核对到' })
    expect(w.status('ai1')).toMatch(new RegExp(`^「${old}」。.*下一次活动换成p-xiaoyu`))
    const shared = old === 'p-ahua' ? 1 : 0
    expect(w.sent('shared-preset')).toHaveLength(shared)
    await end()
    expect(await w.go(act, 'ai1')).toBe(true)
    expectCell(w, act, mine('own chat'))
    w.settle()
    expect(w.open('ai1')).toEqual([])
    expect(w.sent('shared-preset')).toHaveLength(shared)
  })
})

describe('after an update, a session that does not tell which preset it uses', () => {
  const forget = (w: World) => {
    const real = w.dsh.sessions
    for (const l of Object.values(w.h.ledgers)) for (const r of l as { sid: string }[]) real.get(r.sid)!.recordedPreset = null
  }
  const who = [['two students, standard', two()], ['two students, her own', two('own chat')], ['two students, never named', two('never named')], ['one student, her own', { ai1: 'own chat' }]] as [string, Setup['who']][]
  it.each(who.flatMap(([name, w]) => ([['student', 'class'], ['student', 'club'], ['student', 'square'], ['school', 'square']] as const).map(([place, act]) => [name, place, act, w] as const)))('6.8 is replaced at the next activity: %s, sessions in the %s workspace, %s', async (_name, place, act, students) => {
    const { w, update } = await before({ who: students, def: 'nobody', place }, forget)
    expect(await w.go(act, 'ai1')).toBe(true)
    const sid = sidOf(w, act)
    await update()
    expect(await w.go(act, 'ai1')).toBe(true)
    expect(sidOf(w, act)).not.toBe(sid)
    expect(w.used(act, 'ai1')).toBe({ 'chat on standard': 'standard', 'own chat': 'p-xiaoyu', 'never named': 'p-third' }[students.ai1 as string])
  })

  it.each([who[0]!, who[1]!, who[3]!].flatMap(([name, w]) => MID.map(([act, place]) => [name, act, place, w] as const)))('6.8 finishes what was going on, and says it does not know: %s, %s, sessions in the %s workspace', async (_name, act, place, students) => {
    const { w, update } = await before({ who: students, def: 'nobody', place }, forget)
    const { step, end } = midway(w, act)
    expect(await step()).toBe('好的')
    const sid = sidOf(w, act)
    await update()
    // 以前提醒过没核对到记忆：不知道用的是谁的预设，核对到了也不算恢复
    w.h.opener.alerts.raise('memory', 'ai1', '没有核对到她本人的记忆')
    expect(await step()).toBe('好的')
    expect(sidOf(w, act)).toBe(sid)
    expect(w.row(act, 'ai1')).toMatchObject({ preset: null, real: '查不出' })
    expect(w.row(act, 'ai1').why).toContain('读不出它用的是哪个预设')
    expect(w.status('ai1')).toMatch(/^不知道是哪个。.*读不出.*下一次活动换成/)
    await end()
    expect(w.open('ai1')).toContain('memory')
    expect(await w.go(act, 'ai1')).toBe(true)
    expect(sidOf(w, act)).not.toBe(sid)
    expect(w.sent('persona', 'ai1')).toHaveLength(1)
    expect(w.open('ai1')).toEqual(students.ai1 === 'own chat' ? [] : ['persona'])
  })
})

describe('after an update, a student whose own preset was not found', () => {
  it.each((['chat on standard', 'never named'] as const).flatMap((from) => ([['student', 'class'], ['student', 'club'], ['student', 'square'], ['school', 'square']] as const).flatMap(([place, act]) => (['same', 'changed', 'unknown'] as const).map((how) => [from, place, act, how] as const))))('6.9b carries on as before when she is the only one: %s, sessions in the %s workspace, %s, the default one: %s', async (from, place, act, how) => {
    const { w, update } = await before({ who: { ai1: from }, def: 'nobody', place }, (x) => {
      if (how === 'changed') x.dsh.defaultPreset = 'p-ahua'
      if (how === 'unknown') x.dsh.sessions.get(sidOf(x, act))!.recordedPreset = null
    })
    expect(await w.go(act, 'ai1')).toBe(true)
    const sid = sidOf(w, act)
    await update()
    expect(await w.go(act, 'ai1')).toBe(true)
    // 不知道她在哪个工作区的，上课、打牌本来就每次开新的
    const kept = act === 'square' || from === 'chat on standard'
    expect(sidOf(w, act) === sid).toBe(kept)
    expect(w.status('ai1')).toMatch(/^没找到她自己的，用的是 DSH 默认的/)
    expect(w.trouble('ai1')).toBe(1)
  })

  const defs: [Default, Default, number][] = [['nobody', 'hers', 1], ['hers', 'nobody', 0], ['nobody', 'nobody', 0]]
  it.each(defs.flatMap(([old, now, shared]) => places.map((place) => [old, now, place, shared] as const)))('6.10 uses the default one of now from the next activity on when there are more: it was %s, is %s, sessions in the %s workspace', async (old, now, place, shared) => {
    const { w, update } = await before({ who: two('chat on a plugin preset'), def: old, place }, (x) => void (x.dsh.defaultPreset = DEFAULTS[now]))
    const acts = place === 'student' ? ACTS : (['square'] as const)
    for (const act of acts) expect(await w.go(act, 'ai1')).toBe(true)
    const sids = acts.map((act) => sidOf(w, act))
    await update()
    for (const [i, act] of acts.entries()) {
      for (const s of ['ai1', 'ai2']) expect(await w.go(act, s)).toBe(true)
      expect(sidOf(w, act) === sids[i]).toBe(old === now)
      expectCell(w, act, { used: DEFAULTS[now], real: '查不出' })
    }
    w.settle()
    expect(w.counts()).toEqual({ mine: 1, hers: 0, shared, persona: 0, blocked: 0 })
  })

  it.each(MID)('6.10 finishes on the old default one: %s, sessions in the %s workspace', async (act, place) => {
    const { w, update } = await before({ who: two('chat on a plugin preset'), def: 'hers', place }, (x) => void (x.dsh.defaultPreset = 'p-third'))
    const { step, end } = midway(w, act)
    expect(await step()).toBe('好的')
    const sid = sidOf(w, act)
    await update()
    for (let i = 0; i < 2; i++) {
      expect(await step()).toBe('好的')
      expect(sidOf(w, act)).toBe(sid)
      expectCell(w, act, { used: 'p-ahua', real: '查不出' })
      expect(w.status('ai1')).toContain('DSH 默认的「p-ahua」')
      w.restart(true)
    }
    await end()
    expect(await w.go(act, 'ai1')).toBe(true)
    expectCell(w, act, { used: 'p-third', real: '查不出' })
    w.settle()
    expect(w.open('ai1')).toEqual(['preset'])
    expect(w.counts()).toEqual({ mine: 1, hers: 0, shared: 1, persona: 0, blocked: 0 })
  })
})
