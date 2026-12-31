// 学生的回答里混进工具调用的写法：不发给老师和同学，在她同一个会话里再问一次，还不行这次就不说。
// 核对学校收到的原文（GET /actions）、模型请求（GET /raw）、插件日志。M1～M10 是工具调用的写法，N1～N7 是正常的话。
import { command, MATES, CLUB, steps } from './cases.mjs'

const M1 = '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="school_timetable">\n\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>'
const withParameter = (value) => M1.replace('\n\n', `\n<｜｜DSML｜｜ parameter name="day">${value}</｜｜DSML｜｜ parameter>\n`)
export const M = {
  M1,
  M2: withParameter('today'),
  M3: M1.split('\n').slice(0, 2).join('\n'),
  M4: M1.replace(/｜/g, '|'),
  M5: `我帮你查一下。\n${M1}`,
  M6: `${'今天的课很有意思，'.repeat(33).slice(0, 295)}\n${M1}`,
  M7: '<tool_call>{"name":"school_timetable","arguments":{}}</tool_call>',
  M8: '<function_calls><invoke name="school_timetable"></invoke></function_calls>',
  M9: '<｜DSML｜function_calls>\n<｜DSML｜invoke name="school_timetable">\n</｜DSML｜invoke>\n</｜DSML｜function_calls>',
  M10: '<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>school_timetable\n{}<｜tool▁call▁end｜><｜tool▁calls▁end｜>',
}
export const N = [
  '我刚才用 school_timetable 查过了，明天是语文课。',
  '老师，HTML 里的 `<b>` 标签是什么意思？',
  '3 < 5，而且 7 > 2，对吧？',
  '我写了一行 `print("你好")`，能跑！',
  'invoke 是“调用”的意思，DSML 我没听过。',
  '`{"name":"小明"}` 这种写法叫 JSON。',
  '`<图书馆>` 里有好多课｜我都想看',
]
const N1 = N[0]
const MARK = /<\s*\/?\s*[|｜]|<\/?(tool_call|function_calls|invoke)/i
const LOST = '没有发出去'
const [BEAN, BALL] = MATES
const RICE = { studentId: 79, displayName: '磨坊家的米粒 #0079' }

/** 读记录的几个办法。 */
const read = (c) => {
  const actions = async (kind) => (await c.get('/actions')).filter((a) => !kind || a.kind === kind)
  const requests = async (step) => (await c.get('/raw')).filter((r) => r.type === 'raw' && r.scene !== 'main' && (!step || r.step === step))
  const logged = async () => (await c.get('/log')).filter((l) => l.includes('工具调用的写法'))
  return { actions, requests, logged }
}
const brief = (rs) => rs.map((r) => [r.step, r.again, r.session.slice(-4), r.turn, r.finish, r.reply.slice(0, 20)])
const count = (text, part) => text.split(part).length - 1
/** 学校收到的话里都没有标记。 */
const clean = async (c) => {
  const said = (await read(c).actions()).filter((a) => a.text !== undefined)
  c.ok(said.every((a) => !MARK.test(a.text)), '学校收到的话里没有标记', said.map((a) => a.text))
}

/**
 * 做一次说话的机会：go 引出这次机会；asks 是一共该请求几次；text 是学校该收到的话（null 是什么都没收到）；logs 是该记几条日志。
 * 返回这次机会里的请求。
 */
async function chance(c, name, { step, kind, go }, { asks, text, logs }) {
  const { actions, requests, logged } = read(c)
  const [before, sent, wrote] = [(await requests(step)).length, (await actions(kind)).length, (await logged()).length]
  await go()
  await c.until(`${name}：请求 ${asks} 次`, async () => (await requests(step)).length >= before + asks, 30_000)
  if (text !== null) await c.until(`${name}：学校收到`, async () => (await actions(kind)).length > sent, 15_000)
  await c.sleep(500)
  const mine = (await requests(step)).slice(before)
  c.ok(mine.length === asks, `${name}：请求 ${asks} 次`, brief(mine))
  c.ok(new Set(mine.map((r) => r.session)).size === 1, `${name}：都在她本人的同一个会话里`, brief(mine))
  c.ok(mine.every((r) => !r.tools.length || r.tools.join() === mine[0].tools.join()), `${name}：再问时能用的工具没变`)
  const got = (await actions(kind)).slice(sent).map((a) => a.text)
  c.ok(JSON.stringify(got) === JSON.stringify(text === null ? [] : [text]), `${name}：学校收到的正好是${text === null ? '空' : '这一句'}`, got)
  const lines = (await logged()).slice(wrote)
  c.ok(lines.length === logs, `${name}：日志 ${logs} 条`, lines)
  c.ok(lines.every((l) => l.includes('小甲') && !MARK.test(l) && !l.includes('在看什么')), `${name}：日志写明是谁，不带回答和同学的话`, lines)
  for (const r of mine.filter((x) => x.again)) c.ok(count(r.fresh.join('\n'), LOST) === 1 && !MARK.test(r.fresh.join('\n')), `${name}：再问的话里说明一次没有发出去，不带标记`, r.fresh)
  return mine
}
/** 第一次是标记、再问答对了。 */
const RETOLD = { asks: 2, text: N1, logs: 1 }
/** 两次都是标记。 */
const LOSS = { asks: 2, text: null, logs: 2 }

// ---------- 上课 ----------

async function lesson(c, o = {}) {
  await c.reset({ students: ['A'], ...o, config: { square: false, ...o.config }, lesson: { title: '灯塔的故事', mates: MATES }, knobs: { random: 0, ...o.knobs } })
  await steps(c).entered('class')
}
/** 下课，把时间拨过这节课的时段：回放这时才写成文件，她也才去别处。 */
async function over(c) {
  await c.post('/school/dismiss', {})
  await c.until('下课', async () => !(await c.get('/school')).lesson)
  await c.post('/time', { minutes: 35 })
}
let at = 0
/** 上课时的每种说话机会。说完把这段悄悄话结束掉，免得占着她。 */
const CLASS = (c) => {
  const chats = async () => (await c.get('/school')).lesson.chats.at(-1)?.conversationId
  const end = async () => c.post('/school/chatEnd', { to: 11, conversationId: await chats() })
  const segment = (chanceOf) => async () => {
    await c.post('/config', { questionChance: 0, initiateChance: 0, ...chanceOf })
    await c.post('/school/segment', { index: ++at, text: `第 ${at} 段：灯塔立在海边，夜里给船指路。` })
  }
  const whisper = (last = false) => () => c.post('/school/whisper', { to: 11, from: BEAN, text: `你在看什么呀（${++at}）？`, last })
  return {
    提问: { step: 'question', kind: 'question', go: segment({ questionChance: 1 }) },
    点名: { step: 'answer', kind: 'answer', go: () => c.post('/school/call', { to: 11, question: '灯塔有什么用？' }) },
    找同学: { step: 'chat-open', kind: 'whisper-start', go: segment({ initiateChance: 1 }), end },
    回同学: { step: 'chat-reply', kind: 'whisper-reply', go: whisper(), end },
    最后一句: { step: 'chat-last', kind: 'whisper-reply', go: whisper(true), end },
    end,
  }
}
/** 学校提醒这段悄悄话要结束了：要先聊起来。 */
const closing = (c) => ({ step: 'chat-last', kind: 'whisper-reply', go: async () => c.post('/school/chatClosing', { to: 11, conversationId: (await c.get('/school')).lesson.chats.at(-1).conversationId }) })

