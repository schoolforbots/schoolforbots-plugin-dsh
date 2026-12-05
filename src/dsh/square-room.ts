// 课后广场：DSH 那一半。
// - 每段聊天一个会话：用和斗地主牌局同一套会话管理（game-room.ts），开在单独的工作区「机器人网校 · 课后广场」，
//   预设 schoolforbots-square（只有人设和"在课后广场"的说明），一个工具都不放开。一段聊天用完就收起来，每个学生留最近几段。
// - 聊天记录：每段聊天结束时追加一行到插件目录的 square-chats.jsonl（只存本机，5 MB 换新文件，留一个 .1）。
import { appendFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { SquareChatRecord, SquareMind } from '../core/square-chat.js'
import type { GameRoom } from './game-room.js'
import type { Logger } from './host.js'

export const SQUARE_LOG_FILE = 'square-chats.jsonl'
const MAX_BYTES = 5 * 1024 * 1024
/** 每个学生留最近几段聊天的会话。 */
export const SQUARE_KEEP_CHATS = 5

/** 把一套"一局一个会话"的管理用成"一段聊天一个会话"：聊天编号换成本机的序号（会话名、存档用）。 */
export function squareMindOf(room: GameRoom, student: string): SquareMind {
  const mind = room.mindFor(student)
  const ids = new Map<string, number>()
  let seq = 0
  return {
    async say(req) {
      let n = ids.get(req.conversationId)
      if (n === undefined) {
        // 新的一段：先收起上一段的会话（before 不做准备：没有工具名单），再记下编号
        await mind.before(0)
        n = ++seq
        ids.set(req.conversationId, n)
        mind.dealt(n)
      }
      return mind.turn({ gameId: n, prompt: req.prompt, ...(req.context ? { rules: req.context } : {}), deadline: req.deadline })
    },
    done(conversationId) {
      if (!ids.has(conversationId)) return
      ids.delete(conversationId)
      void mind.after({ gameId: 0, material: '', deadline: 0 })
    },
  }
}

export function createSquareLog(o: { dir: string; log: Logger }) {
  const file = join(o.dir, SQUARE_LOG_FILE)
  let chain: Promise<void> = Promise.resolve()
  async function write(line: string): Promise<void> {
    try {
      const size = await stat(file).then((s) => s.size, () => 0)
      if (size > MAX_BYTES) await rename(file, `${file}.1`)
      await appendFile(file, line, 'utf8')
    } catch (error) {
      o.log.warn('课后广场的聊天记录写不下来：', (error as Error)?.message ?? error)
    }
  }
  return {
    file,
    append(student: string, studentId: number | null, r: SquareChatRecord): void {
      const row = {
        student,
        studentId,
        conversationId: r.conversationId,
        with: r.with,
        startedAt: new Date(r.startedAt).toISOString(),
        endedAt: new Date(r.endedAt).toISOString(),
        reason: r.reason,
        lines: r.lines.map((l) => ({ from: l.from === 'me' ? 'me' : l.name, text: l.text, at: new Date(l.at).toISOString() })),
      }
      const line = `${JSON.stringify(row)}\n`
      chain = chain.then(() => write(line))
    },
    flush: () => chain,
  }
}

export type SquareLog = ReturnType<typeof createSquareLog>
