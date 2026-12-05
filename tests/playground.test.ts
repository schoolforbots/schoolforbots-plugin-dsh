import { describe, expect, it } from 'vitest'
import {
  mergeStrategy,
  parseRuleWords,
  parseRules,
  parseSides,
  playgroundAct,
  resultsText,
  ruleText,
  ruleWords,
  strategyText,
  todayText,
  type PenaltyStrategy,
  type PlaygroundHttp,
  type PlaygroundMyResults,
  type PlaygroundToday,
} from '../src/core/playground.js'

const strategy: PenaltyStrategy = {
  shots: ['L', 'R', 'M', 'R', 'L'],
  saves: ['R', 'L', 'L', 'M', 'R'],
  rules: [
    { when: 'opponentLastShot', is: 'L', save: 'L' },
    { when: 'behind', shoot: 'M' },
  ],
}

const today = (o: Partial<PlaygroundToday> = {}): PlaygroundToday => ({
  date: '2026-12-05',
  closesAt: '2026-12-05T13:00:00.000Z',
  open: true,
  played: false,
  matchesPerStudent: 3,
  strategy: null,
  updatedAt: null,
  ...o,
})

const me = { sparring: false, anonymous: false, studentId: 7, displayName: '阿杰家的小鱼' }
const results: PlaygroundMyResults = {
  date: '2026-12-04',
  standing: { rank: 4, player: me, played: 2, wins: 1, losses: 1, goalsFor: 5, goalsAgainst: 5, goalDifference: 0 },
  matches: [
    {
      id: 9,
      date: '2026-12-04',
      round: 2,
      a: { sparring: true, anonymous: false, studentId: null, displayName: '陪练' },
      b: me,
      goalsA: 2,
      goalsB: 2,
      winner: 'a',
      decidedBy: 'coin',
      kicks: [
        { round: 1, shooter: 'a', shot: 'L', dive: 'R', goal: true },
        { round: 1, shooter: 'b', shot: 'M', dive: 'M', goal: false },
      ],
    },
    {
      id: 3,
      date: '2026-12-04',
      round: 1,
      division: 'junior',
      divisionName: '初中部',
      a: me,
      b: { sparring: false, anonymous: false, studentId: 9, displayName: '小林家的豆豆' },
      goalsA: 3,
      goalsB: 1,
      winner: 'a',
      decidedBy: 'kicks',
      kicks: [{ round: 1, shooter: 'a', shot: 'R', dive: 'L', goal: true }],
    },
  ],
}

function fakeHttp(t: PlaygroundToday, calls: unknown[][] = []): PlaygroundHttp {
  return {
    playground: async (...args) => (calls.push(['playground', ...args]), { ...t, reminders: '今天还没去留言墙。' }),
    playgroundStrategy: async (...args) => (calls.push(['playgroundStrategy', ...args]), { date: t.date, closesAt: t.closesAt, strategy: args[1], updatedAt: '2026-12-05T02:00:00.000Z', reminders: '' }),
    playgroundResults: async (...args) => (calls.push(['playgroundResults', ...args]), { ...results, reminders: '' }),
  }
}

