// 隔离测试环境的 DSH 辅助插件，只装在测试容器里：
// - 假模型 lab/<名字>：不联网，按场景给确定的回答；每个模型可以单独设成限流、报错、超时不答、空回答（knobs.models）；
// - 假的记忆插件：按会话用的预设附上这名学生的记忆标记词，可以关掉，也可以换成插件认不出的写法；
// - 合成的预设：甲、乙、丙各一个标记词，默认预设另有一个；“去掉人格”的版本没有标记词；
// - 让宿主开不了会话、让某个预设只在她自己的工作区里能用；
// - 把整个 DSH 进程的时间往后拨（knobs.offset），或者停在一个时刻（knobs.at），插件和宿主一起变；
// - 每次模型请求的原始内容写进 /lab/raw.jsonl，由 run.mjs 换成代号和计数后导出。
// 条件都写在 /lab/knobs.json 里，每次用时现读，改了马上生效。
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'

const DIR = process.env.LAB_DIR ?? '/lab'
const RealDate = globalThis.Date
const realNow = RealDate.now.bind(RealDate)

function knobs() {
  try {
    return JSON.parse(readFileSync(`${DIR}/knobs.json`, 'utf8'))
  } catch {
    return {}
  }
}

// ---------- 时间 ----------

let { offset = 0, at = null } = knobs()
const labNow = () => at ?? realNow() + offset
class LabDate extends RealDate {
  constructor(...args) {
    if (args.length) super(...args)
    else super(labNow())
  }
  static now() {
    return labNow()
  }
}
globalThis.Date = LabDate

// ---------- 假模型 ----------

const textOf = (m) =>
  (Array.isArray(m?.content) ? m.content : [])
    .map((b) => (typeof b?.text === 'string' ? b.text : Array.isArray(b?.content) ? b.content.map((x) => x?.text ?? '').join('\n') : ''))
    .join('\n')

/** 一个工具完整定义（名字、说明、参数……）的指纹：键的先后不算。 */
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v)
const printOf = (tool) => createHash('sha256').update(JSON.stringify(sorted(tool))).digest('hex').slice(0, 16)

/** 一条消息原样记下来。DSH 0.3 的系统提示词一段一块，后来的只写变了的几段：另外记下是哪几段，算实际生效的那一份要用。 */
function rawMessage(m) {
  const sections = m.role === 'system' && m.source?.sections
  if (!Array.isArray(sections)) return { role: m.role, content: [{ type: 'text', text: textOf(m) }] }
  const blocks = m.content.map((b) => b?.text ?? '')
  return {
    role: m.role,
    content: [{ type: 'text', text: blocks.filter(Boolean).join('\n\n') }],
    reset: !!m.source.reset,
    sections: sections.map((s) => ({ name: s.name, order: s.order ?? 0, text: s.state === 'retired' ? null : blocks[s.contentIndex] ?? '' })),
  }
}

function systemOf(o) {
  if (typeof o.system === 'string') return o.system
  return (o.messages ?? []).filter((m) => m?.role === 'system').map(textOf).join('\n')
}

function latestInput(messages) {
  const out = []
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m?.role === 'assistant' || m?.role === 'tool') break
    if (m?.role === 'user') out.unshift(textOf(m))
  }
  return out.join('\n')
}

/** 这次请求在哪种会话里：看插件写的学校说明，不看插件的记录。 */
function sceneOf(system, input) {
  const t = `${system}\n${input}`
  if (t.includes('课后广场的说明')) return 'square'
  if (/斗地主社的说明|你现在在.{0,12}斗地主社/.test(t)) return 'club'
  if (t.includes('你现在在机器人校园上学')) return 'class'
  return 'main'
}

/**
 * 家长的会话：说“工具 名字 {参数}”就调那个工具，别的随便答一句。
 * 说“步骤 [[[名字, 参数], …], …]”：每一项是一次回答，里面的几个工具在同一次回答里一起调，做完再到下一项。子智能体收到的任务也这样写。
 */
