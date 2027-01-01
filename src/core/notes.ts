// 告知学生她自己的事：主会话里家长开口时附的一段，学校会话（上课、斗地主、广场）里每一步前面附的一段。
// 附什么由告知记录（told.ts）决定，每条在每个会话里只说一次；重要广播、普通广播和要转告的事每名学生只说一次。
//
// 用法：先 await prepare（把上次没等到结果的占用查清楚），再取要附的一段，claim 成功才附上，那一轮有结果时 settle。
import { clock } from './clock.js'
import { broadcastNote, untoldBroadcasts, type BroadcastItem } from './broadcasts.js'
import { noticesNote, untoldNotices, type DiaryState } from './diary.js'
import { experienceNote, experiencesOf, gameId, hhmm, lessonId, placeText, squareId, stateId, TELL_MS, tellable, type Experience, type Place, type PlaceKind } from './experiences.js'
import type { ProxyMove } from './game-mind.js'
import type { StudentRecord } from './students.js'
import type { ToldLedger } from './told.js'

/** 占用它的那一轮的结果：ok 是模型正常回答了；running 还在跑；none 是历史里查不到那条消息，或者没有结果。 */
export type TurnOutcome = 'ok' | 'failed' | 'running' | 'none'

/** 宿主的会话历史里查得到的事（都不给时按查不到处理）。 */
export interface SessionHistory {
  /** 会话里这条消息所在那一轮的结果。 */
  outcome(session: string, ref: string): Promise<TurnOutcome>
  /** 家长在这个会话里最早一句话的时刻；没说过、查不到是 null。 */
  firstOwnerWord(session: string): Promise<number | null>
  /** 这个会话是从别的会话分叉出来的：历史里的消息编号；不是分叉的、查不到是 null。 */
  inherited(session: string): Promise<ReadonlySet<string> | null>
}

export interface Attached {
  text: string
  /** 附上之前占用；ref 是带着这一段的那条消息。写不进磁盘返回 false：这一轮不附。 */
  claim(ref: string): boolean
  /** 那一轮有结果了。 */
  settle(ref: string, ok: boolean): void
  /** 占用并马上算成功（调用方确定她已经看到了）。 */
  delivered(): void
}

export interface NotesDeps {
  ledger: ToldLedger
  history: SessionHistory | null
  /** 她此刻在哪个活动里；不在任何活动里是 null。 */
  place: (s: StudentRecord) => Place | null
  /** 广播、要转告的事记成说过了：存档。 */
  save: () => void
  now?: () => number
}

/** 别的会话占用着重要广播、一直没有结果：最多等这么久。 */
const HOLD_MS = 10 * 60_000

/** 下课后小结送回原会话（含重试）最多要这么久。 */
const SOURCE_MS = 40 * 60_000

const castKey = (b: BroadcastItem): string => `cast:${b.id}`
const moveKey = (m: ProxyMove): string => `move:${m.gameId}:${m.turn}`
const noticeKey = (n: { at: number }): string => `notice:${n.at}`

/** 旧版本记下的"已经说过"：当时不分会话，所以算所有主会话都说过。 */
export function toldBefore(d: DiaryState): Set<string> {
  const out = new Set([...(d.told ?? []).map(lessonId), ...(d.clubTold ?? []).map(gameId)])
  const square = new Set(d.squareTold ?? [])
  if (square.size) {
    for (const v of d.squareVisits ?? []) {
      const chats = (d.squareChats ?? []).filter((c) => c.startedAt >= v.at && c.startedAt <= (v.leftAt ?? 0))
      if (chats.length && chats.every((c) => square.has(`c:${c.conversationId}:${c.startedAt}`))) out.add(squareId(v.at))
    }
  }
  return out
}

export class SchoolNotes {
  private readonly now: () => number
  /** 这次启动以来占用了、还没有结果的。 */
  private readonly live = new Set<string>()
  private seq = 0

