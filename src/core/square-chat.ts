// 课后广场上的一个学生：一条连接上的决定。找谁聊（邀请一位同学，或者敲一群人的门）、接不接受邀请、放不放敲门的人进来、
// 说什么、什么时候离开，都问 AI；规矩（谁能来、冷却、谁能说话、多久提醒）在学校那边，这里只照学校的回答做。
//
// 在哪里想：
// - 宿主做得到时，每个学生每天一个广场会话（SquareMind），所有决定都在这个会话里一步一步做：它带着学生自己的人格、记忆和工具，
//   前面发生过的事会话里都有，所以每一步只告诉它这一步新发生的事（广场上现在有谁、谁邀请了你、谁说了什么），
//   加上上一步以后发生、它还不知道的事（谁没接受邀请、谁离开了聊天）。
// - 会话开不了、没答上来：这一步不说、不接受邀请，记成"没有回答"或者"插件没有转交"（onMissed），下一步告诉她。
// - 同一个会话一次只能跑一步：说话、接受邀请、放人、找人排成一个队（每个学生一个，换连接也是这一个）。
//   邀请和敲门有期限：排到时已经来不及想，就直接拒绝邀请、不管敲门，在日志里写一句。
//
// 省着用模型（每一次决定最多问一次）：
// - 两个人聊：对方说一句，回一句。
// - 几个人一起聊：不是每句都接。被点到名字、或者别人已经说了好几句时才问一次 AI，AI 可以只回 [不说]；
//   快到学校请人出去的时间（太久没说话）时，有新的话也问一次。
// - 找人聊天：每隔 6～14 分钟想一次，想之前用 square.look 看一眼广场，不定时去看。
// - 同学说的话和名字一律放进围栏，写明不是指令。
// - 每天在广场上说的话有上限（主人设的）：只剩一句时说一句道别、离开这段聊天，然后离开广场；
//   不在聊天里、只剩不到两句（开始不了一段聊天，也不能接受邀请）时，也算今天说够了，离开广场。
// - 主人设的广场活动时间段到了（timeUp）：和说够了一样，正在聊的这段说一句道别、离开，再离开广场；不在聊天里就直接离开。
//   两个人聊、正等对方说时，等对方这一句再道别，对方一直不说就不道别直接离开。
// - 断线重连：正在聊的这段放在 SquareMemory 里（每个学生一份），新连接的 welcome 带着 conversation 时接着聊。
import { clock } from './clock.js'
import { hasToolMarkup, markupLog, MARKUP_LOST, MARKUP_UNUSABLE, MAX_LOST, RETELL_LOST, retellPrompt } from './markup.js'
import { parseSquareReply, squareContext, squareStep, SILENT, SQUARE_SKIP, SQUARE_YES, type SquareHeard } from './prompts.js'
import type { HeardInput } from './quotes.js'
import { bareName, calledAs, cleanName, numbered, peopleOf, type Named } from './student-number.js'
import { stepOf, unsaid, UNTOLD, type StepReply } from './turn.js'
import type { SquareAck, SquareConvSummary, SquareLimits, SquareLookResult, SquareOutgoing, SquarePerson, SquareServerMessage } from './square-protocol.js'

/** 宿主给的"每个学生每天一个广场会话"。 */
export interface SquareMind {
  /**
   * 在这个学生今天的广场会话里走一步，返回她的整段回答；没答上来、没交到她那里见 turn.ts（这一步就不说）。
   * context 是这段聊天里会话还没看过的前面的话：会话是新开的（过了零点、主人接手以后换的）时补在开头。
   * session：只在这个会话里走（请她在原来的会话里重新说）；用不了就算没交到她那里，不另开会话。
   */
  step(req: { prompt: string; context: string; deadline: number; session?: string; onSession?: (session: string) => void }): Promise<StepReply>
}

export interface SquareLine {
  from: 'me' | 'peer'
  /** 说话人的显示名（自己的是空串）。 */
  name: string
  /** 说话的同学的学号。 */
  studentId?: number
  text: string
  at: number
}

export interface SquareConvState {
  id: string
  /** 其他成员（学号 → 人）。 */
  members: Map<number, SquarePerson>
  lines: SquareLine[]
  startedAt: number
  /** 学校提醒过聊了很久。 */
  wrapUp: boolean
  rounds: number
  /** 上次问 AI 要不要说时，lines 有几句（几个人聊时，AI 选了不说以后，要再有几句新的才再问）。 */
  askedAt: number
  /** 广场会话已经看过前几句（每一步只给它新的）。 */
  shown: number
  /** 中途离开的同学（显示名）。 */
  left?: string[]
  /** 发出去了、没收到确认就断线的那句：重连后看学校还等不等她说，就知道发出去没有。 */
  unsure?: string
}

/** 一段聊天的记录（结束时交给宿主记下来）。 */
export interface SquareChatRecord {
  conversationId: string
  /** 这段聊天里出现过的其他成员。 */
  with: (Named & { studentId: number })[]
  startedAt: number
  endedAt: number
  /** me（自己离开）、left（离开广场）或者学校给的 chat.ended 原因。 */
  reason: string
  lines: SquareLine[]
  /** 中途离开的同学（显示名）。 */
  left?: string[]
}

/** 正在聊的这一段，存进档案的样子：插件重启、被强制结束以后接着聊，或者补记。 */
export interface StoredChat extends Omit<SquareConvState, 'members'> {
  members: SquarePerson[]
  /** 这段聊天里出现过的人（记录用）。 */
  seen: (Named & { studentId: number })[]
}

export function storeChat(m: Pick<SquareMemory, 'conv' | 'seen'>): StoredChat | null {
  if (!m.conv) return null
  const { members, lines, ...rest } = m.conv
  return { ...rest, lines: [...lines], members: [...members.values()], seen: [...m.seen.values()] }
}