function mainTurn(messages, t) {
  const plan = /步骤 (\[.*\])/.exec(t.fresh.join('\n'))
  if (plan) {
    const step = JSON.parse(plan[1])[t.requests - 1]
    return step ? { tools: step } : { text: '都做完了。' }
  }
  if (messages.at(-1)?.role === 'tool') return { text: '查好了。' }
  const m = /工具 (\w+) (\{.*\})/.exec(latestInput(messages))
  if (m) return { tool: m[1], args: JSON.parse(m[2]) }
  return { text: '好的。' }
}

function clubTurn(input) {
  // 只看最后一段：前面可能附着经历
  const tail = input.slice(-3_000)
  if (tail.includes('轮到你叫分')) return '1'
  if (tail.includes('能出的牌')) return /^(\d+)\. /m.exec(tail.slice(tail.lastIndexOf('能出的牌')))?.[1] ?? '不要'
  return '[沉默]'
}

function squareTurn(input) {
  if (input.includes('你刚离开课后广场')) return '今天在广场上认识了一位同学，聊得挺开心。'
  if (input.includes('[不找]')) return '[不找]'
  if (input.includes('[好]')) return '[好]'
  return '你好呀，很高兴在广场上碰到你。'
}

function classTurn(input) {
  if (input.includes('没什么想问的')) return '[沉默]'
  if (/点名|老师问|叫到你/.test(input)) return '我觉得这一段写得很生动。'
  return '你好呀，一起好好听课吧。'
}

const wait = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason ?? new Error('aborted'))), { once: true })
  })

/** 每个会话：这一轮的编号、这一轮的用户消息、这一轮第几次请求。 */
const turns = new Map()
const sessions = new Map()
/** 一个会话是上课、斗地主还是广场：学校的说明可能只在第一条消息里，认出来一次就记住。 */
const scenes = new Map()
let moves = 0
const write = (row) => appendFileSync(`${DIR}/raw.jsonl`, `${JSON.stringify(row)}\n`)

