// 三种学校会话（上课、牌局、广场）连同预设、位置、提醒都接好的一台假 DSH，带几个学生：multi-student、used-preset 两组测试共用。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import { clock } from '../src/core/clock.js'
import { createBrain, normPath, type Brain } from '../src/dsh/brain.js'
import { createGameRoom, type GameRoom, type GameSessionRecord } from '../src/dsh/game-room.js'
import type { PreStepDecision } from '../src/dsh/host.js'
import type { Models } from '../src/dsh/models.js'
import { createOwnerTurns } from '../src/dsh/owner-turn.js'
import { createPresence, type SessionKind } from '../src/dsh/presence.js'
import { createSchoolPlaces, schoolDirOf } from '../src/dsh/school-place.js'
import { createSquareRoom, type SquareRoom, type SquareSessionRecord } from '../src/dsh/square-room.js'
import type { ClassSessionRecord } from '../src/dsh/store.js'
import { createStudentPresets } from '../src/dsh/student-preset.js'
import { createWatch } from '../src/dsh/watch.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'
import { testOpener, type Kept } from './openers.js'
import { said } from './said.js'

export const log = { info: () => {}, warn: () => {}, debug: () => {} }
export const NAMES: Record<string, string> = { ai1: '小鱼', ai2: '阿花', ai3: '团子' }
export const IDS: Record<string, number> = { ai1: 7, ai2: 8, ai3: 9 }
const PLUGIN_PRESETS = ['schoolforbots', 'schoolforbots-club']
export const soon = () => clock.now() + 5_000
export const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))

export const cleanup: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c()
})

export async function until(pred: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (!pred() && Date.now() < end) await tick(20)
}

/** 家长在一个工作区里、用某个预设的聊天会话（开着）。 */
export async function chatIn(dsh: FakeDsh, path: string, preset: string): Promise<{ sid: string; wsId: string }> {
  if (!dsh.presets.includes(preset)) dsh.presets.push(preset)
  const ws = await dsh.ctx.workspaceRegistry!.create(path, path)
  const { sessionId } = await dsh.ctx.sessionController!.create({ workspaceId: ws.id, agentPreset: preset })
  await dsh.ctx.sessionController!.resolveAgent(sessionId)
  return { sid: sessionId, wsId: ws.id }
}

export interface Ledgers {
  class: ClassSessionRecord[]
  game: GameSessionRecord[]
  square: SquareSessionRecord[]
}

/**
 * 上课、牌局、广场三个 room，学校会话开在学校自己的工作区（默认），几个学生。who 给 false 时照以前的版本都开在 school/。
 * checked：和插件里一样，每个学校会话都核对学生本人（presence，结果存在 dir 里，重启后还在），也看几名学生是不是指定了同一个会话。
 * closed：家长关掉了上课、社团的「允许其他插件注入」。
 */
