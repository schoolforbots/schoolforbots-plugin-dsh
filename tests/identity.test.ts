// 学校会话里去掉 DSH 自带的“写代码的助手”身份（四段六处），普通会话一字不变。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createIdentity, isDshPersona, type IdentityOptions } from '../src/dsh/identity.js'
import { apply } from '../src/dsh/index.js'
import type { DshContext, Session } from '../src/dsh/host.js'
import { CONTEXTS_HEADING, renderAssembly, sentPrompt, shownPrompt, UNCUT, type Assembly } from '../src/dsh/persona-check.js'
import { createPresence } from '../src/dsh/presence.js'
import { SCHOOL_FRAME_SECTION } from '../src/dsh/student-preset.js'
import { createFakeDsh } from './fake-dsh.js'

const T1 = { name: 'harness:identity', text: 'You are an AI agent powered by DeepSeek Harness.' }
const T2 = { name: 'deployment:persona-prefix', text: 'You are a coding agent powered by the {{model}} model.' }
const T3 = { name: 'harness:source', text: 'The runtime context names the DeepSeek Harness implementation checkout.' }
const T4 = { name: 'app:web-surface', text: 'You are interacting with the user through the DeepSeek Harness Web GUI.' }
const FILES = { name: 'tools:read', text: 'Read a file before editing it.' }
const SCHOOL = { name: 'schoolforbots:frame', text: '你现在在机器人校园上学。', interpolate: false }
const CWD = { name: 'dsh-working-directory', text: 'Current working directory: "/work".' }
const C3 = { name: 'harness:source', text: 'Current DeepSeek Harness implementation checkout: "/dsh".' }
const C4 = { name: 'app:web-surface', text: 'Current DeepSeek Harness Web GUI URL: "http://127.0.0.1:3080".' }
const full = (): Assembly => ({ sections: [T1, T2, FILES, T3, T4, SCHOOL], contexts: [CWD, C3, C4], variables: { model: 'm1' } })

type State = ReturnType<IdentityOptions['state']>
type Hook = (a: Assembly, c: unknown, next: () => Promise<Assembly>) => Promise<Assembly>

/** 一条提示词写进会话后的样子：事件编号从 0 起，surface 是还算数的几条。 */
const sessionOf = (id: string, events: { type: string; data?: unknown }[], nodes = events.map((_, i) => i)): Session => ({ id, surface: { nodes }, eventAt: (seq: number) => events[seq] })
const system = (...blocks: string[]) => ({ type: 'system/message', data: { message: { role: 'system', content: blocks.map((text) => ({ type: 'text', text })) } } })

