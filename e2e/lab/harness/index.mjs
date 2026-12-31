// 隔离测试环境的 DSH 辅助插件，只装在测试容器里：
// - 假模型 lab/<名字>：不联网，按场景给确定的回答；每个模型可以单独设成限流、报错、超时不答、空回答（knobs.models）；
// - 假的记忆插件：按会话用的预设附上这名学生的记忆标记词，可以关掉，也可以换成插件认不出的写法；
// - 合成的预设：甲、乙、丙各一个标记词，默认预设另有一个；“去掉人格”的版本没有标记词；
// - 让宿主开不了会话、让某个预设只在她自己的工作区里能用；
// - 把整个 DSH 进程的时间往后拨（knobs.offset），插件和宿主一起变；
// - 每次模型请求的原始内容写进 /lab/raw.jsonl，由 run.mjs 换成代号和计数后导出。
// 条件都写在 /lab/knobs.json 里，每次用时现读，改了马上生效。
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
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

let offset = knobs().offset ?? 0
class LabDate extends RealDate {
  constructor(...args) {
    if (args.length) super(...args)
    else super(realNow() + offset)
  }
  static now() {
    return realNow() + offset
  }
}
globalThis.Date = LabDate

// knobs.random：学校插件掷骰子、挑随机等待时间用的数固定成这个（0 是每次都掷中、一点不多等），不写就是真的随机。
// 只管学校插件自己要的数：DSH 启动时也用随机数，一直给同一个，0.2 就起不来
const realRandom = Math.random.bind(Math)
const fromPlugin = () => new Error().stack.split('\n')[3]?.includes('schoolforbots-plugin-dsh') ?? false
Math.random = () => (fromPlugin() ? knobs().random : undefined) ?? realRandom()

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

