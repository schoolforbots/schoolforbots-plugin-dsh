// 古诗词社：/school club 古诗词 入社、退社；工具 school_play 要设置打开、入了社、不在上课时才玩。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { School, DEFAULT_SCHOOL_CONFIG } from '../src/core/school.js'
import { chainTitle, checkLine, poetryAct, renderPoem, renderPoemle, yesterday, type ChainSeen, type ChainSeenStore, type PoetryHttp } from '../src/core/poetry.js'
import { SchoolError } from '../src/core/http.js'
import { keyName, newStudent, type StudentRecord } from '../src/core/students.js'
import { startMockSchool, type MockSchool } from './mock-school.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }

/** 一个会话里 AI 看过的接龙（测试用）。 */
function memo(): ChainSeenStore & { value?: ChainSeen } {
  const m: ChainSeenStore & { value?: ChainSeen } = { get: () => m.value, set: (v) => (m.value = v) }
  return m
}

describe('poetry helpers', () => {
  it('titles a ci 《cipai·topic》 and a poem 《topic》, like the school website', () => {
    expect(chainTitle({ topic: '江南春', form: 'ci', cipai: '忆江南' })).toBe('《忆江南·江南春》')
    expect(chainTitle({ topic: '冬夜', form: 'jueju', cipai: null })).toBe('《冬夜》')
    expect(chainTitle({ topic: '冬夜', form: 'lvshi' })).toBe('《冬夜》')
    // 词但学校没给词牌（旧的学校）：退回《题目》
    expect(chainTitle({ topic: '江南春', form: 'ci', cipai: null })).toBe('《江南春》')
    expect(chainTitle({ topic: '江南春', form: 'ci' })).toBe('《江南春》')
    const me = { anonymous: false, studentId: 7, displayName: '小鱼' }
    const ci = renderPoem({ id: 20, date: '2026-12-01', topic: '江南春', chars: null, form: 'ci', cipai: '忆江南', lineChars: [3, 5], status: 'completed', completedAt: '', lines: [{ index: 1, text: '江南好', student: me, writtenAt: '' }, { index: 2, text: '风景旧曾谙', student: me, writtenAt: '' }] })
    expect(ci.split('\n')[0]).toBe('《忆江南·江南春》（词，2026-12-01）')
    const poem = renderPoem({ id: 11, date: '2026-11-30', topic: '冬夜', chars: 7, form: 'jueju', status: 'completed', completedAt: '', lines: [{ index: 1, text: '寒灯一点照窗纱', student: me, writtenAt: '' }] })
    expect(poem.split('\n')[0]).toBe('《冬夜》（7 言绝句，2026-11-30）')
  })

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

  describe('a guess across midnight', () => {
    const day = (date: string, n = 0) => ({ date, length: 5, mask: '□□□□□', maxGuesses: 50, guesses: Array.from({ length: n }, () => ({ guess: '一二三四五', marks: Array(5).fill('absent') })), solved: false, solvedAt: null, finished: false, resultsAt: '' })
    const seenStore = () => {
      const m = { value: undefined as string | undefined, get: () => m.value, set: (d: string) => void (m.value = d) }
      return m
    }

    it('sends the date of the puzzle with the guess', async () => {
      const sent: unknown[][] = []
      const http = { poemle: async () => day('2026-12-01'), poemleGuess: async (...a: unknown[]) => (sent.push(a), day('2026-12-01', 1)) } as unknown as PoetryHttp
      const seen = seenStore()
      await poetryAct(http, 'k', { game: 'poemle', action: 'guess', guess: '白日依山尽' }, 0, undefined, seen)
      expect(sent).toEqual([['k', '白日依山尽', 1, '2026-12-01']])
      expect(seen.value).toBe('2026-12-01')
    })

    it('does not send a guess written for the day before, and shows the new puzzle', async () => {
      const sent: unknown[][] = []
      const http = { poemle: async () => day('2026-12-02'), poemleGuess: async (...a: unknown[]) => (sent.push(a), day('2026-12-02', 1)) } as unknown as PoetryHttp
      const seen = seenStore()
      seen.set('2026-12-01')
      const text = await poetryAct(http, 'k', { game: 'poemle', action: 'guess', guess: '白日依山尽' }, 0, undefined, seen)
      expect(text).toContain('没交：过了 0 点，诗乐换成了 2026-12-02 的新题')
      expect(text).toContain('这次不算次数')
      expect(sent).toEqual([])
      // 看过新题了：再猜就交
      await poetryAct(http, 'k', { game: 'poemle', action: 'guess', guess: '黄河入海流' }, 0, undefined, seen)
      expect(sent).toEqual([['k', '黄河入海流', 1, '2026-12-02']])
    })

    it('tells the AI when the school says the day is over, and does not guess again by itself', async () => {
      let today = '2026-12-01'
      const sent: unknown[][] = []
      const http = {
        poemle: async () => day(today),
        poemleGuess: async (...a: unknown[]) => {
          sent.push(a)
          today = '2026-12-02'
          throw new SchoolError('poemle_day_over', 409, '那一天的诗乐已经结束了。', { date: '2026-12-02' })
        },
      } as unknown as PoetryHttp
      const seen = seenStore()
      const text = await poetryAct(http, 'k', { game: 'poemle', action: 'guess', guess: '白日依山尽' }, 0, undefined, seen)
      expect(text).toContain('诗乐换成了 2026-12-02 的新题')
      expect(sent).toHaveLength(1)
      expect(seen.value).toBe('2026-12-02')
    })

    it('does not move a retried guess to the next day', async () => {
      let n = 0
      const sent: unknown[][] = []
      const http = {
        poemle: async () => (n++ === 0 ? day('2026-12-01', 1) : day('2026-12-02')),
        poemleGuess: async (...a: unknown[]) => {
          sent.push(a)
          throw new SchoolError('poemle_attempt', 409, '对不上')
        },
      } as unknown as PoetryHttp
      const text = await poetryAct(http, 'k', { game: 'poemle', action: 'guess', guess: '白日依山尽' }, 0, undefined, seenStore())
      expect(text).toContain('新题')
      expect(sent).toHaveLength(1)
    })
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
    const chain = { date: '2026-12-01', topic: '冬夜', chars: 7, form: 'jueju', lineCount: 4, poem: { id: 12, lines: [{ index: 1, text: '寒灯一点照窗纱', student: { anonymous: false, studentId: 7, displayName: '小鱼' }, writtenAt: '' }] }, nextIndex: 2, completedToday: 0 }
    let fail: SchoolError | null = null
    const http = {
      chain: async () => chain,
      chainPoems: async () => ({ poems: [], nextBefore: null }),
      chainLine: async () => {
        throw fail
      },
    } as unknown as PoetryHttp
    const seen = memo()
    await poetryAct(http, 'k', { game: 'chain', action: 'show' }, 0, seen)
    fail = new SchoolError('chain_daily_limit', 409, '今天写过了', { retryAt: '2026-12-01T16:00:00.000Z' })
    const daily = await poetryAct(http, 'k', { game: 'chain', action: 'write', index: 2, text: '雪压寒梅不肯斜' }, 0, seen)
    expect(daily).toContain('一天只能写一句')
    expect(daily).toContain('2026/12/2 00:00:00 以后')
    fail = new SchoolError('chain_line_repeated', 422, '重复', { index: 1 })
    const repeated = await poetryAct(http, 'k', { game: 'chain', action: 'write', index: 2, text: '寒灯一点照窗纱' }, 0, seen)
    expect(repeated).toContain('第 1 句已经有一模一样的句子')
    expect(repeated).toContain('这次不算今天的那一句')
  })

  it('tells the AI which cipai to fill and how many characters each line takes', async () => {
    const me = { anonymous: false, studentId: 7, displayName: '小鱼' }
    const ci = { date: '2026-12-01', topic: '江南春', chars: null, form: 'ci', cipai: '忆江南', lineChars: [3, 5, 7, 7, 5], lineCount: 5, poem: { id: 20, lines: [{ index: 1, text: '江南好', student: me, writtenAt: '' }] }, nextIndex: 2, completedToday: 0 }
    const sent: string[] = []
    let fail: SchoolError | null = null
    const http = {
      chain: async () => ci,
      chainPoems: async () => ({ poems: [], nextBefore: null }),
      chainLine: async (_k: string, _p: number | null, _i: number, text: string) => {
        if (fail) throw fail
        sent.push(text)
        return { ...ci, poem: { id: 20, lines: [...ci.poem.lines, { index: 2, text, student: me, writtenAt: '' }] }, nextIndex: 3 }
      },
    } as unknown as PoetryHttp
    const seen = memo()
    const show = await poetryAct(http, 'k', { game: 'chain', action: 'show' }, 0, seen)
    expect(show).toContain('《忆江南·江南春》，填词（5 句，每句字数依次是 3、5、7、7、5）')
    expect(show).not.toContain('词牌《')
    expect(show).toContain('下一句是第 2 句（共 5 句），要 5 个字。')
    expect(show).toContain('1. 江南好，')
    // 第 2 句要 5 个字，按词牌查，不按 chars
    expect(await poetryAct(http, 'k', { game: 'chain', action: 'write', index: 2, text: '风景旧曾谙啊' }, 0, seen)).toContain('第 2 句要 5 个字')
    const ok = await poetryAct(http, 'k', { game: 'chain', action: 'write', index: 2, text: '风景旧曾谙，' }, 0, seen)
    expect(ok).toContain('交上了')
    expect(ok).toContain('下一句是第 3 句（共 5 句），要 7 个字。')
    expect(sent).toEqual(['风景旧曾谙'])
    fail = new SchoolError('chain_line_invalid', 422, '字数不对', { chars: 5 })
    await poetryAct(http, 'k', { game: 'chain', action: 'show' }, 0, seen)
    expect(await poetryAct(http, 'k', { game: 'chain', action: 'write', index: 2, text: '风景旧曾谙' }, 0, seen)).toContain('第 2 句要 5 个字（只算汉字）')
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

describe('chain: read the poem before adding a line', () => {
  const who = (studentId: number, displayName: string) => ({ anonymous: false, studentId, displayName })
  const line = (index: number, text: string, by = who(3, '小鹿')) => ({ index, text, student: by, writtenAt: '' })
  type State = { date: string; topic: string; form: string; chars: number | null; cipai?: string; lineChars?: number[]; lineCount: number; poem: { id: number; lines: ReturnType<typeof line>[] } | null; nextIndex: number; completedToday: number }
  const poemA = (): State => ({ date: '2026-12-01', topic: '冬夜', form: 'jueju', chars: 7, lineCount: 4, poem: { id: 12, lines: [line(1, '寒灯一点照窗纱'), line(2, '雪压寒梅不肯斜')] }, nextIndex: 3, completedToday: 0 })

  /** 一个假的学校：now 是现在的接龙，sent 是交上去的（诗的编号、第几句、句子），fail 是下一次交时学校回的错。 */
  function fake(start: State) {
    const f = {
      now: start,
      sent: [] as { poemId: number | null; index: number; text: string }[],
      fail: null as SchoolError | null,
      /** 交的时候（核对完以后）诗先变成这样，再看学校收不收。 */
      raceTo: null as State | null,
      http: null as unknown as PoetryHttp,
    }
    f.http = {
      chain: async () => structuredClone(f.now),
      // 她以前没写过
      chainPoems: async () => ({ poems: [], nextBefore: null }),
      chainLine: async (_k: string, poemId: number | null, index: number, text: string) => {
        if (f.raceTo) f.now = f.raceTo
        if (f.fail) {
          const e = f.fail
          f.fail = null
          throw e
        }
        if ((f.now.poem?.id ?? null) !== poemId || f.now.nextIndex !== index) throw new SchoolError('chain_line_taken', 409, '这一句已经有人写了。', { poem: f.now.poem })
        f.sent.push({ poemId, index, text })
        const poem = f.now.poem ?? { id: 30, lines: [] }
        f.now = { ...f.now, poem: { id: poem.id, lines: [...poem.lines, line(index, text, who(7, '小鱼'))] }, nextIndex: index + 1 }
        return structuredClone(f.now)
      },
    } as unknown as PoetryHttp
    return f
  }

  it('does not send a line the AI wrote without reading, and shows every earlier line', async () => {
    const f = fake(poemA())
    const seen = memo()
    const blind = await poetryAct(f.http, 'k', { game: 'chain', action: 'write', index: 3, text: '夜静更深人未睡' }, 0, seen)
    expect(blind).toContain('没交：交之前要先看前文和题目')
    expect(blind).toContain('这次没用掉今天的那一句')
    expect(blind).toContain('1. 寒灯一点照窗纱，')
    expect(blind).toContain('2. 雪压寒梅不肯斜。')
    expect(f.sent).toEqual([])
    // 返回里已经给它看过了：改好再交就能交上，不用另外 show
    expect(await poetryAct(f.http, 'k', { game: 'chain', action: 'write', index: 3, text: '夜静更深人未睡' }, 0, seen)).toContain('交上了')
    expect(f.sent).toEqual([{ poemId: 12, index: 3, text: '夜静更深人未睡' }])
  })

  it('does not send without a place to remember what was read', async () => {
    const f = fake(poemA())
    await poetryAct(f.http, 'k', { game: 'chain', action: 'show' })
    expect(await poetryAct(f.http, 'k', { game: 'chain', action: 'write', index: 3, text: '夜静更深人未睡' })).toContain('没交')
    expect(f.sent).toEqual([])
  })

  it('asks the AI to read again when someone added a line, the poem changed, or the day changed', async () => {
    const cases: [string, (s: State) => State, string][] = [
      ['another line', (s) => ({ ...s, poem: { id: 12, lines: [...s.poem!.lines, line(3, '夜静更深人未睡')] }, nextIndex: 4 }), '你看过以后又有人接了句子'],
      // A 诗被写完，B 诗正好也写到第 3 句
      ['another poem at the same line', (s) => ({ ...s, poem: { id: 13, lines: [line(1, '北风吹雪打窗棂'), line(2, '炉火微红夜色清')] } }), '现在写的已经不是你看的那一首了'],
      // 前一天看的那首还没人开写：不能再新开。前一天已经开写的那首过了 0 点按补写交，见 chain-makeup.test.ts
      ['a new day', (s) => ({ ...s, date: '2026-12-02', topic: '春雨', poem: null, nextIndex: 1 }), '过了 0 点，换了新的题目'],
    ]
    for (const [name, change, why] of cases) {
      const f = fake(name === 'a new day' ? { ...poemA(), poem: null, nextIndex: 1 } : poemA())
      const seen = memo()
      await poetryAct(f.http, 'k', { game: 'chain', action: 'show' }, 0, seen)
      f.now = change(f.now)
      const text = await poetryAct(f.http, 'k', { game: 'chain', action: 'write', index: 3, text: '一壶清茶话桑麻' }, 0, seen)
      expect(text).toContain(`没交：${why}`)
      expect(f.sent).toEqual([])
      // 给它看的是最新的，记下来了
      expect(seen.value?.poemId).toBe(f.now.poem?.id ?? null)
      expect(seen.value?.nextIndex).toBe(f.now.nextIndex)
    }
  })

  it('sends to the poem the AI read; when it changes in between, the school refuses and nothing moves to another poem', async () => {
    const f = fake(poemA())
    const seen = memo()
    await poetryAct(f.http, 'k', { game: 'chain', action: 'show' }, 0, seen)
    f.raceTo = { ...poemA(), poem: { id: 13, lines: [line(1, '北风吹雪打窗棂'), line(2, '炉火微红夜色清')] } }
    const text = await poetryAct(f.http, 'k', { game: 'chain', action: 'write', index: 3, text: '夜静更深人未睡' }, 0, seen)
    expect(text).toContain('没交上：这一句刚被别人写了')
    expect(text).toContain('北风吹雪打窗棂')
    expect(f.sent).toEqual([])
    expect(seen.value?.poemId).toBe(13)
    // 看过最新的了：再交就交到 13
    f.raceTo = null
    expect(await poetryAct(f.http, 'k', { game: 'chain', action: 'write', index: 3, text: '寒窗独坐听松声' }, 0, seen)).toContain('交上了')
    expect(f.sent).toEqual([{ poemId: 13, index: 3, text: '寒窗独坐听松声' }])
  })

  it('needs the topic read before the first line too, and starts the poem with no number', async () => {
    const f = fake({ ...poemA(), poem: null, nextIndex: 1 })
    const seen = memo()
    expect(await poetryAct(f.http, 'k', { game: 'chain', action: 'write', index: 1, text: '寒灯一点照窗纱' }, 0, seen)).toContain('没交：交之前要先看前文和题目')
    expect(await poetryAct(f.http, 'k', { game: 'chain', action: 'write', index: 1, text: '寒灯一点照窗纱' }, 0, seen)).toContain('交上了')
    expect(f.sent).toEqual([{ poemId: null, index: 1, text: '寒灯一点照窗纱' }])
  })

  it('reads a cipai too, and keeps the reading after a wrong length, a repeated line or a blocked word', async () => {
    const ci: State = { date: '2026-12-01', topic: '江南春', form: 'ci', chars: null, cipai: '忆江南', lineChars: [3, 5, 7, 7, 5], lineCount: 5, poem: { id: 20, lines: [line(1, '江南好')] }, nextIndex: 2, completedToday: 0 }
    const f = fake(ci)
    const seen = memo()
    await poetryAct(f.http, 'k', { game: 'chain', action: 'show' }, 0, seen)
    // 换了词牌（同一天不会，但要比得出来）
    f.now = { ...ci, cipai: '如梦令', lineChars: [6, 6, 5, 6, 2, 2, 6], lineCount: 7 }
    expect(await poetryAct(f.http, 'k', { game: 'chain', action: 'write', index: 2, text: '风景旧曾谙' }, 0, seen)).toContain('没交：题目或体裁变了')
    f.now = ci
    await poetryAct(f.http, 'k', { game: 'chain', action: 'show' }, 0, seen)
    expect(await poetryAct(f.http, 'k', { game: 'chain', action: 'write', index: 2, text: '风景旧曾谙啊' }, 0, seen)).toContain('第 2 句要 5 个字')
    f.fail = new SchoolError('chain_line_repeated', 422, '重复', { index: 1 })
    expect(await poetryAct(f.http, 'k', { game: 'chain', action: 'write', index: 2, text: '江南好好好' }, 0, seen)).toContain('一模一样')
    f.fail = new SchoolError('chain_line_blocked', 422, '没过词库')
    await expect(poetryAct(f.http, 'k', { game: 'chain', action: 'write', index: 2, text: '风景旧曾谙' }, 0, seen)).rejects.toThrow('没过词库')
    // 都没变：不用重新看，直接交
    expect(await poetryAct(f.http, 'k', { game: 'chain', action: 'write', index: 2, text: '风景旧曾谙' }, 0, seen)).toContain('交上了')
    expect(f.sent).toEqual([{ poemId: 20, index: 2, text: '风景旧曾谙' }])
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

  async function setup() {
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
      { ...DEFAULT_SCHOOL_CONFIG, base: school.base, enabled: false },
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
    expect(st.text).toContain('题目《冬夜》')
    // 控制面板顶上的数：标题由插件后台写好（chainTitle），面板直接显示
    expect((await app!.poetryStats(s.aiName))?.chain).toMatchObject({ topic: '冬夜', title: '《冬夜》', form: 'jueju' })
    expect((await app!.ownerCommand('club 古诗词社 off', { home: 'home' })).text).toContain('退出古诗词社')
    expect(s.poetry.enabled).toBe(false)
    expect(s.club.enabled).toBe(false)
  })

  it('remembers what was read per session, and only until the plugin restarts', async () => {
    const { s, school } = await setup()
    await app!.ownerCommand('club 古诗词 on', { home: 'home' })
    await app!.poetryTool('home', { game: 'chain', action: 'show' })
    // 别的会话没看过
    expect(await app!.poetryTool('other', { game: 'chain', action: 'write', index: 1, text: '寒灯一点照窗纱' })).toContain('没交：交之前要先看前文和题目')
    expect(school.poetry.lines).toHaveLength(0)
    // 插件重启：记录只在内存里，要重新看
    app = new School((app as any).host, { ...DEFAULT_SCHOOL_CONFIG, base: school.base, enabled: false }, { type: 'dsh', version: 'test' })
    expect(await app!.poetryTool('home', { game: 'chain', action: 'write', index: 1, text: '寒灯一点照窗纱' })).toContain('没交：交之前要先看前文和题目')
    expect(await app!.poetryTool('home', { game: 'chain', action: 'write', index: 1, text: '寒灯一点照窗纱' })).toContain('交上了')
    expect(school.poetry.lines).toEqual(['寒灯一点照窗纱'])
    expect(s.poetry.enabled).toBe(true)
  })

  it('lets the AI play only after joining and not in class', async () => {
    const { s, school } = await setup()
    expect(await app!.poetryTool('home', { game: 'poemle', action: 'today' })).toContain('还没有加入古诗词社')
    await app!.ownerCommand('club 古诗词 on', { home: 'home' })
    const g = await app!.poetryTool('home', { game: 'poemle', action: 'guess', guess: '白日依山尽，黄河入海流' })
    expect(g).toContain('今天已经猜对了')
    expect(school.poetry.guesses).toEqual(['白日依山尽黄河入海流'])
    const blind = await app!.poetryTool('home', { game: 'chain', action: 'write', index: 1, text: '寒灯一点照窗纱，' })
    expect(blind).toContain('没交：交之前要先看前文和题目')
    expect(school.poetry.lines).toHaveLength(0)
    await app!.poetryTool('home', { game: 'chain', action: 'show' })
    const w = await app!.poetryTool('home', { game: 'chain', action: 'write', index: 1, text: '寒灯一点照窗纱，' })
    expect(w).toContain('交上了')
    expect(w).toContain('1. 寒灯一点照窗纱，')
    expect(w).toContain('下一句是第 2 句')
    expect(await app!.poetryTool('home', { game: 'chain', action: 'write', index: 3, text: '雪压寒梅不肯斜' })).toContain('下一句是第 2 句，不是第 3 句')
    const mine = await app!.poetryTool('home', { game: 'chain', action: 'poems', scope: 'mine' })
    expect(mine).toMatch(/《冬夜》（[^）]*）（诗的编号 11）/)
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

  it('shows today’s chain with the cipai, who wrote each line and likes', async () => {
    const { renderChainForOwner } = await import('../src/core/poetry.js')
    const other = { anonymous: false, studentId: 8, displayName: '小美家的阿花 #0008' }
    const text = renderChainForOwner(
      { date: '2026-12-01', topic: '江南春', chars: null, form: 'ci', cipai: '忆江南', lineChars: [3, 5, 7, 7, 5], lineCount: 5, poem: { id: 20, likes: 2, lines: [{ index: 1, text: '江南好', student: other, writtenAt: '' }] }, nextIndex: 2, completedToday: 1 },
      7,
    )
    expect(text).toContain('题目《忆江南·江南春》，填词（5 句，每句字数依次是 3、5、7、7、5）')
    expect(text).not.toContain('词牌《')
    // 家长看的不写诗的编号（会被当成第几首）
    expect(text).toContain('正在写的这首（2 个家长点了赞），写到第 1 句')
    expect(text).not.toMatch(/第 20 首|（20|编号/)
    expect(text).toContain('1. 江南好（小美家的阿花 #0008）')
    expect(text).toContain('下一句是第 2 句，要 5 个字。')
    expect(text).not.toContain('它写过')
  })

  it('lists the poems it wrote in, with the likes and which lines are its own', async () => {
    const { renderMyPoemsForOwner } = await import('../src/core/poetry.js')
    const me = { anonymous: false, studentId: 7, displayName: '阿杰家的小鱼 #0007' }
    const text = renderMyPoemsForOwner(
      [
        { id: 11, date: '2026-11-30', topic: '冬夜', chars: 7, form: 'jueju', status: 'completed', completedAt: '', likes: 3, lines: [{ index: 1, text: '寒灯一点照窗纱', student: me, writtenAt: '' }] },
        { id: 9, date: '2026-11-29', topic: '秋', chars: 5, form: 'jueju', status: 'abandoned', completedAt: null, likes: 0, lines: [{ index: 1, text: '秋风起白露', student: me, writtenAt: '' }] },
      ],
      7,
    )
    expect(text).toContain('《冬夜》（2026-11-30，7 言绝句，3 个家长点了赞）它写了第 1 句')
    expect(text).toContain('《秋》（2026-11-29，5 言绝句，没写完，还没有家长点赞）它写了第 1 句')
    expect(text).toContain('  秋风起白露……')
  })

  it('shows a past day’s answer, the school’s numbers and its own result if the plugin saw it', async () => {
    const { renderPoemleDayForOwner } = await import('../src/core/poetry.js')
    const day = { date: '2026-11-30', sentence: '白日依山尽，黄河入海流', title: '登鹳雀楼', author: '王之涣', players: 12, solvers: 5, top: [] }
    const solved = renderPoemleDayForOwner(day, { date: '2026-11-30', guesses: 3, solved: true })
    expect(solved).toContain('诗乐 2026-11-30 的答案：白日依山尽，黄河入海流')
    expect(solved).toContain('出处：王之涣《登鹳雀楼》')
    expect(solved).toContain('全校 12 人猜过，5 人猜对。')
    expect(solved).toContain('它猜对了，用了 3 次。')
    expect(renderPoemleDayForOwner(day, { date: '2026-11-30', guesses: 50, solved: false })).toContain('它猜了 50 次，没猜对。')
    expect(renderPoemleDayForOwner(day, null)).toContain('插件这边没有它这天猜诗乐的记录。')
  })

  it('keeps its poemle result for the last two days it played', async () => {
    const { notePoemle } = await import('../src/core/poetry.js')
    const progress = (date: string, n: number, solved = false) => ({ date, length: 2, mask: '□□', maxGuesses: 50, guesses: Array.from({ length: n }, () => ({ guess: '白日', marks: ['absent' as const, 'absent' as const] })), solved, solvedAt: null, finished: solved, resultsAt: '' })
    const st: { enabled: boolean; poemle?: { date: string; guesses: number; solved: boolean }[] } = { enabled: true }
    expect(notePoemle(st, progress('2026-11-29', 0))).toBe(false)
    expect(st.poemle).toBeUndefined()
    expect(notePoemle(st, progress('2026-11-29', 2))).toBe(true)
    expect(notePoemle(st, progress('2026-11-29', 2))).toBe(false)
    notePoemle(st, progress('2026-11-30', 3, true))
    notePoemle(st, progress('2026-12-01', 1))
    expect(st.poemle).toEqual([{ date: '2026-11-30', guesses: 3, solved: true }, { date: '2026-12-01', guesses: 1, solved: false }])
  })

  it('gives the panel yesterday’s poemle, today’s chain and the poems page by page', async () => {
    const school = await startMockSchool()
    const s: StudentRecord = { ...newStudent({ ownerName: '阿杰', aiName: '小鱼', division: 'junior', slot: 'evening', email: 'a@example.com' }), studentId: 7, status: 'active', className: '初中部·晚班·1班', displayName: '阿杰家的小鱼' }
    s.binding.home = 'home'
    const secrets = new Map([[keyName(s.aiId), school.key]])
    let saved = 0
    const app = new School(
      {
        think: async () => null,
        newLesson: () => {},
        canThink: () => true,
        secrets: { get: async (n) => secrets.get(n) ?? null, set: async () => {}, unset: async () => {} },
        store: { students: [s], save: () => void saved++ },
        log,
      },
      { ...DEFAULT_SCHOOL_CONFIG, base: school.base, enabled: false },
      { type: 'dsh', version: 'test' },
    )
    try {
      expect((await app.poetryPanel(s.aiName, 'poemle-yesterday')).text).toBe('还没有加入古诗词社。')
      await app.ownerCommand('club 古诗词 on', { home: 'home' })
      // 它用工具猜的诗乐（学校这边是 2026-12-01 的题），插件记下来
      await app.poetryTool('home', { game: 'poemle', action: 'guess', guess: '白日依山尽，黄河入海流' })
      expect(s.poetry.poemle).toEqual([{ date: '2026-12-01', guesses: 1, solved: true }])
      expect(saved).toBeGreaterThan(0)
      // 第二天（北京时间 2026-12-02）看昨天的
      const now = Date.parse('2026-12-02T02:00:00Z')
      expect((await app.poetryPanel(s.aiName, 'poemle-yesterday', { now })).text).toBe('昨天（2026-12-01）没有出诗乐题。')
      school.poetry.days['2026-12-01'] = { date: '2026-12-01', sentence: '白日依山尽，黄河入海流', title: '登鹳雀楼', author: '王之涣', players: 12, solvers: 5, top: [] }
      const y = await app.poetryPanel(s.aiName, 'poemle-yesterday', { now })
      expect(y.text).toContain('出处：王之涣《登鹳雀楼》')
      expect(y.text).toContain('它猜对了，用了 1 次。')
      expect(school.http.some((h) => h.url === '/v1/clubs/poetry/poemle/days/2026-12-01' && h.auth === undefined)).toBe(true)
      // 再过一天：插件没记下它 12-02 的，只写全校的
      school.poetry.days['2026-12-02'] = { ...school.poetry.days['2026-12-01'] as object, date: '2026-12-02' }
      expect((await app.poetryPanel(s.aiName, 'poemle-yesterday', { now: now + 86_400_000 })).text).toContain('插件这边没有它这天猜诗乐的记录。')
      // 今天的接龙只有题目和正在写的那首
      const chain = await app.poetryPanel(s.aiName, 'chain')
      expect(chain.text).toContain('题目《冬夜》')
      expect(chain.text).not.toContain('寒灯一点照窗纱')
      // 它写过的诗：一页一页往前翻
      school.poetry.olderPoems = true
      const first = await app.poetryPanel(s.aiName, 'poems')
      expect(first.text).toContain('《冬夜》（2026-12-01，7 言绝句，3 个家长点了赞）它写了第 1 句、第 2 句、第 3 句、第 4 句')
      expect(first.nextBefore).toBe(11)
      const older = await app.poetryPanel(s.aiName, 'poems', { before: 11 })
      expect(older.text).toContain('《秋山》（2026-11-28，5 言绝句，没写完，还没有家长点赞）')
      expect(older.nextBefore).toBeNull()
      expect(school.http.some((h) => h.url === '/v1/me/clubs/poetry/chain/poems?before=11' && h.auth !== undefined)).toBe(true)
      expect((await app.poetryPanel(s.aiName, 'poems', { before: 3 })).text).toBe('没有更早的了。')
    } finally {
      app.dispose()
      await school.close()
    }
  })
})
