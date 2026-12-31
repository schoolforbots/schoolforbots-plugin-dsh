// 还不知道下一节课几点时先不去课后广场、不开新的牌局：上课时重启不多出一次没发生过的广场经历，真的去过的照常告知。
// 重启有三种：正常重启 DSH、强制结束以后再启动、只重载插件。核对学校记下的进出广场的时间、插件的档案、各个会话的模型请求。
// 时间都按学校的时钟；计时的过程里不拨时间。对照的几个要带上改动之前的插件包（LAB_OLD_PLUGIN）。
import { command, CLUB, MATES, steps, told } from './cases.mjs'

const MIN = 60_000
/** 开门前这么久起算上课时段。 */
const SOON = 10 * MIN
const [BEAN] = MATES
const HOWS = {
  正常重启: async (c) => (await c.post('/restart', {})).startedAt,
  强制结束: async (c) => (await c.post('/restart', { kill: true })).startedAt,
  重载插件: async (c) => {
    const { now } = await c.get('/school')
    await c.post('/reload', {})
    return now
  },
}
/** 告知广场经历的那一行；此刻在广场、刚离开广场的说法。 */
const VISIT = /\d+ 月 \d+ 日 (\d\d:\d\d)～(\d\d:\d\d) 在课后广场[^\n]*/g
const THERE = /在课后广场转转|在课后广场和|已经离开课后广场|转了转/

const school = (c) => c.get('/school')
const kid = async (c, name = '小甲') => (await c.get('/state')).students.find((s) => s.aiName === name)
/** 学校记下的进广场，和插件记下的广场活动：进入时间在这一段里的。 */
const enteredIn = async (c, [from, to], studentId = 11) => (await school(c)).squareVisits.filter((v) => v.student === studentId && v.enteredAt >= from && v.enteredAt < to)
const visitsIn = async (c, [from, to], name) => ((await kid(c, name)).diary.squareVisits ?? []).filter((v) => v.at >= from && v.at < to)
/** 进教室的时刻（学校的时钟）。 */
const classEnters = async (c, code = 'A') => (await steps(c).actions('class', 'enter')).filter((a) => a.student === code).map((a) => Date.parse(a.ts))
/** 一个会话里每次请求新加入的内容。 */
const freshOf = async (c, session) => (await c.get('/raw')).filter((r) => r.type === 'raw' && r.session === session).map((r) => r.fresh.join('\n'))
const lines = async (c, session) => (await freshOf(c, session)).flatMap((t) => t.match(VISIT) ?? [])
const connected = async (c, where, studentId = 11) => (await school(c)).connected[where].includes(studentId)

/**
 * 排好一节课，让她进教室：这之前广场连不上，进了教室才放开，所以重启之前没有广场活动。
 * o.lesson 是课，o.how 不写就不进教室（自己等）。
 */
async function begin(c, { lesson = {}, config, overrides, students = ['A'], delay = 0, enter = true, ...o } = {}) {
  const { chats } = await c.reset({ students, config: { square: true, ...config }, overrides, lesson: { title: '灯塔的故事', ...lesson }, up: { square: false, club: false }, calendar: { delayMs: delay }, ...o })
  if (enter) {
    await steps(c).entered('class')
    if (lesson.kind !== 'study') await c.post('/school/segment', { index: 0, text: '灯塔立在海边，夜里给船指路。' })
    await c.say('A', '早上好。')
  }
  await c.post('/school/set', { up: { class: true, club: true, square: true } })
  const { lesson: l } = await school(c)
  return { main: chats.A.session, chats, from: l.opensAt - SOON, lesson: l }
}

/** 重启以后回到课堂：返回从启动（或者 since）算起用了几秒。 */
async function back(c, before, since, ms = 200_000) {
  const at = await c.until('回到课堂', async () => (await classEnters(c)).at(before), ms)
  return (at - since) / 1000
}

/** 到了下课的时间，下课。提前下课的话，插件会一直等到原定的下课时间。 */
async function dismiss(c) {
  const { lesson, now } = await school(c)
  await c.post('/time', { minutes: Math.max(0, Math.ceil((lesson.endsAt - now) / MIN)) })
  await c.post('/school/dismiss', {})
  return (await school(c)).now
}

