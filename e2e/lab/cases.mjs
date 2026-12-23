// 隔离环境的场景。每个场景从 reset 开始，互不依赖；核对只看对照记录和学校收到的动作。

const MATES = [{ studentId: 77, displayName: '灯塔家的豆豆 #0077' }, { studentId: 78, displayName: '风车家的团子 #0078' }]
const CLUB = { club: { enabled: true, hold: null, resume: null } }

/** 某个经历（或状态、广播）在一个会话里新附上、而且那一轮成功的次数：同一轮多次请求只算 1 次。 */
const told = (rows, session, field, match) => {
  const turns = new Set()
  for (const r of rows) if (r.type === 'model_request' && r.session === session && r.ok && r[field].some((x) => x.form === 'new' && match(x.id))) turns.add(r.turn)
  return turns.size
}
const kinds = (rows, kind) => [...new Set(rows.filter((r) => r.type === 'model_request' && r.sessionKind === kind).map((r) => r.session))]

/** 常用的几步。 */
const steps = ({ post, get, until, say }) => {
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

export const cases = [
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
      const club = kinds(rows, 'club')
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
  {
    id: 'A01-模型',
    title: '上课用的模型报错：同一个会话里换默认模型答，课文不重送',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], config: { square: false, classModel: 'lab/fancy' }, knobs: { models: { fancy: 'error' } }, lesson: { title: '灯塔的故事' } })
      await s.entered('class')
      await s.lesson()
      const rows = (await c.get('/records')).filter((r) => r.type === 'model_request' && r.sessionKind === 'class')
      c.ok(kinds(rows, 'class').length === 1, '还是同一个会话', kinds(rows, 'class'))
      const seg = rows.filter((r) => r.lessonSegments.some((x) => x.form === 'new'))
      c.ok(new Set(seg.map((r) => r.turn)).size === 1, '课文只送 1 次', rows.map((r) => [r.turn, r.model, r.ok, r.lessonSegments]))
    },
  },
]
