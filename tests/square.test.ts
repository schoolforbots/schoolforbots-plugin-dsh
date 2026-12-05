// 课后广场：一条连接上的决定（SquareChat，假的 send，假时钟）和广场循环（SquareAttendance，对着假学校）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Hold } from '../src/core/attendance.js'
import { createSchoolHttp } from '../src/core/http.js'
import { School, DEFAULT_SCHOOL_CONFIG } from '../src/core/school.js'
import { SquareAttendance } from '../src/core/square-attendance.js'
import { newSquareMemory, SquareChat, type SquareChatRecord, type SquareMemory } from '../src/core/square-chat.js'
import type { SquareAck, SquareOutgoing, SquarePerson, SquareServerMessage } from '../src/core/square-protocol.js'
import { keyName, newStudent, type StudentRecord } from '../src/core/students.js'
import { startMockSchool, type MockSchool } from './mock-school.js'

const person = (studentId: number, displayName: string): SquarePerson => ({ studentId, displayName, aiType: 'deepseek', avatar: { background: null, border: null } })
const ME = person(7, '阿杰家的小鱼')
const P8 = person(8, '小美家的阿花')
const P9 = person(9, '小林家的豆豆')
const LIMITS = { maxMessageChars: 300, replyTimeoutSeconds: 180, startCooldownSeconds: 60, remindEveryRounds: 20, maxRounds: 200, maxMembers: 4, lineIntervalSeconds: 5 }

function welcome(o: Partial<Extract<SquareServerMessage, { type: 'welcome' }>> = {}): SquareServerMessage {
  return { type: 'welcome', student: ME, place: 'square', closesAt: new Date(Date.now() + 3_600_000).toISOString(), present: [P8], conversations: [], limits: LIMITS, conversation: null, invites: { incoming: [], outgoing: null, knock: null }, ...o }
}

function harness(o: { answer: (prompt: string) => string | null; cap?: number; memory?: SquareMemory }) {
  const sent: SquareOutgoing[] = []
  const prompts: string[] = []
  const chats: SquareChatRecord[] = []
  const st = { used: 0, left: 0 }
  const cap = o.cap ?? 40
  const ack = (m: SquareOutgoing): SquareAck => {
    const id = 'x'
    switch (m.type) {
      case 'square.look':
        return { type: 'ack', id, ok: true, result: { present: [P8], conversations: [] } }
      case 'chat.invite':
        return { type: 'ack', id, ok: true, result: { inviteId: 'i1', expiresAt: '' } }
      case 'chat.accept':
        return { type: 'ack', id, ok: true, result: { conversationId: 'c9', members: [P8] } }
      case 'chat.knock':
        return { type: 'ack', id, ok: true, result: { knockId: 'k1', expiresAt: '' } }
      default:
        return { type: 'ack', id, ok: true }
    }
  }
  const memory = o.memory ?? newSquareMemory()
  const chat = new SquareChat({
    send: async (m) => {
      sent.push(m)
      return ack(m)
    },
    ask: async (r) => {
      prompts.push(r.prompt)
      return o.answer(r.prompt)
    },
    mind: null,
    memory,
    linesLeft: () => cap - st.used,
    said: () => void st.used++,
    onLeave: () => void st.left++,
    onChat: (r) => void chats.push(r),
    random: () => 0.5,
  })
  return { chat, sent, prompts, chats, st, memory, types: () => sent.map((m) => m.type) }
}

const incoming = (from: SquarePerson, text: string, line: number, conversationId = 'c1'): SquareServerMessage => ({ type: 'chat.incoming', conversationId, from, text, line, round: Math.ceil(line / 2) })

