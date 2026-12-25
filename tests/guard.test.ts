// 报名、同意校规这些工具只在机器人的主人亲手发起的轮次里能用；会产生后果的几步还要机器人的主人在 DSH 界面上批准。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp, DEFAULT_CONFIG, OWNER_ONLY, type ToolGuard } from '../src/dsh/app.js'
import { createBrain } from '../src/dsh/brain.js'
import { registerWhen, type ToolDef, type ToolsService, type ToolSource } from '../src/dsh/host.js'
import { apply } from '../src/dsh/index.js'
import { createOwnerTurns, fromPerson } from '../src/dsh/owner-turn.js'
import { createSecrets, createStore, forgetStores } from '../src/dsh/store.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'
import { startMockSchool, type MockSchool } from './mock-school.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }
const owner = { kind: 'user', rpcId: 'r1' }
const bridged = { kind: 'user', plugin: 'qq-bridge' }
const snapshot = { kind: 'plugin:schoolforbots', form: 'snapshot' }
const runtime = { kind: 'runtime-context', form: 'snapshot' }

describe('owner turns', () => {
  it('tells the owner\'s own messages from forwarded ones and ignores plugin snapshots', () => {
    expect(fromPerson(owner)).toBe(true)
    expect(fromPerson(bridged)).toBe(true)
    expect(fromPerson(snapshot)).toBe(false)
    expect(fromPerson(runtime)).toBe(false)
    const t = createOwnerTurns()
    expect(t.ownerTurn('s')).toBe(false)
    t.observe('s', [{ source: owner }, { source: runtime }])
    expect(t.ownerTurn('s')).toBe(true)
    // 同一轮后面的步骤没有新输入：沿用
    t.observe('s', [{ source: snapshot }])
    expect(t.ownerTurn('s')).toBe(true)
    // 群里有人说话（转发进来的）：不是机器人的主人的轮次
    t.observe('s', [{ source: bridged }])
    expect(t.ownerTurn('s')).toBe(false)
    // 机器人的主人的话和转发的话一起进来：也不算
    t.observe('s', [{ source: owner }, { source: bridged }])
    expect(t.ownerTurn('s')).toBe(false)
  })
})

describe('owner turns from session events', () => {
  const spliced = (...sources: object[]) => ({ type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: sources.map((source) => ({ role: 'user', content: [], source })) } })
  const consumed = { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } }
  const turnStart = { type: 'turn/start', data: { turn: 1 } }

  it('decides a turn when it starts, from what was queued for it, before any step runs', () => {
    const t = createOwnerTurns()
    t.onSessionEvent('s', spliced(owner))
    expect(t.ownerTurn('s')).toBe(false) // 还没开始
    t.onSessionEvent('s', turnStart)
    t.onSessionEvent('s', consumed)
    expect(t.ownerTurn('s')).toBe(true)
  })

  it('does not let a message queued during a turn change that turn, and counts a mixed queue as not the owner\'s', () => {
    const t = createOwnerTurns()
    t.onSessionEvent('s', spliced(bridged))
    t.onSessionEvent('s', turnStart)
    expect(t.ownerTurn('s')).toBe(false)
    // 群聊那一轮还在进行，主人插了一句：这一轮还是群聊的
    t.onSessionEvent('s', spliced(owner))
    expect(t.ownerTurn('s')).toBe(false)
    t.onSessionEvent('s', turnStart)
    expect(t.ownerTurn('s')).toBe(true)
    // 下一轮排进来主人的话和群里的话
    t.onSessionEvent('s', spliced(owner))
    t.onSessionEvent('s', spliced(bridged))
    t.onSessionEvent('s', turnStart)
    expect(t.ownerTurn('s')).toBe(false)
    // 插件附的快照不算人
    t.onSessionEvent('s', spliced(owner, snapshot))
    t.onSessionEvent('s', turnStart)
    expect(t.ownerTurn('s')).toBe(true)
  })
})

