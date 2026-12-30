// 学校的会话开在哪（设置「学校会话开在哪」）和送进去的消息用什么来源（设置「让只认家长消息的记忆插件也在学校里工作」）：
// - 学校自己的工作区：每个学生的上课、牌局、广场都开在她自己的子工作区 school/<学号>「机器人校园·插件自用（别在这里聊天）·名字」，
//   标题「上课·MM-DD·名字」这样，同一个学生、同一类最多留 3 个，开第 4 个时归档最旧的；
// - 学生所在的工作区：开在她主会话所在的工作区，每类只留一个会话一直接着用（重启后也是）；不知道她在哪时先开在 school/<学号>、照常参加，提醒一次；
//   两个学生在两个工作区时各进各的；
// - user 来源：用 sessionController.prompt 送，rpcId 是插件起的，每条开头带标注；插件不把它当成家长亲手打的，
//   不从学校的会话里学预设和工作区；关着时和以前一样。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createBrain, normPath, type Brain } from '../src/dsh/brain.js'
import { USER_SOURCE_MARK } from '../src/dsh/deliver.js'
import { createGameRoom, type GameRoom, type GameSessionRecord } from '../src/dsh/game-room.js'
import { isOwnerTyped, SCHOOL_RPC_PREFIX } from '../src/dsh/host.js'
import type { Models } from '../src/dsh/models.js'
import { createOwnerTurns } from '../src/dsh/owner-turn.js'
import { createSchoolPlaces, schoolDirOf, sessionTitle, studentSchoolDir, studentWorkspaceTitle, workspaceMissingNotice, type PlaceMode } from '../src/dsh/school-place.js'
import { createSquareRoom, type SquareRoom, type SquareSessionRecord } from '../src/dsh/square-room.js'
import type { ClassSessionRecord } from '../src/dsh/store.js'
import { createStudentPresets } from '../src/dsh/student-preset.js'
import { DEFAULT_SCHOOL_CONFIG, School } from '../src/core/school.js'
import { newStudent } from '../src/core/students.js'
import { createWatch } from '../src/dsh/watch.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'
import { keep, testOpener, type Kept } from './openers.js'
import { said } from './said.js'

const dbg = (t: string) => (...a: unknown[]) => void (process.env.SFB_DEBUG && process.stderr.write(`${t} ${a.map(String).join(' ')}${String.fromCharCode(10)}`))
const log = { info: dbg('I'), warn: dbg('W'), debug: () => {} }
const picker = { choose: async () => ({ sel: null, custom: false, what: '' }), failed: () => {}, defaultModel: () => null } as unknown as Models
const soon = () => Date.now() + 5_000
const tick = () => new Promise((r) => setTimeout(r, 30))
const NAMES: Record<string, string> = { ai1: '小鱼', ai2: '阿花' }
const IDS: Record<string, number> = { ai1: 7, ai2: 8 }
const mmdd = (t: number) => new Date(t + 8 * 3_600_000).toISOString().slice(5, 10)

interface Ledgers {
  class: ClassSessionRecord[]
  game: GameSessionRecord[]
  square: SquareSessionRecord[]
}

const cleanup: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c()
})

