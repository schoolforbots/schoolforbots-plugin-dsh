// 测试用：带几名学生，每名的预设从不同的地方来，DSH 默认的预设是其中某一个。standard-*.test.ts 共用。
// 带几名学生、有人的主会话用 DSH 自带的 standard 时，她去学校也真的用 standard，不管 DSH 默认的是哪个预设。
// 小鱼（ai1）的预设从哪来 × DSH 默认的是哪个 × 三种活动 × 谁先去、隔多久、重启、换默认预设、升级，每一格都看：
// 去学校实际用的预设、请求里是谁的人格、核对结果、给家长看的状态、每种提醒各几条、她照常参加而且看不到提醒。
import { join } from 'node:path'
import { afterEach, beforeEach, expect } from 'vitest'
import type { AlertReason } from '../src/core/alerts.js'
import { clock } from '../src/core/clock.js'
import { normPath } from '../src/dsh/brain.js'
import type { PreStepDecision } from '../src/dsh/host.js'
import { keep, type Kept } from './openers.js'
import { chatIn, rooms, soon } from './rooms.js'
import { said } from './said.js'

export const ACTS = ['class', 'club', 'square'] as const
export type Act = (typeof ACTS)[number]

/** 每名学生自己的预设。p-third 谁都没在用。 */
export const OWN: Record<string, string> = { ai1: 'p-xiaoyu', ai2: 'p-ahua', ai3: 'p-tuanzi' }
export const PERSONAS: Record<string, string> = {
  standard: '你是 DSH 自带的编程助手。',
  'p-xiaoyu': '你是小鱼，说话爱用叠词，最喜欢下雨天。',
  'p-ahua': '你是阿花，说话慢吞吞的，喜欢晒太阳。',
  'p-tuanzi': '你是团子，一开口就停不下来，爱吃糯米。',
  'p-set': '你是小鱼本鱼，家长单独给你设了这一份。',
  'p-third': '你是写周报的助手，措辞正式，不开玩笑。',
}
/** DSH 默认的预设是哪个。 */
export const DEFAULTS = { standard: 'standard', hers: 'p-ahua', nobody: 'p-third', old: 'p-xiaoyu' } as const
export type Default = keyof typeof DEFAULTS

/** 预设从哪来。 */
export type Source =
  | 'set' | 'set to standard' | 'own chat' | 'chat on standard' | 'chat moved to standard' | 'chat reset to standard'
  | 'chat on hers, own known' | 'chat on hers' | 'chat on hers, standard known' | 'no chat, own known' | 'no chat, standard known'
  | 'never named' | Unread | `${Unread}, own known` | `${Unread}, standard known`
  | 'moved to another chat on standard' | 'set to hers' | 'chat on hers, agreed'
type Unread = 'same chat as hers' | 'chat not read yet' | 'chat on a plugin preset'

export interface Setup {
  who: Partial<Record<string, Source>>
  def: Default | 'p-tuanzi'
  place?: 'school' | 'student'
  /** 主会话不知道在哪个目录：选了“学生所在的工作区”时找不到。 */
  lost?: readonly string[]
  closed?: true
  memento?: true
  /** 全局设置里填的预设：只带一名时才算。 */
  global?: string
  /** 先不看有没有共用。 */
  unseen?: true
}

let round = 0
let ahead = 0
let restore = () => {}
beforeEach(() => {
  ahead = 0
  restore = clock.use(() => Date.now() + ahead)
})
afterEach(() => restore())

/** 一节还没上过的课的开始时刻。 */
export const later = () => clock.now() + ++round

/** 预设怎么用不了的。 */
export const HOW = ['deleted', 'spoiled'] as const
export type How = (typeof HOW)[number]

/** 学生不该看到的提醒。 */
export const NOTICES = /共用|用不了|没找到|没有核对到|查不出|插件的判断|家长已同意/

