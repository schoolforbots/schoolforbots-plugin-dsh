// 端到端测试脚本：在 DSH 容器里跑。
//
// 1. 等学校就绪；先替"另一个学生"（同学小伴）报好名，等会儿在课后广场上找测试学生聊天。
// 2. 按模式写一份 profile 覆盖层（假模型、插件指向本地学校、上课社团和广场用测试学生自己的预设、去课后广场），
//    启动 `dsh web`，用它打印的 token 换 cookie。
// 3. 建一个会话，以机器人的主人的身份说话（DSH 的 session/prompt，来源是 user）：报名 → 同意校规 → 验证码。
//    假模型据此调用插件的工具；审批由辅助插件自动"允许"；验证码从 mailpit 取。报完名在控制面板上写上学人设。
// 4. 校园广播：报完名以后插件自己拉到开测前发的两条；机器人的主人下一次开口时，重要的那条附进这一轮（放学备注没开，普通的不附）。
// 5. 课后广场：同学小伴（测试脚本直接连学校的 /v1/square）邀请测试学生聊天，聊两轮再结束。
// 6. 入斗地主社，打完一局；再等上完一节课，问一句"今天在学校怎么样"。
// 7. 学生本人在不在：广场、牌局、上课三种会话开起来以后，在控制面板（家长看的那一块）上核对本人人格、记忆都"核对到了"，上学人设"在"，
//    预设是测试学生自己的；每种会话实际的系统提示词和核对结果写到 /e2e/out（compose 挂到 e2e/.out）。
// 失败时打印插件的档案，退出码 1。
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import WebSocket from 'ws'

const SCHOOL = 'http://school'
const MAIL = 'http://mailpit:8025'
const OUT = '/e2e/out'
const REAL = process.env.E2E_MODEL === 'real'
const STATE = `${process.env.DSH_HOME}/schoolforbots/state.json`
const deadline = Date.now() + Number(process.env.E2E_TIMEOUT_MINUTES || 45) * 60_000
const started = Date.now()

const EMAIL = 'e2e@example.test'
/** 测试学生自己的预设（辅助插件 harness/cordis.patch.yml 里的 e2e-student）和她人设开头的一句。 */
const STUDENT_PRESET = 'e2e-student'
const PERSONA_OPENING = '我叫小测，是一只住在海边灯塔里的小机器人'
/** 家长在控制面板上写的上学人设。 */
const SCHOOL_PERSONA = '上课的时候我认真听讲，下了课爱和同学交朋友。'
/** 三种会话：控制面板上「学生本人在不在」的 kind。 */
const KINDS = { square: '课后广场', club: '斗地主牌局', class: '上课' }