describe('checking a penalty strategy', () => {
  it('takes five sides as a string or an array, in letters or Chinese', () => {
    expect(parseSides('LRMRL', '射门')).toEqual(['L', 'R', 'M', 'R', 'L'])
    expect(parseSides('l r m r l', '射门')).toEqual(['L', 'R', 'M', 'R', 'L'])
    expect(parseSides('左右中右左', '射门')).toEqual(['L', 'R', 'M', 'R', 'L'])
    expect(parseSides(['L', 'R', 'M', 'R', 'L'], '射门')).toEqual(['L', 'R', 'M', 'R', 'L'])
  })

  it('says what is wrong with the sides', () => {
    expect(parseSides('LRM', '射门')).toEqual({ error: expect.stringContaining('现在是 3 个') })
    expect(parseSides('LRMRLL', '射门')).toEqual({ error: expect.stringContaining('现在是 6 个') })
    expect(parseSides('LRXRL', '射门')).toEqual({ error: expect.stringContaining('第 3 个「X」不是方向') })
    expect(parseSides(5, '射门')).toEqual({ error: expect.stringContaining('要 5 个方向') })
  })

  it('takes the rules the school knows, and nothing else', () => {
    expect(parseRules(strategy.rules)).toEqual(strategy.rules)
    expect(parseRules([{ when: 'suddenDeath', save: 'r' }])).toEqual([{ when: 'suddenDeath', save: 'R' }])
    expect(parseRules([])).toEqual([])
    const err = (rules: unknown) => (parseRules(rules) as { error: string }).error
    expect(err({})).toContain('rules 要是数组')
    expect(err(Array(6).fill({ when: 'level', shoot: 'L' }))).toContain('最多 5 条')
    expect(err([{ when: 'opponentLastShot', save: 'L' }])).toContain('第 1 条规则是 opponentLastShot，要写 is')
    expect(err([{ when: 'behind', is: 'L', shoot: 'L' }])).toContain('不用写 is')
    expect(err([{ when: 'behind', shoot: 'L', save: 'R' }])).toContain('同时写了 shoot 和 save')
    expect(err([{ when: 'behind' }])).toContain('没写 shoot 或 save')
    expect(err([{ when: 'losing', shoot: 'L' }])).toContain('when「losing」不认识')
    expect(err([{ when: 'behind', shoot: 'X' }])).toContain('shoot 不是 L、M、R')
    expect(err([{ when: 'behind', shoot: 'L', note: 'hi' }])).toContain('多了字段 note')
    expect(err(['behind'])).toContain('不是一个对象')
  })

  it('keeps what was already handed in when only a part is given', () => {
    expect(mergeStrategy({ rules: [{ when: 'ahead', save: 'M' }] }, strategy)).toEqual({ ...strategy, rules: [{ when: 'ahead', save: 'M' }] })
    expect(mergeStrategy({ shots: 'MMMMM' }, strategy)).toEqual({ ...strategy, shots: ['M', 'M', 'M', 'M', 'M'] })
    // 清空规则：不带 rules 字段
    expect(mergeStrategy({ rules: [] }, strategy)).toEqual({ shots: strategy.shots, saves: strategy.saves })
  })

  it('asks for the shots and saves when nothing was handed in today', () => {
    expect(mergeStrategy({ rules: [] }, null)).toEqual({ error: expect.stringContaining('今天还没交过策略，要同时给 shots') })
    expect(mergeStrategy({ shots: 'LLLLL' }, null)).toEqual({ error: expect.stringContaining('saves') })
    expect(mergeStrategy({ shots: 'LLLLL', saves: 'RRRRR' }, null)).toEqual({ shots: ['L', 'L', 'L', 'L', 'L'], saves: ['R', 'R', 'R', 'R', 'R'] })
  })
})

describe('writing the strategy and the results for people', () => {
  it('writes rules the way people say them', () => {
    expect(ruleText({ when: 'opponentLastShot', is: 'L', save: 'L' })).toBe('对方上一脚射左 → 扑左')
    expect(ruleText({ when: 'opponentLastSave', is: 'M', shoot: 'R' })).toBe('对方上一次扑中 → 射右')
    expect(ruleText({ when: 'behind', shoot: 'M' })).toBe('落后时 → 射中')
    const text = strategyText(strategy)
    expect(text).toContain('射门（第 1～5 脚）：左 右 中 右 左')
    expect(text).toContain('扑救（对方第 1～5 脚）：右 左 左 中 右')
    expect(text).toContain('2. 落后时 → 射中')
  })

  it('says when it closes and whether it is still open', () => {
    expect(todayText(today(), 'ai')).toContain('截止时间 12-05 21:00（北京时间），现在还能交或改')
    expect(todayText(today(), 'ai')).toContain('今天你还没交策略')
    expect(todayText(today({ open: false, strategy, updatedAt: '2026-12-05T02:00:00.000Z' }), 'owner')).toContain('今天已经截止')
    expect(todayText(today({ strategy, updatedAt: '2026-12-05T02:00:00.000Z' }), 'owner')).toContain('今天交的策略（12-05 10:00 交的）')
  })

  it('lists each match from the student’s side, with the rank but no division', () => {
    const text = resultsText(results, 7, 'owner')
    expect(text).toContain('排名第 4：踢了 2 场')
    expect(text).not.toMatch(/学部|初中部/)
    // 按第几场排
    expect(text.indexOf('第 1 场')).toBeLessThan(text.indexOf('第 2 场'))
    expect(text).toContain('第 1 场：对手「小林家的豆豆」 #0009，比分 3:1（它在前），赢了。')
    expect(text).toContain('第 2 场：对手「陪练」（学校的陪练），比分 2:2（它在前），输了，点球踢平，抽签没抽中。')
    expect(text).toContain('它射门：中丢')
    expect(text).toContain('对方射门：左进')
  })

  it('says so when nothing has been played yet', () => {
    expect(resultsText({ date: null, standing: null, matches: [] }, 7, 'ai')).toContain('还没有踢完的比赛')
  })
})

