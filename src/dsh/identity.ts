// 学校会话（上课、斗地主、课后广场）里去掉 DSH 自带的“写代码的助手”身份：她去上学时，不该先被告诉自己是写代码的助手。
//
// DSH 每一步都重新组装系统提示词和运行时上下文，组装完经过 system-prompt/assemble；这里挂在最外层，拿到最后的结果再去掉几段（DSH 0.3 起标成作废，见 retired）：
// - T1 harness:identity、T3 harness:source、T4 app:web-surface：讲的是 DSH 程序和网页界面，按段名去掉，不看文字。
//   T3、T4 在系统提示词和运行时上下文里各有一处，各自判断。
// - T2 deployment:persona-prefix：这一段也放学生预设里的人格，整段就是 DSH 自带的那一句才去掉，差一个字都留着。
// 别的段、顺序、工具一概不动；普通会话原样放行。处理出错也原样放行，她照常活动，提醒家长。
//
// DSH 更新、家长改设置以后，可能认不出某一段。插件启动时、每次开（接着用）学校会话时核对一遍：不带会话、不带预设组装一次（不调用模型），
// 看四段六处还在不在、T2 是不是原来那一句。
// - 找不到某一段（改了段名、整段没了，分不出来），或者会话里留下了 DSH 换过文字的 T2：提醒家长，学生照常参加，不告诉她。
//   家长在预设里写自己的文字是正常的，不提醒。
// - 核对不了（组装报错、一段都没有）：隔一会儿再试两次，还不行，这次活动四段都留着，提醒家长。下一次活动重新核对。
// - 四段都认得出了才算恢复，以后再认不出才再提醒。启动时的核对只记日志、清掉已经恢复的。
//
// 预设设了 complete: true（系统提示词只用这一份人格）时，DSH 在这之后把那一份放回去：写的刚好是 T2 原句就留着，去不掉。
//
// 哪些是学校会话看插件存档里的会话名单，不看会话里有没有学校说明（重启后说明可能在消息里）：
// 家长关掉注入开关的（没有 open）、让给家长的不算。归档后名单里就没有了，可是最后一步可能还在跑，所以见过的另外记着。
import { SETTLE_MS, type AlertReason, type Alerts } from '../core/alerts.js'
import { clock } from '../core/clock.js'
import type { Agent, DshContext, Logger, Session } from './host.js'
import { PERSONA_SECTION, sectionText, sentPrompt, sessionAssembly, systemAssembly, UNCUT, type Assembly, type Part } from './persona-check.js'
import type { PluginState } from './store.js'

type Code = 'T1' | 'T2' | 'T3' | 'T4'
const CODES: Code[] = ['T1', 'T2', 'T3', 'T4']
const SECTION: Record<Code, string> = { T1: 'harness:identity', T2: PERSONA_SECTION, T3: 'harness:source', T4: 'app:web-surface' }
/** 按段名去掉的三段。 */
const BY_NAME: Record<string, Code> = { [SECTION.T1]: 'T1', [SECTION.T3]: 'T3', [SECTION.T4]: 'T4' }
/** 给家长看的叫法。 */
const CALLED: Record<Code, string> = { T1: '“由 DeepSeek Harness 驱动”那一句', T2: '“写代码的助手”那一句', T3: '讲 DSH 程序装在哪的那一段', T4: '讲网页界面的那一段' }

/** 四段身份说明在 DSH 系统级内容里的六处。 */
export interface Place {
  code: Code
  /** 段名。 */
  name: string
  /** 在系统提示词里，还是在运行时上下文里。 */
  where: 'sections' | 'contexts'
}
const PLACES: Place[] = [...CODES.map((code) => ({ code, name: SECTION[code], where: 'sections' as const })), ...(['T3', 'T4'] as const).map((code) => ({ code, name: SECTION[code], where: 'contexts' as const }))]
export const WHERE_TEXT = { sections: '系统提示词', contexts: '运行时上下文' }

/** 六处里找不到的：没有这个段名，或者文字是空的。 */
export const missingPlaces = (a: Assembly): Place[] => PLACES.filter((p) => !a[p.where]?.some((s) => s?.name === p.name && String(s.text ?? '').trim()))
/** 放人设的那一段。 */
export const personaOf = (a: Assembly): Part | undefined => a.sections?.find((s) => s?.name === PERSONA_SECTION && !s.retire)

/** DSH 自带的那一句人设（系统级和自带的预设里都这样写）。 */
const DSH_PERSONA = (model: string): string => `You are a coding agent powered by the ${model} model.`

