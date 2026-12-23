// 一台 DSH 带几个学生：每个学生去学校时都是她自己，不串到别人那里。
// - 一个会话只指定给一个学生：报名不抢别人的会话；bind 抢别人的要加“确认”；老存档里绑重的，会话算先报名那名的，后来的照常参加、提醒一次；
// - 学校自己的工作区里每个学生一个子工作区 school/<学号>，被移除、改名了照样恢复；
// - 带了几个学生时，不知道某个学生自己的预设、可能共用预设、可能共用记忆：照常参加，只提醒家长一次；
// - 模型的临时问题不停用，别的错只停出错的学生的；
// - 指定了学生的会话里，AI 的工具只认这个学生；
// - 回放每个学生各留各的；几个学生同时上课各排各的队。
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parentNotices } from '../src/core/diary.js'
import { DEFAULT_SCHOOL_CONFIG, School } from '../src/core/school.js'
import { newStudent, type StudentRecord } from '../src/core/students.js'
import { createApp, DEFAULT_CONFIG } from '../src/dsh/app.js'
import { createBrain, normPath, type Brain } from '../src/dsh/brain.js'
import { createGameRoom, type GameRoom, type GameSessionRecord } from '../src/dsh/game-room.js'
import type { DshContext } from '../src/dsh/host.js'
import { createModels, isTransient, type Models } from '../src/dsh/models.js'
import { createOwnerTurns } from '../src/dsh/owner-turn.js'
import { createReplays } from '../src/dsh/replays.js'
import { createSchoolPlaces, schoolDirOf, SCHOOL_WORKSPACE_TITLE, studentSchoolDir, studentWorkspaceTitle } from '../src/dsh/school-place.js'
import { createSquareRoom, type SquareRoom, type SquareSessionRecord } from '../src/dsh/square-room.js'
import type { ClassSessionRecord } from '../src/dsh/store.js'
import { createSecrets, createStore, forgetStores } from '../src/dsh/store.js'
import { createStudentPresets, homeDriftNotice, homeTakenNotice, presetMissingNotice, sharedPresetOkText } from '../src/dsh/student-preset.js'
import { createWatch } from '../src/dsh/watch.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'
import { startMockSchool } from './mock-school.js'
import { testOpener } from './openers.js'
import { said } from './said.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }
const NAMES: Record<string, string> = { ai1: '小鱼', ai2: '阿花' }
const IDS: Record<string, number> = { ai1: 7, ai2: 8 }
const soon = () => Date.now() + 5_000
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))

const cleanup: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c()
})

async function until(pred: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (!pred() && Date.now() < end) await tick(20)
}

/** 家长在一个工作区里、用某个预设的聊天会话（开着）。 */
async function chatIn(dsh: FakeDsh, path: string, preset: string): Promise<{ sid: string; wsId: string }> {
  if (!dsh.presets.includes(preset)) dsh.presets.push(preset)
  const ws = await dsh.ctx.workspaceRegistry!.create(path, path)
  const { sessionId } = await dsh.ctx.sessionController!.create({ workspaceId: ws.id, agentPreset: preset })
  await dsh.ctx.sessionController!.resolveAgent(sessionId)
  return { sid: sessionId, wsId: ws.id }
}

interface Ledgers {
  class: ClassSessionRecord[]
  game: GameSessionRecord[]
  square: SquareSessionRecord[]
}

/** 上课、牌局、广场三个 room，学校会话开在学校自己的工作区（默认），几个学生。who 给 false 时照以前的版本都开在 school/。 */
function rooms(o: { students?: string[]; setting?: (student: string) => string; dsh?: FakeDsh; dir?: string; ledgers?: Ledgers; bindings?: Map<string, Record<string, string>>; who?: false; picker?: Models; classModel?: () => string } = {}) {
  const dsh = o.dsh ?? createFakeDsh()
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), 'sfb-multi-'))
  if (!o.dsh) cleanup.push(() => dsh.dispose(), () => rmSync(dir, { recursive: true, force: true }))
  const bindings = o.bindings ?? new Map((o.students ?? ['ai1', 'ai2']).map((s) => [s, {} as Record<string, string>]))
  const ledgers: Ledgers = o.ledgers ?? { class: [], game: [], square: [] }
  const notices: [string, string][] = []
  const presetChanges: string[] = []
  const binding = (aiId: string) => bindings.get(aiId) ?? null
  const notify = (s: string, t: string) => void notices.push([s, t])
  const picker = o.picker ?? ({ choose: async () => ({ sel: null, custom: false, what: '' }), failed: () => true, defaultModel: () => null } as unknown as Models)
  let brain: Brain
  let room: GameRoom
  let square: SquareRoom
  const isSchool = (sid: string) => brain.isSchoolSession(sid) || room.isGameSession(sid) || square.isSquareSession(sid)
  const presets = createStudentPresets({
    ctx: dsh.ctx,
    log,
    setting: o.setting ?? (() => ''),
    binding,
    students: () => [...bindings.keys()],
    save: () => {},
    notify,
    ownPresets: () => ['schoolforbots', 'schoolforbots-club'],
    isSchoolSession: isSchool,
    ownDir: dir,
    nameOf: (s) => (NAMES[s] ? { display: `阿杰家的${NAMES[s]}`, aiName: NAMES[s]! } : null),
    onPreset: (s) => void presetChanges.push(s),
  })
  const who = o.who === false ? undefined : (aiId: string) => (NAMES[aiId] ? { studentId: IDS[aiId]!, name: NAMES[aiId]! } : null)
  const places = createSchoolPlaces({ ctx: dsh.ctx, log, dir: schoolDirOf(dir), ...(who ? { who } : {}), mode: () => 'school', presets })
  const nameOf = (s: string) => (NAMES[s] ? { display: `阿杰家的${NAMES[s]}`, aiName: NAMES[s]! } : null)
  /** 提醒用的时钟往后拨多少。 */
  const later = { ms: 0 }
  const now = () => Date.now() + later.ms
  const opener = testOpener({ ctx: dsh.ctx, log, dir, presets, places, nameOf, now, onAlert: (a) => notify(a.students.join('+'), a.text) })
  const watch = createWatch({ ctx: dsh.ctx, log, alerts: opener.alerts, presets, places, opener, students: () => [...bindings.keys()], nameOf, now })
  brain = createBrain({
    ctx: dsh.ctx,
    log,
    roomDir: join(dir, 'room'),
    places,
    opener,
    name: (s) => NAMES[s] ?? s,
    asUser: () => true,
    preset: 'schoolforbots',
    classModel: o.classModel ?? (() => ''),
    picker,
    open: () => true,
    presets,
    ledger: { load: () => ledgers.class, save: (r) => void (ledgers.class = [...r]) },
  })
  room = createGameRoom({
    ctx: dsh.ctx,
    log,
    dir: join(dir, 'games'),
    places,
    opener,
    asUser: () => true,
    preset: 'schoolforbots-club',
    picker,
    models: () => [],
    tools: () => ({ before: [], during: [], after: [] }),
    keep: () => 3,
    title: (s, at) => `斗地主·${new Date(at + 8 * 3_600_000).toISOString().slice(5, 10)}·${NAMES[s] ?? s}`,
    open: () => true,
    presets,
    ledger: { load: () => ledgers.game, save: (r) => void (ledgers.game = [...r]) },
  })
  square = createSquareRoom({
    ctx: dsh.ctx,
    log,
    dir: join(dir, 'square'),
    places,
    opener,
    asUser: () => true,
    picker,
    models: () => [],
    student: (aiId) => (NAMES[aiId] ? { aiName: NAMES[aiId]!, studentId: IDS[aiId]!, home: binding(aiId)?.home ?? '' } : null),
    frame: () => '【你现在在机器人校园的课后广场】',
    ownTools: () => [],
    frameInSystem: () => true,
    presets,
    ledger: { load: () => ledgers.square, save: (r) => void (ledgers.square = [...r]) },
  })
  brain.attach(dsh.ctx)
  room.attach(dsh.ctx)
  square.attach(dsh.ctx)
  dsh.ctx.on('session/event', (s: { id?: string }, e: never) => {
    brain.onSessionEvent(s, e)
    room.onSessionEvent(s, e)
    square.onSessionEvent(s, e)
    presets.onSessionEvent(s, e)
  })
  createOwnerTurns({ onOwner: (sid, agent) => presets.learn(sid, agent), isSchoolSession: isSchool }).attach(dsh.ctx)
  cleanup.push(() => {
    brain.dispose()
    room.dispose()
    square.dispose()
  })
  const think = (student: string, text = '老师点名') => said(brain.think(student, 't', { purpose: 'answer', text, deadline: soon() }))
  const game = async (student: string, gameId = 1) => {
    const mind = room.mindFor(student)
    await mind.before(soon())
    mind.dealt(gameId)
    const r = await said(mind.turn({ gameId, prompt: '叫分', deadline: soon() }))
    await mind.after({ gameId, material: '你赢了', deadline: soon() })
    return r
  }
  const step = (student: string) => said(square.mindFor(student).step({ prompt: '看看广场', context: '', deadline: soon() }))
  /** 学校的会话（有标题的）：[会话 id, 会话, 是谁的]。 */
  const schoolSessions = () => [...dsh.sessions].filter(([, s]) => s.title).map(([id, s]) => [id, s, s.title!.endsWith('小鱼') ? 'ai1' : 'ai2'] as const)
  return { dsh, dir, bindings, ledgers, notices, presetChanges, presets, places, opener, watch, later, brain, room, square, think, game, step, schoolSessions }
}

