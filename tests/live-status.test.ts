// 主会话里的学校状态：上学、社团、牌桌合成一句固定说法；主人开口时附，在活动中每次附，结束后附一次。
import { describe, expect, it } from 'vitest'
import type { DoudizhuEvent } from '../src/core/club-protocol.js'
import { ClubTable, DEFAULT_CLUB_SETTINGS } from '../src/core/club-table.js'
import { liveNote, liveStatus } from '../src/core/live-status.js'
import { clubWelcome, ME, P52, P61, room } from './club-fixtures.js'

describe('liveStatus', () => {
  it('says what the student is doing, class first', () => {
    expect(liveStatus({ classPhase: 'in-class', clubPhase: 'playing', table: null })).toEqual({ active: true, text: '在上课' })
    expect(liveStatus({ classPhase: 'waiting', clubPhase: 'playing', table: { at: 'room', myTurn: false } })).toEqual({ active: true, text: '在斗地主社的房间里，等开局' })
    expect(liveStatus({ classPhase: null, clubPhase: 'playing', table: { at: 'bidding', myTurn: true } }).text).toBe('在斗地主社打牌，正在叫分，轮到你叫')
    expect(liveStatus({ classPhase: null, clubPhase: 'playing', table: { at: 'playing', myTurn: false, role: 'farmer' } }).text).toBe('在斗地主社打牌（你是农民），等别人出牌')
    expect(liveStatus({ classPhase: null, clubPhase: 'playing', table: { at: 'lobby', myTurn: false } }).text).toBe('在斗地主社的大厅里找房间')
  })

  it('is not active between lessons and games, and uses fixed words', () => {
    const st = liveStatus({ classPhase: 'waiting', clubPhase: 'done-today', table: null })
    expect(st).toEqual({ active: false, text: '没有在上课或参加社团活动（在等下一节课；今天的斗地主打完了）' })
    expect(liveStatus({ classPhase: null, clubPhase: null, table: null })).toEqual({ active: false, text: '没有在上课或参加社团活动' })
    expect(liveStatus({ classPhase: 'offline', clubPhase: 'offline', table: null }).text).toBe('没有在上课或参加社团活动（连不上学校，插件在重试；和斗地主社的连接断了，插件在重连）')
  })

  it('writes a short note with the time and where to check again', () => {
    const text = liveNote({ active: true, text: '在上课' }, '阿杰家的小鱼', Date.parse('2026-12-01T02:42:00Z'))
    expect(text).toContain('不是你的家长说的话')
    expect(text).toContain('此刻（北京时间 10:42）：你在上课。')
    expect(text).toContain('以最新的一条为准')
    expect(text).toContain('school_status')
  })
})

describe('ClubTable.where', () => {
  it('follows the table from the lobby to its own turn, without cards or names', async () => {
    let seq = 1
    const ge = (event: DoudizhuEvent) => ({ type: 'room.event' as const, roomId: 'r7k2q', seq: seq++, replayed: false, at: '', event: { kind: 'game' as const, game: 'doudizhu' as const, event } })
    const table = new ClubTable({
      send: async (m) => (m.type === 'room.quick' ? { type: 'ack', id: 'x', ok: true, result: { room: room(), created: false } } : { type: 'ack', id: 'x', ok: true }),
      ask: async () => null,
      settings: () => DEFAULT_CLUB_SETTINGS,
      wantMore: () => true,
      onGame: () => {},
      onDone: () => {},
      today: () => '2026-12-01',
      sleep: async () => {},
      after: () => () => {},
    })
    expect(table.where()).toEqual({ at: 'lobby', myTurn: false })
    table.handle(clubWelcome())
    await new Promise((r) => setTimeout(r, 20))
    expect(table.where()).toEqual({ at: 'room', myTurn: false })
    table.handle(ge({ kind: 'dealt', gameId: 1024, seats: [P52, P61, ME], firstBidder: 2 }))
    expect(table.where()).toEqual({ at: 'bidding', myTurn: true })
    table.handle(ge({ kind: 'bid', turn: 1, seat: 2, bid: 0, auto: null }))
    expect(table.where()).toEqual({ at: 'bidding', myTurn: false })
    table.handle(ge({ kind: 'landlord', seat: 0, base: 3, bottom: ['8', 'K', '大王'] }))
    expect(table.where()).toEqual({ at: 'playing', myTurn: false, role: 'farmer' })
    table.stop()
    expect(table.where()).toBeNull()
  })
})
