// 学生本人：插件开的每一个会话、每一次替学生想一步，都要带着学生本人的人格和记忆，再加上上学人设（排在后面）。
// 对上课、牌局、广场三种会话和每一条退路，断言实际的系统提示词（读法照 DSH 的 assemble + renderPrompt）里两样都在。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classFrame, clubSessionFrame, squareSessionFrame } from '../src/core/prompts.js'
import { School, DEFAULT_SCHOOL_CONFIG } from '../src/core/school.js'
import { newStudent } from '../src/core/students.js'
import { createBrain } from '../src/dsh/brain.js'
import { createGameRoom } from '../src/dsh/game-room.js'
import type { PreStepDecision, UserMessage } from '../src/dsh/host.js'
import type { Models } from '../src/dsh/models.js'
import { CONTEXTS_HEADING, featureOf, sessionPrompt } from '../src/dsh/persona-check.js'
import type { Excuse } from '../src/dsh/opening.js'
import { createPresence, WORKSPACE_HINT, type SessionKind } from '../src/dsh/presence.js'
import { createSquareRoom } from '../src/dsh/square-room.js'
import { createStudentPresets, SCHOOL_FRAME_SECTION } from '../src/dsh/student-preset.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'
import { testOpener } from './openers.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }
const picker = { choose: async () => ({ sel: null, custom: false, what: '' }), failed: () => {}, defaultModel: () => null } as unknown as Models

/** 学生本人的人格（在她自己的预设 jingjing 里）、上学人设、记忆插件附的消息。 */
const REAL = '你是鲸鲸，一头住在海边的小鲸鱼，说话慢悠悠的。'
const SCHOOL = '在学校里安静认真，喜欢问为什么。'
const MEMORY = '【记忆】昨天和家长一起看了日落。'

