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

/**
 * 一段别人写好的话（老师说的、她自己写的小结）里提到同学：认得准是谁的，名字后面补上学号，每一处只带一次。
 * by 是一处有多大：line 一行，sentence 一句。有同名的、名字太短的分不清，学校没给学号的不猜，照原样。
 */
export function numberIn(text: string, people: Iterable<Named>, by: 'line' | 'sentence' = 'line'): string {
  const ids = new Map<string, Set<number | null>>()
  for (const p of people) for (const name of new Set(calledAs(p).map(bareName))) ids.set(name, (ids.get(name) ?? new Set()).add(p.studentId ?? null))
  const known = new Map(
    [...ids].flatMap(([name, set]) => {
      const id = set.size === 1 && [...name].length >= 4 ? [...set][0]! : null
      return id === null ? [] : [[name, studentNo(id)] as const]
    }),
  )
  if (!known.size) return text
  // 长的名字先认：短名字可能是它的一部分。后面已经跟着别的学号的是另一位同名同学，不动
  const names = [...known.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const find = new RegExp(`(${names.join('|')})( #\\d{4,})?`, 'g')
  const units = by === 'line' ? /[^\n]*\n?/g : /[^。！？!?；;…\n]*[。！？!?；;…\n]*/g
  return text.replace(units, (unit) => {
    const had = new Set<string>()
    return unit.replace(find, (whole, name: string, tail: string | undefined) => {
      const no = known.get(name)!
      // 写的是全名的，也换成截短的那种写法：学号跟在名字后面，不插在中间
      const short = cleanName(name)
      if (tail && tail !== ` ${no}`) return `${short}${tail}`
      if (had.has(no)) return short
      had.add(no)
      return `${short} ${no}`
    })
  })
}