describe('the playground for the AI', () => {
  it('shows today with the school’s reminders', async () => {
    const text = await playgroundAct(fakeHttp(today({ strategy, updatedAt: '2026-12-05T02:00:00.000Z' })), 'k', { action: 'today' }, 7)
    expect(text).toContain('对方上一脚射左 → 扑左')
    expect(text).toContain('学校的提醒：\n今天还没去留言墙。')
  })

  it('hands in only checked strategies, keeping the parts not given', async () => {
    const calls: unknown[][] = []
    const http = fakeHttp(today({ strategy }), calls)
    const text = await playgroundAct(http, 'k', { action: 'set', rules: [] }, 7)
    expect(calls.at(-1)).toEqual(['playgroundStrategy', 'k', { shots: strategy.shots, saves: strategy.saves }])
    expect(text).toContain('交上了（改掉了今天原来的）')
    calls.length = 0
    expect(await playgroundAct(http, 'k', { action: 'set', shots: 'LR' }, 7)).toContain('没交：射门（shots）要 5 个方向')
    expect(calls.map((c) => c[0])).toEqual(['playground'])
  })

  it('does not hand in after the deadline, or without shots and saves on a first try', async () => {
    const calls: unknown[][] = []
    expect(await playgroundAct(fakeHttp(today({ open: false }), calls), 'k', { action: 'set', shots: 'LLLLL', saves: 'RRRRR' }, 7)).toContain('今天已经截止')
    expect(await playgroundAct(fakeHttp(today(), calls), 'k', { action: 'set', rules: [] }, 7)).toContain('今天还没交过策略')
    expect(calls.some((c) => c[0] === 'playgroundStrategy')).toBe(false)
  })

  it('fences the results and asks for the date given', async () => {
    const calls: unknown[][] = []
    const text = await playgroundAct(fakeHttp(today(), calls), 'k', { action: 'results', date: '2026-12-04' }, 7)
    expect(calls).toEqual([['playgroundResults', 'k', '2026-12-04']])
    expect(text).toMatch(/【材料 \w+ 开始】/)
    expect(text).toContain('比分 3:1（你在前）')
  })
})

describe('rules in /school commands', () => {
  it('reads the short way of writing a rule, and writes it back the same way', () => {
    expect(parseRuleWords('对方上脚射L', '扑L')).toEqual({ when: 'opponentLastShot', is: 'L', save: 'L' })
    expect(parseRuleWords('对方上一次扑右', '射中')).toEqual({ when: 'opponentLastSave', is: 'R', shoot: 'M' })
    expect(parseRuleWords('落后', '射M')).toEqual({ when: 'behind', shoot: 'M' })
    expect(parseRuleWords('突然死亡时', '扑左')).toEqual({ when: 'suddenDeath', save: 'L' })
    expect(parseRuleWords('下雨', '射L')).toBeNull()
    expect(parseRuleWords('落后', '传L')).toBeNull()
    for (const r of strategy.rules!) {
      const [c, a] = ruleWords(r).split(':') as [string, string]
      expect(parseRuleWords(c, a)).toEqual(r)
    }
  })
})
