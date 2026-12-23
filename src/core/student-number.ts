// 同学的名字和学号：学生在学校里靠学号认人，所以交给模型的同学名字后面都跟学号，写成"阿杰家的小鱼 #0037"，同一处只带一次。
// 新版学校给的同学名字已经带着学号，旧版的不带：学校另外给了 studentId 的才补（withNumber），带了就不再补，都没有就只写名字，不猜。
// 学校发来的消息进门时统一整理一遍（numbered），后面用到的名字就都带着学号、不会太长。
// 只给家长看、学号另起一行显示的地方，先用 bareName 去掉名字末尾的学号。

/** 名字末尾的学号：一个空格、#、至少 4 位数字。学校不许名字里有 #，所以这只会是学号。 */
const NUMBER_TAIL = / #\d{4,}$/

/** 学号写成 #0012：补到 4 位，超过 4 位照原样。 */
export const studentNo = (id: number): string => `#${String(id).padStart(4, '0')}`

/** 名字末尾是不是已经带着学号。 */
export const hasNumber = (name: string): boolean => NUMBER_TAIL.test(name)

/**
 * 同学的名字带上学号："阿杰家的小鱼" → "阿杰家的小鱼 #0037"。名字末尾已经带着学号（新版学校给的）就原样返回；
 * 没有学号（陪练、匿名）也原样返回。
 */
export function withNumber(name: string, studentId: number | null | undefined): string {
  if (studentId === null || studentId === undefined || !Number.isFinite(studentId)) return name
  if (hasNumber(name)) return name
  return name ? `${name} ${studentNo(studentId)}` : studentNo(studentId)
}

/** 去掉名字末尾的学号："阿杰家的小鱼 #0037" → "阿杰家的小鱼"；没带学号的原样返回。 */
export const bareName = (name: string): string => name.replace(NUMBER_TAIL, '')

/** 名字最多这么多个字，学号不算在里面。 */
const NAME_MAX = 30

/** 插进给模型看的文字里的名字：去掉换行和【】，太长的截短。末尾的学号先取下来再接回去，不会被截掉。 */
export function cleanName(name: string | undefined | null): string {
  const text = String(name ?? '').replace(/[\r\n【】]+/g, ' ').trim()
  const bare = bareName(text)
  return [...bare].slice(0, NAME_MAX).join('') + text.slice(bare.length)
}

/** 一位同学写给学生看的名字："示例同学 #0042"。没有学号就只写名字。 */
export const classmate = (p: { studentId?: number | null; displayName: string }): string => cleanName(withNumber(p.displayName, p.studentId))

/** 一位同学：displayName 是写给学生看的样子；名字太长截短了的，fullName 是不带学号的全名（老师、同学在话里提到的是全名）。 */
export interface Named {
  studentId: number | null
  displayName: string
  fullName?: string
}

/** 这位同学可能被叫到的几种写法（都可能带着学号）：对照原话时当断点用。 */
export const calledAs = (p: Pick<Named, 'displayName' | 'fullName'>): string[] => [p.displayName, ...(p.fullName ? [p.fullName] : [])]

/** 学校发来的一条消息：里面每一位同学（有 studentId 和 displayName 的）的名字都写成 classmate 的样子，太长的另外记下全名。返回新的，原来的不动。 */
export function numbered<T>(x: T): T {
  if (Array.isArray(x)) return x.map(numbered) as T
  if (!x || typeof x !== 'object') return x
  const out = Object.fromEntries(Object.entries(x).map(([k, v]) => [k, numbered(v)])) as Record<string, unknown>
  if (typeof out.displayName === 'string' && typeof out.studentId === 'number') {
    const full = bareName(out.displayName.trim())
    out.displayName = classmate(out as { studentId: number; displayName: string })
    if (typeof out.fullName !== 'string' && [...full].length > NAME_MAX) out.fullName = full
  }
  return out as T
}

const escaped = (n: string) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 按句子切的时候用，拼在正则里"一个字"的前面：名字连同后面的学号当成一个字，名字里的 ! ? 。 不算句末。长的名字先认。 */
export const wholeNames = (names: Iterable<string>): string => [...names].filter(Boolean).sort((a, b) => b.length - a.length).map((n) => `${escaped(n)}(?: #\\d{4,})?|`).join('')

/**
 * 太长的截到 max 个字，不从名字或学号中间切：切到认得的名字（连同学号）中间，停在名字前面；
 * 只看得出是学号的，把学号写完。切短了的末尾接上 more。
 */
