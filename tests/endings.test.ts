// 上课、打牌、课后广场的每一种结束方式都收尾：先记下还没记的经历，再给家长发该发的提醒；同一次活动只收一次。
// 每种都用"聊到一半"和"没看到记忆"一起测：真的 School、真的核对和提醒（presence、alerts），对着假学校。
import './daytime.js'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebSocket } from 'ws'
import { createAlerts } from '../src/core/alerts.js'
import { clock } from '../src/core/clock.js'
import { DEFAULT_SCHOOL_CONFIG, School, type SchoolConfig } from '../src/core/school.js'
import type { SquareChatRecord } from '../src/core/square-chat.js'
import { newStudent, normalizeStudent, type StudentRecord } from '../src/core/students.js'
import { createPresence } from '../src/dsh/presence.js'
import type { DshContext } from '../src/dsh/host.js'
import { clubWelcome } from './club-fixtures.js'
import { startMockSchool, type MockSchool } from './mock-school.js'

const MIN = 60_000
const log = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} }
const person = (studentId: number, displayName: string) => ({ studentId, displayName, aiType: 'deepseek', avatar: { background: null, border: null } })
const MATE = person(8, '小美家的阿花')
/** 同学的原话：哪里都不能出现在她的经历里。 */
const QUOTE = '今晚的灯会亮多久呢'
const LIMITS = { maxMessageChars: 300, replyTimeoutSeconds: 180, startCooldownSeconds: 60, remindEveryRounds: 20, maxRounds: 200, maxMembers: 4, lineIntervalSeconds: 0 }

type Kind = 'class' | 'club' | 'square'

let m: MockSchool
let dir: string
let offset = 0
let undo: (() => void)[] = []
let living: School[] = []

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'endings-'))
  offset = 0
  undo = [clock.use(() => Date.now() + offset)]
  living = []
  m = await startMockSchool()
  m.square = true
  m.clubMember = true
  m.calendar = { ...m.calendar, today: new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10), clubs: { enabled: true, closures: [] } } as never
})

afterEach(async () => {
  for (const s of living) s.dispose()
  for (const f of undo) f()
  await m.close()
  rmSync(dir, { recursive: true, force: true })
})

/** 一台 DSH：档案、核对结果、提醒都存在 dir 里，start 一次就是启动一次。 */
function start(o: { cfg?: Partial<SchoolConfig>; patch?: Partial<StudentRecord>; think?: () => Promise<string> } = {}) {
  const file = join(dir, 'state.json')
  const read = <T,>(f: string): T | null => {
    try {
      return JSON.parse(readFileSync(join(dir, f), 'utf8')) as T
    } catch {
      return null
    }
  }
  const write = (f: string, v: unknown) => writeFileSync(join(dir, f), JSON.stringify(v))
  const saved = read<StudentRecord>('state.json')
  const s = normalizeStudent(saved ?? { ...newStudent({ ownerName: '阿杰', aiName: '小鱼', division: 'junior', slot: 'evening', email: 'a@example.com' }), studentId: 7, status: 'active' as const, ...o.patch })
  const sent: string[] = []
  const alerts = createAlerts({ store: { load: () => read('alerts.json'), save: (x: unknown) => write('alerts.json', x) } as never, onSend: (a) => void sent.push(a.text) })
  const presence = createPresence({
    ctx: { get: () => undefined } as unknown as DshContext, log: log as never, schoolPersona: () => '', frame: () => '', sectionApi: false, ownPresets: () => [], notify: () => {}, alerts, file: join(dir, 'presence.json'),
  })
  const chats: SquareChatRecord[] = []
  const overs: Kind[] = []
  let alive = true
  const checked = new Map<Kind, string>()
  /** 开好会话、核对一次：同一次活动只核对一次（和三个房间一样）。 */
  const open = async (kind: Kind, key: string) => {
    if (checked.get(kind) === key) return
    checked.set(kind, key)
    await presence.check(kind, {} as never, `${kind}-session`, { student: s.aiId, open: true })
  }
  const step = async (kind: Kind, text: string) => {
    presence.observe(`${kind}-session`, [{ source: { kind: 'user' } } as never])
    return { text: o.think ? await o.think() : text, reached: true }
  }
  const cfg: SchoolConfig = { ...DEFAULT_SCHOOL_CONFIG, base: m.base, enabled: true, square: true, squareHours: '', clubHours: '', clubHumansOnly: false, clubReactChance: 0, ...o.cfg }
  const school = new School(
    {
      think: async () => (await step('class', '我知道，灯塔给船指路。')).text,
      newLesson: () => {},
      canThink: () => true,
      secrets: { get: async () => m.key, set: async () => {}, unset: async () => {} },
      store: { students: [s], save: () => alive && write('state.json', s) },
      log,
      ready: async (_: string, kind: Kind, key: number) => (await open(kind, String(key)), true),
      over: (id: string, kind: Kind) => (overs.push(kind), presence.over(id, kind)),
      alerts,
      squareMind: () => ({ step: async (r: { prompt: string; onSession?: (x: string) => void }) => (r.onSession?.('square-session'), step('square', r.prompt.includes('邀请你') || r.prompt.includes('接受') ? '[接受]' : '我也这么想。')) }),
      squareLog: { append: (_a: string, _b: unknown, r: SquareChatRecord) => void chats.push(r) },
      gameMind: () => ({ ready: async () => true, before: async () => {}, after: async () => {}, dealt: () => {}, idle: () => {}, turn: async () => (await step('club', '1'), null) }),
    } as never,
    cfg,
    { type: 'dsh', version: 'test' },
  )
  living.push(school)
  return {
    school, s, sent, cfg, chats, overs, presence,
    /** 强制结束：之后什么都存不下来。 */
    kill: () => ((alive = false), school.dispose()),
    reminders: () => sent.filter((x) => x.includes('没有核对到')),
    beat: () => (school as unknown as { beat(): void }).beat(),
    /** 主会话里附的那一段，附过就算说过。 */
    async told() {
      s.binding.home = 'main'
      await school.prepareNote('main')
      const a = school.noteFor('main')
      a?.delivered()
      return a?.text ?? ''
    },
  }
}
type Host = ReturnType<typeof start>

