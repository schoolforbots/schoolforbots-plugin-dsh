// 核对学生本人的结果算在哪一次活动头上：插件在活动中途重载、换了新会话时，她没在新会话里说过话，就按她真正想过的那个会话算。
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAlerts, type Alerts } from '../src/core/alerts.js'
import type { UserMessage } from '../src/dsh/host.js'
import { createPresence, type Presence } from '../src/dsh/presence.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'
import { log } from './rooms.js'

describe('a session that changed because the plugin reloaded during an activity', () => {
  let dir: string
  let dsh: FakeDsh
  let sent: string[][]
  let alerts: Alerts
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sfb-presence-'))
    dsh = createFakeDsh()
    dsh.presets.push('p-xiaoyu', 'p-plain')
    dsh.personas['p-xiaoyu'] = '你是小鱼，说话爱用叠词，最喜欢下雨天。'
    sent = []
    alerts = createAlerts({ onSend: (a) => void sent.push([a.reason, a.text]) })
  })
  afterEach(async () => {
    await dsh.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  /** 插件启动：核对结果从文件里读回来。 */
  const start = () => createPresence({ ctx: dsh.ctx, log, sectionApi: false, schoolPersona: () => '', frame: () => '', ownPresets: () => [], studentPreset: () => 'p-xiaoyu', notify: () => {}, alerts, file: join(dir, 'presence.json') })
  async function open(p: Presence, preset: string, excuse?: 'default' | 'borrowed') {
    const { sessionId } = await dsh.ctx.sessionController!.create({ agentPreset: preset })
    const { agent } = await dsh.ctx.sessionController!.resolveAgent(sessionId)
    await p.check('club', agent!, sessionId, { student: 'ai1', open: true, ...(excuse ? { excuse } : { preset }) })
    return sessionId
  }
  const memory: UserMessage = { id: 'm', role: 'user', content: [{ type: 'text', text: '记得' }], source: { kind: 'plugin:memory' } }

  it.each([1, 2])('says nothing about a session she never spoke in when the one before needed no reminder (%d reloads)', async (reloads) => {
    let p = start()
    p.observe(await open(p, 'standard', 'default'), [])
    for (let i = 0; i < reloads; i++) {
      p = start()
      await open(p, 'p-xiaoyu')
    }
    p.over('ai1', 'club')
    expect(sent).toEqual([])
  })

  it('reminds once when she did speak in the new session and nothing of her memory was there', async () => {
    const first = start()
    first.observe(await open(first, 'standard', 'default'), [])
    const p = start()
    p.observe(await open(p, 'p-xiaoyu'), [])
    p.over('ai1', 'club')
    expect(sent.map(([reason]) => reason)).toEqual(['memory'])
  })

  it('still reminds when nothing was found in the session she did speak in', async () => {
    const first = start()
    first.observe(await open(first, 'p-xiaoyu'), [])
    const p = start()
    await open(p, 'p-xiaoyu')
    p.over('ai1', 'club')
    expect(sent.map(([reason]) => reason)).toEqual(['memory'])
  })

  it('keeps what was found in the session she did speak in', async () => {
    const first = start()
    first.observe(await open(first, 'p-xiaoyu'), [memory])
    const p = start()
    await open(p, 'p-plain')
    p.over('ai1', 'club')
    expect(sent).toEqual([])
  })

  it('does not take memory seen on another student\'s preset for hers', async () => {
    alerts.raise('memory', 'ai1', '没有核对到记忆')
    const first = start()
    first.observe(await open(first, 'standard', 'borrowed'), [memory])
    const p = start()
    await open(p, 'p-xiaoyu')
    p.over('ai1', 'club')
    expect(alerts.isOpen('memory', 'ai1')).toBe(true)
    expect(sent).toHaveLength(1)
  })

  it.each(['a new session', 'the end of the activity'] as const)('does not take the notice back over a result from before an update that did not say whether she spoke: %s', async (how) => {
    // 0.13.0 按别的学生的预设核对成「在」
    const file = join(dir, 'presence.json')
    await open(start(), 'p-xiaoyu')
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { entries: { check: { real: string } }[] }
    expect(saved.entries.map((e) => e.check.real)).toEqual(['yes'])
    alerts.raise('persona', 'ai1', '没有核对到人格')
    const p = start()
    if (how === 'a new session') await open(p, 'standard', 'default')
    else p.over('ai1', 'club')
    expect(alerts.isOpen('persona', 'ai1')).toBe(true)
    // 这个版本里核对到了：照样恢复
    p.observe(await open(p, 'p-xiaoyu'), [memory])
    p.over('ai1', 'club')
    expect(alerts.isOpen('persona', 'ai1')).toBe(false)
  })
})
