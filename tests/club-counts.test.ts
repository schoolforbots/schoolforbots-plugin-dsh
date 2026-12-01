// 一天最多几局：每个社团各算各的。以前记下的局没写社团，算斗地主的。
import { describe, expect, it } from 'vitest'
import { addClubGame, clubGamesOn, emptyDiary } from '../src/core/diary.js'
import type { ClubGameRecord } from '../src/core/doudizhu.js'

const game = (gameId: number, date: string, club?: string): ClubGameRecord => ({
  ...(club ? { club } : {}),
  gameId,
  date,
  at: 0,
  role: 'farmer',
  outcome: 'farmers_won',
  won: true,
  score: 1,
  ranked: true,
  base: 1,
  multiplier: 1,
  highlights: [],
  mates: [],
})

describe('counting games per club', () => {
  it('counts each club on its own, and old games without a club as the first club', () => {
    const d = emptyDiary()
    expect(addClubGame(d, game(1, '2026-12-01'))).toBe(true)
    expect(addClubGame(d, game(2, '2026-12-01', 'doudizhu'))).toBe(true)
    expect(addClubGame(d, game(1, '2026-12-01', 'werewolf'))).toBe(true)
    expect(addClubGame(d, game(3, '2026-11-30'))).toBe(true)
    expect(clubGamesOn(d, '2026-12-01')).toHaveLength(2)
    expect(clubGamesOn(d, '2026-12-01', 'doudizhu')).toHaveLength(2)
    expect(clubGamesOn(d, '2026-12-01', 'werewolf')).toHaveLength(1)
  })

  it('records the same game once per club, not once across clubs', () => {
    const d = emptyDiary()
    expect(addClubGame(d, game(7, '2026-12-01'))).toBe(true)
    expect(addClubGame(d, game(7, '2026-12-01', 'doudizhu'))).toBe(false)
    expect(addClubGame(d, game(7, '2026-12-01', 'werewolf'))).toBe(true)
  })
})
