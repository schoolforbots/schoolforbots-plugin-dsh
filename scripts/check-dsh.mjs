// 发版前的检查：插件认得的四段“DSH 自带的身份说明”，在支持的最新 DSH 里还是不是原来的样子（src/dsh/identity.ts）。
//   npm run build && npm run check-dsh             核对，并确认每一种改坏都查得出来（CI 跑的就是这个，约半分钟）
//   npm run check-dsh -- --only                    只核对
//   npm run check-dsh -- --break T3-contexts       只跑一个改坏的样本：应当失败，写明是哪一段、哪一处
//   npm run check-dsh -- --list                    列出改坏的样本
// 真的启动一次 `dsh web`（自己的临时目录，不碰平时用的 DSH，不发模型请求），读它组装好的系统提示词和运行时上下文，不搜源码。
// 改坏的样本只在那一个进程里换掉读到的文件内容，不改磁盘上的。
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** 插件支持的最新 DSH。写死：npm 的 latest 可能已经超出插件支持的范围。换版本时连同下面的样本一起看。 */
const DSH_VERSION = '0.2.2-rc.5'
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dir = join(root, 'node_modules', '.cache', 'check-dsh', DSH_VERSION)
const probe = pathToFileURL(join(root, 'scripts', 'check-dsh-probe.mjs')).href
const packages = join(dir, 'node_modules', '@deepseek-ai')

const SYSTEM = 'dsh-system-prompt/lib/index.js'
const CONTEXT = 'dsh-harness-dev-context/lib/index.js'
const LINE = 'You are a coding agent powered by the {{model}} model.'
const register = (kind, id) => `ctx.systemPrompt.${kind}({\n\t\tname: ${id},`
const renamed = (kind, id, name) => [CONTEXT, register(kind, id), register(kind, JSON.stringify(`${name}-renamed`))]
/** 改坏的样本：名字 → [哪个文件, 原来的, 换成的, 应当报出来的]。 */
const SAMPLES = {
  'T1-sections': [SYSTEM, 'name: "harness:identity"', 'name: "harness:identity-renamed"', ['T1 系统提示词']],
  'T2-sections': [SYSTEM, 'const PERSONA_PREFIX_SECTION = "deployment:persona-prefix";', 'const PERSONA_PREFIX_SECTION = "deployment:persona-prefix-renamed";', ['T2 系统提示词', 'T2 预设 standard']],
  'T2-line-system': ['dsh-web-app/cordis.patch.yml', `personaPrefix: >-\n      ${LINE}`, 'personaPrefix: You are a new agent on the {{model}} model.', ['T2 系统提示词']],
  'T2-line-standard': ['dsh-web-app/presets/standard.patch.yml', `prefix: ${LINE}`, 'prefix: You are a new agent on the {{model}} model.', ['T2 预设 standard']],
  'T3-sections': [...renamed('section', 'HARNESS_SOURCE', 'harness:source'), ['T3 系统提示词']],
  'T3-contexts': [...renamed('context', 'HARNESS_SOURCE', 'harness:source'), ['T3 运行时上下文']],
  'T4-sections': [...renamed('section', 'WEB_SURFACE', 'app:web-surface'), ['T4 系统提示词']],
  'T4-contexts': [...renamed('context', 'WEB_SURFACE', 'app:web-surface'), ['T4 运行时上下文']],
}

const versionOf = (name) => JSON.parse(readFileSync(join(packages, name, 'package.json'), 'utf8')).version

function install() {
  if (!existsSync(join(packages, 'dsh', 'package.json'))) {
    console.log(`装 DSH ${DSH_VERSION}（只在第一次）`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), '{ "private": true }\n')
    const r = spawnSync(`npm install --no-fund --no-audit --ignore-scripts --save-exact @deepseek-ai/dsh@${DSH_VERSION}`, { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'], shell: true })
    if (r.status !== 0) {
      rmSync(dir, { recursive: true, force: true })
      throw new Error(`装不上 DSH ${DSH_VERSION}`)
    }
  }
  for (const name of ['dsh', 'dsh-system-prompt', 'dsh-harness-dev-context', 'dsh-web-app']) if (versionOf(name) !== DSH_VERSION) throw new Error(`装到的 ${name} 是 ${versionOf(name)}，不是 ${DSH_VERSION}`)
}

/** 现找一个空着的端口。 */
const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer().once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })

