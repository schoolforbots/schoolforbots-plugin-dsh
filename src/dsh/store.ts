// 插件的存档：<DSH_HOME>/schoolforbots/state.json（学生档案、日记、续课点）。
// 钥匙不在这里：放 DSH 的密钥存储（ctx.credentials），存不进去时退回同目录的 secrets.json。
//
// - 同一个进程里，同一个文件只有一份内存副本：热重载时新旧实例共用它，旧实例迟到的写入不会把新状态盖掉。
// - Windows 上换文件可能碰到 EPERM/EBUSY（杀毒、索引占用）：短暂重试，还不行就记日志，不把异常抛进上学循环。
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { normalizeStudent, type Secrets, type StudentRecord } from '../core/students.js'
import type { AlertState, AlertStore } from '../core/alerts.js'
import type { SwitchRecord } from '../core/switches.js'
import type { ToldStore } from '../core/told.js'
import type { Credentials, Logger } from './host.js'
import type { GameSessionRecord } from './game-room.js'
import type { ModelTrouble } from './models.js'
import type { SquareSessionRecord } from './square-room.js'
import type { ActivityPlan, OpenedWith } from './opening.js'

/** 插件开过的一个上课会话：用来把旧的归档（brain.ts）。 */
export interface ClassSessionRecord {
  sid: string
  /** 学生的 aiId。 */
  student: string
  /** 这节课开始的时刻：同一节课的会话一样。 */
  lessonAt: number
  /** 这节课中途换掉了（超时、模型出错、改了工具名单）：马上归档。 */
  retired?: true
  /** 机器人的主人在里面打过字，让给了机器人的主人：一直不动。 */
  ownerTook?: true
  /** 开在学生所在的工作区、一直接着用的那个（设置「学校会话开在哪」）。 */
  stay?: true
  /** 用学生自己的预设开的（允许别的插件注入）：重启后接着用时要挂上学校说明那一段。 */
  open?: true
  /** 学校的说明已经放进它的第一条消息了（放不进系统提示词时）：重启后接着用不再放一遍。 */
  framed?: true
  /** 连工具也放开的。 */
  openTools?: true
  /** 她还没在里面说过话：先归档着（blank-session.ts）。 */
  blank?: true
  /** 开的时候用的预设和位置：下次活动沿用它之前要对得上。 */
  with?: OpenedWith
}

export interface PluginState {
  version: 1
  students: StudentRecord[]
  /** 插件开过、还没归档的上课会话。 */
  classSessions?: ClassSessionRecord[]
  /** 插件开过、还没归档的牌局会话（game-room.ts）。 */
  gameSessions?: GameSessionRecord[]
  /** 插件开过、还没归档的课后广场会话（每个学生每天一个，square-room.ts）。 */
  squareSessions?: SquareSessionRecord[]
  /** 每个学生、每种活动最近一次定下的预设和位置（opening.ts）。 */
  plans?: Record<string, ActivityPlan>
  /** 已经告诉过机器人的主人：旧的两项社团设置合成了「只和同学打」。 */
  toldHumansOnly?: boolean
  /** 告诉过家长：上课和社团会话总是带着学生自己的预设，「允许其他插件注入」「每局开一个会话」去掉了。 */
  toldSelfAlways?: boolean
  /** 家长确认过真的关掉的开关（core/switches.ts）；没有这一项是旧版本留下的存档。 */
  switches?: SwitchRecord
  /** 家长填的模型最近出过的问题：什么时候告诉过家长、到什么时候之前不用它（models.ts）。 */
  modelTroubles?: ModelTrouble[]
}

export function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

export function stateDir(): string {
  return join(dshHome(), 'schoolforbots')
}

/**
 * 读一个 JSON 存档。只有文件不存在才用 fallback；内容坏了（解析失败）先把原文件改名成 `*.corrupt-<时间>` 留着，
 * 再用 fallback；别的读错误（比如 Windows 上被杀毒软件短暂占用的 EBUSY）直接抛出——绝不能拿空档当真，
 * 下次保存就把真实的学生档案和钥匙覆盖掉了。
 */