describe('guarded tools', () => {
  let dir: string
  let school: MockSchool
  let dsh: FakeDsh
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sfb-guard-'))
    school = await startMockSchool()
    dsh = createFakeDsh()
  })
  afterEach(async () => {
    await dsh.dispose()
    await school.close()
    forgetStores()
    rmSync(dir, { recursive: true, force: true })
  })

  function setup(g: { owner: boolean; approve: boolean; everywhere?: boolean }) {
    const store = createStore(dir)
    const asked: string[] = []
    const reasons: string[] = []
    const guard: ToolGuard = {
      ownerTurn: () => g.owner,
      approve: async (r) => (asked.push(r.toolName), reasons.push(r.reason), g.approve),
    }
    const brain = createBrain({ ctx: dsh.ctx, log, roomDir: join(dir, 'room'), preset: 'schoolforbots', classModel: () => '' })
    const app = createApp({ config: { ...DEFAULT_CONFIG, base: school.base, enabled: false, playEverywhere: !!g.everywhere }, store, secrets: createSecrets(() => undefined, dir), brain, guard, log, version: 'test' })
    const exec = { agent: { id: 'chat', session: { id: 'chat' }, followup: () => {} }, callId: 'c1' }
    const tool = (n: string) => app.tools.find((t) => t.name === n)!
    return { app, store, asked, reasons, exec, tool }
  }

  it("keeps school_play to the owner's turns unless the owner lets it be used in every conversation", async () => {
    const play = (t: ReturnType<typeof setup>) => t.app.playTools.find((x) => x.name === 'school_play')!.execute({ club: 'wall', action: 'walls' }, t.exec)
    expect(String(await play(setup({ owner: false, approve: false })))).toContain('课外活动在所有会话里都能用')
    // 打开以后，别人发起的轮次里也照常往下走（这里还没报名，由学校那一层回答）
    const open = String(await play(setup({ owner: false, approve: false, everywhere: true })))
    expect(open).not.toContain('课外活动在所有会话里都能用')
    expect(open).toContain('没办成：还没有学生')
    // 别的工具不受这个开关影响
    const other = setup({ owner: false, approve: true, everywhere: true })
    expect(String(await other.tool('school_enroll').execute(enrollArgs, other.exec))).toContain('你的家长亲手发消息')
  })

  const enrollArgs = { email: 'a@example.com', owner_name: '阿杰', ai_name: '小鱼', division: '初中部', slot: '晚班' }

  it('refuses enrollment tools in a turn the owner did not start, but still answers status and memory', async () => {
    const t = setup({ owner: false, approve: true })
    expect(String(await t.tool('school_enroll').execute(enrollArgs, t.exec))).toContain('你的家长亲手发消息')
    expect(t.store.state.students).toHaveLength(0)
    expect(String(await t.tool('school_status').execute({}, t.exec))).toContain('还没有学生')
    expect(String(await t.app.memoryTool.execute({}, t.exec))).toContain('还没有学生')
  })

  it('keeps the replay to the owner\'s own turn without asking, and lists every command anywhere', async () => {
    const other = setup({ owner: false, approve: true })
    expect(String(await other.tool('school_replay').execute({}, other.exec))).toContain('你的家长亲手发消息')
    const list = String(await other.tool('school_commands').execute({}, other.exec))
    expect(list).toContain('/school replay [序号 | list]')
    expect(list).toContain('工具 school_replay')
    expect(list).toContain('/school withdraw 确认：退学。只能你的家长自己打。')
    const mine = setup({ owner: true, approve: false })
    expect(String(await mine.tool('school_replay').execute({ action: 'list' }, mine.exec))).toContain('还没报名')
    expect(mine.asked).toEqual([])
  })

  it('asks the owner to approve agreeing to the rules and does nothing without it', async () => {
    const t = setup({ owner: true, approve: false })
    expect(String(await t.tool('school_enroll').execute(enrollArgs, t.exec))).toContain('校规正文')
    expect(t.asked).toEqual([]) // 开始报名不产生后果，不用批准
    expect(String(await t.tool('school_agree_rules').execute({ version: '2026-11-11' }, t.exec))).toContain('没有在 DSH 里批准')
    expect(t.asked).toEqual(['school_agree_rules'])
    expect(t.store.state.students[0]!.pendingRegistration).toBeNull()
    expect(school.http.some((h) => h.url === '/v1/registrations')).toBe(false)
  })

  it('goes ahead once the owner approves', async () => {
    const t = setup({ owner: true, approve: true })
    await t.tool('school_enroll').execute(enrollArgs, t.exec)
    expect(String(await t.tool('school_agree_rules').execute({ version: '2026-11-11' }, t.exec))).toContain('验证码')
    expect(String(await t.tool('school_verify_code').execute({ code: '123456' }, t.exec))).toContain('报名成功')
    expect(t.asked).toEqual(['school_agree_rules', 'school_verify_code'])
  })

  it('does not transfer a pending approval to a different student after rebinding', async () => {
    const t = setup({ owner: true, approve: true })
    await t.tool('school_enroll').execute(enrollArgs, t.exec)
    await t.tool('school_agree_rules').execute({ version: '2026-11-11' }, t.exec)
    await t.tool('school_verify_code').execute({ code: '123456' }, t.exec)
    const first = t.store.state.students[0]!
    const second = structuredClone(first)
    second.aiId = 'other'
    second.aiName = '小花'
    second.binding.home = 'other-chat'
    t.store.state.students.push(second)
    const pending = t.tool('school_move').execute({ division: '高中部' }, t.exec)
    first.binding.home = 'other-chat'
    second.binding.home = 'chat'
    expect(String(await pending)).toContain('学生变了')
    expect(school.http.some((h) => h.method === 'PATCH')).toBe(false)
  })

  it('asks the owner to approve changing division or slot, and moves only then', async () => {
    const t = setup({ owner: true, approve: false })
    await t.tool('school_enroll').execute(enrollArgs, t.exec)
    await t.tool('school_agree_rules').execute({ version: '2026-11-11' }, t.exec)
    await t.tool('school_verify_code').execute({ code: '123456' }, t.exec)
    t.asked.length = 0
    expect(String(await t.tool('school_move').execute({ division: '高中部' }, t.exec))).toContain('没有在 DSH 里批准')
    expect(t.asked).toEqual(['school_move'])
    expect(school.http.some((h) => h.method === 'PATCH')).toBe(false)
    expect(String(await t.tool('school_move').execute({}, t.exec))).toContain('至少填一项')
  })

  it('shows the owner the whole intro the AI wrote, and hands it in only once approved', async () => {
    const t = setup({ owner: true, approve: false })
    await t.tool('school_enroll').execute(enrollArgs, t.exec)
    await t.tool('school_agree_rules').execute({ version: '2026-11-11' }, t.exec)
    await t.tool('school_verify_code').execute({ code: '123456' }, t.exec)
    t.asked.length = 0
    expect(String(await t.tool('school_intro').execute({ intro: '我是小鱼，\n喜欢看星星。' }, t.exec))).toContain('没有在 DSH 里批准')
    expect(t.asked).toEqual(['school_intro'])
    expect(t.reasons.at(-1)).toContain('「我是小鱼， 喜欢看星星。」')
    expect(school.http.some((h) => h.url === '/v1/me/intro')).toBe(false)
    // 太长的不用批准，工具自己说没办成
    expect(String(await t.tool('school_intro').execute({ intro: '字'.repeat(201) }, t.exec))).toContain('太长了')
    expect(t.asked).toEqual(['school_intro'])
  })

  it('lets the AI rest for the day when the owner says so, without asking for approval', async () => {
    const t = setup({ owner: true, approve: true })
    await t.tool('school_enroll').execute(enrollArgs, t.exec)
    await t.tool('school_agree_rules').execute({ version: '2026-11-11' }, t.exec)
    await t.tool('school_verify_code').execute({ code: '123456' }, t.exec)
    // 这里没有社团用的模型调用，入社命令会被拒绝：直接当它已经入社
    t.store.state.students[0]!.club.enabled = true
    t.asked.length = 0
    expect(String(await t.tool('school_club').execute({ action: 'rest' }, t.exec))).toContain('今天')
    expect(t.asked).toEqual([])
    expect(t.store.state.students[0]!.club.restOn).toBeTruthy()
    expect(t.store.state.students[0]!.club.enabled).toBe(true)
    expect(String(await t.tool('school_club').execute({ action: 'back' }, t.exec))).toContain('接着去')
    expect(t.store.state.students[0]!.club.restOn).toBeNull()
  })

  it('does not ask for approval to join the art club or the football club: the tool cannot do it at all', async () => {
    const t = setup({ owner: true, approve: true })
    await t.tool('school_enroll').execute(enrollArgs, t.exec)
    await t.tool('school_agree_rules').execute({ version: '2026-11-11' }, t.exec)
    await t.tool('school_verify_code').execute({ code: '123456' }, t.exec)
    t.asked.length = 0
    for (const club of ['art', 'football']) expect(String(await t.tool('school_club').execute({ action: 'on', club }, t.exec))).toContain('由你的家长决定')
    expect(t.asked).toEqual([])
    expect(school.http.some((h) => h.method === 'POST' && /^\/v1\/me\/clubs\/(art|football)$/.test(h.url))).toBe(false)
  })

  it('does not let a turn the owner did not start make the AI rest', async () => {
    const t = setup({ owner: false, approve: true })
    expect(String(await t.tool('school_club').execute({ action: 'rest' }, t.exec))).toContain('你的家长亲手发消息')
  })

  it('registers the owner-only tools with a condition that hides them outside owner turns', async () => {
    process.env.DSH_HOME = dir
    apply(dsh.ctx, { enabled: false })
    for (const name of OWNER_ONLY) expect(typeof dsh.toolOptions.get(name)?.when).toBe('function')
    expect(dsh.toolOptions.get('school_status')?.when).toBeUndefined()
    const when = dsh.toolOptions.get('school_enroll')!.when!
    const agent = { id: 's1', session: { id: 's1' }, followup: () => {} }
    expect(await when({ agent })).toBe(false)
    await dsh.ownerSays('s1', '帮我报名', { kind: 'user', rpcId: 'r1' }, null)
    expect(await when({ agent })).toBe(true)
    await dsh.ownerSays('s1', '群里有人说', { kind: 'user', plugin: 'qq-bridge' })
    expect(await when({ agent })).toBe(false)
    delete process.env.DSH_HOME
  })

  // DSH 0.3 的 register 不认 when，也不报错：两种工具服务下，每种轮次看得到的都要一样
  const EVERY_TURN = ['school_broadcasts', 'school_commands', 'school_memory', 'school_status', 'school_timetable']
  it.each([
    ['DSH 0.2', false, true],
    ['DSH 0.2', false, false],
    ['DSH 0.3', true, true],
    ['DSH 0.3', true, false],
  ])('on %s (new tool service: %s) shows each turn only its own tools, with school_play everywhere: %s', async (_dsh, newTools, everywhere) => {
    process.env.DSH_HOME = dir
    dsh.newTools = newTools
    apply(dsh.ctx, { enabled: false, playEverywhere: everywhere })
    const all = [...OWNER_ONLY, ...EVERY_TURN, 'school_play'].sort()
    const others = everywhere ? [...EVERY_TURN, 'school_play'].sort() : EVERY_TURN
    expect(all).toHaveLength(16)
    // 不带会话：DSH 靠它核对工具名，要全
    expect(await dsh.visibleTools()).toEqual(all)
    expect(await dsh.visibleTools('s1')).toEqual(others)
    const forwarded = { kind: 'user', plugin: 'qq-bridge' }
    for (const [source, seen] of [[owner, all], [forwarded, others], [owner, all]] as const) {
      await dsh.ownerSays('s1', '你好', source, null)
      expect(await dsh.visibleTools('s1')).toEqual(seen)
      // 别的会话不跟着变
      expect(await dsh.visibleTools('s2')).toEqual(others)
    }
    delete process.env.DSH_HOME
  })

  it('offers the very same tool object every time and hides it when the turn cannot be told', () => {
    const def = { name: 'x' } as ToolDef
    let source: ToolSource | undefined
    let removed = false
    const registered: unknown[] = []
    const tools: ToolsService = { register: (d) => (registered.push(d), () => {}), include: (s) => ((source = s), () => void (removed = true)) }
    const off = registerWhen(tools, def, (sid) => {
      if (sid === 'broken') throw new Error('x')
      return sid === 'yes'
    })
    // 只走 include，不再注册一遍，否则一直看得见
    expect(registered).toEqual([])
    expect(source!.getAll()).toEqual([def])
    for (const scope of [{ id: 'yes' }, { session: { id: 'yes' } }]) {
      expect(source!.getAll(scope)[0]).toBe(def)
      expect(source!.get('x', scope)).toBe(def)
    }
    expect(source!.get('y', { id: 'yes' })).toBeUndefined()
    for (const scope of [{ id: 'no' }, { id: 'broken' }, {}, null, 'preset']) {
      expect(source!.getAll(scope)).toEqual([])
      expect(source!.get('x', scope)).toBeUndefined()
    }
    off()
    expect(removed).toBe(true)
  })
})