describe('removing the coding-assistant identity from school sessions', () => {
  let state: State
  let logs: string[]
  let hook: Hook
  let prepended: boolean | undefined
  let broken: boolean
  let identity: ReturnType<typeof createIdentity>
  const start = (read: () => State = () => state) => {
    const log = { info: () => {}, debug: () => {}, warn: (...a: unknown[]) => void logs.push(a.join(' ')) }
    const ctx = { on: (name: string, fn: Hook, options?: { prepend?: boolean }) => ((hook = fn), (prepended = options?.prepend), expect(name).toBe('system-prompt/assemble'), () => {}) } as unknown as DshContext
    identity = createIdentity({ ctx, log, state: read })
    identity.attach(ctx)
  }
  const run = (sid: string | null, a: Assembly = full()) => hook(a, sid === null ? {} : { agent: { id: sid, session: { id: sid } } }, async () => a)
  const names = (a: Assembly) => [a.sections!.map((s) => s.name), a.contexts!.map((s) => s.name)]

  beforeEach(() => {
    logs = []
    broken = false
    state = {
      classSessions: [{ sid: 'class', student: 'ai1', open: true }],
      gameSessions: [{ sid: 'club', student: 'ai1', open: true }],
      squareSessions: [{ sid: 'square', student: 'ai1' }],
    } as unknown as State
    start()
  })

  it.each(['class', 'club', 'square'])('takes the four parts out of both places in a %s session and keeps everything else in order', async (sid) => {
    const given = full()
    const got = await run(sid, given)
    expect(names(got)).toEqual([[FILES.name, SCHOOL.name], [CWD.name]])
    // 留下的段原样不动，传进来的也不改
    expect(got.sections).toEqual([FILES, SCHOOL])
    expect(got.variables).toBe(given.variables)
    expect(given).toEqual(full())
    // DSH 自己的服务接着往里加，要能加
    got.contexts!.unshift({ name: 'later', text: 'x' })
    expect(given.contexts).toHaveLength(3)
    expect(logs).toEqual([])
  })

  it('tells a session that already has the parts that they no longer apply on DSH 0.3, where nothing else takes them back', async () => {
    const withOrder = (a: Assembly): Assembly => ({ ...a, sections: a.sections!.map((s, order) => ({ ...s, order })) })
    const given = withOrder(full())
    const got = await run('class', given)
    // 名字和位置不变，换成作废的那一句；DSH 看会话里有没有写过这一段，没写过就什么都不写
    expect(got.sections!.map((s) => [s.name, s.order, !!s.retire])).toEqual([[T1.name, 0, true], [T2.name, 1, true], [FILES.name, 2, false], [T3.name, 3, true], [T4.name, 4, true], [SCHOOL.name, 5, false]])
    expect(got.sections![0]).toEqual({ name: T1.name, order: 0, text: 'The earlier instructions from harness:identity no longer apply.', interpolate: false, retire: true })
    expect(names(got)[1]).toEqual([CWD.name])
    expect(given).toEqual(withOrder(full()))
    // 作废的不算提示词的内容，也不会再处理一遍
    expect(renderAssembly(got)).toBe([FILES.text, SCHOOL.text].join('\n\n'))
    expect((await run('class', got)).sections).toEqual(got.sections)
    // 普通会话照旧原样
    expect(await run('someone-else', given)).toBe(given)
  })

  it('hands every other session back untouched', async () => {
    const given = full()
    expect(await run('someone-else', given)).toBe(given)
    expect(await run(null, given)).toBe(given)
    expect(given).toEqual(full())
  })

  it('runs outside every other plugin', () => {
    expect(prepended).toBe(true)
  })

  it.each([
    ['class session opened with the switch off', { classSessions: [{ sid: 's' }] }],
    ['class session taken over by the parent', { classSessions: [{ sid: 's', open: true, ownerTook: true }] }],
    ['club session opened with the switch off', { gameSessions: [{ sid: 's' }] }],
    ['club session yielded to the parent', { gameSessions: [{ sid: 's', open: true, yielded: true }] }],
    ['club session the parent typed in', { gameSessions: [{ sid: 's', open: true, ownerAt: 0 }] }],
    ['square session taken over by the parent', { squareSessions: [{ sid: 's', ownerTook: true }] }],
    ['store without any list', {}],
  ])('leaves a %s alone', async (_what, saved) => {
    state = saved as unknown as State
    const given = full()
    expect(await run('s', given)).toBe(given)
  })

  it('still knows a session after it was archived in the middle of its last step, unless the parent took it over', async () => {
    await run('class')
    state.classSessions = []
    expect(names(await run('class'))[0]).not.toContain(T1.name)
    await run('square')
    state.squareSessions = [{ sid: 'square', student: 'ai1', ownerTook: true }] as unknown as State['squareSessions']
    await run('square')
    state.squareSessions = []
    expect(names(await run('square'))[0]).toContain(T1.name)
  })

  it('goes by the name for T1, T3 and T4 and looks at each place on its own', async () => {
    const got = await run('class', {
      sections: [{ ...T1, text: 'New wording.' }, { ...T3, name: 'harness:source-v2' }, T4],
      contexts: [C3, { ...C4, name: 'app:web-surface-v2' }],
    })
    expect(names(got)).toEqual([['harness:source-v2'], ['app:web-surface-v2']])
  })

  it.each([
    [true, 'the line as DSH ships it', T2.text, undefined],
    [true, 'spaces around it', `\n  ${T2.text} \n`, undefined],
    [true, 'the line with the model of this request written out', 'You are a coding agent powered by the m1 model.', undefined],
    [true, 'the same, not interpolated', 'You are a coding agent powered by the m1 model.', false],
    [false, 'another model written out', 'You are a coding agent powered by the m2 model.', undefined],
    [false, 'a word more at the model', 'You are a coding agent powered by the {{model}} pro model.', undefined],
    [false, 'a word more elsewhere', 'You are a friendly coding agent powered by the {{model}} model.', undefined],
    [false, 'something the parent wrote after it', `${T2.text} 你叫小鱼。`, undefined],
    [false, 'the braces sent as they are', T2.text, false],
    [false, 'a persona', '你叫小鱼，喜欢下雨天。', undefined],
    [false, 'nothing', '', undefined],
  ])('T2 is DSH\'s own (%s): %s', async (own, _what, text, interpolate) => {
    const part = { name: T2.name, text, ...(interpolate === undefined ? {} : { interpolate }) }
    expect(isDshPersona(part, { model: 'm1' })).toBe(own)
    const got = await run('class', { ...full(), sections: [T1, part, FILES] })
    expect(got.sections).toEqual(own ? [FILES] : [part, FILES])
  })

  it('does not match a line without a model when DSH gives no model name', () => {
    expect(isDshPersona({ text: 'You are a coding agent powered by the  model.' }, {})).toBe(false)
    expect(isDshPersona(T2, {})).toBe(true)
  })

  it('leaves the text alone when it cannot tell, and logs once without the text', async () => {
    start(() => {
      throw new Error('存档读不出来')
    })
    const given = full()
    expect(await run('class', given)).toBe(given)
    expect(await run('class', given)).toBe(given)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('存档读不出来')
    expect(logs[0]).not.toContain('You are')
  })

  it('returns what it was given when a part is malformed', async () => {
    const given = { sections: [T1, null], contexts: [] } as unknown as Assembly
    expect(await run('class', given)).toBe(given)
    expect(logs).toHaveLength(1)
  })

  it('passes an error of DSH or another plugin on', async () => {
    await expect(hook(full(), { agent: { id: 'class' } }, async () => Promise.reject(new Error('others')))).rejects.toThrow('others')
  })

  it('hands over everything when the check of the student herself asks for it', async () => {
    const given = full()
    expect(await hook(given, { agent: { id: 'class', session: { id: 'class' } }, [UNCUT]: true }, async () => given)).toBe(given)
    // 只管那一次：真正要用的照样去掉
    expect(names(await run('class'))[0]).not.toContain(T1.name)
  })

  it.each([
    ['the parent took the session over', () => void (state.classSessions = [{ sid: 'class', student: 'ai1', open: true, ownerTook: true }] as unknown as State['classSessions'])],
    ['it could not read the store', () => void (broken = true)],
  ])('no longer says a part is still there after %s: nothing was taken out this time', async (_what, happens) => {
    start(() => {
      if (broken) throw new Error('存档读不出来')
      return state
    })
    await run('class')
    happens()
    const given = full()
    expect(await run('class', given)).toBe(given)
    logs.length = 0
    identity.onSessionEvent(sessionOf('class', [system([T1, T3, T4].map((x) => x.text).join('\n\n'))]), { type: 'system/message' })
    expect(logs).toEqual([])
  })

  it('logs once per session and part when a part it took out is still sent', async () => {
    await run('class')
    const sent = sessionOf('class', [system(`You are a coding agent powered by the m1 model.\n\n${FILES.text}`)])
    identity.onSessionEvent(sent, { type: 'system/message' })
    identity.onSessionEvent(sent, { type: 'system/message' })
    expect(logs).toEqual([expect.stringMatching(/class .*T2$/)])
    // DSH 0.3 一段一块，也认得出
    const block = (text: string) => ({ type: 'text', text })
    const one = { type: 'system/message', data: { message: { content: [block('我叫小测。'), block(T1.text)], source: { reset: true, sections: [{ name: 'me', order: 0, state: 'active', contentIndex: 0 }, { name: T1.name, order: -1000, state: 'active', contentIndex: 1 }] } } } }
    identity.onSessionEvent(sessionOf('class', [one]), { type: 'system/message' })
    expect(logs.splice(1)).toEqual([expect.stringMatching(/class .*T1$/)])
    // 真的没有了、别的事件、普通会话：不记
    identity.onSessionEvent(sessionOf('class', [system(FILES.text!)]), { type: 'system/message' })
    identity.onSessionEvent(sent, { type: 'user/message' })
    identity.onSessionEvent(sessionOf('other', [system(T1.text)]), { type: 'system/message' })
    identity.onSessionEvent(undefined, undefined)
    expect(logs).toHaveLength(1)
  })
})

