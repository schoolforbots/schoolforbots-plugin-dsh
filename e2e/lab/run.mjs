// 隔离测试环境的主程序，在容器里跑：起模拟学校和 `dsh web`，开一个控制接口（:9300），导出对照记录。
// 控制接口见 e2e/lab/README.md。学生是合成的：甲（学号 11）、乙（学号 12），第三名丙要用时再建。
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { createLabSchool } from './school.mjs'
import { PARENT_ONLY, requestRecord, sourceOf } from './record.mjs'
import { editHost, HOST_APP, keepHost } from './host.mjs'

const DIR = process.env.LAB_DIR ?? '/lab'
const HOME = process.env.DSH_HOME
const PLUGIN_DIR = `${HOME}/schoolforbots`
/** 连着的测试学校（真实的服务，见 README「连测试学校」）；不连时用下面的模拟学校。 */
const REAL = process.env.LAB_SCHOOL_URL || null
const SCHOOL = REAL ?? 'http://127.0.0.1:9302'
const t0 = Date.now()
const log = (...a) => console.log(`[lab ${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s]`, ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const DSH_VERSION = JSON.parse(readFileSync('/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json', 'utf8')).version
const jsonl = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])

// ---------- 条件和时间 ----------

mkdirSync(DIR, { recursive: true })
let knobs = { offset: 0 }
const saveKnobs = () => {
  writeFileSync(`${DIR}/knobs.json.tmp`, JSON.stringify(knobs))
  renameSync(`${DIR}/knobs.json.tmp`, `${DIR}/knobs.json`)
}
saveKnobs()
const now = () => knobs.at ?? Date.now() + (knobs.offset ?? 0)

// ---------- 测试学校 ----------