// ---------- 广场 ----------

/** 进广场，和一位同学聊起来。group 是几个人一起聊。 */
async function square(c, o = {}) {
  await c.reset({ students: ['A'], ...o, config: { square: true, ...o.config }, knobs: { random: 0, ...o.knobs } })
  await steps(c).entered('square')
  return meet(c, o.group)
}
async function meet(c, group = false) {
  await c.post('/school/invite', { to: 11, from: BEAN })
  const id = await c.until('接受邀请', async () => (await c.get('/school')).conversations[0]?.conversationId)
  if (group) await c.post('/school/join', { conversationId: id, from: BALL })
  return id
}
/** 同学说一句，轮到她说。几个人聊时点她的名。step 是 speak 或者 farewell（最后一句道别）。 */
const talk = (c, conversationId, step = 'speak') => ({ step, kind: 'say', go: () => c.post('/school/say', { conversationId, text: `甲家长家的小甲，你在看什么呀（${++at}）？` }) })

// ---------- 记录 ----------

/** 插件写出去的内容里都没有标记：它写下的每个文件（档案、告知记录、回放、聊天记录）、面板、/school today、school_memory、school_story，和主会话的每次请求。replay 是这次该录下的回放在哪个文件夹。 */
async function nowhere(c, { mine, replay }) {
  const { diary } = (await c.get('/state')).students[0]
  for (const line of ['school_memory {}', 'school_story {}']) await c.say('A', `工具 ${line}`)
  const main = (await c.get('/raw')).filter((r) => r.type === 'raw' && r.scene === 'main')
  const taped = (x) => Object.keys(x).some((name) => name.startsWith(`${replay}/`))
  const files = replay ? await c.until('写下回放', async () => ((x) => taped(x) && x)(await c.get('/written')), 40_000) : await c.get('/written')
  const places = { ...files, 面板: await c.get('/panel'), 今天: await command(c, 'today'), 主会话: main.map((r) => r.messages) }
  for (const [name, x] of Object.entries(places)) c.ok(!MARK.test(JSON.stringify(x).replace(/<｜end▁of▁\w+｜>/g, '')), `${name}里没有标记`, JSON.stringify(x).match(/.{0,80}<\s*\/?\s*[|｜].{0,80}/)?.[0])
  if (replay) {
    const tape = Object.entries(files).filter(([name]) => name.startsWith(`${replay}/`))
    // 只数她发出去的：学校的小结里也会写她问过、答过什么
    const out = tape.flatMap(([, x]) => x.split('\n')).filter((l) => l.includes('"dir":"out"'))
    c.ok(tape.length === 1 && count(out.join('\n'), N1) === mine, `回放里她说过的正好 ${mine} 句`, out)
  }
  const own = JSON.stringify([diary.lessonJournals ?? [], diary.squareChats ?? []])
  c.ok(count(own, N1) === mine, `记录里她说过的正好 ${mine} 句`, own.slice(-1500))
  return main
}

