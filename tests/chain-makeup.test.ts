// 往日没写完的接龙诗，补写一句：交之前读没读过、过了 0 点、关门、结果不明、来源会话。
import { afterEach, describe, expect, it } from 'vitest'
import { at, type Fault } from './chain-school.js'
import { chainDesk, ME, type ChainTestDesk } from './chain-desk.js'

const MIN = 60_000
const LINE = '推窗又见满天星'
const OTHER = '踏雪归来鬓未霜'
let d: ChainTestDesk
afterEach(() => d.close())

const poem = (id: number) => d.school.find(id)!
/** 新一天的诗里有没有她写的句子。 */
const wroteOn = (date: string) => d.school.poems.filter((p) => p.date === date).flatMap((p) => p.lines).filter((l) => l.by === ME)

describe('finding a poem and adding a line', () => {
  it('lists the poems she can still add to, shows one, and adds the line she writes', async () => {
    d = await chainDesk()
    const list = await d.chain('main', { action: 'unfinished' })
    expect(list).toContain('《秋夜》（7 言绝句，2026-12-01，没写完，停在第 3 句）（诗的编号 12）')
    expect(list).toContain('还差 1 句。下一句是第 4 句（共 4 句），要 7 个字。')
    expect(list).toContain('1. 一夜西风落叶声，（阿杰家的小鱼 #0037）')
    expect(list.indexOf('《秋夜》')).toBeLessThan(list.indexOf('《江雪》'))
    const one = await d.chain('main', { action: 'poem', id: 12 })
    expect(one).toContain('还没写完的诗')
    const done = await d.chain('main', { action: 'write', id: 12, index: 4, text: `${LINE}。` })
    expect(done).toContain('补写好了：12 月 1 日的《秋夜》第 4 句')
    expect(done).toContain(`4. ${LINE}。（合成家长家的小鱼 #0032，补写于 12 月 23 日）`)
    expect(done).toContain('下次能补是 2026/12/24')
    expect(d.school.writes().map((c) => c.body)).toEqual([{ poemId: 12, index: 4, text: LINE, date: '2026-12-01', makeup: true }])
    expect(d.makeups()).toMatchObject([{ poemId: 12, index: 4, text: LINE, sid: 'main', madeUpOn: '2026-12-23' }])
    expect(d.attempts()).toEqual([])
    // 今天补写过了：诗照样看得到，写明今天不能再补
    expect(await d.chain('main', { action: 'unfinished' })).toContain('你今天已经补写过一句了，今天不能再补，2026/12/24')
    expect(await d.chain('main', { action: 'write', id: 13, index: 2, text: '梅边月未圆' })).toContain('没交上：你今天已经补写过一句了')
    // 当天的接龙各算各的
    await d.chain('main', { action: 'show' })
    expect(await d.chain('main', { action: 'write', index: 1, text: OTHER })).toContain('交上了')
  })

  it('pages through more than 20 poems without repeating or missing one', async () => {
    d = await chainDesk()
    for (let i = 0; i < 25; i++) d.school.poems.push({ id: 100 + i, date: `2026-11-${String(i + 1).padStart(2, '0')}`, topic: `题目${i}号`, chars: 5, count: 4, lines: [{ index: 1, text: '空山新雨后', by: 37, at: at('2026-11-30T12:00:00'), madeUpOn: null }] })
    const ids: string[] = []
    let cursor: string | undefined
    for (let page = 0; page < 3; page++) {
      const text = await d.chain('main', { action: 'unfinished', ...(cursor ? { cursor } : {}) })
      ids.push(...[...text.matchAll(/诗的编号 (\d+)/g)].map((m) => m[1]!))
      cursor = /cursor=(\S+)/.exec(text)?.[1]
      if (!cursor) break
    }
    expect(ids).toHaveLength(27)
    expect(new Set(ids).size).toBe(27)
  })

  it('says the school cannot do it yet when the school is older, and today’s chain still works', async () => {
    d = await chainDesk()
    d.school.old = true
    expect(await d.chain('main', { action: 'unfinished' })).toContain('学校现在还不能补写往日的诗')
    // 单首退回公开的接口
    expect(await d.chain('main', { action: 'poem', id: 12 })).toContain('一夜西风落叶声')
    expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })).toContain('学校现在还不能补写往日的诗')
    await d.chain('main', { action: 'show' })
    expect(await d.chain('main', { action: 'write', index: 1, text: LINE })).toContain('交上了')
    expect(poem(12).lines).toHaveLength(3)
  })

  it('gives the reason and the time when the school refuses, and writes nothing', async () => {
    d = await chainDesk()
    await d.chain('main', { action: 'unfinished' })
    expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: '太短了' })).toContain('第 4 句要 7 个字')
    // 不是汉字的不能悄悄去掉再交
    expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: `${LINE}ok` })).toContain('第 4 句要 7 个字')
    d.school.add(13, '梅边月未圆', ME)
    expect(await d.chain('main', { action: 'write', id: 13, index: 3, text: '山空鸟不鸣' })).toContain('没交：')
    expect(await d.chain('main', { action: 'write', id: 13, index: 3, text: '山空鸟不鸣' })).toContain('你参加过 12 月 3 日那天的接龙')
    expect(await d.chain('main', { action: 'write', id: 0, index: 4, text: LINE })).toContain('id 要填诗的编号')
    expect(await d.chain('main', { action: 'write', id: 999, index: 4, text: LINE })).toContain('没有诗的编号是 999 的诗')
    expect(d.attempts()).toEqual([])
    expect(d.makeups()).toEqual([])
  })
})