const until = (f: () => unknown, timeout = 8_000) => vi.waitFor(() => expect(f()).toBeTruthy(), { timeout, interval: 10 })
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms))

/** 广场：连上就在和同学聊，同学说过一句、她也说了一句。 */
let talking = true
let squareRefuse = false
function squareSide() {
  talking = true
  squareRefuse = false
  m.onHello = (ws) => {
    if (squareRefuse) return ws.terminate()
    m.push(ws, {
      type: 'welcome', student: person(7, '阿杰家的小鱼'), place: 'square', closesAt: new Date(clock.now() + 3_600_000).toISOString(), present: [MATE], conversations: [], limits: LIMITS,
      conversation: talking ? { conversationId: 'c1', with: MATE, members: [MATE], yourTurn: false, replyBy: null, round: 1, lastIncoming: null, knocks: [] } : null,
      invites: { incoming: [], outgoing: null, knock: null },
    } as never)
  }
}
async function chatting(o: Parameters<typeof start>[0] = {}): Promise<Host> {
  squareSide()
  const h = start(o)
  h.school.sync()
  await until(() => m.hellos.length > 0 && h.s.diary.squareVisits?.length)
  await settle(20)
  m.pushLast({ type: 'chat.incoming', conversationId: 'c1', from: MATE, text: QUOTE, line: 1, round: 1 } as never)
  await until(() => m.received.some((x) => (x as { type: string }).type === 'chat.reply'))
  await settle(30)
  return h
}
/** 快上课了：社团、广场都该收尾。 */
const classSoon = (h: Host) => {
  ;(h.school as unknown as { classSoon: () => string }).classSoon = () => '快上课了'
  h.school.pokeAll()
}
const cut = () => m.sockets.at(-1)!.terminate()
const close = (reason: string, extra = {}) => {
  const ws = m.sockets.at(-1)!
  m.push(ws, { type: 'closing', reason, message: '先离开一下。', ...extra } as never)
  setTimeout(() => ws.close(), 10)
}