/** 两个学生各在自己的会话里（各用自己的预设），都绑好了。 */
async function bothBound(h: ReturnType<typeof rooms>) {
  const base = normPath(h.dir).split('/').pop()
  const one = await chatIn(h.dsh, join(h.dir, '..', `${base}-one`), 'p-xiaoyu')
  const two = await chatIn(h.dsh, join(h.dir, '..', `${base}-two`), 'p-ahua')
  h.bindings.get('ai1')!.home = one.sid
  h.bindings.get('ai2')!.home = two.sid
  return { one, two }
}

/** 只用上学循环的 School（连不上学校也不要紧，只看循环开没开、为什么不去）。 */
function loopSchool(students: StudentRecord[], bound?: (aiId: string, home: string, confirmed: boolean) => string) {
  const school = new School(
    {
      think: async () => null,
      newLesson: () => {},
      canThink: () => true,
      gameMind: () => null,
      squareMind: () => null,
      ...(bound ? { bound } : {}),
      secrets: { get: async () => 'k', set: async () => {}, unset: async () => {} },
      store: { students, save: () => {} },
      log,
    },
    { ...DEFAULT_SCHOOL_CONFIG, base: 'http://127.0.0.1:9', square: true, squareHours: '', clubHours: '' },
    { type: 'dsh', version: 'test' },
  )
  cleanup.push(() => school.dispose())
  const inner = school as unknown as {
    runners: Map<string, unknown>
    clubRunners: Map<string, { status: { phase: string; message: string } }>
    squareRunners: Map<string, { status: { phase: string; message: string } }>
    statusText(s: StudentRecord, cmd: string): string
  }
  return { school, inner }
}

function enrolled(aiName: string, studentId: number, home?: string): StudentRecord {
  const s = newStudent({ ownerName: '阿杰', aiName, division: 'junior', slot: 'evening', email: 'a@example.com' })
  s.studentId = studentId
  s.status = 'active'
  s.enabled = true
  s.club.enabled = true
  if (home) s.binding.home = home
  return s
}

describe('one chat for one student', () => {
  async function app() {
    const dir = mkdtempSync(join(tmpdir(), 'sfb-multi-app-'))
    const school = await startMockSchool()
    const dsh = createFakeDsh()
    cleanup.push(async () => {
      await dsh.dispose()
      await school.close()
      forgetStores()
      rmSync(dir, { recursive: true, force: true })
    })
    const store = createStore(dir)
    const brain = createBrain({ ctx: dsh.ctx, log, roomDir: join(dir, 'room'), preset: 'schoolforbots', classModel: () => '' })
    const a = createApp({ config: { ...DEFAULT_CONFIG, base: school.base, enabled: false }, store, secrets: createSecrets(() => undefined, dir), brain, log, version: 'test' })
    const run = async (input: string, sid: string) => {
      const r = await a.command({ rawInput: input, agent: { id: sid, session: { id: sid }, followup: () => {} } })
      return { ok: r.kind === 'success', text: r.text ?? '' }
    }
    const exec = (sid: string) => ({ agent: { id: sid, session: { id: sid }, followup: () => {} } })
    const enroll = async (who: string, sid: string, at = '') => {
      const first = await run(`${at}enroll a@example.com 阿杰 ${who} 初中部 晚班`, sid)
      await run(`${at}agree 2026-11-11`, sid)
      const done = await run(`${at}code 123456`, sid)
      return { first, done }
    }
    return { store, app: a, run, exec, enroll }
  }

  it('does not bind a student enrolled in another student\'s chat there, and leaves the first student alone', async () => {
    const t = await app()
    await t.enroll('小鱼', 'chat-a')
    const [a] = t.store.state.students
    expect(a!.binding.home).toBe('chat-a')
    const { first, done } = await t.enroll('阿花', 'chat-a', '@阿花 ')
    const b = t.store.state.students[1]!
    expect(b.aiName).toBe('阿花')
    expect(b.binding.home).toBeUndefined()
    expect(a!.binding.home).toBe('chat-a')
    const hint = '这个会话已经指定给「阿杰家的小鱼」，没有把「阿杰家的阿花」指定在这里。到「阿杰家的阿花」自己的会话里打 /school @阿花 bind。'
    expect(first.text).toContain(hint)
    expect(done.text).toContain('报名成功')
    expect(done.text).toContain(hint)
    // 在别的会话里报名的照常指定在那里
    await t.enroll('团子', 'chat-c', '@团子 ')
    expect(t.store.state.students[2]!.binding.home).toBe('chat-c')
  })

  it('says nothing about staying away when a second student is enrolled and the first one is bound to no chat: she goes on as before', async () => {
    const t = await app()
    const one = await t.enroll('小鱼', 'chat-a')
    expect(one.done.text).toContain('报名成功')
    const a = t.store.state.students[0]!
    delete a.binding.home
    const two = await t.enroll('阿花', 'chat-b', '@阿花 ')
    expect(two.done.text).toContain('报名成功')
    // 没绑定会话的那名照常上学：找不到她的预设时用默认的，另外提醒家长（见下面）
    expect(two.done.text).not.toMatch(/插件不再猜|才会接着去上学/)
    expect(a.enabled).toBe(true)
    expect((await t.run('@阿花 status', 'chat-b')).text).not.toContain('插件不再猜')
  })

  it('says nothing more on enrolling a second student when the first one is bound to her chat', async () => {
    const t = await app()
    await t.enroll('小鱼', 'chat-a')
    const two = await t.enroll('阿花', 'chat-b', '@阿花 ')
    expect(two.done.text).toContain('报名成功')
    expect(two.done.text).not.toContain('插件不再猜')
  })

  it('asks for 确认 before giving a chat bound to one student to another, and then tells the parent the first must bind again', async () => {
    const t = await app()
    await t.enroll('小鱼', 'chat-a')
    await t.enroll('阿花', 'chat-b', '@阿花 ')
    const [a, b] = t.store.state.students
    const no = await t.run('@阿花 bind', 'chat-a')
    expect(no.ok).toBe(false)
    expect(no.text).toBe('这个会话已经指定给「阿杰家的小鱼」。一个会话只能指定给一个学生；要改给「阿杰家的阿花」，打 /school @阿花 bind 确认（改了以后「阿杰家的小鱼」要到她自己的会话里重新 bind）。')
    expect(a!.binding.home).toBe('chat-a')
    expect(b!.binding.home).toBe('chat-b')
    const yes = await t.run('@阿花 bind 确认', 'chat-a')
    expect(yes.ok).toBe(true)
    expect(yes.text).toBe('好了：这个会话改指定给「阿杰家的阿花」。「阿杰家的小鱼」现在没有指定的会话，到她自己的会话里打 /school @小鱼 bind。在这里，学校的工具不用说明是哪个学生，插件附的学校状态和备注也是这个学生的。')
    expect(a!.binding.home).toBeUndefined()
    expect(b!.binding.home).toBe('chat-a')
    // 小鱼回到她自己的会话里 bind：没人占着，不用确认
    expect((await t.run('@小鱼 bind', 'chat-x')).text).toBe('好了：这个会话指定给「阿杰家的小鱼」。在这里，学校的工具不用说明是哪个学生，插件附的学校状态和备注也是这个学生的。')
    // 绑给自己的会话再 bind 一次也不用确认
    expect((await t.run('@小鱼 bind', 'chat-x')).ok).toBe(true)
  })

  it('lets the tools in a chat bound to one student read and play only hers, and blocks named access in a new chat', async () => {
    const t = await app()
    await t.enroll('小鱼', 'chat-a')
    await t.enroll('阿花', 'chat-b', '@阿花 ')
    const [a, b] = t.store.state.students
    const mem = (student: string | undefined, sid: string) => t.app.memoryTool.execute(student ? { student } : {}, t.exec(sid)).then(String)
    const refused = '这个会话指定给了「阿杰家的小鱼」，只能查、玩「阿杰家的小鱼」自己的。'
    expect(await mem('阿花', 'chat-a')).toBe(refused)
    expect(await mem('阿杰家的阿花', 'chat-a')).toBe(refused)
    expect(await mem(undefined, 'chat-a')).toContain('阿杰家的小鱼')
    expect(await mem('小鱼', 'chat-a')).toContain('阿杰家的小鱼')
    // 别的工具也一样
    const tool = (n: string) => t.app.tools.find((x) => x.name === n)!
    expect(String(await tool('school_story').execute({ what: 'lesson', student: '阿花' }, t.exec('chat-a')))).toBe(refused)
    expect(String(await tool('school_write_persona').execute({ persona: '我是阿花，'.repeat(20), student: '阿花' }, t.exec('chat-a')))).toBe(refused)
    expect(b!.personaDraft).toBeNull()
    const play = t.app.playTools.find((x) => x.name === 'school_play')!
    expect(String(await play.execute({ club: 'wall', action: 'walls', student: '阿花' }, t.exec('chat-a')))).toContain(refused)
    const timetable = String(await tool('school_timetable').execute({ student: '阿花' }, t.exec('chat-a')))
    expect(timetable).toContain(refused)
    // 查状态：只给她的
    const status = String(await tool('school_status').execute({}, t.exec('chat-a')))
    expect(status).toContain('阿杰家的小鱼')
    expect(status).not.toContain('阿杰家的阿花')
    for (const student of ['阿花', undefined, '小鱼', '阿杰家的小鱼', String(a!.studentId), '#' + b!.studentId]) {
      const result = await mem(student, 'chat-free')
      expect(result).toContain('/school @学生名 bind')
      expect(result).not.toMatch(/小鱼|阿花/)
    }
    expect(await mem('小鱼', 'chat-b')).toContain('只能查、玩')
    // 家长亲手打的命令不受影响：在小鱼的会话里也能管阿花
    expect((await t.run('@阿花 persona 我是阿花，很温柔。', 'chat-a')).ok).toBe(true)
    expect(b!.persona).toBe('我是阿花，很温柔。')
  })

  it('refuses reads, edits and actions before looking up names or calling school', async () => {
    const t = await app()
    await t.enroll('小鱼', 'chat-a')
    const read = (sid: string) => t.app.memoryTool.execute({ student: '小鱼' }, t.exec(sid)).then(String)
    expect(await read('free')).toContain('阿杰家的小鱼')
    await t.enroll('阿花', 'chat-b', '@阿花 ')
    const tool = (name: string) => [...t.app.tools, ...t.app.playTools].find((x) => x.name === name)!
    for (const [name, args] of [
      ['school_status', {}], ['school_story', { what: 'lesson' }], ['school_timetable', {}],
      ['school_replay', { what: 'lesson' }], ['school_broadcasts', {}],
      ['school_intro', { intro: '新介绍' }], ['school_write_persona', { persona: '人设'.repeat(50) }],
      ['school_play', { club: 'wall', action: 'walls' }],
    ] as const) {
      const result = String(await tool(name).execute({ ...args, student: '小鱼' }, t.exec('free')))
      expect(result, name).toContain('/school @学生名 bind')
      expect(result).not.toMatch(/小鱼|阿花/)
    }
    expect(t.store.state.students[0]!.personaDraft).toBeNull()
    expect(await read('')).toContain('/school @学生名 bind')
    // 只有未完成的报名可以代办，不能借验证码工具给在读学生换钥匙。
    for (const sid of ['free', 'chat-a']) {
      const reply = String(await tool('school_verify_code').execute({ student: '阿花', code: '123456' }, t.exec(sid)))
      expect(reply).toMatch(/只能查|先绑定|学生名 bind/)
    }
    expect((await t.run('@小鱼 bind', 'free')).ok).toBe(true)
    expect(await read('free')).toContain('阿杰家的小鱼')
    expect(await read('chat-a')).toContain('/school @学生名 bind')
    expect((await t.run('@阿花 bind 确认', 'free')).ok).toBe(true)
    expect(await read('free')).toContain('只能查、玩')
    expect(await read('chat-b')).toContain('/school @学生名 bind')
    const bad = String(await tool('school_status').execute({ student: '#0001' }, t.exec('free')))
    expect(bad).not.toContain('小鱼')
    const b = t.store.state.students[1]!
    b.binding.presetClash = 'free\nother'
    // 可能共用预设：只提醒家长，她自己的工具照常
    expect(await t.app.memoryTool.execute({}, t.exec('free'))).toContain('阿杰家的阿花')
    delete b.binding.presetClash
    // 两个学生绑在同一个会话：会话算先报名那名的，她的工具照常；后来的那名在这里查不到
    t.store.state.students[0]!.binding.home = 'free'
    expect(await read('free')).toContain('阿杰家的小鱼')
    expect(String(await t.app.memoryTool.execute({ student: '阿花' }, t.exec('free')))).toContain('只能查、玩')
  })
})