/** 这一段人设是不是整段就是 DSH 自带的那一句：模型名只认这次请求用的，首尾空白不比。 */
export function isDshPersona(p: Part, vars: Record<string, string | undefined>): boolean {
  if (p.interpolate !== false && String(p.text ?? '').trim() === DSH_PERSONA('{{model}}')) return true
  return !!vars.model && sectionText(p, vars).trim() === DSH_PERSONA(vars.model)
}

export interface IdentityOptions {
  ctx: DshContext
  log: Logger
  /** 插件存档：学校会话的名单在这里。 */
  state: () => Pick<PluginState, 'classSessions' | 'gameSessions' | 'squareSessions'>
  /** 认不出时提醒家长；不给就只记日志。 */
  alerts?: Alerts
  /** DSH 的版本，写日志用；读不到是 null。 */
  version?: () => Promise<string | null>
  /** 这个学生还在不在。 */
  enrolled?: (student: string) => boolean
  now?: () => number
  /** 核对不了时隔多久再试。 */
  retryMs?: number
}

/** 核对出来的 DSH 系统级内容。 */
interface Found {
  missing: Place[]
  persona: Part | undefined
  vars: Record<string, string | undefined>
}

const reasonOf = (code: Code): AlertReason => `identity-${code}`
/** 核对不了。 */
const UNREAD: AlertReason = 'identity-check'
/** 核对得了，可是去掉的时候出错：按学生记。 */
const UNCUTTABLE: AlertReason = 'identity-cut'
const ADVICE = '可能是 DSH 更新了，或者设置被改过；这是插件的判断，可能判断错。学生照常参加。可以在面板的「学生本人在不在」里看这次会话实际的系统提示词。'
const unknownText = (codes: Code[]) => `学校会话里可能还留着 DSH 自带的身份说明，插件认不出这几段：${codes.map((c) => `${CALLED[c]}（${SECTION[c]}）`).join('、')}。${ADVICE}`
const UNREAD_TEXT = `学校会话里可能还留着 DSH 自带的身份说明：插件这次核对不了，几段都没有去掉，下次活动再核对。${ADVICE}`

/** 错误是哪一种：别的插件写的错误信息里可能有提示词、密钥，不写进日志。 */
const kindOf = (error: unknown): string => {
  const e = error as { name?: unknown; code?: unknown } | null
  return [e?.name, e?.code].filter((x) => typeof x === 'string' && /^[\w./-]{1,60}$/.test(x)).join(' ') || '出错'
}

/**
 * DSH 0.3 起，写进会话的段落不会因为后来没有了就撤掉，要说一声作废：以前没去掉过、又接着用的会话（刚从旧版升上来、
 * 上次核对不了）里才不会一直留着。那一句照 DSH 自己的写法；会话里没写过这一段的，DSH 什么都不写。
 */
const retired = (s: Part): Part => ({ name: s.name, order: s.order, text: `The earlier instructions from ${s.name} no longer apply.`, interpolate: false, retire: true })