describe('reading before writing', () => {
  it('needs the poem read in the session that hands in the line', async () => {
    d = await chainDesk()
    await d.chain('main', { action: 'unfinished' })
    const blind = await d.chain('other', { action: 'write', id: 12, index: 4, text: LINE })
    expect(blind).toContain('没交：要先在这个会话里看过这首诗的前文')
    expect(blind).toContain('3. 远山不语灯初暗，')
    expect(d.school.writes()).toEqual([])
    expect(await d.chain('other', { action: 'write', id: 12, index: 4, text: LINE })).toContain('补写好了')
  })

  it('refuses a line sent in the same answer as the reading, for today’s poem and an earlier one', async () => {
    d = await chainDesk()
    await d.chain('main', { action: 'show' })
    d.step('other')
    await d.chain('other', { action: 'show' }, { same: true })
    expect(await d.chain('other', { action: 'write', index: 1, text: LINE }, { same: true })).toContain('没交：交之前要先看前文和题目')
    await d.chain('other', { action: 'poem', id: 12 }, { same: true })
    expect(await d.chain('other', { action: 'write', id: 12, index: 4, text: LINE }, { same: true })).toContain('没交：')
    expect(d.school.writes()).toEqual([])
    // 下一次回答里再交就行；又看了一遍、没有变，也不用等
    await d.chain('other', { action: 'poem', id: 12 })
    expect(await d.chain('other', { action: 'write', id: 12, index: 4, text: LINE }, { same: true })).toContain('补写好了')
  })

  it('does not count a reading that timed out or was cancelled', async () => {
    d = await chainDesk()
    await d.chain('main', { action: 'unfinished' }, { failed: true })
    expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })).toContain('没交：')
    expect(d.school.writes()).toEqual([])
  })

  it('shows the newest poem when someone else wrote that line first', async () => {
    d = await chainDesk()
    await d.chain('main', { action: 'unfinished' })
    d.school.add(13, '梅边月未圆', 41, '2026-12-23')
    const text = await d.chain('main', { action: 'write', id: 13, index: 2, text: '山空鸟不鸣' })
    expect(text).toContain('没交上：这一句刚被别人写了')
    expect(text).toContain('2. 梅边月未圆。')
    expect(poem(13).lines).toHaveLength(2)
    expect(await d.chain('main', { action: 'write', id: 13, index: 3, text: '山空鸟不鸣' })).toContain('补写好了')
  })

  it('refuses a subagent without contacting the school', async () => {
    d = await chainDesk()
    await d.chain('sub', { action: 'unfinished' }, { subagent: true })
    await d.chain('sub', { action: 'show' }, { subagent: true })
    const before = d.school.calls.length
    for (const args of [{ id: 12, index: 4 }, { index: 1 }]) expect(await d.chain('sub', { action: 'write', text: LINE, ...args }, { subagent: true })).toContain('不能让子智能体代交')
    expect(d.school.calls).toHaveLength(before)
    expect(d.school.claims()).toBe(0)
  })

  it('with calls made by code, counts a poem as read only when the outer result shows its topic and every line', async () => {
    d = await chainDesk()
    await d.chain('main', { action: 'unfinished' }, { outer: '一共 2 首。' })
    expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE }, { outer: '好了' })).toContain('没交：')
    await d.chain('main', { action: 'poem', id: 12 }, { outer: (t) => t.replace('半窗凉月照人清', '……') })
    expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE }, { outer: '好了' })).toContain('没交：')
    // 看和交在同一段代码里
    d.step('main')
    await d.chain('main', { action: 'poem', id: 12 }, { same: true, outer: '' })
    expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE }, { same: true, outer: '' })).toContain('没交：')
    expect(d.school.writes()).toEqual([])
    await d.chain('main', { action: 'poem', id: 12 }, { outer: (t) => JSON.stringify({ result: t }) })
    expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE }, { outer: '好了' })).toContain('补写好了')
    expect(d.school.claims()).toBe(0)
  })
})