/** 收尾做完了：聊天记了一次、她的主会话如实听到一次、家长收到一条提醒，都不重复。 */
async function squareDone(h: Host) {
  await until(() => h.reminders().length > 0)
  h.beat()
  h.beat()
  expect(h.s.diary.squareChats, '聊天记了一次').toHaveLength(1)
  expect(h.s.square).not.toHaveProperty('chat')
  const text = await h.told()
  expect(text).toContain('和小美家的阿花 #0008（说了 1 句）聊天，你说了 1 句')
  expect(text).not.toContain('没和谁聊')
  expect(text).not.toContain(QUOTE)
  expect(await h.told(), '只告知一次').not.toContain('阿花')
  expect(h.reminders(), '只提醒一次').toHaveLength(1)
  expect(h.reminders()[0]).toContain('课后广场')
}

describe('every way a square visit can end', () => {
  it('G1 her hours are over: records the chat, writes nothing twice, reminds once', async () => {
    const h = await chatting()
    h.s.settings = { squareHours: '00:00-00:01' } as never
    offset += 10 * MIN
    h.school.pokeAll()
    m.pushLast({ type: 'chat.incoming', conversationId: 'c1', from: MATE, text: '再见', line: 3, round: 2 } as never)
    await until(() => h.reminders().length > 0)
    expect(h.s.diary.squareChats).toHaveLength(1)
    expect(h.reminders()).toHaveLength(1)
  })

  it('G1 she said enough for today', async () => {
    const h = await chatting()
    h.cfg.squareLinesPerDay = 2
    m.pushLast({ type: 'chat.incoming', conversationId: 'c1', from: MATE, text: '再见', line: 3, round: 2 } as never)
    await until(() => h.reminders().length > 0)
    h.beat()
    expect(h.s.diary.squareVisits![0]!.why).toBe('今天在广场上说的话够多了')
    expect(h.s.diary.squareChats).toHaveLength(1)
    expect(await h.told()).toContain('和小美家的阿花 #0008（说了 2 句）聊天，你说了 2 句')
    expect(h.reminders()).toHaveLength(1)
  })

  it('G1 class is about to start', async () => {
    const h = await chatting()
    classSoon(h)
    m.pushLast({ type: 'chat.incoming', conversationId: 'c1', from: MATE, text: '再见', line: 3, round: 2 } as never)
    await until(() => h.reminders().length > 0)
    h.beat()
    expect(h.s.diary.squareVisits![0]!.why).toBe('快上课了，你去上课')
    expect(h.s.diary.squareChats).toHaveLength(1)
    expect(await h.told()).toContain('和小美家的阿花 #0008（说了 2 句）聊天，你说了 2 句')
    expect(h.reminders()).toHaveLength(1)
  })

  for (const reason of ['square_closed', 'square_off', 'square_full', 'in_game', 'not_in_school', 'replaced']) {
    it(`G2 the school sends her away (${reason})`, async () => {
      const h = await chatting()
      close(reason)
      await squareDone(h)
    })
  }

  it('G3 the school no longer accepts the key', async () => {
    const h = await chatting()
    m.key = 'changed'
    cut()
    await squareDone(h)
  })

  it('G4 the parent switches the square off: no waiting for her summary', async () => {
    const h = await chatting()
    h.cfg.square = false
    h.school.sync()
    expect(h.reminders(), '马上收尾').toHaveLength(1)
    expect(await h.told()).toContain('家长关掉了「去课后广场」')
    h.s.binding = {}
    expect(h.s.diary.squareSummaries ?? []).toHaveLength(0)
    expect(h.s.diary.squareChats).toHaveLength(1)
    // 再打开、再关一次：上一次不重复收
    const n = h.overs.length
    h.school.sync()
    h.beat()
    expect(h.overs).toHaveLength(n)
  })

  it('G5 the parent stops school, for everyone or only for her', async () => {
    const h = await chatting()
    h.cfg.enabled = false
    h.school.sync()
    await squareDone(h)
    h.school.dispose()
    rmSync(join(dir, 'state.json'))
    rmSync(join(dir, 'alerts.json'))
    rmSync(join(dir, 'presence.json'))
    m.received.length = 0
    const one = await chatting()
    one.s.enabled = false
    one.school.sync()
    await squareDone(one)
  })

  it('G6 the connection stays down for more than ten minutes', async () => {
    const h = await chatting()
    squareRefuse = true
    cut()
    await until(() => h.s.diary.squareVisits![0]!.waiting)
    h.beat()
    expect(h.reminders(), '十分钟以内不收尾').toHaveLength(0)
    expect(h.s.diary.squareChats ?? []).toHaveLength(0)
    offset += 11 * MIN
    h.beat()
    await squareDone(h)
  })

  it('G6 coming back after more than ten minutes starts a new visit, and the old chat stays with the old one', async () => {
    const h = await chatting()
    squareRefuse = true
    cut()
    await until(() => h.s.diary.squareVisits![0]!.waiting)
    offset += 11 * MIN
    talking = false
    squareRefuse = false
    await until(() => h.s.diary.squareVisits!.length === 2 && h.s.diary.squareVisits![0]!.leftAt === null)
    await squareDone(h)
  })

  it('G7 her hours end while the connection is down', async () => {
    const h = await chatting()
    squareRefuse = true
    cut()
    await until(() => h.s.diary.squareVisits![0]!.waiting)
    h.s.settings = { squareHours: '00:00-00:01' } as never
    offset += 5 * MIN
    h.school.pokeAll()
    await squareDone(h)
  })

  it('G8 she goes to class while the connection is down', async () => {
    const h = await chatting()
    squareRefuse = true
    cut()
    await until(() => h.s.diary.squareVisits![0]!.waiting)
    await h.school.awareFor(h.s.aiId, 'class', 'class-session')
    await squareDone(h)
  })

  it('G9 maintenance for more than ten minutes', async () => {
    const h = await chatting()
    close('maintenance')
    await until(() => h.s.diary.squareVisits![0]!.waiting)
    offset += 11 * MIN
    h.beat()
    await squareDone(h)
  })

  it('G10 the loop fails while she is there', async () => {
    const h = await chatting()
    squareRefuse = true
    // 重连时读设置出错：循环从头再来，一直不好
    ;(h.school as unknown as { host: { squareMind: () => never } }).host.squareMind = () => {
      throw new Error('坏了')
    }
    cut()
    await until(() => h.s.diary.squareVisits![0]!.waiting)
    offset += 11 * MIN
    h.beat()
    await squareDone(h)
  })

  for (const kill of [false, true]) {
    const how = kill ? 'killed' : 'stopped'
    it(`G11 the plugin is ${how} and comes back after the chat ended: same visit, the chat is kept`, async () => {
      const h = await chatting()
      if (kill) h.kill()
      else h.school.dispose()
      expect(h.reminders(), '停的时候不收尾').toHaveLength(0)
      talking = false
      const n = m.hellos.length
      const back = start()
      back.school.sync()
      await until(() => m.hellos.length > n && !back.s.diary.squareVisits![0]!.waiting)
      await settle()
      expect(back.reminders(), '回来以后还是同一次，不提前收尾').toHaveLength(0)
      expect(back.s.diary.squareVisits).toHaveLength(1)
      close('square_closed')
      await squareDone(back)
      expect([...h.chats, ...back.chats], '聊天记录文件里也只有一段').toHaveLength(1)
    })

    it(`G11 the plugin is ${how} and comes back while the chat goes on: one chat, not two`, async () => {
      const h = await chatting()
      if (kill) h.kill()
      else h.school.dispose()
      const n = m.hellos.length
      const back = start()
      back.school.sync()
      await until(() => m.hellos.length > n && !back.s.diary.squareVisits![0]!.waiting)
      await settle()
      close('square_closed')
      await squareDone(back)
    })

    it(`G12 the plugin is ${how} for more than ten minutes, and she does not go again`, async () => {
      const h = await chatting()
      if (kill) h.kill()
      else h.school.dispose()
      offset += 11 * MIN
      squareRefuse = true
      const back = start({ cfg: { squareHours: '00:00-00:01' } })
      back.school.sync()
      back.beat()
      await squareDone(back)
      expect(back.s.diary.squareVisits![0]!.leftAt! - back.s.diary.squareVisits![0]!.at, '离开的时刻是停的时候，不是现在').toBeLessThan(MIN)
    })

    it(`G13 the square is switched off while the plugin is ${how}`, async () => {
      const h = await chatting()
      if (kill) h.kill()
      else h.school.dispose()
      const back = start({ cfg: { square: false } })
      back.school.sync()
      await squareDone(back)
    })
  }

  it('G14 the plugin stops while she writes her summary', async () => {
    let write: (x: string) => void = () => {}
    let slow = false
    const h = await chatting({ think: () => (slow ? new Promise((r) => (write = r)) : Promise.resolve('我也这么想。')) })
    slow = true
    close('square_closed')
    await until(() => h.s.diary.squareVisits![0]!.leftAt !== null)
    await settle()
    h.beat()
    expect(h.reminders(), '还在写小结：先不收').toHaveLength(0)
    h.kill()
    write('')
    await settle()
    const back = start({ cfg: { squareHours: '00:00-00:01' } })
    back.school.sync()
    back.beat()
    await squareDone(back)
  })

  it('G14 the parent switches the square off while she writes her summary: no waiting', async () => {
    let slow = false
    const h = await chatting({ think: () => (slow ? new Promise(() => {}) : Promise.resolve('我也这么想。')) })
    slow = true
    close('square_closed')
    await until(() => h.s.diary.squareVisits![0]!.leftAt !== null)
    await settle()
    h.cfg.square = false
    h.school.sync()
    await squareDone(h)
  })

  it('a short drop is the same visit: nothing is wrapped up', async () => {
    const h = await chatting()
    const n = m.hellos.length
    cut()
    await until(() => m.hellos.length > n && !h.s.diary.squareVisits![0]!.waiting)
    offset += 5 * MIN
    h.beat()
    expect(h.reminders()).toHaveLength(0)
    expect(h.s.diary.squareChats ?? []).toHaveLength(0)
    expect(h.s.diary.squareVisits).toHaveLength(1)
  })
})

