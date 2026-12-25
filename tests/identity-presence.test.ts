// 去掉 DSH 自带的身份说明以后，“学生本人在不在”的结果、原因和提醒都和不去掉时一样。
// EXPECTED 是在没有这个改动的版本上跑出来的，不能照着现在的代码改。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAlerts } from '../src/core/alerts.js'
import type { UserMessage } from '../src/dsh/host.js'
import { createIdentity, type IdentityOptions } from '../src/dsh/identity.js'
import { createPresence } from '../src/dsh/presence.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'
import { log } from './rooms.js'

const PERSONA = 'deployment:persona-prefix'
const T2 = 'You are a coding agent powered by the {{model}} model.'
const NEW_T2 = 'You are a brand new helper on the {{model}} model.'
const HERS = '你是小鱼，说话爱用叠词，最喜欢下雨天。'
const LIKE_T1 = 'You are an AI agent powered by DeepSeek Harness, and your name is 小鱼.'
const LIKE_T4 = 'Current DeepSeek Harness Web GUI URL 小鱼.'
const SHIPPED = {
  sections: [
    { name: 'harness:identity', text: 'You are an AI agent powered by DeepSeek Harness.' },
    { name: 'harness:source', text: 'The runtime context names the DeepSeek Harness implementation checkout.' },
    { name: 'app:web-surface', text: 'You are interacting with the user through the DeepSeek Harness Web GUI.' },
  ],
  contexts: [{ name: 'app:web-surface', text: 'Current DeepSeek Harness Web GUI URL: "http://127.0.0.1:3080".' }],
}

/** 系统级的那一句：没变、改了文字、整段没了。 */
const DSH_LINE = { same: T2, reworded: NEW_T2, gone: null }
/** 别的插件在会话里对她的人设做了什么。 */
const OTHERS = {
  nothing: undefined,
  removed: null,
  rewritten: '你是别的插件写的助手。',
  'put back to the old line': T2,
}
const KINDS = ['class', 'club', 'square'] as const

const PRESETS = { 'DSH\'s own line': T2, 'her own words': HERS, 'a start like T1': LIKE_T1, 'a start like the runtime context': LIKE_T4 }
type Row = [preset: keyof typeof PRESETS, dshLine: keyof typeof DSH_LINE, other: keyof typeof OTHERS, real: string, why: string]

const IS = '会话用的是学生的预设「hers」，但'
const looked = (why: string, feature: string) => `${IS}${why}（找的是她的预设「hers」里人设开头的「${feature}」）`
const MISSING = '系统提示词里人设那一段不见了（可能被别的插件去掉了）'
const CHANGED = '人设那一段被改成了别的内容（可能被别的插件改过）'
const DSHS = '人设那一段被换成了 DSH 自带的人设'
const [LINE, OWN] = ['You are a coding age', HERS.slice(0, 20)]
const SAME_START = '学生的预设「hers」的人设开头和 DSH 自带的人设一样，分不出来，查不出；请在面板里看系统提示词'
const every = (preset: keyof typeof PRESETS, real: string): Row[] =>
  (['same', 'reworded', 'gone'] as const).flatMap((line) => (['nothing', 'removed', 'rewritten', 'put back to the old line'] as const).map((other): Row => [preset, line, other, real, '']))
const EXPECTED: Row[] = [
  ['DSH\'s own line', 'same', 'nothing', '查不出', SAME_START],
  ['DSH\'s own line', 'same', 'removed', '查不出', SAME_START],
  ['DSH\'s own line', 'same', 'rewritten', '查不出', SAME_START],
  ['DSH\'s own line', 'same', 'put back to the old line', '查不出', SAME_START],
  ['DSH\'s own line', 'reworded', 'nothing', '核对到了', ''],
  ['DSH\'s own line', 'reworded', 'removed', '没有核对到', looked(MISSING, LINE)],
  ['DSH\'s own line', 'reworded', 'rewritten', '没有核对到', looked(CHANGED, LINE)],
  ['DSH\'s own line', 'reworded', 'put back to the old line', '核对到了', ''],
  ['DSH\'s own line', 'gone', 'nothing', '核对到了', ''],
  ['DSH\'s own line', 'gone', 'removed', '没有核对到', looked(MISSING, LINE)],
  ['DSH\'s own line', 'gone', 'rewritten', '没有核对到', looked(CHANGED, LINE)],
  ['DSH\'s own line', 'gone', 'put back to the old line', '核对到了', ''],
  ['her own words', 'same', 'nothing', '核对到了', ''],
  ['her own words', 'same', 'removed', '没有核对到', looked(MISSING, OWN)],
  ['her own words', 'same', 'rewritten', '没有核对到', looked(CHANGED, OWN)],
  ['her own words', 'same', 'put back to the old line', '没有核对到', looked(DSHS, OWN)],
  ['her own words', 'reworded', 'nothing', '核对到了', ''],
  ['her own words', 'reworded', 'removed', '没有核对到', looked(MISSING, OWN)],
  ['her own words', 'reworded', 'rewritten', '没有核对到', looked(CHANGED, OWN)],
  ['her own words', 'reworded', 'put back to the old line', '没有核对到', looked(CHANGED, OWN)],
  ['her own words', 'gone', 'nothing', '核对到了', ''],
  ['her own words', 'gone', 'removed', '没有核对到', looked(MISSING, OWN)],
  ['her own words', 'gone', 'rewritten', '没有核对到', looked(CHANGED, OWN)],
  ['her own words', 'gone', 'put back to the old line', '没有核对到', looked(CHANGED, OWN)],
  // 开头和 DSH 自带的几段一样：DSH 的那几段在，就算找到了
  ...every('a start like T1', '核对到了'),
  ...every('a start like the runtime context', '核对到了'),
]