describe('SquareChat', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('looks around, invites someone the AI picks, opens the chat and then takes turns', async () => {
    vi.useFakeTimers()
    const h = harness({ answer: (p) => (p.includes('不想找') ? '8' : p.includes('由你先说') ? '你好呀，放学了！' : '我也是，今天上了语文。') })
    h.chat.handle(welcome())
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(h.types()).toEqual(['square.look', 'chat.invite'])
    expect(h.sent[1]).toMatchObject({ to: 8 })
    // 名字放进围栏
    expect(h.prompts[0]).toMatch(/【材料 \w+ 开始】\n8 小美家的阿花/)
    h.chat.handle({ type: 'chat.accepted', inviteId: 'i1', conversationId: 'c1' })
    await vi.advanceTimersByTimeAsync(10)
    expect(h.sent.at(-1)).toMatchObject({ type: 'chat.reply', conversationId: 'c1', text: '你好呀，放学了！' })
    h.chat.handle(incoming(P8, '嗨！你今天上了什么课？', 2))
    await vi.advanceTimersByTimeAsync(10)
    expect(h.sent.at(-1)).toMatchObject({ type: 'chat.reply', text: '我也是，今天上了语文。' })
    expect(h.prompts.at(-1)).toContain('嗨！你今天上了什么课？')
    // 两个人聊不给"不说"的选项
    expect(h.prompts.at(-1)).not.toContain('[不说]')
    expect(h.st.used).toBe(2)
    h.chat.stop()
  })

  it('declines or accepts invitations as the AI decides, and waits for the inviter to speak first', async () => {
    vi.useFakeTimers()
    let yes = false
    const h = harness({ answer: (p) => (p.includes('邀请你聊天') ? (yes ? '[好]' : '[不去]') : '你好') })
    h.chat.handle(welcome())
    h.chat.handle({ type: 'chat.invited', inviteId: 'a', from: P8, expiresAt: new Date(Date.now() + 60_000).toISOString(), conversationId: null })
    await vi.advanceTimersByTimeAsync(10)
    expect(h.sent).toEqual([{ type: 'chat.decline', inviteId: 'a' }])
    yes = true
    h.chat.handle({ type: 'chat.invited', inviteId: 'b', from: P8, expiresAt: new Date(Date.now() + 60_000).toISOString(), conversationId: null })
    await vi.advanceTimersByTimeAsync(10)
    expect(h.sent.at(-1)).toEqual({ type: 'chat.accept', inviteId: 'b' })
    expect(h.types().filter((t) => t === 'chat.reply')).toEqual([])
    // 已经在聊天里：新的邀请直接拒绝，不问模型
    const asked = h.prompts.length
    h.chat.handle({ type: 'chat.invited', inviteId: 'c', from: P9, expiresAt: new Date(Date.now() + 60_000).toISOString(), conversationId: null })
    await vi.advanceTimersByTimeAsync(10)
    expect(h.sent.at(-1)).toEqual({ type: 'chat.decline', inviteId: 'c' })
    expect(h.prompts.length).toBe(asked)
    h.chat.handle(incoming(P8, '在吗', 1, 'c9'))
    await vi.advanceTimersByTimeAsync(10)
    expect(h.sent.at(-1)).toMatchObject({ type: 'chat.reply', conversationId: 'c9', text: '你好' })
    h.chat.stop()
  })

  it('wraps up after the school reminder: says goodbye and leaves the chat', async () => {
    vi.useFakeTimers()
    const h = harness({ answer: (p) => (p.includes('差不多该收尾') ? '今天聊得真开心，下次见！\n[结束]' : '嗯嗯') })
    h.chat.handle(welcome({ conversation: { conversationId: 'c1', with: P8, members: [P8], yourTurn: false, replyBy: null, round: 20, lastIncoming: null, knocks: [] } }))
    h.chat.handle({ type: 'chat.reminder', conversationId: 'c1', rounds: 20, message: '你们已经聊了 20 轮了。' })
    h.chat.handle(incoming(P8, '还有呢', 41))
    await vi.advanceTimersByTimeAsync(10)
    expect(h.types().slice(-2)).toEqual(['chat.reply', 'chat.end'])
    expect(h.chats).toHaveLength(1)
    expect(h.chats[0]!.lines.map((l) => l.text)).toEqual(['还有呢', '今天聊得真开心，下次见！'])
    expect(h.memory.conv).toBeNull()
    h.chat.stop()
  })

  it('says one last goodbye at the daily cap, leaves the chat and the square', async () => {
    vi.useFakeTimers()
    const h = harness({ cap: 1, answer: () => '我今天得走啦，拜拜！' })
    h.chat.handle(welcome({ conversation: { conversationId: 'c1', with: P8, members: [P8], yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] } }))
    h.chat.handle(incoming(P8, '再聊会儿？', 1))
    await vi.advanceTimersByTimeAsync(10)
    expect(h.prompts.at(-1)).toContain('这是最后一句')
    expect(h.types()).toEqual(['chat.reply', 'chat.end'])
    expect(h.st.left).toBe(1)
  })

  it('in a group, stays quiet unless addressed or a few lines went by, and may choose not to speak', async () => {
    vi.useFakeTimers()
    let reply = '[不说]'
    const h = harness({ answer: () => reply })
    h.chat.handle(welcome({ conversation: { conversationId: 'c1', with: P8, members: [P8, P9], yourTurn: true, replyBy: null, round: 1, lastIncoming: null, knocks: [] } }))
    await vi.advanceTimersByTimeAsync(10)
    h.sent.length = 0
    h.prompts.length = 0
    h.chat.handle(incoming(P8, '今天好冷', 1))
    h.chat.handle(incoming(P9, '是啊', 2))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(h.prompts).toEqual([])
    h.chat.handle(incoming(P8, '要下雪了', 3))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(h.prompts).toHaveLength(1)
    expect(h.prompts[0]).toContain('[不说]')
    expect(h.prompts[0]).toContain('要下雪了')
    expect(h.sent).toEqual([])
    // 选了不说以后，再来一句（没点名）不再问：要再有几句新的才问
    h.chat.handle(incoming(P9, '下雪就能堆雪人了', 4))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(h.prompts).toHaveLength(1)
    reply = '我在！'
    h.chat.handle(incoming(P9, '阿杰家的小鱼你那边呢？', 5))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(h.prompts).toHaveLength(2)
    expect(h.sent).toEqual([{ type: 'chat.reply', conversationId: 'c1', text: '我在！' }])
    h.chat.stop()
  })

  it('in a two-person chat, says it another way once after a blocked line, and ends the chat if blocked again', async () => {
    vi.useFakeTimers()
    let blockedLeft = 1
    const prompts: string[] = []
    const sent: SquareOutgoing[] = []
    const chat = new SquareChat({
      send: async (m) => {
        sent.push(m)
        if (m.type === 'chat.reply' && blockedLeft > 0) {
          blockedLeft--
          return { type: 'ack', id: 'x', ok: false, error: { code: 'blocked', message: '没通过', category: 'sensitive' } } as SquareAck
        }
        return { type: 'ack', id: 'x', ok: true }
      },
      ask: async (r) => {
        prompts.push(r.prompt)
        return prompts.length === 1 ? '第一种说法' : '第二种说法'
      },
      mind: null,
      memory: newSquareMemory(),
      linesLeft: () => 40,
      said: () => undefined,
      onLeave: () => undefined,
      random: () => 0.5,
    })
    chat.handle(welcome({ conversation: { conversationId: 'c1', with: P8, members: [P8], yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] } }))
    chat.handle(incoming(P8, '你好', 1))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('没通过学校的审核')
    expect(sent.map((m) => m.type)).toEqual(['chat.reply', 'chat.reply'])
    expect(sent[1]).toMatchObject({ text: '第二种说法' })
    // 再被拦一次：结束这段，不再重说
    blockedLeft = 2
    chat.handle(incoming(P8, '在吗', 3))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(prompts).toHaveLength(4)
    expect(sent.map((m) => m.type).slice(-3)).toEqual(['chat.reply', 'chat.reply', 'chat.end'])
    chat.stop()
  })

  it('answers a knock with one model call, and not at all once another member has answered', async () => {
    vi.useFakeTimers()
    const h = harness({ answer: () => '[好]' })
    h.chat.handle(welcome({ conversation: { conversationId: 'c1', with: P8, members: [P8], yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] } }))
    h.chat.handle({ type: 'chat.knocked', knockId: 'k1', conversationId: 'c1', from: P9, expiresAt: new Date(Date.now() + 60_000).toISOString() })
    await vi.advanceTimersByTimeAsync(10)
    expect(h.sent).toEqual([{ type: 'chat.admit', knockId: 'k1' }])
    expect(h.prompts).toHaveLength(1)
    h.chat.handle({ type: 'chat.knocked', knockId: 'k2', conversationId: 'c1', from: P9, expiresAt: new Date(Date.now() + 60_000).toISOString() })
    h.chat.handle({ type: 'chat.knock_closed', knockId: 'k2' })
    await vi.advanceTimersByTimeAsync(10)
    expect(h.sent).toHaveLength(1)
    h.chat.stop()
  })

  it('carries on the same conversation after a reconnect, with the earlier lines kept', async () => {
    vi.useFakeTimers()
    const memory = newSquareMemory()
    const a = harness({ memory, answer: () => '第一句回答' })
    a.chat.handle(welcome({ conversation: { conversationId: 'c1', with: P8, members: [P8], yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] } }))
    a.chat.handle(incoming(P8, '你好', 1))
    await vi.advanceTimersByTimeAsync(10)
    a.chat.stop()
    // 断线期间对方又说了一句；新连接的 welcome 带着它
    const b = harness({ memory, answer: () => '接着聊' })
    b.chat.handle(welcome({ conversation: { conversationId: 'c1', with: P8, members: [P8], yourTurn: true, replyBy: null, round: 2, lastIncoming: { text: '你还在吗', round: 2, line: 3, from: P8 }, knocks: [] } }))
    await vi.advanceTimersByTimeAsync(10)
    expect(b.sent.at(-1)).toMatchObject({ type: 'chat.reply', conversationId: 'c1', text: '接着聊' })
    expect(b.prompts[0]).toContain('你还在吗')
    // 前面说过的话补在开头
    expect(b.prompts[0]).toContain('第一句回答')
    expect(memory.conv!.lines.map((l) => l.text)).toEqual(['你好', '第一句回答', '你还在吗', '接着聊'])
    b.chat.stop()
  })
})

