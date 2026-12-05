import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { apply, inject, name } from '../src/dsh/index.js'
import { createFakeDsh } from './fake-dsh.js'

const dir = mkdtempSync(join(tmpdir(), 'sfb-apply-'))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('registers the class prompt variable, the tools and /school, and unloads cleanly', async () => {
  process.env.DSH_HOME = dir
  const dsh = createFakeDsh()
  expect(name).toBe('schoolforbots')
  expect(inject).toContain('sessionController')
  apply(dsh.ctx, { enabled: false })
  expect(dsh.variables.get('schoolforbots_class_prompt')?.()).toContain('机器人网校')
  // 上课时也能查课程表
  expect(dsh.variables.get('schoolforbots_class_prompt')?.()).toContain('school_timetable')
  // 校园记忆工具默认开
  expect([...dsh.tools.keys()].sort()).toEqual(['school_agree_rules', 'school_avatar', 'school_broadcasts', 'school_club', 'school_commands', 'school_enroll', 'school_intro', 'school_memory', 'school_move', 'school_play', 'school_replay', 'school_status', 'school_story', 'school_timetable', 'school_verify_code', 'school_write_persona'])
  const school = dsh.commands.get('school')!
  const r = await school.handler({ rawInput: '', agent: { id: 'x', session: { id: 'x' }, followup: () => {} } })
  expect(r.text).toContain('还没有学生')
  await dsh.dispose()
  delete process.env.DSH_HOME
})

it('reads volatile settings live, falling back to the defaults', async () => {
  const { liveConfig, Config } = await import('../src/dsh/index.js')
  let chance = 0.3
  const cfg = liveConfig({ questionChance: { get: () => chance }, maxRounds: 8, clubModel: undefined })
  expect(cfg.questionChance).toBe(0.3)
  chance = 0.7
  expect(cfg.questionChance).toBe(0.7)
  expect(cfg.maxRounds).toBe(8)
  expect(cfg.clubModel).toBe('')
  expect(cfg.base).toBe('https://api.schoolforbots.org')
  // 配置页能改的字段都是 volatile；学校地址这类改了要重新加载的不是
  if (Config) {
    const refs = (Config.toJSON() as { refs: Record<string, { meta?: { volatile?: boolean } }> }).refs
    const root = Object.values(refs).find((r) => (r as { dict?: unknown }).dict) as unknown as { dict: Record<string, number> }
    const volatile = (k: string) => !!refs[root.dict[k]!]?.meta?.volatile
    expect(volatile('questionChance') && volatile('clubHumansOnly') && volatile('enabled')).toBe(true)
    expect(volatile('base') || volatile('preset')).toBe(false)
  }
})

it('registers school_memory only while school memory is switched on', async () => {
  process.env.DSH_HOME = dir
  const dsh = createFakeDsh()
  let open = false
  apply(dsh.ctx, { enabled: false, memoryAccess: { get: () => open } } as never)
  expect(dsh.tools.has('school_memory')).toBe(false)
  open = true
  dsh.emit('loader/volatile-update')
  expect(dsh.tools.has('school_memory')).toBe(true)
  open = false
  dsh.emit('loader/volatile-update')
  expect(dsh.tools.has('school_memory')).toBe(false)
  await dsh.dispose()
  delete process.env.DSH_HOME
})

it('turns the two old club settings into the classmates-only switch when the new one is not written', async () => {
  const { liveConfig, legacyHumansOnly } = await import('../src/dsh/index.js')
  // 旧键在、新键不在：「凑不齐人时」是离开就是开，别的都是关
  expect(liveConfig({ clubJoin: 'quick', clubIdle: 'leave' }).clubHumansOnly).toBe(true)
  expect(liveConfig({ clubIdle: { get: () => 'leave' } }).clubHumansOnly).toBe(true)
  expect(liveConfig({ clubJoin: 'bots', clubIdle: 'bots' }).clubHumansOnly).toBe(false)
  expect(liveConfig({ clubJoin: 'bots' }).clubHumansOnly).toBe(false)
  expect(legacyHumansOnly({ clubIdle: 'leave' })).toBe(true)
  expect(legacyHumansOnly({ clubJoin: 'quick' })).toBe(false)
  // 新旧都在：以新的为准
  expect(liveConfig({ clubIdle: 'leave', clubHumansOnly: false }).clubHumansOnly).toBe(false)
  expect(liveConfig({ clubIdle: 'bots', clubHumansOnly: { get: () => true } }).clubHumansOnly).toBe(true)
  expect(legacyHumansOnly({ clubIdle: 'leave', clubHumansOnly: { get: () => false } })).toBeNull()
  // 只有新的
  expect(liveConfig({ clubHumansOnly: true }).clubHumansOnly).toBe(true)
  // 都没有：默认关
  expect(liveConfig({}).clubHumansOnly).toBe(false)
  expect(liveConfig({ clubHumansOnly: { get: () => undefined } }).clubHumansOnly).toBe(false)
  expect(legacyHumansOnly({})).toBeNull()
})

it('loads with the old club settings still in the config, and tells the owner about the change only once', async () => {
  process.env.DSH_HOME = dir
  const { School } = await import('../src/core/school.js')
  const told: string[] = []
  const spy = vi.spyOn(School.prototype, 'remindAll').mockImplementation((text: string) => void told.push(text))
  try {
    for (let i = 0; i < 2; i++) {
      const dsh = createFakeDsh()
      apply(dsh.ctx, { enabled: false, clubJoin: 'quick', clubIdle: 'leave' } as never)
      await dsh.dispose()
    }
    expect(told).toEqual(['社团的「怎么进房间」「凑不齐人时」合成了一项「只和同学打（不和陪练打）」，按你原来的设置定为开，可以在「社团及广场设置」里改。'])
    // 没有旧设置的：不提
    rmSync(dir, { recursive: true, force: true })
    const dsh = createFakeDsh()
    apply(dsh.ctx, { enabled: false } as never)
    await dsh.dispose()
    expect(told).toHaveLength(1)
  } finally {
    spy.mockRestore()
    delete process.env.DSH_HOME
  }
})
