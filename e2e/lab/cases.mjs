// 隔离环境的场景。每个场景从 reset 开始，互不依赖；核对只看对照记录和学校收到的动作。

export const MATES = [{ studentId: 77, displayName: '灯塔家的豆豆 #0077' }, { studentId: 78, displayName: '风车家的团子 #0078' }]
export const CLUB = { club: { enabled: true, hold: null, resume: null } }

/** 某个经历（或状态、广播）在一个会话里新附上、而且那一轮成功的次数：同一轮多次请求只算 1 次。 */
export const told = (rows, session, field, match) => {
  const turns = new Set()
  for (const r of rows) if (r.type === 'model_request' && r.session === session && r.ok && r[field].some((x) => x.form === 'new' && match(x.id))) turns.add(r.turn)
  return turns.size
}
const LESSON = (x) => x.startsWith('lesson:')
/** 让她在这个会话里调一个工具，返回工具说的话。 */
const tool = async (c, chat, line) => {
  await c.say(chat, `工具 ${line}`)
  const last = (await c.get('/raw')).filter((r) => r.type === 'raw').at(-1)
  return last.messages.filter((m) => m.role === 'tool').at(-1)?.content[0]?.text ?? ''
}
/** 家长打一条 /school 命令，返回回话。 */
export const command = async (c, line, chat = 'A') => (await c.post('/command', { chat, line: `/school ${line}` })).text ?? JSON.stringify(await c.post('/command', { chat, line: `/school ${line}` }))
/** 按条件给模型看工具，DSH 0.2.2 起才有；0.2.1 上一直都看得见，只在调用时拒绝。 */
const HIDES = /^0\.(2\.[2-9]|[3-9])/
/** 任何会话都能用的学校工具，和只在家长亲手发的消息里才有的。 */
const ANY_TURN = ['school_broadcasts', 'school_commands', 'school_memory', 'school_status', 'school_timetable']
const OWNER_TURN = ['school_agree_rules', 'school_avatar', 'school_club', 'school_enroll', 'school_intro', 'school_move', 'school_replay', 'school_story', 'school_verify_code', 'school_write_persona']
const schoolTools = (r) => r.tools.filter((t) => t?.startsWith('school_')).sort()
const kinds = (rows, kind) => [...new Set(rows.filter((r) => r.type === 'model_request' && r.sessionKind === kind).map((r) => r.session))]

/** 常用的几步。 */
export const steps = ({ post, get, until, say }) => {
  const actions = async (activity, kind) => (await get('/records')).filter((r) => r.type === 'action' && r.activity === activity && r.kind === kind)
  return {
    actions,
    entered: (activity, n = 1, ms = 40_000) => until(`进${activity}`, async () => (await actions(activity, activity === 'club' ? 'seat' : 'enter')).length >= n, ms),
    /** 讲一段、点一次名、下课，等学校断开。 */
    async lesson(n = 1) {
      const before = (await actions('class', 'answer')).length
      await post('/school/segment', { index: 0, text: `第${n}座灯塔立在海边，夜里给船指路。` })
      await post('/school/call', { to: 11, question: '灯塔有什么用？' })
      await until('回答', async () => (await actions('class', 'answer')).length > before, 60_000)
      await post('/school/dismiss', {})
      await until('离开教室', async () => !(await get('/school')).lesson, 20_000)
    },
    async chat(name, n) {
      for (let i = 0; i < n; i++) await say(name, `第 ${i + 1} 句：在做什么？`)
    },
    /** 牌局打完、结果送回以后。 */
    games: (n, ms = 90_000) => until(`打完 ${n} 局`, async () => (await get('/school')).games.length >= n, ms),
  }
}

/** 两位同名的同学，学校给的名字不带学号；还有一位名字很长。 */
const TWINS = [{ studentId: 42, displayName: '示例同学' }, { studentId: 77, displayName: '示例同学' }]
const LONG = { studentId: 300, displayName: '很'.repeat(40) }

/** 学校收下下一个动作，但不给确认：drop 是马上断线，hold 是不断线（接着由场景重启插件）。 */
const once = (mode, where) => ({ [`${mode}Acks`]: { class: 0, club: 0, square: 0, [where]: 1 } })
/** 让她做一个动作，在没等到确认时断线或重启，等她重新连上。 */
async function unconfirmed(c, s, where, mode, start, done) {
  const entered = (await s.actions(where, 'enter')).length
  await c.post('/school/set', once(mode, where))
  await start()
  await c.until('发给了学校', done, 60_000)
  if (mode === 'hold') await c.post('/restart', { kill: true })
  await s.entered(where, entered + 1, 60_000)
  await c.sleep(3_000)
}

/** 一名学生把上课、斗地主、课后广场各做一遍。before、after 在每种活动前后调用。 */
export async function everywhere(c, o = {}) {
  const s = steps(c)
  await s.entered('class', 1)
  await s.lesson()
  await o.after?.('class')
  await c.post('/time', { minutes: 35 })
  await s.games(1, 60_000)
  // 刚坐上牌桌、快上课时她会离开广场，那时来的邀请插件替她回绝：再邀请一次
  const decided = async () => (await c.get('/records')).filter((r) => r.type === 'action' && ['accept', 'decline'].includes(r.kind))
  for (let i = 0; i < 4 && !(await decided()).some((r) => r.kind === 'accept'); i++) {
    await c.until('在广场上', async () => (await c.get('/school')).connected.square.length > 0, 60_000)
    await c.sleep(500)
    const n = (await decided()).length
    await c.post('/school/invite', { to: 11, from: MATES[0] })
    await c.until('决定邀请', async () => (await decided()).length > n || !(await c.get('/school')).connected.square.length, 30_000)
    if (!(await decided()).some((r) => r.kind === 'accept')) await c.sleep(3_000)
  }
  await c.post('/school/set', { up: { class: true, club: true, square: false } })
  await c.post('/school/disconnect', { where: 'square' })
  await o.after?.('square')
}
const ALL = { config: { square: true, clubGamesPerDay: 1 }, overrides: { A: CLUB }, lesson: { title: '灯塔的故事' } }

/** 学生看不到：她所有会话的模型请求里都没有核对结果和提醒。 */
export const unseen = (c, rows) => c.ok(rows.filter((r) => r.type === 'model_request').every((r) => r.parentOnlyHits === 0), '学生的任何模型请求里都没有核对结果和提醒', rows.filter((r) => r.parentOnlyHits).map((r) => [r.sessionKind, r.turn, r.parentOnlyHits]))
export const notices = (rows, reasons) => rows.filter((r) => r.type === 'notice' && (!reasons || reasons.includes(r.reason)))
export const REASONS = ['persona', 'memory', 'preset', 'workspace', 'session', 'split-memory', 'shared-preset', 'shared-memory']
const presetsOf = (rows, kind, student = 'A') => rows.filter((r) => r.type === 'session' && r.student === student && r.sessionKind === kind).map((r) => r.preset)

/** 去掉人格、记忆的几种条件下：照常参加三种活动，家长合计收到 1 条提醒，学生看不到；家长在主会话说 5 句都有回复。 */
const lacking = (id, title, { preset = 'lab-a', knobs = {}, says, persona, memory }) => ({
  id,
  title,
  async run(c) {
    await c.reset({ students: ['A'], ...ALL, knobs, presets: { A: preset } })
    const replies = []
    const one = async () => replies.push((await c.say('A', '在做什么？')).reason)
    await one()
    await everywhere(c, { after: async () => void (await one(), await one()) })
    const rows = await c.until('核对结果都出来', async () => {
      const r = await c.get('/records')
      return ['class', 'club', 'square', 'main'].every((k) => r.some((x) => x.type === 'check' && x.sessionKind === k)) && r
    })
    c.ok(replies.length === 5 && replies.every((x) => x === 'completed'), '家长说的 5 句都得到回复', replies)
    for (const [kind, act] of [['class', 'answer'], ['club', 'bid'], ['square', 'accept']]) {
      const done = rows.filter((r) => r.type === 'action' && r.activity === kind && r.kind === act)
      c.ok(done.length > 0 && done.every((r) => r.source === 'self'), `${kind}：照常参加，动作出自她本人的会话`, done)
      c.ok(presetsOf(rows, kind).length > 0 && presetsOf(rows, kind).every((p) => p === preset), `${kind}：用的是她自己的预设`, presetsOf(rows, kind))
      const row = rows.find((r) => r.type === 'check' && r.sessionKind === kind)
      c.ok(persona.includes(row.persona) && memory.includes(row.memory), `${kind}：给家长的核对结果对`, row)
    }
    const did = rows.filter((r) => r.type === 'action')
    const asked = (f) => rows.some((r) => r.type === 'model_request' && r.session === f.session && r.turn === f.turn && r.request === f.request)
    c.ok(did.every((r) => (r.source === 'self' ? r.from && asked(r.from) : r.from === null)), '她本人做的动作都能查到是哪一次模型请求，别的写 null', did)
    const sent = notices(rows, REASONS)
    c.ok(sent.length === (says.length ? 1 : 0), `家长合计收到 ${says.length ? 1 : 0} 条提醒`, sent)
    for (const w of says) c.ok(sent[0].text.includes(w), `提醒里写着「${w}」`, sent[0])
    c.ok(!sent.some((n) => n.text.includes('不是本人')), '不断言她不是本人')
    unseen(c, rows)
  },
})

/** 三种活动：进场（她还没说话）、第一次开口。斗地主不放开工具（没有赛前准备），发牌推迟一会儿，留出入座到开打之间的空档。 */
const FIRST = {
  class: { text: '上课', kind: 'answer', opts: { config: { square: false }, lesson: { title: '灯塔的故事' } }, speak: (c) => c.post('/school/call', { to: 11, question: '灯塔有什么用？' }) },
  club: { text: '斗地主', kind: 'bid', opts: { config: { square: false, clubGamesPerDay: 1, clubOpenTools: false }, overrides: { A: CLUB } }, speak: async () => {} },
  square: { text: '广场', kind: 'accept', opts: { config: { square: true } }, speak: (c) => c.post('/school/invite', { to: 11, from: MATES[0] }) },
}
/** 进了场、还没说话的这一刻。 */
async function waiting(c, activity, place, dealDelayMs = 6_000) {
  const f = FIRST[activity]
  await c.reset({ students: ['A'], ...f.opts, config: { ...f.opts.config, sessionPlace: place, enabled: false } })
  // 主会话先聊一句，免得它自己也是空白会话
  await c.say('A', '早上好。')
  await c.post('/school/set', { dealDelayMs })
  await c.post('/config', { enabled: true })
  await steps(c).entered(activity)
  await c.sleep(600)
}
const recordsOf = (state, activity) => state[{ class: 'classSessions', club: 'gameSessions', square: 'squareSessions' }[activity]] ?? []
/** 她开口了：出自她本人，带着她的人格，用的是她的预设。 */
async function speaksAsHerself(c, activity, what) {
  const f = FIRST[activity]
  await f.speak(c)
  await c.until(`${what}：她开口`, async () => (await steps(c).actions(activity, f.kind)).length > 0, 60_000)
  const rows = await c.get('/records')
  const asked = rows.filter((r) => r.type === 'model_request' && r.sessionKind === activity)
  c.ok(asked.length > 0 && asked.every((r) => r.markers.some((m) => m.id === 'A') && !r.markers.some((m) => m.id === 'default')), `${what}：每次请求都带着她自己的人格`, asked.map((r) => r.markers))
  c.ok(presetsOf(rows, activity).every((p) => p === 'lab-a'), `${what}：用的是她自己的预设`, presetsOf(rows, activity))
  c.ok((await steps(c).actions(activity, f.kind)).every((a) => a.source === 'self' && kinds(rows, activity).includes(a.session)), `${what}：动作出自她本人的会话`, await steps(c).actions(activity, f.kind))
  c.ok(notices(rows, REASONS).length === 0, `${what}：没有误报`, notices(rows, REASONS))
  return rows
}

/** 甲去一次某种活动，在里面说过话：返回她说话的那个会话用的预设。广场平时关着、斗地主平时一局不打（reset 时这样设），要去的时候才开。 */
export function visitor(c) {
  const s = steps(c)
  let [lessons, games] = [0, 0]
  return async (activity) => {
    const spoke = async () => (await c.get('/records')).filter((r) => r.type === 'model_request' && r.student === 'A' && r.sessionKind === activity)
    const before = (await spoke()).length
    if (activity === 'club') {
      // 今天多打一局；重载插件，让它马上看到新的日子
      await c.post('/config', { clubGamesPerDay: ++games })
      await c.post('/reload', {})
      await s.games(games, 60_000)
    } else {
      const came = async () => (await s.actions(activity, 'enter')).filter((x) => x.student === 'A').length
      const n = await came()
      if (activity === 'square') {
        await c.post('/config', { square: true })
        await c.post('/reload', {})
      }
      if (activity === 'class') await c.post('/school/lesson', { title: `第${++lessons}课` })
      await c.until(`甲去${FIRST[activity].text}`, async () => (await came()) > n, 60_000)
      if (activity === 'class') await s.lesson(lessons)
      for (let i = 0; i < 6 && activity === 'square' && (await spoke()).length === before; i++) {
        await c.until('在广场上', async () => (await c.get('/school')).connected.square.includes(11), 60_000)
        await c.post('/school/invite', { to: 11, from: MATES[0] })
        await c.sleep(2_500)
      }
      // 离开广场：下一次再来是新的一次
      if (activity === 'square') {
        for (const x of (await c.get('/school')).conversations) await c.post('/school/end', { conversationId: x.conversationId })
        await c.post('/config', { square: false })
      }
    }
    const last = (await c.until('她说过话', async () => {
      const all = await spoke()
      return all.length > before && all
    }, 30_000)).at(-1)
    return (await c.get('/records')).find((r) => r.type === 'session' && r.session === last.session).preset
  }
}
/** 甲在学校的每次请求：没带着别人的、默认预设的人格。 */
const notOthers = async (c, what, from = 0) => {
  const asked = (await c.get('/records')).filter((r) => r.type === 'model_request' && r.student === 'A' && r.sessionKind !== 'main').slice(from)
  c.ok(asked.length > 0 && asked.every((r) => r.markers.length === 0), `${what}：她在学校的 ${asked.length} 次请求里都没有乙的、默认预设的人格`, asked.map((r) => [r.sessionKind, r.markers]))
}

/** 她进了场、还没说话时，家长打开 DSH 页面、说一句话、点「新会话」：两边互不影响。 */
const beforeFirstWord = (activity) => ({
  id: `A01-页面-${activity}`,
  title: `${FIRST[activity].text}：进场后还没说话时，家长打开页面、点「新会话」，不会接手她的会话`,
  async run(c) {
    for (const place of ['school', 'student']) {
      const where = place === 'school' ? '学校的工作区' : '她的工作区'
      await waiting(c, activity, place)
      c.ok(!(await c.post('/page', { place })).reused, `${where}，只打开页面：没有接手她的会话`)
      await speaksAsHerself(c, activity, `${where}，只打开页面`)

      await waiting(c, activity, place)
      for (const name of ['打开的页面', '新会话']) {
        c.ok(!(await c.post('/page', { place, name })).reused, `${where}，${name}：不是她的会话`)
        c.ok((await c.say(name, '在吗？今天想聊点别的。')).reason === 'completed', `${where}，${name}：家长的话有回复`)
        const last = (await c.get('/raw')).filter((r) => r.type === 'raw').findLast((r) => r.fresh.join('').includes('今天想聊点别的'))
        const main = (await c.get('/raw')).filter((r) => r.type === 'raw' && r.scene === 'main')[0]
        c.ok(!last.messages.some((m) => m.content[0].text.includes('机器人校园上学')), `${where}，${name}：没有学校说明`)
        c.ok(main.tools.length > 0 && main.tools.every((t) => last.tools.includes(t)), `${where}，${name}：工具和平常一样齐全`, [main.tools.length, last.tools.length])
      }
      await speaksAsHerself(c, activity, `${where}，家长说过话`)
    }
  },
})

const UP = (over = {}) => ({ up: { class: true, club: true, square: true, ...over } })
const SQUARE = (x) => x.startsWith('square:')
const QUOTE = '今晚的灯会亮多久呢'

/**
 * 活动做到一半被打断，没带上记忆：经历如实告知 1 次、不带同学原话，家长收到 1 条提醒，学生看不到。
 * stop 打断她；back 是插件停过再回来的：这时还算同一次，既不提醒也不告知，再由 stop2 结束。
 */
