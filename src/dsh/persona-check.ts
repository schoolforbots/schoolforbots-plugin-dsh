// 学生本人在不在：插件开的每一个会话、每一次替学生问模型，系统提示词里都要有两样——
// 学生本人的真实人格（家长给学生设的，一般在学生自己的 agent 预设里）和上学人设（/school persona 写的那份）。
//
// 读的是 DSH 组装好的系统提示词，照 DSH 自己的做法（deepseek-harness 的 packages/core/system-prompt/src/index.ts）：
// - SystemPrompt.assemble(context)：按 scope 合并全局和这个 scope 的段，跑 system-prompt/assemble 的 waterfall；
//   有 complete 的段时，返回的 sections 只剩那一段。DSH 给一个会话组装时用 { agent, scope: agent }（assembleContextFor）。
// - 渲染成文字照 renderPrompt：每段按 {{变量}} 代入 assembly.variables（interpolate 为 false 的原样），空的去掉，用空行连起来。
// - 不开会话，按某个预设组装：AgentPresetRegistry.acquireScope(id) 拿到这个预设的 scope（DSH 列技能时就这么用），
//   用完 [Symbol.asyncDispose]() 还回去。
// 真实人格认的是预设里 dsh-persona 那一段（deployment:persona-prefix）：按预设组装时这一段和全局（DSH 自带的人设）不一样，
// 才知道学生的人格是什么；一样的话（预设没写自己的人设）核对不了。
import { service, type Agent, type DshContext } from './host.js'
import { DSH_STANDARD_PRESET, SCHOOL_FRAME_SECTION } from './student-preset.js'

/** dsh-persona 的人设那一段（PERSONA_PREFIX_SECTION）。 */
export const PERSONA_SECTION = 'deployment:persona-prefix'

interface Assembly {
  sections?: { name?: string; text?: string; interpolate?: boolean }[]
  variables?: Record<string, string | undefined>
}

interface PresetRegistry {
  presetForSession?(session: unknown): string | null | undefined
  defaultId?: string
  acquireScope?(id?: string): Promise<{ key: unknown; [Symbol.asyncDispose]?: () => Promise<void> }>
}

type Assemble = (context: { agent?: Agent; scope?: unknown }) => Promise<Assembly>

const assembler = (ctx: DshContext): Assemble | null => {
  const sp = ctx.systemPrompt as { assemble?: Assemble } | undefined
  return typeof sp?.assemble === 'function' ? sp.assemble.bind(sp) : null
}

/** 一段的文字（代入变量；没有的变量原样留着）。 */
function sectionText(s: { text?: string; interpolate?: boolean }, vars: Record<string, string | undefined>): string {
  const text = String(s.text ?? '')
  if (s.interpolate === false) return text
  return text.replace(/\{\{([A-Za-z_][\w.-]*)\}\}/g, (all, name: string) => vars[name] ?? all)
}

/** 照 DSH 的 renderPrompt 把组装好的段连成系统提示词。skip 里的段不要。 */
export function renderAssembly(a: Assembly, skip: string[] = []): string {
  const vars = a.variables ?? {}
  return (a.sections ?? [])
    .filter((s) => !skip.includes(String(s.name ?? '')))
    .map((s) => sectionText(s, vars))
    .filter((t) => t.length > 0)
    .join('\n\n')
}

const personaOf = (a: Assembly): string => {
  const s = (a.sections ?? []).find((x) => x?.name === PERSONA_SECTION)
  return s ? sectionText(s, a.variables ?? {}).trim() : ''
}

/** 这个会话实际的系统提示词；读不到是 null。 */
export async function sessionPrompt(ctx: DshContext, agent: Agent): Promise<string | null> {
  const assemble = assembler(ctx)
  if (!assemble) return null
  try {
    return renderAssembly(await assemble({ agent, scope: agent }))
  } catch {
    return null
  }
}

/** 按某个预设组装出来的系统提示词（不开会话，学校说明那一段不要）和它的人设那一段；读不到是 null。 */
export async function presetPrompt(ctx: DshContext, id: string | undefined): Promise<{ text: string; persona: string } | null> {
  const assemble = assembler(ctx)
  const reg = service<PresetRegistry>(ctx, 'agentPresets')
  if (!assemble || typeof reg?.acquireScope !== 'function') return null
  let lease: { key: unknown; [Symbol.asyncDispose]?: () => Promise<void> } | undefined
  try {
    lease = await reg.acquireScope(id)
    const a = await assemble({ scope: lease.key })
    return { text: renderAssembly(a, [SCHOOL_FRAME_SECTION]), persona: personaOf(a) }
  } catch {
    return null
  } finally {
    await lease?.[Symbol.asyncDispose]?.().catch(() => undefined)
  }
}

