import { afterEach, describe, expect, it } from 'vitest'
import { chainDesk, ME, type ChainTestDesk } from './chain-desk.js'

const MIN = 60_000
const LINE = '推窗又见满天星'
const ROOT = '/v1/me/clubs/poetry/chain'
let d: ChainTestDesk
afterEach(() => d.close())

const checks = () => d.school.requests.filter((x) => x.check !== null)
const check = (suffix: string) => ({ method: 'GET', path: ROOT + suffix, check: '1', student: String(ME) })

async function loseReply() {
  await d.chain('main', { action: 'poem', id: 12 })
  d.school.fault = 'lose-reply'
  expect(await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE })).toContain('没收到学校的准信')
}

describe('automatic chain checks and activity presence', () => {
  it('checks a lost reply after restart with only a marked read and no second submission', async () => {
    d = await chainDesk()
    await loseReply()
    d.start()
    d.later(MIN - 1)
    await d.check()
    expect(checks()).toEqual([])
    d.later(1)
    await Promise.all([d.check(), d.check()])
    expect(checks()).toMatchObject([check('/poems/12')])
    expect(d.makeups()).toMatchObject([{ poemId: 12, sid: 'main' }])
    d.start()
    d.later(6 * MIN)
    await d.check()
    expect(checks()).toHaveLength(1)
    expect(d.school.writes()).toHaveLength(1)
  })

  it('marks the detail and the fallback to the open poem even on an older school', async () => {
    d = await chainDesk()
    d.school.old = true
    d.school.poems.push({ id: 20, date: d.school.today(), topic: '晨钟', chars: 7, count: 4, lines: [] })
    d.school.add(20, '踏雪归来鬓未霜', 37)
    await d.chain('main', { action: 'show' })
    d.school.fault = 'lose-reply'
    await d.chain('main', { action: 'write', index: 2, text: LINE })
    d.later(MIN)
    await d.check()
    expect(checks()).toMatchObject([check('/poems/20'), check('')])
    expect(d.attempts()).toEqual([])
    expect(d.school.writes()).toHaveLength(1)
  })

  it('keeps the original date and the check header on every page when a first line had no poem id', async () => {
    d = await chainDesk()
    await d.chain('main', { action: 'show' })
    d.school.fault = 'lose-request'
    await d.chain('main', { action: 'write', index: 1, text: LINE })
    expect(d.attempts()).toMatchObject([{ poemId: null }])
    const date = d.school.today()
    d.school.nextBefore = 20
    d.later(MIN)
    await d.check()
    expect(checks()).toMatchObject([check(''), check('/poems?date=' + date), check('/poems?date=' + date + '&before=20')])
    expect(d.attempts()).toEqual([])
    expect(d.school.writes()).toEqual([])
  })

  it.each(['unavailable', 'repeated cursor'])('retains the attempt on an incomplete second page (%s)', async (problem) => {
    d = await chainDesk()
    await d.chain('main', { action: 'show' })
    d.school.fault = 'lose-request'
    await d.chain('main', { action: 'write', index: 1, text: LINE })
    d.school.nextBefore = 20
    d.school.faultOn = /chain\/poems$/
    let pages = 0
    d.school.onRequest = (_, path) => {
      if (path !== ROOT + '/poems') return
      if (++pages === 2 && problem === 'unavailable') d.school.fault = 'http-500'
      if (pages === 2 && problem === 'repeated cursor') d.school.repeatCursor = true
    }
    d.later(MIN)
    await d.check()
    expect(d.attempts()).toHaveLength(1)
    expect(checks()).toHaveLength(3)
    d.school.repeatCursor = false
    d.start()
    d.later(5 * MIN)
    await d.check()
    expect(d.attempts()).toEqual([])
    expect(checks()).toHaveLength(6)
    expect(d.school.requests.filter((x) => x.method === 'POST' && x.path === ROOT + '/lines')).toHaveLength(1)
  })

  it('does not leak the marker to a concurrent manual read of the same poem', async () => {
    d = await chainDesk()
    await loseReply()
    d.later(MIN)
    const start = d.school.requests.length
    await Promise.all([d.check(), d.chain('other', { action: 'poem', id: 12 })])
    const reads = d.school.requests.slice(start).filter((x) => x.path === ROOT + '/poems/12')
    expect(reads).toHaveLength(2)
    expect(reads.map((x) => x.check)).toEqual(expect.arrayContaining(['1', null]))
  })

  it('preserves the check interval and expiry after failed or undelivered checks', async () => {
    d = await chainDesk()
    await loseReply()
    d.school.faultOn = /poems\/12$/
    for (const fault of ['http-500', 'lose-request', 'http-500'] as const) {
      d.later(MIN)
      d.school.fault = fault
      await d.check()
      const n = checks().length
      d.later(4 * MIN)
      await d.check()
      expect(checks()).toHaveLength(n)
      expect(d.attempts()).toHaveLength(1)
    }
    d.later(7 * 24 * 60 * MIN)
    d.school.fault = 'http-500'
    await d.check()
    expect(checks()).toMatchObject(Array(4).fill(check('/poems/12')))
    expect(d.attempts()).toEqual([])
    expect(d.school.writes()).toHaveLength(1)
    expect(d.makeups()).toEqual([])
  })

  it('never marks a manual read, tool preflight, write, reminder or other activity', async () => {
    d = await chainDesk()
    const extra = { check: true, chainCheck: true, headers: { 'X-School-Chain-Check': '1' } }
    await d.chain('main', { action: 'show', ...extra })
    await d.chain('main', { action: 'unfinished', ...extra })
    await d.chain('main', { action: 'poems', scope: 'mine', before: 20, ...extra })
    await d.chain('main', { action: 'poems', scope: 'all', ...extra })
    await d.app.school.poetryPanel('小鱼', 'chain')
    await d.app.school.poetryPanel('小鱼', 'poems', { before: 19 })
    await d.chain('main', { action: 'poem', id: 12, ...extra })
    d.school.fault = 'lose-reply'
    await d.chain('main', { action: 'write', id: 12, index: 4, text: LINE, ...extra })
    await d.play('main', { club: 'football', action: 'today', ...extra })
    await d.chain('other', { action: 'write', id: 12, index: 4, text: LINE, ...extra })
    expect(checks()).toEqual([])
    expect(d.school.requests.map((x) => x.path)).toEqual(expect.arrayContaining([
      ROOT, ROOT + '/poems/12', ROOT + '/poems?before=20', ROOT + '/poems?before=19', ROOT + '/lines', ROOT + '/makeup-reminder',
      '/v1/clubs/poetry/chain/poems', '/v1/me/clubs/football/today',
    ]))
    expect(d.school.requests.find((x) => x.path === ROOT + '/unfinished')?.hints).toBe('0')
  })
})
