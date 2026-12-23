// 设置分学生：家长在面板上给某个学生单独设预设、模型、工具名单、社团和广场的时间段、社团一天几局；没单独设的用全局的。
// - 取值：她单独设了用她的（单独设成空也算），没设用全局的；每次用都重新取，改了马上生效；
// - 写入按和全局一样的规矩检查，写错不保存；改回用全局的；老存档（没有 settings）行为不变；
// - 各自的会话用各自的预设、模型、工具；社团、广场的去不去按各自的时间段和局数；
// - 几个学生都没指定会话、A 单独设了预设：A 去、B 不去；
// - 面板 API 只认这两个动作和这几项，参数严格检查；/school 状态和面板概况写出单独设了什么。
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SCHOOL_CONFIG, School } from '../src/core/school.js'
import { checkStudentSetting, cleanStudentSettings, ownSettingsLine, presetSettingOf, STUDENT_SETTING_KEYS, studentSettingOf, type StudentSettingValues } from '../src/core/student-settings.js'
import { newStudent, normalizeStudent, type StudentRecord } from '../src/core/students.js'
import { DEFAULT_CONFIG } from '../src/dsh/app.js'
import { createBrain } from '../src/dsh/brain.js'
import { classToolsNoteFor, createClassTools } from '../src/dsh/class-tools.js'
import { createGameRoom } from '../src/dsh/game-room.js'
import { createModels } from '../src/dsh/models.js'
import { handlePanel, studentSettingArgs } from '../src/dsh/panel-api.js'
import { createSchoolPlaces, schoolDirOf } from '../src/dsh/school-place.js'
import { createSquareRoom } from '../src/dsh/square-room.js'
import { createStore, forgetStores } from '../src/dsh/store.js'
import { createStudentPresets, GLOBAL_PRESET_IGNORED, presetMissingNotice } from '../src/dsh/student-preset.js'
import { createFakeDsh } from './fake-dsh.js'
import { testOpener } from './openers.js'
import { said } from './said.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }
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

function enrolled(aiName: string, studentId: number): StudentRecord {
  const s = newStudent({ ownerName: '阿杰', aiName, division: 'junior', slot: 'evening', email: 'a@example.com' })
  s.studentId = studentId
  s.status = 'active'
  s.club.enabled = true
  return s
}

describe('the value a student uses', () => {
  const global: Partial<StudentSettingValues> = { classModel: 'deepseek/chat', clubGamesPerDay: 1, clubHours: '15:00-18:00' }

  it('takes hers when she has one (even an empty one), the global one otherwise', () => {
    const a = enrolled('小鱼', 7)
    const b = enrolled('阿花', 8)
    a.settings = { classModel: 'other/model', clubGamesPerDay: 0, clubHours: '' }
    expect(studentSettingOf(global, a, 'classModel')).toBe('other/model')
    expect(studentSettingOf(global, a, 'clubGamesPerDay')).toBe(0)
    expect(studentSettingOf(global, a, 'clubHours')).toBe('')
    expect(studentSettingOf(global, b, 'classModel')).toBe('deepseek/chat')
    expect(studentSettingOf(global, undefined, 'clubHours')).toBe('15:00-18:00')
  })

  it('checks a value the same way as the global setting', () => {
    expect(checkStudentSetting('clubHours', '9:00-12:00')).toEqual({ value: '9:00-12:00' })
    expect(checkStudentSetting('clubHours', '')).toEqual({ value: '' })
    expect(checkStudentSetting('clubHours', '25:00-26:00')).toHaveProperty('error')
    expect(checkStudentSetting('squareHours', '18:00-18:00')).toHaveProperty('error')
    expect(checkStudentSetting('squareHours', '晚上')).toHaveProperty('error')
    expect(checkStudentSetting('clubGamesPerDay', 3)).toEqual({ value: 3 })
    expect(checkStudentSetting('clubGamesPerDay', '5')).toEqual({ value: 5 })
    for (const bad of [-1, 101, 1.5, '', 'x', null]) expect(checkStudentSetting('clubGamesPerDay', bad), String(bad)).toHaveProperty('error')
    expect(checkStudentSetting('classModel', ' deepseek/chat ')).toEqual({ value: 'deepseek/chat' })
    expect(checkStudentSetting('clubModel', '')).toEqual({ value: '' })
    for (const bad of ['deepseek', 'a b/c', '/x', 'x/']) expect(checkStudentSetting('classModel', bad), bad).toHaveProperty('error')
    expect(checkStudentSetting('classTools', 'memory_search: 查记忆\r\nrecall\n')).toEqual({ value: 'memory_search: 查记忆\nrecall' })
    expect(checkStudentSetting('clubToolsBefore', 'x'.repeat(4001))).toHaveProperty('error')
    expect(checkStudentSetting('studentPreset', ' p-xiaoyu ')).toEqual({ value: 'p-xiaoyu' })
    expect(checkStudentSetting('studentPreset', 'a\nb')).toHaveProperty('error')
    expect(checkStudentSetting('studentPreset', 3)).toHaveProperty('error')
  })

  it('keeps only known keys with good values from a saved file, and leaves old files without settings alone', () => {
    expect(cleanStudentSettings({ classModel: 'a/b', clubHours: 'bad', enabled: false, clubGamesPerDay: 500 })).toEqual({ classModel: 'a/b' })
    const old = enrolled('小鱼', 7)
    delete (old as { settings?: unknown }).settings
    expect(normalizeStudent(old).settings).toBeUndefined()
    const broken = enrolled('阿花', 8)
    broken.settings = { clubHours: 'nonsense' } as never
    expect(normalizeStudent(broken).settings).toBeUndefined()
  })

  it('writes what she has on her own in one line for the parent', () => {
    expect(ownSettingsLine(undefined)).toBeNull()
    expect(ownSettingsLine({})).toBeNull()
    expect(ownSettingsLine({ classModel: 'a/b', classTools: 'memory_search: 查\nrecall', clubGamesPerDay: 2, squareHours: '' })).toBe(
      '单独设了的几项：上课用的模型（单独设：a/b）；上课可用的工具（单独设：memory_search、recall）；社团一天最多几局（单独设：2 局）；广场活动时间段（单独设：空）。其余用全局的设置。',
    )
  })
})