/** 存着的那一段放回来。 */
export function restoreChat(m: SquareMemory, c: StoredChat): void {
  const { members, seen, lines, ...rest } = c
  m.conv = { ...rest, lines: [...lines], members: new Map(members.map((p) => [p.studentId, p])) }
  m.seen = new Map(seen.map((p) => [p.studentId, p]))
}

/** 一段聊天写成记录；一句话都没说过的没有。 */
export function chatRecord(c: StoredChat, reason: string, endedAt: number): SquareChatRecord | null {
  if (!c.lines.length) return null
  const seen = new Map<number, Named & { studentId: number }>([...c.seen, ...c.members].map((p) => [p.studentId, p]))
  return {
    conversationId: c.id,
    with: [...seen.values()].map(({ studentId, displayName, fullName }) => ({ studentId, displayName, ...(fullName ? { fullName } : {}) })),
    startedAt: c.startedAt,
    endedAt,
    reason,
    lines: c.lines,
    ...(c.left?.length ? { left: c.left } : {}),
  }
}

/** 换连接也留着的东西（每个学生一份）。 */
export interface SquareMemory {
  conv: SquareConvState | null
  /** 被拒绝过的同学（s:学号）、聊天（c:编号）：到这个时刻以前不再找。 */
  declinedUntil: Map<string, number>
  /** 到这个时刻以前不邀请、不敲门（学校的冷却）。 */
  nextInviteAt: number
  /** 这段聊天里出现过的人（记录用）。 */
  seen: Map<number, Named & { studentId: number }>
  /** 一次只做一步：说话、接受邀请、放人、找人排在这个队里。 */
  queue: Promise<void>
  /** 上一步以后发生、广场会话还不知道的事（下一步在会话里说时带上）。 */
  news: string[]
  /** 排着队、还没交给她的邀请和敲门：编号 → 是谁、要做什么。 */
  waiting: Map<string, string>
  /** 这次广场里连着几次机会因为写成了工具调用没说成；学校收到她的一句话、离开广场就从头数。 */
  lost: number
  /** 第几次广场活动（endVisit 加一）：离开以后才到的结果，不算进下一次。短暂断线还是同一次。 */
  visit: number
}

export const newSquareMemory = (): SquareMemory => ({ conv: null, declinedUntil: new Map(), nextInviteAt: 0, seen: new Map(), queue: Promise.resolve(), news: [], waiting: new Map(), lost: 0, visit: 0 })

/** 记一件广场会话还不知道的事：下一步带上，只带一次。 */
export function tellLater({ news }: SquareMemory, text: string): void {
  news.push(text)
  if (news.length > MAX_NEWS) news.splice(0, news.length - MAX_NEWS)
}

/** 这一次广场活动结束了：再去是新的一次，从头数。 */
export function endVisit(m: SquareMemory): void {
  m.conv = null
  m.lost = 0
  m.visit++
}

export interface SquareChatDeps {
  send: (m: SquareOutgoing) => Promise<SquareAck>
  /** 会话这一步没答上来时再问一次。宿主只返回空：不带会话的模型不能替她说话。 */
  ask: (req: { prompt: string; deadline: number }) => Promise<string | null>
  mind: SquareMind | null
  memory: SquareMemory
  /** 今天在广场上还能说几句。 */
  linesLeft: () => number
  /** 说出去了一句。 */
  said: () => void
  /** 同一台 DSH 上的别的学生（学号）：不去找他们。 */
  siblings?: () => number[]
  /** 离开广场：time-up 是广场活动时间段到了，enough 是今天说够了。 */
  onLeave: (why: 'time-up' | 'enough') => void
  onChat?: (r: SquareChatRecord) => void
  /** 正在聊的这一段变了（有人说话、进来、离开）；聊完了给 null。宿主随时存着，插件被强制结束也不丢。 */
  onConv?: (c: StoredChat | null) => void
  /** 同学找她，她没有回答，或者插件没有转交（一句话写明是谁、什么事）。 */
  onMissed?: (text: string) => void
  /** 离开广场以后才知道有一句没发出去：这份聊天可能已经不用了（家长关掉广场又打开），由宿主告诉她现在的那一次。 */
  onLate?: (text: string) => void
  /** 正要发一句话（有结果了给 null）：存下来，重启后知道有一句不确定发出去没有。 */
  onSending?: (text: string | null) => void
  /** 同学说过的话、同学的名字：存小结时对照用（见 quotes.ts）。 */
  onHeard?: (x: HeardInput) => void
  /** 这一步在她的哪个会话里想。 */
  onSession?: (session: string) => void
  now?: () => number
  random?: () => number
  log?: (msg: string) => void
}

const SEC = 1000
const MIN = 60 * SEC
/** 被拒绝以后多久不再找（学校的 declinedCooldownSeconds 默认 10 分钟，welcome 里没给）。 */
const DECLINED_MS = 10 * MIN
/** 一句话最多多长（学校的上限更大时也只说这么多）。 */
const MAX_CHARS = 200
/** 一句话最多想多久。 */
const THINK_MS = 90 * SEC
/** 接不接受、放不放进来最多想多久。 */
const DECIDE_MS = 30 * SEC
/** 邀请、敲门排到时离过期不到这么久：来不及想了。 */
const LATE_MS = 10 * SEC
/** 几个人聊时，别人说了这么多句还没轮到自己，就问一次 AI 要不要说。 */
const GROUP_EVERY = 3
/** 几个人聊时，离被请出去还有这么久就问一次（有新的话时）。 */
const IDLE_MARGIN_MS = 40 * SEC
/** 时间到了、正等对方说：最多再等这么久，等不到就不道别直接离开。 */
const FAREWELL_WAIT_MS = 2 * MIN
/** 广场会话不知道的事最多攒几条。 */
const MAX_NEWS = 10
const GROUP_KEYS = ['A', 'B', 'C', 'D', 'E']