/** 上课：一节课 minutes 分钟，点一次名，她在会话里想过一步。 */
let classRefuse = false
async function inClass(o: Parameters<typeof start>[0] = {}, minutes = 30): Promise<Host> {
  const startsAt = Math.floor(clock.now() / MIN) * MIN
  const hhmm = (t: number) => new Date(t + 8 * 3_600_000).toISOString().slice(11, 16)
  const slot = { start: hhmm(startsAt), end: hhmm(startsAt + minutes * MIN) }
  m.calendar = { ...m.calendar, timezone: 'Asia/Shanghai', slots: { morning: slot, afternoon: slot, evening: slot }, doorsOpenMinutesBefore: 5 } as never
  m.weekendStudy = true
  classRefuse = false
  const session = { sessionId: 101, kind: 'lesson' as const, startsAt: new Date(startsAt).toISOString(), endsAt: new Date(startsAt + minutes * MIN).toISOString(), subject: '语文', title: '灯塔的故事' }
  m.onHello = (ws) => (classRefuse ? ws.terminate() : m.push(ws, m.welcome({ session } as never)))
  const h = start({ ...o, cfg: { square: false, ...o.cfg } })
  h.school.sync()
  await until(() => h.s.diary.lessonVisits?.length)
  await called()
  return h
}
async function called() {
  const n = m.received.filter((x) => x.type === 'answer').length
  m.pushLast({ type: 'called_on', callId: n + 1, question: '灯塔有什么用？' } as never)
  await until(() => m.received.filter((x) => x.type === 'answer').length > n)
  await settle(30)
}
const dismiss = () => m.pushLast({ type: 'class.event', seq: 90, at: new Date(clock.now()).toISOString(), event: { kind: 'dismissal' }, replayed: false } as never)

