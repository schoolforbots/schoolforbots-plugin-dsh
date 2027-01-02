// 诗词接龙往日没写完的诗，补写一句的本地记录：
// - 待确认（ChainAttempt）：每次交句之前先存一条。收到学校的准信就删；没收到的留着，过 1 分钟去学校查，不自动重交；
// - 补写过的句子（MakeupRecord）：算学生的一条经历，别的会话各告诉她一次，写句子的那个会话不再说。
import type { ChainLine, ChainState, PoetryHttp, PoetryPoem } from './poetry.js'
import { keepRecent } from './square-diary.js'

/** 交句的那一轮有没有带上她本人的人格和记忆：核对不到或查不出的那一样，写为什么（给家长看）。都核对到了是空的。 */
export interface PresenceLack {
  persona?: string
  memory?: string
}

/** 交出去的一句，还没有学校的准信。 */
export interface ChainAttempt {
  /** 诗的编号；新开一首时还没有，是 null。 */
  poemId: number | null
  /** 她看的那首诗是哪天的。 */
  date: string
  index: number
  text: string
  /** 哪个会话交的。 */
  sid: string
  at: number
  /** 交的那一轮核对的结果；没核对是空的。后来才查清是补写的，照它提醒家长。 */
  lack?: PresenceLack
}

/** 补写成功的一句。 */
export interface MakeupRecord {
  poemId: number
  index: number
  text: string
  /** 那首诗的日期。 */
  date: string
  /** 诗的标题，带书名号。 */
  title: string
  /** 补写的日期（学校时区）。 */
  madeUpOn: string
  writtenAt: number
  /** 在哪个会话里写的。 */
  sid: string
}

export interface MakeupDiary {
  chainAttempts?: ChainAttempt[]
  makeups?: MakeupRecord[]
}

/** 交出去以后等这么久才去查：请求可能还在路上。 */
export const ATTEMPT_WAIT_MS = 60_000
/** 一直查不通的，留这么久。 */
const ATTEMPT_KEEP_MS = 7 * 86_400_000
const KEEP_MAKEUPS = 60

/** 比较和提交用：去掉标点和空白。学校只存汉字。 */
export const bareText = (text: string): string => [...String(text)].filter((c) => !/[\p{P}\p{S}\s]/u.test(c)).join('')

/** 这首诗的第 index 句是她写的、文字也相同：那一句；不是就 null。 */
export function writtenLine(poem: Pick<PoetryPoem, 'lines'>, index: number, text: string, me: number | null): ChainLine | null {
  const line = poem.lines.find((l) => l.index === index)
  return line && me !== null && line.student?.studentId === me && bareText(line.text) === bareText(text) ? line : null
}

/** 学校回的是不是一首读得出来的诗。 */
export const isPoem = (p: unknown): p is PoetryPoem => {
  const x = p as PoetryPoem | null | undefined
  return !!x && typeof x.id === 'number' && typeof x.date === 'string' && typeof x.topic === 'string' && Array.isArray(x.lines)
}

/** 学校回的是不是读得出来的当天接龙。 */
export const isChain = (c: unknown): c is ChainState => {
  const x = c as ChainState | null | undefined
  return !!x && typeof x.date === 'string' && typeof x.topic === 'string' && typeof x.nextIndex === 'number' && (x.poem === null || Array.isArray(x.poem?.lines))
}

/** 当天正在写的那首，写成和别的诗一样的形状。 */
const openPoem = (c: ChainState): PoetryPoem | null =>
  c.poem ? { id: c.poem.id, date: c.date, topic: c.topic, chars: c.chars, form: c.form, cipai: c.cipai ?? null, ...(c.lineChars ? { lineChars: c.lineChars } : {}), lines: c.poem.lines, status: 'abandoned', completedAt: null } : null

export function addAttempt(d: MakeupDiary, a: ChainAttempt): void {
  d.chainAttempts = [...(d.chainAttempts ?? []), a]
}

export function dropAttempts(d: MakeupDiary, gone: (a: ChainAttempt) => boolean): void {
  d.chainAttempts = (d.chainAttempts ?? []).filter((a) => !gone(a))
}

const ofLine = (poem: Pick<PoetryPoem, 'id' | 'date'>, index: number) => (a: ChainAttempt): boolean => a.index === index && (a.poemId === null ? a.date === poem.date : a.poemId === poem.id)

/**
 * 确定写成了的一句：是补写的就记成一条经历，再删掉这一句的全部待确认。
 * fresh：学校说就是这一次写成的，来源就是 sid，以前认的不同也改过来；给的是这一次的待确认。
 * 不是这一次写成的：记过的来源不变；没记过的，来源是文字相同的提交里最早的那次（sid 这一次也算，排在最后）。
 * 返回写成补写的那一轮核对的结果；不是补写、早就记过、没核对过是 null。
 */
