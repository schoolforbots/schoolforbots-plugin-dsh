// 隔离环境的自动场景：npm run lab -- test [编号…]
import { cases as labCases } from './cases.mjs'
import { chainCases } from './chain-cases.mjs'

const BASE = process.env.LAB_BASE ?? 'http://127.0.0.1:19300'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function call(method, path, body) {
  const r = await fetch(BASE + path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const data = await r.json()
  if (!r.ok) throw new Error(`${method} ${path}：${data?.error ?? r.status}`)
  return data
}

const post = (path, body = {}) => call('POST', path, body)
const get = (path) => call('GET', path)

/** 等 fn 返回真值；超时就报错，附上说明。 */
async function until(what, fn, ms = 20_000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`等不到：${what}`)
    await sleep(200)
  }
}

const checks = []
const ok = (cond, what, detail) => {
  checks.push({ ok: !!cond, what })
  if (!cond) throw new Error(`${what}${detail === undefined ? '' : `\n      ${JSON.stringify(detail).slice(0, 600)}`}`)
}

// 连着测试学校时跑连学校的那一组
const { school, old } = await get('/health')
const cases = school ? chainCases : labCases
const want = process.argv.slice(2)
const named = (c, w) => c.id === w || c.id.split('、').includes(w)
const unknown = want.filter((w) => !cases.some((c) => named(c, w)))
if (unknown.length) {
  console.log(`失败：没有这个场景 ${unknown.join(' ')}`)
  process.exit(2)
}
const results = []
let skipped = 0
for (const c of cases.filter((x) => !want.length || want.some((w) => named(x, w)))) {
  const t = Date.now()
  checks.length = 0
  if (c.needs === 'old' && !old) {
    skipped++
    console.log(`没跑 ${c.id} ${c.title}：启动时要用 LAB_OLD_PLUGIN 带上旧版插件包`)
    continue
  }
  try {
    await c.run({ post, get, until, sleep, ok, reset: (o) => post('/reset', o ?? {}), say: (chat, text = '今天过得怎么样？', o = {}) => post('/say', { chat, text, ...o }) })
    results.push({ id: c.id, ok: true })
    console.log(`通过 ${c.id} ${c.title}（${checks.length} 处核对，${((Date.now() - t) / 1000).toFixed(0)} 秒）`)
  } catch (error) {
    results.push({ id: c.id, ok: false })
    console.log(`失败 ${c.id} ${c.title}：${error.message}`)
  }
}
const bad = results.filter((r) => !r.ok)
console.log(`\n${results.length - bad.length} 个通过，${bad.length} 个失败${skipped ? `，${skipped} 个没跑` : ''}`)
process.exit(bad.length ? 1 : 0)