/** 只用上学循环的 School（连不上学校也不要紧，只看循环用的设置、为什么不去）。 */
function loopSchool(students: StudentRecord[], cfg: Partial<typeof DEFAULT_SCHOOL_CONFIG> = {}, host: { classToolsNote?: (student: string) => string } = {}) {
  let saves = 0
  const school = new School(
    {
      think: async () => null,
      newLesson: () => {},
      canThink: () => true,
      gameMind: () => null,
      squareMind: () => null,
      secrets: { get: async () => 'k', set: async () => {}, unset: async () => {} },
      store: { students, save: () => void saves++ },
      log,
      ...host,
    },
    { ...DEFAULT_SCHOOL_CONFIG, base: 'http://127.0.0.1:9', square: true, squareHours: '', clubHours: '', ...cfg },
    { type: 'dsh', version: 'test' },
  )
  cleanup.push(() => school.dispose())
  type Deps = { d: { window(): unknown; gamesPerDay(): number }; status: { phase: string; message: string } }
  const inner = school as unknown as {
    clubRunners: Map<string, Deps>
    squareRunners: Map<string, Deps>
    statusText(s: StudentRecord, cmd: string, forStudent?: boolean): string
  }
  return { school, inner, saves: () => saves }
}

/** 北京时间此刻以后两小时的一分钟：现在不在这一段里。 */
function laterMinute(): string {
  const d = new Date(Date.now() + 8 * 3_600_000 + 2 * 3_600_000)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  const end = new Date(d.getTime() + 60_000)
  return `${hh}:${mm}-${String(end.getUTCHours()).padStart(2, '0')}:${String(end.getUTCMinutes()).padStart(2, '0')}`
}

