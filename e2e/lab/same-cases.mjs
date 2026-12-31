// 平常的一天和基线版比：上一节课、打一局斗地主、去一次广场，回答都正常。基线版先跑两遍，两遍相同的数字才拿来比。
import { CLUB, MATES, steps, told } from './cases.mjs'

const [BEAN] = MATES
/** 只在广场上见的同学：课后小结里不会提到，告知广场经历的次数才分得清。 */
const RICE = { studentId: 79, displayName: '磨坊家的米粒 #0079' }
const N = { 提问: '灯塔的灯是谁点的？', 点名: '灯塔给船指路。', 找同学: '你喜欢灯塔吗？', 回同学: '我在看灯塔的图。', 广场: ['我刚下课，在看灯。', '明天还来吗？'], 小结: '今天和同学聊了灯塔。' }

/** 过一天，返回一张数字表：键是哪一项，值是次数或者内容。 */
async function day(c, plugin) {
  const { chats } = await c.reset({
    students: ['A'], plugin, when: { at: '12:00' }, config: { square: true, clubGamesPerDay: 1 }, overrides: { A: CLUB }, lesson: { title: '灯塔的故事', mates: MATES }, up: { club: false, square: false },
    knobs: { random: 0, script: { question: [N.提问], answer: [N.点名], 'chat-open': [N.找同学], 'chat-reply': [N.回同学], speak: N.广场, leave: [N.小结] } },
  })
  const s = steps(c)
  const did = (activity, kind) => c.until(`${activity} ${kind}`, async () => (await s.actions(activity, kind)).length > 0, 60_000)
  // 上课：听一段、提问、找同学、点名、回悄悄话
  await s.entered('class')
  let index = 0
  const segment = (text) => c.post('/school/segment', { index: index++, text })
  await segment('灯塔立在海边，夜里给船指路。')
  await c.sleep(2_000)
  for (const [key, kind] of [['questionChance', 'question'], ['initiateChance', 'whisper-start']]) {
    await c.post('/config', { [key]: 1 })
    await segment(`第 ${index + 1} 段：守塔人每天爬上去点灯。`)
    await did('class', kind)
    await c.post('/config', { [key]: 0 })
  }
  await c.post('/school/chatEnd', { to: 11, conversationId: (await c.get('/school')).lesson.chats.at(-1).conversationId })
  await c.post('/school/call', { to: 11, question: '灯塔有什么用？' })
  await did('class', 'answer')
  await c.post('/school/whisper', { to: 11, from: BEAN, text: '你在看什么呀？' })
  await did('class', 'whisper-reply')
  await c.say('A', '在上课吗？')
  await c.post('/school/dismiss', {})
  await c.until('下课', async () => !(await c.get('/school')).lesson)
  await c.sleep(3_000)
  await c.post('/time', { minutes: 35 })
  // 打一局
  await c.post('/school/set', { up: { class: true, club: true, square: false } })
  await s.games(1)
  await c.until('局后', async () => (await c.get('/raw')).some((r) => r.step === 'after'), 60_000)
  await c.sleep(2_000)
  await c.say('A', '打得怎么样？')
  // 去一次广场，聊两句，广场关门，她写小结
  await c.post('/school/set', { up: { class: true, club: false, square: true } })
  await c.post('/reload', {})
  await s.entered('square', 1, 90_000)
  await c.post('/school/invite', { to: 11, from: RICE })
  const conversationId = await c.until('接受邀请', async () => (await c.get('/school')).conversations[0]?.conversationId)
  for (const [i, text] of ['你好呀，刚下课吗？', '灯真好看。'].entries()) {
    await c.post('/school/say', { conversationId, text })
    await c.until('回话', async () => (await s.actions('square', 'say')).length > i, 60_000)
  }
  await c.post('/school/end', { conversationId })
  await c.sleep(1_000)
  await c.post('/school/set', { up: { class: true, club: false, square: false } })
  await c.post('/school/disconnect', { where: 'square', reason: 'square_closed' })
  await c.until('写小结', async () => (await c.get('/raw')).some((r) => r.step === 'leave'), 60_000)
  await c.sleep(2_000)
  for (const text of ['广场好玩吗？', '晚上吃什么？']) await c.say('A', text)

  const raw = (await c.get('/raw')).filter((r) => r.type === 'raw')
  const rows = await c.get('/records')
  const out = { '模型请求 合计': raw.length }
  const add = (key) => (out[key] = (out[key] ?? 0) + 1)
  for (const r of raw) add(`模型请求 ${r.scene === 'main' ? '主会话' : `${r.scene} ${r.step ? `${r.step}${r.again ? ' 再问' : ''}` : '赛前'}`}`)
  // 编号每次不同，不比
  const acts = (await c.get('/actions')).map((a) => [a.activity, a.kind, a.accepted, a.text ?? null, a.bid ?? null, a.move ?? null, a.card ?? null])
  for (const place of ['class', 'club', 'square']) out[`发给学校 ${place}`] = JSON.stringify(acts.filter((a) => a[0] === place).map((a) => a.slice(1)))
  const kindOf = new Map(rows.filter((r) => r.type === 'model_request').map((r) => [r.session, r.session === chats.A.session ? '主会话' : r.sessionKind]))
  for (const kind of ['lesson:', 'game:', 'square:']) for (const [session, name] of kindOf) {
    const n = told(rows, session, 'experiences', (x) => x.startsWith(kind))
    if (n) out[`告知 ${kind.slice(0, -1)} → ${name}`] = (out[`告知 ${kind.slice(0, -1)} → ${name}`] ?? 0) + n
  }
  out['给家长的提醒'] = rows.filter((r) => r.type === 'notice').length
  return out
}

export const sameCases = [
  {
    id: '不变-一天',
    title: '上一节课、打一局、去一次广场：模型请求次数、发给学校的内容、告知次数都和基线版相同',
    packages: ['old'],
    async run(c) {
      const runs = [await day(c, 'old'), await day(c, 'old'), await day(c, 'current')]
      const keys = [...new Set(runs.flatMap(Object.keys))].sort()
      const [same, loose] = [keys.filter((k) => runs[0][k] === runs[1][k]), keys.filter((k) => runs[0][k] !== runs[1][k])]
      for (const k of keys) c.note(`${k}：基线版 ${runs[0][k] ?? 0}、${runs[1][k] ?? 0}，现在 ${runs[2][k] ?? 0}`)
      c.ok(!loose.length, '基线版两遍的每个数字都相同', loose)
      const off = same.filter((k) => runs[2][k] !== runs[0][k])
      c.ok(!off.length, '现在的和基线版相同', off.map((k) => [k, runs[0][k], runs[2][k]]))
      for (const k of ['告知 lesson → 主会话', '告知 game → 主会话', '告知 square → 主会话']) c.ok(runs[2][k] === 1, `${k} 正好 1 次`, runs[2][k])
    },
  },
]
