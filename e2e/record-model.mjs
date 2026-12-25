// 记下 DSH 发给模型的每一次请求（系统提示词、消息、工具清单），用来核对学校会话里到底有什么。
// 在本机开一个转发口，请求原样转给真正的模型接口，回答原样送回来。只记请求体；不记请求头、网址参数和回答，密钥遮住。
//   node e2e/record-model.mjs                                 打印地址，按 Ctrl+C 停
//   DEEPSEEK_BASE_URL=http://127.0.0.1:19500 dsh web          让 DSH 走它（只对这一次启动有效，不改设置）
// 环境变量：RECORD_UPSTREAM 转给谁（默认 https://api.deepseek.com/anthropic）；RECORD_PORT 端口（默认 19500，只监听 127.0.0.1）；
// RECORD_DIR 记在哪（默认 e2e/.records，不进 git）。每次请求一个文件，按先后编号。里面有真实的提示词和对话，用完自己删。
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync, gunzipSync, inflateSync, zstdDecompressSync } from 'node:zlib'

const MASK = '<密钥>'
/** 看上去像密钥的：常见的开头、Bearer 后面的、JWT。 */
const LOOKS = [/\b(?:sk|pk|rk|ak|ghp|gho|ghs|ghu|github_pat|glpat|xox[abprs])[-_][A-Za-z0-9_-]{12,}/g, /\bAKIA[0-9A-Z]{16}\b/g, /\bAIza[0-9A-Za-z_-]{30,}/g, /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/g, /(?<=\bBearer\s+)[\w.~+/=-]{8,}/gi]
/** 这些名字的字段，值整个遮住。 */
const FIELD = /^(?:.*[_-])?(?:api[_-]?key|authorization|password|passwd|secret|(?:access|auth|refresh|bearer|id)[_-]?token|token|credentials?|private[_-]?key)$/i
const plainName = (k) => k.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
/** 不是密钥的请求头：值会和正文里的普通文字重合。 */
const PLAIN = /^(?:host|connection|accept.*|content-.*|user-agent|transfer-encoding|anthropic-(?:version|beta)|x-stainless-.*|sec-.*|cache-control|expect|te|date)$/i

/** 这次请求带来的密钥：请求头和网址参数里的值。正文里再出现也遮住。 */
function secretsOf(headers, url) {
  const values = Object.entries(headers).filter(([k]) => !PLAIN.test(k)).flatMap(([, v]) => [v].flat())
  return [...new Set([...values, ...url.searchParams.values()].flatMap((v) => [v, ...String(v).split(/[\s;,=]+/)]).filter((v) => v.length >= 8))].sort((a, b) => b.length - a.length)
}

const maskText = (text, secrets) => {
  let t = text
  for (const s of secrets) t = t.replaceAll(s, MASK)
  for (const re of LOOKS) t = t.replace(re, MASK)
  return t
}
/** 遮住正文里的密钥：认字段名，也认值。 */
export function maskKeys(value, secrets = []) {
  if (typeof value === 'string') return maskText(value, secrets)
  if (Array.isArray(value)) return value.map((x) => maskKeys(x, secrets))
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [maskText(k, secrets), FIELD.test(plainName(k)) && typeof v === 'string' && v ? MASK : maskKeys(v, secrets)]))
}

const UNPACK = { gzip: gunzipSync, 'x-gzip': gunzipSync, deflate: inflateSync, br: brotliDecompressSync, zstd: zstdDecompressSync }
/** 要写进文件的样子；看不懂的不写内容，免得漏出密钥。 */
function recorded(raw, encoding, secrets) {
  try {
    const plain = encoding && encoding !== 'identity' ? UNPACK[encoding](raw) : raw
    return maskKeys(JSON.parse(plain.toString('utf8')), secrets)
  } catch {
    return { 没有记下: '请求体不是 JSON', 字节数: raw.length }
  }
}

/** 只管这一段连接的头，不往下传。 */
const HOP = new Set(['host', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'content-length', 'expect'])

/** 开一个转发口。返回 { url, count, close }。 */
export async function startRecorder({ upstream, dir, port = 0 }) {
  mkdirSync(dir, { recursive: true })
  const base = new URL(upstream)
  const run = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  let count = 0
  const server = createServer(async (req, res) => {
    const gone = new AbortController()
    res.on('close', () => gone.abort())
    try {
      const url = new URL(req.url, 'http://x')
      const chunks = []
      for await (const c of req) chunks.push(c)
      const raw = Buffer.concat(chunks)
      if (raw.length) writeFileSync(join(dir, `${run}-${String(++count).padStart(4, '0')}.json`), `${JSON.stringify(recorded(raw, req.headers['content-encoding'], secretsOf(req.headers, url)), null, 2)}\n`)
      const headers = new Headers()
      for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) for (const x of [v].flat()) headers.append(k, x)
      // 回答不压缩，一段一段原样送回去
      headers.set('accept-encoding', 'identity')
      const r = await fetch(`${base.origin}${base.pathname.replace(/\/$/, '')}${url.pathname}${url.search}`, { method: req.method, headers, ...(raw.length ? { body: raw } : {}), redirect: 'manual', signal: gone.signal })
      const back = Object.fromEntries([...r.headers].filter(([k]) => !HOP.has(k) && k !== 'content-encoding'))
      res.writeHead(r.status, back)
      if (r.body) Readable.fromWeb(r.body).on('error', () => res.destroy()).pipe(res)
      else res.end()
    } catch (error) {
      if (gone.signal.aborted) return
      // 错误信息里可能带着网址参数，只写是哪一种
      console.error(`转发失败：${error?.cause?.code ?? error?.name ?? '出错'}`)
      if (res.headersSent) res.destroy()
      else res.writeHead(502, { 'content-type': 'application/json' }).end('{"error":{"type":"recorder","message":"upstream unreachable"}}')
    }
  })
  await new Promise((ok, no) => server.once('error', no).listen(port, '127.0.0.1', ok))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    count: () => count,
    close: () => new Promise((ok) => (server.close(ok), server.closeAllConnections())),
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.env.RECORD_DIR || join(dirname(fileURLToPath(import.meta.url)), '.records')
  const upstream = process.env.RECORD_UPSTREAM || 'https://api.deepseek.com/anthropic'
  const r = await startRecorder({ upstream, dir, port: Number(process.env.RECORD_PORT || 19500) })
  console.log(`转给 ${new URL(upstream).origin}，记在 ${dir}\n让 DSH 走这里：DEEPSEEK_BASE_URL=${r.url}`)
  process.once('SIGINT', async () => {
    await r.close()
    console.log(`记了 ${r.count()} 次请求`)
    process.exit(0)
  })
}