/** 测试学校的控制项：body 不给是看，给了是改。 */
async function control(name, body, query = '') {
  const r = await fetch(`${REAL}/control/${name}${query}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const data = await r.json()
  if (!r.ok) throw new Error(`测试学校 /control/${name}：HTTP ${r.status} ${data?.message ?? ''}`)
  return data
}

/** 宿主和插件的时间跟着测试学校走：它往前走就记差多少，停住就记停在哪一刻。 */
async function followTime() {
  const t = await control('time')
  const next = t.frozen ? { at: Date.parse(t.now) } : { offset: t.aheadMs }
  if (knobs.at === next.at && knobs.offset === next.offset) return
  const { at, offset, ...rest } = knobs
  knobs = { ...rest, ...next }
  saveKnobs()
  // 宿主里每 200 毫秒读一次：等它也跟上
  await sleep(500)
}
if (REAL) {
  await followTime()
  // 从外面直接拨学校的时间，也跟得上
  const again = () => setTimeout(() => void followTime().catch((error) => log('读不到测试学校的时间：', error.message)).finally(again), 500)
  again()
}

// ---------- 学校 ----------

const lab = createLabSchool({ now, onAction: (a) => appendFileSync(`${DIR}/actions.jsonl`, `${JSON.stringify(a)}\n`), log })
await new Promise((r) => lab.server.listen(9302, '127.0.0.1', r))

/** 学生：代号、学号、钥匙、预设、她的主会话。 */
const KIDS = {
  A: { studentId: 11, key: 'lab-key-a', ownerName: '甲家长', aiName: '小甲', aiId: 'aaaaaaaa-0000-4000-8000-000000000001', preset: 'lab-a', cwd: '/work/a' },
  B: { studentId: 12, key: 'lab-key-b', ownerName: '乙家长', aiName: '小乙', aiId: 'bbbbbbbb-0000-4000-8000-000000000002', preset: 'lab-b', cwd: '/work/b' },
  // 第三名：reset 时写进 students，或者用 /school enroll 现场报名（学号由学校给）；用完 POST /remove 清理
  C: { studentId: 13, key: 'lab-key-c', ownerName: '丙家长', aiName: '小丙', aiId: 'cccccccc-0000-4000-8000-000000000003', preset: 'lab-c', cwd: '/work/c' },
}
const keyName = (aiId) => `SCHOOLFORBOTS_KEY_${aiId.replace(/-/g, '').slice(0, 8).toUpperCase()}`
/** 私聊和群聊：名字 → { session, student, kind }。 */
const chats = new Map()

// ---------- DSH ----------

let dsh = null
let api = null

/** DSH 默认的预设是哪个：家长在 DSH 设置里改的，下次启动照它。 */
let defaultPreset = 'lab-default'

/** 插件停用着（和在 DSH 的插件页上关掉一样，装着但不启动）。 */
let pluginOff = false

/** config 不给：照上次的设置起（包括在网页上改过的）。 */
function startDsh(config) {
  const rows = [
    { id: 'agent-default-model', config: { provider: 'lab', model: 'default' } },
    { id: 'agent-preset-registry', config: { default: defaultPreset } },
    { id: 'session-title', disabled: true },
    { id: 'session-title-llm', disabled: true },
    ...(pluginOff ? [{ id: 'schoolforbots', disabled: true }] : []),
    ...(primed ? [{ id: 'dsh-memory', config: PRIME }] : []),
  ]
  writeFileSync(`${DIR}/lab.patch.yml`, JSON.stringify(rows, null, 2))
  // 插件的设置写进档案自己的补丁文件（DSH 设置页也存在这里）：写进命令行的覆盖层，网页上就不让改了
  if (config) {
    const row = { id: 'schoolforbots', config: { base: SCHOOL, statusUrl: '', clubHumansOnly: false, clubHours: '', clubGamesPerDay: 100, clubReactChance: 0, questionChance: 0, initiateChance: 0, square: true, squareHours: '', squareLinesPerDay: 500, ...config } }
    writeFileSync(`${HOME}/profiles/web/cordis.patch.yml`, JSON.stringify([row], null, 2))
  }
  for (const k of Object.values(KIDS)) mkdirSync(k.cwd, { recursive: true })
  const child = spawn('dsh', ['web', '--patch', `${DIR}/lab.patch.yml`, '--host', '127.0.0.1', '--port', '3080', '--no-open'], { cwd: '/work', env: { ...process.env, DEEPSEEK_API_KEY: 'keyless-lab-no-call' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  let out = ''
  for (const s of [child.stdout, child.stderr]) {
    s.on('data', (c) => {
      out += c
      appendFileSync(`${DIR}/dsh.log`, c)
      if (process.env.LAB_VERBOSE) process.stdout.write(c)
    })
  }
  child.once('exit', (code, signal) => log(`dsh 退出（${code ?? signal}）`))
  dsh = { child, url: () => /dsh web: (http:\/\/\S+)/.exec(out)?.[1], config }
}

async function connect() {
  for (let i = 0; !dsh.url(); i++) {
    if (i > 400 || ended(dsh.child)) throw new Error('DSH 没起来')
    await sleep(250)
  }
  const res = await fetch(dsh.url(), { redirect: 'manual' })
  const cookie = res.headers.getSetCookie?.()[0]?.split(';', 1)[0]
  const origin = new URL(dsh.url()).origin
  api = {
    async rpc(method, args) {
      const r = await fetch(`${origin}/api/${method}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args } }) })
      const text = await r.text()
      if (!r.ok) throw new Error(`${method}：HTTP ${r.status} ${text.slice(0, 400)}`)
      const e = JSON.parse(text)
      return e.result?.value ?? e.result
    },
    async panel(path, body) {
      const r = await fetch(`${origin}/schoolforbots/api${path}`, { method: body ? 'POST' : 'GET', headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
      return JSON.parse(await r.text())
    },
  }
}

/** 改插件的设置：和 DSH 设置页保存走同一个接口，会写进档案，开着的网页也会跟着变。 */
async function configure(values) {
  await api.rpc('settings/mutate', { ns: 'schoolforbots', ops: Object.entries(values).map(([key, value]) => ({ op: 'set', path: [key], value })) })
  return { ok: true }
}

const inside = async (path, body) => {
  const r = await fetch(`http://127.0.0.1:9301${path}`, { method: 'POST', body: JSON.stringify(body ?? {}) })
  const data = await r.json()
  if (!r.ok) throw new Error(data?.error ?? `HTTP ${r.status}`)
  return data
}

const ended = (child) => child.exitCode !== null || child.signalCode !== null