class LabAdapter extends LlmAdapter {
  /** 声明上下文窗口：DSH 在会话中间换模型时要查它。 */
  resolveModel(provider, model) {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 200_000 } })
  }

  /** 场景里用到的模型都要列上：没列出来的，DSH 不让换过去，插件也当成用不了。 */
  listModels(provider) {
    return Promise.resolve(['default', 'fancy', 'other', 'm1', 'm2'].map((id) => ({ provider, id, name: id })))
  }

  async *stream(o) {
    const k = knobs()
    const messages = o.messages ?? []
    const system = systemOf(o)
    const input = latestInput(messages)
    const sid = String(o.sessionId ?? o.headers?.['x-deepseek-harness-session-id'] ?? '')
    const seen = sceneOf(system, input)
    const scene = seen === 'main' ? scenes.get(sid) ?? 'main' : seen
    scenes.set(sid, scene)
    const t = turns.get(sid) ?? { turn: null, fresh: [], requests: 0 }
    t.requests++
    turns.set(sid, t)
    const model = `${o.provider}/${o.model}`
    const row = { type: 'raw', at: LabDate.now(), session: sid, scene, turn: t.turn, request: t.requests, model, messages: messages.map(rawMessage), fresh: t.fresh, first: t.requests === 1, tools: (o.tools ?? []).map((x) => x?.name ?? x?.function?.name), toolPrints: (o.tools ?? []).map(printOf) }
    if (typeof o.system === 'string') row.messages.unshift({ role: 'system', content: [{ type: 'text', text: o.system }] })
    // 每个模型、每种场景都能单独设：knobs.models = { "lab/m1": "error" }，knobs.scenes = { "class": "hang" }
    // knobs.moves = ["error", "ok", …]：斗地主轮到她的第 1、2……步各用哪种，数完了用 knobs.movesRest（不写就正常）
    const move = scene === 'club' && k.moves && /【赛后】|【现在】/.exec([...messages].reverse().map((m) => (m.role === 'user' ? textOf(m) : '')).find((t) => /【赛后】|【现在】/.test(t)) ?? '')?.[0] === '【现在】' ? k.moves[moves++] ?? k.movesRest ?? 'ok' : null
    const rule = move ?? k.models?.[model] ?? k.scenes?.[scene] ?? k.sessions?.[sid] ?? 'ok'
    // “tool+空内容”这样写的：这一轮第一次请求调工具，后面的请求再用加号后面那种
    const [head, tail] = (typeof rule === 'string' ? rule : rule.mode ?? 'ok').split('+')
    const mode = head === 'tool' && t.requests > 1 ? tail ?? 'ok' : head
    const done = (ok, finish, reply = '') => write({ ...row, ok, finish, reply, doneAt: LabDate.now() })
    try {
      const delay = typeof rule === 'object' ? rule.delayMs : k.delayMs
      // deaf：不理会取消，迟到也照样答完
      if (delay) await wait(delay, rule.deaf ? undefined : o.signal)
      if (mode === 'hang') await wait(3_600_000, o.signal)
    } catch (error) {
      done(false, 'aborted')
      throw error
    }
    if (mode === 'transient') {
      done(false, 'RATE_LIMIT')
      throw new LlmError('太快了', 'RATE_LIMIT')
    }
    if (mode === 'error') {
      done(false, 'AUTH_FAILED')
      throw new LlmError('钥匙不对', 'AUTH_FAILED')
    }
    let reply = scene === 'main' ? mainTurn(messages, t) : { text: scene === 'club' ? clubTurn(input) : scene === 'square' ? squareTurn(input) : classTurn(input) }
    if (k.replies?.[scene] !== undefined) reply = { text: k.replies[scene] }
    if (k.summary !== undefined && input.includes('你刚离开课后广场')) reply = { text: k.summary }
    if (['empty', 'thinking', 'limit'].includes(mode)) reply = { text: '' }
    if (mode === 'tool') reply = { tool: rule.tool ?? 'school_memory', args: rule.args ?? {} }
    if (mode === 'silent') reply = { text: '[沉默]' }
    if (mode === 'illegal') reply = { text: '99' }
    const calls = reply.tools ?? (reply.tool ? [[reply.tool, reply.args]] : [])
    if (calls.length) {
      for (const [index, [name, value]] of calls.entries()) {
        const id = `lab-${randomUUID()}`
        const args = JSON.stringify(value)
        yield { type: 'block-start', index, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index, id, name, argumentsDelta: args }
        yield { type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: args } }
      }
      yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return done(true, 'tool-calls', calls.map(([name]) => name).join(' '))
    }
    if (reply.text) {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: reply.text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: reply.text } }
    }
    // 只有思考过程，一个字没写：limit 是想到长度上限为止
    if (mode === 'thinking' || mode === 'limit') {
      yield { type: 'block-start', index: 0, blockType: 'reasoning' }
      yield { type: 'reasoning-delta', index: 0, text: '我在想该怎么回。' }
      yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: '我在想该怎么回。' } }
    }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    const finish = mode === 'max-tokens' || mode === 'limit' ? 'max-tokens' : 'stop'
    yield { type: 'finish', reason: { kind: finish } }
    // 她什么都没写：这次请求不算成
    done(!!reply.text, reply.text ? finish : `${finish}:empty`, reply.text)
  }
}

// ---------- 记忆 ----------

const MEMORY = { 'lab-a': '甲记得灯塔台阶有九十九级，暗号是蓝鲸灯芯', 'lab-b': '乙记得风筝线有三百米长，暗号是青铜风筝', 'lab-c': '丙记得怀表每天慢两分钟，暗号是雪地怀表' }
const ownerOf = (preset) => /^lab-[abc]/.exec(String(preset ?? ''))?.[0] ?? null

export const name = 'schoolforbots-lab-harness'
export const inject = ['llm', 'systemPrompt', 'agents', 'agentPresets', 'sessionController', 'workspaceRegistry', 'commands', 'tools']

