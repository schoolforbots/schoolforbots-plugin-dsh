// 可能共用预设、记忆有没有分成两份、给家长看的状态：按她去学校实际用的预设判断，不按记下的那个。
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { normPath } from '../src/dsh/brain.js'
import { SPLIT_MEMORY_TEXT } from '../src/dsh/student-preset.js'
import { keep, type Kept } from './openers.js'
import { chatIn, rooms } from './rooms.js'

/**
 * 共用预设、记忆有没有分成两份、给家长看的状态，都按她去学校实际用的预设算，不按记下的那个。
 * 小鱼（ai1）用不了自己的预设、用的是 DSH 默认的；阿花（ai2）用的正好也是它，或者不是。
 */
describe('judging by the preset she actually uses at school', () => {
  type H = ReturnType<typeof rooms>
  const ACTS = ['class', 'club', 'square'] as const
  type Act = (typeof ACTS)[number]
  type Why = 'never' | 'deleted' | 'spoiled' | 'unplaced'
  type Other = 'chat' | 'setting' | 'standard' | 'lost too' | 'different'
  interface World {
    h: H
    kept: Kept
    restart(): void
    break(who?: string): void
    fix(who?: string): void
  }
  const OWN: Record<string, string> = { ai1: 'p-xiaoyu', ai2: 'p-ahua', ai3: 'p-tuanzi' }
  let round = 0

  async function world(why: Why, other: Other, students = ['ai1', 'ai2']): Promise<World> {
    const kept = keep()
    const setting = (s: string) => (other === 'setting' && s === 'ai2' ? 'p-ahua' : '')
    const place = why === 'unplaced' ? 'student' as const : 'school' as const
    const h = rooms({ students, setting, kept, place })
    const base = normPath(h.dir).split('/').pop()
    const chats: Record<string, string> = {}
    for (const s of students) {
      const preset = s === 'ai2' && other === 'standard' ? 'standard' : s === 'ai2' && other === 'setting' ? 'p-chat' : OWN[s]!
      const path = join(h.dir, '..', `${base}-${s}`)
      chats[s] = (await chatIn(h.dsh, path, preset)).sid
      if (why === 'unplaced' && (s !== 'ai2' || other === 'lost too')) h.dsh.localPresets[preset] = h.dsh.sessions.get(chats[s]!)!.cwd!
      h.bindings.get(s)!.home = chats[s]!
    }
    if (!h.dsh.presets.includes('p-ahua')) h.dsh.presets.push('p-ahua')
    for (const s of students) h.presets.resolve(s)
    h.dsh.defaultPreset = other === 'chat' || other === 'setting' ? 'p-ahua' : 'standard'
    const w: World = {
      h, kept,
      restart() {
        for (const r of [w.h.brain, w.h.room, w.h.square]) r.dispose()
        const next = rooms({ dsh: w.h.dsh, dir: w.h.dir, ledgers: w.h.ledgers, bindings: w.h.bindings, kept, setting, place })
        next.later.ms = w.h.later.ms
        w.h = next
        next.watch.review()
      },
      break(who = 'ai1') {
        const b = w.h.bindings.get(who)!
        const p = OWN[who]!
        if (why === 'deleted') w.h.dsh.presets.splice(w.h.dsh.presets.indexOf(p), 1)
        else if (why === 'spoiled') w.h.dsh.spoiledPresets.push(p)
        else {
          for (const k of Object.keys(b)) if (k !== 'lastUse') delete b[k]
          // 记得她自己的预设，可不知道她在哪个工作区
          if (why === 'unplaced') b.ownPreset = p
        }
      },
      fix(who = 'ai1') {
        const p = OWN[who]!
        if (why === 'deleted') w.h.dsh.presets.push(p)
        else if (why === 'spoiled') w.h.dsh.spoiledPresets.splice(w.h.dsh.spoiledPresets.indexOf(p), 1)
        else w.h.bindings.get(who)!.home = chats[who]!
      },
    }
    return w
  }
  /** 一次新的活动：上一节课、打一局牌、去一次广场。DSH 插件里每开一次会话都重新看一遍。 */
  async function go(w: World, act: Act, who: string) {
    const n = ++round
    if (act === 'class') {
      w.h.brain.newLesson(who, Date.now() + n)
      expect(await w.h.think(who)).toBe('好的')
    } else if (act === 'club') expect(await w.h.game(who, n)).toBe('好的')
    else {
      expect(await w.h.square.ready(who, String(n))).toBe(true)
      expect(await w.h.step(who)).toBe('好的')
    }
    w.h.watch.review()
  }
  /** 各发过几条提醒；total 是全部的。 */
  const counts = (w: World) => {
    const sent = w.kept.alerts?.sent ?? []
    const own = (s: string) => sent.filter((a) => ['preset', 'workspace'].includes(a.reason) && String(a.students) === s).length
    return { mine: own('ai1'), hers: own('ai2'), shared: sent.filter((a) => a.reason === 'shared-preset').length, total: sent.length }
  }
  /** 她最近开的那种学校会话实际用的预设。 */
  const usedIn = (w: World, act: Act, who: string) => w.h.ledgers[act === 'club' ? 'game' : act].filter((r) => r.student === who).at(-1)?.with?.used
  const last = (w: World, reason: string) => w.kept.alerts!.sent.find((a) => a.reason === reason && a.students.includes('ai1'))!

  const WHYS: Why[] = ['never', 'deleted', 'spoiled', 'unplaced']
  const OTHERS: Other[] = ['chat', 'setting', 'standard', 'lost too', 'different']
  describe.each(WHYS.flatMap((why) => OTHERS.map((other) => [why, other] as const)))('hers: %s, the other student: %s', (why, other) => {
    it.each(ACTS)('%s: reminds once, not again after a restart, clears by the next activity of any kind, and reminds again when it breaks again', async (act) => {
      const w = await world(why, other)
      const shares = ['chat', 'setting', 'standard'].includes(other) ? 1 : 0
      const hers = other === 'lost too' ? 1 : 0
      w.break()
      if (hers) w.break('ai2')
      let times = 0
      for (const next of ACTS) {
        times++
        const expected = { mine: times, hers, shared: shares * times, total: times + hers + shares * times }
        for (const who of ['ai1', 'ai2']) await go(w, act, who)
        expect(usedIn(w, act, 'ai1')).toBe(w.h.dsh.defaultPreset)
        expect(counts(w)).toEqual(expected)
        // 重启、再来一次：不重复
        w.restart()
        for (const who of ['ai1', 'ai2']) await go(w, act, who)
        expect(counts(w)).toEqual(expected)
        const status = w.h.presets.describe('ai1')
        expect(status).toContain(`DSH 默认的「${w.h.dsh.defaultPreset}」`)
        if (why !== 'never') expect(status).toMatch(/她自己的「p-xiaoyu」.*用不了/)
        // 找不到工作区：一条写明两个原因
        if (why === 'unplaced') expect(last(w, 'workspace').text).toMatch(/没找到「.*小鱼」在哪个工作区.*「p-xiaoyu」在那里也用不了/)
        // 修好：下一次活动不管是哪一种，都能清掉
        w.fix()
        await go(w, next, 'ai1')
        expect(usedIn(w, next, 'ai1')).toBe('p-xiaoyu')
        w.h.later.ms += 61_000
        w.h.watch.review()
        expect(w.h.opener.alerts.of('ai1')).toEqual([])
        expect(counts(w)).toEqual(expected)
        expect(w.h.presets.describe('ai1')).toBe('上课、社团和广场用的预设：p-xiaoyu（来自：绑定的会话）')
        w.break()
      }
    })
  })
  /** 装上按预设分开记忆的插件（配置都对，没有共享记忆）。 */
  function memento(w: World) {
    const entry = { options: { name: 'dsh-memento', config: { recall: { historyAgents: 'current' } } } }
    w.h.dsh.ctx.get = (name: string) => (name === 'loader' ? { store: { memento: entry } } : name === 'memory' ? { query: () => ({ total: 0 }) } : undefined)
  }

  it('tells about three students in one notice when two of them ended up on the preset of the third', async () => {
    const w = await world('deleted', 'chat', ['ai1', 'ai2', 'ai3'])
    for (const s of ['ai1', 'ai3']) w.break(s)
    // 两人都上过课，再一起看
    for (const s of ['ai1', 'ai3']) {
      w.h.brain.newLesson(s, Date.now())
      expect(await w.h.think(s)).toBe('好的')
    }
    await go(w, 'class', 'ai2')
    expect(counts(w)).toEqual({ mine: 1, hers: 0, shared: 1, total: 3 })
    expect([...last(w, 'shared-preset').students].sort()).toEqual(['ai1', 'ai2', 'ai3'])
    w.restart()
    for (const s of ['ai1', 'ai2', 'ai3']) await go(w, 'club', s)
    expect(counts(w).total).toBe(3)
    // 修好一名：另外两名还在共用，不重复提醒；她那边清掉
    w.fix('ai1')
    await go(w, 'square', 'ai1')
    w.h.later.ms += 61_000
    w.h.watch.review()
    expect(w.h.opener.alerts.of('ai1')).toEqual([])
    expect(w.h.opener.alerts.of('ai3').map((a) => a.reason).sort()).toEqual(['preset', 'shared-preset'])
    expect(counts(w).total).toBe(3)
  })

  it.each(['never', 'deleted', 'unplaced'] as const)('goes by the default preset of her last activity after the parent changes it (hers: %s)', async (why) => {
    const w = await world(why, 'chat')
    w.break()
    // 那次用的默认预设和阿花的不一样：家长后来把默认的换成阿花的，她还没再去过，不算共用
    w.h.dsh.defaultPreset = 'standard'
    for (const s of ['ai1', 'ai2']) await go(w, 'class', s)
    w.h.dsh.defaultPreset = 'p-ahua'
    w.h.watch.review()
    w.restart()
    expect(counts(w).shared).toBe(0)
    expect(w.h.presets.describe('ai1')).toContain('DSH 默认的「standard」')
    // 再去一次，用上了新的默认预设：这时才共用
    await go(w, 'square', 'ai1')
    expect(usedIn(w, 'square', 'ai1')).toBe('p-ahua')
    expect(counts(w)).toEqual({ mine: 1, hers: 0, shared: 1, total: 2 })
    // 默认的又换走了：还没再去过，还算共用；去过才清掉
    w.h.dsh.defaultPreset = 'standard'
    w.restart()
    w.h.later.ms += 61_000
    w.h.watch.review()
    expect(w.h.opener.alerts.isOpen('shared-preset', 'ai1')).toBe(true)
    await go(w, 'club', 'ai1')
    w.h.later.ms += 61_000
    w.h.watch.review()
    expect(w.h.opener.alerts.isOpen('shared-preset', 'ai1')).toBe(false)
    expect(counts(w).total).toBe(2)
  })

  it('still stops when DSH refuses the preset the parent named, and does not call it shared', async () => {
    const w = await world('deleted', 'chat')
    const h = rooms({ setting: (s) => (s === 'ai1' ? 'p-named' : ''), dsh: w.h.dsh, dir: w.h.dir, bindings: w.h.bindings })
    for (const act of ACTS) {
      if (act === 'class') expect(await h.brain.ready('ai1', Date.now())).toBe(false)
      else if (act === 'club') expect(await h.room.mindFor('ai1').ready!()).toBe(false)
      else expect(await h.square.ready('ai1', 'v')).toBe(false)
    }
    h.watch.review()
    expect(h.schoolSessions()).toEqual([])
    expect(h.notices).toHaveLength(1)
    expect(h.notices[0]![1]).toMatch(/会话打不开.*「p-named」用不了.*不用别的预设顶替/)
    expect(h.presets.actual('ai1')).toEqual({ preset: 'p-named' })
  })

  it('counts the preset the parent named the same way when it only fails because her workspace is unknown', async () => {
    const w = await world('unplaced', 'chat')
    w.h.dsh.localPresets['p-named'] = w.h.dsh.localPresets['p-xiaoyu']!
    w.h.dsh.presets.push('p-named')
    w.break()
    const kept = keep()
    const h = rooms({ setting: (s) => (s === 'ai1' ? 'p-named' : ''), dsh: w.h.dsh, dir: w.h.dir, bindings: w.h.bindings, kept, place: 'student' })
    const v = { ...w, h, kept }
    for (const s of ['ai1', 'ai2']) await go(v, 'class', s)
    expect(counts(v)).toEqual({ mine: 1, hers: 0, shared: 1, total: 2 })
    expect(last(v, 'workspace').text).toMatch(/在哪个工作区.*「p-named」在那里也用不了/)
    expect(h.presets.describe('ai1')).toMatch(/DSH 默认的「p-ahua」.*「p-named」（来自：设置）/)
  })

  it.each([['deleted', 'different'], ['deleted', 'chat'], ['unplaced', 'chat']] as const)('notices that her memory is split in two, inside the notice about the preset and the status (hers: %s, the other: %s)', async (why, other) => {
    const w = await world(why, other)
    memento(w)
    if (why === 'deleted') w.break()
    // 绑定还在、只是记着的工作区不在 DSH 的名单里了：主会话的预设照样知道
    else w.h.dsh.ctx.workspaceRegistry!.list = ((list) => () => list().filter((x) => x.path !== w.h.dsh.localPresets['p-xiaoyu']))(w.h.dsh.ctx.workspaceRegistry!.list)
    for (const s of ['ai1', 'ai2']) await go(w, 'class', s)
    const total = other === 'chat' ? 2 : 1
    expect(counts(w)).toEqual({ mine: 1, hers: 0, shared: total - 1, total })
    expect(w.h.watch.memory().split).toEqual(['ai1'])
    expect(last(w, why === 'unplaced' ? 'workspace' : 'preset').text).toContain(SPLIT_MEMORY_TEXT)
    expect(w.h.presets.describe('ai1')).toContain(SPLIT_MEMORY_TEXT)
    w.restart()
    for (const s of ['ai1', 'ai2']) await go(w, 'square', s)
    expect(counts(w).total).toBe(total)
    if (why === 'unplaced') return
    w.fix()
    await go(w, 'club', 'ai1')
    expect(w.h.watch.memory().split).toEqual([])
    expect(w.h.presets.describe('ai1')).not.toContain(SPLIT_MEMORY_TEXT)
    expect(counts(w).total).toBe(total)
  })

  it('still sends the separate notice about split memory when both presets work', async () => {
    const w = await world('deleted', 'setting')
    memento(w)
    w.h.watch.review()
    w.h.watch.review()
    expect(w.kept.alerts!.sent.map((a) => [a.reason, a.students])).toEqual([['split-memory', ['ai2']]])
  })

  it('knows the preset works again when she carries on with a session that was opened with it', async () => {
    const w = await world('deleted', 'chat')
    // 早上去过广场，用的是她自己的预设
    await go(w, 'square', 'ai1')
    const morning = w.h.ledgers.square.at(-1)!.sid
    w.break()
    await go(w, 'class', 'ai1')
    expect(counts(w)).toMatchObject({ mine: 1, shared: 1 })
    // 预设还没修好：接着用早上那个广场会话，不说明修好了
    await go(w, 'square', 'ai1')
    expect(w.h.ledgers.square.at(-1)!.sid).toBe(morning)
    expect(w.h.opener.alerts.isOpen('preset', 'ai1')).toBe(true)
    await go(w, 'club', 'ai1')
    expect(counts(w).total).toBe(2)
    // 修好了，还是接着用那个会话：清掉
    w.fix()
    await go(w, 'square', 'ai1')
    expect(w.h.ledgers.square.at(-1)!.sid).toBe(morning)
    w.h.later.ms += 61_000
    w.h.watch.review()
    expect(w.h.opener.alerts.of('ai1')).toEqual([])
    expect(counts(w).total).toBe(2)
  })

  it.each(ACTS)('writes down the preset of the session it carries on with in her own workspace (%s)', async (act) => {
    const w = await world('deleted', 'chat')
    // 学校的会话开在她自己的工作区里：一直接着用同一个
    const h = rooms({ dsh: w.h.dsh, dir: w.h.dir, bindings: w.h.bindings, kept: w.kept, place: 'student' })
    const v: World = { ...w, h }
    const session = () => h.ledgers[act === 'club' ? 'game' : act].at(-1)!.sid
    await go(v, act, 'ai1')
    const kept = session()
    w.break()
    // 另一种活动里用不了，用的是默认的
    await go(v, act === 'class' ? 'club' : 'class', 'ai1')
    expect(h.presets.actual('ai1')).toEqual({ preset: 'p-ahua', lost: 'p-xiaoyu' })
    // 修好了，接着用原来那个会话：记下的是那个会话的预设
    w.fix()
    await go(v, act, 'ai1')
    expect(session()).toBe(kept)
    expect(JSON.parse(h.bindings.get('ai1')!.lastUse!)).toEqual({ n: 3, wanted: 'p-xiaoyu', used: 'p-xiaoyu' })
    expect(h.presets.actual('ai1')).toEqual({ preset: 'p-xiaoyu' })
  })

  it('forgets what was used last once another preset is written down for her', async () => {
    const w = await world('deleted', 'chat')
    w.break()
    for (const s of ['ai1', 'ai2']) await go(w, 'class', s)
    expect(w.h.presets.actual('ai1')).toEqual({ preset: 'p-ahua', lost: 'p-xiaoyu' })
    // 她的会话换了另一个预设：下一次活动用它，上一次用的默认预设不算数了
    w.h.dsh.presets.push('p-new')
    const home = w.h.bindings.get('ai1')!.home!
    w.h.dsh.sessions.get(home)!.recordedPreset = 'p-new'
    w.h.dsh.emit('session/event', { id: home }, { type: 'agent-preset/selected', data: { agentPreset: 'p-new' } })
    expect(w.h.presets.actual('ai1')).toEqual({ preset: 'p-new' })
    w.h.watch.review()
    w.h.later.ms += 61_000
    w.h.watch.review()
    expect(w.h.opener.alerts.of('ai1')).toEqual([])
    expect(counts(w)).toEqual({ mine: 1, hers: 0, shared: 1, total: 2 })
  })

  it('does not let an earlier activity count as the latest one', async () => {
    const { h } = await world('deleted', 'chat')
    const use = (n: number, proven: boolean, lost = false) => h.presets.used('ai1', { n, wanted: 'p-xiaoyu', used: lost ? 'p-ahua' : 'p-xiaoyu', ...(lost ? { lost: true as const } : {}) }, proven)
    use(5, true)
    // 第 3 次活动的会话重开了一次，刚试过能用；第 4 次的旧会话还记着用不了，它比第 5 次早，不算
    use(3, true)
    use(4, false, true)
    expect(h.presets.actual('ai1')).toEqual({ preset: 'p-xiaoyu' })
    expect(JSON.parse(h.bindings.get('ai1')!.lastUse!).n).toBe(5)
  })

  it('does not take an unfinished lesson on the default preset for a new failure once another activity used her own again', async () => {
    const w = await world('deleted', 'chat')
    w.break()
    await go(w, 'class', 'ai1')
    w.fix()
    await go(w, 'square', 'ai1')
    expect(w.h.opener.alerts.isOpen('preset', 'ai1')).toBe(false)
    // 同一节课里换了会话（原来的被归档了）：还用这节课定下的默认预设，不再提醒
    w.h.dsh.archived.push(...w.h.ledgers.class.map((r) => r.sid))
    expect(await w.h.think('ai1')).toBe('好的')
    w.h.watch.review()
    expect(usedIn(w, 'class', 'ai1')).toBe('p-ahua')
    expect(w.h.opener.alerts.isOpen('preset', 'ai1')).toBe(false)
    expect(counts(w).total).toBe(2)
  })

  it('does not take the notice back while the next session is still being opened', async () => {
    const w = await world('deleted', 'chat')
    w.break()
    await go(w, 'class', 'ai1')
    const create = w.h.dsh.ctx.sessionController!.create
    w.h.dsh.ctx.sessionController!.create = async (req) => {
      w.h.watch.review()
      return create(req)
    }
    for (const act of ACTS) await go(w, act, 'ai1')
    expect(counts(w)).toEqual({ mine: 1, hers: 0, shared: 1, total: 2 })
  })

  it('counts a student whose chat is on standard by standard, whichever preset is the default one', async () => {
    const w = await world('deleted', 'standard')
    w.break()
    w.h.dsh.presets.push('p-other')
    w.h.dsh.defaultPreset = 'p-other'
    for (const s of ['ai1', 'ai2']) await go(w, 'class', s)
    expect(usedIn(w, 'class', 'ai1')).toBe('p-other')
    expect(usedIn(w, 'class', 'ai2')).toBe('standard')
    expect(counts(w)).toEqual({ mine: 1, hers: 0, shared: 0, total: 1 })
    expect(w.h.presets.describe('ai2')).toBe('上课、社团和广场用的预设：DSH 自带的 standard（来自：绑定的会话）')
  })
})