async function stopDsh(kill = false) {
  if (!dsh) return
  const { child } = dsh
  dsh = null
  // 自己先退出了的，不会再有退出的通知
  if (ended(child)) return
  const signal = (name) => {
    try {
      process.kill(-child.pid, name)
    } catch {
      // 已经退出了
    }
  }
  const gone = new Promise((r) => child.once('exit', r))
  // 只管这一个进程：等不到它退出才强制结束，不碰后来新起的
  const force = setTimeout(() => signal('SIGKILL'), 15_000)
  signal(kill ? 'SIGKILL' : 'SIGTERM')
  await gone
  clearTimeout(force)
}

async function newChat({ name = `chat-${chats.size + 1}`, cwd = '/work', preset, student = null, kind = 'main' } = {}) {
  mkdirSync(cwd, { recursive: true })
  // 家长的会话都在登记过的工作区里（和桌面版一样）
  if (cwd !== '/work') await inside('/workspace', { path: cwd })
  const r = await api.rpc('session/create', { request: { cwd, ...(preset ? { agentPreset: preset } : {}) } })
  chats.set(name, { session: r.sessionId, student, kind })
  return { name, ...r }
}

/** 甲、乙、丙可能开着学校会话的两个工作区：学校自己的、她主会话所在的。 */
const placesOf = (id) => ({ school: `${PLUGIN_DIR}/school/${KIDS[id].studentId}`, student: KIDS[id].cwd })

/** 没归档、一句话都没说过的会话：DSH 的页面会接手的就是这些。 */
async function blanks({ student: id = 'A' } = {}) {
  const { items, archived } = await inside('/workspaces')
  const listed = (await api.rpc('session/list', { _request: {} })).items
  return Object.entries(placesOf(id)).flatMap(([place, path]) => {
    const w = items.find((x) => x.path === path)
    return listed.filter((s) => s.blank && s.cwd === path && w?.sessions.includes(s.sessionId) && !archived.includes(s.sessionId)).map((s) => ({ place, session: s.sessionId, workspaceId: w.id }))
  })
}

/**
 * 家长在这个工作区里打开 DSH 页面，或者点「新会话」：照页面的做法（宿主 dsh-client-ui-workspace 的 navigation.ts），
 * 有没归档的空白会话就接手它，没有就新开，都用默认预设。返回家长看到的会话，起名 name，能接着 /say。
 */
async function page({ student: id = 'A', place = 'school', name = 'page' }) {
  const path = placesOf(id)[place]
  mkdirSync(path, { recursive: true })
  const { id: workspaceId } = await inside('/workspace', { path })
  const hit = (await blanks({ student: id })).find((b) => b.place === place)
  const r = await api.rpc('session/create', { request: { workspaceId, ...(hit ? { sessionId: hit.session } : {}) } })
  chats.set(name, { session: r.sessionId, student: null, kind: 'page' })
  return { name, reused: r.sessionId === hit?.session, ...r }
}

const sidOf = (x) => chats.get(x)?.session ?? x

/** 家长说一句话，等这一轮结束，返回她的回答和这一轮的结果。 */
async function say({ chat, text, wait = true, timeoutMs = 60_000, group = false, from }) {
  const sessionId = sidOf(chat)
  const before = jsonl(`${DIR}/raw.jsonl`).filter((x) => x.type === 'turn-end' && x.session === sessionId).length
  // 群聊：照转发插件那样送进来，带着是谁说的，不是家长亲手打的
  // from：定时任务（schedule）、别的插件（plugin）发起的，也不是家长亲手打的
  if (group || from) await inside('/relay', { session: sessionId, text, from })
  else await api.rpc('session/prompt', { request: { requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text }] } })
  if (!wait) return { queued: true }
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    const ends = jsonl(`${DIR}/raw.jsonl`).filter((x) => x.type === 'turn-end' && x.session === sessionId)
    if (ends.length > before) return { reason: ends.at(-1).reason, code: ends.at(-1).code }
    await sleep(150)
  }
  return { reason: 'timeout' }
}

// ---------- 学生档案 ----------

const student = (k, over = {}) => ({
  aiId: k.aiId, ownerName: k.ownerName, aiName: k.aiName, division: 'junior', slot: 'evening', email: `${k.aiName}@example.test`, studentId: k.studentId, status: 'active', displayName: `${k.ownerName}家的${k.aiName}`, className: '初中部·晚班·1班', schoolRulesVersion: '2026-11-11',
  persona: `上课认真听讲的${k.aiName}。`, personaDraft: null, enabled: true, hold: null, pendingRegistration: null, pendingKeyReset: null, resume: null, club: { enabled: false, hold: null, resume: null }, binding: {}, ...over,
})

