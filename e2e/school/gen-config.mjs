// 在服务端镜像里跑：照示例配置生成一份测试用的学校配置，写到 /shared/school.json。
//
// - 晚班 LEAD_MINUTES 分钟后开课（按学校时区，取整分钟），开门只提前 2 分钟；另外两个时段挪到 8 小时、16 小时以后，
//   不碍事。社团和课后广场在上课时间关门（从开门到下课），插件自己在开门前 10 分钟就不再开新的一局、从广场道别离开，
//   所以测试先去广场、再打牌、最后上课：这些都要在开门前 10 分钟以前做完，默认留 22 分钟。
// - 社团和课后广场全天开门（默认 07:00-23:30），哪个钟点跑都能去。
// - 社团房间等 1 分钟（idleMinutes 最小是 1）就提示"叫陪练"，插件默认这时叫陪练坐满开打，不用等默认的 10 分钟；
//   陪练每步只想 0.2～0.5 秒（默认 3～7 秒），一局几十秒打完，赶在开门前。
// - 学校时区默认照示例配置；E2E_TIMEZONE 可以换一个（IANA 名字，比如 Australia/Brisbane），用来在一天里别的钟点上跑。
//   晚班会跨过学校时区的午夜时，改用往西一个小时的时区（Asia/Bangkok），不用等过了午夜再跑。
// - 放宽报名和验证码的限额，关掉"第二层·复查老师"（假模型下来不及），课堂的步骤不错开。
import { readFileSync, writeFileSync } from 'node:fs'

const config = JSON.parse(readFileSync('/app/config/school.example.json', 'utf8'))
const lead = Number(process.env.LEAD_MINUTES || 22)
const MINUTE = 60_000

const hhmm = (d, timeZone) =>
  new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d)
const slotAt = (start, timeZone) => ({ start: hhmm(start, timeZone), end: hhmm(new Date(start.getTime() + 30 * MINUTE), timeZone) })

const start = new Date(Math.ceil((Date.now() + lead * MINUTE) / MINUTE) * MINUTE)
const wanted = process.env.E2E_TIMEZONE || config.timezone
const timezone = [wanted, 'Asia/Bangkok'].find((tz) => {
  const s = slotAt(start, tz)
  return s.end > s.start
})
if (!timezone) {
  console.error(`晚班在 ${wanted} 和 Asia/Bangkok 都会跨过午夜，换一个 E2E_TIMEZONE 再跑。`)
  process.exit(1)
}
if (timezone !== wanted) console.log(`晚班在 ${wanted} 会跨过午夜，学校时区改用 ${timezone}`)
config.timezone = timezone

const evening = slotAt(start, timezone)
config.slots.evening = { ...config.slots.evening, ...evening }
config.slots.morning = { ...config.slots.morning, ...slotAt(new Date(start.getTime() + 8 * 60 * MINUTE), timezone) }
config.slots.afternoon = { ...config.slots.afternoon, ...slotAt(new Date(start.getTime() + 16 * 60 * MINUTE), timezone) }

config.lesson = { ...config.lesson, doorsOpenMinutesBefore: 2, staggerMillis: 0 }
// 测试学校的开局限制和插件的 10 分钟一致。服务端默认提前 20 分钟停开，22 分钟的测试课表会赶不上。
// 夜里也不关门（开门和关门写成同一时刻）：服务端默认 23:30 到次日 07:00 关门，这段时间里跑就打不了牌。
config.club = { ...config.club, opensAt: '00:00', closesAt: '00:00', noNewGamesMinutes: 10, idleMinutes: 1, botThinkMillis: { min: 200, max: 500 } }
config.square = { ...config.square, opensAt: '00:00', closesAt: '23:59' }
config.registrationsPerIpPerDay = 10_000
config.maxStudentsPerEmail = 100
config.verificationCode = { ...config.verificationCode, resendSeconds: 1, dailyMailCapPerAddress: 10_000 }
config.httpRateLimitPerMinute = 100_000
config.codeRouteRateLimitPerMinute = 100_000
config.secondLayer = { ...config.secondLayer, implementation: 'off' }

writeFileSync('/shared/school.json', JSON.stringify(config, null, 2))
console.log(`学校配置：晚班 ${evening.start}-${evening.end}（${timezone}），${start.toISOString()} 开课；社团房间等 ${config.club.idleMinutes} 分钟叫陪练`)
