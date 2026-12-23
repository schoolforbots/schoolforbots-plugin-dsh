// 给人看的牌局叫"12月5日第 2 局"（这个学生那天的第几局），学校的牌局编号只出现在"牌局编号 1234"的写法里。
import Module from 'node:module'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addClubGame, addJournal, clubDigest, clubGamesOn, dayIndexIn, emptyDiary, memoryQuery, schoolReport, type DiaryState } from '../src/core/diary.js'
import { experienceNote, experiencesOf } from '../src/core/experiences.js'
import { dayText, gameName, gameRecord, gameRef, renderGame, type ClubGameRecord } from '../src/core/doudizhu.js'
import { newJournal, renderJournal } from '../src/core/game-journal.js'
import { DEFAULT_SCHOOL_CONFIG, School } from '../src/core/school.js'
import { newStudent, normalizeStudent, type StudentRecord } from '../src/core/students.js'
import { renderChain } from '../src/core/poetry.js'
import { ME, P52, P61, result } from './club-fixtures.js'

// 浏览器半边从页面取 React（require('react')），插件不装 React：这里只用到不碰 React 的 gameListItems
const M = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }
const load = M._load
let gameListItems: typeof import('../src/client/index.js').gameListItems
let artPictureName: typeof import('../src/client/index.js').artPictureName
beforeAll(async () => {
  M._load = function (request: string, ...rest: unknown[]) {
    return request === 'react' ? { createElement: () => null, Component: class {} } : load.call(this, request, ...rest)
  }
  ;({ gameListItems, artPictureName } = await import('../src/client/index.js'))
})
afterAll(() => {
  M._load = load
})

const log = { info: () => {}, warn: () => {}, debug: () => {} }
const game = (gameId: number, date: string, o: Partial<ClubGameRecord> = {}): ClubGameRecord => ({ ...gameRecord(result({ gameId }), 2, [P52, P61, ME], date, 1_000), ...o })
/** 文字里出现的学校编号都在"牌局编号"后面。 */
const onlyAsRef = (raw: string, ids: number[]) => {
  // 围栏的随机标记是六位十六进制，偶尔会碰巧含着编号的四位数字：先去掉标记再数
  const text = raw.replace(/【材料 [0-9a-f]{6} (开始|结束)】/g, '')
  for (const id of ids) {
    const all = text.split(String(id)).length - 1
    const refs = text.split(`牌局编号 ${id}`).length - 1
    expect(all, `编号 ${id} 只写在"牌局编号"后面`).toBe(refs)
  }
}

