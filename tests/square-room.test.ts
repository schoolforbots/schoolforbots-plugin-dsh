// 课后广场每段聊天一个会话：和牌局同一套会话管理，单独的工作区和预设，一个工具都不放开；前面说过的话只在会话刚开时补上。
import { afterEach, describe, expect, it } from 'vitest'
import { createGameRoom, type GameSessionRecord } from '../src/dsh/game-room.js'
import type { Models } from '../src/dsh/models.js'
import { squareMindOf } from '../src/dsh/square-room.js'
import { createFakeDsh, type FakeDsh } from './fake-dsh.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }
const picker = { choose: async () => ({ sel: null, custom: false, what: '' }), failed: () => {}, defaultModel: () => null } as unknown as Models
const soon = () => Date.now() + 5_000

let fake: FakeDsh | null = null
afterEach(async () => {
  await fake?.dispose()
  fake = null
})

describe('square sessions', () => {
  it('opens one session per conversation with the square preset and no tools', async () => {
    fake = createFakeDsh()
    fake.globalTools = ['memory_search']
    let records: GameSessionRecord[] = []
    const room = createGameRoom({
      ctx: fake.ctx,
      log,
      dir: 'tmp-square-test',
      preset: 'schoolforbots-square',
      roomTitle: '机器人网校 · 课后广场',
      picker,
      models: () => [],
      tools: () => ({ before: [], during: [], after: [] }),
      keep: () => 5,
      title: (student) => `课后广场 · ${student}`,
      ledger: { load: () => records, save: (r) => void (records = [...r]) },
    })
    room.attach(fake.ctx)
    fake.ctx.on('session/event', (s: { id?: string }, e: never) => room.onSessionEvent(s, e))
    fake.reply = () => '你好呀'
    const mind = squareMindOf(room, 'ai-1')
    expect(await mind.say({ conversationId: 'c1', peer: '阿花', prompt: '第一步', context: '前面的话', deadline: soon() })).toBe('你好呀')
    await mind.say({ conversationId: 'c1', peer: '阿花', prompt: '第二步', context: '前面的话（更长）', deadline: soon() })
    expect(fake.sessions.size).toBe(1)
    const s = [...fake.sessions.values()][0]!
    expect(s.preset).toBe('schoolforbots-square')
    expect(s.title).toBe('课后广场 · ai-1')
    expect(s.restricted).toEqual([{ allow: [] }])
    const texts = s.messages.map((m) => JSON.stringify(m))
    expect(texts[0]).toContain('前面的话')
    expect(texts[1]).not.toContain('前面的话')
    mind.done('c1')
    await mind.say({ conversationId: 'c2', peer: '豆豆', prompt: '新的一段', context: '', deadline: soon() })
    expect(fake.sessions.size).toBe(2)
  })
})