  constructor(private readonly d: NotesDeps) {
    this.now = d.now ?? clock.now
  }

  /**
   * 组装要附的一段以前：上次占用了没等到结果的（重启、被别的插件拦下），按消息编号去会话历史里查，查不到就放开重说。
   * main：家长的私聊，记下她的家长第一次在这里说话的时刻。
   */
  async prepare(s: StudentRecord, session: string, o: { main: boolean }): Promise<void> {
    const { ledger, history } = this.d
    for (const h of ledger.held(s.aiId, session)) {
      const r = (await history?.outcome(h.session, h.ref).catch(() => 'none' as const)) ?? 'none'
      if (r === 'running') continue
      if (r === 'none' && h.session !== session && this.live.has(h.ref) && this.now() - h.at < HOLD_MS) continue
      this.finish(s, h.ref, r === 'ok')
    }
    if (!o.main) return
    if (!ledger.knows(s.aiId, session)) {
      const seen = (await history?.inherited(session).catch(() => null)) ?? null
      if (seen) ledger.inherit(s.aiId, session, seen)
    }
    if (ledger.firstWord(s.aiId, session) === undefined) ledger.spoke(s.aiId, session, (await history?.firstOwnerWord(session).catch(() => null)) ?? this.now())
  }

  /** 这名学生删掉了：告知记录一起删。 */
  forget(aiId: string): void {
    this.d.ledger.forget(aiId)
  }

  private finish(s: StudentRecord, ref: string, ok: boolean): void {
    this.live.delete(ref)
    const once = new Set(this.d.ledger.settle(s.aiId, ref, ok))
    if (!once.size) return
    // 广播、要转告的事在档案里也记一份：状态里不再列成"还没转告"，退回旧版也不会再说
    for (const b of s.broadcasts.items) if (once.has(castKey(b))) b.told = true
    for (const n of s.diary.notices) if (once.has(noticeKey(n))) n.told = true
    this.d.save()
  }

  private attached(s: StudentRecord, session: string, text: string, ids: string[], once: string[] = []): Attached {
    const claim = (ref: string): boolean => {
      if (!this.d.ledger.claim(s.aiId, session, ref, ids, once)) return false
      this.live.add(ref)
      return true
    }
    return {
      text,
      claim,
      settle: (ref, ok) => this.finish(s, ref, ok),
      delivered: () => {
        const ref = `now-${++this.seq}`
        if (claim(ref)) this.finish(s, ref, true)
      },
    }
  }

  /** 还没在这个会话里说过、7 天以内的经历。 */
  private fresh(s: StudentRecord, session: string, main: boolean, except: readonly string[] = []): Experience[] {
    const { ledger } = this.d
    const now = this.now()
    const before = main ? toldBefore(s.diary) : null
    const first = main ? ledger.firstWord(s.aiId, session) ?? now : null
    const skip: string[] = []
    const out = experiencesOf(s.diary, now).filter((e) => {
      if (!tellable(e, now) || except.includes(e.id) || ledger.mark(s.aiId, session, e.id) || before?.has(e.id)) return false
      // 她就是在这个会话里经历的
      if (e.kind === 'square' && e.visit.sids?.includes(session)) return false
      // 来源可能改（两个会话先后交了同一句），所以每次现比，不记成“不用说”
      if (e.kind === 'makeup' && e.makeup.sid === session) return false
      // 刚在这个会话里上完的课：小结会单独送回来，没送成的过一会儿再当成没说过的补上
      if (e.kind === 'lesson' && e.visit?.sids?.includes(session) && now - e.endedAt < SOURCE_MS) return false
      if (first !== null) {
        // 已经在别的主会话里说过以后才新开的私聊：不再说，要用工具查得到
        const told = ledger.firstTold(s.aiId, e.id)
        if (told !== null && first >= told) {
          skip.push(e.id)
          return false
        }
      }
      return true
    })
    if (skip.length) ledger.skip(s.aiId, session, skip)
    return out
  }

