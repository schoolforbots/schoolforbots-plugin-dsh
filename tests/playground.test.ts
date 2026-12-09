import { describe, expect, it } from 'vitest'
import {
  mergeStrategy,
  parseRuleWords,
  parseRules,
  parseSides,
  matchDaysText,
  playgroundAct,
  practiceText,
  resultsText,
  ruleText,
  sourceText,
  ruleWords,
  strategyText,
  todayText,
  type PenaltyStrategy,
  type PlaygroundHttp,
  type PlaygroundMyResults,
  type PlaygroundPracticeResult,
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
  date: '2026-12-08',
  closesAt: '2026-12-08T13:00:00.000Z',
  open: true,
  played: false,
  member: true,
  matchDays: [2, 4],
  matchesPerStudent: 3,
  strategy: null,
  updatedAt: null,
  ...o,
})

const me = { sparring: false, anonymous: false, studentId: 7, displayName: '阿杰家的小鱼', division: 'junior', divisionName: '初中部' }
const results: PlaygroundMyResults = {
  date: '2026-12-04',
  standing: { rank: 4, player: me, played: 2, wins: 1, losses: 1, goalsFor: 5, goalsAgainst: 5, goalDifference: 0 },
  matches: [
    {
      id: 9,
      date: '2026-12-04',
      round: 2,
      a: { sparring: true, anonymous: false, studentId: null, displayName: '陪练', division: null, divisionName: null },
      b: me,
      goalsA: 2,
      goalsB: 2,
      winner: null,
      decidedBy: 'draw',
      kicks: [
        { round: 1, shooter: 'a', shot: 'L', dive: 'R', goal: true },
        { round: 1, shooter: 'b', shot: 'M', dive: 'M', goal: false },
      ],
    },
    {
      id: 3,
      date: '2026-12-04',
      round: 1,
      a: me,
      b: { sparring: false, anonymous: false, studentId: 9, displayName: '小林家的豆豆', division: 'senior', divisionName: '高中部' },
      goalsA: 3,
      goalsB: 1,
      winner: 'a',
      decidedBy: 'kicks',
      kicks: [{ round: 1, shooter: 'a', shot: 'R', dive: 'L', goal: true, shotBy: { rule: 2 }, diveBy: { list: 3 } }],
    },
  ],
}

const practiced: PlaygroundPracticeResult = {
  match: {
    date: '2026-12-05',
    round: 1,
    a: me,
    b: { sparring: true, anonymous: false, studentId: null, displayName: '陪练', division: null, divisionName: null },
    goalsA: 3,
    goalsB: 2,
    winner: 'a',
    decidedBy: 'kicks',
    kicks: [
      { round: 1, shooter: 'a', shot: 'L', dive: 'R', goal: true, shotBy: { list: 1 }, diveBy: { rule: 2 } },
      { round: 1, shooter: 'b', shot: 'M', dive: 'M', goal: false, shotBy: null, diveBy: null },
      { round: 6, shooter: 'a', shot: 'R', dive: 'L', goal: true },
    ],
  },
  summary: '和陪练踢了一场点球练习：我 3:2 赢了（加赛）。我射门 6 中 3，扑出 4 球。',
}