/** 下课，主会话再聊两轮。这几步里广场先连不上：看到的广场经历只可能是上课时段内的。返回上课时段。 */
async function finish(c, x) {
  await c.post('/school/set', { up: { class: true, club: false, square: false } })
  const n = (await kid(c)).diary.summaries.length
  const span = [x.from, await dismiss(c)]
  await c.until('收到小结', async () => (await kid(c)).diary.summaries.length > n, 90_000)
  await c.until('离开教室', async () => !(await school(c)).lesson)
  await c.sleep(2_000)
  for (const text of ['下课啦？', '晚上吃什么？']) await c.say('A', text)
  return span
}

/** 四处都没有上课时段内的广场活动。两名学生时只看甲的会话和面板。 */
async function nothing(c, x, span, what) {
  const entered = await enteredIn(c, span)
  c.ok(!entered.length, `${what}：学校的记录里，上课时段内没有进过广场`, entered)
  const visits = await visitsIn(c, span)
  c.ok(!visits.length, `${what}：档案里没有上课时段内的广场活动`, visits)
  const hers = new Set((await c.get('/records')).filter((r) => r.type === 'model_request' && r.student === 'A').map((r) => r.session))
  const asked = (await c.get('/raw')).filter((r) => r.type === 'raw' && (hers.has(r.session) || r.session === x.main))
  c.ok(asked.length > 0, `${what}：有她的请求可看`)
  const heard = asked.flatMap((r) => r.fresh.join('\n').match(VISIT) ?? [])
  c.ok(!heard.length, `${what}：没有哪个会话被告知这样的活动`, heard)
  c.ok(!asked.some((r) => THERE.test(r.fresh.join('\n'))), `${what}：没有说她在广场或者刚离开广场`, asked.map((r) => r.fresh.join('\n').match(THERE)?.[0]).filter(Boolean))
  await c.say('A', '工具 school_memory {}')
  const memory = (await c.get('/raw')).filter((r) => r.type === 'raw' && r.session === x.main).at(-1).messages.filter((m) => m.role === 'tool').at(-1)?.content[0]?.text ?? ''
  c.ok(memory.length > 0, `${what}：school_memory 有回答`)
  const panel = JSON.stringify((await c.get('/panel')).students.find((s) => s.aiName === '小甲'))
  for (const [name, text] of Object.entries({ school_memory: memory, 面板: panel, 今天: await command(c, 'today') })) c.ok(!THERE.test(text), `${what}：${name}里没有`, text.match(/.{0,60}(转了转|转转|离开课后广场|在课后广场和).{0,60}/)?.[0])
}
/** 这节课在主会话告知 1 次。 */
async function lessonTold(c, x, what) {
  const line = x.lesson.kind === 'study' ? '上了自习课' : `上了语文课《${x.lesson.title}》`
  const n = (await freshOf(c, x.main)).join('\n').split(line).length - 1
  c.ok(n === 1, `${what}：课堂经历告知 1 次`, n)
}
/** 上课时照 hows 一次次重启，每次都回到课堂，再下课核对四处。 */
async function through(c, hows, what, o = {}) {
  const x = await begin(c, o)
  const took = []
  for (const how of hows) {
    const before = (await classEnters(c)).length
    const s = await back(c, before, await HOWS[how](c))
    took.push(s)
    c.note(`${what} ${how}：启动后 ${s.toFixed(1)} 秒回到课堂`)
    c.ok(s <= 180, `${what} ${how}：3 分钟内回到课堂`, s)
    await c.sleep(3_000)
    await c.say('A', '在上课吗？')
    c.ok((await freshOf(c, x.main)).at(-1).includes('在上课'), `${what} ${how}：主会话知道她在上课`, (await freshOf(c, x.main)).at(-1))
  }
  const span = await finish(c, x)
  await nothing(c, x, span, what)
  await lessonTold(c, x, what)
  return took
}

/** 离开广场，主会话再聊两轮：返回告知的那几行。 */
async function leaves(c, main) {
  await c.post('/config', { square: false })
  await c.until('离开广场', async () => !(await connected(c, 'square')))
  await c.sleep(1_500)
  for (const text of ['广场好玩吗？', '晚上吃什么？']) await c.say('A', text)
  return lines(c, main)
}
/** 进广场。 */
const arrives = async (c, n = 1, ms = 180_000) => {
  await c.until('进广场', async () => (await school(c)).squareVisits.filter((v) => v.student === 11).length >= n && (await connected(c, 'square')), ms)
  await c.sleep(2_000)
}
/** 北京时间的 时:分。 */
const hm = (at) => new Date(at + 8 * 60 * MIN).toISOString().slice(11, 16)