describe('midnight and closing time', () => {
  it('counts an earlier poem read at 23:59 and handed in after midnight as made up on the new day, when the club stays open', async () => {
    d = await chainDesk('2026-12-23T23:59:00')
    await d.chain('main', { action: 'poem', id: 12 })
    d.later(2 * MIN)
    expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })).toContain('补写于 12 月 24 日')
    expect(poem(12).lines[3]).toMatchObject({ by: ME, madeUpOn: '2026-12-24' })
    expect(wroteOn('2026-12-24')).toEqual([])
  })

  it('refuses while the club is closed, says when it opens, and takes the line in the morning', async () => {
    d = await chainDesk('2026-12-23T23:20:00')
    d.school.closes = true
    await d.chain('main', { action: 'poem', id: 12 })
    for (const later of [39 * MIN, 2 * MIN]) {
      d.later(later) // 23:59、第二天 00:01
      const text = await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })
      expect(text).toContain('没办成')
      expect(text).toContain('开门时间：2026/12/24')
      expect(d.attempts()).toEqual([])
    }
    // 没看过的会话也一样，不去公开的接口看
    expect(await d.chain('other', { action: 'write', id: 12, index: 4, text: LINE })).toContain('开门时间')
    expect(d.school.calls.some((c) => c.path.startsWith('/v1/clubs/'))).toBe(false)
    d.later(7 * 60 * MIN)
    expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })).toContain('补写于 12 月 24 日')
    expect(wroteOn('2026-12-24')).toEqual([])
  })

  for (const closes of [false, true]) {
    it(`never writes a line meant for yesterday’s poem into the new day, when the club ${closes ? 'closes at night' : 'stays open'}`, async () => {
      const night = async (setup: () => void) => {
        d = await chainDesk(closes ? '2026-12-23T23:28:00' : '2026-12-23T23:59:00')
        d.school.closes = closes
        setup()
        await d.chain('main', { action: 'show' })
        d.later(closes ? 7 * 60 * MIN + 35 * MIN : 2 * MIN)
      }
      // 昨天有人开写了：按补写交到昨天那首
      await night(() => d.school.poems.push({ id: 20, date: '2026-12-23', topic: '晨钟', chars: 7, count: 4, lines: [{ index: 1, text: OTHER, by: 37, at: d.school.now, madeUpOn: null }] }))
      expect(await d.chain('main', { action: 'write', index: 2, text: LINE })).toContain('补写好了：12 月 23 日的')
      expect(poem(20).lines[1]).toMatchObject({ by: ME, madeUpOn: '2026-12-24' })
      expect(wroteOn('2026-12-24')).toEqual([])
      await d.close()
      // 昨天还没人开写：不交，给今天的题目
      await night(() => {})
      const text = await d.chain('main', { action: 'write', index: 1, text: LINE })
      expect(text).toContain('没交：过了 0 点，换了新的题目，12 月 23 日的诗不能再新开了')
      expect(d.school.writes()).toEqual([])
      expect(wroteOn('2026-12-24')).toEqual([])
    })
  }

  it('does not write into the new day when midnight falls between looking at the poem and handing in', async () => {
    for (const started of [true, false]) {
      d = await chainDesk('2026-12-23T23:59:59')
      if (started) d.school.poems.push({ id: 20, date: '2026-12-23', topic: '晨钟', chars: 7, count: 4, lines: [{ index: 1, text: OTHER, by: 37, at: d.school.now, madeUpOn: null }] })
      await d.chain('main', { action: 'show' })
      // 另一个会话正好在中间看了新一天的题目
      d.school.onRequest = (method) => {
        if (method === 'POST') d.later(2_000)
      }
      const text = await d.chain('main', { action: 'write', index: started ? 2 : 1, text: LINE })
      expect(text).toContain(started ? '补写好了' : '没交：过了 0 点')
      expect(d.makeups()).toHaveLength(started ? 1 : 0)
      expect(wroteOn('2026-12-24')).toEqual([])
      if (started) await d.close()
    }
  })

  it('does not hand in a new first line after midnight to an older school either', async () => {
    d = await chainDesk('2026-12-23T23:59:00')
    d.school.old = true
    await d.chain('main', { action: 'show' })
    d.later(2 * MIN)
    expect(await d.chain('main', { action: 'write', index: 1, text: LINE })).toContain('没交：过了 0 点')
    expect(d.school.writes()).toEqual([])
  })
})