describe('registering another student from a chat bound to one', () => {
  it('lets the tools take the steps of enrolling another student in a chat bound to one, and nothing else of hers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfb-multi-reg-'))
    const school = await startMockSchool()
    const dsh = createFakeDsh()
    cleanup.push(async () => {
      await dsh.dispose()
      await school.close()
      forgetStores()
      rmSync(dir, { recursive: true, force: true })
    })
    const store = createStore(dir)
    const brain = createBrain({ ctx: dsh.ctx, log, roomDir: join(dir, 'room'), preset: 'schoolforbots', classModel: () => '' })
    const a = createApp({ config: { ...DEFAULT_CONFIG, base: school.base, enabled: false }, store, secrets: createSecrets(() => undefined, dir), brain, log, version: 'test' })
    const exec = (sid: string) => ({ agent: { id: sid, session: { id: sid }, followup: () => {} } })
    const tool = (n: string) => a.tools.find((x) => x.name === n)!
    const run = (input: string, sid: string) => a.command({ rawInput: input, agent: { id: sid, session: { id: sid }, followup: () => {} } })
    await run('enroll a@example.com 阿杰 小鱼 初中部 晚班', 'chat-a')
    await run('agree 2026-11-11', 'chat-a')
    await run('code 123456', 'chat-a')
    const enroll = String(await tool('school_enroll').execute({ email: 'b@example.com', owner_name: '阿杰', ai_name: '阿花', division: '初中部', slot: '晚班' }, exec('chat-a')))
    expect(enroll).toContain('没有把「阿杰家的阿花」指定在这里')
    expect(String(await tool('school_agree_rules').execute({ version: '2026-11-11', student: '阿花' }, exec('chat-a')))).toContain('验证码')
    expect(String(await tool('school_verify_code').execute({ code: '123456', student: '阿花' }, exec('chat-a')))).toContain('报名成功')
    const [, b] = store.state.students
    expect(b!.studentId).not.toBeNull()
    expect(b!.binding.home).toBeUndefined()
    // 别的还是只认小鱼
    expect(String(await tool('school_write_persona').execute({ persona: '我是阿花，'.repeat(20), student: '阿花' }, exec('chat-a')))).toContain('只能查、玩「阿杰家的小鱼」自己的')
  })
})