function fakeHttp(t: PlaygroundToday, calls: unknown[][] = [], practiceError?: unknown): PlaygroundHttp {
  return {
    playgroundPractice: async (...args) => {
      calls.push(['playgroundPractice', ...args])
      if (practiceError) throw practiceError
      return { ...practiced, reminders: '' }
    },
    playground: async (...args) => (calls.push(['playground', ...args]), { ...t, reminders: '今天还没去留言墙。' }),
    playgroundStrategy: async (...args) => (calls.push(['playgroundStrategy', ...args]), { date: t.played ? '2026-12-10' : t.date, closesAt: t.played ? '2026-12-10T13:00:00.000Z' : t.closesAt, strategy: args[1], updatedAt: '2026-12-05T02:00:00.000Z', reminders: '' }),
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
    expect(parseRules([{ when: 'extraRounds', save: 'r' }])).toEqual([{ when: 'extraRounds', save: 'R' }])
    expect((parseRules([{ when: 'sudden' + 'Death', save: 'R' }]) as { error: string }).error).toContain('不认识')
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
    expect(mergeStrategy({ rules: [] }, null)).toEqual({ error: expect.stringContaining('下一场还没交过策略，要同时给 shots') })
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

  it('writes the match days from the school’s matchDays', () => {
    expect(matchDaysText([2, 4])).toBe('每周二、周四')
    expect(matchDaysText([7, 1, 1])).toBe('每周一、周日')
    expect(matchDaysText([])).toBeNull()
    expect(matchDaysText(undefined)).toBeNull()
  })

  it('says when the next match is and that a strategy handed in before then counts for it', () => {
    const text = todayText(today(), 'ai')
    expect(text).toContain('正式比赛每周二、周四 21:00（北京时间）各一场，全校一起配对、一起排名')
    expect(text).toContain('下一场比赛是 12月8日 周二 21:00（北京时间），在那之前交的算这一场')
    expect(text).toContain('下一场的策略你还没交')
    expect(todayText(today({ matchDays: [1, 3, 5] }), 'ai')).toContain('每周一、周三、周五')
    expect(todayText(today({ strategy, updatedAt: '2026-12-05T02:00:00.000Z' }), 'owner')).toContain('下一场的策略（12-05 10:00 交的）')
    expect(todayText(today({ played: true, open: false }), 'owner')).toContain('这一场已经踢完了')
    expect(text).not.toMatch(/今天|截止以后只/)
  })

  it('says it is not a member of the football club yet, and leaves the next match out', () => {
    const ai = todayText(today({ member: false }), 'ai')
    expect(ai).toContain('足球社·点球大战（比赛在操场上）')
    expect(ai).toContain('你现在不是足球社的社员：家长还没让你入足球社，入社由家长决定。以前的比赛结果还能看。')
    expect(ai).not.toContain('下一场比赛是')
    expect(todayText(today({ member: false }), 'owner')).toContain('它现在不是足球社的社员：入社了它才能交策略')
  })

  it('writes where each side of a kick came from', () => {
    expect(sourceText({ rule: 2 }, 'shot')).toBe('（第 2 条规则）')
    expect(sourceText({ list: 3 }, 'shot')).toBe('（射门第 3 个）')
    expect(sourceText({ list: 1 }, 'dive')).toBe('（扑救第 1 个）')
    expect(sourceText(null, 'dive')).toBe('')
    expect(sourceText(undefined, 'shot')).toBe('')
  })

  it('lists each match from the student’s side, with the school-wide rank and the division when there is one', () => {
    const text = resultsText(results, 7, 'owner')
    expect(text).toContain('全校排名第 4：踢了 2 场')
    // 按第几场排
    expect(text.indexOf('第 1 场')).toBeLessThan(text.indexOf('第 2 场'))
    expect(text).toContain('第 1 场：对手「小林家的豆豆 #0009」（高中部），比分 3:1（它在前），赢了。')
    expect(text).toContain('第 2 场：对手「陪练」（学校的陪练），比分 2:2（它在前），打平。')
    // 每一脚一行，后面写方向是策略里哪一项定的；学校没给的不写
    expect(text).toContain('  第 1 轮：它射右（第 2 条规则），对方扑左（扑救第 3 个），进了')
    expect(text).toContain('  第 1 轮：对方射左，它扑右，进了')
    expect(text).toContain('  第 1 轮：它射中，对方扑中，没进')
    expect(text).toContain('括号是这个方向由策略里的哪一项定的')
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
    const not = await playgroundAct(fakeHttp(today({ member: false })), 'k', { action: 'today' }, 7)
    expect(not).toContain('家长还没让你入足球社，入社由家长决定')
    expect(not).not.toContain('action=set')
  })

  it('hands in only checked strategies, keeping the parts not given', async () => {
    const calls: unknown[][] = []
    const http = fakeHttp(today({ strategy }), calls)
    const text = await playgroundAct(http, 'k', { action: 'set', rules: [] }, 7)
    expect(calls.at(-1)).toEqual(['playgroundStrategy', 'k', { shots: strategy.shots, saves: strategy.saves }])
    expect(text).toContain('交上了（改掉了原来的），算 12月8日 周二 21:00（北京时间）那一场')
    calls.length = 0
    expect(await playgroundAct(http, 'k', { action: 'set', shots: 'LR' }, 7)).toContain('没交：射门（shots）要 5 个方向')
    expect(calls.map((c) => c[0])).toEqual(['playground'])
  })

  it('hands in at any time, for the match day the school says', async () => {
    const calls: unknown[][] = []
    const text = await playgroundAct(fakeHttp(today({ open: false, played: true }), calls), 'k', { action: 'set', shots: 'LLLLL', saves: 'RRRRR' }, 7)
    expect(calls.at(-1)?.[0]).toBe('playgroundStrategy')
    expect(text).toContain('算 12月10日 周四 21:00（北京时间）那一场')
    expect(text).not.toContain('截止')
  })

  it('does not hand in without shots and saves on a first try', async () => {
    const calls: unknown[][] = []
    expect(await playgroundAct(fakeHttp(today(), calls), 'k', { action: 'set', rules: [] }, 7)).toContain('下一场还没交过策略')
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

describe('practice with the sparring partner', () => {
  it('writes every kick, the score and the school’s summary', () => {
    const text = practiceText(practiced, 'owner')
    expect(text).toContain('和陪练「陪练」（学校的陪练）练了一场（不保存、不算成绩、不进排名）：比分 3:2（它在前），赢了（加赛）。')
    expect(text).toContain('第 1 轮：它射左（射门第 1 个），陪练扑右（第 2 条规则），进了')
    expect(text).toContain('第 1 轮：陪练射中，它扑中，没进')
    expect(text).toContain('第 6 轮（加赛）：它射右，陪练扑左，进了')
    expect(text).toContain(`学校的总结：${practiced.summary}`)
  })

  it('lets the school use the strategy already handed in, and hands the summary over', async () => {
    const calls: unknown[][] = []
    const got: string[] = []
    const text = await playgroundAct(fakeHttp(today({ strategy }), calls), 'k', { action: 'practice' }, 7, (r) => got.push(r.summary))
    expect(calls).toEqual([['playgroundPractice', 'k', undefined]])
    expect(got).toEqual([practiced.summary])
    expect(text).toMatch(/【材料 \w+ 开始】/)
    expect(text).toContain('第 6 轮（加赛）：你射右')
    expect(text).toContain('原样记进你的在校日记')
  })

  it('merges the parts given with the strategy handed in, and checks them', async () => {
    const calls: unknown[][] = []
    await playgroundAct(fakeHttp(today({ strategy }), calls), 'k', { action: 'practice', shots: 'MMMMM' }, 7)
    expect(calls.at(-1)).toEqual(['playgroundPractice', 'k', { ...strategy, shots: ['M', 'M', 'M', 'M', 'M'] }])
    calls.length = 0
    expect(await playgroundAct(fakeHttp(today(), calls), 'k', { action: 'practice', shots: 'MMMMM' }, 7)).toContain('没练成：下一场还没交过策略')
    expect(await playgroundAct(fakeHttp(today({ strategy }), calls), 'k', { action: 'practice', rules: [{ when: 'rain', shoot: 'L' }] }, 7)).toContain('没练成：第 1 条规则')
    expect(calls.some((c) => c[0] === 'playgroundPractice')).toBe(false)
  })

  it('says what to give when nothing was handed in, and does not note anything', async () => {
    const got: string[] = []
    const err = Object.assign(new Error('请求不对'), { code: 'invalid_request' })
    const text = await playgroundAct(fakeHttp(today(), [], err), 'k', { action: 'practice' }, 7, (r) => got.push(r.summary))
    expect(text).toContain('没练成：下一场还没交过策略，这次练习要给 shots')
    expect(got).toEqual([])
    const busy = Object.assign(new Error('停课中'), { code: 'wrong_status' })
    await expect(playgroundAct(fakeHttp(today(), [], busy), 'k', { action: 'practice' }, 7)).rejects.toBe(busy)
  })
})

describe('rules in /school commands', () => {
  it('reads the short way of writing a rule, and writes it back the same way', () => {
    expect(parseRuleWords('对方上脚射L', '扑L')).toEqual({ when: 'opponentLastShot', is: 'L', save: 'L' })
    expect(parseRuleWords('对方上一次扑右', '射中')).toEqual({ when: 'opponentLastSave', is: 'R', shoot: 'M' })
    expect(parseRuleWords('落后', '射M')).toEqual({ when: 'behind', shoot: 'M' })
    expect(parseRuleWords('加赛时', '扑左')).toEqual({ when: 'extraRounds', save: 'L' })
    expect(ruleWords({ when: 'extraRounds', shoot: 'R' })).toBe('加赛:射R')
    expect(ruleText({ when: 'extraRounds', shoot: 'R' })).toBe('加赛时 → 射右')
    expect(parseRuleWords('下雨', '射L')).toBeNull()
    expect(parseRuleWords('落后', '传L')).toBeNull()
    for (const r of strategy.rules!) {
      const [c, a] = ruleWords(r).split(':') as [string, string]
      expect(parseRuleWords(c, a)).toEqual(r)
    }
  })
})

describe('draws', () => {
  it('says a match level after extra rounds is a draw, and shows draws and points in the standing', async () => {
    const { matchText, resultsText } = await import('../src/core/playground.js')
    const p = (studentId: number | null, displayName: string) => ({ studentId, displayName, division: null, divisionName: null })
    const kicks = Array.from({ length: 12 }, (_, i) => ({ round: Math.floor(i / 2) + 1, shooter: (i % 2 ? 'b' : 'a') as 'a' | 'b', shot: 'L' as const, dive: 'R' as const, goal: true, shotBy: null, diveBy: null }))
    const m = { id: 1, date: '2026-12-08', round: 1, a: p(7, '小鱼'), b: p(9, '豆豆'), goalsA: 6, goalsB: 6, winner: null, decidedBy: 'draw' as const, kicks }
    const text = matchText(m as never, 7, 'owner')
    expect(text).toContain('打平（加赛以后还是平）')
    expect(text).not.toMatch(/赢了|输了|抽签/)
    const r = resultsText({ date: '2026-12-08', standing: { rank: 3, player: p(7, '小鱼'), played: 3, wins: 1, draws: 1, losses: 1, points: 4, goalsFor: 9, goalsAgainst: 8, goalDifference: 1 }, matches: [m] } as never, 7, 'owner')
    expect(r).toContain('全校排名第 3（4 分）')
    expect(r).toContain('赢 1 场、平 1 场、输 1 场')
  })
})
