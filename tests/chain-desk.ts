// 测试用：一名合成学生、一所接龙学校（chain-school.ts）、真的存档和告知记录，按宿主的事件顺序调 school_play。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clock } from '../src/core/clock.js'
import { keyName, newStudent, normalizeStudent, type StudentRecord } from '../src/core/students.js'
import { createApp, DEFAULT_CONFIG, type App, type AppConfig } from '../src/dsh/app.js'
import { createBrain } from '../src/dsh/brain.js'
import { createAlerts, type Alerts } from '../src/core/alerts.js'
import { createHistory } from '../src/dsh/history.js'
import type { MessageSource } from '../src/dsh/host.js'
import { createPresence, type Presence } from '../src/dsh/presence.js'
import { createReading, type Reading } from '../src/dsh/reading.js'
import { createAlertStore, createSecrets, createStore, createToldStore, forgetStores } from '../src/dsh/store.js'
import { at, chainSchool } from './chain-school.js'
import { createFakeDsh } from './fake-dsh.js'

const log = { info: () => {}, warn: () => {}, debug: () => {} }
export const ME = 32

export interface CallOptions {
  /** 和上一次调用在同一次回答里。 */
  same?: boolean
  /** 子智能体的会话。 */
  subagent?: boolean
  /** 由代码批量调用；outer 是外层那次调用给她看的结果。 */
  outer?: string | ((out: string) => string)
  /** 宿主把结果换成了错误（超时、取消）。 */
  failed?: boolean
  signal?: AbortSignal
}

