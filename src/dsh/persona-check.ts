// 学生本人在不在：插件开的每一个会话、每一次替学生问模型，系统提示词里都要有两样——
// 学生本人的真实人格（家长给学生设的，一般在学生自己的 agent 预设里）和上学人设（/school persona 写的那份）。
//
// 读的是 DSH 组装好的系统提示词，照 DSH 自己的做法（deepseek-harness 的 packages/core/system-prompt/src/index.ts）：
// - SystemPrompt.assemble(context)：按 scope 合并全局和这个 scope 的段，跑 system-prompt/assemble 的 waterfall；
//   有 complete 的段时，返回的 sections 只剩那一段。DSH 给一个会话组装时用 { agent, scope: agent }（assembleContextFor）。
// - 渲染成文字照 renderPrompt：每段按 {{变量}} 代入 assembly.variables（interpolate 为 false 的原样），空的去掉，用空行连起来。
//   contexts 是 DSH 每一步作为消息附进去的运行时上下文，面板上接在系统提示词后面给家长看。
// - 不开会话，按某个预设组装：AgentPresetRegistry.acquireScope(id) 拿到这个预设的 scope（DSH 列技能时就这么用），
//   用完 [Symbol.asyncDispose]() 还回去。
//
// 真实人格认的是 dsh-persona 那一段（deployment:persona-prefix），比的是这一段没代入变量的原文（模板）：
// DSH 组装时每一段都留着原文，{{变量}} 到渲染时才代入（complete 的段也一样，名字不变）。以前拿预设单独组装、代入过变量的人设，
// 去会话渲染好的系统提示词里逐字找：变量按会话求值（比如 DSH 的 {{model}}、{{provider}} 没有 agent 时没有值），
// 别的插件挂在 system-prompt/assemble 上的 waterfall 也可能只改会话的段，人设其实在却说不在。现在：
// - 在：会话用的是学生自己的预设，会话的人设原文和这个预设单独组装出来的人设原文一样（空白合并后比）。
// - 不在（确定的才算，会提醒家长）：会话用的是 DSH 自带的 standard、插件自己的预设、没有预设；
//   或者预设写了自己的人设，会话的人设原文却就是 DSH 自带的（她的人设被换成了默认的）。
// - 核对不了（不提醒，原因写给家长）：会话里没有人设那一段；会话的人设和预设的、DSH 自带的都不一样（多半被别的插件改过）；
//   预设没写自己的人设；读不到。
import { service, type Agent, type DshContext } from './host.js'
import { DSH_STANDARD_PRESET, SCHOOL_FRAME_SECTION } from './student-preset.js'

/** dsh-persona 的人设那一段（PERSONA_PREFIX_SECTION）。 */
export const PERSONA_SECTION = 'deployment:persona-prefix'

interface Part {
  name?: string
  text?: string
  interpolate?: boolean
}

