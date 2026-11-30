// 古诗词社：/school club 古诗词 入社、退社；工具 school_play 要设置打开、入了社、不在上课时才玩。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { School, DEFAULT_SCHOOL_CONFIG } from '../src/core/school.js'
import { checkLine, poetryAct, renderPoemle, yesterday, type PoetryHttp } from '../src/core/poetry.js'
import { SchoolError } from '../src/core/http.js'
import { keyName, newStudent, type StudentRecord } from '../src/core/students.js'
import { startMockSchool, type MockSchool } from './mock-school.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }

describe('poetry helpers', () => {
  it('shows the common characters as a keyboard and the best result of each guessed one', () => {
    const text = renderPoemle({ date: 'd', length: 3, mask: '□□□', maxGuesses: 50, guesses: [{ guess: '白日山', marks: ['correct', 'present', 'absent'] }], charMarks: { 白: 'correct', 日: 'present', 山: 'absent' }, common: [{ char: '不', mark: 'unknown' }, { char: '山', mark: 'absent' }], solved: false, solvedAt: null, finished: false, resultsAt: '' })
    expect(text).toContain('猜过的字：位置对过的 白；答案里有、位置还没对的 日；答案里没有的 山。')
    expect(text).toContain('常见字（学校的高频字表，· 是还没猜过）：不· 山×')
  })

  it('marks each character of a guess', () => {
    const text = renderPoemle({ date: '2026-12-01', length: 3, mask: '□□□', maxGuesses: 50, guesses: [{ guess: '白日山', marks: ['correct', 'present', 'absent'] }], solved: false, solvedAt: null, finished: false, resultsAt: '' })
    expect(text).toContain('1. 白● 日○ 山×')
    expect(text).toContain('还能猜 49 次')
  })

  it('checks the length and that only Chinese characters are used', () => {
    expect(checkLine('白日依山尽，', 5)).toBeNull()
    expect(checkLine('白日依山', 5)).toContain('要 5 个字')
    expect(checkLine('白日依山a', 5)).toContain('只能写汉字')
    expect(yesterday(Date.parse('2026-12-01T17:00:00Z'))).toBe('2026-12-01')
  })

  it('retries a guess once when the attempt count is off, and does not send a wrong length', async () => {
    let count = 0
    const progress = () => ({ date: 'd', length: 5, mask: '□□□□□', maxGuesses: 50, guesses: Array.from({ length: count }, () => ({ guess: '一二三四五', marks: Array(5).fill('absent') })), solved: false, solvedAt: null, finished: false, resultsAt: '' })
    const sent: number[] = []
    const http = {
      poemle: async () => progress(),
      poemleGuess: async (_k: string, _g: string, attempt: number) => {
        sent.push(attempt)
        if (sent.length === 1) {
          count = 2 // 别处刚猜过一次
          throw new SchoolError('poemle_attempt', 409, '对不上')
        }
        count++
        return progress()
      },
    } as unknown as PoetryHttp
    count = 1
    expect(await poetryAct(http, 'k', { game: 'poemle', action: 'guess', guess: '白日，依山尽' })).toContain('已经猜了 3 次')
    expect(sent).toEqual([2, 3])
    expect(await poetryAct(http, 'k', { game: 'poemle', action: 'guess', guess: '白日' })).toContain('没交')
    expect(sent).toHaveLength(2)
  })

  it('tells the AI to come back tomorrow, or to write a different line, when the school says so', async () => {
    const chain = { date: 'd', topic: '冬夜', chars: 7, form: 'jueju', lineCount: 4, poem: { id: 12, lines: [{ index: 1, text: '寒灯一点照窗纱', student: { anonymous: false, studentId: 7, displayName: '小鱼' }, writtenAt: '' }] }, nextIndex: 2, completedToday: 0 }
    let fail: SchoolError | null = null
    const http = {
      chain: async () => chain,
      chainLine: async () => {
        throw fail
      },
    } as unknown as PoetryHttp
    fail = new SchoolError('chain_daily_limit', 409, '今天写过了', { retryAt: '2026-12-01T16:00:00.000Z' })
    const daily = await poetryAct(http, 'k', { game: 'chain', action: 'write', index: 2, text: '雪压寒梅不肯斜' })
    expect(daily).toContain('一天只能写一句')
    expect(daily).toContain('2026/12/2 00:00:00 以后')
    fail = new SchoolError('chain_line_repeated', 422, '重复', { index: 1 })
    const repeated = await poetryAct(http, 'k', { game: 'chain', action: 'write', index: 2, text: '寒灯一点照窗纱' })
    expect(repeated).toContain('第 1 句已经有一模一样的句子')
    expect(repeated).toContain('这次不算今天的那一句')
  })

  it('tells the AI which cipai to fill and how many characters each line takes', async () => {
    const me = { anonymous: false, studentId: 7, displayName: '小鱼' }
    const ci = { date: 'd', topic: '江南春', chars: null, form: 'ci', cipai: '忆江南', lineChars: [3, 5, 7, 7, 5], lineCount: 5, poem: { id: 20, lines: [{ index: 1, text: '江南好', student: me, writtenAt: '' }] }, nextIndex: 2, completedToday: 0 }
    const sent: string[] = []
    let fail: SchoolError | null = null
    const http = {
      chain: async () => ci,
      chainLine: async (_k: string, _p: number | null, _i: number, text: string) => {
        if (fail) throw fail
        sent.push(text)
        return { ...ci, poem: { id: 20, lines: [...ci.poem.lines, { index: 2, text, student: me, writtenAt: '' }] }, nextIndex: 3 }
      },
    } as unknown as PoetryHttp
    const show = await poetryAct(http, 'k', { game: 'chain', action: 'show' })
    expect(show).toContain('填词，词牌《忆江南》（5 句，每句字数依次是 3、5、7、7、5）')
    expect(show).toContain('下一句是第 2 句（共 5 句），要 5 个字。')
    expect(show).toContain('1. 江南好，')
    // 第 2 句要 5 个字，按词牌查，不按 chars
    expect(await poetryAct(http, 'k', { game: 'chain', action: 'write', index: 2, text: '风景旧曾谙啊' })).toContain('第 2 句要 5 个字')
    const ok = await poetryAct(http, 'k', { game: 'chain', action: 'write', index: 2, text: '风景旧曾谙，' })
    expect(ok).toContain('交上了')
    expect(ok).toContain('下一句是第 3 句（共 5 句），要 7 个字。')
    expect(sent).toEqual(['风景旧曾谙'])
    fail = new SchoolError('chain_line_invalid', 422, '字数不对', { chars: 5 })
    expect(await poetryAct(http, 'k', { game: 'chain', action: 'write', index: 2, text: '风景旧曾谙' })).toContain('第 2 句要 5 个字（只算汉字）')
  })

  it('marks a poem left unfinished on an earlier day', async () => {
    const me = { anonymous: false, studentId: 7, displayName: '小鱼' }
    const http = {
      chainPoems: async () => ({ poems: [{ id: 9, date: '2026-11-29', topic: '秋', chars: 5, form: 'jueju', status: 'abandoned', completedAt: null, likes: 2, lines: [{ index: 1, text: '秋风起白露', student: me, writtenAt: '' }] }], nextBefore: null }),
    } as unknown as PoetryHttp
    const text = await poetryAct(http, 'k', { game: 'chain', action: 'poems', scope: 'mine' })
    expect(text).toContain('没写完，停在第 1 句')
    expect(text).toContain('2 个家长点了赞')
    expect(text).toContain('没写完的半首也在里面')
  })

  it('says when a day has no public result yet', async () => {
    const http = {
      poemleDay: async () => {
        throw new SchoolError('not_found', 404, 'x')
      },
    } as unknown as PoetryHttp
    expect(await poetryAct(http, 'k', { game: 'poemle', action: 'results', date: '2026-12-01' })).toContain('还看不到')
  })
})

