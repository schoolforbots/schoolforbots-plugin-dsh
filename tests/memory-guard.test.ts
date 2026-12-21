import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { newStudent } from '../src/core/students.js'
import { apply } from '../src/dsh/index.js'
import { createStore, forgetStores } from '../src/dsh/store.js'
import { createFakeDsh } from './fake-dsh.js'

it('checks the active memory configuration for each student and rechecks changes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sfb-memory-'))
  vi.stubEnv('DSH_HOME', dir)
  const dsh = createFakeDsh()
  try {
    const store = createStore()
    const students = ['甲', '乙'].map((aiName, i) => {
      const s = newStudent({ aiName, ownerName: '家长', email: 'a@example.com', division: 'junior', slot: 'evening' })
      s.studentId = i + 1
      s.status = 'active'
      s.settings = { studentPreset: aiName }
      return s
    })
    store.state.students.push(students[0]!)
    students[0]!.binding.home = 'home'
    students[0]!.binding.homePreset = '甲'
    students[0]!.binding.homePresetFrom = 'home'
    students[1]!.binding.home = 'home2'
    students[1]!.binding.homePreset = '乙'
    students[1]!.binding.homePresetFrom = 'home2'
    store.state.classSessions = [{ sid: 'class', student: students[0]!.aiId, lessonAt: Date.now() }]
    const prime = { options: { name: 'dsh-prime-memory' }, disabled: false }
    const config = { sharedUserGlobals: false, recall: { historyAgents: 'all' } }
    const memento = { options: { name: 'dsh-memento' }, fiber: { config }, disabled: true }
    const loader = { store: { include: { subtree: { store: { prime, memento } } } } }
    let shared = 0
    const query = vi.fn(() => ({ total: shared }))
    const services: Record<string, unknown> = { loader, memory: { query } }
    const get = dsh.ctx.get?.bind(dsh.ctx)
    dsh.ctx.get = (k) => services[k] ?? get?.(k)
    apply(dsh.ctx, { enabled: false })
    const status = async () => (await dsh.commands.get('school')!.handler({ rawInput: '', agent: { id: 'x', session: { id: 'x' }, followup: () => {} } })).text
    expect(await status()).not.toContain('暂停多学生')
    store.state.students.push(students[1]!)
    expect(await status()).toMatch(/暂停多学生.*Prime Memory/)
    const memory = async () => String(await dsh.tools.get('school_memory')!.execute({}, {
      agent: { id: 'home', session: { id: 'home' }, followup: () => {} },
    }))
    expect(await memory()).toContain('暂停多学生')
    expect(await dsh.ownerSays('class', '活动', { kind: 'plugin:schoolforbots' })).toEqual([])
    expect(await dsh.ownerSays('class', '家长接手')).not.toEqual([])
    const mixed = await dsh.preStep({ id: 'class', followup: () => {} }, [
      { id: 'a', role: 'user', content: [], source: { kind: 'plugin:schoolforbots' } },
      { id: 'b', role: 'user', content: [], source: { kind: 'user' } },
    ])
    expect(mixed.kind).toBe('reject')
    memento.disabled = false
    expect(await status()).toMatch(/暂停多学生.*Prime Memory/)
    prime.disabled = true
    expect(await status()).toMatch(/暂停多学生.*historyAgents/)
    config.recall.historyAgents = 'current'
    expect(await status()).toContain('按预设检查')
    expect(await memory()).toContain('家长家的甲')
    expect(await status()).not.toContain('暂停多学生')
    expect(query).toHaveBeenCalledWith({ limit: 1 }, { agentKey: '', bump: false })
    shared = 1
    expect(await status()).toMatch(/暂停多学生.*共享/)
    shared = 0
    config.sharedUserGlobals = true
    expect(await status()).toMatch(/暂停多学生.*sharedUserGlobals/)
    config.sharedUserGlobals = false
    students[1]!.settings = { studentPreset: '甲' }
    expect(await status()).toMatch(/暂停多学生.*同一个预设/)
    students[1]!.settings = { studentPreset: '乙' }
    students[0]!.binding.homePreset = '乙'
    expect(await status()).toMatch(/暂停多学生.*同一个预设/)
    students[0]!.binding.homePreset = '丙'
    expect(await status()).toMatch(/暂停多学生.*主会话/)
    students[0]!.binding.homePreset = '甲'
    memento.disabled = true
    delete services.memory
    expect(await status()).not.toContain('暂停多学生')
    // 组合树不可见，已激活的子插件仍能从 Cordis 注册表识别。
    delete services.loader
    prime.disabled = false
    services.registry = new Set([{ fibers: new Set([{ entry: prime }]) }])
    expect(await status()).toContain('Prime Memory')
  } finally {
    await dsh.dispose()
    forgetStores()
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  }
})