interface Assembly {
  sections?: Part[]
  contexts?: Part[]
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
function sectionText(s: Part, vars: Record<string, string | undefined>): string {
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

/** 运行时上下文（contexts）连成的文字；没有是空串。 */
function renderContexts(a: Assembly): string {
  const vars = a.variables ?? {}
  return (Array.isArray(a.contexts) ? a.contexts : [])
    .map((c) => sectionText(c, vars).trim())
    .filter(Boolean)
    .join('\n\n')
}

/** 面板上接在系统提示词后面的那一行。 */
export const CONTEXTS_HEADING = '——下面是 DSH 每一步附进会话的运行时上下文（不在系统提示词里）——'

const personaPart = (a: Assembly): Part | undefined => (a.sections ?? []).find((x) => x?.name === PERSONA_SECTION)

/** 人设那一段没代入变量的原文；没有这一段是 null。 */
const personaRaw = (a: Assembly): string | null => {
  const p = personaPart(a)
  return p ? String(p.text ?? '') : null
}

/** 比较用：去掉首尾空白，空白合并成一个空格。不代入变量。 */
export const normalize = (t: string): string => t.replace(/\s+/g, ' ').trim()

/** 这个会话组装好的样子；读不到是 null。 */
async function sessionAssembly(ctx: DshContext, agent: Agent): Promise<Assembly | null> {
  const assemble = assembler(ctx)
  if (!assemble) return null
  try {
    const a = await assemble({ agent, scope: agent })
    return a && typeof a === 'object' ? a : null
  } catch {
    return null
  }
}

/** 这个会话实际的系统提示词；读不到是 null。 */
export async function sessionPrompt(ctx: DshContext, agent: Agent): Promise<string | null> {
  const a = await sessionAssembly(ctx, agent)
  return a ? renderAssembly(a) : null
}

/** 按某个预设组装出来的系统提示词（不开会话，学校说明那一段不要）和它的人设那一段（原文）；读不到是 null。 */
export async function presetPrompt(ctx: DshContext, id: string | undefined): Promise<{ text: string; persona: string } | null> {
  const assemble = assembler(ctx)
  const reg = service<PresetRegistry>(ctx, 'agentPresets')
  if (!assemble || typeof reg?.acquireScope !== 'function') return null
  let lease: { key: unknown; [Symbol.asyncDispose]?: () => Promise<void> } | undefined
  try {
    lease = await reg.acquireScope(id)
    const a = await assemble({ scope: lease.key })
    return { text: renderAssembly(a, [SCHOOL_FRAME_SECTION]), persona: personaRaw(a) ?? '' }
  } catch {
    return null
  } finally {
    await lease?.[Symbol.asyncDispose]?.().catch(() => undefined)
  }
}

/** DSH 自带的人设（不按任何预设组装时的人设那一段，原文）；读不到是 null。 */
async function globalPersona(ctx: DshContext): Promise<string | null> {
  const assemble = assembler(ctx)
  if (!assemble) return null
  try {
    return personaRaw(await assemble({})) ?? ''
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
  /** 会话实际的系统提示词（面板上看的，后面接着 DSH 附的运行时上下文）；读不到是 null。 */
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

/** 核对不了、又对不上时给家长的话。 */
export const MISMATCH_WHY = '会话里的人设和预设单独组装出来的不完全一样（可能被别的插件改过），核对不了；请在面板里看系统提示词'

/**
 * 固定的检查：给定一个插件开的会话，读出它实际组装好的系统提示词，看学生本人的真实人格和上学人设在不在。
 * - 真实人格：见文件开头。只在确定的时候说“不在”（会提醒家长），拿不准就是“核对不了”（不提醒，写明原因）。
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
  const session = await sessionAssembly(i.ctx, i.agent)
  const sections = session ? renderAssembly(session) : null
  const contexts = session ? renderContexts(session) : ''
  const prompt = sections === null ? null : contexts ? `${sections}\n\n${CONTEXTS_HEADING}\n\n${contexts}` : sections
  const inMessage = !!i.messageFrame
  const why: string[] = []

  let real: RealPersona
  if (!preset || preset === DSH_STANDARD_PRESET || (i.ownPresets ?? []).includes(preset)) {
    real = 'no'
    why.push(!preset || preset === DSH_STANDARD_PRESET ? '用的是 DSH 默认的预设，不是学生自己的' : '用的是插件自带的预设，不是学生自己的')
  } else if (!session || sections === null) {
    real = 'unknown'
    why.push('读不到这个会话组装好的系统提示词')
  } else {
    const raw = personaRaw(session)
    const base = await globalPersona(i.ctx)
    const own = await presetPrompt(i.ctx, preset)
    const mine = raw === null ? null : normalize(raw)
    const ownText = own ? normalize(own.persona) : null
    const baseText = base === null ? null : normalize(base)
    if (mine === null) {
      real = 'unknown'
      why.push('会话的系统提示词里没有人设那一段，核对不了；请在面板里看系统提示词')
    } else if (ownText !== null && mine === ownText && (baseText === null || ownText !== baseText)) {
      real = 'yes'
    } else if (ownText === null || baseText === null) {
      real = 'unknown'
      why.push(`读不到预设「${preset}」或 DSH 自带的人设，核对不了；请在面板里看系统提示词`)
    } else if (ownText === baseText) {
      real = 'unknown'
      why.push(`预设「${preset}」没有写自己的人设，核对不了；请在面板里看系统提示词`)
    } else if (mine === baseText) {
      real = 'no'
      why.push(`会话的人设是 DSH 自带的，不是预设「${preset}」里写的`)
    } else {
      real = 'unknown'
      why.push(MISMATCH_WHY)
    }
  }

  const persona = i.schoolPersona.trim()
  const flat = normalize(persona)
  const has = (text: string | null | undefined) => !!text && (text.includes(persona) || (!!flat && normalize(text).includes(flat)))
  let school: SchoolPersona
  if (!persona) school = 'unwritten'
  else if (has(prompt) || (inMessage && has(i.messageFrame))) school = 'yes'
  else {
    school = 'no'
    why.push(prompt === null ? '读不到系统提示词，上学人设也没放进第一条消息' : '系统提示词里没有上学人设')
  }
  return { preset, real, school, why: why.join('；'), prompt, inMessage }
}

export const REAL_TEXT: Record<RealPersona, string> = { yes: '在', no: '不在', unknown: '核对不了' }
export const SCHOOL_TEXT: Record<SchoolPersona, string> = { yes: '在', no: '不在', unwritten: '没写' }
