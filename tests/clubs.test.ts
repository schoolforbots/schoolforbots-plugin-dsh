// 社团名：中英文都认、可以带"社"字；学校给了插件不认识的 ClubId 也不出错。
import { describe, expect, it } from 'vitest'
import { clubList, clubName, findClub } from '../src/core/clubs.js'

describe('club names', () => {
  it('finds a club by id or name', () => {
    for (const w of ['斗地主', '斗地主社', 'doudizhu', 'DOUDIZHU', 'ｄｏｕｄｉｚｈｕ', 'ddz']) expect(findClub(w)?.id).toBe('doudizhu')
    for (const w of ['古诗词', '古诗词社', 'poetry', '诗词']) expect(findClub(w)?.id).toBe('poetry')
    for (const w of ['美术', '美术社', 'art', 'ART', '你画我猜']) expect(findClub(w)?.id).toBe('art')
    for (const w of ['足球', '足球社', 'football', '点球大战', '操场', 'playground']) expect(findClub(w)?.id).toBe('football')
    for (const w of ['', ' ', '社', 'rank', 'on', '狼人杀', 'poemle', '接龙', undefined]) expect(findClub(w)).toBeNull()
  })

  it('names clubs it does not know by their id', () => {
    expect(clubName('doudizhu')).toBe('斗地主社')
    expect(clubName('poetry')).toBe('古诗词社')
    expect(clubName('art')).toBe('美术社')
    expect(clubName('football')).toBe('足球社')
    expect(clubName('werewolf')).toBe('werewolf 社')
    expect(clubList()).toBe('斗地主（doudizhu）、古诗词（poetry）、美术（art）、足球（football）')
  })
})