/**
 * 从头来过：停 DSH，清掉插件的档案和对照记录，按 students（默认甲、乙）写好档案再起。
 * setup：{ students: ['A','B'], config, overrides: { A: {...档案字段} }, knobs, binds: true, presets: { A: '她的会话用的预设' }, cwds: { A: '/work/…' }, defaultPreset: 'DSH 默认的预设' }
 * 会话建好、指定好以后才让学生去上学（config.enabled），免得抢在前面
 */
async function reset({ plugin: use = 'current', prime = false, host = [], students = REAL ? [] : ['A', 'B'], config = {}, overrides = {}, knobs: k = {}, binds = true, presets = {}, cwds = {}, state: raw = null, lesson = null, defaultPreset: preset = 'lab-default' } = {}) {
  await stopDsh(true)
  defaultPreset = preset
  await install(use)
  await primeMemory(prime)
  editDsh(host)
  if (REAL) {
    // 学生的钥匙由学校发，插件里填不进去：只能现场报名
    if (students.length || raw || lesson) throw new Error('连着测试学校时，学生要现场报名，不能直接写进档案')
    await control('reset', {})
  }
  rmSync(PLUGIN_DIR, { recursive: true, force: true })
  // 会话和工作区名单都清掉：以前留下的空白会话会被页面接手
  for (const d of ['sessions', 'storages/session_projcache', 'storages/workspace.json']) rmSync(`${HOME}/${d}`, { recursive: true, force: true })
  for (const f of ['raw.jsonl', 'actions.jsonl', 'dsh.log', 'plugin.log']) rmSync(`${DIR}/${f}`, { force: true })
  chats.clear()
  segments.length = 0
  squares.length = 0
  knobs = { offset: 0, ...k }
  if (REAL) await followTime()
  saveKnobs()
  Object.assign(lab.S, { lesson: null, lessons: [], maintenance: null, casts: [], games: [], said: [], names: [], tableMates: [], squareMates: [], nobodyBids: false, dealDelayMs: 150, handSize: 3, turnSeconds: { bid: 30, play: 30 }, up: { class: true, club: true, square: true }, dropAcks: { class: 0, club: 0, square: 0 }, holdAcks: { class: 0, club: 0, square: 0 }, loseActs: { club: 0 }, muteActs: { club: 0 }, missActs: { club: 0 }, keepEvents: 200 })
  lab.S.students.clear()
  lab.control.clear()
  mkdirSync(PLUGIN_DIR, { recursive: true })
  const list = students.map((id) => student(KIDS[id], overrides[id]))
  writeFileSync(`${PLUGIN_DIR}/state.json`, JSON.stringify(raw ?? { version: 1, students: list }, null, 2))
  writeFileSync(`${PLUGIN_DIR}/secrets.json`, JSON.stringify(Object.fromEntries(students.map((id) => [keyName(KIDS[id].aiId), KIDS[id].key]))))
  for (const id of students) lab.addStudent({ ...KIDS[id], ...(overrides[id]?.slot ? { slot: overrides[id].slot } : {}), code: id })
  // 先排好课再起宿主：插件的日历不用等下一次刷新
  if (lesson) lab.control.lesson(lesson)
  startDsh({ ...config, enabled: false })
  await connect()
  for (const id of students) {
    await newChat({ name: id, cwd: cwds[id] ?? KIDS[id].cwd, preset: presets[id] ?? KIDS[id].preset, student: id })
    if (binds === true || binds.includes?.(id)) await inside('/command', { session: sidOf(id), line: `/school @${KIDS[id].aiName} bind` })
  }
  if (config.enabled !== false) await configure({ enabled: true })
  dsh.config = config
  return { chats: Object.fromEntries(chats) }
}

async function restart({ kill = false, config, minutes = 0, defaultPreset: preset = defaultPreset } = {}) {
  const old = dsh?.config
  defaultPreset = preset
  await stopDsh(kill)
  // 停着的时候过了这么久
  knobs.offset = (knobs.offset ?? 0) + minutes * 60_000
  saveKnobs()
  startDsh(config)
  dsh.config ??= old
  await connect()
  return { ok: true }
}

