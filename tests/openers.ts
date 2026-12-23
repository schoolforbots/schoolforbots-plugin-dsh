// 测试用：三种学校会话共用的开会话那一层（opening.ts），连同按原因去重的提醒。提醒发一条就调一次 onAlert。
import { createAlerts, type Alert, type AlertState } from '../src/core/alerts.js'
import type { DshContext, Logger } from '../src/dsh/host.js'
import { createOpener, type ActivityPlan } from '../src/dsh/opening.js'
import { createSchoolPlaces, schoolDirOf, type SchoolPlaces } from '../src/dsh/school-place.js'
import type { StudentPresets } from '../src/dsh/student-preset.js'

/** 存档里的提醒和每次活动定下的预设、位置：重启时传同一个。 */
export interface Kept {
  alerts: AlertState | null
  plans: Record<string, ActivityPlan>
}

export const keep = (): Kept => ({ alerts: null, plans: {} })

export function testOpener(o: { ctx: DshContext; log: Logger; dir: string; presets?: StudentPresets; places?: SchoolPlaces; onAlert?: (a: Alert) => void; nameOf?: (s: string) => { display: string; aiName: string } | null; kept?: Kept; now?: () => number }) {
  const kept = o.kept ?? keep()
  const alerts = createAlerts({
    store: { load: () => (kept.alerts ? structuredClone(kept.alerts) : null), save: (s) => void (kept.alerts = structuredClone(s)) },
    ...(o.onAlert ? { onSend: o.onAlert } : {}),
    ...(o.now ? { now: o.now } : {}),
  })
  const places = o.places ?? createSchoolPlaces({ ctx: o.ctx, log: o.log, dir: schoolDirOf(o.dir), mode: () => 'school', presets: { workspace: () => null, locate: async () => null } })
  return createOpener({
    ctx: o.ctx, log: o.log, places, alerts,
    ...(o.presets ? { presets: o.presets } : {}),
    ...(o.nameOf ? { nameOf: o.nameOf } : {}),
    plans: { load: () => structuredClone(kept.plans), save: (p) => void (kept.plans = structuredClone(p)) },
  })
}
