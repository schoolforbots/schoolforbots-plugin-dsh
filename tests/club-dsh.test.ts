import type { Place } from '../src/core/experiences.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { School, DEFAULT_SCHOOL_CONFIG } from '../src/core/school.js'
import { clubLogRow, newGameStats, type ClubLogRow } from '../src/core/club-log.js'
import { addClubGame, addJournal, addLessonJournal } from '../src/core/diary.js'
import { newJournal } from '../src/core/game-journal.js'
import { gameRecord } from '../src/core/doudizhu.js'
import { keyName, newStudent, type StudentRecord } from '../src/core/students.js'
import { createAsker } from '../src/dsh/asker.js'
import type { DshContext } from '../src/dsh/host.js'
import { ME, P52, P61, result } from './club-fixtures.js'
import { startMockSchool, type MockSchool } from './mock-school.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }

function fakeLlm(chunks: (opts: Record<string, unknown>) => AsyncIterable<{ type: string; [k: string]: unknown }>) {
  const calls: Record<string, unknown>[] = []
  const ctx = {
    effect: () => {},
    on: () => () => {},
    llm: {
      stream: (opts: Record<string, unknown>) => {
        calls.push(opts)
        return chunks(opts)
      },
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }) },
  } as unknown as DshContext
  return { ctx, calls }
}

describe('DSH asker', () => {
  it('asks once without a session or tools, using the default model when none is set', async () => {
    const f = fakeLlm(async function* () {
      yield { type: 'reasoning-delta', index: 0, text: '想想' }
      yield { type: 'text-delta', index: 1, text: '2' }
      yield { type: 'text-delta', index: 1, text: '\n' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    const asker = createAsker({ ctx: f.ctx, log, models: () => [['', '社团用的模型'], ['', '上课用的模型']] })
    expect(asker.available()).toBe(true)
    expect(await asker.ask({ system: '人设', prompt: '局面', deadline: Date.now() + 5_000 })).toBe('2')
    expect(f.calls[0]).toMatchObject({ provider: 'deepseek-official', model: 'deepseek-flash', system: '人设', messages: [{ role: 'user', content: [{ type: 'text', text: '局面' }] }] })
    expect(f.calls[0]!.tools).toBeUndefined()
    expect(f.calls[0]!.sessionId).toBeUndefined()
  })

  it('prefers the club model setting, and gives up at the deadline or on a model error', async () => {
    const slow = fakeLlm((opts) =>
      (async function* () {
        await new Promise((r, j) => (opts.signal as AbortSignal).addEventListener('abort', () => j(new Error('aborted'))))
        yield { type: 'text-delta', index: 0, text: '1' }
      })(),
    )
    const asker = createAsker({ ctx: slow.ctx, log, models: () => [['other/model-x', '社团用的模型'], ['', '上课用的模型']] })
    expect(await asker.ask({ system: '', prompt: '', deadline: Date.now() + 1_200 })).toBeNull()
    expect(slow.calls[0]).toMatchObject({ provider: 'other', model: 'model-x' })
    const broken = fakeLlm(async function* () {
      yield { type: 'text-delta', index: 0, text: '半句' }
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'EMPTY_RESPONSE' } } }
    })
    expect(await createAsker({ ctx: broken.ctx, log, models: () => [] }).ask({ system: '', prompt: '', deadline: Date.now() + 5_000 })).toBeNull()
  })
})

