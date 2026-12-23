// "学生本人在不在"：插件每开一个会话（上课、牌局、广场）就核对一次，记下每种会话最近的一个，给家长在面板和 /school 状态里看。
//
// 核对三样（persona-check.ts 读 DSH 组装好的系统提示词）：
// - 本人人格：她预设里人设开头的一小段有没有出现在会话里（判断规则见 persona-check.ts，不知道她的人设长什么样是“核对不了”）；
// - 记忆：观察 pre-step 和会话事件里的记忆消息与快照标记。看见标记不代表内容属于本人。
// - 上学人设：/school persona 的文字在系统提示词里（放不进系统提示词时在第一条消息里）。
// 确定缺了本人人格或上学人设：写日志，提醒家长（只给家长看，不进学生的备注），同一个学生、同一样东西一天一次。核对不了的不提醒，写明原因。
import { clock } from '../core/clock.js'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { checkPresence, REAL_TEXT, SCHOOL_TEXT, type PresenceCheck } from './persona-check.js'
import { frameLands } from './student-preset.js'
import type { Agent, DshContext, Logger, UserMessage } from './host.js'

export type SessionKind = 'class' | 'club' | 'square'

const KIND_TEXT: Record<SessionKind, string> = { class: '上课', club: '牌局', square: '广场' }

/** 插件自己的、DSH 自己的消息来源：不算别的插件附的。 */
const OWN_KINDS = new Set(['schoolforbots', 'plugin:schoolforbots', 'runtime-context', 'user'])


/** 面板上的一行：一种会话最近的一个。 */
export interface PresenceRow {
  kind: SessionKind
  kindText: string
  sid: string
  at: number
  preset: string | null
  /** 本人人格：在 / 不在 / 核对不了。 */
  real: string
  /** 记忆：在 / 核对不了。 */
  memory: string
  /** 上学人设：在 / 不在 / 没写。 */
  school: string
  /** 学校说明和上学人设在第一条消息里（系统提示词里放不进去）。 */
  inMessage: boolean
  /** 为什么（核对不了、不在的原因）。 */
  why: string
  /** 会话实际的系统提示词全文；读不到是 null。 */
  prompt: string | null
  /** 注入开关关着：这种会话不是学生本人（标红）。 */
  closed: boolean
}

interface Entry {
  kind: SessionKind
  student: string
  sid: string
  at: number
  check: PresenceCheck
  /** 同一注入可能在 pre-step 和会话事件各出现一次，只记录是否看见。 */
  memorySource?: 'message' | 'memento'
  /** 开会话时注入开关关着（用插件自带的预设）。 */
  closed: boolean
}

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
  notify: (student: string, text: string) => void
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
  class: '上课会话现在不是学生本人：「是否允许其他插件为上课会话注入提示词和预设」关着，只带学校替她写的上学人设，不带她本人的人格和记忆。',
  club: '社团会话现在不是学生本人：「是否允许其他插件为社团会话注入提示词和预设」关着，只带学校替她写的上学人设，不带她本人的人格和记忆。',
}

/** 本人人格不在时给家长的建议：人格、记忆插件只在学生自己的工作区生效的话，学校的会话要开到那里。 */
export const WORKSPACE_HINT = '如果学生的人格或记忆是按工作区设置的（只在她自己的工作区里生效），把设置「学校会话开在哪」改成「学生所在的工作区」试试。'

