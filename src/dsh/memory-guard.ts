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

const stop = (why: string) => ({ blocked: true, text: '暂停多学生上课、社团、广场、校园资料查询和自动备注。' + why })
const unknown = { blocked: false, text: '没有识别到可核对的记忆插件。请核对每个学生实际收到的记忆，工作区不同不保证个人记忆分开。' }

export function memoryCheck(ctx: DshContext, students: string[], preset: (id: string) => string | undefined, home: (id: string) => string | undefined) {
  if (students.length < 2) return { blocked: false, text: '' }
  try {
    const loaded = entries(ctx)
    if (loaded.some((e) => e.options?.name === 'dsh-prime-memory')) {
      return stop('Prime Memory 的个人记忆可能跨预设共享。请每位学生使用独立的 DSH 数据目录和记忆库，仅分工作区不够。')
    }
    const mementos = loaded.filter((e) => e.options?.name === 'dsh-memento')
    if (!mementos.length) return unknown
    for (const entry of mementos) {
      const cfg = entry.fiber?.config ?? entry.options?.config
      const recall = live(cfg?.recall) as { historyAgents?: unknown } | undefined
      if (live(recall?.historyAgents) !== 'current') return stop('请把 dsh-memento 的 recall.historyAgents 设成 current，避免查到其他人格的会话历史。')
      if (live(cfg?.sharedUserGlobals)) return stop('请关闭 dsh-memento 的 sharedUserGlobals，并核对已有的共享记忆。')
    }
    const keys = students.map((id) => preset(id)?.trim().toLowerCase())
    if (keys.some((key) => !key)) return stop('请为每位学生分别指定自己的预设，让 dsh-memento 能按预设区分记忆。')
    const homes = students.map((id) => home(id)?.trim().toLowerCase())
    const owners = new Map<string, string>()
    for (const [i, id] of students.entries()) {
      for (const key of [keys[i], homes[i]]) {
        if (!key) continue
        if (owners.has(key) && owners.get(key) !== id) return stop('几个学生使用同一个预设，dsh-memento 无法分开。请为每位学生指定不同的本人预设。')
        owners.set(key, id)
      }
    }
    if (homes.some((key, i) => key && key !== keys[i])) {
      return stop('主会话和上学预设不一致，dsh-memento 会使用两份记忆。请在本人主会话重新绑定，并核对单独设置的预设。')
    }
    const service = ctx.get?.('memory') as MemoryService | undefined
    if (service?.sharedUserGlobals) return stop('请关闭 dsh-memento 的 sharedUserGlobals。')
    // 空键只匹配共享层。只用条数，不更新访问次数，不记审计会话，也不保留、记录或发送内容。
    const count = service?.query?.({ limit: 1 }, { agentKey: '', bump: false }).total
    if (count === undefined) return stop('还不能核对 dsh-memento 的共享记忆，请检查插件是否加载完成。')
    if (count !== 0) return stop('dsh-memento 仍有共享记忆。请先核对归属，或为每位学生使用独立记忆库。')
    return { blocked: false, text: 'dsh-memento 按预设检查通过。请另行核对历史记录和其他插件，配置无法证明每条记忆的归属。' }
  } catch {
    return stop('读取记忆配置失败。请检查记忆插件和 DSH 版本，再重启 DSH。')
  }
}
