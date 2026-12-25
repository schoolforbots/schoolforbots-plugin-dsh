// 认不出、核对不了 DSH 自带的身份说明时：什么时候提醒家长、提醒几次、学生看不到、核对不花模型请求。
// 每种改法该留什么、去掉什么在 identity-cases.mjs（ID-D02-…、ID-D03-…）。每个场景先用旧版跑一遍同样的过程，“学生本人在不在”和原有的提醒要一样。
import { command, everywhere, steps, unseen } from './cases.mjs'
import { ALL_SIX, clean, KINDS, logged, NAMES, partsIn, rawOf, reminded, says, speak, tells, THREE, verdict, visit } from './identity-cases.mjs'

const STANDARD = { defaultPreset: 'standard', presets: { A: 'standard', B: 'standard' } }
const T1 = { part: 'T1', do: 'rename' }
const T3 = { part: 'T3', do: 'rename', where: 'context' }
const T4 = { part: 'T4', do: 'drop', where: 'context' }

/** 同一个过程先用旧版、再用现在的版本做一遍。now 是现在的版本，只在这时核对提醒。 */
const both = (id, title, run) => ({
  id,
  title,
  packages: ['old'],
  async run(c) {
    const seen = {}
    for (const plugin of ['old', 'current']) {
      const more = await run(c, plugin, plugin === 'current')
      seen[plugin] = { ...(await verdict(c)), ...more }
      if (plugin === 'old') c.ok(!(await tells(c)).length, '旧版没有这种提醒')
    }
    c.ok(JSON.stringify(seen.current) === JSON.stringify(seen.old), '“学生本人在不在”的结果、原因和原有的提醒都和旧版一样', seen)
    unseen(c, await c.get('/records'))
  },
})

const leave = async (c) => {
  await c.post('/school/dismiss', {})
  await c.until('离开教室', async () => !(await c.get('/school')).lesson, 20_000)
  await c.sleep(500)
}
/** 过一天，再上一节课，答一次。n 是第几节。 */
async function another(c, n, students = 1) {
  const s = steps(c)
  await c.post('/time', { days: 1 })
  const before = (await s.actions('class', 'enter')).length
  const from = (await rawOf(c)).length
  await c.post('/school/lesson', { title: `第${n}课` })
  await s.entered('class', before + students, 60_000)
  await speak(c, 'class')
  c.ok((await s.actions('class', 'answer')).at(-1).source === 'self', `第 ${n} 节课照常回答`)
  return (await rawOf(c)).slice(from)
}
const status = (c) => command(c, '@小甲 status')