export async function chainDesk(start = '2026-12-23T12:00:00', config: Partial<AppConfig> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sfb-chain-'))
  const school = chainSchool(at(start))
  let ticks = 0
  let skew = 0
  const undo = [clock.use(() => school.now + skew), clock.useElapsed(() => ticks)]
  const dsh = createFakeDsh()
  /** 这一轮是家长亲手发起的会话；默认都是。 */
  const strangers = new Set<string>()
  const atSchool = new Set<string>()
  let n = 0
  const PRESET = 'p-xiaoyu'
  dsh.presets.push(PRESET, 'p-plain')
  dsh.personas[PRESET] = '你是小鱼，说话爱用叠词，最喜欢下雨天。'
  const d = {
    school,
    dsh,
    /** 给家长的提醒，按发出的顺序。 */
    notices: [] as string[],
    alerts: null as unknown as Alerts,
    presence: null as unknown as Presence,
    dir,
    strangers,
    atSchool,
    app: null as unknown as App,
    reading: null as unknown as Reading,
    student: null as unknown as StudentRecord,
    /** 过了这么久（不动钟）。 */
    pass: (ms: number) => void (ticks += ms),
    /** 本机的时间比学校快这么多。 */
    skew: (ms: number) => void (skew = ms),
    /** 时间往后走。 */
    later: (ms: number) => void ((school.now += ms), (ticks += ms)),
    /** 插件（和宿主）重启：只剩存档。 */
    start() {
      d.app?.school.dispose()
      forgetStores()
      const store = createStore(dir)
      if (!store.state.students.length) {
        const s = normalizeStudent({ ...newStudent({ ownerName: '合成家长', aiName: '小鱼', division: 'junior', slot: 'evening', email: 'a@example.com' }), studentId: ME, status: 'active', displayName: '合成家长家的小鱼 #0032' })
        for (const x of [s.poetry, s.art, s.football]) x.enabled = true
        store.state.students.push(s)
        store.save()
      }
      d.student = store.state.students[0]!
      d.reading = createReading()
      const real = createBrain({ ctx: dsh.ctx, log, roomDir: join(dir, 'room'), preset: 'schoolforbots', classModel: () => '' })
      const brain = Object.assign(Object.create(real), { isSchoolSession: (sid: string) => atSchool.has(sid) }) as typeof real
      d.alerts = createAlerts({ store: createAlertStore(dir, log), onSend: (a) => void d.notices.push(a.text) })
      d.presence = createPresence({ ctx: dsh.ctx, log, sectionApi: false, schoolPersona: () => '', frame: () => '', ownPresets: () => [], studentPreset: () => PRESET, notify: () => {}, alerts: d.alerts, file: join(dir, 'presence.json') })
      const history = createHistory(dsh.ctx)
      d.app = createApp({ history, ownChat: history.ownChat, presence: d.presence, alerts: d.alerts, config: { ...DEFAULT_CONFIG, base: 'http://school.test', enabled: false, playEverywhere: true, ...config }, store, secrets: createSecrets(() => undefined, dir), brain, guard: { ownerTurn: (sid) => !strangers.has(sid), approve: async () => true }, told: createToldStore(dir), reading: d.reading, log, version: 'test', http: school.http })
    },
    /** 会话里新开一轮，由 source 发起；self 是这一轮带没带上她的人格和记忆，不写是会话里什么都没有。 */
    turn(sid: string, source: MessageSource, self?: { persona: boolean; memory: boolean }) {
      dsh.sessions.set(sid, { recordedPreset: self?.persona ? PRESET : 'p-plain', messages: [], restricted: [], entered: [], models: [] })
      const say = (s: MessageSource, text: string) => dsh.emit('session/event', { id: sid }, { type: 'user/message', data: { id: `m${++n}`, role: 'user', content: [{ type: 'text', text }], source: s } })
      dsh.emit('session/event', { id: sid }, { type: 'turn/start', data: { turn: ++n } })
      say(source, '在忙什么？')
      if (self?.memory) say({ kind: 'plugin:memory' }, '她记得的事')
    },
    /** 压缩：到现在为止的上下文（keep：最后几条除外）换成一段小结。历史照真 DSH 都留着。 */
    compact(sid: string, keep = 0) {
      const nodes = (dsh.events.get(sid) ?? []).flatMap((e, i) => (e.type === 'user/message' || e.type === 'system/message' ? [i] : []))
      const data = { id: `m${++n}`, role: 'user', content: [{ type: 'text', text: '前面聊过的小结' }], source: { kind: 'compact-checkpoint', compactionId: `c${n}` } }
      dsh.emit('session/event', { id: sid }, { type: 'user/message', data, surfaceOp: { op: 'replace', startSeq: nodes[0], endSeq: nodes[nodes.length - 1 - keep] } })
    },
    step: (sid: string) => d.reading.onSessionEvent({ id: sid }, { type: 'step/start', data: {} }),
    result: (sid: string, callId: string, text: string, isError = false) => d.reading.onSessionEvent({ id: sid }, { type: 'tool/result', data: { message: { role: 'tool', toolCallId: callId, isError, content: [{ type: 'text', text }] } } }),
    async play(sid: string, args: Record<string, unknown>, o: CallOptions = {}): Promise<string> {
      // 家长亲手发起的对话：会话里有家长说的话
      if (!strangers.has(sid) && !atSchool.has(sid) && !o.subagent && !dsh.events.has(sid)) d.turn(sid, { kind: 'user', rpcId: 'r1' })
      if (!o.same) d.step(sid)
      const root = `call-${++n}`
      const nested = o.outer !== undefined
      const tool = d.app.playTools[0]!
      const out = String(
        await tool.execute(args, {
          agent: { id: sid, session: { id: sid, header: o.subagent ? { origin: 'subagent' } : {}, snapshotEvents: () => dsh.events.get(sid) ?? [] }, followup: () => {} },
          callId: nested ? `${root}:ptc:1` : root,
          rootCallId: root,
          ...(nested ? { parent: {} } : {}),
          signal: o.signal ?? new AbortController().signal,
        }),
      )
      d.result(sid, root, nested ? (typeof o.outer === 'function' ? o.outer(out) : o.outer!) : out, o.failed)
      return out
    },
    chain: (sid: string, args: Record<string, unknown>, o?: CallOptions) => d.play(sid, { club: 'poetry', game: 'chain', ...args }, o),
    /** 家长在主会话里说一句：附给她的话，那一轮成功。 */
    async owner(sid: string): Promise<string> {
      await d.app.school.prepareNote(sid)
      const note = d.app.school.noteFor(sid)
      note?.delivered()
      return note?.text ?? ''
    },
    async aware(kind: 'class' | 'club' | 'square', sid: string): Promise<string> {
      const note = await d.app.school.awareFor(d.student.aiId, kind, sid)
      note?.delivered()
      return note?.text ?? ''
    },
    check: () => d.app.school.checkChain(d.student),
    attempts: () => d.student.diary.chainAttempts ?? [],
    makeups: () => d.student.diary.makeups ?? [],
    async close() {
      d.app.school.dispose()
      for (const f of undo) f()
      forgetStores()
      await dsh.dispose()
      rmSync(dir, { recursive: true, force: true })
    },
  }
  d.start()
  await createSecrets(() => undefined, dir).set(keyName(d.student.aiId), String(ME))
  return d
}

export type ChainTestDesk = Awaited<ReturnType<typeof chainDesk>>