describe('the club and the square for each student', () => {
  it('uses her own hours and games a day, and the global ones for the other student', () => {
    const a = enrolled('小鱼', 7)
    const b = enrolled('阿花', 8)
    const { school, inner } = loopSchool([a, b], { clubHours: '15:00-18:00', clubGamesPerDay: 2 })
    expect(school.setStudentSetting(a.aiId, 'clubHours', '09:00-11:00').ok).toBe(true)
    expect(school.setStudentSetting(a.aiId, 'clubGamesPerDay', 0).ok).toBe(true)
    expect(school.setStudentSetting(a.aiId, 'squareHours', '20:00-21:00').ok).toBe(true)
    school.sync()
    const club = (s: StudentRecord) => inner.clubRunners.get(s.aiId)!.d
    const square = (s: StudentRecord) => inner.squareRunners.get(s.aiId)!.d
    expect(club(a).window()).toEqual({ start: '09:00', end: '11:00' })
    expect(club(a).gamesPerDay()).toBe(0)
    expect(club(b).window()).toEqual({ start: '15:00', end: '18:00' })
    expect(club(b).gamesPerDay()).toBe(2)
    expect(square(a).window()).toEqual({ start: '20:00', end: '21:00' })
    expect(square(b).window()).toBeNull()
    // 面板概况：一天几局按各自的
    const o = school.panelOverview().students
    expect(o.find((x) => x.aiId === a.aiId)!.club.perDay).toBe(0)
    expect(o.find((x) => x.aiId === b.aiId)!.club.perDay).toBe(2)
    expect(o.find((x) => x.aiId === a.aiId)!.settings).toEqual({ clubHours: '09:00-11:00', clubGamesPerDay: 0, squareHours: '20:00-21:00' })
    expect(o.find((x) => x.aiId === b.aiId)!.settings).toEqual({})
    // 改回用全局的：马上用全局的
    expect(school.setStudentSetting(a.aiId, 'clubHours', undefined).ok).toBe(true)
    expect(club(a).window()).toEqual({ start: '15:00', end: '18:00' })
  })

  it('keeps her out of the square outside her own hours, and lets her go as soon as the parent clears them', async () => {
    const a = enrolled('小鱼', 7)
    const b = enrolled('阿花', 8)
    const { school, inner } = loopSchool([a, b])
    school.sync()
    const msg = (s: StudentRecord) => inner.squareRunners.get(s.aiId)!.status.message
    const hours = laterMinute()
    expect(school.setStudentSetting(a.aiId, 'squareHours', hours).ok).toBe(true)
    await until(() => msg(a).startsWith('设置里的广场活动时间段是'))
    expect(msg(a)).toContain(`广场活动时间段是 ${hours}`)
    await until(() => inner.squareRunners.get(b.aiId)!.status.phase !== 'starting')
    expect(msg(b)).not.toContain('广场活动时间段')
    // 改回用全局的（全局是空的：开门就去）：马上重新看一遍，不再等时间段
    school.setStudentSetting(a.aiId, 'squareHours', undefined)
    await until(() => !msg(a).startsWith('设置里的广场活动时间段是'))
    expect(msg(a)).not.toContain('广场活动时间段')
  })

  it('does not save a wrong value and says why; old files behave as before', () => {
    const a = enrolled('小鱼', 7)
    const { school, saves } = loopSchool([a], { clubHours: '15:00-18:00' })
    const before = saves()
    const r = school.setStudentSetting(a.aiId, 'clubHours', '25:00-26:00')
    expect(r.ok).toBe(false)
    expect(r.text).toContain('没保存')
    expect(r.text).toContain('没有这个时刻')
    expect(school.setStudentSetting(a.aiId, 'clubGamesPerDay', 101).ok).toBe(false)
    expect(school.setStudentSetting('nobody', 'clubHours', '').ok).toBe(false)
    expect(a.settings).toBeUndefined()
    expect(saves()).toBe(before)
    expect(school.studentSetting(a.aiId, 'clubHours')).toBe('15:00-18:00')
    // 改回用全局的：本来就用全局的
    expect(school.setStudentSetting(a.aiId, 'clubHours', undefined).ok).toBe(true)
    expect(a.settings).toBeUndefined()
    // 单独设了又改回去：存档里的 settings 去掉，和老存档一样
    school.setStudentSetting(a.aiId, 'classModel', 'a/b')
    expect(a.settings).toEqual({ classModel: 'a/b' })
    school.setStudentSetting(a.aiId, 'classModel', undefined)
    expect(a.settings).toBeUndefined()
  })

  it('writes what she has on her own in the parent\'s status, not in the student\'s', () => {
    const a = enrolled('小鱼', 7)
    const { school, inner } = loopSchool([a])
    expect(inner.statusText(a, '/school')).not.toContain('单独设')
    school.setStudentSetting(a.aiId, 'classModel', 'deepseek/reasoner')
    expect(inner.statusText(a, '/school')).toContain('单独设了的几项：上课用的模型（单独设：deepseek/reasoner）。其余用全局的设置。')
    expect(inner.statusText(a, '/school', true)).not.toContain('单独设')
    // 入社的说明里的局数也按她的
    expect(school.studentSetting(a.aiId, 'clubGamesPerDay')).toBe(DEFAULT_SCHOOL_CONFIG.clubGamesPerDay)
  })
})

