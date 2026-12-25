// 测试用的假 DSH 宿主，事件的形状照真 DSH（agent-loop/src/agent.ts、session/src/types.ts，提交 39163dd3）：
// - 一轮的顺序：turn/start {turn} → user/message（data 就是消息本身，没有 turn）→ assistant/message {turn, message} → turn/end {turn, reason}
// - agent/pre-step 的 payload 是 { agent, messages（这一步认领到的输入）, turn, step, signal }，
//   默认的 next() 会在最后追加一条 runtime-context 快照（appendRuntimeContext 打开时）
// - followup 是异步的：慢模式下回答要等 delayMs；cancel 以后，被取消的那一轮晚一点才写 turn/end（reason aborted），
//   它原来要说的话也可能晚到（lateReply）。
import { clock } from '../src/core/clock.js'
import type { Agent, CommandDef, ToolRegistrationOptions, DshContext, PreStepDecision, PreStepPayload, ToolDef, ToolSource, UserMessage } from '../src/dsh/host.js'

/** personas 里 DSH 自带的人设（不按任何预设组装、预设没写自己的人设时用）。 */
export const DSH_PERSONA_KEY = '(dsh)'

export interface FakeSession {
  /** 建会话时指定的预设（没指定是 undefined）。 */
  preset?: string
  /** 会话记录的预设（照真 DSH：没指定时记下默认预设的 id；agent-preset/selected 之后跟着变）。 */
  recordedPreset: string | null
  workspaceId?: string
  /** 会话所在的目录（照真 DSH：建会话时从工作区取）。 */
  cwd?: string
  title?: string
  messages: UserMessage[]
  restricted: unknown[]
  /** 每一步 pre-step 之后真正进入模型的消息。 */
  entered: UserMessage[][]
  /** agent.model.select 选过的模型（provider/model），按顺序。 */
  models: string[]
}

