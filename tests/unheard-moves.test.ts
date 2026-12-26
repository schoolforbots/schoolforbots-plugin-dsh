// 她的一手发出去了，没等到学校的确认，连接也没有断开：学校可能收下了，也可能没收到。
// 插件不另交一手，也不重发，断开重连，以学校的记录为准。
// 谁出的 × 怎么没等到 × 哪种动作，再加上时间不够、连着没有确认、重新连接带来的影响。
import './daytime.js'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { ACTS, SAID, endWorlds, herTurn, line, nap, times, until, world, type Act, type Lost } from './club-world.js'

// 真的要等 30 秒，这里只等 1.5 秒
vi.mock('../src/core/club-link.js', async (load) => {
  const m = await load<typeof import('../src/core/club-link.js')>()
  return { ...m, ClubLink: class extends m.ClubLink { constructor(o: ConstructorParameters<typeof m.ClubLink>[0]) { super({ ...o, ackTimeoutMs: 1_500 }) } } }
})
// 机器忙的时候也等得到
vi.setConfig({ testTimeout: 60_000 })
afterAll(endWorlds)

const LOST: Lost[] = ['确认', '都没有', '没收到']
/** 她自己选的：叫 3 分、出 9 9。代出的是 0 分、7 7。 */
const HERS: Record<Act, string> = { 叫分: '叫分3', 出牌: '出牌99', 不要: '不要' }
const RULE: Record<Act, string> = { 叫分: '叫分0', 出牌: '出牌77', 不要: '不要' }
const LATE = (turn: number, act: Act) => `第 ${turn} 手你答了，但没有送到学校，时间也不够再问你，插件按规则替你${SAID[act]}`

type World = Awaited<ReturnType<typeof world>>

/** 开打以前。她选的和代出的不一样，分得出是谁出的。 */
async function start() {
  const w = await world()
  w.picks.bid = '3'
  w.picks.play = '2'
  w.boot()
  await w.connected(1)
  w.deal()
  await nap(20)
  return w
}
const sent = (w: World, turn: number) => w.sends.filter((x) => x.startsWith(`${turn}:`)).length
const asked = (w: World, turn: number) => w.asked.filter((x) => x === `1024:${turn}`).length
/** 等确认的时间过了，要重新连的也连上了。 */
const settled = async (w: World, hellos: number) => {
  await w.connected(hellos)
  await nap(hellos === 1 ? 2_000 : 100)
}
/** 重新连接没有带来别的：没有离开牌桌、没有另找一桌，打完只记一局，之后也不再说这一手。 */
async function finish(w: World, told: number) {
  await herTurn(w, 8)
  await herTurn(w, 11)
  w.over()
  await until(() => w.now().s.diary.clubGames.length)
  await nap(100)
  expect(times(w.said, 5)).toBe(told)
  expect(w.said.join('\n')).not.toMatch(/第 (8|11) 手|不能确定/)
  expect(w.now().s.diary.clubGames).toHaveLength(1)
  expect(w.m.received.filter((x) => ['room.leave', 'room.quick'].includes(x.type))).toEqual([])
}