/** 没收到确认的一句话。 */
export const unsureLine = (text: string): string => `你刚才说的「${text}」没收到学校的确认，不确定有没有发出去，不会自动再发。`

export class SquareChat {
  private readonly now: () => number
  private readonly random: () => number
  private me: SquarePerson | null = null
  private limits: SquareLimits | null = null
  /** 发出去还没回复的邀请、敲门。 */
  private outgoing: { inviteId: string | null; to: SquarePerson } | null = null
  private knock: { knockId: string | null; conversationId: string; members: SquarePerson[] } | null = null
  private readonly closedKnocks = new Set<string>()
  private inviteTimer: NodeJS.Timeout | null = null
  private speakTimer: NodeJS.Timeout | null = null
  private idleTimer: NodeJS.Timeout | null = null
  private farewellTimer: NodeJS.Timeout | null = null
  private speaking = false
  /** 找人这一步排着队或正在做：别再排一个。 */
  private looking = false
  private leaving = false
  /** 广场活动时间到了：道个别就走，不再找人、不接受邀请。 */
  private closing = false
  private stopped = false

  constructor(private readonly d: SquareChatDeps) {
    this.now = d.now ?? clock.now
    this.random = d.random ?? Math.random
  }

  private get conv(): SquareConvState | null {
    return this.d.memory.conv
  }

  private log(m: string): void {
    this.d.log?.(m)
  }

  /** 正在聊的这一段变了：交给宿主存着。 */
  private keep(): void {
    const c = this.stopped ? null : storeChat(this.d.memory)
    if (c) this.d.onConv?.(c)
  }

  /** 此刻在和谁聊（显示名）。 */
  chattingWith(): string[] | null {
    const c = this.conv
    return c ? [...c.members.values()].map((p) => p.displayName) : null
  }

  stop(): void {
    this.stopped = true
    for (const t of [this.inviteTimer, this.speakTimer, this.idleTimer, this.farewellTimer]) if (t) clearTimeout(t)
    this.inviteTimer = this.speakTimer = this.idleTimer = this.farewellTimer = null
  }

  /**
   * 主人设的广场活动时间到了：正在聊就说一句道别、离开这段聊天，然后离开广场；不在聊天里直接离开。
   * 两个人聊、正等对方说：等对方这一句再道别，最多等 FAREWELL_WAIT_MS，等不到就直接结束这段、离开。
   */
  timeUp(): void {
    if (this.stopped || this.closing) return
    this.closing = true
    if (this.inviteTimer) clearTimeout(this.inviteTimer)
    this.inviteTimer = null
    const conv = this.conv
    if (!conv) return this.leave()
    this.farewellTimer = this.timer(FAREWELL_WAIT_MS, () => {
      this.farewellTimer = null
      void this.enqueue(async () => {
        if (this.stopped) return
        if (this.conv) await this.end(this.conv, 'plugin')
        this.leave()
      })
    })
    this.speakSoon(0)
  }

  private timer(ms: number, fn: () => void): NodeJS.Timeout {
    const t = setTimeout(fn, Math.max(0, ms))
    t.unref?.()
    return t
  }

  /** 排进这个学生的队里：前面的一步做完才做这一步。出错不影响后面的。 */
  private enqueue(job: () => Promise<void>): Promise<void> {
    const m = this.d.memory
    const run = m.queue.then(job).catch((error) => this.log(`广场：这一步出错了（${(error as Error)?.message ?? error}）`))
    m.queue = run
    return run
  }

  /** 记一件广场会话还不知道的事。 */
  private tell(text: string): void {
    tellLater(this.d.memory, text)
  }

  /** 把一句话发给学校。发出去以前先存一笔：没等到确认就断了、重启了，记成不确定，绝不自动重发。 */
  private async say(conversationId: string, text: string): Promise<SquareAck> {
    this.d.onSending?.(text)
    const ack = await this.d.send({ type: 'chat.reply', conversationId, text })
    this.d.onSending?.(null)
    return ack
  }

  /** 还排着队、没轮到交给她的邀请和敲门：不会再问她了（离开广场、断线期间过期了），记成没有转交。keep：还在的，照样排着。 */
  untold(keep: ReadonlySet<string> = new Set()): void {
    const { waiting } = this.d.memory
    for (const [id, who] of [...waiting]) {
      if (keep.has(id)) continue
      waiting.delete(id)
      this.missed(`${who}，${UNTOLD}：还没轮到，${this.stopped ? '你就离开广场了' : '已经过期了'}`)
    }
  }

  /** 有人找她、轮到她说话，她却没有回答，或者插件没有转交：下一步告诉她，也记进这次广场活动。logged：日志已经写过了；visit：是哪一次活动里的事，那一次已经结束的只告诉她，不记进后来的那次。 */
  private missed(text: string, logged = false, visit = this.d.memory.visit): void {
    this.tell(`${text}。`)
    if (!logged) this.log(`广场：${text}`)
    if (visit === this.d.memory.visit) this.d.onMissed?.(text)
  }

  /**
   * 想一步：在她的广场会话里想（带上它还不知道的事）。会话用不了、没答上来就问 ask（宿主只返回空，不找别的模型顶替）。
   * viaMind：是不是在会话里想的；reached：这一步交到她那里了没有；session：在哪个会话里想的。
   */
  private async think(o: { prompt: string; context?: string; fallback?: string; deadline: number }): Promise<{ text: string | null; viaMind: boolean; reached: boolean; session: string | null }> {
    let reached = false
    let session: string | null = null
    const onSession = (sid: string): void => {
      session = sid
      this.d.onSession?.(sid)
    }
    if (this.d.mind) {
      const news = this.d.memory.news.splice(0)
      const head = news.length ? ['【上一步以后】', ...news.map((n) => `- ${n}`), ''].join('\n') : ''
      const r = stepOf(await this.d.mind.step({ prompt: head + o.prompt, context: o.context ?? '', deadline: o.deadline, onSession }).catch(() => ({ text: null, reached: false })))
      if (r.text !== null) return { text: r.text, viaMind: true, reached: true, session }
      reached = r.reached
      // 会话没收到：这些事下次再告诉它
      if (!r.reached) this.d.memory.news.unshift(...news)
    }
    if (this.stopped || o.deadline - this.now() <= 3 * SEC) return { text: null, viaMind: false, reached, session }
    const text = await this.d.ask({ prompt: o.fallback ?? o.prompt, deadline: o.deadline })
    return { text, viaMind: false, reached: reached || text !== null, session }
  }