/** 启动一次 DSH，返回它组装好的样子。sample 是改坏的样本。 */
async function assembled(sample) {
  const home = mkdtempSync(join(tmpdir(), 'check-dsh-'))
  const out = join(home, 'out.json')
  try {
    writeFileSync(join(home, 'patch.yml'), JSON.stringify([{ insert: [{ id: 'check-dsh-probe', name: probe }] }]))
    const env = { ...process.env, HOME: home, USERPROFILE: home, DSH_HOME: join(home, 'dsh'), DSH_AGENTS_HOME: join(home, 'agents'), DSH_TELEMETRY_DISABLED: '1', DEEPSEEK_API_KEY: 'keyless-no-call', CHECK_DSH_OUT: out }
    if (sample) env.CHECK_DSH_EDIT = JSON.stringify({ file: join(packages, sample[0]), from: sample[1], to: sample[2] })
    const child = spawn(process.execPath, ['--import', probe, join(packages, 'dsh', 'lib', 'bin.js'), 'web', '--patch', join(home, 'patch.yml'), '--host', '127.0.0.1', '--port', String(await freePort()), '--no-open'], { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let said = ''
    for (const s of [child.stdout, child.stderr]) s.on('data', (c) => (said += c))
    const slow = setTimeout(() => child.kill('SIGKILL'), 90_000)
    await new Promise((resolve) => child.once('close', resolve))
    clearTimeout(slow)
    if (!existsSync(out)) throw new Error(`DSH 没起来：${said.slice(-1_500)}`)
    const r = JSON.parse(readFileSync(out, 'utf8'))
    if (r.error) throw new Error(`读不到组装好的内容：${r.error}`)
    if (sample && r.edited !== 1) throw new Error(`样本没有改到 DSH（改到 ${r.edited} 处）：DSH 的文件变了，要更新 scripts/check-dsh.mjs`)
    return r
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

const built = join(root, 'lib', 'dsh', 'identity.js')
if (!existsSync(built)) {
  console.error('先运行 npm run build：检查用的是打包出来的 lib/dsh/identity.js')
  process.exit(2)
}
const { isDshPersona, missingPlaces, personaOf, WHERE_TEXT } = await import(pathToFileURL(built).href)

/** 哪几处认不出：[哪一段 哪一处, 说明]。 */
function problems({ system, standard }) {
  const bad = missingPlaces(system).map((p) => [`${p.code} ${WHERE_TEXT[p.where]}`, `找不到 ${p.name}`])
  const line = (a, where) => {
    const p = personaOf(a)
    if (!p) return [`T2 ${where}`, '找不到 deployment:persona-prefix']
    return isDshPersona(p, a.variables ?? {}) ? null : [`T2 ${where}`, 'deployment:persona-prefix 不是原来那一句']
  }
  if (!bad.some(([at]) => at === 'T2 系统提示词')) bad.push(line(system, '系统提示词'))
  bad.push(line(standard, '预设 standard'))
  return bad.filter(Boolean)
}

const args = process.argv.slice(2)
if (args[0] === '--list') {
  for (const [name, [file, , , want]] of Object.entries(SAMPLES)) console.log(`${name}  改 ${file}，应当报出 ${want.join('、')}`)
  process.exit(0)
}
const only = args[0] === '--break' ? args[1] : null
if ((args[0] === '--break' && !SAMPLES[only]) || (args.length && !['--break', '--only'].includes(args[0]))) {
  console.error(`看不懂：${args.join(' ')}。用法见 scripts/check-dsh.mjs 开头，样本有 ${Object.keys(SAMPLES).join('、')}`)
  process.exit(2)
}

install()
const names = only ? [only] : args[0] === '--only' ? [null] : [null, ...Object.keys(SAMPLES)]
let failed = false
const run = async (name) => {
  const found = await assembled(name && SAMPLES[name]).then(problems, (error) => [['没查成', error.message]])
  const what = found.map(([at, why]) => `${at}：${why}`).join('；')
  const caught = name && !only
  const right = caught ? JSON.stringify(found.map(([at]) => at)) === JSON.stringify(SAMPLES[name][3]) : !found.length
  if (!right) failed = true
  if (caught) console.log(`${right ? '通过' : '失败'} 改坏 ${name}：${what || '没查出来'}`)
  else console.log(right ? `通过 DSH ${DSH_VERSION}：四段六处和预设 standard 里的 T2 都认得出` : `失败 DSH ${DSH_VERSION}${name ? `（改坏 ${name}）` : ''}：${what}`)
}
// 一次最多同时起 3 个
const queue = [...names]
await Promise.all(Array.from({ length: 3 }, async () => {
  while (queue.length) await run(queue.shift())
}))
process.exit(failed ? 1 : 0)