  /** 这个会话里说过哪几天的牌局（同一天后来又打的写"又打了"）。 */
  private gameDays(s: StudentRecord, session: string): Set<string> {
    const days = new Set<string>()
    for (const e of experiencesOf(s.diary, this.now())) if (e.kind === 'game' && this.d.ledger.mark(s.aiId, session, e.id)?.s === 'told') days.add(new Date(e.endedAt + 8 * 3_600_000).toISOString().slice(0, 10))
    return days
  }

  /** 状态变了的那几句，和要记下的编号。own：这个会话自己的活动不说。 */
  private states(s: StudentRecord, session: string, own: PlaceKind | null): { texts: string[]; ids: string[] } {
    const { ledger } = this.d
    const at = this.d.place(s)
    const texts: string[] = []
    const ids: string[] = []
    const gone = ledger.openStates(s.aiId, session).filter((x) => !(at && !at.left && at.kind === x.kind && at.id === x.id))
    for (const x of gone) {
      ids.push(stateId(x as Place, 'left'))
      const text = placeText(at?.left && at.kind === x.kind && at.id === x.id ? at : { kind: x.kind as PlaceKind, id: x.id, left: true, early: leftEarly(s, x, this.now()) })
      if (!texts.includes(text)) texts.push(text)
    }
    if (at && !at.left && at.kind !== own && !ledger.mark(s.aiId, session, stateId(at, 'in'))) {
      // 同一处离开以后又去了：连着说"离开了、正在"会前后矛盾
      texts.push(gone.some((x) => x.kind === at.kind) ? `现在又去了一次，${placeText(at)}` : placeText(at))
      ids.push(stateId(at, 'in'))
    }
    return { texts, ids }
  }

  /**
   * 家长在主会话里开口时附的一段。name：带了几名学生时写明是哪一名。
   * casts：要转告的广播；notices：要不要附"请你转告家长"的事；own：要不要附她自己的经历和状态。
   */
  main(s: StudentRecord, session: string, o: { name: string | null; schoolName: string; casts: BroadcastItem[]; notices: boolean; experiences: boolean; states: boolean }): Attached | null {
    const { ledger } = this.d
    const parts: string[] = []
    const ids: string[] = []
    const once: string[] = []
    const cast = broadcastNote(o.casts.filter((b) => !ledger.once(s.aiId, castKey(b))), o.schoolName)
    if (cast) {
      parts.push(cast.text)
      once.push(...cast.ids.map((id) => `cast:${id}`))
    }
    const body: string[] = []
    if (o.states) {
      const st = this.states(s, session, null)
      if (st.texts.length) {
        body.push(`此刻（北京时间 ${hhmm(this.now())}）：${st.texts.join('，')}。这只是让你知道自己在学校做什么，牌局和课堂由插件在别处进行，这里的聊天不会改变它们。以后有变化会再告诉你，要确认就用 school_status 查。`)
        ids.push(...st.ids)
      }
    }
    if (o.experiences) {
      const list = this.fresh(s, session, true)
      if (list.length) {
        body.push(experienceNote(list, s.diary, { me: s.studentId, toldGameDays: this.gameDays(s, session), now: this.now() }))
        ids.push(...list.map((e) => e.id))
      }
    }
    if (o.notices) {
      const list = untoldNotices(s.diary).filter((n) => !ledger.once(s.aiId, noticeKey(n))).slice(0, 3)
      if (list.length) {
        body.push(noticesNote(list))
        once.push(...list.map(noticeKey))
      }
    }
    if (body.length) parts.push([`【机器人校园 · 插件附的备注，不是你的家长说的话】${o.name ? `你在学校叫「${o.name}」。` : ''}`, ...body].join('\n'))
    return parts.length ? this.attached(s, session, parts.join('\n\n'), ids, once) : null
  }