describe('the check of the student herself with DSH\'s own identity taken out', () => {
  let dir: string
  let dsh: FakeDsh
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sfb-identity-presence-'))
    dsh = createFakeDsh()
    dsh.presets.push('hers')
    dsh.pluginSections = SHIPPED.sections
    dsh.contexts = SHIPPED.contexts
    dsh.variables.set('model', () => 'm1')
  })
  afterEach(async () => {
    await dsh.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  async function look(kind: (typeof KINDS)[number], [preset, dshLine, other]: Row | [keyof typeof PRESETS, 'same', 'nothing']) {
    dsh.assembleHooks.length = 0
    dsh.personas.hers = PRESETS[preset]
    dsh.personas['(dsh)'] = DSH_LINE[dshLine] ?? ''
    dsh.assembleHooks.push((a, c) => {
      const swap = (text: string | null) => ({ ...a, sections: a.sections.flatMap((s) => (s.name !== PERSONA ? [s] : text === null ? [] : [{ ...s, text }])) })
      if (!c.agent && !c.scope && DSH_LINE[dshLine] === null) return swap(null)
      const text = OTHERS[other]
      return c.agent && text !== undefined ? swap(text) : a
    })
    const { sessionId: sid } = await dsh.ctx.sessionController!.create({ agentPreset: 'hers' })
    const { agent } = await dsh.ctx.sessionController!.resolveAgent(sid)
    const list = { classSessions: [], gameSessions: [], squareSessions: [], [{ class: 'classSessions', club: 'gameSessions', square: 'squareSessions' }[kind]]: [{ sid, student: 'ai1', open: true }] }
    createIdentity({ ctx: dsh.ctx, log, state: () => list as unknown as ReturnType<IdentityOptions['state']> }).attach(dsh.ctx)
    const sent: string[][] = []
    const presence = createPresence({ ctx: dsh.ctx, log, sectionApi: false, schoolPersona: () => '', frame: () => '', ownPresets: () => [], studentPreset: () => 'hers', notify: () => {}, alerts: createAlerts({ onSend: (a) => void sent.push([a.reason, a.text]) }), file: join(dir, 'presence.json') })
    await presence.check(kind, agent!, sid, { student: 'ai1', open: true, preset: 'hers' })
    const memory: UserMessage = { id: 'm', role: 'user', content: [{ type: 'text', text: '记得' }], source: { kind: 'plugin:memory' } }
    presence.observe(sid, [memory])
    presence.over('ai1', kind)
    const row = presence.rows('ai1')[0]!
    return { real: row.real, why: row.why.replace(/；?记忆：.*$/s, ''), prompt: row.prompt!, sent }
  }

  it.each(EXPECTED)('preset has %s, DSH\'s line %s, another plugin did: %s → %s', async (...row) => {
    const [, , , real, why] = row
    for (const kind of KINDS) {
      const got = await look(kind, row)
      expect([kind, got.real, got.why]).toEqual([kind, real, why])
      expect(got.sent.map(([reason]) => reason)).toEqual(real === '核对到了' ? [] : ['persona'])
      if (why) expect(got.sent[0]![1]).toContain(`她本人的人格（${real}：${why}）`)
    }
  })

  it.each(KINDS)('still shows the parent what is really sent in a %s session', async (kind) => {
    const { prompt } = await look(kind, ['DSH\'s own line', 'same', 'nothing'])
    for (const p of [...SHIPPED.sections, ...SHIPPED.contexts]) expect(prompt).not.toContain(p.text)
    expect(prompt).not.toContain('coding agent')
  })
})