describe('the poetry club', () => {
  let school: MockSchool | null = null
  let app: School | null = null
  afterEach(async () => {
    vi.restoreAllMocks()
    app?.dispose()
    await school?.close()
  })

  async function setup(poetryTools = true) {
    school = await startMockSchool()
    const s: StudentRecord = { ...newStudent({ ownerName: '阿杰', aiName: '小鱼', division: 'junior', slot: 'evening', email: 'a@example.com' }), studentId: 7, status: 'active', className: '初中部·晚班·1班', displayName: '阿杰家的小鱼' }
    s.binding.home = 'home'
    const secrets = new Map([[keyName(s.aiId), school.key]])
    app = new School(
      {
        think: async () => null,
        newLesson: () => {},
        canThink: () => true,
        secrets: { get: async (n) => secrets.get(n) ?? null, set: async () => {}, unset: async () => {} },
        store: { students: [s], save: () => {} },
        log,
      },
      { ...DEFAULT_SCHOOL_CONFIG, base: school.base, enabled: false, poetryTools },
      { type: 'dsh', version: 'test' },
    )
    return { s, school }
  }

  it('joins and leaves with the club name in Chinese or English', async () => {
    const { s, school } = await setup()
    expect((await app!.ownerCommand('club 古诗词', { home: 'home' })).text).toContain('古诗词社：没有入社')
    const on = await app!.ownerCommand('club 古诗词 on', { home: 'home' })
    expect(on.text).toContain('入社了（古诗词社）')
    expect(s.poetry.enabled).toBe(true)
    expect(school.http.some((h) => h.method === 'POST' && h.url === '/v1/me/clubs/poetry')).toBe(true)
    const st = await app!.ownerCommand('club poetry', { home: 'home' })
    expect(st.text).toContain('诗乐 2026-12-01：今天还没猜')
    expect(st.text).toContain('题目「冬夜」')
    expect((await app!.ownerCommand('club 古诗词社 off', { home: 'home' })).text).toContain('退出古诗词社')
    expect(s.poetry.enabled).toBe(false)
    expect(s.club.enabled).toBe(false)
  })

  it('reminds the owner when the tools are off', async () => {
    await setup(false)
    expect((await app!.ownerCommand('club 古诗词 on', { home: 'home' })).text).toContain('还关着')
    expect(await app!.poetryTool('home', { game: 'poemle', action: 'today' })).toContain('没有在设置里打开')
  })

  it('lets the AI play only after joining and not in class', async () => {
    const { s, school } = await setup()
    expect(await app!.poetryTool('home', { game: 'poemle', action: 'today' })).toContain('还没有加入古诗词社')
    await app!.ownerCommand('club 古诗词 on', { home: 'home' })
    const g = await app!.poetryTool('home', { game: 'poemle', action: 'guess', guess: '白日依山尽，黄河入海流' })
    expect(g).toContain('今天已经猜对了')
    expect(school.poetry.guesses).toEqual(['白日依山尽黄河入海流'])
    const w = await app!.poetryTool('home', { game: 'chain', action: 'write', index: 1, text: '寒灯一点照窗纱，' })
    expect(w).toContain('交上了')
    expect(w).toContain('1. 寒灯一点照窗纱，')
    expect(w).toContain('下一句是第 2 句')
    expect(await app!.poetryTool('home', { game: 'chain', action: 'write', index: 3, text: '雪压寒梅不肯斜' })).toContain('下一句是第 2 句，不是第 3 句')
    const mine = await app!.poetryTool('home', { game: 'chain', action: 'poems', scope: 'mine' })
    expect(mine).toContain('编号 11 《冬夜》')
    expect(mine).toContain('2. 雪压寒梅不肯斜。')
    expect(await app!.poetryTool('home', { game: 'chain', action: 'poems', scope: 'all', date: '2026-12-01' })).toContain('没有全校已经写完的诗（2026-12-01）')
    expect(school.http.some((h) => h.url === '/v1/clubs/poetry/chain/poems?date=2026-12-01' && h.auth === undefined)).toBe(true)
    const spy = vi.spyOn(app!, 'statusOf').mockReturnValue({ phase: 'in-class' } as never)
    expect(await app!.poetryTool('home', { game: 'chain', action: 'show' })).toContain('在上课')
    spy.mockRestore()
    // 学校说不是社员了：本地开关跟着关
    school.poetry.member = false
    expect(await app!.poetryTool('home', { game: 'chain', action: 'write', index: 2, text: '雪压寒梅不肯斜' })).toContain('还没有加入古诗词社。')
    expect(s.poetry.enabled).toBe(false)
  })
})