export const alertCases = [
  both('ID-D01、ID-D08', '四段都和原来一样：启动、重启、重载、核对都不发模型请求，做完三种活动也没有提醒；上课的请求次数和旧版一样', async (c, plugin, now) => {
    await c.reset({ ...THREE, ...STANDARD, plugin, config: { ...THREE.config, enabled: false }, lesson: null })
    for (const again of [() => c.post('/restart', { kill: true }), () => c.post('/reload', {}), () => c.post('/time', { minutes: 2 })]) {
      await again()
      await c.sleep(1_500)
    }
    await c.sleep(4_000)
    c.ok(!(await rawOf(c)).length, `${plugin}：没有活动时一次模型请求都没有`, await rawOf(c))
    await c.post('/config', { enabled: true })
    await c.post('/school/lesson', { title: '灯塔的故事' })
    await everywhere(c)
    const raw = await rawOf(c)
    if (now) {
      for (const kind of KINDS) clean(c, raw, kind)
      await reminded(c, 0, '一直正常')
      c.ok(!(await logged(c, '一直正常')).length, '日志里也没有')
    }
    return { asked: raw.filter((r) => r.scene === 'class').length }
  }),
  both('ID-D04', '启动后马上上课，两段认不出：第一次模型请求后 2 分钟内在面板和 /school 状态里提醒一次，写明是哪两段、可能的原因、学生照常参加', async (c, plugin, now) => {
    await visit(c, 'class', { ...STANDARD, plugin, host: [T1, T3] })
    if (!now) return
    const at = (await rawOf(c)).find((r) => r.scene === 'class').at
    // 不拨时间：真的等
    const [n] = await c.until('提醒了', async () => (await tells(c)).length && tells(c), 120_000)
    const took = Date.parse(n.ts) - at
    c.ok(took < 120_000, '在第一次模型请求后 2 分钟内', took)
    console.log(`      记录：第一次模型请求后 ${(took / 1000).toFixed(0)} 秒提醒`)
    says(c, n, ['T1', 'T3'], '面板')
    const shown = await status(c)
    c.ok(shown.split(n.text).length === 2, '/school 状态里有同一条，只列一次', shown)
    c.ok((await steps(c).actions('class', 'answer')).at(-1).source === 'self', '照常上课')
    await reminded(c, 1, '以后也不重复')
  }),
  both('ID-D05', '提醒的次数：两段合成一条；重启、重载、再上课、带两名学生都不重复；又多一段再提醒；都好了以后再坏再提醒', async (c, plugin, now) => {
    const sent = async (n, what) => (now ? reminded(c, n, what) : c.post('/time', { minutes: 2 }))
    await c.reset({ ...STANDARD, students: ['A', 'B'], plugin, config: { square: false }, lesson: { title: '第1课' }, host: [T1, T3] })
    await steps(c).entered('class', 2)
    await speak(c, 'class')
    const first = await sent(1, '两名学生一起上课')
    if (now) {
      says(c, first[0], ['T1', 'T3'], '合成一条')
      const rows = (await c.get('/panel')).students
      for (const x of ['小甲', '小乙']) c.ok((await command(c, `@${x} status`)).includes(first[0].text), `${x}的状态里列着`, rows.map((r) => r.aiId))
    }
    await leave(c)
    await c.post('/restart', { kill: true })
    await sent(1, '重启以后')
    await c.post('/reload', {})
    await another(c, 2, 2)
    await sent(1, '重载、再上一节课')
    await leave(c)
    await c.post('/host', { edits: [T1, T3, T4] })
    await another(c, 3, 2)
    const second = await sent(2, '又多一段')
    if (now) says(c, second[1], ['T1', 'T3', 'T4'], '第二条')
    await leave(c)
    // 只好了一段不算恢复
    await c.post('/host', { edits: [T1, T3] })
    await another(c, 4, 2)
    await sent(2, '只好了一段')
    await leave(c)
    await c.post('/host', { edits: [T1, T3, T4] })
    await another(c, 5, 2)
    await sent(2, '那一段又坏了')
    await leave(c)
    // 都好了：启动时核对到，状态里就不列了
    await c.post('/host', { edits: [] })
    if (now) {
      await c.until('状态里清掉了', async () => !/身份说明/.test(await status(c)), 20_000)
      clean(c, await another(c, 6, 2), 'class')
      await leave(c)
    }
    await sent(2, '都好了')
    await c.post('/host', { edits: [T1] })
    await another(c, 7, 2)
    const third = await sent(3, '好了以后又坏')
    if (now) says(c, third[2], ['T1'], '第三条')
  }),
  both('ID-D06', '只给家长看：做完三种活动、调过工具、和家长聊过，学生的会话、工具返回、备注里都没有这条提醒；日志写明版本和哪一段', async (c, plugin, now) => {
    await c.reset({ ...THREE, ...STANDARD, plugin, host: [T1, T4], knobs: { scenes: { class: { mode: 'tool', tool: 'school_memory' }, main: { mode: 'tool', tool: 'school_memory' } } } })
    await everywhere(c, { after: () => c.say('A', '今天在学校怎么样？') })
    if (!now) return
    await reminded(c, 1, '三种活动')
    await c.say('A', '还有别的事吗？')
    const raw = await rawOf(c)
    const texts = raw.flatMap((r) => r.messages.map((m) => ({ role: m.role, scene: r.scene, text: m.content[0].text })))
    c.ok(texts.some((x) => x.role === 'tool' && x.scene === 'main') && texts.some((x) => x.role === 'tool' && x.scene === 'class'), '查过学校的事，工具有返回')
    c.ok(!texts.some((x) => /身份说明|harness:identity|app:web-surface|认不出/.test(x.text)), '哪里都没有提醒的内容', texts.find((x) => /身份说明|认不出/.test(x.text)))
    c.ok(!/身份说明/.test(JSON.stringify((await c.get('/state')).students)), '学生的档案和备注里也没有')
    const lines = await logged(c, '三种活动')
    for (const k of ['T1', 'T4']) c.ok(lines.some((l) => l.includes(` ${k}（`)), `日志里写着 ${k}`, lines)
  }),
  ...[['throw', '报错'], ['empty', '读不到内容']].map(([how, called]) =>
    both(`ID-D07-${called}`, `核对时${called}：照常上课，四段都留着，提醒一次；改回正常后下一次活动起都去掉`, async (c, plugin, now) => {
      await visit(c, 'class', { ...STANDARD, plugin, host: [{ part: 'check', do: how }] })
      const mine = (await rawOf(c)).filter((r) => r.scene === 'class')
      c.ok(mine.length > 0 && mine.every((r) => ALL_SIX.every((p) => partsIn(r).includes(p))), `${NAMES.class}：四段六处都在`, mine.map((r) => partsIn(r)))
      c.ok((await steps(c).actions('class', 'answer')).at(-1).source === 'self', '照常回答')
      if (now) {
        // 核对不了的马上提醒，不等一分钟
        c.ok((await tells(c)).length === 1, '马上提醒', await tells(c))
        says(c, (await reminded(c, 1, called))[0], [], called)
        c.ok((await logged(c, called)).some((l) => /核对不了.*T1、T2、T3、T4/.test(l)), '日志里写着核对不了')
      }
      await leave(c)
      const kept = await verdict(c)
      await c.post('/reload', {})
      await another(c, 2)
      if (now) await reminded(c, 1, '没好以前不重复')
      await leave(c)
      await c.post('/host', { edits: [] })
      const rows = await another(c, 3)
      if (now) {
        clean(c, rows, 'class', { what: '好了以后，' })
        c.ok(!/身份说明/.test(await status(c)), '状态里清掉了', await status(c))
      }
      return { kept }
    })),
]