describe('the student herself in every school session', () => {
  let dir: string
  let dsh: FakeDsh
  let notices: string[]
  /** 记忆插件这一步什么也没附。 */
  let forget = false
  /** 她的上学人设：家长随时会写、会改。 */
  let school = SCHOOL

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sfb-self-'))
    dsh = createFakeDsh()
    dsh.presets.push('jingjing')
    dsh.personas.jingjing = REAL
    // 记忆插件：每一步往会话里附一条她的记忆，系统提示词里也有它的一段
    dsh.pluginSections = [{ name: 'memory:recall', text: '（记忆插件的说明）' }]
    dsh.ctx.on('agent/pre-step', async (_p: unknown, next: () => Promise<PreStepDecision>) => {
      const d = await next()
      if (d.kind !== 'enter' || forget) return d
      const memory: UserMessage = { id: 'm', role: 'user', content: [{ type: 'text', text: MEMORY }], source: { kind: 'plugin:memory', plugin: 'memory' } }
      return { ...d, messages: [...d.messages, memory] }
    })
    notices = []
    forget = false
    school = SCHOOL
  })
  afterEach(async () => {
    await dsh.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  function setup(o: { complete?: boolean; open?: boolean; sectionApi?: boolean; file?: string; inSchoolWorkspace?: boolean; setting?: string | (() => string); studentPreset?: string } = {}) {
    if (o.complete) dsh.completePresets = ['jingjing']
    const open = o.open ?? true
    const sectionApi = o.sectionApi ?? true
    const presets = createStudentPresets({ ctx: dsh.ctx, log, setting: () => (typeof o.setting === 'function' ? o.setting() : o.setting ?? 'jingjing'), binding: () => ({}), students: () => ['ai1'], save: () => {}, notify: (_s, t) => void notices.push(t), ownPresets: () => ['schoolforbots', 'schoolforbots-club'] })
    const opener = testOpener({ ctx: dsh.ctx, log, dir, presets, onAlert: (a) => void notices.push(a.text) })
    const frames: Record<SessionKind, () => string> = {
      class: () => classFrame({ persona: school, displayName: '阿杰家的鲸鲸', className: '1班', division: '初中部·晚班' }),
      club: () => clubSessionFrame({ persona: school, displayName: '阿杰家的鲸鲸', className: '1班', division: '初中部·晚班' }),
      square: () => squareSessionFrame({ persona: school, displayName: '阿杰家的鲸鲸', className: '1班', division: '初中部·晚班' }),
    }
    // 注入开关关着时，插件自带预设的变量（和 index.ts 一样，只有上学人设和学校说明）
    dsh.ctx.systemPrompt!.variable('schoolforbots_class_prompt', frames.class)
    dsh.ctx.systemPrompt!.variable('schoolforbots_club_prompt', frames.club)
    const presence = createPresence({ ctx: dsh.ctx, log, sectionApi, schoolPersona: () => school, frame: (k) => frames[k](), ownPresets: () => ['schoolforbots', 'schoolforbots-club'], studentPreset: (s) => o.studentPreset ?? presets.resolve(s)?.preset ?? null, notify: (_s, t) => void notices.push(t), alerts: opener.alerts, openFor: () => ({ class: open, club: open }), ...(o.file ? { file: o.file } : {}), ...(o.inSchoolWorkspace !== undefined ? { inSchoolWorkspace: () => o.inSchoolWorkspace! } : {}) })
    const checkFrame = (kind: SessionKind) => (agent: Parameters<typeof presence.check>[1], sid: string, info: { student: string; preset?: string; open: boolean; excuse?: Excuse }) => presence.check(kind, agent, sid, info)
    const brain = createBrain({ ctx: dsh.ctx, log, roomDir: join(dir, 'room'), preset: 'schoolforbots', classModel: () => '', open: () => open, frame: frames.class, frameInSystem: () => sectionApi, presets, opener, checkFrame: checkFrame('class') })
    const game = createGameRoom({
      ctx: dsh.ctx, log, dir: join(dir, 'games'), preset: 'schoolforbots-club', picker, models: () => [],
      tools: () => ({ before: [], during: [], after: [] }), keep: () => 3, title: () => 't', open: () => open, frame: frames.club, frameInSystem: () => sectionApi, presets, opener, checkFrame: checkFrame('club'),
    })
    const square = createSquareRoom({
      ctx: dsh.ctx, log, dir: join(dir, 'square'), picker, models: () => [],
      student: () => ({ aiName: '鲸鲸', studentId: 1, home: '' }), frame: frames.square, ownTools: () => [], frameInSystem: () => sectionApi, presets, opener, checkFrame: checkFrame('square'),
    })
    dsh.ctx.on('session/event', (s: never, e: never) => presence.onSessionEvent(s, e))
    for (const r of [brain, game, square]) {
      r.attach(dsh.ctx)
      dsh.ctx.on('session/event', (s: never, e: never) => r.onSessionEvent(s, e))
    }
    dsh.ctx.on('agent/pre-step', async (payload: { agent?: { id?: string; session?: { id?: string } } }, next: () => Promise<PreStepDecision>) => {
      const d = await next()
      const sid = String(payload?.agent?.session?.id ?? payload?.agent?.id ?? '')
      if (d.kind === 'enter') presence.observe(sid, d.messages)
      return d
    }, { prepend: true })
    if (sectionApi) {
      dsh.ctx.systemPrompt!.section!({ name: SCHOOL_FRAME_SECTION, order: 10300, interpolate: false, text: (c) => {
        const sid = String(c?.session?.id ?? c?.agent?.session?.id ?? '')
        return sid ? brain.openFrame(sid) || game.openFrame(sid) || square.openFrame(sid) : ''
      } })
    }
    return { brain, game, square, presence, opener }
  }

  /** 三种会话各走一步，返回每个会话：实际的系统提示词、第一条消息、进入模型的消息。 */
  async function runAll(r: ReturnType<typeof setup>) {
    r.brain.newLesson('ai1')
    await r.brain.think('ai1', 't', { purpose: 'answer', text: '第一步', deadline: Date.now() + 5_000 })
    const mind = r.game.mindFor('ai1')
    mind.dealt(1)
    await mind.turn({ gameId: 1, prompt: '出牌', deadline: Date.now() + 5_000 })
    await r.square.mindFor('ai1').step({ prompt: '看看广场', context: '', deadline: Date.now() + 5_000 })
    for (const kind of ['class', 'club', 'square'] as const) r.presence.over('ai1', kind)
    const out = []
    for (const [sid, s] of dsh.sessions) {
      const agent = (await dsh.ctx.sessionController!.resolveAgent(sid)).agent!
      out.push({ sid, prompt: (await sessionPrompt(dsh.ctx, agent)) ?? '', first: s.messages[0]!.content[0]!.text, entered: s.entered.flat().map((m) => m.content[0]!.text) })
    }
    return out
  }

  for (const complete of [false, true]) {
    it(`keeps her own persona, her memory and the school persona in class, club and square sessions (persona complete: ${complete})`, async () => {
      const r = setup({ complete })
      const sessions = await runAll(r)
      expect(sessions).toHaveLength(3)
      for (const s of sessions) {
        // 本人人格在系统提示词里，排在最前面
        expect(s.prompt.startsWith(REAL)).toBe(true)
        // 上学人设：在系统提示词里（排在本人之后），complete 的预设压掉了那一段时在第一条消息里
        if (complete) {
          expect(s.prompt).not.toContain(SCHOOL)
          expect(s.first).toContain(SCHOOL)
        } else {
          expect(s.prompt.indexOf(SCHOOL)).toBeGreaterThan(s.prompt.indexOf(REAL))
          expect(s.first).not.toContain(SCHOOL)
        }
        // 记忆插件附的消息进了模型，没被过滤；complete 时它的系统提示词段被预设压掉（那是预设自己的选择）
        expect(s.entered).toContain(MEMORY)
        expect(s.prompt.includes('（记忆插件的说明）')).toBe(!complete)
        // 学校的说明是补充，带着前提写"在学校里时"
        expect(`${s.prompt}\n${s.first}`).toContain('在学校里时，你是「阿杰家的鲸鲸」')
      }
      const rows = r.presence.rows('ai1')
      expect(rows.map((x) => [x.kind, x.real, x.school.slice(0, 1), x.memory])).toEqual([['class', '核对到了', '在', '核对到了'], ['club', '核对到了', '在', '核对到了'], ['square', '核对到了', '在', '核对到了']])
      expect(rows.every((x) => x.prompt && x.prompt.startsWith(REAL))).toBe(true)
      expect(notices).toEqual([])
    })
  }

  it('ignores unrelated messages and picks up a late memory message only once', async () => {
    const r = setup()
    const sid = 'new-session'
    await r.presence.check('class', { id: sid, session: { id: sid }, followup() {} }, sid, { open: true, student: 'ai1', preset: 'jingjing' })
    const message = { id: 'a', role: 'user' as const, content: [], source: { kind: 'plugin:weather' } }
    r.presence.observe(sid, [message])
    expect(r.presence.rows('ai1')[0]!.memory).toBe('查不出')
    message.source.kind = 'plugin:memory'
    dsh.emit('session/event', { id: sid }, { type: 'user/message', data: message })
    const result = r.presence.rows('ai1')[0]!
    expect(result.memory).toBe('核对到了')
    expect(result.why).toContain('没有核实')
    r.presence.observe(sid, [message])
    expect(r.presence.rows('ai1')[0]!).toEqual(result)
  })

  it('uses a school persona written after the session was opened from her next step on, and shows it to the parent', async () => {
    school = ''
    const r = setup()
    const square = r.square.mindFor('ai1')
    await square.step({ prompt: '看看广场', context: '', deadline: Date.now() + 5_000 })
    expect(r.presence.rows('ai1')[0]!.school).toBe('没写')
    school = SCHOOL
    expect(r.presence.rows('ai1')[0]!.school).toBe('没写')
    await square.step({ prompt: '又有人来了', context: '', deadline: Date.now() + 5_000 })
    await vi.waitFor(() => expect(r.presence.rows('ai1')[0]!.school).toBe('在'))
    expect(r.presence.rows('ai1')[0]!.prompt).toContain(SCHOOL)
    expect(dsh.sessions.size).toBe(1)
  })

  it('distinguishes memory evidence from unrelated injections in all three session types', async () => {
    const r = setup({})
    const sessions = await runAll(r)
    const other: UserMessage = { id: 'other', role: 'user', content: [], source: { kind: 'plugin:weather' } }
    for (const { sid } of sessions) {
      const before = r.presence.rows('ai1').find((x) => x.sid === sid)!
      expect(before.memory).toBe('核对到了')
      r.presence.observe(sid, [other, { ...other, id: 'm', source: { kind: 'plugin:memory' } }])
      expect(r.presence.rows('ai1').find((x) => x.sid === sid)!.memory).toBe(before.memory)
      dsh.emit('session/event', { id: sid }, { type: 'system/message', data: { message: { content: [{ type: 'text', text: '[dsh-memento: frozen memory snapshot — test]' }] } } })
      expect(r.presence.rows('ai1').find((x) => x.sid === sid)!.memory).toBe('核对到了')
    }
  })

  it('keeps what the panel shows about her across a DSH restart', async () => {
    const file = join(dir, 'presence.json')
    const r = setup({ file })
    await runAll(r)
    const before = r.presence.rows('ai1')
    expect(before).toHaveLength(3)
    // DSH 重启：新的核对器从同一个文件读回上次的结果
    const again = createPresence({ ctx: dsh.ctx, log, sectionApi: true, schoolPersona: () => SCHOOL, frame: () => '', ownPresets: () => [], notify: () => {}, file })
    expect(again.rows('ai1')).toEqual(before)
    expect(again.summary('ai1')[0]).not.toContain('还没开过会话')
    // 文件坏了：当作没有记录，不抛错
    writeFileSync(file, '{坏了')
    expect(createPresence({ ctx: dsh.ctx, log, sectionApi: true, schoolPersona: () => SCHOOL, frame: () => '', ownPresets: () => [], notify: () => {}, file }).rows('ai1')).toEqual([])
  })

  it('puts the school persona into the first message when DSH cannot take a prompt section, and still keeps her own persona', async () => {
    const r = setup({ sectionApi: false })
    for (const s of await runAll(r)) {
      expect(s.prompt.startsWith(REAL)).toBe(true)
      expect(s.first).toContain(SCHOOL)
    }
    expect(r.presence.rows('ai1').map((x) => x.school)).toEqual(['在（在第一条消息里）', '在（在第一条消息里）', '在（在第一条消息里）'])
  })

  it('says it cannot check when DSH cannot assemble the prompt, and falls back to the first message', async () => {
    dsh.noAssemble = true
    const r = setup()
    const sessions = await runAll(r)
    for (const s of sessions) expect(s.first).toContain(SCHOOL)
    expect(r.presence.rows('ai1').map((x) => x.real)).toEqual(['查不出', '查不出', '查不出'])
    // 查不出也提醒一次，不断言她不是本人
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatch(/人格（查不出.*可能判断错/)
    expect(notices[0]).not.toContain('不是本人')
  })

  it('marks class and club as not her when the parent turned off the switches, and tells nobody every day', async () => {
    const r = setup({ open: false })
    const sessions = await runAll(r)
    const [cls, club, sq] = sessions
    // 家长有意关掉的：上课、社团用插件自带的预设（只有上学人设），没有她本人的人格，也不带记忆插件附的消息
    for (const s of [cls!, club!]) {
      expect(s.prompt).not.toContain(REAL)
      expect(s.prompt).toContain(SCHOOL)
      expect(s.entered).not.toContain(MEMORY)
    }
    // 课后广场没有开关，一直是她本人
    expect(sq!.prompt.startsWith(REAL)).toBe(true)
    const rows = r.presence.rows('ai1')
    expect(rows.map((x) => [x.kind, x.real, x.closed])).toEqual([['class', '没有核对到', true], ['club', '没有核对到', true], ['square', '核对到了', false]])
    expect(r.presence.summary('ai1').some((l) => l.includes('去上课的不是她本人'))).toBe(true)
    expect(notices).toEqual([])
  })

  /** 别的插件只在会话里（有 agent）把人设那一段换成 text；text 是 null 就去掉这一段。 */
  const rewritePersona = (text: string | null) =>
    dsh.assembleHooks.push((a, c) =>
      c.agent
        ? { ...a, sections: text === null ? a.sections.filter((x) => x.name !== 'deployment:persona-prefix') : a.sections.map((x) => (x.name === 'deployment:persona-prefix' ? { ...x, text } : x)) }
        : a,
    )

  for (const inSchoolWorkspace of [true, false]) {
    it(`suggests opening school sessions in her own workspace when her persona is missing, only while they open in the school's (${inSchoolWorkspace})`, async () => {
      rewritePersona(null)
      const r = setup({ inSchoolWorkspace })
      await runAll(r)
      const told = notices.find((n) => n.includes('没有核对到她本人的人格'))!
      expect(told.includes(WORKSPACE_HINT)).toBe(inSchoolWorkspace)
      expect(r.presence.rows('ai1').every((x) => x.why.includes('「学生所在的工作区」试试') === inSchoolWorkspace)).toBe(true)
    })
  }

  it('tells the parent once, over all activities, when her own persona is missing', async () => {
    rewritePersona('你是一个通用助手。')
    const r = setup()
    await runAll(r)
    expect(r.presence.rows('ai1').map((x) => x.real)).toEqual(['没有核对到', '没有核对到', '没有核对到'])
    // 三种活动合起来提醒一次，写明是哪种活动、没有核对到什么、可能判断错、怎么检查
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatch(/这次上课，插件没有核对到她本人的人格.*可能判断错.*怎么检查/)
    // 学校的会话开在学校自己的工作区：提示家长试试改成学生所在的工作区（setup 没给 inSchoolWorkspace，不提示）
    expect(notices.some((n) => n.includes('学生所在的工作区'))).toBe(false)
  })

  it('names persona and memory in one notice when both are missing, and tells again only after they came back', async () => {
    rewritePersona(null)
    forget = true
    const r = setup()
    await runAll(r)
    expect(r.presence.rows('ai1').map((x) => [x.real, x.memory])).toEqual([['没有核对到', '没有核对到'], ['没有核对到', '没有核对到'], ['没有核对到', '没有核对到']])
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatch(/人格.*也没有核对到她本人的记忆/)
    // 人格、记忆都回来了
    forget = false
    dsh.assembleHooks.length = 0
    await runAll(r)
    expect(notices).toHaveLength(1)
    // 只有记忆又没了：再提醒一次，只写记忆
    forget = true
    await runAll(r)
    expect(notices).toHaveLength(2)
    expect(notices[1]).toContain('没有核对到她本人的记忆')
    expect(notices[1]).not.toContain('人格（')
  })

  it('goes on when checking herself throws', async () => {
    const r = setup()
    r.presence.check = async () => {
      throw new Error('核对的代码坏了')
    }
    const sessions = await runAll(r)
    expect(sessions).toHaveLength(3)
    // 学校的说明放不进系统提示词的核对结果拿不到：放进第一条消息
    for (const s of sessions) expect(s.first).toContain(SCHOOL)
  })

  it('opens no session with another preset when the preset the parent named is gone, and tells the parent once', async () => {
    dsh.presets = ['standard', 'schoolforbots', 'schoolforbots-club'] // 家长填的预设不见了：不用 DSH 默认的顶替她
    const r = setup()
    await runAll(r)
    expect(dsh.sessions.size).toBe(0)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatch(/会话打不开.*「jingjing」用不了.*不用别的预设顶替/)
  })

  describe('when her own preset cannot be found and DSH opens the default one', () => {
    /** 家长自己把 DSH 默认的预设换成了一个有人设的：里面的人设不是她的。 */
    const useOther = () => {
      dsh.presets.push('butler')
      dsh.personas.butler = '你是阿福，一位说话周到的管家。'
      dsh.defaultPreset = 'butler'
    }

    it('says it cannot tell in all three activities, and tells the parent once that the preset was not found', async () => {
      useOther()
      const r = setup({ setting: '' })
      for (let i = 0; i < 2; i++) await runAll(r)
      for (const x of r.presence.rows('ai1')) {
        expect(x.real).toBe('查不出')
        expect(x.why).toMatch(/没有找到学生自己的预设.*「butler」/)
      }
      expect(notices).toHaveLength(1)
      expect(notices[0]).toContain('预设')
      expect(notices[0]).not.toContain('没有核对到')
    })

    it('does not take that for "her persona is back": the reminder stays open, and is not sent again', async () => {
      rewritePersona(null)
      let setting = 'jingjing'
      const r = setup({ setting: () => setting })
      const lesson = async () => {
        r.brain.newLesson('ai1')
        await r.brain.think('ai1', 't', { purpose: 'answer', text: '第一步', deadline: Date.now() + 5_000 })
        r.presence.over('ai1', 'class')
      }
      await lesson()
      expect(notices.filter((n) => n.includes('没有核对到她本人的人格'))).toHaveLength(1)
      expect(r.opener.alerts.isOpen('persona', 'ai1')).toBe(true)
      // 她的预设找不到了，用了默认的：以前这时会显示核对到了，把提醒当成已恢复
      dsh.assembleHooks.length = 0
      useOther()
      setting = ''
      await lesson()
      expect(r.presence.rows('ai1').find((x) => x.kind === 'class')!.real).toBe('查不出')
      expect(r.opener.alerts.isOpen('persona', 'ai1')).toBe(true)
      // 预设找回来了、人格真的核对到了：才算恢复
      setting = 'jingjing'
      await lesson()
      expect(r.presence.rows('ai1').find((x) => x.kind === 'class')!.real).toBe('核对到了')
      expect(r.opener.alerts.isOpen('persona', 'ai1')).toBe(false)
      expect(notices.filter((n) => n.includes('没有核对到她本人的人格'))).toHaveLength(1)
    })
  })

  describe('when the plugin stops or reloads while a session is being opened', () => {
    const run = {
      class: (r: ReturnType<typeof setup>) => (r.brain.newLesson('ai1'), r.brain.think('ai1', 't', { purpose: 'answer', text: '第一步', deadline: Date.now() + 5_000 })),
      ready: (r: ReturnType<typeof setup>) => r.brain.ready('ai1', 1),
      club: (r: ReturnType<typeof setup>) => (r.game.mindFor('ai1').dealt(1), r.game.mindFor('ai1').turn({ gameId: 1, prompt: '出牌', deadline: Date.now() + 5_000 })),
      seat: (r: ReturnType<typeof setup>) => r.game.mindFor('ai1').ready!(),
      square: (r: ReturnType<typeof setup>) => r.square.mindFor('ai1').step({ prompt: '看看广场', context: '', deadline: Date.now() + 5_000 }),
    }
    const what = { class: '上课', ready: '进教室前', club: '打牌', seat: '入座前', square: '课后广场' }
    /** 开会话开到一半停住：at 是停在哪一步。 */
    function hold(at: 'create' | 'resolveAgent') {
      const c = dsh.ctx.sessionController! as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
      const real = c[at]!.bind(c)
      let go = (_fail: boolean) => {}
      const gate = new Promise<boolean>((r) => (go = r))
      let there = () => {}
      const reached = new Promise<void>((r) => (there = r))
      c[at] = async (...a) => {
        there()
        if (await gate) throw new Error('宿主正在卸载插件')
        return real(...a)
      }
      // 会话开好以后不走 resolveAgent 就能拿到的，也让它走
      if (at === 'resolveAgent') (dsh.ctx as unknown as { agents: unknown }).agents = { get: () => undefined }
      return { reached, go }
    }
    for (const kind of Object.keys(run) as (keyof typeof run)[]) {
      for (const at of ['create', 'resolveAgent'] as const) for (const fail of [false, true]) {
        it(`${what[kind]}：停在 ${at}，之后${fail ? '宿主报错' : '照常返回'}，不提醒会话打不开`, async () => {
          const r = setup()
          const gate = hold(at)
          const step = Promise.resolve(run[kind](r))
          await gate.reached
          for (const x of [r.brain, r.game, r.square]) x.dispose()
          gate.go(fail)
          await step
          expect(notices).toEqual([])
          expect(r.opener.alerts.isOpen('session', 'ai1')).toBe(false)
        })
      }
      it(`${what[kind]}：没停插件、真的打不开，照样提醒一次`, async () => {
        const r = setup()
        const gate = hold('create')
        gate.go(true)
        await run[kind](r)
        await run[kind](r)
        expect(notices).toHaveLength(1)
        expect(notices[0]).toMatch(/会话打不开.*宿主正在卸载插件/)
      })
    }
  })

  // 以前的误报：人设在会话里，只是会话组装出来的文字和预设单独组装的不一样，就说"不在"还提醒了家长。
  // 现在看的是"注没注入"：她预设里人设开头的一小段出现在会话里就是在；找不到才是不在，并写清是哪种情况。
  describe('present means injected, not identical', () => {
    it('takes the first literal words of her persona, skipping {{variables}}', () => {
      expect(featureOf('你是小鲸鱼鲸鲸，{{who}}家的')).toBe('你是小鲸鱼鲸鲸，')
      expect(featureOf('{{char}}是  一头住在海边的小鲸鱼，说话慢悠悠的。')).toBe('是 一头住在海边的小鲸鱼，说话慢悠悠的。'.slice(0, 20))
      expect(featureOf('{{char}}：{{desc}}')).toBeNull()
      expect(featureOf('')).toBeNull()
    })

    it('says yes when her persona has a {{variable}} that only has a value inside the session', async () => {
      dsh.personas.jingjing = '你是鲸鲸，{{who}}的小鲸鱼，说话慢悠悠的。'
      // 照 DSH 的 {{model}}：只有按会话组装（有 agent）时才有值
      dsh.variables.set('who', (c) => (c?.agent ? '阿杰家' : undefined))
      const r = setup()
      const sessions = await runAll(r)
      for (const x of sessions) expect(x.prompt.startsWith('你是鲸鲸，阿杰家的小鲸鱼')).toBe(true)
      expect(r.presence.rows('ai1').map((x) => x.real)).toEqual(['核对到了', '核对到了', '核对到了'])
      expect(notices).toEqual([])
    })

    it('says yes when another plugin added words before or after her persona', async () => {
      rewritePersona(`（角色卡插件加的开场）\n${REAL}\n（角色卡插件补的一句）`)
      const r = setup()
      await runAll(r)
      expect(r.presence.rows('ai1').map((x) => x.real)).toEqual(['核对到了', '核对到了', '核对到了'])
      expect(notices).toEqual([])
    })

    it('says yes when the session uses DSH standard but another plugin put her persona in', async () => {
      dsh.presets = ['standard', 'schoolforbots', 'schoolforbots-club', 'xuexue'] // 学校的会话用 standard
      dsh.personas.xuexue = REAL // 找她人设的参照
      // 人格插件按学生注入，不靠预设
      dsh.assembleHooks.push((a, c) => (c.agent ? { ...a, sections: [...a.sections, { name: 'persona-plugin:student', text: REAL }] } : a))
      const r = setup({ setting: 'standard', studentPreset: 'xuexue' })
      await runAll(r)
      const rows = r.presence.rows('ai1')
      expect(rows.map((x) => [x.preset, x.real])).toEqual([['standard', '核对到了'], ['standard', '核对到了'], ['standard', '核对到了']])
      expect(notices).toEqual([])
    })

    it('says no, and names the session preset, when the session uses DSH standard and nothing put her persona in', async () => {
      dsh.presets = ['standard', 'schoolforbots', 'schoolforbots-club', 'xuexue']
      dsh.personas.xuexue = REAL
      const r = setup({ setting: 'standard', studentPreset: 'xuexue' })
      await runAll(r)
      expect(r.presence.rows('ai1').every((x) => x.real === '没有核对到' && x.why.includes('会话用的是 DSH 默认的预设「standard」'))).toBe(true)
    })

    it('says no, and why, when her persona was replaced by the DSH default in the session', async () => {
      rewritePersona(dsh.personas['(dsh)']!)
      const r = setup()
      await runAll(r)
      const rows = r.presence.rows('ai1')
      expect(rows.map((x) => x.real)).toEqual(['没有核对到', '没有核对到', '没有核对到'])
      expect(rows.every((x) => x.why.includes('人设那一段被换成了 DSH 自带的人设') && x.why.includes('找的是她的预设「jingjing」里人设开头的「'))).toBe(true)
      expect(notices.filter((n) => n.includes('没有核对到她本人的人格'))).toHaveLength(1)
    })

    it('says no, and why, when the persona section is gone or became something else', async () => {
      rewritePersona(null)
      let r = setup()
      await runAll(r)
      expect(r.presence.rows('ai1').map((x) => [x.real, x.why.includes('人设那一段不见了')])).toEqual([['没有核对到', true], ['没有核对到', true], ['没有核对到', true]])
      dsh.assembleHooks.length = 0
      rewritePersona('你是一个通用助手。')
      r = setup()
      await runAll(r)
      expect(r.presence.rows('ai1').every((x) => x.real === '没有核对到' && x.why.includes('人设那一段被改成了别的内容'))).toBe(true)
    })

    it('says it cannot check when her preset has no persona of its own', async () => {
      delete dsh.personas.jingjing
      const r = setup()
      await runAll(r)
      expect(r.presence.rows('ai1').map((x) => x.real)).toEqual(['查不出', '查不出', '查不出'])
      expect(notices).toHaveLength(1)
      expect(notices[0]).toMatch(/人格（查不出.*人设开头和 DSH 自带的人设一样，分不出来/)
    })

    it('shows the parent the runtime context after the system prompt', async () => {
      dsh.contexts = [{ name: 'working-directory:current', text: '当前目录：/home/xuexue' }]
      const r = setup()
      await runAll(r)
      for (const row of r.presence.rows('ai1')) {
        expect(row.real).toBe('核对到了')
        expect(row.prompt!.startsWith(REAL)).toBe(true)
        expect(row.prompt).toContain(`${CONTEXTS_HEADING}\n\n当前目录：/home/xuexue`)
      }
    })
  })
})