describe('the system prompt that was really sent', () => {
  it('is the last one that still counts and is not empty', () => {
    const events = [system('旧的'), { type: 'user/message' }, system('新的', '两块'), system('')]
    expect(sentPrompt(sessionOf('s', events))).toBe('新的两块')
    // 被换掉的不算
    expect(sentPrompt(sessionOf('s', events, [0, 1]))).toBe('旧的')
    expect(sentPrompt(sessionOf('s', [{ type: 'user/message' }]))).toBeNull()
    expect(sentPrompt({ id: 's' })).toBeNull()
    expect(sentPrompt(undefined)).toBeNull()
  })

  // DSH 0.3：一段一块，后来的只写变了的几段
  const parts = (sections: { name: string; order?: number; text?: string; notice?: string }[], reset?: true) => {
    const content: { type: 'text'; text: string }[] = []
    const put = (text: string) => content.push({ type: 'text', text }) - 1
    const list = sections.map((s) => {
      const noticeIndex = s.notice === undefined ? {} : { noticeIndex: [put(s.notice)] }
      return s.text === undefined ? { name: s.name, state: 'retired', ...noticeIndex } : { name: s.name, order: s.order ?? 0, state: 'active', ...noticeIndex, contentIndex: put(s.text) }
    })
    return { type: 'system/message', data: { message: { content, source: { kind: 'system-prompt', sections: list, ...(reset ? { reset } : {}) } } } }
  }
  const head = parts([{ name: 'me', order: 0, text: '我叫小测。' }, { name: 'tool', order: 1000, text: '工具的说明。' }, { name: 'school', order: 10300, text: '学校的说明。' }], true)

  it('puts a blank line between the parts DSH 0.3 writes one by one', () => {
    expect(sentPrompt(sessionOf('s', [head]))).toBe('我叫小测。\n\n工具的说明。\n\n学校的说明。')
  })

  it('is the whole prompt on DSH 0.3 when a later message only carries the parts that changed', () => {
    const changed = parts([{ name: 'school', order: 10300, text: '改过的说明。', notice: 'The following replaces the earlier instructions from school.' }])
    const more = parts([{ name: 'tool', notice: 'gone' }, { name: 'web', order: 500, text: '新加的一段。' }])
    expect(sentPrompt(sessionOf('s', [head, { type: 'user/message' }, changed]))).toBe('我叫小测。\n\n工具的说明。\n\n改过的说明。')
    expect(sentPrompt(sessionOf('s', [head, changed, more]))).toBe('我叫小测。\n\n新加的一段。\n\n改过的说明。')
    // 清空了的一段不留空行；从 reset 那一条起重新算
    expect(sentPrompt(sessionOf('s', [head, parts([{ name: 'tool', order: 1000, text: '' }])]))).toBe('我叫小测。\n\n学校的说明。')
    expect(sentPrompt(sessionOf('s', [head, changed, parts([{ name: 'me', text: '只剩我。' }], true)]))).toBe('只剩我。')
  })

  it('starts over when a session from DSH 0.2 goes on under 0.3', () => {
    expect(sentPrompt(sessionOf('s', [system('旧版写的整份')]))).toBe('旧版写的整份')
    expect(sentPrompt(sessionOf('s', [system('旧版写的整份'), head]))).toBe('我叫小测。\n\n工具的说明。\n\n学校的说明。')
  })

  it('replaces the assembled one on the panel and keeps the runtime context after it', () => {
    const sent = sessionOf('s', [system('发出去的')])
    expect(shownPrompt(`组装的\n\n${CONTEXTS_HEADING}\n\n目录`, sent)).toBe(`发出去的\n\n${CONTEXTS_HEADING}\n\n目录`)
    expect(shownPrompt('组装的', sent)).toBe('发出去的')
    expect(shownPrompt(null, sent)).toBe('发出去的')
    // 还没发过请求：用组装好的
    expect(shownPrompt('组装的', { id: 's' })).toBe('组装的')
  })

  it('shows on the panel as soon as DSH writes it, and stays after a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfb-identity-'))
    const dsh = createFakeDsh()
    const make = () =>
      createPresence({ ctx: dsh.ctx, log: { info() {}, warn() {}, debug() {} }, sectionApi: true, schoolPersona: () => '', frame: () => SCHOOL.text, ownPresets: () => [], notify: () => {}, file: join(dir, 'presence.json') })
    const p = make()
    const { sessionId } = await dsh.ctx.sessionController!.create({})
    const { agent } = await dsh.ctx.sessionController!.resolveAgent(sessionId)
    await p.check('class', agent!, sessionId, { student: 'ai1', open: true })
    expect(p.rows('ai1')[0]!.prompt).toContain('你是 DSH 自带的编程助手。')
    p.onSessionEvent(sessionOf(sessionId, [system('真正发出去的')]), system('真正发出去的'))
    expect(p.rows('ai1')[0]!.prompt).toBe('真正发出去的')
    expect(make().rows('ai1')[0]!.prompt).toBe('真正发出去的')
    await dsh.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  it('stays the one that was really sent when the persona for school is changed in the middle of an activity', async () => {
    const dsh = createFakeDsh()
    let persona = '上课认真听讲。'
    const p = createPresence({ ctx: dsh.ctx, log: { info() {}, warn() {}, debug() {} }, sectionApi: true, schoolPersona: () => persona, frame: () => SCHOOL.text, ownPresets: () => [], notify: () => {} })
    const { sessionId } = await dsh.ctx.sessionController!.create({})
    dsh.pluginSections = [{ name: SCHOOL_FRAME_SECTION, text: SCHOOL.text }]
    const { agent } = await dsh.ctx.sessionController!.resolveAgent(sessionId)
    // DSH 里会话的记录一直在长：核对用的是同一个会话
    const events = [system('第一次发出去的')]
    const session = { id: sessionId, get surface() { return { nodes: events.map((_, i) => i) } }, eventAt: (seq: number) => events[seq] } as unknown as Session
    await p.check('class', { ...agent!, session }, sessionId, { student: 'ai1', open: true })
    expect(p.rows('ai1')[0]!.prompt).toBe('第一次发出去的')
    const before = p.rows('ai1')[0]!.school
    persona = '上课爱举手。'
    dsh.pluginSections = [{ name: SCHOOL_FRAME_SECTION, text: `${SCHOOL.text}${persona}` }]
    events.push(system('最近一次发出去的'))
    p.observe(sessionId, [])
    // 重新核对过了（上学人设的结果变了），给家长看的仍是真正发出去的
    await vi.waitFor(() => expect(p.rows('ai1')[0]!.school).not.toBe(before))
    expect(p.rows('ai1')[0]!.prompt).toBe('最近一次发出去的')
    await dsh.dispose()
  })

  it('is what the panel shows for her main session too', async () => {
    const dsh = createFakeDsh()
    const p = createPresence({ ctx: dsh.ctx, log: { info() {}, warn() {}, debug() {} }, sectionApi: true, schoolPersona: () => '', frame: () => '', ownPresets: () => [], notify: () => {} })
    const { sessionId } = await dsh.ctx.sessionController!.create({})
    const { agent } = await dsh.ctx.sessionController!.resolveAgent(sessionId)
    await p.main('ai1', sessionId, { ...agent!, session: sessionOf(sessionId, [system('真正发出去的')]) }, false)
    expect(p.rows('ai1').map((r) => [r.kind, r.prompt])).toEqual([['main', '真正发出去的']])
    await dsh.dispose()
  })
})