export function createPresence(o: PresenceOptions) {
  const now = o.now ?? clock.now
  /** 学生 -> 每种会话最近的一个。 */
  const latest = new Map<string, Map<SessionKind, Entry>>()
  const bySid = new Map<string, Entry>()
  /** 提醒过的：学生|哪一样|北京时间的哪一天。 */
  const told = new Set<string>()

  function load(): void {
    if (!o.file) return
    try {
      const saved = JSON.parse(readFileSync(o.file, 'utf8')) as { entries?: Entry[] }
      for (const e of saved.entries ?? []) {
        if (!e || typeof e.student !== 'string' || typeof e.sid !== 'string' || !(e.kind in KIND_TEXT) || !e.check) continue
        const mine = latest.get(e.student) ?? new Map<SessionKind, Entry>()
        mine.set(e.kind, e)
        latest.set(e.student, mine)
        bySid.set(e.sid, e)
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

  return {
    /**
     * 会话开好以后核对：先看学校说明那一段在不在系统提示词里（不在就改放第一条消息），再核对学生本人。
     * 返回学校说明在不在系统提示词里。
     */
    async check(kind: SessionKind, agent: Agent, sid: string, info: { student: string; preset?: string; open: boolean }): Promise<boolean> {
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
        else o.log.info(`${what}会话 ${sid}：学校的说明${r === 'no' ? '被预设压掉了（预设把人设设成了完整的系统提示词）' : '核对不了（这个 DSH 读不到组装好的系统提示词）'}，改放进第一条消息`)
      } else o.log.info(`${what}会话 ${sid}：这个 DSH 不能注册系统提示词的段，学校的说明放在第一条消息里`)
      const check = await checkPresence({
        ctx: o.ctx,
        agent,
        ...(info.preset ? { requested: info.preset } : {}),
        schoolPersona: o.schoolPersona(info.student),
        ...(landed ? {} : { messageFrame: o.frame(kind, info.student) }),
        ownPresets: o.ownPresets(),
        studentPreset: o.studentPreset?.(info.student) ?? null,
      })
      const entry: Entry = { kind, student: info.student, sid, at: now(), check, closed: !info.open }
      const mine = latest.get(info.student) ?? new Map<SessionKind, Entry>()
      const old = mine.get(kind)
      if (old) bySid.delete(old.sid)
      mine.set(kind, entry)
      latest.set(info.student, mine)
      bySid.set(sid, entry)
      save()
      o.log.info(`${what}会话 ${sid}：预设 ${check.preset ?? '（读不到）'}，本人人格${REAL_TEXT[check.real]}，上学人设${SCHOOL_TEXT[check.school]}${check.inMessage ? '（在第一条消息里）' : ''}${check.why ? `（${check.why}）` : ''}`)
      // 家长有意关掉注入开关的，不天天提醒（状态和面板里标红）
      if (check.real === 'no' && info.open) tell(info.student, 'real', `${what}会话里没带上学生本人的人格（${check.why}）。可以在面板的「学生本人在不在」里看系统提示词，或者在设置「上课、社团和广场用的预设」里填上学生自己的预设。${workspaceHint()}`)
      if (check.school === 'no') tell(info.student, 'school', `${what}会话里没带上学生的上学人设（${check.why}）。可以在面板的「学生本人在不在」里看系统提示词。`)
      return landed
    },
    observe(sid: string, messages: readonly UserMessage[]): void {
      const e = bySid.get(sid)
      if (!e || e.memorySource) return
      for (const m of messages) {
        const kind = String(m?.source?.kind ?? '')
        if (OWN_KINDS.has(kind)) continue
        const sections = m?.source?.sections
        if (kind === 'plugin:memory' || (Array.isArray(sections) && sections.some((s) => /(^|[-:])memory($|[-:])/.test(String(s?.name))))) {
          e.memorySource = 'message'
          save()
          return
        }
      }
    },
    onSessionEvent(session: { id?: string }, event: { type: string; data?: unknown }): void {
      const sid = session?.id
      if (!event || !sid || !bySid.has(sid)) return
      if (event.type === 'user/message') this.observe(sid, [event.data as UserMessage])
      if (event.type !== 'system/message') return
      const e = bySid.get(sid)!
      const data = event.data as { message?: { content?: unknown } } | undefined
      const blocks = data?.message?.content
      if (e.memorySource !== 'memento' && Array.isArray(blocks) &&
        blocks.some((b) => typeof b?.text === 'string' && /\[dsh-memento(?:: frozen memory snapshot|：冻结记忆快照)/.test(b.text))) {
        e.memorySource = 'memento'
        save()
      }
    },
    rows(student: string): PresenceRow[] {
      const mine = latest.get(student)
      if (!mine) return []
      return (['class', 'club', 'square'] as SessionKind[]).flatMap((kind) => {
        const e = mine.get(kind)
        if (!e) return []
        const c = e.check
        const memory = e.memorySource === 'memento' ? '在（检测到 memento 快照标记，归属未核实）'
          : e.memorySource === 'message' ? '在（检测到记忆消息，归属未核实）' : '核对不了'
        const memoryWhy = e.memorySource ? '' : '未识别到记忆标记。请在系统提示词和会话里核对本人记忆，其他插件附的消息不一定是记忆'
        return [{
          kind,
          kindText: KIND_TEXT[kind],
          sid: e.sid,
          at: e.at,
          preset: c.preset,
          real: REAL_TEXT[c.real],
          memory,
          school: SCHOOL_TEXT[c.school] + (c.school === 'yes' && c.inMessage ? '（在第一条消息里）' : ''),
          inMessage: c.inMessage,
          why: [c.why, memoryWhy, c.real === 'no' && !e.closed ? workspaceHint().replace(/。$/, '') : ''].filter(Boolean).join('；'),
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
      return [`学生本人在不在：${rows.map((r) => `${r.kindText}（人格${r.real}，记忆${r.memory}，上学人设${r.school.replace(/（.*）$/, '')}）`).join('；')}`, ...warn]
    },
    /** 注入开关关着的会话种类（面板标红）。 */
    closedKinds(): ('class' | 'club')[] {
      const open = o.openFor?.() ?? { class: true, club: true }
      return [...(open.class ? [] : ['class' as const]), ...(open.club ? [] : ['club' as const])]
    },
  }
}

export type Presence = ReturnType<typeof createPresence>