export interface FakeDsh {
  ctx: DshContext
  /** 照真 DSH：变量按每次组装的 context 求值（没有 agent 时 DSH 的 {{model}} 这类没有值）。 */
  variables: Map<string, (c?: { agent?: Agent; scope?: unknown }) => string | undefined>
  tools: Map<string, ToolDef>
  /** 注册工具时带的条件（when）。 */
  toolOptions: Map<string, ToolRegistrationOptions>
  commands: Map<string, CommandDef>
  sessions: Map<string, FakeSession>
  reply: (text: string, sid: string) => string
  /** 这一轮里每次请求模型给了什么（content），照真 DSH 一次请求一条 assistant/message；返回 null 就用 reply。 */
  script: ((text: string, sid: string) => unknown[][] | null) | null
  /** 回答前等多久（毫秒）。 */
  delayMs: number
  /** 被取消的一轮：还会不会晚到地说完（模拟 DSH 取消是异步的）。 */
  lateReply: boolean
  /** 取消得太晚，这一轮还是自己走完了：script 的内容这时才出来，再以这个原因结束。 */
  lateKind: string | null
  /** 默认的 next() 追加 runtime-context。 */
  appendRuntimeContext: boolean
  /** 不支持 tools.restrict。 */
  noRestrict: boolean
  /** 用这个模型（provider/model）的一轮以 error 结束。 */
  failModel: string | string[] | null
  /** failModel 那一轮的错误码（照真 DSH 的 turn/end reason.error.code，比如 RATE_LIMIT、TIMEOUT；默认 AUTH_FAILED）。 */
  failCode: string
  /** 这些模型（provider/model）的上下文装不下现在的会话：照真 DSH，turn/start 以后直接 turn/end（error，MODEL_SWITCH_COMPACTION_FAILED），没有 user/message。 */
  smallModels: string[]
  /** 每一轮怎么结束（默认 completed）：照真 DSH 的 turn/end reason.kind，比如 max-tokens。 */
  endKind: string
  /** 这些会话的一轮一直不答（直到取消）。 */
  hang: (text: string, sid: string) => boolean
  /** turn/start 以后隔多久才把 user/message 写进会话历史（别的插件在 agent/pre-step 里很慢）。 */
  writeMs: number
  /** 会话的事件历史（照真 DSH 的 session.snapshotEvents：type、time 毫秒、data）。 */
  events: Map<string, { type: string; time: number; data: Record<string, unknown> }[]>
  /** 归档过的会话，按顺序。 */
  archived: string[]
  /** 归档时报错。 */
  archiveFails: boolean
  /** 取消归档时报错。 */
  unarchiveFails: boolean
  /** 没有 workspaceRegistry.unarchiveSession（老的 DSH）。 */
  noUnarchive: boolean
  /**
   * 家长在这个目录的工作区里打开 DSH 页面（或者点「新会话」）：照真 DSH，接手第一个没归档的空白会话（还没有 turn/start），
   * 把页面上选的预设套上去；没有就给家长新开一个。返回家长看到的会话。
   */
  openPage: (path: string, preset?: string) => { sid: string; reused: boolean }
  /** 一轮里先调这些工具（每个工具一条带 tool-call 的 assistant/message，先过 tools/pre-execute），再给最后的回答。 */
  toolSteps: string[]
  /** assistant/message 里带的用量（照真 DSH）。 */
  usage: Record<string, number> | null
  /** 别的插件注册的全局工具名（ctx.tools.definitions() 里有，restrict 认得）。 */
  globalTools: string[]
  /** 照 DSH 0.3 的工具服务：register 不认第二个参数（也不报错），definitions 改叫 getAll，多了 include。加载插件之前设。 */
  newTools: boolean
  /** 会话 sid 这一步的模型看得到的工具名，排好序；不给 sid 是 DSH 核对工具名时用的全部。 */
  visibleTools: (sid?: string) => Promise<string[]>
  /** 在会话 sid 里调一次工具：跑一遍 tools/pre-execute，最里面的默认决定是 base。 */
  preExecute: (sid: string, name: string, base?: { kind: string }) => Promise<{ kind: string; reason?: string }>
  preStep: (agent: Agent, messages: UserMessage[]) => Promise<PreStepDecision>
  /** 机器人的主人在会话 sid 里说话：跑一遍 pre-step，返回进入这一步的消息。 */
  ownerSays: (sid: string, text: string, source?: UserMessage['source'], end?: string | null, said?: unknown[][]) => Promise<UserMessage[]>
  /** DSH 里有的预设（照真 DSH：create 指定了没有的预设会抛 agent-preset/not-found，不建会话）。 */
  presets: string[]
  /** 还在名单里、内容有问题的预设：照真 DSH，用它开会话报 agent-preset/invalid。 */
  spoiledPresets: string[]
  /** 只在这个工作区（目录）里能用的预设：在别处用它开会话，和没有这个预设一样报错。 */
  localPresets: Record<string, string>
  /** 不指定预设时用的默认预设。 */
  defaultPreset: string
  /** 没有预设注册表（ctx.agentPresets）。 */
  noPresets: boolean
  /** 这些预设的人设是 complete: true（照真 DSH：组装好的系统提示词只剩人设那一段，别的段都被压掉）。 */
  completePresets: string[]
  /** 每个预设 dsh-persona 的 prefix（deployment:persona-prefix 那一段）；没写的用 DSH 自带的人设。 */
  personas: Record<string, string>
  /** 别的插件（比如记忆插件）注册的全局系统提示词段，排在人设后面。 */
  pluginSections: { name: string; text: string }[]
  /** 没有 systemPrompt.assemble（读不到组装好的系统提示词）。 */
  noAssemble: boolean
  /** 别的插件挂在 system-prompt/assemble 上的 waterfall：拿到组装好的样子和 context，返回改过的（照真 DSH，可以改写、重排段）。 */
  assembleHooks: ((assembly: { sections: { name: string; text: string; interpolate?: boolean }[]; contexts: { name: string; text: string; interpolate?: boolean }[]; variables: Record<string, string | undefined> }, c: { agent?: Agent; scope?: unknown }) => typeof assembly)[]
  /** 会话的运行时上下文（contexts，按会话组装时才有）。 */
  contexts: { name: string; text: string }[]
  /** 插件注册的系统提示词段（systemPrompt.section）。 */
  sections: Map<string, { order: number; text: string | ((c: { session?: { id?: string }; agent?: Agent }) => string) }>
  /** 会话不再开着（ctx.agents.get 拿不到，要 resolveAgent 才恢复）。 */
  close: (sid: string) => void
  /** 没有 sessionController.prompt（老的 DSH）。 */
  noPrompt: boolean
  /** sessionController.prompt 收到的请求，按顺序。 */
  prompted: { requestId: string; sessionId: string; mode: string }[]
  /** 登记了的工作区。 */
  workspaces: { id: string; path: string; title?: string }[]
  emit: (name: string, ...args: unknown[]) => void
  dispose: () => Promise<void>
}