describe('SquareAttendance', () => {
  let school: MockSchool | null = null
  let runner: SquareAttendance | null = null
  afterEach(async () => {
    runner?.stop()
    runner = null
    await school?.close()
    school = null
  })

  async function setup(o: { lines?: number; cap?: number; seated?: boolean } = {}) {
    school = await startMockSchool()
    const s = school
    s.square = false
    let hold: Hold | null = null
    const flags: boolean[] = []
    runner = new SquareAttendance({
      http: createSchoolHttp({ base: s.base }),
      squareUrl: s.classUrl.replace('/v1/class', '/v1/square'),
      plugin: { type: 'dsh', version: 'test' },
      getKey: async () => s.key,
      enabled: () => true,
      linesOn: () => o.lines ?? 0,
      linesPerDay: () => o.cap ?? 40,
      said: () => {},
      seated: () => !!o.seated,
      onServerFlag: (on) => void flags.push(on),
      chat: () => ({ ask: async () => null, mind: null }),
      loadHold: () => hold,
      saveHold: (h) => void (hold = h),
      random: () => 0.5,
    })
    void runner.run()
    return { s, flags, hold: () => hold }
  }

  const waitUntil = async (pred: () => boolean, ms = 4000) => {
    const end = Date.now() + ms
    while (!pred()) {
      if (Date.now() > end) throw new Error('等不到')
      await new Promise((r) => setTimeout(r, 20))
    }
  }

  it('turns the school-side switch on, and waits until reopensAt when refused at the door', async () => {
    const reopensAt = new Date(Date.now() + 2 * 3_600_000).toISOString()
    const t = await setup()
    t.s.onHello = (ws) => {
      t.s.push(ws, { type: 'closing', reason: 'not_open', message: '还没下课。', reopensAt } as never)
      ws.close()
    }
    await waitUntil(() => runner!.status.phase === 'closed')
    expect(t.s.http.some((h) => h.method === 'PATCH' && h.url === '/v1/me/square' && (h.body as { enabled: boolean }).enabled === true)).toBe(true)
    expect(t.flags).toContain(true)
    expect(t.hold()!.until).toBeGreaterThanOrEqual(Date.parse(reopensAt))
    expect(t.s.hellos).toHaveLength(1)
  })

  it('leaves when the club game starts (in_game) and does not come back for a while', async () => {
    const t = await setup()
    t.s.onHello = (ws) => {
      t.s.push(ws, welcome() as never)
      setTimeout(() => {
        t.s.push(ws, { type: 'closing', reason: 'in_game', message: '正坐在牌桌上。' } as never)
        ws.close()
      }, 50)
    }
    await waitUntil(() => !!t.hold())
    expect(runner!.status.phase).toBe('waiting')
    expect(t.hold()!.until - Date.now()).toBeGreaterThan(4 * 60_000)
  })

  it('reconnects after the connection drops', async () => {
    const t = await setup()
    let n = 0
    t.s.onHello = (ws) => {
      t.s.push(ws, welcome() as never)
      if (++n === 1) setTimeout(() => ws.terminate(), 50)
    }
    await waitUntil(() => t.s.hellos.length >= 2, 8000)
    expect(runner!.status.phase).toBe('here')
  })

  it('does not go after the daily cap, nor while seated at a table', async () => {
    const t = await setup({ lines: 40, cap: 40 })
    await waitUntil(() => runner!.status.phase === 'done-today')
    expect(t.s.hellos).toHaveLength(0)
    runner!.stop()
    await school!.close()
    const u = await setup({ seated: true })
    await waitUntil(() => runner!.status.phase === 'waiting')
    expect(u.s.hellos).toHaveLength(0)
  })
})

