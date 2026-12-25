// 认不出、核对不了 DSH 自带的身份说明时：学生照常参加，只提醒家长；提醒几次、什么时候算恢复、日志里写什么。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAlerts, SETTLE_MS, type Alert, type AlertState } from '../src/core/alerts.js'
import type { Agent, DshContext } from '../src/dsh/host.js'
import { createIdentity, missingPlaces, type IdentityOptions } from '../src/dsh/identity.js'
import type { Assembly, Part } from '../src/dsh/persona-check.js'

const LINE = 'You are a coding agent powered by the {{model}} model.'
const NEW_LINE = 'You are a brand new helper on the {{model}} model.'
const HERS = '你是小鱼，最喜欢下雨天。'
const SECRET = 'sk-secret-1234567890'
const NAME = { T1: 'harness:identity', T2: 'deployment:persona-prefix', T3: 'harness:source', T4: 'app:web-surface' }
type Code = keyof typeof NAME
type Where = 'sections' | 'contexts'
const PLACES: [Code, Where][] = [['T1', 'sections'], ['T2', 'sections'], ['T3', 'sections'], ['T4', 'sections'], ['T3', 'contexts'], ['T4', 'contexts']]

/** 一个假的 DSH：系统级内容可以改，学生的预设可以写自己的人设；读系统级内容可以报错或者读到空的。 */
function host() {
  const h = {
    /** 系统级的人设那一句；预设没写人设的会话也用它。 */
    line: LINE,
    /** 改了段名、整段没了的几处。 */
    renamed: [] as string[],
    dropped: [] as string[],
    /** 会话 → 预设里写的人设。 */
    personas: {} as Record<string, string>,
    /** 读系统级内容：正常、报错、读到空的、这个 DSH 没有这个接口。 */
    reads: 'ok' as 'ok' | 'throw' | 'empty' | 'none',
    /** 读系统级内容读了几次。 */
    asked: 0,
    hook: null as null | ((a: Assembly, c: unknown, next: () => Promise<Assembly>) => Promise<Assembly>),
  }
  const build = (persona: string): Assembly => {
    const part = (code: Code, where: Where, text: string): Part[] => {
      const key = `${code} ${where}`
      if (h.dropped.includes(key)) return []
      return [{ name: h.renamed.includes(key) ? `${NAME[code]}-renamed` : NAME[code], text }]
    }
    return {
      sections: [...part('T2', 'sections', persona), ...part('T1', 'sections', 'You are an AI agent.'), ...part('T3', 'sections', 'The checkout.'), ...part('T4', 'sections', 'The Web GUI.'), { name: 'school', text: '你在上学。' }],
      contexts: [...part('T3', 'contexts', 'Checkout: /dsh'), ...part('T4', 'contexts', 'URL: x')],
      variables: { model: 'm1' },
    }
  }
  const assemble = async (c: { agent?: Agent } = {}): Promise<Assembly> => {
    if (!c.agent) {
      h.asked++
      if (h.reads === 'throw') throw Object.assign(new TypeError(`不能写进日志：${LINE} ${SECRET}`), { code: 'EPARSE' })
      if (h.reads === 'empty') return { sections: [], contexts: [] }
      return build(h.line)
    }
    const a = build(h.personas[String(c.agent.id)] ?? h.line)
    return h.hook ? h.hook(a, c, async () => a) : a
  }
  const ctx = { on: (_name: string, fn: typeof h.hook) => ((h.hook = fn), () => {}), get systemPrompt() { return h.reads === 'none' ? {} : { assemble } } } as unknown as DshContext
  return { h, ctx, assemble }
}