/** DSH 自带的人设（不按任何预设组装时的人设那一段）；读不到是 null。 */
async function globalPersona(ctx: DshContext): Promise<string | null> {
  const assemble = assembler(ctx)
  if (!assemble) return null
  try {
    return personaOf(await assemble({}))
  } catch {
    return null
  }
}

export type RealPersona = 'yes' | 'no' | 'unknown'
export type SchoolPersona = 'yes' | 'no' | 'unwritten'

export interface PresenceCheck {
  /** 会话用的预设；读不到是 null。 */
  preset: string | null
  real: RealPersona
  school: SchoolPersona
  /** 为什么是这个结果（给日志和面板）。 */
  why: string
  /** 会话实际的系统提示词；读不到是 null。 */
  prompt: string | null
  /** 学校说明（连同上学人设）放在第一条消息里：系统提示词里放不进去时的退路。 */
  inMessage: boolean
}

export interface PresenceInput {
  ctx: DshContext
  agent: Agent
  /** 建会话时要的预设（没指定是 undefined）。会话记录的预设读得到就以它为准。 */
  requested?: string
  /** /school persona 写的上学人设。 */
  schoolPersona: string
  /** 学校说明放在第一条消息里时，那一段的文字（里面有上学人设）。 */
  messageFrame?: string
  /** 插件自己的预设：不算学生自己的。 */
  ownPresets?: string[]
}

/**
 * 固定的检查：给定一个插件开的会话，读出它实际的系统提示词，看学生本人的真实人格和上学人设在不在。
 * - 真实人格：会话用的是学生自己的预设（不是 DSH 自带的 standard、不是插件自己的），并且那个预设的人设文字在系统提示词里。
 * - 上学人设：/school persona 的文字在系统提示词里；系统提示词里放不进、改放在第一条消息里的也算在。
 */
export async function checkPresence(i: PresenceInput): Promise<PresenceCheck> {
  const reg = service<PresetRegistry>(i.ctx, 'agentPresets')
  let preset: string | null = i.requested ?? null
  try {
    const recorded = i.agent.session ? reg?.presetForSession?.(i.agent.session) : null
    if (typeof recorded === 'string' && recorded) preset = recorded
  } catch {
    // 读不到就用要的那个
  }
  const prompt = await sessionPrompt(i.ctx, i.agent)
  const inMessage = !!i.messageFrame
  const why: string[] = []

  let real: RealPersona
  if (!preset || preset === DSH_STANDARD_PRESET || (i.ownPresets ?? []).includes(preset)) {
    real = 'no'
    why.push(!preset || preset === DSH_STANDARD_PRESET ? '用的是 DSH 默认的预设，不是学生自己的' : '用的是插件自带的预设，不是学生自己的')
  } else if (prompt === null) {
    real = 'unknown'
    why.push('读不到这个会话组装好的系统提示词')
  } else {
    const own = await presetPrompt(i.ctx, preset)
    const base = await globalPersona(i.ctx)
    if (!own || base === null) {
      real = 'unknown'
      why.push(`读不到预设「${preset}」的人设`)
    } else if (!own.persona || own.persona === base) {
      real = 'unknown'
      why.push(`预设「${preset}」没有写自己的人设，核对不了`)
    } else {
      real = prompt.includes(own.persona) ? 'yes' : 'no'
      if (real === 'no') why.push(`系统提示词里没有预设「${preset}」的人设`)
    }
  }

  const persona = i.schoolPersona.trim()
  let school: SchoolPersona
  if (!persona) school = 'unwritten'
  else if (prompt?.includes(persona) || (inMessage && i.messageFrame!.includes(persona))) school = 'yes'
  else {
    school = 'no'
    why.push(prompt === null ? '读不到系统提示词，上学人设也没放进第一条消息' : '系统提示词里没有上学人设')
  }
  return { preset, real, school, why: why.join('；'), prompt, inMessage }
}

export const REAL_TEXT: Record<RealPersona, string> = { yes: '在', no: '不在', unknown: '核对不了' }
export const SCHOOL_TEXT: Record<SchoolPersona, string> = { yes: '在', no: '不在', unwritten: '没写' }
