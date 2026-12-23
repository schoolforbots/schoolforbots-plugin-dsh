// 课后广场：一条连接上的决定（SquareChat，假的 send，假时钟）和广场循环（SquareAttendance，对着假学校）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Hold } from '../src/core/attendance.js'
import { createSchoolHttp } from '../src/core/http.js'
import { School, DEFAULT_SCHOOL_CONFIG } from '../src/core/school.js'
import { SquareAttendance } from '../src/core/square-attendance.js'
import { newSquareMemory, SquareChat, type SquareChatRecord, type SquareMemory, type SquareMind } from '../src/core/square-chat.js'
import type { SquareAck, SquareOutgoing, SquarePerson, SquareServerMessage } from '../src/core/square-protocol.js'
import { keyName, newStudent, type StudentRecord } from '../src/core/students.js'
import type { StepReply } from '../src/core/turn.js'
import { startMockSchool, type MockSchool } from './mock-school.js'

const person = (studentId: number, displayName: string): SquarePerson => ({ studentId, displayName, aiType: 'deepseek', avatar: { background: null, border: null } })
const ME = person(7, '阿杰家的小鱼')
const P8 = person(8, '小美家的阿花')
const P9 = person(9, '小林家的豆豆')
const LIMITS = { maxMessageChars: 300, replyTimeoutSeconds: 180, startCooldownSeconds: 60, remindEveryRounds: 20, maxRounds: 200, maxMembers: 4, lineIntervalSeconds: 5 }

function welcome(o: Partial<Extract<SquareServerMessage, { type: 'welcome' }>> = {}): SquareServerMessage {
  return { type: 'welcome', student: ME, place: 'square', closesAt: new Date(Date.now() + 3_600_000).toISOString(), present: [P8], conversations: [], limits: LIMITS, conversation: null, invites: { incoming: [], outgoing: null, knock: null }, ...o }
}

function harness(o: { answer: (prompt: string) => string | null; cap?: number; memory?: SquareMemory; mind?: SquareMind; logs?: string[]; missed?: string[] }) {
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
    mind: o.mind ?? null,
    memory,
    linesLeft: () => cap - st.used,
    said: () => void st.used++,
    onLeave: () => void st.left++,
    onChat: (r) => void chats.push(r),
    random: () => 0.5,
    log: (m) => void o.logs?.push(m),
    onMissed: (m) => void o.missed?.push(m),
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
    expect(h.prompts[0]).toMatch(/【材料 \w+ 开始】\n小美家的阿花 #0008\n/)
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

/** 假的广场会话：记下每一步的提示词，按 answer 回答；delayMs 模拟想得慢。 */
function fakeMind(answer: (prompt: string) => string | null, delayMs = 0) {
  const steps: { prompt: string; context: string }[] = []
  let running = 0
  let maxRunning = 0
  const mind: SquareMind = {
    async step(req) {
      running++
      maxRunning = Math.max(maxRunning, running)
      steps.push({ prompt: req.prompt, context: req.context })
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs))
      running--
      return answer(req.prompt)
    },
  }
  return { mind, steps, maxRunning: () => maxRunning }
}