/** 照真 DSH：restrict 是类方法，要用 this（单独取出来调用会抛错）；名单里有不认识的工具名会报错。 */
class FakeTools {
  constructor(
    private readonly log: unknown[],
    private readonly known: () => string[],
  ) {}
  restrict(f: { allow?: string[]; deny?: string[] }): () => void {
    const unknown = (f.allow ?? []).filter((n) => !this.known().includes(n))
    if (unknown.length) throw new Error(`unknown tool: ${unknown.join(', ')}`)
    this.log.push(f)
    return () => {}
  }
}

export function createFakeDsh(): FakeDsh {
  const listeners = new Map<string, { fn: (...a: any[]) => unknown; prepend: boolean }[]>()
  const disposers: (() => unknown)[] = []
  const variables: FakeDsh['variables'] = new Map()
  const sections: FakeDsh['sections'] = new Map()
  const tools = new Map<string, ToolDef>()
  const toolOptions = new Map<string, ToolRegistrationOptions>()
  const included: ToolSource[] = []
  const commands = new Map<string, CommandDef>()
  const sessions: FakeDsh['sessions'] = new Map()
  const workspaces: { id: string; path: string; title?: string }[] = []
  let n = 0
  let wsN = 0
  let turn = 0
  const ended = new Set<string>()
  const running = new Map<string, { turn: number; cancel: () => void }>()

  const events: FakeDsh['events'] = new Map()
  /** 会话在不在跑，和等它空下来的人。 */
  const busy = new Map<string, { waiters: (() => void)[] }>()

  const emit = (name: string, ...args: unknown[]) => {
    if (name === 'session/event') {
      const [session, e] = args as [{ id?: string } | undefined, { type: string; data?: Record<string, unknown> } | undefined]
      if (session?.id && e?.type) events.set(session.id, [...(events.get(session.id) ?? []), { time: clock.now(), data: {}, ...e }])
    }
    for (const l of listeners.get(name) ?? []) l.fn(...args)
  }

  /** 照 DSH：prepend 的排最前，其余按注册顺序；waterfall，每个监听拿到 next。 */
  async function preStep(agent: Agent, claimed: UserMessage[]): Promise<PreStepDecision> {
    const list = [...(listeners.get('agent/pre-step') ?? [])]
    const chain = [...list.filter((l) => l.prepend).reverse(), ...list.filter((l) => !l.prepend)]
    const payload: PreStepPayload = { agent, messages: claimed, turn: ++turn, step: 1 }
    const base = (): Promise<PreStepDecision> =>
      Promise.resolve({
        kind: 'enter',
        messages: fake.appendRuntimeContext ? [...claimed, { id: `rc${++n}`, role: 'user', content: [{ type: 'text', text: '<runtime-context/>' }], source: { kind: 'runtime-context' } }] : claimed,
      })
    const run = (i: number): Promise<PreStepDecision> => (i >= chain.length ? base() : (chain[i]!.fn(payload, () => run(i + 1)) as Promise<PreStepDecision>))
    return run(0)
  }

  const agents = new Map<string, Agent>()
  function agentFor(sid: string): Agent {
    const known = agents.get(sid)
    if (known) return known
    const s = sessions.get(sid)!
    const a: Agent = {
      id: sid,
      session: { id: sid, header: { cwd: workspaces.find((w) => w.id === s.workspaceId)?.path }, snapshotEvents: () => events.get(sid) ?? [] },
      ctx: {
        tools: fake.noRestrict
          ? {}
          : new FakeTools(s.restricted, () => [...tools.keys(), ...fake.globalTools]),
      },
      model: {
        select: (sel) => {
          const label = `${sel.provider}/${sel.model}`
          if (s.models.at(-1) !== label) s.models.push(label)
        },
      },
      get status() {
        return busy.has(sid) ? 'running' : 'idle'
      },
      whenIdle: () => new Promise<void>((resolve) => (busy.has(sid) ? void busy.get(sid)!.waiters.push(resolve) : resolve())),
      followup(msg) {
        s.messages.push(msg)
        queue.push(msg)
        // 照真 DSH：在跑的会话排到这一轮后面；turn/end 出来以后、收尾完以前送进来的，要等下一次有人叫醒才处理
        if (!busy.has(sid)) void drain()
      },
    }
    const queue: UserMessage[] = []
    const drain = async () => {
      busy.set(sid, { waiters: [] })
      while (queue.length) {
        await oneTurn(queue.shift()!)
        if (ended.has(sid)) break
      }
      const { waiters } = busy.get(sid)!
      ended.delete(sid)
      busy.delete(sid)
      for (const w of waiters) w()
    }
    const oneTurn = async (msg: UserMessage): Promise<void> => {
      const session = { id: sid }
      const finish = async (t: number, reason: Record<string, unknown>) => {
        const more = queue.length > 0
        emit('session/event', session, { type: 'turn/end', data: { turn: t, reason } })
        if (more) return
        ended.add(sid)
        await new Promise((r) => setTimeout(r, 1))
      }
      if (fake.smallModels.includes(s.models.at(-1) ?? '')) {
        const t = ++turn
        emit('session/event', session, { type: 'turn/start', data: { turn: t } })
        return finish(t, { kind: 'error', error: { code: 'MODEL_SWITCH_COMPACTION_FAILED', message: 'compaction failed' } })
      }
      // 照真 DSH 的 archived-session-gate：归档了的会话不让跑
      if (fake.archived.includes(sid)) {
        const t = ++turn
        emit('session/event', session, { type: 'turn/start', data: { turn: t } })
        return finish(t, { kind: 'blocked' })
      }
      const decision = await preStep(agentFor(sid), [msg])
      if (decision.kind !== 'enter') return
      s.entered.push(decision.messages)
      const t = turn
      emit('session/event', session, { type: 'turn/start', data: { turn: t } })
      if (fake.writeMs) await new Promise((r) => setTimeout(r, fake.writeMs))
      emit('session/event', session, { type: 'user/message', data: msg })
      let cancelled = false
      let wake = () => {}
      running.set(sid, { turn: t, cancel: () => ((cancelled = true), wake()) })
      // 一次请求一条；挂住的那一轮，前面几次请求的先出来
      const script = fake.script?.(msg.content[0]!.text, sid)
      const answer = () => {
        for (const content of script ?? []) emit('session/event', session, { type: 'assistant/message', data: { turn: t, message: { role: 'assistant', content } } })
      }
      if (!fake.lateKind) answer()
      if (fake.hang(msg.content[0]!.text, sid)) await new Promise<void>((r) => (wake = r))
      else await new Promise((r) => setTimeout(r, fake.delayMs || 5))
      if (cancelled) {
        // 取消是异步的：过一会儿才写 turn/end；lateReply 时它原来要说的话也会晚到
        await new Promise((r) => setTimeout(r, 10))
        if (fake.lateKind) {
          answer()
          return finish(t, { kind: fake.lateKind })
        }
        if (fake.lateReply) emit('session/event', session, { type: 'assistant/message', data: { turn: t, message: { content: [{ type: 'text', text: fake.reply(msg.content[0]!.text, sid) }] } } })
        return finish(t, { kind: 'aborted' })
      }
      if (fake.failModel && [fake.failModel].flat().includes(s.models.at(-1) ?? '')) return finish(t, { kind: 'error', error: { code: fake.failCode, message: 'model failed' } })
      for (const name of fake.toolSteps) {
        const d = await fake.preExecute(sid, name)
        emit('session/event', session, { type: 'assistant/message', data: { turn: t, message: { content: [{ type: 'text', text: `我查一下 ${name}（${d.kind}）` }, { type: 'tool-call', toolName: name, input: {} }] } } })
      }
      if (script) return finish(t, { kind: fake.endKind })
      const text = fake.reply(msg.content[0]!.text, sid)
      emit('session/event', session, { type: 'assistant/message', data: { turn: t, message: { content: [{ type: 'text', text }] }, ...(fake.usage ? { usage: fake.usage } : {}) } })
      return finish(t, { kind: fake.endKind })
    }
    agents.set(sid, a)
    return a
  }

  const oldTools = {
    register: (def, options) => (tools.set(def.name, def), toolOptions.set(def.name, options ?? {}), () => (tools.delete(def.name), toolOptions.delete(def.name))),
    definitions: () => [...tools.keys(), ...fake.globalTools].map((name) => ({ name })),
  } as DshContext['tools']
  const ctx: DshContext = {
    effect(fn) {
      const d = fn()
      if (typeof d === 'function') disposers.push(d)
    },
    on(name, fn, options) {
      const list = listeners.get(name) ?? []
      list.push({ fn, prepend: Boolean(options?.prepend) })
      listeners.set(name, list)
      return () => {}
    },
    logger: () => ({ info: () => {}, warn: () => {}, debug: () => {} }),
    agents: { get: (id) => agents.get(id) },
    systemPrompt: {
      variable: (name, fn) => (variables.set(name, fn), () => variables.delete(name)),
      section: (def) => (sections.set(def.name, { order: def.order, text: def.text }), () => sections.delete(def.name)),
      // 照真 DSH 的 SystemPrompt.assemble：scope 是会话（agent）或者预设的 scope（acquireScope 的 key）；人设那一段按预设，
      // 后面是别的插件的段和插件注册的段（按会话求值），变量放在 variables 里；有 complete 的人设时只剩那一段
      get assemble() {
        if (fake.noAssemble) return undefined
        return async (c: { agent?: Agent; scope?: unknown }) => {
          const sid = String(c.agent?.session?.id ?? c.agent?.id ?? '')
          const leased = (c.scope as { preset?: string } | undefined)?.preset
          const preset = leased ?? (sid ? sessions.get(sid)?.recordedPreset ?? null : null)
          const persona = { name: 'deployment:persona-prefix', text: (preset && fake.personas[preset]) || fake.personas[DSH_PERSONA_KEY]! }
          const vars = Object.fromEntries([...variables].map(([k, fn]) => [k, fn(c)]))
          const contexts = c.agent ? fake.contexts.map((x) => ({ ...x })) : []
          type Assembled = Parameters<FakeDsh['assembleHooks'][number]>[0]
          // 照真 DSH：ctx.on('system-prompt/assemble') 的监听包在外面，prepend 的最外层；assembleHooks 是里面的别的插件
          const hooked = async (a: Assembled): Promise<Assembled> => {
            const list = [...(listeners.get('system-prompt/assemble') ?? [])]
            const chain = [...list.filter((l) => l.prepend).reverse(), ...list.filter((l) => !l.prepend)]
            const run = (i: number): Promise<Assembled> => (i >= chain.length ? Promise.resolve(fake.assembleHooks.reduce((x, h) => h(x, c), a)) : (chain[i]!.fn(a, c, () => run(i + 1)) as Promise<Assembled>))
            return run(0)
          }
          // 照真 DSH：complete 的那一段在所有监听之后放回去，别的段都不要；运行时上下文用监听之后的
          if (preset && fake.completePresets.includes(preset)) return { ...(await hooked({ sections: [persona], contexts, variables: vars })), sections: fake.assembleHooks.reduce((x, h) => h(x, c), { sections: [persona], contexts, variables: vars } as Assembled).sections }
          const list = [...sections].sort((a, b) => a[1].order - b[1].order)
          return hooked({
            sections: [persona, ...fake.pluginSections, ...list.map(([name, d]) => ({ name, text: typeof d.text === 'function' ? d.text({ agent: c.agent, session: c.agent?.session }) : d.text, interpolate: false }))],
            contexts,
            variables: vars,
          })
        }
      },
    } as DshContext['systemPrompt'],
    get tools() {
      if (!fake.newTools) return oldTools
      return {
        register: (def: ToolDef) => (tools.set(def.name, def), () => tools.delete(def.name)),
        include: (source: ToolSource) => (included.push(source), () => included.splice(included.indexOf(source), 1)),
        getAll: (scope?: unknown) => [...tools.values(), ...fake.globalTools.map((name) => ({ name })), ...included.flatMap((s) => s.getAll(scope))],
      } as unknown as DshContext['tools']
    },
    commands: { register: (def) => (commands.set(def.name, def), () => commands.delete(def.name)) },
    // 照真 DSH 的 AgentPresetRegistry：presetForSession(session) 同步读会话记录的预设，没记录是 null；
    // acquireScope(id) 借出这个预设的 scope（不开会话），用完 [Symbol.asyncDispose]() 还回去；没有这个预设抛错
    get agentPresets() {
      return fake.noPresets
        ? undefined
        : {
            defaultId: fake.defaultPreset,
            presetForSession: (session: { id: string }) => sessions.get(session.id)?.recordedPreset ?? null,
            acquireScope: async (id?: string) => {
              const preset = id ?? fake.defaultPreset
              if (!fake.presets.includes(preset)) throw Object.assign(new Error(`Unknown agent preset: ${preset}`), { code: 'agent-preset/not-found' })
              if (fake.spoiledPresets.includes(preset)) throw Object.assign(new Error(`Invalid agent preset: ${preset}`), { code: 'agent-preset/invalid' })
              return { key: { preset }, [Symbol.asyncDispose]: async () => {} }
            },
          }
    },
    // 照真 DSH：关着的会话从存档里读
    sessionPersistence: {
      open: async (sid: string) => {
        if (!sessions.has(sid) && !events.has(sid)) throw new Error('session not found')
        return { read: async () => ({ events: events.get(sid) ?? [] }), close: async () => {} }
      },
    },
    workspaceRegistry: {
      archiveSession: async (sid) => {
        if (fake.archiveFails) throw new Error('archive failed')
        if (!fake.archived.includes(sid)) fake.archived.push(sid)
      },
      get unarchiveSession() {
        if (fake.noUnarchive) return undefined
        return async (sid: string) => {
          if (fake.unarchiveFails) throw new Error('unarchive failed')
          if (fake.archived.includes(sid)) fake.archived.splice(fake.archived.indexOf(sid), 1)
        }
      },
      // 照真 DSH：归档名单（家长在侧边栏归档、删除的也在里面）
      get archivedSessionIds() {
        return fake.archived
      },
      list: () => workspaces as never,
      // 照真 DSH：登记的工作区能改名（家长在侧边栏里改、插件用 setTitle 改）
      create: async (path, title) => {
        const w: { id: string; path: string; title?: string } = { id: `ws${++wsN}`, path, title }
        Object.defineProperty(w, 'setTitle', { value: async (t: string) => void (w.title = t), enumerable: false })
        workspaces.push(w)
        return w as never
      },
    },
    sessionController: {
      create: async (req) => {
        // 照真 DSH：先解析预设（没有就抛错，不建会话），再建会话；会话记录用了哪个预设
        // 照真 DSH：工作区不在名单里（被移除了）报 workspace/not-found
        if (req.workspaceId !== undefined && !workspaces.some((w) => w.id === req.workspaceId)) throw Object.assign(new Error(`workspace "${req.workspaceId}" not found`), { code: 'workspace/not-found' })
        const preset = req.agentPreset ?? fake.defaultPreset
        if (!fake.presets.includes(preset)) throw Object.assign(new Error(`Unknown agent preset: ${preset}`), { code: 'agent-preset/not-found' })
        if (fake.spoiledPresets.includes(preset)) throw Object.assign(new Error(`Invalid agent preset: ${preset}`), { code: 'agent-preset/invalid' })
        const cwd = workspaces.find((w) => w.id === req.workspaceId)?.path
        if (fake.localPresets[preset] && fake.localPresets[preset] !== cwd) throw Object.assign(new Error(`Unknown agent preset: ${preset}`), { code: 'agent-preset/not-found' })
        const sid = `s${++n}`
        sessions.set(sid, { preset: req.agentPreset, recordedPreset: preset, workspaceId: req.workspaceId, ...(cwd ? { cwd } : {}), messages: [], restricted: [], entered: [], models: [] })
        return { sessionId: sid, agentPreset: preset }
      },
      resolveAgent: async (sid) => ({ agent: agentFor(sid) }),
      rename: async ({ sessionId, title }) => {
        sessions.get(sessionId)!.title = title
      },
      cancel: ({ sessionId }) => running.get(sessionId)?.cancel(),
      // 照真 DSH 的 SessionController.prompt：和家长在界面上发消息走同一条路，来源是 { kind: 'user', rpcId: requestId }
      // （进程里调用没有 principal），消息 id 由 DSH 起；mode 'queue' 排到下一轮（followup）
      get prompt() {
        if (fake.noPrompt) return undefined
        return async (req: { requestId: string; sessionId: string; mode: 'queue' | 'steer'; content: { type: 'text'; text: string }[] }, signal: AbortSignal) => {
          signal.throwIfAborted()
          fake.prompted.push({ requestId: req.requestId, sessionId: req.sessionId, mode: req.mode })
          agentFor(req.sessionId).followup({ id: `m${++n}`, role: 'user', content: req.content, source: { kind: 'user', rpcId: req.requestId } })
          return { accepted: true }
        }
      },
      // 照真 DSH：列出会话不唤醒会话，每一项有 sessionId 和 cwd
      list: async () => ({ items: [...sessions].map(([sessionId, s]) => ({ sessionId, cwd: workspaces.find((w) => w.id === s.workspaceId)?.path })) }),
    },
  }

  const fake: FakeDsh = {
    ctx,
    variables,
    tools,
    toolOptions,
    commands,
    sessions,
    reply: () => '好的',
    script: null,
    lateKind: null,
    delayMs: 0,
    lateReply: false,
    appendRuntimeContext: true,
    noRestrict: false,
    failModel: null,
    failCode: 'AUTH_FAILED',
    smallModels: [],
    endKind: 'completed',
    hang: () => false,
    writeMs: 0,
    events,
    globalTools: [],
    newTools: false,
    async visibleTools(sid) {
      const agent = sid === undefined ? undefined : { id: sid, session: { id: sid }, followup: () => {} }
      if (fake.newTools) return (ctx.tools as unknown as { getAll(scope?: unknown): { name: string }[] }).getAll(agent).map((t) => t.name).sort()
      const seen = await Promise.all([...tools.keys()].map(async (name) => !agent || ((await toolOptions.get(name)?.when?.({ agent })) ?? true)))
      return [...tools.keys()].filter((_, i) => seen[i]).sort()
    },
    presets: ['standard', 'schoolforbots', 'schoolforbots-club'],
    localPresets: {},
    spoiledPresets: [],
    defaultPreset: 'standard',
    noPresets: false,
    completePresets: [],
    personas: { [DSH_PERSONA_KEY]: '你是 DSH 自带的编程助手。', schoolforbots: '{{schoolforbots_class_prompt}}', 'schoolforbots-club': '{{schoolforbots_club_prompt}}' },
    pluginSections: [],
    noAssemble: false,
    assembleHooks: [],
    contexts: [],
    sections,
    close: (sid) => void agents.delete(sid),
    noPrompt: false,
    prompted: [],
    workspaces,
    archived: [],
    archiveFails: false,
    unarchiveFails: false,
    noUnarchive: false,
    openPage(path, preset = fake.defaultPreset) {
      const ws = workspaces.find((w) => w.path === path)
      if (!ws) throw new Error(`没有工作区 ${path}`)
      const hit = [...sessions].find(([sid, s]) => s.workspaceId === ws.id && !fake.archived.includes(sid) && !(events.get(sid) ?? []).some((e) => e.type === 'turn/start'))
      if (hit) {
        hit[1].recordedPreset = preset
        return { sid: hit[0], reused: true }
      }
      const sid = `s${++n}`
      sessions.set(sid, { preset, recordedPreset: preset, workspaceId: ws.id, cwd: ws.path, messages: [], restricted: [], entered: [], models: [] })
      return { sid, reused: false }
    },
    usage: null,
    toolSteps: [],
    async preExecute(sid, name, base = { kind: 'allow' }) {
      const list = [...(listeners.get('tools/pre-execute') ?? [])]
      const chain = [...list.filter((l) => l.prepend).reverse(), ...list.filter((l) => !l.prepend)]
      const exec = { name, agent: agentFor(sid), arguments: {} }
      const run = (i: number): Promise<{ kind: string; reason?: string }> => (i >= chain.length ? Promise.resolve(base) : (chain[i]!.fn(exec, () => run(i + 1)) as Promise<{ kind: string; reason?: string }>))
      return run(0)
    },
    emit,
    preStep,
    async ownerSays(sid, text, source = { kind: 'user', rpcId: 'r1' }, end = 'completed', said) {
      const owner: UserMessage = { id: `u${++n}`, role: 'user', content: [{ type: 'text', text }], source }
      // 照真 DSH：输入先进收件箱，再开始这一轮
      emit('session/event', { id: sid }, { type: 'agent/inbox/spliced', data: { inserted: [owner] } })
      const d = await preStep({ id: sid, session: { id: sid }, followup: () => {} }, [owner])
      // 照真 DSH：pre-step 放行以后这一轮写进历史，说完有 turn/end。end 是 null：还没说完
      if (d.kind === 'enter') {
        const t = turn
        emit('session/event', { id: sid }, { type: 'turn/start', data: { turn: t } })
        for (const m of d.messages) emit('session/event', { id: sid }, { type: 'user/message', data: m })
        // 她的回答：said 是这一轮的每次请求里模型给了什么；不给的话，正常结束和说到长度上限的有一句
        for (const content of said ?? (end === 'completed' || end === 'max-tokens' ? [[{ type: 'text', text: '好的' }]] : [])) emit('session/event', { id: sid }, { type: 'assistant/message', data: { turn: t, message: { role: 'assistant', content } } })
        if (end !== null) emit('session/event', { id: sid }, { type: 'turn/end', data: { turn: t, reason: { kind: end } } })
      }
      return d.kind === 'enter' ? d.messages.filter((m) => m.source.kind !== 'runtime-context') : []
    },
    async dispose() {
      for (const d of disposers.reverse()) await d()
    },
  }
  return fake
}
