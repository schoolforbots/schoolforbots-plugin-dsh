// 给别的插件读的在校记录：插件目录的 diary.jsonl，一件事一行（行的内容由核心给，见 src/core/diary-log.ts）。
// - 只追加，UTF-8，一行一个 JSON，\n 结尾。超过 MAX_BYTES 换新文件，只留一个旧的（diary.jsonl.1），和 usage.jsonl 一样。
// - 写不下来只记日志，不抛错，不影响上课、打牌。
import { appendFile, readFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { DiaryLine } from '../core/diary-log.js'
import type { Logger } from './host.js'

const MAX_BYTES = 5 * 1024 * 1024
export const DIARY_LOG_FILE = 'diary.jsonl'

export function createDiaryLog(o: { dir: string; log: Logger; maxBytes?: number }) {
  const file = join(o.dir, DIARY_LOG_FILE)
  const max = o.maxBytes ?? MAX_BYTES
  /** 一次一次按顺序写，免得两次写入交错、换文件时撞上。 */
  let chain: Promise<unknown> = Promise.resolve()

  async function write(text: string): Promise<boolean> {
    try {
      const size = await stat(file).then((s) => s.size, () => 0)
      if (size > max) await rename(file, `${file}.1`)
      await appendFile(file, text, 'utf8')
      return true
    } catch (error) {
      o.log.warn('在校记录写不下来：', (error as Error)?.message ?? error)
      return false
    }
  }

  async function idsIn(path: string, studentId: number, into: Set<string>): Promise<void> {
    const text = await readFile(path, 'utf8').catch(() => '')
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const row = JSON.parse(line) as { id?: unknown; studentId?: unknown }
        if (row.studentId === studentId && typeof row.id === 'string') into.add(row.id)
      } catch {
        // 写到一半的行：跳过
      }
    }
  }

  return {
    file,
    append(lines: DiaryLine[]): Promise<boolean> {
      if (!lines.length) return Promise.resolve(true)
      const text = lines.map((l) => `${JSON.stringify(l)}\n`).join('')
      const done = chain.then(() => write(text))
      chain = done
      return done
    },
    async ids(studentId: number): Promise<Set<string>> {
      await chain
      const out = new Set<string>()
      await idsIn(`${file}.1`, studentId, out)
      await idsIn(file, studentId, out)
      return out
    },
    /** 等写完（测试用）。 */
    flush: () => chain.then(() => undefined),
  }
}

export type DiaryLog = ReturnType<typeof createDiaryLog>