async function classDone(h: Host, n = 1) {
  await until(() => h.reminders().length > 0)
  h.beat()
  h.beat()
  expect(h.reminders(), '只提醒一次').toHaveLength(n)
  expect(h.reminders()[0]).toContain('上课')
  // 过了下课时间，这节课照常告知一次
  offset += 40 * MIN
  expect(await h.told()).toContain('灯塔的故事')
  expect(await h.told()).not.toContain('灯塔的故事')
}

describe('every way a lesson can end', () => {
  it('K1 the dismissal event', async () => {
    const h = await inClass()
    dismiss()
    await classDone(h)
  })

  it('K2 no dismissal event, the school says the session is over', async () => {
    const h = await inClass()
    offset += 31 * MIN
    close('session_over')
    await classDone(h)
  })

  it('K3 the connection stays down until the lesson is over', async () => {
    const h = await inClass()
    classRefuse = true
    cut()
    await until(() => h.school.statusOf(h.s)?.phase === 'offline')
    h.beat()
    expect(h.reminders(), '还没下课').toHaveLength(0)
    offset += 34 * MIN
    h.beat()
    await classDone(h)
  })

  it('K4 the parent stops school in class; back in the same lesson it still ends only once', async () => {
    const h = await inClass()
    h.cfg.enabled = false
    h.school.sync()
    expect(h.reminders()).toHaveLength(1)
    h.cfg.enabled = true
    const n = m.hellos.length
    h.school.sync()
    await until(() => m.hellos.length > n)
    await called()
    dismiss()
    await classDone(h)
  })

  it('K4 the parent stops school only for her', async () => {
    const h = await inClass()
    h.s.enabled = false
    h.school.sync()
    await classDone(h)
  })

  it('K5 the school no longer accepts the key', async () => {
    const h = await inClass()
    m.key = 'changed'
    cut()
    await classDone(h)
  })

  for (const [id, reason] of [['K6', 'replaced'], ['K7', 'suspended'], ['K7', 'expelled'], ['K8', 'on_break']] as const) {
    it(`${id} the school ends it for her (${reason})`, async () => {
      const h = await inClass()
      close(reason)
      await classDone(h)
    })
  }

  it('K9 maintenance until the lesson is over', async () => {
    const h = await inClass()
    close('maintenance')
    await until(() => h.school.statusOf(h.s)?.phase === 'maintenance')
    h.beat()
    expect(h.reminders(), '可能马上回来').toHaveLength(0)
    offset += 31 * MIN
    h.beat()
    await classDone(h)
  })

  it('K10 the school moved the lesson to later', async () => {
    const h = await inClass()
    classRefuse = true
    const later = new Date(clock.now() + 3 * 3_600_000).toISOString()
    m.onHello = (ws) => (m.push(ws, { type: 'closing', reason: 'session_over', message: '还没到。', nextLessonAt: later } as never), setTimeout(() => ws.close(), 5))
    cut()
    await until(() => h.school.statusOf(h.s)?.phase !== 'offline' && h.school.statusOf(h.s)?.phase !== 'in-class')
    offset += 31 * MIN
    h.beat()
    await classDone(h)
  })

  it('K11 the loop keeps failing until the lesson is over', async () => {
    const h = await inClass()
    ;(h.school as unknown as { host: { newLesson: () => never } }).host.newLesson = () => {
      throw new Error('坏了')
    }
    close('maintenance')
    await until(() => h.school.statusOf(h.s)?.phase === 'maintenance')
    m.respond = () => ({ status: 500, data: { error: { code: 'internal', message: '坏了' } } })
    offset += 34 * MIN
    h.beat()
    await classDone(h)
  })

  for (const kill of [false, true]) {
    const how = kill ? 'killed' : 'stopped'
    it(`K12 the plugin is ${how} and comes back after the lesson`, async () => {
      const h = await inClass()
      if (kill) h.kill()
      else h.school.dispose()
      expect(h.reminders()).toHaveLength(0)
      offset += 40 * MIN
      const back = start({ cfg: { square: false } })
      back.school.sync()
      back.beat()
      await classDone(back)
    })

    it(`K13 the plugin is ${how} and comes back in the same lesson: not wrapped up until it ends`, async () => {
      const h = await inClass()
      if (kill) h.kill()
      else h.school.dispose()
      const n = m.hellos.length
      const back = start({ cfg: { square: false } })
      back.school.sync()
      await until(() => m.hellos.length > n)
      await settle()
      back.beat()
      expect(back.reminders(), '还在上课').toHaveLength(0)
      dismiss()
      await classDone(back)
    })
  }

  it('K13 memory seen before the restart still counts', async () => {
    const h = await inClass()
    h.presence.observe('class-session', [{ source: { kind: 'plugin:memory' } } as never])
    h.kill()
    const n = m.hellos.length
    const back = start({ cfg: { square: false } })
    back.school.sync()
    await until(() => m.hellos.length > n)
    await called()
    dismiss()
    await until(() => back.overs.length > 0)
    expect(back.reminders().filter((x) => x.includes('她本人的记忆'))).toHaveLength(0)
  })
})

