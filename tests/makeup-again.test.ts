// 交今天的接龙时，句子其实是前几天那一句的重交：早就写成了的不再写一遍，还没有结果的先不交，不写进今天的诗。
import { afterEach, describe, expect, it } from 'vitest'
import { chainDesk, ME, type ChainTestDesk } from './chain-desk.js'

const MIN = 60_000
const DAY = 24 * 60 * MIN
const LINE = '推窗又见满天星'
const OTHER = '踏雪归来鬓未霜'
let d: ChainTestDesk
afterEach(() => d.close())

/** 学校里写着她这一句的诗，各是哪天的。 */
const written = (text = LINE) => d.school.poems.flatMap((p) => p.lines.filter((l) => l.by === ME && l.text === text).map(() => p.date))
const open = (id: number, date: string, first: string, by = 37) => void d.school.poems.push({ id, date, topic: '晨钟', chars: 7, count: 4, lines: [{ index: 1, text: first, by, at: d.school.now, madeUpOn: null }] })
const write = (index: number, text = LINE, id?: number) => d.chain('main', { action: 'write', index, text, ...(id ? { id } : {}) })

describe('a line that was already written on an earlier day', () => {
  for (const closes of [false, true])
    for (const checked of [false, true])
      it(`is not written again after she has read today’s topic (club ${closes ? 'closes at night' : 'stays open'}, ${checked ? 'already' : 'not yet'} looked up)`, async () => {
        d = await chainDesk('2026-12-23T23:28:00')
        d.school.closes = closes
        await d.chain('main', { action: 'show' })
        d.school.fault = 'lose-reply'
        expect(await write(1)).toContain('没收到学校的准信')
        if (checked) {
          d.later(MIN)
          await d.check()
          expect(d.attempts()).toEqual([])
        }
        d.later(closes ? 8 * 60 * MIN : 33 * MIN)
        expect(await d.chain('main', { action: 'show' })).toContain('2026-12-24')
        const before = d.school.writes().length
        const again = await write(1)
        expect(again).toContain('这句已经写成：12 月 23 日的')
        expect(again).toContain(`1. ${LINE}`)
        expect(d.school.writes()).toHaveLength(before)
        expect(written()).toEqual(['2026-12-23'])
        // 没用掉今天的那一句：换一句照常交上
        await d.chain('main', { action: 'show' })
        expect(await write(1, OTHER)).toContain('交上了')
        expect(written(OTHER)).toEqual(['2026-12-24'])
      })

  it.each([['with', true], ['without', false]])('is not written into today’s poem at the same place, %s its number', async (_, withId) => {
    d = await chainDesk()
    open(50, '2026-12-23', '一夜西风落叶声')
    await d.chain('main', { action: 'show' })
    d.school.fault = 'lose-reply'
    await write(2)
    d.later(DAY)
    open(51, '2026-12-24', '寒梅数点照窗明', 41)
    // 没看过今天的题目、看过了，都一样；标点和空白不算
    for (const look of [false, true]) {
      if (look) await d.chain('main', { action: 'show' })
      expect(await write(2, ` ${LINE}。`, withId ? 51 : undefined)).toContain('这句已经写成：12 月 23 日的')
    }
    expect(written()).toEqual(['2026-12-23'])
    expect(d.school.find(51)!.lines).toHaveLength(1)
  })

  it('is told apart from the same words at another place, and from a line written more than 7 days ago', async () => {
    d = await chainDesk('2026-12-16T12:00:00')
    await d.chain('main', { action: 'show' })
    await write(1)
    // 第 7 天还算
    d.later(7 * DAY)
    await d.chain('main', { action: 'show' })
    expect(await write(1)).toContain('这句已经写成：12 月 16 日的')
    // 句序不同是新的句子
    open(60, d.school.today(), '寒梅数点照窗明')
    await d.chain('main', { action: 'show' })
    expect(await write(2)).toContain('交上了')
    d.later(DAY)
    // 第 8 天：第 1 句按新的算
    await d.chain('main', { action: 'show' })
    expect(await write(1)).toContain('交上了')
    expect(written()).toEqual(['2026-12-16', '2026-12-23', '2026-12-24'])
  })

  it('goes by the school’s date when the clock here is wrong', async () => {
    d = await chainDesk()
    await d.chain('main', { action: 'show' })
    await write(1)
    d.later(DAY)
    await d.chain('main', { action: 'show' })
    const real = d.school.now
    // 本机时间快了 9 天：学校还是 12 月 24 日
    d.skew(9 * DAY)
    expect(await write(1)).toMatch(/^这句已经写成：.*12 月 23 日的《晨钟》第 1 句/)
    expect(d.school.now).toBe(real)
    expect(written()).toEqual(['2026-12-23'])
  })

  it.each(['http-500', 'lose-reply', 'garbled', 'empty'] as const)('holds the line back when her earlier poems cannot be read (%s)', async (fault) => {
    d = await chainDesk()
    await d.chain('main', { action: 'show' })
    d.school.faultOn = /me\/clubs\/poetry\/chain\/poems$/
    d.school.fault = fault
    const text = await write(1)
    expect(text).toMatch(/^没交：这会儿查不到你以前写过的诗.*没写入，不占次数/)
    expect(d.school.writes()).toEqual([])
    expect(d.attempts()).toEqual([])
    expect(await write(1)).toContain('交上了')
  })

  it('says when the club opens while it is closed', async () => {
    d = await chainDesk('2026-12-23T23:00:00')
    d.school.closes = true
    await d.chain('main', { action: 'show' })
    d.later(40 * MIN)
    expect(await write(1)).toContain('开门时间：2026/12/24')
    expect(d.school.writes()).toEqual([])
  })
})