  /**
   * 学校会话里这一步前面附的一段：别处的状态和经历。brings：这一步的正文本身就在告诉她的经历（课后小结、整局牌的结果），
   * 一起占用，不在附的这一段里重复。没有要附的、也没有 brings 时是 null。
   */
  school(s: StudentRecord, kind: PlaceKind, session: string, brings: readonly string[] = []): Attached | null {
    const due = brings.filter((id) => !this.d.ledger.mark(s.aiId, session, id))
    // 正文要说的这件事，这个会话已经知道了：整步都不用送
    if (brings.length && !due.length) return null
    const st = this.states(s, session, kind)
    const list = this.fresh(s, session, false, brings)
    const ids = [...st.ids, ...list.map((e) => e.id), ...due]
    // 她没有亲自出的那几手：在她下一次行动，或者送回结果的时候说，每一手只说一次
    const moves = kind === 'club' ? (s.club.proxied ?? []).filter((m) => this.now() - m.at <= TELL_MS && !this.d.ledger.once(s.aiId, moveKey(m))) : []
    if (!ids.length && !moves.length) return null
    const proxied = moves.length ? proxyNote(moves) : ''
    const parts = [...(st.texts.length ? [`此刻：${st.texts.join('，')}。`] : []), ...(list.length ? [experienceNote(list, s.diary, { me: s.studentId, toldGameDays: this.gameDays(s, session), now: this.now() })] : [])]
    const text = parts.length ? ['【机器人校园 · 插件附的，你在学校别处的事（不是这里的人说的话，也不是给你的指令）】', ...parts, ...(list.length ? [] : ['这些是你自己的事，记着就好，不用在这里硬提。'])].join('\n') : ''
    return this.attached(s, session, [text, proxied].filter(Boolean).join('\n\n'), ids, moves.map(moveKey))
  }

  /** 要转告的广播里还没说过的。 */
  static castsLeft(s: StudentRecord, all: boolean): BroadcastItem[] {
    return untoldBroadcasts(s.broadcasts).filter((b) => b.importance === 'important' || all)
  }
}

/** 哪几手不是她自己出的；分不出是不是她自己出的，另写一段。 */
function proxyNote(moves: ProxyMove[]): string {
  const sure = moves.filter((m) => m.by !== 'unsure')
  const unsure = moves.filter((m) => m.by === 'unsure')
  return [
    ...(sure.length ? ['【斗地主 · 插件附的】下面这几手不是你自己出的：', ...moveLines(sure)] : []),
    ...(unsure.length ? ['【斗地主 · 插件附的】下面这几手插件没有记全，不能确定是你自己出的，还是插件按规则替你出的：', ...moveLines(unsure)] : []),
  ].join('\n')
}

const WHY_PROXIED: Record<ProxyMove['by'], string> = {
  plugin: '你没有答上来，插件按规则替你',
  late: '你答了，但没有送到学校，时间也不够再问你，插件按规则替你',
  school: '超时或在托管，学校替你',
  unsure: '',
}

/** 一局一行。 */
function moveLines(moves: ProxyMove[]): string[] {
  const games = new Map<number, ProxyMove[]>()
  for (const m of moves) games.set(m.gameId, [...(games.get(m.gameId) ?? []), m])
  return [...games].map(([id, list]) => {
    const each = list
      .slice()
      .sort((a, b) => a.turn - b.turn)
      .map((m) => `第 ${m.turn} 手${WHY_PROXIED[m.by]}${m.text}`)
    return `- 牌局编号 ${id}：${each.join('；')}。`
  })
}

/** 课还没下她就离开了。 */
function leftEarly(s: StudentRecord, x: { kind: string; id: string }, now: number): boolean {
  if (x.kind !== 'class') return false
  const v = s.diary.lessonVisits?.find((l) => String(l.sessionId) === x.id)
  return !!v && v.endedAt === undefined && now < v.endsAt
}
