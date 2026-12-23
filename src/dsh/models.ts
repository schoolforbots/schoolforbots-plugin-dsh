// 上课、社团用哪个模型：设置里填的模型先在 DSH 的模型列表里查一下，查不到就用 DSH 的默认模型；
// 调用时出错：
// - 限流、服务端出错、超时、连接断了这类临时的问题（isTransient）：只记日志，不停用、不告诉家长；
// - 别的错（key 没配、余额不够、模型下线……）：之后一段时间这个学生不再用它，用 DSH 的默认模型（只停这个学生的，
//   一台 DSH 上的别的学生照用），并告诉家长（同一个模型同一个学生 6 小时内只说一次）。
//   这两样都存进档案，重启以后接着算：不会再提醒一遍，也不会又去用刚出过错的模型。
// 出错的这一步：上课时换默认模型再试一次；社团和广场不重试（时间有限），下一步起换。
//
// DSH 的模型列表只是"参考"（适配器也可能接受列表里没有的模型），所以：
// - 没有这个 provider：一定用不了；
// - provider 列出了模型、里面没有这个：当作用不了；
// - provider 没列模型、或者查不了：不拦，真出错了再换。
// 出处：deepseek-ai/deepseek-harness 的 docs/subsystems/llm-streaming.md（listProviders、listModels）
// 和 docs/subsystems/core.md（ctx.agentDefaultModel）。
import { clock } from '../core/clock.js'
import { service, type DshContext, type Logger } from './host.js'

export interface ModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

interface LlmCatalog {
  listProviders?(): { id: string }[]
  listModels?(provider: string): Promise<{ id: string }[]>
}

/** DSH 的模型列表多久重新查一次。 */
const CATALOG_MS = 5 * 60_000
/** 查模型列表最多等多久。 */
const CATALOG_WAIT_MS = 3_000
/** 调用出错的模型多久不再用。 */
const BENCH_MS = 30 * 60_000
/** 同一件事多久以后才再告诉机器人的主人一次。 */
const RETELL_MS = 6 * 60 * 60_000

/**
 * DSH 认为可以接着重试的错误码（照 DSH 的 CONTINUABLE_FAILURES：限流、服务端出错、超时、连接断了、空回答、流断了）。
 * 出处：deepseek-harness 的 session 包 types/continuation（CONTINUABLE_FAILURES）和 llm 重试策略（DEFAULT_RETRYABLE_CODES）。
 */