export function rooms(o: { students?: string[]; setting?: (student: string) => string; dsh?: FakeDsh; dir?: string; ledgers?: Ledgers; bindings?: Map<string, Record<string, string>>; who?: false; picker?: Models; classModel?: () => string; place?: 'school' | 'student'; kept?: Kept; checked?: true; closed?: true } = {}) {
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
    ownPresets: () => PLUGIN_PRESETS,
    isSchoolSession: isSchool,
    ownDir: dir,
    nameOf: (s) => (NAMES[s] ? { display: `阿杰家的${NAMES[s]}`, aiName: NAMES[s]! } : null),
    onPreset: (s) => void presetChanges.push(s),
    splitMemory: (s) => watch.memory().split.includes(s),
    homeTaken: (s) => {
      const home = o.checked && binding(s)?.home
      const first = home ? [...bindings].find(([, b]) => b.home === home)?.[0] : undefined
      return first && first !== s ? first : null
    },
  })
  const who = o.who === false ? undefined : (aiId: string) => (NAMES[aiId] ? { studentId: IDS[aiId]!, name: NAMES[aiId]! } : null)
  const places = createSchoolPlaces({ ctx: dsh.ctx, log, dir: schoolDirOf(dir), ...(who ? { who } : {}), mode: () => o.place ?? 'school', presets })
  const nameOf = (s: string) => (NAMES[s] ? { display: `阿杰家的${NAMES[s]}`, aiName: NAMES[s]! } : null)
  /** 提醒用的时钟往后拨多少。 */
  const later = { ms: 0 }
  const now = () => Date.now() + later.ms
  const opener = testOpener({ ctx: dsh.ctx, log, dir, presets, places, nameOf, now, ...(o.kept ? { kept: o.kept } : {}), onAlert: (a) => notify(a.students.join('+'), a.text) })
  const watch = createWatch({ ctx: dsh.ctx, log, alerts: opener.alerts, presets, places, opener, students: () => [...bindings.keys()], nameOf, now })
  const presence = o.checked
    ? createPresence({ ctx: dsh.ctx, log, sectionApi: false, schoolPersona: () => '', frame: () => '', ownPresets: () => PLUGIN_PRESETS, studentPreset: (s) => presets.resolve(s)?.preset ?? null, notify, alerts: opener.alerts, nameOf: (s) => nameOf(s)?.display ?? s, openFor: () => ({ class: !o.closed, club: !o.closed }), file: join(dir, 'presence.json'), now })
    : null
  type Check = NonNullable<Parameters<typeof createBrain>[0]['checkFrame']>
  const checkFrame = (kind: SessionKind): { checkFrame?: Check } => (presence ? { checkFrame: (agent, sid, info) => presence.check(kind, agent, sid, info) } : {})
  brain = createBrain({
    ...checkFrame('class'),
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
    open: () => !o.closed,
    presets,
    ledger: { load: () => ledgers.class, save: (r) => void (ledgers.class = [...r]) },
  })
  room = createGameRoom({
    ...checkFrame('club'),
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
    open: () => !o.closed,
    presets,
    ledger: { load: () => ledgers.game, save: (r) => void (ledgers.game = [...r]) },
  })
  square = createSquareRoom({
    ...checkFrame('square'),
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
  let stopped = false
  if (presence) {
    dsh.ctx.on('session/event', (s: { id?: string }, e: never) => {
      if (!stopped) presence.onSessionEvent(s as never, e)
    })
    dsh.ctx.on('agent/pre-step', async (payload: { agent?: { session?: { id?: string } } }, next: () => Promise<PreStepDecision>) => {
      const d = await next()
      if (!stopped && d.kind === 'enter') presence.observe(String(payload.agent?.session?.id ?? ''), d.messages)
      return d
    }, { prepend: true })
  }
  createOwnerTurns({ onOwner: (sid, agent) => presets.learn(sid, agent), isSchoolSession: isSchool }).attach(dsh.ctx)
  /** 插件停了（卸载、重载、DSH 重启）。 */
  const stop = () => {
    if (stopped) return
    stopped = true
    brain.dispose()
    room.dispose()
    square.dispose()
  }
  cleanup.push(stop)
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
  return { dsh, dir, bindings, ledgers, notices, presetChanges, presets, places, opener, watch, later, presence, stop, brain, room, square, think, game, step, schoolSessions }
}

/** 两个学生各在自己的会话里（各用自己的预设），都绑好了。 */
export async function bothBound(h: ReturnType<typeof rooms>) {
  const base = normPath(h.dir).split('/').pop()
  const one = await chatIn(h.dsh, join(h.dir, '..', `${base}-one`), 'p-xiaoyu')
  const two = await chatIn(h.dsh, join(h.dir, '..', `${base}-two`), 'p-ahua')
  h.bindings.get('ai1')!.home = one.sid
  h.bindings.get('ai2')!.home = two.sid
  return { one, two }
}
