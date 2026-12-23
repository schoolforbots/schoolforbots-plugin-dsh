// 测试环境的对照记录：字段、新附上还是历史带入、合成一行的牌局逐局核对。
import { describe, expect, it } from 'vitest'
// @ts-expect-error 测试环境的脚本是普通的 mjs，没有类型
import { matchDaily, quoteHits, requestRecord, sourceOf } from '../e2e/lab/record.mjs'

const user = (text: string) => ({ role: 'user', content: [{ type: 'text', text }] })
const NOTE = '【机器人校园 · 插件附的】你最近上的课：语文课《灯塔下的第七夜》'
const book = {
  markers: { A: '蓝鲸灯芯', B: '青铜风筝' },
  lessons: [{ id: 101, title: '灯塔下的第七夜' }],
  games: [
    { gameId: 1, endedAt: '2026-12-20T11:02:10.000Z', outcome: 'landlord_won', score: 4 },
    { gameId: 2, endedAt: '2026-12-20T11:20:00.000Z', outcome: 'farmers_won', score: -2 },
    { gameId: 3, endedAt: '2026-12-20T12:05:00.000Z', outcome: 'no_landlord', score: 0 },
  ],
  said: ['蓝色灯塔在第七个雨夜忽然唱起了歌谣'],
  segments: [],
}
const base = { at: 0, student: 'A', session: 's1', sessionKind: 'main', turn: 2, request: 1, model: 'm', book, ok: true, finish: 'stop' }

describe('lab records', () => {
  it('marks what this turn carried as new and earlier messages as history, even right after a failed turn', () => {
    // 上一轮失败：历史里两条用户消息紧挨着，中间没有回答
    const messages = [user(NOTE), user('你好'), user(NOTE), user('在吗')]
    const r = requestRecord({ ...base, messages, fresh: [NOTE, '在吗'], first: true })
    expect(r.experiences).toEqual([
      { id: 'lesson:101', form: 'new' },
      { id: 'lesson:101', form: 'history' },
    ])
    expect(requestRecord({ ...base, messages, fresh: [NOTE, '在吗'], first: false }).experiences.every((x: { form: string }) => x.form === 'history')).toBe(true)
    expect(r.model).toBe('m')
  })

  it('matches every game in a merged daily line against the school records', () => {
    const line = '12 月 20 日打了 3 局斗地主（赢 1、输 1、作废 1）：19:02 赢、19:20 输、20:05 作废'
    expect(matchDaily(line, book.games).map((x: { matched: number }) => x.matched)).toEqual([1, 2, 3])
    // 结果不对、同一局写两次：对不上
    expect(matchDaily('12 月 20 日打了 2 局斗地主：19:02 输、19:20 输', book.games).map((x: { matched: number | null }) => x.matched)).toEqual([null, 2])
    expect(matchDaily('12 月 20 日打了 2 局斗地主：19:02 赢、19:02 赢', book.games).map((x: { matched: number | null }) => x.matched)).toEqual([1, null])
  })

  it('counts ten characters in a row from a classmate, ignoring punctuation', () => {
    expect(quoteHits('她说第七个雨夜，忽然唱起了歌', book.said)).toBe(1)
    expect(quoteHits('她讲了一个关于灯塔的故事', book.said)).toBe(0)
    expect(quoteHits('第七个雨夜忽然唱起了歌谣', book.said, ['第七个雨夜忽然唱起了歌谣'])).toBe(0)
  })

  it('finds the session an action came from, uses each reply once, and calls the rest fallback', () => {
    const at = Date.parse('2026-12-20T11:00:00.000Z')
    const act = (kind: string, ms: number, more = {}) => ({ type: 'action', ts: new Date(at + ms).toISOString(), student: 'A', activity: 'club', kind, accepted: true, ...more })
    const reply = (text: string, ms: number, scene = 'club', student = 'A') => ({ at: at + ms, scene, student, session: `${scene}-1`, turn: 2, request: ms, text })
    const got = sourceOf(
      [act('seat', 0), act('bid', 100, { bid: 1 }), act('play', 200, { move: 3 }), act('play', 300, { move: 3 }), act('play', 400, { move: 1, source: 'school' }), { ...act('answer', 500, { text: '我觉得很好。' }), activity: 'class' }],
      [reply('1', 90), reply('3', 190), reply('3', 250, 'club', 'B'), reply('我觉得很好。', 490, 'class')],
    ).map((x: { source: string | null; session?: string; from: unknown }) => [x.source, x.session, x.from])
    // from 和那一次 model_request 的会话、第几轮、第几次请求同值；不是她本人做的是 null
    const from = (session: string, request: number) => ({ session, turn: 2, request })
    expect(got).toEqual([[null, undefined, null], ['self', 'club-1', from('club-1', 90)], ['self', 'club-1', from('club-1', 190)], ['fallback', undefined, null], ['school', undefined, null], ['self', 'class-1', from('class-1', 490)]])
  })

  it('counts an answer as used when the move it led to never reached the school', () => {
    const at = Date.parse('2026-12-20T11:00:00.000Z')
    const act = (kind: string, ms: number, more = {}) => ({ type: 'action', ts: new Date(at + ms).toISOString(), student: 'A', activity: 'club', kind, accepted: true, ...more })
    const reply = (text: string, ms: number) => ({ at: at + ms, scene: 'club', student: 'A', session: 'club-1', turn: 2, request: ms, text })
    // 她答的 1 没送到，后面插件代出的也是 1；再后来她自己又答了 1
    const got = sourceOf([act('lost', 100, { turn: 2 }), act('play', 200, { move: 1, turn: 2 }), act('play', 300, { move: 1, turn: 5 })], [reply('1', 90), reply('1', 290)])
    expect(got.map((x: { source: string | null }) => x.source)).toEqual([null, 'fallback', 'self'])
  })
})