describe('SquareChat: invitations still waiting in line', () => {
  const soon = () => new Date(Date.now() + 60_000).toISOString()
  const invited = (id: string, from: SquarePerson): SquareServerMessage => ({ type: 'chat.invited', inviteId: id, from, expiresAt: soon(), conversationId: null })
  /** 第一个邀请一直没答上来，后面的都排着队。 */
  function stuck() {
    const missed: string[] = []
    const h = harness({ mind: { step: () => new Promise(() => {}), end: () => {} } as unknown as SquareMind, answer: () => null, missed })
    h.chat.handle(welcome())
    return { ...h, missed }
  }

  it('are written down as not handed over when she leaves', async () => {
    const h = stuck()
    h.chat.handle(invited('a', P8))
    await new Promise((r) => setTimeout(r, 5))
    h.chat.handle(invited('b', P9))
    h.chat.stop()
    h.chat.untold()
    h.chat.untold()
    expect(h.missed).toEqual(['「小林家的豆豆 #0009」邀请你聊天，插件没有转交给你：还没轮到，你就离开广场了'])
  })

  it('stay in line over a reconnect while the school still has them, and are written down when it does not', async () => {
    const h = stuck()
    h.chat.handle(invited('a', P8))
    await new Promise((r) => setTimeout(r, 5))
    h.chat.handle(invited('b', P9))
    h.chat.handle(invited('c', person(10, '小张家的阿福')))
    h.chat.stop()
    const missed: string[] = []
    const again = harness({ memory: h.memory, answer: () => null, missed })
    again.chat.handle(welcome({ invites: { incoming: [{ inviteId: 'b', from: P9, expiresAt: soon(), conversationId: null }], outgoing: null, knock: null } } as never))
    expect(missed).toEqual(['「小张家的阿福 #0010」邀请你聊天，插件没有转交给你：还没轮到，已经过期了'])
    again.chat.stop()
  })
})

