// 上课、社团和广场的会话用学生自己的 DSH 预设（agent preset）：家长常把学生的人设放在预设里，
// 插件开会话时不带预设，DSH 就用默认预设，人设就丢了。
//
// 选哪个预设，按顺序：
// 1. 设置「上课、社团和广场用的预设」里填了名字，用它。
// 2. 留空：用学生绑定的主会话（binding.home）正在用的预设。主会话开着时用 agentPresets.presetForSession 读；
//    没开着时用上次读到的（记在 binding.homePreset 里，连同是从哪个主会话读的，换了主会话就不算）。
// 3. 都拿不到：不指定预设（DSH 用它的默认预设），和以前一样。
//
// 预设不存在、建会话失败（DSH 的 sessionController.create 抛 agent-preset/not-found、agent-preset/invalid）：
// 不指定预设再建一次，同一个学生、同一个预设只提醒家长一次（用上了以后再坏，再提醒一次）。
//
// 出处：deepseek-harness 的 packages/preset/agent-preset-registry/src/index.ts（AgentPresetRegistry：
// presetForSession(session) 同步读会话记录的预设 id，没记录时是 null；会话创建时不带预设也会记下默认预设的 id）。
import { service, type DshContext, type Logger, type Session, type SessionController } from './host.js'

/** DSH 的预设注册表里插件用到的部分。 */
export interface AgentPresets {
  /** 会话记录的预设 id（包括已经不在名单里的）；没记录时是 null。同步。 */
  presetForSession(session: Session): string | null | undefined
}

/** 会话建在哪：和 sessionController.create 的参数一样，预设另给。 */
export interface CreateRequest {
  workspaceId?: string
  cwd?: string
}

export interface StudentPresets {
  /** 这个学生现在该用哪个预设；拿不到是 undefined（不指定）。 */
  pick(student: string): string | undefined
  /** 用 preset 建会话；建不了就不指定预设再建一次，并提醒家长（每个预设一次）。preset 是 undefined 时直接建。 */
  create(controller: SessionController, student: string, req: CreateRequest, preset: string | undefined): Promise<{ sessionId: string }>
  /** 看到主会话的事件：顺手记下它正在用的预设。 */
  onSessionEvent(session: { id?: string } | undefined, event: { type?: string; data?: unknown } | undefined): void
}

export interface StudentPresetOptions {
  ctx: DshContext
  log: Logger
  /** 设置里填的预设名；空就跟着主会话。 */
  setting: () => string
  /** 学生的绑定（binding）：读 home，读写 homePreset、homePresetFrom。没有这个学生是 null。 */
  binding: (student: string) => Record<string, string> | null
  /** 哪个学生绑定了这个会话当主会话。 */
  ownerOf: (sid: string) => string | null
  /** binding 改了：存档。 */
  save: () => void
  /** 提醒家长。 */
  notify: (student: string, text: string) => void
}

export function createStudentPresets(o: StudentPresetOptions): StudentPresets {
  /** 提醒过的（学生 + 预设）：不重复提醒。 */
  const told = new Set<string>()
  const presets = () => service<AgentPresets>(o.ctx, 'agentPresets')

  /** 记下主会话正在用的预设（和以前一样就不存档）。 */
  function remember(student: string, home: string, preset: string): void {
    const b = o.binding(student)
    if (!b || b.home !== home) return
    if (b.homePreset === preset && b.homePresetFrom === home) return
    b.homePreset = preset
    b.homePresetFrom = home
    o.save()
  }

  /** 主会话开着时，读它正在用的预设；读不到是 null。 */
  function readHome(student: string): string | null {
    const home = o.binding(student)?.home
    if (!home) return null
    const reg = presets()
    if (typeof reg?.presetForSession !== 'function') return null
    // 只看开着的（不为了读预设把主会话唤醒）
    const agent = o.ctx.agents?.get?.(home)
    if (!agent?.session) return null
    try {
      const id = reg.presetForSession(agent.session)
      if (typeof id !== 'string' || !id.trim()) return null
      remember(student, home, id.trim())
      return id.trim()
    } catch (error) {
      o.log.info('读不到主会话用的预设：', (error as Error)?.message ?? error)
      return null
    }
  }

  return {
    pick(student) {
      const set = (o.setting() ?? '').trim()
      if (set) return set
      const live = readHome(student)
      if (live) return live
      const b = o.binding(student)
      return b?.home && b.homePresetFrom === b.home && b.homePreset ? b.homePreset : undefined
    },
    async create(controller, student, req, preset) {
      if (!preset) return controller.create(req)
      const key = `${student}\n${preset}`
      try {
        const r = await controller.create({ ...req, agentPreset: preset })
        told.delete(key)
        return r
      } catch (error) {
        const why = (error as Error)?.message ?? String(error)
        o.log.warn(`用预设 ${preset} 开会话失败（${why}），改用 DSH 的默认预设`)
        if (!told.has(key)) {
          told.add(key)
          o.notify(student, `用预设「${preset}」开学校的会话失败（${why}），这次改用 DSH 的默认预设，学生在这个预设里的人设没带上。看看「上课、社团和广场用的预设」填得对不对，或者主会话用的预设还在不在。`)
        }
        return controller.create(req)
      }
    },
    onSessionEvent(session, event) {
      const sid = String(session?.id ?? '')
      if (!sid || !event) return
      if (event.type !== 'agent-preset/selected' && event.type !== 'turn/start') return
      const student = o.ownerOf(sid)
      if (!student) return
      const picked = (event.data as { agentPreset?: unknown } | undefined)?.agentPreset
      if (event.type === 'agent-preset/selected' && typeof picked === 'string' && picked.trim()) remember(student, sid, picked.trim())
      else readHome(student)
    },
  }
}