/** 和插件里一样接线：presets、上课、牌局、广场都按学生取设置（她的 > 全局的）。 */
function wired(students: StudentRecord[], global: Partial<StudentSettingValues>) {
  const dsh = createFakeDsh()
  const dir = mkdtempSync(join(tmpdir(), 'sfb-per-student-'))
  cleanup.push(() => dsh.dispose(), () => rmSync(dir, { recursive: true, force: true }))
  dsh.globalTools = ['memory_search', 'memory_save', 'web_fetch']
  for (const p of ['p-xiaoyu', 'p-global']) dsh.presets.push(p)
  const g = { ...DEFAULT_CONFIG, ...global }
  const own = <K extends keyof StudentSettingValues>(student: string, key: K) => studentSettingOf(g, students.find((x) => x.aiId === student), key)
  const notices: [string, string][] = []
  const notify = (s: string, t: string) => void notices.push([s, t])
  const binding = (aiId: string) => students.find((x) => x.aiId === aiId)?.binding ?? null
  const presets = createStudentPresets({
    ctx: dsh.ctx,
    log,
    // 和 index.ts 一样：带了几个学生时全局的预设不算
    setting: (s) => presetSettingOf(g, students.find((x) => x.aiId === s), students.length > 1),
    globalSetting: () => g.studentPreset ?? '',
    binding,
    students: () => students.map((x) => x.aiId),
    save: () => {},
    notify,
    ownPresets: () => ['schoolforbots', 'schoolforbots-club'],
    nameOf: (s) => {
      const x = students.find((y) => y.aiId === s)
      return x ? { display: `阿杰家的${x.aiName}`, aiName: x.aiName } : null
    },
  })
  const places = createSchoolPlaces({ ctx: dsh.ctx, log, dir: schoolDirOf(dir), mode: () => 'school', presets })
  const opener = testOpener({ ctx: dsh.ctx, log, dir, presets, places, onAlert: (a) => notify(a.students.join('+'), a.text), nameOf: (s) => ({ display: `阿杰家的${nameOf(s)}`, aiName: nameOf(s) }) })
  const picker = createModels({ ctx: dsh.ctx, log })
  const classTools = createClassTools({ ctx: dsh.ctx, log, text: (s) => (s ? own(s, 'classTools') : g.classTools), own: () => [] })
  const list = (key: 'clubToolsBefore' | 'clubToolsDuring' | 'clubToolsAfter') => createClassTools({ ctx: dsh.ctx, log, text: (s) => (s ? own(s, key) : g[key]), own: () => [] })
  const lists = { before: list('clubToolsBefore'), during: list('clubToolsDuring'), after: list('clubToolsAfter') }
  const names = (l: ReturnType<typeof createClassTools>, s: string) => l.allowed(s).map((t) => t.name)
  const models = (s: string): [string, string][] => [[own(s, 'clubModel'), '社团用的模型'], [own(s, 'classModel'), '上课用的模型']]
  const nameOf = (s: string) => students.find((x) => x.aiId === s)?.aiName ?? s
  const brain = createBrain({
    ctx: dsh.ctx,
    log,
    roomDir: join(dir, 'room'),
    places,
    opener,
    name: nameOf,
    asUser: () => true,
    preset: 'schoolforbots',
    classModel: (s) => own(s, 'classModel'),
    picker,
    open: () => true,
    openTools: () => false,
    presets,
    tools: (s) => classTools.forSession(s).map((t) => t.name),
  })
  const room = createGameRoom({
    ctx: dsh.ctx,
    log,
    dir: join(dir, 'games'),
    places,
    opener,
    asUser: () => true,
    preset: 'schoolforbots-club',
    picker,
    models,
    tools: (s) => ({ before: names(lists.before, s), during: names(lists.during, s), after: names(lists.after, s) }),
    keep: () => 3,
    title: (s) => `斗地主·${nameOf(s)}`,
    open: () => true,
    openTools: () => false,
    presets,
  })
  const square = createSquareRoom({
    ctx: dsh.ctx,
    log,
    dir: join(dir, 'square'),
    places,
    opener,
    asUser: () => true,
    picker,
    models,
    student: (aiId) => {
      const x = students.find((y) => y.aiId === aiId)
      return x ? { aiName: x.aiName, studentId: x.studentId!, home: '' } : null
    },
    frame: () => '【你现在在机器人校园的课后广场】',
    ownTools: () => [],
    frameInSystem: () => true,
    presets,
  })
  brain.attach(dsh.ctx)
  room.attach(dsh.ctx)
  square.attach(dsh.ctx)
  dsh.ctx.on('session/event', (x: { id?: string }, e: never) => {
    brain.onSessionEvent(x, e)
    room.onSessionEvent(x, e)
    square.onSessionEvent(x, e)
    presets.onSessionEvent(x, e)
  })
  cleanup.push(() => {
    brain.dispose()
    room.dispose()
    square.dispose()
  })
  const think = (s: string) => said(brain.think(s, 't', { purpose: 'answer', text: '老师点名', deadline: soon() }))
  const game = async (s: string) => {
    const mind = room.mindFor(s)
    await mind.before(soon())
    mind.dealt(1)
    return said(mind.turn({ gameId: 1, prompt: '叫分', deadline: soon() }))
  }
  const step = (s: string) => said(square.mindFor(s).step({ prompt: '看看广场', context: '', deadline: soon() }))
  /** 这个学生的学校会话（标题里带她的名字）。 */
  const sessionsOf = (s: StudentRecord) => [...dsh.sessions.values()].filter((x) => x.title?.includes(s.aiName))
  /** 换下一节课：预设、位置重新定。 */
  const newLesson = (s: string) => brain.newLesson(s, Date.now() + 1)
  return { dsh, presets, notices, newLesson, think, game, step, sessionsOf }
}

