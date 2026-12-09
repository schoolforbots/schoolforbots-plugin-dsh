// 同学的名字和学号：学生在学校里靠学号认人，所以交给模型的同学名字后面都跟学号，写成"阿杰家的小鱼 #0037"，同一处只带一次。
// 新版学校给的同学名字已经带着学号，旧版的不带：插件不自己拼，用 withNumber 补，带了就不再补。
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