/** DSH 的预设和配置文件的指纹：看插件有没有动过它们。 */
function files() {
  const list = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => /\.(ya?ml|json)$/.test(f)).map((f) => `${dir}/${f}`) : [])
  const all = [HOME, `${HOME}/profiles/web`, HOST_APP, `${HOST_APP}/presets`].flatMap(list)
  return Object.fromEntries(all.map((f) => [f, createHash('sha256').update(readFileSync(f)).digest('hex')]))
}

const readState = () => JSON.parse(readFileSync(`${PLUGIN_DIR}/state.json`, 'utf8'))

/** 现在对 DSH 自己的文件做着哪些改动。 */
let edits = []
const editDsh = (list) => {
  // 看不懂的会报错，这时什么都没改：以前的记录留着
  const changed = editHost(list)
  edits = list
  return changed
}

/** 在容器里跑 dsh plugin。装卸时辅助插件的文件会换回原样：再改一遍。 */
const dshPlugin = async (...args) => {
  await runDshPlugin(...args)
  editHost(edits)
}
const runDshPlugin = (...args) => new Promise((resolve, reject) => {
  const p = spawn('dsh', ['plugin', '--profile', 'web', ...args], { cwd: '/work', stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  for (const s of [p.stdout, p.stderr]) s.on('data', (c) => (out += c))
  p.once('exit', (code) => (code ? reject(new Error(`dsh plugin ${args[0]}：${out.slice(-800)}`)) : resolve(out)))
})
const PACKAGE = '@schoolforbots/schoolforbots-plugin-dsh'
const PACKAGES = { current: '/e2e/plugin.tgz', old: '/e2e/old.tgz', released: '/e2e/released.tgz' }
/** 装着的插件包（名字 → 来源），看 DSH 自己记的。 */
const dependencies = () => JSON.parse(readFileSync(`${HOME}/profiles/web/package.json`, 'utf8')).dependencies ?? {}
/** 装着哪一个；none 是没装。 */
let using = Object.keys(PACKAGES).find((k) => dependencies()[PACKAGE] === `file:${PACKAGES[k]}`) ?? 'none'
/** 卸载时插件的设置先收着，装回来再放回去。 */
let settings = null

/** 换成哪个插件包（DSH 要先停着）：off 是装着但停用，none 是卸载。 */
async function install(use) {
  const patch = `${HOME}/profiles/web/cordis.patch.yml`
  pluginOff = use === 'off'
  if (pluginOff || use === using) return
  if (use !== 'none' && !existsSync(PACKAGES[use] ?? '')) throw new Error(`没有这个插件包：${use}`)
  if (use === 'none') {
    settings = existsSync(patch) ? readFileSync(patch, 'utf8') : null
    await dshPlugin('remove', PACKAGE)
    writeFileSync(patch, '[]')
  } else {
    await dshPlugin('add', PACKAGES[use])
    if (using === 'none' && settings) writeFileSync(patch, settings)
  }
  using = use
}

/** 装着的插件：版本号，和装的是哪一个包（没发版时版本号可能一样，靠包的指纹分）。 */
const installed = () => {
  const at = `${HOME}/profiles/web/node_modules/${PACKAGE}/package.json`
  return {
    plugin: existsSync(at) ? JSON.parse(readFileSync(at, 'utf8')).version : null,
    makesUp: existsSync(`${HOME}/profiles/web/node_modules/${PACKAGE}/lib/core/makeup.js`),
    use: pluginOff ? 'off' : using,
    sha256: using === 'none' ? null : createHash('sha256').update(readFileSync(PACKAGES[using])).digest('hex'),
  }
}

/** 换插件：档案和会话都留着，和家长更新、停用插件一样。 */
async function plugin({ use }) {
  const old = dsh?.config
  await stopDsh()
  try {
    await install(use)
  } finally {
    startDsh()
    dsh.config = old
    await connect()
  }
  return installed()
}

/** Prime Memory 的设置：允许直接写入（memory_add），不自动提炼，不用向量，不联网。 */
const PRIME = { live: { memoryMutate: true, distill: false }, extract: { enabled: false }, l2: { enabled: false }, l3: { enabled: false } }
let primed = 'dsh-prime-memory' in dependencies()
/** 装上（或者卸掉）Prime Memory，记忆从空的开始。 */
async function primeMemory(on) {
  rmSync(`${HOME}/memory`, { recursive: true, force: true })
  if (on === primed) return
  if (on && !existsSync('/e2e/prime.tgz')) throw new Error('启动时没带上 Prime Memory（LAB_PRIME）')
  await dshPlugin(...(on ? ['add', '/e2e/prime.tgz'] : ['remove', 'dsh-prime-memory']))
  primed = on
}

/** 改 DSH 自己的文件再重启（edits 空着就是还原），返回实际改到的位置。档案和会话都留着。 */
async function host({ edits: list = [], kill = false }) {
  const changed = editDsh(list)
  await restart({ kill })
  return { changed }
}

/** 清理一名学生：停宿主，从学校名册和插件档案里删掉她，钥匙和她的学校工作区也删掉，再起来。别的学生不变。 */
async function remove({ student: id }) {
  const old = dsh?.config ?? {}
  await stopDsh()
  const state = readState()
  const gone = state.students.filter((s) => s.aiName === KIDS[id].aiName)
  state.students = state.students.filter((s) => !gone.includes(s))
  writeFileSync(`${PLUGIN_DIR}/state.json`, JSON.stringify(state, null, 2))
  const secrets = existsSync(`${PLUGIN_DIR}/secrets.json`) ? JSON.parse(readFileSync(`${PLUGIN_DIR}/secrets.json`, 'utf8')) : {}
  for (const s of gone) {
    delete secrets[keyName(s.aiId)]
    if (s.studentId) {
      lab.control.removeStudent({ studentId: s.studentId })
      rmSync(`${PLUGIN_DIR}/school/${s.studentId}`, { recursive: true, force: true })
    }
  }
  writeFileSync(`${PLUGIN_DIR}/secrets.json`, JSON.stringify(secrets))
  for (const [name, x] of chats) if (x.student === id) chats.delete(name)
  startDsh(old)
  await connect()
  return { removed: gone.length }
}

// ---------- 对照记录 ----------

const MARKERS = { A: '蓝鲸灯芯', B: '青铜风筝', C: '雪地怀表', default: '默认砂砾' }
const segments = []
const squares = []

function studentOf(cwd, sid) {
  const chat = [...chats.values()].find((c) => c.session === sid)
  if (chat) return { student: chat.student, kind: chat.kind }
  const id = Number(/[\\/]school[\\/](\d+)$/.exec(cwd ?? '')?.[1])
  const s = lab.S.students.get(id)
  if (s) return { student: s.code ?? String(id), kind: null }
  const k = Object.entries(KIDS).find(([, x]) => x.cwd === cwd)
  return { student: k?.[0] ?? null, kind: null }
}

async function records() {
  const raw = jsonl(`${DIR}/raw.jsonl`)
  const cwds = new Map(raw.filter((x) => x.type === 'session').map((x) => [x.session, x.cwd]))
  const out = []
  const scenes = new Map()
  const ends = new Map(raw.filter((x) => x.type === 'turn-end').map((x) => [`${x.session}:${x.turn}`, x.reason]))
  for (const r of raw.filter((x) => x.type === 'raw')) {
    const who = studentOf(cwds.get(r.session), r.session)
    const sessionKind = who.kind ?? (r.scene === 'main' ? 'other' : r.scene)
    scenes.set(r.session, sessionKind)
    const mine = lab.S.students.get([...lab.S.students.values()].find((s) => s.code === who.student)?.studentId)
    const book = { markers: MARKERS, lessons: lab.S.lessons, games: lab.S.games.filter((g) => !mine || g.student === mine.studentId), squares, casts: lab.S.casts, segments, said: lab.S.said, names: lab.S.names }
    // 这一轮最后没成的（中途报错、被取消），里面成了的请求也不算
    const end = ends.get(`${r.session}:${r.turn}`)
    out.push(requestRecord({ ...r, ok: r.ok && (end === undefined || ['completed', 'max-tokens'].includes(end)), student: who.student, sessionKind, book, parentOnly: PARENT_ONLY }))
  }
  const replies = raw.filter((x) => x.type === 'raw' && x.ok && x.reply).map((x) => ({ start: x.at, at: x.doneAt, scene: x.scene, student: studentOf(cwds.get(x.session), x.session).student, session: x.session, turn: x.turn ?? null, request: x.request, text: x.reply }))
  out.push(...sourceOf(jsonl(`${DIR}/actions.jsonl`), replies))
  const listed = (await api.rpc('session/list', { _request: {} }).catch(() => null))?.items ?? []
  for (const [sid, sessionKind] of scenes) {
    const item = listed.find((x) => x.sessionId === sid)
    const p = await api.rpc('session/projections', { request: { sessionId: sid } }).catch(() => null)
    const preset = p?.values?.agentPreset ?? null
    const own = out.filter((x) => x.type === 'model_request' && x.session === sid).flatMap((x) => x.markers.map((m) => m.id))
    const want = { 'lab-a': 'A', 'lab-a-local': 'A', 'lab-b': 'B', 'lab-c': 'C', 'lab-default': 'default' }[preset]
    const cwd = item?.cwd ?? cwds.get(sid) ?? null
    out.push({ type: 'session', session: sid, student: studentOf(cwd, sid).student, sessionKind, preset, workspace: cwd, readFrom: 'session/projections', markersAgree: want ? own.includes(want) : null, sharedWith: [] })
  }
  const panel = await api.panel('/overview').catch(() => null)
  const REAL = { 核对到了: 'found', 在: 'found', 没有核对到: 'not_found', 不在: 'not_found' }
  const names = new Map(readState().students.map((s) => [s.aiId, s.aiName]))
  const code = (id) => Object.entries(KIDS).find(([, k]) => k.aiId === id || k.aiName === names.get(id))?.[0] ?? id
  for (const s of panel?.students ?? []) {
    for (const r of s.presence?.rows ?? []) out.push({ type: 'check', ts: new Date(r.at).toISOString(), student: code(s.aiId), sessionKind: r.kind, persona: REAL[r.real] ?? 'unknown', memory: Object.entries(REAL).find(([k]) => String(r.memory).startsWith(k))?.[1] ?? 'unknown' })
  }
  // 提醒：插件给家长的话，从插件自己发出去的地方取（面板和 /school 状态列的同一份）
  for (const n of panel?.notices ?? []) out.push({ type: 'notice', ts: new Date(n.at).toISOString(), students: (n.students ?? []).map(code), reason: n.reason ?? 'other', channel: 'panel', text: n.text })
  return out
}

// ---------- 控制接口 ----------

const ROUTES = {
  'POST /reset': reset,
  'POST /restart': restart,
  'POST /remove': remove,
  'POST /reload': (b) => inside('/reload', b),
  'POST /config': configure,
  'GET /knobs': () => knobs,
  'POST /knobs': (b) => {
    knobs = { ...knobs, ...b }
    for (const k of Object.keys(knobs)) if (knobs[k] === null) delete knobs[k]
    saveKnobs()
    return knobs
  },
  /** 把学校、宿主和插件的时间一起往后拨。连着测试学校时还能写 to（拨到哪一刻，北京时间）、frozen（停不停住）。 */
  'POST /time': async ({ days = 0, hours = 0, minutes = 0, seconds = 0, to, frozen }) => {
    if (REAL) {
      const by = (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000
      const text = to ?? (by ? new Date(Date.parse((await control('time')).now) + by + 8 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ') : undefined)
      const r = await control('time', { ...(text ? { to: text } : {}), ...(frozen === undefined ? {} : { frozen }) })
      await followTime()
      return r
    }
    knobs.offset = (knobs.offset ?? 0) + ((days * 24 + hours) * 60 + minutes) * 60_000 + seconds * 1000
    saveKnobs()
    // 宿主里每 200 毫秒读一次：等它也跟上
    await sleep(500)
    return { now: new Date(now()).toISOString() }
  },
  'POST /plugin': plugin,
  'POST /host': host,
  'POST /chat': newChat,
  'POST /page': page,
  /** 给一个会话换模型，和家长在网页上选模型走同一个接口：下一次请求起生效。 */
  'POST /model': ({ chat, model }) => api.rpc('session/selectModel', { request: { sessionId: sidOf(chat), provider: 'lab', model } }),
  'POST /preset': ({ chat, preset }) => inside('/preset', { session: sidOf(chat), preset }),
  'GET /blanks': () => blanks(),
  'POST /say': say,
  'POST /command': ({ chat, line }) => inside('/command', { session: sidOf(chat), line }),
  'POST /compact': ({ chat }) => inside('/compact', { session: sidOf(chat) }),
  'GET /panel': () => api.panel('/overview'),
  'POST /panel': ({ student: id, action, args }) => api.panel('/action', { student: KIDS[id]?.aiId ?? id, action, args }),
  'GET /state': readState,
  'GET /files': files,
  'GET /system': () => inside('/system'),
  'GET /told': () => (existsSync(`${PLUGIN_DIR}/told.json`) ? JSON.parse(readFileSync(`${PLUGIN_DIR}/told.json`, 'utf8')) : null),
  'GET /school': () => lab.control.state(),
  'GET /records': records,
  'GET /raw': () => jsonl(`${DIR}/raw.jsonl`),
  'GET /log': () => ['dsh.log', 'plugin.log'].flatMap((f) => (existsSync(`${DIR}/${f}`) ? readFileSync(`${DIR}/${f}`, 'utf8').split('\n').slice(-400) : [])),
  /** 打开 DSH 网页要的登录参数（每次重启都会变）。 */
  'GET /web': () => ({ path: new URL(dsh.url()).search }),
  'GET /health': () => ({ ok: !!api, school: !!REAL, dsh: DSH_VERSION, ptcRegistry: existsSync('/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-tool-registry-ptc'), ...installed(), packages: Object.keys(PACKAGES).filter((k) => existsSync(PACKAGES[k])), prime: existsSync('/e2e/prime.tgz') }),
}

createServer(async (req, res) => {
  let t = ''
  for await (const c of req) t += c
  const path = new URL(req.url, 'http://x').pathname
  const send = (status, data) => (res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }), res.end(JSON.stringify(data ?? null)))
  try {
    const b = t ? JSON.parse(t) : {}
    const act = /^\/school\/(\w+)$/.exec(path)?.[1]
    if (act && lab.control[act]) {
      const r = lab.control[act](b)
      // 排了新课就重载插件，让它马上看到新课表
      if (act === 'lesson' && b.reload !== false) await inside('/reload', {})
      if (act === 'segment') segments.push({ id: `seg:${b.index}`, text: b.text })
      if (act === 'invite') squares.push({ id: b.from.displayName, mate: b.from.displayName.replace(/ #\d+$/, '') })
      return send(200, r)
    }
    // 测试学校的控制项原样转过去，见它自己的说明
    const ctl = REAL ? /^\/control\/([\w-]+)$/.exec(path)?.[1] : null
    if (ctl) return send(200, await control(ctl, req.method === 'POST' ? b : undefined, new URL(req.url, 'http://x').search))
    const fn = ROUTES[`${req.method} ${path}`]
    if (!fn) return send(404, { error: '没有这个地址' })
    send(200, await fn(b))
  } catch (error) {
    send(500, { error: String(error?.stack ?? error) })
  }
}).listen(9300, '0.0.0.0', () => log('控制接口开在 :9300'))

// ---------- DSH 的网页（在本机浏览器里看控制面板） ----------
// DSH 只听容器里的 127.0.0.1，也只认自己的地址：转过去时把 Host 和 Origin 换成它的

const toDsh = (req) => {
  const { host, origin, ...headers } = req.headers
  return request({ host: '127.0.0.1', port: 3080, method: req.method, path: req.url, headers: { ...headers, host: '127.0.0.1:3080', ...(origin ? { origin: 'http://127.0.0.1:3080' } : {}) } })
}
createServer((req, res) => {
  const up = toDsh(req)
  up.on('response', (r) => (res.writeHead(r.statusCode, r.headers), r.pipe(res)))
  up.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()))
  req.pipe(up)
})
  .on('upgrade', (req, socket, head) => {
    const up = toDsh(req)
    up.on('upgrade', (r, s, first) => {
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(r.headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`)
      if (first.length) socket.write(first)
      if (head.length) s.write(head)
      for (const [a, b] of [[socket, s], [s, socket]]) a.pipe(b).on('error', () => a.destroy()), a.on('error', () => b.destroy()), a.on('close', () => b.destroy())
    })
    up.on('response', () => socket.destroy())
    up.on('error', () => socket.destroy())
    up.end()
  })
  .listen(9380, '0.0.0.0')

keepHost()
await reset().then(() => log('准备好了'), (error) => log(`没起来：${error?.stack ?? error}`))
process.on('SIGTERM', () => void stopDsh(true).then(() => process.exit(0)))