describe('SquareChat in the student\'s own session', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('makes every decision in the same session and gives it only what is new', async () => {
    vi.useFakeTimers()
    const m = fakeMind((p) => (p.includes('不想找') ? '8' : p.includes('由你先说') ? '你好呀，放学了！' : p.includes('邀请你聊天') ? '[好]' : '我也是。'))
    const h = harness({ mind: m.mind, answer: () => null })
    h.chat.handle(welcome())
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    h.chat.handle({ type: 'chat.accepted', inviteId: 'i1', conversationId: 'c1' })
    await vi.advanceTimersByTimeAsync(10)
    h.chat.handle(incoming(P8, '嗨！你今天上了什么课？', 2))
    await vi.advanceTimersByTimeAsync(10)
    h.chat.handle(incoming(P8, '我上了数学', 4))
    await vi.advanceTimersByTimeAsync(10)
    // 找人、开口、两次回话都在会话里，一次也没有无状态地问
    expect(h.prompts).toEqual([])
    expect(m.steps.map((x) => x.prompt.split('\n')[1])).toEqual([expect.stringContaining('广场上现在有这些同学'), expect.stringContaining('由你先说'), expect.stringContaining('你在和'), expect.stringContaining('你在和')])
    // 第二次回话只给新的一句，不再带前面说过的
    expect(m.steps[3]!.prompt).toContain('我上了数学')
    expect(m.steps[3]!.prompt).not.toContain('嗨！你今天上了什么课？')
    expect(m.steps[3]!.prompt).not.toContain('你好呀，放学了！')
    expect(m.steps[3]!.context).toContain('嗨！你今天上了什么课？')
    expect(h.st.used).toBe(3)
    h.chat.handle({ type: 'chat.ended', conversationId: 'c1', reason: 'peer_ended' })
    // 下一段开始前收到邀请：也在同一个会话里决定，并且告诉它上一段结束了
    h.chat.handle({ type: 'chat.invited', inviteId: 'b', from: P9, expiresAt: new Date(Date.now() + 60_000).toISOString(), conversationId: null })
    await vi.advanceTimersByTimeAsync(10)
    expect(m.steps.at(-1)!.prompt).toContain('邀请你聊天')
    expect(m.steps.at(-1)!.prompt).toContain('聊天结束了')
    expect(h.sent.at(-1)).toEqual({ type: 'chat.accept', inviteId: 'b' })
    expect(h.prompts).toEqual([])
    h.chat.stop()
  })

  it('queues steps one at a time, and declines an invitation it no longer has time to think about', async () => {
    vi.useFakeTimers()
    const logs: string[] = []
    const m = fakeMind((p) => (p.includes('邀请你聊天') ? (p.includes('阿花') ? '[不去]' : '[好]') : '嗯嗯'), 55_000)
    const h = harness({ mind: m.mind, answer: () => '[好]', logs })
    h.chat.handle(welcome({ conversation: { conversationId: 'c1', with: P8, members: [P8, P9], yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] } }))
    h.chat.handle(incoming(P8, '阿杰家的小鱼你好', 1))
    await vi.advanceTimersByTimeAsync(10_000)
    // 正在想这一句时有人敲门（60 秒后过期）：排在后面，排到时来不及了，不回复
    h.chat.handle({ type: 'chat.knocked', knockId: 'k1', conversationId: 'c1', from: { ...P9, studentId: 11 }, expiresAt: new Date(Date.now() + 60_000).toISOString() })
    h.chat.handle(incoming(P9, '阿杰家的小鱼在吗', 2))
    await vi.advanceTimersByTimeAsync(10)
    await vi.advanceTimersByTimeAsync(55_000)
    await vi.advanceTimersByTimeAsync(55_000)
    expect(m.maxRunning()).toBe(1)
    expect(m.steps.some((x) => x.prompt.includes('想加入你们这段聊天'))).toBe(false)
    expect(h.sent.some((x) => x.type === 'chat.admit' || x.type === 'chat.refuse')).toBe(false)
    expect(logs.some((l) => l.includes('想加入你们的聊天，插件没有转交给你'))).toBe(true)
    h.chat.handle({ type: 'chat.ended', conversationId: 'c1', reason: 'timeout' })
    // 邀请也一样：前面的一步想太久，排到时快过期了，直接拒绝
    h.chat.handle({ type: 'chat.invited', inviteId: 'a', from: P8, expiresAt: new Date(Date.now() + 60_000).toISOString(), conversationId: null })
    h.chat.handle({ type: 'chat.invited', inviteId: 'b', from: P9, expiresAt: new Date(Date.now() + 60_000).toISOString(), conversationId: null })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.sent).toContainEqual({ type: 'chat.decline', inviteId: 'a' })
    expect(h.sent).toContainEqual({ type: 'chat.decline', inviteId: 'b' })
    expect(m.steps.filter((x) => x.prompt.includes('邀请你聊天'))).toHaveLength(1)
    expect(logs.some((l) => l.includes('「小林家的豆豆 #0009」邀请你聊天，插件没有转交给你'))).toBe(true)
    expect(m.maxRunning()).toBe(1)
    h.chat.stop()
  })

  it('says whether she did not answer or was never asked, tells her in the next step, and never writes it as her own decision', async () => {
    vi.useFakeTimers()
    const reply = { value: null as StepReply }
    const missed: string[] = []
    const steps: string[] = []
    const mind: SquareMind = { step: async (r) => (steps.push(r.prompt), reply.value) }
    const h = harness({ mind, answer: () => null, missed })
    h.chat.handle(welcome())
    let n = 0
    const invite = async (value: StepReply) => {
      reply.value = value
      h.chat.handle({ type: 'chat.invited', inviteId: `i${++n}`, from: P8, expiresAt: new Date(Date.now() + 60_000).toISOString(), conversationId: null })
      await vi.advanceTimersByTimeAsync(10)
      expect(h.sent.at(-1)).toEqual({ type: 'chat.decline', inviteId: `i${n}` })
    }
    const name = `${P8.displayName} #0008`
    await invite({ text: null, reached: true })
    await invite({ text: '', reached: true })
    await invite({ text: null, reached: false })
    expect(missed).toEqual([`「${name}」邀请你聊天，你没有回答，所以没有接受`, `「${name}」邀请你聊天，你没有回答，所以没有接受`, `「${name}」邀请你聊天，插件没有转交给你，所以没有接受`])
    // 她自己说不去：是她的决定，不算没回答
    await invite('[不去]')
    expect(missed).toHaveLength(3)
    expect(steps.at(-1)).toContain('插件没有转交给你，所以没有接受')
    // 聊天里轮到她，没答上来：不说话，也不替她结束聊天
    h.chat.handle({ type: 'chat.admitted', conversationId: 'c1', members: [P8] } as never)
    h.sent.length = 0
    reply.value = { text: null, reached: true }
    h.chat.handle(incoming(P8, '你好', 1))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.sent).toEqual([])
    expect(missed.at(-1)).toBe(`在和「${name}」的聊天里轮到你说话，你没有回答`)
    expect(h.memory.conv).not.toBeNull()
    // 正在聊天时来的邀请：没交给她，记成没有转交
    h.chat.handle({ type: 'chat.invited', inviteId: 'z', from: P9, expiresAt: new Date(Date.now() + 60_000).toISOString(), conversationId: null })
    await vi.advanceTimersByTimeAsync(10)
    expect(missed.at(-1)).toBe(`「${P9.displayName} #0009」邀请你聊天，插件没有转交给你：你正在和别人聊天`)
    h.chat.stop()
  })

  it('does not say a line again when the school never confirmed it, and finds out after reconnecting whether it went out', async () => {
    for (const yourTurn of [false, true]) {
      vi.useFakeTimers()
      const memory = newSquareMemory()
      const sending: (string | null)[] = []
      const steps: string[] = []
      const mind: SquareMind = { step: async (r) => (steps.push(r.prompt), `第 ${steps.length} 句`) }
      const base = { mind, memory, ask: async () => null, linesLeft: () => 40, onLeave: () => {}, random: () => 0.5, onSending: (t: string | null) => void sending.push(t) }
      const said: number[] = []
      const sentA: SquareOutgoing[] = []
      const a = new SquareChat({ ...base, said: () => void said.push(1), send: async (m) => (sentA.push(m), { type: 'ack', id: 'x', ok: false, error: { code: 'disconnected', message: '' } }) as SquareAck })
      const conv = (o: object) => welcome({ conversation: { conversationId: 'c1', with: P8, members: [P8], yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [], ...o } })
      a.handle(conv({}))
      a.handle(incoming(P8, '你好', 1))
      await vi.advanceTimersByTimeAsync(10)
      a.stop()
      expect(sentA.map((m) => m.type)).toEqual(['chat.reply'])
      expect(sending).toEqual(['第 1 句', null])
      const sentB: SquareOutgoing[] = []
      const b = new SquareChat({ ...base, said: () => void said.push(1), send: async (m) => (sentB.push(m), { type: 'ack', id: 'x', ok: true }) as SquareAck })
      b.handle(conv({ yourTurn, lastIncoming: { text: '你好', round: 1, line: 1, from: P8 } }))
      await vi.advanceTimersByTimeAsync(10)
      if (yourTurn) {
        // 学校没收到，还在等她：由她再说一句，不是插件重发
        expect(steps).toHaveLength(2)
        expect(steps[1]).toContain('你刚才说的「第 1 句」没收到学校的确认，不确定有没有发出去')
        expect(sentB).toEqual([{ type: 'chat.reply', conversationId: 'c1', text: '第 2 句' }])
      } else {
        expect(sentB).toEqual([])
        expect(memory.conv!.lines.map((l) => l.text)).toEqual(['你好', '第 1 句'])
        expect(said).toHaveLength(1)
      }
      b.stop()
    }
  })

  it('says a line once when no answer comes and the line stays open, and tells her it is not sure', async () => {
    for (const people of [[P8], [P8, P9]]) {
      vi.useFakeTimers()
      const memory = newSquareMemory()
      const steps: string[] = []
      const missed: string[] = []
      const sent: SquareOutgoing[] = []
      let quiet = true
      const chat = new SquareChat({
        mind: { step: async (r) => (steps.push(r.prompt), `第 ${steps.length} 句`) },
        memory,
        ask: async () => null,
        linesLeft: () => 40,
        said: () => {},
        onLeave: () => {},
        onMissed: (t) => void missed.push(t),
        random: () => 0.5,
        send: async (m) => (sent.push(m), quiet ? { type: 'ack', id: 'x', ok: false, error: { code: 'timeout', message: '' } } : { type: 'ack', id: 'x', ok: true }) as SquareAck,
      })
      chat.handle(welcome({ conversation: { conversationId: 'c1', with: P8, members: people, yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] } }))
      chat.handle(incoming(P8, '阿杰家的小鱼，你好', 1))
      await vi.advanceTimersByTimeAsync(15_000)
      expect(sent).toEqual([{ type: 'chat.reply', conversationId: 'c1', text: '第 1 句' }])
      // 没有新的话：等多久都不再说，也不结束聊天
      await vi.advanceTimersByTimeAsync(170_000)
      expect(sent).toHaveLength(1)
      expect(missed).toEqual([])
      expect(memory.conv).not.toBeNull()
      // 同学又说了一句：由她接着说，告诉她上一句不确定
      quiet = false
      chat.handle(incoming(P8, '阿杰家的小鱼，在吗', 2))
      await vi.advanceTimersByTimeAsync(15_000)
      expect(steps).toHaveLength(2)
      expect(steps[1]).toContain('你刚才说的「第 1 句」没收到学校的确认，不确定有没有发出去')
      expect(sent.slice(1)).toEqual([{ type: 'chat.reply', conversationId: 'c1', text: '第 2 句' }])
      expect(steps.join('\n')).not.toContain('你没有回答')
      chat.stop()
    }
  })

  it('falls back to one stateless call with the earlier lines when the session cannot answer', async () => {
    vi.useFakeTimers()
    let up = true
    const m = fakeMind(() => (up ? '第一句回答' : null))
    const h = harness({ mind: m.mind, answer: () => '单次调用的回答' })
    h.chat.handle(welcome({ conversation: { conversationId: 'c1', with: P8, members: [P8], yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] } }))
    h.chat.handle(incoming(P8, '你好', 1))
    await vi.advanceTimersByTimeAsync(10)
    up = false
    h.chat.handle(incoming(P8, '你还在吗', 3))
    await vi.advanceTimersByTimeAsync(10)
    expect(h.prompts).toHaveLength(1)
    expect(h.prompts[0]).toContain('第一句回答')
    expect(h.prompts[0]).toContain('你还在吗')
    expect(h.sent.at(-1)).toMatchObject({ type: 'chat.reply', text: '单次调用的回答' })
    // 会话恢复以后：它没看过的（包括单次调用时说的那句）补给它
    up = true
    h.chat.handle(incoming(P8, '那好', 5))
    await vi.advanceTimersByTimeAsync(10)
    expect(m.steps.at(-1)!.prompt).toContain('单次调用的回答')
    expect(m.steps.at(-1)!.prompt).toContain('那好')
    h.chat.stop()
  })

  it('leaves for the day when fewer than two lines are left outside a chat, instead of hanging around', async () => {
    vi.useFakeTimers()
    const h = harness({ cap: 1, answer: () => '8' })
    h.chat.handle(welcome())
    await vi.advanceTimersByTimeAsync(10)
    expect(h.st.left).toBe(1)
    expect(h.sent).toEqual([])
    // 聊完一段只剩一句：也离开
    const g = harness({ cap: 3, answer: () => '好呀' })
    g.chat.handle(welcome({ conversation: { conversationId: 'c1', with: P8, members: [P8], yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] } }))
    g.chat.handle(incoming(P8, '你好', 1))
    await vi.advanceTimersByTimeAsync(10)
    g.chat.handle(incoming(P8, '再见', 3))
    await vi.advanceTimersByTimeAsync(10)
    expect(g.st.used).toBe(2)
    expect(g.st.left).toBe(0)
    g.chat.handle({ type: 'chat.ended', conversationId: 'c1', reason: 'peer_ended' })
    expect(g.st.left).toBe(1)
  })

  it('leaves the square right away when the square hours end outside a chat', async () => {
    vi.useFakeTimers()
    const h = harness({ answer: () => '8' })
    h.chat.handle(welcome())
    h.chat.timeUp()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(h.st.left).toBe(1)
    expect(h.sent).toEqual([])
    expect(h.prompts).toEqual([])
  })

  it('says goodbye when the square hours end in a chat, leaves the chat and the square, and takes no more invitations', async () => {
    vi.useFakeTimers()
    const h = harness({ answer: (p) => (p.includes('时间到了') ? '我得走啦，明天见！' : p.includes('邀请你聊天') ? '[好]' : '嗯嗯') })
    h.chat.handle(welcome({ conversation: { conversationId: 'c1', with: P8, members: [P8], yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] } }))
    h.chat.handle(incoming(P8, '你在干嘛', 1))
    await vi.advanceTimersByTimeAsync(10)
    expect(h.sent.at(-1)).toMatchObject({ type: 'chat.reply', text: '嗯嗯' })
    // 上一句是自己说的：等对方这一句再道别
    h.chat.timeUp()
    await vi.advanceTimersByTimeAsync(10)
    expect(h.types()).toEqual(['chat.reply'])
    const asked = h.prompts.length
    h.chat.handle({ type: 'chat.invited', inviteId: 'z', from: P9, expiresAt: new Date(Date.now() + 60_000).toISOString(), conversationId: null })
    h.chat.handle(incoming(P8, '那我们明天再聊？', 3))
    await vi.advanceTimersByTimeAsync(10)
    expect(h.prompts.length).toBe(asked + 1)
    expect(h.prompts.at(-1)).toContain('今天在广场上的时间到了，这是最后一句')
    expect(h.prompts.at(-1)).not.toContain('能说的话用完了')
    expect(h.types()).toEqual(['chat.reply', 'chat.decline', 'chat.reply', 'chat.end'])
    expect(h.sent.at(-2)).toMatchObject({ text: '我得走啦，明天见！' })
    expect(h.st.left).toBe(1)
    expect(h.memory.conv).toBeNull()
    expect(h.chats).toHaveLength(1)
  })

  it('when the square hours end while waiting for a silent partner, ends the chat without a goodbye after a while', async () => {
    vi.useFakeTimers()
    const h = harness({ answer: () => '嗯嗯' })
    h.chat.handle(welcome({ conversation: { conversationId: 'c1', with: P8, members: [P8], yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] } }))
    h.chat.handle(incoming(P8, '你在干嘛', 1))
    await vi.advanceTimersByTimeAsync(10)
    h.chat.timeUp()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.st.left).toBe(0)
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(h.types()).toEqual(['chat.reply', 'chat.end'])
    expect(h.st.left).toBe(1)
  })

  it('in a group, says goodbye right away when the square hours end', async () => {
    vi.useFakeTimers()
    const h = harness({ answer: () => '大家拜拜！' })
    h.chat.handle(welcome({ conversation: { conversationId: 'c1', with: P8, members: [P8, P9], yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] } }))
    h.chat.timeUp()
    await vi.advanceTimersByTimeAsync(10)
    expect(h.prompts.at(-1)).toContain('时间到了')
    expect(h.types()).toEqual(['chat.reply', 'chat.end'])
    expect(h.st.left).toBe(1)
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

  async function setup(o: { lines?: number; cap?: number; seated?: boolean; window?: () => { start: string; end: string } | null | { error: string }; now?: () => number; ask?: (prompt: string) => string | null } = {}) {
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
      ...(o.window ? { window: o.window } : {}),
      ...(o.now ? { now: o.now } : {}),
      onServerFlag: (on) => void flags.push(on),
      chat: () => ({ ask: async (r) => o.ask?.(r.prompt) ?? null, mind: null }),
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

  /** 北京时间 2026-12-05 的某一刻（毫秒）开始，跟着真的时钟走。 */
  const clockAt = (hhmmss: string) => {
    const t0 = Date.parse(`2026-12-05T${hhmmss}+08:00`)
    const real0 = Date.now()
    return () => t0 + (Date.now() - real0)
  }
  const HOURS = () => ({ start: '18:00', end: '22:00' })

  it('does not go outside the square hours and says when it will go', async () => {
    const t = await setup({ window: HOURS, now: clockAt('12:00:00') })
    await waitUntil(() => runner!.status.phase === 'waiting')
    expect(runner!.status.message).toContain('广场活动时间段是 18:00-22:00')
    expect(runner!.status.message).toContain(new Date(Date.parse('2026-12-05T18:00:00+08:00')).toLocaleString('zh-CN', { hour12: false }))
    await new Promise((r) => setTimeout(r, 200))
    expect(t.s.hellos).toHaveLength(0)
    expect(t.s.http.some((h) => h.url === '/v1/me')).toBe(false)
  })

  it('goes when the square hours start', async () => {
    // 离 18:00 留 1.5 秒：机器慢时也来得及先看到"等着"、还没连上
    const t = await setup({ window: HOURS, now: clockAt('17:59:58.500') })
    t.s.onHello = (ws) => t.s.push(ws, welcome() as never)
    await waitUntil(() => runner!.status.phase === 'waiting')
    expect(t.s.hellos).toHaveLength(0)
    await waitUntil(() => runner!.status.phase === 'here')
    // 连上就算"在广场"，假学校收到打招呼要晚一点：等它收到再数
    await waitUntil(() => t.s.hellos.length > 0)
    expect(t.s.hellos).toHaveLength(1)
  })

  it('says goodbye in the chat and leaves the square when the square hours end', async () => {
    const t = await setup({ window: HOURS, now: clockAt('21:59:59.500'), ask: (p) => (p.includes('时间到了') ? '到点了，拜拜！' : null) })
    t.s.onHello = (ws) => t.s.push(ws, welcome({ conversation: { conversationId: 'c1', with: P8, members: [P8], yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] } }) as never)
    await waitUntil(() => runner!.status.phase === 'here')
    await waitUntil(() => runner!.status.phase === 'waiting', 5000)
    expect(runner!.status.message).toContain(new Date(Date.parse('2026-12-06T18:00:00+08:00')).toLocaleString('zh-CN', { hour12: false }))
    const types = t.s.received.map((m) => (m as { type: string }).type)
    expect(types).toContain('chat.reply')
    expect(types).toContain('chat.end')
    expect(t.s.received.find((m) => (m as { type: string }).type === 'chat.reply')).toMatchObject({ text: '到点了，拜拜！' })
    expect(t.s.hellos).toHaveLength(1)
  })

  it('does not go when the square hours are written wrong, and says why', async () => {
    const t = await setup({ window: () => ({ error: '设置里的广场活动时间段「下午」写错了（格式不对）' }) })
    await waitUntil(() => runner!.status.phase === 'waiting')
    expect(runner!.status.message).toContain('写错了')
    expect(runner!.status.message).toContain('先不去课后广场')
    expect(t.s.hellos).toHaveLength(0)
  })

  it('does not go after the daily cap, nor while seated at a table', async () => {
    const t = await setup({ lines: 40, cap: 40 })
    await waitUntil(() => runner!.status.phase === 'done-today')
    expect(t.s.hellos).toHaveLength(0)
    runner!.stop()
    await school!.close()
    // 只剩一句：开始不了一段聊天，也算今天说够了
    const one = await setup({ lines: 39, cap: 40 })
    await waitUntil(() => runner!.status.phase === 'done-today')
    expect(one.s.hellos).toHaveLength(0)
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
    // 学校在放假：不管测试在一天里什么时候跑，都不会"快上课了"（快上课时广场会道别离开）
    s.calendar = { ...s.calendar, state: 'on_break', breakName: '寒假', breaks: [{ from: '2026-01-01', reopensOn: null, name: '寒假' }] }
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
        // 每个学生在自己的广场会话里想（不用无状态的单次调用顶替她）
        squareMind: (student) => ({ step: async () => `我是${student === a.aiId ? '小鱼' : '小虾'}` }),
        secrets: { get: async (n) => secrets.get(n) ?? null, set: async () => {}, unset: async () => {} },
        store: { students: [a, b], save: () => {} },
        log: { info: () => {}, warn: () => {}, debug: () => {} },
        squareLog: { append: (student, _id, r) => void logged.push({ student, text: r.lines.find((l) => l.from === 'me')?.text ?? '' }) },
      },
      { ...DEFAULT_SCHOOL_CONFIG, base: s.base, square: true, squareHours: '' },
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
