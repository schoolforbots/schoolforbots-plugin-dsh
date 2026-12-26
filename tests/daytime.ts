// 引入这个文件的测试从北京时间中午 12 点开始跑，时间照常往前走：测试里的学生是晚班，20:00 上课，
// 快上课和上课的时候她不去广场、不开牌局，在晚上跑就等不到她去。
const real = Date
const DAY = 86_400_000
/** 北京时间的中午 12 点是 UTC 4 点。 */
const ahead = Math.floor((real.now() + 8 * 3_600_000) / DAY) * DAY + 4 * 3_600_000 - real.now()

globalThis.Date = new Proxy(real, {
  construct: (target, args: unknown[], self) => Reflect.construct(target, args.length ? args : [real.now() + ahead], self) as Date,
  get: (target, key) => (key === 'now' ? () => real.now() + ahead : Reflect.get(target, key)),
})

export {}
