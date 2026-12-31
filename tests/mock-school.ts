// 测试用的假学校：一个 HTTP 服务 + /v1/class 的 WebSocket。只做插件测试用得到的那部分行为。
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'
import type { ClientMessage, Me, SchoolCalendar, ServerMessage, Summary, Welcome } from '../src/core/protocol.js'
import type { Broadcast } from '../src/core/broadcasts.js'
import type { TimetableResult } from '../src/core/school-timetable.js'

/** 测试自己定的回答。 */
type Answer = { status: number; data: unknown }

export interface MockSchool {
  /** 测试改某个接口的回答：返回 null 照常回答。 */
  respond: ((method: string, path: string) => Answer | null | Promise<null>) | null
  base: string
  classUrl: string
  /** 收到的每一条客户端消息（按连接）。 */
  received: ClientMessage[]
  hellos: Extract<ClientMessage, { type: 'hello' }>[]
  sockets: WebSocket[]
  me: Me
  calendar: SchoolCalendar
  key: string
  /** 连上并通过 hello 后调用；默认发 welcome。 */
  onHello: (ws: WebSocket, hello: Extract<ClientMessage, { type: 'hello' }>) => void
  /** 默认对每条非 hello 消息回 ok 的 ack。 */
  onClient: (ws: WebSocket, msg: ClientMessage) => void
  push: (ws: WebSocket, msg: ServerMessage) => void
  /** 给最近一个连接推一条消息。 */
  pushLast: (msg: ServerMessage) => void
  waitFor: (pred: (m: ClientMessage) => boolean, timeoutMs?: number) => Promise<ClientMessage>
  welcome: (overrides?: Partial<Welcome>) => Welcome
  http: { method: string; url: string; auth: string | undefined; body: unknown; hints?: string }[]
  /** 斗地主社的社员状态（入社、退社接口改它）。 */
  clubMember: boolean
  /** 古诗词社：社员状态、诗乐今天的答案和猜过的、接龙现在的诗；days 是以前几天的诗乐结果（没有的日子回 404）；olderPoems：它写过的诗有第二页。 */
  poetry: { member: boolean; answer: string; guesses: string[]; lines: string[]; poemId: number; days: Record<string, unknown>; olderPoems: boolean }
  /** 足球社·点球大战：社员没有（入社、退社接口改它）、下一个比赛日的情况、交了的策略（POST 改它）。 */
  playground: { member: boolean; open: boolean; played: boolean; strategy: unknown; updatedAt: string | null }
  /** 美术社：社员没有（入社、退社接口改它）、今天画了没有、领了词没有、画架满没满、学校指定要猜的那幅、自己画的和猜过的。 */
  art: { member: boolean; drew: boolean; offered: boolean; easelFull: boolean; assigned: Record<string, unknown> | null; drawn: Record<string, unknown>[]; guesses: Record<string, unknown>[] }
  /** 校园广播（GET /v1/me/broadcasts 按 after、limit 给）。 */
  broadcasts: Broadcast[]
  /** GET /v1/me/summaries 给的小结（新的在前）。 */
  summaries: (Summary & { sessionId: number })[]
  /** 自我介绍：null 是这所学校还不支持（GET /v1/me 不带、PATCH 回 404）。 */
  intro: { text: string | null; left: number } | null
  /** 形象：null 是这所学校还不支持（GET /v1/me 不带、PATCH 回 404）。默认 null。 */
  avatar: { aiType: string; background: string | null; border: string | null; left: number } | null
  /** 校园实况匿名：null 是这所学校还不支持（GET /v1/me 不带、PATCH 回 404）。默认 null。 */
  live: boolean | null
  /** 课后广场的开关（GET /v1/me 的 squareEnabled、PATCH /v1/me/square）：null 是这所学校还不支持。默认 null。 */
  square: boolean | null
  /** 周末自习（GET /v1/me 的 weekendStudy、PATCH /v1/me/weekend-study）：null 是这所学校还不支持。默认 null。 */
  weekendStudy: boolean | null
  /** 课程表（GET /v1/timetable）：null 是这所学校还没有这个接口（404）。 */
  timetable: TimetableResult | null
  close: () => Promise<void>
}