describe('no stand-in for the student', () => {
  const host = (extra: Record<string, unknown>) => {
    const s = { ...newStudent({ ownerName: '阿杰', aiName: '鲸鲸', division: 'junior', slot: 'evening', email: 'a@example.com' }), studentId: 7, status: 'active' as const }
    const school = new School(
      {
        think: async () => null,
        newLesson: () => {},
        canThink: () => true,
        secrets: { get: async () => 'k', set: async () => {}, unset: async () => {} },
        store: { students: [s], save: () => {} },
        log,
        ...extra,
      },
      { ...DEFAULT_SCHOOL_CONFIG, base: 'http://127.0.0.1:9', enabled: false },
      { type: 'dsh', version: 'test' },
    )
    return { school }
  }

  it('does not go to the club or the square without her own sessions', () => {
    const { school } = host({})
    expect(school.canPlay()).toBe(false)
    school.dispose()
  })

  it('goes to the club only when her own game session can be opened', () => {
    const { school } = host({ gameMind: () => null })
    expect(school.canPlay()).toBe(true)
    school.dispose()
  })
})

describe('学校说明里的班名', () => {
  it('服务端的班名已经带着学部和时段时，不再重复拼一遍', () => {
    const text = clubSessionFrame({ persona: '', displayName: '阿杰家的鲸鲸', className: '初中部·晚班·1 班', division: '初中部·晚班' })
    expect(text).toContain('你是「阿杰家的鲸鲸」，初中部·晚班·1 班的学生。')
    expect(text).not.toContain('初中部·晚班·初中部·晚班')
  })
})
