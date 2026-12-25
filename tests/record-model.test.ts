// 真模型请求记录工具（e2e/record-model.mjs）：原样转发，只记请求体，密钥遮住。上游是假的，不连真实模型。
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error 测试环境的脚本是普通的 mjs，没有类型
import { maskKeys, startRecorder } from '../e2e/record-model.mjs'

const KEY = 'live/key+with=odd.chars-42'

describe('recording what is sent to the model', () => {
  let dir: string
  let upstream: Server
  let got: { method?: string; url?: string; headers: IncomingHttpHeaders; body: string }[]
  let proxy: { url: string; count: () => number; close: () => Promise<void> }
  let release: () => void
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sfb-record-'))
    got = []
    upstream = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      got.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('latin1') })
      if (req.url?.includes('refuse')) return void res.writeHead(401, { 'content-type': 'application/json', 'x-from': 'upstream' }).end('{"error":"no"}')
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: 第一段\n\n')
      release = () => void res.end('data: 第二段\n\n')
    })
    await new Promise<void>((ok) => upstream.listen(0, '127.0.0.1', ok))
    proxy = await startRecorder({ upstream: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/anthropic/`, dir })
  })
  afterEach(async () => {
    await proxy.close()
    upstream.closeAllConnections()
    await new Promise((ok) => upstream.close(ok))
    rmSync(dir, { recursive: true, force: true })
  })
  const files = () => readdirSync(dir).sort().map((f) => readFileSync(join(dir, f), 'utf8'))
  const send = (path: string, body: string | Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) => fetch(proxy.url + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': KEY, authorization: `Bearer ${KEY}`, ...headers }, body })

  it('forwards the request and streams the answer back as it comes', async () => {
    const body = JSON.stringify({ model: 'm', system: '你在上学。', messages: [{ role: 'user', content: '在吗' }], tools: [{ name: 'say' }] })
    const r = await send('/v1/messages?beta=true', body)
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('text/event-stream')
    const reader = r.body!.getReader()
    // 上游还没说完，第一段已经到了
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: 第一段\n\n')
    release()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: 第二段\n\n')
    expect(got[0]).toMatchObject({ method: 'POST', url: '/anthropic/v1/messages?beta=true' })
    expect(Buffer.from(got[0]!.body, 'latin1').toString('utf8')).toBe(body)
    expect(got[0]!.headers).toMatchObject({ 'x-api-key': KEY, authorization: `Bearer ${KEY}` })
    // 记下的就是请求体，别的什么都没有
    expect(files().map((f) => JSON.parse(f))).toEqual([JSON.parse(body)])
  })

  it('masks a key wherever it appears in the body, and never writes a header, a query or the answer', async () => {
    const r = await send('/refuse?key=query-secret-77', JSON.stringify({ messages: [{ content: `我的钥匙是 ${KEY}，还有 query-secret-77 和 sk-abcdefghijklmnop1234` }], metadata: { apiKey: 'short', max_tokens: 5 } }), { 'x-odd-secret': 'header-secret-99' })
    expect([r.status, r.headers.get('x-from'), await r.text()]).toEqual([401, 'upstream', '{"error":"no"}'])
    // 发出去的不改
    expect(Buffer.from(got[0]!.body, 'latin1').toString('utf8')).toContain(KEY)
    const [text] = files()
    for (const x of [KEY, 'query-secret-77', 'header-secret-99', 'sk-abc', 'short', 'x-api-key', 'refuse', 'error']) expect(text).not.toContain(x)
    expect(JSON.parse(text!)).toEqual({ messages: [{ content: '我的钥匙是 <密钥>，还有 <密钥> 和 <密钥>' }], metadata: { apiKey: '<密钥>', max_tokens: 5 } })
  })

  it('reads a compressed body, and writes nothing of a body it cannot read', async () => {
    await send('/refuse', new Uint8Array(gzipSync(JSON.stringify({ a: KEY }))), { 'content-encoding': 'gzip' })
    await send('/refuse', `不是 JSON ${KEY}`)
    await fetch(`${proxy.url}/refuse`)
    const [first, second, ...more] = files()
    expect(JSON.parse(first!)).toEqual({ a: '<密钥>' })
    expect(second).toContain('没有记下')
    expect(second).not.toContain(KEY)
    expect(more).toEqual([])
    expect(proxy.count()).toBe(2)
  })

  it('answers 502 without details when the model cannot be reached', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const other = await startRecorder({ upstream: 'http://127.0.0.1:1/x', dir })
    const r = await fetch(`${other.url}/v1?key=query-secret-77`, { method: 'POST', body: '{}' })
    expect(r.status).toBe(502)
    expect(await r.text()).not.toContain('query-secret')
    expect(JSON.stringify(error.mock.calls)).not.toContain('query-secret')
    await other.close()
    error.mockRestore()
  })

  it('knows a key by the name of the field or by its look, and leaves ordinary text alone', () => {
    const body = { access_token: 'x', clientSecret: 'y', password: 'z', tokens: 3, max_tokens: 4, tool: 'token_count', note: 'Bearer abcdefgh12345 eyJhbGciOiJI.eyJzdWIiOiIx.sig', persona: '她最喜欢 sk-ate 和秘密花园' }
    expect(maskKeys(body)).toEqual({ ...body, access_token: '<密钥>', clientSecret: '<密钥>', password: '<密钥>', note: 'Bearer <密钥> <密钥>' })
  })
})
