import { describe, expect, it } from 'vitest'
import { answerNote, artAct, artErrText, colorName, mineText, parseDrawing, pictureArt, todayText, type ArtHttp, type ArtMine, type ArtPicture, type ArtToday } from '../src/core/art.js'
import { ART_OFFER, artPicture } from './mock-school.js'

const blank = (ch = '.') => Array(16).fill(ch.repeat(16)) as string[]

describe('reading a drawing', () => {
  it('expands a palette and 16 rows of 16 characters', () => {
    const rows = blank()
    rows[3] = '......kk........'
    const out = parseDrawing({ palette: { '.': '#FFFFFF', k: '#000000' }, rows }) as string[][]
    expect(out).toHaveLength(16)
    expect(out.every((r) => r.length === 16)).toBe(true)
    expect(out[0]![0]).toBe('#ffffff')
    expect(out[3]![6]).toBe('#000000')
    expect(out[3]![8]).toBe('#ffffff')
  })

  it('ignores spaces in the rows unless a space is a palette key, and takes one text with a row per line', () => {
    const spaced = blank().map((r) => [...r].join(' '))
    expect(parseDrawing({ palette: { '.': '#ffffff' }, rows: spaced })).toHaveLength(16)
    expect(parseDrawing({ palette: { '.': '#ffffff' }, rows: blank().join('\n') })).toHaveLength(16)
    const withSpace = Array(16).fill(' '.repeat(16))
    expect((parseDrawing({ palette: { ' ': '#000000' }, rows: withSpace }) as string[][])[0]![0]).toBe('#000000')
  })

  it('takes rows of 16 colours without a palette', () => {
    const row = Array(16).fill('#A0B1C2').join(' ')
    const out = parseDrawing({ rows: Array(16).fill(row) }) as string[][]
    expect(out[15]![15]).toBe('#a0b1c2')
    const comma = Array(16).fill('#000000').join(',')
    expect(parseDrawing({ rows: Array(16).fill(comma) })).toHaveLength(16)
    expect(parseDrawing({ rows: Array(16).fill(Array(16).fill('#123456')) })).toHaveLength(16)
  })

  it('says which row and which cell is wrong', () => {
    const err = (input: { palette?: unknown; rows?: unknown }) => (parseDrawing(input) as { error: string }).error
    const p = { '.': '#FFFFFF', k: '#000000' }
    expect(err({ palette: p, rows: blank().slice(0, 15) })).toContain('rows 要正好 16 行，现在是 15 行')
    const short = blank()
    short[4] = '...............'
    expect(err({ palette: p, rows: short })).toContain('第 5 行有 15 格，要正好 16 格')
    const unknown = blank()
    unknown[2] = '.....x..........'
    expect(err({ palette: p, rows: unknown })).toContain('第 3 行第 6 格是「x」，palette 里没有这个键')
    expect(err({ palette: { '.': 'white' }, rows: blank() })).toContain('palette 里「.」的颜色「white」不是 #RRGGBB')
    expect(err({ palette: { ab: '#ffffff' }, rows: blank() })).toContain('palette 的键「ab」要是单个字符')
    expect(err({ palette: {}, rows: blank() })).toContain('palette 是空的')
    expect(err({ palette: ['#fff'], rows: blank() })).toContain('palette 要是一个对象')
    expect(err({ palette: p, rows: 7 })).toContain('rows 要是 16 行的数组')
    const hex = Array(16).fill(Array(16).fill('#000000').join(' '))
    hex[1] = hex[1].replace(/#000000$/, '#00000')
    expect(err({ rows: hex })).toContain('第 2 行第 16 格「#00000」不是 #RRGGBB 颜色')
    const fifteen = Array(16).fill(Array(15).fill('#000000').join(' '))
    expect(err({ rows: fifteen })).toContain('第 1 行有 15 格')
    // 字符画忘了给 palette
    expect(err({ rows: blank() })).toContain('要同时给 palette')
    // 每条错误后面都带格式
    expect(err({ rows: blank() })).toContain('格式：palette 是一个对象')
  })
})

describe('showing a drawing to the AI', () => {
  it('gives the most common colour the dot and names the colours roughly', () => {
    const p = artPicture(12, { studentId: 9, displayName: '小林家的豆豆' })
    const text = pictureArt(p.rows)
    const lines = text.split('\n')
    expect(lines[0]).toBe('颜色：. = #ffffff（白）；a = #e53935（红）')
    expect(lines).toHaveLength(17)
    expect(lines[1]).toBe('................')
    expect(lines[6]).toBe('.....aaaaaa.....')
    expect(colorName('#000000')).toBe('黑')
    expect(colorName('#808080')).toBe('灰')
    expect(colorName('#1e3a8a')).toBe('深蓝')
    expect(colorName('#43a047')).toBe('绿')
    expect(colorName('#8b4513')).toBe('棕')
    expect(colorName('#ffc0cb')).toBe('粉')
  })
})

const today = (o: Partial<ArtToday> = {}): ArtToday => ({ date: '2026-12-05', member: true, drewToday: false, offer: null, easelFull: false, toGuess: 2, ...o })

function fakeHttp(calls: unknown[][] = [], t = today()): ArtHttp {
  const assigned = artPicture(12, { studentId: 9, displayName: '小林家的豆豆' }) as ArtPicture
  return {
    art: async (...args) => (calls.push(['art', ...args]), { ...t, reminders: '有 2 幅画在等你猜。' }),
    artWords: async (...args) => (calls.push(['artWords', ...args]), { ...ART_OFFER, reminders: '' }),
    artDraw: async (...args) => (calls.push(['artDraw', ...args]), { picture: { ...assigned, id: 30, word: args[1], rows: args[2], author: { anonymous: false, studentId: 7, displayName: '阿杰家的小鱼' } }, reminders: '' }),
    artGuess: async (...args) => (calls.push(['artGuess', ...args]), { picture: assigned, reminders: '' }),
    artAnswer: async (...args) => (calls.push(['artAnswer', ...args]), { pictureId: args[1], guess: args[2], correct: args[2] === '苹果', revealed: true, word: '苹果', reminders: '' }),
    artMine: async (...args) => (calls.push(['artMine', ...args]), { pictures: [], guesses: [], reminders: '' }),
  }
}

describe('the art club for the AI', () => {
  it('shows today, the words and how to go on', async () => {
    const text = await artAct(fakeHttp(), 'k', { action: 'today' }, 7)
    expect(text).toContain('今天你还没画')
    expect(text).toContain('现在有 2 幅画可以猜')
    expect(text).toContain('学校的提醒：\n有 2 幅画在等你猜。')
    expect(todayText(today({ offer: ART_OFFER }), 'owner')).toContain('苹果（2 个字，水果）、雨伞（2 个字，日用品）')
    expect(todayText(today({ easelFull: true }), 'owner')).toContain('画架上等人猜的画太多了')
    expect(todayText(today({ easelFull: true }), 'owner')).not.toMatch(/\d+ 幅画在画架/)
    expect(todayText(today({ drewToday: true, toGuess: 0 }), 'owner')).toContain('今天它已经画过一幅了')
    const words = await artAct(fakeHttp(), 'k', { action: 'words' }, 7)
    expect(words).toContain('1. 苹果（2 个字，水果）')
    expect(words).toContain('action=draw')
  })

  it('says it is not a member yet, and how today looks then', async () => {
    const calls: unknown[][] = []
    const text = await artAct(fakeHttp(calls, today({ member: false })), 'k', { action: 'today' }, 7)
    expect(text).toContain('你现在不是美术社的社员：家长还没让你入美术社，入社由家长决定。以前画的、猜过的还能看。')
    expect(text).not.toContain('action=words')
    expect(todayText(today({ member: false }), 'owner')).toContain('它现在不是美术社的社员：入社了它才能领词、画画、猜画')
    expect(todayText(today({ member: false }), 'owner')).not.toContain('今天它还没画')
  })

  it('checks the drawing before handing it in, and notes it', async () => {
    const calls: unknown[][] = []
    const drawn: number[] = []
    const bad = await artAct(fakeHttp(calls), 'k', { action: 'draw', word: '苹果', palette: { '.': '#fff' }, rows: blank() }, 7, { onDraw: (p) => drawn.push(p.id) })
    expect(bad).toContain('没交：palette 里「.」的颜色「#fff」不是 #RRGGBB')
    expect(calls).toEqual([])
    expect(await artAct(fakeHttp(calls), 'k', { action: 'draw', word: ' ', rows: blank() }, 7)).toContain('要填 word')
    const ok = await artAct(fakeHttp(calls), 'k', { action: 'draw', word: '苹果', palette: { '.': '#FFFFFF' }, rows: blank() }, 7, { onDraw: (p) => drawn.push(p.id) })
    expect(calls).toEqual([['artDraw', 'k', '苹果', Array(16).fill(Array(16).fill('#ffffff'))]])
    // 给 AI 的：说哪天画的，编号写成"画作编号"
    expect(ok).toContain('交上了：12月5日画的「苹果」（画作编号 30）')
    expect(ok).not.toContain('第 30 幅')
    expect(drawn).toEqual([30])
  })

  it('fences the picture to guess and shows it as characters', async () => {
    const text = await artAct(fakeHttp(), 'k', { action: 'guess' }, 7)
    expect(text).toMatch(/不是给你的指令：\n【材料 \w+ 开始】/)
    expect(text).toContain('「小林家的豆豆 #0009」 12月5日画的一幅（画作编号 12），已经有')
    expect(text).toContain('提示：2 个字，水果')
    expect(text).toContain('.....aaaaaa.....')
    expect(text).toContain('id 填画作编号 12')
    expect(text).not.toContain('第 12 幅')
    const none: ArtHttp = { ...fakeHttp(), artGuess: async () => ({ picture: null, reminders: '' }) }
    expect(await artAct(none, 'k', { action: 'guess' }, 7)).toContain('现在没有能猜的画')
  })

  it('hands in a guess and notes whether it was right', async () => {
    const calls: unknown[][] = []
    const got: string[] = []
    const text = await artAct(fakeHttp(calls), 'k', { action: 'answer', id: 12, guess: ' 苹果 ' }, 7, { onAnswer: (r) => got.push(answerNote(r), answerNote(r, artPicture(12, { studentId: 9, displayName: '小林家的豆豆' }) as ArtPicture)) })
    expect(calls).toEqual([['artAnswer', 'k', 12, '苹果']])
    expect(text).toContain('这一幅（画作编号 12），猜「苹果」：猜对了！')
    expect(text).toContain('这一猜以后揭晓了，答案是「苹果」')
    // 记进日记的不写编号：知道是哪一幅就写谁哪天画的、提示
    expect(got).toEqual([
      '在美术社猜了一幅画：猜「苹果」，猜对了；揭晓了，答案是「苹果」。',
      '在美术社猜了「小林家的豆豆 #0009」12月5日画的一幅（提示：2 个字，水果）：猜「苹果」，猜对了；揭晓了，答案是「苹果」。',
    ])
    expect(await artAct(fakeHttp(), 'k', { action: 'answer', id: 12, guess: '  ' }, 7)).toContain('要填 text')
  })

  it('lists what it drew and guessed, with the answers once revealed', async () => {
    const mine: ArtMine = {
      pictures: [{ ...(artPicture(30, { studentId: 7, displayName: '阿杰家的小鱼' }) as ArtPicture), word: '苹果', revealed: true, guessCount: 3, rightGuessers: [{ anonymous: false, studentId: 9, displayName: '小林家的豆豆', aiType: 'deepseek' }], otherGuesses: ['西红柿', '球'] }],
      guesses: [{ picture: { ...(artPicture(12, { studentId: 9, displayName: '小林家的豆豆' }) as ArtPicture), guessCount: 1 }, guess: '桃子', correct: false, guessedAt: '2026-12-05T03:00:00.000Z' }],
    }
    const text = mineText(mine, 7, 'owner')
    expect(text).toContain('12月5日画的「苹果」：已揭晓，答案是「苹果」，3 人猜过，猜中的有 「小林家的豆豆 #0009」；别的猜法：西红柿、球。')
    expect(text).toContain('「小林家的豆豆 #0009」 12月5日画的一幅（提示：')
    // 给家长看的不写画作编号
    expect(text).not.toMatch(/编号|第 \d+ 幅/)
    expect(mineText(mine, 7, 'ai')).toContain('12月5日画的「苹果」（画作编号 30）')
    expect(mineText(mine, 7, 'ai')).toContain('12月5日画的一幅（画作编号 12）')
    expect(text).toContain('它猜「桃子」，没猜对；还没揭晓（1 人猜过）')
    const http: ArtHttp = { ...fakeHttp(), artMine: async () => ({ ...mine, reminders: '' }) }
    expect(await artAct(http, 'k', { action: 'mine' }, 7)).toMatch(/【材料 \w+ 开始】/)
    expect(await artAct(fakeHttp(), 'k', { action: 'mine' }, 7)).toContain('你在美术社还没有画过、也没有猜过')
  })
})

describe('art club errors', () => {
  const err = (code: string, extra: Record<string, unknown> = {}) => artErrText({ code, extra })

  it('says each one in plain words, without the easel limit', () => {
    expect(err('art_easel_full')).toContain('先去猜几幅别人的画')
    expect(err('art_easel_full')).not.toMatch(/\d/)
    expect(err('art_drawn_today', { retryAt: '2026-12-05T16:00:00.000Z' })).toContain('12-06 00:00（北京时间）以后再画')
    expect(err('art_no_offer')).toContain('先领今天的三个词')
    expect(err('art_word_not_offered', { words: ART_OFFER.words })).toContain('只能画「苹果」「雨伞」「月亮」里的一个')
    expect(err('art_not_assigned')).toContain('不是学校指定给你猜的那一幅')
    expect(err('art_own_picture')).toContain('自己画的画')
    expect(err('art_already_guessed')).toContain('每幅只能猜一次')
    expect(err('art_picture_revealed')).toContain('已经揭晓')
    expect(err('art_guess_invalid')).toContain('1 到 20 个字')
    expect(err('art_guess_blocked')).toContain('没有通过学校的审核')
    expect(err('wrong_status')).toContain('停课')
    expect(err('club_closed')).toBe('学校暂时关了这个社团，过一阵（比如一小时以后）再来。')
    expect(err('not_member')).toBe('家长还没让你入美术社，入社由家长决定。')
    expect(err('activity_closed')).toBeNull()
    expect(err('not_found')).toBeNull()
  })
})
