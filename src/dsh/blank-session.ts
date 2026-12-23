// 开好了、她还没在里面说过话的学校会话（空白会话）：先归档着，真正要送消息的那一刻才取消归档。
//
// 为什么：进教室、进广场、入座之前要先确认她的会话打得开，于是到她第一次说话之前会有一个空白会话。
// DSH 的页面打开时、点「新会话」时，会接手同一个工作区里没归档的空白会话，并把页面上选的预设套上去
// （宿主 dsh-client-ui-workspace 的 navigation.ts）：她就不再是她自己，家长的话也会进她的会话。
// - 归档了的会话页面不接手，侧边栏里也不显示；归档不影响会话本身，取消归档就能接着用。
// - 她说过一次话（宿主写了 turn/start）以后，这个会话就不是空白的了：页面不再接手，预设也换不了。
// - 每次送消息之前核对会话现在的预设还是不是开的时候那个；不是、或者取消不了归档，就不用它，由各个房间按定下的预设和位置另开一个。
// - 没说过话就结束的活动、插件或宿主重启以后：不再用，一直归档着。
// - 这个 DSH 不能取消归档：打开的会话只用来确认打得开，用完归档；她第一次说话时再开正式的。
import type { OpenedWith } from './opening.js'
import { isArchived, service, type Agent, type DshContext, type Logger, type WorkspaceRegistry } from './host.js'

export interface BlankRecord {
  sid: string
  /** 她还没在这个会话里说过话。 */
  blank?: true
  with?: OpenedWith
}

export interface BlankSessionOptions {
  ctx: DshContext
  log: Logger
  find: (sid: string) => BlankRecord | undefined
  save: () => void
}

const whyOf = (error: unknown) => (error as Error)?.message ?? error

/** 会话现在用的预设；读不到是 null。 */
function presetNow(ctx: DshContext, agent: Agent): string | null {
  try {
    const reg = service<{ presetForSession?(session: unknown): string | null | undefined }>(ctx, 'agentPresets')
    return (agent.session && reg?.presetForSession?.(agent.session)) || null
  } catch {
    return null
  }
}

export function createBlankSessions(o: BlankSessionOptions) {
  /** 取消归档失败过：以后不再先归档着。 */
  let stuck = false
  const registry = () => service<WorkspaceRegistry>(o.ctx, 'workspaceRegistry')

  async function hide(sid: string): Promise<void> {
    try {
      await registry()?.archiveSession?.(sid, { stopActivity: true })
    } catch (error) {
      o.log.info('还没用的学校会话先归档不了，用之前会再核对预设：', whyOf(error))
    }
  }

  /** 能不能先归档着、用的时候再取消。 */
  const canKeep = () => !stuck && typeof registry()?.archiveSession === 'function' && typeof registry()?.unarchiveSession === 'function'

  return {
    canKeep,
    /** 刚开好、或者这一步没送成还是空白的：归档着。 */
    async rest(sid: string): Promise<void> {
      if (o.find(sid)?.blank && canKeep()) await hide(sid)
    },
    /** 她在里面说话了（turn/start）。 */
    spoke(sid: string): void {
      const rec = o.find(sid)
      if (!rec?.blank) return
      delete rec.blank
      o.save()
    },
    /** 被家长归档了（插件自己先归档着的不算）。 */
    gone: (sid: string): boolean => isArchived(o.ctx, sid) && !o.find(sid)?.blank,
    /** 马上要送消息了：取消归档，核对预设。返回 false：不能用这个会话，另开一个。 */
    async wake(agent: Agent, sid: string): Promise<boolean> {
      const rec = o.find(sid)
      if (rec?.blank && isArchived(o.ctx, sid)) {
        try {
          await registry()!.unarchiveSession!(sid)
        } catch (error) {
          stuck = true
          o.log.warn('学校会话取消不了归档，另开一个：', whyOf(error))
          return false
        }
      }
      const now = presetNow(o.ctx, agent)
      if (rec?.with?.used && now && now !== rec.with.used) {
        o.log.warn(`学校会话的预设被换成了「${now}」，不用它了，按原来的「${rec.with.used}」另开一个`)
        return false
      }
      return true
    },
  }
}

export type BlankSessions = ReturnType<typeof createBlankSessions>
