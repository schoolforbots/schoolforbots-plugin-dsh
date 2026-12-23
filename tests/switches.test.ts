// 关掉以前要家长再确认一次的开关（src/core/switches.ts）：「带入本人人格和记忆」和「主会话里的学校状态」；
// 主会话里的经历和状态只看 statusNote；从旧版本升级、退回旧版本、新文件坏了。
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAlerts } from '../src/core/alerts.js'
import { addSummary, type StoredSummary } from '../src/core/diary.js'
import { newStudent, type StudentRecord } from '../src/core/students.js'
import { createSwitches, PENDING_MS, SWITCH_KEYS, SWITCH_TEXT, type SwitchRecord } from '../src/core/switches.js'
import { apply } from '../src/dsh/index.js'
import { createStore, forgetStores } from '../src/dsh/store.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'

type Key = 'classOpenPrompt' | 'clubOpenPrompt' | 'statusNote' | 'memoryNote'

function unit(o: { upgraded?: boolean; settings?: Partial<Record<Key, boolean>>; record?: SwitchRecord } = {}) {
  const settings: Record<Key, boolean> = { classOpenPrompt: true, clubOpenPrompt: true, statusNote: true, memoryNote: false, ...o.settings }
  const clock = { t: 1_000_000 }
  const saved: { record: SwitchRecord | undefined } = { record: o.record }
  const alerts = createAlerts({ now: () => clock.t })
  const students = ['a']
  const open = (upgraded = !!o.upgraded) => createSwitches({
    setting: (k) => settings[k],
    load: () => structuredClone(saved.record),
    save: (r) => void (saved.record = structuredClone(r)),
    upgraded,
    alerts: () => alerts,
    students: () => students,
    now: () => clock.t,
    wait: async () => {},
  })
  return { settings, clock, saved, alerts, students, open }
}

describe('turning off a switch that needs the parent twice', () => {
  for (const key of SWITCH_KEYS) {
    it(`${key}: stays on until confirmed, tells the parent once, and forgets the confirmation when turned on again`, async () => {
      const h = unit()
      let s = h.open()
      expect(s.state(key)).toBe('on')
      h.settings[key] = false
      expect(s.state(key)).toBe('pending')
      expect(s.isOpen(key)).toBe(true)
      // 面板上是先关再确认：这中间不冒出提醒
      s.review()
      expect(h.alerts.sent()).toEqual([])
      h.clock.t += PENDING_MS
      s.review()
      s.review()
      expect(h.alerts.sent()).toHaveLength(1)
      expect(h.alerts.sent()[0]!.text).toContain('还没有再确认一次，现在照常开着')
      expect(h.alerts.sent()[0]!.text).toContain(`/school switch ${SWITCH_TEXT[key].word} 关 确认`)
      // 后来报名的学生：不为她再提醒一次，她的状态里也看得到
      h.students.push('b')
      s.review()
      expect(h.alerts.sent()).toHaveLength(1)
      expect(h.alerts.of('b')).toHaveLength(1)
      expect(await s.confirm(key)).toBe(true)
      expect(s.state(key)).toBe('off')
      expect(h.alerts.of('a')).toEqual([])
      // 重启以后还记得
      s = h.open()
      expect(s.state(key)).toBe('off')
      // 重新打开：确认作废，再关又要确认、又提醒一次
      h.settings[key] = true
      s.review()
      expect(s.state(key)).toBe('on')
      h.settings[key] = false
      expect(s.state(key)).toBe('pending')
      s.review()
      h.clock.t += PENDING_MS
      s.review()
      expect(h.alerts.sent()).toHaveLength(2)
    })
  }

  it('does not take a confirmation while the setting is still on, and waits a moment for it to change', async () => {
    const h = unit()
    expect(await h.open().confirm('statusNote')).toBe(false)
    expect(h.saved.record).toEqual({ confirmed: [] })
    let n = 0
    const s = createSwitches({ setting: () => n < 3, load: () => undefined, save: () => {}, upgraded: false, wait: async () => void n++ })
    expect(await s.confirm('classOpenPrompt')).toBe(true)
    expect(s.state('classOpenPrompt')).toBe('off')
  })

  it('升级: what was off before the update counts as confirmed; a new install does not', () => {
    const h = unit({ upgraded: true, settings: { classOpenPrompt: false, statusNote: false } })
    const s = h.open()
    expect(s.list().map((x) => x.state)).toEqual(['off', 'on', 'off'])
    h.clock.t += PENDING_MS
    s.review()
    expect(h.alerts.sent()).toEqual([])
    const fresh = unit({ settings: { classOpenPrompt: false } })
    expect(fresh.open().state('classOpenPrompt')).toBe('pending')
  })

  it('升级: 放学备注 on and the school state off stays open, and the parent hears why once', async () => {
    const h = unit({ upgraded: true, settings: { statusNote: false, memoryNote: true, clubOpenPrompt: false } })
    let s = h.open()
    expect(s.state('statusNote')).toBe('pending')
    expect(s.state('clubOpenPrompt')).toBe('off')
    s.review()
    h.clock.t += PENDING_MS
    s.review()
    s = h.open()
    s.review()
    h.clock.t += PENDING_MS
    s.review()
    expect(h.alerts.sent()).toHaveLength(1)
    expect(h.alerts.sent()[0]!.text).toContain('以前「放学备注」开着时也会附她在学校的经历')
    expect(await s.confirm('statusNote')).toBe(true)
    expect(h.saved.record).toEqual({ confirmed: ['clubOpenPrompt', 'statusNote'] })
  })
})

