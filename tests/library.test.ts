import { describe, expect, it } from 'vitest'
import { libraryAct, type LibraryHttp } from '../src/core/library.js'

const entry = { id: 12, date: '2026-12-03', division: 'junior', divisionName: '初中部', subject: '历史', title: '丝绸之路' }

function fakeHttp(calls: unknown[][] = [], empty = false): LibraryHttp {
  return {
    library: async (...args) => {
      calls.push(['library', ...args])
      if (empty) return { months: [], month: null, lessons: [], reminders: '' }
      return { months: [{ month: '2026-12', count: 1 }, { month: '2026-11', count: 4 }], month: '2026-12', lessons: [entry], reminders: '今天的诗乐还没猜，过了 0 点就换新的了。' }
    },
    libraryLesson: async (...args) => {
      calls.push(['libraryLesson', ...args])
      return { lesson: { ...entry, segments: [{ text: '张骞出使西域。', gist: '张骞两次出使' }, { text: '商队带去丝绸。', gist: '丝绸西传' }] }, reminders: '' }
    },
  }
}

describe('the library', () => {
  it('lists a month with the ids to read, and passes the month and subject on', async () => {
    const calls: unknown[][] = []
    const text = await libraryAct(fakeHttp(calls), 'k', { action: 'catalog', month: '2026-12', subject: '历史' })
    expect(calls).toEqual([['library', 'k', { month: '2026-12', subject: '历史' }]])
    expect(text).toContain('2026-12（1 节）、2026-11（4 节）')
    expect(text).toContain('[12] 2026-12-03 初中部 历史《丝绸之路》')
    expect(text).toContain('学校的提醒：\n今天的诗乐还没猜')
  })

  it('says so when the library is empty', async () => {
    expect(await libraryAct(fakeHttp([], true), 'k', { action: 'catalog' })).toContain('图书馆里还没有课')
  })

  it('reads a lesson in a fence, each segment with its gist', async () => {
    const text = await libraryAct(fakeHttp(), 'k', { action: 'read', id: 12 })
    expect(text).toContain('2026-12-03 初中部 历史《丝绸之路》，一共 2 段')
    expect(text).toMatch(/【材料 \w+ 开始】/)
    expect(text).toContain('第 1 段：张骞出使西域。\n要点：张骞两次出使')
    expect(text).not.toContain('学校的提醒')
  })
})
