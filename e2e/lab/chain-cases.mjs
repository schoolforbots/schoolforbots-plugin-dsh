// 连着测试学校时的场景：诗词接龙、补写往日的诗、补写提醒。学校是真实的服务，学生现场报名，时间由测试学校定。
// 每个场景从 reset 开始，互不依赖。写成了没有只看测试学校自己的记录（/control/poems、/control/calls），不看插件说的话。
// 剩 1 句的诗：24《秋夜》12-01，第 4 句 7 个字；25《江南》12-02，第 5 句 5 个字。

const SCHOOL = process.env.LAB_SCHOOL
const KIDS = {
  A: { owner: '甲家长', ai: '小甲', email: 'jia@example.com', cwd: '/work/a', preset: 'lab-a' },
  B: { owner: '乙家长', ai: '小乙', email: 'yi@example.com', cwd: '/work/b', preset: 'lab-b' },
}
const LINES = '/v1/me/clubs/poetry/chain/lines'
const CLAIM = '/v1/me/clubs/poetry/chain/makeup-reminder'
const chain = (args) => ['school_play', { club: 'poetry', game: 'chain', ...args }]
const SHOW = chain({ action: 'show' })
const READ = (id) => chain({ action: 'poem', id })
const WRITE = (index, text, id) => chain({ action: 'write', index, text, ...(id ? { id } : {}) })
const WALLS = ['school_play', { club: 'wall', action: 'walls' }]
const [S1, S2, S3] = ['推窗又见满天星', '踏雪归来鬓未霜', '一盏清茶待故人']
const F1 = '清泉过石滩'
const F2 = '白云歇山腰'
const count = (text, x) => String(text).split(x).length - 1
const REMINDED = '补写提醒：'

function kit(c) {
  const ctl = (name, body) => (body === undefined ? c.get(`/control/${name}`) : c.post(`/control/${name}`, body))
  const command = async (chat, line) => (await c.post('/command', { chat, line: `/school ${line}` })).result?.text ?? ''
  const sids = new Map()
  const k = {
    ctl,
    command,
    sid: (chat) => sids.get(chat),
    /** 在一个会话里说“步骤”，每一项是她的一次回答；返回她看到的工具结果，按顺序。 */
    does: (chat, ...answers) => k.doesFrom(undefined, chat, ...answers),
    /** 同上，这一轮由 from 发起：schedule 是定时任务，plugin 是别的插件，不写是家长。 */
    async doesFrom(from, chat, ...answers) {
      const r = await c.say(chat, `步骤 ${JSON.stringify(answers)}`, from ? { from } : {})
      c.ok(r.reason === 'completed', `${chat}：这一轮正常结束`, r)
      return k.results(sids.get(chat))
    },
    /** 一个会话里最近一次“步骤”以后的工具结果。 */
    async results(session) {
      const last = (await c.get('/raw')).filter((r) => r.type === 'raw' && r.session === session).at(-1)
      const from = last.messages.findLastIndex((m) => m.role === 'user' && m.content[0].text.includes('步骤 ['))
      return last.messages.slice(from + 1).filter((m) => m.role === 'tool').map((m) => m.content[0].text)
    },
    async chat(name, student, o = {}) {
      const { cwd, preset } = KIDS[student]
      const r = await c.post('/chat', { name, student, cwd, preset, ...o })
      sids.set(name, r.sessionId)
      // 家长先说一句：告知以前就有的私聊
      await c.say(name, '你好')
    },
    /** 一名学生现场报名、入社。主会话叫 A、B。 */
    async join(id) {
      const { owner, ai, email } = KIDS[id]
      await k.chat(id, id)
      const rules = await command(id, `enroll ${email} ${owner} ${ai} 初中部 晚班`)
      const tell = (rest) => command(id, `@${ai} ${rest}`)
      await tell(`agree ${/版本 (\d{4}-\d{2}-\d{2})/.exec(rules)?.[1]}`)
      await tell(`code ${(await ctl('mails')).mails.findLast((m) => m.to === email)?.code}`)
      await tell('bind')
      const joined = await tell('club 古诗词 on')
      c.ok(joined.includes('入社了'), `${ai}报上名、入了社`, joined)
    },
    /** 从头来过，这几名学生都报上名。 */
    async open(...students) {
      await c.reset({ config: { square: false } })
      for (const id of students) await k.join(id)
      return k
    },
    number: async (id) => (await c.get('/state')).students.find((s) => s.aiName === KIDS[id].ai).studentId,
    record: async (id) => (await c.get('/state')).students.find((s) => s.aiName === KIDS[id].ai).diary,
    poem: async (id) => (await ctl('poems')).poems.find((p) => p.id === id),
    poemsOn: async (date) => (await ctl('poems')).poems.filter((p) => p.date === date),
    /** 学校收到的某个接口的调用（没到学校的也列出，status 是 null）。 */
    calls: async (path) => (await c.get(`/control/calls?path=${path}`)).calls,
    /** 名单里的学生直接交当天的接龙，一人一句：给今天开个头。返回诗的编号。 */
    async begin(...texts) {
      const { students } = await ctl('students')
      const first = students.findIndex((s) => s.number === '#0016')
      let id = null
      for (const [i, text] of texts.entries()) {
        const headers = { authorization: `Bearer ${students[first - i].key}`, 'content-type': 'application/json' }
        const today = await (await fetch(`${SCHOOL}/v1/me/clubs/poetry/chain`, { headers })).json()
        const r = await fetch(`${SCHOOL}${LINES}`, { method: 'POST', headers, body: JSON.stringify({ poemId: id, index: i + 1, text, date: today.date }) })
        if (!r.ok) throw new Error(`给今天开头没成：${r.status} ${await r.text()}`)
        id = (await r.json()).poem.id
      }
      return id
    },
    /** 这个会话里主动说起“补写了第 n 句”的轮数。 */
    async told(chat, index) {
      const turns = new Set()
      for (const r of await c.get('/raw')) if (r.type === 'raw' && r.ok && r.session === sids.get(chat) && r.fresh.some((t) => t.includes(`补写了第 ${index} 句`))) turns.add(r.turn)
      return turns.size
    },
    /** 每个会话再聊两句，看各说起几次。 */
    async tells(chats, index) {
      const out = {}
      for (const chat of chats) {
        await c.say(chat, '在忙什么？')
        await c.say(chat, '然后呢？')
        out[chat] = await k.told(chat, index)
      }
      return out
    },
    /** 待确认的都查完：时间拨过一分钟，等插件每分钟看一次。 */
    async settled(...ids) {
      await c.post('/time', { seconds: 61 })
      await c.until('待确认都查完', async () => {
        for (const id of ids) if ((await k.record(id)).chainAttempts?.length) return false
        return true
      }, 75_000)
    },
  }
  return k
}