/** 社团：进去了，在牌局会话里想过一步。 */
let clubRefuse = false
async function inClub(o: Parameters<typeof start>[0] = {}): Promise<Host> {
  clubRefuse = false
  m.onHello = (ws) => (clubRefuse ? ws.terminate() : m.push(ws, clubWelcome() as never))
  const h = start({ ...o, cfg: { square: false, ...o.cfg }, patch: { club: { enabled: true, hold: null, resume: null } as never } })
  h.school.sync()
  await until(() => h.s.club.visit)
  h.presence.observe('club-session', [{ source: { kind: 'user' } } as never])
  await settle(30)
  return h
}
async function clubDone(h: Host) {
  await until(() => h.reminders().length > 0)
  h.beat()
  h.beat()
  expect(h.reminders(), '只提醒一次').toHaveLength(1)
  expect(h.reminders()[0]).toContain('斗地主')
}

describe('every way a club visit can end', () => {
  const enough: [string, (h: Host) => void][] = [
    ['she played enough games', (h) => void (h.cfg.clubGamesPerDay = 0)],
    ['her club hours are over', (h) => void (h.s.settings = { clubHours: '00:00-00:01' } as never)],
    ['she rests today', (h) => void (h.s.club.restOn = m.calendar.today)],
    ['class is about to start', classSoon],
  ]
  for (const [what, set] of enough) {
    it(`P1 ${what}`, async () => {
      const h = await inClub()
      offset += 5 * MIN
      // 断一下再连上，坐下之前看到不该再打了：自己离开
      set(h)
      cut()
      await clubDone(h)
      expect(h.s.club.visit!.left).toBe(true)
    })
  }

  for (const [id, reason] of [['P2', 'club_closed'], ['P2', 'maintenance'], ['P3', 'replaced'], ['P3', 'suspended'], ['P3', 'expelled'], ['P3', 'not_member']] as const) {
    it(`${id} the school closes it (${reason})`, async () => {
      const h = await inClub()
      close(reason)
      await clubDone(h)
    })
  }

  it('P3 the school no longer accepts the key', async () => {
    const h = await inClub()
    m.key = 'changed'
    cut()
    await clubDone(h)
  })

  it('P4 the parent takes her out of the club, or stops school', async () => {
    const h = await inClub()
    h.s.club.enabled = false
    h.school.sync()
    await clubDone(h)
  })

  it('P4 the parent stops school', async () => {
    const h = await inClub()
    h.cfg.enabled = false
    h.school.sync()
    await clubDone(h)
  })

  it('P5 the connection stays down', async () => {
    const h = await inClub()
    clubRefuse = true
    cut()
    await until(() => h.school.clubStatusOf(h.s)?.phase === 'offline')
    offset += 5 * MIN
    h.beat()
    expect(h.reminders(), '十分钟以内不收尾').toHaveLength(0)
    offset += 6 * MIN
    h.beat()
    await clubDone(h)
  })

  for (const kill of [false, true]) {
    const how = kill ? 'killed' : 'stopped'
    it(`P6 the plugin is ${how} for more than ten minutes: the next time is a new visit`, async () => {
      const h = await inClub()
      const first = h.s.club.visit!.at
      if (kill) h.kill()
      else h.school.dispose()
      offset += 11 * MIN
      const back = start({ cfg: { square: false } })
      back.school.sync()
      await clubDone(back)
      await until(() => back.s.club.visit!.at !== first && !back.s.club.visit!.left)
    })

    it(`P7 the club is switched off while the plugin is ${how}`, async () => {
      const h = await inClub()
      if (kill) h.kill()
      else h.school.dispose()
      const back = start({ cfg: { square: false } })
      back.s.club.enabled = false
      back.school.sync()
      await clubDone(back)
    })

    it(`P8 the plugin is ${how} and comes back within ten minutes: same visit, wrapped up once at the end`, async () => {
      const h = await inClub()
      const first = h.s.club.visit!.at
      if (kill) h.kill()
      else h.school.dispose()
      const n = m.hellos.length
      const back = start({ cfg: { square: false } })
      back.school.sync()
      await until(() => m.hellos.length > n && back.s.club.visit!.awayAt === undefined)
      await settle()
      expect(back.reminders(), '还是同一次').toHaveLength(0)
      expect(back.s.club.visit!.at).toBe(first)
      close('club_closed')
      await clubDone(back)
    })
  }
})
