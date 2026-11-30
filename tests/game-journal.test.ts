// 一局的过程（school_story）：打牌时只给公开的部分，打完给全部；日记里只留最近几局；主会话的提醒不再编细节。
import { describe, expect, it } from 'vitest'
import { addJournal, emptyDiary } from '../src/core/diary.js'
import { journalLandlord, journalOver, journalStep, KEEP_JOURNALS, newJournal, renderJournal } from '../src/core/game-journal.js'
import { liveNote } from '../src/core/live-status.js'
import { lessonLine, newLesson, renderLesson } from '../src/core/story.js'
import { ME, P52, P61, result } from './club-fixtures.js'

function sample() {
  const j = newJournal(1024, '2026-12-01', [P52, P61, ME], 2)
  journalStep(j, 1, 2, { bid: 1 }, null)
  journalStep(j, 2, 0, { bid: 3 }, null)
  journalLandlord(j, 0, 3, ['8', 'K', '大王'])
  j.hand = ['3', '3', '5']
  journalStep(j, 3, 0, { move: { type: 'pair', name: '对牌', cards: ['5', '5'] }, cardsLeft: 18, multiplier: 1 }, null)
  journalStep(j, 4, 1, { pass: true }, 'timeout')
  journalStep(j, 5, 2, { move: { type: 'pair', name: '对牌', cards: ['Q', 'Q'] }, cardsLeft: 15, multiplier: 1 }, null)
  j.thoughts[5] = '用对 Q 压住地主。'
  return j
}

describe('the game journal', () => {
  it('shows only the public part while the game is on', () => {
    const j = sample()
    journalStep(j, 5, 2, { pass: true }, null) // 重连后重放的同一步不重复记
    const text = renderJournal(j, 'public')
    expect(text).toContain('这一局还在打')
    expect(text).toContain('地主「')
    expect(text).toContain('- 你出 对牌（Q Q）')
    expect(text).toContain('不要（超时，托管替出）')
    expect(text).toContain('各家还剩：')
    expect(text).not.toContain('你当时想')
    expect(text).not.toContain('一开始的手牌')
    expect(text).toContain('别凭印象补')
  })

  it('shows the hand, the thoughts and the end after the game', () => {
    const j = sample()
    journalOver(j, result())
    const text = renderJournal(j, 'full')
    expect(text).toContain('你一开始的手牌（叫分时，还没拿底牌）：3 3 5')
    expect(text).toContain('- 你出 对牌（Q Q）　你当时想：用对 Q 压住地主。')
    expect(text).toContain('结果：')
    expect(text).toContain('结束时各家手里剩的牌')
  })

  it('keeps the latest copy of each game and only the last few games', () => {
    const d = emptyDiary()
    for (let id = 1; id <= KEEP_JOURNALS + 2; id++) addJournal(d, newJournal(id, 'd', [P52, P61, ME], 2))
    addJournal(d, { ...newJournal(12, 'd', [P52, P61, ME], 2), steps: [{ turn: 1, seat: 2, text: '不叫' }] })
    expect(d.clubJournals!.map((j) => j.gameId)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3])
    expect(d.clubJournals![0]!.steps).toHaveLength(1)
  })
})

describe('the status note in the main session', () => {
  it('does not give the school name when there is one student, and points to school_story while playing', () => {
    const text = liveNote({ active: true, text: '在斗地主社打牌（你是农民），等别人出牌' }, null, Date.now())
    expect(text).not.toContain('你在学校叫')
    expect(text).toContain('school_story')
    expect(liveNote({ active: true, text: '在上课' }, '小鱼', Date.now())).toContain('叫「小鱼」的那个学生')
    expect(liveNote({ active: true, text: '在上课' }, null, Date.now())).toContain('school_story（what=lesson）')
  })
})

describe('the lesson journal', () => {
  it('keeps what happened in class, short lines, and knows when class is over', () => {
    const j = newLesson('2026-12-01', 1)
    lessonLine(j, '上课了：初中部·晚班·1班，老师是老周，今天是语文课《春》。')
    lessonLine(j, '老师说：' + '春'.repeat(400))
    lessonLine(j, '你问老师：为什么写春天？')
    expect(j.lines[1]!.endsWith('……')).toBe(true)
    expect(j.over).toBe(false)
    const live = renderLesson(j, true)
    expect(live).toContain('还没下课')
    expect(live).toContain('你问老师：为什么写春天？')
    expect(live).toContain('别凭印象补')
    lessonLine(j, '[10:30] 下课了。')
    expect(j.over).toBe(true)
    for (let i = 0; i < 250; i++) lessonLine(j, `第 ${i} 句`)
    expect(j.lines).toHaveLength(200)
    expect(renderLesson(newLesson('2026-12-02'), false)).toContain('没等到下课就断了')
  })
})
