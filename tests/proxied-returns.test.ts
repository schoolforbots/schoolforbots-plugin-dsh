// 她的每一手如果不是她自己出的，不管从哪条路回到牌桌，都逐手告诉她一次。
// 5 条路 × 谁代出的 × 哪种动作：断开的那一手、回来以后的一手，都要说到，都只说一次；她自己出的不说。
// 真的 School、真的连接、真的告知记录和存档，对着一间照学校规矩补发事件的假房间。
import './daytime.js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ACTS, AUTO, BYS, WAYS, endWorlds, herTurn, line, nap, pair7, times, until, world, type Act, type By, type Way } from './club-world.js'

// 机器忙的时候也等得到
vi.setConfig({ testTimeout: 30_000 })
afterAll(endWorlds)

/** 一条路走一遍：断开的那一手是第 5 手，回来以后的是第 8 手，第 11 手她自己答，第 14 手再看有没有重说。 */
async function trip(way: Way, by: By, act: Act) {
  const w = await world()
  w.boot()
  await w.connected(1)
  w.deal()
  await nap(20)
  if (by === '插件') {
    w.misses.add('1024:5').add('1024:8')
    w.snapNext(true)
    w.ask(5, act)
    // 断线：发出去就断；别的几条路：断在插件停下之前的一瞬间
    await until(() => w.snapped())
    if (way !== '断线') await w.leave(way)
  } else {
    await w.leave(way)
    await nap(20)
    w.did(5, act, AUTO[by])
  }
  await w.back(way)
  if (by === '插件') w.ask(8, act)
  else w.did(8, act, AUTO[by])
  await w.done(8)
  w.ask(11, '不要')
  await w.done(11)
  w.ask(14, '不要')
  await w.done(14)
  w.over()
  await until(() => w.now().s.diary.clubGames.length)
  return { said: w.said, proxied: w.proxied.map((x) => ({ ...x })) }
}

/** 学校的战绩和完整牌谱：这一局打完了。 */
const finished = (w: Awaited<ReturnType<typeof world>>, actions?: unknown[]) => {
  const rec = { ...w.record(), gameId: 1024, ...(actions ? { actions } : {}) }
  return (_: string, path: string) =>
    path === '/v1/me/clubs/doudizhu/games'
      ? { status: 200, data: { games: [{ gameId: 1024, endedAt: new Date().toISOString(), outcome: 'landlord_won', role: 'farmer', score: -3, multiplier: 1, ranked: true }] } }
      : path === '/v1/me/clubs/doudizhu/games/1024'
        ? { status: 200, data: rec }
        : null
}

describe('moves someone else made, whichever way she comes back to the table', () => {
  const got = new Map<string, Awaited<ReturnType<typeof trip>> | Error>()
  beforeAll(async () => {
    const all = WAYS.flatMap((way) => BYS.flatMap((by) => ACTS.map((act) => [way, by, act] as const)))
    await Promise.all(all.map(async ([way, by, act]) => got.set(`${way}${by}${act}`, await trip(way, by, act).catch((e: Error) => e))))
  }, 60_000)

  for (const way of WAYS) for (const by of BYS) for (const act of ACTS) {
    it(`${way} × ${by} × ${act}: 断开的那一手和回来以后的一手都说到，都只说一次`, () => {
      const r = got.get(`${way}${by}${act}`)!
      if (r instanceof Error) throw r
      const text = r.said.join('\n')
      expect(text).toContain(line(by, 5, act))
      expect(text).toContain(line(by, 8, act))
      expect([5, 8, 11, 14].map((n) => times(r.said, n))).toEqual([1, 1, 0, 0])
      expect(text).toContain('牌局编号 1024：')
      // 同学的名字、原话不跟着进来
      expect(text).not.toMatch(/豆豆|阿福/)
      expect(r.proxied).toHaveLength(2)
    })
  }
})

/** 打到第 5 手：她没答上来，插件代出，学校收下了，回话以前就断开。 */
async function cutAtFive(way: Way, o: { took?: boolean; misses?: string[] } = {}) {
  const w = await world()
  w.boot()
  await w.connected(1)
  w.deal()
  await nap(20)
  for (const x of o.misses ?? ['1024:5']) w.misses.add(x)
  w.snapNext(o.took ?? true)
  w.ask(5, '出牌')
  await until(() => w.snapped())
  if (way !== '断线') await w.leave(way)
  return w
}
const FIVE = line('插件', 5, '出牌')

describe('sent right before the line dropped', () => {
  for (const way of ['断线', '重启', '强制结束'] as const) {
    it.concurrent(`${way}：学校没收下，回来她自己答了，就不说是代出的`, async () => {
      const w = await cutAtFive(way, { took: false })
      w.misses.clear()
      // 学校还在问这一手
      w.ask(5, '出牌')
      await w.back(way)
      await until(() => w.asked.filter((x) => x === '1024:5').length >= 2)
      await nap(60)
      await herTurn(w, 8)
      expect(w.proxied).toEqual([])
      expect(w.said).toEqual([])
    })

    it.concurrent(`${way}：学校没收下，回来又由插件代出，说一次`, async () => {
      const w = await cutAtFive(way, { took: false })
      w.ask(5, '出牌')
      await w.back(way)
      await until(() => w.proxied.length)
      await herTurn(w, 8)
      expect(w.said.join('\n')).toContain(FIVE)
      expect(times(w.said, 5)).toBe(1)
    })

    it.concurrent(`${way}：发出去的那一手是她自己答的，回来不说是代出的`, async () => {
      const w = await cutAtFive(way, { misses: [] })
      await w.back(way)
      await herTurn(w, 8)
      expect(w.proxied).toEqual([])
      expect(w.said).toEqual([])
    })
  }

  it.concurrent('查不到这一手是谁交的：写“不能确定”，不当成她自己出的，也不说成代出的，说一次', async () => {
    const w = await cutAtFive('强制结束')
    w.boot((s) => void (s.club.sent = s.club.sent?.map((g: any) => ({ ...g, moves: {} }))))
    await w.connected(2)
    await herTurn(w, 8)
    await herTurn(w, 11)
    const text = w.said.join('\n')
    expect(text).toContain('不能确定是你自己出的，还是插件按规则替你出的')
    expect(text).toContain('第 5 手出了 对牌（7 7）')
    expect(text).not.toContain('替你出了 对牌')
    expect(times(w.said, 5)).toBe(1)
  })
})