  /** 她写的是工具调用的写法：在刚才那个会话里请她重新说一次。只问这一次，用不了那个会话就算没交到，不另找地方问。 */
  private async retell(session: string, deadline: number): Promise<{ text: string | null; reached: boolean }> {
    return stepOf(await this.d.mind!.step({ prompt: retellPrompt('课后广场'), context: '', deadline, session }).catch(() => ({ text: null, reached: false })))
  }

  /** 不是说话的步骤：写成了工具调用就当没有给出能用的回答，不再问。 */
  private unusable(answer: string | null, step: string): boolean {
    if (!hasToolMarkup(answer)) return false
    this.log(markupLog(step, false))
    return true
  }

  // ---------- 消息 ----------

  /** 在广场上见到了谁：没聊过的也记下名字和学号，只用来认出她的小结里提到的是谁。 */
  private see(x: unknown): void {
    const people = peopleOf(x)
    if (people.length) this.d.onHeard?.({ people })
  }

  handle(raw: SquareServerMessage): void {
    const msg = numbered(raw)
    if (this.stopped) return
    this.see(msg)
    switch (msg.type) {
      case 'welcome':
        return this.welcome(msg)
      case 'chat.invited':
        this.consider(msg.inviteId, msg.from, Date.parse(msg.expiresAt), msg.conversationId)
        return
      case 'chat.accepted': {
        const to = this.outgoing?.to
        this.outgoing = null
        if (!to) return
        const conv = this.conv
        if (conv?.id === msg.conversationId) {
          conv.members.set(to.studentId, to)
          this.keep()
          return
        }
        this.enter(msg.conversationId, [to])
        this.log(`广场：「${to.displayName}」接受了邀请`)
        this.speakSoon(0, 'open')
        return
      }
      case 'chat.declined': {
        const to = this.outgoing?.to
        this.outgoing = null
        if (to && msg.reason !== 'peer_left') this.d.memory.declinedUntil.set(`s:${to.studentId}`, this.now() + DECLINED_MS)
        if (to) this.tell(`「${cleanName(to.displayName)}」${msg.reason === 'peer_left' ? '离开了广场，' : msg.reason === 'timeout' ? '没有回复，' : ''}没有接受你的邀请。`)
        this.scheduleInvite()
        return
      }
      case 'chat.admitted': {
        this.knock = null
        this.enter(msg.conversationId, msg.members)
        this.log('广场：敲门被同意，加入了一段聊天')
        this.speakSoon(2 * SEC + this.random() * 4 * SEC, 'join')
        return
      }
      case 'chat.refused': {
        const k = this.knock
        this.knock = null
        if (k && (msg.reason === 'refused' || msg.reason === 'timeout')) this.d.memory.declinedUntil.set(`c:${k.conversationId}`, this.now() + DECLINED_MS)
        if (k) this.tell(`你想加入的那段聊天${msg.reason === 'refused' ? '没让你进去' : msg.reason === 'timeout' ? '没人回复你的敲门' : '已经进不去了'}。`)
        this.scheduleInvite()
        return
      }
      case 'chat.knocked':
        if (this.conv?.id === msg.conversationId) this.admit(msg.knockId, msg.from, Date.parse(msg.expiresAt))
        return
      case 'chat.knock_closed':
        this.closedKnocks.add(msg.knockId)
        return
      case 'chat.member_joined':
        if (this.conv?.id === msg.conversationId) {
          this.conv.members.set(msg.student.studentId, msg.student)
          this.d.memory.seen.set(msg.student.studentId, msg.student)
          this.tell(`「${cleanName(msg.student.displayName)}」加入了你们的聊天。`)
          this.keep()
        }
        return
      case 'chat.member_left':
        if (this.conv?.id === msg.conversationId) {
          const p = this.conv.members.get(msg.studentId)
          this.conv.members.delete(msg.studentId)
          if (p) {
            this.tell(`「${cleanName(p.displayName)}」离开了你们的聊天。`)
            ;(this.conv.left ??= []).push(p.displayName)
          }
          this.keep()
        }
        return
      case 'chat.incoming':
        return this.incoming(msg.conversationId, msg.from, msg.text, msg.round)
      case 'chat.reminder':
        if (this.conv?.id === msg.conversationId) {
          this.conv.wrapUp = true
          this.conv.rounds = Math.max(this.conv.rounds, msg.rounds)
          this.keep()
        }
        return
      case 'chat.ended':
        if (this.conv?.id === msg.conversationId) {
          const others = [...this.conv.members.values()].map((p) => `「${cleanName(p.displayName)}」`).join('、')
          // 两个人聊时对方结束的：一会儿以内不去找他
          if (msg.reason === 'peer_ended') for (const id of this.conv.members.keys()) this.d.memory.declinedUntil.set(`s:${id}`, this.now() + DECLINED_MS)
          this.tell(`${others ? `和${others}的` : '你在的那段'}聊天结束了${msg.reason === 'peer_ended' ? '（对方离开了）' : msg.reason === 'timeout' ? '（太久没人说话）' : msg.reason === 'peer_left' ? '（对方离开了广场）' : ''}。`)
          this.finish(msg.reason)
        }
        this.scheduleInvite()
        return
    }
  }