export async function world(o: Setup) {
  const kept: Kept = keep()
  const setting: Record<string, string> = {}
  const students = Object.keys(o.who)
  const place = o.place ?? 'school'
  const start = (from?: ReturnType<typeof rooms>) => rooms({
    kept, place, checked: true, setting: (s) => setting[s] || (h.bindings.size === 1 ? o.global ?? '' : ''), ...(o.closed ? { closed: true as const } : {}),
    ...(from ? { dsh: from.dsh, dir: from.dir, ledgers: from.ledgers, bindings: from.bindings } : { students }),
  })
  let h: ReturnType<typeof rooms> = { bindings: new Map(students.map((s) => [s, {}])) } as never
  h = start()
  const { dsh } = h
  Object.assign(dsh.personas, PERSONAS)
  for (const p of Object.keys(PERSONAS)) if (!dsh.presets.includes(p)) dsh.presets.push(p)
  dsh.defaultPreset = DEFAULTS[o.def as Default] ?? o.def
  // 记忆插件每一步都附上她的记忆：这里只看人格和预设
  dsh.ctx.on('agent/pre-step', async (_p: unknown, next: () => Promise<PreStepDecision>) => {
    const d = await next()
    return d.kind === 'enter' ? { ...d, messages: [...d.messages, { id: `mem${++round}`, role: 'user' as const, content: [{ type: 'text' as const, text: '记得昨天的事' }], source: { kind: 'plugin:memory' } }] } : d
  })
  if (o.memento) {
    const entry = { options: { name: 'dsh-memento', config: { recall: { historyAgents: 'current' } } } }
    dsh.ctx.get = (name: string) => (name === 'loader' ? { store: { memento: entry } } : name === 'memory' ? { query: () => ({ total: 0 }) } : undefined)
  }

  const base = normPath(h.dir).split('/').pop()
  const chats: Record<string, string> = {}
  /** 她的主会话换成 preset；talk：家长接着用它聊了一句。 */
  async function turnTo(s: string, preset: string, talk = true) {
    const sid = chats[s]!
    dsh.sessions.get(sid)!.recordedPreset = preset
    dsh.emit('session/event', { id: sid }, { type: 'agent-preset/selected', data: { agentPreset: preset } })
    if (talk) await dsh.ownerSays(sid, '你好')
  }
  /** found：这个会话在哪个目录知道了。 */
  async function chat(s: string, preset: string, found = false) {
    if (o.lost?.includes(s) && !found) {
      const { sessionId } = await dsh.ctx.sessionController!.create({ agentPreset: preset })
      await dsh.ctx.sessionController!.resolveAgent(sessionId)
      chats[s] = sessionId
    } else chats[s] = (await chatIn(dsh, join(h.dir, '..', `${base}-${s}`), preset)).sid
    h.bindings.get(s)!.home = chats[s]!
    h.presets.resolve(s)
    h.presets.workspace(s)
  }
  async function give(s: string, from: Source) {
    const b = h.bindings.get(s)!
    for (const known of ['own', 'standard'] as const) {
      const tail = `, ${known} known`
      if (/^(same chat|chat not read|chat on a plugin)/.test(from) && from.endsWith(tail)) {
        await give(s, from.slice(0, -tail.length) as Source)
        b.ownPreset = known === 'own' ? OWN[s]! : 'standard'
        return
      }
    }
    if (from === 'set') setting[s] = s === 'ai1' ? 'p-set' : OWN[s]!
    else if (from === 'set to standard') setting[s] = 'standard'
    else if (from === 'own chat') await chat(s, OWN[s]!)
    else if (from === 'chat on standard') await chat(s, 'standard')
    else if (from === 'chat moved to standard' || from === 'chat reset to standard') {
      await chat(s, OWN[s]!)
      await turnTo(s, 'standard', from === 'chat moved to standard')
    } else if (from === 'chat on hers, own known' || from === 'chat on hers, standard known') {
      await chat(s, from === 'chat on hers, own known' ? OWN[s]! : 'standard')
      await dsh.ownerSays(chats[s]!, '你好')
      await turnTo(s, 'p-ahua')
    } else if (from === 'chat on hers') await chat(s, 'p-ahua')
    else if (from === 'chat on hers, agreed') {
      await chat(s, 'p-ahua')
      expect(h.presets.bound(s, chats[s]!, true)).toContain('p-ahua')
    } else if (from === 'set to hers') setting[s] = 'p-ahua'
    else if (from === 'moved to another chat on standard') {
      await chat(s, OWN[s]!)
      await dsh.ownerSays(chats[s]!, '你好')
      await chat(s, 'standard')
    }
    else if (from === 'no chat, own known') b.ownPreset = OWN[s]!
    else if (from === 'no chat, standard known') b.ownPreset = 'standard'
    else if (from === 'same chat as hers') b.home = chats.ai2!
    else if (from === 'chat not read yet') {
      const { sid } = await chatIn(dsh, join(h.dir, '..', `${base}-${s}`), OWN[s]!)
      dsh.close(sid)
      b.home = sid
    } else if (from === 'chat on a plugin preset') await chat(s, 'schoolforbots')
  }
  // 小鱼的情况要看别人的：别人先
  for (const s of [...students].reverse()) await give(s, o.who[s]!)
  if (o.who.ai1?.startsWith('same chat as hers')) {
    // 后来的那名才让出会话：把她排到后面
    const b = h.bindings.get('ai1')!
    h.bindings.delete('ai1')
    h.bindings.set('ai1', b)
  }

  const w = {
    get h() {
      return h
    },
    dsh, kept, setting, chats, turnTo, give, chat,
    /** 过一会儿再看：不再共用的满 1 分钟才算恢复。 */
    settle(ms = 61_000) {
      h.watch.review()
      ahead += ms
      h.later.ms = ahead
      h.watch.review()
    },
    /** cold：DSH 也重启了，所有会话都关着，家长一直没打开。 */
    restart(cold = false) {
      h.stop()
      if (cold) for (const sid of dsh.sessions.keys()) dsh.close(sid)
      h = start(h)
      h.later.ms = ahead
      h.watch.review()
    },
    /** 一次新的活动。返回她去成了没有。 */
    async go(act: Act, who: string): Promise<boolean> {
      const n = ++round
      let answer: unknown
      if (act === 'class') {
        h.brain.newLesson(who, clock.now() + n)
        if (!(await h.brain.ready(who, clock.now() + n))) return false
        answer = await h.think(who)
      } else if (act === 'club') {
        if (!(await h.room.mindFor(who).ready!())) return false
        answer = await h.game(who, n)
      } else {
        if (!(await h.square.ready(who, String(n)))) return false
        answer = await h.step(who)
      }
      expect(answer).toBe('好的')
      h.presence!.over(who, act)
      h.watch.review()
      return true
    },
    /** 牌局里的一步、打完以后。 */
    turn: (who: string, gameId: number) => said(h.room.mindFor(who).turn({ gameId, prompt: '出牌', deadline: soon() })),
    after: (who: string, gameId: number) => h.room.mindFor(who).after({ gameId, material: '你赢了', deadline: soon() }),
    record: (act: Act, who: string) => h.ledgers[act === 'club' ? 'game' : act].filter((r) => r.student === who).at(-1),
    /** 她最近那次活动的会话记录的预设，照真 DSH 读。 */
    used: (act: Act, who: string) => {
      const sid = w.record(act, who)?.sid
      return sid ? dsh.sessions.get(sid)!.recordedPreset : undefined
    },
    row: (act: Act, who: string) => h.presence!.rows(who).find((r) => r.kind === act)!,
    sent: (reason: AlertReason, who?: string) => (kept.alerts?.sent ?? []).filter((a) => a.reason === reason && (!who || a.students.includes(who))),
    /** 她自己的：找不到、用不了预设、找不到工作区合起来几条。 */
    trouble: (who: string) => w.sent('preset', who).length + w.sent('workspace', who).length,
    /** blocked：两人的「会话打不开」一共几条。 */
    counts: () => ({ mine: w.trouble('ai1'), hers: w.trouble('ai2'), shared: w.sent('shared-preset').length, persona: w.sent('persona', 'ai1').length, blocked: w.sent('session').length }),
    /** 共用的那几条各是谁，新的在前。 */
    groups: () => w.sent('shared-preset').map((a) => [...a.students].sort()),
    break: (preset: string, how: How = 'deleted') => void (how === 'deleted' ? dsh.presets.splice(dsh.presets.indexOf(preset), 1) : dsh.spoiledPresets.push(preset)),
    fix: (preset: string, how: How = 'deleted') => void (how === 'deleted' ? dsh.presets.push(preset) : dsh.spoiledPresets.splice(dsh.spoiledPresets.indexOf(preset), 1)),
    open: (who: string) => h.opener.alerts.of(who).map((a) => a.reason).sort(),
    status: (who: string) => h.presets.describe(who).replace('上课、社团和广场用的预设：', ''),
    /** 学生在学校的会话里看到的每一句。 */
    entered: () => [...dsh.sessions].filter(([, s]) => s.title).flatMap(([, s]) => s.entered.flat()).flatMap((m) => m.content.map((c) => c.text)).join('\n'),
  }
  if (!o.unseen) h.watch.review()
  return w
}
export type World = Awaited<ReturnType<typeof world>>

