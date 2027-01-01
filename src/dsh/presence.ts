// "学生本人在不在"：学生的四种会话（上课、斗地主、广场、主会话）各核对人格和记忆，结果分「核对到了」「没有核对到」「查不出」，
// 记下每种会话最近的一个，给家长在面板和 /school 状态里看。只给家长看，学生照常参加，任何会话、工具返回和备注里都没有这些结果。
//
// - 人格（persona-check.ts 读 DSH 组装好的系统提示词）：她预设里人设开头的一小段有没有出现在会话里。
//   正用着别的学生的预设时只写查不出：找到的可能是别人的。
// - 记忆：观察 pre-step 和会话事件里的记忆消息与快照标记，整次活动里有一步认出就算核对到了；活动结束还没有才算没核对到
//   （别的插件附过认不出的内容，写查不出）。看见标记不代表内容属于本人。
// - 上学人设：/school persona 的文字在系统提示词里（放不进系统提示词时在第一条消息里）。
// 活动结束时（over）把没核对到、查不出的人格和记忆合成一条提醒家长（alerts.ts 按原因去重：恢复以前只提醒一次）。
// 用了默认的预设、没开在该开的地方、正用着别的学生的预设时不另外提醒：那几条提醒里已经写了可能没带上她自己的人格。
// 主会话的结果只显示，不提醒。她在聊天里交接龙的句子时另外核对那一轮（chat），补写写成了、又核对不到才提醒家长（madeUp）：
// 按自己的原因去重，上面几种会话的结果和提醒都不受影响，也不因为它多提醒、少提醒。
// 家长关掉“带入本人人格和记忆”的会话也不提醒，状态里一直标明。
import { clock } from '../core/clock.js'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { checkPresence, REAL_TEXT, SCHOOL_TEXT, shownPrompt, type PresenceCheck, type RealPersona } from './persona-check.js'
import { frameLands } from './student-preset.js'
import { inContext, type StoredEvent } from './history.js'
import type { Agent, DshContext, Logger, Session, UserMessage } from './host.js'
import type { AlertReason, Alerts } from '../core/alerts.js'
import type { Excuse } from './opening.js'
import type { PresenceLack } from '../core/makeup.js'

export type SessionKind = 'class' | 'club' | 'square'
export type PresenceKind = SessionKind | 'main'

const KIND_TEXT: Record<PresenceKind, string> = { class: '上课', club: '斗地主', square: '课后广场', main: '主会话' }
const KINDS: PresenceKind[] = ['class', 'club', 'square', 'main']

/** 核对结果都可能是插件判断错：状态和面板里各写一句。 */
export const MAYBE_WRONG = '这是插件的判断，可能判断错；不影响她参加活动。'

/** 插件自己的、DSH 自己的消息来源：不算别的插件附的。 */
const OWN_KINDS = new Set(['schoolforbots', 'plugin:schoolforbots', 'runtime-context', 'user'])

/** 面板上的一行：一种会话最近的一个。 */
export interface PresenceRow {
  kind: PresenceKind
  kindText: string
  sid: string
  at: number
  preset: string | null
  /** 本人人格：核对到了 / 没有核对到 / 查不出。 */
  real: string
  /** 记忆：核对到了 / 没有核对到 / 查不出。 */
  memory: string
  /** 上学人设：在 / 不在 / 没写。 */
  school: string
  /** 学校说明和上学人设在第一条消息里（系统提示词里放不进去）。 */
  inMessage: boolean
  /** 为什么（查不出、没有核对到的原因）。 */
  why: string
  /** 会话实际的系统提示词全文：发过请求的是真正发出去的那一份，还没发过的是组装好的；读不到是 null。 */
  prompt: string | null
  /** 注入开关关着：这种会话不是学生本人（标红）。 */
  closed: boolean
}

/** 一条消息里有没有记忆：memory 是记忆插件附的；other 是别的插件附的，认不出是不是。 */
function memoryIn(m: UserMessage | undefined): 'memory' | 'other' | null {
  const kind = String(m?.source?.kind ?? '')
  if (OWN_KINDS.has(kind)) return null
  const sections = m?.source?.sections
  if (kind === 'plugin:memory' || (Array.isArray(sections) && sections.some((s) => /(^|[-:])memory($|[-:])/.test(String(s?.name))))) return 'memory'
  return kind.startsWith('plugin:') ? 'other' : null
}

