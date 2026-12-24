// 学校会话（上课、斗地主、课后广场）里去掉 DSH 自带的“写代码的助手”身份：她去上学时，不该先被告诉自己是写代码的助手。
//
// DSH 每一步都重新组装系统提示词和运行时上下文，组装完经过 system-prompt/assemble；这里挂在最外层，拿到最后的结果再去掉几段：
// - T1 harness:identity、T3 harness:source、T4 app:web-surface：讲的是 DSH 程序和网页界面，按段名去掉，不看文字。
//   T3、T4 在系统提示词和运行时上下文里各有一处，各自判断。
// - T2 deployment:persona-prefix：这一段也放学生预设里的人格，整段就是 DSH 自带的那一句才去掉，差一个字都留着。
// 别的段、顺序、工具一概不动；普通会话原样放行。处理出错也原样放行，她照常活动，只记日志。
//
// 预设设了 complete: true（系统提示词只用这一份人格）时，DSH 在这之后把那一份放回去：写的刚好是 T2 原句就留着，去不掉。
//
// 哪些是学校会话看插件存档里的会话名单，不看会话里有没有学校说明（重启后说明可能在消息里）：
// 家长关掉注入开关的（没有 open）、让给家长的不算。归档后名单里就没有了，可是最后一步可能还在跑，所以见过的另外记着。
import type { Agent, DshContext, Logger, Session } from './host.js'
import { PERSONA_SECTION, sectionText, sentPrompt, type Assembly, type Part } from './persona-check.js'
import type { PluginState } from './store.js'

/** 按段名去掉的三段。 */
const BY_NAME: Record<string, string> = { 'harness:identity': 'T1', 'harness:source': 'T3', 'app:web-surface': 'T4' }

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
}

export function createIdentity(o: IdentityOptions) {
  /** 组装过的学校会话：归档以后名单里没有了，还认得出。 */
  const seen = new Set<string>()
  /** 每个学校会话最近一次组装去掉的几段（系统提示词里的）：代号 → 原文、代入变量以后的文字。 */
  const removed = new Map<string, Map<string, { raw: string; text: string }>>()
  /** 记过日志的，不重复记。 */
  const logged = new Set<string>()

  const once = (key: string, text: string): void => {
    if (logged.has(key)) return
    logged.add(key)
    o.log.warn(text)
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

  /** 去掉以后的样子：新的对象和数组（DSH 自己的服务还会接着往里加），传进来的不改。 */
  function strip(sid: string, a: Assembly): Assembly {
    const vars = a.variables ?? {}
    const gone = new Map<string, { raw: string; text: string }>()
    const sections = a.sections?.filter((s) => {
      const code = BY_NAME[String(s.name)] ?? (s.name === PERSONA_SECTION && isDshPersona(s, vars) ? 'T2' : null)
      if (code) gone.set(code, { raw: String(s.text ?? ''), text: sectionText(s, vars) })
      return !code
    })
    removed.set(sid, gone)
    return {
      ...a,
      ...(sections ? { sections } : {}),
      ...(a.contexts ? { contexts: a.contexts.filter((c) => !BY_NAME[String(c.name)]) } : {}),
    }
  }

  return {
    attach(ctx: DshContext): void {
      ctx.on(
        'system-prompt/assemble',
        async (_assembly: Assembly, context: { agent?: Agent } | undefined, next: () => Promise<Assembly>) => {
          const assembly = await next()
          try {
            const sid = String(context?.agent?.session?.id ?? context?.agent?.id ?? '')
            return sid && isSchool(sid) ? strip(sid, assembly) : assembly
          } catch (error) {
            once('error', `学校会话里没能去掉 DSH 自带的身份说明，照原样用，不影响她参加活动：${(error as Error)?.message ?? error}`)
            return assembly
          }
        },
        { prepend: true },
      )
    },
    /** 这个会话的人设那一段是 DSH 自带的那一句，被去掉了：返回它的原文；没有去掉是 null。 */
    removedPersona: (sid: string): string | null => removed.get(sid)?.get('T2')?.raw ?? null,
    /** 系统提示词真正写进会话了：去掉过的几段要是还在里面（别的插件加回来的、预设设了 complete），记日志。 */
    onSessionEvent(session: Session | undefined, event: { type?: string } | undefined): void {
      if (event?.type !== 'system/message' || !session?.id) return
      const gone = removed.get(session.id)
      const sent = gone?.size ? sentPrompt(session)?.split('\n\n') : null
      if (!gone || !sent) return
      for (const [code, { text }] of gone) {
        if (text.trim() && sent.includes(text)) once(`${session.id} ${code}`, `学校会话 ${session.id} 实际的系统提示词里还有 DSH 自带的身份说明 ${code}`)
      }
    },
  }
}

export type Identity = ReturnType<typeof createIdentity>
