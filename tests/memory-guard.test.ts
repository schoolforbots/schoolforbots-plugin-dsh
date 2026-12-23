import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { newStudent } from '../src/core/students.js'
import { apply } from '../src/dsh/index.js'
import { createStore, forgetStores } from '../src/dsh/store.js'
import { createFakeDsh } from './fake-dsh.js'

it('tells only the parent when the memory plugins may share memory, rechecks changes, and stops nothing of hers', async () => {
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
    expect(await status()).not.toContain('Prime Memory')
    store.state.students.push(students[1]!)
    expect(await status()).toMatch(/记忆插件：.*Prime Memory/)
    expect(await status()).not.toMatch(/暂停|先不去/)
    const memory = async () => String(await dsh.tools.get('school_memory')!.execute({}, {
      agent: { id: 'home', session: { id: 'home' }, followup: () => {} },
    }))
    // 她的工具照常，回的话里没有这件事
    expect(await memory()).toContain('家长家的甲')
    expect(await memory()).not.toContain('Prime Memory')
    // 学校的会话照常走一步，消息里也没有
    const entered = await dsh.preStep({ id: 'class', followup: () => {} }, [
      { id: 'a', role: 'user', content: [{ type: 'text', text: '活动' }], source: { kind: 'schoolforbots' } },
    ])
    expect(entered.kind).toBe('enter')
    expect(JSON.stringify(entered)).toContain('活动')
    expect(JSON.stringify(entered)).not.toMatch(/Prime Memory|共用记忆/)
    expect(await dsh.ownerSays('class', '家长接手')).not.toEqual([])
    memento.disabled = false
    // 几项都有问题：逐项列全
    expect(await status()).toMatch(/记忆插件：.*Prime Memory.*historyAgents/)
    prime.disabled = true
    expect(await status()).toMatch(/记忆插件：.*historyAgents/)
    expect(await status()).not.toContain('Prime Memory')
    config.recall.historyAgents = 'current'
    expect(await status()).toContain('按预设检查')
    expect(await memory()).toContain('家长家的甲')
    expect(await status()).not.toMatch(/historyAgents|sharedUserGlobals/)
    expect(query).toHaveBeenCalledWith({ limit: 1 }, { agentKey: '', bump: false })
    shared = 1
    expect(await status()).toMatch(/记忆插件：.*仍有共享记忆/)
    shared = 0
    config.sharedUserGlobals = true
    expect(await status()).toMatch(/记忆插件：.*sharedUserGlobals/)
    config.sharedUserGlobals = false
    // 预设重复、两份记忆：各是一条提醒，后台复查时提醒家长，她照常参加
    const watched = async (re: RegExp) => {
      await vi.waitFor(async () => expect(await status()).toMatch(re), { timeout: 8000, interval: 100 })
      expect(await memory()).toContain('家长家的甲')
      expect(await memory()).not.toMatch(/共用|两份/)
    }
    students[1]!.settings = { studentPreset: '甲' }
    await watched(/「家长家的甲」「家长家的乙」可能共用预设.*照常参加.*可能判断错/)
    students[1]!.settings = { studentPreset: '乙' }
    students[0]!.binding.homePreset = '丙'
    await watched(/「家长家的甲」的主会话和上学用的预设不一样.*记成两份.*照常参加.*可能判断错/)
    students[0]!.binding.homePreset = '甲'
    await vi.waitFor(async () => expect(await status()).not.toContain('记成两份'), { timeout: 8000, interval: 100 })
    memento.disabled = true
    delete services.memory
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
}, 40_000)