describe('an earlier line that has no result yet', () => {
  for (const withId of [false, true])
    for (const restart of [false, true])
      it(`is not sent into today’s poem while the first request may still arrive (${withId ? 'with' : 'without'} a number${restart ? ', after a restart' : ''})`, async () => {
        d = await chainDesk('2026-12-23T23:59:50')
        open(50, '2026-12-23', '一夜西风落叶声')
        await d.chain('main', { action: 'show' })
        d.school.fault = 'lose-request'
        await write(2)
        d.later(25_000)
        open(51, '2026-12-24', '寒梅数点照窗明', 41)
        if (restart) d.start()
        // 别的会话里交也一样
        for (const sid of ['main', 'chat-2']) {
          await d.chain(sid, { action: 'show' })
          expect(await d.chain(sid, { action: 'write', index: 2, text: LINE, ...(withId ? { id: 51 } : {}) })).toMatch(/^没交：同样的一句你在今天以前交过.*没写入，不占次数/)
        }
        expect(written()).toEqual([])
        // 先前那个请求这时才到学校
        await d.school.http.chainLine(String(ME), 50, 2, LINE, '2026-12-23', true)
        expect(await write(2)).toContain('这句已经写成：12 月 23 日的')
        expect(written()).toEqual(['2026-12-23'])
        expect(d.makeups()).toMatchObject([{ poemId: 50, madeUpOn: '2026-12-24', sid: 'main' }])
      })

  it('can be written today once the school turns out not to have it, and another line can be written at any time', async () => {
    for (const another of [false, true]) {
      d = await chainDesk('2026-12-23T23:59:50')
      await d.chain('main', { action: 'show' })
      d.school.fault = 'lose-request'
      await write(1)
      d.later(25_000)
      await d.chain('main', { action: 'show' })
      if (another) {
        expect(await write(1, OTHER)).toContain('交上了')
        expect(written(OTHER)).toEqual(['2026-12-24'])
        expect(written()).toEqual([])
        continue
      }
      expect(await write(1)).toContain('没交：同样的一句')
      d.later(MIN)
      await d.check()
      expect(await write(1)).toContain('交上了')
      expect(written()).toEqual(['2026-12-24'])
      await d.close()
    }
  })

  it('is still held back when the background check clears the record while her poems are being read', async () => {
    d = await chainDesk('2026-12-23T23:59:50')
    await d.chain('main', { action: 'show' })
    d.school.fault = 'lose-request'
    await write(1)
    d.later(25_000)
    await d.chain('main', { action: 'show' })
    d.school.onRequest = (_, path) => {
      if (path.endsWith('/me/clubs/poetry/chain/poems')) d.student.diary.chainAttempts = []
    }
    expect(await write(1)).toContain('没交：同样的一句')
    expect(written()).toEqual([])
  })
})

describe('which session the makeup is said to come from', () => {
  it('is put right when the session that handed it in first hears back first, but the other one wrote it', async () => {
    d = await chainDesk()
    for (const sid of ['main', 'chat-2']) {
      await d.owner(sid)
      await d.chain(sid, { action: 'poem', id: 12 })
    }
    // main 先交，请求在路上；chat-2 后交，先写成；main 先收到“早就写成了”，chat-2 的回复最后才到
    let first: Promise<string> | null = null
    let release = () => {}
    const arrived = new Promise<void>((r) => (release = r))
    const at = new Promise<void>((r) => {
      d.school.holdRequest = () => (r(), arrived)
    })
    first = d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })
    await at
    d.later(1_000)
    d.school.beforeReply = async () => {
      release()
      expect(await first).toContain('这句已经写成')
      expect(d.makeups()).toMatchObject([{ sid: 'main' }])
    }
    expect(await d.chain('chat-2', { action: 'write', id: 12, index: 4, text: LINE })).toContain('补写好了')
    expect(d.makeups()).toMatchObject([{ sid: 'chat-2' }])
    expect([await d.owner('main'), await d.owner('chat-2')].map((t) => t.split('补写了第 4 句').length - 1)).toEqual([1, 0])
  })
})