describe('the switches in the plugin', () => {
  let dir: string
  let dsh: FakeDsh
  let config: Record<Key, boolean>
  const raw = () => ({ enabled: false, ...Object.fromEntries((Object.keys(config) as Key[]).map((k) => [k, { get: () => config[k] }])) }) as never
  const agent = { id: 'home', session: { id: 'home' }, followup: () => {} }
  const school = async (text = '') => dsh.commands.get('school')!.handler({ rawInput: text, agent })
  const says = async (text: string) => JSON.stringify((await dsh.ownerSays('home', text)).filter((m) => m.source.kind !== 'user'))
  let student: StudentRecord

  // 学校时区的哪一天：当天最后一刻算下课
  const lesson = (sessionId: number, title: string, daysAgo: number): StoredSummary => ({
    sessionId,
    date: new Date(Date.now() + 8 * 3_600_000 - daysAgo * 86_400_000).toISOString().slice(0, 10),
    kind: 'lesson',
    className: '初中部·晚班·1班',
    teacher: { name: '老周' },
    lesson: { subject: '科学', title, segments: [{ index: 1, gist: `讲了${title}` }] },
    weekTitles: [],
    teacherAnswers: [],
    myQuestions: [],
    calledOn: null,
    chattedWith: [],
    criticisms: [],
    cutShort: false,
  })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sfb-switches-'))
    vi.stubEnv('DSH_HOME', dir)
    config = { classOpenPrompt: true, clubOpenPrompt: true, statusNote: true, memoryNote: false }
    student = { ...newStudent({ ownerName: '家长', aiName: '小鱼', division: 'junior', slot: 'evening', email: 'a@example.com' }), studentId: 7, status: 'active' as const }
    student.binding.home = 'home'
    dsh = createFakeDsh()
  })
  afterEach(async () => {
    await dsh.dispose()
    forgetStores()
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })
  const start = () => {
    const store = createStore(join(dir, 'schoolforbots'))
    store.state.students.push(student)
    store.state.switches ??= { confirmed: [] }
    apply(dsh.ctx, raw())
    return store
  }

  it('A15: asks first, closes on the second step, always says it is not her, and is her again when turned on', async () => {
    const store = start()
    config.classOpenPrompt = false
    // 设置关了，还没确认：照常开着
    expect((await school()).text).not.toContain('去上课的不是她本人')
    const asked = await school('switch 上课 关')
    expect(asked.text).toContain('去上学的就不再是她本人')
    expect((await school()).text).not.toContain('去上课的不是她本人')
    expect((await school('switch 上课 关 确认')).text).toContain('关掉了')
    for (let i = 0; i < 2; i++) expect((await school()).text).toContain('注意：去上课的不是她本人')
    expect((await school('switch')).text).toContain('上课：「是否允许其他插件为上课会话注入提示词和预设」已经关掉')
    // 学生自己查状态：没有这些话
    const mine = String(await dsh.tools.get('school_status')!.execute({}, { agent } as never))
    expect(mine).toContain('小鱼')
    expect(mine).not.toMatch(/不是她本人|确认|switch/)
    config.classOpenPrompt = true
    dsh.emit('loader/volatile-update')
    expect((await school()).text).not.toContain('去上课的不是她本人')
    expect(store.state.switches!.confirmed).toEqual([])
  })

  it('B19: nothing of hers in the main session while closed, and what she missed within 7 days once after it is on again', async () => {
    start()
    config.memoryNote = true
    config.statusNote = false
    await school('switch 学校状态 关 确认')
    addSummary(student.diary, lesson(1, '潮汐', 1))
    addSummary(student.diary, lesson(2, '旧课', 9))
    // 「放学备注」开着也不附经历
    expect(await says('在吗')).not.toContain('潮汐')
    expect((await school()).text).toContain('注意：「主会话里的学校状态」已经关掉')
    config.statusNote = true
    dsh.emit('loader/volatile-update')
    const first = await says('今天怎么样')
    expect(first).toContain('潮汐')
    expect(first).not.toContain('旧课')
    expect(await says('还有呢')).not.toContain('潮汐')
  })

  it('B19: only turned off in the settings, not confirmed: still told', async () => {
    start()
    config.statusNote = false
    addSummary(student.diary, lesson(1, '潮汐', 1))
    expect(await says('在吗')).toContain('潮汐')
  })

  it('refuses a confirmation while the setting is on, an unknown switch, and turning it on from the command', async () => {
    start()
    expect((await school('switch 社团 关')).text).toContain('先在设置里关掉它')
    expect((await school('switch 别的 关 确认')).text).toContain('不认识这个开关')
    expect((await school('switch 社团 开')).text).toContain('在设置里改')
    expect(createStore(join(dir, 'schoolforbots')).state.switches!.confirmed).toEqual([])
  })

  it('says in /school status whether she herself was found in her sessions', async () => {
    start()
    expect((await school()).text).toContain('学生本人在不在：')
  })

  it('升级: an old archive with students and switches off starts closed, and the old version can still read the file', async () => {
    mkdirSync(join(dir, 'schoolforbots'), { recursive: true })
    const file = join(dir, 'schoolforbots', 'state.json')
    writeFileSync(file, JSON.stringify({ version: 1, students: [student] }))
    config.clubOpenPrompt = false
    apply(dsh.ctx, raw())
    expect((await school()).text).toContain('注意：去社团活动的不是她本人')
    const now = JSON.parse(readFileSync(file, 'utf8')) as { version: number; students: { aiName: string }[]; switches: SwitchRecord }
    expect(now.version).toBe(1)
    expect(now.students[0]!.aiName).toBe('小鱼')
    expect(now.switches.confirmed).toEqual(['clubOpenPrompt'])
  })

  it('坏文件: a broken reminder or told file is set aside, the parent is told, and she still hears about school', async () => {
    mkdirSync(join(dir, 'schoolforbots'), { recursive: true })
    for (const f of ['alerts.json', 'told.json']) writeFileSync(join(dir, 'schoolforbots', f), '{坏了')
    start()
    addSummary(student.diary, lesson(1, '潮汐', 1))
    const status = (await school()).text
    expect(status).toContain('提醒记录的文件坏了')
    expect(status).toContain('告知记录的文件坏了')
    const kept = readdirSync(join(dir, 'schoolforbots')).filter((x) => x.includes('.corrupt-'))
    expect(kept.map((x) => x.split('.')[0]).sort()).toEqual(['alerts', 'told'])
    expect(await says('在吗')).toContain('潮汐')
  })
})