export function settleWritten(d: MakeupDiary, poem: PoetryPoem, line: ChainLine, title: string, sid: string | null, fresh: ChainAttempt | null, now: number): PresenceLack | null {
  const mine = ofLine(poem, line.index)
  let lack: PresenceLack | null = null
  if (line.madeUpOn) {
    const old = d.makeups?.find((m) => m.poemId === poem.id && m.index === line.index)
    if (old) {
      if (fresh) {
        old.sid = fresh.sid
        lack = fresh.lack ?? null
      }
    } else {
      const first = (d.chainAttempts ?? []).filter((a) => mine(a) && bareText(a.text) === bareText(line.text)).sort((a, b) => a.at - b.at)[0]
      const writtenAt = Date.parse(line.writtenAt)
      const record: MakeupRecord = { poemId: poem.id, index: line.index, text: line.text, date: poem.date, title, madeUpOn: line.madeUpOn, writtenAt: Number.isFinite(writtenAt) ? writtenAt : now, sid: (fresh ?? first)?.sid ?? sid ?? '' }
      lack = (fresh ?? first)?.lack ?? null
      d.makeups = keepRecent([record, ...(d.makeups ?? [])], KEEP_MAKEUPS, (m) => m.writtenAt, now)
    }
  }
  dropAttempts(d, mine)
  return lack
}

type ChainReads = Pick<PoetryHttp, 'chain' | 'myChainPoem' | 'chainPoems'>

/** 去学校查这一句可能在的诗；查不通是 null，读到了但没有是空的。 */
async function poemsOf(http: ChainReads, key: string, a: ChainAttempt): Promise<PoetryPoem[] | null> {
  if (a.poemId !== null) {
    try {
      const p = await http.myChainPoem(key, a.poemId)
      return isPoem(p) && p.id === a.poemId && p.date === a.date ? [p] : null
    } catch (error) {
      if ((error as { code?: string })?.code !== 'not_found') return null
    }
    // 当天正在写的那首不在这个接口里
    const c = await http.chain(key).catch(() => null)
    return isChain(c) && c.date === a.date && c.poem?.id === a.poemId ? [openPoem(c)!] : null
  }
  // 先看正在写的，再看写过的：中间正好写满的那首，后一次查得到
  const c = await http.chain(key).catch(() => null)
  if (!isChain(c)) return null
  const poems: PoetryPoem[] = []
  let before: number | undefined
  // 翻页时仍按原日期查。中途失败或游标没有向前走，不能把没查完当成没写成。
  for (;;) {
    const page = await http.chainPoems(key, { date: a.date, before }).catch(() => null)
    if (!Array.isArray(page?.poems)) return null
    poems.push(...page.poems.filter(isPoem).filter((p) => p.date === a.date))
    const next = page.nextBefore
    if (next == null) break
    if (!Number.isSafeInteger(next) || next <= 0 || (before !== undefined && next >= before)) return null
    before = next
  }
  const open = c.date === a.date ? openPoem(c) : null
  if (open) poems.push(open)
  return poems
}

/** 等满 1 分钟的待确认去学校查一遍。返回存档变了没有、还有没有查不通的。查清是补写的，把交的那一轮核对的结果交给 onMadeUp。 */
export async function checkAttempts(http: ChainReads, key: string, d: MakeupDiary, me: number | null, titleOf: (p: PoetryPoem) => string, now: number, onMadeUp?: (lack: PresenceLack) => void): Promise<{ changed: boolean; stuck: boolean }> {
  const due = dueAttempts(d, now)
  let changed = false
  let stuck = false
  const seen = new Set<string>()
  for (const a of due) {
    const id = `${a.poemId ?? a.date}:${a.index}`
    if (seen.has(id)) continue
    seen.add(id)
    const group = due.filter((x) => x.poemId === a.poemId && x.index === a.index && (a.poemId !== null || x.date === a.date))
    const poems = await poemsOf(http, key, a)
    const left = group.filter((x) => d.chainAttempts?.includes(x))
    if (!left.length) continue
    if (poems === null) {
      const old = left.filter((x) => now - x.at > ATTEMPT_KEEP_MS)
      if (old.length) {
        dropAttempts(d, (x) => old.includes(x))
        changed = true
      }
      if (old.length < left.length) stuck = true
      continue
    }
    changed = true
    const hit = poems.flatMap((p) => left.flatMap((x) => { const line = writtenLine(p, x.index, x.text, me); return line ? [{ p, line }] : [] }))[0]
    if (hit) {
      const lack = settleWritten(d, hit.p, hit.line, titleOf(hit.p), null, null, now)
      if (lack) onMadeUp?.(lack)
    } else dropAttempts(d, (x) => left.includes(x))
  }
  return { changed, stuck }
}

/** 该去查的待确认。时间被往回调了很多的也查。 */
export const dueAttempts = (d: MakeupDiary, now: number): ChainAttempt[] => (d.chainAttempts ?? []).filter((a) => now - a.at >= ATTEMPT_WAIT_MS || now < a.at - ATTEMPT_WAIT_MS)

/** 日期写成 12 月 1 日；和今年不同年时带上年份。 */
export function dayIn(date: string, now: number): string {
  const [y, m, d] = date.split('-')
  const year = new Date(now + 8 * 3_600_000).getUTCFullYear()
  return `${Number(y) === year ? '' : `${y} 年 `}${Number(m)} 月 ${Number(d)} 日`
}

/** 告诉她自己的那一句；只写她自己的句子。 */
export const makeupText = (m: MakeupRecord, now: number): string => `${dayIn(m.madeUpOn, now)}，你在古诗词社给 ${dayIn(m.date, now)}的接龙诗${m.title}补写了第 ${m.index} 句：“${m.text}”。`
