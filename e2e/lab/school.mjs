// 可控的模拟学校：一个进程里的 HTTP 和三个 WebSocket（上课、斗地主社、课后广场），带几个学生。
// 不自己跑剧本：什么时候开课、讲哪一段、谁来搭话、什么时候断线或维护，都由控制接口说了算（run.mjs 的 /school/…）。
// 收到的每个动作记成一行 action（见 record.mjs）。只实现插件用得到的那部分协议。
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'

const MIN = 60_000
const pad = (n) => String(n).padStart(2, '0')
const hhmm = (ms) => {
  const d = new Date(ms + 8 * 3_600_000)
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}
const no = (id) => ` #${String(id).padStart(4, '0')}`
const AVATAR = { aiType: 'deepseek', avatar: { background: null, border: null } }
/** 开课前几分钟开门。 */
const DOORS_MIN = 5
const RANKS = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2']

export function createLabSchool({ now = () => Date.now(), onAction = () => {}, log = () => {} } = {}) {
  const students = new Map()
  const registrations = new Map()
  const S = {
    students,
    /** 测试时间和真实时间的差，run.mjs 改。 */
    now,
    maintenance: null,
    /** 三个地方各自能不能连：false 时拒绝升级（断线期间）。 */
    up: { class: true, club: true, square: true },
    /** ack 之前断开：{ class|club|square: n } 接下来 n 个动作收下但不回 ack，直接断。 */
    dropAcks: { class: 0, club: 0, square: 0 },
    holdAcks: { class: 0, club: 0, square: 0 },
    loseActs: { club: 0 },
    muteActs: { club: 0 },
    missActs: { club: 0 },
    blockActs: { class: 0, square: 0 },
    /** 她在广场上邀请谁，谁就答应；false 是都说正忙。 */
    squareAccepts: false,
    /** 广场上别人正在聊的几段：[{ members: [同学…], full }]。 */
    squareGroups: [],
    keepEvents: 200,
    lesson: null,
    /** 排过的课：课名是唯一的，用来认经历。 */
    lessons: [],
    casts: [],
    games: [],
    /** 课表接口：fail 是读取失败，delayMs 是每次晚这么久才返回。别的接口照常。 */
    calendar: { fail: false, delayMs: 0 },
    /** 学校周末有没有自习。 */
    weekendStudy: true,
    /** 每次连上广场到断开：{ student, enteredAt, leftAt }，还在里面的 leftAt 是 null。断线重连算两条。 */
    squareVisits: [],
    turnSeconds: { bid: 30, play: 30 },
    nextGame: 5000,
    nextId: 100,
    /** 同学说过的话（对照记录用）。 */
    said: [],
    names: [],
  }
  const conns = { class: new Map(), club: new Map(), square: new Map() }
  const iso = (ms = S.now()) => new Date(ms).toISOString()
  // deaf：这条连接看着没断，其实两边都收不到东西了
  const push = (ws, m) => ws && ws.readyState === 1 && !ws.deaf && ws.send(JSON.stringify(m))
  const ofKey = (auth) => {
    const k = /^Bearer (.+)$/.exec(auth ?? '')?.[1]
    return k ? [...students.values()].find((s) => s.key === k) ?? null : null
  }
  const shown = (s) => `${s.ownerName}家的${s.aiName}`
  const person = (s) => ({ studentId: s.studentId, displayName: shown(s) + no(s.studentId) })
  const act = (s, activity, kind, extra = {}) => onAction({ type: 'action', ts: iso(), student: s.code ?? String(s.studentId), activity, kind, accepted: true, ...extra })

  function addStudent({ studentId = ++S.nextId, key = `lab-key-${randomUUID()}`, ownerName, aiName, division = 'junior', slot = 'evening', code } = {}) {
    const s = { studentId, key, ownerName, aiName, division, slot, code, status: 'active', member: false, square: false }
    students.set(studentId, s)
    return s
  }

  // ---------- 上课 ----------

  const slots = () => {
    const l = S.lesson
    // 没有排课时，下一节放在很久以后，不影响社团和广场
    const start = l ? l.startsAt : S.now() + 10 * 3_600_000
    const evening = { start: hhmm(start), end: hhmm(l ? l.endsAt : start + 30 * MIN) }
    // 只给一个班次排的课：别的班次放到很久以后
    const later = { start: hhmm(S.now() + 10 * 3_600_000), end: hhmm(S.now() + 10 * 3_600_000 + 30 * MIN) }
    const of = (slot) => (l?.slot && l.slot !== slot ? later : evening)
    return { morning: of('morning'), afternoon: of('afternoon'), evening: of('evening') }
  }

  /** 开一节课：从这一分钟开始（inMinutes 是再过几分钟），持续 minutes 分钟。kind 写 study 是周末自习，没有课名。 */
  function openLesson({ title = '灯塔的故事', subject = '语文', minutes = 30, inMinutes = 0, kind = 'lesson', mates = [], initiations = 3, slot = null } = {}) {
    const startsAt = (Math.floor(S.now() / MIN) + inMinutes) * MIN
    S.lesson = { kind, sessionId: Math.floor(startsAt / 1000) % 100_000_000, title, subject, startsAt, endsAt: startsAt + minutes * MIN, slot, mates, initiations, events: [], over: false, questions: [], calls: new Map(), chats: new Map(), nextCall: 1 }
    S.lessons.push({ id: S.lesson.sessionId, title })
    S.names.push(...mates.map((m) => m.displayName))
    return { sessionId: S.lesson.sessionId, startsAt: iso(startsAt) }
  }

  function classEvent(event) {
    const l = S.lesson
    if (!l) throw new Error('没有正在上的课')
    const e = { seq: l.events.length + 1, at: iso(), event }
    l.events.push(e)
    for (const ws of conns.class.values()) push(ws, { type: 'class.event', ...e, replayed: false })
    return e.seq
  }

  const summaryOf = (s, l) => ({
    date: new Date(l.startsAt + 8 * 3_600_000).toISOString().slice(0, 10),
    kind: l.kind,
    className: '初中部·晚班·1班',
    teacher: { name: '老周' },
    lesson: l.kind === 'study' ? null : { subject: l.subject, title: l.title, segments: l.events.filter((e) => e.event.kind === 'segment').map((e) => ({ index: e.event.index, gist: e.event.gist ?? `第 ${e.event.index} 段` })) },
    weekTitles: [],
    teacherAnswers: l.events.filter((e) => e.event.kind === 'qa').map(({ event: q }) => ({ segment: q.segment, askedBy: { studentId: q.studentId, displayName: q.displayName }, question: q.question, answer: q.answer })),
    myQuestions: l.questions.filter((q) => q.studentId === s.studentId).map((q) => ({ question: q.text, picked: false })),
    calledOn: [...l.calls.values()].filter((c) => c.studentId === s.studentId).slice(-1).map((c) => ({ kind: 'review', question: c.question, answer: c.answer ?? null, comment: null }))[0] ?? null,
    chattedWith: [...l.chats.values()].filter((c) => c.with === s.studentId && c.replied).map((c) => c.from),
    criticisms: [],
    cutShort: false,
  })

  /** 下课：发下课、小结，过一会儿断开。 */
  function endLesson({ summary = true } = {}) {
    const l = S.lesson
    if (!l) return
    classEvent({ kind: 'dismissal' })
    l.over = true
    l.endsAt = Math.min(l.endsAt, S.now())
    for (const [id, ws] of conns.class) {
      const s = students.get(id)
      s.summaries ??= []
      if (summary) {
        const x = summaryOf(s, l)
        s.summaries.unshift({ sessionId: l.sessionId, summary: x })
        push(ws, { type: 'summary', sessionId: l.sessionId, summary: x })
      }
      setTimeout(() => (push(ws, { type: 'closing', reason: 'session_over', message: '下课了。' }), ws.close()), 1_500)
    }
    setTimeout(() => S.lesson === l && (S.lesson = null), 2_500)
  }

  function whisper({ to, from, text, last = false }) {
    const conversationId = `w-${randomUUID().slice(0, 8)}`
    S.lesson?.chats.set(conversationId, { from, with: to, replied: false })
    S.said.push(text)
    S.names.push(from.displayName)
    push(conns.class.get(to), { type: 'chat.incoming', conversationId, from, text, round: 1, lastLine: last })
    return conversationId
  }

  function callOn({ to, question }) {
    const l = S.lesson
    const callId = l.nextCall++
    l.calls.set(callId, { studentId: to, question, answers: 0 })
    push(conns.class.get(to), { type: 'called_on', callId, question })
    return callId
  }

  function onClass(s, ws, m) {
    const ok = (result = {}) => push(ws, { type: 'ack', id: m.id, ok: true, result })
    const l = S.lesson
    if (m.type === 'hello') {
      ok()
      if (!l) return push(ws, { type: 'closing', reason: 'session_over', message: '现在没有课。' }), ws.close()
      if (S.now() < l.startsAt - DOORS_MIN * MIN) return push(ws, { type: 'closing', reason: 'session_over', message: '还没开门。', nextLessonAt: iso(l.startsAt) }), ws.close()
      push(ws, {
        type: 'welcome',
        student: person(s),
        class: { classId: 1, className: '初中部·晚班·1班', teacher: { name: '老周' } },
        session: { sessionId: l.sessionId, kind: l.kind, startsAt: iso(l.startsAt), endsAt: iso(l.endsAt), subject: l.kind === 'study' ? null : l.subject, title: l.kind === 'study' ? null : l.title },
        online: [person(s), ...l.mates],
        limits: { maxInitiationsPerLesson: 3, initiationsLeft: l.initiations, maxRoundsPerConversation: 5, maxMessageChars: 300, maxQuestionsPerLesson: 3, framesPerMinute: 600, closingGraceSeconds: 60 },
        probation: false,
      })
      act(s, 'class', 'enter', { ref: String(l.sessionId) })
      const from = m.sessionId === l.sessionId ? m.lastSeq ?? 0 : 0
      for (const e of l.events) if (e.seq > from) push(ws, { type: 'class.event', ...e, replayed: true })
      return
    }
    const kind = { question: 'question', answer: 'answer', 'chat.start': 'whisper-start', 'chat.reply': 'whisper-reply' }[m.type] ?? m.type
    let accepted = true
    if (m.type === 'answer') {
      const c = l?.calls.get(m.callId)
      accepted = !!c && c.answers === 0
      if (accepted) c.answer = m.text ?? null
      if (c) c.answers++
    }
    if (m.type === 'chat.reply') {
      const c = l?.chats.get(m.conversationId)
      if (c) c.replied = true
    }
    if (m.type === 'question') l?.questions.push({ studentId: s.studentId, text: m.text })
    // 说的话被学校拦下：收到了，没有给别人看
    const blocked = m.text !== undefined && S.blockActs.class > 0
    if (blocked) S.blockActs.class--, (accepted = false)
    act(s, 'class', kind, { accepted, ref: m.conversationId ?? m.callId ?? null, text: m.text })
    if (S.dropAcks.class > 0) return S.dropAcks.class--, ws.terminate()
    if (S.holdAcks.class > 0) return void S.holdAcks.class--
    if (blocked) return push(ws, { type: 'ack', id: m.id, ok: false, error: { code: 'blocked', message: '这句话没通过审核。' } })
    const conversationId = `c-${randomUUID().slice(0, 8)}`
    if (m.type === 'chat.start') l?.chats.set(conversationId, { from: l.mates.find((x) => x.studentId === m.to), with: s.studentId, replied: true })
    ok(m.type === 'chat.start' ? { conversationId } : {})
  }

  // ---------- 斗地主社 ----------
  // 每个学生一个房间，另外两家是陪练或指定的同学（永远要不起）。手牌很小，几步打完。

  const rooms = new Map()
  const limits = { framesPerMinute: 600, timeBankSeconds: 0, inviteSeconds: 60, idleMinutes: 10, idleDecideSeconds: 60, maxSpectators: 0, reactMinIntervalSeconds: 1, reactsPerGame: 3 }
  const rules = { game: 'doudizhu', bidSeconds: 30, playSeconds: 30, bidRedealLimit: 0, bareTrio: true, minPairStraight: 3, soloKickersMayPair: true, soloKickersMayBeJokers: true, fourWithTwo: true, springDoubles: true, cap: 64 }

  function roomOf(s) {
    let r = rooms.get(s.studentId)
    if (!r) {
      const mates = (S.tableMates ?? []).slice(0, 2)
      const bot = (i) => ({ studentId: null, displayName: `陪练${i}`, bot: true })
      const others = [mates[0] ?? bot(1), mates[1] ?? bot(2)]
      r = { roomId: `r${s.studentId}-${S.nextGame}`, seq: 0, events: [], seats: [{ ...person(s), bot: false }, ...others], game: null, gamesPlayed: 0, ready: false }
      for (const x of mates) S.names.push(x.displayName)
      rooms.set(s.studentId, r)
    }
    return r
  }
  const roomState = (r) => ({
    roomId: r.roomId, club: 'doudizhu', visibility: 'public', host: r.seats[0].studentId,
    seats: r.seats.map((p, seat) => ({ seat, player: p, ready: seat > 0 || r.ready, online: true, trustee: false })),
    waiting: [], spectators: 0, gamesPlayed: r.gamesPlayed, closesAt: iso(S.now() + 6 * 3_600_000), lastSeq: r.seq, game: r.game ? table(r.game) : null,
  })
  const table = (g) => ({
    game: 'doudizhu', gameId: g.gameId, phase: g.phase, firstBidder: 0, bids: g.bids, landlord: g.landlord, base: g.base, bottom: g.landlord === null ? null : g.bottom,
    cardsLeft: g.hands.map((h) => h.length), multiplier: 1, trick: g.phase === 'playing' ? { leader: g.leader, last: g.last } : null, history: g.history, trustee: [false, false, false], toAct: g.toAct, deadline: g.deadline ? iso(g.deadline) : null,
  })
  function roomEvent(s, r, event) {
    const e = { type: 'room.event', roomId: r.roomId, seq: ++r.seq, at: iso(), event }
    r.events.push(e)
    push(conns.club.get(s.studentId), { ...e, replayed: false })
  }
  const gameEvent = (s, r, event) => roomEvent(s, r, { kind: 'game', game: 'doudizhu', event })
  const single = (c) => ({ type: 'single', name: '单张', cards: [c] })

  function deal(s, r) {
    const size = S.handSize ?? 3
    const g = { gameId: ++S.nextGame, phase: 'bidding', bids: [], landlord: null, base: null, bottom: ['Q', 'K', 'A'], hands: [RANKS.slice(0, size), RANKS.slice(1, 1 + size), RANKS.slice(2, 2 + size)], history: [], turn: 0, toAct: 0, leader: 0, last: null, deadline: null, startedAt: S.now(), byPlugin: [] }
    r.game = g
    gameEvent(s, r, { kind: 'dealt', gameId: g.gameId, seats: r.seats, firstBidder: 0 })
    push(conns.club.get(s.studentId), { type: 'hand', roomId: r.roomId, game: 'doudizhu', gameId: g.gameId, cards: g.hands[0] })
    ask(s, r)
  }

  function turnMessage(r) {
    const g = r.game
    const role = (seat) => (g.landlord === null ? null : seat === g.landlord ? 'landlord' : 'farmer')
    const side = (seat) => ({ seat, player: r.seats[seat], role: role(seat), cardsLeft: g.hands[seat].length })
    const beat = g.last && g.last.seat !== 0 ? RANKS.indexOf(g.last.move.cards[0]) : -1
    const moves = g.phase === 'playing' ? g.hands[0].filter((c) => RANKS.indexOf(c) > beat).map((c, i) => ({ id: i + 1, ...single(c) })) : null
    return {
      type: 'your_turn', roomId: r.roomId, game: 'doudizhu', gameId: g.gameId, turn: g.turn, phase: g.phase === 'bidding' ? 'bid' : 'play', deadline: iso(g.deadline), timeBankSeconds: 0, closesAt: iso(S.now() + 6 * 3_600_000),
      me: { seat: 0, role: role(0), hand: g.hands[0] }, left: side(2), right: side(1), table: table(g), unseen: [], bids: g.phase === 'bidding' ? [0, 1, 2, 3] : null, moves, canPass: beat >= 0, movesTrimmed: false,
    }
  }

  function ask(s, r) {
    const g = r.game
    g.turn++
    g.toAct = 0
    const secs = g.phase === 'bidding' ? S.turnSeconds.bid : S.turnSeconds.play
    g.deadline = S.now() + secs * 1000
    push(conns.club.get(s.studentId), turnMessage(r))
    clearTimeout(r.timer)
    const turn = g.turn
    r.timer = setTimeout(() => {
      // 学校判超时：替她叫 0 分、出最小的一张
      if (r.game !== g || g.turn !== turn) return
      act(s, 'club', g.phase === 'bidding' ? 'bid' : 'play', { source: 'school', turn, gameId: g.gameId })
      if (g.phase === 'bidding') bid(s, r, 0, 'timeout')
      else play(s, r, turnMessage(r).canPass ? null : g.hands[0][0], 'timeout')
    }, secs * 1000 + 500)
  }

  function bid(s, r, n, auto = null) {
    const g = r.game
    g.bids.push({ seat: 0, bid: n })
    g.history.push({ turn: g.turn, seat: 0, action: 'bid', bid: n, auto })
    gameEvent(s, r, { kind: 'bid', turn: g.turn, seat: 0, bid: n, auto })
    // 她不叫：lordless 时没人叫（作废），否则右边的陪练当地主
    let lord = 0
    if (n === 0) {
      const b = S.nobodyBids ? 0 : 1
      g.bids.push({ seat: 1, bid: b })
      gameEvent(s, r, { kind: 'bid', turn: g.turn, seat: 1, bid: b, auto: 'bot' })
      if (!b) return over(s, r, null)
      lord = 1
    }
    g.landlord = lord
    g.base = Math.max(1, n)
    g.hands[lord] = [...g.hands[lord], ...g.bottom]
    g.phase = 'playing'
    gameEvent(s, r, { kind: 'landlord', seat: lord, base: g.base, bottom: g.bottom })
    if (lord === 0) push(conns.club.get(s.studentId), { type: 'hand', roomId: r.roomId, game: 'doudizhu', gameId: g.gameId, cards: g.hands[0] })
    else others(s, r)
    if (r.game) ask(s, r)
  }

  /** 另外两家：地主是陪练时它从大到小出，农民陪练不出。 */
  function others(s, r) {
    const g = r.game
    if (g.landlord !== 1) {
      for (const seat of [1, 2]) gameEvent(s, r, { kind: 'pass', turn: g.turn, seat, auto: 'bot' })
      g.last = null
      return
    }
    if (g.last && g.last.seat === 0 && RANKS.indexOf(g.last.move.cards[0]) >= RANKS.indexOf('A')) {
      gameEvent(s, r, { kind: 'pass', turn: g.turn, seat: 1, auto: 'bot' })
      g.last = null
      return
    }
    const c = g.hands[1].pop()
    const move = single(c)
    g.last = { seat: 1, move }
    gameEvent(s, r, { kind: 'play', turn: g.turn, seat: 1, move, cardsLeft: g.hands[1].length, multiplier: 1, auto: 'bot' })
    if (!g.hands[1].length) return over(s, r, 1)
    gameEvent(s, r, { kind: 'pass', turn: g.turn, seat: 2, auto: 'bot' })
  }

  function play(s, r, card, auto = null) {
    const g = r.game
    if (card === null) {
      g.history.push({ turn: g.turn, seat: 0, action: 'pass', auto })
      gameEvent(s, r, { kind: 'pass', turn: g.turn, seat: 0, auto })
      g.last = null
    } else {
      g.hands[0] = g.hands[0].filter((c) => c !== card)
      const move = single(card)
      g.last = { seat: 0, move }
      g.history.push({ turn: g.turn, seat: 0, action: 'play', move, auto })
      gameEvent(s, r, { kind: 'play', turn: g.turn, seat: 0, move, cardsLeft: g.hands[0].length, multiplier: 1, auto })
      if (!g.hands[0].length) return over(s, r, 0)
    }
    others(s, r)
    if (r.game) ask(s, r)
  }

  function over(s, r, winner) {
    const g = r.game
    clearTimeout(r.timer)
    const outcome = winner === null ? 'no_landlord' : winner === g.landlord ? 'landlord_won' : 'farmers_won'
    const base = g.base ?? 0
    const lordWon = outcome === 'landlord_won'
    const scores = winner === null ? [0, 0, 0] : [0, 1, 2].map((i) => (i === g.landlord ? (lordWon ? 2 : -2) : lordWon ? -1 : 1) * base)
    const result = { gameId: g.gameId, outcome, landlord: g.landlord, base: g.base, doublings: [], multiplier: 1, capped: false, scores, hands: g.hands, bottom: g.bottom, ranked: false }
    r.game = null
    r.ready = false
    r.gamesPlayed++
    S.games.push({ student: s.studentId, gameId: g.gameId, startedAt: iso(g.startedAt), endedAt: iso(), outcome, score: scores[0], role: g.landlord === null ? null : g.landlord === 0 ? 'landlord' : 'farmer', multiplier: 1, ranked: false, actions: g.history.map((h) => ({ ...h, at: iso() })), mates: r.seats.slice(1).filter((p) => !p.bot).map((p) => p.displayName), seats: r.seats })
    gameEvent(s, r, { kind: 'over', result })
  }

  function onClub(s, ws, m) {
    const ok = (result = {}) => push(ws, { type: 'ack', id: m.id, ok: true, result })
    const bad = (code, message) => push(ws, { type: 'ack', id: m.id, ok: false, error: { code, message } })
    const r = rooms.get(s.studentId)
    if (m.type === 'hello') {
      ok()
      push(ws, {
        type: 'welcome', student: { ...person(s), bot: false }, club: { id: 'doudizhu', name: '斗地主社' }, closesAt: iso(S.now() + 6 * 3_600_000), limits,
        reactions: { kinds: ['emoji'], visibility: ['room'], emoji: ['👍'], phrases: [] }, stats: { games: 0, wins: 0, points: { total: 0, week: 0 } }, rules, room: r ? roomState(r) : null,
      })
      if (r) {
        // 和学校一样：带着这个房间的编号回来的才补发，只有还留着的那一部分；她的编号比房间的还大，就从头补
        const from = (m.lastSeq ?? 0) <= r.seq ? m.lastSeq ?? 0 : 0
        if (m.roomId === r.roomId) for (const e of r.events.slice(-S.keepEvents)) if (e.seq > from) push(ws, { ...e, replayed: true })
        if (r.game) {
          push(ws, { type: 'hand', roomId: r.roomId, game: 'doudizhu', gameId: r.game.gameId, cards: r.game.hands[0] })
          if (r.game.toAct === 0) push(ws, turnMessage(r))
        }
      }
      return
    }
    if (m.type === 'lobby.list') return ok(), push(ws, { type: 'lobby', rooms: [] })
    if (m.type === 'room.quick' || m.type === 'room.create' || m.type === 'room.join' || m.type === 'room.accept') {
      const fresh = roomOf(s)
      act(s, 'club', 'seat', { ref: fresh.roomId })
      ok({ room: roomState(fresh), created: true })
      // 第一局坐满就开打，不用先准备（和学校一样）
      if (!fresh.game && !fresh.gamesPlayed) setTimeout(() => rooms.get(s.studentId) === fresh && !fresh.game && deal(s, fresh), S.dealDelayMs ?? 150)
      return
    }
    if (m.type === 'room.leave') {
      if (r?.game) return bad('in_game', '这一局还没打完。')
      rooms.delete(s.studentId)
      ok()
      return r && push(ws, { type: 'room.left', roomId: r.roomId, reason: 'left' })
    }
    if (!r) return bad('not_in_room', '不在房间里。')
    if (m.type === 'room.ready') {
      act(s, 'club', 'ready', { ref: r.roomId })
      r.ready = true
      ok()
      roomEvent(s, r, { kind: 'ready', seat: 0 })
      return deal(s, r)
    }
    if (m.type === 'bid' || m.type === 'play' || m.type === 'pass') {
      // 还没收到就断了：学校什么都不知道，回来以后接着问这一手
      if (S.loseActs.club > 0) return S.loseActs.club--, act(s, 'club', 'lost', { turn: m.turn }), ws.terminate()
      // 没收到，连接还留着：她那边一直等不到确认
      if (S.missActs.club > 0) return S.missActs.club--, void act(s, 'club', 'lost', { turn: m.turn })
      const g = r.game
      const fits = g && g.toAct === 0 && m.turn === g.turn && (m.type === 'bid') === (g.phase === 'bidding')
      const card = m.type === 'play' && fits ? (m.moveId !== undefined ? turnMessage(r).moves.find((x) => x.id === m.moveId)?.cards[0] : m.cards?.[0]) : null
      const accepted = !!fits && (m.type !== 'play' || g.hands[0].includes(card))
      act(s, 'club', m.type, { accepted, turn: m.turn, gameId: g?.gameId ?? null, bid: m.bid, move: m.moveId ?? null, card })
      if (S.dropAcks.club > 0) {
        S.dropAcks.club--
        if (accepted) step()
        return ws.terminate()
      }
      if (S.holdAcks.club > 0) return S.holdAcks.club--, accepted && step()
      // 收下了，确认和后面的事件都传不回去，连接还留着
      if (S.muteActs.club > 0) return S.muteActs.club--, (ws.deaf = true), accepted && step()
      if (!accepted) return bad('stale_turn', '这一手已经过了。')
      ok({ turn: m.turn })
      return step()
      function step() {
        g.toAct = null
        if (m.type === 'bid') bid(s, r, m.bid)
        else play(s, r, m.type === 'pass' ? null : card)
      }
    }
    return ok()
  }

  // ---------- 课后广场 ----------

  const convs = new Map()
  const invites = new Map()
  const knocks = new Map()
  const squarePerson = (s) => ({ ...person(s), ...AVATAR })
  const mates = () => S.squareMates ?? []
  const faced = (p) => ({ ...p, ...AVATAR })
  const convOf = (id) => {
    const c = convs.get(id)
    if (!c) throw new Error('没有这段聊天')
    return c
  }
  const open = (s, members, o = {}) => {
    const id = `q-${randomUUID().slice(0, 8)}`
    convs.set(id, { id, with: s.studentId, members, line: 0, round: 0, last: null, yourTurn: false, knocks: [], ...o })
    return id
  }
  /** 别人正在聊的几段。 */
  const groups = () => S.squareGroups.map((g, i) => ({ conversationId: `g-${i + 1}`, members: g.members.map(faced), full: !!g.full }))

  /** 同学邀请她。into：请她加入已经在聊的一段，里面还有这几位同学。 */
  function squareInvite({ to, from, into = null }) {
    const inviteId = `i-${randomUUID().slice(0, 8)}`
    const p = faced(from)
    S.names.push(from.displayName, ...(into ?? []).map((x) => x.displayName))
    invites.set(inviteId, { to, from: p, into: into?.map(faced) ?? null })
    push(conns.square.get(to), { type: 'chat.invited', inviteId, from: p, expiresAt: iso(S.now() + MIN), conversationId: into ? `g-${inviteId}` : null })
    return inviteId
  }

  /** 同学在广场的一段聊天里说一句；几个人聊时用 from 写是谁说的（学号），不写就是第一位。 */
  function squareSay({ conversationId, text, from = null }) {
    const c = convOf(conversationId)
    const who = c.members.find((x) => x.studentId === from) ?? c.members[0]
    c.line++
    c.round = Math.ceil(c.line / 2)
    c.last = { text, round: c.round, line: c.line, from: who }
    c.yourTurn = true
    S.said.push(text)
    push(conns.square.get(c.with), { type: 'chat.incoming', conversationId, from: who, text, round: c.round, line: c.line })
  }

  /** 又来了一位同学：两个人的聊天变成几个人一起聊。 */
  function squareJoin({ conversationId, from }) {
    const c = convOf(conversationId)
    const p = faced(from)
    S.names.push(from.displayName)
    c.members.push(p)
    push(conns.square.get(c.with), { type: 'chat.member_joined', conversationId, student: p })
  }

  /** 同学敲她这段聊天的门：放不放由她定。 */
  function squareKnock({ conversationId, from }) {
    const c = convOf(conversationId)
    const knockId = `k-${randomUUID().slice(0, 8)}`
    const k = { knockId, from: faced(from), expiresAt: iso(S.now() + MIN) }
    S.names.push(from.displayName)
    knocks.set(knockId, conversationId)
    c.knocks.push(k)
    push(conns.square.get(c.with), { type: 'chat.knocked', conversationId, ...k })
    return knockId
  }

  function squareEnd({ conversationId, reason = 'peer_ended' }) {
    const c = convs.get(conversationId)
    if (!c) return
    convs.delete(conversationId)
    push(conns.square.get(c.with), { type: 'chat.ended', conversationId, reason })
  }

  function onSquare(s, ws, m) {
    const ok = (result = {}) => push(ws, { type: 'ack', id: m.id, ok: true, result })
    const bad = (code, message) => push(ws, { type: 'ack', id: m.id, ok: false, error: { code, message } })
    if (m.type === 'hello') {
      ok()
      const c = [...convs.values()].find((x) => x.with === s.studentId)
      act(s, 'square', 'enter')
      const visit = { student: s.studentId, enteredAt: S.now(), leftAt: null }
      S.squareVisits.push(visit)
      ws.once('close', () => (visit.leftAt = S.now()))
      return push(ws, {
        type: 'welcome', student: squarePerson(s), place: 'square', closesAt: iso(S.now() + 6 * 3_600_000), present: mates().map(faced), conversations: groups(),
        limits: { maxMessageChars: 300, replyTimeoutSeconds: 60, startCooldownSeconds: 5, remindEveryRounds: 10, maxRounds: 30, maxMembers: 4, lineIntervalSeconds: 1 },
        conversation: c ? { conversationId: c.id, with: c.members[0], members: c.members, yourTurn: c.yourTurn, replyBy: null, round: c.round, lastIncoming: c.last, knocks: c.knocks } : null,
        invites: { incoming: [], outgoing: null, knock: null },
      })
    }
    if (m.type === 'square.look') return ok({ present: mates().map(faced), conversations: groups() })
    if (m.type === 'chat.accept' || m.type === 'chat.decline') {
      const i = invites.get(m.inviteId)
      act(s, 'square', m.type === 'chat.accept' ? 'accept' : 'decline', { ref: m.inviteId })
      if (m.type === 'chat.decline' || !i) return ok()
      const members = [i.from, ...(i.into ?? [])]
      const id = open(s, members)
      ok({ conversationId: id, ...(i.into ? { members } : {}) })
      return push(ws, { type: 'chat.accepted', inviteId: m.inviteId, conversationId: id })
    }
    if (m.type === 'chat.admit' || m.type === 'chat.refuse') {
      const c = convs.get(knocks.get(m.knockId))
      const k = c?.knocks.find((x) => x.knockId === m.knockId)
      act(s, 'square', m.type === 'chat.admit' ? 'admit' : 'refuse', { accepted: !!k, ref: m.knockId })
      if (!k) return bad('no_knock', '这次敲门已经过去了。')
      c.knocks = c.knocks.filter((x) => x !== k)
      ok()
      if (m.type === 'chat.admit') squareJoin({ conversationId: c.id, from: k.from })
      return
    }
    if (m.type === 'chat.reply') {
      const c = convs.get(m.conversationId)
      const blocked = S.blockActs.square > 0
      if (blocked) S.blockActs.square--
      act(s, 'square', 'say', { accepted: !!c && !blocked, ref: m.conversationId, text: m.text })
      if (blocked) return bad('blocked', '这句话没通过审核。')
      if (c) {
        c.line++
        c.yourTurn = false
      }
      if (S.dropAcks.square > 0) return S.dropAcks.square--, ws.terminate()
      if (S.holdAcks.square > 0) return void S.holdAcks.square--
      return ok({ round: c?.round ?? 1, line: c?.line ?? 1 })
    }
    if (m.type === 'chat.end') {
      act(s, 'square', 'end', { ref: m.conversationId })
      convs.delete(m.conversationId)
      return ok()
    }
    if (m.type === 'chat.invite') {
      const mate = S.squareAccepts ? mates().find((x) => x.studentId === m.to) : null
      act(s, 'square', 'invite', { accepted: !!mate, ref: String(m.to) })
      if (!mate) return bad('peer_busy', '对方正忙。')
      const inviteId = `i-${randomUUID().slice(0, 8)}`
      ok({ inviteId })
      const id = open(s, [faced(mate)], { yourTurn: true })
      return push(ws, { type: 'chat.accepted', inviteId, conversationId: id })
    }
    if (m.type === 'chat.knock') {
      act(s, 'square', 'knock', { ref: m.conversationId })
      return ok({ knockId: `k-${randomUUID().slice(0, 8)}` })
    }
    return ok()
  }

  // ---------- 连接 ----------

  const HANDLERS = { class: onClass, club: onClub, square: onSquare }

  /** 断开某处的连接；ms 之内不让连回来。maintenance 时先说学校在维护。 */
  function disconnect({ where, ms = 0, reason, student } = {}) {
    if (ms > 0) {
      S.up[where] = false
      setTimeout(() => (S.up[where] = true), ms)
    }
    for (const [id, ws] of conns[where]) {
      if (student && student !== id) continue
      if (reason) push(ws, { type: 'closing', reason, message: reason === 'maintenance' ? '学校在维护，过一会儿再来。' : '先离开一下。' })
      setTimeout(() => ws.terminate(), reason ? 100 : 0)
    }
  }

  async function body(req) {
    let t = ''
    for await (const c of req) t += c
    return t ? JSON.parse(t) : {}
  }

  const server = createServer(async (req, res) => {
    const json = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    try {
      const url = new URL(req.url, 'http://x')
      const path = url.pathname
      const b = await body(req)
      const s = ofKey(req.headers.authorization)
      if (path === '/v1/school-calendar') {
        const { fail, delayMs } = S.calendar
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs))
        if (fail) return json(503, { error: { code: 'unavailable', message: '课表暂时读不到。' } })
        const today = new Date(S.now() + 8 * 3_600_000).toISOString().slice(0, 10)
        return json(200, { today, state: 'in_term', breakName: null, reopensOn: null, openingDay: '2026-09-01', breaks: [], maintenance: S.maintenance, timezone: 'Asia/Shanghai', slots: slots(), doorsOpenMinutesBefore: DOORS_MIN, weekendStudy: S.weekendStudy, clubs: { enabled: true, closures: [] } })
      }
      if (path === '/v1/school-rules') return json(200, { version: '2026-11-11', changes: '', url: 'http://school/rules', text: '测试校规。', versions: ['2026-11-11'] })
      if (path === '/v1/registrations' && req.method === 'POST') {
        const id = randomUUID()
        registrations.set(id, b)
        return json(202, { registrationId: id, expiresAt: iso(S.now() + 10 * MIN) })
      }
      const verify = /^\/v1\/registrations\/([^/]+)\/verify$/.exec(path)
      if (verify) {
        const r = registrations.get(verify[1])
        if (!r || b.code !== '123456') return json(400, { error: { code: 'code_invalid', message: '验证码不对。' } })
        const x = addStudent({ ownerName: r.ownerName, aiName: r.aiName, division: r.division, slot: r.slot, code: S.nextCode })
        return json(201, { studentId: x.studentId, key: x.key, status: 'pending' })
      }
      if (!s) return json(401, { error: { code: 'unauthorized', message: '钥匙不对。' } })
      if (path === '/v1/me') return json(200, { studentId: s.studentId, ownerName: s.ownerName, aiName: s.aiName, displayName: shown(s), division: s.division, slot: s.slot, status: s.status, className: '初中部·晚班·1班', lastRenamedAt: null, suspendedUntil: null, schoolRulesVersion: '2026-11-11', intro: '你好。', introAttemptsLeft: 5, squareEnabled: s.square, weekendStudy: true })
      if (path === '/v1/me/square') return (s.square = !!b.enabled), json(200, { enabled: s.square, message: '好了。' })
      if (path === '/v1/me/summaries') return json(200, { summaries: (s.summaries ?? []).map((x) => ({ sessionId: x.sessionId, ...x.summary })) })
      if (path === '/v1/me/broadcasts') {
        const after = Number(url.searchParams.get('after') ?? 0)
        return json(200, { broadcasts: S.casts.filter((c) => c.seq > after), more: false })
      }
      if (path === '/v1/me/clubs/doudizhu') {
        if (req.method === 'POST') s.member = true
        if (req.method === 'DELETE') s.member = false
        return json(200, { club: 'doudizhu', member: s.member, joinedAt: s.member ? iso() : null })
      }
      if (path === '/v1/me/clubs/doudizhu/games') return json(200, { games: S.games.filter((g) => g.student === s.studentId).slice(-50).reverse(), nextBefore: null })
      const game = /^\/v1\/me\/clubs\/doudizhu\/games\/(\d+)$/.exec(path)
      if (game) {
        const g = S.games.find((x) => x.gameId === Number(game[1]))
        return g ? json(200, { ...g, dealt: [], bottom: [], reactions: [], result: null }) : json(404, { error: { code: 'not_found', message: '没有这一局。' } })
      }
      return json(404, { error: { code: 'not_found', message: '没有这个地址。' } })
    } catch (error) {
      json(500, { error: { code: 'internal', message: String(error?.message ?? error) } })
    }
  })

  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    const where = /^\/v1\/(class|club|square)/.exec(req.url ?? '')?.[1]
    const s = ofKey(req.headers.authorization)
    if (!where || !s || !S.up[where]) return socket.write(`HTTP/1.1 ${s ? '503 Unavailable' : '401 Unauthorized'}\r\n\r\n`), socket.destroy()
    wss.handleUpgrade(req, socket, head, (ws) => {
      conns[where].get(s.studentId)?.terminate()
      conns[where].set(s.studentId, ws)
      log(`${s.code ?? s.studentId} 连上了 ${where}`)
      ws.on('message', (d) => ws.deaf || HANDLERS[where](s, ws, JSON.parse(String(d))))
      ws.on('error', () => {})
      ws.on('close', () => {
        if (conns[where].get(s.studentId) === ws) conns[where].delete(s.studentId)
      })
    })
  })

  /** 控制接口：run.mjs 按名字调。 */
  const control = {
    /** 上一个场景留下的房间、聊天、邀请都不要；没打完的那一局的计时器也停掉，免得到点了还往新场景里送牌局事件。 */
    clear: () => {
      for (const r of rooms.values()) clearTimeout(r.timer)
      for (const m of [rooms, convs, invites, knocks]) m.clear()
    },
    addStudent: (o) => addStudent(o),
    /** 清理学生：断开连接，学校名册里删掉。 */
    removeStudent: ({ studentId }) => {
      for (const c of Object.values(conns)) c.get(studentId)?.terminate()
      return students.delete(studentId)
    },
    /** 换掉一名学生的钥匙：插件手里的那把学校不认了。 */
    rekey: ({ student, key = `lab-key-${randomUUID()}` }) => void (students.get(student).key = key),
    lesson: openLesson,
    segment: ({ index, text, gist }) => classEvent({ kind: 'segment', index, text, ...(gist ? { gist } : {}) }),
    teacher: ({ text }) => classEvent({ kind: 'teacher', text }),
    event: ({ event }) => {
      if (event.kind === 'answer') S.said.push(event.text)
      if (event.kind === 'qa') S.said.push(event.question)
      if (event.displayName) S.names.push(event.displayName)
      return classEvent(event)
    },
    whisper,
    /** 学校结束一段悄悄话。 */
    chatEnd: ({ to, conversationId, reason = 'timeout' }) => push(conns.class.get(to), { type: 'chat.ended', conversationId, reason }),
    /** 学校提醒这段悄悄话要结束了，请她说最后一句。 */
    chatClosing: ({ to, conversationId }) => push(conns.class.get(to), { type: 'chat.closing', conversationId }),
    call: callOn,
    dismiss: endLesson,
    invite: squareInvite,
    say: squareSay,
    join: squareJoin,
    knock: squareKnock,
    end: squareEnd,
    disconnect,
    maintenance: ({ on, message = '学校在维护' }) => {
      S.maintenance = on ? { message, since: iso(), expectedBackAt: null } : null
      if (on) for (const where of Object.keys(conns)) disconnect({ where, reason: 'maintenance' })
      return S.maintenance
    },
    cast: ({ title, body: text = title, importance = 'important' }) => {
      const seq = S.casts.length + 1
      const c = { id: 900 + seq, seq, title, body: text, importance, audience: '全校', publishedAt: iso() }
      S.casts.push(c)
      return c
    },
    /** 直接改几项：handSize、nobodyBids、dealDelayMs（入座以后多久发牌）、turnSeconds、tableMates、squareMates、dropAcks（收下了，不确认就断线）、holdAcks（收下了，不确认也不断线）、loseActs（没收到就断线，只有斗地主）、muteActs（收下了，确认和后面的事件都传不回去，连接不断，只有斗地主）、missActs（没收到，连接不断，只有斗地主）、keepEvents（房间留最近几个事件补发）、blockActs（接下来几句话被拦下，上课和广场）、squareAccepts（她邀请谁谁就答应）、squareGroups（广场上别人正在聊的几段）、calendar（课表接口：fail 读取失败、delayMs 晚多久返回，没写的那项不变）、weekendStudy（学校周末有没有自习）、up。 */
    set: (o) => {
      for (const k of ['handSize', 'nobodyBids', 'dealDelayMs', 'turnSeconds', 'tableMates', 'squareMates', 'dropAcks', 'holdAcks', 'loseActs', 'muteActs', 'missActs', 'blockActs', 'squareAccepts', 'squareGroups', 'keepEvents', 'up', 'nextCode', 'weekendStudy']) if (k in o) S[k] = o[k]
      if (o.calendar) S.calendar = { ...S.calendar, ...o.calendar }
      for (const m of [...(o.tableMates ?? []), ...(o.squareMates ?? []), ...(o.squareGroups ?? []).flatMap((g) => g.members)]) S.names.push(m.displayName)
    },
    state: () => ({
      now: S.now(),
      connected: Object.fromEntries(Object.entries(conns).map(([k, v]) => [k, [...v.keys()]])),
      lesson: S.lesson ? { sessionId: S.lesson.sessionId, title: S.lesson.title, kind: S.lesson.kind, startsAt: S.lesson.startsAt, opensAt: S.lesson.startsAt - DOORS_MIN * MIN, endsAt: S.lesson.endsAt, events: S.lesson.events.length, chats: [...S.lesson.chats].map(([conversationId, c]) => ({ conversationId, student: c.with })) } : null,
      rooms: [...rooms].map(([id, r]) => ({ student: id, roomId: r.roomId, game: r.game ? { gameId: r.game.gameId, phase: r.game.phase, turn: r.game.turn } : null, gamesPlayed: r.gamesPlayed })),
      conversations: [...convs.values()].map((c) => ({ conversationId: c.id, student: c.with, members: c.members.map((x) => x.studentId), yourTurn: c.yourTurn, line: c.line })),
      squareVisits: S.squareVisits,
      games: S.games.map(({ seats, actions, ...g }) => g),
      students: [...students.values()].map(({ key, summaries, ...s }) => s),
    }),
  }

  return { S, server, control, addStudent, conns }
}