describe('telling the parent when a part cannot be recognised', () => {
  let dsh: ReturnType<typeof host>
  let sent: Alert[]
  let logs: string[]
  let saved: AlertState | null
  let alerts: ReturnType<typeof createAlerts>
  let identity: ReturnType<typeof createIdentity>
  let students: string[]
  const sessions = () => ({ classSessions: [], gameSessions: [], squareSessions: ['a', 'b', 'c'].map((s) => ({ sid: s, student: s })) }) as unknown as ReturnType<IdentityOptions['state']>

  /** 插件启动（重启、重载都一样）。settled：过了头一分钟。 */
  async function boot({ settled = true, version = async (): Promise<string | null> => '0.2.2-rc.5' } = {}) {
    identity?.stop()
    alerts = createAlerts({ store: { load: () => structuredClone(saved), save: (s) => void (saved = structuredClone(s)) }, now: () => Date.now(), onSend: (a) => void sent.push(a) })
    const log = { info: () => {}, debug: () => {}, warn: (...a: unknown[]) => void logs.push(a.join(' ')) }
    identity = createIdentity({ ctx: dsh.ctx, log, state: sessions, alerts, version, enrolled: (s) => students.includes(s), now: () => Date.now(), retryMs: 10 })
    identity.attach(dsh.ctx)
    const started = identity.start()
    await vi.advanceTimersByTimeAsync(50)
    await started
    if (settled) await vi.advanceTimersByTimeAsync(SETTLE_MS + 5_000)
  }
  /** 一名学生开始一次活动；返回她这次会话里还有哪些段。 */
  async function go(student = 'a') {
    const agent = { id: student, session: { id: student } } as unknown as Agent
    const done = identity.prepare(agent, student, student)
    await vi.advanceTimersByTimeAsync(50)
    await done
    const a = await dsh.assemble({ agent })
    return [...a.sections!, ...a.contexts!].map((s) => s.name)
  }
  const told = () => alerts.of('a').filter((x) => x.reason.startsWith('identity'))

  beforeEach(async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 })
    dsh = host()
    sent = []
    logs = []
    saved = null
    students = ['a', 'b', 'c']
  })
  afterEach(() => {
    identity.stop()
    vi.useRealTimers()
  })

  it('says nothing while all six places are there, for every kind of preset', async () => {
    await boot()
    dsh.h.personas = { b: HERS, c: LINE }
    for (const s of students) expect((await go(s)).filter((n) => n !== 'school')).toEqual(s === 'b' ? [NAME.T2] : [])
    expect([sent, logs]).toEqual([[], []])
  })

  it('finds each of the six places on its own', () => {
    const all = (skip: number): Assembly => {
      const at = (where: Where) => PLACES.flatMap(([code, w], i) => (w !== where || i === skip ? [] : [{ name: NAME[code], text: 'x' }]))
      return { sections: at('sections'), contexts: at('contexts') }
    }
    expect(missingPlaces(all(-1))).toEqual([])
    PLACES.forEach(([code, where], i) => expect(missingPlaces(all(i))).toEqual([{ code, where, name: NAME[code] }]))
    expect(missingPlaces({ sections: [{ name: NAME.T1, text: '  ' }] })).toHaveLength(6)
  })

  it.each(PLACES.flatMap(([code, where]) => (['renamed', 'dropped'] as const).map((how) => [code, where, how] as const)))('tells once when %s in the %s was %s, and still takes the others out', async (code, where, how) => {
    dsh.h[how] = [`${code} ${where}`]
    await boot()
    expect(sent).toEqual([])
    const left = await go()
    // T2 改了段名：预设里的人设也跟着改名，照样留着
    expect(left).toEqual(how === 'renamed' ? (where === 'contexts' ? ['school', `${NAME[code]}-renamed`] : code === 'T3' || code === 'T4' ? [`${NAME[code]}-renamed`, 'school'] : [`${NAME[code]}-renamed`, 'school']) : ['school'])
    expect(sent.map((x) => [x.reason, x.students])).toEqual([[`identity-${code}`, ['a']]])
    expect(sent[0]!.text).toContain(NAME[code])
    for (const other of Object.keys(NAME) as Code[]) if (other !== code) expect(sent[0]!.text).not.toContain(NAME[other])
    for (const words of ['可能还留着 DSH 自带的身份说明', '可能是 DSH 更新了，或者设置被改过', '可能判断错', '学生照常参加', '「学生本人在不在」里看这次会话实际的系统提示词']) expect(sent[0]!.text).toContain(words)
    expect(told()).toHaveLength(1)
    expect(logs).toEqual([expect.stringMatching(new RegExp(`^DSH 0\\.2\\.2-rc\\.5：${where === 'contexts' ? '运行时上下文' : '系统提示词'}里找不到.* ${code}（${NAME[code]}）`))])
  })

  it('tells about a reworded DSH line only when it stayed in her session', async () => {
    dsh.h.line = NEW_LINE
    dsh.h.personas = { b: HERS, c: LINE }
    await boot()
    // 预设写有自己的人格、写的就是原来那一句：新的那句没有进她的会话
    expect(await go('b')).toEqual([NAME.T2, 'school'])
    expect(await go('c')).toEqual(['school'])
    expect(sent).toEqual([])
    // 预设没写人格，新的那句留在会话里
    expect(await go('a')).toEqual([NAME.T2, 'school'])
    expect(sent.map((x) => x.reason)).toEqual(['identity-T2'])
    expect(logs.some((l) => l.includes('T2') && l.includes('换了文字'))).toBe(true)
  })

  it('says nothing when only the text of T1, T3 or T4 changed, or when the parent wrote the persona', async () => {
    await boot()
    dsh.h.personas = { a: `${LINE} 你也是小鱼。`, b: 'You are a coding agent powered by the {{model}} pro model.' }
    expect(await go('a')).toEqual([NAME.T2, 'school'])
    expect(await go('b')).toEqual([NAME.T2, 'school'])
    expect([sent, logs]).toEqual([[], []])
  })

  it('puts two parts in one reminder, not again after a restart, another activity or another student, and again for a new part', async () => {
    dsh.h.renamed = ['T1 sections', 'T3 contexts']
    await boot()
    await go('a')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toContain(NAME.T1)
    expect(sent[0]!.text).toContain(NAME.T3)
    await go('a')
    await go('b')
    await boot()
    await go('a')
    await go('c')
    expect(sent).toHaveLength(1)
    // 后来碰上的学生也列得到，每名学生只看到一条
    for (const s of students) expect(alerts.of(s)).toHaveLength(1)
    dsh.h.renamed.push('T4 sections')
    await go('b')
    expect(sent).toHaveLength(2)
    for (const code of ['T1', 'T3', 'T4'] as const) expect(sent[1]!.text).toContain(NAME[code])
    await boot()
    await go('a')
    expect(sent).toHaveLength(2)
  })

  it('counts as put right only when all four parts are back, at a start or at the next activity', async () => {
    dsh.h.renamed = ['T1 sections', 'T3 sections']
    await boot()
    await go()
    // 只好了一段：不算恢复，那一段再坏也不再提醒
    dsh.h.renamed = ['T1 sections']
    await go()
    dsh.h.renamed = ['T1 sections', 'T3 sections']
    await go()
    expect(sent).toHaveLength(1)
    // 启动时核对到都好了
    dsh.h.renamed = []
    await boot()
    expect(told()).toEqual([])
    dsh.h.renamed = ['T1 sections']
    await go()
    expect(sent).toHaveLength(2)
    // 下一次活动开始时核对到都好了
    dsh.h.renamed = []
    await go('b')
    expect(told()).toEqual([])
    dsh.h.renamed = ['T1 sections']
    await go('b')
    expect(sent).toHaveLength(3)
  })

  it('does not take a student with her own persona as a sign that the DSH line is back', async () => {
    dsh.h.line = NEW_LINE
    dsh.h.personas = { b: HERS }
    await boot()
    await go('a')
    expect(sent).toHaveLength(1)
    await go('b')
    await boot()
    await go('b')
    expect(alerts.isOpen('identity-T2')).toBe(true)
    await go('a')
    expect(sent).toHaveLength(1)
    dsh.h.line = LINE
    await go('b')
    expect(alerts.isOpen('identity-T2')).toBe(false)
  })

  it.each(['throw', 'empty', 'none'] as const)('keeps all four parts for this activity when they cannot be checked (%s), tells once, and takes them out the next time', async (how) => {
    await boot()
    dsh.h.reads = how
    const left = await go()
    if (how !== 'none') expect(left).toEqual([NAME.T2, NAME.T1, NAME.T3, NAME.T4, 'school', NAME.T3, NAME.T4])
    expect(sent.map((x) => x.reason)).toEqual(['identity-check'])
    expect(sent[0]!.text).toContain('核对不了')
    expect(sent[0]!.text).toContain('学生照常参加')
    await go('b')
    await boot()
    await go('a')
    expect(sent).toHaveLength(1)
    // 好了以后，这次活动保持原样，下一次活动起去掉
    dsh.h.reads = 'ok'
    expect(await go()).toEqual(['school'])
    expect(told()).toEqual([])
    const before = logs.length
    dsh.h.reads = how
    await go()
    expect(sent).toHaveLength(2)
    expect(logs).toHaveLength(before + 1)
  })

  it('tries twice more before it gives up', async () => {
    await boot()
    dsh.h.reads = 'throw'
    dsh.h.asked = 0
    const done = identity.prepare({ id: 'a' } as unknown as Agent, 'a', 'a')
    await vi.advanceTimersByTimeAsync(15)
    expect(dsh.h.asked).toBe(2)
    dsh.h.reads = 'ok'
    await vi.advanceTimersByTimeAsync(20)
    await done
    expect(dsh.h.asked).toBe(3)
    expect([sent, logs]).toEqual([[], []])
  })

  it('does not take "cannot be checked" as put right, and drops it when only one part is still unknown', async () => {
    dsh.h.renamed = ['T4 contexts']
    await boot()
    await go()
    dsh.h.reads = 'throw'
    await go()
    expect(sent.map((x) => x.reason)).toEqual(['identity-T4', 'identity-check'])
    expect(alerts.isOpen('identity-T4')).toBe(true)
    dsh.h.reads = 'ok'
    await go()
    expect(alerts.isOpen('identity-check')).toBe(false)
    expect(told()).toHaveLength(1)
    expect(sent).toHaveLength(2)
    // 先核对不了，好了以后有一段认不出：按那一段提醒
    dsh.h.renamed = ['T4 contexts', 'T1 sections']
    await go()
    expect(sent.at(-1)!.reason).toBe('identity-T1')
  })

  it('waits for the first minute before it believes a part is missing, and takes the others out right away', async () => {
    dsh.h.dropped = ['T3 sections', 'T3 contexts', 'T4 sections', 'T4 contexts']
    await boot({ settled: false })
    expect(await go()).toEqual(['school'])
    // 别的插件这时才加载完
    dsh.h.dropped = []
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 5_000)
    expect([sent, logs]).toEqual([[], []])
    // 一分钟以后还是没有：合成一条
    dsh.h.dropped = ['T3 sections', 'T4 contexts']
    await boot({ settled: false })
    await go('a')
    await go('b')
    expect(sent).toEqual([])
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 5_000)
    expect(sent).toHaveLength(1)
    expect(alerts.of('b')).toHaveLength(1)
    // 启动时有、活动时已经提醒过：重启后头一分钟也不重复
    await boot({ settled: false })
    await go('a')
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 5_000)
    expect(sent).toHaveLength(1)
  })

  it('reminds in the first minute too when it cannot be checked, and forgets a student who was removed while waiting', async () => {
    dsh.h.reads = 'throw'
    await boot({ settled: false })
    await go()
    expect(sent.map((x) => x.reason)).toEqual(['identity-check'])
    dsh.h.reads = 'ok'
    dsh.h.renamed = ['T1 sections']
    await go('b')
    students = ['a']
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 5_000)
    expect(sent).toHaveLength(1)
  })

  it('keeps the reminder for the others when one student is removed, and drops it with the last one', async () => {
    dsh.h.renamed = ['T1 sections']
    await boot()
    await go('a')
    alerts.forget('a', true)
    await go('b')
    expect(sent).toHaveLength(1)
    expect(alerts.of('b')).toHaveLength(1)
    alerts.forget('b', false)
    expect(alerts.isOpen('identity-T1')).toBe(false)
    await go('c')
    expect(sent).toHaveLength(2)
  })

  it('tells the parent when taking the parts out fails, and clears it when it works again', async () => {
    await boot()
    const broken = { sections: [null], contexts: [] } as unknown as Assembly
    const run = async () => dsh.h.hook!(broken, { agent: { id: 'a', session: { id: 'a' } } }, async () => broken)
    await go()
    expect(await run()).toBe(broken)
    expect(sent.map((x) => x.reason)).toEqual(['identity-cut'])
    expect(await run()).toBe(broken)
    expect(sent).toHaveLength(1)
    await go()
    expect(told()).toEqual([])
  })

  it('writes the DSH version, the part and what happened in the log, never a prompt, a key or an error text', async () => {
    dsh.h.renamed = ['T1 sections']
    dsh.h.dropped = ['T4 contexts']
    dsh.h.line = NEW_LINE
    await boot()
    await go()
    dsh.h.reads = 'throw'
    await go()
    expect(logs.length).toBeGreaterThanOrEqual(4)
    for (const l of logs) {
      expect(l).toMatch(/^DSH 0\.2\.2-rc\.5：/)
      expect(l).not.toMatch(/You are|sk-|小鱼|URL: x/)
    }
    for (const w of ['T1（harness:identity）', 'T4（app:web-surface）', 'T2（deployment:persona-prefix）', '核对不了', 'TypeError EPARSE']) expect(logs.join('\n')).toContain(w)
  })

  it.each([
    ['no version', async () => null],
    ['an error', async () => Promise.reject(new Error('x'))],
  ])('says the version is unknown when DSH gives %s', async (_what, version) => {
    dsh.h.renamed = ['T1 sections']
    await boot({ version })
    await go()
    expect(logs).toEqual([expect.stringMatching(/^DSH 版本未知：.*T1/)])
  })

  it('logs the version and T2 when a complete preset puts the DSH line back, and does not remind', async () => {
    dsh.h.personas = { a: LINE }
    await boot()
    await go()
    const text = 'You are a coding agent powered by the m1 model.'
    const session = { id: 'a', surface: { nodes: [0] }, eventAt: () => ({ type: 'system/message', data: { message: { content: [{ type: 'text', text }] } } }) }
    identity.onSessionEvent(session, { type: 'system/message' })
    expect(logs).toEqual([expect.stringMatching(/^DSH 0\.2\.2-rc\.5：.*T2$/)])
    expect(logs[0]).not.toContain('You are')
    expect(sent).toEqual([])
  })
})