describe('two students saved on one chat by an older version', () => {
  it('gives the chat to the one who enrolled first, lets the other go too without a chat of her own, tells the parent once, and takes her own chat once bound', async () => {
    const a = enrolled('小鱼', 7, 'chat-a')
    const b = enrolled('阿花', 8, 'chat-a')
    const { school, inner } = loopSchool([a, b])
    school.sync()
    for (const m of [inner.runners, inner.clubRunners, inner.squareRunners]) {
      expect(m.has(a.aiId)).toBe(true)
      expect(m.has(b.aiId)).toBe(true)
    }
    // 会话算先报名的那名的：后来的那名暂时没有主会话，学校的事不发到别人的会话里
    expect(school.studentAtHome('chat-a')).toBe(a)
    const dsh = createFakeDsh()
    cleanup.push(() => dsh.dispose())
    const presets = createStudentPresets({
      ctx: dsh.ctx, log, setting: () => '', binding: (x) => (x === 'ai1' ? a.binding : b.binding), students: () => ['ai1', 'ai2'], save: () => {}, notify: () => {},
      homeTaken: (x) => (x === 'ai2' ? 'ai1' : null), nameOf: (x) => ({ display: x === 'ai1' ? '阿杰家的小鱼' : '阿杰家的阿花', aiName: x === 'ai1' ? '小鱼' : '阿花' }),
    })
    const why = homeTakenNotice('阿杰家的阿花', '阿花', '阿杰家的小鱼')
    expect(why).toMatch(/指定的是同一个会话.*照常参加.*暂时没有自己的主会话/)
    expect(presets.missing('ai2')).toBe(why)
    const dir = mkdtempSync(join(tmpdir(), 'sfb-multi-one-'))
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
    const sent: string[] = []
    const places = createSchoolPlaces({ ctx: dsh.ctx, log, dir: schoolDirOf(dir), who: (x) => ({ studentId: x === 'ai1' ? 7 : 8, name: x }), mode: () => 'school', presets })
    const opener = testOpener({ ctx: dsh.ctx, log, dir, presets, places, onAlert: (x) => void sent.push(x.text) })
    expect((await opener.open('class', 'ai2', 'l1')).plan.preset).toBeNull()
    await opener.open('club', 'ai2', 'g1')
    expect(sent).toEqual([why])
    // 家长到阿花自己的会话里 bind：不用确认
    const r = await school.ownerCommand('@阿花 bind', { home: 'chat-b' })
    expect(r.ok).toBe(true)
    expect(b.binding.home).toBe('chat-b')
    expect(school.studentAtHome('chat-b')).toBe(b)
    expect(school.studentAtHome('chat-a')).toBe(a)
  })
})

describe('her own school workspace', () => {
  it('opens the class, game and square sessions of each student in school/<id>, in her own workspace, with her own preset', async () => {
    const h = rooms()
    await bothBound(h)
    expect(await Promise.all([h.think('ai1'), h.think('ai2'), h.game('ai1'), h.game('ai2'), h.step('ai1'), h.step('ai2')])).toEqual(Array(6).fill('好的'))
    const school = h.schoolSessions()
    expect(school).toHaveLength(6)
    const kinds = (who: string) => school.filter(([, , w]) => w === who).map(([, s]) => s.title!.split('·')[0]).sort()
    expect(kinds('ai1')).toEqual(['上课', '广场', '斗地主'].sort())
    expect(kinds('ai2')).toEqual(['上课', '广场', '斗地主'].sort())
    for (const [, s, who] of school) {
      // sessionController.create 收到的预设和会话所在的目录
      expect(s.preset).toBe(who === 'ai1' ? 'p-xiaoyu' : 'p-ahua')
      expect(normPath(s.cwd!)).toBe(normPath(studentSchoolDir(schoolDirOf(h.dir), IDS[who]!)))
      expect(h.dsh.workspaces.find((w) => w.id === s.workspaceId)!.title).toBe(studentWorkspaceTitle(NAMES[who]!))
    }
    const ws = new Set(school.map(([, s]) => s.workspaceId))
    expect(ws.size).toBe(2)
    expect(studentWorkspaceTitle('小鱼')).toBe('机器人校园·插件自用（别在这里聊天）·小鱼')
    expect(h.places.describe('ai2')).toBe('学校会话开在：学校自己的工作区「机器人校园·插件自用（别在这里聊天）·阿花」')
  })

  it('opens new sessions in her own workspace instead of the shared school/ of an older version, and leaves that workspace registered', async () => {
    const old = rooms({ who: false })
    await bothBound(old)
    await old.think('ai1')
    await old.step('ai1')
    const before = [...old.dsh.sessions.keys()]
    const shared = old.dsh.workspaces.find((w) => w.title === SCHOOL_WORKSPACE_TITLE)!
    expect(normPath(shared.path)).toBe(normPath(schoolDirOf(old.dir)))
    // 升级、重启
    const h = rooms({ dsh: old.dsh, dir: old.dir, ledgers: old.ledgers, bindings: old.bindings })
    h.brain.newLesson('ai1', Date.now() + 1)
    expect(await h.think('ai1')).toBe('好的')
    expect(await h.step('ai1')).toBe('好的')
    const fresh = [...h.dsh.sessions].filter(([id, s]) => !before.includes(id) && s.title)
    expect(fresh.map(([, s]) => s.title!.split('·')[0]).sort()).toEqual(['上课', '广场'].sort())
    for (const [, s] of fresh) expect(normPath(s.cwd!)).toBe(normPath(studentSchoolDir(schoolDirOf(h.dir), 7)))
    // 当天广场在 school/ 里的那个会话不再接着用
    expect(h.ledgers.square.map((r) => r.sid)).toContain(fresh.find(([, s]) => s.title!.startsWith('广场'))![0])
    expect(h.dsh.workspaces).toContain(shared)
  })

  it('registers her workspace again when the parent removes it, and gives it its name back after the parent renames it', async () => {
    const h = rooms()
    await bothBound(h)
    await h.think('ai1')
    await h.think('ai2')
    const mine = (who: string) => h.dsh.workspaces.find((w) => normPath(w.path) === normPath(studentSchoolDir(schoolDirOf(h.dir), IDS[who]!)))!
    const hers = mine('ai2')
    // 家长在侧边栏里移除了阿花的学校工作区
    h.dsh.workspaces.splice(h.dsh.workspaces.indexOf(hers), 1)
    h.brain.newLesson('ai2', Date.now() + 1)
    expect(await h.think('ai2')).toBe('好的')
    expect(await h.game('ai2')).toBe('好的')
    const again = mine('ai2')
    expect(again.id).not.toBe(hers.id)
    expect(again.title).toBe(studentWorkspaceTitle('阿花'))
    // 小鱼的不受影响
    expect(h.schoolSessions().filter(([, , w]) => w === 'ai1').every(([, s]) => s.workspaceId === mine('ai1').id)).toBe(true)
    // 家长把小鱼的学校工作区改了名：插件重启后改回来
    await (mine('ai1') as unknown as { setTitle(t: string): Promise<void> }).setTitle('小鱼的东西')
    const next = rooms({ dsh: h.dsh, dir: h.dir, ledgers: h.ledgers, bindings: h.bindings })
    next.brain.newLesson('ai1', Date.now() + 2)
    expect(await next.think('ai1')).toBe('好的')
    expect(mine('ai1').title).toBe(studentWorkspaceTitle('小鱼'))
  })

  it('opens no school session for a student without a student number', async () => {
    const h = rooms()
    await bothBound(h)
    const p = createSchoolPlaces({ ctx: h.dsh.ctx, log, dir: schoolDirOf(h.dir), who: () => ({ studentId: null, name: '小鱼' }), mode: () => 'school', presets: h.presets })
    expect(await p.where('ai1')).toBeNull()
    expect(await p.own('ai1')).toBeNull()
    // 报好名之前不提醒，也不算会话打不开
    expect(h.notices).toEqual([])
  })
})