describe('when the plugin does not know whether the line was written', () => {
  it.each(['author', 'text', 'date', 'poem', 'index', 'madeUpOn'])('keeps a mismatched %s pending until it can verify the line after restart', async (field) => {
    d = await chainDesk()
    await d.chain('main', { action: 'poem', id: 12 })
    const send = d.school.http.chainLine
    d.school.http.chainLine = async (...args) => {
      const reply = await send(...args)
      if (!('makeup' in reply)) throw new Error('expected makeup')
      const m = reply.makeup
      const last = m.poem.lines.at(-1)!
      if (field === 'author') last.student.studentId = 37
      if (field === 'text') last.text = OTHER
      if (field === 'date') m.poem.date = '2026-11-30'
      if (field === 'poem') m.poem.id = 13
      if (field === 'index') m.index = 3
      if (field === 'madeUpOn') last.madeUpOn = null
      return reply
    }
    expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })).toContain('没收到学校的准信')
    expect(d.makeups()).toEqual([])
    d.start()
    expect(d.attempts()).toHaveLength(1)
    d.later(MIN)
    await d.check()
    expect(d.makeups()).toMatchObject([{ poemId: 12, text: LINE, sid: 'main' }])
    expect(d.school.writes()).toHaveLength(1)
  })

  it('cannot turn an unsaved daytime attempt into a makeup when the request crosses midnight', async () => {
    d = await chainDesk('2026-12-23T23:59:59')
    d.school.poems.push({ id: 20, date: '2026-12-23', topic: '晨钟', chars: 7, count: 4, lines: [{ index: 1, text: OTHER, by: 37, at: d.school.now, madeUpOn: null }] })
    await d.chain('main', { action: 'show' })
    ;(d.app.school as unknown as { host: { store: { save: () => boolean } } }).host.store.save = () => false
    d.school.onRequest = (method) => { if (method === 'POST') d.later(2_000) }
    expect(await d.chain('main', { action: 'write', index: 2, text: LINE })).toContain('没交：过了 0 点')
    expect(poem(20).lines).toHaveLength(1)
    expect(d.makeups()).toEqual([])
  })

  const lost: [Fault, boolean][] = [['lose-request', false], ['lose-reply', true], ['cut-reply', true], ['garbled', true], ['empty', true], ['http-500', false], ['http-502-coded', false], ['http-418-bare', false]]
  for (const [fault, reached] of lost) {
    it(`keeps the line after "${fault}", checks one minute later and never sends it again by itself`, async () => {
      d = await chainDesk()
      await d.chain('main', { action: 'poem', id: 12 })
      d.school.fault = fault
      expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })).toContain('没收到学校的准信')
      expect(d.attempts()).toMatchObject([{ poemId: 12, index: 4, text: LINE, sid: 'main' }])
      const sent = d.school.writes().length
      const asked = d.school.calls.length
      d.later(59_000)
      await d.check()
      expect(d.school.calls).toHaveLength(asked)
      d.later(1_000)
      await d.check()
      expect(d.attempts()).toEqual([])
      expect(d.makeups()).toHaveLength(reached ? 1 : 0)
      expect(d.school.writes()).toHaveLength(sent)
      if (reached) {
        // 重交同一句：早就写成了，不多写
        const again = await d.chain('main', { action: 'write', id: 12, index: 4, text: `${LINE}！` })
        expect(again).toContain('这句已经写成')
        expect(again).toContain(`4. ${LINE}。`)
        expect(poem(12).lines).toHaveLength(4)
        expect(d.makeups()[0]).toMatchObject({ sid: 'main' })
      } else expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })).toContain('补写好了')
    })
  }

  it('a refusal removes only that attempt: the lost one stays while the club is closed, and is found in the morning', async () => {
    d = await chainDesk('2026-12-23T23:29:00')
    d.school.closes = true
    await d.chain('main', { action: 'poem', id: 12 })
    await d.chain('other', { action: 'poem', id: 12 })
    d.school.fault = 'lose-reply'
    await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })
    d.later(2 * MIN)
    expect(await d.chain('other', { action: 'write', id: 12, index: 4, text: LINE })).toContain('开门时间：2026/12/24')
    expect(d.attempts()).toMatchObject([{ sid: 'main' }])
    await d.check()
    expect(d.attempts()).toHaveLength(1)
    d.later(8 * 60 * MIN)
    // 开门后重交：早就写成了，日期还是第一次写成的那天
    const again = await d.chain('other', { action: 'write', id: 12, index: 4, text: LINE })
    expect(again).toContain('补写于 12 月 23 日')
    expect(d.makeups()).toMatchObject([{ sid: 'main', madeUpOn: '2026-12-23' }])
    expect(d.attempts()).toEqual([])
  })

  it('still knows about the line after the plugin restarts, and tells her it was written', async () => {
    d = await chainDesk()
    await d.chain('main', { action: 'poem', id: 12 })
    d.school.fault = 'lose-reply'
    await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })
    d.start()
    expect(d.attempts()).toHaveLength(1)
    // 过了 0 点以后重交，没有重新看过
    d.later(13 * 60 * MIN)
    expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })).toContain('这句已经写成')
    expect(d.makeups()).toMatchObject([{ sid: 'main', madeUpOn: '2026-12-23' }])
    d.start()
    expect(d.attempts()).toEqual([])
    expect(d.makeups()).toHaveLength(1)
  })

  it('finds a line of the daily chain written the day before, with and without a local record', async () => {
    for (const keep of [true, false]) {
      d = await chainDesk()
      await d.chain('main', { action: 'show' })
      if (keep) d.school.fault = 'lose-reply'
      await d.chain('main', { action: 'write', index: 1, text: LINE })
      expect(d.attempts()).toHaveLength(keep ? 1 : 0)
      d.start()
      d.later(24 * 60 * MIN)
      // 重启后没看过、也没有编号：按待确认里的日期查，没有记录就看她写过的诗
      const text = await d.chain('main', { action: 'write', index: 1, text: LINE })
      expect(text).toContain('这句已经写成：12 月 23 日的')
      expect(text).toContain('当天写的')
      // 当天写的不是补写，不算经历
      expect(d.makeups()).toEqual([])
      expect(wroteOn('2026-12-24')).toEqual([])
      if (keep) await d.close()
    }
  })

  it('checks a lost line of today’s open poem with the daily chain, and reads an empty list as "not written"', async () => {
    d = await chainDesk()
    d.school.poems.push({ id: 20, date: '2026-12-23', topic: '晨钟', chars: 7, count: 4, lines: [{ index: 1, text: OTHER, by: 37, at: d.school.now, madeUpOn: null }] })
    await d.chain('main', { action: 'show' })
    d.school.fault = 'lose-reply'
    await d.chain('main', { action: 'write', index: 2, text: LINE })
    d.later(MIN)
    await d.check()
    expect(d.attempts()).toEqual([])
    expect(d.school.calls.at(-1)!.path).toBe('/v1/me/clubs/poetry/chain')
    await d.close()
    d = await chainDesk()
    await d.chain('main', { action: 'show' })
    d.school.fault = 'lose-request'
    await d.chain('main', { action: 'write', index: 1, text: LINE })
    d.later(MIN)
    await d.check()
    expect(d.attempts()).toEqual([])
  })

  it('keeps a line it cannot check, and gives up after 7 days', async () => {
    d = await chainDesk()
    await d.chain('main', { action: 'poem', id: 12 })
    d.school.fault = 'lose-reply'
    await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })
    d.school.faultOn = /poems\/12$/
    for (const fault of ['http-500', 'lose-reply', 'garbled'] as const) {
      d.later(6 * MIN)
      d.school.fault = fault
      await d.check()
      expect(d.attempts()).toHaveLength(1)
    }
    d.later(7 * 24 * 60 * MIN)
    d.school.fault = 'http-500'
    await d.check()
    expect(d.attempts()).toEqual([])
    expect(d.makeups()).toEqual([])
  })

  it('does not hand in a made-up line when the record cannot be saved, but today’s chain goes on', async () => {
    d = await chainDesk()
    await d.chain('main', { action: 'poem', id: 12 })
    await d.chain('main', { action: 'show' })
    ;(d.app.school as unknown as { host: { store: { save: () => boolean } } }).host.store.save = () => false
    expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })).toContain('存不了档')
    expect(d.school.writes()).toEqual([])
    expect(d.attempts()).toEqual([])
    expect(await d.chain('main', { action: 'write', index: 1, text: LINE })).toContain('交上了')
  })
})