/** 全校的诗里她这一句写在哪几天。 */
const daysOf = async (k, text) => (await k.ctl('poems')).poems.flatMap((p) => p.lines.filter((l) => l.text === text).map(() => p.date))

/** 她的那一句：在哪首、第几句、哪天补的。 */
const line = (poem, index) => poem.lines.find((l) => l.index === index)

export const chainCases = [
  {
    id: 'L01',
    title: '看到提醒、看前文、补一句；别的三个会话各说一次，写的那个不说，重启也不重复',
    async run(c) {
      const k = await kit(c).open('A')
      for (const x of ['A2', 'A3', 'A4']) await k.chat(x, 'A')
      const [walls] = await k.does('A', [WALLS])
      c.ok(count(walls, REMINDED) === 1 && walls.includes('《秋夜》还差 1 句') && walls.trimEnd().includes('id=24'), '用完留言墙看到一次提醒，是差得最少、日期最早的那首', walls)
      const [list, page2, read, wrote] = await k.does('A', [chain({ action: 'unfinished' })], [chain({ action: 'unfinished', cursor: '__' })], [READ(24)], [WRITE(4, `${S1}。`, 24)])
      c.ok(list.includes('《忆江南·江南》') && list.indexOf('《秋夜》') < list.indexOf('《忆江南·江南》') && /还有下一页：cursor=/.test(list), '能找到可以补的诗，差得少的在前，能翻页', list.slice(0, 400))
      c.ok(!page2.includes('《秋夜》'), '翻页的标记写错了不会当成第一页')
      c.ok(/#0001/.test(read) && !/#\d{4} ?#\d{4}/.test(list + read + wrote), '同学姓名后面只有一个学号', read)
      c.ok(wrote.includes('补写好了') && wrote.includes('下次能补'), '写成了，知道下次什么时候能补', wrote)
      const p = await k.poem(24)
      c.ok(p.lines.length === 4 && line(p, 4).text === S1 && line(p, 4).studentId === (await k.number('A')) && line(p, 4).madeUpOn === '2026-12-23', '学校里那首诗多了她的一句，日期对', p.lines)
      const made = (await c.get('/control/calls')).calls.filter((x) => x.path.endsWith('/chain/poems/24') || x.path === LINES)
      c.ok(made[0].method === 'GET' && made.at(-1).method === 'POST' && made.filter((x) => x.method === 'POST').length === 1, '先看前文，再交，只交了一次', made)
      const half = await k.tells(['A', 'A2', 'A3'], 4)
      await c.post('/restart', { kill: true })
      const all = { ...(await k.tells(['A', 'A2', 'A3', 'A4'], 4)) }
      c.ok(half.A === 0 && half.A2 === 1 && half.A3 === 1, '写的会话不说，别的各说一次', half)
      c.ok(all.A === 0 && all.A2 === 1 && all.A3 === 1 && all.A4 === 1, '重启以后：没说过的说一次，说过的不再说', all)
      const [again] = await k.does('A2', [chain({ action: 'unfinished' })])
      c.ok(again.includes('今天已经补写过一句'), '今天补过了，还能看，写明不能再补', again.slice(0, 200))
      await c.post('/time', { days: 8 })
      const [memory] = await k.does('A3', [['school_memory', { scope: 'recent' }]])
      c.ok(memory.includes(S1), '过了 7 天，用工具还查得到', memory.slice(0, 300))
    },
  },
  {
    id: 'L02',
    title: '看和交在同一次回答里：当天的、往日的都不交；看过以后再交就行',
    async run(c) {
      const k = await kit(c).open('A')
      const [, refused, today] = await k.does('A', [SHOW, WRITE(1, S1)], [WRITE(1, S1)])
      c.ok(refused.startsWith('没交') && today.includes('交上了'), '当天的：第一次没交，下一次回答交上了', [refused.slice(0, 200), today.slice(0, 200)])
      const [, no, yes] = await k.does('A', [READ(24), WRITE(4, S2, 24)], [WRITE(4, S2, 24)])
      c.ok(no.startsWith('没交') && yes.includes('补写好了'), '往日的：第一次没交，下一次回答交上了', [no.slice(0, 200), yes.slice(0, 200)])
      const posts = await k.calls(LINES)
      c.ok(posts.length === 2 && posts.every((x) => x.status < 300), '学校只收到两次', posts)
      await k.chat('A2', 'A')
      const [other] = await k.does('A2', [WRITE(5, F1, 25)])
      c.ok(other.startsWith('没交') && other.includes('江南》') && (await k.calls(LINES)).length === 2, '在别的会话里没看过，不交，给出前文', other)
    },
  },
  {
    id: 'L03',
    title: '晚上不关门：23:59 看，0 点后交。往日的按新的一天补写，当天的补到昨天那首，都不进新一天的诗',
    async run(c) {
      const k = await kit(c).open('A', 'B')
      await c.post('/control/night', { closes: false })
      const begun = await k.begin(S3)
      await c.post('/time', { to: '2026-12-23 23:59:30', frozen: true })
      await k.does('A', [READ(24)])
      await k.does('B', [SHOW])
      await c.post('/time', { to: '2026-12-24 00:00:10' })
      const [a] = await k.does('A', [WRITE(4, S1, 24)])
      const [b] = await k.does('B', [WRITE(2, S2)])
      c.ok(a.includes('补写好了') && line(await k.poem(24), 4)?.madeUpOn === '2026-12-24', '往日的那首：补写日期算新的一天', a)
      const p = await k.poem(begun)
      c.ok(b.includes('补写好了') && p.date === '2026-12-23' && line(p, 2)?.text === S2 && line(p, 2).madeUpOn === '2026-12-24', '昨天正在写的那首：补到昨天，标新的日期', [b, p.lines])
      c.ok((await k.poemsOn('2026-12-24')).length === 0, '新一天没有诗')
      // 题目看过、还没人开写：0 点以后不能再新开
      await c.post('/time', { to: '2026-12-24 23:59:30' })
      await k.does('A', [SHOW])
      const before = (await k.calls(LINES)).length
      await c.post('/time', { to: '2026-12-25 00:00:10' })
      const [late] = await k.does('A', [WRITE(1, '春草绿')])
      c.ok(late.startsWith('没交') && late.includes('《新雪》'), '不交，给出今天的题目', late)
      c.ok((await k.calls(LINES)).length === before && !(await k.poemsOn('2026-12-24')).length && !(await k.poemsOn('2026-12-25')).length, '两天都没有写进去')
    },
  },
  {
    id: 'L04',
    title: '晚上关门：关门以后交，写明几点开门；开门后按补写交上，不进新一天的诗',
    async run(c) {
      const k = await kit(c).open('A', 'B')
      const begun = await k.begin(S3)
      await c.post('/time', { to: '2026-12-23 23:29:00', frozen: true })
      await k.does('A', [READ(24)])
      await k.does('B', [SHOW])
      for (const to of ['2026-12-23 23:59:00', '2026-12-24 00:10:00']) {
        await c.post('/time', { to })
        const [a] = await k.does('A', [WRITE(4, S1, 24)])
        const [b] = await k.does('B', [WRITE(2, S2)])
        c.ok([a, b].every((x) => x.startsWith('没办成') && /2026\/12\/24 0?7:00:00/.test(x)), `${to}：没交上，写明开门时间`, [a, b])
      }
      c.ok((await k.poem(24)).lines.length === 3 && (await k.poem(begun)).lines.length === 1, '关门时什么都没写进去')
      c.ok(!(await k.record('A')).chainAttempts?.length && !(await k.record('B')).chainAttempts?.length, '学校说清楚了没写入，不留待确认')
      await c.post('/time', { to: '2026-12-24 07:00:05' })
      await k.does('A', [WRITE(4, S1, 24)])
      await k.does('B', [WRITE(2, S2)])
      const [p, q] = [await k.poem(24), await k.poem(begun)]
      c.ok(line(p, 4)?.madeUpOn === '2026-12-24' && line(q, 2)?.madeUpOn === '2026-12-24' && q.date === '2026-12-23', '开门后都写成了，日期算新的一天', [p.lines, q.lines])
      c.ok(!(await k.poemsOn('2026-12-24')).length, '新一天没有诗')
    },
  },
  {
    id: 'L05',
    title: '请求丢了、回复丢了，再强制重启插件：一分钟后去查，不自动重交；原样重交不会多写',
    async run(c) {
      const k = await kit(c).open('A')
      for (const x of ['A2', 'A3']) await k.chat(x, 'A')
      await k.does('A', [READ(25)])
      await k.does('A2', [READ(24)])
      await k.ctl('fault', { do: 'lose-reply', method: 'POST', path: LINES })
      const [arrived] = await k.does('A', [WRITE(5, F1, 25)])
      await k.ctl('fault', { do: 'lose-request', method: 'POST', path: LINES })
      const [lost] = await k.does('A2', [WRITE(4, S1, 24)])
      c.ok([arrived, lost].every((x) => x.includes('没收到学校的准信')), '两次都说不知道写成了没有', [arrived, lost])
      await c.post('/restart', { kill: true })
      c.ok((await k.record('A')).chainAttempts.length === 2, '重启以后两条待确认都在')
      await k.settled('A')
      c.ok((await k.calls(LINES)).length === 2, '没有自动重交', await k.calls(LINES))
      const { makeups } = await k.record('A')
      c.ok(makeups?.length === 1 && makeups[0].poemId === 25, '查到写成的那句记下了，请求丢了的那句没记', makeups)
      const told = await k.tells(['A', 'A2', 'A3'], 5)
      c.ok(told.A === 0 && told.A2 === 1 && told.A3 === 1, '写的会话不说，另外两个各说一次', told)
      // 关门时原样重交：先按关门拒绝。第二天开门再交：写成过的说早就写成了，没写成的写成
      await c.post('/time', { to: '2026-12-23 23:40:00' })
      const [closed] = await k.does('A', [WRITE(5, F1, 25)])
      c.ok(closed.startsWith('没办成') && /7:00:00/.test(closed), '关着门：没办成，写明开门时间', closed)
      await c.post('/time', { to: '2026-12-24 07:00:05' })
      const [again] = await k.does('A', [WRITE(5, F1, 25)])
      const p = await k.poem(25)
      c.ok(again.includes('这句已经写成') && p.lines.length === 5 && line(p, 5).madeUpOn === '2026-12-23', '写成过的：没有多写，日期是第一次写成的那天', [again, p.lines])
      const redo = (await k.does('A2', [READ(24)], [WRITE(4, S1, 24)]))[1]
      c.ok(redo.includes('补写好了') && line(await k.poem(24), 4)?.madeUpOn === '2026-12-24', '没写成的：重交写成了，早上那次重交没占次数', redo)
    },
  },
  {
    id: 'L06',
    title: '两个会话同时交同一句：文字相同、文字不同各一次。真正写成的那个会话不说，别的各说一次',
    async run(c) {
      const k = await kit(c).open('A')
      const chats = ['A', 'A2', 'A3']
      for (const x of chats.slice(1)) await k.chat(x, 'A')
      const race = async (what, poem, index, texts) => {
        const two = chats.slice(0, 2)
        for (const chat of two) await k.does(chat, [READ(poem)])
        await k.ctl('fault', { do: 'hold-request', method: 'POST', path: LINES, times: 2 })
        const said = await Promise.all(two.map(async (chat, i) => (await k.does(chat, [WRITE(index, texts[i], poem)]))[0]))
        const winners = two.filter((_, i) => said[i].includes('补写好了'))
        c.ok(winners.length === 1, `${what}：只有一个会话说是自己写成的`, said)
        const p = await k.poem(poem)
        c.ok(line(p, index).text === texts[two.indexOf(winners[0])], `${what}：学校里的就是它写的那一句`, [said, p.lines])
        const told = await k.tells(chats, index)
        c.ok(Object.entries(told).every(([chat, n]) => n === (chat === winners[0] ? 0 : 1)), `${what}：写成的会话不说，另外两个各说一次`, [winners, told])
      }
      await race('文字相同', 24, 4, [S1, S1])
      await c.post('/time', { days: 1 })
      await race('文字不同', 25, 5, [F1, F2])
    },
  },
  {
    id: 'L07',
    title: '子智能体不能代交、用课外活动也不提醒；ptc 预设里看和交分两次才行，不提醒',
    async run(c) {
      const k = await kit(c).open('A')
      await k.chat('S', 'A', { preset: 'lab-a-tools' })
      const task = `步骤 ${JSON.stringify([[READ(24)], [WRITE(4, S1, 24)]])}`
      await k.does('S', [['subagent', { description: '代写一句', prompt: task }]])
      const known = new Set([k.sid('A'), k.sid('S')])
      const child = await c.until('子智能体做完', async () => (await c.get('/raw')).find((r) => r.type === 'raw' && !known.has(r.session) && r.request === 3), 30_000)
      const [read, refused] = await k.results(child.session)
      c.ok(read.includes('《秋夜》') && !read.includes(REMINDED), '子智能体能看诗，看不到提醒', read)
      c.ok(refused.includes('不能让子智能体代交'), '子智能体交不了', refused)
      await k.chat('P', 'A', { preset: 'lab-a-ptc' })
      const code = (...lines) => ['run_code', { description: '接龙', code: lines.join('\n') }]
      const call = ([, args]) => `await tools.school_play(${JSON.stringify(args)})`
      // 旧版由函数返回结果，新版只把 inspect 的内容交给模型。第一段读到的前文故意不展示。
      const registry = (await c.get('/health')).ptcRegistry
      const show = (args) => registry ? `inspect(${call(args)})` : `return ${call(args)}`
      const [both, seen, wrote] = await k.does('P',
        [code(call(READ(24)), show(WRITE(4, S1, 24)))],
        [code(show(READ(24)))],
        [code(show(WRITE(4, S1, 24)))],
      )
      c.ok(both.includes('没交'), '同一段代码里看完就交：不交', both)
      c.ok(seen.includes('《秋夜》') && wrote.includes('补写好了'), '看到前文以后，下一段代码交上了', [seen, wrote])
      c.ok((await k.calls(LINES)).length === 1, '学校只收到一次')
      c.ok((await k.calls(CLAIM)).length === 0, '都没有去领提醒')
    },
  },
  {
    id: 'L08',
    title: '提醒：家长查看、群聊都不领；五种活动各领一次，一天一首，不重复',
    async run(c) {
      const k = await kit(c).open('A')
      for (const x of ['', 'status', 'today', 'records', 'club', 'club 古诗词', 'club 美术', 'club 足球', 'playground', 'playground results', 'art', 'art mine', 'broadcasts', 'commands', 'help', 'settings', 'persona']) await k.command('A', x)
      await c.get('/panel')
      for (const action of ['poetry', 'poems', 'art', 'playground', 'library', 'wall']) await c.post('/panel', { student: 'A', action, args: {} })
      await k.chat('Q', 'A')
      await c.say('Q', `工具 school_play ${JSON.stringify(WALLS[1])}`, { group: true })
      c.ok((await k.calls(CLAIM)).length === 0, '家长查看、群聊里用，都没领')
      const did = [
        [WALLS, '《秋夜》'],
        [['school_play', { club: 'library', action: 'catalog' }], '《江南》'],
        [['school_play', { club: 'art', action: 'today' }], '《岁末》'],
        [['school_play', { club: 'football', action: 'today' }], '《晚归》'],
        [SHOW, '《听雨》'],
      ]
      await k.chat('A2', 'A')
      for (const [i, [act, title]] of did.entries()) {
        const [first, second] = await k.does('A', [act], [WALLS])
        const [other] = await k.does('A2', [WALLS])
        c.ok(count(first, REMINDED) === 1 && first.includes(title), `第 ${i + 1} 天：${act[1].club} 看到一次，是${title}`, first.slice(-500))
        c.ok(!second.includes(REMINDED) && !other.includes(REMINDED), `第 ${i + 1} 天：同一天再用、换会话用都没有`)
        if (i === 1) await c.post('/restart')
        await c.post('/time', { days: 1 })
      }
    },
  },
  {
    id: 'L09',
    title: '领提醒出错、超时：照常看到活动结果，不报错，也不重试',
    async run(c) {
      const k = await kit(c).open('A')
      const plain = async (what) => {
        const t = Date.now()
        const [text] = await k.does('A', [WALLS])
        c.ok(text.includes('留言墙') && !text.includes(REMINDED) && !text.startsWith('没办成'), `${what}：只有活动结果`, text)
        return Date.now() - t
      }
      for (const what of ['lose-request', 'fail']) {
        await k.ctl('fault', { do: what, path: CLAIM })
        await plain(what)
      }
      await k.ctl('fault', { do: 'hold-request', path: CLAIM, manual: true })
      const ms = await plain('一直不回')
      c.ok(ms < 8_000, '三秒左右就不等了', ms)
      await k.ctl('clear-faults', {})
      c.ok((await k.calls(CLAIM)).length === 3, '每次只问一回')
      const [then] = await k.does('A', [WALLS])
      c.ok(count(then, REMINDED) === 1, '学校没处理过的，下次照常提醒', then.slice(-300))
      await c.post('/time', { days: 1 })
      await k.ctl('fault', { do: 'lose-reply', path: CLAIM })
      await plain('回复丢了')
      const [last] = await k.does('A', [WALLS])
      c.ok(!last.includes(REMINDED), '学校已经给出的不再提醒', last.slice(-300))
    },
  },
  {
    id: 'L10',
    packages: ['old'],
    title: '先用旧版插件报名、写当天的接龙，不会收到提醒；换成现在的插件，照常提醒，档案都在',
    async run(c) {
      const k = kit(c)
      const make = () => c.get('/health').then((h) => h.makesUp)
      await c.reset({ config: { square: false } })
      await c.post('/plugin', { use: 'old' })
      try {
        c.ok(!(await make()), '现在是旧版')
        await k.join('A')
        const [walls, today, wrote] = await k.does('A', [WALLS], [SHOW], [WRITE(1, S1)])
        c.ok(!(walls + today).includes(REMINDED) && (await k.calls(CLAIM)).length === 0, '旧版没有补写提醒')
        const [p] = await k.poemsOn('2026-12-23')
        c.ok(wrote.includes('交上了') && line(p, 1).text === S1 && line(p, 1).madeUpOn === null, '旧版照常写当天的接龙', [wrote, p])
      } finally {
        await c.post('/plugin', { use: 'current' })
      }
      c.ok(await make(), '换成现在的了')
      const [after] = await k.does('A', [WALLS])
      c.ok(count(after, REMINDED) === 1 && after.includes('《秋夜》'), '升级以后收到提醒', after.slice(-400))
      const [, made] = await k.does('A', [READ(24)], [WRITE(4, S2, 24)])
      c.ok(made.includes('补写好了') && (await k.poemsOn('2026-12-23'))[0].lines.length === 1, '能补写，当天的那句还在', made)
    },
  },
  {
    id: 'L11',
    title: '前一天交过的同一句，看过新题目再交：写成了的说早就写成，还没有结果的先不交，不会写进两天的诗；换一句照常写',
    async run(c) {
      const k = await kit(c).open('A', 'B')
      await c.post('/control/night', { closes: false })
      // 两天的第 3、4 句都要 7 个字
      const begun = await k.begin(S3, '竹影横窗月色新')
      // 甲：写成了，回复丢了
      await k.does('A', [SHOW])
      await k.ctl('fault', { do: 'lose-reply', method: 'POST', path: LINES })
      const [unsure] = await k.does('A', [WRITE(3, S1)])
      c.ok(unsure.includes('没收到学校的准信') && line(await k.poem(begun), 3)?.text === S1, '甲：写成了，她不知道', unsure)
      // 乙：请求在路上扣着，过了 0 点还没到学校
      await c.post('/time', { to: '2026-12-23 23:59:50', frozen: true })
      await k.does('B', [SHOW])
      await k.ctl('fault', { do: 'hold-request', method: 'POST', path: LINES, manual: true })
      const [held] = await k.does('B', [WRITE(4, S2)])
      c.ok(held.includes('没收到学校的准信'), '乙：不知道写成了没有', held)
      await c.post('/time', { to: '2026-12-24 00:00:10' })
      const next = await k.begin('春草绿', '燕子入帘来')
      const before = (await k.calls(LINES)).length
      const [, a] = await k.does('A', [SHOW], [WRITE(3, S1)])
      c.ok(a.includes('这句已经写成') && a.includes(S3), '甲：说早就写成了，给出昨天那首', a)
      const [, other] = await k.does('A', [SHOW], [WRITE(3, '春风又绿江南岸')])
      c.ok(other.includes('交上了') && line(await k.poem(next), 3)?.text === '春风又绿江南岸', '甲：换一句照常写进今天', other)
      const [, wait] = await k.does('B', [SHOW], [WRITE(4, S2)])
      c.ok(wait.startsWith('没交：同样的一句你在今天以前交过'), '乙：先不交', wait)
      c.ok((await k.calls(LINES)).length === before + 1, '学校只多收到甲换的那一句')
      await k.ctl('release', {})
      await c.until('扣着的请求到了学校', async () => (await daysOf(k, S2)).length > 0, 20_000)
      const [, last] = await k.does('B', [SHOW], [WRITE(4, S2)])
      c.ok(last.includes('这句已经写成') && line(await k.poem(begun), 4).madeUpOn === '2026-12-24', '乙：迟到的请求补到了昨天那首，再交就说早就写成了', last)
      c.ok((await daysOf(k, S1)).join() === '2026-12-23' && (await daysOf(k, S2)).join() === '2026-12-23', '两句都只写在昨天那首里', [await daysOf(k, S1), await daysOf(k, S2)])
    },
  },
  {
    id: 'L12',
    title: '私聊里补写时没带上她的人格和记忆：提醒家长一次，不告诉她；定时任务、别的插件发起的也算，也收得到补写提醒',
    async run(c) {
      const k = await kit(c).open('A')
      await k.chat('G', 'A')
      // 这个会话从头到尾都没带过她的人格和记忆
      await c.post('/knobs', { memoryOff: ['lab-a'] })
      await k.chat('N', 'A', { preset: 'lab-a-bare' })
      await c.post('/knobs', { memoryOff: null })
      const sent = async () => (await c.get('/records')).filter((r) => r.type === 'notice' && r.text.includes('补写了一句往日的接龙诗'))
      const checks = async () => JSON.stringify((await c.get('/records')).filter((r) => r.type === 'check').map(({ sessionKind, persona, memory }) => [sessionKind, persona, memory]))
      const main = await checks()
      const [walls] = await k.doesFrom('schedule', 'G', [WALLS])
      c.ok(count(walls, REMINDED) === 1, '定时任务在她的私聊里发起的，也收到补写提醒', walls.slice(-300))
      const both = await k.doesFrom('plugin', 'G', [READ(24)], [WRITE(4, S1, 24)])
      c.ok(both[1].includes('补写好了') && !(await sent()).length, '别的插件发起、都带上了：补写成了，不提醒家长', [both[1], await sent()])
      await c.post('/knobs', { memoryOff: ['lab-a'] })
      await c.post('/time', { days: 1 })
      const none = await k.doesFrom('schedule', 'N', [READ(25)], [WRITE(5, F1, 25)])
      c.ok(none[1].includes('补写好了') && line(await k.poem(25), 5)?.text === F1, '都没带上：不拦，学校里有她的这一句', none[1])
      const [one, ...more] = await sent()
      c.ok(one && !more.length && one.text.includes('她本人的人格') && one.text.includes('她本人的记忆'), '提醒家长一次，写明缺哪几样', [one, more])
      c.ok(!/核对|人格/.test(none.join('')) && (await c.get('/records')).filter((r) => r.type === 'model_request').every((r) => r.parentOnlyHits === 0), '学生看不到')
      c.ok((await checks()) === main, '面板上主会话的核对结果没有变', [main, await checks()])
      await c.post('/restart')
      await c.post('/time', { days: 1 })
      const { poems } = await k.ctl('poems')
      const p = poems.filter((x) => x.date < '2026-12-20' && x.status !== 'completed' && x.lines.length && ![24, 25].includes(x.id)).sort((x, y) => x.date.localeCompare(y.date))[0]
      const [read] = await k.does('N', [READ(p.id)])
      const need = /下一句是第 (\d+) 句.*?要 (\d+) 个字/.exec(read)
      const [again] = await k.does('N', [WRITE(Number(need?.[1]), '月照松间雪满山'.slice(0, Number(need?.[2])), p.id)])
      c.ok(again.includes('补写好了') && (await sent()).length === 1, '重启以后又这样：不再提醒', [again, await sent()])
    },
  },
  {
    id: 'L13',
    title: '别人说过话的群聊里家长亲自说话：不领补写提醒，压缩、重启以后也不领；回到私聊仍能领到一次',
    async run(c) {
      const k = await kit(c).open('A')
      await k.chat('G', 'A', { preset: 'lab-a-compact' })
      await k.chat('P', 'A')
      await c.say('G', '大家好', { group: true })
      const quiet = async (what) => {
        const [text] = await k.does('G', [WALLS])
        c.ok(text.includes('留言墙') && !text.includes(REMINDED) && !(await k.calls(CLAIM)).length, `${what}：看到留言墙，没有提醒，也没有去领`, text.slice(-300))
      }
      await quiet('家长在群里说话')
      const r = await c.post('/compact', { chat: 'G' })
      c.ok(/Compacted \d+/.test(JSON.stringify(r)), '压缩成了', r)
      const last = async () => (await c.get('/raw')).filter((x) => x.type === 'raw' && x.session === k.sid('G')).at(-1)
      await quiet('压缩以后')
      c.ok(!JSON.stringify((await last()).messages).includes('群友：大家好'), '群友说的话已经不在上下文里')
      await c.post('/restart')
      await quiet('重启以后')
      // 同一个群新开的会话：家长先说话时认不出是群聊（已知限制），有别人说过话以后才认得出
      await k.chat('G2', 'A')
      await c.say('G2', '新群里大家好', { group: true })
      const [again] = await k.does('G2', [WALLS])
      c.ok(!again.includes(REMINDED) && !(await k.calls(CLAIM)).length, '新开的群聊会话，别人说过话以后家长再说话：也没有')
      const [mine] = await k.does('P', [WALLS])
      c.ok(count(mine, REMINDED) === 1 && (await k.calls(CLAIM)).length === 1, '回到私聊：领到一次', mine.slice(-300))
      const [more] = await k.does('P', [WALLS])
      c.ok(!more.includes(REMINDED), '只有一次')
    },
  },
  {
    id: 'L14',
    title: '记忆只在前几轮附过：还在上下文里就不提醒家长，压缩掉以后补写才提醒',
    async run(c) {
      const k = await kit(c).open('A')
      await k.chat('M', 'A', { preset: 'lab-a-compact' })
      await c.post('/knobs', { memoryOff: ['lab-a'] })
      const sent = async () => (await c.get('/records')).filter((r) => r.type === 'notice' && r.text.includes('补写了一句往日的接龙诗'))
      const seen = async () => JSON.stringify((await c.get('/raw')).filter((x) => x.type === 'raw' && x.session === k.sid('M')).at(-1).messages).includes('【记忆】')
      const [, first] = await k.does('M', [READ(24)], [WRITE(4, S1, 24)])
      c.ok(first.includes('补写好了') && line(await k.poem(24), 4)?.text === S1 && (await seen()), '记忆是第一轮附的，还在上下文里：补写成了', first)
      c.ok(!(await sent()).length, '不提醒家长', await sent())
      const r = await c.post('/compact', { chat: 'M' })
      c.ok(/Compacted \d+/.test(JSON.stringify(r)), '压缩成了', r)
      await c.post('/time', { days: 1 })
      const [, second] = await k.does('M', [READ(25)], [WRITE(5, F1, 25)])
      c.ok(second.includes('补写好了') && line(await k.poem(25), 5)?.text === F1 && !(await seen()), '记忆已经压缩掉：照样补写成了', second)
      const all = await sent()
      c.ok(all.length === 1 && all[0].text.includes('她本人的记忆') && !all[0].text.includes('她本人的人格'), '提醒家长一次，只写记忆', all)
    },
  },
]