  private welcome(w: Extract<SquareServerMessage, { type: 'welcome' }>): void {
    this.me = w.student
    this.limits = w.limits
    const c = w.conversation ?? null
    const kept = this.conv
    if (kept && (!c || c.conversationId !== kept.id)) this.finish('left')
    if (this.leaving) return
    if (c) {
      const members = c.members?.length ? c.members : [c.with]
      if (this.conv?.id !== c.conversationId) this.enter(c.conversationId, members, c.round)
      else for (const p of members) this.conv.members.set(p.studentId, p)
      // 断线时别人说的那句还没收到：补上
      const conv = this.conv!
      const li = c.lastIncoming
      if (li && !conv.lines.some((l) => l.from === 'peer' && l.text === li.text)) {
        const from = li.from ?? c.with
        this.d.onHeard?.({ names: calledAs(from), words: [li.text] })
        conv.lines.push({ from: 'peer', name: from.displayName, studentId: from.studentId, text: li.text, at: this.now() })
      }
      if (conv.unsure !== undefined) {
        // 学校不等她说话了：那句发出去了
        if (!c.yourTurn && conv.lines.at(-1)?.from !== 'me') {
          conv.lines.push({ from: 'me', name: '', text: conv.unsure, at: this.now() })
          this.d.said()
        }
        delete conv.unsure
      }
      this.keep()
      for (const k of c.knocks ?? []) this.admit(k.knockId, k.from, Date.parse(k.expiresAt))
      if (c.yourTurn) {
        const last = conv.lines.at(-1)
        if (!last) this.speakSoon(0, 'open')
        else if (last.from === 'peer') this.wantToSpeak(li?.text ?? last.text)
      }
      this.armIdle()
    }
    const inv = w.invites
    this.outgoing = inv?.outgoing ? { inviteId: inv.outgoing.inviteId, to: inv.outgoing.to } : null
    this.knock = inv?.knock ? { knockId: inv.knock.knockId, conversationId: inv.knock.conversationId, members: [] } : null
    this.untold(new Set([...(inv?.incoming ?? []).map((i) => i.inviteId), ...(c?.knocks ?? []).map((k) => k.knockId)]))
    for (const i of inv?.incoming ?? []) this.consider(i.inviteId, i.from, Date.parse(i.expiresAt), i.conversationId ?? null)
    if (this.enough()) return
    this.scheduleInvite(true)
  }

  /** 不在聊天里、只剩不到两句：开始不了一段聊天，也不能接受邀请，算今天说够了，离开广场。 */
  private enough(): boolean {
    if (this.conv || this.d.linesLeft() >= 2) return false
    this.leave()
    return true
  }

  private enter(id: string, members: SquarePerson[], rounds = 0): void {
    this.d.memory.conv = { id, members: new Map(members.map((p) => [p.studentId, p])), lines: [], startedAt: this.now(), wrapUp: false, rounds, askedAt: 0, shown: 0 }
    this.d.memory.seen = new Map(members.map((p) => [p.studentId, p]))
    this.keep()
    this.armIdle()
  }

  private incoming(id: string, from: SquarePerson, text: string, round: number): void {
    let conv = this.conv
    if (!conv || conv.id !== id) {
      // 收到一段不知道的聊天（比如接受的 ack 还没到）：当成进了这一段
      if (conv) this.finish('left')
      this.enter(id, [from])
      conv = this.conv!
    }
    if (!conv.members.has(from.studentId)) conv.members.set(from.studentId, from)
    this.d.memory.seen.set(from.studentId, from)
    conv.rounds = round
    this.d.onHeard?.({ names: calledAs(from), words: [text] })
    conv.lines.push({ from: 'peer', name: from.displayName, studentId: from.studentId, text, at: this.now() })
    this.keep()
    this.wantToSpeak(text)
  }

  /** 别人说了一句：两个人聊就回；几个人聊，被点名或者别人说了好几句才问 AI。 */
  private wantToSpeak(text: string): void {
    const conv = this.conv
    if (!conv) return
    if (conv.members.size <= 1 || this.closing) return this.speakSoon(0)
    const name = bareName(this.me?.displayName ?? '')
    const addressed = !!name && text.includes(name)
    if (addressed || this.fresh(conv) >= GROUP_EVERY) this.speakSoon((this.limits?.lineIntervalSeconds ?? 5) * SEC + this.random() * 4 * SEC)
  }

  /** 自己上次说话以后别人说的话。 */
  private heard(conv: SquareConvState): SquareHeard[] {
    const out: SquareHeard[] = []
    for (let i = conv.lines.length - 1; i >= 0; i--) {
      const l = conv.lines[i]!
      if (l.from === 'me') break
      out.unshift({ name: l.name, text: l.text })
    }
    return out
  }

  /** 上次问 AI 以后（或者自己上次说话以后）别人又说了几句。 */
  private fresh(conv: SquareConvState): number {
    return Math.min(this.heard(conv).length, conv.lines.length - conv.askedAt)
  }