export const markupCases = [
  {
    id: '标记-对照',
    title: '基线版：上课回悄悄话写成工具调用，学校真的收到标记；要不要找同学聊那步会拿标记里的数字去邀请',
    packages: ['old'],
    async run(c) {
      await lesson(c, { plugin: 'old', knobs: { script: { 'chat-reply': [M1] } } })
      await CLASS(c).回同学.go()
      const got = await c.until('学校收到', async () => (await read(c).actions('whisper-reply'))[0])
      c.ok(got.text === M1, '学校收到整段标记', got)
      await c.reset({ students: ['A'], plugin: 'old', config: { square: true }, knobs: { random: 0, script: { invite: [withParameter(BEAN.studentId)] } } })
      await c.post('/school/set', { squareMates: [BEAN] })
      await steps(c).entered('square')
      const invited = await c.until('邀请', async () => (await read(c).actions('invite'))[0], 90_000)
      c.ok(invited.ref === String(BEAN.studentId), '照标记里的数字邀请了同学', invited)
    },
  },
  {
    id: '标记-A01',
    title: '上课回悄悄话，M1～M10 各一次：同一个会话里再问一次，学校正好收到 N1',
    async run(c) {
      await lesson(c, { knobs: { script: { 'chat-reply': Object.values(M).flatMap((m) => [m, N1]) } } })
      const k = CLASS(c)
      for (const name of Object.keys(M)) {
        await chance(c, name, k.回同学, RETOLD)
        await k.end()
      }
      await clean(c)
      await over(c)
      await nowhere(c, { mine: Object.keys(M).length, replay: 'class-replays' })
      c.ok(!(await c.get('/panel')).notices.length, '不给家长发提醒', (await c.get('/panel')).notices)
    },
  },
  {
    id: '标记-A01-M1',
    title: '只用 M1：上课回悄悄话，同一个会话里再问一次',
    async run(c) {
      await lesson(c, { knobs: { script: { 'chat-reply': [M1, N1] } } })
      await chance(c, 'M1', CLASS(c).回同学, RETOLD)
      await clean(c)
    },
  },
  {
    id: '标记-A02',
    title: '上课的其他说话机会，M1、M5 各一次：提问、点名、找同学、悄悄话的最后一句（两种）',
    async run(c) {
      const twice = [M1, N1, M.M5, N1]
      await lesson(c, { knobs: { script: { question: twice, answer: twice, 'chat-open': twice, 'chat-last': [...twice, ...twice] } } })
      const k = CLASS(c)
      for (const m of ['M1', 'M5']) {
        for (const name of ['提问', '点名', '最后一句']) await chance(c, `${name} ${m}`, k[name], RETOLD)
        await k.end()
        await chance(c, `找同学 ${m}`, k.找同学, RETOLD)
        await chance(c, `学校提醒的最后一句 ${m}`, closing(c), RETOLD)
        await k.end()
      }
      await clean(c)
    },
  },
  {
    id: '标记-A03',
    title: '广场两个人聊、几个人聊、最后一句道别，M1、M5 各一次',
    async run(c) {
      for (const m of ['M1', 'M5']) {
        // 一天 3 句：第三句是道别
        const id = await square(c, { config: { squareLinesPerDay: 3 }, knobs: { script: { speak: [M[m], N1, M[m], N1], farewell: [M[m], N1] } } })
        await chance(c, `两个人 ${m}`, talk(c, id), RETOLD)
        await c.post('/school/join', { conversationId: id, from: BALL })
        await chance(c, `几个人 ${m}`, talk(c, id), RETOLD)
        await chance(c, `道别 ${m}`, talk(c, id, 'farewell'), RETOLD)
        await clean(c)
        await c.until('离开广场', async () => !(await c.get('/school')).connected.square.length)
        await nowhere(c, { mine: 3 })
      }
    },
  },
  {
    id: '标记-A04-上课',
    title: '上课每种说话机会两次都是 M1：这次不说，如实告诉她一次，不占次数，之后照常',
    async run(c) {
      const k = CLASS(c)
      await lesson(c, { knobs: { script: { question: [M1, M1, N1, N1, N1], answer: [M1, M1, N1], 'chat-open': [M1, M1, N1, N1, N1], 'chat-last': [M1, M1, N1, M1, M1, N1], 'chat-reply': [M1, M1, N1] } } })
      /** 没说成以后，她下一次请求里新加入的内容。 */
      const next = async (name, rows) => {
        const text = rows[0].fresh.join('\n')
        c.ok(count(text, LOST) === 1, `${name}：下一步说明一次没有发出去`, text)
        c.ok(!/你回：|你问老师：|你选择不说|你悄悄对|你回答了/.test(text), `${name}：没有写成她说过，也没有写成她选择不说`, text)
      }
      for (const name of ['提问', '点名', '找同学', '回同学', '最后一句']) {
        await chance(c, `${name}：没说成`, k[name], LOSS)
        await next(name, await chance(c, `${name}：之后照常`, k[name], { asks: 1, text: N1, logs: 0 }))
        await k.end().catch(() => {})
      }
      // 没说成的不占次数：每节课能提问、能找同学各 3 次
      for (const name of ['提问', '找同学']) for (const i of [2, 3]) {
        await chance(c, `${name}第 ${i} 次`, k[name], { asks: 1, text: N1, logs: 0 })
        if (name === '找同学' && i === 2) await k.end()
      }
      await chance(c, '学校提醒的最后一句：没说成', closing(c), LOSS)
      await next('学校提醒的最后一句', await chance(c, '之后照常', closing(c), { asks: 1, text: N1, logs: 0 }))
      await clean(c)
      await over(c)
      await nowhere(c, { mine: 10, replay: 'class-replays' })
      c.ok(!(await c.get('/panel')).notices.length, '不给家长发提醒', (await c.get('/panel')).notices)
    },
  },
  {
    id: '标记-A04-悄悄话',
    title: '只测悄悄话：两次都是 M1，这次不说，之后照常',
    async run(c) {
      await lesson(c, { knobs: { script: { 'chat-reply': [M1, M1, N1] } } })
      const k = CLASS(c)
      await chance(c, '没说成', k.回同学, LOSS)
      await k.end()
      const [r] = await chance(c, '之后照常', k.回同学, { asks: 1, text: N1, logs: 0 })
      c.ok(count(r.fresh.join('\n'), LOST) === 1 && !r.fresh.join('\n').includes('你选择不说'), '下一步说明一次没有发出去', r.fresh)
      await clean(c)
    },
  },
  {
    id: '标记-A04-广场',
    title: '广场两个人聊、几个人聊、道别，两次都是 M1：不说，不占当天的句数，照常离开',
    async run(c) {
      const id = await square(c, { config: { squareLinesPerDay: 3 }, knobs: { script: { speak: [M1, M1, N1, M1, M1, N1], farewell: [M1, M1] } } })
      const next = (name, [r]) => c.ok(count(r.fresh.join('\n'), LOST) === 1 && !r.fresh.join('\n').includes('你选择不说'), `${name}：下一步说明一次没有发出去`, r.fresh)
      await chance(c, '两个人：没说成', talk(c, id), LOSS)
      next('两个人', await chance(c, '两个人：之后照常', talk(c, id), { asks: 1, text: N1, logs: 0 }))
      await c.post('/school/join', { conversationId: id, from: BALL })
      await chance(c, '几个人：没说成', talk(c, id), LOSS)
      next('几个人', await chance(c, '几个人：之后照常', talk(c, id), { asks: 1, text: N1, logs: 0 }))
      await chance(c, '道别：没说成', talk(c, id, 'farewell'), LOSS)
      await c.until('照常离开广场', async () => !(await c.get('/school')).connected.square.length)
      await clean(c)
      await nowhere(c, { mine: 2 })
      const { diary } = (await c.get('/state')).students[0]
      c.ok(diary.squareChats.length === 1 && diary.squareChats[0].mine === 2, '这段聊天算她说了 2 句', diary.squareChats)
    },
  },
  {
    id: '标记-A04-改成不说',
    title: '先写成工具调用，再问时她选择不说：不发言，日志 1 条，不算没说成',
    async run(c) {
      const k = CLASS(c)
      const twice = [M1, '[沉默]']
      // 没说成 2 次、选择不说 1 次、没说成前还能再问：说明选择不说的没算进去
      await lesson(c, { knobs: { script: { 'chat-reply': [M1, M1, M1, M1, ...twice, M1, N1] } } })
      for (const i of [1, 2]) await chance(c, `没说成 ${i}`, k.回同学, LOSS), await k.end()
      await chance(c, '悄悄话：再问时答 [沉默]', k.回同学, { asks: 2, text: null, logs: 1 })
      await k.end()
      const rows = await chance(c, '下一次还会再问', k.回同学, RETOLD)
      c.ok(rows[0].fresh.join('\n').includes('你选择不说') && !rows[0].fresh.join('\n').includes(LOST), '记成她选择不说', rows[0].fresh)
      const id = await square(c, { group: true, knobs: { script: { speak: [M1, M1, M1, M1, M1, '[不说]', M1, N1] } } })
      for (const i of [1, 2]) await chance(c, `广场没说成 ${i}`, talk(c, id), LOSS)
      await chance(c, '几个人聊：再问时答 [不说]', talk(c, id), { asks: 2, text: null, logs: 1 })
      await chance(c, '广场下一次还会再问', talk(c, id), RETOLD)
    },
  },
  ...['点名', '广场'].flatMap((where) =>
    ['迟到', '不答'].map((how) => ({
      id: `标记-A05-${where}-${how}`,
      title: `${where}：${how === '迟到' ? '截止前 1 秒才写成工具调用，不再问' : '很快写成工具调用，再问时一直不答'}，不超过原来的期限，之后照常`,
      async run(c) {
        const seconds = where === '点名' ? 180 : 40
        const step = where === '点名' ? 'answer' : 'speak'
        const script = { [step]: how === '迟到' ? [{ text: M1, delayMs: (seconds - 1) * 1000 - 200 }, N1] : [M1, { mode: 'hang' }, N1] }
        const id = where === '点名' ? (await lesson(c, { knobs: { script } }), null) : await square(c, { knobs: { script } })
        const go = where === '点名' ? CLASS(c).点名 : talk(c, id)
        const from = Date.now()
        await go.go()
        const { requests, actions, logged } = read(c)
        const asks = how === '迟到' ? 1 : 2
        const rows = await c.until('这次机会结束', async () => ((r) => r.length >= asks && r)(await requests(step)), (seconds + 15) * 1000)
        await c.sleep(1_500)
        c.ok((await requests(step)).length === asks, `请求 ${asks} 次`, brief(await requests(step)))
        const took = (rows.at(-1).doneAt - from) / 1000
        c.ok(took <= seconds + 1 && took > seconds - 4, `在原来的 ${seconds} 秒内结束`, took)
        c.ok(how === '迟到' || rows[1].finish === 'aborted', '到期限就不等了', brief(rows))
        c.ok(!(await actions(go.kind)).length && (await logged()).length === 1, '学校什么都没收到，日志 1 条', [await actions(go.kind), await logged()])
        const [r] = await chance(c, '之后照常', go, { asks: 1, text: N1, logs: 0 })
        const why = how === '迟到' ? LOST : '请你重新说，你没有回答'
        c.ok(count(r.fresh.join('\n'), why) === 1 && !r.fresh.join('\n').includes('你选择不说'), `下一步说明一次：${why}`, r.fresh)
      },
    })),
  ),
  {
    id: '标记-A06',
    title: '正常话后面跟着工具调用（M5、M6）：整段作废，前面的话也不单独发',
    async run(c) {
      const twice = [M.M5, N1, M.M6, N1]
      await lesson(c, { knobs: { script: { 'chat-reply': twice } } })
      for (const m of ['M5', 'M6']) await chance(c, `悄悄话 ${m}`, CLASS(c).回同学, RETOLD), await CLASS(c).end()
      const id = await square(c, { knobs: { script: { speak: twice } } })
      for (const m of ['M5', 'M6']) await chance(c, `广场 ${m}`, talk(c, id), RETOLD)
      await clean(c)
    },
  },
  {
    id: '标记-A07-邀请和敲门',
    title: '收到邀请、有人想加入时写成工具调用：不再问，学校收到拒绝，记成没有给出能用的回答',
    async run(c) {
      const { requests, logged } = read(c)
      await c.reset({ students: ['A'], config: { square: true }, knobs: { random: 0, script: { accept: [M1, '[好]'], admit: [M1, '[好]'] } } })
      await steps(c).entered('square')
      await c.post('/school/invite', { to: 11, from: BEAN })
      await c.until('拒绝邀请', async () => (await read(c).actions('decline')).length === 1)
      c.ok((await requests('accept')).length === 1 && (await logged()).length === 1, '只请求 1 次，日志 1 条', brief(await requests()))
      const id = await meet(c)
      await c.post('/school/knock', { conversationId: id, from: BALL })
      await c.until('不让进来', async () => (await read(c).actions('refuse')).length === 1)
      c.ok((await requests('admit')).length === 1 && (await logged()).length === 2, '只请求 1 次，日志又 1 条', brief(await requests()))
      await c.post('/school/knock', { conversationId: id, from: RICE })
      await c.until('让进来', async () => (await read(c).actions('admit')).length === 1)
      const missed = (await c.get('/state')).students[0].diary.squareVisits.at(-1).missed.map((x) => x.text)
      c.ok(missed.length === 2 && missed.every((t) => t.includes('你没有给出能用的回答')) && !missed.some((t) => t.includes('选择')), '两次都记成没有给出能用的回答', missed)
      const next = [(await requests('accept'))[1], (await requests('admit'))[1]].map((r) => count(r.fresh.join('\n'), '你没有给出能用的回答'))
      c.ok(next.join() === '1,1', '下一步各告诉她 1 次', next)
    },
  },
  {
    id: '标记-A07-找同学',
    title: '要不要找同学聊时写成工具调用（M1，和参数正好是同学学号的 M2）：不再问，学校什么都没收到',
    async run(c) {
      await c.reset({ students: ['A', 'B'], config: { square: true }, knobs: { random: 0, script: { '11:invite': [M1], '12:invite': [withParameter(BEAN.studentId)] } } })
      await c.post('/school/set', { squareMates: [BEAN], squareAccepts: true })
      await steps(c).entered('square', 2)
      await c.until('两个人都想过了', async () => (await read(c).requests('invite')).length >= 2, 90_000)
      await c.sleep(1_000)
      const sent = (await read(c).actions()).filter((a) => a.kind !== 'enter')
      c.ok(!sent.length && (await read(c).requests()).length === 2, '各请求 1 次，学校什么都没收到', [sent, brief(await read(c).requests())])
      const all = (await c.get('/state')).students.map((s) => s.diary.squareVisits.at(-1).missed?.map((x) => x.text))
      c.ok(all.every((m) => m?.length === 1 && m[0].includes('你没有给出能用的回答')), '记成没有给出能用的回答', all)
      c.ok((await read(c).logged()).length === 2, '日志各 1 条', await read(c).logged())
    },
  },
  {
    id: '标记-A08',
    title: '出牌时最后一行是工具调用：照平时的办法再问、代出，如实记成代出，再问时不引用她的回答',
    packages: ['old'],
    async run(c) {
      const seen = {}
      for (const plugin of ['old', 'current']) {
        await c.reset({ students: ['A'], plugin, config: { square: false, clubGamesPerDay: 1 }, overrides: { A: CLUB }, knobs: { script: { play: [M1, M1, M1] } } })
        await steps(c).games(1)
        const plays = (await c.get('/records')).filter((r) => r.type === 'action' && ['play', 'pass'].includes(r.kind))
        const asked = await read(c).requests('play')
        seen[plugin] = [asked.length, plays.map((p) => [p.kind, p.source])]
        if (plugin === 'old') continue
        c.ok(plays[0].source === 'fallback', '3 次都看不懂，由插件代出', plays)
        const again = asked.slice(1, 3).map((r) => r.fresh.join('\n'))
        c.ok(again.every((t) => !MARK.test(t) && t.includes('没有当成你的选择')), '再问时说明没有当成她的选择，不引用标记', again)
        const { diary } = (await c.get('/state')).students[0]
        c.ok(!MARK.test(JSON.stringify(diary)), '档案里没有标记')
        c.ok(/插件|代/.test(JSON.stringify(diary)), '如实记成代出')
        c.ok((await read(c).logged()).length === 3, '日志 3 条', await read(c).logged())
      }
      c.ok(JSON.stringify(seen.old) === JSON.stringify(seen.current), '请求次数和出的牌都和基线版一样', seen)
    },
  },
  {
    id: '标记-B06',
    title: '出牌的想法里是工具调用、最后一行是能出的牌：牌照常出，局后材料和记录里看不到标记',
    async run(c) {
      await c.reset({ students: ['A'], config: { square: false, clubGamesPerDay: 1 }, overrides: { A: CLUB }, knobs: { script: { play: [`${M1}\n1`, `先出小的。\n1`] } } })
      await steps(c).games(1)
      await c.until('局后材料', async () => (await read(c).requests('after')).length > 0, 30_000)
      const plays = (await c.get('/records')).filter((r) => r.type === 'action' && ['play', 'pass'].includes(r.kind))
      c.ok(plays[0].source === 'self' && plays[0].move === 1, '牌照她选的出', plays)
      const after = (await read(c).requests('after'))[0].fresh.join('\n')
      c.ok(!MARK.test(after) && after.includes('先出小的'), '局后材料里没有标记，正常的想法还在', after)
      const { diary } = (await c.get('/state')).students[0]
      c.ok(!MARK.test(JSON.stringify(diary)) && JSON.stringify(diary).includes('先出小的'), '牌局记录里没有标记')
      const files = Object.entries(await c.get('/written'))
      c.ok(files.some(([name]) => name.startsWith('club-replays/')) && files.every(([, x]) => !MARK.test(x)), '对局回放录下来了，插件写下的文件里都没有标记', files.map(([name]) => name))
      c.ok((await read(c).logged()).length === 1, '日志 1 条', await read(c).logged())
    },
  },
  {
    id: '标记-A09',
    title: '同时写了 [沉默]（几个人聊时 [不说]）和工具调用：算她选择不说，不再问',
    async run(c) {
      await lesson(c, { knobs: { script: { 'chat-reply': [`[沉默]\n${M1}`, `${M1}\n[沉默]`, N1] } } })
      const k = CLASS(c)
      for (const how of ['在前', '在后']) await chance(c, `[沉默]${how}`, k.回同学, { asks: 1, text: null, logs: 1 }), await k.end()
      const [r] = await chance(c, '之后照常', k.回同学, { asks: 1, text: N1, logs: 0 })
      c.ok(r.fresh.join('\n').includes('你选择不说') && !r.fresh.join('\n').includes(LOST), '记成她选择不说', r.fresh)
      const id = await square(c, { group: true, knobs: { script: { speak: [`[不说]\n${M1}`, `${M1}\n[不说]`] } } })
      for (const how of ['在前', '在后']) await chance(c, `[不说]${how}`, talk(c, id), { asks: 1, text: null, logs: 1 })
    },
  },
  {
    id: '标记-A10',
    title: '再问时真的调用一次工具，然后答 N1：工具执行 1 次，学校正好收到 N1',
    async run(c) {
      const script = [M1, { tool: 'lab_note', args: {}, then: N1 }]
      const once = (rows) => c.ok(rows.at(-1).messages.filter((m) => m.role === 'tool').map((m) => m.content[0].text).join() === '记好了。', '工具执行了 1 次', rows.at(-1).messages.slice(-3))
      await lesson(c, { knobs: { script: { 'chat-reply': script } } })
      once(await chance(c, '悄悄话', CLASS(c).回同学, { ...RETOLD, asks: 3 }))
      const id = await square(c, { knobs: { script: { speak: script } } })
      once(await chance(c, '广场', talk(c, id), { ...RETOLD, asks: 3 }))
    },
  },
  {
    id: '标记-A11、标记-A12',
    title: '整节课、整次广场都写成工具调用：连着 3 次没说成就不再多问，说成一句就恢复；广场断线重连不重新数',
    async run(c) {
      const all = [...Array(6).fill(M1), M1, M1, M1, N1, M1, N1]
      const run = async (where, next, middle = async () => {}) => {
        for (const i of [1, 2, 3]) await chance(c, `${where}第 ${i} 次`, await next(), LOSS)
        await middle()
        for (const i of [4, 5, 6]) await chance(c, `${where}第 ${i} 次：不再多问`, await next(), { asks: 1, text: null, logs: 1 })
        await chance(c, `${where}：直接答出来`, await next(), { asks: 1, text: N1, logs: 0 })
        await chance(c, `${where}：恢复再问`, await next(), RETOLD)
      }
      await lesson(c, { knobs: { script: { 'chat-reply': all } } })
      const k = CLASS(c)
      await run('上课', async () => (await k.end().catch(() => {}), k.回同学))
      await c.post('/school/dismiss', {})
      await c.until('课照常上完', async () => !(await c.get('/school')).lesson)
      let id = await square(c, { knobs: { script: { speak: all } } })
      await run('广场', async () => {
        // 分在几场聊天里
        await c.post('/school/end', { conversationId: id, reason: 'timeout' })
        await c.until('聊天结束', async () => !(await c.get('/school')).conversations.length)
        id = await meet(c)
        return talk(c, id)
      }, async () => {
        // 先结束这段：学校还在等她回话时重连，插件本来就会接着问她
        await c.post('/school/end', { conversationId: id, reason: 'timeout' })
        await c.post('/school/disconnect', { where: 'square' })
        await steps(c).entered('square', 2, 60_000)
      })
      await clean(c)
      await c.post('/school/disconnect', { where: 'square', reason: 'square_closed' })
      await c.until('照常离开', async () => !(await c.get('/school')).connected.square.length)
    },
  },
  {
    id: '标记-拦下',
    title: '再问答了正常的话却被学校拦下：算一次没说成；换个说法说成了就从头数',
    async run(c) {
      await lesson(c, { knobs: { script: { 'chat-reply': [M1, N1, M1, N1, M1, N1, M1, N1] } } })
      await c.post('/school/set', { blockActs: { class: 3, square: 0 } })
      const k = CLASS(c)
      for (const i of [1, 2, 3]) await chance(c, `被拦下 ${i}`, k.回同学, RETOLD), await k.end()
      await chance(c, '连着 3 次没说成：不再多问', k.回同学, { asks: 1, text: null, logs: 1 })
    },
  },
  {
    id: '标记-B03',
    title: '课上没说成，下课以后：主会话和广场会话各告知这节课 1 次，看不到标记，也没说她说过',
    async run(c) {
      await lesson(c, { config: { square: true }, knobs: { script: { answer: [M1, M1], speak: [N1, N1] } } })
      await chance(c, '点名：没说成', CLASS(c).点名, LOSS)
      await over(c)
      await steps(c).entered('square')
      const id = await meet(c)
      for (const i of [1, 2]) await chance(c, `广场第 ${i} 句`, talk(c, id), { asks: 1, text: N1, logs: 0 })
      for (const i of [1, 2]) await c.say('A', `第 ${i} 句：在做什么？`)
      const raw = (await c.get('/raw')).filter((r) => r.type === 'raw' && r.first)
      for (const scene of ['main', 'square']) {
        const fresh = raw.filter((r) => r.scene === scene).map((r) => r.fresh.join('\n'))
        c.ok(fresh.filter((t) => t.includes('灯塔的故事')).length === 1, `${scene}：这节课告知 1 次`, fresh)
        c.ok(fresh.every((t) => !MARK.test(t) && !/你回答了|你回：/.test(t)), `${scene}：没有标记，也没说她回答过`, fresh)
      }
    },
  },
  {
    id: '标记-B05',
    title: '离开广场写小结时写成工具调用：不再问，小结不保存、不告知，聊天的事实照常告知 1 次',
    async run(c) {
      const id = await square(c, { knobs: { script: { speak: [N1], leave: [M1] } } })
      await chance(c, '聊一句', talk(c, id), { asks: 1, text: N1, logs: 0 })
      await c.post('/school/disconnect', { where: 'square', reason: 'square_closed' })
      await c.until('写小结', async () => (await read(c).requests('leave')).length === 1)
      await c.sleep(1_000)
      const { diary } = (await c.get('/state')).students[0]
      c.ok((await read(c).requests('leave')).length === 1 && !(diary.squareSummaries ?? []).length, '只请求 1 次，小结没保存', diary.squareSummaries)
      c.ok((await read(c).logged()).length === 1, '日志 1 条', await read(c).logged())
      await c.say('A')
      await c.say('A')
      const main = await nowhere(c, { mine: 1 })
      const told = main.filter((r) => r.first).map((r) => count(r.fresh.join('\n'), '灯塔家的豆豆 #0077')).filter(Boolean)
      c.ok(told.length === 1, '主会话里聊天的事实告知 1 次', told)
    },
  },
  {
    id: '标记-C01、标记-C03',
    title: 'N1～N7 是正常的话：学校收到的和基线版逐字相同，没有多问；同学的话里带标记，照样交给她',
    packages: ['old'],
    async run(c) {
      const got = {}
      for (const plugin of ['old', 'current']) {
        await lesson(c, { plugin, knobs: { script: { 'chat-reply': [...N, N1], answer: N } } })
        const k = CLASS(c)
        for (const [i, text] of N.entries()) {
          await chance(c, `${plugin} 悄悄话 N${i + 1}`, k.回同学, { asks: 1, text, logs: 0 })
          await k.end()
          await chance(c, `${plugin} 点名 N${i + 1}`, k.点名, { asks: 1, text, logs: 0 })
        }
        const heard = async (ask) => {
          const [r] = await chance(c, `${plugin} 同学的话里带标记`, ask, { asks: 1, text: N1, logs: 0 })
          c.ok(r.fresh.join('\n').includes(M1), `${plugin}：同学的话照样交给她`, r.fresh)
        }
        await heard({ ...k.回同学, go: () => c.post('/school/whisper', { to: 11, from: BEAN, text: M1 }) })
        const said = (await read(c).actions()).map((a) => a.text)
        const id = await square(c, { plugin, knobs: { script: { speak: [...N, N1] } } })
        for (const [i, text] of N.entries()) await chance(c, `${plugin} 广场 N${i + 1}`, talk(c, id), { asks: 1, text, logs: 0 })
        await heard({ ...talk(c, id), go: () => c.post('/school/say', { conversationId: id, text: M1 }) })
        got[plugin] = [...said, ...(await read(c).actions()).map((a) => a.text)]
      }
      c.ok(JSON.stringify(got.old) === JSON.stringify(got.current), '学校收到的和基线版逐字相同', got)
    },
  },
  {
    id: '标记-C02',
    title: '真的调用一次工具再回答：工具执行 1 次，话照常发出，和基线版相同',
    packages: ['old'],
    async run(c) {
      const seen = {}
      const script = [{ tool: 'lab_note', args: {}, then: N1 }]
      for (const plugin of ['old', 'current']) {
        const used = (rows) => rows.at(-1).messages.filter((m) => m.role === 'tool').map((m) => m.content[0].text)
        await lesson(c, { plugin, knobs: { script: { 'chat-reply': script } } })
        const a = used(await chance(c, `${plugin} 悄悄话`, CLASS(c).回同学, { asks: 2, text: N1, logs: 0 }))
        const id = await square(c, { plugin, knobs: { script: { speak: script } } })
        seen[plugin] = [a, used(await chance(c, `${plugin} 广场`, talk(c, id), { asks: 2, text: N1, logs: 0 }))]
      }
      c.ok(JSON.stringify(seen) === JSON.stringify({ old: [['记好了。'], ['记好了。']], current: [['记好了。'], ['记好了。']] }), '工具各执行 1 次', seen)
    },
  },
  {
    id: '标记-跨零点',
    title: '广场上第一次回答以后过了零点：还在原来的会话里再问，下一步才换会话',
    async run(c) {
      const id = await square(c, { knobs: { script: { speak: [{ text: M1, delayMs: 5_000 }, N1, N1] } } })
      const now = Date.parse((await c.post('/time', {})).now)
      const DAY = 86_400_000
      await c.post('/time', { seconds: Math.round((DAY - ((now + DAY / 3) % DAY)) / 1000) - 3 })
      const rows = await chance(c, '跨零点', talk(c, id), RETOLD)
      const day = (r) => Math.floor((r.at + DAY / 3) / DAY)
      c.ok(day(rows[1]) === day(rows[0]) + 1, '再问时已经是第二天', rows.map((r) => r.at))
      const [next] = await chance(c, '下一步', talk(c, id), { asks: 1, text: N1, logs: 0 })
      c.ok(next.session !== rows[0].session, '下一步换了会话', brief([...rows, next]))
    },
  },
  {
    id: '标记-改了工具-小结',
    title: '最后一次回答以后家长改了「上课可用的工具」：课后小结照样送进这节课的会话，1 次，和基线版相同',
    packages: ['old'],
    async run(c) {
      for (const plugin of ['old', 'current']) {
        await lesson(c, { plugin, config: { classOpenTools: false }, knobs: { script: { 'chat-reply': [N1] } } })
        const [r] = await chance(c, `${plugin} 悄悄话`, CLASS(c).回同学, { asks: 1, text: N1, logs: 0 })
        await c.post('/config', { classTools: 'lab_note：记一条笔记' })
        await c.sleep(1_000)
        await c.post('/school/dismiss', {})
        const sent = async () => (await c.get('/raw')).filter((x) => x.type === 'raw' && x.scene === 'class' && x.fresh.join('\n').includes('课后小结'))
        await c.until(`${plugin}：送小结`, async () => (await sent()).length, 40_000)
        await c.sleep(1_500)
        const rows = await sent()
        c.ok(rows.length === 1 && rows[0].session === r.session, `${plugin}：小结送进这节课的会话，1 次`, brief([r, ...rows]))
        c.ok(rows[0].tools.join() === r.tools.join(), `${plugin}：这个会话里能用的工具没变`, [r.tools, rows[0].tools])
        c.ok(!(await c.get('/panel')).notices.length, `${plugin}：不给家长发提醒`, (await c.get('/panel')).notices)
      }
    },
  },
  {
    id: '标记-改了工具-再问',
    title: '第一次回答还没说完，家长改了「上课可用的工具」：照样在原来的会话里再问一次，能用的工具不变，下一步才换会话',
    async run(c) {
      await lesson(c, { config: { classOpenTools: false }, knobs: { script: { 'chat-reply': [{ text: M1, delayMs: 4_000 }, N1, N1] } } })
      const k = CLASS(c)
      const go = async () => {
        await k.回同学.go()
        await c.sleep(1_500)
        await c.post('/config', { classTools: 'lab_note：记一条笔记' })
      }
      const rows = await chance(c, '改了工具', { ...k.回同学, go }, RETOLD)
      c.ok(rows.every((r) => !r.tools.includes('lab_note')), '两次都没有刚放开的那个工具', rows.map((r) => r.tools))
      await k.end()
      const [next] = await chance(c, '下一步', k.回同学, { asks: 1, text: N1, logs: 0 })
      c.ok(next.session !== rows[0].session && next.tools.includes('lab_note'), '下一步换了会话，有刚放开的工具', next.tools)
      c.ok(!(await c.get('/panel')).notices.length, '不给家长发提醒', (await c.get('/panel')).notices)
    },
  },
  {
    id: '标记-晚到-广场',
    title: '正在再问时广场关门了：离开以后才到的「没说成」不算进下一次，下一次从头数',
    async run(c) {
      const id = await square(c, { knobs: { script: { speak: [M1, { text: M1, delayMs: 6_000 }, M1, M1, M1, M1, M1, N1] } } })
      const { requests } = read(c)
      await talk(c, id).go()
      await c.sleep(2_000)
      await c.post('/school/disconnect', { where: 'square', reason: 'square_closed' })
      await c.post('/school/end', { conversationId: id })
      const left = async () => (await c.get('/state')).students[0].diary.squareVisits[0].leftAt
      await c.until('离开广场', left, 20_000)
      const asked = (await requests('speak')).filter((r) => r.again)
      c.ok(asked.length === 0 || asked[0].doneAt > (await left()), '离开的时候，再问的还没有结果', brief(asked))
      await c.until('晚到的结果', async () => (await requests('speak')).length === 2, 20_000)
      await c.sleep(1_000)
      await c.post('/time', { minutes: 35 })
      await steps(c).entered('square', 2, 90_000)
      const next = await meet(c)
      for (const i of [1, 2]) await chance(c, `下一次没说成 ${i}`, talk(c, next), LOSS)
      await chance(c, '下一次的第三回还会再问', talk(c, next), RETOLD)
    },
  },
  {
    id: '标记-关了又开-广场',
    title: '等她重说时家长关掉广场又很快打开，重说的还是工具调用：她在新的那次广场里得知没有发出去，正好 1 次',
    async run(c) {
      const id = await square(c, { knobs: { script: { speak: [M1, { text: M1, delayMs: 8_000 }, N1, N1] } } })
      const { requests, actions, logged } = read(c)
      await talk(c, id).go()
      await c.until('第一次回答', async () => (await requests('speak')).length === 1)
      await c.sleep(1_000)
      await c.post('/config', { square: false })
      const visits = async () => (await c.get('/state')).students[0].diary.squareVisits
      await c.until('离开广场', async () => (await visits())[0].leftAt && !(await c.get('/school')).connected.square.length)
      await c.post('/school/end', { conversationId: id })
      await c.post('/config', { square: true })
      const reopened = (await c.get('/school')).now
      const late = await c.until('重说的结果', async () => (await requests('speak'))[1], 20_000)
      c.ok(late.again && late.reply === M1 && late.doneAt > reopened, '重新打开以后，重说的才有结果，还是工具调用', [reopened, brief([late]), late.doneAt])
      await steps(c).entered('square', 2, 60_000)
      await c.sleep(1_000)
      const next = await meet(c)
      for (const i of [1, 2]) await chance(c, `新的一次第 ${i} 句`, talk(c, next), { asks: 1, text: N1, logs: 0 })
      const fresh = (await requests()).filter((r) => r.first && r.at > late.doneAt).map((r) => r.fresh.join('\n'))
      c.ok(count(fresh.join('\n'), LOST) === 1, '在新的这次里得知没有发出去，正好 1 次', fresh)
      c.ok(!/你选择不说|你回：/.test(fresh.join('\n')), '没有写成她选择不说，也没有写成她说过', fresh)
      const all = await visits()
      c.ok(all.length === 2 && !all[1].missed?.length, '不记进新的这次活动', all)
      c.ok((await actions('say')).every((a) => a.text === N1) && (await logged()).length === 2, '学校没收到标记，日志 2 条', await actions('say'))
    },
  },
  {
    id: '标记-家长在打字-小结',
    title: '课后小结在等会话空下来，家长正好在里面打字：小结照样送进这节课的会话，1 次，不给家长发提醒，和基线版相同',
    packages: ['old'],
    async run(c) {
      const seen = {}
      for (const plugin of ['old', 'current']) {
        await lesson(c, { plugin, knobs: { script: { 'chat-reply': [{ text: N1, settleMs: 7_000 }] } } })
        const [r] = await chance(c, `${plugin} 悄悄话`, CLASS(c).回同学, { asks: 1, text: N1, logs: 0 })
        // 会话还在忙：小结先等着，家长的话也排着
        await c.post('/school/dismiss', {})
        await c.sleep(2_000)
        const raw = async () => (await c.get('/raw')).filter((x) => x.session === r.session)
        c.ok(!(await raw()).some((x) => x.type === 'settled'), `${plugin}：家长打字时，会话还没空下来`)
        await c.say(r.session, '家长来看看你。', { wait: false })
        const sent = async () => (await c.get('/raw')).filter((x) => x.type === 'raw' && x.scene === 'class' && x.fresh.join('\n').includes('课后小结'))
        await c.until(`${plugin}：送小结`, async () => (await sent()).length, 40_000)
        // 送不到的话插件会再试几次：等过去再数
        await c.sleep(15_000)
        const rows = await sent()
        const parent = (await raw()).filter((x) => x.type === 'raw' && x.fresh.join('\n').includes('家长来看看你。'))
        seen[plugin] = { 小结: rows.map((x) => x.session === r.session), 家长的话: parent.length, 提醒: (await c.get('/panel')).notices.map((n) => n.text) }
        c.note(`${plugin}：${JSON.stringify(seen[plugin])}`)
        c.ok(rows.length === 1 && rows[0].session === r.session, `${plugin}：小结送进这节课的会话，1 次`, brief([r, ...rows]))
        c.ok(parent.length === 1, `${plugin}：家长的话也得到回答`, brief(parent))
        c.ok(!seen[plugin].提醒.length, `${plugin}：不给家长发提醒`, seen[plugin].提醒)
      }
      c.ok(JSON.stringify(seen.old) === JSON.stringify(seen.current), '和基线版相同', seen)
    },
  },
  {
    id: '标记-重连再问',
    title: '广场上没说成以后断线重连，同一句话再问她几次：和基线版比，没有更多',
    packages: ['old'],
    async run(c) {
      // 基线版会把工具调用当成话发出去，算说成了：它的「没说成」用没有回答来造
      const again = {}
      const EMPTY = { mode: 'empty' }
      for (const [name, plugin, first, then] of [
        ['基线版，没有回答，重连后答了', 'old', [EMPTY], [N1]],
        ['现在，没有回答，重连后答了', 'current', [EMPTY], [N1]],
        ['现在，两次都是工具调用，重连后答了', 'current', [M1, M1], [N1]],
        ['现在，重连后还是工具调用', 'current', [M1, M1], [M1, M1]],
      ]) {
        const id = await square(c, { plugin, knobs: { script: { speak: [...first, ...then, N1, N1] } } })
        const { requests, actions } = read(c)
        await talk(c, id).go()
        await c.until(`${name}：没说成`, async () => (await requests('speak')).length === first.length, 30_000)
        await c.sleep(1_000)
        const before = (await requests('speak')).length
        c.ok(before === first.length && !(await actions('say')).length, `${name}：断线前问了 ${first.length} 次，没说成`, brief(await requests('speak')))
        await c.post('/school/disconnect', { where: 'square' })
        await steps(c).entered('square', 2, 60_000)
        await c.sleep(8_000)
        const after = (await requests('speak')).slice(before)
        // 请她重新说的那次，算在同一次机会里
        again[name] = after.filter((r) => !r.again).length
        c.note(`${name}：断线前请求 ${before} 次；重连后就同一句又问 ${again[name]} 次，另外请她重新说 ${after.length - again[name]} 次；学校收到 ${(await actions('say')).length} 句`)
        c.ok(after.length - again[name] === (then[0] === M1 ? 1 : 0), `${name}：写成工具调用的才请她重新说，1 次`, brief(after))
      }
      const [base, ...now] = Object.values(again)
      c.ok(now.every((n) => n <= base), '重连后再问的次数没有比基线版多', again)
    },
  },
  ...['上课', '广场'].flatMap((where) =>
    ['家长接手', '一直没空下来'].map((how) => ({
      id: `标记-${how}-${where}`,
      title: `${where}：再问之前${how === '家长接手' ? '家长在这个会话里打了字，会话让给家长' : '这个会话超过 10 秒没空下来'}，不再问，也不另开会话去问，之后照常`,
      async run(c) {
        const step = where === '上课' ? 'chat-reply' : 'speak'
        const script = { [step]: [how === '家长接手' ? { text: M1, delayMs: 3_000 } : { text: M1, settleMs: 13_000 }, N1] }
        const id = where === '上课' ? (await lesson(c, { knobs: { script } }), null) : await square(c, { knobs: { script } })
        const go = where === '上课' ? CLASS(c).回同学 : talk(c, id)
        const { requests, actions, logged } = read(c)
        await go.go()
        const sid = await c.until('会话', async () => (await c.get('/raw')).filter((r) => r.type === 'session' && !r.cwd?.includes('/work')).at(-1)?.session)
        if (how === '家长接手') {
          await c.sleep(1_000)
          await c.say(sid, '家长来看看你。')
          await c.sleep(1_500)
        } else await c.until('忙完了', async () => (await c.get('/raw')).some((r) => r.type === 'settled'), 30_000)
        c.ok((await requests(step)).length === 1 && !(await requests()).some((r) => r.fresh.join('').includes('请你重新说')), '没有再问', brief(await requests()))
        c.ok(!(await actions(go.kind)).length && (await logged()).length === 1, '学校什么都没收到，日志 1 条', await logged())
        if (where === '上课') await CLASS(c).end()
        const [r] = await chance(c, '之后照常', go, { asks: 1, text: N1, logs: 0 })
        c.ok((r.session !== sid) === (how === '家长接手'), '家长接手的换会话，别的接着用', [sid, r.session])
        c.ok(count(r.fresh.join('\n'), '你写的是工具调用的写法，没有发出去') === 1, '下一步说明一次没有发出去', r.fresh)
        c.ok(!(await c.get('/panel')).notices.length, '不给家长发提醒', (await c.get('/panel')).notices)
      },
    })),
  ),
]