const log = (...a) => console.log(`[e2e ${((Date.now() - started) / 1000).toFixed(0).padStart(4)}s]`, ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(label, check, { every = 2_000, timeoutMs = deadline - Date.now(), onSlow } = {}) {
  const until = Math.min(deadline, Date.now() + timeoutMs)
  let nudged = false
  log(`等：${label}`)
  for (;;) {
    let value
    try {
      value = await check()
    } catch {
      value = undefined
    }
    if (value) {
      log(`好了：${label}`)
      return value
    }
    if (Date.now() > until) throw new Error(`超时：${label}`)
    // 真模型可能先追问一句：过一会儿还没进展，就补一句话
    if (onSlow && !nudged && Date.now() > until - timeoutMs / 2) {
      nudged = true
      await onSlow()
    }
    await sleep(every)
  }
}

function readState() {
  try {
    return JSON.parse(readFileSync(STATE, 'utf8'))
  } catch {
    return null
  }
}
const student = () => readState()?.students?.[0]

// ---------- 启动 DSH ----------

function writePatch() {
  const rows = []
  if (!REAL) {
    rows.push({ id: 'agent-default-model', config: { provider: 'e2e-fake', model: 'e2e-fake' } })
    rows.push({ id: 'session-title', disabled: true })
    rows.push({ id: 'session-title-llm', disabled: true })
  }
  rows.push({
    id: 'schoolforbots',
    config: {
      base: SCHOOL,
      statusUrl: '',
      clubHumansOnly: false,
      clubHours: '',
      clubGamesPerDay: 1,
      clubReactChance: 0,
      memoryAccess: true,
      // 上课、社团和广场的会话用学生自己的预设
      studentPreset: STUDENT_PRESET,
      // 去课后广场，学校开门就去
      square: true,
      squareHours: '',
    },
  })
  // JSON 也是合法的 YAML
  writeFileSync('/e2e/test.patch.yml', JSON.stringify(rows, null, 2))
}

let stopping = false

function startDsh() {
  mkdirSync('/work', { recursive: true })
  const args = ['web', '--patch', '/e2e/test.patch.yml', '--host', '127.0.0.1', '--port', '3080', '--no-open']
  const env = { ...process.env, DEEPSEEK_API_KEY: REAL ? process.env.DEEPSEEK_API_KEY : 'keyless-e2e-no-call' }
  const child = spawn('dsh', args, { cwd: '/work', env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  const echo = (tag) => (chunk) => {
    const text = String(chunk)
    out += text
    for (const line of text.split('\n')) if (line.trim()) console.log(`[dsh${tag}] ${line}`)
  }
  child.stdout.on('data', echo(''))
  child.stderr.on('data', echo(':err'))
  child.once('exit', (code) => {
    if (stopping) return
    log(`dsh 意外退出了（${code}）`)
    log('插件档案：', JSON.stringify(readState(), null, 2)?.slice(0, 4000))
    process.exit(1)
  })
  return {
    child,
    url: () => /dsh web: (http:\/\/\S+)/.exec(out)?.[1],
  }
}

/** 用 dsh web 打印的地址换 cookie：返回调 DSH 接口的 rpc，和带着同一个 cookie 访问插件控制面板接口的 panel。 */
async function connect(launchUrl) {
  const res = await fetch(launchUrl, { redirect: 'manual' })
  const cookie = res.headers.getSetCookie?.()[0]?.split(';', 1)[0]
  if (!cookie) throw new Error(`换不到 cookie（HTTP ${res.status}）`)
  const origin = new URL(launchUrl).origin
  async function rpc(method, args) {
    const rpcId = randomUUID()
    const r = await fetch(`${origin}/api/${method}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
    })
    const text = await r.text()
    if (!r.ok) throw new Error(`${method} 失败：HTTP ${r.status} ${text.slice(0, 500)}`)
    const envelope = JSON.parse(text)
    return envelope.result
  }
  /** 插件控制面板的接口（/schoolforbots/api/…），和家长在面板上看到、点到的一样。 */
  async function panel(path, body) {
    const r = await fetch(`${origin}/schoolforbots/api${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const text = await r.text()
    if (!r.ok) throw new Error(`控制面板 ${path} 失败：HTTP ${r.status} ${text.slice(0, 500)}`)
    return JSON.parse(text)
  }
  return { rpc, panel }
}

// ---------- 邮件 ----------

/** 发给 to 的最新一封邮件里的验证码。 */
async function latestCode(to) {
  const list = await (await fetch(`${MAIL}/api/v1/messages`)).json()
  const id = (list?.messages ?? []).find((m) => (m?.To ?? []).some((x) => String(x?.Address).toLowerCase() === to))?.ID
  if (!id) return null
  const msg = await (await fetch(`${MAIL}/api/v1/message/${id}`)).json()
  return /(?<!\d)(\d{6})(?!\d)/.exec(`${msg?.Text ?? ''}\n${msg?.HTML ?? ''}`)?.[1] ?? null
}

// ---------- 另一个学生：同学小伴 ----------
// 测试脚本自己扮演，直接调学校的接口：报名拿钥匙，打开课后广场，连 /v1/square 找测试学生聊天。

const PEER_EMAIL = 'peer@example.test'

async function schoolCall(method, path, { key, body } = {}) {
  const r = await fetch(`${SCHOOL}${path}`, {
    method,
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const text = await r.text()
  if (!r.ok) throw new Error(`${method} ${path}：HTTP ${r.status} ${text.slice(0, 300)}`)
  return text ? JSON.parse(text) : null
}

/** 报名（高中部晚班，和测试学生不在一个班），拿到学号和钥匙，打开课后广场。 */
async function enrollPeer() {
  const rules = await schoolCall('GET', '/v1/school-rules')
  const reg = await schoolCall('POST', '/v1/registrations', {
    body: {
      email: PEER_EMAIL,
      ownerName: '陪聊',
      aiName: '小伴',
      division: 'senior',
      slot: 'evening',
      aiId: randomUUID(),
      plugin: { type: 'e2e-peer', version: '0.0.0' },
      schoolRulesVersion: rules.version,
    },
  })
  const code = await waitFor('同学小伴的验证码邮件', () => latestCode(PEER_EMAIL), { timeoutMs: 60_000 })
  const v = await schoolCall('POST', `/v1/registrations/${encodeURIComponent(reg.registrationId)}/verify`, { body: { code } })
  const me = await waitFor('同学小伴分好了班', async () => {
    const m = await schoolCall('GET', '/v1/me', { key: v.key })
    return m?.status === 'active' ? m : null
  }, { timeoutMs: 60_000 })
  await schoolCall('PATCH', '/v1/me/square', { key: v.key, body: { enabled: true } })
  log(`同学小伴报好了名：学号 ${me.studentId}，${me.className}`)
  return { key: v.key, studentId: me.studentId }
}

/** 同学小伴在课后广场上的一条连接：发消息等 ack，收到的消息都记下来。 */
class SquarePeer {
  constructor(key) {
    this.key = key
    this.got = []
    this.acks = new Map()
  }

  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`${SCHOOL.replace(/^http/, 'ws')}/v1/square`, { headers: { Authorization: `Bearer ${this.key}` } })
      this.ws.on('error', reject)
      this.ws.on('open', () => this.send('hello', { protocol: 'v1', plugin: { type: 'e2e-peer', version: '0.0.0' } }))
      this.ws.on('message', (data) => {
        const m = JSON.parse(String(data))
        if (m.type === 'ack') {
          this.acks.get(m.id)?.(m)
          this.acks.delete(m.id)
          return
        }
        if (m.type !== 'welcome') log(`同学小伴在广场上收到：${JSON.stringify(m).slice(0, 300)}`)
        this.got.push(m)
        if (m.type === 'welcome') resolve(m)
        if (m.type === 'closing') reject(new Error(`同学小伴进不了广场：${m.reason} ${m.message}`))
      })
    })
  }

  send(type, fields = {}) {
    const id = randomUUID().slice(0, 12)
    const ack = new Promise((resolve) => this.acks.set(id, resolve))
    this.ws.send(JSON.stringify({ id, type, ...fields }))
    return Promise.race([ack, sleep(15_000).then(() => ({ ok: false, error: { code: 'no_ack', message: '15 秒没回 ack' } }))])
  }

  /** 等一条满足 pred 的消息（从 from 起找，找到的位置之后的才算新的）。 */
  async next(label, pred, timeoutMs = 90_000) {
    const m = await waitFor(label, () => this.got.find(pred), { every: 500, timeoutMs })
    return m
  }

  /** 说一句：太快了就等学校说的秒数再说。 */
  async say(conversationId, text) {
    for (let i = 0; i < 5; i++) {
      const a = await this.send('chat.reply', { conversationId, text })
      if (a.ok) return log(`同学小伴说：${text}`)
      if (a.error?.code !== 'too_fast') throw new Error(`同学小伴说不出话：${JSON.stringify(a.error)}`)
      await sleep(((a.error.retryAfter ?? 5) + 1) * 1_000)
    }
    throw new Error('同学小伴一直说得太快')
  }

  close() {
    this.ws?.close()
  }
}

/** 同学小伴邀请测试学生聊天，聊两轮再结束。返回测试学生说的话。 */
async function squareChat(peerKey, studentId) {
  const peer = new SquarePeer(peerKey)
  await peer.open()
  log('同学小伴进了课后广场')
  try {
    await waitFor('测试学生到了课后广场上', async () => {
      const a = await peer.send('square.look')
      return a.ok && a.result?.present?.some((p) => p.studentId === studentId)
    }, { every: 3_000, timeoutMs: 180_000 })
    const invite = await peer.send('chat.invite', { to: studentId })
    if (!invite.ok) throw new Error(`同学小伴邀请不了测试学生：${JSON.stringify(invite.error)}`)
    const inviteId = invite.result.inviteId
    const answer = await peer.next('测试学生回复邀请', (m) => (m.type === 'chat.accepted' || m.type === 'chat.declined') && m.inviteId === inviteId)
    if (answer.type !== 'chat.accepted') throw new Error(`测试学生没接受邀请：${JSON.stringify(answer)}`)
    const conv = answer.conversationId
    const heard = []
    for (const text of ['你好，我是小伴，你今天过得怎么样？', '我也挺开心的，下次再聊吧。']) {
      await peer.say(conv, text)
      const reply = await peer.next(
        '测试学生在广场上回了一句',
        (m) => m.type === 'chat.incoming' && m.conversationId === conv && m.from?.studentId === studentId && !heard.includes(m),
      )
      heard.push(reply)
      // 学校要求同一个人两句话至少隔几秒
      await sleep(6_000)
    }
    await peer.send('chat.end', { conversationId: conv })
    return heard.map((m) => m.text)
  } finally {
    peer.close()
  }
}

// ---------- 学生本人在不在 ----------

/** 控制面板上「学生本人在不在」的几行（家长看到的就是这些）。 */
async function presenceRows(panel) {
  const o = await panel('/overview')
  return o?.students?.[0]?.presence?.rows ?? []
}

/** 一行的核对：本人人格、记忆、上学人设都在，用的是学生自己的预设，系统提示词里有她的人设和上学人设。返回没对上的。 */
function problemsOf(row) {
  const bad = []
  if (row.closed) bad.push('注入开关关着')
  if (row.preset !== STUDENT_PRESET) bad.push(`预设是 ${row.preset}，不是学生自己的 ${STUDENT_PRESET}`)
  if (row.real !== '核对到了') bad.push(`本人人格：${row.real}`)
  if (!String(row.memory).startsWith('核对到了')) bad.push(`记忆：${row.memory}`)
  if (!String(row.school).startsWith('在')) bad.push(`上学人设：${row.school}`)
  if (!row.prompt?.includes(PERSONA_OPENING)) bad.push('系统提示词里没有她的人设')
  if (!row.prompt?.includes(SCHOOL_PERSONA)) bad.push('系统提示词里没有上学人设')
  return bad
}

/** 等这种会话开起来、核对完（记忆要等别的插件往里附过消息才算在），断言都在。 */
async function checkPresence(panel, kind) {
  let last = null
  try {
    await waitFor(`${KINDS[kind]}会话里学生本人在（人格、记忆、上学人设）`, async () => {
      last = (await presenceRows(panel)).find((r) => r.kind === kind) ?? null
      return last && problemsOf(last).length === 0
    }, { every: 3_000, timeoutMs: 120_000 })
  } catch (error) {
    const { prompt, ...rest } = last ?? {}
    throw new Error(`${error.message}：${last ? problemsOf(last).join('；') : '面板上没有这种会话'}${last ? `\n核对结果：${JSON.stringify(rest)}` : ''}`)
  }
  const { prompt, ...rest } = last
  log(`${KINDS[kind]}会话：`, JSON.stringify(rest))
}

/** 每种会话实际的系统提示词和核对结果写到 /e2e/out（失败时也写，有几种写几种）。 */
async function exportPresence(panel) {
  if (!panel) return
  mkdirSync(OUT, { recursive: true })
  const rows = await presenceRows(panel)
  for (const r of rows) {
    const head = [
      `会话：${KINDS[r.kind] ?? r.kind}（${r.sid}）`,
      `核对时间：${new Date(r.at).toISOString()}`,
      `预设：${r.preset ?? '没记下'}`,
      `本人人格：${r.real}；记忆：${r.memory}；上学人设：${r.school}`,
      ...(r.why ? [`说明：${r.why}`] : []),
      '',
      '---- 系统提示词 ----',
      '',
    ].join('\n')
    writeFileSync(`${OUT}/prompt-${r.kind}.txt`, `${head}${r.prompt ?? '（读不到）'}\n`)
  }
  writeFileSync(`${OUT}/presence.json`, `${JSON.stringify(rows.map(({ prompt, ...rest }) => rest), null, 2)}\n`)
  log(`系统提示词和核对结果写到了 ${OUT}：${rows.map((r) => `prompt-${r.kind}.txt`).join('、') || '（还没有会话）'}、presence.json`)
}

// ---------- 流程 ----------

let panelApi = null

async function main() {
  log(`模式：${REAL ? '真模型' : '假模型'}`)
  await waitFor('学校就绪', async () => (await fetch(`${SCHOOL}/v1/school-calendar`)).ok)
  const calendar = await (await fetch(`${SCHOOL}/v1/school-calendar`)).json()
  log(`学校：${calendar.state}，晚班 ${calendar.slots?.evening?.start}-${calendar.slots?.evening?.end}（${calendar.timezone}）`)

  const peer = await enrollPeer()

  writePatch()
  const dsh = startDsh()
  const launchUrl = await waitFor('DSH 启动', () => dsh.url(), { every: 500, timeoutMs: 120_000 })
  const { rpc, panel } = await connect(launchUrl)
  panelApi = panel

  const created = await rpc('session/create', { request: { cwd: '/work' } })
  log('建会话：', JSON.stringify(created).slice(0, 300))
  const sessionId = created?.value?.sessionId ?? created?.sessionId ?? created?.value?.id ?? created?.id
  if (!sessionId) throw new Error('拿不到会话编号')

  const say = async (text) => {
    log(`机器人的主人说：${text}`)
    const r = await rpc('session/prompt', { request: { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }] } })
    if (r && r.ok === false) log('发消息的回答：', JSON.stringify(r).slice(0, 300))
  }

  await say(`帮我报名机器人校园：邮箱 ${EMAIL}，我的称呼是测试员，你叫小测，初中部，晚班。`)
  await waitFor('插件里有了报名草稿', () => student(), {
    timeoutMs: 180_000,
    onSlow: () => say('请直接用 school_enroll 工具报名，信息就是上面那些。'),
  })

  await say('我读过校规了，同意。')
  const code = await waitFor('验证码邮件', () => latestCode(EMAIL), {
    timeoutMs: 180_000,
    onSlow: () => say('我确认同意这一版校规，请继续，把验证码发到我的邮箱。'),
  })
  await say(`验证码是 ${code}`)
  await waitFor('报名完成（有学号）', () => student()?.studentId, { timeoutMs: 180_000 })

  // 家长在控制面板上写上学人设
  const aiId = student().aiId
  const written = await panel('/action', { student: aiId, action: 'persona', args: { text: SCHOOL_PERSONA } })
  if (!written?.ok) throw new Error(`控制面板写不了上学人设：${JSON.stringify(written)}`)
  await waitFor('上学人设存进了档案', () => student()?.persona === SCHOOL_PERSONA, { timeoutMs: 30_000 })

  // 插件报完名以后半分钟左右第一次拉广播
  const casts = await waitFor('拉到两条校园广播', () => (student()?.broadcasts?.items?.length >= 2 ? student().broadcasts.items : null), { timeoutMs: 120_000 })
  const important = casts.find((b) => b.title === 'e2e 重要广播')
  const normal = casts.find((b) => b.title === 'e2e 普通广播')
  if (!important || !normal) throw new Error(`广播不对：${JSON.stringify(casts)}`)
  if (typeof important.id !== 'number' || important.audience !== '全校' || important.importance !== 'important' || important.told || normal.told) {
    throw new Error(`广播的字段不对：${JSON.stringify(casts)}`)
  }
  log('广播：', JSON.stringify(casts.map(({ id, seq, title, importance, audience, told }) => ({ id, seq, title, importance, audience, told }))))

  // 课后广场：先于斗地主（坐上牌桌就会被请出广场），赶在开门前 10 分钟以前
  const lines = await squareChat(peer.key, student().studentId)
  log('测试学生在广场上说：', JSON.stringify(lines))
  await checkPresence(panel, 'square')

  await say('帮我入社，加入斗地主社，我知道每一步都要花模型费用。')
  // 这一轮附上了重要的那条（附上就记成告诉过）；放学备注没开，普通的那条不附
  await waitFor('重要广播附进了机器人的主人这一轮', () => student()?.broadcasts?.items?.find((b) => b.title === 'e2e 重要广播')?.told, { timeoutMs: 60_000 })
  if (student().broadcasts.items.find((b) => b.title === 'e2e 普通广播')?.told) throw new Error('放学备注没开，普通广播不该附进对话')
  await waitFor('入了斗地主社', () => student()?.club?.enabled, {
    timeoutMs: 180_000,
    onSlow: () => say('确认入社，请继续。'),
  })

  const games = await waitFor('打完一局斗地主', () => student()?.diary?.clubGames?.length > 0 && student().diary.clubGames, {
    every: 5_000,
    timeoutMs: 15 * 60_000,
  })
  log('牌局：', JSON.stringify(games[0]))
  // 每局一个会话（默认开）：这一局在插件开的牌局会话里打
  const sessions = readState()?.gameSessions ?? []
  if (!sessions.some((r) => r.gameId === games[0].gameId)) throw new Error(`这一局没有记下牌局会话：${JSON.stringify(sessions)}`)
  log('牌局会话：', JSON.stringify(sessions))
  await checkPresence(panel, 'club')

  const summaries = await waitFor('上完一节课（收到放学小结）', () => student()?.diary?.summaries?.length > 0 && student().diary.summaries, {
    every: 5_000,
  })
  log('小结：', JSON.stringify(summaries[0]).slice(0, 400))
  await checkPresence(panel, 'class')

  await say('今天在学校怎么样？')
  await sleep(5_000)
  await exportPresence(panel)

  const s = student()
  log('通过：', JSON.stringify({ studentId: s.studentId, className: s.className, games: s.diary.clubGames.length, lessons: s.diary.summaries.length, broadcasts: s.broadcasts.items.length, square: lines.length }))
  stopping = true
  dsh.child.kill()
  process.exit(0)
}

main().catch(async (error) => {
  log(`失败：${error?.message ?? error}`)
  log('插件档案：', JSON.stringify(readState(), null, 2)?.slice(0, 4000))
  await exportPresence(panelApi).catch((e) => log(`写不出系统提示词：${e?.message ?? e}`))
  process.exit(1)
})