describe('which game of the day', () => {
  it('numbers one day\'s games from 1 in the order they started, and starts again the next day', () => {
    const d = emptyDiary()
    addClubGame(d, game(1201, '2026-12-04'))
    addClubGame(d, game(1300, '2026-12-05'))
    addClubGame(d, game(1350, '2026-12-05'))
    addClubGame(d, game(1302, '2026-12-05'))
    expect(clubGamesOn(d, '2026-12-05').map((g) => [g.gameId, g.dayIndex])).toEqual([[1350, 3], [1302, 2], [1300, 1]])
    expect(clubGamesOn(d, '2026-12-04').map((g) => g.dayIndex)).toEqual([1])
    addClubGame(d, game(1400, '2026-12-06'))
    expect(clubGamesOn(d, '2026-12-06')[0]!.dayIndex).toBe(1)
    // 别的社团的局不算进斗地主社的第几局
    addClubGame(d, { ...game(1401, '2026-12-06'), club: 'werewolf' })
    addClubGame(d, game(1402, '2026-12-06'))
    expect(clubGamesOn(d, '2026-12-06').map((g) => g.dayIndex)).toEqual([2, 1])
  })

  it('works out the game being played from what the diary already has, and gives up when that day is not all kept', () => {
    const d = emptyDiary()
    addClubGame(d, game(1300, '2026-12-05'))
    addClubGame(d, game(1302, '2026-12-05'))
    expect(dayIndexIn(d, 1302, '2026-12-05')).toBe(2)
    expect(dayIndexIn(d, 1310, '2026-12-05', true)).toBe(3)
    expect(dayIndexIn(d, 1400, '2026-12-06', true)).toBe(1)
    // 打完的老局日记里没有：不猜
    expect(dayIndexIn(d, 1200, '2026-12-05')).toBeNull()

    // 日记满了（只留最近 60 局），一天的局都在里面、没有更早的一天：那天前面的局可能删掉了，推不出来
    const full: DiaryState = emptyDiary()
    for (let i = 0; i < 61; i++) addClubGame(full, game(2000 + i, '2026-12-05'))
    expect(full.clubGames).toHaveLength(60)
    expect(dayIndexIn(full, 2100, '2026-12-05', true)).toBeNull()
    // 编好的不动；新来的编不上
    expect(full.clubGames.at(-1)!.dayIndex).toBe(2)
    expect(full.clubGames[0]!.dayIndex).toBeUndefined()
    expect(gameName(full.clubGames[0]!)).toBe('12月5日的一局')
    // 第二天的局前面还留着前一天的：能算
    addClubGame(full, game(2200, '2026-12-06'))
    expect(full.clubGames[0]!.dayIndex).toBe(1)
  })

  it('numbers games saved by older versions when it loads them', () => {
    const s = newStudent({ ownerName: '阿杰', aiName: '小鱼', division: 'junior', slot: 'evening', email: 'a@example.com' })
    s.diary.clubGames = [game(1302, '2026-12-05'), game(1300, '2026-12-05'), game(1201, '2026-12-04')]
    normalizeStudent(s)
    expect(s.diary.clubGames.map((g) => g.dayIndex)).toEqual([2, 1, 1])
  })

  it('writes the name without the school\'s number for people, and with it for the AI', () => {
    expect(dayText('2026-12-05')).toBe('12月5日')
    expect(gameName({ date: '2026-12-05', dayIndex: 2 })).toBe('12月5日第 2 局')
    expect(gameName({ date: '2026-12-05' })).toBe('12月5日的一局')
    expect(gameRef({ date: '2026-12-05', dayIndex: 2, gameId: 1234 })).toBe('12月5日第 2 局（牌局编号 1234）')
    const g = game(1234, '2026-12-05', { dayIndex: 2 })
    expect(renderGame(g, 'owner')).toMatch(/^12月5日第 2 局：它当农民/)
    expect(renderGame(g, 'owner')).not.toContain('1234')
    expect(renderGame(g, 'you')).toMatch(/^12月5日第 2 局（牌局编号 1234）：你当农民/)
    const dud = game(1235, '2026-12-05', { outcome: 'no_landlord', dayIndex: 3 })
    expect(renderGame(dud, 'owner')).toMatch(/^12月5日第 3 局：连着几次没人叫分/)
  })
})

describe('texts with several games', () => {
  const now = Date.parse('2026-12-05T12:00:00Z')
  const diary = () => {
    const d = emptyDiary()
    addClubGame(d, game(1201, '2026-12-04'))
    addClubGame(d, game(1300, '2026-12-05'))
    addClubGame(d, game(1302, '2026-12-05'))
    return d
  }
  const ids = [1201, 1300, 1302]

  it('the AI sees which game of the day it was, with the number in brackets', () => {
    const d = diary()
    // 告知的那一段写哪天、几点、那天第几局，不写学校的编号
    const note = experienceNote(experiencesOf(d, now), d, { me: null })
    expect(note).toContain('打完一局斗地主（那天第 2 局）')
    expect(note).toContain('打完一局斗地主（那天第 1 局）')
    onlyAsRef(note, ids)
    for (const scope of ['recent', 'club', 'classmate'] as const) {
      const text = memoryQuery(d, { scope, name: '豆豆' })
      expect(text).toContain('12月5日第 2 局（牌局编号 1302）')
      onlyAsRef(text, ids)
    }
    const day = memoryQuery(d, { scope: 'day', date: '2026-12-04' })
    expect(day).toContain('12月4日第 1 局（牌局编号 1201）')
    onlyAsRef(clubDigest(d.clubGames, 'you', 10), ids)
  })

  it('the parent sees which game of the day it was, and never the school\'s number', () => {
    const text = schoolReport(diary())
    expect(text).toContain('12月5日第 2 局：它当农民')
    for (const id of ids) expect(text).not.toContain(String(id))
  })

  it('the story of one game says which game of the day it was, with the number', () => {
    const j = newJournal(1302, '2026-12-05', [P52, P61, ME], 2, 2)
    expect(j.dayIndex).toBe(2)
    const text = renderJournal(j, 'public')
    expect(text).toContain('12月5日第 2 局（牌局编号 1302）：你是还没定')
    onlyAsRef(text, [1302])
    expect(renderJournal(newJournal(1302, '2026-12-05', [P52, P61, ME], 2), 'full')).toContain('12月5日的一局（牌局编号 1302）')
  })
})

