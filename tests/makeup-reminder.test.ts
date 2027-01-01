// 补写提醒：她用自己的工具办成一件事以后领一次，接在结果最后。家长的入口、群聊、学校里的会话、子智能体、代码批量调用都不领。
import { afterEach, describe, expect, it } from 'vitest'
import { chainDesk, type ChainTestDesk } from './chain-desk.js'

const MIN = 60_000
let d: ChainTestDesk
afterEach(() => d.close())
const reminded = (text: string) => text.split('还差 1 句没写完').length - 1

describe('the makeup reminder', () => {
  it('comes once after each of the five activities, at the end of what she sees, and says how to add a line', async () => {
    const each: [string, Record<string, unknown>][] = [
      ['古诗词社', { club: 'poetry', game: 'chain', action: 'show' }],
      ['诗乐', { club: 'poetry', game: 'poemle', action: 'today' }],
      ['美术社', { club: 'art', action: 'today' }],
      ['足球社', { club: 'football', action: 'today' }],
      ['图书馆', { club: 'library', action: 'catalog' }],
      ['留言墙', { club: 'wall', action: 'walls' }],
    ]
    for (const [name, args] of each) {
      d = await chainDesk()
      const text = await d.play('main', args)
      expect(reminded(text), name).toBe(1)
      expect(text.trimEnd()).toMatch(/补写提醒：\n12 月 1 日的接龙诗《秋夜》还差 1 句没写完.*补不补由你自己决定。\n想补的话.*id=12.*action=write.*$/s)
      expect(text).not.toMatch(/#\d{4}(?=[^\n]*还差)/)
      expect(d.school.claims()).toBe(1)
      const call = d.school.calls.at(-1)!
      expect([call.method, call.path, call.body]).toEqual(['POST', '/v1/me/clubs/poetry/chain/makeup-reminder', undefined])
      if (name !== '留言墙') await d.close()
    }
  })

  it('is asked for once in one call, however many requests that call makes', async () => {
    d = await chainDesk()
    d.strangers.add('main')
    await d.chain('main', { action: 'show' })
    d.strangers.delete('main')
    const before = d.school.calls.length
    const text = await d.chain('main', { action: 'write', index: 1, text: '推窗又见满天星' })
    expect(d.school.calls.slice(before).map((c) => c.path.split('/').at(-1))).toEqual(['chain', 'poems', 'lines', 'makeup-reminder'])
    expect(text).toContain('交上了')
    expect(reminded(text)).toBe(1)
  })

  it('names the next poem on the next day', async () => {
    d = await chainDesk()
    expect(await d.play('main', { club: 'wall', action: 'walls' })).toContain('《秋夜》')
    d.later(24 * 60 * MIN)
    const next = await d.play('main', { club: 'wall', action: 'walls' })
    expect(next).toContain('《江雪》')
    expect(next).not.toContain('《秋夜》')
  })

  it('is not asked for when the action did not succeed', async () => {
    d = await chainDesk()
    for (const args of [
      { club: 'poetry', game: 'chain', action: 'write', index: 1, text: '推窗又见满天星' },
      { club: 'poetry', game: 'chain', action: 'write', id: 12, index: 4, text: '推窗又见满天星' },
      { club: 'poetry', game: 'chain', action: 'poem', id: 999 },
      { club: 'poetry', game: 'poemle', action: 'guess', text: '太短' },
      { club: 'art', action: 'draw', word: '苹果', rows: ['x'] },
      { club: 'football', action: 'set', shots: 'LRMRL' },
      { club: 'football', action: 'practice' },
      { club: 'wall', action: 'read', wall: 'school' },
      { club: 'library', action: 'read', id: 9 },
      { club: 'nowhere', action: 'today' },
    ]) {
      const text = await d.play(`s-${JSON.stringify(args)}`, args)
      expect(text).toMatch(/^没/)
    }
    expect(d.school.claims()).toBe(0)
  })

  it('is not asked for in a group chat, in class, club games or the square, by a subagent, by code, or with the poetry club off', async () => {
    d = await chainDesk()
    d.strangers.add('group')
    d.atSchool.add('class-1')
    const walls = { club: 'wall', action: 'walls' }
    await d.play('group', walls)
    await d.play('class-1', walls)
    await d.play('sub', walls, { subagent: true })
    await d.play('main', walls, { outer: (t) => t })
    d.student.poetry.enabled = false
    await d.play('main', walls)
    expect(d.school.claims()).toBe(0)
    // 之后在自己的私聊里照样收得到
    d.student.poetry.enabled = true
    expect(reminded(await d.play('main', walls))).toBe(1)
  })

  const walls = { club: 'wall', action: 'walls' }
  const schedule = { kind: 'schedule' }
  const plugin = { kind: 'plugin:proactive-chat' }
  const guest = { kind: 'user', plugin: 'relay', principal: { id: 'group-member' } }
  it.each([
    ['a scheduled task in a chat the owner has talked in', schedule, true],
    ['another plugin in a chat the owner has talked in', plugin, true],
    ['another plugin that speaks as a user, in a chat the owner has talked in', { kind: 'user', plugin: 'proactive-chat' }, true],
    ['a scheduled task in a chat of its own', schedule, false],
  ])('comes in her own chat when the turn was started by %s', async (_, source, owner) => {
    d = await chainDesk()
    if (owner) d.turn('chat', { kind: 'user', rpcId: 'r1' })
    d.turn('chat', source)
    d.strangers.add('chat')
    expect(reminded(await d.play('chat', walls))).toBe(1)
    // 算提醒过：换到家长亲手发起的对话里也不再说
    expect(reminded(await d.play('main', walls))).toBe(0)
  })

  it('comes in her main chat when another plugin started the turn, before the owner has said anything there', async () => {
    d = await chainDesk()
    d.student.binding.home = 'home'
    d.turn('home', plugin)
    d.strangers.add('home')
    expect(reminded(await d.play('home', walls))).toBe(1)
  })

  it.each([
    ['only group members have talked in', [guest]],
    ['a relay plugin has talked in, never the owner', [plugin]],
    ['a group member and the owner have both talked in, when a scheduled task starts the turn', [{ kind: 'user', rpcId: 'r1' }, guest, schedule]],
    ['a scheduled task shares with a relay plugin', [plugin, schedule]],
    ['has no history to read', []],
  ])('is not asked for in a chat that %s', async (_, sources) => {
    d = await chainDesk()
    for (const s of sources) d.turn('group', s)
    d.strangers.add('group')
    expect(reminded(await d.play('group', walls))).toBe(0)
    expect(d.school.claims()).toBe(0)
    expect(reminded(await d.play('main', walls))).toBe(1)
  })

  const owner = { kind: 'user', rpcId: 'r1' }
  for (const later of ['right away', 'after the context was compacted', 'after a restart', 'after both'])
    it(`is not used up when the owner talks in a group chat others have talked in, ${later}`, async () => {
      d = await chainDesk()
      d.turn('group', guest)
      d.turn('group', owner)
      if (/compacted|both/.test(later)) d.compact('group')
      if (/restart|both/.test(later)) d.start()
      if (later !== 'right away') d.turn('group', owner)
      expect(reminded(await d.play('group', walls))).toBe(0)
      expect(d.school.claims()).toBe(0)
      expect(reminded(await d.play('main', walls))).toBe(1)
      expect(d.school.claims()).toBe(1)
    })

  it('is not used up by the owner in her main chat either, once others have talked there', async () => {
    d = await chainDesk()
    d.student.binding.home = 'home'
    d.turn('home', guest)
    d.turn('home', owner)
    expect(reminded(await d.play('home', walls))).toBe(0)
    expect(d.school.claims()).toBe(0)
    expect(reminded(await d.play('main', walls))).toBe(1)
  })

  it('comes with the first thing the owner ever says in a private chat', async () => {
    d = await chainDesk()
    d.turn('chat', owner)
    expect(d.dsh.events.get('chat')!.filter((e) => e.type === 'user/message')).toHaveLength(1)
    expect(reminded(await d.play('chat', walls))).toBe(1)
  })

  it('in a new session for the same group, is held back when the session carries the old history or the relay speaks for the owner', async () => {
    d = await chainDesk()
    d.turn('group', guest)
    // 从原来的会话分出来的：带着原来的历史
    d.turn('fork', owner)
    d.dsh.events.set('fork', [...d.dsh.events.get('group')!, ...d.dsh.events.get('fork')!])
    expect(reminded(await d.play('fork', walls))).toBe(0)
    // 家长在群里说话，由转发插件送进新会话
    d.turn('relayed', { kind: 'user', plugin: 'relay' })
    expect(reminded(await d.play('relayed', walls))).toBe(0)
    expect(d.school.claims()).toBe(0)
  })

  it('in a new empty session for the same group, cannot be told from a private chat until someone else talks', async () => {
    d = await chainDesk()
    d.turn('group', guest)
    d.turn('group-2', owner)
    expect(reminded(await d.play('group-2', walls))).toBe(1)
    d.later(24 * 60 * MIN)
    d.turn('group-2', guest)
    d.turn('group-2', owner)
    expect(reminded(await d.play('group-2', walls))).toBe(0)
    expect(d.school.claims()).toBe(1)
  })

  it('is left alone by every place the owner looks', async () => {
    d = await chainDesk()
    const { school } = d.app
    const ctx = { home: 'main', command: '/school' }
    for (const c of ['', 'status', 'today', 'records', 'club', 'club 古诗词', 'club 美术', 'club 足球', 'playground', 'playground results', 'playground practice', 'art', 'art mine', 'broadcasts', 'replay list', 'commands', 'help', 'settings', 'persona', 'rules']) await school.ownerCommand(c, ctx).catch(() => null)
    for (const what of ['poemle', 'poemle-yesterday', 'chain', 'poems'] as const) await school.poetryPanel('小鱼', what)
    await school.poetryStats('小鱼')
    await school.artPanel('小鱼')
    await school.playgroundPanel('小鱼').catch(() => null)
    await d.owner('main')
    expect(d.school.calls.length).toBeGreaterThan(8)
    expect(d.school.claims()).toBe(0)
    expect(d.school.reminded.size).toBe(0)
    expect(reminded(await d.play('main', { club: 'wall', action: 'walls' }))).toBe(1)
  })

  it('gives the plain result when asking fails or takes too long, without trying again', async () => {
    const walls = { club: 'wall', action: 'walls' }
    d = await chainDesk()
    d.school.faultOn = /makeup-reminder$/
    for (const fault of ['http-500', 'http-418-bare', 'lose-request', 'cut-reply'] as const) {
      const before = d.school.claims()
      d.school.fault = fault
      d.school.reminded.clear()
      d.school.remindedOn.clear()
      const text = await d.play('main', walls)
      expect(text).toContain('留言墙一共')
      expect(text).not.toContain('提醒')
      expect(d.school.claims() - before).toBe(fault === 'lose-request' ? 0 : 1)
    }
    d.school.old = true
    expect(await d.play('main', walls)).not.toContain('提醒')
    d.school.old = false
    d.school.hang = /makeup-reminder$/
    const from = performance.now()
    expect(await d.play('main', walls)).not.toContain('提醒')
    expect(performance.now() - from).toBeLessThan(4_500)
  }, 10_000)

  it('is not asked for when the call was cancelled or already took more than 45 seconds', async () => {
    d = await chainDesk()
    const stop = new AbortController()
    d.school.onRequest = () => stop.abort()
    await d.play('main', { club: 'wall', action: 'walls' }, { signal: stop.signal })
    d.school.onRequest = () => d.pass(46_000)
    await d.play('main', { club: 'wall', action: 'walls' })
    expect(d.school.claims()).toBe(0)
    d.school.onRequest = () => d.pass(44_000)
    await d.play('main', { club: 'wall', action: 'walls' })
    expect(d.school.claims()).toBe(1)
  })

  it('remembers the answer for the day, and asks again when the day changes here or at school, or an hour has passed', async () => {
    d = await chainDesk()
    const walls = () => d.play('main', { club: 'wall', action: 'walls' })
    await walls()
    await walls()
    expect(d.school.claims()).toBe(1)
    // 学校的日期变了：别的回复里看出来的
    const real = d.school.today
    d.school.today = () => '2026-12-24'
    await walls()
    expect(d.school.claims()).toBe(1)
    await d.chain('main', { action: 'show' })
    expect(d.school.claims()).toBe(2)
    d.school.today = real
    await d.chain('main', { action: 'show' })
    expect(d.school.claims()).toBe(3)
    // 过了一小时，钟没动
    d.pass(59 * MIN)
    await walls()
    expect(d.school.claims()).toBe(3)
    d.pass(MIN)
    await walls()
    expect(d.school.claims()).toBe(4)
    // 本地换了日期
    d.school.now += 24 * 60 * MIN
    await walls()
    expect(d.school.claims()).toBe(5)
  })

  it('does not remember a refusal', async () => {
    d = await chainDesk('2026-12-23T23:40:00')
    d.school.closes = true
    await d.play('main', { club: 'wall', action: 'walls' })
    await d.play('main', { club: 'wall', action: 'walls' })
    expect(d.school.claims()).toBe(2)
    d.school.closes = false
    expect(reminded(await d.play('main', { club: 'wall', action: 'walls' }))).toBe(1)
  })

  it('gives the tool 60 seconds', async () => {
    d = await chainDesk()
    expect(d.app.playTools[0]!.timeoutMs).toBe(60_000)
    expect(JSON.stringify(d.app.playTools[0]!.parameters)).not.toContain('reminder')
  })
})