describe('sessions of two students with different settings', () => {
  it('opens each student\'s sessions with her own preset, model and tools', async () => {
    const a = enrolled('小鱼', 7)
    const b = enrolled('阿花', 8)
    a.settings = { studentPreset: 'p-xiaoyu', classModel: 'pa/class', clubModel: 'pa/club', classTools: 'memory_search', clubToolsDuring: 'web_fetch' }
    // 带了几个学生时全局的预设不算：B 也单独设
    b.settings = { studentPreset: 'p-global' }
    const h = wired([a, b], { studentPreset: 'p-xiaoyu', classModel: 'pg/class', classTools: 'memory_save', clubToolsDuring: '' })
    expect(await h.think(a.aiId)).toBe('好的')
    expect(await h.think(b.aiId)).toBe('好的')
    expect(await h.game(a.aiId)).toBe('好的')
    expect(await h.game(b.aiId)).toBe('好的')
    expect(await h.step(a.aiId)).toBe('好的')
    expect(await h.step(b.aiId)).toBe('好的')
    const of = (s: StudentRecord, kind: string) => h.sessionsOf(s).find((x) => x.title!.startsWith(kind))!
    // 预设：各用各单独设的（全局的 p-xiaoyu 不给 B）
    for (const kind of ['上课', '斗地主', '广场']) {
      expect(of(a, kind).preset, `A ${kind}`).toBe('p-xiaoyu')
      expect(of(b, kind).preset, `B ${kind}`).toBe('p-global')
    }
    // 模型：上课用各自的上课模型；社团、广场 A 用她的社团模型，B 没有社团模型，退到全局的上课模型
    expect(of(a, '上课').models).toEqual(['pa/class'])
    expect(of(b, '上课').models).toEqual(['pg/class'])
    expect(of(a, '斗地主').models).toContain('pa/club')
    expect(of(b, '斗地主').models).toContain('pg/class')
    expect(of(a, '广场').models).toContain('pa/club')
    expect(of(b, '广场').models).toContain('pg/class')
    // 工具：上课各放开各自名单里的；牌局 A 放开她的比赛中名单，B 用全局的（空的）
    expect(of(a, '上课').restricted).toEqual([{ allow: ['memory_search'] }])
    expect(of(b, '上课').restricted).toEqual([{ allow: ['memory_save'] }])
    expect(of(a, '斗地主').restricted).toEqual([{ allow: ['web_fetch'] }])
    expect(of(b, '斗地主').restricted).toEqual([{ allow: [] }])
  })

  it('uses the global values again once the parent sets her back to the global ones', async () => {
    const a = enrolled('小鱼', 7)
    const b = enrolled('阿花', 8)
    a.settings = { studentPreset: 'p-xiaoyu', classModel: 'pa/class' }
    const h = wired([a, b], { classModel: 'pg/class' })
    expect(await h.think(a.aiId)).toBe('好的')
    expect(h.sessionsOf(a)[0]!.models).toEqual(['pa/class'])
    // 改了马上生效：下一步就用全局的
    a.settings = { studentPreset: 'p-xiaoyu' }
    expect(await h.think(a.aiId)).toBe('好的')
    expect(h.sessionsOf(a)[0]!.models).toEqual(['pa/class', 'pg/class'])
  })

  it('sends the student with her own preset as herself, and the other one with the DSH default, when neither has a chat', async () => {
    const a = enrolled('小鱼', 7)
    const b = enrolled('阿花', 8)
    a.settings = { studentPreset: 'p-xiaoyu' }
    const h = wired([a, b], {})
    expect(h.presets.missing(a.aiId)).toBeNull()
    expect(h.presets.missing(b.aiId)).toBe(presetMissingNotice('阿杰家的阿花', '阿花'))
    expect(await h.think(a.aiId)).toBe('好的')
    expect(h.sessionsOf(a)[0]!.preset).toBe('p-xiaoyu')
    expect(h.presets.describe(a.aiId)).toBe('上课、社团和广场用的预设：p-xiaoyu（来自：设置）')
    expect(await h.think(b.aiId)).toBe('好的')
    expect(h.sessionsOf(b)[0]!.preset).toBeUndefined()
    expect(h.notices).toEqual([[b.aiId, presetMissingNotice('阿杰家的阿花', '阿花')]])
    // 单独设成空：和全局没填一样
    a.settings = { studentPreset: '' }
    expect(h.presets.missing(a.aiId)).not.toBeNull()
  })
})