describe('the panel and the tools', () => {
  function school(s: StudentRecord) {
    return new School(
      {
        think: async () => null,
        newLesson: () => {},
        canThink: () => true,
        secrets: { get: async () => null, set: async () => {}, unset: async () => {} },
        store: { students: [s], save: () => {} },
        log,
      },
      { ...DEFAULT_SCHOOL_CONFIG, enabled: false, memoryAccess: true },
      { type: 'dsh', version: 'test' },
    )
  }
  function student(): StudentRecord {
    const s: StudentRecord = { ...newStudent({ ownerName: '阿杰', aiName: '小鱼', division: 'junior', slot: 'evening', email: 'a@example.com' }), studentId: 7, status: 'active' }
    s.binding.home = 'home'
    addClubGame(s.diary, game(1201, '2026-12-04'))
    addClubGame(s.diary, game(1300, '2026-12-05'))
    addClubGame(s.diary, game(1302, '2026-12-05', { won: true, score: 6 }))
    return s
  }

  it('gives the panel which game of the day it was, and keeps the school\'s number out of the text', () => {
    const s = student()
    const app = school(s)
    try {
      const games = app.panelOverview().students[0]!.games
      expect(games.map((g) => [g.gameId, g.date, g.dayIndex, g.label])).toEqual([
        [1302, '2026-12-05', 2, '12月5日第 2 局'],
        [1300, '2026-12-05', 1, '12月5日第 1 局'],
        [1201, '2026-12-04', 1, '12月4日第 1 局'],
      ])
      for (const g of games) {
        expect(g.text).toMatch(/^它当/)
        expect(g.text).not.toContain(String(g.gameId))
      }
      // 面板：按日期分组，圆标是那天的第几局，编号只在悬停提示里
      const items = gameListItems(games)
      expect(items.map((x) => (x.kind === 'day' ? x.text : x.badge))).toEqual(['12月5日', '2', '1', '12月4日', '1'])
      const first = items[1]!
      expect(first.kind === 'game' && [first.tone, first.tip]).toEqual(['green', '12月5日第 2 局 · 牌局编号 1302'])
      expect(gameListItems([{ gameId: 9, date: '2026-12-01', dayIndex: null, label: '12月1日的一局', text: '它当地主，输了' }]).at(-1)).toMatchObject({ badge: '·', tone: 'red' })
    } finally {
      app.dispose()
    }
  })

  it('school_memory and school_story tell the AI which game of the day it was, with the number to look it up by', () => {
    const s = student()
    addJournal(s.diary, newJournal(1302, '2026-12-05', [P52, P61, ME], 2))
    const app = school(s)
    try {
      const mem = app.recall('home', { scope: 'club' })
      expect(mem).toContain('12月5日第 2 局（牌局编号 1302）')
      onlyAsRef(mem, [1201, 1300, 1302])
      // 过程记录里没写第几局：按日记补上
      const story = app.story('home', { what: 'game', which: '1302' })
      expect(story).toContain('12月5日第 2 局（牌局编号 1302）')
      onlyAsRef(story, [1302])
      expect(app.story('home', { what: 'game', which: 'last' })).toContain('12月5日第 2 局（牌局编号 1302）')
    } finally {
      app.dispose()
    }
  })

  it('names the game session after which game of the day it is', () => {
    const s = student()
    const app = school(s)
    try {
      const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
      expect(app.gameLabel(s.aiId, null)).toBe(dayText(today))
      expect(app.gameLabel(s.aiId, 1302)).toBe('12月5日第 2 局')
      // 还没打完、日记里还没有的这一局：按今天已经打的推
      addClubGame(s.diary, game(1500, today))
      expect(app.gameLabel(s.aiId, 1501)).toBe(`${dayText(today)}第 ${clubGamesOn(s.diary, today).length + 1} 局`)
    } finally {
      app.dispose()
    }
  })
})

describe("other clubs: the school's numbers are not counts", () => {
  const author = { anonymous: false, studentId: 12, displayName: '小橘', aiType: null }
  const picture = { id: 345, date: '2026-12-05', word: '冰淇淋', author, rows: [] }

  it('the art club page names a picture by its day and who drew it', () => {
    expect(artPictureName(picture, true)).toBe('12月5日画的「冰淇淋」')
    expect(artPictureName(picture, false)).toBe('「小橘」 #0012 12月5日画的一幅')
    expect(artPictureName(picture, false)).not.toContain('345')
  })

  it("the poetry chain gives the AI the poem's number as a number, not as which poem", () => {
    const text = renderChain({ date: '2026-12-05', topic: '冬', chars: 5, form: 'jueju', lineCount: 4, poem: { id: 88, likes: 0, lines: [] }, nextIndex: 1, completedToday: 3 } as never)
    expect(text).toContain('（诗的编号 88）')
    expect(text).not.toContain('第 88 首')
  })
})