describe('no answer to a move, with the line still open', () => {
  for (const how of LOST) for (const act of ACTS) {
    it.concurrent(`她出的 × ${how} × ${act}：学校记的是她选的，不说成代出`, async () => {
      const w = await start()
      w.loseNext(how)
      w.ask(5, act)
      await until(() => w.lost())
      await settled(w, how === '确认' ? 1 : 2)
      await w.done(5)
      expect(w.taken(5)).toEqual([HERS[act]])
      // 学校收下了就不再问、不再发；没收到才重新问她本人
      const n = how === '没收到' ? 2 : 1
      expect([asked(w, 5), sent(w, 5)]).toEqual([n, n])
      expect(w.clubHellos()).toBe(how === '确认' ? 1 : 2)
      expect(w.proxied).toEqual([])
      await finish(w, 0)
    })

    it.concurrent(`插件代出的 × ${how} × ${act}：${how === '没收到' ? '重新问她本人' : '说一次'}，不接着交第二次`, async () => {
      const w = await start()
      w.misses.add('1024:5')
      w.loseNext(how)
      w.ask(5, act)
      await until(() => w.lost())
      w.misses.clear()
      await settled(w, how === '确认' ? 1 : 2)
      await w.done(5)
      expect(w.clubHellos()).toBe(how === '确认' ? 1 : 2)
      if (how === '没收到') {
        expect(w.taken(5)).toEqual([HERS[act]])
        expect([asked(w, 5), sent(w, 5)]).toEqual([2, 2])
        return finish(w, 0)
      }
      expect(w.taken(5)).toEqual([RULE[act]])
      expect([asked(w, 5), sent(w, 5)]).toEqual([1, 1])
      await finish(w, 1)
      expect(w.said.join('\n')).toContain(line('插件', 5, act))
    })
  }

  for (const act of ACTS) {
    it.concurrent(`她出的 × 没收到 × ${act}，回来以后时间不够：插件代出，照实说一次`, async () => {
      const w = await start()
      w.loseNext('没收到')
      w.ask(5, act, 7.5)
      await w.done(5)
      expect(w.taken(5)).toEqual([RULE[act]])
      expect(asked(w, 5)).toBe(1)
      await finish(w, 1)
      expect(w.said.join('\n')).toContain(LATE(5, act))
    })

    it.concurrent(`她出的 × 没收到 × ${act}，回来以后她没答上来：插件代出，说一次`, async () => {
      const w = await start()
      w.loseNext('没收到')
      w.ask(5, act)
      await until(() => w.lost())
      w.misses.add('1024:5')
      await w.done(5)
      expect(w.taken(5)).toEqual([RULE[act]])
      expect(asked(w, 5)).toBe(2)
      await finish(w, 1)
      expect(w.said.join('\n')).toContain(line('插件', 5, act))
    })
  }

  it.concurrent('时间不够代出的那一手也没有确认，接着又重启：还是照实说一次', async () => {
    const w = await start()
    w.loseNext('没收到')
    w.ask(5, '出牌', 7.5)
    await until(() => w.lost())
    w.loseNext('都没有')
    await until(() => w.lost())
    await w.leave('强制结束')
    await w.back('强制结束')
    expect(w.taken(5)).toEqual([RULE.出牌])
    await finish(w, 1)
    expect(w.said.join('\n')).toContain(LATE(5, '出牌'))
  })

  it.concurrent('时间不够代出的那一手，学校也没收到：再代出一次，还是照实说一次', async () => {
    const w = await start()
    w.loseNext('没收到', 2)
    w.ask(5, '出牌', 7.5)
    await until(() => w.lost())
    await w.done(5)
    expect(w.taken(5)).toEqual([RULE.出牌])
    expect([asked(w, 5), sent(w, 5)]).toEqual([1, 3])
    await finish(w, 1)
    expect(w.said.join('\n')).toContain(LATE(5, '出牌'))
  })

  it.concurrent('只丢了确认，已经在想下一手：不打断她', async () => {
    const w = await start()
    w.loseNext('确认')
    w.ask(5, '出牌')
    await until(() => w.lost())
    await nap(50)
    await herTurn(w, 8)
    await nap(2_000)
    expect(w.clubHellos()).toBe(1)
    expect([asked(w, 5), asked(w, 8), sent(w, 5), sent(w, 8)]).toEqual([1, 1, 1, 1])
    await finish(w, 0)
  })

  for (const act of ACTS) {
    it.concurrent(`连着没有确认，直到学校到时限代出 × ${act}：说一次，之后不再重连`, async () => {
      const w = await start()
      w.loseNext('没收到', 99)
      w.ask(5, act, 12)
      await nap(12_000)
      const tries = w.clubHellos()
      // 每次都等满确认的时间才断开，没有连个不停
      expect(tries).toBeGreaterThanOrEqual(3)
      expect(tries).toBeLessThanOrEqual(7)
      expect(sent(w, 5)).toBeLessThanOrEqual(tries)
      await until(() => w.connectedNow())
      w.loseNext('没收到', 0)
      w.did(5, act, 'timeout')
      await nap(5_000)
      expect(w.clubHellos()).toBeLessThanOrEqual(tries + 1)
      await finish(w, 1)
      expect(w.said.join('\n')).toContain(line('学校超时', 5, act))
    })
  }
})