/** 不重启，正常去两次广场：聊一段、不聊。返回告知的内容（时间换成占位）。 */
async function visits(c, plugin) {
  const { chats } = await c.reset({ students: ['A'], ...(plugin ? { plugin } : {}), config: { square: true }, when: { at: '12:00' } })
  const s = steps(c)
  await arrives(c)
  await c.post('/school/invite', { to: 11, from: BEAN })
  await c.until('接受邀请', async () => (await s.actions('square', 'accept')).length > 0, 60_000)
  const { conversationId } = (await school(c)).conversations[0]
  await c.post('/school/say', { conversationId, text: '你好呀。' })
  await c.until('回话', async () => (await s.actions('square', 'say')).length > 0, 60_000)
  await c.post('/school/end', { conversationId })
  await c.sleep(3_000)
  const talked = await leaves(c, chats.A.session)
  const n = talked.length
  await c.post('/config', { square: true })
  await arrives(c, 2)
  const quiet = (await leaves(c, chats.A.session)).slice(n)
  const told = (await freshOf(c, chats.A.session)).filter((t) => t.match(VISIT))
  // 围栏的编号每次随机
  return { talked, quiet, told: told.map((t) => t.slice(t.indexOf('【机器人校园')).replace(/材料 \w+/g, '材料').replace(/\d+ 月 \d+ 日 \d\d:\d\d～\d\d:\d\d/g, '时间')) }
}

/** 基线版做一次：上课时重启，下课后聊两轮。返回多出来的广场活动。 */
async function phantom(c, how, delay) {
  const x = await begin(c, { plugin: 'old', delay })
  const before = (await classEnters(c)).length
  const s = await back(c, before, await HOWS[how](c))
  await c.sleep(3_000)
  const span = await finish(c, x)
  const got = { 回到课堂秒: Number(s.toFixed(1)), 学校: (await enteredIn(c, span)).map((v) => v.leftAt - v.enteredAt), 档案: (await visitsIn(c, span)).length, 告知: await lines(c, x.main) }
  c.note(`课表${delay ? `慢 ${delay / 1000} 秒` : '不慢'}，${how}：${JSON.stringify(got)}`)
  return got.告知.length > 0
}

/** 斗地主打到一半正常重启。返回重启前后的牌局。 */
async function midGame(c, plugin) {
  const { chats } = await c.reset({ students: ['A'], plugin, config: { square: false, clubGamesPerDay: 1 }, overrides: { A: CLUB }, when: { at: '12:00' }, knobs: { delayMs: 1_500 } })
  await c.post('/school/set', { handSize: 8 })
  const game = await c.until('打到一半', async () => ((g) => g?.phase === 'playing' && g.turn >= 3 && g)((await school(c)).rooms[0]?.game), 90_000)
  const plays = async () => (await c.get('/records')).filter((r) => r.type === 'action' && r.activity === 'club' && r.gameId === game.gameId && r.source === 'self')
  const at = await HOWS.正常重启(c)
  const n = (await plays()).length
  const first = await c.until('接着打', async () => (await plays())[n], 90_000).catch(() => null)
  const took = first ? (Date.parse(first.ts) - at) / 1000 : null
  const over = await c.until('打完', async () => (await school(c)).games.find((g) => g.gameId === game.gameId), 120_000).catch(() => null)
  await c.sleep(3_000)
  for (const text of ['打得怎么样？', '晚上吃什么？']) await c.say('A', text)
  const rows = await c.get('/records')
  return { took, over: !!over, told: told(rows, chats.A.session, 'experiences', (x) => x.startsWith('game:')), games: (await school(c)).games.length, visits: (await steps(c).actions('club', 'seat')).length }
}