export function readJson<T>(file: string, fallback: T, log?: Pick<Logger, 'warn'>): T {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return fallback
    throw new Error(`读不了 ${file}（${(error as NodeJS.ErrnoException)?.code ?? (error as Error)?.message}），为了不覆盖它，插件先不启动`)
  }
  try {
    return JSON.parse(text) as T
  } catch {
    const kept = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`
    try {
      renameSync(file, kept)
    } catch {
      throw new Error(`${file} 的内容坏了，也没法改名备份；为了不覆盖它，插件先不启动`)
    }
    log?.warn(`${file} 的内容坏了，原文件改名成了 ${kept}，从空档开始`)
    return fallback
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** 先写临时文件再换过去；换不过去时重试几次。返回有没有写成。 */
export function writeJson(file: string, data: unknown, log?: Logger, rename: (from: string, to: string) => void = renameSync): boolean {
  const tmp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
    for (let i = 0; ; i++) {
      try {
        rename(tmp, file)
        return true
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if ((code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') && i < 4) {
          sleepSync(50 * (i + 1))
          continue
        }
        throw error
      }
    }
  } catch (error) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      // 临时文件删不掉就算了
    }
    log?.warn(`存档写不进去（${(error as NodeJS.ErrnoException).code ?? (error as Error).message}），下次再试`)
    return false
  }
}

export interface Store {
  dir: string
  state: PluginState
  /** 返回有没有写进磁盘。 */
  save(): boolean
}

/**
 * 告知记录（told.json）：哪条经历在哪个会话里说过了。内容坏了把原文件改名留着、从空的开始，并调 onReset；
 * 读不了（被别的程序占着）时这次启动不写它：宁可先不说，也不盖掉、不重复说。
 */
export function createToldStore(dir: string, log?: Logger, onReset?: () => void): ToldStore {
  const file = join(dir, 'told.json')
  let locked = false
  return {
    load() {
      const had = existsSync(file)
      try {
        const data = readJson<unknown>(file, null, log)
        if (had && data === null) onReset?.()
        return data
      } catch (error) {
        locked = true
        log?.warn(`告知记录读不了，这次启动先不告知她学校里的事：${(error as Error)?.message ?? error}`)
        return null
      }
    },
    save: (data) => !locked && writeJson(file, data, log),
  }
}

/** 给家长的提醒（alerts.json）：按原因去重，重启后不重来。单独一个文件，删掉它就等于清掉提醒记录；内容坏了改名留着、从空的开始，并调 onReset。 */
export function createAlertStore(dir: string, log?: Logger, onReset?: () => void): AlertStore {
  const file = join(dir, 'alerts.json')
  let locked = false
  return {
    load() {
      const had = existsSync(file)
      try {
        const data = readJson<AlertState | null>(file, null, log)
        if (had && data === null) onReset?.()
        return data
      } catch (error) {
        locked = true
        log?.warn(`提醒记录读不了，这次启动不写它：${(error as Error)?.message ?? error}`)
        return null
      }
    },
    save(state) {
      if (!locked) writeJson(file, state, log)
    },
  }
}

const stores = new Map<string, Store>()

export function createStore(dir = stateDir(), log?: Logger): Store {
  const existing = stores.get(dir)
  if (existing) return existing
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'state.json')
  const state = readJson<PluginState>(file, { version: 1, students: [] }, log)
  if (!Array.isArray(state.students)) state.students = []
  for (const s of state.students) normalizeStudent(s)
  const store: Store = { dir, state, save: () => writeJson(file, state, log) }
  stores.set(dir, store)
  return store
}

/** 测试用：忘掉进程里的存档副本。 */
export function forgetStores(): void {
  stores.clear()
}

/**
 * 钥匙放哪：每次用的时候再取 DSH 的密钥存储；读两边都查（先密钥存储，再 secrets.json），
 * 写先写密钥存储，写不进去再写文件。
 */
export function createSecrets(credentials: () => Credentials | undefined, dir = stateDir()): Secrets {
  const file = join(dir, 'secrets.json')
  const cred = () => {
    const c = credentials()
    return c && typeof c.resolve === 'function' && typeof c.set === 'function' ? c : undefined
  }
  const readFile = () => readJson<Record<string, string>>(file, {})
  return {
    async get(name) {
      const c = cred()
      if (c) {
        try {
          const v = (await c.resolve(name))?.value
          if (v) return v
        } catch {
          // 读不出来就看文件
        }
      }
      return readFile()[name] ?? null
    },
    async set(name, value) {
      const c = cred()
      if (c) {
        try {
          await c.set(name, value)
          // 文件里的旧钥匙删掉，免得两边对不上
          const all = readFile()
          if (name in all) {
            delete all[name]
            writeJson(file, all)
          }
          return
        } catch {
          // 存不进密钥存储：写文件
        }
      }
      const all = readFile()
      all[name] = value
      if (!writeJson(file, all)) throw new Error('钥匙文件写不进去')
    },
    async unset(name) {
      const c = cred()
      if (c) await c.unset(name).catch(() => undefined)
      const all = readFile()
      if (name in all) {
        delete all[name]
        writeJson(file, all)
      }
    },
  }
}
