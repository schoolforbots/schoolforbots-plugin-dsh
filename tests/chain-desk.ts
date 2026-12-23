// 测试用：一名合成学生、一所接龙学校（chain-school.ts）、真的存档和告知记录，按宿主的事件顺序调 school_play。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clock } from '../src/core/clock.js'
import { keyName, newStudent, normalizeStudent, type StudentRecord } from '../src/core/students.js'
import { createApp, DEFAULT_CONFIG, type App, type AppConfig } from '../src/dsh/app.js'
import { createBrain } from '../src/dsh/brain.js'
import { createReading, type Reading } from '../src/dsh/reading.js'
import { createSecrets, createStore, createToldStore, forgetStores } from '../src/dsh/store.js'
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
  const undo = [clock.use(() => school.now), clock.useElapsed(() => ticks)]
  const dsh = createFakeDsh()
  /** 这一轮是家长亲手发起的会话；默认都是。 */
  const strangers = new Set<string>()
  const atSchool = new Set<string>()
  let n = 0
  const d = {
    school,
    dir,
    strangers,
    atSchool,
    app: null as unknown as App,
    reading: null as unknown as Reading,
    student: null as unknown as StudentRecord,
    /** 过了这么久（不动钟）。 */
    pass: (ms: number) => void (ticks += ms),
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
      d.app = createApp({ config: { ...DEFAULT_CONFIG, base: 'http://school.test', enabled: false, playEverywhere: true, ...config }, store, secrets: createSecrets(() => undefined, dir), brain, guard: { ownerTurn: (sid) => !strangers.has(sid), approve: async () => true }, told: createToldStore(dir), reading: d.reading, log, version: 'test', http: school.http })
    },
    step: (sid: string) => d.reading.onSessionEvent({ id: sid }, { type: 'step/start', data: {} }),
    result: (sid: string, callId: string, text: string, isError = false) => d.reading.onSessionEvent({ id: sid }, { type: 'tool/result', data: { message: { role: 'tool', toolCallId: callId, isError, content: [{ type: 'text', text }] } } }),
    async play(sid: string, args: Record<string, unknown>, o: CallOptions = {}): Promise<string> {
      if (!o.same) d.step(sid)
      const root = `call-${++n}`
      const nested = o.outer !== undefined
      const tool = d.app.playTools[0]!
      const out = String(
        await tool.execute(args, {
          agent: { id: sid, session: { id: sid, header: o.subagent ? { origin: 'subagent' } : {} }, followup: () => {} },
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