describe('which session wrote it, and telling the others', () => {
  const told = (text: string) => text.split('补写了第 4 句').length - 1

  it('tells every other session once, never the one that wrote it, also after a restart', async () => {
    d = await chainDesk()
    for (const sid of ['main', 'chat-2', 'chat-3']) await d.owner(sid)
    d.later(MIN)
    await d.chain('main', { action: 'poem', id: 12 })
    await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })
    const first = await d.owner('chat-2')
    expect(first).toContain(`12 月 23 日，你在古诗词社给 12 月 1 日的接龙诗《秋夜》补写了第 4 句：“${LINE}”。`)
    // 不写同学的名字和句子
    expect(first).not.toMatch(/#0037|#0041|一夜西风|半窗凉月|远山不语/)
    d.start()
    const later = [await d.owner('main'), await d.owner('chat-2'), await d.owner('chat-3'), await d.aware('class', 'class-1'), await d.aware('club', 'club-1'), await d.aware('square', 'square-1')]
    expect(later.map(told)).toEqual([0, 0, 1, 1, 1, 1])
    d.later(MIN)
    d.start()
    const again = [await d.owner('main'), await d.owner('chat-2'), await d.owner('chat-3'), await d.aware('class', 'class-1'), await d.aware('club', 'club-1'), await d.aware('square', 'square-1')]
    expect(again.map(told)).toEqual([0, 0, 0, 0, 0, 0])
    // 说过以后才新开的私聊：不主动说，用工具查得到
    d.later(MIN)
    expect(told(await d.owner('chat-new'))).toBe(0)
    expect(d.app.school.recall('chat-new', { scope: 'recent' })).toContain(LINE)
    expect(await d.chain('chat-new', { action: 'poems' })).toContain(`${LINE}。（合成家长家的小鱼 #0032，补写于 12 月 23 日）`)
  })

  it('does not bring it up after 7 days, but she can still look it up', async () => {
    d = await chainDesk()
    await d.owner('chat-2')
    await d.chain('main', { action: 'poem', id: 12 })
    await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })
    d.later(8 * 24 * 60 * MIN)
    expect(told(await d.owner('chat-2'))).toBe(0)
    expect(d.app.school.recall('chat-2', { scope: 'day', date: '2026-12-23' })).toContain(LINE)
    // 过了年写明年份
    d.later(3 * 24 * 60 * MIN)
    expect(d.app.school.recall('chat-2', { scope: 'recent' })).toContain('2026 年 12 月 23 日，你在古诗词社给 2026 年 12 月 1 日的接龙诗')
  })

  it('with the same line from two sessions, the one the school says wrote it is the source, whichever reply comes first', async () => {
    d = await chainDesk()
    for (const sid of ['main', 'chat-2', 'chat-3']) {
      await d.owner(sid)
      await d.chain(sid, { action: 'poem', id: 12 })
    }
    d.later(MIN)
    // main 的请求先写成；它的回复回来以前，chat-2 交了同样的一句
    let second = ''
    d.school.beforeReply = async () => {
      second = await d.chain('chat-2', { action: 'write', id: 12, index: 4, text: LINE })
    }
    expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })).toContain('补写好了')
    expect(second).toContain('这句已经写成')
    expect(d.makeups()).toMatchObject([{ sid: 'main' }])
    expect([await d.owner('main'), await d.owner('chat-2'), await d.owner('chat-3')].map(told)).toEqual([0, 1, 1])
    expect(poem(12).lines).toHaveLength(4)
  })

  it('with different lines from two sessions, the line that was written decides', async () => {
    d = await chainDesk()
    for (const sid of ['main', 'chat-2', 'chat-3']) {
      await d.owner(sid)
      await d.chain(sid, { action: 'poem', id: 12 })
    }
    // chat-2 的请求没送到，先记着；main 写成的是另一句，回复丢了
    d.school.fault = 'lose-request'
    await d.chain('chat-2', { action: 'write', id: 12, index: 4, text: OTHER })
    d.later(1_000)
    d.school.fault = 'lose-reply'
    await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })
    d.later(MIN)
    await d.check()
    expect(d.makeups()).toMatchObject([{ sid: 'main', text: LINE }])
    expect(d.attempts()).toEqual([])
    expect([await d.owner('main'), await d.owner('chat-2'), await d.owner('chat-3')].map(told)).toEqual([0, 1, 1])
    // 换一句再交：不是重交，给最新的诗
    expect(await d.chain('chat-2', { action: 'write', id: 12, index: 4, text: OTHER })).toContain('没交上')
  })

  it('corrects the source when the first request never arrived and a later one wrote the line', async () => {
    d = await chainDesk()
    for (const sid of ['main', 'chat-2']) {
      await d.owner(sid)
      await d.chain(sid, { action: 'poem', id: 12 })
    }
    d.school.fault = 'lose-request'
    await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })
    expect(await d.chain('chat-2', { action: 'write', id: 12, index: 4, text: LINE })).toContain('补写好了')
    expect(d.makeups()).toMatchObject([{ sid: 'chat-2' }])
    expect([await d.owner('main'), await d.owner('chat-2')].map(told)).toEqual([1, 0])
  })
})

