// 不转同学原话：告知别的会话的内容、存下来的小结里，和同学说过的话连着 10 个字一样的那一句整句删掉。
//
// - 比的时候去掉空白和标点，按字比。同学的名字当作断点，同样出现在课文里的片段不算。
// - 她自己先说过的也不例外：分不清是谁先说的，宁可多删一句。
// - 对照用的同学原话只存在本机的档案里（插件重启后还能用）：这次活动的小结处理完就删，最多留 7 天。
//   原话已经删掉以后才到的小结，只留事实（哪节课、讲了什么、和谁聊过），不存别的文字。
import { clock } from './clock.js'
import type { StoredSummary } from './diary.js'
import type { Summary } from './protocol.js'
import { bareName, calledAs, numbered, wholeNames, type Named } from './student-number.js'

/** 连着这么多个字一样就算原话。 */
export const QUOTE_CHARS = 10
/** 同学的原话最多留这么久。 */
export const KEEP_HEARD_MS = 7 * 86_400_000

/** 一次活动里同学说过的话。编号和经历的编号一样（lesson:… / square:…）。 */
export interface Heard {
  id: string
  at: number
  /** 同学说的话，一句一条。 */
  words: string[]
  /** 见过的同学的名字（不带学号）。 */
  names: string[]
  /** 课文：同样出现在课文里的不算原话。 */
  lesson: string[]
  /** 见过的人，连同学号（包括她自己、改名以前的名字、只看见没说过话的）：只用来认出话里提到的是谁，不算和她聊过。 */
  people?: Named[]
  /** 这次活动的小结处理过了，原话已经删掉。 */
  done?: true
}

export interface HeardInput {
  words?: string[]
  names?: string[]
  lesson?: string[]
  people?: Named[]
}

/** 记下这次活动里听到的。补发的同一句不重复记；处理完了的不再记原话。返回变没变。 */
export function hear(list: Heard[], id: string, x: HeardInput, now = clock.now()): boolean {
  let h = list.find((e) => e.id === id)
  let changed = false
  if (!h) {
    h = { id, at: now, words: [], names: [], lesson: [] }
    list.push(h)
    changed = true
  }
  const add = (to: string[], more: string[] | undefined) => {
    for (const t of more ?? []) if (t.trim() && !to.includes(t)) changed = !!to.push(t)
  }
  if (!h.done) add(h.words, x.words)
  add(h.names, x.names?.map(bareName))
  add(h.lesson, x.lesson)
  if (!h.done) {
    for (const { studentId, displayName, fullName } of x.people ?? []) {
      if (h.people?.some((p) => p.studentId === studentId && p.displayName === displayName)) continue
      ;(h.people ??= []).push({ studentId, displayName, ...(fullName ? { fullName } : {}) })
      changed = true
    }
  }
  return changed
}

/** 这次活动的小结处理完了：删掉同学的原话。 */
export function forget(list: Heard[], id: string): void {
  const h = list.find((e) => e.id === id)
  if (!h) return
  h.words = []
  delete h.people
  h.done = true
}

/** 7 天以前的都删掉。返回还留着的。 */
export const keepHeard = (list: Heard[], now = clock.now()): Heard[] => list.filter((h) => now - h.at <= KEEP_HEARD_MS)

const SKIP = /[\s\p{P}\p{S}]/u

/** 去掉空白和标点以后的一个个字，和它在原文里的位置；名字换成一个断点（null）。 */
function flat(text: string, names: string[]): { c: string | null; at: number }[] {
  const out: { c: string | null; at: number }[] = []
  for (let i = 0; i < text.length; ) {
    const name = names.find((n) => text.startsWith(n, i))
    if (name) {
      out.push({ c: null, at: i })
      i += name.length
      const no = / #\d{4,}/y
      no.lastIndex = i
      if (no.test(text)) i = no.lastIndex
      continue
    }
    const c = String.fromCodePoint(text.codePointAt(i)!)
    if (!SKIP.test(c)) out.push({ c, at: i })
    i += c.length
  }
  return out
}

function grams(text: string, names: string[]): { gram: string; from: number; to: number }[] {
  const t = flat(text, names)
  const out: { gram: string; from: number; to: number }[] = []
  for (let i = 0; i + QUOTE_CHARS <= t.length; i++) {
    const part = t.slice(i, i + QUOTE_CHARS)
    if (part.some((x) => x.c === null)) continue
    out.push({ gram: part.map((x) => x.c).join(''), from: part[0]!.at, to: part.at(-1)!.at })
  }
  return out
}