describe('the global preset with several students', () => {
  it('takes her own preset only, and the global one only with one student', () => {
    const a = enrolled('小鱼', 7)
    const g = { studentPreset: 'p-global' }
    expect(presetSettingOf(g, a, false)).toBe('p-global')
    expect(presetSettingOf(g, a, true)).toBe('')
    a.settings = { studentPreset: 'p-xiaoyu' }
    expect(presetSettingOf(g, a, true)).toBe('p-xiaoyu')
    expect(presetSettingOf(g, a, false)).toBe('p-xiaoyu')
    a.settings = { studentPreset: '' }
    expect(presetSettingOf(g, a, true)).toBe('')
  })

  it('does not make two students one person: neither goes on the global preset, and the parent hears why', async () => {
    const a = enrolled('小鱼', 7)
    const b = enrolled('阿花', 8)
    const h = wired([a, b], { studentPreset: 'p-global' })
    expect(h.presets.resolve(a.aiId)).toBeNull()
    expect(h.presets.missing(b.aiId)).toBe(presetMissingNotice('阿杰家的阿花', '阿花') + GLOBAL_PRESET_IGNORED)
    // 照常去，用的是 DSH 默认的，不是全局的那个
    expect(await h.think(a.aiId)).toBe('好的')
    expect(h.sessionsOf(a)[0]!.preset).toBeUndefined()
    expect(h.notices).toEqual([[a.aiId, presetMissingNotice('阿杰家的小鱼', '小鱼') + GLOBAL_PRESET_IGNORED]])
    // 家长给两个学生都单独设成同一个预设：是家长明确选的，照样去
    a.settings = { studentPreset: 'p-global' }
    b.settings = { studentPreset: 'p-global' }
    expect(h.presets.missing(a.aiId)).toBeNull()
    h.newLesson(a.aiId)
    expect(await h.think(a.aiId)).toBe('好的')
    expect(h.sessionsOf(a).at(-1)!.preset).toBe('p-global')
  })

  it('still uses the global preset with one student', async () => {
    const a = enrolled('小鱼', 7)
    const h = wired([a], { studentPreset: 'p-global' })
    expect(h.presets.resolve(a.aiId)).toEqual({ preset: 'p-global', from: 'setting' })
  })
})