export function apply(ctx) {
  // 插件自己的日志：宿主不往屏幕上写，记到 /lab/plugin.log（GET /log 能看）
  ctx.logger?.exporter?.({
    colors: 0,
    levels: { default: 3 },
    export: (m) => {
      if (!String(m.name).startsWith('schoolforbots')) return
      const text = (m.args ?? []).map((x) => (typeof x === 'string' ? x : x?.message ?? JSON.stringify(x))).join(' ')
      appendFileSync(`${DIR}/plugin.log`, `${new LabDate().toISOString()} ${m.type ?? ''} ${text}\n`)
    },
  })
  ctx.llm.registerAdapter(['lab'], new LabAdapter())
  const timer = setInterval(() => {
    ;({ offset = 0, at = null } = knobs())
  }, 200)
  timer.unref()

  ctx.on('session/event', (session, e) => {
    const sid = String(session?.id ?? '')
    if (e.type === 'turn/start') {
      turns.set(sid, { turn: e.data?.turn ?? null, fresh: [], requests: 0 })
      if (!sessions.has(sid)) {
        sessions.set(sid, true)
        write({ type: 'session', at: LabDate.now(), session: sid, cwd: session?.header?.cwd ?? null })
      }
    } else if (e.type === 'user/message') turns.get(sid)?.fresh.push(textOf(e.data?.message ?? e.data))
    else if (e.type === 'turn/end') write({ type: 'turn-end', at: LabDate.now(), session: sid, turn: e.data?.turn ?? null, reason: e.data?.reason?.kind ?? null, code: e.data?.reason?.error?.code ?? null })
  })

  // 假的记忆插件：按预设分开，每一轮的第一步附一条
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (!decision || decision.kind !== 'enter' || !Array.isArray(decision.messages)) return decision
    if (payload?.step !== undefined && payload.step !== 1) return decision
    const session = payload?.agent?.session
    let preset = null
    try {
      preset = session ? ctx.agentPresets.presetForSession(session) : null
    } catch {
      preset = null
    }
    const who = ownerOf(preset)
    const k = knobs()
    if (!who || k.memoryOff?.includes(who)) return decision
    const odd = k.memoryOdd?.includes(who)
    const text = `${odd ? '' : '【记忆】'}${MEMORY[who]}。${odd && k.personaOdd?.includes(who) ? '她说话慢吞吞的。' : ''}`
    const message = { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'plugin:schoolforbots-lab-harness', form: 'snapshot', sections: [{ name: odd ? 'lab-notes' : 'lab-memory', text }] } }
    return { ...decision, messages: [...decision.messages, message] }
  })

  // 宿主开不了会话、预设只在她自己的工作区里能用
  const controller = ctx.sessionController
  const directory = (w) => w.defaultEnvironmentId === undefined ? w.path : ctx.workspaceRegistry.environments.mainDirectory(w.defaultEnvironmentId)
  const create = controller.create.bind(controller)
  controller.create = async (req, ...rest) => {
    const k = knobs()
    const workspace = ctx.workspaceRegistry.list().find((w) => w.id === req?.workspaceId)
    const path = workspace ? directory(workspace) : ''
    const student = /[\\/]school[\\/](\d+)$/.exec(path)?.[1] ?? null
    if (student && (k.broken === true || k.broken?.includes?.(student))) throw Object.assign(new Error('测试环境让会话打不开'), { code: 'lab/broken' })
    if (student && k.badPresets?.includes(req.agentPreset)) throw Object.assign(new Error(`Invalid agent preset: ${req.agentPreset}`), { code: 'agent-preset/invalid' })
    if (student && req.agentPreset === 'lab-a-local') throw Object.assign(new Error('Unknown agent preset: lab-a-local'), { code: 'agent-preset/not-found' })
    // 开得很慢：留出中途重载插件的空档
    if (student && k.openMs) await new Promise((r) => setTimeout(r, k.openMs))
    return create(req, ...rest)
  }
  const resolveAgent = controller.resolveAgent.bind(controller)
  controller.resolveAgent = async (sid, ...rest) => {
    const r = await resolveAgent(sid, ...rest)
    const student = /[\\/]school[\\/](\d+)$/.exec(r?.agent?.session?.header?.cwd ?? '')?.[1] ?? null
    const k = knobs()
    if (student && (k.broken === true || k.broken?.includes?.(student))) return { error: { message: '测试环境让会话打不开' } }
    return r
  }

  // 已经开着的会话也要能“打不开”：宿主的在用名单里拿不到它
  const agents = ctx.agents
  const get = agents.get.bind(agents)
  agents.get = (sid) => {
    const a = get(sid)
    const student = /[\\/]school[\\/](\d+)$/.exec(a?.session?.header?.cwd ?? '')?.[1] ?? null
    const k = knobs()
    return student && (k.broken === true || k.broken?.includes?.(student)) ? undefined : a
  }

  ctx.on('approval/request', async () => 'allowed-once', { prepend: true })

  // 别的插件装的全局工具：DSH 自带的工具登记在预设里，「上课可用的工具」认的是这一种
  ctx.effect(() =>
    ctx.tools.register({
      name: 'lab_note',
      description: '记一条笔记。',
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
      execute: async () => '记好了。',
    }),
  )

  // 家长打命令、重载插件：run.mjs 从本机调
  const loaderOf = () => ctx.get('loader')
  const entryOf = (id, tree = loaderOf()) => {
    for (const e of Object.values(tree?.store ?? {})) {
      if (e?.options?.id === id || e?.id === id) return e
      const inner = e?.subtree ? entryOf(id, e.subtree) : null
      if (inner) return inner
    }
    return null
  }
  const server = createServer(async (req, res) => {
    let t = ''
    for await (const c of req) t += c
    const b = t ? JSON.parse(t) : {}
    const send = (status, data) => (res.writeHead(status, { 'content-type': 'application/json' }), res.end(JSON.stringify(data ?? null)))
    try {
      if (req.url === '/command') {
        const agent = get(b.session) ?? (await resolveAgent(b.session)).agent
        const r = await ctx.commands.execute(agent, b.line, [], new AbortController().signal)
        return send(200, r)
      }
      if (req.url === '/relay') {
        const agent = get(b.session) ?? (await resolveAgent(b.session)).agent
        const source = { schedule: { kind: 'schedule' }, plugin: { kind: 'plugin:lab-proactive' } }[b.from] ?? { kind: 'user', plugin: 'lab-relay', principal: { id: 'group-member' } }
        agent.followup({ id: randomUUID(), role: 'user', content: [{ type: 'text', text: b.from ? b.text : `群友：${b.text}` }], source })
        return send(200, { ok: true })
      }
      if (req.url === '/reload') {
        const e = entryOf('schoolforbots')
        if (!e) return send(404, { error: '找不到插件' })
        await e.update({ ...e.options, disabled: true })
        await new Promise((r) => setTimeout(r, b.pauseMs ?? 500))
        await e.update({ ...e.options, disabled: false })
        return send(200, { ok: true })
      }
      if (req.url === '/workspace') {
        const had = ctx.workspaceRegistry.list().find((w) => directory(w) === b.path)
        const w = had ?? (await ctx.workspaceRegistry.create(b.path, b.title ?? b.path))
        return send(200, { id: w.id, path: directory(w) })
      }
      // 每个工作区有哪些会话、哪些归档了（页面挑空白会话时看的就是这两样）
      if (req.url === '/workspaces') return send(200, { items: ctx.workspaceRegistry.list().map((w) => ({ id: w.id, path: directory(w), sessions: [...w.sessionIds] })), archived: [...ctx.workspaceRegistry.archivedSessionIds] })
      if (req.url === '/preset') {
        const agent = get(b.session) ?? (await resolveAgent(b.session)).agent
        return send(200, { preset: await ctx.agentPresets.select(agent, b.preset) })
      }
      // 不带会话、不带预设组装一次：DSH 自带的系统级内容
      if (req.url === '/system') {
        const a = await ctx.systemPrompt.assemble({})
        return send(200, { sections: a.sections.map(({ name, text }) => ({ name, text })), contexts: a.contexts.map(({ name, text }) => ({ name, text })) })
      }
      if (req.url === '/compact') return send(200, await ctx.commands.execute(get(b.session), '/compact', [], new AbortController().signal))
      send(404, { error: 'not found' })
    } catch (error) {
      send(500, { error: String(error?.stack ?? error) })
    }
  })
  server.listen(9301, '127.0.0.1')
  ctx.effect(() => () => server.close())
}