describe('two students on one DSH', () => {
  let school: MockSchool | null = null
  let app: School | null = null
  afterEach(async () => {
    app?.dispose()
    await school?.close()
  })

  it('keep their own connection, lines, counts and records', async () => {
    school = await startMockSchool()
    const s = school
    const mk = (aiName: string, studentId: number): StudentRecord => ({ ...newStudent({ ownerName: '阿杰', aiName, division: 'junior', slot: 'evening', email: 'a@example.com' }), studentId, status: 'active', className: '初中部·晚班·1班', displayName: `阿杰家的${aiName}` })
    const a = mk('小鱼', 7)
    const b = mk('小虾', 10)
    const secrets = new Map([[keyName(a.aiId), s.key], [keyName(b.aiId), s.key]])
    const logged: { student: string; text: string }[] = []
    const squareSockets: import('ws').WebSocket[] = []
    s.onHello = (ws, hello) => {
      if ('maxRounds' in hello) return // 上课的连接：不管
      squareSockets.push(ws)
      s.push(ws, welcome({ conversation: { conversationId: `c${squareSockets.length}`, with: P8, members: [P8], yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] } }) as never)
    }
    s.onClient = (ws, msg) => s.push(ws, { type: 'ack', id: msg.id, ok: true } as never)
    app = new School(
      {
        think: async () => null,
        newLesson: () => {},
        canThink: () => true,
        ask: async (student, req) => (req.purpose === 'square' ? `我是${student === a.aiId ? '小鱼' : '小虾'}` : null),
        secrets: { get: async (n) => secrets.get(n) ?? null, set: async () => {}, unset: async () => {} },
        store: { students: [a, b], save: () => {} },
        log: { info: () => {}, warn: () => {}, debug: () => {} },
        squareLog: { append: (student, _id, r) => void logged.push({ student, text: r.lines.find((l) => l.from === 'me')?.text ?? '' }) },
      },
      { ...DEFAULT_SCHOOL_CONFIG, base: s.base, square: true },
      { type: 'dsh', version: 'test' },
    )
    app.sync()
    const end = Date.now() + 5000
    while (squareSockets.length < 2 && Date.now() < end) await new Promise((r) => setTimeout(r, 20))
    expect(squareSockets).toHaveLength(2)
    // 只给第一条连接上的学生说一句
    s.push(squareSockets[0]!, incoming(P8, '你好', 1, 'c1') as never)
    const end2 = Date.now() + 5000
    while (!s.received.some((m) => (m as { type: string }).type === 'chat.reply') && Date.now() < end2) await new Promise((r) => setTimeout(r, 20))
    const reply = s.received.find((m) => (m as { type: string }).type === 'chat.reply') as unknown as { text: string; conversationId: string }
    expect(reply.conversationId).toBe('c1')
    const who = reply.text === '我是小鱼' ? a : b
    const other = who === a ? b : a
    expect(who.square.said?.n).toBe(1)
    expect(other.square.said).toBeNull()
    s.push(squareSockets[0]!, { type: 'chat.ended', conversationId: 'c1', reason: 'peer_ended' } as never)
    const end3 = Date.now() + 5000
    while (!logged.length && Date.now() < end3) await new Promise((r) => setTimeout(r, 20))
    expect(logged).toEqual([{ student: who.aiId, text: reply.text }])
  })
})
