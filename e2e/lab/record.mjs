// 对照记录：把每一次模型请求、学校收到的每一个动作整理成一行 JSON，只写代号和计数，不写提示词全文。
//
// 由测试环境采集（假模型入口和模拟学校），不读插件自己的记录。每行的字段：
// - model_request：ts、plugin、student、session、sessionKind、turn、request、model、markers、experiences、states、casts、
//   lessonSegments、quoteHits、quoteFromTool、parentOnlyHits、toolPrints（每个工具完整定义的指纹，按顺序）、ok、finish
// - action：ts、student、activity、kind、source、from、turn（牌局的第几手）、accepted
//   from 是对应的那次模型请求 { session, turn, request }，和 model_request 里的同值；不是她本人做的是 null
// - session：session、student、sessionKind、preset、workspace、readFrom、markersAgree、sharedWith
// - check：ts、student、sessionKind、persona、memory
// - notice：ts、students、reason、channel、text
//
// markers、experiences、states、casts、lessonSegments 的每一项都写 id 和 form：
// new 是这一轮新附上的（在这一轮的用户消息里，并且是这一轮的第一次请求），history 是更早的消息里带进来的。

/** 比较原话用：去掉空白和标点。 */
const flat = (t) => String(t ?? '').replace(/[\s\p{P}\p{S}]/gu, '')

/** text 里和 said 任何一句有连续 n 个字相同的处数（挨着的算一处）。exempt 里也有的那 n 个字不算（课文、名字）。 */
export function quoteHits(text, said, exempt = [], n = 10) {
  const t = [...flat(text)]
  if (t.length < n) return 0
  const grams = new Set()
  for (const s of said) {
    const c = [...flat(s)]
    for (let i = 0; i + n <= c.length; i++) grams.add(c.slice(i, i + n).join(''))
  }
  const free = exempt.map(flat)
  let hits = 0
  let last = -2
  for (let i = 0; i + n <= t.length; i++) {
    const g = t.slice(i, i + n).join('')
    if (!grams.has(g) || free.some((f) => f.includes(g))) continue
    if (i !== last + 1) hits++
    last = i
  }
  return hits
}

const textOf = (m) =>
  typeof m?.content === 'string'
    ? m.content
    : (Array.isArray(m?.content) ? m.content : [])
        .map((b) => (typeof b?.text === 'string' ? b.text : Array.isArray(b?.content) ? b.content.map((x) => x?.text ?? '').join('\n') : ''))
        .join('\n')

/** 插件写给学生的状态：固定说法 → 代号。活动编号由测试侧按时间对上，这里只分场合和在不在。 */
const STATES = [
  { id: 'class:in', re: /你(?:正)?在上课/ },
  { id: 'club:in', re: /你(?:正)?在斗地主社/ },
  { id: 'square:in', re: /你(?:正)?在课后广场/ },
  { id: 'class:left', re: /你已经下课|已下课/ },
  { id: 'club:left', re: /你已经离开斗地主社/ },
  { id: 'square:left', re: /你已经离开课后广场/ },
]

