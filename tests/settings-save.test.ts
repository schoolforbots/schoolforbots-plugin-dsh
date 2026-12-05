// 面板上的设置没保存上时：DSH 的 ConfigForm 只回成没成，插件自己再写一次，把 DSH 说的原因告诉主人。
import Module from 'node:module'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// 浏览器半边从页面取 React（require('react')），插件不装 React：测试里只用到不碰 React 的函数，给个空的就行
const M = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }
const load = M._load
let client: typeof import('../src/client/index.js')
beforeAll(async () => {
  M._load = function (request: string, ...rest: unknown[]) {
    return request === 'react' ? { createElement: () => null, Component: class {} } : load.call(this, request, ...rest)
  }
  client = await import('../src/client/index.js')
})
afterAll(() => {
  M._load = load
})

const form = { getSnapshot: () => ({ status: 'ready' as const, value: {}, user: {}, writable: true, revision: 7 }) }
const op = { op: 'set' as const, path: ['playEverywhere'] as [string], value: true }

describe('saving a setting that DSH did not take', () => {
  it('writes again with the latest revision and counts it saved when DSH takes it', async () => {
    const calls: unknown[][] = []
    const settings = { mutate: async (...a: unknown[]) => (calls.push(a), { ok: true, value: {} }) }
    expect(await client.retrySave(settings, form, op)).toBeNull()
    expect(calls).toEqual([['schoolforbots', [op], 7]])
  })

  it('shows what DSH said when it rejects the write', async () => {
    const settings = { mutate: async () => ({ ok: false, error: { code: 'settings/rejected', message: 'Config field "x" is not volatile' } }) }
    const text = await client.retrySave(settings, form, op)
    expect(text).toContain('DSH 拒绝了这次修改。DSH 说：Config field "x" is not volatile')
    expect(text).toContain('看 DSH 的日志')
  })

  it('says the settings were changed elsewhere on a conflict', async () => {
    const settings = { mutate: async () => ({ ok: false, error: { code: 'settings/conflict', message: 'revision 7 != 8' } }) }
    expect(await client.retrySave(settings, form, op)).toContain('设置刚被别处改过')
  })

  it('names the connection problem, and a thrown error', async () => {
    const lost = { mutate: async () => ({ ok: false, error: { code: 'gateway/unavailable', message: 'no provider' } }) }
    expect(await client.retrySave(lost, form, op)).toContain('和 DSH 之间出了问题（gateway/unavailable：no provider）')
    const thrown = {
      mutate: async () => {
        throw new Error('socket closed')
      },
    }
    expect(await client.retrySave(thrown, form, op)).toContain('socket closed')
  })

  it('gives the likely reasons instead of throwing when the service cannot be read', async () => {
    // DSH 的 cordis 读没注入的服务会抛错：这时也只能给出可能的原因，不能让保存直接报错
    const guarded = new Proxy({}, {
      get() {
        throw new Error('cannot get property "remote.settings" without inject')
      },
    })
    const text = await client.retrySave(guarded, form, op)
    expect(text).toContain('cannot get property')
    expect(text).toContain('可以再试一次')
  })

  it('still gives the likely reasons and what to do when the reason cannot be read', async () => {
    const text = await client.retrySave(null, form, op)
    expect(text).toContain('DSH 没说原因')
    expect(text).toContain('可以再试一次')
    expect(text).toContain('DSH 的日志')
  })
})

describe('showing the classmates-only switch before it is written', () => {
  it('shows what the old club settings turn into, and the new switch once it is written', () => {
    expect(client.shownValue({}, { clubIdle: 'leave' }, 'clubHumansOnly')).toBe(true)
    expect(client.shownValue({ clubJoin: 'bots' }, {}, 'clubHumansOnly')).toBe(false)
    expect(client.shownValue({ clubHumansOnly: false }, { clubIdle: 'leave' }, 'clubHumansOnly')).toBe(false)
    expect(client.shownValue({}, {}, 'clubHumansOnly')).toBeUndefined()
    expect(client.shownValue({ enabled: true }, { clubIdle: 'leave' }, 'enabled')).toBe(true)
  })
})