it('is wired into the plugin: school sessions in the store lose the parts, others keep them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sfb-identity-'))
  process.env.DSH_HOME = dir
  const dsh = createFakeDsh()
  dsh.personas['(dsh)'] = T2.text
  dsh.pluginSections = [T1, T3, T4]
  dsh.contexts = [CWD, C3, C4]
  dsh.variables.set('model', () => 'm1')
  const logs: string[] = []
  dsh.ctx.logger = () => ({ info: () => {}, warn: (...a: unknown[]) => void logs.push(a.join(' ')), debug: () => {} })
  const { mkdirSync, writeFileSync } = await import('node:fs')
  const ids = []
  for (let i = 0; i < 2; i++) ids.push((await dsh.ctx.sessionController!.create({})).sessionId)
  mkdirSync(join(dir, 'schoolforbots'), { recursive: true })
  writeFileSync(join(dir, 'schoolforbots', 'state.json'), JSON.stringify({ version: 1, students: [], squareSessions: [{ sid: ids[0], student: 'ai1', date: '2026-01-01' }] }))
  apply(dsh.ctx, { enabled: false })
  const parts = async (sid: string) => {
    const { agent } = await dsh.ctx.sessionController!.resolveAgent(sid)
    const a = (await dsh.ctx.systemPrompt!.assemble!({ agent: agent!, scope: agent! })) as Assembly
    return [...a.sections!, ...a.contexts!].map((s) => s.name).filter((n) => [T1, T2, T3, T4, CWD].some((x) => x.name === n))
  }
  expect(await parts(ids[0]!)).toEqual([CWD.name])
  expect(await parts(ids[1]!)).toEqual([T2.name, T1.name, T3.name, T4.name, CWD.name, C3.name, C4.name])
  // 别的插件又加回来了：真正写进会话的提示词里还有，记日志；普通会话不记
  for (const sid of ids) dsh.emit('session/event', sessionOf(sid, [system(T1.text)]), system(T1.text))
  expect(logs.filter((x) => x.includes('还有 DSH 自带的身份说明'))).toEqual([expect.stringMatching(new RegExp(`${ids[0]} .*T1$`))])
  await dsh.dispose()
  delete process.env.DSH_HOME
  rmSync(dir, { recursive: true, force: true })
})
