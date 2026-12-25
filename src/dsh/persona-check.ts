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
// 真实人格看的是“注没注入”，不是“和预设一不一样”：从学生自己的预设里取人设开头写死的一小段（跳过 {{变量}}），
// 去会话组装好的系统提示词和运行时上下文里找。变量代进什么、别的插件补了几句、排在哪一段都不影响。
// - 在：找到了。
// - 不在（会提醒家长，只给家长看）：找不到；原因写清是哪种情况（会话用了 DSH 默认的预设、插件自带的预设、别的预设，
//   或者用了她的预设但人设那一段不见了、被换成 DSH 自带的、被改成别的），方便家长反馈时排查。
// - 查不出（不提醒，原因写给家长）：不知道她的人设长什么样（没有她的预设、预设没写人设、开头和 DSH 自带的一样）；读不到。
// 会话用的是哪个预设不决定结果：她的人格也可能是别的插件注入的。
// 找不到她的预设、这次用 DSH 默认预设的，不能拿默认预设和它自己比：里面的人设是不是她的，插件分不出来，只能写查不出。
import { service, type Agent, type DshContext, type Session } from './host.js'
import { DSH_STANDARD_PRESET, SCHOOL_FRAME_SECTION } from './student-preset.js'

/** dsh-persona 的人设那一段（PERSONA_PREFIX_SECTION）。 */
export const PERSONA_SECTION = 'deployment:persona-prefix'

export interface Part {
  name?: string
  text?: string
  interpolate?: boolean
  /** DSH 0.3 起每一段都带，更早的没有。 */
  order?: number
  /** DSH 0.3 起：这一段作废，text 是告诉模型的那一句；会话里没写过这一段的，DSH 什么都不写。 */
  retire?: boolean
}

export interface Assembly {
  sections?: Part[]
  contexts?: Part[]
  variables?: Record<string, string | undefined>
}

interface PresetRegistry {
  presetForSession?(session: unknown): string | null | undefined
  defaultId?: string
  acquireScope?(id?: string): Promise<{ key: unknown; [Symbol.asyncDispose]?: () => Promise<void> }>
}

/** 组装时带上它：DSH 自带的身份说明这一次不去掉（identity.ts），核对学生本人用。DSH 把 context 原样交给监听。 */
export const UNCUT = Symbol('schoolforbots.uncut')

type Assemble = (context: { agent?: Agent; scope?: unknown; [UNCUT]?: true }) => Promise<Assembly>

const assembler = (ctx: DshContext): Assemble | null => {
  const sp = ctx.systemPrompt as { assemble?: Assemble } | undefined
  return typeof sp?.assemble === 'function' ? sp.assemble.bind(sp) : null
}

/** 一段的文字（代入变量；没有的变量原样留着）。 */
export function sectionText(s: Part, vars: Record<string, string | undefined>): string {
  const text = String(s.text ?? '')
  if (s.interpolate === false) return text
  return text.replace(/\{\{([A-Za-z_][\w.-]*)\}\}/g, (all, name: string) => vars[name] ?? all)
}

