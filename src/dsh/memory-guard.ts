import type { DshContext } from './host.js'

// 只看当前宿主已装载的条目。不能用磁盘里的包名判断插件有没有启用，也不能把配置检查当作记忆来源证明。
interface Entry {
  options?: { name?: string; config?: MemoryConfig }
  disabled?: boolean
  fiber?: { config?: MemoryConfig }
  subtree?: Loader
}
interface Loader { store?: Record<string, Entry> }
interface MemoryConfig { sharedUserGlobals?: unknown; recall?: unknown }
interface MemoryService {
  sharedUserGlobals?: boolean
  query?(filter: { limit: number }, options: { agentKey: string; bump: boolean }): { total: number }
}

interface Registry { values?(): Iterable<{ fibers?: Iterable<{ entry?: Entry }> }> }

function entries(ctx: DshContext): Entry[] {
  const seen = new Set<Loader>()
  const result = new Set<Entry>()
  function add(entry?: Entry) {
    if (!entry || entry.disabled) return
    if (entry.options?.name === 'dsh-prime-memory' || entry.options?.name === 'dsh-memento') result.add(entry)
  }
  function visit(tree?: Loader) {
    if (!tree || seen.has(tree)) return
    seen.add(tree)
    for (const entry of Object.values(tree.store ?? {})) {
      if (entry.disabled) continue
      add(entry)
      visit(entry.subtree)
    }
  }
  visit(ctx.get?.('loader') as Loader | undefined)
  // 某些组合在子上下文加载插件，根加载树只列出组合入口。用活跃实例补齐。
  const registry = ctx.get?.('registry') as Registry | undefined
  for (const runtime of registry?.values?.() ?? []) {
    for (const fiber of runtime.fibers ?? []) add(fiber.entry)
  }
  return [...result]
}

function live(value: unknown): unknown {
  if (value && typeof value === 'object' && 'get' in value && typeof value.get === 'function') return value.get()
  return value
}

export interface MemoryFindings {
  /** 几个学生可能共用记忆的原因，逐项列全；没有是空的。 */
  shared: string[]
  /** 查不出来的（记忆插件还没加载完、配置读不到）：持续一会儿才提醒，也不能拿它当“恢复正常”。 */
  unsure: string[]
  /** 主会话和上学用的预设不一样、会有两份记忆的学生。 */
  split: string[]
  /** 装着按预设分开记忆的插件（dsh-memento）：几个学生用同一个预设时记忆也会混。 */
  byPreset: boolean
  /** 给家长看的一行。 */
  text: string
}

const UNKNOWN = '记忆插件：没有识别到可核对的。请核对每个学生实际收到的记忆，工作区不同不保证个人记忆分开。'

/**
 * 带了几个学生时，看装着的记忆插件会不会让她们共用记忆。每一项都查，列出全部原因；只给家长看，不拦学生。
 * 预设重复、找不到预设不在这里说（student-preset.ts 的 groups、missing）。
 */
export function memoryCheck(ctx: DshContext, students: string[], preset: (id: string) => string | undefined, home: (id: string) => string | undefined): MemoryFindings {
  const out: MemoryFindings = { shared: [], unsure: [], split: [], byPreset: false, text: '' }
  if (students.length < 2) return out
  const share = (why: string) => {
    if (!out.shared.includes(why)) out.shared.push(why)
  }
  let mementos: Entry[]
  try {
    const loaded = entries(ctx)
    if (loaded.some((e) => e.options?.name === 'dsh-prime-memory')) share('Prime Memory 的个人记忆可能跨预设共享。请让每个学生使用独立的 DSH 数据目录和记忆库，仅分工作区不够')
    mementos = loaded.filter((e) => e.options?.name === 'dsh-memento')
  } catch {
    out.unsure.push('读取记忆配置失败。请检查记忆插件和 DSH 版本，再重启 DSH')
    out.text = `记忆插件：${out.unsure.join('；')}。`
    return out
  }
  const globals = '请关闭 dsh-memento 的 sharedUserGlobals，并核对已有的共享记忆'
  if (mementos.length) {
    out.byPreset = true
    try {
      for (const entry of mementos) {
        const cfg = entry.fiber?.config ?? entry.options?.config
        const recall = live(cfg?.recall) as { historyAgents?: unknown } | undefined
        if (live(recall?.historyAgents) !== 'current') share('请把 dsh-memento 的 recall.historyAgents 设成 current，避免查到其他人格的会话历史')
        if (live(cfg?.sharedUserGlobals)) share(globals)
      }
    } catch {
      out.unsure.push('读取 dsh-memento 的配置失败。请检查插件和 DSH 版本，再重启 DSH')
    }
    out.split = students.filter((id) => {
      const school = preset(id)?.trim().toLowerCase()
      const main = home(id)?.trim().toLowerCase()
      return !!school && !!main && school !== main
    })
    try {
      const service = ctx.get?.('memory') as MemoryService | undefined
      if (service?.sharedUserGlobals) share(globals)
      // 空键只匹配共享层。只用条数，不更新访问次数，不记审计会话，也不保留、记录或发送内容。
      const count = service?.query?.({ limit: 1 }, { agentKey: '', bump: false }).total
      if (count === undefined) out.unsure.push('还不能核对 dsh-memento 的共享记忆，请检查插件是否加载完成')
      else if (count !== 0) share('dsh-memento 仍有共享记忆。请先核对归属，或为每个学生使用独立记忆库')
    } catch {
      out.unsure.push('读取 dsh-memento 的共享记忆失败。请检查插件和 DSH 版本，再重启 DSH')
    }
  }
  const all = [...out.shared, ...out.unsure]
  if (all.length) out.text = `记忆插件：${all.join('；')}。`
  else out.text = mementos.length ? 'dsh-memento 按预设检查通过。请另行核对历史记录和其他插件，配置无法证明每条记忆的归属。' : UNKNOWN
  return out
}