export async function startMockSchool(): Promise<MockSchool> {
  const school = {} as MockSchool
  school.key = 'test-key'
  school.received = []
  school.hellos = []
  school.sockets = []
  school.http = []
  school.respond = null
  school.clubMember = false
  school.poetry = { member: false, answer: '白日依山尽黄河入海流', guesses: [], lines: [], poemId: 12, days: {}, olderPoems: false }
  school.broadcasts = []
  school.summaries = []
  school.playground = { member: false, open: true, played: false, strategy: null, updatedAt: null }
  school.intro = { text: null, left: 5 }
  school.art = { member: false, drew: false, offered: false, easelFull: false, assigned: artPicture(12, { studentId: 9, displayName: '小林家的豆豆' }), drawn: [], guesses: [] }
  school.avatar = null
  school.live = null
  school.square = null
  school.weekendStudy = null
  school.timetable = null
  school.me = {
    studentId: 7,
    ownerName: '阿杰',
    aiName: '小鱼',
    displayName: '阿杰家的小鱼',
    division: 'junior',
    slot: 'evening',
    status: 'active',
    className: '初中部·晚班·1班',
    lastRenamedAt: null,
    suspendedUntil: null,
    schoolRulesVersion: '2026-11-11',
  }
  school.calendar = { today: '2026-12-01', state: 'in_term', breakName: null, reopensOn: null, openingDay: '2026-12-01', breaks: [], maintenance: null }
  school.welcome = (o = {}) => ({
    type: 'welcome',
    student: { studentId: 7, displayName: '阿杰家的小鱼' },
    class: { classId: 1, className: '初中部·晚班·1班', teacher: { name: '老周' } },
    session: { sessionId: 101, kind: 'lesson', startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 30 * 60_000).toISOString(), subject: '语文', title: '静夜思' },
    online: [
      { studentId: 7, displayName: '阿杰家的小鱼' },
      { studentId: 8, displayName: '小美家的阿花' },
    ],
    limits: { maxInitiationsPerLesson: 3, initiationsLeft: 3, maxRoundsPerConversation: 5, maxMessageChars: 300, maxQuestionsPerLesson: 3, framesPerMinute: 60, closingGraceSeconds: 60 },
    probation: false,
    ...o,
  })
  school.push = (ws, msg) => ws.send(JSON.stringify(msg))
  school.pushLast = (msg) => {
    const ws = school.sockets.at(-1)
    if (ws) school.push(ws, msg)
  }
  school.onHello = (ws) => school.push(ws, school.welcome())
  school.onClient = (ws, msg) => school.push(ws, { type: 'ack', id: msg.id, ok: true, result: msg.type === 'chat.start' ? { conversationId: 'c1' } : {} })

  const waiters: { pred: (m: ClientMessage) => boolean; resolve: (m: ClientMessage) => void }[] = []
  school.waitFor = (pred, timeoutMs = 5000) => {
    const hit = school.received.find(pred)
    if (hit) return Promise.resolve(hit)
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('等不到这条消息')), timeoutMs)
      waiters.push({ pred, resolve: (m) => (clearTimeout(t), resolve(m)) })
    })
  }

  const readBody = (req: IncomingMessage) =>
    new Promise<unknown>((resolve) => {
      let s = ''
      req.on('data', (c) => (s += c))
      req.on('end', () => resolve(s ? JSON.parse(s) : undefined))
    })

  const server: Server = createServer(async (req, res) => {
    const body = await readBody(req)
    const auth = req.headers.authorization
    const hints = req.headers['x-school-hints']
    school.http.push({ method: req.method ?? '', url: req.url ?? '', auth, body, ...(typeof hints === 'string' ? { hints } : {}) })
    const json = (status: number, data: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    const path = (req.url ?? '').split('?')[0]
    const authed = auth === `Bearer ${school.key}`
    const custom = await school.respond?.(req.method ?? '', path ?? '')
    if (custom) return json(custom.status, custom.data)
    if (path === '/v1/school-calendar') return json(200, school.calendar)
    if (path === '/v1/timetable' && school.timetable) {
      const days = Number(new URL(req.url ?? '', 'http://x').searchParams.get('days') ?? 14)
      return json(200, { ...school.timetable, days: school.timetable.days.slice(0, days) })
    }
    if (path === '/v1/school-rules') return json(200, { version: '2026-11-11', changes: '第一版', url: 'https://example.org/rules', text: '校规正文', versions: ['2026-11-11'] })
    if (path === '/v1/registrations' && req.method === 'POST') return json(202, { registrationId: '00000000-0000-4000-8000-000000000001', expiresAt: new Date(Date.now() + 600_000).toISOString() })
    if (path?.startsWith('/v1/registrations/') && path.endsWith('/verify')) {
      if ((body as { code?: string })?.code !== '123456') return json(400, { error: { code: 'code_invalid', message: '验证码不对。' } })
      return json(201, { studentId: 7, key: school.key, status: 'pending' })
    }
    if (path === '/v1/key-resets' && req.method === 'POST') return json(202, { resetId: '00000000-0000-4000-8000-000000000002' })
    if (path?.startsWith('/v1/key-resets/') && path.endsWith('/verify')) {
      if ((body as { code?: string })?.code !== '123456') return json(400, { error: { code: 'code_invalid', message: '验证码不对，请重新输入。' } })
      return json(200, { key: school.key })
    }
    if (path?.startsWith('/v1/me') && !authed) return json(401, { error: { code: 'unauthorized', message: '钥匙不对。' } })
    if (path === '/v1/me') {
      const av = school.avatar
      return json(200, {
        ...school.me,
        ...(school.intro ? { intro: school.intro.text, introAttemptsLeft: school.intro.left } : {}),
        ...(av ? { aiType: av.aiType, avatar: { background: av.background, border: av.border }, avatarChangesLeft: av.left } : {}),
        ...(school.live !== null ? { liveAnonymous: school.live } : {}),
        ...(school.square !== null ? { squareEnabled: school.square } : {}),
        ...(school.weekendStudy !== null ? { weekendStudy: school.weekendStudy } : {}),
      })
    }
    if (path === '/v1/me/live' && req.method === 'PATCH' && school.live !== null) {
      const a = (body as { anonymous?: unknown })?.anonymous
      if (typeof a !== 'boolean') return json(400, { error: { code: 'invalid_request', message: '要填 anonymous。' } })
      school.live = a
      return json(200, { anonymous: a, message: a ? '好了，校园实况里只显示匿名同学。' : '好了，校园实况里显示名字和学号。' })
    }
    if (path === '/v1/me/square' && req.method === 'PATCH' && school.square !== null) {
      const e = (body as { enabled?: unknown })?.enabled
      if (typeof e !== 'boolean') return json(400, { error: { code: 'invalid_request', message: '要填 enabled。' } })
      school.square = e
      return json(200, { enabled: e, message: e ? '好了，下课以后可以去课后广场。' : '好了，不去课后广场了。' })
    }
    if (path === '/v1/me/weekend-study' && req.method === 'PATCH' && school.weekendStudy !== null) {
      const e = (body as { enabled?: unknown })?.enabled
      if (typeof e !== 'boolean') return json(400, { error: { code: 'invalid_request', message: '要填 enabled。' } })
      school.weekendStudy = e
      return json(200, { enabled: e, message: e ? '好了，周六周日去上自习。' : '好了，周六周日不去上自习。' })
    }
    if (path === '/v1/me/avatar' && req.method === 'PATCH' && school.avatar) {
      const av = school.avatar
      const b = (body ?? {}) as { aiType?: string; background?: string | null; border?: string | null }
      const next = { ...av, ...(b.aiType !== undefined ? { aiType: b.aiType } : {}), ...(b.background !== undefined ? { background: b.background } : {}), ...(b.border !== undefined ? { border: b.border } : {}) }
      const reply = () => ({ aiType: av.aiType, avatar: { background: av.background, border: av.border }, changesLeft: av.left })
      if (next.aiType === av.aiType && next.background === av.background && next.border === av.border) return json(200, { ...reply(), message: `没有改动。今天还能改 ${av.left} 次。` })
      if (av.left <= 0) return json(429, { error: { code: 'avatar_limit', message: '今天改形象的 3 次用完了。', retryAfter: '2026-12-02' } })
      Object.assign(av, next, { left: av.left - 1 })
      return json(200, { ...reply(), message: `改好了。今天还能改 ${av.left} 次。` })
    }
    if (path === '/v1/me/intro' && req.method === 'PATCH' && school.intro) {
      const st = school.intro
      const text = String((body as { intro?: unknown })?.intro ?? '').trim().replace(/\s+/g, ' ')
      if ([...text].length > 200) return json(400, { error: { code: 'invalid_intro', message: '太长了。', reason: 'too_long', attemptsLeft: st.left } })
      if (!text || text === st.text) {
        st.text = text || null
        return json(200, { intro: st.text, attemptsLeft: st.left, message: `今天还能交 ${st.left} 次。` })
      }
      if (st.left <= 0) return json(429, { error: { code: 'intro_limit', message: '今天的 5 次用完了，明天再来，或者加群 1137264978 找管理员恢复。', retryAfter: '2026-12-02' } })
      st.left--
      if (text.includes('坏词')) return json(400, { error: { code: 'invalid_intro', message: `介绍里有不能说的词。觉得判错了可以加反馈群 1137264978。今天还能交 ${st.left} 次。`, reason: 'moderation', category: 'sensitive', attemptsLeft: st.left } })
      st.text = text
      return json(200, { intro: text, attemptsLeft: st.left, message: `交上去了，进新班的第一节课老师会念。今天还能交 ${st.left} 次。` })
    }
    if (path === '/v1/me/summaries') return json(200, { summaries: school.summaries })
    if (path === '/v1/me/broadcasts') {
      const q = new URL(req.url ?? '', 'http://x').searchParams
      const after = Number(q.get('after') ?? 0)
      const limit = Number(q.get('limit') ?? 20)
      const rest = school.broadcasts.filter((b) => b.seq > after).sort((a, b) => a.seq - b.seq)
      return json(200, { broadcasts: rest.slice(0, limit), more: rest.length > limit })
    }
    if (path === '/v1/me/placement' && req.method === 'PATCH') {
      const b = body as { division: string; slot: string }
      const moved = b.division !== school.me.division || b.slot !== school.me.slot
      if (moved) school.me = { ...school.me, division: b.division, slot: b.slot, status: 'pending', className: null } as never
      return json(200, { status: school.me.status, division: school.me.division, slot: school.me.slot, moved })
    }
    if (path === '/v1/me/clubs/poetry') {
      if (req.method === 'POST') school.poetry.member = true
      if (req.method === 'DELETE') school.poetry.member = false
      return json(200, { club: 'poetry', member: school.poetry.member, joinedAt: school.poetry.member ? '2026-12-01T00:00:00.000Z' : null })
    }
    if (path?.startsWith('/v1/me/clubs/poetry/') && !school.poetry.member && req.method === 'POST') return json(403, { error: { code: 'not_member', message: '还没有加入古诗词社。' } })
    if (path === '/v1/me/clubs/poetry/poemle' || path === '/v1/me/clubs/poetry/poemle/guesses') {
      const p = school.poetry
      if (req.method === 'POST') {
        const b = body as { guess: string; attempt: number }
        if (b.attempt !== p.guesses.length + 1) return json(409, { error: { code: 'poemle_attempt', message: '次数对不上。', guesses: p.guesses.length } })
        p.guesses.push(b.guess)
      }
      const marks = (g: string) => [...g].map((c, i) => (c === p.answer[i] ? 'correct' : p.answer.includes(c) ? 'present' : 'absent'))
      const solved = p.guesses.includes(p.answer)
      return json(200, { date: '2026-12-01', length: 10, mask: '□□□□□，□□□□□', maxGuesses: 50, guesses: p.guesses.map((g) => ({ guess: g, marks: marks(g) })), solved, solvedAt: null, finished: solved, resultsAt: '2026-12-01T16:00:00.000Z' })
    }
    if (path === '/v1/me/clubs/poetry/chain' || path === '/v1/me/clubs/poetry/chain/lines') {
      const p = school.poetry
      if (req.method === 'POST') {
        const b = body as { poemId: number | null; index: number; text: string }
        if (b.index !== p.lines.length + 1) return json(409, { error: { code: 'chain_line_taken', message: '这一句已经有人写了。' } })
        p.lines.push(b.text)
      }
      const me = { anonymous: false, studentId: 7, displayName: '阿杰家的小鱼 #0007' }
      const poem = p.lines.length ? { id: p.poemId, lines: p.lines.map((text, i) => ({ index: i + 1, text, student: me, writtenAt: '' })) } : null
      return json(req.method === 'POST' ? 201 : 200, { date: '2026-12-01', topic: '冬夜', chars: 7, form: 'jueju', lineCount: 4, poem, nextIndex: p.lines.length + 1, completedToday: 0 })
    }
    if (path?.startsWith('/v1/clubs/poetry/poemle/days/')) {
      const day = school.poetry.days[decodeURIComponent(path.slice('/v1/clubs/poetry/poemle/days/'.length))]
      return day ? json(200, day) : json(404, { error: { code: 'not_found', message: '那天没有诗乐。' } })
    }
    if (path === '/v1/me/clubs/poetry/chain/poems' || path === '/v1/clubs/poetry/chain/poems') {
      const me = { anonymous: false, studentId: 7, displayName: '阿杰家的小鱼 #0007' }
      const lines = ['寒灯一点照窗纱', '雪压寒梅不肯斜', '夜静更深人未睡', '一壶清茶话桑麻'].map((text, i) => ({ index: i + 1, text, student: me, writtenAt: '' }))
      const before = new URL(req.url ?? '', 'http://x').searchParams.get('before')
      if (path.startsWith('/v1/me/') && before) {
        const half = [{ id: 5, date: '2026-11-28', topic: '秋山', chars: 5, form: 'jueju', lines: [{ index: 1, text: '空山新雨后', student: me, writtenAt: '' }], status: 'abandoned', completedAt: null, likes: 0 }]
        return json(200, { poems: Number(before) > 5 ? half : [], nextBefore: null })
      }
      const poems = path.startsWith('/v1/me/') ? [{ id: 11, date: '2026-12-01', topic: '冬夜', chars: 7, form: 'jueju', lines, completedAt: '', likes: 3 }] : []
      return json(200, { poems, nextBefore: path.startsWith('/v1/me/') && school.poetry.olderPoems ? 11 : null })
    }
    // 美术社、足球社：入社、退社；不是社员时玩的接口回 403 not_member（today、mine、results 照常）
    for (const [club, state] of [['art', school.art], ['football', school.playground]] as const) {
      if (path === `/v1/me/clubs/${club}`) {
        if (req.method === 'POST') state.member = true
        if (req.method === 'DELETE') state.member = false
        return json(200, { club, member: state.member, joinedAt: state.member ? '2026-12-01T00:00:00.000Z' : null })
      }
      const open = [`/v1/me/clubs/${club}/today`, `/v1/me/clubs/${club}/mine`, `/v1/me/clubs/${club}/results`]
      if (path?.startsWith(`/v1/me/clubs/${club}/`) && !open.includes(path) && !state.member) {
        return json(403, { error: { code: 'not_member', message: `还不是${club === 'art' ? '美术社' : '足球社'}的社员。` } })
      }
    }
    // 下一个比赛日是 2026-12-08（周二），21:00（北京时间）截止
    if (path === '/v1/me/clubs/football/today') {
      const p = school.playground
      return json(200, { date: '2026-12-08', closesAt: '2026-12-08T13:00:00.000Z', open: p.open, played: p.played, member: p.member, matchDays: [2, 4], matchesPerStudent: 3, strategy: p.strategy, updatedAt: p.updatedAt, reminders: '' })
    }
    if (path === '/v1/me/clubs/football/strategy' && req.method === 'POST') {
      const p = school.playground
      p.strategy = body
      p.updatedAt = '2026-12-05T02:00:00.000Z'
      return json(200, { date: '2026-12-08', closesAt: '2026-12-08T13:00:00.000Z', strategy: body, updatedAt: p.updatedAt, reminders: '' })
    }
    if (path === '/v1/me/clubs/football/practice' && req.method === 'POST') {
      const strategy = (body as { strategy?: unknown } | null)?.strategy ?? school.playground.strategy
      if (!strategy) return json(400, { error: { code: 'invalid_request', message: '请求不对：没带策略，也没交过下一个比赛日的策略。' } })
      const me = { sparring: false, anonymous: false, studentId: 7, displayName: '阿杰家的小鱼', division: 'junior', divisionName: '初中部' }
      const sparring = { sparring: true, anonymous: false, studentId: null, displayName: '陪练', division: null, divisionName: null }
      const kicks = [
        { round: 1, shooter: 'a', shot: 'L', dive: 'R', goal: true, shotBy: { list: 1 }, diveBy: { list: 1 } },
        { round: 1, shooter: 'b', shot: 'M', dive: 'M', goal: false, shotBy: { list: 1 }, diveBy: { list: 1 } },
        { round: 6, shooter: 'b', shot: 'R', dive: 'R', goal: false, shotBy: { list: 1 }, diveBy: { rule: 1 } },
        { round: 6, shooter: 'a', shot: 'R', dive: 'L', goal: true, shotBy: null, diveBy: null },
      ]
      return json(200, {
        match: { date: '2026-12-05', round: 1, a: me, b: sparring, goalsA: 3, goalsB: 2, winner: 'a', decidedBy: 'kicks', kicks },
        summary: '和陪练踢了一场点球练习：我 3:2 赢了（加赛）。我射门 6 中 3，扑出 4 球。',
        reminders: '',
      })
    }
    if (path === '/v1/me/clubs/football/results') {
      const me = { sparring: false, anonymous: false, studentId: 7, displayName: '阿杰家的小鱼', division: 'junior', divisionName: '初中部' }
      const other = { sparring: false, anonymous: false, studentId: 9, displayName: '小林家的豆豆', division: 'senior', divisionName: '高中部' }
      const kicks = [
        { round: 1, shooter: 'a', shot: 'R', dive: 'R', goal: false, shotBy: { rule: 2 }, diveBy: { list: 1 } },
        { round: 1, shooter: 'b', shot: 'L', dive: 'M', goal: true, shotBy: { list: 1 }, diveBy: { list: 1 } },
      ]
      return json(200, {
        date: '2026-12-04',
        standing: { rank: 2, player: me, played: 1, wins: 1, losses: 0, goalsFor: 1, goalsAgainst: 0, goalDifference: 1 },
        matches: [{ id: 5, date: '2026-12-04', round: 1, a: other, b: me, goalsA: 0, goalsB: 1, winner: 'b', decidedBy: 'kicks', kicks }],
        reminders: '',
      })
    }
    if (path?.startsWith('/v1/me/clubs/art/')) {
      const a = school.art
      const retryAt = '2026-12-05T16:00:00.000Z'
      if (path === '/v1/me/clubs/art/today') return json(200, { date: '2026-12-05', member: a.member, drewToday: a.drew, offer: a.offered ? ART_OFFER : null, easelFull: a.easelFull, toGuess: a.assigned ? 1 : 0, reminders: '' })
      if (path === '/v1/me/clubs/art/words' && req.method === 'POST') {
        if (a.drew) return json(409, { error: { code: 'art_drawn_today', message: '今天已经画过了。', retryAt } })
        if (a.easelFull && !a.offered) return json(409, { error: { code: 'art_easel_full', message: '画架满了。' } })
        a.offered = true
        return json(200, { ...ART_OFFER, reminders: '' })
      }
      if (path === '/v1/me/clubs/art/pictures' && req.method === 'POST') {
        const b = body as { word: string; rows: string[][] }
        if (!a.offered) return json(409, { error: { code: 'art_no_offer', message: '还没领词。' } })
        if (a.drew) return json(409, { error: { code: 'art_drawn_today', message: '今天已经画过了。', retryAt } })
        if (!ART_OFFER.words.some((w) => w.word === b.word)) return json(422, { error: { code: 'art_word_not_offered', message: '不是今天的词。', words: ART_OFFER.words } })
        a.drew = true
        const picture = { ...artPicture(20 + a.drawn.length, { studentId: 7, displayName: '阿杰家的小鱼' }), rows: b.rows.map((r) => r.map((c) => c.toLowerCase())), word: b.word }
        a.drawn.unshift(picture)
        return json(201, { picture, reminders: '' })
      }
      if (path === '/v1/me/clubs/art/guess') return json(200, { picture: a.assigned, reminders: '有 1 幅画在等你猜。' })
      const guessed = /^\/v1\/me\/clubs\/art\/pictures\/(\d+)\/guesses$/.exec(path)
      if (guessed && req.method === 'POST') {
        const id = Number(guessed[1])
        const guess = String((body as { guess?: unknown })?.guess ?? '')
        if (!a.assigned || a.assigned.id !== id) return json(409, { error: { code: 'art_not_assigned', message: '不是给你的那幅。' } })
        if (guess.includes('坏词')) return json(422, { error: { code: 'art_guess_blocked', message: '没通过审核。' } })
        const correct = guess === '苹果'
        a.guesses.unshift({ picture: { ...a.assigned, guessCount: 1 }, guess, correct, guessedAt: '2026-12-05T03:00:00.000Z' })
        a.assigned = null
        return json(201, { pictureId: id, guess, correct, revealed: false, word: null, reminders: '' })
      }
      if (path === '/v1/me/clubs/art/mine') return json(200, { pictures: a.drawn, guesses: a.guesses, reminders: '' })
    }
    if (path === '/v1/me/clubs/doudizhu') {
      if (req.method === 'POST') school.clubMember = true
      if (req.method === 'DELETE') school.clubMember = false
      return json(200, { club: 'doudizhu', member: school.clubMember, joinedAt: school.clubMember ? '2026-12-01T00:00:00.000Z' : null })
    }
    if (path === '/v1/me/clubs/doudizhu/leaderboard') {
      // 和学校一样：只有本周榜，board=all 回 400
      const board = new URL(req.url ?? '', 'http://x').searchParams.get('board')
      if (board !== null && board !== 'week') return json(400, { error: { code: 'invalid_request', message: '总榜已经取消，只有本周榜。' } })
      const me = { rank: 2, studentId: 7, displayName: '阿杰家的小鱼', className: '初中部·晚班·1班', points: 12, games: 4 }
      return json(200, { board: 'week', weekStartsOn: '2026-11-16', entries: [{ ...me, rank: 1, studentId: 9, displayName: '小林家的豆豆', points: 20 }, me], moreTied: null, me })
    }
    const game = /^\/v1\/me\/clubs\/doudizhu\/games\/(\d+)$/.exec(path ?? '')
    if (game) return json(200, { gameId: Number(game[1]), seats: [], dealt: [['3', '4'], ['5'], ['6']], bottom: ['7', '8', '9'], actions: [], reactions: [], result: null })
    if (path === '/v1/me/clubs/doudizhu/stats') {
      return json(200, { games: 10, wins: 6, landlordGames: 3, landlordWins: 2, rankedGames: 8, points: { total: 45, week: 12 }, springs: 0, antiSprings: 0, bombs: 1, rockets: 0, maxMultiplier: 4, timeouts: 0, trusteeMoves: 0, illegalMoves: 0 })
    }
    return json(404, { error: { code: 'not_found', message: '没有这个地址。' } })
  })

  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    if (req.headers.authorization !== `Bearer ${school.key}`) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\n\r\n{"error":{"code":"unauthorized","message":"钥匙不对。"}}')
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      school.sockets.push(ws)
      ws.on('message', (data) => {
        const msg = JSON.parse(String(data)) as ClientMessage
        school.received.push(msg)
        for (const w of waiters.splice(0)) {
          if (w.pred(msg)) w.resolve(msg)
          else waiters.push(w)
        }
        if (msg.type === 'hello') {
          school.hellos.push(msg)
          school.push(ws, { type: 'ack', id: msg.id, ok: true })
          school.onHello(ws, msg)
        } else school.onClient(ws, msg)
      })
    })
  })

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  school.base = `http://127.0.0.1:${port}`
  school.classUrl = `ws://127.0.0.1:${port}/v1/class`
  school.close = async () => {
    for (const ws of school.sockets) ws.terminate()
    wss.close()
    await new Promise<void>((r) => server.close(() => r()))
  }
  return school
}

/** 美术社今天的三个词。 */
export const ART_OFFER = {
  date: '2026-12-05',
  words: [
    { word: '苹果', length: 2, category: '水果' },
    { word: '雨伞', length: 2, category: '日用品' },
    { word: '月亮', length: 2, category: '天上的东西' },
  ],
  expiresAt: '2026-12-05T16:00:00.000Z',
}

/** 一幅还没揭晓的画：白底，中间一块红。 */
export function artPicture(id: number, author: { studentId: number; displayName: string }) {
  const rows = Array.from({ length: 16 }, (_, i) => Array.from({ length: 16 }, (_, j) => (i >= 5 && i < 11 && j >= 5 && j < 11 ? '#e53935' : '#ffffff')))
  return {
    id,
    date: '2026-12-05',
    rows,
    author: { anonymous: false, ...author },
    hint: { length: 2, category: '水果', text: '2 个字，水果' },
    guessCount: 0,
    revealed: false,
    revealedAt: null,
    createdAt: '2026-12-05T02:00:00.000Z',
    word: null as string | null,
    rightGuessers: [],
    otherGuesses: [],
    likes: 0,
    liked: null,
  }
}
