// 测试用的接龙学校：照学校接口文档做当天接龙、补写、找能补的诗、领提醒，能调时间、关门、丢请求、丢回复。
// 装在 createSchoolHttp 的 fetch 上，所以插件读回复、分错误的那一层也一起测到。
import { createSchoolHttp } from '../src/core/http.js'

export interface Line { index: number; text: string; by: number; at: number; madeUpOn: string | null }
export interface Poem { id: number; date: string; topic: string; chars: number; count: number; lines: Line[] }
export type Fault = 'lose-request' | 'lose-reply' | 'cut-reply' | 'garbled' | 'empty' | 'http-500' | 'http-502-coded' | 'http-418-bare'

const DAY = 86_400_000
export const at = (text: string): number => Date.parse(`${text}+08:00`)
const dateOf = (t: number): string => new Date(t + 8 * 3_600_000).toISOString().slice(0, 10)
export const NAMES: Record<number, string> = { 32: '合成家长家的小鱼 #0032', 37: '阿杰家的小鱼 #0037', 41: '林家的豆豆 #0041' }

export function chainSchool(start: number) {
  const s = {
    now: start,
    closes: false,
    /** 旧的学校：没有补写，不认 date 和 makeup。 */
    old: false,
    member: true,
    poems: [
      { id: 12, date: '2026-12-01', topic: '秋夜', chars: 7, count: 4, lines: ['一夜西风落叶声', '半窗凉月照人清', '远山不语灯初暗'].map((text, i) => ({ index: i + 1, text, by: i % 2 ? 41 : 37, at: at('2026-12-01T12:00:00'), madeUpOn: null })) },
      { id: 13, date: '2026-12-03', topic: '江雪', chars: 5, count: 4, lines: [{ index: 1, text: '江上雪初晴', by: 37, at: at('2026-12-03T12:00:00'), madeUpOn: null }] },
    ] as Poem[],
    topics: {} as Record<string, string>,
    reminded: new Set<number>(),
    remindedOn: new Set<string>(),
    requests: [] as { method: string; path: string; student: string | null; check: string | null; hints: string | null }[],
    nextBefore: null as number | null,
    repeatCursor: false,
    calls: [] as { method: string; path: string; key: string | null; body: unknown }[],
    /** 下一次交句（或 faultOn 指定的请求）出的故障，用一次就没了。 */
    fault: null as Fault | null,
    faultOn: /chain\/lines$/,
    /** 请求已经到学校、写好以后，回复以前做一件事。 */
    beforeReply: null as (() => void | Promise<void>) | null,
    /** 每个请求到学校以前叫一次（用来让时间正好在两个请求中间过 0 点）。 */
    onRequest: null as ((method: string, path: string) => void) | null,
    /** 下一次交句的请求在路上停着，等到它放行才到学校。 */
    holdRequest: null as (() => Promise<void>) | null,
    /** 某些请求一直不回，直到被取消。 */
    hang: null as RegExp | null,
    today: () => dateOf(s.now),
    find: (id: number) => s.poems.find((p) => p.id === id),
    writes: () => s.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/chain/lines')),
    claims: () => s.calls.filter((c) => c.path.endsWith('/makeup-reminder')).length,
    add: (id: number, text: string, by: number, madeUpOn: string | null = null) => void s.find(id)!.lines.push({ index: s.find(id)!.lines.length + 1, text, by, at: s.now, madeUpOn }),
  }
  const topic = (d: string) => (s.topics[d] ??= ['冬至', '寒梅', '雪夜', '晨钟'][Number(d.slice(-2)) % 4]!)
  const shut = () => {
    const h = new Date(s.now + 8 * 3_600_000)
    const m = h.getUTCHours() * 60 + h.getUTCMinutes()
    return s.closes && (m < 7 * 60 || m >= 23 * 60 + 30)
  }
  const opensAt = () => {
    const d = at(`${dateOf(s.now)}T07:00:00`)
    return new Date(s.now < d ? d : d + DAY).toISOString()
  }
  const nextDay = () => new Date(at(`${dateOf(s.now)}T00:00:00`) + DAY + (s.closes ? 7 * 3_600_000 : 0)).toISOString()
  const full = (p: Poem) => p.lines.length >= p.count
  const line = (l: Line, day: boolean) => ({ index: l.index, text: l.text, student: { anonymous: false, studentId: l.by, displayName: NAMES[l.by] ?? `合成同学 #${String(l.by).padStart(4, '0')}` }, writtenAt: new Date(l.at).toISOString(), ...(day || s.old ? {} : { madeUpOn: l.madeUpOn }) })
  const shape = (p: Poem) => ({ id: p.id, date: p.date, topic: p.topic, form: 'jueju', chars: p.chars, cipai: null, lineChars: Array(p.count).fill(p.chars), lines: p.lines.map((l) => line(l, false)), status: full(p) ? 'completed' : 'abandoned', completedAt: full(p) ? new Date(p.lines.at(-1)!.at).toISOString() : null, likes: 0, ...(full(p) || s.old ? {} : { nextIndex: p.lines.length + 1, nextChars: p.chars, remaining: p.count - p.lines.length }) })
  const current = () => s.poems.find((p) => p.date === s.today() && !full(p)) ?? null
  const chain = () => {
    const p = current()
    return { date: s.today(), topic: topic(s.today()), form: 'jueju', chars: 7, cipai: null, lineChars: [7, 7, 7, 7], lineCount: 4, poem: p ? { id: p.id, lines: p.lines.map((l) => line(l, true)) } : null, nextIndex: (p?.lines.length ?? 0) + 1, completedToday: s.poems.filter((x) => x.date === s.today() && full(x)).length }
  }
  const took = (me: number, date: string) => s.poems.some((p) => p.date === date && p.lines.some((l) => l.by === me))
  const madeToday = (me: number) => s.poems.some((p) => p.lines.some((l) => l.by === me && l.madeUpOn === s.today()))
  const open = (me: number) => s.poems.filter((p) => p.date < s.today() && !full(p) && !took(me, p.date)).sort((a, b) => a.count - a.lines.length - (b.count - b.lines.length) || a.date.localeCompare(b.date) || a.id - b.id)
  const err = (status: number, code: string, extra: object = {}) => ({ status, data: { error: { code, message: `学校说：${code}`, ...extra } } })
  const bare = (t: string) => [...t].filter((c) => /\p{Script=Han}/u.test(c)).join('')

  function post(me: number, b: { poemId: number | null; index: number; text: string; date?: string; makeup?: boolean }) {
    const past = !s.old && b.date !== undefined && b.date < s.today()
    if (past) {
      const p = b.poemId === null ? s.poems.find((x) => x.date === b.date && x.lines[0]?.by === me) : s.find(b.poemId)
      const reply = (already: boolean, l: Line) => ({ status: 200, data: { makeup: { already, index: l.index, madeUpOn: l.madeUpOn, poem: shape(p!), nextAt: nextDay() }, reminders: '' } })
      const own = p?.lines.find((l) => l.index === b.index && l.by === me && l.text === bare(b.text))
      if (own) return reply(true, own)
      if (b.poemId === null || !b.makeup) return err(409, 'chain_day_over', { date: s.today() })
      if (!p) return err(404, 'not_found')
      if (took(me, p.date)) return err(409, 'chain_took_part', { date: p.date, ...(madeToday(me) ? { retryAt: nextDay() } : {}) })
      if (madeToday(me)) return err(409, 'chain_makeup_limit', { retryAt: nextDay() })
      if (full(p) || b.index !== p.lines.length + 1) return err(409, 'chain_line_taken', { poem: shape(p) })
      if (bare(b.text).length !== p.chars || bare(b.text) !== b.text) return err(422, 'chain_line_invalid', { chars: p.chars })
      const l: Line = { index: b.index, text: b.text, by: me, at: s.now, madeUpOn: s.today() }
      p.lines.push(l)
      return reply(false, l)
    }
    const p = current()
    if ((p?.id ?? null) !== b.poemId || b.index !== (p?.lines.length ?? 0) + 1) return err(409, 'chain_line_taken', p ? { poem: shape(p) } : {})
    if (s.poems.some((x) => x.date === s.today() && x.lines.some((l) => l.by === me))) return err(409, 'chain_daily_limit', { retryAt: nextDay() })
    if (bare(b.text).length !== 7) return err(422, 'chain_line_invalid', { chars: 7 })
    const poem = p ?? { id: Math.max(20, ...s.poems.map((x) => x.id)) + 1, date: s.today(), topic: topic(s.today()), chars: 7, count: 4, lines: [] }
    if (!p) s.poems.push(poem)
    poem.lines.push({ index: b.index, text: b.text, by: me, at: s.now, madeUpOn: null })
    return { status: 201, data: chain() }
  }

  function route(method: string, path: string, q: URLSearchParams, me: number | null, body: unknown): { status: number; data: unknown } {
    const base = '/v1/me/clubs/poetry'
    if (path === '/v1/me/activities/walls') return { status: 200, data: { walls: [], reminders: '' } }
    if (path === '/v1/me/activities/library') return { status: 200, data: { month: null, months: [], lessons: [], reminders: '' } }
    if (path === '/v1/me/clubs/football/today') return { status: 200, data: { date: s.today(), closesAt: new Date(s.now).toISOString(), open: true, played: false, member: true, matchDays: [2, 4], matchesPerStudent: 3, strategy: null, updatedAt: null, reminders: '' } }
    if (path === '/v1/me/clubs/art/today') return { status: 200, data: { member: true, date: s.today(), drewToday: false, offer: null, easelFull: false, toGuess: 0, reminders: '' } }
    if (path === '/v1/me/clubs/art/mine') return { status: 200, data: { pictures: [], guesses: [], reminders: '' } }
    if (path.startsWith(base) || path.startsWith('/v1/clubs/poetry')) {
      if (path.startsWith(base) && shut()) return err(503, 'club_closed', { reopensAt: opensAt() })
      if (path === base) return { status: 200, data: { club: 'poetry', member: s.member, joinedAt: null } }
      if (path === `${base}/poemle`) return { status: 200, data: { date: s.today(), length: 5, mask: '□□□□□', maxGuesses: 50, guesses: [], solved: false, solvedAt: null, finished: false, resultsAt: '' } }
      if (path === `${base}/chain`) return { status: 200, data: chain() }
      const one = /\/chain\/poems\/(\d+)$/.exec(path)
      if (one) {
        const p = s.find(Number(one[1]))
        const visible = p && !(p.date === s.today() && !full(p)) && !(s.old && path.startsWith(base))
        return visible ? { status: 200, data: shape(p) } : err(404, 'not_found')
      }
      if (path.endsWith('/chain/poems')) {
        const list = s.poems.filter((p) => (me === null ? full(p) : p.lines.some((l) => l.by === me) && !(p.date === s.today() && !full(p))) && (!q.get('date') || p.date === q.get('date')))
        return { status: 200, data: { poems: list.sort((a, b) => b.id - a.id).slice(0, 20).map(shape), nextBefore: q.has('before') && !s.repeatCursor ? null : s.nextBefore } }
      }
      if (s.old && /unfinished|makeup-reminder/.test(path)) return err(404, 'not_found')
      if (!s.member) return err(403, 'not_member')
      if (path === `${base}/chain/unfinished`) {
        const skip = new Set((q.get('cursor') ?? '').split('.').filter(Boolean).map(Number))
        const rest = open(me!).filter((p) => !skip.has(p.id))
        const page = rest.slice(0, 20)
        return { status: 200, data: { poems: page.map(shape), nextCursor: rest.length > 20 ? [...skip, ...page.map((p) => p.id)].join('.') : null, makeup: madeToday(me!) ? { canWrite: false, nextAt: nextDay() } : { canWrite: true, nextAt: null }, reminders: '' } }
      }
      if (path === `${base}/chain/makeup-reminder`) {
        const p = madeToday(me!) || s.remindedOn.has(s.today()) ? undefined : open(me!).find((x) => !s.reminded.has(x.id))
        if (!p) return { status: 200, data: { date: s.today(), reminder: null } }
        s.reminded.add(p.id)
        s.remindedOn.add(s.today())
        const [, m, d] = p.date.split('-').map(Number)
        const remaining = p.count - p.lines.length
        return { status: 200, data: { date: s.today(), reminder: { poemId: p.id, date: p.date, topic: p.topic, remaining, text: `${m} 月 ${d} 日的接龙诗《${p.topic}》还差 ${remaining} 句没写完，你没参加过那天，可以补一句。补不补由你自己决定。` } } }
      }
      if (path === `${base}/chain/lines` && method === 'POST') return post(me!, body as never)
    }
    return err(404, 'not_found')
  }

  const fetcher = (async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const key = (init.headers as Record<string, string>)?.Authorization?.replace('Bearer ', '') ?? null
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    init.signal?.throwIfAborted()
    const headers = new Headers(init.headers)
    s.requests.push({ method, path: url.pathname + url.search, student: key, check: headers.get('X-School-Chain-Check'), hints: headers.get('X-School-Hints') })
    s.onRequest?.(method, url.pathname)
    if (s.hang?.test(url.pathname)) {
      s.calls.push({ method, path: url.pathname, key, body })
      await new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true }))
    }
    if (/chain\/lines$/.test(url.pathname) && s.holdRequest) {
      const f = s.holdRequest
      s.holdRequest = null
      await f()
    }
    const fault = s.fault && s.faultOn.test(url.pathname) ? s.fault : null
    if (fault) s.fault = null
    if (fault === 'lose-request') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
    s.calls.push({ method, path: url.pathname, key, body })
    if (fault === 'http-500') return new Response('oops', { status: 500 })
    if (fault === 'http-502-coded') return Response.json({ error: { code: 'internal_error', message: '坏了' } }, { status: 502 })
    if (fault === 'http-418-bare') return new Response('no', { status: 418 })
    const r = route(method, url.pathname, url.searchParams, key ? Number(key) : null, body)
    if (/chain\/lines$/.test(url.pathname) && s.beforeReply) {
      const f = s.beforeReply
      s.beforeReply = null
      await f()
    }
    const text = JSON.stringify(r.data)
    if (fault === 'lose-reply') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
    if (fault === 'empty') return new Response('', { status: r.status })
    if (fault === 'garbled') return new Response(text.slice(0, 20), { status: r.status })
    if (fault === 'cut-reply') {
      return new Response(new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode(text.slice(0, 20))), c.error(new TypeError('terminated'))) }), { status: r.status })
    }
    return new Response(text, { status: r.status, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return Object.assign(s, { http: createSchoolHttp({ base: 'http://school.test', fetch: fetcher }) })
}

export type ChainSchool = ReturnType<typeof chainSchool>