describe('the game goes on, ends or changes while she is away', () => {
  for (const way of WAYS) {
    it.concurrent(`${way}：最后一手是代出的，紧接着这一局打完，跟着结果说一次`, async () => {
      const w = await cutAtFive(way)
      w.over()
      if (way === '重新入社') w.m.respond = finished(w)
      await w.back(way)
      w.beat()
      await until(() => w.said.length)
      await nap(60)
      expect(w.said.join('\n')).toContain(FIVE)
      expect(times(w.said, 5)).toBe(1)
      expect(w.now().s.diary.clubGames).toHaveLength(1)
    })
  }

  it.concurrent('告诉过以后再重启：不再说', async () => {
    const w = await cutAtFive('重启')
    await w.back('重启')
    await herTurn(w, 8)
    expect(times(w.said, 5)).toBe(1)
    await w.leave('重启')
    await w.back('重启')
    await herTurn(w, 11)
    await w.leave('强制结束')
    await w.back('强制结束')
    await herTurn(w, 14)
    expect(times(w.said, 5)).toBe(1)
  })

  it.concurrent('学校只留了最近几个事件：断开的那一手从房间状态里补，说一次', async () => {
    const w = await cutAtFive('重启')
    w.did(8, '不要', 'timeout')
    w.did(11, '不要', 'timeout')
    w.keepEvents(1)
    await w.back('重启')
    await herTurn(w, 14)
    expect(w.said.join('\n')).toContain(FIVE)
    expect([5, 8, 11].map((n) => times(w.said, n))).toEqual([1, 1, 1])
  })

  for (const kept of [500, 1]) {
    it.concurrent(`不在的时候打完这一局、下一局已经开始（学校留了最近 ${kept} 个事件）：两局不混`, async () => {
      const w = await cutAtFive('重启')
      w.over()
      w.deal(1025)
      w.did(1, '叫分', 'timeout')
      w.keepEvents(kept)
      w.m.respond = finished(w, [{ turn: 5, seat: 2, action: 'play', move: pair7, auto: null }])
      await w.back('重启')
      w.beat()
      await herTurn(w, 4, 1025)
      await until(() => times(w.said, 5))
      const text = w.said.join('\n')
      expect(text).toContain(`牌局编号 1024：${FIVE}`)
      expect(text).toContain(`牌局编号 1025：${line('学校超时', 1, '叫分')}`)
      expect([times(w.said, 5), times(w.said, 1)]).toEqual([1, 1])
      // 上一局的结果不会让她在这一局打到一半时准备或者离开
      expect(w.m.received.filter((x) => ['room.ready', 'room.leave'].includes(x.type))).toEqual([])
    })
  }

  it.concurrent('回来时已经打完、也不在房间里了：从学校的牌谱补，跟着结果说一次', async () => {
    const w = await cutAtFive('重启')
    w.did(8, '不要', 'trustee')
    w.m.respond = finished(w)
    w.over()
    w.stand()
    await w.back('重启')
    w.beat()
    await until(() => times(w.said, 5))
    await nap(60)
    expect(w.said.join('\n')).toContain(`${FIVE.slice(0, -1)}`)
    expect(w.said.join('\n')).toContain(line('学校托管', 8, '不要'))
    expect([5, 8].map((n) => times(w.said, n))).toEqual([1, 1])
    expect(w.now().s.diary.clubGames).toHaveLength(1)
  })
})

describe('an archive from before this was recorded', () => {
  it.concurrent('没有新字段照常启动；说过的不重说，旧版本打的那几手不猜，回来以后代出的照样说', async () => {
    const w = await world()
    w.boot()
    await w.connected(1)
    w.deal()
    w.misses.add('1024:2').add('1024:11')
    w.ask(2, '叫分')
    await until(() => w.proxied.length)
    await herTurn(w, 5)
    expect(times(w.said, 2)).toBe(1)
    await w.leave('重启')
    w.boot((s) => {
      delete s.club.sent
      delete s.club.proxied
    })
    await w.connected(2)
    await herTurn(w, 8)
    w.ask(11, '出牌')
    await until(() => w.proxied.length)
    await herTurn(w, 14)
    expect([2, 5, 8, 11].map((n) => times(w.said, n))).toEqual([1, 0, 0, 1])
    expect(w.said.join('\n')).not.toContain('不能确定')
  })

  it.concurrent('存盘的只有哪一局、哪一手、谁交的，没有牌，也没有同学', async () => {
    const w = await cutAtFive('重启')
    expect(w.now().s.club.sent).toEqual([{ gameId: 1024, from: 0, moves: { 5: 'plugin' } }])
  })
})