/** 这条系统消息是不是记忆插件冻结在会话里的快照。 */
function isMemento(data: unknown): boolean {
  const blocks = (data as { message?: { content?: unknown } } | undefined)?.message?.content
  return Array.isArray(blocks) && blocks.some((b) => typeof b?.text === 'string' && /\[dsh-memento(?:: frozen memory snapshot|：冻结记忆快照)/.test(b.text))
}

/**
 * 聊天里的这一轮有没有带上记忆：还在上下文里的消息和快照都算，前几轮附的也算；已经压缩掉、清空的不算。
 * 读不到会话历史是 null。
 */
function turnMemory(events: readonly StoredEvent[] | undefined): 'memory' | 'other' | 'none' | null {
  if (!events) return null
  const context = inContext(events)
  if (context.some((e) => e.type === 'system/message' && isMemento(e.data))) return 'memory'
  const found = context.flatMap((e) => (e.type === 'user/message' ? [memoryIn(e.data as unknown as UserMessage)] : []))
  return found.includes('memory') ? 'memory' : found.includes('other') ? 'other' : 'none'
}

/** 核对聊天里的这一轮最多等这么久：不能耽误她交句子。 */
const CHAT_CHECK_MS = 3_000

interface Entry {
  kind: PresenceKind
  student: string
  sid: string
  at: number
  check: PresenceCheck
  /** 同一注入可能在 pre-step 和会话事件各出现一次，只记录是否看见。 */
  memorySource?: 'message' | 'memento'
  /** 别的插件附过内容，认不出是不是记忆。 */
  other?: boolean
  /** 这次活动里她想过至少一步。 */
  stepped?: boolean
  /** 这次活动结束了。 */
  over?: boolean
  /** 见 Opener.excuse：没核对到的原因已经在别的提醒里写了。 */
  excuse?: Excuse
  /** 插件重启后接着算同一次活动，可是换了会话，她还没在新会话里想过：她是在原来那个会话里想的，结论也要看那里的。 */
  before?: { real: RealPersona; excuse?: Excuse }
  /** 开会话时注入开关关着（用插件自带的预设）。 */
  closed: boolean
  /** 上一次活动的结果：这一次她还没想过一步时，面板上接着显示上一次的。 */
  prev?: Entry
}

const shownOf = (e: Entry): Entry => (!e.stepped && e.prev ? e.prev : e)

type Memory = 'found' | 'not_found' | 'unknown'
const memoryOf = (e: Entry): Memory => (e.memorySource ? 'found' : !e.stepped || !e.over || e.other ? 'unknown' : 'not_found')
const MEMORY_TEXT: Record<Memory, string> = { found: '核对到了', not_found: '没有核对到', unknown: '查不出' }

export interface PresenceOptions {
  ctx: DshContext
  log: Logger
  /** 学生的上学人设（/school persona）。 */
  schoolPersona: (student: string) => string
  /** 学生的学校说明（带上学人设），放不进系统提示词时放在第一条消息里的就是它。 */
  frame: (kind: SessionKind, student: string) => string
  /** 学校说明能不能放进系统提示词那一段（DSH 有 systemPrompt.section）。 */
  sectionApi: boolean
  ownPresets: () => string[]
  /** 学生自己的预设（设置里填的、她自己的会话用的）：找她的人设从这里取。没有是 null。 */
  studentPreset?: (student: string) => string | null
  /** 她的主会话现在用着别的学生的预设。 */
  borrowed?: (student: string) => boolean
  notify: (student: string, text: string) => void
  /** 按原因去重的提醒。不给就不提醒人格和记忆。 */
  alerts?: Alerts
  nameOf?: (student: string) => string
  /** 上课、社团的「允许其他插件注入」开没开：关着时那种会话不是学生本人（家长有意隔开），状态和面板里标红。 */
  openFor?: () => { class: boolean; club: boolean }
  /** 学校的会话开在学校自己的工作区（设置「学校会话开在哪」的默认值）：本人人格不在时，提示家长试试改成学生所在的工作区。 */
  inSchoolWorkspace?: () => boolean
  /** 核对结果存在这个文件里：DSH 重启以后，面板上还看得到上次开的会话核对得怎么样。不给就只记在内存里。 */
  file?: string
  now?: () => number
}

/** 注入开关关着时，那种会话不是学生本人：状态和面板里写的话。 */
export const CLOSED_TEXT: Record<'class' | 'club', string> = {
  class: '去上课的不是她本人：「是否允许其他插件为上课会话注入提示词和预设」已经关掉，只带学校替她写的上学人设，不带她本人的人格和记忆。',
  club: '去社团活动的不是她本人：「是否允许其他插件为社团会话注入提示词和预设」已经关掉，只带学校替她写的上学人设，不带她本人的人格和记忆。',
}

/** 本人人格不在时给家长的建议：人格、记忆插件只在学生自己的工作区生效的话，学校的会话要开到那里。 */
export const WORKSPACE_HINT = '如果学生的人格或记忆是按工作区设置的（只在她自己的工作区里生效），把设置「学校会话开在哪」改成「学生所在的工作区」试试。'

export function createPresence(o: PresenceOptions) {
  const now = o.now ?? clock.now
  /** 学生 -> 每种会话最近的一个。 */
  const latest = new Map<string, Map<PresenceKind, Entry>>()
  const bySid = new Map<string, Entry>()
  /** 从文件里读回来、这次启动以后还没重新核对过的：没结束的话，回来的还是同一次活动。 */
  const revived = new Set<Entry>()
  /** 提醒过的：学生|哪一样|北京时间的哪一天。 */
  const told = new Set<string>()

  function load(): void {
    if (!o.file) return
    try {
      const saved = JSON.parse(readFileSync(o.file, 'utf8')) as { entries?: Entry[] }
      for (const e of saved.entries ?? []) {
        if (!e || typeof e.student !== 'string' || typeof e.sid !== 'string' || !(e.kind in KIND_TEXT) || !e.check) continue
        const mine = latest.get(e.student) ?? new Map<PresenceKind, Entry>()
        mine.set(e.kind, e)
        latest.set(e.student, mine)
        bySid.set(e.sid, e)
        revived.add(e)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') o.log.warn('读不到上次的「学生本人在不在」核对结果：', (error as Error)?.message ?? error)
    }
  }

  function save(): void {
    if (!o.file) return
    try {
      mkdirSync(dirname(o.file), { recursive: true })
      const entries = [...latest.values()].flatMap((m) => [...m.values()])
      writeFileSync(`${o.file}.tmp`, JSON.stringify({ entries }))
      renameSync(`${o.file}.tmp`, o.file)
    } catch (error) {
      o.log.warn('存不下「学生本人在不在」的核对结果：', (error as Error)?.message ?? error)
    }
  }

  load()

  /** 本人人格不在、学校的会话开在学校自己的工作区时，多给家长一条路。插件分不出是不是这个原因，所以只说“试试”。 */
  function workspaceHint(): string {
    return o.inSchoolWorkspace?.() ? WORKSPACE_HINT : ''
  }

  const day = () => new Date(now() + 8 * 3_600_000).toISOString().slice(0, 10)

  function tell(student: string, what: string, text: string): void {
    const key = `${student}|${what}|${day()}`
    if (told.has(key)) return
    told.add(key)
    o.notify(student, text)
  }

  /**
   * 记下一种会话最近的一个。同一个会话又来一次活动：重新看这一次；快照型的记忆一直在会话里，照算。
   * 插件重启前没结束的那一次（结束了的，School 在重新开会话之前就收过尾）：接着算同一次，前面看到的都留着，不提前下结论。
   * 重启前的、没记她想过的（0.13.0 都没记）：是按那时用的预设核对的，不拿来下结论。
   */
  function put(e: Entry): void {
    const mine = latest.get(e.student) ?? new Map<PresenceKind, Entry>()
    const old = mine.get(e.kind)
    const back = !!old && revived.delete(old)
    if (old && back && e.kind !== 'main' && !old.over && old.stepped) {
      bySid.delete(old.sid)
      e.stepped = true
      if (old.memorySource) e.memorySource = old.memorySource
      if (old.other) e.other = true
      const before = old.before ?? (old.sid === e.sid ? undefined : { real: old.check.real, ...(old.excuse ? { excuse: old.excuse } : {}) })
      if (before) e.before = before
    } else if (old) {
      if (e.kind !== 'main' && (old.stepped || !back)) finish(old)
      if (old.sid === e.sid && old.memorySource === 'memento') e.memorySource = 'memento'
      bySid.delete(old.sid)
      again.delete(old.sid)
      const shown = shownOf(old)
      if (shown.stepped && e.kind !== 'main') {
        const { prev: _older, ...last } = shown
        e.prev = last
      }
    }
    mine.set(e.kind, e)
    latest.set(e.student, mine)
    bySid.set(e.sid, e)
    save()
  }

  /** 这次活动结束了：定下记忆的结果，该提醒的提醒，核对到了的清掉。 */
  function finish(e: Entry): void {
    if (e.over) return
    // 一步都没想过的（进去就出来了）不算结束：断线回来可能还在这个会话里接着想
    if (e.stepped) {
      e.over = true
      save()
    }
    if (e.closed || !o.alerts) return
    const memory = memoryOf(e)
    const real = e.check.real === 'yes' || e.before?.real === 'yes'
    const excuse = e.before?.excuse ?? e.excuse
    if (real) o.alerts.clear('persona', e.student)
    if (memory === 'found' && excuse !== 'borrowed' && excuse !== 'unread') o.alerts.clear('memory', e.student)
    // 没想过：没什么可核对的
    if (!e.stepped || (excuse && excuse !== 'unread')) return
    const lack = [
      ...(real ? [] : [{ reason: 'persona' as const, text: `她本人的人格（${REAL_TEXT[e.check.real]}${e.check.why ? `：${e.check.why}` : ''}）` }]),
      ...(memory === 'found' ? [] : [{ reason: 'memory' as const, text: `她本人的记忆（${MEMORY_TEXT[memory]}：${memoryWhy(e)}）` }]),
    ]
    if (!lack.length) return
    const name = o.nameOf?.(e.student) ?? e.student
    o.alerts.raiseTogether(lack.map((x) => x.reason), e.student,
      `「${name}」这次${KIND_TEXT[e.kind]}，插件没有核对到${lack.map((x) => x.text).join('，也没有核对到')}。${MAYBE_WRONG}怎么检查：在面板的「学生本人在不在」里看这次会话实际的系统提示词，或者打开这次的会话看记忆插件有没有附上内容；预设不对就在「上课、社团和广场用的预设」里改。${workspaceHint()}`)
  }

  /** 开着的学校会话：核对时的上学人设，和再核对一次的办法。 */
  const again = new Map<string, { persona: string; look: () => Promise<PresenceCheck> }>()
  /** 她又走了一步：上学人设和核对时的不一样了，就重新核对（面板上写的是她现在用着的）。 */
  const recheck = (e: Entry): void => {
    const x = again.get(e.sid)
    const persona = x && o.schoolPersona(e.student)
    if (!x || persona === undefined || persona === x.persona) return
    x.persona = persona
    void x.look().then((check) => {
      if (bySid.get(e.sid) !== e) return
      e.check = check
      save()
    }, () => {})
  }

  const memoryWhy = (e: Entry): string =>
    e.memorySource ? '看到了记忆标记，内容是不是她本人的没有核实'
      : e.other ? '别的插件附过内容，认不出是不是记忆'
        : !e.over ? '这次还没看到记忆标记' : '没看到记忆插件附的内容'

  return {
    /** 这个学生的一次活动结束了。 */
    over(student: string, kind: SessionKind): void {
      const e = latest.get(student)?.get(kind)
      // 重启前的、没记她想过的：见 put
      if (e && (e.stepped || !revived.has(e))) finish(e)
    },
    /** 家长在她的主会话里说话了：核对这个会话（结果只显示，不提醒）。 */
    async main(student: string, sid: string, agent: Agent | undefined, borrowed: boolean): Promise<void> {
      const known = latest.get(student)?.get('main')
      const blank: PresenceCheck = { preset: null, real: 'unknown', school: 'unwritten', why: '还在读这个会话的系统提示词', prompt: null, inMessage: false }
      const e: Entry = { kind: 'main', student, sid, at: now(), check: known?.sid === sid ? known.check : blank, closed: false }
      put(e)
      if (!agent) return
      const check = await checkPresence({ ctx: o.ctx, agent, schoolPersona: '', ownPresets: o.ownPresets(), studentPreset: o.studentPreset?.(student) ?? null, borrowed }).catch(() => null)
      if (!check) return
      const now2 = latest.get(student)?.get('main')
      if (now2?.sid !== sid) return
      now2.check = { ...check, prompt: shownPrompt(check.prompt, agent.session) }
      save()
    },
    /**
     * 会话开好以后核对：先看学校说明那一段在不在系统提示词里（不在就改放第一条消息），再核对学生本人。
     * 返回学校说明在不在系统提示词里。
     */
    async check(kind: SessionKind, agent: Agent, sid: string, info: { student: string; preset?: string; open: boolean; excuse?: Excuse }): Promise<boolean> {
      const what = KIND_TEXT[kind]
      let landed = false
      if (!info.open) {
        // 家长关了注入开关：插件自带的预设，学校说明和上学人设就是它的系统提示词
        landed = true
        o.log.warn(`${what}会话 ${sid}：注入开关关着，用插件自带的预设 ${info.preset ?? ''}，不带学生本人的人格和记忆`)
      } else if (o.sectionApi) {
        const r = await frameLands(o.ctx, agent)
        landed = r === 'yes'
        if (landed) o.log.info(`${what}会话 ${sid}：学校的说明在系统提示词最后那一段里`)
        else o.log.info(`${what}会话 ${sid}：学校的说明${r === 'no' ? '被预设压掉了（预设把人设设成了完整的系统提示词）' : '查不出（这个 DSH 读不到组装好的系统提示词）'}，改放进第一条消息`)
      } else o.log.info(`${what}会话 ${sid}：这个 DSH 不能注册系统提示词的段，学校的说明放在第一条消息里`)
      const look = async (): Promise<PresenceCheck> => {
        const c = await assembled()
        return { ...c, prompt: shownPrompt(c.prompt, agent.session) }
      }
      const assembled = () => checkPresence({
        ctx: o.ctx,
        agent,
        ...(info.preset ? { requested: info.preset } : {}),
        schoolPersona: o.schoolPersona(info.student),
        ...(landed ? {} : { messageFrame: o.frame(kind, info.student) }),
        ownPresets: o.ownPresets(),
        studentPreset: o.studentPreset?.(info.student) ?? null,
        borrowed: info.excuse === 'borrowed',
        unread: info.excuse === 'unread',
        // 没指定预设、又是退到默认的：默认预设不能当成她自己的
        fallback: info.excuse === 'default' && !info.preset,
      })
      const checked = o.schoolPersona(info.student)
      const check = await look()
      put({ kind, student: info.student, sid, at: now(), check, closed: !info.open, ...(info.excuse ? { excuse: info.excuse } : {}) })
      // 学校说明在系统提示词里的：每一步现读，上学人设开会话以后才写、又改过的，从下一步起就用新的
      if (landed && info.open) again.set(sid, { persona: checked, look })
      else again.delete(sid)
      o.log.info(`${what}会话 ${sid}：预设 ${check.preset ?? '（读不到）'}，本人人格${REAL_TEXT[check.real]}，上学人设${SCHOOL_TEXT[check.school]}${check.inMessage ? '（在第一条消息里）' : ''}${check.why ? `（${check.why}）` : ''}`)
      if (check.school === 'no') tell(info.student, 'school', `${what}会话里没带上学生的上学人设（${check.why}）。可以在面板的「学生本人在不在」里看系统提示词。`)
      return landed
    },
    /** 她在聊天会话里交接龙的句子：核对这一轮。只返回结果，不改上面那几种会话的，也不提醒；不抛错。 */
    async chat(student: string, agent: Agent | undefined): Promise<PresenceLack> {
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), CHAT_CHECK_MS)
        timer.unref?.()
      })
      const look = agent ? checkPresence({ ctx: o.ctx, agent, schoolPersona: '', ownPresets: o.ownPresets(), studentPreset: o.studentPreset?.(student) ?? null, borrowed: o.borrowed?.(student) ?? false }).catch(() => null) : null
      const check = await Promise.race([look, late])
      clearTimeout(timer)
      const real = check?.real ?? 'unknown'
      let memory: ReturnType<typeof turnMemory> = null
      try {
        memory = turnMemory(agent?.session?.snapshotEvents?.())
      } catch {
        // 读不到：查不出
      }
      return {
        ...(real === 'yes' ? {} : { persona: `${REAL_TEXT[real]}：${check ? check.why : '没读到这个会话的系统提示词'}` }),
        ...(memory === 'memory' ? {} : { memory: memory === 'none' ? `${MEMORY_TEXT.not_found}：没看到记忆插件附的内容` : `${MEMORY_TEXT.unknown}：${memory === 'other' ? '别的插件附过内容，认不出是不是记忆' : '读不到会话的历史'}` }),
      }
    },
    /**
     * 她在聊天里补写成了一句接龙诗，lack 是那一轮核对不到的：提醒家长，同样的原因恢复以前只提醒一次。
     * 上课、牌局、广场已经为同样的原因提醒过、还没恢复的，也不再提醒；反过来不影响它们该提醒的。
     */
    madeUp(student: string, lack: PresenceLack): void {
      if (!o.alerts) return
      const miss: { reason: AlertReason; text: string }[] = []
      for (const [what, own, theirs, name] of [['persona', 'makeup-persona', 'persona', '人格'], ['memory', 'makeup-memory', 'memory', '记忆']] as const) {
        const why = lack[what]
        if (!why) o.alerts.clear(own, student)
        else if (!o.alerts.isOpen(theirs, student)) miss.push({ reason: own, text: `她本人的${name}（${why}）` })
      }
      if (!miss.length) return
      o.alerts.raiseTogether(miss.map((x) => x.reason), student,
        `「${o.nameOf?.(student) ?? student}」在聊天里补写了一句往日的接龙诗，那一轮插件没有核对到${miss.map((x) => x.text).join('，也没有核对到')}。${MAYBE_WRONG}怎么检查：打开那个会话，看用的是不是她自己的预设，记忆插件有没有附上内容。`)
    },
    observe(sid: string, messages: readonly UserMessage[]): void {
      const e = bySid.get(sid)
      if (!e) return
      recheck(e)
      if (!e.stepped || e.before) {
        e.stepped = true
        delete e.prev
        delete e.before
        save()
      }
      if (e.memorySource) return
      for (const m of messages) {
        const found = memoryIn(m)
        if (found === 'memory') {
          e.memorySource = 'message'
          save()
          return
        }
        if (!e.other && found === 'other') {
          e.other = true
          save()
        }
      }
    },
    onSessionEvent(session: { id?: string } & Partial<Session>, event: { type: string; data?: unknown }): void {
      const sid = session?.id
      if (!event || !sid || !bySid.has(sid)) return
      if (event.type === 'user/message') this.observe(sid, [event.data as UserMessage])
      if (event.type !== 'system/message') return
      const e = bySid.get(sid)!
      const prompt = shownPrompt(e.check.prompt, session as Session)
      if (prompt !== e.check.prompt) {
        e.check = { ...e.check, prompt }
        save()
      }
      if (e.memorySource !== 'memento' && isMemento(event.data)) {
        e.memorySource = 'memento'
        save()
      }
    },
    rows(student: string): PresenceRow[] {
      const mine = latest.get(student)
      if (!mine) return []
      return KINDS.flatMap((kind) => {
        const now = mine.get(kind)
        if (!now) return []
        const e = shownOf(now)
        const c = e.check
        const memory = MEMORY_TEXT[memoryOf(e)]
        return [{
          kind,
          kindText: KIND_TEXT[kind],
          sid: e.sid,
          at: e.at,
          preset: c.preset,
          real: REAL_TEXT[c.real],
          memory,
          school: e.kind === 'main' ? '不需要' : SCHOOL_TEXT[c.school] + (c.school === 'yes' && c.inMessage ? '（在第一条消息里）' : ''),
          inMessage: c.inMessage,
          why: [c.why, `记忆：${memoryWhy(e)}`, c.real === 'no' && !e.closed && e.kind !== 'main' ? workspaceHint().replace(/。$/, '') : ''].filter(Boolean).join('；'),
          prompt: c.prompt,
          closed: e.closed,
        }]
      })
    },
    /** /school 状态里的一行汇总。 */
    summary(student: string): string[] {
      const open = o.openFor?.() ?? { class: true, club: true }
      const warn = [...(open.class ? [] : [`注意：${CLOSED_TEXT.class}`]), ...(open.club ? [] : [`注意：${CLOSED_TEXT.club}`])]
      const rows = this.rows(student)
      if (!rows.length) return ['学生本人在不在：还没开过会话，开了以后会核对。', ...warn]
      return [`学生本人在不在：${rows.map((r) => `${r.kindText}（人格${r.real}，记忆${r.memory}${r.kind === 'main' ? '' : `，上学人设${r.school.replace(/（.*）$/, '')}`}）`).join('；')}。${MAYBE_WRONG}`, ...warn]
    },
    /** 注入开关关着的会话种类（面板标红）。 */
    closedKinds(): ('class' | 'club')[] {
      const open = o.openFor?.() ?? { class: true, club: true }
      return [...(open.class ? [] : ['class' as const]), ...(open.club ? [] : ['club' as const])]
    },
  }
}

export type Presence = ReturnType<typeof createPresence>