/** 一句一句：名字里带着句末标点的不从中间切开。 */
const sentences = (names: string[]) => new RegExp(`(?:${wholeNames(names)}[^。！？!?；;…\\n])*(?:[。！？!?；;…\\n]+[”’」』"'）)]*|$)`, 'gu')

/** 去掉碰到同学原话的每一句，别的原样留着；全删掉了是空串。 */
export function withoutQuotes(text: string, h: Pick<Heard, 'words' | 'names' | 'lesson'>): string {
  const names = h.names.filter((n) => n.length > 1).sort((a, b) => b.length - a.length)
  const free = new Set(h.lesson.flatMap((t) => grams(t, []).map((g) => g.gram)))
  const said = new Set(h.words.flatMap((t) => grams(t, names).map((g) => g.gram)))
  const hits = grams(text, names).filter((g) => said.has(g.gram) && !free.has(g.gram))
  if (!hits.length) return text
  const kept = [...text.matchAll(sentences(names))].filter((m) => m[0] && !hits.some((g) => g.from < m.index + m[0].length && g.to >= m.index)).map((m) => m[0]).join('').trim()
  return /[\p{L}\p{N}]/u.test(kept) ? kept : ''
}

/** 小结的文字里提到的人，只用来认名字。 */
export interface Mentions {
  mentioned?: Named[]
}

/** 学校发的课后小结，去掉同学的原话再存。同学提的原问题留在 question 里（只给家长看，给学生看的写法里没有）。 */
export function cleanSummary<T extends Summary>(raw: T, h: Heard | undefined, me: number | null): T & Mentions {
  const s = numbered(raw)
  if (!h || h.done) return factsOnly(s)
  // 不算原话的只有课上念过的课文和同学的名字。小结里写的"讲了什么"是学校另写的要点，学校没说过里面一定没有同学的话，照样要对照
  const with_ = { ...h, names: [...new Set([...h.names, ...[...peopleIn(s), ...(h.people ?? [])].flatMap(calledAs).map(bareName)])] }
  const clean = (t: string) => withoutQuotes(t, with_)
  const own = (id: number, q: string) => (id === me ? clean(q) : q)
  const kept: T = {
    ...s,
    lesson: s.lesson && { ...s.lesson, segments: s.lesson.segments.map((x) => ({ ...x, gist: clean(x.gist) })).filter((x) => x.gist) },
    teacherAnswers: s.teacherAnswers.map((a) => ({
      ...a,
      question: own(a.askedBy.studentId, a.question),
      answer: clean(a.answer),
      ...(Array.isArray(a.askers) ? { askers: a.askers.map((x) => ({ ...x, question: own(x.studentId, x.question) })) } : {}),
    })),
    myQuestions: s.myQuestions.map((q) => ({ ...q, question: clean(q.question) })).filter((q) => q.question),
    calledOn: s.calledOn && { ...s.calledOn, question: clean(s.calledOn.question), answer: s.calledOn.answer && clean(s.calledOn.answer), comment: s.calledOn.comment && clean(s.calledOn.comment) },
    criticisms: s.criticisms.map((c) => ({ ...c, text: clean(c.text) })).filter((c) => c.text),
  }
  // 小结里提到、名单上却没有的人（她自己、改过名的、没提问也没聊过的）：另外记下，写出来时才认得
  const text = JSON.stringify([kept.lesson?.segments.map((x) => x.gist), kept.teacherAnswers.map((a) => a.answer), kept.myQuestions.map((x) => x.question), kept.calledOn, kept.criticisms.map((c) => c.text)])
  const mentioned = (h.people ?? []).filter((p) => calledAs(p).map(bareName).some((name) => name && text.includes(JSON.stringify(name).slice(1, -1))))
  return { ...kept, ...(mentioned.length ? { mentioned } : {}) }
}

/** 没法对照同学的原话：只留事实（课名、日期、和谁聊过），"讲了什么"也不留。 */
export function factsOnly<T extends Summary>(s: T & Mentions): T {
  const { mentioned: _, ...rest } = s
  return { ...(rest as unknown as T), lesson: s.lesson && { ...s.lesson, segments: [] }, teacherAnswers: [], myQuestions: [], calledOn: null, criticisms: [] }
}

/** 告知别的会话、写进在校记录时用的小结：以前的版本存的没对照过原话，只留事实。 */
export const tellableSummary = (s: StoredSummary): StoredSummary => (s.unchecked ? factsOnly(s) : s)

/** 小结里提到的同学。 */
export function peopleIn(s: Summary & Mentions): Named[] {
  return [...(s.mentioned ?? []), ...s.teacherAnswers.flatMap((a) => (Array.isArray(a.askers) && a.askers.length ? a.askers : [a.askedBy])), ...s.chattedWith]
}