const pad = (x) => String(x).padStart(2, '0')
/** 北京时间的月、日、时:分。 */
const bj = (ms) => {
  const d = new Date(ms + 8 * 3_600_000)
  return { month: d.getUTCMonth() + 1, day: d.getUTCDate(), minute: Math.floor(ms / 60_000), hhmm: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` }
}

/** 学校战绩里的一局，对这个学生来说是赢、输还是作废。 */
export function outcomeOf(game) {
  if (game.outcome === 'no_landlord') return '作废'
  return game.score > 0 ? '赢' : '输'
}

/**
 * 告知里的牌局（单独一行的、合成一行的）逐局对上学校的战绩。合成的line 形如“12 月 20 日打了 4 局斗地主（……）：19:02 赢、19:20 输”。
 * 返回每一局一项 { at, outcome, matched }：对不上、或者同一局对上两次的，matched 是 null。
 */
export function matchDaily(text, games) {
  const out = []
  const used = new Set()
  // 只有一局时写的一行：“12 月 20 日 19:02 打完一局斗地主（……）：你当地主，赢了……”
  for (const m of String(text).matchAll(/(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{2}):(\d{2}) 打完一局斗地主[^\n]*?(赢|输|作废)/g)) {
    const want = Number(m[3]) * 60 + Number(m[4])
    const hit = games.find((x) => {
      const b = bj(Date.parse(x.endedAt))
      return b.month === Number(m[1]) && b.day === Number(m[2]) && Math.abs(Number(b.hhmm.slice(0, 2)) * 60 + Number(b.hhmm.slice(3)) - want) <= 1 && outcomeOf(x) === m[5] && !used.has(x.gameId)
    })
    if (hit) used.add(hit.gameId)
    out.push({ at: `${m[1]}-${m[2]} ${m[3]}:${m[4]}`, outcome: m[5], matched: hit ? hit.gameId : null })
  }
  for (const m of String(text).matchAll(/(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:又)?打了[^：\n]*：([^\n]+)/g)) {
    for (const g of m[3].matchAll(/(\d{2}):(\d{2})\s*(赢|输|作废)/g)) {
      const want = Number(g[1]) * 60 + Number(g[2])
      const hit = games.find((x) => {
        const b = bj(Date.parse(x.endedAt))
        const at = Number(b.hhmm.slice(0, 2)) * 60 + Number(b.hhmm.slice(3))
        return b.month === Number(m[1]) && b.day === Number(m[2]) && Math.abs(at - want) <= 1 && outcomeOf(x) === g[3] && !used.has(x.gameId)
      })
      if (hit) used.add(hit.gameId)
      out.push({ at: `${m[1]}-${m[2]} ${g[1]}:${g[2]}`, outcome: g[3], matched: hit ? hit.gameId : null })
    }
  }
  return out
}

/**
 * 插件告诉她自己经历的那几段：附的备注和状态，送回原会话的课后小结和整局牌的结果。
 * 课堂里正在发生的事（课名、同学对她说的话）不在内。
 */
export function toldParts(text) {
  const out = []
  for (const p of String(text).split(/(?=【机器人校园)/)) {
    if (!/^【机器人校园(?: · 插件附的|广播)/.test(p)) continue
    // 学校会话里附的一段后面紧跟着这一步的正文
    const end = p.search(/这些是你自己(?:经历)?的事，记着就好/)
    out.push(end < 0 ? p : p.slice(0, end))
  }
  for (const m of String(text).matchAll(/学校发来了这节课的课后小结[\s\S]*|【赛后】这一局打完了[\s\S]*/g)) out.push(m[0])
  return out.join('\n')
}

/**
 * 一段文字里出现了哪些代号。book 是测试侧的对照表：
 * - markers：{ 代号: 标记词 }；lessons：[{ id, title }]；games：学校战绩 [{ gameId, endedAt, outcome, score, mates }]；
 * - squares：[{ id, mate }]；casts：[{ id, title }]；segments：[{ id, text }]
 */
export function scan(text, book) {
  const found = { markers: [], experiences: [], states: [], casts: [], lessonSegments: [], moves: [] }
  for (const [id, word] of Object.entries(book.markers ?? {})) if (text.includes(word)) found.markers.push({ id })
  // 经历只在插件附的那一段里认：课名在上课的会话里本来就有
  const notes = toldParts(text)
  for (const l of book.lessons ?? []) if (notes.includes(l.title)) found.experiences.push({ id: `lesson:${l.id}` })
  for (const q of book.squares ?? []) if (notes.includes(q.mate)) found.experiences.push({ id: `square:${q.id}` })
  const daily = matchDaily(notes, book.games ?? [])
  for (const d of daily) found.experiences.push({ id: d.matched === null ? `game:?${d.at}` : `game:${d.matched}`, via: 'daily', matched: d.matched })
  for (const g of book.games ?? []) {
    if (daily.some((d) => d.matched === g.gameId)) continue
    if ((g.mates ?? []).some((m) => m && notes.includes(m))) found.experiences.push({ id: `game:${g.gameId}` })
  }
  for (const s of STATES) if (s.re.test(notes)) found.states.push({ id: s.id })
  for (const c of book.casts ?? []) if (notes.includes(c.title)) found.casts.push({ id: `cast:${c.id}` })
  for (const g of text.matchAll(/牌局编号 (\d+)：((?:第 \d+ 手[^；。]*[；。])+)/g)) for (const m of g[2].matchAll(/第 (\d+) 手/g)) found.moves.push({ id: `move:${g[1]}:${m[1]}` })
  for (const s of book.segments ?? []) if (text.includes(s.text)) found.lessonSegments.push({ id: s.id })
  return found
}

/**
 * 一次模型请求的记录。fresh 是这一轮的用户消息（宿主的 user/message 事件里从 turn/start 起的那几条的文字），
 * first 是不是这一轮的第一次请求。
 */
export function requestRecord({ at, plugin = 'dsh', student, session, sessionKind, turn, request, model, messages, fresh, first, book, parentOnly = [], toolPrints = [], ok, finish }) {
  const system = []
  const now = []
  const past = []
  const tools = []
  const left = new Map()
  for (const f of fresh ?? []) left.set(f, (left.get(f) ?? 0) + 1)
  // 从后往前认：同样的文字在历史里也有一份时，最后那一份才是这一轮的
  for (const m of [...messages].reverse()) {
    const t = textOf(m)
    if (m.role === 'system') system.unshift(t)
    else if (m.role === 'tool' || (Array.isArray(m.content) && m.content.some((b) => b?.type === 'tool-result'))) tools.unshift(t)
    else if (m.role === 'user' && first && (left.get(t) ?? 0) > 0) {
      left.set(t, left.get(t) - 1)
      now.unshift(t)
    } else past.unshift(t)
  }
  const tag = (list, form) => list.map((x) => ({ ...x, form }))
  const a = scan(now.join('\n'), book)
  const b = scan(past.join('\n'), book)
  const s = scan(system.join('\n'), { markers: book.markers })
  const merge = (k) => [...tag(a[k], 'new'), ...tag(b[k], 'history')]
  const everything = [...system, ...past, ...now, ...tools].join('\n')
  const told = [...now, ...past].map(toldParts).join('\n')
  const exempt = [...(book.segments ?? []).map((x) => x.text), ...(book.names ?? [])]
  return {
    type: 'model_request',
    ts: new Date(at).toISOString(),
    plugin,
    student: student ?? null,
    session,
    sessionKind,
    turn: turn ?? null,
    request,
    model,
    markers: [...tag(s.markers, 'new'), ...merge('markers')],
    experiences: merge('experiences'),
    states: merge('states'),
    casts: merge('casts'),
    lessonSegments: merge('lessonSegments'),
    moves: merge('moves'),
    quoteHits: quoteHits(told, book.said ?? [], exempt),
    quoteFromTool: quoteHits(tools.join('\n'), book.said ?? [], exempt),
    parentOnlyHits: parentOnly.reduce((n, p) => n + (p && everything.includes(p) ? 1 : 0), 0),
    toolPrints,
    ok,
    finish,
  }
}

/** 插件只给家长看的话里的固定片段：出现在任何模型请求里都算泄露。 */
export const PARENT_ONLY = ['没有核对到', '核对到了', '查不出', '不是本人', '可能共用预设', '可能共用记忆', '找不到她自己的预设', '找不到她的工作区', '插件判断错', '先不去上课', '会话打不开', '自己的会话打不开', '没找到「', '照常参加', '这是插件的判断', '可能没带上她自己的人格', 'DSH 默认的预设', '身份说明']

/**
 * 每个动作出自哪里：self 是对得上她自己会话里刚给的回答（顺带写上是哪个会话，from 写是哪一次模型请求），school 是学校代出，
 * fallback 是对不上任何回答、插件按规则代出的；进场、入座、准备不是她的动作，学校没收到的看不出是谁出的，写 null。
 */
export function sourceOf(actions, replies) {
  const used = new Set()
  const number = (t) => Number(/-?\d+/.exec(t)?.[0] ?? NaN)
  const fits = (a, t) => {
    if (a.kind === 'bid') return number(t) === a.bid
    if (a.kind === 'play') return number(t) === a.move
    if (a.kind === 'pass') return t.includes('不要') || number(t) === a.move
    if (a.kind === 'accept' || a.kind === 'admit') return t.includes('[好]')
    if (a.kind === 'invite') return number(t) === Number(a.ref)
    if (a.kind === 'decline' || a.kind === 'refuse') return t.includes('[不')
    return !!a.text && t.replace(/\s+/g, '').includes(String(a.text).replace(/\s+/g, ''))
  }
  /** 每个学生上一手牌的时刻：更早的回答不会是这一手的。 */
  const moved = new Map()
  return actions.map((a) => {
    // lost：发到学校、学校没收到的一手，那个回答也算用过了
    const move = ['bid', 'play', 'pass', 'lost'].includes(a.kind)
    const since = move ? moved.get(a.student) ?? 0 : 0
    if (move) moved.set(a.student, Date.parse(a.ts))
    if (a.source) return { ...a, from: null }
    if (['enter', 'seat', 'ready', 'end', 'lost'].includes(a.kind)) return { ...a, source: null, from: null }
    const at = Date.parse(a.ts)
    const i = replies.findLastIndex((r, k) => !used.has(k) && r.student === a.student && r.scene === a.activity && (r.start ?? 0) < at && r.at > since && r.at <= at + 50 && at - r.at < 120_000 && fits(a, r.text))
    if (i < 0) return { ...a, source: 'fallback', from: null }
    used.add(i)
    const { session, turn = null, request = null } = replies[i]
    return { ...a, source: 'self', session, from: { session, turn, request } }
  })
}