/** 照 DSH 的 renderPrompt 把组装好的段连成系统提示词。skip 里的段不要。 */
export function renderAssembly(a: Assembly, skip: string[] = []): string {
  const vars = a.variables ?? {}
  return (a.sections ?? [])
    .filter((s) => !s.retire && !skip.includes(String(s.name ?? '')))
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

/** 系统提示词，后面接着运行时上下文。 */
function wholeText(a: Assembly): string {
  const [sections, contexts] = [renderAssembly(a), renderContexts(a)]
  return contexts ? `${sections}\n\n${CONTEXTS_HEADING}\n\n${contexts}` : sections
}

/** 会话记录里一条系统提示词（宿主的 system/message）。 */
interface SystemMessage {
  content?: unknown
  /** DSH 0.3 起：这一条写了哪几段。reset 是从这一条起重新算；没有 sections 的是整份提示词（DSH 0.2，或者升级前留下的）。 */
  source?: { reset?: boolean; sections?: readonly { name: string; order?: number; state?: string; contentIndex?: number }[] }
}

/**
 * 最近一次请求真正用的系统提示词，从会话记录里取；还没发过请求、读不到是 null。
 * - DSH 0.2 每一条都是整份：换了提示词时可能把新的接在后面、也可能换掉第一条再把后面的清空，所以取还算数的里面最后一条不空的。
 * - DSH 0.3 一段一块，后来的只写变了的几段（前面带一句“下面的替换前面的”）：照先后合起来，每一段取最后的样子，段之间空一行。
 */
export function sentPrompt(session: Session | undefined): string | null {
  const nodes = session?.surface?.nodes
  if (!nodes || typeof session.eventAt !== 'function') return null
  const now = new Map<string, { order: number; text: string }>()
  for (const node of nodes) {
    const e = session.eventAt(node)
    if (e?.type !== 'system/message') continue
    const message = (e.data as { message?: SystemMessage } | undefined)?.message
    const blocks = (Array.isArray(message?.content) ? message.content : []).map((b: { text?: unknown } | null) => (typeof b?.text === 'string' ? b.text : ''))
    const sections = message?.source?.sections
    if (!Array.isArray(sections)) {
      const text = blocks.join('')
      if (!text) continue
      now.clear()
      now.set('', { order: -Infinity, text })
      continue
    }
    if (message?.source?.reset) now.clear()
    for (const s of sections) {
      if (s.state === 'retired') now.delete(s.name)
      else now.set(s.name, { order: s.order ?? 0, text: blocks[s.contentIndex ?? -1] ?? '' })
    }
  }
  const text = [...now.values()].sort((x, y) => (x.order === y.order ? 0 : x.order - y.order)).map((s) => s.text).filter(Boolean).join('\n\n')
  return text || null
}

/** 面板上给家长看的那一份：发过请求的，系统提示词换成真正发出去的，后面接的运行时上下文不变。 */
export function shownPrompt(assembled: string | null, session: Session | undefined): string | null {
  const sent = sentPrompt(session)
  if (sent === null) return assembled
  const at = assembled?.lastIndexOf(`\n\n${CONTEXTS_HEADING}\n\n`) ?? -1
  return at < 0 ? sent : sent + assembled!.slice(at)
}

const personaPart = (a: Assembly): Part | undefined => (a.sections ?? []).find((x) => x?.name === PERSONA_SECTION && !x.retire)

/** 人设那一段没代入变量的原文；没有这一段是 null。 */
const personaRaw = (a: Assembly): string | null => {
  const p = personaPart(a)
  return p ? String(p.text ?? '') : null
}

/** 比较用：去掉首尾空白，空白合并成一个空格。不代入变量。 */
export const normalize = (t: string): string => t.replace(/\s+/g, ' ').trim()

/** 这个会话组装好的样子；读不到是 null。uncut：DSH 自带的身份说明还没去掉的。 */
export async function sessionAssembly(ctx: DshContext, agent: Agent, uncut = false): Promise<Assembly | null> {
  const assemble = assembler(ctx)
  if (!assemble) return null
  try {
    const a = await assemble({ agent, scope: agent, ...(uncut ? { [UNCUT]: true as const } : {}) })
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

/** 不带会话、不带预设组装一次：DSH 自带的系统级内容。不调用模型。报错就抛出来；这个 DSH 读不到组装好的样子是 null。 */
export async function systemAssembly(ctx: DshContext): Promise<Assembly | null> {
  return (await assembler(ctx)?.({})) ?? null
}

/** DSH 自带的人设（不按任何预设组装时的人设那一段，原文）；读不到是 null。 */
async function globalPersona(ctx: DshContext): Promise<string | null> {
  try {
    const a = await systemAssembly(ctx)
    return a && (personaRaw(a) ?? '')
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
  /** 会话正用着别的学生的预设：核对到的可能是别人的，人格只能写查不出。 */
  borrowed?: boolean
  /** 接着用旧版本开的会话，读不出它用的是哪个预设。 */
  unread?: boolean
  /** 没找到她自己的预设，这次用的是 DSH 默认的预设：会话用的预设不能当成她自己的。 */
  fallback?: boolean
  /** 学生自己的预设（设置里填的、她自己的会话用的）：找她的人设就从这个预设里取。 */
  studentPreset?: string | null
}

/** 找学生人设时用的特征：她人设开头写死的一小段（不含 {{变量}}），至少这么长才拿来找，最多取这么长。 */
export const FEATURE_MIN = 6
export const FEATURE_MAX = 20

/** 人设的特征：合并空白，跳过 {{变量}}，取第一段够长的文字的开头；没有够长的是 null。 */
export function featureOf(persona: string): string | null {
  for (const chunk of normalize(persona).split(/\{\{[^}]*\}\}/)) {
    const t = chunk.trim()
    if (t.length >= FEATURE_MIN) return t.slice(0, FEATURE_MAX)
  }
  return null
}

/** 找不到她的人设时，是哪种情况（给家长反馈、给我们排查）。 */
function notFoundWhy(preset: string | null, ref: string, own: string[], session: Assembly, base: string | null): string {
  if (!preset) return '会话没有记下用的预设，系统提示词里也没有她的人设'
  if (preset === DSH_STANDARD_PRESET) return `会话用的是 DSH 默认的预设「${preset}」，不是学生的预设「${ref}」（可能是旧版插件用她的预设建会话失败时退回了默认预设），也没有别的插件把她的人设放进来`
  if (own.includes(preset)) return `会话用的是插件自带的预设「${preset}」，不是学生的预设「${ref}」，也没有别的插件把她的人设放进来`
  if (preset !== ref) return `会话用的是预设「${preset}」，不是学生的预设「${ref}」，系统提示词里没有她的人设`
  const raw = personaRaw(session)
  if (raw === null) return `会话用的是学生的预设「${ref}」，但系统提示词里人设那一段不见了（可能被别的插件去掉了）`
  if (base !== null && normalize(raw) === normalize(base)) return `会话用的是学生的预设「${ref}」，但人设那一段被换成了 DSH 自带的人设`
  return `会话用的是学生的预设「${ref}」，但人设那一段被改成了别的内容（可能被别的插件改过）`
}

/**
 * 固定的检查：给定一个插件开的会话，读出它实际组装好的系统提示词，看学生本人的真实人格和上学人设在不在。
 * - 真实人格：看的是“注没注入”，不是“一不一样”。拿学生自己的预设里人设开头的一小段（featureOf），
 *   去会话的系统提示词和运行时上下文里找：找到了是在；找不到是不在，写明是哪种情况，给家长反馈、给我们排查；
 *   不知道她的人设长什么样（没有她的预设、预设没写人设、开头和 DSH 自带的一样、读不到）是查不出。
 *   会话用的是哪个预设只写进原因，不决定结果：她的人格也可能是别的插件注入的。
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
  if (i.unread) preset = null
  // 核对用没去掉 DSH 身份说明的那一份：她的人设可能刚好照抄了 DSH 那一句，拿去掉以后的找，会当成别的插件弄丢的
  const session = await sessionAssembly(i.ctx, i.agent, true)
  const prompt = session && wholeText(session)
  const inMessage = !!i.messageFrame
  const why: string[] = []

  const own = i.ownPresets ?? []
  const isStudents = (id: string | null | undefined): id is string => !!id && id !== DSH_STANDARD_PRESET && !own.includes(id)
  // 她自己的预设：设置里填的、她自己的会话用的（studentPreset）；没有就看这个会话要的、用的
  const ref = [i.studentPreset, i.requested, i.fallback ? null : preset].find(isStudents) ?? null
  // 她自己用的就是 DSH 自带的 standard：这个会话用的是别的，也不能当成她的
  const onStandard = (i.studentPreset ?? i.requested) === DSH_STANDARD_PRESET

  let real: RealPersona
  if (!session || prompt === null) {
    real = 'unknown'
    why.push('读不到这个会话组装好的系统提示词')
  } else if (i.borrowed) {
    real = 'unknown'
    why.push('这个会话用的是别的学生的预设，分不出人格是谁的')
  } else if (i.unread) {
    real = 'unknown'
    why.push('这个会话是插件更新以前开的，读不出它用的是哪个预设，分不出人格是谁的，查不出；请在面板里看系统提示词')
  } else if (!ref && i.fallback) {
    real = 'unknown'
    why.push(`没有找到学生自己的预设，这次用的是 DSH 默认的预设${preset ? `「${preset}」` : ''}，分不出里面的人设是不是她的，查不出；请在面板里看系统提示词`)
  } else if (onStandard) {
    real = 'unknown'
    why.push(`她自己用的是 DSH 自带的预设「${DSH_STANDARD_PRESET}」，不是专门给她写的，插件不知道她的人设长什么样${preset && preset !== DSH_STANDARD_PRESET ? `；这个会话用的是「${preset}」` : ''}，查不出；请在面板里看系统提示词`)
  } else if (!ref) {
    real = 'unknown'
    why.push('不知道学生自己的预设是哪个（设置「上课、社团和广场用的预设」没填，也没见过她自己的会话用的预设），不知道她的人设长什么样，查不出；请在面板里看系统提示词')
  } else {
    const mine = await presetPrompt(i.ctx, ref)
    const base = await globalPersona(i.ctx)
    const feature = mine ? featureOf(mine.persona) : null
    if (!mine) {
      real = 'unknown'
      why.push(`读不到学生的预设「${ref}」，不知道她的人设长什么样，查不出；请在面板里看系统提示词`)
    } else if (!feature) {
      real = 'unknown'
      why.push(`学生的预设「${ref}」没有写自己的人设（或者人设开头只有变量），查不出；请在面板里看系统提示词`)
    } else if (base !== null && normalize(base).includes(feature)) {
      real = 'unknown'
      why.push(`学生的预设「${ref}」的人设开头和 DSH 自带的人设一样，分不出来，查不出；请在面板里看系统提示词`)
    } else if (normalize(prompt).includes(feature)) {
      real = 'yes'
    } else {
      real = 'no'
      why.push(`${notFoundWhy(preset, ref, own, session, base)}（找的是她的预设「${ref}」里人设开头的「${feature}」）`)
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
  // 给家长看的是学生真正用的那一份
  const used = await sessionAssembly(i.ctx, i.agent)
  return { preset, real, school, why: why.join('；'), prompt: used && wholeText(used), inMessage }
}

export const REAL_TEXT: Record<RealPersona, string> = { yes: '核对到了', no: '没有核对到', unknown: '查不出' }
export const SCHOOL_TEXT: Record<SchoolPersona, string> = { yes: '在', no: '不在', unwritten: '没写' }