/** 家长的会话：说“工具 名字 {参数}”就调那个工具，别的随便答一句。 */
function mainTurn(messages) {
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

// ---------- 按步骤排好的回答 ----------
// knobs.script = { "answer": ["第一次点名的回答", "再问时的回答"], "11:speak": [{ mode: "hang" }] }
// 键是步骤名，前面可以加学号（只管这名学生，先看它）；每一轮取下一条，取完了照平时的答。不写成列表的，每一轮都用它。
// 一条可以是一句话、null（照平时的答）、{ text, delayMs }、{ tool, args, then }（先调工具，再用 then 答）、{ mode: "hang" | "error" | … }；
// 都可以加 settleMs：这一轮结束以后宿主还要忙这么久才空下来。
// 听课（listen）、离开广场的小结（leave）、要不要接受邀请（accept）各是各的步骤，不会用掉给说话排好的回答。

const STEPS = [
  ['listen', /【现在】(你在听课|这节课下课了)/],
  ['question', /【现在】这一段讲完了/],
  ['answer', /【现在】老师点名让你回答/],
  ['chat-open', /【现在】你可以找同学/],
  ['chat-last', /这是这段对话的最后一句/],
  ['chat-reply', /回他一句。/],
  ['leave', /你刚离开课后广场/],
  ['invite', /\[不找\]/],
  ['admit', /\[不同意\]/],
  ['accept', /\[不去\]/],
  ['farewell', /道个别，说完就离开/],
  ['speak', /只输出你要说的话/],
  ['after', /【赛后】/],
  ['bid', /轮到你叫分/],
  ['play', /能出的牌/],
]
/** 每个会话最近一步是哪一种。 */
const lastStep = new Map()
/**
 * 这一轮要她做哪一步：只看插件写的话。插件每一步都带着“【机器人校园”开头的一行；没有的是家长或别的插件说的话，不算一步。
 * 有这一行、又看不出是哪一步的，是接着上一步再问（again）。
 */
function stepOf(sid, scene, input) {
  if (scene === 'main' || !input.includes('【机器人校园')) return { step: null, again: false }
  const heads = ['【机器人校园 · 课堂】', '【机器人校园 · 课后广场】'].map((h) => input.lastIndexOf(h))
  const text = input.slice(Math.max(0, ...heads))
  const step = STEPS.find(([, re]) => re.test(text))?.[0]
  if (step) lastStep.set(sid, step)
  return { step: step ?? lastStep.get(sid) ?? null, again: !step }
}

/** 排好的回答用到第几条：宿主重启以后接着数，换了一份 script 从头数。 */
function nextScripted(k, student, step) {
  const key = [`${student}:${step}`, step].find((x) => k.script?.[x] !== undefined)
  if (!key) return undefined
  const list = k.script[key]
  if (!Array.isArray(list)) return list
  let at = { id: null, used: {} }
  try {
    at = JSON.parse(readFileSync(`${DIR}/script.json`, 'utf8'))
  } catch {
    // 还没用过
  }
  if (at.id !== k.scriptId) at = { id: k.scriptId, used: {} }
  const i = at.used[key] ?? 0
  at.used[key] = i + 1
  writeFileSync(`${DIR}/script.json`, JSON.stringify(at))
  return list[i]
}

const HOMES = { '/work/a': 11, '/work/b': 12, '/work/c': 13 }
const studentIn = (cwd) => Number(/[\\/]school[\\/](\d+)$/.exec(cwd ?? '')?.[1]) || HOMES[cwd] || null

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
/** 这一轮结束以后，宿主再忙这么久才算空下来。 */
const settle = new Map()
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
    // 一轮里第一次请求时定下这一步是什么、用哪一条排好的回答，后面的请求（工具用完以后）还是它
    if (t.requests === 1 || !t.asked) {
      t.asked = stepOf(sid, scene, input)
      t.planned = t.asked.step ? nextScripted(k, studentIn(sessions.get(sid)), t.asked.step) : undefined
      if (typeof t.planned === 'string') t.planned = { text: t.planned }
    }
    const plan = t.planned ?? null
    const model = `${o.provider}/${o.model}`
    const row = { type: 'raw', at: LabDate.now(), session: sid, scene, turn: t.turn, request: t.requests, step: t.asked.step, again: t.asked.again, model, messages: messages.map(rawMessage), fresh: t.fresh, first: t.requests === 1, tools: (o.tools ?? []).map((x) => x?.name ?? x?.function?.name), toolPrints: (o.tools ?? []).map(printOf) }
    if (typeof o.system === 'string') row.messages.unshift({ role: 'system', content: [{ type: 'text', text: o.system }] })
    // 每个模型、每种场景都能单独设：knobs.models = { "lab/m1": "error" }，knobs.scenes = { "class": "hang" }
    // knobs.moves = ["error", "ok", …]：斗地主轮到她的第 1、2……步各用哪种，数完了用 knobs.movesRest（不写就正常）
    const move = scene === 'club' && k.moves && /【赛后】|【现在】/.exec([...messages].reverse().map((m) => (m.role === 'user' ? textOf(m) : '')).find((t) => /【赛后】|【现在】/.test(t)) ?? '')?.[0] === '【现在】' ? k.moves[moves++] ?? k.movesRest ?? 'ok' : null
    const rule = plan ? (plan.mode || plan.delayMs ? { mode: 'ok', ...plan } : 'ok') : move ?? k.models?.[model] ?? k.scenes?.[scene] ?? k.sessions?.[sid] ?? 'ok'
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
    let reply = scene === 'main' ? mainTurn(messages) : { text: scene === 'club' ? clubTurn(input) : scene === 'square' ? squareTurn(input) : classTurn(input) }
    if (k.replies?.[scene] !== undefined) reply = { text: k.replies[scene] }
    if (k.summary !== undefined && input.includes('你刚离开课后广场')) reply = { text: k.summary }
    if (['empty', 'thinking', 'limit'].includes(mode)) reply = { text: '' }
    if (plan?.text !== undefined) reply = { text: plan.text }
    if (plan?.tool && !plan.mode) reply = t.requests === 1 ? { tool: plan.tool, args: plan.args ?? {} } : { text: plan.then ?? reply.text }
    if (plan?.settleMs) settle.set(sid, plan.settleMs)
    if (mode === 'tool') reply = { tool: rule.tool ?? 'school_memory', args: rule.args ?? {} }
    if (mode === 'silent') reply = { text: '[沉默]' }
    if (mode === 'illegal') reply = { text: '99' }
    if (reply.tool) {
      const id = `lab-${randomUUID()}`
      const args = JSON.stringify(reply.args)
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name: reply.tool, argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: reply.tool, arguments: args } }
      yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return done(true, 'tool-calls', reply.tool)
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
    offset = knobs().offset ?? 0
  }, 200)
  timer.unref()

  ctx.on('session/event', (session, e) => {
    const sid = String(session?.id ?? '')
    if (e.type === 'turn/start') {
      turns.set(sid, { turn: e.data?.turn ?? null, fresh: [], requests: 0 })
      if (!sessions.has(sid)) {
        sessions.set(sid, session?.header?.cwd ?? '')
        write({ type: 'session', at: LabDate.now(), session: sid, cwd: session?.header?.cwd ?? null })
      }
    } else if (e.type === 'user/message') turns.get(sid)?.fresh.push(textOf(e.data?.message ?? e.data))
    else if (e.type === 'turn/end') write({ type: 'turn-end', at: LabDate.now(), session: sid, turn: e.data?.turn ?? null, reason: e.data?.reason?.kind ?? null, code: e.data?.reason?.error?.code ?? null })
  })

  // settleMs：一轮刚结束，宿主就接着做会话的维护（和自动压缩上下文走同一条路），做完以前会话一直没空下来
  ctx.on('agent/status', ({ agent, status }) => {
    const sid = String(agent?.session?.id ?? '')
    const ms = settle.get(sid)
    if (!ms || status !== 'idle') return
    settle.delete(sid)
    const from = LabDate.now()
    void agent.runMaintenance((signal) => wait(ms, signal)).then(
      () => write({ type: 'settled', at: LabDate.now(), session: sid, ms: LabDate.now() - from }),
      (error) => write({ type: 'settled', at: LabDate.now(), session: sid, error: String(error?.message ?? error) }),
    )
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
        agent.followup({ id: randomUUID(), role: 'user', content: [{ type: 'text', text: `群友：${b.text}` }], source: { kind: 'user', plugin: 'lab-relay', principal: { id: 'group-member' } } })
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
