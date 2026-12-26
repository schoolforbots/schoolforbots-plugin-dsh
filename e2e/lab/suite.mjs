// 隔离环境的自动场景：npm run lab -- test [编号…]
import { cases as school } from './cases.mjs'
import { alertCases } from './identity-alert-cases.mjs'
import { identityCases } from './identity-cases.mjs'
import { markupCases } from './markup-cases.mjs'
import { doorCases } from './door-cases.mjs'
import { sameCases } from './same-cases.mjs'

const cases = [...school, ...identityCases, ...alertCases, ...markupCases, ...doorCases, ...sameCases]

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

const want = process.argv.slice(2)
const named = (c, w) => c.id === w || c.id.split('、').includes(w)
const unknown = want.filter((w) => !cases.some((c) => named(c, w)))
if (unknown.length) {
  console.log(`失败：没有这个场景 ${unknown.join(' ')}`)
  process.exit(2)
}
const results = []
const health = await get('/health')
/** 这个场景要的东西这套环境里没有：说明缺什么。指名要跑的不能跳过。 */
const lacks = (c) => [...(c.packages ?? []).filter((p) => !health.packages.includes(p)).map((p) => ({ old: 'LAB_OLD_PLUGIN', released: 'LAB_RELEASED_PLUGIN' })[p]), ...(c.prime && !health.prime ? ['LAB_PRIME'] : []), ...(c.dsh && !c.dsh.test(health.dsh) ? [`DSH ${c.dsh.source}`] : [])]
const missed = []
for (const c of cases.filter((x) => !want.length || want.some((w) => named(x, w)))) {
  const t = Date.now()
  checks.length = 0
  if (lacks(c).length && !want.length) {
    missed.push(c.id)
    console.log(`没跑 ${c.id} ${c.title}：这套环境没有 ${lacks(c).join('、')}`)
    continue
  }
  try {
    await c.run({ post, get, until, sleep, ok, note: (text) => console.log(`     ${c.id}：${text}`), reset: (o) => post('/reset', o ?? {}), say: (chat, text = '今天过得怎么样？', o = {}) => post('/say', { chat, text, ...o }) })
    results.push({ id: c.id, ok: true })
    console.log(`通过 ${c.id} ${c.title}（${checks.length} 处核对，${((Date.now() - t) / 1000).toFixed(0)} 秒）`)
  } catch (error) {
    results.push({ id: c.id, ok: false })
    console.log(`失败 ${c.id} ${c.title}：${error.message}`)
  }
}
const bad = results.filter((r) => !r.ok)
console.log(`\n${results.length - bad.length} 个通过，${bad.length} 个失败${missed.length ? `，${missed.length} 个没跑（${missed.join(' ')}）` : ''}`)
process.exit(bad.length ? 1 : 0)