describe('names', () => {
  it('writes one number after each classmate in everything she is shown', async () => {
    d = await chainDesk()
    d.school.poems.push({ id: 14, date: '2026-12-05', topic: '寒江', chars: 7, count: 4, lines: [{ index: 1, text: '北风吹雪打窗棂', by: 41, at: at('2026-12-05T12:00:00'), madeUpOn: '2026-12-20' }] })
    const shown = [
      await d.chain('main', { action: 'unfinished' }),
      await d.chain('main', { action: 'poem', id: 14 }),
      await d.chain('main', { action: 'show' }),
      await d.chain('other', { action: 'write', id: 12, index: 4, text: LINE }),
      await d.chain('other', { action: 'write', id: 12, index: 4, text: LINE }),
      await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE }),
      await d.chain('main', { action: 'poems' }),
      await d.owner('main'),
    ].join('\n')
    expect(shown).not.toMatch(/#\d{4,}[^\n]{0,3}#\d/)
    for (const name of ['阿杰家的小鱼', '林家的豆豆', '合成家长家的小鱼']) {
      const all = shown.split(name).length - 1
      expect(all).toBeGreaterThan(0)
      expect(shown.match(new RegExp(`${name} #\\d{4}(?!\\d)`, 'g'))).toHaveLength(all)
    }
  })
})