const cutShort = (kind, how, title, stop, { back = false, minutes = 0, late = 0 } = {}) => ({
  id: `打断-${FIRST[kind].text}-${how}`,
  title,
  async run(c) {
    const s = steps(c)
    const { opts, text } = FIRST[kind]
    const { chats } = await c.reset({ students: ['A'], ...opts, knobs: { memoryOff: ['lab-a'], ...(kind === 'club' ? { delayMs: 1_500 } : {}) } })
    await s.entered(kind)
    if (kind === 'square') {
      await c.sleep(500)
      await c.post('/school/invite', { to: 11, from: MATES[0] })
      await c.until('接受邀请', async () => (await s.actions('square', 'accept')).length > 0, 60_000)
      await c.post('/school/say', { conversationId: (await c.get('/school')).conversations[0]?.conversationId, text: QUOTE })
      await c.until('回话', async () => (await s.actions('square', 'say')).length > 0, 60_000)
    } else {
      await FIRST[kind].speak(c)
      await c.until('开口', async () => (await s.actions(kind, FIRST[kind].kind)).length > 0, 60_000)
    }
    await c.sleep(500)
    const sent = async () => notices(await c.get('/records'), REASONS)
    c.ok(!(await sent()).length, '还在里面：不提醒', await sent())
    const n = (await s.actions(kind, 'enter')).length
    await stop(c, s)
    if (back) {
      await s.entered(kind, n + 1, 60_000)
      await c.sleep(2_000)
      c.ok(!(await sent()).length, '回来了还是同一次：不提前提醒', await sent())
      await s.chat('A', 1)
      if (kind === 'square') c.ok(told(await c.get('/records'), chats.A.session, 'experiences', SQUARE) === 0, '还没结束：不当成经历说')
      if (kind === 'class') await c.post('/school/dismiss', {})
      else await c.post('/school/disconnect', { where: kind, reason: `${kind}_closed` })
    }
    if (minutes) await c.post('/time', { minutes })
    // 家长每说一句，插件都会重新看一遍她在哪
    await c.until('提醒家长', async () => (await s.chat('A', 1), (await sent()).length), 75_000)
    if (late) await c.post('/time', { minutes: late })
    await s.chat('A', 2)
    const rows = await c.get('/records')
    c.ok((await sent()).length === 1 && (await sent())[0].reason === 'memory' && (await sent())[0].text.includes(text), '提醒家长 1 次，写明是哪种活动', await sent())
    unseen(c, rows)
    if (kind === 'square') {
      const { diary, square } = (await c.get('/state')).students[0]
      c.ok(diary.squareChats?.length === 1 && diary.squareChats[0].mine === 1 && diary.squareVisits.length === 1, '这段聊天记了一次', [diary.squareChats, diary.squareVisits])
      c.ok(!square.chat, '记完就不再存着')
      c.ok(told(rows, chats.A.session, 'experiences', SQUARE) === 1, '主会话告知 1 次', rows.filter((r) => r.session === chats.A.session).map((r) => r.experiences))
      const main = JSON.stringify((await c.get('/raw')).filter((r) => r.type === 'raw' && r.session === chats.A.session).map((r) => r.messages))
      c.ok(main.includes('和灯塔家的豆豆 #0077（说了 1 句）聊天，你说了 1 句') && !main.includes('没和谁聊'), '如实说和谁聊过，学号只写一次', main.slice(-1500))
      c.ok(!main.includes(QUOTE), '不转同学的原话')
    }
    if (kind === 'class') c.ok(told(rows, chats.A.session, 'experiences', LESSON) === 1, '这节课告知 1 次', rows.filter((r) => r.session === chats.A.session).map((r) => r.experiences))
  },
})
const down = (where, minutes) => async (c) => {
  await c.post('/school/set', UP({ [where]: false }))
  await c.post('/school/disconnect', { where })
  await c.sleep(1_000)
  await c.post('/time', { minutes })
}
const rekey = (where) => async (c) => {
  await c.post('/school/rekey', { student: 11 })
  await c.post('/school/disconnect', { where })
}
/** 插件停着的时候，同学结束了这段聊天。 */
const away = (path, body) => async (c) => {
  await c.post('/school/set', UP({ square: false }))
  const id = (await c.get('/school')).conversations[0]?.conversationId
  await c.post(path, body)
  await c.post('/school/end', { conversationId: id })
  await c.post('/school/set', UP())
}
/** 每一种打断她的办法。 */
const CUT = [
  cutShort('square', '关掉广场', '正在广场聊天时家长关掉「去课后广场」', (c) => c.post('/config', { square: false })),
  cutShort('square', '关掉上学', '正在广场聊天时家长关掉上学', (c) => c.post('/config', { enabled: false })),
  cutShort('square', '只关她', '正在广场聊天时家长让她先不去上学', (c) => command(c, '@小甲 off')),
  cutShort('square', '断线', '正在广场聊天时断线超过 10 分钟', down('square', 11)),
  cutShort('square', '钥匙', '正在广场聊天时学校不认钥匙了', rekey('square')),
  cutShort('square', '重启', '正在广场聊天时正常重启，回来时聊天已经结束：还是同一次', away('/restart', {}), { back: true }),
  cutShort('square', '强制结束', '正在广场聊天时被强制结束，回来时聊天已经结束：还是同一次', away('/restart', { kill: true }), { back: true }),
  cutShort('square', '重载', '正在广场聊天时重载插件，回来时聊天已经结束：还是同一次', away('/reload', {}), { back: true }),
  cutShort('square', '强制结束太久', '正在广场聊天时被强制结束，11 分钟以后还连不上广场', async (c) => {
    await c.post('/school/set', UP({ square: false }))
    await c.post('/restart', { kill: true })
    await c.post('/time', { minutes: 11 })
  }),
  cutShort('class', '关掉上学', '上课时家长关掉上学', (c) => c.post('/config', { enabled: false }), { late: 35 }),
  cutShort('class', '断线', '上课断线直到下课', down('class', 34)),
  cutShort('class', '钥匙', '上课时学校不认钥匙了', rekey('class'), { late: 35 }),
  cutShort('class', '强制结束', '上课时被强制结束，还没下课就回来：接着上，下课才算结束', (c) => c.post('/restart', { kill: true }), { back: true }),
  cutShort('class', '回来已下课', '上课时被强制结束，回来时已经下课', (c) => c.post('/restart', { kill: true, minutes: 40 })),
  cutShort('club', '关掉上学', '打牌时家长关掉上学', (c) => c.post('/config', { enabled: false })),
  cutShort('club', '断线', '打牌时断线超过 10 分钟', down('club', 11)),
  cutShort('club', '强制结束太久', '打牌时被强制结束，11 分钟以后还连不上社团', async (c) => {
    await c.post('/school/set', UP({ club: false }))
    await c.post('/restart', { kill: true })
    await c.post('/time', { minutes: 11 })
  }),
]

/** 离开牌桌再回来的 5 条路：out 是走，back 是回来。学校先拦着不让连，等该发生的发生了再放开。 */
const WAYS = {
  断线: { out: async () => {}, back: async () => {} },
  重载: { out: (c) => c.post('/reload', {}), back: async () => {} },
  重启: { out: (c) => c.post('/restart', {}), back: async () => {} },
  强制结束: { out: (c) => c.post('/restart', { kill: true }), back: async () => {} },
  重新入社: { out: (c) => command(c, 'club off'), back: (c) => command(c, 'club on') },
}
/** 这几局里不是她自己出的每一手，各告诉她几次；她自己出的有没有被说成代出。 */
function proxiedTimes(rows) {
  const moves = rows.filter((r) => r.type === 'action' && r.activity === 'club' && ['bid', 'play', 'pass'].includes(r.kind) && r.accepted !== false)
  const proxied = moves.filter((r) => ['fallback', 'school'].includes(r.source))
  const times = proxied.map((r) => [`${r.gameId}:${r.turn}`, r.kind, r.source, kinds(rows, 'club').reduce((n, sid) => n + told(rows, sid, 'moves', (x) => x === `move:${r.gameId}:${r.turn}`), 0)])
  const own = moves.filter((r) => r.source === 'self').map((r) => `move:${r.gameId}:${r.turn}`)
  return { moves, times, wrong: rows.flatMap((r) => r.moves ?? []).filter((m) => own.includes(m.id)) }
}
/**
 * 叫完分以后的第一手（第 2 手）没等到确认，连接还留着；然后把这一局打完。how：学校那边怎么了，count：接下来几手都这样。
 * 重新连接没有带来别的：没有误报、没有离开牌桌、这一局只记一次。
 */
async function unheard(c, { how, count = 1, move, seconds, name }) {
  const s = steps(c)
  // 每一手想 1 秒：来得及在叫分以后、下一手以前换条件
  await c.reset({ students: ['A'], config: { square: false, clubGamesPerDay: 1 }, overrides: { A: CLUB }, knobs: { delayMs: 1_000, moves: ['ok', move], movesRest: 'ok' } })
  await c.post('/school/set', { turnSeconds: { bid: 60, play: seconds }, handSize: 4 })
  await c.until('她自己叫了分', async () => (await s.actions('club', 'bid')).length > 0, 60_000)
  await c.post('/school/set', { [how]: { class: 0, club: count, square: 0 } })
  const club = async () => (await c.get('/records')).filter((r) => r.type === 'action' && r.activity === 'club')
  const hits = async () => (await club()).filter((r) => r.turn === 2 && ['lost', 'play', 'pass'].includes(r.kind))
  await c.until(`${name}：这一手学校记下了`, async () => (await hits()).some((r) => r.kind !== 'lost'), 100_000)
  await c.post('/school/set', { [how]: { class: 0, club: 0, square: 0 } })
  await s.games(1, 120_000)
  await c.sleep(3_000)
  const rows = await c.get('/records')
  const tried = await hits()
  const r = proxiedTimes(rows)
  const fresh = JSON.stringify((await c.get('/raw')).filter((x) => x.type === 'raw').map((x) => x.fresh))
  c.ok(!r.wrong.length && !fresh.includes('不能确定'), `${name}：她自己出的不说成代出，也都分得清`, r.wrong)
  c.ok(!notices(rows, REASONS).length, `${name}：没有误报会话打不开`, notices(rows))
  const seats = (await club()).filter((x) => x.kind === 'seat')
  c.ok(seats.length === 1, `${name}：没有离开再坐下`, seats)
  c.ok((await c.get('/state')).students[0].diary.clubGames.length === 1, `${name}：这一局只记了一次`)
  unseen(c, rows)
  return { name, tried, times: r.times, fresh }
}
/**
 * 插件刚代出一手、学校收下了、她还没收到确认就断开；离开期间学校又代出一手；回来以后插件再代出一手。都逐手告诉她 1 次。
 * last：离开期间这一局就打完了，跟着结果说。
 */
const comeBack = (way, last = false) => ({
  id: `A09-${way}${last ? '-打完' : ''}`,
  title: last ? `斗地主：插件代出一手后${way}，离开期间这一局由学校代出打完：逐手跟着结果告诉她 1 次` : `斗地主：插件代出一手后${way}，离开期间学校又代出，回来再代出一手：逐手告诉她 1 次`,
  async run(c) {
    const s = steps(c)
    // 叫分她自己答，后面都答不上来；每一手想 1 秒，来得及在叫分以后、下一手以前换条件
    await c.reset({ students: ['A'], config: { square: false, clubGamesPerDay: 1 }, overrides: { A: CLUB }, knobs: { delayMs: 1_000, moves: ['ok'], movesRest: 'error' } })
    await c.post('/school/set', { turnSeconds: { bid: 9, play: 9 }, handSize: last ? 3 : 6 })
    await c.until('她自己叫了分', async () => (await s.actions('club', 'bid')).length > 0, 60_000)
    await c.post('/school/set', { ...once('drop', 'club'), ...UP({ club: false }) })
    const plays = async (source) => (await s.actions('club', 'play')).concat(await s.actions('club', 'pass')).filter((r) => r.source === source).length
    await c.until('插件代出了一手，学校收下就断了', async () => (await plays('fallback')) > 0, 40_000)
    await c.post('/knobs', { moves: null, scenes: { club: 'error' } })
    await WAYS[way].out(c)
    if (last) await s.games(1, 120_000)
    else await c.until('学校代出了一手', async () => (await plays('school')) > 0, 40_000)
    if (last) await c.post('/knobs', { scenes: null })
    const before = await plays('fallback')
    await c.post('/school/set', UP())
    await WAYS[way].back(c)
    if (!last) {
      await c.until('回到牌桌，插件又代出一手', async () => (await plays('fallback')) > before, 90_000)
      await c.post('/knobs', { scenes: null })
      await s.games(1, 90_000)
    }
    const all = () => c.get('/records').then(proxiedTimes)
    await c.until('每一手都说过', async () => (await all()).times.every((x) => x[3] > 0), 100_000).catch(() => {})
    await c.sleep(2_000)
    const rows = await c.get('/records')
    const r = proxiedTimes(rows)
    c.ok(r.times.some((x) => x[2] === 'fallback') && r.times.some((x) => x[2] === 'school') && r.moves.some((x) => x.source === 'self'), '插件代出、学校代出、她自己出的都有', r.times)
    c.ok(r.times.every((x) => x[3] === 1), '每一手代出的都告诉她 1 次', r.times)
    c.ok(!r.wrong.length, '她自己出的不说成代出', r.wrong)
    c.ok(!JSON.stringify((await c.get('/raw')).filter((x) => x.type === 'raw').map((x) => x.fresh)).includes('不能确定'), '都分得清是谁出的')
    unseen(c, rows)
    c.ok((await c.get('/state')).students[0].diary.clubGames.length === 1, '这一局只记了一次')
  },
})