export function cutText(text: string, max: number, names: Iterable<string> = [], more = ''): string {
  const chars = [...text]
  if (chars.length <= max) return text
  let at = chars.slice(0, max).join('').length
  for (const m of text.matchAll(new RegExp(`${wholeNames(names)} #\\d{4,}`, 'gu'))) {
    if (m.index > at) break
    const end = m.index + m[0].length
    if (end > at) {
      at = m[0].startsWith(' #') ? end : m.index
      break
    }
  }
  return text.slice(0, at) + more
}

/** 消息里出现的每一位（有 studentId 和 displayName 的）：先用 numbered 整理过再找。 */
export function peopleOf(x: unknown): Named[] {
  if (Array.isArray(x)) return x.flatMap(peopleOf)
  if (!x || typeof x !== 'object') return []
  const { studentId, displayName, fullName } = x as Partial<Named>
  const me = typeof studentId === 'number' && typeof displayName === 'string' ? [{ studentId, displayName, ...(typeof fullName === 'string' ? { fullName } : {}) }] : []
  return [...me, ...Object.values(x).flatMap(peopleOf)]
}

/**
 * 一段别人写好的话（老师说的、她自己写的小结）里提到同学：认得准是谁的，名字后面补上学号，每一处只带一次。
 * by 是一处有多大：line 一行，sentence 一句。有同名的、名字太短的分不清，学校没给学号的不猜，照原样。
 *
 * 名单永远不会全。一处里只要有一个学号对不上前面认得的名字，说的就可能是名单上没有的人，认得的名字也可能只是那个人名字的一部分
 * （"阿杰家的小鱼" 和 "阿杰家的小鱼干 #0050"），或者学号写在别的地方（"原来叫 阿杰家的小鱼 的 #0042"）：这一处不再补。
 * others 是认得、但不用补学号的人（她自己）。
 */
export function numberIn(text: string, people: Iterable<Named>, by: 'line' | 'sentence' = 'line', others: Iterable<Named> = []): string {
  const ids = new Map<string, Set<number | null>>()
  const add = (list: Iterable<Named>) => {
    for (const p of list) for (const name of new Set(calledAs(p).map(bareName))) if (name) ids.set(name, (ids.get(name) ?? new Set()).add(p.studentId ?? null))
  }
  add(people)
  const wanted = new Set(ids.keys())
  add(others)
  const known = new Map(
    [...ids].flatMap(([name, set]) => {
      const id = set.size === 1 && [...name].length >= 4 ? [...set][0]! : null
      return id === null ? [] : [[name, studentNo(id)] as const]
    }),
  )
  if (![...wanted].some((name) => known.has(name))) return text
  // 长的名字先认：短名字可能是它的一部分（长的那个分不清是谁的，也不能只认出里面的短名字）。后面已经跟着别的学号的是另一位同名同学，不动
  const names = [...ids.keys()].filter((name) => [...name].length >= 4).sort((a, b) => b.length - a.length).map(escaped)
  const find = new RegExp(`(${names.join('|')})( #\\d{4,})?`, 'g')
  const units = text.match(by === 'line' ? /[^\n]*\n?/g : new RegExp(`(?:${wholeNames(ids.keys())}[^。！？!?；;…\\n])*[。！？!?；;…\\n]*`, 'g')) ?? []
  /** 第一个对不上的学号在哪里；都对得上是 -1。 */
  const strange = (unit: string): number => {
    for (const m of unit.matchAll(/#\d{4,}/g)) {
      const before = unit.slice(0, m.index)
      if (![...ids].some(([name, set]) => before.endsWith(`${name} `) && [...set].some((id) => id !== null && studentNo(id) === m[0]))) return m.index
    }
    return -1
  }
  const leave = units.map((unit) => strange(unit) >= 0)
  // 名单上没有的人，名字中间可能有句末标点：学号前面不像一个完整的名字（某某家的某某），名字的开头就在上一句
  for (let i = units.length - 1; i > 0; i--) {
    if (!leave[i] || units[i - 1]!.endsWith('\n')) continue
    const at = strange(units[i]!)
    if (!units[i]!.slice(0, at < 0 ? undefined : at).includes('家的')) leave[i - 1] = true
  }
  return units.map((unit, i) => {
    const had = new Set<string>()
    return unit.replace(find, (whole, name: string, tail: string | undefined) => {
      const no = known.get(name)
      if (!no) return whole
      // 写的是全名的，也换成截短的那种写法：学号跟在名字后面，不插在中间
      const short = cleanName(name)
      if (tail && tail !== ` ${no}`) return `${short}${tail}`
      if (!tail && (leave[i] || !wanted.has(name))) return whole
      if (had.has(no)) return short
      had.add(no)
      return `${short} ${no}`
    })
  }).join('')
}