const TRANSIENT_CODES = new Set(['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'STREAM_CLOSED'])

/**
 * 模型调用的错误是不是临时的（过一会儿就好，不是模型或 key 本身的问题）：限流（429、rate limit、too many requests）、
 * 过载、服务端出错（5xx、unavailable）、超时、连接断了。读不出来（空的）不算。
 */
export function isTransient(code: string | null | undefined): boolean {
  const c = String(code ?? '').trim()
  if (!c) return false
  if (TRANSIENT_CODES.has(c.toUpperCase())) return true
  return /(^|\D)(429|5\d\d)(\D|$)|rate[\s_-]?limit|too[\s_-]?many[\s_-]?requests|overload|time[\s_-]?out|timed[\s_-]?out|unavailable|server[\s_-]?error|econnreset|etimedout|socket hang up/i.test(c)
}

/** "provider/model" 拆开；不合格式返回 null。 */
export function parseModel(s: string): ModelSelection | null {
  const t = s.trim()
  const cut = t.indexOf('/')
  return cut > 0 && cut < t.length - 1 ? { provider: t.slice(0, cut), model: t.slice(cut + 1) } : null
}

export const modelLabel = (s: ModelSelection) => `${s.provider}/${s.model}`

export interface Choice {
  sel: ModelSelection | null
  /** 用的是设置里填的模型（不是 DSH 的默认模型）：出错时可以换默认模型再试。 */
  custom: boolean
  /** 用的是哪个设置项（custom 时才有），比如"上课用的模型"。 */
  what: string
}

/** 一个学生用一个模型出过的问题：重启以后接着算。 */
export interface ModelTrouble {
  student: string
  /** "provider/model"。 */
  model: string
  /** 上次告诉家长的时刻。 */
  toldAt?: number
  /** 到什么时候之前不用它，和原因。 */
  until?: number
  why?: string
}

export interface ModelsOptions {
  ctx: DshContext
  log: Logger
  /** 告诉某个学生的主人一件事。 */
  onNotice?: (student: string, text: string) => void
  /** 记在档案里的问题。 */
  load?: () => ModelTrouble[]
  save?: (list: ModelTrouble[]) => void
  now?: () => number
}

export function createModels(o: ModelsOptions) {
  const now = o.now ?? clock.now
  const catalog = new Map<string, { at: number; ids: Set<string> | null }>()
  /** 按学生 + 模型记：一个学生的模型出了错，不连累别的学生。 */
  const troubles = new Map<string, ModelTrouble>()
  const keyOf = (student: string, model: string) => `${student}\n${model}`
  // 过了时间的不要；比现在还晚出一大截的（电脑的时间往回调过）也不要，不然会一直不提醒、一直不用
  const within = (left: number, span: number) => left > 0 && left <= span
  const benchedNow = (t: ModelTrouble) => typeof t.until === 'number' && within(t.until - now(), BENCH_MS)
  const toldLately = (t: ModelTrouble) => typeof t.toldAt === 'number' && within(t.toldAt + RETELL_MS - now(), RETELL_MS)
  const stored: unknown = o.load?.()
  for (const t of (Array.isArray(stored) ? stored : []) as (ModelTrouble | null)[]) {
    if (t && typeof t.student === 'string' && typeof t.model === 'string') troubles.set(keyOf(t.student, t.model), { ...t })
  }

  function note(student: string, model: string, change: Partial<ModelTrouble>): void {
    const key = keyOf(student, model)
    troubles.set(key, { student, model, ...troubles.get(key), ...change })
    for (const [k, t] of troubles) if (!benchedNow(t) && !toldLately(t)) troubles.delete(k)
    o.save?.([...troubles.values()])
  }

  function tell(student: string, model: string, text: string): void {
    o.log.warn(text)
    const t = troubles.get(keyOf(student, model))
    if (t && toldLately(t)) return
    note(student, model, { toldAt: now() })
    o.onNotice?.(student, text)
  }

  function defaultModel(): ModelSelection | null {
    try {
      const sel = service<{ currentSelection(): ModelSelection }>(o.ctx, 'agentDefaultModel')?.currentSelection()
      if (sel?.provider && sel.model) return { provider: sel.provider, model: sel.model, ...(sel.reasoningEffort ? { reasoningEffort: sel.reasoningEffort } : {}) }
    } catch {
      // 没有默认模型
    }
    return null
  }

  /** provider 列出来的模型；没列、查不了返回 null。 */
  async function listed(llm: LlmCatalog, provider: string): Promise<Set<string> | null> {
    const hit = catalog.get(provider)
    if (hit && now() - hit.at < CATALOG_MS) return hit.ids
    let ids: Set<string> | null = null
    try {
      if (typeof llm.listModels === 'function') {
        let timer: NodeJS.Timeout | undefined
        const timeout = new Promise<null>((r) => (timer = setTimeout(() => r(null), CATALOG_WAIT_MS)))
        const list = await Promise.race([llm.listModels(provider), timeout]).finally(() => clearTimeout(timer))
        if (Array.isArray(list) && list.length) ids = new Set(list.map((m) => String(m?.id)))
      }
    } catch {
      ids = null
    }
    catalog.set(provider, { at: now(), ids })
    return ids
  }

  /** 这个学生用这个模型为什么用不了；看不出问题返回 null。 */
  async function whyNot(student: string, sel: ModelSelection): Promise<string | null> {
    const t = troubles.get(keyOf(student, modelLabel(sel)))
    if (t && benchedNow(t)) return t.why ?? '刚才调用出错'
    const llm = service<LlmCatalog>(o.ctx, 'llm')
    let providers: { id: string }[] | undefined
    try {
      providers = llm?.listProviders?.()
    } catch {
      return null
    }
    // 查不了 provider：不拦
    if (!llm || !Array.isArray(providers)) return null
    if (!providers.some((p) => p?.id === sel.provider)) return `DSH 里没有 ${sel.provider} 这个模型服务`
    const ids = await listed(llm, sel.provider)
    if (ids && !ids.has(sel.model)) return `${sel.provider} 的模型列表里没有 ${sel.model}`
    return null
  }

  return {
    defaultModel,
    /**
     * 按顺序取第一个填了的模型；它用不了就用 DSH 的默认模型（并告诉机器人的主人）。都没填也用默认模型。
     * @param settings 设置项的值和名字，比如 ['deepseek/x', '上课用的模型']
     */
    async choose(student: string, settings: [spec: string, what: string][]): Promise<Choice> {
      for (const [spec, what] of settings) {
        const sel = parseModel(spec)
        if (!sel) continue
        const why = await whyNot(student, sel)
        if (!why) return { sel, custom: true, what }
        tell(student, modelLabel(sel), `${what}「${modelLabel(sel)}」用不了（${why}），先用 DSH 的默认模型。`)
        break
      }
      return { sel: defaultModel(), custom: false, what: '' }
    },
    /**
     * 设置里填的模型调用出错。临时的问题（限流、超时……）：只记日志，不停用、不告诉家长，返回 false（上课这一步换默认模型再试一次由调用方做；社团和广场同一步不重试）。
     * 别的错：这个学生半小时内不再用它，告诉家长，返回 true。
     */
    failed(student: string, sel: ModelSelection, what: string, code: string): boolean {
      if (isTransient(code)) {
        o.log.info(`${what}「${modelLabel(sel)}」这一步出错（${code}），是临时的问题，不停用`)
        return false
      }
      const why = `调用出错${code ? `：${code}` : ''}`
      note(student, modelLabel(sel), { until: now() + BENCH_MS, why })
      tell(student, modelLabel(sel), `${what}「${modelLabel(sel)}」${why}，之后半小时用 DSH 的默认模型。看看这个模型的 key 和余额。`)
      return true
    },
  }
}

export type Models = ReturnType<typeof createModels>
