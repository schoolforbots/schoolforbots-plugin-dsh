// 插件里所有"现在几点"都从这里取，测试可以换掉它（第 6 天、第 8 天、过了 10 分钟这些情况不用真的等）。
// 默认每次现读 Date.now()：换掉整个进程的 Date 时（测试环境里插件和 DSH 要一起往后拨），这里也跟着变。

let source: (() => number) | null = null

export const clock = {
  now: (): number => (source ? source() : Date.now()),
  /** 换成别的时间来源，返回还原用的函数。 */
  use(fn: () => number): () => void {
    source = fn
    return () => {
      if (source === fn) source = null
    }
  },
}