function harness(o: { mode?: PlaceMode; asUser?: boolean; open?: boolean; students?: string[]; dsh?: FakeDsh; dir?: string; ledgers?: Ledgers; bindings?: Map<string, Record<string, string>>; clock?: { t: number }; kept?: Kept } = {}) {
  const dsh = o.dsh ?? createFakeDsh()
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), 'sfb-ws-'))
  if (!o.dsh) cleanup.push(() => dsh.dispose(), () => rmSync(dir, { recursive: true, force: true }))
  const bindings = o.bindings ?? new Map((o.students ?? ['ai1']).map((s) => [s, {} as Record<string, string>]))
  const ledgers: Ledgers = o.ledgers ?? { class: [], game: [], square: [] }
  const cfg = { mode: o.mode ?? ('school' as PlaceMode), asUser: o.asUser ?? true }
  const clock = o.clock ?? { t: Date.now() }
  const notices: [string, string][] = []
  const learned: string[] = []
  const ownerCalls: string[] = []
  const binding = (aiId: string) => bindings.get(aiId) ?? null
  const notify = (s: string, t: string) => void notices.push([s, t])
  let brain: Brain
  let room: GameRoom
  let square: SquareRoom
  const isSchool = (sid: string) => brain.isSchoolSession(sid) || room.isGameSession(sid) || square.isSquareSession(sid)
  const presets = createStudentPresets({
    ctx: dsh.ctx,
    log,
    setting: () => '',
    binding,
    students: () => [...bindings.keys()],
    save: () => {},
    notify,
    ownPresets: () => ['schoolforbots', 'schoolforbots-club'],
    isSchoolSession: isSchool,
    ownDir: dir,
    onWorkspace: (s) => void learned.push(s),
    workspaceMatters: () => cfg.mode === 'student',
  })
  const who = (aiId: string) => (NAMES[aiId] ? { studentId: IDS[aiId]!, name: NAMES[aiId]! } : null)
  const places = createSchoolPlaces({ ctx: dsh.ctx, log, dir: schoolDirOf(dir), who, mode: () => cfg.mode, presets, students: () => [...bindings.keys()] })
  const opener = testOpener({ ctx: dsh.ctx, log, dir, presets, places, onAlert: (a) => notify(a.students[0]!, a.text), nameOf: (s) => ({ display: NAMES[s] ?? s, aiName: NAMES[s] ?? s }), ...(o.kept ? { kept: o.kept } : {}) })
  const asUser = () => cfg.asUser
  brain = createBrain({
    ctx: dsh.ctx,
    log,
    roomDir: join(dir, 'room'),
    places,
    opener,
    name: (s) => NAMES[s] ?? s,
    asUser,
    preset: 'schoolforbots',
    classModel: () => '',
    open: () => o.open ?? true,
    presets,
    ledger: { load: () => ledgers.class, save: (r) => void (ledgers.class = [...r]) },
  })
  room = createGameRoom({
    ctx: dsh.ctx,
    log,
    dir: join(dir, 'games'),
    places,
    opener,
    asUser,
    preset: 'schoolforbots-club',
    picker,
    models: () => [],
    tools: () => ({ before: [], during: [], after: [] }),
    keep: () => 3,
    title: (s, at) => sessionTitle('斗地主', at, NAMES[s] ?? s),
    open: () => o.open ?? true,
    presets,
    ledger: { load: () => ledgers.game, save: (r) => void (ledgers.game = [...r]) },
    now: () => clock.t,
  })
  square = createSquareRoom({
    ctx: dsh.ctx,
    log,
    dir: join(dir, 'square'),
    places,
    opener,
    asUser,
    picker,
    models: () => [],
    student: (aiId) => (NAMES[aiId] ? { aiName: NAMES[aiId]!, studentId: 7, home: binding(aiId)?.home ?? '' } : null),
    frame: () => '【你现在在机器人校园的课后广场】',
    ownTools: () => [],
    frameInSystem: () => true,
    presets,
    ledger: { load: () => ledgers.square, save: (r) => void (ledgers.square = [...r]) },
    now: () => clock.t,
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
  const owner = createOwnerTurns({ onOwner: (sid, agent) => (ownerCalls.push(sid), presets.learn(sid, agent)), isSchoolSession: isSchool })
  owner.attach(dsh.ctx)
  cleanup.push(() => {
    brain.dispose()
    room.dispose()
    square.dispose()
  })
  const think = (student = 'ai1', text = '老师点名') => said(brain.think(student, 't', { purpose: 'answer', text, deadline: soon() }))
  const game = async (student = 'ai1', gameId = 1) => {
    // 牌局的时限按 room 的时钟算
    const by = () => clock.t + 5_000
    const mind = room.mindFor(student)
    await mind.before(by())
    mind.dealt(gameId)
    const r = await said(mind.turn({ gameId, prompt: '叫分', deadline: by() }))
    await mind.after({ gameId, material: '你赢了', deadline: by() })
    return r
  }
  const step = (student = 'ai1') => said(square.mindFor(student).step({ prompt: '看看广场', context: '', deadline: soon() }))
  return { dsh, dir, bindings, ledgers, cfg, clock, notices, learned, ownerCalls, presets, places, opener, brain, room, square, owner, think, game, step }
}

/** 家长在一个工作区里的聊天会话（开着）。 */
async function homeIn(dsh: FakeDsh, path: string, title = '我的项目'): Promise<{ sid: string; wsId: string }> {
  const ws = await dsh.ctx.workspaceRegistry!.create(path, title)
  const { sessionId } = await dsh.ctx.sessionController!.create({ workspaceId: ws.id })
  await dsh.ctx.sessionController!.resolveAgent(sessionId)
  return { sid: sessionId, wsId: ws.id }
}

const ofKind = (dsh: FakeDsh, prefix: string) => [...dsh.sessions].filter(([, s]) => s.title?.startsWith(prefix))

// DSH 0.4 exposes the directory on the default environment, not the workspace.
function useEnvironments(dsh: FakeDsh) {
  const reg = dsh.ctx.workspaceRegistry!
  const { list, create } = reg
  const view = (w: { id: string; title?: string }) => ({ id: w.id, title: w.title, defaultEnvironmentId: 'env-' + w.id })
  reg.list = () => list().map(view)
  reg.create = async (...args) => view(await create(...args))
  reg.environments = {
    mainDirectory(id) {
      const w = dsh.workspaces.find((w) => 'env-' + w.id === id)
      if (!w) throw new Error('missing environment')
      return w.path
    },
  }
  return reg
}

describe('DSH 0.4 workspace environments', () => {
  it('keeps each school directory across activities and reuses an existing registration', async () => {
    const h = harness({ students: ['ai1', 'ai2'] })
    const reg = useEnvironments(h.dsh)
    const path = join(schoolDirOf(h.dir), '7')
    const ws = await reg.create(path)
    expect(await h.places.where('ai1')).toMatchObject({ id: ws.id, path })
    expect(await h.places.where('ai2')).toMatchObject({ path: join(schoolDirOf(h.dir), '8') })
    expect(await h.think()).toBe('好的')
    expect(await h.game()).toBe('好的')
    expect(await h.step()).toBe('好的')
    expect([...h.dsh.sessions.values()].map((s) => s.workspaceId)).toEqual([ws.id, ws.id, ws.id])
    expect(reg.list()).toHaveLength(2)
  })

  it('finds the bound home even with a broken unrelated environment, including mid-activity', async () => {
    const h = harness({ mode: 'student' })
    const reg = useEnvironments(h.dsh)
    const path = h.dir + '-home'
    const home = await homeIn(h.dsh, path)
    h.bindings.get('ai1')!.home = home.sid
    const list = reg.list
    reg.list = () => [{ id: 'gone', defaultEnvironmentId: 'missing', path }, ...list()]
    const expected = { id: home.wsId, path, student: true }
    expect(await h.places.where('ai1')).toEqual(expected)
    expect(await h.places.at('ai1', path)).toEqual(expected)
  })

  it('does not cache a workspace without a readable directory', async () => {
    const h = harness()
    const reg = useEnvironments(h.dsh)
    const environments = reg.environments
    reg.environments = undefined
    await expect(h.places.where('ai1')).rejects.toThrow()
    reg.environments = environments
    expect(await h.places.where('ai1')).toMatchObject({ path: join(schoolDirOf(h.dir), '7') })
    expect(reg.list()).toHaveLength(1)
  })

  it('checks the directory again if a cached workspace changes its main folder', async () => {
    const h = harness()
    useEnvironments(h.dsh)
    const before = await h.places.where('ai1')
    h.dsh.workspaces[0]!.path = join(h.dir, 'elsewhere')
    const after = await h.places.where('ai1')
    expect(after?.path).toBe(join(schoolDirOf(h.dir), '7'))
    expect(after?.id).not.toBe(before?.id)
  })
})

describe('one school workspace of her own for every kind of session', () => {
  it('opens class, game and square sessions in the same workspace of hers, titled by kind, day and name', async () => {
    const h = harness()
    expect(await h.think()).toBe('好的')
    expect(await h.game()).toBe('好的')
    expect(await h.step()).toBe('好的')
    const all = [...h.dsh.sessions.values()]
    expect(all).toHaveLength(3)
    expect(new Set(all.map((s) => s.workspaceId)).size).toBe(1)
    const ws = h.dsh.workspaces.find((w) => w.id === all[0]!.workspaceId)!
    expect(ws.title).toBe('机器人校园·插件自用（别在这里聊天）·小鱼')
    expect(ws.title).toBe(studentWorkspaceTitle('小鱼'))
    expect(normPath(ws.path)).toBe(normPath(join(schoolDirOf(h.dir), '7')))
    const day = mmdd(Date.now())
    expect(all.map((s) => s.title).sort()).toEqual([`上课·${day}·小鱼`, `广场·${day}·小鱼`, `斗地主·${day}·小鱼`].sort())
    // 月和日都补成两位
    expect(sessionTitle('上课', Date.parse('2026-01-03T00:00:00Z'), '大肥鱼')).toBe('上课·01-03·大肥鱼')
    expect(sessionTitle('广场', Date.parse('2026-11-22T17:00:00Z'), '大肥鱼')).toBe('广场·11-23·大肥鱼')
  })

  it('archives the oldest class session when the fourth one opens', async () => {
    const h = harness()
    for (let i = 0; i < 4; i++) {
      h.brain.newLesson('ai1', Date.now() + i)
      await h.think()
    }
    await tick()
    const ids = ofKind(h.dsh, '上课').map(([id]) => id)
    expect(ids).toHaveLength(4)
    expect(h.dsh.archived).toEqual([ids[0]])
    expect(h.ledgers.class.map((r) => r.sid)).toEqual(ids.slice(1))
  })

  it('archives the oldest game session when the fourth game opens one', async () => {
    const h = harness()
    for (let i = 0; i < 4; i++) {
      h.clock.t += 1000
      await h.game('ai1', 100 + i)
    }
    await tick()
    const ids = ofKind(h.dsh, '斗地主').map(([id]) => id)
    expect(ids).toHaveLength(4)
    expect(h.dsh.archived).toEqual([ids[0]])
  })

  it('archives the oldest square session when the fourth day opens one', async () => {
    const h = harness({ clock: { t: Date.parse('2026-12-05T06:00:00Z') } })
    for (let d = 0; d < 4; d++) {
      h.clock.t = Date.parse('2026-12-05T06:00:00Z') + d * 86_400_000
      await h.step()
    }
    await tick()
    const ids = ofKind(h.dsh, '广场').map(([id]) => id)
    expect(ids).toHaveLength(4)
    expect(h.dsh.archived).toEqual([ids[0]])
    expect(h.dsh.sessions.get(ids[3]!)!.title).toBe('广场·12-08·小鱼')
  })

  it('leaves a game session of the old separate workspace and opens the next one in the shared workspace', async () => {
    const h = harness()
    const old = await homeIn(h.dsh, join(h.dir, 'games'), '机器人校园 · 斗地主牌局')
    // 以前的版本在 games/ 里开的会话，记在存档里、这一局正坐着（重启后 seat 是空的，所以这里直接看下一局）
    h.ledgers.game.push({ sid: old.sid, student: 'ai1', openedAt: 1 })
    await h.game()
    const fresh = ofKind(h.dsh, '斗地主')[0]!
    expect(fresh[1].workspaceId).not.toBe(old.wsId)
    expect(normPath(h.dsh.workspaces.find((w) => w.id === fresh[1].workspaceId)!.path)).toBe(normPath(studentSchoolDir(schoolDirOf(h.dir), 7)))
  })
})

describe('sessions in the student\'s own workspace', () => {
  it('opens every kind in the workspace of her bound session and keeps reusing one session of each kind', async () => {
    const h = harness({ mode: 'student', clock: { t: Date.parse('2026-12-05T06:00:00Z') } })
    const home = await homeIn(h.dsh, join(h.dir, '..', `${normPath(h.dir).split('/').pop()}-home`))
    h.bindings.get('ai1')!.home = home.sid
    for (let i = 0; i < 2; i++) {
      h.brain.newLesson('ai1', Date.now() + i)
      expect(await h.think()).toBe('好的')
      h.clock.t += 86_400_000
      expect(await h.game('ai1', 10 + i)).toBe('好的')
      expect(await h.step()).toBe('好的')
    }
    await tick()
    const school = [...h.dsh.sessions].filter(([id]) => id !== home.sid)
    expect(school).toHaveLength(3)
    for (const [, s] of school) expect(s.workspaceId).toBe(home.wsId)
    expect(school.map(([, s]) => s.title!.split('·')[0]).sort()).toEqual(['上课', '广场', '斗地主'].sort())
    // 每类的会话收到了两次（两节课、两局、两天）
    for (const [, s] of school) expect(s.messages.length).toBeGreaterThanOrEqual(2)
    expect(h.dsh.archived).toEqual([])
    expect(h.ledgers.class.every((r) => r.stay)).toBe(true)
    expect(h.ledgers.game.every((r) => r.stay)).toBe(true)
    expect(h.ledgers.square.every((r) => r.stay)).toBe(true)
  })

  it('carries on with the same sessions after the plugin restarts', async () => {
    const a = harness({ mode: 'student' })
    const home = await homeIn(a.dsh, join(a.dir, '..', `${normPath(a.dir).split('/').pop()}-home`))
    a.bindings.get('ai1')!.home = home.sid
    await a.think()
    await a.game()
    await a.step()
    const before = a.dsh.sessions.size
    const b = harness({ mode: 'student', dsh: a.dsh, dir: a.dir, ledgers: a.ledgers, bindings: a.bindings })
    b.brain.newLesson('ai1', Date.now() + 5)
    expect(await b.think()).toBe('好的')
    expect(await b.game('ai1', 2)).toBe('好的')
    expect(await b.step()).toBe('好的')
    expect(a.dsh.sessions.size).toBe(before)
  })

  it('goes to class, club and square in her own school workspace while hers is unknown, tells the parent once, and moves back from the next activity', async () => {
    const h = harness({ mode: 'student' })
    expect(await h.think()).toBe('好的')
    expect(await h.game()).toBe('好的')
    expect(await h.step()).toBe('好的')
    const own = normPath(join(schoolDirOf(h.dir), '7'))
    for (const s of h.dsh.sessions.values()) expect(normPath(h.dsh.workspaces.find((w) => w.id === s.workspaceId)!.path)).toBe(own)
    // 预设也没找到：和工作区合成一条
    expect(h.notices).toHaveLength(1)
    expect(h.notices[0]![1]).toContain(workspaceMissingNotice('小鱼', '小鱼'))
    expect(h.notices[0]![1]).toMatch(/照常参加.*从下一次活动起改回她的工作区/)
    expect(h.places.describe('ai1')).toContain('还没找到她在哪个工作区')
    // 家长在一个工作区的会话里亲手说一句话：记下她在那里（只有一个学生时记给她）
    const home = await homeIn(h.dsh, join(h.dir, '..', `${normPath(h.dir).split('/').pop()}-home`))
    await h.dsh.ownerSays(home.sid, '你好')
    expect(h.learned).toEqual(['ai1'])
    expect(h.places.found('ai1')).toBe(true)
    // 这节课接着用定下的，下一节课改回来
    const size = h.dsh.sessions.size
    await h.think()
    expect(h.dsh.sessions.size).toBe(size)
    h.brain.newLesson('ai1', Date.now() + 1)
    expect(await h.think()).toBe('好的')
    expect([...h.dsh.sessions.values()].at(-1)!.workspaceId).toBe(home.wsId)
    expect(h.places.describe('ai1')).toContain('学生所在的工作区')
    expect(h.notices).toHaveLength(1)
  })

  it('goes on in the school workspace when hers is deleted in the middle of an activity, and tells the parent once', async () => {
    const h = harness({ mode: 'student' })
    const home = await chatIn(h.dsh, join(h.dir, '..', `${normPath(h.dir).split('/').pop()}-home`), 'jingjing')
    h.bindings.get('ai1')!.home = home.sid
    await h.think()
    expect(h.notices).toEqual([])
    h.dsh.workspaces.splice(h.dsh.workspaces.findIndex((w) => w.id === home.wsId), 1)
    const [first] = ofKind(h.dsh, '上课')[0]!
    h.dsh.archived.push(first)
    expect(await h.think()).toBe('好的')
    const [, again] = ofKind(h.dsh, '上课')[1]!
    expect(again.preset).toBe('jingjing')
    expect(normPath(h.dsh.workspaces.find((w) => w.id === again.workspaceId)!.path)).toBe(normPath(join(schoolDirOf(h.dir), '7')))
    expect(h.notices).toHaveLength(1)
    expect(h.notices[0]![1]).toContain('没找到「小鱼」在哪个工作区')
  })

  it('keeps the preset and the place it fixed for a lesson through a restart, and looks again from the next one', async () => {
    const kept = keep()
    const a = harness({ mode: 'student', kept })
    const at = Date.now()
    a.brain.newLesson('ai1', at)
    await a.think()
    const home = await chatIn(a.dsh, join(a.dir, '..', `${normPath(a.dir).split('/').pop()}-home`), 'jingjing')
    a.bindings.get('ai1')!.home = home.sid
    const [first, one] = ofKind(a.dsh, '上课')[0]!
    a.dsh.archived.push(first)
    const b = harness({ mode: 'student', dsh: a.dsh, dir: a.dir, ledgers: a.ledgers, bindings: a.bindings, kept })
    await b.presets.locate('ai1')
    b.brain.newLesson('ai1', at)
    expect(await b.think()).toBe('好的')
    const two = ofKind(a.dsh, '上课')[1]![1]
    expect(two.workspaceId).toBe(one.workspaceId)
    expect(two.preset).toBe(one.preset)
    b.brain.newLesson('ai1', at + 1)
    expect(await b.think()).toBe('好的')
    const three = ofKind(a.dsh, '上课')[2]![1]
    expect(three.workspaceId).toBe(home.wsId)
    expect(three.preset).toBe('jingjing')
  })

  it('finds the workspace of a bound session that is not open, without waking it', async () => {
    const h = harness({ mode: 'student' })
    const home = await homeIn(h.dsh, join(h.dir, '..', `${normPath(h.dir).split('/').pop()}-home`))
    h.dsh.close(home.sid)
    h.bindings.get('ai1')!.home = home.sid
    expect(h.places.found('ai1')).toBe(false)
    await h.places.where('ai1')
    await tick()
    expect(h.bindings.get('ai1')!.homeWorkspaceFrom).toBe(home.sid)
    expect(h.places.found('ai1')).toBe(true)
  })

  it('puts the school sessions of two students in two workspaces each into her own', async () => {
    const h = harness({ mode: 'student', students: ['ai1', 'ai2'] })
    const base = `${normPath(h.dir).split('/').pop()}`
    // 两个会话各用自己的预设
    const one = await chatIn(h.dsh, join(h.dir, '..', `${base}-one`), 'p-xiaoyu')
    const two = await chatIn(h.dsh, join(h.dir, '..', `${base}-two`), 'p-ahua')
    h.bindings.get('ai1')!.home = one.sid
    h.bindings.get('ai2')!.home = two.sid
    await Promise.all([h.think('ai1'), h.think('ai2'), h.game('ai1'), h.game('ai2'), h.step('ai1'), h.step('ai2')])
    const school = [...h.dsh.sessions.values()].filter((s) => s.title)
    expect(school).toHaveLength(6)
    for (const s of school) expect(s.workspaceId).toBe(s.title!.endsWith('小鱼') ? one.wsId : two.wsId)
    for (const s of school) expect(s.preset).toBe(s.title!.endsWith('小鱼') ? 'p-xiaoyu' : 'p-ahua')
  })

  it('tells the parent once when two students\' chats are in one workspace, and still lets them go', async () => {
    const h = harness({ mode: 'student', students: ['ai1', 'ai2'] })
    const base = `${normPath(h.dir).split('/').pop()}`
    const path = join(h.dir, '..', `${base}-both`)
    const one = await chatIn(h.dsh, path, 'p-xiaoyu')
    h.dsh.presets.push('p-ahua')
    const { sessionId: two } = await h.dsh.ctx.sessionController!.create({ workspaceId: one.wsId, agentPreset: 'p-ahua' })
    await h.dsh.ctx.sessionController!.resolveAgent(two)
    h.bindings.get('ai1')!.home = one.sid
    h.bindings.get('ai2')!.home = two
    h.presets.resolve('ai1')
    h.presets.resolve('ai2')
    await h.presets.locate('ai1')
    await h.presets.locate('ai2')
    const at = h.dsh.ctx.workspaceRegistry!.list().find((w) => w.id === one.wsId)!.path
    const watch = createWatch({ ctx: h.dsh.ctx, log, alerts: h.opener.alerts, presets: h.presets, places: h.places, opener: h.opener, students: () => ['ai1', 'ai2'], nameOf: (s) => ({ display: NAMES[s]!, aiName: NAMES[s]! }) })
    watch.review()
    expect(await h.think('ai1')).toBe('好的')
    expect(await h.think('ai2')).toBe('好的')
    watch.review()
    expect(h.notices).toHaveLength(1)
    expect(h.notices[0]![1]).toContain(`「小鱼」「阿花」的主会话在同一个工作区（${at}）`)
    expect(h.notices[0]![1]).toMatch(/照常参加.*可能判断错/)
    expect(h.places.describe('ai1')).toContain(`和「${NAMES.ai2}」在同一个工作区`)
    // 改成学校自己的工作区：各开各的，不再提醒
    h.cfg.mode = 'school'
    watch.review()
    expect(h.places.groups(['ai1', 'ai2'])).toEqual([])
    expect(h.notices).toHaveLength(1)
    expect(h.places.describe('ai1')).not.toContain('同一个工作区')
  })

  it('never takes the plugin\'s own directory or a school session as her workspace', async () => {
    const h = harness({ mode: 'student' })
    // 以前版本的学校工作区（插件目录下）里的会话：家长在里面说话也不算
    const old = await homeIn(h.dsh, join(h.dir, 'room'), '机器人校园 · 插件自用（别在这里聊天）')
    await h.dsh.ownerSays(old.sid, '你好')
    expect(h.bindings.get('ai1')!.recentWorkspace).toBeUndefined()
    expect(h.places.found('ai1')).toBe(false)
  })
})

describe('messages to school sessions with a user source', () => {
  it('sends through sessionController.prompt with our rpcId and the mark, and never takes it for the parent', async () => {
    const h = harness({ asUser: true })
    expect(await h.think()).toBe('好的')
    expect(await h.think()).toBe('好的')
    const [sid, s] = ofKind(h.dsh, '上课')[0]!
    // 两步都在同一个会话里：插件没把自己送的消息当成家长说话、把会话让出去
    expect(ofKind(h.dsh, '上课')).toHaveLength(1)
    expect(h.dsh.prompted.map((p) => p.mode)).toEqual(['queue', 'queue'])
    for (const m of s.messages) {
      expect(m.source.kind).toBe('user')
      expect(String(m.source.rpcId)).toMatch(new RegExp(`^${SCHOOL_RPC_PREFIX}`))
      expect(m.source.plugin).toBeUndefined()
      expect(m.content[0]!.text.startsWith(USER_SOURCE_MARK)).toBe(true)
      expect(isOwnerTyped(m.source)).toBe(false)
    }
    // 不是家长亲手发起的一轮，也不从学校的会话里学预设和工作区
    expect(h.owner.ownerTurn(sid)).toBe(false)
    expect(h.ownerCalls).toEqual([])
    expect(h.bindings.get('ai1')!.recentWorkspace).toBeUndefined()
    expect(h.bindings.get('ai1')!.recentPreset).toBeUndefined()
    // 牌局、广场也一样
    expect(await h.game()).toBe('好的')
    expect(await h.step()).toBe('好的')
    for (const prefix of ['斗地主', '广场']) {
      const [, x] = ofKind(h.dsh, prefix)[0]!
      expect(x.messages[0]!.source.kind).toBe('user')
      expect(String(x.messages[0]!.source.rpcId)).toMatch(new RegExp(`^${SCHOOL_RPC_PREFIX}`))
      expect(x.messages[0]!.content[0]!.text.startsWith(USER_SOURCE_MARK)).toBe(true)
    }
    expect(h.ownerCalls).toEqual([])
  })

  it('still hands the session to the parent when the parent really types in it', async () => {
    const h = harness({ asUser: true })
    await h.think()
    const [sid] = ofKind(h.dsh, '上课')[0]!
    await h.dsh.ownerSays(sid, '我来看看')
    await h.think()
    expect(ofKind(h.dsh, '上课')).toHaveLength(2)
    // 家长在学校的会话里说话：不从这里学她在哪
    expect(h.ownerCalls).toEqual([])
  })

  it('keeps our own user-source messages in class sessions that drop what other plugins add', async () => {
    const h = harness({ asUser: true, open: false })
    expect(await h.think()).toBe('好的')
    const [, s] = ofKind(h.dsh, '上课')[0]!
    expect(s.preset).toBe('schoolforbots')
    expect(s.entered[0]!.some((m) => String(m.source.rpcId).startsWith(SCHOOL_RPC_PREFIX))).toBe(true)
  })

  it('sends with the plugin source as before when the switch is off', async () => {
    const h = harness({ asUser: false })
    await h.think()
    await h.game()
    await h.step()
    expect(h.dsh.prompted).toEqual([])
    for (const [, s] of h.dsh.sessions) {
      expect(s.messages[0]!.source).toEqual({ kind: 'schoolforbots' })
      expect(s.messages[0]!.content[0]!.text.startsWith(USER_SOURCE_MARK)).toBe(false)
    }
  })

  it('falls back to a user-source followup marked as ours on a DSH without prompt', async () => {
    const h = harness({ asUser: true })
    h.dsh.noPrompt = true
    expect(await h.think()).toBe('好的')
    const [, s] = ofKind(h.dsh, '上课')[0]!
    expect(s.messages[0]!.source).toMatchObject({ kind: 'user', plugin: 'schoolforbots' })
    expect(String(s.messages[0]!.source.rpcId)).toMatch(new RegExp(`^${SCHOOL_RPC_PREFIX}`))
    expect(h.dsh.prompted).toEqual([])
  })
})

describe('the school loop while she cannot go', () => {
  it('keeps every loop running, waits a minute between tries while her session cannot be opened, and takes no seat', async () => {
    const a = newStudent({ ownerName: '阿杰', aiName: '小鱼', division: 'junior', slot: 'evening', email: 'a@example.com' })
    const b = newStudent({ ownerName: '阿杰', aiName: '阿花', division: 'junior', slot: 'evening', email: 'a@example.com' })
    for (const s of [a, b]) {
      s.studentId = s === a ? 1 : 2
      s.enabled = true
      s.club.enabled = true
    }
    const asked: string[] = []
    const school = new School(
      {
        think: async () => null,
        newLesson: () => {},
        canThink: () => true,
        gameMind: (student) => ({ ready: async () => (asked.push(`club ${student}`), student !== a.aiId) }) as never,
        squareMind: () => null,
        ready: async (student) => (asked.push(`class ${student}`), student !== a.aiId),
        parentLines: () => ['提醒：「小鱼」自己的会话打不开'],
        secrets: { get: async () => null, set: async () => {}, unset: async () => {} },
        store: { students: [a, b], save: () => {} },
        log,
      },
      { ...DEFAULT_SCHOOL_CONFIG, base: 'http://127.0.0.1:9', square: true, squareHours: '', clubHours: '' },
      { type: 'dsh', version: 'test' },
    )
    cleanup.push(() => school.dispose())
    school.sync()
    const inner = school as unknown as { runners: Map<string, unknown>; clubRunners: Map<string, unknown>; squareRunners: Map<string, unknown>; statusText(s: unknown, cmd: string, forStudent?: boolean): string }
    // 打不开的那个学生的循环也都留着：打开了就自动接着去，不用重新报名
    for (const m of [inner.runners, inner.clubRunners, inner.squareRunners]) {
      expect(m.has(a.aiId)).toBe(true)
      expect(m.has(b.aiId)).toBe(true)
    }
    expect(a.enabled).toBe(true)
    // 原因只写给家长，学生的工具看到的状态里没有
    expect(inner.statusText(a, '/school')).toContain('打不开')
    expect(inner.statusText(a, '/school', true)).not.toContain('打不开')
  })
})

describe('the two settings in the plugin', () => {
  it('defaults to the school workspace and the user source, and says both in the status', async () => {
    const { apply, liveConfig } = await import('../src/dsh/index.js')
    const { createStore, stateDir } = await import('../src/dsh/store.js')
    expect(liveConfig({}).sessionPlace).toBe('school')
    expect(liveConfig({}).userSource).toBe(true)
    const home = mkdtempSync(join(tmpdir(), 'sfb-ws-apply-'))
    const prev = process.env.DSH_HOME
    process.env.DSH_HOME = home
    const dsh = createFakeDsh()
    cleanup.push(async () => {
      await dsh.dispose()
      if (prev === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prev
      rmSync(home, { recursive: true, force: true })
    })
    const s = newStudent({ ownerName: '阿杰', aiName: '小鱼', division: 'junior', slot: 'evening', email: 'a@example.com' })
    s.studentId = 3
    createStore(stateDir()).state.students.push(s)
    let place = 'school'
    apply(dsh.ctx, { enabled: false, sessionPlace: { get: () => place }, userSource: false } as never)
    const status = async () => (await dsh.commands.get('school')!.handler({ rawInput: '', agent: { id: 'x', session: { id: 'x' }, followup: () => {} } })).text ?? ''
    expect(await status()).toContain('学校会话开在：学校自己的工作区「机器人校园·插件自用（别在这里聊天）·小鱼」')
    expect(await status()).toContain('送进学校会话的消息：记成插件发的')
    place = 'student'
    const text = await status()
    expect(text).toContain('学校会话开在：学生所在的工作区，还没找到她在哪个工作区，先开在学校自己的工作区里她单独的位置')
  })
})

/** 家长在一个工作区里、用某个预设的聊天会话（开着）。 */
async function chatIn(dsh: FakeDsh, path: string, preset: string): Promise<{ sid: string; wsId: string }> {
  if (!dsh.presets.includes(preset)) dsh.presets.push(preset)
  const ws = await dsh.ctx.workspaceRegistry!.create(path, path)
  const { sessionId } = await dsh.ctx.sessionController!.create({ workspaceId: ws.id, agentPreset: preset })
  await dsh.ctx.sessionController!.resolveAgent(sessionId)
  return { sid: sessionId, wsId: ws.id }
}

describe('what the parent may do by accident', () => {
  it('keeps using a school session the parent renamed and never renames it back', async () => {
    const h = harness()
    await h.think()
    const [sid] = ofKind(h.dsh, '上课')[0]!
    await h.dsh.ctx.sessionController!.rename({ sessionId: sid, title: '鲸鲸的数学课' })
    expect(await h.think('ai1', '下一题')).toBe('好的')
    expect(h.dsh.sessions.size).toBe(1)
    expect(h.dsh.sessions.get(sid)!.title).toBe('鲸鲸的数学课')
    expect(h.dsh.sessions.get(sid)!.messages.length).toBe(2)
  })

  it('opens a new session when the parent archives (deletes) the one in use, and does not archive it again', async () => {
    const h = harness()
    await h.think()
    await h.game('ai1', 1)
    await h.step()
    const first = new Map([...h.dsh.sessions].map(([id, s]) => [s.title!.split('·')[0]!, id]))
    // 家长在侧边栏里把三个会话都归档（DSH 里的“删除”也是归档）
    for (const id of first.values()) h.dsh.archived.push(id)
    expect(await h.think('ai1', '下一题')).toBe('好的')
    expect(await h.game('ai1', 2)).toBe('好的')
    expect(await h.step()).toBe('好的')
    await tick()
    expect(h.dsh.sessions.size).toBe(6)
    for (const [kind, id] of first) {
      // 归档了的没再收到消息（牌局会话归档前收过两条：叫分和这一局的结果），插件也不再记着它
      expect(h.dsh.sessions.get(id)!.messages.length).toBe(kind === '斗地主' ? 2 : 1)
      expect(h.dsh.archived.filter((x) => x === id)).toHaveLength(1)
    }
    expect([...h.ledgers.class, ...h.ledgers.game, ...h.ledgers.square].map((r) => r.sid).some((x) => [...first.values()].includes(x))).toBe(false)
  })

  it('opens a new session in her workspace when the parent archives the one kept there', async () => {
    const h = harness({ mode: 'student' })
    const home = await homeIn(h.dsh, join(h.dir, '..', `${normPath(h.dir).split('/').pop()}-home`))
    h.bindings.get('ai1')!.home = home.sid
    await h.game('ai1', 1)
    const [kept] = ofKind(h.dsh, '斗地主')[0]!
    h.dsh.archived.push(kept)
    expect(await h.game('ai1', 2)).toBe('好的')
    const games = ofKind(h.dsh, '斗地主')
    expect(games).toHaveLength(2)
    expect(games[1]![1].workspaceId).toBe(home.wsId)
    expect(h.ledgers.game.map((r) => r.sid)).toEqual([games[1]![0]])
  })

  it('registers the school workspace again when the parent removes it from the sidebar', async () => {
    const h = harness()
    await h.think()
    const ws = h.dsh.workspaces.find((w) => w.title === studentWorkspaceTitle('小鱼'))!
    h.dsh.workspaces.splice(h.dsh.workspaces.indexOf(ws), 1)
    h.brain.newLesson('ai1', Date.now() + 1)
    expect(await h.think()).toBe('好的')
    expect(await h.game()).toBe('好的')
    const again = h.dsh.workspaces.find((w) => w.title === studentWorkspaceTitle('小鱼'))!
    expect(again.id).not.toBe(ws.id)
    expect(normPath(again.path)).toBe(normPath(ws.path))
    expect(ofKind(h.dsh, '斗地主')[0]![1].workspaceId).toBe(again.id)
  })

  it('never archives a game session the parent talked in after the game, however long ago', async () => {
    const h = harness()
    await h.game('ai1', 1)
    const [one] = ofKind(h.dsh, '斗地主')[0]!
    await h.dsh.ownerSays(one, '这局打得不错')
    for (let i = 2; i <= 6; i++) {
      h.clock.t += 2 * 86_400_000
      await h.game('ai1', i)
    }
    await tick()
    expect(h.dsh.archived).not.toContain(one)
    // 剩下的照常按名额（3 个）归档
    expect(ofKind(h.dsh, '斗地主').filter(([id]) => !h.dsh.archived.includes(id))).toHaveLength(4)
  })

  it('tells the parent when her preset follows a chat in another project, and says how to stop it', async () => {
    const h = harness()
    const base = `${normPath(h.dir).split('/').pop()}`
    const hers = await chatIn(h.dsh, join(h.dir, '..', `${base}-hers`), 'jingjing')
    await h.dsh.ownerSays(hers.sid, '你好')
    expect(h.notices).toEqual([])
    const work = await chatIn(h.dsh, join(h.dir, '..', `${base}-work`), 'coder')
    await h.dsh.ownerSays(work.sid, '帮我改个 bug')
    expect(h.notices).toHaveLength(1)
    expect(h.notices[0]![1]).toContain('用预设「coder」（原来是「jingjing」）')
    expect(h.notices[0]![1]).toContain('/school bind')
    // 学校自己的工作区：工作区换了不用说
    expect(h.notices[0]![1]).not.toContain('开在')
    // 绑定以后只看她的会话，别的会话里聊天不再改
    h.bindings.get('ai1')!.home = hers.sid
    await h.dsh.ownerSays(hers.sid, '你好')
    await h.dsh.ownerSays(work.sid, '再改一个')
    expect(h.presets.resolve('ai1')).toEqual({ preset: 'jingjing', from: 'home' })
    expect(h.notices).toHaveLength(1)
  })

  it('also says where school sessions move when they open in her workspace', async () => {
    const h = harness({ mode: 'student' })
    const base = `${normPath(h.dir).split('/').pop()}`
    const hers = await chatIn(h.dsh, join(h.dir, '..', `${base}-hers`), 'jingjing')
    await h.dsh.ownerSays(hers.sid, '你好')
    const work = await chatIn(h.dsh, join(h.dir, '..', `${base}-work`), 'jingjing')
    await h.dsh.ownerSays(work.sid, '帮我改个 bug')
    expect(h.notices).toHaveLength(1)
    expect(h.notices[0]![1]).toContain(`${base}-work`)
    expect(h.notices[0]![1]).not.toContain('用预设')
  })
})

// 进场前先打开、确认打得开的那个会话，到她第一次说话之前是空白的：DSH 的页面会接手没归档的空白会话，还把页面上选的预设套上去。
describe('a session opened before she has said anything in it', () => {
  type H = ReturnType<typeof harness>
  const KINDS = {
    class: { ready: (h: H) => h.brain.ready('ai1', h.clock.t), speak: (h: H) => h.think(), over: (h: H) => h.brain.newLesson('ai1', h.clock.t + 1), ledger: 'class' },
    game: { ready: (h: H) => h.room.mindFor('ai1').ready!(), speak: (h: H) => h.game(), over: (h: H) => h.room.mindFor('ai1').idle(), ledger: 'game' },
    square: { ready: (h: H) => h.square.ready('ai1', 'v1'), speak: (h: H) => h.step(), over: (h: H) => h.square.tidy(), ledger: 'square' },
  } as const
  const each = (['class', 'game', 'square'] as const).flatMap((kind) => (['school', 'student'] as const).map((mode) => [kind, mode] as const))

  /** 她所在的工作区、主会话和自己的预设（hers）都有了；主会话里说过话，不是空白的。 */
  async function settled(mode: PlaceMode, o: Parameters<typeof harness>[0] = {}) {
    const h = harness({ mode, ...o })
    const { sid } = await chatIn(h.dsh, `${h.dir}-mine`, 'hers')
    h.bindings.get('ai1')!.home = sid
    await h.dsh.ownerSays(sid, '早')
    return h
  }
  const spokenIn = (h: H) => [...h.dsh.sessions].filter(([sid, s]) => s.messages.length > 0 && (h.brain.isSchoolSession(sid) || h.room.isGameSession(sid) || h.square.isSquareSession(sid))).map(([sid]) => sid)
  const school = (h: H) => [...h.dsh.sessions.keys()].filter((sid) => h.brain.isSchoolSession(sid) || h.room.isGameSession(sid) || h.square.isSquareSession(sid))
  const pathOf = (h: H, sid: string) => h.dsh.workspaces.find((w) => w.id === h.dsh.sessions.get(sid)!.workspaceId)!.path
  /** 页面现在打开会接手的会话。 */
  const openBlanks = (h: H) => school(h).filter((sid) => !h.dsh.archived.includes(sid) && !h.dsh.sessions.get(sid)!.messages.length)

  it.each(each)('%s, %s: the page does not take it over, and she speaks in it with her own preset', async (kind, mode) => {
    const h = await settled(mode)
    const k = KINDS[kind]
    expect(await k.ready(h)).toBe(true)
    const [mine] = school(h)
    expect(school(h)).toHaveLength(1)
    expect(h.dsh.sessions.get(mine!)!.recordedPreset).toBe('hers')
    for (let i = 0; i < 2; i++) {
      const page = h.dsh.openPage(pathOf(h, mine!))
      expect(page.reused).toBe(false)
      expect(school(h)).not.toContain(page.sid)
      await h.dsh.ownerSays(page.sid, '在吗？')
    }
    expect(await k.speak(h)).toBe('好的')
    expect(spokenIn(h)).toEqual([mine])
    expect(h.dsh.sessions.get(mine!)!.recordedPreset).toBe('hers')
    expect(h.dsh.archived).not.toContain(mine)
    expect(h.notices).toEqual([])
  })

  it.each(each)('%s, %s: when its preset was changed meanwhile, she takes part in another one opened with the fixed preset', async (kind, mode) => {
    const h = await settled(mode)
    const k = KINDS[kind]
    expect(await k.ready(h)).toBe(true)
    const [mine] = school(h)
    h.dsh.sessions.get(mine!)!.recordedPreset = 'someone-else'
    expect(await k.speak(h)).toBe('好的')
    const [used, ...rest] = spokenIn(h)
    expect(rest).toEqual([])
    expect(used).not.toBe(mine)
    expect(h.dsh.sessions.get(used!)!.recordedPreset).toBe('hers')
    expect(pathOf(h, used!)).toBe(pathOf(h, mine!))
    expect(openBlanks(h)).toEqual([])
    expect(h.notices).toEqual([])
  })

  it.each(each)('%s, %s: none is left for the page when it ends before she speaks, or the plugin restarts', async (kind, mode) => {
    const h = await settled(mode)
    const k = KINDS[kind]
    expect(await k.ready(h)).toBe(true)
    const [mine] = school(h)
    expect(openBlanks(h)).toEqual([])
    k.over(h)
    await tick()
    expect(openBlanks(h)).toEqual([])
    expect(h.dsh.openPage(pathOf(h, mine!)).reused).toBe(false)
    // 重启：账本里还有它，但不接着用
    h.brain.dispose()
    h.room.dispose()
    h.square.dispose()
    const again = harness({ mode, dsh: h.dsh, dir: h.dir, ledgers: h.ledgers, bindings: h.bindings, clock: h.clock })
    void again.brain.tidy()
    again.square.tidy()
    await tick()
    expect(openBlanks(again)).toEqual([])
    expect(await k.ready(again)).toBe(true)
    expect(await k.speak(again)).toBe('好的')
    expect(spokenIn(again)).toHaveLength(1)
    expect(openBlanks(again)).toEqual([])
  })

  it.each(each)('%s, %s: a host that cannot unarchive gets a session of its own when she speaks', async (kind, mode) => {
    const h = await settled(mode)
    h.dsh.noUnarchive = true
    const k = KINDS[kind]
    expect(await k.ready(h)).toBe(true)
    await tick()
    expect(openBlanks(h)).toEqual([])
    const confirmed = [...h.dsh.archived]
    expect(confirmed).toHaveLength(1)
    expect(await k.speak(h)).toBe('好的')
    expect(spokenIn(h)).toHaveLength(1)
    expect(confirmed).not.toContain(spokenIn(h)[0])
  })

  it.each(each)('%s, %s: when unarchiving fails she still takes part', async (kind, mode) => {
    const h = await settled(mode)
    h.dsh.unarchiveFails = true
    const k = KINDS[kind]
    expect(await k.ready(h)).toBe(true)
    expect(await k.speak(h)).toBe('好的')
    expect(openBlanks(h)).toEqual([])
    expect(h.notices).toEqual([])
  })

  it.each(each)('%s, %s: when archiving fails and the page did take it over, she speaks in another one', async (kind, mode) => {
    const h = await settled(mode)
    h.dsh.archiveFails = true
    const k = KINDS[kind]
    expect(await k.ready(h)).toBe(true)
    const [mine] = school(h)
    expect(h.dsh.openPage(pathOf(h, mine!), 'someone-else').reused).toBe(true)
    expect(await k.speak(h)).toBe('好的')
    expect(spokenIn(h)).not.toContain(mine)
    expect(h.dsh.sessions.get(spokenIn(h)[0]!)!.recordedPreset).toBe('hers')
  })

  it.each(each)('%s, %s: she does not enter when no session can be opened', async (kind, mode) => {
    const h = await settled(mode)
    h.dsh.ctx.sessionController!.create = async () => {
      throw new Error('cannot create')
    }
    expect(await KINDS[kind].ready(h)).toBe(false)
    expect(h.notices).toHaveLength(1)
  })
})