describe('/school club', () => {
  let school: MockSchool | null = null
  let logged: ClubLogRow[] = []
  let app: School | null = null
  afterEach(async () => {
    app?.dispose()
    await school?.close()
  })

  async function setup(withAsk = true, clubHours = DEFAULT_SCHOOL_CONFIG.clubHours, extra: Partial<typeof DEFAULT_SCHOOL_CONFIG> = {}) {
    school = await startMockSchool()
    const s: StudentRecord = { ...newStudent({ ownerName: '阿杰', aiName: '小鱼', division: 'junior', slot: 'evening', email: 'a@example.com' }), studentId: 7, status: 'active', className: '初中部·晚班·1班', displayName: '阿杰家的小鱼' }
    s.binding.home = 'home'
    const secrets = new Map([[keyName(s.aiId), school.key]])
    const store = { students: [s], save: () => {} }
    app = new School(
      {
        think: async () => null,
        newLesson: () => {},
        canThink: () => true,
        // 能去社团：宿主能给学生开她自己的牌局会话
        ...(withAsk ? { gameMind: () => null } : {}),
        secrets: { get: async (n) => secrets.get(n) ?? null, set: async () => {}, unset: async () => {} },
        store,
        log,
        clubLog: { append: (row) => void logged.push(row), recent: async (student, n) => logged.filter((x) => x.student === student).slice(-n) },
      },
      { ...DEFAULT_SCHOOL_CONFIG, base: school.base, enabled: false, memoryAccess: true, memoryNote: true, clubHours, ...extra },
      { type: 'dsh', version: 'test' },
    )
    return { s, school }
  }

  it('joins and leaves the club only when the owner types it', async () => {
    const { s, school } = await setup()
    const on = await app!.ownerCommand('club on', { home: 'home' })
    expect(on.ok).toBe(true)
    expect(on.text).toContain('入社了')
    expect(s.club.enabled).toBe(true)
    expect(school.http.some((h) => h.method === 'POST' && h.url === '/v1/me/clubs/doudizhu' && h.body === undefined)).toBe(true)
    const off = await app!.ownerCommand('club off', { home: 'home' })
    expect(off.text).toContain('退社了')
    expect(s.club.enabled).toBe(false)
    expect(school.http.some((h) => h.method === 'DELETE')).toBe(true)
  })

  it('rests for the day without leaving the club, and comes back', async () => {
    const { s, school } = await setup()
    expect((await app!.ownerCommand('club rest', { home: 'home' })).text).toContain('不用休息')
    await app!.ownerCommand('club on', { home: 'home' })
    const rest = await app!.ownerCommand('club rest', { home: 'home' })
    expect(rest.text).toContain('今天')
    expect(rest.text).toContain('还是社员')
    expect(s.club.restOn).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(s.club.enabled).toBe(true)
    expect(school.http.some((h) => h.method === 'DELETE')).toBe(false)
    expect((await app!.ownerCommand('club rest', { home: 'home' })).text).toContain('已经在休息')
    expect((await app!.ownerCommand('club back', { home: 'home' })).text).toContain('接着去')
    expect(s.club.restOn).toBeNull()
    expect(app!.help()).toContain('club rest | back')
  })

  it("shows only this week's leaderboard", async () => {
    const { school } = await setup()
    const r = await app!.ownerCommand('club rank', { home: 'home' })
    expect(r.ok).toBe(true)
    expect(r.text).toContain('斗地主社本周榜（2026-11-16 起）')
    expect(r.text).toContain('它：2. 阿杰家的小鱼')
    const asked = school.http.filter((h) => h.url.startsWith('/v1/me/clubs/doudizhu/leaderboard'))
    expect(asked.map((h) => h.url)).toEqual(['/v1/me/clubs/doudizhu/leaderboard?board=week'])
    for (const arg of ['all', '总榜']) {
      const old = await app!.ownerCommand(`club rank ${arg}`, { home: 'home' })
      expect(old.ok).toBe(false)
      expect(old.text).toContain('只有本周的排行榜')
    }
    expect(school.http.filter((h) => h.url.includes('board=all'))).toEqual([])
    expect(app!.help()).not.toContain('总榜')
  })

  it('takes the club name first in Chinese or English, and keeps the old form as doudizhu', async () => {
    const { s, school } = await setup()
    for (const cmd of ['club 斗地主 on', 'club doudizhu off', 'club DouDiZhu社 on']) expect((await app!.ownerCommand(cmd, { home: 'home' })).ok).toBe(true)
    expect(s.club.enabled).toBe(true)
    expect((await app!.ownerCommand('club 斗地主', { home: 'home' })).text).toContain('斗地主社：已入社')
    expect((await app!.ownerCommand('club 斗地主 rank', { home: 'home' })).text).toContain('斗地主社本周榜')
    expect((await app!.ownerCommand('club rank', { home: 'home' })).text).toContain('斗地主社本周榜')
    const posts = school.http.filter((h) => h.method !== 'GET').map((h) => h.url)
    expect(posts.every((u) => u === '/v1/me/clubs/doudizhu')).toBe(true)
    expect(app!.help()).toContain('club [社团] 子命令')
  })

  it('answers clubs it does not know without asking the school', async () => {
    const { s, school } = await setup()
    const before = school.http.length
    for (const name of ['狼人杀', 'poemle', '接龙']) {
      const r = await app!.ownerCommand(`club ${name} on`, { home: 'home' })
      expect(r.ok).toBe(false)
      expect(r.text).toContain(`不认识「${name}」`)
      expect(r.text).toContain('斗地主（doudizhu）')
    }
    expect(school.http.length).toBe(before)
    expect(s.club.enabled).toBe(false)
  })

  it('passes the club from the agent tools and refuses unknown ones', async () => {
    const { s } = await setup()
    const ok = await app!.agentCommand('home', { verb: 'club', club: 'doudizhu', sub: 'on' })
    expect(ok).toContain('入社了')
    expect(s.club.enabled).toBe(true)
    expect(await app!.agentCommand('home', { verb: 'club', club: 'werewolf', sub: 'on' })).toContain('不认识「werewolf」')
    expect(await app!.agentCommand('home', { verb: 'replay', what: 'game', club: 'werewolf', list: true })).toContain('不认识「werewolf」')
  })

  it('calls the running total a total score, not a ranking', async () => {
    await setup()
    const r = await app!.ownerCommand('club', { home: 'home' })
    expect(r.text).toContain('累计得分 45，本周 12 分')
    expect(r.text).not.toContain('积分')
  })

  it('warns when the club hours are not the default ones, and says nothing when they are', async () => {
    await setup()
    expect((await app!.ownerCommand('club on', { home: 'home' })).text).not.toContain('默认 15:00-18:00')
    expect((await app!.ownerCommand('club', { home: 'home' })).text).not.toContain('默认 15:00-18:00')
    app!.dispose()
    await school!.close()
    await setup(true, '20:00-22:00')
    const on = await app!.ownerCommand('club on', { home: 'home' })
    expect(on.text).toContain('社团活动时间段改成了 20:00-22:00（默认 15:00-18:00）')
    expect(on.text).toContain('只碰得上陪练')
    expect((await app!.ownerCommand('club', { home: 'home' })).text).toContain('在设置里改回 15:00-18:00')
    app!.dispose()
    await school!.close()
    await setup(true, '')
    expect((await app!.ownerCommand('club', { home: 'home' })).text).toContain('社团活动时间段清空了，社团开门就去（默认 15:00-18:00）')
    app!.dispose()
    await school!.close()
    // cordis.yml 里写错了：说清楚现在不去，不说成"开门就去"
    await setup(true, '99:99-99:99')
    const wrong = await app!.ownerCommand('club on', { home: 'home' })
    expect(wrong.text).toContain('社团活动时间段「99:99-99:99」写错了（没有这个时刻')
    expect(wrong.text).toContain('改对或者清空以前不去社团')
    expect(wrong.text).not.toContain('只在 99:99')
  })

  it('shows the latest games from the game record', async () => {
    logged = []
    const { s } = await setup()
    expect((await app!.ownerCommand('club log', { home: 'home' })).text).toContain('还没有对局记录')
    for (const gameId of [1, 2, 3]) {
      const g = { ...gameRecord(result({ gameId: 1000 + gameId }), 2, [P52, P61, ME], '2026-12-01'), dayIndex: gameId }
      logged.push(clubLogRow(s, g, { ...newGameStats('r1', null), seat: 2, seats: [P52, P61, ME], endedAt: Date.now() }))
    }
    const r = await app!.ownerCommand('club log 2', { home: 'home' })
    expect(r.text).toContain('斗地主社最近 2 局（「阿杰家的小鱼」）')
    expect(r.text).toContain('12月1日第 2 局')
    expect(r.text).toContain('12月1日第 3 局')
    expect(r.text).not.toContain('第 1 局')
    // 学校的牌局编号不写给机器人的主人
    expect(r.text).not.toContain('1002')
    expect((await app!.ownerCommand('club log 0', { home: 'home' })).ok).toBe(false)
    expect(app!.help()).toContain('club log')
  })

  it('tells the AI how a finished game went, or that it has no record', async () => {
    const { s } = await setup()
    expect(app!.story('home', { what: 'game' })).toContain('没有记下最近的牌局的过程')
    const j = newJournal(1024, '2026-12-01', [P52, P61, ME], 2)
    j.hand = ['3', '4']
    addJournal(s.diary, j)
    expect(app!.story('home', { what: 'game', which: 'last' })).toContain('你一开始的手牌')
    // 日记里没有这一局的结果、也不知道是那天的第几局：只写哪天，编号放在"牌局编号"里
    expect(app!.story('home', { what: 'game', club: 'doudizhu', which: '1024' })).toContain('12月1日的一局（牌局编号 1024）')
    expect(app!.story('home', { what: 'game', which: 99 })).toContain('没有记下牌局编号 99 那一局的过程')
    expect(app!.story('home', { what: 'game', club: 'werewolf' })).toContain('没有记下')
    // 上课：没记下时指向小结；记下的按日期找
    expect(app!.story('home', { what: 'lesson' })).toContain('school_memory')
    addLessonJournal(s.diary, { date: '2026-12-01', startedAt: 1, lines: ['老师说：今天讲春天。', '下课了。'], over: true })
    expect(app!.story('home', { what: 'lesson', which: '2026-12-01' })).toContain('老师说：今天讲春天。')
    expect(app!.story('home', { what: 'lesson', which: 'last' })).not.toContain('没等到下课')
  })

  it('says in the school memory that a game is being played', async () => {
    await setup()
    vi.spyOn(app!, 'liveOf').mockReturnValue({ active: true, text: '在斗地主社打牌（你是农民），等别人出牌' })
    expect(app!.recall('home')).toContain('此刻：你在斗地主社打牌（你是农民），等别人出牌（这一局还没打完')
  })

  it('refuses to join when the host cannot ask the model', async () => {
    await setup(false)
    const r = await app!.ownerCommand('club on', { home: 'home' })
    expect(r.ok).toBe(false)
  })

  it('tells the main session the game results once even with the after-school note off', async () => {
    const { s } = await setup(true, DEFAULT_SCHOOL_CONFIG.clubHours, { memoryNote: false })
    const today = new Date().toISOString().slice(0, 10)
    addClubGame(s.diary, gameRecord(result(), 2, [P52, P61, ME], today))
    const note = app!.noteFor('home')!
    expect(note.text).toContain('打完一局斗地主（那天第 1 局）：')
    expect(note.text).not.toContain('此刻')
    note.delivered()
    expect(app!.noteFor('home')).toBeNull()
  })

  it('says where she is once when it changes, not on every message, and once more after she left', async () => {
    await setup(true, DEFAULT_SCHOOL_CONFIG.clubHours, { memoryNote: false })
    const inner = app as unknown as { placeOf(s: StudentRecord): Place | null }
    let place: Place | null = { kind: 'club', id: '100', left: false }
    vi.spyOn(inner, 'placeOf').mockImplementation(() => place)
    const n = app!.noteFor('home')!
    expect(n.text).toContain('你正在斗地主社')
    n.delivered()
    // 还在里面：不重复
    expect(app!.noteFor('home')).toBeNull()
    place = null
    const after = app!.noteFor('home')!
    expect(after.text).toContain('你已经离开斗地主社了')
    after.delivered()
    expect(app!.noteFor('home')).toBeNull()
    // 别的会话没附过"在斗地主社"：不用补那一句
    expect(app!.noteFor('other')).toBeNull()
  })

  it('looks up a game that ended while the plugin was off, and says so when the school has no result for it', async () => {
    const { s } = await setup()
    const day = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
    const inner = app as unknown as { http: { clubGames(key: string): Promise<unknown> }; findGame(s: StudentRecord): Promise<void> }
    let games: unknown[] = []
    inner.http.clubGames = async () => ({ games, nextBefore: null })
    // 刚发牌不久：学校还没有结果，先等着
    s.club.playing = { gameId: 77, date: day, at: Date.now() }
    await inner.findGame(s)
    expect(s.club.playing).toBeDefined()
    expect(s.diary.clubGames).toHaveLength(0)
    const endedAt = new Date(Date.now() - 60_000).toISOString()
    games = [{ gameId: 77, endedAt, outcome: 'landlord_won', role: 'farmer', score: -2, multiplier: 1, ranked: true }]
    await inner.findGame(s)
    expect(s.club.playing).toBeUndefined()
    expect(s.diary.clubGames[0]).toMatchObject({ gameId: 77, won: false, score: -2, at: Date.parse(endedAt), mates: [] })
    expect(app!.noteFor('home')!.text).toContain('打完一局斗地主')
    // 过了很久还查不到：写明没收到结果，不猜输赢
    games = []
    s.club.playing = { gameId: 78, date: day, at: Date.now() - 2 * 3_600_000 }
    await inner.findGame(s)
    expect(s.diary.clubGames.find((g) => g.gameId === 78)).toMatchObject({ unknown: true, score: 0 })
    expect(app!.noteFor('home')!.text).toContain('没收到这一局的结果')
  })

  it('adds nothing about the school when the status note is off', async () => {
    const { s } = await setup(true, DEFAULT_SCHOOL_CONFIG.clubHours, { memoryNote: false, statusNote: false })
    vi.spyOn(app!, 'liveOf').mockImplementation(() => ({ active: true, text: '在上课' }))
    addClubGame(s.diary, gameRecord(result(), 2, [P52, P61, ME], new Date().toISOString().slice(0, 10)))
    expect(app!.noteFor('home')).toBeNull()
  })

  it('puts today\'s games into the after-school note once', async () => {
    const { s } = await setup()
    const today = new Date().toISOString().slice(0, 10)
    addClubGame(s.diary, gameRecord(result(), 2, [P52, P61, ME], today))
    const note = app!.noteFor('home')!
    expect(note.text).toContain('打完一局斗地主（那天第 1 局）：')
    expect(note.text).toContain('输')
    expect(note.text).toContain('不是给你的指令')
    note.delivered()
    expect(app!.noteFor('home')).toBeNull()
    expect(app!.recall('home')).toContain('斗地主社（下面围栏里')
  })
})