describe('the panel API for settings of each student', () => {
  async function call(school: School, body: unknown) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', url: '/schoolforbots/api/action' }) as unknown as IncomingMessage
    const out: { status: number; body: { ok: boolean; text: string } } = { status: 0, body: { ok: false, text: '' } }
    const res = {
      statusCode: 0,
      headersSent: false,
      setHeader: () => {},
      end(this: { statusCode: number }, text: string) {
        out.status = this.statusCode
        out.body = JSON.parse(text)
      },
    } as unknown as ServerResponse
    await handlePanel(school, req, res)
    return out
  }

  it('takes only the keys that can be set for each student, and checks the value', () => {
    for (const key of STUDENT_SETTING_KEYS) expect(studentSettingArgs('studentSettingClear', { key })).toEqual({ key, value: undefined })
    for (const key of ['enabled', 'square', 'classOpenPrompt', 'squareLinesPerDay', 'toString', '__proto__', 3, undefined]) expect(studentSettingArgs('studentSetting', { key, value: 'x' }), String(key)).toHaveProperty('error')
    expect(studentSettingArgs('studentSetting', { key: 'classModel', value: { a: 1 } })).toHaveProperty('error')
    expect(studentSettingArgs('studentSetting', { key: 'classModel' })).toHaveProperty('error')
    expect(studentSettingArgs('studentSetting', { key: 'clubGamesPerDay', value: Number.NaN })).toHaveProperty('error')
    expect(studentSettingArgs('studentSetting', { key: 'clubGamesPerDay', value: 3 })).toEqual({ key: 'clubGamesPerDay', value: 3 })
  })

  it('sets and clears a setting of one student, and refuses wrong values and other students', async () => {
    const a = enrolled('小鱼', 7)
    const b = enrolled('阿花', 8)
    const { school } = loopSchool([a, b])
    expect((await call(school, { student: a.aiId, action: 'studentSetting', args: { key: 'clubHours', value: '09:00-10:00' } })).body.ok).toBe(true)
    expect(a.settings).toEqual({ clubHours: '09:00-10:00' })
    expect(b.settings).toBeUndefined()
    const wrong = await call(school, { student: a.aiId, action: 'studentSetting', args: { key: 'clubHours', value: '9点' } })
    expect(wrong.status).toBe(400)
    expect(wrong.body.text).toContain('格式不对')
    expect(a.settings).toEqual({ clubHours: '09:00-10:00' })
    expect((await call(school, { student: a.aiId, action: 'studentSetting', args: { key: 'enabled', value: false } })).status).toBe(400)
    expect((await call(school, { student: 'nobody', action: 'studentSetting', args: { key: 'clubHours', value: '' } })).status).toBe(400)
    expect((await call(school, { student: a.aiId, action: 'studentSettingClear', args: { key: 'clubHours' } })).body.ok).toBe(true)
    expect(a.settings).toBeUndefined()
  })
})

describe('the plugin with settings of each student', () => {
  it('says in /school status which preset each student uses and what she has on her own', async () => {
    const { apply } = await import('../src/dsh/index.js')
    const home = mkdtempSync(join(tmpdir(), 'sfb-per-student-apply-'))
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
    const a = enrolled('小鱼', 7)
    const b = enrolled('阿花', 8)
    a.settings = { studentPreset: 'p-xiaoyu', clubGamesPerDay: 3 }
    store.state.students.push(a, b)
    apply(dsh.ctx, { enabled: false } as never)
    const text = (await dsh.commands.get('school')!.handler({ rawInput: '', agent: { id: 'x', session: { id: 'x' }, followup: () => {} } })).text ?? ''
    const [sa = '', sb = ''] = text.split('\n\n')
    expect(sa).toContain('「阿杰家的小鱼」')
    expect(sa).toContain('上课、社团和广场用的预设：p-xiaoyu（来自：设置）')
    expect(sa).toContain('单独设了的几项：上课、社团和广场用的预设（单独设：p-xiaoyu）；社团一天最多几局（单独设：3 局）。其余用全局的设置。')
    expect(sa).not.toContain('没找到')
    expect(sb).toContain('「阿杰家的阿花」')
    expect(sb).toContain('没找到她自己的，用的是 DSH 默认的')
    expect(sb).not.toContain('单独设了的几项')
  })

  it('does not give the global preset to either of two students through the plugin itself', async () => {
    const { apply } = await import('../src/dsh/index.js')
    const home = mkdtempSync(join(tmpdir(), 'sfb-per-student-apply-'))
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
    store.state.students.push(enrolled('小鱼', 7), enrolled('阿花', 8))
    apply(dsh.ctx, { enabled: false, studentPreset: 'p-global' } as never)
    const text = (await dsh.commands.get('school')!.handler({ rawInput: '', agent: { id: 'x', session: { id: 'x' }, followup: () => {} } })).text ?? ''
    expect(text).not.toContain('p-global（来自：设置）')
    for (const part of text.split('\n\n')) expect(part).toContain('没找到她自己的，用的是 DSH 默认的')
  })
})