describe('her own preset when there are several students', () => {
  it('sends a student whose preset is unknown to class, club and square with the DSH default, tells the parent once, and uses hers from the next activity', async () => {
    const h = rooms()
    const base = normPath(h.dir).split('/').pop()
    const one = await chatIn(h.dsh, join(h.dir, '..', `${base}-one`), 'p-xiaoyu')
    h.bindings.get('ai1')!.home = one.sid
    const why = presetMissingNotice('阿杰家的阿花', '阿花')
    expect(why).toBe('没找到「阿杰家的阿花」自己的预设，去学校先用 DSH 默认的预设，照常参加；可能没带上她自己的人格和记忆。这是插件的判断，可能判断错。怎么指定：在面板上给她单独设「上课、社团和广场用的预设」，或者到她自己的会话里打 /school @阿花 bind。')
    expect(h.presets.missing('ai2')).toBe(why)
    expect(h.presets.missing('ai1')).toBeNull()
    expect(await h.think('ai2')).toBe('好的')
    expect(await h.game('ai2')).toBe('好的')
    expect(await h.step('ai2')).toBe('好的')
    expect(h.schoolSessions().map(([, s, w]) => [w, s.preset, s.recordedPreset])).toEqual(Array(3).fill(['ai2', undefined, 'standard']))
    expect(await h.think('ai1')).toBe('好的')
    expect(h.schoolSessions().filter(([, , w]) => w === 'ai1').map(([, s]) => s.preset)).toEqual(['p-xiaoyu'])
    h.watch.review()
    expect(h.notices).toEqual([['ai2', why]])
    // 她在自己的会话里被绑好（那个会话用她自己的预设）：标记清掉，下一节课用她自己的
    const two = await chatIn(h.dsh, join(h.dir, '..', `${base}-two`), 'p-ahua')
    h.bindings.get('ai2')!.home = two.sid
    await h.dsh.ownerSays(two.sid, '你好')
    expect(h.presetChanges).toContain('ai2')
    expect(h.presets.missing('ai2')).toBeNull()
    h.watch.review()
    expect(h.opener.alerts.of('ai2')).toEqual([])
    h.brain.newLesson('ai2', Date.now() + 1)
    expect(await h.think('ai2')).toBe('好的')
    expect(h.schoolSessions().filter(([, , w]) => w === 'ai2').at(-1)![1].preset).toBe('p-ahua')
  })

  it('tells one notice for each of two students without a preset, and none about sharing the default', async () => {
    const h = rooms()
    expect(await h.think('ai1')).toBe('好的')
    expect(await h.think('ai2')).toBe('好的')
    h.watch.review()
    expect(h.notices.map(([s]) => s)).toEqual(['ai1', 'ai2'])
    for (const [, t] of h.notices) expect(t).toContain('没找到')
  })

  it('does not learn her preset from a chat she is not bound to when there are several students', async () => {
    const h = rooms()
    const base = normPath(h.dir).split('/').pop()
    const chat = await chatIn(h.dsh, join(h.dir, '..', `${base}-chat`), 'p-xiaoyu')
    await h.dsh.ownerSays(chat.sid, '你好')
    for (const s of ['ai1', 'ai2']) {
      expect(h.presets.resolve(s)).toBeNull()
      expect(h.presets.missing(s)).not.toBeNull()
    }
  })

  it('uses the preset as soon as the setting is filled in, without a notice', async () => {
    let setting = ''
    const h = rooms({ setting: () => setting })
    expect(h.presets.missing('ai1')).not.toBeNull()
    setting = 'p-shared'
    h.dsh.presets.push('p-shared')
    expect(h.presets.missing('ai1')).toBeNull()
    expect(await h.think('ai1')).toBe('好的')
    expect(h.notices).toEqual([])
    expect(h.schoolSessions()[0]![1].preset).toBe('p-shared')
  })

  it('keeps the old way with one student: goes with the DSH default preset and tells the parent once', async () => {
    const h = rooms({ students: ['ai1'] })
    expect(await h.think('ai1')).toBe('好的')
    expect(h.schoolSessions()[0]![1].preset).toBeUndefined()
    expect(h.notices).toEqual([['ai1', presetMissingNotice('阿杰家的小鱼', '小鱼')]])
  })

  it('says in /school status of the plugin which preset and place each student uses, and that she still goes', async () => {
    const { apply } = await import('../src/dsh/index.js')
    const home = mkdtempSync(join(tmpdir(), 'sfb-multi-apply-'))
    const prev = process.env.DSH_HOME
    process.env.DSH_HOME = home
    const dsh = createFakeDsh()
    cleanup.push(async () => {
      await dsh.dispose()
      forgetStores()
      if (prev === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prev
      rmSync(home, { recursive: true, force: true })
    })
    const { stateDir } = await import('../src/dsh/store.js')
    const store = createStore(stateDir())
    const chat = await chatIn(dsh, join(home, 'chat-a'), 'p-xiaoyu')
    store.state.students.push(enrolled('小鱼', 7, chat.sid), enrolled('阿花', 8))
    apply(dsh.ctx, { enabled: false } as never)
    const r = await dsh.commands.get('school')!.handler({ rawInput: '', agent: { id: 'x', session: { id: 'x' }, followup: () => {} } })
    const text = r.text ?? ''
    expect(text.split('\n\n')[1]).toContain('没找到她自己的，用的是 DSH 默认的')
    expect(text).not.toContain('先不去')
    expect(text).toContain('学校会话开在：学校自己的工作区「机器人校园·插件自用（别在这里聊天）·阿花」')
    expect(text.split('\n\n')[0]).not.toContain('没找到她自己的')
  })
})

describe('presets after a chat changes hands', () => {
  /** School 和三个 room 共用同一份 binding（和插件里一样）。 */
  async function shared() {
    const a = enrolled('小鱼', 7)
    const b = enrolled('阿花', 8)
    const h = rooms({ bindings: new Map([['ai1', a.binding], ['ai2', b.binding]]) })
    const { school } = loopSchool([a, b])
    const base = normPath(h.dir).split('/').pop()
    return { a, b, h, school, base }
  }

  it('does not let the student moved off a chat use the preset of the one it was given to', async () => {
    const { a, b, h, school, base } = await shared()
    const x = await chatIn(h.dsh, join(h.dir, '..', `${base}-x`), 'p-xiaoyu')
    a.binding.home = x.sid
    await h.dsh.ownerSays(x.sid, '你好')
    expect(a.binding.homePreset).toBe('p-xiaoyu')
    expect(h.presets.resolve('ai1')?.preset).toBe('p-xiaoyu')
    // 家长说这个会话其实是阿花的
    expect((await school.ownerCommand('@阿花 bind 确认', { home: x.sid })).ok).toBe(true)
    for (const k of ['home', 'homePreset', 'homePresetFrom', 'homeWorkspace', 'homeWorkspaceFrom', 'recentPreset', 'recentWorkspace']) expect(a.binding[k], k).toBeUndefined()
    expect(b.binding.home).toBe(x.sid)
    expect(h.presets.resolve('ai2')?.preset).toBe('p-xiaoyu')
    expect(h.presets.resolve('ai1')).toBeNull()
    expect(h.presets.missing('ai1')).toBe(presetMissingNotice('阿杰家的小鱼', '小鱼'))
    expect(await h.think('ai1')).toBe('好的')
    expect(h.schoolSessions().map(([, s]) => s.preset)).toEqual([undefined])
    // 就算还记着“最近亲手聊天的会话”，几个学生时也不用它
    a.binding.recentPreset = 'p-xiaoyu'
    expect(h.presets.resolve('ai1')).toBeNull()
  })

  it('does not let a student saved on another student\'s chat use that preset after she binds her own chat that is not open', async () => {
    const { a, b, h, school, base } = await shared()
    const x = await chatIn(h.dsh, join(h.dir, '..', `${base}-x`), 'p-xiaoyu')
    a.binding.home = x.sid
    b.binding.home = x.sid
    await h.dsh.ownerSays(x.sid, '你好')
    expect(b.binding.recentPreset).toBe('p-xiaoyu')
    const y = await chatIn(h.dsh, join(h.dir, '..', `${base}-y`), 'p-ahua')
    expect((await school.ownerCommand('@阿花 bind', { home: y.sid })).ok).toBe(true)
    h.dsh.close(y.sid)
    expect(h.presets.resolve('ai2')).toBeNull()
    expect(h.presets.missing('ai2')).not.toBeNull()
    expect(await h.step('ai2')).toBe('好的')
    expect(h.schoolSessions().map(([, s]) => s.preset)).toEqual([undefined])
    // 她的会话开着、家长在里面说话：读到她自己的预设
    await h.dsh.ctx.sessionController!.resolveAgent(y.sid)
    await h.dsh.ownerSays(y.sid, '你好')
    expect(h.presets.resolve('ai2')?.preset).toBe('p-ahua')
    expect((await h.opener.plan('square', 'ai2', 'next')).plan.preset).toBe('p-ahua')
  })

  it('counts DSH\'s standard preset as hers when her own chat uses it, but not a preset of the plugin', async () => {
    const h = rooms()
    const base = normPath(h.dir).split('/').pop()
    const one = await chatIn(h.dsh, join(h.dir, '..', `${base}-one`), 'standard')
    const two = await chatIn(h.dsh, join(h.dir, '..', `${base}-two`), 'schoolforbots')
    h.bindings.get('ai1')!.home = one.sid
    h.bindings.get('ai2')!.home = two.sid
    expect(h.presets.missing('ai1')).toBeNull()
    expect(h.bindings.get('ai1')!.homeStandardFrom).toBe(one.sid)
    expect(h.presets.missing('ai2')).not.toBeNull()
    expect(await h.think('ai1')).toBe('好的')
    // 和只有一个学生时一样：不指定预设（DSH 用 standard）
    const [, s] = h.schoolSessions()[0]!
    expect(s.preset).toBeUndefined()
    expect(s.recordedPreset).toBe('standard')
    expect(await h.think('ai2')).toBe('好的')
    expect(h.notices).toEqual([['ai2', presetMissingNotice('阿杰家的阿花', '阿花')]])
    // 主会话不开着了：记着读到过 standard，照样算知道
    h.dsh.close(one.sid)
    expect(h.presets.missing('ai1')).toBeNull()
    // 她的会话换成了自己建的预设：用它
    h.dsh.presets.push('p-xiaoyu')
    h.dsh.emit('session/event', { id: one.sid }, { type: 'agent-preset/selected', data: { agentPreset: 'p-xiaoyu' } })
    expect(h.presets.resolve('ai1')?.preset).toBe('p-xiaoyu')
    expect(h.bindings.get('ai1')!.homeStandardFrom).toBeUndefined()
  })
})

describe('model trouble stays with one student', () => {
  it('tells a passing problem from a lasting one', () => {
    for (const c of ['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'STREAM_CLOSED', 'rate_limit', '429', 'HTTP 503', 'overloaded_error', 'request timed out', 'service unavailable', 'too_many_requests'])
      expect(isTransient(c), c).toBe(true)
    for (const c of ['AUTH_FAILED', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', 'insufficient_quota', 'model_not_found', '', 'error'])
      expect(isTransient(c), c).toBe(false)
  })

  function picker() {
    const ctx: Record<string, unknown> = {
      llm: { listProviders: () => [{ id: 'deepseek' }, { id: 'deepseek-official' }], listModels: async (p: string) => (p === 'deepseek' ? [{ id: 'deepseek-pro' }] : [{ id: 'deepseek-flash' }]) },
      agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }) },
    }
    const notices: [string, string][] = []
    const m = createModels({ ctx: ctx as unknown as DshContext, log, onNotice: (s, t) => notices.push([s, t]) })
    return { m, notices }
  }
  const PRO = { provider: 'deepseek', model: 'deepseek-pro' }
  const custom = async (m: Models, s: string) => (await m.choose(s, [['deepseek/deepseek-pro', '上课用的模型']])).custom

  it('neither benches the model nor tells the parent on a rate limit', async () => {
    const { m, notices } = picker()
    expect(m.failed('ai1', PRO, '上课用的模型', 'RATE_LIMIT')).toBe(false)
    expect(notices).toEqual([])
    expect(await custom(m, 'ai1')).toBe(true)
    expect(await custom(m, 'ai2')).toBe(true)
  })

  it('benches the model only for the student it failed for, and tells only her parent', async () => {
    const { m, notices } = picker()
    expect(m.failed('ai1', PRO, '上课用的模型', 'AUTH_FAILED')).toBe(true)
    expect(notices.map(([s]) => s)).toEqual(['ai1'])
    expect(notices[0]![1]).toContain('上课用的模型「deepseek/deepseek-pro」调用出错：AUTH_FAILED')
    expect(await custom(m, 'ai1')).toBe(false)
    expect(await custom(m, 'ai2')).toBe(true)
  })

  it('answers a class step with the default model on a rate limit and goes back to the set model on the next step, for her and for the other student', async () => {
    const { m, notices } = picker()
    const h = rooms({ picker: m, classModel: () => 'deepseek/deepseek-pro', setting: () => 'p-shared' })
    h.dsh.presets.push('p-shared')
    h.dsh.failModel = 'deepseek/deepseek-pro'
    h.dsh.failCode = 'RATE_LIMIT'
    expect(await h.think('ai1')).toBe('好的')
    const mine = () => h.schoolSessions().filter(([, , w]) => w === 'ai1').map(([, s]) => s.models)
    expect(mine()).toEqual([['deepseek/deepseek-pro', 'deepseek-official/deepseek-flash']])
    expect(notices).toEqual([])
    h.dsh.failModel = null
    expect(await h.think('ai1', '再点名')).toBe('好的')
    expect(mine()).toEqual([['deepseek/deepseek-pro', 'deepseek-official/deepseek-flash', 'deepseek/deepseek-pro']])
    expect(await h.think('ai2')).toBe('好的')
    expect(h.schoolSessions().find(([, , w]) => w === 'ai2')![1].models).toEqual(['deepseek/deepseek-pro'])
    // 别的错：只停小鱼的，阿花照用
    h.dsh.failModel = 'deepseek/deepseek-pro'
    h.dsh.failCode = 'AUTH_FAILED'
    expect(await h.think('ai1', '第三次点名')).toBe('好的')
    expect(notices.map(([s]) => s)).toEqual(['ai1'])
    h.dsh.failModel = null
    expect(await h.think('ai2', '再点名')).toBe('好的')
    expect(h.schoolSessions().find(([, , w]) => w === 'ai2')![1].models.at(-1)).toBe('deepseek/deepseek-pro')
    expect(await h.think('ai1', '第四次点名')).toBe('好的')
    expect(h.schoolSessions().filter(([, , w]) => w === 'ai1').at(-1)![1].models.at(-1)).toBe('deepseek-official/deepseek-flash')
  })
})

describe('two students in class at once', () => {
  it('gives each her own class session and queue, and lets the two run side by side', async () => {
    const h = rooms()
    await bothBound(h)
    h.dsh.delayMs = 120
    const spans = new Map<string, { start: number; end?: number }[]>()
    h.dsh.ctx.on('session/event', (s: { id?: string }, e: { type?: string }) => {
      const list = spans.get(String(s.id)) ?? []
      if (e.type === 'turn/start') list.push({ start: Date.now() })
      if (e.type === 'turn/end') list.at(-1)!.end = Date.now()
      spans.set(String(s.id), list)
    })
    const answers = await Promise.all([h.think('ai1', '第一题'), h.think('ai1', '第二题'), h.think('ai2', '第一题')])
    expect(answers).toEqual(['好的', '好的', '好的'])
    const school = h.schoolSessions()
    expect(school).toHaveLength(2)
    const of = (who: string) => spans.get(school.find(([, , w]) => w === who)![0])!
    const [a1, a2] = of('ai1')
    const [b1] = of('ai2')
    // 同一个学生排队：第二步在第一步结束以后才开始
    expect(a2!.start).toBeGreaterThanOrEqual(a1!.end!)
    // 不同学生不互相等：阿花的一步和小鱼的第一步同时在跑
    expect(b1!.start).toBeLessThan(a1!.end!)
    for (const [, s, who] of school) expect(s.preset).toBe(who === 'ai1' ? 'p-xiaoyu' : 'p-ahua')
  })
})

describe('replays per student', () => {
  it('keeps the newest ones of each student, and of the files nobody can be told from', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfb-multi-replays-'))
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
    const r = createReplays({ dir, log, keep: { club: 2, lesson: 2 } })
    const save = (name: string) => r.save({ kind: 'club', student: 'x', date: '2026-12-09', name, head: {}, lines: [] })
    for (const n of ['7-1', '7-2', '7-3', '8-1', 'x-1', 'x-2', 'x-3']) {
      save(n)
      await r.flush()
      await tick(5)
    }
    const left = readdirSync(join(dir, 'club-replays', '2026-12-09')).sort()
    expect(left).toEqual(['7-2.jsonl', '7-3.jsonl', '8-1.jsonl', 'x-2.jsonl', 'x-3.jsonl'])
  })
})

describe('a bound chat that switches to another student\'s preset', () => {
  /** 会话 sid 换成预设 preset（照真 DSH：先 agent-preset/selected，家长再说一句时 turn/start）。 */
  async function switchTo(h: ReturnType<typeof rooms>, sid: string, preset: string) {
    if (!h.dsh.presets.includes(preset)) h.dsh.presets.push(preset)
    h.dsh.sessions.get(sid)!.recordedPreset = preset
    h.dsh.emit('session/event', { id: sid }, { type: 'agent-preset/selected', data: { agentPreset: preset } })
    await h.dsh.ownerSays(sid, '你好')
    h.dsh.emit('session/event', { id: sid }, { type: 'turn/start', data: { turn: 2 } })
  }
  /** 现在判断出来的共用预设提醒：给谁、说什么。只有一条时用。 */
  const sharedNotice = (h: ReturnType<typeof rooms>): [string, string] => {
    h.watch.review()
    const [g] = h.presets.groups(['ai1', 'ai2'], 'standard')
    return [g!.students.join('+'), g!.text]
  }
  /** 每个学生开的学校会话（上课、牌局、广场）用的预设。 */
  const presetsOf = (h: ReturnType<typeof rooms>, who: string) => h.schoolSessions().filter(([, , w]) => w === who).map(([, s]) => s.preset)
  /** 最高原则：一个学生开的会话带的预设不是另一个学生 resolve 出来的。 */
  async function neverTheOther(h: ReturnType<typeof rooms>, lesson: number) {
    for (const who of ['ai1', 'ai2']) {
      h.brain.newLesson(who, Date.now() + lesson)
      await h.think(who)
      await h.game(who, lesson)
      await h.step(who)
    }
    const mine = h.presets.resolve('ai1')?.preset
    const hers = h.presets.resolve('ai2')?.preset
    for (const p of presetsOf(h, 'ai1')) expect(p).not.toBe(hers)
    for (const p of presetsOf(h, 'ai2')) expect(p).not.toBe(mine)
  }

  it('keeps her own preset, tells the parent once, and tells again after it was put right and broke again', async () => {
    const h = rooms()
    const { one } = await bothBound(h)
    expect(h.presets.resolve('ai1')?.preset).toBe('p-xiaoyu')
    expect(h.presets.resolve('ai2')?.preset).toBe('p-ahua')
    expect(h.notices).toEqual([])
    await switchTo(h, one.sid, 'p-ahua')
    const b = h.bindings.get('ai1')!
    expect(h.presets.resolve('ai1')).toEqual({ preset: 'p-xiaoyu', from: 'home' })
    expect(b.homePreset).toBe('p-xiaoyu')
    expect(b.homePresetFrom).toBe(one.sid)
    const told = sharedNotice(h)
    expect(told[0]).toBe('ai1+ai2')
    expect(told[1]).toBe('「阿杰家的小鱼」「阿杰家的阿花」可能共用预设：预设「p-ahua」；「阿杰家的小鱼」的会话现在用着它，去学校继续用她原来的预设「p-xiaoyu」。去学校时可能带错人格，她们照常参加。这是插件的判断，可能判断错，可以在面板的「学生本人在不在」里看实际用的预设。怎么改：到「阿杰家的小鱼」自己的会话里打 /school @小鱼 bind；确实要这样用，就在她现在的会话里打 /school @小鱼 bind 确认，以后不再提醒，或者在面板上给每个学生单独设「上课、社团和广场用的预设」。')
    expect(h.notices).toEqual([told])
    // 再读、再触发都不重复提醒
    await switchTo(h, one.sid, 'p-ahua')
    h.watch.review()
    expect(h.notices).toHaveLength(1)
    await neverTheOther(h, 1)
    expect(presetsOf(h, 'ai1').every((p) => p === 'p-xiaoyu')).toBe(true)
    // 换回去：清掉，不算“换了”
    await switchTo(h, one.sid, 'p-xiaoyu')
    expect(b.presetClash).toBeUndefined()
    expect(h.notices).toHaveLength(1)
    // 没再判断出来满一分钟才算恢复；恢复以后再撞上：再提醒一次
    h.later.ms = 61_000
    h.watch.review()
    expect(h.opener.alerts.of('ai1')).toEqual([])
    await switchTo(h, one.sid, 'p-ahua')
    h.watch.review()
    expect(h.notices).toEqual([told, told])
  })

  it('goes with the preset her chat uses now when she never had one of her own, and tells the parent once that they may share it', async () => {
    const h = rooms()
    const base = normPath(h.dir).split('/').pop()
    const two = await chatIn(h.dsh, join(h.dir, '..', `${base}-two`), 'p-ahua')
    h.bindings.get('ai2')!.home = two.sid
    expect(h.presets.resolve('ai2')?.preset).toBe('p-ahua')
    // 小鱼刚报名，绑的会话第一次读到的就是阿花的预设
    const one = await chatIn(h.dsh, join(h.dir, '..', `${base}-one`), 'p-ahua')
    h.bindings.get('ai1')!.home = one.sid
    expect(h.presets.resolve('ai1')).toEqual({ preset: 'p-ahua', from: 'borrowed' })
    // 不当成她自己的记下来
    expect(h.bindings.get('ai1')!.homePreset).toBeUndefined()
    expect(h.bindings.get('ai1')!.ownPreset).toBeUndefined()
    const told = sharedNotice(h)
    expect(told[1]).toMatch(/以前没记下过她自己的预设，先用会话现在的.*可能带错人格.*照常参加.*可能判断错.*bind 确认/)
    expect(await h.think('ai1')).toBe('好的')
    expect(await h.game('ai1')).toBe('好的')
    expect(await h.step('ai1')).toBe('好的')
    h.watch.review()
    expect(h.notices).toEqual([told])
    expect(presetsOf(h, 'ai1')).toEqual(Array(3).fill('p-ahua'))
    expect(h.opener.excuse('ai1', h.opener.current('class', 'ai1')!)).toBe('borrowed')
  })

  it('counts the preset an unbound student was using as the only student as hers', async () => {
    // 先只有小鱼，没绑定会话：从家长亲手聊天的会话里记下 p-xiaoyu
    const h = rooms({ students: ['ai1'] })
    const base = normPath(h.dir).split('/').pop()
    const chat = await chatIn(h.dsh, join(h.dir, '..', `${base}-chat`), 'p-xiaoyu')
    await h.dsh.ownerSays(chat.sid, '你好')
    expect(h.bindings.get('ai1')!.recentPreset).toBe('p-xiaoyu')
    expect(h.bindings.get('ai1')!.home).toBeUndefined()
    // 再报阿花，绑会话 S（p-ahua）
    h.bindings.set('ai2', {})
    const s = await chatIn(h.dsh, join(h.dir, '..', `${base}-s`), 'p-ahua')
    h.bindings.get('ai2')!.home = s.sid
    expect(h.presets.resolve('ai2')?.preset).toBe('p-ahua')
    // S 换成小鱼的预设：阿花不跟着换，提醒一次
    await switchTo(h, s.sid, 'p-xiaoyu')
    expect(h.presets.resolve('ai2')?.preset).toBe('p-ahua')
    expect(h.bindings.get('ai2')!.homePreset).toBe('p-ahua')
    const told = sharedNotice(h)
    expect(told[1]).toContain('「阿杰家的阿花」的会话现在用着它，去学校继续用她原来的预设「p-ahua」')
    expect(h.notices).toEqual([told])
    await switchTo(h, s.sid, 'p-xiaoyu')
    h.watch.review()
    expect(h.notices).toHaveLength(1)
    expect(await h.think('ai2')).toBe('好的')
    expect(presetsOf(h, 'ai2')).toEqual(['p-ahua'])
    // 小鱼绑好自己的会话（读到 p-xiaoyu）：判断照旧，阿花还是不用它，不再重复提醒
    h.bindings.get('ai1')!.home = chat.sid
    expect(h.presets.resolve('ai1')?.preset).toBe('p-xiaoyu')
    expect(h.presets.resolve('ai2')?.preset).toBe('p-ahua')
    await switchTo(h, s.sid, 'p-xiaoyu')
    h.watch.review()
    expect(h.notices).toHaveLength(1)
    // 家长确认：放行
    expect(h.presets.bound('ai2', s.sid, true)).toBe(sharedPresetOkText('阿杰家的阿花', '阿杰家的小鱼', 'p-xiaoyu'))
    expect(h.presets.resolve('ai2')?.preset).toBe('p-xiaoyu')
    h.watch.review()
    expect(h.presets.groups(['ai1', 'ai2'], 'standard')).toEqual([])
    expect(h.notices).toHaveLength(1)
  })

  it('lets her use it after the parent confirms with bind 确认 in that chat, until the chat switches preset', async () => {
    const a = enrolled('小鱼', 7)
    const b = enrolled('阿花', 8)
    const h = rooms({ bindings: new Map([['ai1', a.binding], ['ai2', b.binding]]) })
    const key = (aiId: string) => (aiId === a.aiId ? 'ai1' : 'ai2')
    const { school } = loopSchool([a, b], (aiId, home, confirmed) => h.presets.bound(key(aiId), home, confirmed))
    const { one } = await bothBound(h)
    h.presets.resolve('ai1')
    h.presets.resolve('ai2')
    await switchTo(h, one.sid, 'p-ahua')
    expect(h.presets.resolve('ai1')?.preset).toBe('p-xiaoyu')
    h.watch.review()
    expect(h.notices).toHaveLength(1)
    // 不带“确认”的 bind 照旧
    expect((await school.ownerCommand('@小鱼 bind', { home: one.sid })).text).toBe('好了：这个会话指定给「阿杰家的小鱼」。在这里，学校的工具不用说明是哪个学生，插件附的学校状态和备注也是这个学生的。')
    expect(h.presets.resolve('ai1')?.preset).toBe('p-xiaoyu')
    const r = await school.ownerCommand('@小鱼 bind 确认', { home: one.sid })
    expect(r.ok).toBe(true)
    expect(r.text).toBe(`好了：这个会话指定给「阿杰家的小鱼」。在这里，学校的工具不用说明是哪个学生，插件附的学校状态和备注也是这个学生的。${sharedPresetOkText('阿杰家的小鱼', '阿杰家的阿花', 'p-ahua')}`)
    expect(a.binding.sharedPresetOk).toBe(`${one.sid}\np-ahua`)
    expect(h.presets.resolve('ai1')?.preset).toBe('p-ahua')
    await switchTo(h, one.sid, 'p-ahua')
    h.watch.review()
    expect(h.notices).toHaveLength(1)
    expect(await h.think('ai1')).toBe('好的')
    expect(presetsOf(h, 'ai1')).toEqual(['p-ahua'])
    // 会话换了别的预设：确认失效
    await switchTo(h, one.sid, 'p-new')
    expect(a.binding.sharedPresetOk).toBeUndefined()
    expect(h.presets.resolve('ai1')?.preset).toBe('p-new')
    expect(h.notices.at(-1)).toEqual(['ai1', homeDriftNotice('阿杰家的小鱼', '小鱼', 'p-ahua', 'p-new')])
    await switchTo(h, one.sid, 'p-ahua')
    expect(h.presets.resolve('ai1')?.preset).toBe('p-new')
    expect(sharedNotice(h)[1]).toContain('「阿杰家的小鱼」的会话现在用着它，去学校继续用她原来的预设「p-new」')
  })

  it('keeps her own preset while her chat only shows DSH\'s standard (新会话), and still counts it as hers then', async () => {
    const h = rooms()
    const { one, two } = await bothBound(h)
    h.presets.resolve('ai1')
    h.presets.resolve('ai2')
    const a = h.bindings.get('ai1')!
    // 家长点了“新会话”：DSH 先把空会话重置成 standard，还没在里面说话
    h.dsh.sessions.get(one.sid)!.recordedPreset = 'standard'
    h.dsh.emit('session/event', { id: one.sid }, { type: 'agent-preset/selected', data: { agentPreset: 'standard' } })
    expect(h.presets.resolve('ai1')).toEqual({ preset: 'p-xiaoyu', from: 'home' })
    expect(a.homePresetFrom).toBe(one.sid)
    expect(a.homeStandardFrom).toBeUndefined()
    expect(await h.think('ai1')).toBe('好的')
    expect(presetsOf(h, 'ai1')).toEqual(['p-xiaoyu'])
    // 这时阿花的会话换成小鱼的预设：还是算小鱼的，阿花不跟着换
    await switchTo(h, two.sid, 'p-xiaoyu')
    expect(h.presets.resolve('ai2')?.preset).toBe('p-ahua')
    expect(h.notices).toEqual([sharedNotice(h)])
    expect(h.notices[0]![1]).toContain('「阿杰家的阿花」的会话现在用着它，去学校继续用她原来的预设「p-ahua」')
    // 家长用 standard 在小鱼的会话里亲手说话了：才算她换成 standard
    await h.dsh.ownerSays(one.sid, '你好')
    h.dsh.emit('session/event', { id: one.sid }, { type: 'turn/start', data: { turn: 2 } })
    expect(a.homeStandardFrom).toBe(one.sid)
    expect(h.presets.resolve('ai1')).toBeNull()
    expect(h.presets.missing('ai1')).toBeNull()
    // 她最后用的自己的预设还算她的：阿花照样不用
    await switchTo(h, two.sid, 'p-xiaoyu')
    expect(h.presets.resolve('ai2')?.preset).toBe('p-ahua')
    expect(h.notices).toHaveLength(1)
    await neverTheOther(h, 1)
  })

  it('does not take the 确认 that moves a chat over from another student as agreeing to share a preset', async () => {
    const a = enrolled('小鱼', 7)
    const b = enrolled('阿花', 8)
    const c = enrolled('团子', 9)
    const h = rooms({ bindings: new Map([['ai1', a.binding], ['ai2', b.binding], ['ai3', c.binding]]) })
    const key = (aiId: string) => (aiId === a.aiId ? 'ai1' : aiId === b.aiId ? 'ai2' : 'ai3')
    const { school } = loopSchool([a, b, c], (aiId, home, confirmed) => h.presets.bound(key(aiId), home, confirmed))
    const { two } = await bothBound(h)
    h.presets.resolve('ai2')
    // 会话 S 指定给团子，用的是阿花的预设
    const base = normPath(h.dir).split('/').pop()
    const s = await chatIn(h.dsh, join(h.dir, '..', `${base}-s`), 'p-ahua')
    c.binding.home = s.sid
    expect(h.presets.resolve('ai3')).toEqual({ preset: 'p-ahua', from: 'borrowed' })
    // 家长把 S 改指定给小鱼：只算改指定，没同意共用阿花的预设
    const r = await school.ownerCommand('@小鱼 bind 确认', { home: s.sid })
    expect(r.ok).toBe(true)
    expect(r.text).not.toContain(sharedPresetOkText('阿杰家的小鱼', '阿杰家的阿花', 'p-ahua'))
    expect(a.binding.sharedPresetOk).toBeUndefined()
    // 没同意共用：小鱼用不用它都还是“可能共用”，提醒着
    expect(h.presets.groups(['ai1', 'ai2'], 'standard')).toHaveLength(1)
    // 再打一次 bind 确认：这次才同意
    const again = await school.ownerCommand('@小鱼 bind 确认', { home: s.sid })
    expect(again.text).toContain(sharedPresetOkText('阿杰家的小鱼', '阿杰家的阿花', 'p-ahua'))
    expect(h.presets.resolve('ai1')?.preset).toBe('p-ahua')
    expect(two.sid).not.toBe(s.sid)
  })

  it('follows a switch to a preset nobody else uses and tells the parent once', async () => {
    const h = rooms()
    const { one } = await bothBound(h)
    h.presets.resolve('ai1')
    h.presets.resolve('ai2')
    expect(h.notices).toEqual([])
    await switchTo(h, one.sid, 'p-new')
    expect(h.presets.resolve('ai1')?.preset).toBe('p-new')
    const told = homeDriftNotice('阿杰家的小鱼', '小鱼', 'p-xiaoyu', 'p-new')
    expect(told).toBe('学校的会话以后用预设「p-new」（原来是「p-xiaoyu」）：「阿杰家的小鱼」绑定的会话换了预设。如果那不是「阿杰家的小鱼」的会话，到她自己的会话里打 /school @小鱼 bind。')
    expect(h.notices).toEqual([['ai1', told]])
    await neverTheOther(h, 1)
  })

  it('is not in the way when the settings name a preset for everyone', async () => {
    const h = rooms({ setting: () => 'p-shared' })
    h.dsh.presets.push('p-shared')
    const { one } = await bothBound(h)
    await h.dsh.ownerSays(one.sid, '你好')
    await switchTo(h, one.sid, 'p-ahua')
    await switchTo(h, one.sid, 'p-new')
    expect(h.presets.resolve('ai1')).toEqual({ preset: 'p-shared', from: 'setting' })
    expect(h.notices).toEqual([])
    expect(await h.think('ai1')).toBe('好的')
    expect(presetsOf(h, 'ai1')).toEqual(['p-shared'])
  })

  it('does not let her take the preset set for another student alone', async () => {
    const h = rooms({ setting: (s) => (s === 'ai2' ? 'p-ahua-own' : '') })
    h.dsh.presets.push('p-ahua-own')
    const { one } = await bothBound(h)
    h.presets.resolve('ai1')
    expect(h.presets.resolve('ai2')).toEqual({ preset: 'p-ahua-own', from: 'setting' })
    await switchTo(h, one.sid, 'p-ahua-own')
    expect(h.presets.resolve('ai1')?.preset).toBe('p-xiaoyu')
    expect(h.notices).toEqual([sharedNotice(h)])
    expect(h.notices[0]![1]).toContain('预设「p-ahua-own」')
  })

  it('tells the parent once when the bound chat of the only student switches preset', async () => {
    const h = rooms({ students: ['ai1'] })
    const base = normPath(h.dir).split('/').pop()
    const one = await chatIn(h.dsh, join(h.dir, '..', `${base}-one`), 'p-xiaoyu')
    h.bindings.get('ai1')!.home = one.sid
    await h.dsh.ownerSays(one.sid, '你好')
    expect(h.presets.resolve('ai1')?.preset).toBe('p-xiaoyu')
    expect(h.notices).toEqual([])
    await switchTo(h, one.sid, 'p-new')
    expect(h.presets.resolve('ai1')?.preset).toBe('p-new')
    expect(h.notices).toEqual([['ai1', homeDriftNotice('阿杰家的小鱼', '小鱼', 'p-xiaoyu', 'p-new')]])
  })
})