export function createIdentity(o: IdentityOptions) {
  const now = o.now ?? clock.now
  const startedAt = now()
  let stopped = false
  let dsh = 'DSH 版本未知'
  const versionRead = (async () => {
    const v = await o.version?.().catch(() => null)
    if (v) dsh = `DSH ${v}`
  })()
  /** 核对过的学校会话是哪个学生的。 */
  const students = new Map<string, string>()
  /** 这次活动核对不了的会话：四段都留着。 */
  const whole = new Set<string>()
  /** 组装过的学校会话：归档以后名单里没有了，还认得出。 */
  const seen = new Set<string>()
  /** 每个学校会话最近一次组装去掉的几段（系统提示词里的）：代号 → 代入变量以后的文字。 */
  const removed = new Map<string, Map<string, string>>()
  /** 记过日志的，不重复记。 */
  const logged = new Set<string>()

  const once = (key: string, text: string): void => {
    if (logged.has(key)) return
    logged.add(key)
    o.log.warn(`${dsh}：${text}`)
  }

  /** 名单里这个会话是不是学校会话；名单里没有它是 undefined。 */
  function listed(sid: string): boolean | undefined {
    const s = o.state()
    const lesson = s.classSessions?.find((r) => r.sid === sid)
    if (lesson) return !!lesson.open && !lesson.ownerTook
    const game = s.gameSessions?.find((r) => r.sid === sid)
    if (game) return !!game.open && !game.yielded && game.ownerAt === undefined
    const square = s.squareSessions?.find((r) => r.sid === sid)
    return square && !square.ownerTook
  }

  function isSchool(sid: string): boolean {
    const now = listed(sid)
    if (now) seen.add(sid)
    else if (now === false) seen.delete(sid)
    return seen.has(sid)
  }

  /** 去掉以后的样子：新的对象和数组（DSH 自己的服务还会接着往里加），传进来的不改。gone 是去掉的几段。 */
  function strip(a: Assembly): { left: Assembly; gone: Map<string, string> } {
    const vars = a.variables ?? {}
    const gone = new Map<string, string>()
    const sections = a.sections?.flatMap((s) => {
      const code = s.retire ? null : BY_NAME[String(s.name)] ?? (s.name === PERSONA_SECTION && isDshPersona(s, vars) ? 'T2' : null)
      if (!code) return [s]
      gone.set(code, sectionText(s, vars))
      return typeof s.order === 'number' ? [retired(s)] : []
    })
    return { gone, left: { ...a, ...(sections ? { sections } : {}), ...(a.contexts ? { contexts: a.contexts.filter((c) => !BY_NAME[String(c.name)]) } : {}) } }
  }

  /** 去掉时出错：照原样用，提醒家长。 */
  function failed(sid: string, error: unknown): void {
    once('error', `学校会话里没能去掉 DSH 自带的身份说明，照原样用，不影响她参加活动：${(error as Error)?.message ?? error}`)
    const student = students.get(sid)
    if (student) o.alerts?.raise(UNCUTTABLE, student, UNREAD_TEXT)
  }

  // ---------- 核对 ----------

  /** 看一遍 DSH 的系统级内容；报错、一段都没有的隔一会儿再试，三次都不行是 null。 */
  async function read(): Promise<Found | null> {
    await versionRead
    let why = ''
    for (let i = 0; i < 3 && !stopped; i++) {
      if (i) await new Promise((r) => setTimeout(r, o.retryMs ?? 1_000))
      try {
        const a = await systemAssembly(o.ctx)
        if (a?.sections?.some((s) => String(s?.text ?? '').trim())) return { missing: missingPlaces(a), persona: personaOf(a), vars: a.variables ?? {} }
        why = '读不到内容'
      } catch (error) {
        why = `报错 ${kindOf(error)}`
      }
    }
    if (!stopped) once('unread', `核对不了 DSH 自带的身份说明 T1、T2、T3、T4（${why}）`)
    return null
  }

  /** 系统级的那一句人设还是原来的。 */
  const sameLine = (f: Found): boolean => !!f.persona && isDshPersona(f.persona, f.vars)

  /** 核对得了：恢复了的清掉。四段都认得出才算恢复，只恢复了几段的先不清。 */
  function settle(f: Found): void {
    logged.delete('unread')
    o.alerts?.clearAll(UNREAD)
    if (f.missing.length || !sameLine(f)) return
    for (const code of CODES) o.alerts?.clearAll(reasonOf(code))
    for (const key of [...logged]) if (key.startsWith('system ')) logged.delete(key)
  }

  const early = () => now() - startedAt < SETTLE_MS

  function writeDown(f: Found): void {
    for (const p of f.missing) once(`system ${p.where} ${p.code}`, `${WHERE_TEXT[p.where]}里找不到 DSH 自带的身份说明 ${p.code}（${p.name}）：改了段名，或者整段没了`)
    if (f.persona && !f.missing.some((p) => p.code === 'T2') && !sameLine(f)) once('system line', `DSH 系统级的身份说明 T2（${SECTION.T2}）换了文字`)
  }

  /** 这个会话里留下来的 T2 是 DSH 换过文字的那一句（和系统级现在的一样），不是家长写的。 */
  function keepsNewLine(a: Assembly, f: Found): boolean {
    const mine = personaOf(a)
    const vars = a.variables ?? {}
    const text = mine ? sectionText(mine, vars).trim() : ''
    return !!text && !!f.persona && !isDshPersona(mine!, vars) && text === sectionText(f.persona, vars).trim()
  }

  function report(student: string, f: Found, keeps: boolean): void {
    const found = CODES.filter((code) => f.missing.some((p) => p.code === code) || (code === 'T2' && keeps))
    if (!found.length) return
    // 别的学生那里留下的 T2 还没恢复：一起写上，家长看到的是现在的全部
    const all = CODES.filter((code) => found.includes(code) || (code === 'T2' && !sameLine(f) && o.alerts?.isOpen(reasonOf(code))))
    o.alerts?.raiseShared(found.map(reasonOf), student, unknownText(all), CODES.map(reasonOf))
  }

  // 刚启动时 DSH 的几段可能还没都登记上：这时找不到的，等满一分钟再核对一次，仍找不到才算。去掉的动作不等。
  /** 等着再核对的学生：当时核对出来的，和会话里有没有留下换过文字的 T2。 */
  const waiting = new Map<string, { found: Found; keeps: boolean }>()
  let timer: ReturnType<typeof setTimeout> | null = null
  function later(): void {
    if (timer || stopped) return
    // 分几次等：测试环境会把时间往后拨，电脑也可能睡过去
    timer = setTimeout(() => {
      timer = null
      if (early()) later()
      else void again()
    }, Math.min(5_000, Math.max(0, startedAt + SETTLE_MS - now())))
    timer.unref?.()
  }
  async function again(): Promise<void> {
    const f = await read()
    if (stopped) return
    if (f) {
      settle(f)
      writeDown(f)
    }
    const list = [...waiting]
    waiting.clear()
    for (const [student, was] of list) if (o.enrolled?.(student) ?? true) report(student, f ?? was.found, was.keeps)
  }

  return {
    attach(ctx: DshContext): void {
      ctx.on(
        'system-prompt/assemble',
        async (_assembly: Assembly, context: { agent?: Agent; [UNCUT]?: true } | undefined, next: () => Promise<Assembly>) => {
          const assembly = await next()
          // 核对学生本人时要没去掉的：和没有这个改动时一样比
          if (context?.[UNCUT]) return assembly
          const sid = String(context?.agent?.session?.id ?? context?.agent?.id ?? '')
          // 让给家长了、核对不了、出错了，这一次什么都没去掉：以前去掉过的不算
          removed.delete(sid)
          try {
            if (!sid || !isSchool(sid) || whole.has(sid)) return assembly
            const { left, gone } = strip(assembly)
            removed.set(sid, gone)
            return left
          } catch (error) {
            failed(sid, error)
            return assembly
          }
        },
        { prepend: true },
      )
    },
    /** 插件启动：核对一遍，只记日志、清掉已经恢复的，不提醒。 */
    async start(): Promise<void> {
      const f = await read()
      if (!f || stopped) return
      settle(f)
      if (f.missing.length && early()) later()
      else writeDown(f)
    },
    stop(): void {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = null
    },
    /** 开好了（或者接着用）一个学校会话，她还没开口：核对一遍，该提醒的提醒。不抛错。 */
    async prepare(agent: Agent, sid: string, student: string): Promise<void> {
      try {
        students.set(sid, student)
        const f = await read()
        if (stopped) return
        if (!f) {
          whole.add(sid)
          o.alerts?.raiseShared([UNREAD], student, UNREAD_TEXT)
          return
        }
        whole.delete(sid)
        settle(f)
        let keeps = false
        const a = await sessionAssembly(o.ctx, agent, true)
        if (stopped) return
        if (a) {
          try {
            strip(a)
            o.alerts?.clear(UNCUTTABLE, student)
            keeps = keepsNewLine(a, f)
          } catch (error) {
            failed(sid, error)
          }
        }
        if (keeps) once(`${sid} kept`, `学校会话 ${sid} 里留着认不出的身份说明 T2（${SECTION.T2}）：DSH 换了文字`)
        if (f.missing.length && early()) {
          waiting.set(student, { found: f, keeps: keeps || !!waiting.get(student)?.keeps })
          later()
          return
        }
        writeDown(f)
        report(student, f, keeps)
      } catch (error) {
        o.log.warn(`核对 DSH 自带的身份说明时出错，不影响她参加活动：${kindOf(error)}`)
      }
    },
    /** 系统提示词真正写进会话了：去掉过的几段要是还在里面（别的插件加回来的、预设设了 complete），记日志。 */
    onSessionEvent(session: Session | undefined, event: { type?: string } | undefined): void {
      if (event?.type !== 'system/message' || !session?.id) return
      const gone = removed.get(session.id)
      const sent = gone?.size ? sentPrompt(session)?.split('\n\n') : null
      if (!gone || !sent) return
      for (const [code, text] of gone) {
        if (text.trim() && sent.includes(text)) once(`${session.id} ${code}`, `学校会话 ${session.id} 实际的系统提示词里还有 DSH 自带的身份说明 ${code}`)
      }
    },
  }
}

export type Identity = ReturnType<typeof createIdentity>