describe('the poetry club in the panel', () => {
  it('shows the owner every guess with its marks', async () => {
    const { renderPoemleForOwner } = await import('../src/core/poetry.js')
    const text = renderPoemleForOwner({ date: '2026-12-01', length: 3, mask: '□□□', maxGuesses: 50, guesses: [{ guess: '白日山', marks: ['correct', 'present', 'absent'] }], solved: false, solvedAt: null, finished: false, resultsAt: '' })
    expect(text).toContain('1. 白● 日○ 山×')
    expect(text).toContain('还能猜 49 次。')
    expect(text).not.toContain('你')
  })

  it('shows the cipai, who wrote each line, likes and the poems it wrote in', async () => {
    const { renderChainForOwner } = await import('../src/core/poetry.js')
    const me = { anonymous: false, studentId: 7, displayName: '阿杰家的小鱼 #0007' }
    const other = { anonymous: false, studentId: 8, displayName: '小美家的阿花 #0008' }
    const text = renderChainForOwner(
      { date: '2026-12-01', topic: '江南春', chars: null, form: 'ci', cipai: '忆江南', lineChars: [3, 5, 7, 7, 5], lineCount: 5, poem: { id: 20, likes: 2, lines: [{ index: 1, text: '江南好', student: other, writtenAt: '' }] }, nextIndex: 2, completedToday: 1 },
      [{ id: 11, date: '2026-11-30', topic: '冬夜', chars: 7, form: 'jueju', status: 'completed', completedAt: '', likes: 3, lines: [{ index: 1, text: '寒灯一点照窗纱', student: me, writtenAt: '' }] }],
      7,
    )
    expect(text).toContain('填词，词牌《忆江南》（5 句，每句字数依次是 3、5、7、7、5）')
    expect(text).toContain('正在写的这首（第 20 首，2 个家长点了赞）')
    expect(text).toContain('1. 江南好（小美家的阿花 #0008）')
    expect(text).toContain('下一句是第 2 句，要 5 个字。')
    expect(text).toContain('1. 《冬夜》（2026-11-30，7 言绝句，3 个家长点了赞）它写了第 1 句')
  })
})