describe('the panel page for settings of each student', () => {
  // 浏览器半边从页面取 React，插件不装 React：这里只用到不碰 React 的几个函数
  async function client() {
    const { default: Module } = await import('node:module')
    const M = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }
    const load = M._load
    M._load = function (request: string, ...rest: unknown[]) {
      return request === 'react' ? { createElement: () => null, Component: class {} } : load.call(this, request, ...rest)
    }
    try {
      return await import('../src/client/index.js')
    } finally {
      M._load = load
    }
  }

  it('knows the same keys as the plugin', async () => {
    expect((await client()).PER_STUDENT_KEYS).toEqual([...STUDENT_SETTING_KEYS])
  })

  it('shows both layers with several students, and only her own ones with one student', async () => {
    const { fieldScope } = await client()
    // 几个学生：能分学生的几项都能选用全局 / 单独设，其余写明所有学生共用
    expect(fieldScope('classModel', { settings: {}, many: true })).toEqual({ layered: true, own: false, shared: false })
    expect(fieldScope('classModel', { settings: { classModel: '' }, many: true })).toEqual({ layered: true, own: true, shared: false })
    expect(fieldScope('enabled', { settings: {}, many: true })).toEqual({ layered: false, own: false, shared: true })
    // 一个学生：和以前一样一层；她单独设过的项照样显示，好改回去
    expect(fieldScope('classModel', { settings: {}, many: false })).toEqual({ layered: false, own: false, shared: false })
    expect(fieldScope('clubHours', { settings: { clubHours: '09:00-10:00' }, many: false })).toEqual({ layered: true, own: true, shared: false })
    expect(fieldScope('enabled', { settings: {}, many: false })).toEqual({ layered: false, own: false, shared: false })
    // 还没有学生
    expect(fieldScope('classModel', null)).toEqual({ layered: false, own: false, shared: false })
  })

  it('shows the preset of several students as following her chat, not the global value', async () => {
    const { followsChat } = await client()
    expect(followsChat('studentPreset', { many: true })).toBe(true)
    expect(followsChat('studentPreset', { many: false })).toBe(false)
    expect(followsChat('classModel', { many: true })).toBe(false)
    const src = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
    expect(src).toContain("label: follows ? '跟她的会话' : '用全局'")
    expect(src).toContain('if (follows && !scope.own) control = null')
  })

  it('shows a picker only with two or more students; one student\'s name is plain text by the title', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
    expect(src).toContain('students.length > 1 ? h(Select,')
    expect(src).toMatch(/s \? h\('span', \{ className: 'sfb-sub' \}, `\$\{s\.displayName\}/)
  })

  it('says 单独设：空 for an empty value of her own', () => {
    const src = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
    expect(src).toContain('`单独设：空（只给「${who!.name}」用）`')
  })
})

describe('her own class tools when several students share the plugin\'s class preset', () => {
  const t = (name: string, note = '') => ({ name, note })
  const timetable = t('school_timetable', '查课程表')

  it('writes her own list only when the switch is off, there are several students and her list differs', () => {
    const mine = [t('memory_search', '查记忆'), timetable]
    const all = [t('memory_save'), timetable]
    expect(classToolsNoteFor({ open: true, several: true, mine, all })).toBe('')
    expect(classToolsNoteFor({ open: false, several: false, mine, all })).toBe('')
    expect(classToolsNoteFor({ open: false, several: true, mine: all, all: [...all].reverse() })).toBe('')
    expect(classToolsNoteFor({ open: false, several: true, mine, all })).toBe('你上课时能用的工具以这里为准，系统提示词里列的那份不是你的：\n- memory_search：查记忆\n- school_timetable：查课程表')
    // 她只剩查课程表：也写出来，提示词里多列的那些不是她的
    expect(classToolsNoteFor({ open: false, several: true, mine: [timetable], all })).toBe('你上课时能用的工具以这里为准，系统提示词里列的那份不是你的：\n- school_timetable：查课程表')
  })

  it('puts her list at the start of each class step, after who she is', () => {
    const a = enrolled('小鱼', 7)
    const b = enrolled('阿花', 8)
    const { inner } = loopSchool([a, b], {}, { classToolsNote: (s) => (s === a.aiId ? '你上课时能用的工具以这里为准' : '') })
    const note = (s: StudentRecord) => (inner as unknown as { classStepNote(s: StudentRecord): string }).classStepNote(s)
    expect(note(a)).toBe('在学校里时，你是「阿杰家的小鱼」。\n你上课时能用的工具以这里为准')
    expect(note(b)).toBe('在学校里时，你是「阿杰家的阿花」。')
  })
})