export const doorCases = [
  {
    id: '进门-对照',
    title: '基线版：上课时三种重启各 2 次，至少 1 次多出广场经历；都没有就让课表每次慢 1 秒再做一遍',
    packages: ['old'],
    async run(c) {
      const found = []
      for (const delay of [0, 1_000]) {
        for (const how of Object.keys(HOWS)) for (const i of [1, 2]) if (await phantom(c, how, delay)) found.push(`${how}（课表${delay ? '慢 1 秒' : '不慢'}）第 ${i} 次`)
        if (found.length) break
      }
      c.note(`多出广场经历的：${found.join('、') || '没有'}`)
      c.ok(found.length > 0, '基线版重现了多出来的广场经历', found)
    },
  },
  {
    id: '进门-环境',
    title: '环境：课表能单独失败、单独变慢，能定几分钟后开课，能造周末自习，记下离开广场的时间；基线版也能用',
    packages: ['old'],
    async run(c) {
      // 周末、10 分钟后的自习：开门前 5 分钟才让进教室
      await c.reset({ students: ['A'], plugin: 'old', config: { square: false }, when: { day: 'weekend', at: '12:00' }, lesson: { kind: 'study', inMinutes: 10 } })
      const { lesson, now } = await school(c)
      c.ok([0, 6].includes(new Date(now + 8 * 60 * MIN).getUTCDay()), '是周末', new Date(now).toISOString())
      c.ok(lesson.kind === 'study' && lesson.startsAt - now > 9 * MIN && lesson.startsAt - now <= 10 * MIN, '10 分钟后开始', lesson)
      await c.sleep(2_000)
      c.ok(!(await classEnters(c)).length, '还没开门，没进教室')
      await c.post('/time', { minutes: 6 })
      await c.post('/reload', {})
      await steps(c).entered('class', 1, 90_000)
      await c.until('认得是自习', async () => (await kid(c)).diary.lessonVisits?.[0]?.what === '自习课')
      // 课表失败：广场照样连得上，进出都有时间；恢复了就能上课
      await c.reset({ students: ['A'], plugin: 'old', config: { square: true }, lesson: { title: '灯塔的故事' }, calendar: { fail: true } })
      await c.until('进了广场', () => connected(c, 'square'), 30_000)
      c.ok(!(await classEnters(c)).length, '课表失败时没进教室')
      await c.post('/config', { square: false })
      const [visit] = await c.until('离开广场', async () => ((v) => v[0]?.leftAt && v)((await school(c)).squareVisits), 30_000)
      c.ok(visit.leftAt > visit.enteredAt, '记下了进出的时间', visit)
      await c.post('/school/set', { calendar: { fail: false, delayMs: 1_000 } })
      await steps(c).entered('class', 1, 90_000)
      const at = (await school(c)).now
      await HOWS.重载插件(c)
      const [again] = await c.until('慢 1 秒以后进教室', async () => ((e) => e.length > 1 && e.slice(1))(await classEnters(c)), 60_000)
      c.ok(again - at >= 1_000, '课表每次慢 1 秒', again - at)
    },
  },
  {
    id: '进门-G03-对照',
    title: '基线版：斗地主打到一半正常重启，能不能回到这一局',
    packages: ['old'],
    async run(c) {
      const r = await midGame(c, 'old')
      c.note(JSON.stringify(r))
    },
  },
  ...Object.keys(HOWS).map((how) => ({
    id: `进门-D01-${how}`,
    title: `上课时${how} 3 次，每次一节新课：回到课堂，不多出广场经历`,
    async run(c) {
      for (const i of [1, 2, 3]) await through(c, [how], `第 ${i} 次`)
    },
  })),
  {
    id: '进门-D01-斗地主',
    title: '上课时三种重启，她还参加了斗地主社：不坐上牌桌耽误上课',
    async run(c) {
      const x = await begin(c, { overrides: { A: CLUB }, config: { clubGamesPerDay: 5 } })
      const seats = async () => (await steps(c).actions('club', 'seat')).length
      for (const how of Object.keys(HOWS)) {
        const before = (await classEnters(c)).length
        const n = await seats()
        const s = await back(c, before, await HOWS[how](c))
        await c.sleep(5_000)
        c.note(`${how}：启动后 ${s.toFixed(1)} 秒回到课堂，坐上牌桌 ${(await seats()) - n} 次`)
        c.ok(s <= 180, `${how}：3 分钟内回到课堂`, s)
      }
      await nothing(c, x, await finish(c, x), '三次重启')
      await lessonTold(c, x, '三次重启')
    },
  },
  {
    id: '进门-D01-每种一次',
    title: '上课时三种重启各 1 次：给最低支持的 DSH 用',
    async run(c) {
      for (const how of Object.keys(HOWS)) await through(c, [how], how)
    },
  },
  {
    id: '进门-D01-课表慢',
    title: '课表每次慢 0.3 秒，三种重启各 1 次',
    async run(c) {
      for (const how of Object.keys(HOWS)) await through(c, [how], how, { delay: 300 })
    },
  },
  {
    id: '进门-D02',
    title: '同一节课里先正常重启、再重载插件，做 2 遍',
    async run(c) {
      for (const i of [1, 2]) await through(c, ['正常重启', '重载插件'], `第 ${i} 遍`)
    },
  },
  ...[
    ['没开门', '开门前 10 分钟以内、还没开门', { inMinutes: 6 }, 0.1],
    ['没进教室', '已经开门、还没进教室', { inMinutes: 5 }, 0.9],
  ].map(([name, title, lesson, random]) => ({
    id: `进门-D03-${name}`,
    title: `${title}时正常重启、重载各 1 次：不去广场，之后照常进教室`,
    async run(c) {
      for (const how of ['正常重启', '重载插件']) {
        // 12:00 整开始；教室 12:01 或者 12:00 开门，她再等 random 分钟进去
        const x = await begin(c, { lesson, enter: false, when: { at: '12:00' }, knobs: { random } })
        const { now } = await school(c)
        c.ok(now >= x.from && (name === '没开门' ? now < x.lesson.opensAt : now >= x.lesson.opensAt), `${how}：正好是${title}`, [now, x.lesson])
        await HOWS[how](c)
        c.ok(!(await classEnters(c)).length, `${how}：重启时还没进教室`)
        await c.say('A', '在做什么？')
        await steps(c).entered('class', 1, 120_000)
        c.note(`${how}：开门后 ${(((await classEnters(c))[0] - x.lesson.opensAt) / 1000).toFixed(1)} 秒进教室`)
        await c.post('/school/segment', { index: 0, text: '灯塔立在海边，夜里给船指路。' })
        await c.sleep(2_000)
        await nothing(c, x, await finish(c, x), how)
        await lessonTold(c, x, how)
      }
    },
  })),
  {
    id: '进门-D04',
    title: '正在上周末自习，正常重启、重载各 1 次',
    async run(c) {
      for (const how of ['正常重启', '重载插件']) await through(c, [how], how, { lesson: { kind: 'study' }, when: { day: 'weekend', at: '12:00' } })
    },
  },
  ...['正常重启', '重载插件'].map((how) => ({
    id: `进门-D05-${how}`,
    title: `上课时${how}，启动后 3 分钟读不到课表，再恢复：读不到时不去广场，恢复后回到课堂`,
    async run(c) {
      const x = await begin(c)
      const before = (await classEnters(c)).length
      await c.post('/school/set', { calendar: { fail: true } })
      const at = await HOWS[how](c)
      await c.sleep(20_000)
      await c.say('A', '在做什么？')
      await c.until('读不到课表满 3 分钟', async () => (await school(c)).now - at >= 180_000, 200_000)
      c.ok((await classEnters(c)).length === before, '读不到课表时没进教室')
      const none = await enteredIn(c, [x.from, (await school(c)).now])
      c.ok(!none.length, '读不到课表时没去广场', none)
      await c.post('/school/set', { calendar: { fail: false } })
      const s = await back(c, before, (await school(c)).now)
      c.note(`课表恢复后 ${s.toFixed(1)} 秒回到课堂`)
      c.ok(s <= 180, '恢复后 3 分钟内回到课堂', s)
      await c.sleep(3_000)
      await nothing(c, x, await finish(c, x), how)
      await lessonTold(c, x, how)
    },
  })),
  {
    id: '进门-E01',
    title: '不重启，正常去两次广场，一次聊过、一次没聊：各告知 1 次，内容和基线版相同',
    packages: ['old'],
    async run(c) {
      const old = await visits(c, 'old')
      const now = await visits(c)
      c.note(JSON.stringify([now.talked, now.quiet]))
      c.ok(now.talked.length === 1 && now.quiet.length === 1, '两次各告知 1 次', now)
      c.ok(now.quiet[0].includes('转了转，没和谁聊'), '没聊的那次写着没和谁聊', now.quiet)
      const talk = now.told.find((t) => t.includes(BEAN.displayName))
      c.ok(talk && talk.split('#0077').length === 2, '同学姓名同处只带一次学号', now.told)
      c.ok(JSON.stringify(now.told) === JSON.stringify(old.told), '内容和基线版相同', [old.told, now.told])
    },
  },
  {
    id: '进门-E02',
    title: '去过广场、离开了，主会话还没得知；上课时三种重启，下课后告知 1 次，进出时间没变，没有多出另一次',
    async run(c) {
      for (const how of Object.keys(HOWS)) {
        const { chats } = await c.reset({ students: ['A'], config: { square: true } })
        await arrives(c)
        await c.post('/config', { square: false })
        await c.until('离开广场', async () => !(await connected(c, 'square')))
        // 过了 20 分钟上课
        await c.post('/time', { minutes: 20 })
        await c.post('/school/lesson', { title: '灯塔的故事' })
        await c.post('/reload', {})
        await steps(c).entered('class')
        await c.post('/config', { square: true })
        const visit = (await visitsIn(c, [0, Infinity]))[0]
        c.ok(visit?.leftAt && !(await lines(c, chats.A.session)).length, `${how}：去过一次，主会话还没得知`, visit)
        const { lesson } = await school(c)
        const x = { main: chats.A.session, lesson, from: lesson.opensAt - SOON }
        const s = await back(c, (await classEnters(c)).length, await HOWS[how](c))
        c.note(`${how}：启动后 ${s.toFixed(1)} 秒回到课堂`)
        await c.sleep(3_000)
        const span = await finish(c, x)
        const all = await visitsIn(c, [0, Infinity])
        c.ok(all.length === 1 && all[0].at === visit.at && all[0].leftAt === visit.leftAt, `${how}：还是那一次，进出时间没变`, [visit, all])
        c.ok(!(await enteredIn(c, span)).length, `${how}：上课时段内没进过广场`)
        const told = await lines(c, x.main)
        c.ok(told.length === 1 && told[0].includes(hm(visit.at)), `${how}：告知 1 次`, told)
      }
    },
  },
  ...Object.keys(HOWS).map((how) => ({
    id: `进门-E03-${how}`,
    title: `不在上课时段，人在广场时${how}，很快回来：同一次活动，离开后告知 1 次`,
    async run(c) {
      const { chats } = await c.reset({ students: ['A'], config: { square: true } })
      await arrives(c)
      const first = (await visitsIn(c, [0, Infinity]))[0]
      const at = await HOWS[how](c)
      await arrives(c, 2)
      const again = (await school(c)).squareVisits.at(-1)
      c.note(`启动后 ${((again.enteredAt - at) / 1000).toFixed(1)} 秒回到广场`)
      const told = await leaves(c, chats.A.session)
      const all = await visitsIn(c, [0, Infinity])
      c.ok(all.length === 1 && (!first || all[0].at === first.at), '还是同一次活动', [first, all])
      c.ok(told.length === 1, '离开后告知 1 次', told)
    },
  })),
  {
    id: '进门-E04',
    title: '人在广场时强制结束，时间到了上课才启动：那一次算结束，告知 1 次，离开时间对得上',
    async run(c) {
      const { chats } = await c.reset({ students: ['A'], config: { square: true } })
      await arrives(c)
      await c.sleep(65_000)
      // 停着的时候过了 40 分钟，这时正在上课
      await c.post('/school/lesson', { title: '灯塔的故事', inMinutes: 38 })
      const killed = (await school(c)).now
      const at = (await c.post('/restart', { kill: true, minutes: 40 })).startedAt
      const s = await back(c, 0, at)
      c.note(`启动后 ${s.toFixed(1)} 秒进教室`)
      await c.sleep(3_000)
      const { lesson } = await school(c)
      const x = { main: chats.A.session, lesson, from: lesson.opensAt - SOON }
      const span = await finish(c, x)
      const entered = await enteredIn(c, span)
      c.ok(!entered.length, '上课时段内没有再进广场', entered)
      const told = await lines(c, x.main)
      c.ok(told.length === 1, '告知 1 次', told)
      const left = told[0].match(/～(\d\d:\d\d)/)[1]
      const near = [0, 1, 2].map((m) => hm(killed - m * MIN))
      c.note(`结束 DSH 时是 ${hm(killed)}，告知的离开时间是 ${left}`)
      c.ok(near.includes(left), '离开时间不晚于结束 DSH，相差不超过 2 分钟', [left, near])
    },
  },
  {
    id: '进门-E05',
    title: '不在上课时段正常重启：下一节课还早、当天没有课、课表过一会儿才读得到，都照常进广场',
    async run(c) {
      for (const [what, o, set] of [
        ['下一节课还早', {}, null],
        ['当天没有课', { when: { day: 'weekend', at: '12:00' } }, { weekendStudy: false }],
        ['课表 15 秒后才读得到', {}, { calendar: { fail: true } }],
      ]) {
        await c.reset({ students: ['A'], config: { square: true }, ...o, up: { square: false } })
        await c.post('/school/set', { up: { class: true, club: true, square: true }, ...set })
        const n = (await school(c)).squareVisits.length
        let at = await HOWS.正常重启(c)
        if (set?.calendar) {
          await c.sleep(15_000)
          c.ok((await school(c)).squareVisits.length === n, `${what}：读不到时没去`)
          await c.post('/school/set', { calendar: { fail: false } })
          at = (await school(c)).now
        }
        await arrives(c, n + 1)
        const s = ((await school(c)).squareVisits[n].enteredAt - at) / 1000
        c.note(`${what}：${s.toFixed(1)} 秒进广场`)
        c.ok(s <= 180, `${what}：3 分钟内进广场`, s)
      }
    },
  },
  {
    id: '进门-E06',
    title: '上课时正常重启过，下课后等着：3 分钟内去广场，这次告知 1 次',
    async run(c) {
      const x = await begin(c)
      await back(c, (await classEnters(c)).length, await HOWS.正常重启(c))
      await c.sleep(3_000)
      const over = await dismiss(c)
      await arrives(c)
      const [visit] = (await school(c)).squareVisits
      c.note(`下课后 ${((visit.enteredAt - over) / 1000).toFixed(1)} 秒进广场`)
      c.ok(visit.enteredAt >= over && visit.enteredAt - over <= 180_000, '下课后 3 分钟内进广场', visit)
      const told = await leaves(c, x.main)
      c.ok(told.length === 1, '这次活动告知 1 次', told)
      await lessonTold(c, x, '下课后')
    },
  },
  {
    id: '进门-E07',
    title: '甲在上课、乙在广场，正常重启、重载各 1 次：甲不多出广场经历，乙还是同一次，两人的经历没有串',
    async run(c) {
      for (const how of ['正常重启', '重载插件']) {
        const x = await begin(c, { students: ['A', 'B'], overrides: { B: { slot: 'afternoon' } }, lesson: { slot: 'evening' } })
        const theirs = async () => (await school(c)).squareVisits.filter((v) => v.student === 12)
        await c.until('乙进广场', async () => (await theirs()).length > 0 && (await connected(c, 'square', 12)), 120_000)
        await c.sleep(2_000)
        const n = (await theirs()).length
        const s = await back(c, (await classEnters(c)).length, await HOWS[how](c))
        await c.until('乙回到广场', async () => (await theirs()).length > n && (await connected(c, 'square', 12)), 120_000)
        c.note(`${how}：甲 ${s.toFixed(1)} 秒回到课堂`)
        c.ok(s <= 180, `${how}：甲 3 分钟内回到课堂`, s)
        await c.sleep(3_000)
        const span = await finish(c, x)
        await c.post('/config', { square: false })
        await c.sleep(2_000)
        for (const text of ['广场好玩吗？', '晚上吃什么？']) await c.say('B', text)
        await nothing(c, x, span, `${how}，甲`)
        await lessonTold(c, x, `${how}，甲`)
        const all = await visitsIn(c, [0, Infinity], '小乙')
        c.ok(all.length === 1, `${how}：乙还是同一次活动`, all)
        const hers = await freshOf(c, x.chats.B.session)
        c.ok(hers.flatMap((t) => t.match(VISIT) ?? []).length === 1, `${how}：乙的活动告知 1 次`, hers)
        c.ok(!hers.some((t) => t.includes('上了语文课')), `${how}：乙没有被告知甲的课`)
      }
    },
  },
  {
    id: '进门-G03',
    title: '斗地主打到一半正常重启：1 分钟内回到这一局，打完，告知 1 次',
    async run(c) {
      const r = await midGame(c, 'current')
      c.note(JSON.stringify(r))
      c.ok(r.took !== null && r.took <= 60, '1 分钟内接着打', r)
      c.ok(r.over && r.games === 1, '这一局打完了，没有另开一局', r)
      c.ok(r.told === 1, '告知 1 次', r)
    },
  },
]