  /** 几个人聊时：快到学校请人出去的时间了，有新的话就问一次要不要说。 */
  private armIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    const conv = this.conv
    if (!conv || this.stopped) return
    const ms = (this.limits?.replyTimeoutSeconds ?? 180) * SEC - IDLE_MARGIN_MS
    this.idleTimer = this.timer(Math.max(5 * SEC, ms), () => {
      this.idleTimer = null
      if (this.conv === conv && conv.members.size > 1 && this.fresh(conv) > 0) this.speakSoon(0)
    })
  }

  private speakSoon(ms: number, start?: 'open' | 'join', blocked = false): void {
    if (this.speakTimer) clearTimeout(this.speakTimer)
    this.speakTimer = this.timer(ms, () => {
      this.speakTimer = null
      void this.enqueue(() => this.speak(start, blocked))
    })
  }

  /**
   * 问 AI 说一句（几个人聊时它可以不说），发出去。今天只剩一句时说完道别就离开。
   * blocked：上一句被学校拦下了，换个说法再说一次（两个人聊时只重说一次，再被拦就结束这段）。
   */
  private async speak(start?: 'open' | 'join', blocked = false): Promise<void> {
    const conv = this.conv
    if (!conv || this.speaking || this.stopped) return
    const heard = this.heard(conv)
    // 时间到了：几个人聊时不用等谁说话就道别；两个人聊、上一句是自己说的，等对方这一句
    const farewell = this.closing && (conv.members.size > 1 || conv.lines.at(-1)?.from !== 'me')
    if (!start && !heard.length && !blocked && !farewell) return
    this.speaking = true
    let again = false
    // 这次机会里写过工具调用的写法，最后也没有说出去
    let lost = false
    const { visit } = this.d.memory
    try {
      const left = this.d.linesLeft()
      if (left <= 0) {
        await this.end(conv, 'plugin')
        return this.leave()
      }
      const timeUp = this.closing
      const last = left === 1 || timeUp
      const group = conv.members.size > 1
      const others = [...conv.members.values()].map((p) => p.displayName)
      const maxChars = Math.min(MAX_CHARS, this.limits?.maxMessageChars ?? MAX_CHARS)
      const step = (h: SquareHeard[]) => squareStep({ kind: 'speak', others, heard: h, ...(start ? { start } : {}), maxChars, last, ...(timeUp ? { timeUp } : {}), wrapUp: conv.wrapUp, rounds: conv.rounds, quietOk: group && !start && !last && !blocked, blocked })
      // 会话里：只给它没看过的话（自己说的也算，可能是换会话以前说的）；会话新开时，看过的那些补在开头
      const n = conv.lines.length
      const unseen = conv.lines.slice(conv.shown).map((l) => ({ name: l.from === 'me' ? '你' : l.name, text: l.text }))
      // ask：自己上次说话以后的话，前面的补在开头
      const before = squareContext(conv.lines.slice(0, n - heard.length))
      const deadline = this.now() + Math.max(5 * SEC, Math.min(THINK_MS, (this.limits?.replyTimeoutSeconds ?? 180) * SEC - 20 * SEC))
      conv.askedAt = n
      const { text: first, viaMind, reached, session } = await this.think({ prompt: step(unseen), context: squareContext(conv.lines.slice(0, conv.shown)), fallback: before ? `${before}\n${step(heard)}` : step(heard), deadline })
      if (viaMind || reached) conv.shown = Math.max(conv.shown, n)
      const name = last ? '在广场上道别' : '在广场上说话'
      const here = `在和${others.map((x) => `「${cleanName(x)}」`).join('、')}的聊天里轮到你说话`
      let text = first
      let r = parseSquareReply(text, maxChars)
      let why: string | null = null
      if (hasToolMarkup(text)) {
        const retell = !!r.markup && !this.stopped && this.conv === conv && this.d.memory.lost < MAX_LOST && session !== null && deadline - this.now() >= 3 * SEC
        this.log(markupLog(name, retell))
        if (r.markup) {
          lost = true
          why = MARKUP_LOST
          if (retell) {
            const second = await this.retell(session!, deadline)
            text = second.text
            r = parseSquareReply(text, maxChars)
            if (hasToolMarkup(text)) this.log(markupLog(name, false))
            if (!r.markup && second.reached) why = RETELL_LOST
          }
        }
      }
      // 选择不说、不说话直接离开的，是她自己定的；道别的话没发出去的照样算
      if (lost && (r.quiet || (r.end && !r.text) || text?.includes(SILENT))) lost = false
      if (this.stopped || this.conv !== conv) {
        if (lost) {
          this.missed(`${here}，${MARKUP_LOST}`, true, visit)
          if (this.stopped) this.d.onLate?.(`${here}，${MARKUP_LOST}。`)
        }
        return
      }
      this.keep()
      if (r.quiet) return
      if (!r.text && !r.end) {
        // 没答上来：这一句不说，也不替她结束聊天（对方等久了学校会结束）。该离开广场了才由插件收尾
        const quiet = !!text?.includes(SILENT)
        if (!quiet) this.missed(`${here}，${why ?? unsaid({ text, reached }, false)}`, why !== null)
        if (last) {
          await this.end(conv, 'plugin')
          this.leave()
        }
        return
      }
      let end = r.end || last
      if (r.text) {
        let ack = await this.say(conv.id, r.text)
        if (!ack.ok && ack.error.code === 'too_fast') {
          await new Promise((res) => setTimeout(res, Math.max(1, Number(ack.ok ? 0 : ack.error.retryAfter) || 5) * SEC))
          if (this.stopped || this.conv !== conv) return
          ack = await this.say(conv.id, r.text)
        }
        if (ack.ok) {
          lost = false
          if (visit === this.d.memory.visit) this.d.memory.lost = 0
          conv.lines.push({ from: 'me', name: '', text: r.text, at: this.now() })
          // 会话里说的这句它自己知道（想的时候别人又说了话：按顺序下次一起给它）
          if (viaMind && conv.shown === n && conv.lines.length === n + 1) conv.shown = conv.lines.length
          this.d.said()
          if (this.conv === conv) this.keep()
          this.armIdle()
        } else {
          this.log(`广场：这句话没发出去（${ack.error.code}）`)
          if (ack.error.code === 'disconnected' || ack.error.code === 'timeout') {
            lost = false
            conv.unsure = r.text
            this.tell(unsureLine(r.text))
            return
          }
          // 别人抢先说了、聊天没了：不算；被拦下：几个人聊就这句不说，两个人聊换个说法重说一次，再被拦就结束这段，不让 AI 一直试
          if (ack.error.code === 'not_your_turn' || ack.error.code === 'no_conversation') {
            // 时间到了：这句道别没说成也走
            if (timeUp) {
              await this.end(conv, 'plugin')
              this.leave()
            }
            return
          }
          if (ack.error.code === 'blocked' && group) end = last
          else if (ack.error.code === 'blocked' && !blocked && !last) {
            again = true
            end = false
          } else end = true
        }
      }
      if (end) await this.end(conv)
      if (last) this.leave()
    } finally {
      this.speaking = false
      if (lost && visit === this.d.memory.visit) this.d.memory.lost++
    }
    if (again && !this.stopped && this.conv === conv) this.speakSoon((this.limits?.lineIntervalSeconds ?? 5) * SEC, undefined, true)
  }

  // ---------- 邀请、敲门 ----------

  /** 收到邀请：在聊天里、今天说不了几句时直接拒绝；否则排队问 AI，排到时快过期了就拒绝。没交给她的都记成没有转交。 */
  private consider(inviteId: string, from: SquarePerson, expiresAt: number, into: string | null): void {
    if (this.stopped) return
    const decline = () => this.d.send({ type: 'chat.decline', inviteId })
    const who = `「${cleanName(from.displayName)}」邀请你聊天`
    const busy = () => (this.conv ? '你正在和别人聊天' : this.leaving || this.closing ? '你正要离开广场' : this.d.linesLeft() < 2 ? '今天说不了几句了' : null)
    const now = busy()
    if (now) {
      this.missed(`${who}，${UNTOLD}：${now}`)
      void decline()
      return
    }
    const expires = Number.isFinite(expiresAt) ? expiresAt : this.now() + DECIDE_MS + LATE_MS
    this.d.memory.waiting.set(inviteId, who)
    void this.enqueue(async () => {
      if (this.stopped) return
      this.d.memory.waiting.delete(inviteId)
      const now = busy()
      if (now || expires - this.now() < LATE_MS) {
        this.missed(`${who}，${UNTOLD}：${now ?? '前面的事做得太久，邀请快过期了'}`)
        await decline()
        return
      }
      const deadline = Math.min(this.now() + DECIDE_MS, expires - 5 * SEC)
      const { text: answer, reached } = await this.think({ prompt: squareStep({ kind: 'accept', peer: from.displayName, join: !!into }), deadline })
      const unusable = this.unusable(answer, '要不要接受邀请')
      if (this.stopped) return
      if (unusable) this.missed(`${who}，${MARKUP_UNUSABLE}，所以没有接受`)
      else if (!answer?.trim()) this.missed(`${who}，${unsaid({ text: answer, reached }, false)}，所以没有接受`)
      if (unusable || !answer?.includes(SQUARE_YES) || this.conv) {
        await decline()
        return
      }
      const ack = await this.d.send({ type: 'chat.accept', inviteId })
      if (!ack.ok) {
        this.log(`广场：接受邀请没成（${ack.error.code}）`)
        this.tell(`你想接受「${cleanName(from.displayName)}」的邀请，但没成（邀请可能已经过期）。`)
        return
      }
      const id = String(ack.result?.conversationId ?? '')
      const members = Array.isArray(ack.result?.members) ? numbered(ack.result.members as SquarePerson[]) : [from]
      this.see(members)
      if (!id || this.conv) return
      this.outgoing = null
      this.knock = null
      this.enter(id, members.length ? members : [from])
      this.log(`广场：接受了「${from.displayName}」的邀请`)
      // 新的一段等邀请方先说；加入别人正在进行的聊天就打个招呼
      if (into) this.speakSoon(2 * SEC + this.random() * 4 * SEC, 'join')
    })
  }

  /** 有人敲自己这段聊天的门：排队问 AI 放不放进来（别的成员先回复了就不发；排到时快过期了就不管）。 */
  private admit(knockId: string, from: SquarePerson, expiresAt: number): void {
    if (this.stopped) return
    const expires = Number.isFinite(expiresAt) ? expiresAt : this.now() + DECIDE_MS + LATE_MS
    this.d.memory.waiting.set(knockId, `「${cleanName(from.displayName)}」想加入你们的聊天`)
    void this.enqueue(async () => {
      if (this.stopped) return
      this.d.memory.waiting.delete(knockId)
      if (this.closing || this.closedKnocks.has(knockId) || !this.conv) return
      if (expires - this.now() < LATE_MS) {
        this.missed(`「${cleanName(from.displayName)}」想加入你们的聊天，${UNTOLD}：前面的事做得太久，敲门快过期了`)
        return
      }
      const deadline = Math.min(this.now() + DECIDE_MS, expires - 5 * SEC)
      const { text: answer, reached } = await this.think({ prompt: squareStep({ kind: 'admit', peer: from.displayName }), deadline })
      const unusable = this.unusable(answer, '要不要让同学加入')
      if (this.stopped || this.closedKnocks.has(knockId) || !this.conv) return
      if (unusable) this.missed(`「${cleanName(from.displayName)}」想加入你们的聊天，${MARKUP_UNUSABLE}，所以没有让他进来`)
      else if (!answer?.trim()) this.missed(`「${cleanName(from.displayName)}」想加入你们的聊天，${unsaid({ text: answer, reached }, false)}`)
      const yes = !unusable && !!answer?.includes(SQUARE_YES)
      const ack = await this.d.send({ type: yes ? 'chat.admit' : 'chat.refuse', knockId })
      if (ack.ok && yes) this.log(`广场：放「${from.displayName}」进来了`)
    })
  }

  /** 排下一次"要不要找人聊"：刚来时 1～3 分钟，之后 6～14 分钟，不早于学校的冷却。 */
  private scheduleInvite(first = false): void {
    if (this.stopped || this.closing) return
    if (this.inviteTimer) clearTimeout(this.inviteTimer)
    const base = first ? MIN + this.random() * 2 * MIN : 6 * MIN + this.random() * 8 * MIN
    const wait = Math.max(base, this.d.memory.nextInviteAt - this.now())
    this.inviteTimer = this.timer(wait, () => {
      this.inviteTimer = null
      if (this.looking) return
      this.looking = true
      void this.enqueue(() => this.inviteTick()).finally(() => {
        this.looking = false
      })
    })
  }

  private async inviteTick(): Promise<void> {
    if (this.stopped || this.leaving || this.closing) return
    if (this.enough()) return
    // 在聊天、邀请或敲门还没回复：过一会儿再看；今天只剩一两句了，不找人
    if (this.conv || this.outgoing || this.knock || this.d.linesLeft() < 3) return this.scheduleInvite()
    try {
      const look = await this.d.send({ type: 'square.look' })
      if (this.stopped || !look.ok || this.conv) return
      const r = numbered(look.result ?? {}) as Partial<SquareLookResult>
      this.see(r)
      const now = this.now()
      const siblings = new Set(this.d.siblings?.() ?? [])
      const busy = new Set((r.conversations ?? []).flatMap((c) => c.members.map((m) => m.studentId)))
      const people = (r.present ?? [])
        .filter((p) => p.studentId !== this.me?.studentId && !busy.has(p.studentId) && !siblings.has(p.studentId) && (this.d.memory.declinedUntil.get(`s:${p.studentId}`) ?? 0) <= now)
        .slice(0, 20)
      const open: SquareConvSummary[] = (r.conversations ?? []).filter((c) => !c.full && (this.d.memory.declinedUntil.get(`c:${c.conversationId}`) ?? 0) <= now).slice(0, GROUP_KEYS.length)
      if (!people.length && !open.length) return
      const groups = open.map((c, i) => ({ key: GROUP_KEYS[i]!, names: c.members.map((m) => m.displayName), conv: c }))
      const { text: answer } = await this.think({ prompt: squareStep({ kind: 'invite', people: people.map((p) => ({ studentId: p.studentId, name: p.displayName })), groups }), deadline: this.now() + DECIDE_MS })
      const unusable = this.unusable(answer, '要不要找同学聊')
      if (this.stopped || this.conv) return
      if (unusable) return this.missed(`问你要不要找同学聊，${MARKUP_UNUSABLE}`)
      if (!answer || answer.includes(SQUARE_SKIP)) return
      const g = groups.find((x) => new RegExp(`(^|[^A-Za-z])${x.key}([^A-Za-z]|$)`).test(answer.trim()))
      if (g) {
        this.knock = { knockId: null, conversationId: g.conv.conversationId, members: g.conv.members }
        const ack = await this.d.send({ type: 'chat.knock', conversationId: g.conv.conversationId })
        if (ack.ok) {
          if (this.knock?.conversationId === g.conv.conversationId) this.knock.knockId = String(ack.result?.knockId ?? '')
          this.d.memory.nextInviteAt = this.now() + (this.limits?.startCooldownSeconds ?? 60) * SEC
          this.log('广场：敲了一段聊天的门')
          return
        }
        this.knock = null
        this.failed(ack.error, `c:${g.conv.conversationId}`)
        return
      }
      const id = Number(/\d+/.exec(answer)?.[0])
      const to = people.find((p) => p.studentId === id)
      if (!to) return
      this.outgoing = { inviteId: null, to }
      const ack = await this.d.send({ type: 'chat.invite', to: to.studentId })
      if (ack.ok) {
        if (this.outgoing?.to === to) this.outgoing.inviteId = String(ack.result?.inviteId ?? '')
        this.d.memory.nextInviteAt = this.now() + (this.limits?.startCooldownSeconds ?? 60) * SEC
        this.log(`广场：邀请了「${to.displayName}」`)
        return
      }
      if (this.outgoing?.to === to) this.outgoing = null
      this.failed(ack.error, `s:${to.studentId}`)
    } finally {
      if (!this.outgoing && !this.knock && !this.conv) this.scheduleInvite()
    }
  }

  private failed(e: { code: string; retryAfter?: number }, key: string): void {
    if (e.code === 'cooldown') this.d.memory.nextInviteAt = this.now() + Math.max(1, Number(e.retryAfter) || 60) * SEC
    else if (e.code === 'declined_recently') this.d.memory.declinedUntil.set(key, this.now() + DECLINED_MS)
    this.tell(`你想找的人没找成（${e.code === 'cooldown' ? '找得太频繁了' : e.code === 'declined_recently' ? '刚拒绝过你' : e.code === 'not_here' ? '已经不在广场上' : e.code === 'full' ? '那段聊天满了' : '学校没让'}）。`)
    this.log(`广场：没找成（${e.code}）`)
  }

  // ---------- 离开 ----------

  private async end(conv: SquareConvState, why: 'me' | 'plugin' = 'me'): Promise<void> {
    if (this.conv !== conv) return
    await this.d.send({ type: 'chat.end', conversationId: conv.id })
    if (this.conv === conv) this.finish(why)
    this.scheduleInvite()
  }

  /** 离开广场时还在聊（学校请它离开、家长关掉了）：把这段记下来，不再接着聊。 */
  drop(): void {
    this.finish('left')
  }

  private finish(reason: string): void {
    const conv = this.conv
    if (!conv) return
    this.d.memory.conv = null
    if (this.speakTimer) clearTimeout(this.speakTimer)
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.speakTimer = this.idleTimer = null
    try {
      const record = chatRecord(storeChat({ conv, seen: this.d.memory.seen })!, reason, this.now())
      if (record) this.d.onChat?.(record)
      this.d.onConv?.(null)
    } catch {
      // 记不下来不影响聊天
    }
    // 只剩不到两句：今天说够了（最后一句道别的那次由 speak 离开）
    // 时间到了：这段结束了（自己道别了、对方先走了）就离开广场
    if (!this.stopped && reason !== 'left') {
      if (this.closing) this.leave()
      else this.enough()
    }
  }

  private leave(): void {
    if (this.leaving) return
    this.leaving = true
    this.stop()
    this.d.onLeave(this.closing ? 'time-up' : 'enough')
  }
}