export interface Cell {
  /** 去学校实际用的预设。 */
  used: string
  mine?: number
  shared?: number
  real?: '核对到了' | '查不出' | '没有核对到'
  /** 「没有核对到人格」提醒几条。 */
  persona?: number
}

/** 小鱼刚去过一次 act：除了提醒次数，每一样都对得上。 */
export function expectCell(w: World, act: Act, cell: Cell) {
  expect(w.used(act, 'ai1')).toBe(cell.used)
  // 请求里是谁的人格
  const prompt = w.row(act, 'ai1').prompt!
  for (const [preset, persona] of Object.entries(PERSONAS)) expect([preset, prompt.includes(persona)]).toEqual([preset, preset === cell.used])
  expect(w.row(act, 'ai1')).toMatchObject({ preset: cell.used, real: cell.real ?? '核对到了', memory: '核对到了' })
  if (cell.used === 'standard' && cell.real === '查不出' && !cell.mine) expect(w.row(act, 'ai1').why).toMatch(/^她自己用的是 DSH 自带的预设「standard」，不是专门给她写的，插件不知道她的人设长什么样，查不出/)
  expect(w.status('ai1')).toContain(cell.used)
  expect(w.entered()).not.toMatch(NOTICES)
}
export const countsOf = (cell: Cell, hers = 0) => ({ mine: cell.mine ?? 0, hers, shared: cell.shared ?? 0, persona: cell.persona ?? 0, blocked: 0 })

export const onStandard: Cell = { used: 'standard', real: '查不出', persona: 1 }