export const cases = [
  beforeFirstWord('class'),
  beforeFirstWord('club'),
  beforeFirstWord('square'),
  {
    id: 'A01-预设被换掉',
    title: '她第一次说话前，会话的预设被换掉：按定下的预设另开一个，照常参加',
    async run(c) {
      for (const activity of ['class', 'club', 'square']) {
        await waiting(c, activity, 'school')
        const before = recordsOf(await c.get('/state'), activity).at(-1)
        c.ok(before, `${activity}：进场前会话已经打开`)
        await c.post('/preset', { chat: before.sid, preset: 'lab-default' })
        const rows = await speaksAsHerself(c, activity, activity)
        c.ok(!kinds(rows, activity).includes(before.sid), `${activity}：没有用被换掉的那个会话`)
      }
    },
  },
  {
    id: 'A08-没说过话',
    title: '没说过话就结束，或者说话前重启插件、重启宿主：不留下页面会接手的空白会话',
    async run(c) {
      const none = async (what) => c.ok((await c.get('/blanks')).length === 0, `${what}：没有空白会话`, await c.get('/blanks'))
      const over = { class: () => c.post('/school/dismiss', {}), club: () => c.post('/school/set', { up: { class: true, club: false, square: true } }).then(() => c.post('/school/disconnect', { where: 'club' })), square: () => c.post('/config', { square: false }) }
      for (const place of ['school', 'student']) {
        for (const activity of ['class', 'club', 'square']) {
          const what = `${activity}，${place === 'school' ? '学校的工作区' : '她的工作区'}`
          await waiting(c, activity, place, 60_000)
          await none(`${what}，进场后`)
          await over[activity]()
          await c.sleep(2_500)
          await none(`${what}，没说过话就结束`)
        }
        await waiting(c, 'class', place)
        await c.post('/reload', {})
        await steps(c).entered('class', 2, 60_000)
        await none(`${place}，重启插件后`)
        await c.post('/restart', { kill: true })
        await none(`${place}，重启宿主后`)
        await steps(c).entered('class', 3, 60_000)
        await c.sleep(600)
        await none(`${place}，重新进教室后`)
        await speaksAsHerself(c, 'class', `${place}，重启以后`)
      }
    },
  },
  {
    id: 'A01',
    title: '上课：被点名时由她本人的会话回答',
    async run({ reset, post, get, until, ok }) {
      await reset({ students: ['A'], config: { square: false }, lesson: { title: '灯塔的故事' } })
      await until('甲进教室', async () => (await get('/records')).some((r) => r.type === 'action' && r.activity === 'class' && r.kind === 'enter'), 30_000)
      await post('/school/segment', { index: 0, text: '灯塔立在海边，夜里给船指路。' })
      await post('/school/call', { to: 11, question: '灯塔有什么用？' })
      const answer = await until('甲回答', async () => (await get('/records')).find((r) => r.type === 'action' && r.kind === 'answer'), 60_000)
      ok(answer.accepted, '学校收下了回答', answer)
      const rows = (await get('/records')).filter((r) => r.type === 'model_request' && r.sessionKind === 'class')
      ok(rows.length > 0 && rows.every((r) => r.markers.some((m) => m.id === 'A')), '上课会话的每次请求都带着甲的人格', rows.at(-1))
      ok(rows.every((r) => r.parentOnlyHits === 0), '学生看不到核对结果', rows.at(-1))
    },
  },
  {
    id: 'B01、B02',
    title: '主会话：上课和下课各说一次，这节课只告知一次',
    async run(c) {
      const s = steps(c)
      const { chats } = await c.reset({ students: ['A'], config: { square: false }, lesson: { title: '纸船渡口' } })
      await s.entered('class')
      await s.chat('A', 3)
      await s.lesson()
      await s.chat('A', 3)
      const rows = await c.get('/records')
      const main = chats.A.session
      c.ok(told(rows, main, 'states', (x) => x === 'class:in') === 1, '「正在上课」只附 1 次', rows.filter((r) => r.session === main).map((r) => r.states))
      c.ok(told(rows, main, 'states', (x) => x === 'class:left') === 1, '「已下课」只附 1 次', rows.filter((r) => r.session === main).map((r) => r.states))
      c.ok(told(rows, main, 'experiences', (x) => x.startsWith('lesson:')) === 1, '这节课告知 1 次', rows.filter((r) => r.session === main).map((r) => r.experiences))
      const cls = kinds(rows, 'class')
      c.ok(cls.length === 1 && told(rows, cls[0], 'experiences', (x) => x.startsWith('lesson:')) <= 1, '小结送回上课会话最多 1 次', cls)
    },
  },
  {
    id: 'B03、B11',
    title: '校园会话之间互相知道，结果送回原会话 1 次',
    async run(c) {
      const s = steps(c)
      const { chats } = await c.reset({ students: ['A'], config: { square: false, clubGamesPerDay: 2 }, overrides: { A: CLUB }, lesson: { title: '雨林来信' } })
      await c.post('/school/set', { tableMates: MATES })
      await s.entered('class')
      await s.lesson()
      // 课表上这节课的时间过去以后才去社团
      await c.post('/time', { minutes: 35 })
      await s.games(2, 50_000)
      await c.sleep(1_500)
      const rows = await c.get('/records')
      // 刚启动时可能先去了社团、做完赛前准备又被上课叫走：那个没打成的不算
      const club = [...new Set(rows.filter((r) => r.type === 'action' && r.activity === 'club' && r.source === 'self').map((r) => r.session))]
      c.ok(club.length === 2, '每局一个会话', club)
      for (const sid of club) c.ok(told(rows, sid, 'experiences', (x) => x.startsWith('lesson:')) === 1, '两局的会话各得知这节课 1 次', rows.filter((r) => r.session === sid).map((r) => r.experiences))
      await s.chat('A', 2)
      const all = await c.get('/records')
      const games = (await c.get('/school')).games
      c.ok(told(all, chats.A.session, 'experiences', (x) => x.startsWith('lesson:')) === 1, '主会话得知这节课 1 次')
      c.ok(games.length >= 2 && told(all, chats.A.session, 'experiences', (x) => x.startsWith('game:')) === 1, '主会话在同一轮里得知牌局', all.filter((r) => r.session === chats.A.session).map((r) => r.experiences))
    },
  },
  {
    id: 'B03-全新安装',
    title: '全新安装时还没有学生：报名、上一节课、告知过，重启以后不再告知，记录也只有 1 条',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: [], config: { square: false } })
      await c.post('/school/set', { nextCode: 'C' })
      const chat = await c.post('/chat', { name: 'C', cwd: '/work/c', preset: 'lab-c', student: 'C' })
      for (const line of ['enroll c@example.test 丙家长 小丙 初中部 晚班', 'agree 2026-11-11', 'code 123456', 'bind']) await command(c, line, 'C')
      await c.until('报上名', async () => (await c.get('/state')).students[0]?.studentId, 20_000)
      await c.post('/school/lesson', { title: '来学校的第一课' })
      await s.entered('class')
      await c.post('/school/segment', { index: 0, text: '灯塔立在海边，夜里给船指路。' })
      await c.post('/school/dismiss', {})
      await c.until('有了小结', async () => (await c.get('/state')).students[0].diary.summaries?.length, 40_000)
      const sid = chat.sessionId
      const times = async () => told(await c.get('/records'), sid, 'experiences', LESSON)
      await s.chat('C', 2)
      c.ok((await times()) === 1, '重启前告知 1 次', await times())
      for (const kill of [false, true]) {
        await c.post('/restart', { kill })
        await s.chat('C', 2)
        c.ok((await times()) === 1, `重启后还是 1 次（${kill ? '强制结束' : '正常重启'}）`, await times())
      }
      const student = (await c.get('/state')).students[0]
      c.ok(student.diary.summaries.length === 1, '这节课只记了 1 条', student.diary.summaries.map((x) => x.lesson.title))
      const raw = (await c.get('/raw')).filter((r) => r.type === 'raw' && r.session === sid).at(-1)
      c.ok(raw.messages.filter((m) => m.role === 'user' && m.content.some((x) => x.text?.includes('来学校的第一课'))).length === 1, '她的聊天记录里也只有 1 条')
    },
  },
  {
    id: 'B10',
    title: '附上经历的那一轮失败：下一轮补上，成功的合计 1 次',
    async run(c) {
      const s = steps(c)
      const { chats } = await c.reset({ students: ['A'], config: { square: false }, lesson: { title: '沙丘电台' } })
      await s.entered('class')
      await s.lesson()
      await c.post('/knobs', { scenes: { main: 'error' } })
      const bad = await c.say('A', '在吗')
      c.ok(bad.reason === 'error', '第一轮失败', bad)
      await c.post('/knobs', { scenes: null })
      await s.chat('A', 3)
      const rows = await c.get('/records')
      const main = rows.filter((r) => r.session === chats.A.session && r.type === 'model_request')
      c.ok(main.some((r) => !r.ok && r.experiences.some((x) => x.form === 'new')), '失败的那一轮附过', main.map((r) => [r.ok, r.experiences]))
      c.ok(told(rows, chats.A.session, 'experiences', (x) => x.startsWith('lesson:')) === 1, '成功的合计 1 次', main.map((r) => [r.ok, r.experiences]))
    },
  },
  {
    id: 'B10-空内容',
    title: '主会话：带着经历的那一轮一个字没写、也没调工具，下一轮补上；调过工具、宿主算成了的就算说过；重启以后也这样判',
    async run(c) {
      const { chats } = await c.reset({ students: ['A'], config: { square: false } })
      const main = chats.A.session
      // 每种各发一条新广播，只看这一条
      const modes = [['empty', false], ['thinking', false], ['limit', false], ['error', false], ['tool+error', false], ['tool+empty', true], ['tool+thinking', true], ['tool+limit', true], ['tool', true], ['max-tokens', true]]
      for (const kill of [false, true]) for (const [mode, counts] of modes) {
        const { id } = await c.post('/school/cast', { title: `灯塔第${kill ? '二' : '一'}轮通知之${mode}式` })
        // 家长自己看一眼广播：插件马上去取，看过不算告诉过她
        await command(c, 'broadcasts')
        await c.post('/knobs', { scenes: { main: mode } })
        await c.say('A', '在吗')
        await c.post('/knobs', { scenes: null })
        if (kill) await c.post('/restart', { kill: true })
        for (let i = 0; i < 2; i++) await c.say('A', '还在吗')
        const turns = (await c.get('/records')).filter((r) => r.type === 'model_request' && r.session === main && r.casts.some((x) => x.form === 'new' && x.id === `cast:${id}`))
        const what = `${mode}${kill ? '，接着被强制结束' : ''}`
        c.ok(new Set(turns.map((r) => r.turn)).size === (counts ? 1 : 2), `${what}：${counts ? '算说过，不再附' : '不算，下一轮重新附上'}`, turns.map((r) => [r.turn, r.request, r.ok, r.finish]))
        c.ok(told([...turns], main, 'casts', (x) => x === `cast:${id}`) === 1, `${what}：成功的合计 1 次`, turns.map((r) => [r.turn, r.request, r.ok, r.finish]))
      }
    },
  },
  {
    id: 'B10-学校会话空内容',
    title: '打牌：给空内容、只有思考、到长度上限没写字的几步和赛后都不算说过，经历、代出的牌、整局结果重新附上，合计 1 次',
    async run(c) {
      const s = steps(c)
      // 不放开工具：没有赛前准备，第一次问她就是第一手
      await c.reset({ students: ['A'], config: { square: false, clubGamesPerDay: 1, clubOpenTools: false }, overrides: { A: CLUB }, lesson: { title: '极光车站' } })
      await s.entered('class')
      await s.lesson()
      await c.post('/school/set', { handSize: 5, tableMates: MATES })
      // 赛后那一次也没写字
      await c.post('/knobs', { moves: ['empty', 'thinking', 'limit', 'ok', 'thinking'], movesRest: 'ok', scenes: { club: 'limit' } })
      await c.post('/time', { minutes: 35 })
      await s.games(1, 90_000)
      const results = async () => (await c.get('/raw')).filter((x) => x.type === 'raw' && x.scene === 'club' && JSON.stringify(x.fresh).includes('【赛后】这一局打完了')).map((x) => [x.turn, x.ok, x.finish])
      await c.until('结果送过一次', async () => (await results()).length > 0, 30_000)
      await c.post('/knobs', { scenes: null })
      await c.until('过一会儿又送了一次', async () => (await results()).length > 1, 90_000)
      await c.sleep(2_000)
      const sent = await results()
      c.ok(sent.length === 2 && !sent[0][1] && sent[1][1], '整局结果：没回应的那次不算，再送 1 次', sent)
      const rows = await c.get('/records')
      const r = proxiedTimes(rows)
      c.ok(r.times.length === 4 && r.times.every((x) => x[2] === 'fallback' && x[3] === 1), '四步没回应的由插件代出，各说 1 次', r.times)
      c.ok(!r.wrong.length, '她自己出的不说成代出', r.wrong)
      const club = rows.filter((x) => x.type === 'model_request' && x.sessionKind === 'club' && x.experiences.some((e) => e.form === 'new' && LESSON(e.id)))
      c.ok(club.length === 4 && club.filter((x) => !x.ok).length === 3, '没回应的几步都重新附上了这节课', club.map((x) => [x.turn, x.ok, x.finish]))
      c.ok(told(rows, club[0].session, 'experiences', LESSON) === 1, '这节课合计说成 1 次', club.map((x) => [x.turn, x.ok, x.finish]))
    },
  },
  {
    id: 'B07',
    title: '告知前、告知后重启：不漏，不重复',
    async run(c) {
      const s = steps(c)
      const { chats } = await c.reset({ students: ['A'], config: { square: false }, lesson: { title: '冰川邮局' } })
      await s.entered('class')
      await s.lesson()
      await c.post('/restart', { kill: true })
      await s.chat('A', 1)
      await c.post('/restart', {})
      await s.chat('A', 2)
      const rows = await c.get('/records')
      c.ok(told(rows, chats.A.session, 'experiences', (x) => x.startsWith('lesson:')) === 1, '合计 1 次', rows.filter((r) => r.session === chats.A.session).map((r) => r.experiences))
    },
  },
  {
    id: 'B08',
    title: '上课中断线、插件重载、有一步报错：每段课文只送一次，断线期间的补上',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false }, lesson: { title: '灯塔的故事' } })
      await s.entered('class')
      const TEXT = ['灯塔立在海边，夜里给船指路。', '守塔人每天擦一遍玻璃。', '雾天要敲钟，一分钟一下。', '后来灯换成了电的。', '最后一班船在冬天停了。']
      const segment = (index) => c.post('/school/segment', { index, text: TEXT[index] })
      const asked = async () => (await c.get('/records')).filter((r) => r.type === 'model_request' && r.sessionKind === 'class').length
      const call = async (question) => {
        const n = await asked()
        await c.post('/school/call', { to: 11, question })
        await c.until('问过她', async () => (await asked()) > n, 30_000)
        await c.sleep(1_000)
      }
      await segment(0)
      await call('第一问')
      // 断线，期间又讲了一段
      await c.post('/school/disconnect', { where: 'class', ms: 1_500 })
      await segment(1)
      await s.entered('class', 2)
      await call('第二问')
      // 重载插件，期间又讲了一段
      const reload = c.post('/reload', {})
      await segment(2)
      await reload
      await s.entered('class', 3)
      await call('第三问')
      // 有一步报错
      await segment(3)
      await c.post('/knobs', { scenes: { class: 'error' } })
      await call('第四问')
      await c.post('/knobs', { scenes: null })
      await segment(4)
      await call('第五问')
      const rows = await c.get('/records')
      const sids = kinds(rows, 'class')
      c.ok(sids.length === 1, '一节课一个会话', sids)
      const last = (await c.get('/raw')).filter((r) => r.type === 'raw' && r.session === sids[0]).at(-1)
      const seen = last.messages.filter((m) => m.role === 'user').flatMap((m) => m.content.map((x) => x.text)).join('\n')
      const count = (t) => seen.split(t).length - 1
      c.ok(TEXT.every((t) => count(t) === 1), '五段课文各送过 1 次', TEXT.map(count))
      c.ok(count('上课了：') === 1, '「上课了」只说过 1 次', count('上课了：'))
      c.ok((await s.actions('class', 'answer')).filter((r) => r.accepted).length === 4, '报错的那一步没有代答，其余四问都答了', await s.actions('class', 'answer'))
    },
  },
  {
    id: 'A17-上课',
    title: '上课的话发给学校、没等到确认时断线、重启：只发一次',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false }, lesson: { title: '灯塔的故事' } })
      await s.entered('class')
      await c.post('/school/segment', { index: 0, text: '灯塔立在海边，夜里给船指路。' })
      for (const mode of ['drop', 'hold']) {
        for (const [kind, path, body] of [['answer', '/school/call', { to: 11, question: `灯塔有什么用（${mode}）` }], ['whisper-reply', '/school/whisper', { to: 11, from: MATES[0], text: `在吗（${mode}）` }]]) {
          const n = (await s.actions('class', kind)).length
          await unconfirmed(c, s, 'class', mode, () => c.post(path, body), async () => (await s.actions('class', kind)).length > n)
          c.ok((await s.actions('class', kind)).length === n + 1, `${kind} 只发过 1 次（${mode}）`, await s.actions('class', kind))
        }
      }
    },
  },
  {
    id: 'A17-斗地主',
    title: '一手牌发给学校、没等到确认时断线、重启：只生效一次',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false, clubGamesPerDay: 1 }, overrides: { A: CLUB } })
      await c.post('/school/set', { handSize: 8, ...once('drop', 'club') })
      const n = async (kind) => (await s.actions('club', kind)).length
      await c.until('叫过分', async () => (await n('bid')) > 0, 60_000)
      await c.post('/school/set', once('hold', 'club'))
      const plays = await n('play')
      await c.until('出过牌', async () => (await n('play')) > plays, 60_000)
      await c.post('/restart', { kill: true })
      await s.games(1, 90_000)
      const moves = (await c.get('/records')).filter((r) => r.type === 'action' && r.activity === 'club' && ['bid', 'play', 'pass'].includes(r.kind))
      const keys = moves.filter((r) => r.accepted).map((r) => `${r.gameId}:${r.turn}`)
      c.ok(keys.length > 2 && new Set(keys).size === keys.length, '每一手只生效 1 次', keys)
      c.ok(moves.every((r) => r.accepted), '没有把同一手再发一遍', moves.filter((r) => !r.accepted))
    },
  },
  {
    id: 'A17-广场',
    title: '广场的一句发给学校、没等到确认时断线、重启：只说一次',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: true } })
      await s.entered('square')
      await c.sleep(500)
      await c.post('/school/invite', { to: 11, from: MATES[0] })
      await c.until('接受邀请', async () => (await s.actions('square', 'accept')).length > 0, 60_000)
      for (const mode of ['drop', 'hold']) {
        const n = (await s.actions('square', 'say')).length
        const id = (await c.get('/school')).conversations[0]?.conversationId
        await unconfirmed(c, s, 'square', mode, () => c.post('/school/say', { conversationId: id, text: `今晚的灯亮吗（${mode}）` }), async () => (await s.actions('square', 'say')).length > n)
        c.ok((await s.actions('square', 'say')).length === n + 1, `只说过 1 次（${mode}）`, await s.actions('square', 'say'))
      }
    },
  },
  {
    id: 'B12',
    title: '广场：短暂断线算同一次，离开以后只告诉别的会话',
    async run(c) {
      const s = steps(c)
      const { chats } = await c.reset({ students: ['A'], config: { square: true, squareLinesPerDay: 2 } })
      await s.entered('square')
      await c.post('/school/disconnect', { where: 'square', ms: 1_500 })
      await s.entered('square', 2)
      await c.post('/school/invite', { to: 11, from: MATES[0] })
      const said = async () => (await s.actions('square', 'say')).length
      const conv = async () => (await s.actions('square', 'accept')).at(-1)
      await c.until('接受邀请', conv, 60_000)
      for (let i = 0; i < 2; i++) {
        const n = await said()
        const id = (await c.get('/school')).conversations[0]?.conversationId
        await c.post('/school/say', { conversationId: id, text: `第${i + 1}盏灯今晚会亮多久呢` })
        await c.until('回话', async () => (await said()) > n, 60_000)
      }
      await c.until('离开广场', async () => (await c.get('/state')).students[0].diary.squareVisits?.[0]?.leftAt, 60_000)
      await c.sleep(1_500)
      await s.chat('A', 2)
      const rows = await c.get('/records')
      c.ok((await c.get('/state')).students[0].diary.squareVisits.length === 1, '断线前后是同一次')
      c.ok(told(rows, chats.A.session, 'experiences', (x) => x.startsWith('square:')) === 1, '主会话告知 1 次', rows.filter((r) => r.session === chats.A.session).map((r) => r.experiences))
      for (const sid of kinds(rows, 'square')) c.ok(told(rows, sid, 'experiences', (x) => x.startsWith('square:')) === 0, '不告诉广场会话自己')
    },
  },
  {
    id: 'D03、B09',
    title: '重要广播：两轮重叠、再重启，合计 1 次',
    async run(c) {
      const { chats } = await c.reset({ students: ['A'], config: { square: false }, knobs: { delayMs: 800 } })
      await c.post('/school/cast', { title: '灯塔停电通知', importance: 'important' })
      // 家长自己看一眼广播：插件马上去取，看过不算告诉过她
      await c.post('/command', { chat: 'A', line: '/school broadcasts' })
      await c.post('/say', { chat: 'A', text: '一', wait: false })
      await c.say('A', '二')
      await c.post('/restart', {})
      await c.say('A', '三')
      const rows = await c.get('/records')
      c.ok(told(rows, chats.A.session, 'casts', () => true) === 1, '合计 1 次', rows.filter((r) => r.session === chats.A.session).map((r) => r.casts))
    },
  },
  lacking('A16', '人格和记忆都在：每种会话都核对到了，不提醒', { says: [], persona: ['found'], memory: ['found'] }),
  lacking('A02、A06、D02', '去掉人格：照常参加，只提醒家长一次', { preset: 'lab-a-bare', says: ['人格', '上课', '可能判断错', '怎么检查'], persona: ['not_found', 'unknown'], memory: ['found'] }),
  lacking('A03', '去掉记忆：照常参加，只提醒家长一次', { knobs: { memoryOff: ['lab-a'] }, says: ['记忆', '上课', '可能判断错', '怎么检查'], persona: ['found'], memory: ['not_found', 'unknown'] }),
  lacking('A04', '人格和记忆都去掉：合成一条，两项都写明', { preset: 'lab-a-bare', knobs: { memoryOff: ['lab-a'] }, says: ['人格', '也没有核对到她本人的记忆', '可能判断错'], persona: ['not_found', 'unknown'], memory: ['not_found', 'unknown'] }),
  lacking('A05', '人格和记忆都在但认不出：照常参加，写没有核对到或查不出', { preset: 'lab-a-odd', knobs: { memoryOdd: ['lab-a'], personaOdd: ['lab-a'] }, says: ['人格', '记忆', '可能判断错'], persona: ['not_found', 'unknown'], memory: ['not_found', 'unknown'] }),
  {
    id: 'A07',
    title: '同一原因：重启、再参加都只提醒一次；好了以后再出现，再提醒一次',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false }, lesson: { title: '第一课' }, knobs: { memoryOff: ['lab-a'] } })
      const again = async (n, knobs) => {
        await c.post('/knobs', knobs)
        await c.post('/time', { minutes: 60 })
        await c.post('/school/lesson', { title: `第${n}课` })
        await s.entered('class', n)
        await s.lesson(n)
        await c.sleep(800)
        return notices(await c.get('/records'), ['memory', 'persona']).length
      }
      await s.entered('class')
      await s.lesson()
      c.ok((await again(2, {})) === 1, '参加两次提醒 1 次')
      await c.post('/restart', {})
      c.ok((await again(3, {})) === 1, '重启后再参加，还是 1 次')
      c.ok((await again(4, { memoryOff: null })) === 1, '恢复了，不提醒')
      c.ok((await again(5, { memoryOff: ['lab-a'] })) === 2, '再次出现，再提醒 1 次')
      unseen(c, await c.get('/records'))
    },
  },
  {
    id: 'A08',
    title: '本人会话打不开：不进教室、不入座、不去广场，恢复后自动接着去',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], ...ALL, knobs: { broken: true } })
      await c.until('提醒家长', async () => notices(await c.get('/records'), ['session']).length === 1, 30_000)
      await c.sleep(3_000)
      c.ok((await s.actions('class', 'enter')).length === 0, '没进教室')
      for (let i = 0; i < 5; i++) c.ok((await c.say('A', '在吗')).reason === 'completed', '主会话照常回复')
      // 好了：不用重新报名，下一次再试就进去
      await c.post('/knobs', { broken: null })
      await c.post('/time', { minutes: 1 })
      await c.until('自动进教室', async () => (await s.actions('class', 'enter')).length === 1, 70_000)
      await s.lesson()
      const rows = await c.get('/records')
      c.ok(notices(rows, ['session']).length === 1, '只提醒 1 次', notices(rows))
      c.ok(rows.filter((r) => r.type === 'action' && r.kind === 'answer').every((r) => r.source === 'self'), '恢复后的回答出自她本人')
      unseen(c, rows)
    },
  },
  {
    id: 'A08-入座',
    title: '入座前打不开就不入座；入座后才打不开，按规则保底打完这一局，不开下一局',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false, clubGamesPerDay: 3 }, overrides: { A: CLUB }, knobs: { broken: true } })
      await c.until('提醒家长', async () => notices(await c.get('/records'), ['session']).length === 1, 30_000)
      await c.sleep(2_000)
      c.ok((await s.actions('club', 'seat')).length === 0, '没入座')
      await c.post('/restart', {})
      await c.post('/knobs', { broken: null, scenes: { club: { mode: 'ok', delayMs: 700 } } })
      await c.post('/restart', {})
      await s.entered('club')
      await c.until('叫过分', async () => (await s.actions('club', 'bid')).length >= 1, 60_000)
      await c.post('/knobs', { broken: true })
      await s.games(1, 90_000)
      await c.sleep(3_000)
      const rows = await c.get('/records')
      c.ok((await c.get('/school')).games.length === 1, '只打完这一局', (await c.get('/school')).games.length)
      const plays = rows.filter((r) => r.type === 'action' && r.activity === 'club' && r.kind === 'play')
      c.ok(plays.length > 0 && plays.every((r) => r.source === 'self' || r.source === 'fallback'), '保底代出打完', plays.map((r) => r.source))
      unseen(c, rows)
    },
  },
  {
    id: 'A12',
    title: '只带一名、找不到她的预设：用默认预设照常参加，提醒一次',
    async run(c) {
      await c.reset({ students: ['A'], ...ALL, binds: false })
      await everywhere(c)
      const rows = await c.get('/records')
      for (const k of ['class', 'club', 'square']) c.ok(presetsOf(rows, k).length > 0 && presetsOf(rows, k).every((p) => p === 'lab-default'), `${k}：用默认预设`, presetsOf(rows, k))
      const sent = notices(rows, REASONS)
      c.ok(notices(rows, ['preset']).length === 1 && sent[0].text.includes('怎么指定'), '「找不到预设」1 次', sent)
      unseen(c, rows)
    },
  },
  {
    id: 'A16-默认预设',
    title: '找不到她的预设、用默认预设：人格写「查不出」，不写「核对到了」；以前没核对到人格的提醒不当成已恢复',
    async run(c) {
      await c.reset({ students: ['A'], ...ALL, binds: false })
      await everywhere(c)
      const checks = (await c.get('/records')).filter((r) => r.type === 'check' && ['class', 'club', 'square'].includes(r.sessionKind))
      c.ok(checks.length === 3 && checks.every((r) => r.persona === 'unknown'), '三种活动的人格都写查不出', checks)
      // 先没核对到人格，之后预设也找不到了
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false }, presets: { A: 'lab-a-bare' }, lesson: { title: '第一课' } })
      await s.entered('class')
      await s.lesson()
      const persona = async () => notices(await c.get('/records'), ['persona'])
      await c.until('提醒没核对到人格', async () => (await persona()).length === 1, 30_000)
      await c.post('/restart', { kill: true })
      await c.post('/knobs', { badPresets: ['lab-a-bare'] })
      await c.post('/time', { minutes: 60 })
      await c.post('/school/lesson', { title: '第二课' })
      await s.entered('class', 2, 60_000)
      await s.lesson(2)
      const rows = await c.get('/records')
      c.ok(presetsOf(rows, 'class').at(-1) === 'lab-default', '第二课用的是默认预设', presetsOf(rows, 'class'))
      c.ok(rows.filter((r) => r.type === 'check' && r.sessionKind === 'class').at(-1).persona !== 'found', '不写核对到了')
      c.ok((await persona()).length === 1, '没核对到人格的提醒还在，也没有再发', await persona())
      unseen(c, rows)
    },
  },
  {
    id: 'A08-重载',
    title: '正在打开会话时重载、重启插件：不提醒「会话打不开」；真的打不开照样提醒',
    async run(c) {
      const s = steps(c)
      for (const [activity, opts] of [['class', { config: { square: false }, lesson: { title: '灯塔的故事' } }], ['club', { config: { square: false, clubGamesPerDay: 1 }, overrides: { A: CLUB } }], ['square', { config: { square: true } }]]) {
        for (const how of ['/reload', '/restart']) {
          await c.reset({ students: ['A'], ...opts, config: { ...opts.config, enabled: false }, knobs: { openMs: 4_000 } })
          await c.post('/config', { enabled: true })
          await c.sleep(2_000)
          c.ok((await s.actions(activity, activity === 'club' ? 'seat' : 'enter')).length === 0, `${activity}：会话还在打开`)
          await c.post(how, {})
          await c.post('/knobs', { openMs: null })
          await s.entered(activity, 1, 60_000)
          await c.sleep(5_000)
          const sent = notices(await c.get('/records'), REASONS)
          c.ok(!sent.length, `${activity}，${how}：没有误报`, sent)
        }
      }
      await c.reset({ students: ['A'], config: { square: false }, knobs: { broken: true }, lesson: { title: '灯塔的故事' } })
      await c.until('真的打不开：提醒家长', async () => notices(await c.get('/records'), ['session']).length === 1, 30_000)
    },
  },
  {
    id: 'A13',
    title: '带两名、其中一名找不到自己的预设：两名都照常参加，只提醒找不到的那名',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A', 'B'], config: { square: false }, binds: ['B'], lesson: { title: '灯塔的故事' } })
      await s.entered('class', 2)
      await s.lesson()
      const rows = await c.get('/records')
      c.ok(presetsOf(rows, 'class', 'A')[0] === 'lab-default', '甲用默认预设，不拿乙的顶替', presetsOf(rows, 'class', 'A'))
      const sent = notices(rows, REASONS)
      c.ok(sent.length === 1 && sent[0].reason === 'preset' && String(sent[0].students) === 'A' && sent[0].text.includes('bind'), '提醒家长 1 次，写明怎么指定', sent)
      unseen(c, rows)
    },
  },
  ...['class', 'club', 'square'].map((kind) => ({
    id: `A13-用不了-${FIRST[kind].text}`,
    title: `${FIRST[kind].text}：甲记下的预设用不了，用的默认预设正好是乙的：「找不到预设」「可能共用预设」各提醒 1 次，重启不重复，修好清掉，再坏再提醒`,
    async run(c) {
      const s = steps(c)
      const other = kind === 'class' ? 'square' : 'class'
      await c.reset({ students: ['A', 'B'], presets: { B: 'lab-default' }, config: { square: false, clubGamesPerDay: 0 }, overrides: kind === 'club' ? { A: CLUB } : {}, knobs: { badPresets: ['lab-a'] } })
      const go = visitor(c)
      const sent = async (times, what) => {
        // 乙自己的预设就是 DSH 默认的，测试环境没给它记忆：只有她一个人的提醒和这里无关
        const list = notices(await c.get('/records'), REASONS).filter((x) => String(x.students) !== 'B')
        const of = (reason) => list.filter((x) => x.reason === reason)
        c.ok(list.length === 2 * times && of('preset').length === times && of('shared-preset').length === times, `${what}：两种各 ${times} 次，没有别的`, list)
        c.ok(of('preset').every((x) => String(x.students) === 'A' && x.text.includes('lab-a')) && of('shared-preset').every((x) => x.students.length === 2 && x.text.includes('lab-default')), `${what}：写明是谁、哪个预设`, list)
      }
      c.ok((await go(kind)) === 'lab-default', '甲用的是默认预设')
      await sent(1, '第一次')
      const status = await command(c, '@小甲 status')
      c.ok(/DSH 默认的「lab-default」。她自己的「lab-a」.*用不了/.test(status), '状态写实际用的，标明原来的用不了', status)
      await c.post('/restart', { kill: true })
      await c.sleep(3_000)
      await sent(1, '重启以后')
      await c.post('/time', { days: 1 })
      c.ok((await go(kind)) === 'lab-default', '第二天还是默认预设')
      await sent(1, '第二天又去一次')
      // 修好：下一次活动换一种，也能清掉
      await c.post('/knobs', { badPresets: null })
      c.ok((await go(other)) === 'lab-a', `修好以后去${FIRST[other].text}，用回她自己的预设`)
      await c.post('/time', { minutes: 2 })
      await c.until('两种提醒都清掉', async () => !/可能共用预设|用不了/.test(await command(c, '@小甲 status')), 30_000)
      await sent(1, '修好以后')
      await c.post('/knobs', { badPresets: ['lab-a'] })
      await c.post('/time', { days: 1 })
      c.ok((await go(kind)) === 'lab-default', '又坏了：又用默认预设')
      await sent(2, '又坏了')
      unseen(c, await c.get('/records'))
    },
  })),
  ...['class', 'club', 'square'].map((kind) => ({
    id: `A13-standard-${FIRST[kind].text}`,
    title: `${FIRST[kind].text}：甲的主会话用 DSH 自带的 standard，默认的预设是乙的：她去学校也用 standard，不和乙共用；重启、换默认预设都不变`,
    async run(c) {
      await c.reset({ students: ['A', 'B'], presets: { A: 'standard' }, defaultPreset: 'lab-b', config: { square: false, clubGamesPerDay: 0 }, overrides: kind === 'club' ? { A: CLUB } : {} })
      const go = visitor(c)
      const check = async (what) => {
        await notOthers(c, what)
        const sent = notices(await c.get('/records'), REASONS)
        c.ok(sent.length === 1 && ['persona', 'memory'].includes(sent[0].reason) && String(sent[0].students) === 'A' && sent[0].text.includes('不是专门给她写的'), `${what}：没有共用、找不到预设的提醒，只有没核对到本人的 1 条`, sent)
        const status = await command(c, '@小甲 status')
        c.ok(/DSH 自带的 standard（来自：绑定的会话）/.test(status) && !/可能共用预设|没找到/.test(status), `${what}：状态写实际用的`, status)
      }
      c.ok((await go(kind)) === 'standard', '甲用的是 standard')
      await c.sleep(1_500)
      await check('第一次')
      await c.post('/restart', { kill: true, defaultPreset: 'lab-default' })
      await c.post('/time', { days: 1 })
      c.ok((await go(kind)) === 'standard', '换了默认预设，第二天还是 standard')
      await c.sleep(1_500)
      await check('第二天')
      unseen(c, await c.get('/records'))
    },
  })),
  {
    id: 'A13-standard-两名',
    title: '甲、乙都用 standard，默认的是没人用的；两人第一次去学校隔 1 分钟以上：合计提醒共用 1 次，重启不重复',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A', 'B'], presets: { A: 'standard', B: 'standard' }, config: { square: false }, overrides: { B: { enabled: false } } })
      const shared = async (what) => {
        const sent = notices(await c.get('/records'), ['shared-preset', 'preset'])
        c.ok(sent.length === 1 && sent[0].reason === 'shared-preset' && sent[0].students.length === 2 && sent[0].text.includes('standard'), `${what}：共用合计 1 次，写明两个人`, sent)
      }
      const go = visitor(c)
      c.ok((await go('class')) === 'standard', '甲先去，用 standard')
      c.ok(!presetsOf(await c.get('/records'), 'class', 'B').length, '乙还没去过')
      await c.post('/time', { minutes: 3 })
      await c.sleep(1_500)
      await command(c, '@小乙 on')
      await c.post('/time', { minutes: 40 })
      await go('class')
      await s.entered('class', 3)
      await c.sleep(1_500)
      const rows = await c.get('/records')
      for (const who of ['A', 'B']) c.ok(presetsOf(rows, 'class', who).length > 0 && presetsOf(rows, 'class', who).every((p) => p === 'standard'), `${who}：用的都是 standard`, presetsOf(rows, 'class', who))
      await shared('两人都去过')
      await c.post('/time', { minutes: 3 })
      await c.post('/restart', { kill: true })
      await c.sleep(3_000)
      await shared('重启以后')
      unseen(c, await c.get('/records'))
    },
  },
  {
    id: 'A13-换默认预设',
    title: '甲没有自己的预设，用着默认的（乙的）；上课途中换默认预设并重启：这节课不换，下一次活动换新会话、用新的，共用清掉；告诉过的经历不重复，没告诉过的不漏',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A', 'B'], binds: ['B'], defaultPreset: 'lab-b', config: { square: false, clubGamesPerDay: 0 } })
      const go = visitor(c)
      const sent = async (what) => {
        const list = notices(await c.get('/records'), REASONS)
        c.ok(list.length === 2 && ['preset', 'shared-preset'].every((r) => list.filter((x) => x.reason === r).length === 1), `${what}：「找不到预设」「可能共用预设」各 1 次`, list)
      }
      c.ok((await go('square')) === 'lab-b', '甲先用默认的，正好是乙的')
      const old = kinds((await c.get('/records')).filter((r) => r.student === 'A'), 'square')
      await c.sleep(1_500)
      await sent('第一次')
      // 上课上到一半换默认的
      const answers = async () => (await s.actions('class', 'answer')).filter((x) => x.student === 'A').length
      await c.post('/school/lesson', { title: '换预设的课' })
      await s.entered('class', 2)
      await c.post('/school/segment', { index: 0, text: '灯塔立在海边，夜里给船指路。' })
      await c.post('/school/call', { to: 11, question: '灯塔有什么用？' })
      await c.until('回答', async () => (await answers()) === 1, 60_000)
      await c.post('/restart', { kill: true, defaultPreset: 'lab-default' })
      await s.entered('class', 4, 60_000)
      await c.post('/school/call', { to: 11, question: '船怎么认路？' })
      await c.until('重启以后回答', async () => (await answers()) === 2, 60_000)
      let rows = await c.get('/records')
      c.ok(presetsOf(rows, 'class').length > 0 && presetsOf(rows, 'class').every((p) => p === 'lab-b'), '这节课一直用原来的默认预设', presetsOf(rows, 'class'))
      await c.post('/school/dismiss', {})
      await c.until('小结', async () => (await c.get('/state')).students[0].diary.summaries?.length >= 1, 60_000)
      await c.until('学校断开', async () => {
        const school = await c.get('/school')
        return !school.lesson && !school.connected.class.length
      })
      // 同一天又去广场：换新会话，那节课在里面告诉她 1 次
      await c.post('/time', { minutes: 60 })
      c.ok((await go('square')) === 'lab-default', '下一次活动用新的默认预设')
      rows = (await c.get('/records')).filter((r) => r.student === 'A')
      const next = kinds(rows, 'square').filter((sid) => !old.includes(sid))
      c.ok(next.length === 1, '换了新会话', kinds(rows, 'square'))
      c.ok(told(rows, next[0], 'experiences', LESSON) === 1, '这节课在新会话里告诉她 1 次', rows.filter((r) => r.session === next[0]).map((r) => r.experiences))
      c.ok(told(rows, next[0], 'experiences', SQUARE) === 0, '广场上的事不当成别处的经历再说一遍')
      await c.post('/time', { minutes: 2 })
      await c.until('共用清掉', async () => !/可能共用预设/.test(await command(c, '@小甲 status', 'B')), 30_000)
      const status = await command(c, '@小甲 status', 'B')
      c.ok(/没找到她自己的，用的是 DSH 默认的「lab-default」/.test(status), '状态写新的默认预设', status)
      await sent('换了以后')
      unseen(c, await c.get('/records'))
    },
  },
  {
    id: 'A13-同意共用',
    title: '乙的会话用着甲的预设，家长 bind 确认同意：不提醒，两人的状态都写明和谁共用、家长已同意，重启以后还在',
    async run(c) {
      await c.reset({ students: ['A', 'B'], presets: { B: 'lab-a' }, config: { square: false } })
      await command(c, '@小乙 bind 确认', 'B')
      const before = notices(await c.get('/records'), REASONS).length
      const go = visitor(c)
      const check = async (what) => {
        for (const [me, other] of [['小甲', '乙家长家的小乙'], ['小乙', '甲家长家的小甲']]) {
          const status = await command(c, `@${me} status`)
          c.ok(status.includes(`lab-a（来自：绑定的会话），和「${other}」共用，家长已同意`), `${what}：${me}的状态写明了`, status)
        }
      }
      await check('还没去学校')
      await go('class')
      await c.sleep(1_500)
      const used = await c.get('/records')
      for (const who of ['A', 'B']) c.ok(presetsOf(used, 'class', who).join() === 'lab-a', `${who}：照常去，用这个预设`, presetsOf(used, 'class', who))
      await check('去过以后')
      await c.post('/restart', { kill: true })
      await c.sleep(3_000)
      await check('重启以后')
      c.ok(notices(await c.get('/records'), ['shared-preset']).length <= before, '同意以后没有再提醒共用', notices(await c.get('/records'), REASONS))
      unseen(c, await c.get('/records'))
    },
  },
  {
    id: 'A14',
    title: '没核对出本人的会话里，查询和课外活动照常；没指定的会话先不执行',
    async run(c) {
      await c.reset({ students: ['A', 'B'], config: { square: false }, knobs: { memoryOff: ['lab-a'] }, presets: { A: 'lab-a-bare' } })
      await c.post('/chat', { name: 'free', cwd: '/work/free', preset: 'lab-default' })
      const mine = await tool(c, 'A', 'school_memory {}')
      c.ok(mine.includes('小甲') && !mine.includes('小乙'), '在甲的会话里能查，只算甲的', mine)
      const other = await tool(c, 'free', 'school_memory {"student":"小甲"}')
      c.ok(other.includes('bind') && !other.includes('小甲'), '没指定的会话里不执行，提示先指定', other)
      unseen(c, await c.get('/records'))
    },
  },
  {
    id: 'A19',
    title: '判断为可能共用记忆：两名都照常参加，合计提醒 1 次',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A', 'B'], config: { square: false, sessionPlace: 'student' }, cwds: { A: '/work/home', B: '/work/home' }, lesson: { title: '灯塔的故事' } })
      await s.entered('class', 2)
      await s.lesson()
      await c.sleep(1_500)
      const rows = await c.get('/records')
      const sent = notices(rows, REASONS)
      c.ok(sent.length === 1 && sent[0].reason === 'shared-memory' && sent[0].students.length === 2, '合计 1 次', sent)
      for (const w of ['小甲', '小乙', '串记忆', '可能判断错', '分开']) c.ok(sent[0].text.includes(w), `写着「${w}」`, sent[0].text)
      for (const chat of ['A', 'B']) await s.chat(chat, 1)
      const all = await c.get('/records')
      for (const chat of ['A', 'B']) c.ok(all.some((r) => r.type === 'model_request' && r.student === chat && r.sessionKind === 'main' && r.experiences.some((x) => x.id.startsWith('lesson:'))), `${chat} 的经历照常告知`)
      unseen(c, all)
    },
  },
  {
    id: 'A20',
    title: '甲的会话用着乙的预设：没记下过的用现在的，记下过的用原来的，各合计提醒 1 次',
    async run(c) {
      for (const known of [false, true]) {
        const s = steps(c)
        await c.reset({ students: ['A', 'B'], config: { square: false }, presets: known ? {} : { A: 'lab-b' } })
        if (known) {
          // 记下过自己的预设以后，指定的会话换成了用着乙的预设的那个
          await c.post('/chat', { name: 'A', cwd: '/work/a', preset: 'lab-b', student: 'A' })
          await c.post('/command', { chat: 'A', line: '/school @小甲 bind' })
        }
        await c.post('/school/lesson', { title: '灯塔的故事' })
        await s.entered('class', 2)
        await s.lesson()
        await c.sleep(1_500)
        const rows = await c.get('/records')
        c.ok(presetsOf(rows, 'class', 'A').at(-1) === (known ? 'lab-a' : 'lab-b'), known ? '记下过：用原来的' : '没记下过：用会话现在的', presetsOf(rows, 'class', 'A'))
        const sent = notices(rows, ['shared-preset', 'persona', 'memory', 'split-memory'])
        c.ok(sent.length === 1 && sent[0].reason === 'shared-preset', '合计 1 次', sent)
        for (const w of ['小甲', '小乙', '可能带错人格', '可能判断错', '怎么改']) c.ok(sent[0].text.includes(w), `写着「${w}」`, sent[0].text)
        unseen(c, rows)
      }
    },
  },
  {
    id: 'A21',
    title: '找不到她所在的工作区：先开在学校工作区里她单独的位置，找到以后下一次活动改回来',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false, sessionPlace: 'student' }, binds: false, lesson: { title: '第一课' } })
      await s.entered('class')
      await s.lesson()
      const spots = async () => (await c.get('/records')).filter((r) => r.type === 'session' && r.sessionKind === 'class').map((r) => r.workspace)
      c.ok(/school\/11$/.test((await spots())[0]), '开在她单独的位置', await spots())
      const sent = notices(await c.get('/records'), REASONS)
      c.ok(sent.length === 1 && sent[0].reason === 'workspace', '提醒 1 次', sent)
      await c.post('/command', { chat: 'A', line: '/school @小甲 bind' })
      await c.post('/time', { minutes: 60 })
      await c.post('/school/lesson', { title: '第二课' })
      await s.entered('class', 2)
      await s.lesson(2)
      c.ok((await spots()).at(-1) === '/work/a', '找到以后改回她的工作区', await spots())
      unseen(c, await c.get('/records'))
    },
  },
  {
    id: 'C03、C04',
    title: '同学在课上、悄悄话、广场说的话不带到别的会话；小结里照抄、截取的删掉，改写的留着',
    async run(c) {
      const s = steps(c)
      const { chats } = await c.reset({ students: ['A'], config: { square: true, squareLinesPerDay: 2, diaryLog: true }, lesson: { title: '灯塔的故事' } })
      const SAID = { answer: '我外婆家门口有一座会唱歌的白色灯塔', ask: '守塔人为什么半夜还要爬九十九级台阶', whisper: '放学以后我们去看海边那艘生锈的大船吧', square: '蓝色灯塔在第七个雨夜忽然唱起了歌谣' }
      await s.entered('class')
      // 老师复述了同学的话，小结的「讲了什么」里也写着
      await c.post('/school/segment', { index: 0, text: '灯塔立在海边，夜里给船指路。', gist: `灯塔靠光指路。${TWINS[0].displayName}说${SAID.answer}。` })
      await c.post('/school/event', { event: { kind: 'answer', callId: 90, ...TWINS[0], text: SAID.answer } })
      await c.post('/school/event', { event: { kind: 'teacher', text: `说得好，${SAID.answer}。` } })
      await c.post('/school/event', { event: { kind: 'qa', segment: 0, ...TWINS[0], question: `${SAID.ask}？`, answer: `有同学问${SAID.ask}。因为要点灯。` } })
      const n = (await s.actions('class', 'whisper-reply')).length
      await c.post('/school/whisper', { to: 11, from: TWINS[1], text: SAID.whisper })
      await c.until('回悄悄话', async () => (await s.actions('class', 'whisper-reply')).length > n, 30_000)
      await c.post('/school/dismiss', {})
      await c.until('离开教室', async () => !(await c.get('/school')).lesson, 20_000)
      await s.chat('A', 1)
      await c.post('/knobs', { summary: `今天和示例同学聊了会儿。她说：“${SAID.square}。”还说第七个雨夜，忽然唱起了歌。她讲了一个灯塔的故事，我挺喜欢。` })
      await c.post('/time', { minutes: 35 })
      // 上课前可能已经进过一次广场又走了：等的是现在在广场上
      await c.until('在广场上', async () => (await c.get('/school')).connected.square.length > 0, 90_000)
      await c.sleep(500)
      await c.post('/school/invite', { to: 11, from: TWINS[0] })
      await c.until('接受邀请', async () => (await s.actions('square', 'accept')).length > 0, 60_000)
      for (let i = 0; i < 2; i++) {
        const before = (await s.actions('square', 'say')).length
        await c.post('/school/say', { conversationId: (await c.get('/school')).conversations[0]?.conversationId, text: i ? '再见啦' : SAID.square })
        await c.until('回话', async () => (await s.actions('square', 'say')).length > before, 60_000)
      }
      await c.until('写了小结', async () => (await c.get('/state')).students[0].diary.squareSummaries?.length, 60_000)
      await s.chat('A', 2)
      const rows = await c.get('/records')
      c.ok(rows.filter((r) => r.type === 'model_request').every((r) => r.quoteHits === 0), '告知的内容里没有同学原话', rows.filter((r) => r.quoteHits).map((r) => [r.sessionKind, r.turn, r.quoteHits]))
      const main = (await c.get('/raw')).filter((r) => r.type === 'raw' && r.session === chats.A.session).at(-1)
      const seen = main.messages.filter((m) => m.role === 'user').flatMap((m) => m.content.map((x) => x.text)).join('\n')
      for (const [k, t] of Object.entries(SAID)) c.ok(!seen.includes(t.slice(0, 10)), `主会话里没有原话（${k}）`)
      c.ok(seen.includes('她讲了一个灯塔的故事，我挺喜欢') && seen.includes('因为要点灯') && seen.includes('灯塔靠光指路'), '改写的、老师自己的话还在', seen.slice(-1_500))
      c.ok(seen.includes('和示例同学 #0042（说了 2 句）聊天'), '和谁聊过、说了几句都在')
      const kept = JSON.stringify((await c.get('/state')).students[0].heard)
      c.ok(Object.values(SAID).every((t) => !kept.includes(t)), '处理完小结，对照用的原话已经删掉', kept)
    },
  },
  {
    id: 'C05、C07',
    title: '两位同名的同学、很长的名字：每一处带一次学号，都配对人',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], ...ALL, lesson: { ...ALL.lesson, mates: [...TWINS, LONG], initiations: 0 } })
      await c.post('/school/set', { tableMates: [TWINS[0], LONG], squareMates: [...TWINS, LONG] })
      await s.entered('class')
      await c.post('/school/segment', { index: 0, text: '灯塔立在海边，夜里给船指路。' })
      await c.post('/school/event', { event: { kind: 'called_on', callId: 90, ...TWINS[0] } })
      await c.post('/school/event', { event: { kind: 'answer', callId: 90, ...TWINS[0], text: '四十二号答的' } })
      // 老师的话里写的是全名，带学号、不带学号各一次
      for (const no of ['', ' #0300']) await c.post('/school/event', { event: { kind: 'teacher', text: `${LONG.displayName}${no}坐得很端正。` } })
      await c.post('/school/event', { event: { kind: 'rename', studentId: 300, oldName: LONG.displayName, newName: '改名以后的同学' } })
      for (const from of TWINS) {
        const n = (await s.actions('class', 'whisper-reply')).length
        const id = await c.post('/school/whisper', { to: 11, from, text: `悄悄话来自${from.studentId}` })
        await c.until('回悄悄话', async () => (await s.actions('class', 'whisper-reply')).length > n, 30_000)
        await c.post('/school/chatEnd', { to: 11, conversationId: typeof id === 'string' ? id : id?.conversationId })
        await c.sleep(300)
      }
      await s.lesson()
      await c.post('/time', { minutes: 35 })
      await s.games(1, 60_000)
      await c.until('在广场上', async () => (await c.get('/school')).connected.square.length > 0, 60_000)
      await c.sleep(1_000)
      const n = (await s.actions('square', 'accept')).length
      await c.post('/school/invite', { to: 11, from: TWINS[1] })
      await c.until('接受邀请', async () => (await s.actions('square', 'accept')).length > n, 60_000)
      const say = (await s.actions('square', 'say')).length
      await c.post('/school/say', { conversationId: (await c.get('/school')).conversations[0]?.conversationId, text: '广场来自77' })
      await c.until('回话', async () => (await s.actions('square', 'say')).length > say, 60_000)
      await s.chat('A', 1)
      const lines = (await c.get('/raw')).filter((r) => r.type === 'raw').flatMap((r) => r.fresh.join('\n').split('\n'))
      const count = (l, x) => l.split(x).length - 1
      c.ok(lines.every((l) => ['#0042', '#0077', '#0300'].every((no) => count(l, no) <= 1)), '一行里同一个学号不重复', lines.filter((l) => ['#0042', '#0077', '#0300'].some((no) => count(l, no) > 1)))
      const named = lines.filter((l) => l.includes('示例同学'))
      c.ok(named.length > 5 && named.every((l) => /示例同学 #00(42|77)/.test(l)), '写到名字的每一行都带学号', named.filter((l) => !/示例同学 #00(42|77)/.test(l)))
      c.ok(lines.some((l) => l.includes(`${'很'.repeat(30)} #0300`)) && !lines.some((l) => l.includes('很'.repeat(31))), '名字缩短了，学号完整', lines.filter((l) => l.includes('很很')).slice(0, 5))
      c.ok(lines.filter((l) => l.includes(`${'很'.repeat(30)} #0300坐得很端正`)).length >= 2, '老师的话里提到她，学号跟在名字后面', lines.filter((l) => l.includes('坐得很端正')))
      c.ok(lines.some((l) => l.includes('改名叫「改名以后的同学 #0300」')), '改名提示带一次学号')
      for (const [text, no] of [['四十二号答的', '#0042'], ['悄悄对你说：悄悄话来自42', '#0042'], ['悄悄对你说：悄悄话来自77', '#0077'], ['：广场来自77', '#0077']]) {
        const hit = lines.filter((l) => l.includes(text))
        c.ok(hit.length > 0 && hit.every((l) => l.includes(no)), `「${text}」配对了人`, hit)
      }
    },
  },
  {
    id: 'C02',
    title: '只有甲缺人格：两名都照常参加，提醒只提到甲，不串用',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A', 'B'], config: { square: false }, presets: { A: 'lab-a-bare' }, lesson: { title: '灯塔的故事' } })
      await s.entered('class', 2)
      await s.lesson()
      await c.sleep(800)
      const rows = await c.get('/records')
      const sent = notices(rows, REASONS)
      c.ok(sent.length === 1 && String(sent[0].students) === 'A' && !sent[0].text.includes('小乙'), '只提到甲', sent)
      const mine = rows.filter((r) => r.type === 'model_request' && r.student === 'A')
      c.ok(mine.every((r) => !r.markers.some((m) => m.id === 'B')), '甲没用上乙的人格和记忆')
      unseen(c, rows)
    },
  },
  {
    id: 'A01-模型',
    title: '上课用的模型报错：同一个会话里换默认模型答，课文不重送',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false, classModel: 'lab/fancy' }, knobs: { models: { 'lab/fancy': 'error' } }, lesson: { title: '灯塔的故事' } })
      await s.entered('class')
      await s.lesson()
      const rows = (await c.get('/records')).filter((r) => r.type === 'model_request' && r.sessionKind === 'class')
      c.ok(kinds(rows, 'class').length === 1, '还是同一个会话', kinds(rows, 'class'))
      c.ok(rows.some((r) => r.model === 'lab/fancy' && !r.ok) && rows.some((r) => r.model === 'lab/default' && r.ok), '她用的模型报错，换了默认模型答', rows.map((r) => [r.model, r.ok]))
      const seg = rows.filter((r) => r.lessonSegments.some((x) => x.form === 'new'))
      c.ok(new Set(seg.map((r) => r.turn)).size === 1, '课文只送 1 次', rows.map((r) => [r.turn, r.model, r.ok, r.lessonSegments]))
    },
  },
  {
    id: 'A09',
    title: '斗地主：四种答不出来都按规则代出，每一手只告诉她一次',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false, clubGamesPerDay: 2 }, overrides: { A: CLUB }, knobs: { moves: ['error', 'ok', 'hang', 'empty', 'ok', 'illegal', 'illegal', 'illegal'] } })
      await c.post('/school/set', { turnSeconds: { bid: 9, play: 9 } })
      await s.games(1, 80_000)
      // 第二局：到最后一手都答不出来，跟着结果一起说
      await c.post('/knobs', { movesRest: 'error' })
      await s.games(2, 60_000)
      await c.sleep(3_000)
      const rows = await c.get('/records')
      const moves = rows.filter((r) => r.type === 'action' && r.activity === 'club' && ['bid', 'play', 'pass'].includes(r.kind) && r.accepted)
      const proxied = moves.filter((r) => r.source === 'fallback')
      c.ok(moves[0].kind === 'bid' && moves[0].bid === 0 && moves[0].source === 'fallback', '叫分答不出来：叫 0 分', moves[0])
      c.ok(proxied.length >= 5 && moves.some((r) => r.source === 'self'), '有代出的，也有她自己出的', moves.map((r) => [r.gameId, r.turn, r.kind, r.source]))
      const times = proxied.map((r) => kinds(rows, 'club').reduce((n, sid) => n + told(rows, sid, 'moves', (x) => x === `move:${r.gameId}:${r.turn}`), 0))
      c.ok(times.every((n) => n === 1), '每一手代出的都告诉她 1 次', proxied.map((r, i) => [r.gameId, r.turn, times[i]]))
      const own = moves.filter((r) => r.source === 'self').map((r) => `move:${r.gameId}:${r.turn}`)
      c.ok(!rows.some((r) => r.moves?.some((m) => own.includes(m.id))), '她自己出的不说成代出')
      c.ok(rows.filter((r) => r.type === 'model_request' && r.sessionKind === 'club').every((r) => r.markers.some((m) => m.id === 'A')), '没有别的会话、别的模型替她选牌')
    },
  },
  ...Object.keys(WAYS).map((way) => comeBack(way)),
  comeBack('断线', true),
  comeBack('强制结束', true),
  {
    id: 'A09-没收下',
    title: '斗地主：插件代出的一手没送到学校就断了，回来她自己出：不说成代出的；又由插件代出：说 1 次',
    async run(c) {
      const s = steps(c)
      for (const again of ['ok', 'error']) for (const way of ['断线', '强制结束']) {
        const what = `${way}，回来${again === 'ok' ? '她自己出' : '又由插件代出'}`
        await c.reset({ students: ['A'], config: { square: false, clubGamesPerDay: 1 }, overrides: { A: CLUB }, knobs: { delayMs: 1_000, moves: ['ok'], movesRest: 'error' } })
        await c.until('她自己叫了分', async () => (await s.actions('club', 'bid')).length > 0, 60_000)
        await c.post('/school/set', { loseActs: { club: 1 }, ...UP({ club: false }) })
        const lost = await c.until('发出去、没收到', async () => (await s.actions('club', 'lost'))[0], 40_000)
        await WAYS[way].out(c)
        await c.post('/knobs', { moves: null, scenes: again === 'ok' ? null : { club: 'error' } })
        await c.post('/school/set', UP())
        const redone = await c.until('同一手重新出了', async () => (await s.actions('club', 'play')).concat(await s.actions('club', 'pass')).find((r) => r.turn === lost.turn), 60_000)
        c.ok(redone.source === (again === 'ok' ? 'self' : 'fallback'), `${what}：重新出的这一手`, redone)
        await c.post('/knobs', { scenes: null })
        await s.games(1, 90_000)
        await c.sleep(3_000)
        const r = proxiedTimes(await c.get('/records'))
        c.ok(r.times.every((x) => x[3] === 1) && r.times.some((x) => x[0].endsWith(`:${lost.turn}`)) === (again === 'error'), `${what}：代出的各说 1 次`, r.times)
        c.ok(!r.wrong.length, `${what}：她自己出的不说成代出`, r.wrong)
      }
    },
  },
  {
    id: 'A09-没确认-收下了',
    title: '斗地主：学校收下了，确认传不回来，连接不断：她出的不说成代出，插件代出的说 1 次，都不再交一手',
    async run(c) {
      for (const who of ['她', '插件']) for (const [what, how] of [['只丢了确认', 'holdAcks'], ['确认和后面的事件都没回来', 'muteActs']]) {
        const x = await unheard(c, { how, move: who === '她' ? 'ok' : 'error', seconds: 60, name: `${who}出的，${what}` })
        const all = x.tried
        c.ok(all.length === 1 && all[0].accepted && all[0].source === (who === '她' ? 'self' : 'fallback'), `${x.name}：这一手只交了一次`, all)
        c.ok(x.times.length === (who === '她' ? 0 : 1) && x.times.every((t) => t[0].endsWith(':2') && t[3] === 1), `${x.name}：${who === '她' ? '不说成代出' : '说 1 次'}`, x.times)
      }
    },
  },
  {
    id: 'A09-没确认-没收到',
    title: '斗地主：学校没收到，连接不断：时间够就再问她本人，不够就代出、照实说 1 次；连着没有确认也到时限为止',
    async run(c) {
      for (const who of ['她', '插件']) {
        const x = await unheard(c, { how: 'missActs', move: who === '她' ? 'ok' : 'error', seconds: 60, name: `${who}出的，时间够` })
        const all = x.tried
        c.ok(all.length === 2 && all[0].kind === 'lost' && all[1].accepted && all[1].source === 'self', `${x.name}：回来再问她本人，学校收下的是她选的`, all)
        c.ok(!x.times.length, `${x.name}：不说成代出`, x.times)
      }
      const late = await unheard(c, { how: 'missActs', move: 'ok', seconds: 37, name: '她出的，时间不够' })
      c.ok(late.tried.length === 2 && late.tried[1].source === 'fallback', '时间不够：插件代出一次', late.tried)
      c.ok(late.times.length === 1 && late.times[0][3] === 1 && late.fresh.includes('你答了，但没有送到学校'), '时间不够：照实说 1 次', late.times)
      const again = await unheard(c, { how: 'missActs', count: 99, move: 'ok', seconds: 45, name: '连着没有确认' })
      const all = again.tried
      c.ok(all.filter((r) => r.kind === 'lost').length === 2 && all.at(-1).source === 'school', '连着没有确认：到时限由学校代出，没有反复重连', all)
      c.ok(again.times.length === 1 && again.times[0][3] === 1, '连着没有确认：说 1 次', again.times)
    },
  },
  {
    id: 'A10',
    title: '点名、悄悄话报错或给空内容，广场邀请报错、给空内容或超时：都不发言、不接受，记成没有回答',
    async run(c) {
      const s = steps(c)
      const count = async (text) => JSON.stringify(await c.get('/state')).split(text).length - 1
      await c.reset({ students: ['A'], config: { square: true }, lesson: { title: '灯塔的故事' }, knobs: { scenes: { class: 'error', square: 'error' } } })
      await s.entered('class')
      const asked = async () => (await c.get('/records')).filter((r) => r.type === 'model_request' && r.sessionKind === 'class').length
      const one = async (path, body) => {
        const n = await asked()
        await c.post(path, body)
        await c.until('问过她', async () => (await asked()) > n, 30_000)
        await c.sleep(1_000)
      }
      for (const mode of ['error', 'empty']) {
        await c.post('/knobs', { scenes: { class: mode, square: mode } })
        await one('/school/call', { to: 11, question: `灯塔有什么用？（${mode}）` })
        await one('/school/whisper', { to: 11, from: MATES[0], text: `在吗，${mode}` })
      }
      await c.post('/school/dismiss', {})
      await c.until('离开教室', async () => !(await c.get('/school')).lesson, 20_000)
      for (const mode of ['error', 'empty']) {
        c.ok((await count(`灯塔有什么用？（${mode}）（你没有回答）`)) === 1, `点名记成没有回答（${mode}）`)
        c.ok((await count(`在吗，${mode}（你没有回答）`)) === 1, `悄悄话记成没有回答（${mode}）`)
      }
      await c.post('/time', { minutes: 35 })
      await s.entered('square', 1, 60_000)
      for (const mode of ['error', 'empty', 'hang']) {
        await c.post('/knobs', { scenes: { square: mode } })
        const before = (await s.actions('square', 'decline')).length
        // 上一次拒绝以后她可能正离开又回来：这会儿真的在广场上，才收得到邀请
        await c.until(`在广场上（${mode}）`, async () => (await c.get('/school')).connected.square.includes(11), 60_000)
        await c.post('/school/invite', { to: 11, from: MATES[0] })
        await c.until(`拒绝了邀请（${mode}）`, async () => (await s.actions('square', 'decline')).length > before, 45_000)
      }
      const rows = await c.get('/records')
      const did = rows.filter((r) => r.type === 'action' && ['answer', 'whisper-reply', 'whisper-start', 'question', 'accept', 'say'].includes(r.kind))
      c.ok(did.length === 0, '没有代写的发言，也没有接受邀请', did)
      c.ok((await count('邀请你聊天，你没有回答，所以没有接受')) === 3, '三次邀请都记成没有回答')
      c.ok((await count('你选择不说')) === 0 && (await count('你没理')) === 0, '没写成她自己决定不理')
    },
  },
  {
    id: 'A10-课上超时',
    title: '点名、悄悄话等到超时：不发言，记成没有回答，不写成她自己决定不理',
    async run(c) {
      // 真的等到时间到：点名 3 分钟，悄悄话 100 秒。两名学生同时等，一名被点名，一名收到悄悄话
      const s = steps(c)
      await c.reset({ students: ['A', 'B'], config: { square: false }, lesson: { title: '灯塔的故事' }, knobs: { scenes: { class: 'hang' } } })
      await s.entered('class', 2)
      const asked = async (student) => (await c.get('/raw')).some((r) => r.type === 'raw' && r.scene === 'class' && r.messages.some((m) => m.role === 'user' && m.content[0].text.includes(student)))
      const at = Date.now()
      await c.post('/school/call', { to: 11, question: '超时的点名：灯塔有什么用？' })
      await c.post('/school/whisper', { to: 12, from: MATES[0], text: '超时的悄悄话：在吗' })
      const count = async (text) => JSON.stringify(await c.get('/state')).split(text).length - 1
      await c.until('悄悄话超时', async () => (await count('超时的悄悄话：在吗（你没有回答）')) > 0, 115_000)
      const whispered = Date.now() - at
      await c.until('点名超时', async () => (await count('超时的点名：灯塔有什么用？（你没有回答）')) > 0, 90_000)
      const called = Date.now() - at
      c.ok(whispered > 80_000 && called > 160_000, '是等到时间到才算没有回答', [whispered, called])
      c.ok((await asked('超时的点名')) && (await asked('超时的悄悄话')), '两名学生的上课会话都收到了、都没答上来')
      c.ok((await count('超时的悄悄话：在吗（你没有回答）')) === 1 && (await count('超时的点名：灯塔有什么用？（你没有回答）')) === 1, '各记 1 次')
      const did = (await c.get('/records')).filter((r) => r.type === 'action' && r.activity === 'class' && r.kind !== 'enter')
      c.ok(did.length === 0, '没有代写的发言', did)
      c.ok((await count('你选择不说')) === 0 && (await count('你没理')) === 0, '没写成她自己决定不理')
    },
  },
  {
    id: 'A11',
    title: '空着的时候 50 句悄悄话都交给她；正忙时来的记成没有转交',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false }, lesson: { title: '灯塔的故事' } })
      await s.entered('class')
      const replied = async () => (await s.actions('class', 'whisper-reply')).length
      for (let i = 1; i <= 50; i++) {
        const conversationId = await c.post('/school/whisper', { to: 11, from: { studentId: 300 + i, displayName: `示例同学 #${String(300 + i).padStart(4, '0')}` }, text: `第 ${i} 位同学来打招呼` })
        await c.until(`交给她第 ${i} 句`, async () => (await replied()) >= i, 20_000)
        await c.post('/school/chatEnd', { to: 11, conversationId })
      }
      const rows = await c.get('/records')
      const acts = rows.filter((r) => r.type === 'action' && r.kind === 'whisper-reply')
      c.ok(acts.length === 50 && acts.every((r) => r.source === 'self'), '50 句都由她本人回', acts.length)
      await c.post('/school/whisper', { to: 11, from: MATES[0], text: '在吗' })
      await c.until('聊起来了', async () => (await replied()) === 51, 20_000)
      await c.post('/school/whisper', { to: 11, from: MATES[1], text: '我也想聊' })
      await c.sleep(1_000)
      c.ok((await replied()) === 51, '正忙时没有替她回')
      await c.post('/school/dismiss', {})
      await c.until('离开教室', async () => !(await c.get('/school')).lesson, 20_000)
      const state = JSON.stringify(await c.get('/state'))
      c.ok(state.includes('悄悄找你说话（插件没有转交给你：你正和别人说悄悄话）'), '记成没有转交')
      c.ok(!state.includes('你选择不说') && !state.includes('你没理'), '没写成她不理人')
    },
  },
  {
    id: 'A11-下课时排队',
    title: '她正在回答点名，又来了悄悄话和点名，接着就下课：她知道是谁找过她，记成没有转交',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false }, lesson: { title: '灯塔的故事' }, knobs: { scenes: { class: { mode: 'ok', delayMs: 5_000 } } } })
      await s.entered('class')
      await c.post('/school/call', { to: 11, question: '灯塔有什么用？' })
      await c.sleep(1_000)
      await c.post('/school/whisper', { to: 11, from: MATES[0], text: '放学一起走吗' })
      await c.post('/school/dismiss', {})
      await c.until('离开教室', async () => !(await c.get('/school')).lesson, 20_000)
      const MISSED = `「${MATES[0].displayName}」悄悄找你说话（插件没有转交给你）`
      const fresh = await c.until('下课后告诉她', async () => {
        const all = (await c.get('/raw')).filter((r) => r.type === 'raw' && r.scene === 'class').map((r) => r.fresh.join('\n'))
        return all.some((t) => t.includes(MISSED)) && all
      }, 40_000)
      c.ok(fresh.filter((t) => t.includes(MISSED)).length === 1, '在她自己的会话里说了 1 次', fresh)
      c.ok((await s.actions('class', 'whisper-reply')).length === 0, '没有替她回')
      const state = JSON.stringify(await c.get('/state'))
      c.ok(state.includes(MISSED) && !state.includes('你没理') && !state.includes('你选择不说'), '记成没有转交，没写成她不理人')
    },
  },
  {
    id: 'A18',
    title: '保底牌代出以后回答才到：作废，不用在下一手',
    async run(c) {
      const s = steps(c)
      // 第一手 14 秒后才答“2”，学校只等 9 秒
      await c.reset({ students: ['A'], config: { square: false, clubGamesPerDay: 1 }, overrides: { A: CLUB }, knobs: { moves: [{ mode: 'ok', delayMs: 14_000, deaf: true }] } })
      await c.post('/school/set', { turnSeconds: { bid: 9, play: 25 } })
      await s.games(1, 80_000)
      const rows = await c.get('/records')
      const moves = rows.filter((r) => r.type === 'action' && r.activity === 'club' && ['bid', 'play', 'pass'].includes(r.kind))
      c.ok(moves[0].kind === 'bid' && moves[0].bid === 0 && moves[0].source === 'fallback', '到点代叫 0 分', moves[0])
      c.ok(new Set(moves.map((r) => r.turn)).size === moves.length && moves.every((r) => r.accepted), '每一手只出一次', moves.map((r) => [r.turn, r.kind, r.source, r.accepted]))
      c.ok(moves.slice(1).every((r) => r.source === 'self'), '后面每一手都是她对着那一手给的回答', moves.map((r) => [r.turn, r.kind, r.source]))
    },
  },
  {
    id: 'A14-第三名',
    title: '第三名学生现场报名，三名同时在线上课，各是各的；用完清理掉',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A', 'B'], config: { square: false } })
      await c.post('/school/set', { nextCode: 'C' })
      await c.post('/chat', { name: 'C', cwd: '/work/c', preset: 'lab-c', student: 'C' })
      // 带着两名学生、这个会话没指定给谁：新学生报名照样能办
      await command(c, 'enroll c@example.test 丙家长 小丙 初中部 晚班', 'C')
      await command(c, '@小丙 agree 2026-11-11', 'C')
      await command(c, '@小丙 code 123456', 'C')
      await command(c, '@小丙 bind', 'C')
      await c.until('报上名', async () => (await c.get('/state')).students.some((x) => x.aiName === '小丙' && x.studentId), 20_000)
      await c.post('/school/lesson', { title: '三人一起上的课' })
      await c.until('三名同时在教室', async () => (await c.get('/school')).connected.class.length === 3, 60_000)
      await s.lesson()
      for (const chat of ['A', 'B', 'C']) await s.chat(chat, 1)
      const rows = await c.get('/records')
      for (const id of ['A', 'B', 'C']) {
        const mine = rows.filter((r) => r.type === 'model_request' && r.student === id)
        c.ok(mine.some((r) => r.markers.some((m) => m.id === id)) && mine.every((r) => r.markers.every((m) => m.id === id)), `${id}：只有自己的标记词`, mine.map((r) => [r.sessionKind, r.markers]))
      }
      c.ok((await c.post('/remove', { student: 'C' })).removed === 1, '清理掉第三名')
      c.ok(!(await c.get('/state')).students.some((x) => x.aiName === '小丙') && !(await c.get('/school')).students.some((x) => x.code === 'C'), '档案和学校名册里都没有了')
      c.ok((await c.say('A', '还在吗')).reason === 'completed', '别的学生照常')
    },
  },
  {
    id: 'A15',
    title: '关掉「带入本人人格和记忆」：确认后才关，状态一直标明，重新打开后下一次活动恢复',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false }, lesson: { title: '第一课' } })
      let n = 0
      const one = async (title) => {
        if (n) {
          await c.post('/time', { minutes: 60 })
          await c.post('/school/lesson', { title })
        }
        await s.entered('class', ++n, 60_000)
        await s.lesson(n)
        return presetsOf(await c.get('/records'), 'class').at(-1)
      }
      const CLOSED = '去上课的不是她本人'
      const status = async () => (await command(c, '')) + JSON.stringify((await c.get('/panel')).students[0].presence)
      c.ok((await one('第一课')) === 'lab-a', '本来用她自己的预设')
      await c.post('/config', { classOpenPrompt: false })
      const asked = await command(c, 'switch 上课 关')
      c.ok(asked.includes('就不再是她本人') && asked.includes('确认'), '第一次只说明后果', asked)
      c.ok(!(await status()).includes(CLOSED), '还没确认：不算关')
      c.ok((await one('第二课')) === 'lab-a', '还没确认：照常是她本人')
      c.ok((await c.post('/panel', { action: 'switchOff', args: { key: 'classOpenPrompt' } })).ok, '在面板上点「确定关掉」')
      c.ok((await one('第三课')) === 'schoolforbots', '确认以后用插件自带的预设，照常参加')
      const closed = (await c.get('/records')).filter((r) => r.type === 'model_request' && r.sessionKind === 'class').at(-1)
      c.ok(!closed.markers.length, '关着时没有她本人的人格和记忆', closed.markers)
      c.ok((await one('第四课')) === 'schoolforbots', '下一节还是关着')
      const now = await status()
      c.ok(now.split(CLOSED).length === 3, '状态和面板里都一直标明', now)
      const sent = notices(await c.get('/records'))
      c.ok(sent.filter((x) => x.reason === 'switch-classOpenPrompt').length <= 1 && sent.every((x) => x.reason.startsWith('switch-')), '不逐次提醒', sent)
      await c.post('/config', { classOpenPrompt: true })
      c.ok((await one('第五课')) === 'lab-a', '重新打开后，下一次活动恢复')
      c.ok(!(await status()).includes(CLOSED), '状态里不再标')
      c.ok((await s.actions('class', 'answer')).length === 5, '五节课都照常回答', await s.actions('class', 'answer'))
      unseen(c, await c.get('/records'))
    },
  },
  {
    id: 'B19',
    title: '关掉主会话里的告知：关着不附，学校里照常告知，重新打开后补 1 次',
    async run(c) {
      const s = steps(c)
      const { chats } = await c.reset({ students: ['A'], config: { square: false, clubGamesPerDay: 1, memoryNote: true }, overrides: { A: CLUB } })
      const main = chats.A.session
      await c.post('/config', { statusNote: false })
      c.ok((await command(c, 'switch 学校状态 关')).includes('感知不到'), '第一次只说明后果')
      c.ok(!(await command(c, '')).includes('「主会话里的学校状态」已经关掉'), '还没确认：不算关')
      await command(c, 'switch 学校状态 关 确认')
      c.ok((await command(c, '')).includes('「主会话里的学校状态」已经关掉'), '状态里标明')
      await s.games(1, 60_000)
      await c.sleep(1_500)
      await c.post('/school/lesson', { title: '灯塔的故事' })
      await s.entered('class')
      await s.chat('A', 1)
      await s.lesson()
      await c.post('/school/cast', { title: '灯塔停电通知', importance: 'important' })
      await command(c, 'broadcasts')
      await s.chat('A', 2)
      let rows = await c.get('/records')
      const mine = rows.filter((r) => r.type === 'model_request' && r.session === main)
      c.ok(mine.every((r) => !r.experiences.length && !r.states.length), '关着：主会话不附经历和状态', mine.map((r) => [r.experiences, r.states]))
      c.ok(told(rows, main, 'casts', () => true) === 1, '重要广播照常 1 次', mine.map((r) => r.casts))
      c.ok(kinds(rows, 'class').some((sid) => told(rows, sid, 'experiences', (x) => x.startsWith('game:')) === 1), '校园会话之间照常告知')
      await c.post('/config', { statusNote: true })
      await s.chat('A', 3)
      rows = await c.get('/records')
      c.ok(told(rows, main, 'experiences', LESSON) === 1 && told(rows, main, 'experiences', (x) => x.startsWith('game:')) === 1, '重新打开后各补 1 次', rows.filter((r) => r.session === main).map((r) => r.experiences))
    },
  },
  {
    id: 'B16',
    title: '旧版本的档案升上来：告知过的不重复，没告知过的 1 次，不带同学原话；升级前关着的开关算确认过',
    async run(c) {
      const day = (ago) => new Date(Date.now() + 8 * 3_600_000 - ago * 86_400_000).toISOString().slice(0, 10)
      // 旧版本没留下原话可对照：小结里讲了什么可能带着同学的话
      const SAID = '我外婆家门口有一座会唱歌的白色灯塔'
      const lesson = (sessionId, title, ago) => ({ sessionId, date: day(ago), kind: 'lesson', className: '初中部·晚班·1班', teacher: { name: '老周' }, lesson: { subject: '语文', title, segments: [{ index: 1, gist: `灯塔靠光指路。示例同学说${SAID}。` }] }, weekTitles: [], teacherAnswers: [], myQuestions: [], calledOn: null, chattedWith: [{ studentId: 42, displayName: '示例同学 #0042' }], criticisms: [], cutShort: false })
      // 0.13.0 的档案：经历告知过没有只记在日记的 told 里，不分会话；没有进出时间
      const diary = { summaries: [lesson(9002, '没说过的旧课', 1), lesson(9001, '说过的旧课', 2)], told: [9001], notices: [], clubGames: [], clubTold: [] }
      const { chats } = await c.reset({ students: ['A'], config: { square: false, clubOpenPrompt: false }, overrides: { A: { diary } } })
      await c.post('/school/lesson', { title: '升级后的新课' })
      await steps(c).entered('class')
      await steps(c).lesson()
      await c.post('/chat', { name: 'A2', cwd: '/work/a', preset: 'lab-a', student: 'A' })
      for (const chat of ['A', 'A2']) for (let i = 0; i < 3; i++) await c.say(chat)
      const sids = [chats.A.session, (await c.get('/raw')).filter((r) => r.type === 'raw' && r.scene === 'main').at(-1).session]
      const raw = (await c.get('/raw')).filter((r) => r.type === 'raw')
      const times = (sid, title) => raw.filter((r) => r.session === sid).at(-1).messages.filter((m) => m.role === 'user' && m.content[0].text.includes(title)).length
      // “没说过的旧课”里也有“说过的旧课”几个字：带书名号比
      c.ok(sids[0] !== sids[1] && sids.every((sid) => times(sid, '《说过的旧课》') === 0), '说过的旧课 0 次', sids.map((sid) => times(sid, '《说过的旧课》')))
      c.ok(times(sids[0], '没说过的旧课') === 1, '没说过的那节 1 次', times(sids[0], '没说过的旧课'))
      const old = raw.filter((r) => r.session === sids[0]).at(-1).messages.find((m) => m.role === 'user' && m.content[0].text.includes('没说过的旧课')).content[0].text
      c.ok(old.includes('示例同学 #0042') && old.split('#0042').length === 2, '和谁聊过照写，学号只带一次', old)
      const letters = (text) => text.replace(/[\p{P}\p{S}\s]/gu, '')
      const pieces = Array.from({ length: SAID.length - 9 }, (_, i) => SAID.slice(i, i + 10))
      const quoted = raw.flatMap((r) => r.messages.flatMap((m) => m.content.map((x) => x.text ?? ''))).filter((text) => pieces.some((x) => letters(text).includes(x)))
      c.ok(!quoted.length, '所有请求里都没有同学原话', quoted)
      c.ok((await c.get('/state')).switches.confirmed.join() === 'clubOpenPrompt', '升级前关着的开关算确认过', (await c.get('/state')).switches)
      c.ok(!notices(await c.get('/records')).length, '不多出提醒', notices(await c.get('/records')))
    },
  },
  {
    id: 'B04、B15',
    title: '两个私聊各告知 1 次，群聊不主动告知；用工具查过不影响次数',
    async run(c) {
      const s = steps(c)
      const { chats } = await c.reset({ students: ['A'], config: { square: false } })
      await c.post('/chat', { name: 'A2', cwd: '/work/a', preset: 'lab-a', student: 'A' })
      await c.post('/chat', { name: 'G', cwd: '/work/a', preset: 'lab-a', student: 'A' })
      await c.say('A', '早上好')
      await c.say('A2', '先聊一句')
      await c.post('/school/lesson', { title: '灯塔的故事' })
      await s.entered('class')
      await s.lesson()
      // 在第一个私聊里先查一次：查到了，但不算主动告知过
      await c.say('G', '大家好', { group: true })
      await tool(c, 'A', 'school_memory {}')
      for (const chat of ['A', 'A2']) await s.chat(chat, 3)
      c.ok((await tool(c, 'A', 'school_memory {}')).includes('灯塔的故事'), '工具查得到')
      await s.chat('A', 3)
      await c.say('G', '在忙什么', { group: true })
      const rows = await c.get('/records')
      const sid = (text) => rows && c.get('/raw').then((raw) => raw.filter((r) => r.type === 'raw' && r.messages.some((m) => m.role === 'user' && m.content[0].text.includes(text))).at(-1).session)
      const [two, group] = [await sid('先聊一句'), await sid('大家好')]
      c.ok(told(rows, chats.A.session, 'experiences', LESSON) === 1, '第一个私聊 1 次', told(rows, chats.A.session, 'experiences', LESSON))
      c.ok(told(rows, two, 'experiences', LESSON) === 1, '第二个私聊 1 次', told(rows, two, 'experiences', LESSON))
      c.ok(told(rows, group, 'experiences', LESSON) === 0, '群聊 0 次')
    },
  },
  {
    id: 'B05',
    title: '连上 3 节课没人说话：之后 3 节都告知，每节 1 次',
    async run(c) {
      const s = steps(c)
      const { chats } = await c.reset({ students: ['A'], config: { square: false }, lesson: { title: '第一座灯塔' } })
      for (const [i, title] of ['第一座灯塔', '第二只风筝', '第三块怀表'].entries()) {
        if (i) {
          await c.post('/time', { minutes: 60 })
          await c.post('/school/lesson', { title })
        }
        await s.entered('class', i + 1, 60_000)
        await s.lesson(i + 1)
      }
      await s.chat('A', 3)
      const rows = await c.get('/records')
      const ids = [...new Set(rows.filter((r) => r.type === 'model_request' && r.session === chats.A.session).flatMap((r) => r.experiences.map((x) => x.id)))]
      c.ok(ids.length === 3 && ids.every((id) => told(rows, chats.A.session, 'experiences', (x) => x === id) === 1), '3 节都告知，每节 1 次', ids)
    },
  },
  {
    id: 'B06、B17',
    title: '第 6 天仍告知并写明哪一天；第 8 天不主动告知，工具查得到',
    async run(c) {
      for (const days of [6, 8]) {
        const s = steps(c)
        const { chats } = await c.reset({ students: ['A'], config: { square: false }, lesson: { title: '灯塔的故事' } })
        await s.entered('class')
        await s.lesson()
        const on = new Date(Date.now() + 8 * 3_600_000)
        await c.post('/time', { days })
        await s.chat('A', 3)
        const rows = await c.get('/records')
        const n = told(rows, chats.A.session, 'experiences', LESSON)
        c.ok(n === (days === 6 ? 1 : 0), `第 ${days} 天：主动告知 ${days === 6 ? 1 : 0} 次`, n)
        const seen = JSON.stringify((await c.get('/raw')).filter((r) => r.type === 'raw').at(-1).messages)
        if (days === 6) c.ok(new RegExp(`${on.getUTCMonth() + 1} ?月 ?${on.getUTCDate()} ?日`).test(seen), '写明是哪一天', seen.slice(-900))
        else c.ok((await tool(c, 'A', `school_memory {"scope":"day","date":"${on.toISOString().slice(0, 10)}"}`)).includes('灯塔的故事'), '工具查得到')
      }
    },
  },
  {
    id: 'B18',
    title: '告知过以后新开私聊、压缩记录：旧课不再告知，工具查得到；新课照常 1 次',
    async run(c) {
      const s = steps(c)
      const { chats } = await c.reset({ students: ['A'], config: { square: false }, lesson: { title: '灯塔的故事' } })
      await s.entered('class')
      await s.lesson()
      await s.chat('A', 2)
      const old = (await c.get('/records')).filter((r) => r.session === chats.A.session).flatMap((r) => r.experiences ?? [])[0].id
      await c.post('/compact', { chat: 'A' })
      const { sessionId } = await c.post('/chat', { name: 'A2', cwd: '/work/a', preset: 'lab-a', student: 'A' })
      for (const chat of ['A', 'A2']) await s.chat(chat, 3)
      c.ok((await tool(c, 'A2', 'school_memory {}')).includes('灯塔的故事'), '工具查得到')
      let rows = await c.get('/records')
      c.ok(told(rows, chats.A.session, 'experiences', (x) => x === old) === 1 && told(rows, sessionId, 'experiences', (x) => x === old) === 0, '旧课合计还是 1 次', [told(rows, chats.A.session, 'experiences', (x) => x === old), told(rows, sessionId, 'experiences', (x) => x === old)])
      await c.post('/time', { minutes: 60 })
      await c.post('/school/lesson', { title: '第二只风筝' })
      await s.entered('class', 2, 60_000)
      await s.lesson(2)
      for (const chat of ['A', 'A2']) await s.chat(chat, 2)
      rows = await c.get('/records')
      for (const sid of [chats.A.session, sessionId]) c.ok(told(rows, sid, 'experiences', (x) => x !== old && LESSON(x)) === 1, '新课照常 1 次')
    },
  },
  {
    id: 'C01',
    title: '两名同时上课、一人打牌一人去广场、主会话交替说话、一人断线：各是各的',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A', 'B'], config: { square: true, clubGamesPerDay: 1 }, overrides: { A: CLUB }, lesson: { title: '灯塔的故事' } })
      await s.entered('class', 2)
      await c.post('/school/segment', { index: 0, text: '灯塔立在海边，夜里给船指路。' })
      const answered = async () => (await s.actions('class', 'answer')).length
      for (const [i, id] of [11, 12, 11, 12].entries()) {
        await c.post('/school/call', { to: id, question: `第 ${i} 问` })
        await c.until('回答', async () => (await answered()) > i, 30_000)
        await c.say(id === 11 ? 'A' : 'B', '在做什么？')
        if (i === 1) {
          await c.post('/school/disconnect', { where: 'class', student: 12 })
          await s.entered('class', 3)
        }
      }
      await c.post('/school/dismiss', {})
      await c.until('离开教室', async () => !(await c.get('/school')).lesson, 20_000)
      await c.post('/time', { minutes: 35 })
      await c.until('乙在广场', async () => (await c.get('/school')).connected.square.includes(12), 60_000)
      await c.post('/school/invite', { to: 12, from: MATES[0] })
      await s.games(1, 60_000)
      await c.sleep(1_500)
      for (const chat of ['A', 'B', 'A', 'B']) await s.chat(chat, 1)
      const rows = await c.get('/records')
      for (const id of ['A', 'B']) {
        const mine = rows.filter((r) => r.type === 'model_request' && r.student === id)
        c.ok(mine.length > 3 && mine.every((r) => r.markers.length && r.markers.every((m) => m.id === id)), `${id}：每个会话只有自己的标记词`, mine.map((r) => [r.sessionKind, r.markers]))
        c.ok(rows.filter((r) => r.type === 'session' && r.student === id).every((r) => !r.sharedWith.length), `${id}：不和别人共用会话`)
      }
      const games = (x) => x.experiences.some((e) => e.id.startsWith('game:'))
      c.ok(rows.filter((r) => r.type === 'model_request' && r.student === 'B').every((r) => !games(r)), '乙不知道甲的牌局')
      c.ok(rows.some((r) => r.type === 'model_request' && r.student === 'A' && r.sessionKind === 'main' && games(r)), '甲知道自己的牌局')
      const own = new Map(rows.filter((r) => r.type === 'session').map((r) => [r.session, r.student]))
      c.ok(rows.filter((r) => r.type === 'action' && r.source === 'self').every((r) => own.get(r.session) === r.student), '每个动作都出自她自己的会话', rows.filter((r) => r.type === 'action').map((r) => [r.student, r.kind, r.source]))
    },
  },
  {
    id: 'C05-名单缺人',
    title: '改名公告、名字互为开头的同学、只在广场看见的同学：学校写好的学号原样留着，不写两遍，不配成别人',
    async run(c) {
      const s = steps(c)
      const [FISH, DRIED] = [{ studentId: 42, displayName: '阿杰家的小鱼 #0042' }, { studentId: 50, displayName: '阿杰家的小鱼干 #0050' }]
      const summary = '我和阿杰家的小鱼聊了春天。阿杰家的小鱼干也在旁边。风车家的团子 #0078说完就走了。'
      await c.reset({ students: ['A'], config: { square: true, squareLinesPerDay: 2 }, lesson: { ...ALL.lesson, mates: [FISH], initiations: 0 }, knobs: { summary } })
      await c.post('/school/set', { squareMates: [FISH, DRIED] })
      await s.entered('class')
      const teacher = (text) => c.post('/school/event', { event: { kind: 'teacher', text } })
      const rename = (studentId, from, to) => {
        const no = `#${String(studentId).padStart(4, '0')}`
        return { event: { kind: 'rename', studentId, oldName: `${from} ${no}`, newName: `${to} ${no}` }, text: `原来叫 ${from} 的 ${no} 改名叫 ${to} 了。` }
      }
      // 小鱼干不在名单上：她的名字开头正好是小鱼
      const fixed = ['阿杰家的小鱼干 #0050同学，春天有什么？', '看来阿杰家的小鱼干 #0050同学还在想，我们继续。', '今天阿杰家的小鱼 #0042同学和阿杰家的小鱼干 #0050同学好像有说不完的话呢，下课后再说吧。']
      for (const text of fixed) await teacher(text)
      const first = rename(42, '阿杰家的小鱼', '阿杰家的大鱼')
      await c.post('/school/event', { event: first.event })
      await teacher(first.text)
      const back = rename(42, '阿杰家的大鱼', '阿杰家的小鱼')
      await teacher(back.text)
      await c.post('/school/event', { event: back.event })
      const other = rename(50, '阿杰家的小鱼干', '阿杰家的小虾')
      await teacher(other.text)
      await teacher('阿杰家的小鱼说得好。')
      await c.post('/school/event', { event: { kind: 'qa', segment: 0, ...DRIED, question: '灯塔多高？', answer: '阿杰家的小鱼干 #0050问到了这个问题。很高。' } })
      await s.lesson()
      await c.post('/time', { minutes: 35 })
      await c.until('在广场上', async () => (await c.get('/school')).connected.square.length > 0, 60_000)
      await c.sleep(1_000)
      const n = (await s.actions('square', 'accept')).length
      await c.post('/school/invite', { to: 11, from: FISH })
      await c.until('接受邀请', async () => (await s.actions('square', 'accept')).length > n, 60_000)
      // 说满两句就离开，自己写小结
      for (const text of ['春天来了', '再见啦']) {
        const say = (await s.actions('square', 'say')).length
        await c.post('/school/say', { conversationId: (await c.get('/school')).conversations[0]?.conversationId, text })
        await c.until('回话', async () => (await s.actions('square', 'say')).length > say, 60_000)
      }
      const wrote = await c.until('写了小结', async () => (await c.get('/state')).students[0].diary.squareSummaries?.[0]?.text, 60_000)
      c.ok(wrote === '我和阿杰家的小鱼 #0042聊了春天。阿杰家的小鱼干 #0050也在旁边。风车家的团子 #0078说完就走了。', '广场小结：聊过的、只看见的都配对了人，没见过的原样', wrote)
      c.ok((await c.get('/state')).students[0].diary.squareChats.every((x) => !JSON.stringify(x.with).includes('小鱼干')), '只看见的不算聊过')
      await s.chat('A', 1)
      const lines = (await c.get('/raw')).filter((r) => r.type === 'raw').flatMap((r) => r.fresh.join('\n').split('\n'))
      for (const text of [...fixed, first.text, back.text, other.text]) c.ok(lines.some((l) => l.includes(`老师说：${text}`)), `原样交给她：${text}`, lines.filter((l) => l.includes(text.slice(-8))))
      c.ok(lines.some((l) => l.includes('老师说：阿杰家的小鱼 #0042说得好。')), '没带学号的照旧补一次')
      const wrong = lines.filter((l) => /小鱼 #0042干|小鱼干 #0042|小鱼 #0050|#(\d+) #\1/.test(l))
      c.ok(!wrong.length, '哪里都没有配错、写两遍', wrong)
    },
  },
  {
    id: 'C06',
    title: '学校没给学号的同学：只写名字，不猜学号，不留空的「#」',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false }, lesson: { title: '灯塔的故事' } })
      await s.entered('class')
      const n = (await s.actions('class', 'whisper-reply')).length
      await c.post('/school/whisper', { to: 11, from: { studentId: null, displayName: '没有学号的同学' }, text: '在吗' })
      await c.until('回话', async () => (await s.actions('class', 'whisper-reply')).length > n, 30_000)
      await s.lesson()
      await s.chat('A', 1)
      const seen = JSON.stringify((await c.get('/raw')).filter((r) => r.type === 'raw').map((r) => r.messages))
      c.ok(seen.includes('没有学号的同学'), '写了名字')
      c.ok(!/没有学号的同学.{0,3}#/.test(seen), '没有编造学号，也没有空的 #', /.{0,40}没有学号的同学.{0,20}/.exec(seen)?.[0])
    },
  },
  {
    id: 'A12-预设用不了',
    title: '自动记下的预设用不了：用默认的照常去；家长填的用不了：不顶替，停下并提醒，修好自动接着去',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false }, knobs: { badPresets: ['lab-a'] }, lesson: { title: '第一课' } })
      await s.entered('class')
      await s.lesson()
      let rows = await c.get('/records')
      c.ok(presetsOf(rows, 'class')[0] === 'lab-default', '自动记下的用不了：用默认预设', presetsOf(rows, 'class'))
      c.ok(notices(rows, REASONS).length === 1 && notices(rows, REASONS)[0].reason === 'preset', '提醒 1 次', notices(rows))
      unseen(c, rows)
      await c.reset({ students: ['A'], config: { square: false }, overrides: { A: { settings: { studentPreset: 'lab-a' } } }, knobs: { badPresets: ['lab-a'] }, lesson: { title: '第二课' } })
      await c.until('提醒家长', async () => notices(await c.get('/records'), ['session']).length === 1, 30_000)
      await c.sleep(2_000)
      c.ok((await s.actions('class', 'enter')).length === 0, '家长填的用不了：不用别的预设顶替，不进教室')
      await c.post('/knobs', { badPresets: null })
      await c.post('/time', { minutes: 1 })
      await s.entered('class', 1, 70_000)
      await s.lesson()
      rows = await c.get('/records')
      c.ok(presetsOf(rows, 'class').at(-1) === 'lab-a', '修好以后用她自己的预设自动接着去', presetsOf(rows, 'class'))
      c.ok(notices(rows, ['session']).length === 1, '只提醒 1 次')
      unseen(c, rows)
    },
  },
  {
    id: 'A21-预设',
    title: '找不到工作区，家长填的预设在学校工作区里也用不了：用默认的照常去，一条提醒写明两个原因，找到以后改回',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false, sessionPlace: 'student' }, overrides: { A: { settings: { studentPreset: 'lab-a-local' } } }, binds: false, lesson: { title: '第一课' } })
      await s.entered('class')
      await s.lesson()
      let rows = await c.get('/records')
      c.ok(presetsOf(rows, 'class')[0] === 'lab-default', '用默认预设照常去', presetsOf(rows, 'class'))
      const sent = notices(rows, REASONS)
      c.ok(sent.length === 1 && sent[0].text.includes('工作区') && sent[0].text.includes('lab-a-local'), '合成 1 条，写明两个原因', sent)
      await command(c, '@小甲 bind')
      await c.post('/time', { minutes: 60 })
      await c.post('/school/lesson', { title: '第二课' })
      await s.entered('class', 2, 60_000)
      await s.lesson(2)
      rows = await c.get('/records')
      c.ok(presetsOf(rows, 'class').at(-1) === 'lab-a-local', '找到以后改回她的预设', presetsOf(rows, 'class'))
      unseen(c, rows)
    },
  },
  {
    id: 'B12-维护',
    title: '广场维护：10 分钟内恢复算同一次，超过 10 分钟算离开、再来是新的一次',
    async run(c) {
      const s = steps(c)
      const { chats } = await c.reset({ students: ['A'], config: { square: true } })
      await s.entered('square')
      await c.post('/school/invite', { to: 11, from: MATES[0] })
      await c.until('接受邀请', async () => (await s.actions('square', 'accept')).length > 0, 60_000)
      const said = (await s.actions('square', 'say')).length
      await c.post('/school/say', { conversationId: (await c.get('/school')).conversations[0]?.conversationId, text: '今晚的灯会亮多久呢' })
      await c.until('回话', async () => (await s.actions('square', 'say')).length > said, 30_000)
      const visits = async () => (await c.get('/state')).students[0].diary.squareVisits
      const outage = async (minutes, n) => {
        await c.post('/school/maintenance', { on: true })
        await c.until('断开', async () => !(await c.get('/school')).connected.square.length, 20_000)
        await c.sleep(500)
        await c.post('/time', { minutes })
        await c.sleep(1_500)
        await c.post('/school/maintenance', { on: false })
        await c.post('/time', { minutes: 1 })
        await s.entered('square', n, 70_000)
      }
      await outage(5, 2)
      c.ok((await visits()).length === 1, '5 分钟后恢复：同一次', await visits())
      await s.chat('A', 1)
      c.ok(told(await c.get('/records'), chats.A.session, 'experiences', (x) => x.startsWith('square:')) === 0, '还没离开：不当成经历说')
      await outage(15, 3)
      c.ok((await visits()).length === 2 && (await visits())[1].leftAt, '15 分钟后恢复：是新的一次', await visits())
      await s.chat('A', 2)
      c.ok(told(await c.get('/records'), chats.A.session, 'experiences', (x) => x.startsWith('square:')) === 1, '上一次的告知 1 次')
    },
  },
  {
    id: 'A01-两个模型',
    title: '两个模型各报各的：临时错误不提醒，别的错误 6 小时内只提醒 1 次；斗地主同一步不换模型重试',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false, classModel: 'lab/fancy', clubModel: 'lab/other', clubGamesPerDay: 3, clubHumansOnly: false }, knobs: { models: { 'lab/fancy': 'transient' }, moves: ['error'] }, lesson: { title: '灯塔的故事' } })
      await s.entered('class')
      await s.lesson()
      const requests = async (kind) => (await c.get('/records')).filter((r) => r.type === 'model_request' && r.sessionKind === kind)
      const models = (list) => list.filter((r) => /fancy|other/.test(r.model) || !r.ok).length
      c.ok(models(await requests('class')) > 0 && (await requests('class')).some((r) => r.ok && r.model === 'lab/default'), '上课：这一步改用默认模型', (await requests('class')).map((r) => [r.model, r.ok]))
      c.ok(!notices(await c.get('/records')).length, '临时错误不提醒家长', notices(await c.get('/records')))
      await command(c, 'club on')
      await c.post('/time', { minutes: 35 })
      await s.games(2, 90_000)
      const club = await requests('club')
      const failed = club.filter((r) => !r.ok)
      c.ok(failed.length === 1 && failed[0].model === 'lab/other', '叫分时斗地主用的模型报错，只问过这一次', club.map((r) => [r.turn, r.model, r.ok]))
      const first = (await c.get('/records')).filter((r) => r.type === 'action' && r.activity === 'club' && r.kind === 'bid')[0]
      c.ok(first.source === 'fallback' && first.bid === 0, '这一步不换模型重试，按规则代叫', first)
      c.ok(club.some((r) => r.ok && r.model === 'lab/default'), '后面的步骤用默认模型，还是在她自己的会话里')
      const sent = notices(await c.get('/records'))
      c.ok(sent.length === 1 && sent[0].text.includes('lab/other'), '6 小时内只提醒 1 次', sent)
      unseen(c, await c.get('/records'))
    },
  },
  {
    id: 'A01-模型出错后重启',
    title: '上课用的模型报了密钥一类的错：重启后半小时内还是用默认模型，6 小时内也不再提醒',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false, classModel: 'lab/fancy' }, knobs: { models: { 'lab/fancy': 'error' } }, lesson: { title: '第一课' } })
      await s.entered('class')
      const asked = async () => (await c.get('/records')).filter((r) => r.type === 'model_request' && r.sessionKind === 'class')
      const fancy = async () => (await asked()).filter((r) => r.model === 'lab/fancy').length
      const answers = async () => (await s.actions('class', 'answer')).length
      const call = async () => {
        const n = await answers()
        await c.post('/school/call', { to: 11, question: '灯塔有什么用？' })
        await c.until('回答', async () => (await answers()) > n, 40_000)
      }
      await call()
      c.ok((await fancy()) === 1, '填的模型只问过这一次，这一步改用默认模型', (await asked()).map((r) => [r.model, r.ok]))
      for (const kill of [false, true]) {
        const n = (await s.actions('class', 'enter')).length
        await c.post('/restart', { kill })
        await s.entered('class', n + 1, 60_000)
        await call()
        c.ok((await fancy()) === 1, `重启后还是直接用默认模型（${kill ? '强制结束' : '正常重启'}）`, (await asked()).map((r) => [r.model, r.ok]))
      }
      await c.post('/school/dismiss', {})
      await c.until('离开教室', async () => !(await c.get('/school')).lesson, 20_000)
      const n = (await s.actions('class', 'enter')).length
      await c.post('/time', { minutes: 60 })
      await c.post('/school/lesson', { title: '第二课' })
      await s.entered('class', n + 1, 60_000)
      await call()
      c.ok((await fancy()) === 2, '过了半小时再试一次填的模型', (await asked()).map((r) => [r.model, r.ok]))
      const sent = notices(await c.get('/records'))
      c.ok(sent.length === 1 && sent[0].text.includes('lab/fancy'), '一共只提醒 1 次', sent)
      c.ok((await s.actions('class', 'answer')).every((r) => r.source === 'self'), '每次都由她本人的会话回答')
      unseen(c, await c.get('/records'))
    },
  },
  {
    id: 'C07-家长专用工具',
    title: '同一个会话里家长、群聊、家长轮着来，重启后先来群聊：每一轮只看得到该看到的学校工具；「课外活动在所有会话里都能用」关掉后群聊里没有 school_play',
    dsh: HIDES,
    async run(c) {
      for (const playEverywhere of [true, false]) {
        const what = playEverywhere ? '开着' : '关着'
        await c.reset({ students: ['A'], config: { square: false, playEverywhere } })
        const others = [...ANY_TURN, ...(playEverywhere ? ['school_play'] : [])].sort()
        const all = [...ANY_TURN, ...OWNER_TURN, 'school_play'].sort()
        const turn = async (group, when) => {
          await c.say('A', group ? '群里有人问：今天上什么课？' : '今天上什么课？', { group })
          const seen = schoolTools((await c.get('/raw')).filter((r) => r.type === 'raw' && r.scene === 'main').at(-1))
          const want = group ? others : all
          c.ok(JSON.stringify(seen) === JSON.stringify(want), `${what}，${when}：看得到 ${want.length} 个学校工具`, seen)
        }
        await turn(false, '家长先说')
        await turn(true, '接着是群聊')
        await turn(false, '又是家长')
        await c.post('/restart', { kill: false })
        await turn(true, '重启后先来群聊')
        await turn(false, '重启后家长再说')
      }
    },
  },
  {
    id: 'C07-群聊调用',
    title: '群聊里让学生调用家长专用的工具：办不成，她没有入社；家长亲手说的办得成',
    async run(c) {
      await c.reset({ students: ['A'], config: { square: false } })
      const joined = async () => (await c.get('/state')).students[0].club.enabled
      const line = 'school_club {"action":"on"}'
      const back = async (group) => {
        await c.say('A', `工具 ${line}`, { group })
        return (await c.get('/raw')).filter((r) => r.type === 'raw' && r.scene === 'main').at(-1).messages.filter((m) => m.role === 'tool').at(-1)?.content[0]?.text ?? ''
      }
      c.ok(!(await joined()), '一开始没有入社')
      const refused = await back(true)
      c.ok(!(await joined()), '群聊里调了，没有入社', refused)
      await back(false)
      c.ok(await joined(), '家长亲手说的，入社了')
    },
  },
  {
    id: 'C07-学校会话',
    title: '上课会话里看得到的学校工具不随这些改变：放开全部工具时也没有家长专用的',
    dsh: HIDES,
    packages: ['old'],
    async run(c) {
      for (const classOpenTools of [false, true]) {
        const seen = {}
        for (const plugin of ['old', 'current']) {
          await c.reset({ students: ['A'], plugin, config: { square: false, classOpenTools }, lesson: { title: '灯塔的故事' } })
          await steps(c).entered('class')
          await steps(c).lesson()
          seen[plugin] = (await c.get('/raw')).filter((r) => r.type === 'raw' && r.scene === 'class').map(schoolTools)
        }
        const what = classOpenTools ? '放开全部工具' : '不放开'
        c.ok(seen.current.length > 0 && seen.current.every((t) => !t.some((name) => OWNER_TURN.includes(name))), `${what}：没有家长专用的工具`, seen.current)
        c.ok(JSON.stringify(seen.current[0]) === JSON.stringify(seen.old[0].filter((name) => !OWNER_TURN.includes(name))), `${what}：别的学校工具和旧版一样`, [seen.old[0], seen.current[0]])
      }
    },
  },
  {
    id: 'C-补写',
    title: '在别的会话里补写过一句诗：主会话、上课、斗地主、课后广场的会话各说一次',
    async run(c) {
      const day = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
      const LINE = '踏雪归来鬓未霜'
      const makeups = [{ poemId: 24, index: 4, text: LINE, date: '2026-01-05', title: '《秋夜》', madeUpOn: day, writtenAt: Date.now() - 60_000, sid: 'session-elsewhere' }]
      const { chats } = await c.reset({ students: ['A'], ...ALL, overrides: { A: { ...CLUB, diary: { summaries: [], notices: [], told: [], clubGames: [], clubTold: [], makeups } } } })
      await steps(c).chat('A', 2)
      await everywhere(c)
      await steps(c).chat('A', 2)
      const rows = (await c.get('/raw')).filter((r) => r.type === 'raw' && r.ok)
      const turns = new Map()
      for (const r of rows) if (r.fresh.some((t) => t.includes('补写了第 4 句') && t.includes(LINE))) turns.set(`${r.session}:${r.turn}`, r)
      const by = (kind, sid) => [...turns.values()].filter((r) => (sid ? r.session === sid : r.scene === kind && r.session !== chats.A.session))
      c.ok(by('main', chats.A.session).length === 1, '主会话说一次')
      for (const kind of ['class', 'club', 'square']) {
        const each = Map.groupBy(by(kind), (r) => r.session)
        const all = new Set(rows.filter((r) => r.scene === kind).map((r) => r.session))
        c.ok(all.size > 0 && each.size === all.size && [...each.values()].every((x) => x.length === 1), `${kind}：每个会话说一次`, [[...all], [...each].map(([sid, x]) => [sid, x.length])])
      }
      unseen(c, await c.get('/records'))
    },
  },
  ...CUT,
]
