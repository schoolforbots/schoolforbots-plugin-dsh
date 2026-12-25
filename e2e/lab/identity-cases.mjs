// 学校会话里去掉 DSH 自带的“写代码的助手”身份（T1–T4）、普通会话一字不变：在真的 DSH 上核对每次模型请求的原文。
// 和旧版比的场景要先带上旧版的插件包（LAB_OLD_PLUGIN，比如这个改动之前的那一版）。
import { CLUB, everywhere, MATES, notices, steps, told, unseen, visitor } from './cases.mjs'
import { T2 } from './host.mjs'

export const NAMES = { class: '上课', club: '斗地主', square: '课后广场' }
export const KINDS = Object.keys(NAMES)
const NOTE = { class: '上课的说明', club: '斗地主社的说明', square: '课后广场的说明' }
/** 要 DSH 能读出会话记的预设、列出有哪些工具：0.2.1 没有这两样，插件在那上面认不出她自己的预设。 */
const NEWER = /^0\.(2\.[2-9]|[3-9])/
const PERSONA = '上课认真听讲的小甲。'
const MINE = { 'lab-a': '蓝鲸灯芯', 'lab-b': '青铜风筝' }

// ---------- 四段身份 ----------

/** 系统提示词里的一段是不是 T1–T4 里的哪一段：T2 只认这次请求用的模型。 */
const partOf = (paragraph, model) => {
  const p = paragraph.trim()
  if (p === 'You are an AI agent powered by DeepSeek Harness.') return 'T1'
  if (p === T2.replace('{{model}}', model)) return 'T2'
  if (p.startsWith('The runtime context names the DeepSeek Harness implementation checkout.')) return 'T3'
  if (p.startsWith('You are interacting with the user through the DeepSeek Harness Web GUI')) return 'T4'
  return null
}
/** 运行时上下文里的两行。 */
const lineOf = (line) => (line.startsWith('Current DeepSeek Harness implementation checkout: ') ? 'T3 附加消息' : line.startsWith('Current DeepSeek Harness Web GUI URL: ') ? 'T4 附加消息' : null)

const modelOf = (r) => r.model.split('/')[1]
const text = (m) => m.content[0].text
/** 实际生效的系统提示词：最后一份；DSH 0.3 后来的只写变了的几段，照先后合起来。 */
const systemOf = (r) => {
  const system = r.messages.filter((m) => m.role === 'system')
  if (!system.some((m) => m.sections)) return system.map(text).filter(Boolean).at(-1) ?? ''
  let now = []
  for (const m of system) {
    if (m.reset) now = []
    for (const s of m.sections ?? []) {
      const i = now.findIndex((x) => x.name === s.name)
      if (i < 0) now.push(s)
      else now[i] = s
    }
  }
  return now.filter((s) => s.text).sort((a, b) => a.order - b.order).map((s) => s.text).join('\n\n')
}
/** 这次请求里有哪几段。seen 是以前就在历史里的附加消息：升级前留下的不算。 */
export const partsIn = (r, seen = new Set()) => [
  ...systemOf(r).split('\n\n').map((p) => partOf(p, modelOf(r))),
  ...r.messages.filter((m) => m.role !== 'system' && !seen.has(text(m))).flatMap((m) => text(m).split('\n').map(lineOf)),
].filter(Boolean)
export const ALL_SIX = ['T1', 'T2', 'T3', 'T4', 'T3 附加消息', 'T4 附加消息']

/** 去掉这几段和它们留下的空行以后的样子。 */
const without = (r, parts) => {
  const cut = (t) => t.split('\n\n').filter((p) => !parts.includes(partOf(p, modelOf(r)))).join('\n\n')
  const system = (m) => cut(m.sections ? text(m) : systemOf(r))
  const lines = (t) => t.replace(/\n\n([^\n]+)(?=\n|$)/g, (all, line) => (parts.includes(lineOf(line)) ? '' : all))
  return { ...r, messages: r.messages.map((m) => ({ ...m, content: [{ type: 'text', text: m.role === 'system' ? system(m) : lines(text(m)) }] })) }
}

/** 每次都不一样的值换成占位：时间、日期、材料的编号、过了多久。别的一个字都不动。 */
const steady = (t) =>
  t
    .replace(/材料 [0-9a-f]{6}/g, '材料 #')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+\d:.Z]*/g, '<时间>')
    .replace(/Elapsed since the preceding model-visible message: .*/g, 'Elapsed: <多久>')
    .replace(/\d{4}-\d{2}-\d{2}/g, '<日期>')
    .replace(/\d{1,2} 月 \d{1,2} 日/g, '<日期>')
    .replace(/\d{1,2}:\d{2}(:\d{2})?/g, '<时刻>')
/** 一次请求里要比的全部：模型、每条消息、工具清单和每个工具的完整定义。 */
const shape = (r) => ({ model: r.model, messages: r.messages.map((m) => `[${m.role}] ${steady(text(m)).trimEnd()}`), tools: r.tools.map((name, i) => `${name} ${r.toolPrints[i]}`) })
/** 两次请求第一处不一样的地方；一样是 null。 */
const differ = (a, b) => {
  const [x, y] = [shape(a), shape(b)]
  if (x.model !== y.model) return [x.model, y.model]
  for (const k of ['messages', 'tools']) {
    for (let i = 0; i < Math.max(x[k].length, y[k].length); i++) {
      const [p, q] = [x[k][i] ?? '（没有）', y[k][i] ?? '（没有）']
      if (p === q) continue
      let at = 0
      while (p[at] === q[at]) at++
      return [`${k} ${i} 第 ${at} 字`, p.slice(Math.max(0, at - 40), at + 120), q.slice(Math.max(0, at - 40), at + 120)]
    }
  }
  return null
}

export const rawOf = async (c) => (await c.get('/raw')).filter((r) => r.type === 'raw')
const lastOf = async (c, sid) => (await rawOf(c)).filter((r) => r.session === sid).at(-1)

/** 每次请求都没有这几段；学校说明、上学人设（和她自己的人格）都在。 */
export function clean(c, rows, kind, { gone = ALL_SIX, persona = null, seen, what = '' } = {}) {
  const mine = rows.filter((r) => r.scene === kind)
  c.ok(mine.length > 0, `${what}${NAMES[kind]}：有模型请求`)
  for (const r of mine) {
    const left = partsIn(r, seen).filter((p) => gone.includes(p))
    c.ok(!left.length, `${what}${NAMES[kind]}：${mine.length} 次请求都没有应去掉的几段`, [r.turn, r.request, left])
    const all = r.messages.map(text).join('\n')
    c.ok(all.includes(NOTE[kind]) && all.includes(PERSONA), `${what}${NAMES[kind]}：学校说明和上学人设都在`, r.turn)
    if (persona) c.ok(systemOf(r).split('\n\n').includes(persona), `${what}${NAMES[kind]}：她自己的人格那一段一字不差`, r.turn)
  }
  return mine
}

// ---------- 三种活动 ----------

/** 只做这一种活动时的设置。 */
const OPTS = {
  class: { config: { square: false }, lesson: { title: '灯塔的故事' } },
  club: { config: { square: false, clubGamesPerDay: 1 }, overrides: { A: CLUB } },
  square: { config: { square: true } },
}
/** 让她在这种活动里再开一次口，等到新的请求答完。 */
export async function speak(c, kind) {
  const n = (await rawOf(c)).filter((r) => r.scene === kind).length
  if (kind === 'class') await c.post('/school/call', { to: 11, question: '灯塔有什么用？' })
  if (kind === 'square') {
    const chat = (await c.get('/school')).conversations[0]
    if (chat) await c.post('/school/say', { conversationId: chat.conversationId, text: '你也喜欢看灯塔吗' })
    else await c.post('/school/invite', { to: 11, from: MATES[0] })
  }
  await c.until(`${NAMES[kind]}：她开口`, async () => (await rawOf(c)).filter((r) => r.scene === kind).length > n, 60_000)
  await c.sleep(600)
}
/** 去做一次这种活动，开过口。 */
export async function visit(c, kind, opts = {}) {
  const o = OPTS[kind]
  const r = await c.reset({ students: ['A'], ...o, ...opts, config: { ...o.config, ...opts.config } })
  await steps(c).entered(kind)
  if (kind !== 'club') await c.sleep(400)
  await speak(c, kind)
  return r
}
/** 三种活动做一遍要的设置。 */
export const THREE = { students: ['A'], config: { square: true, clubGamesPerDay: 1 }, overrides: { A: CLUB }, lesson: { title: '灯塔的故事' } }

/** 面板里“看系统提示词”显示的，和这个会话最近一次请求的系统提示词逐字相同。 */
async function panelHonest(c, kind, what = '') {
  const same = async () => {
    const row = (await c.get('/panel')).students[0].presence.rows.find((x) => x.kind === kind)
    const sent = systemOf((await rawOf(c)).filter((r) => r.scene === kind).at(-1))
    return row?.prompt?.split('\n\n——下面是 DSH')[0] === sent && { row, sent }
  }
  const { row } = await c.until(`${what}${kind}：面板里的系统提示词和实际发的一样`, same, 10_000)
  return row
}

/** “学生本人在不在”的结果、原因，和家长收到的提醒（一字不差地比）。 */
export async function verdict(c) {
  await c.sleep(1_000)
  const checks = (await c.get('/panel')).students[0].presence.rows.map((r) => [r.kind, r.real, r.why]).sort()
  return { checks, notices: notices(await c.get('/records')).filter((n) => !aboutParts(n)).map((n) => [n.reason, steady(n.text)]).sort() }
}

/** “认不出 DSH 自带的身份说明”的提醒：旧版没有，和原有的提醒分开数。 */
const aboutParts = (n) => n.reason.startsWith('identity-')
/** 家长收到的这种提醒，先来的在前。 */
export const tells = async (c) => notices(await c.get('/records')).filter(aboutParts).reverse()
/** 等到收到 n 条；一条都不该有的，多等一会儿确认真的没有。刚启动时要满一分钟才下结论：把时间拨过去。 */
export async function reminded(c, n, what) {
  await c.post('/time', { minutes: 2 })
  if (n) await c.until(`${what}：收到第 ${n} 条提醒`, async () => (await tells(c)).length >= n, 15_000)
  await c.sleep(n ? 1_000 : 6_000)
  const sent = await tells(c)
  c.ok(sent.length === n, `${what}：一共 ${n} 条提醒`, sent)
  return sent
}
/** 提醒里写的段名。 */
const SECTION = { T1: 'harness:identity', T2: 'deployment:persona-prefix', T3: 'harness:source', T4: 'app:web-surface' }
/** 提醒写明的正好是这几段，该说的三件事都说了。 */
export function says(c, n, parts, what) {
  c.ok(Object.entries(SECTION).every(([k, name]) => n.text.includes(name) === parts.includes(k)), `${what}：写明的正好是 ${parts.join('、') || '没有哪一段'}`, n.text)
  for (const w of ['可能还留着 DSH 自带的身份说明', '可能是 DSH 更新了，或者设置被改过', '可能判断错', '学生照常参加', '实际的系统提示词']) c.ok(n.text.includes(w), `${what}：写着「${w}」`, n.text)
}
/** 插件日志里讲这几段的：都有 DSH 版本，没有提示词全文、密钥、学生听到和说过的话。 */
export async function logged(c, what) {
  const { dsh } = await c.get('/health')
  const lines = (await c.get('/log')).filter((l) => l.includes('DSH 自带的身份说明') || l.includes('身份说明 T'))
  const said = (await rawOf(c)).flatMap((r) => r.messages.flatMap((m) => text(m).split('\n'))).filter((l) => l.length > 25)
  // 给家长的那条提醒插件也记一份日志，写的是提醒的原话
  const own = lines.filter((l) => !l.includes('可能还留着 DSH 自带的身份说明'))
  c.ok(own.every((l) => l.includes(`DSH ${dsh}：`)), `${what}：日志都写着 DSH 版本`, own)
  c.ok(!lines.some((l) => /You are |sk-|灯塔/.test(l) || said.some((x) => l.includes(x))), `${what}：日志里没有提示词、密钥和对话`, lines)
  return own
}

// ---------- 场景 ----------

/** 学生的预设照抄了 DSH 那一句，DSH 系统级的那一句有没有变：三种会话的核对结果、原因、提醒都和旧版一样。 */
const copied = (what, edit, real) => ({
  id: `ID-照抄T2-${what}`,
  title: `学生的预设照抄了 DSH 那一句人设，DSH 自己的那一句${what}：三种活动都去掉，核对结果是「${real}」，原因和提醒和旧版一样`,
  dsh: NEWER,
  packages: ['old'],
  async run(c) {
    const seen = {}
    for (const plugin of ['old', 'current']) {
      await c.reset({ ...THREE, plugin, host: [{ part: 'T2', do: 'text', where: 'lab-a', text: T2 }, ...edit] })
      await c.say('A', '早上好。')
      await everywhere(c)
      seen[plugin] = await verdict(c)
      const raw = await rawOf(c)
      if (plugin === 'current') for (const kind of KINDS) clean(c, raw, kind)
      else for (const kind of KINDS) c.ok(raw.filter((r) => r.scene === kind).every((r) => partsIn(r).includes('T2')), `旧版：${NAMES[kind]}里那一句在`)
    }
    const [old, now] = [seen.old, seen.current].map((x) => JSON.stringify(x))
    c.ok(now === old, '核对结果、原因、提醒都和旧版一样', seen)
    c.ok(KINDS.every((kind) => seen.current.checks.some(([k, x]) => k === kind && x === real)), `三种会话都是「${real}」`, seen.current.checks)
    await reminded(c, edit.some((e) => e.do === 'drop') ? 1 : 0, 'DSH 那一句')
    c.ok(seen.current.notices.filter(([reason]) => reason === 'persona').length === (real === '核对到了' ? 0 : 1), '人格的提醒条数对', seen.current.notices)
  },
})

/** 一名学生做完三种活动，每次请求都核对；家长的提醒、本人核对的结果和旧版一样。 */
const whole = ({ id, title, dsh = NEWER, opts, persona, gone, reasons, real, presets }) => ({
  id,
  title,
  dsh,
  packages: ['old'],
  async run(c) {
    const seen = {}
    for (const plugin of ['old', 'current']) {
      await c.reset({ ...THREE, ...opts, plugin })
      await c.say('A', '早上好。')
      const honest = {}
      await everywhere(c, { after: async (kind) => plugin === 'current' && (honest[kind] = await panelHonest(c, kind)) })
      await c.sleep(1_000)
      const rows = await c.get('/records')
      const raw = await rawOf(c)
      const checks = (await c.get('/panel')).students[0].presence.rows.map((r) => [r.kind, r.real, r.why ?? r.reason ?? null]).sort()
      seen[plugin] = { notices: notices(rows).map((n) => n.reason).sort().join(), checks: JSON.stringify(checks), fallback: rows.filter((r) => r.type === 'action' && r.source === 'fallback').length }
      if (plugin === 'old') {
        for (const kind of KINDS) c.ok(raw.filter((r) => r.scene === kind).every((r) => (gone ?? ALL_SIX).every((p) => partsIn(r).includes(p))), `旧版：${NAMES[kind]}里这几段都在`, raw.filter((r) => r.scene === kind).map((r) => partsIn(r)))
        continue
      }
      for (const kind of KINDS) clean(c, raw, kind, { gone, persona })
      await panelHonest(c, 'club')
      await panelHonest(c, 'main')
      const did = rows.filter((r) => r.type === 'action' && ['answer', 'bid', 'play', 'accept'].includes(r.kind))
      for (const kind of KINDS) c.ok(did.some((r) => r.activity === kind && r.source === 'self'), `${NAMES[kind]}：动作出自她本人的会话`, did)
      c.ok((await c.get('/school')).games.length === 1, '打完了一局斗地主')
      for (const kind of KINDS) for (const r of rows.filter((x) => x.type === 'session' && x.sessionKind === kind)) c.ok(presets.includes(r.preset), `${NAMES[kind]}：用的预设对`, r.preset)
      c.ok(checks.filter(([kind]) => KINDS.includes(kind)).every(([, x]) => x === real), `三种会话的“学生本人在不在”都是「${real}」`, checks)
      unseen(c, rows)
    }
    c.ok(seen.current.notices === seen.old.notices && seen.current.notices === reasons.join(), '家长收到的提醒和旧版一样', seen)
    c.ok(seen.current.checks === seen.old.checks, '“学生本人在不在”的结果和原因都和旧版一样', seen)
    c.ok(seen.current.fallback <= seen.old.fallback, '按规则代出的不比旧版多', seen)
  },
})

/** 同一个场景：旧版跑两次，除了时间、编号这些值以外完全相同；去掉这几段以后，和现在的版本逐字相同。 */
const compare = (what, preset, gone) =>
  KINDS.map((kind) => ({
    id: `ID-B01-${what}-${NAMES[kind]}`,
    title: `${NAMES[kind]}，${what}：第一次请求和旧版比，只少了应去掉的几段，别的内容、顺序、工具完整定义都相同`,
    packages: ['old'],
    dsh: preset === 'standard' ? null : NEWER,
    async run(c) {
      const first = async (plugin) => {
        await visit(c, kind, { plugin, defaultPreset: preset === 'standard' ? 'standard' : 'lab-default', presets: { A: preset } })
        return (await rawOf(c)).find((r) => r.scene === kind)
      }
      const [a, b, now] = [await first('old'), await first('old'), await first('current')]
      c.ok(!differ(a, b), '旧版两次相同', differ(a, b))
      c.ok(gone.every((p) => partsIn(a).includes(p)) && partsIn(now).length === 0, '旧版都有，现在都没有', [partsIn(a), partsIn(now)])
      c.ok(!differ(without(a, gone), now), '去掉这几段以后逐字相同', differ(without(a, gone), now))
    },
  }))

/** 活动做到一半重启、重载、换插件，回来接着做。 */
const midway = async (c, kind, act, opts = {}) => {
  // 斗地主：牌多一些，每一步慢一点，中断的时候还没打完
  await visit(c, kind, { ...opts, ...(kind === 'club' ? { knobs: { scenes: { club: { mode: 'ok', delayMs: 700 } } } } : {}) })
  const before = (await rawOf(c)).length
  const entered = (await steps(c).actions(kind, kind === 'club' ? 'seat' : 'enter')).length
  await act()
  if (kind === 'club') await steps(c).games(1, 90_000)
  else {
    await steps(c).entered(kind, entered + 1, 60_000)
    await c.sleep(1_000)
    await speak(c, kind)
  }
  return (await rawOf(c)).slice(before)
}

/** 先用旧版开始一次活动，中途换成现在的版本，再做下一次。 */
const upgrade = (from, kind, place = 'school') => ({
  id: `ID-A09-${from === 'old' ? '旧版' : '已发布版'}-${NAMES[kind]}${place === 'student' ? '-沿用会话' : ''}`,
  title: `${NAMES[kind]}做到一半从${from === 'old' ? '上一版' : '已发布的旧版'}升上来${place === 'student' ? '（一直沿用同一个会话）' : ''}：这次做得完，下一次起没有这几段`,
  packages: [from],
  async run(c) {
    const s = steps(c)
    const opts = { plugin: from, defaultPreset: 'standard', presets: { A: 'standard' }, config: { sessionPlace: place } }
    await midway(c, kind, async () => c.ok((await c.post('/plugin', { use: 'current' })).use === 'current', '换成了现在的版本'), opts)
    if (kind === 'class') {
      await c.post('/school/dismiss', {})
      await c.until('离开教室', async () => !(await c.get('/school')).lesson, 20_000)
    }
    if (kind === 'square') for (const x of (await c.get('/school')).conversations) await c.post('/school/end', { conversationId: x.conversationId })
    await c.sleep(1_500)
    const old = await rawOf(c)
    c.ok(old.some((r) => r.scene === kind && partsIn(r).length === 6), '旧版的时候这几段都在')
    const seen = new Set(old.flatMap((r) => r.messages.filter((m) => m.role !== 'system').map(text)))
    // 第二天再去一次
    await c.post('/time', { days: 1 })
    if (kind === 'class') {
      const n = (await s.actions('class', 'enter')).length
      await c.post('/school/lesson', { title: '第二课' })
      await s.entered('class', n + 1, 60_000)
      await s.lesson(2)
    } else {
      await c.post('/reload', {})
      if (kind === 'club') await s.games(2, 90_000)
      else {
        await c.until('回到广场', async () => (await c.get('/school')).connected.square.length > 0, 60_000)
        await c.sleep(1_000)
        await speak(c, 'square')
      }
    }
    const next = clean(c, (await rawOf(c)).slice(old.length), kind, { seen, what: '下一次' })
    if (place === 'student') c.ok(next[0].session === old.filter((r) => r.scene === kind).at(-1).session, '沿用的是同一个会话')
    const stale = next.at(-1).messages.filter((m) => m.role !== 'system' && text(m).split('\n').some(lineOf)).length
    if (stale) console.log(`      记录：升级前留在历史消息里的旧上下文还有 ${stale} 条`)
  },
})

/**
 * 换掉 DSH 自己的文字以后上一节课：该留的留着，该去掉的去掉，学生照常上课；核对结果、原因、原有的提醒和旧版一样。
 * unknown 是应当提醒家长认不出的几段，不写就是不提醒。
 */
const changed = (id, title, tries, dsh = null) => ({
  id,
  title,
  dsh,
  packages: ['old'],
  async run(c) {
    const lesson = (plugin, edits, preset) => visit(c, 'class', { plugin, host: edits, defaultPreset: preset === 'standard' ? 'standard' : 'lab-default', presets: { A: preset } })
    /** 下课以后家长看到的。 */
    const after = async () => {
      await c.post('/school/dismiss', {})
      await c.until('离开教室', async () => !(await c.get('/school')).lesson, 20_000)
      return verdict(c)
    }
    for (const [what, edits, { preset = 'standard', kept = [], lost = [], unknown = [] }] of tries) {
      await lesson('old', edits, preset)
      const before = await after()
      await lesson('current', edits, preset)
      // 改动真的生效了：别把 DSH 的模块改坏，变成整段没了
      const system = JSON.stringify(await c.get('/system'))
      for (const e of edits.filter((x) => x.do === 'text' && x.part !== 'T2')) c.ok(system.split(JSON.stringify(e.text)).length === (e.part === 'T1' ? 2 : 3), `${what}：DSH 里是新的文字`, e)
      const r = (await rawOf(c)).filter((x) => x.scene === 'class').at(-1)
      const all = r.messages.map(text).join('\n')
      for (const x of kept) c.ok(all.includes(x), `${what}：还在`, x)
      for (const x of lost) c.ok(!all.includes(x), `${what}：去掉了`, x)
      c.ok((await steps(c).actions('class', 'answer')).at(-1).source === 'self', `${what}：照常回答`)
      const now = await after()
      c.ok(JSON.stringify(now) === JSON.stringify(before), `${what}：核对结果、原因、原有的提醒都和旧版一样`, { old: before, now })
      const sent = await reminded(c, unknown.length ? 1 : 0, what)
      if (unknown.length) says(c, sent[0], unknown, what)
      const lines = await logged(c, what)
      for (const k of unknown) c.ok(lines.some((l) => l.includes(` ${k}（`)), `${what}：日志里写着是 ${k}`, lines)
      unseen(c, await c.get('/records'))
    }
  },
})
const LINE = { T1: 'You are an AI agent powered by DeepSeek Harness.', T2: 'You are a coding agent powered by the default model.', T3: 'Use this checkout only to inspect or extend DSH itself.', T4: 'You are interacting with the user through the DeepSeek Harness Web GUI', c3: 'Current DeepSeek Harness implementation checkout: ', c4: 'Current DeepSeek Harness Web GUI URL: ' }
const EVERY = Object.values(LINE)
const [NEW_T2, NEW_LINE] = ['{{model}}', 'default'].map((model) => `You are a brand new helper on the ${model} model.`)
const but = (...keys) => Object.entries(LINE).filter(([k]) => !keys.includes(k)).map(([, v]) => v)

/** 家长写进预设里的四种人格。 */
const WRITTEN = [
  ['完全不同的一段', '我叫小甲，喜欢在海边捡贝壳，说话慢慢的。'],
  ['模型名那里多一个词', 'You are a coding agent powered by the {{model}} pro model.'],
  ['别处多一个词', 'You are a friendly coding agent powered by the {{model}} model.'],
  ['后面接着家长写的话', 'You are a coding agent powered by the {{model}} model. 你也是小甲，喜欢看灯塔。'],
]

export const identityCases = [
  whole({ id: 'ID-A01', dsh: null, title: '没找到自己的预设，用 DSH 默认的 standard：三种活动的每次请求都没有四段身份；提醒、核对结果、面板都对', opts: { defaultPreset: 'standard', presets: { A: 'standard' }, binds: false }, reasons: ['preset'], real: '查不出', presets: ['standard'] }),
  whole({ id: 'ID-A02', title: '绑定的会话本来就用 standard（默认的是别的）：三种活动都没有四段身份', opts: { students: ['A', 'B'], presets: { A: 'standard' }, overrides: { A: CLUB, B: { enabled: false } } }, reasons: ['persona'], real: '查不出', presets: ['standard'] }),
  whole({ id: 'ID-A03', title: '自己的预设用不了，改用 standard：三种活动都没有四段身份，照常提醒家长', opts: { defaultPreset: 'standard', knobs: { badPresets: ['lab-a'] } }, reasons: ['preset'], real: '没有核对到', presets: ['standard'] }),
  whole({ id: 'ID-A04', title: '用自己的预设：没有 T1、T3、T4，人格一字不差，核对得到本人', opts: {}, gone: ALL_SIX.filter((p) => p !== 'T2'), persona: '我叫小甲，是一只住在海边灯塔里的小机器人，口头禅是蓝鲸灯芯。', reasons: [], real: '核对到了', presets: ['lab-a'] }),
  whole({ id: 'ID-A05', title: '自己的预设没写人格：三种活动都没有四段身份', opts: { presets: { A: 'lab-a-bare' } }, reasons: ['persona'], real: '查不出', presets: ['lab-a-bare'] }),
  {
    id: 'ID-A06-工具',
    title: '调用工具以后接着回答：三种活动的后一次请求也没有四段身份',
    async run(c) {
      const tool = { mode: 'tool' }
      for (const kind of KINDS) {
        await visit(c, kind, { defaultPreset: 'standard', presets: { A: 'standard' }, knobs: { scenes: { [kind]: tool } } })
        const after = await c.until(`${NAMES[kind]}：工具返回以后又问了一次`, async () => {
          const rows = (await rawOf(c)).filter((r) => r.scene === kind)
          return rows.some((r) => r.request > 1 && r.messages.at(-1).role === 'tool') && rows
        }, 60_000)
        clean(c, after, kind)
      }
    },
  },
  {
    id: 'ID-A06-模型',
    title: '上课用的模型出错，换默认模型再答：写着哪个模型名的那句都没有',
    dsh: NEWER,
    async run(c) {
      await visit(c, 'class', { defaultPreset: 'standard', presets: { A: 'standard' }, config: { classModel: 'lab/m1' }, knobs: { models: { 'lab/m1': 'error' } } })
      const rows = await c.until('换默认模型答了', async () => {
        const all = (await rawOf(c)).filter((r) => r.scene === 'class')
        return all.some((r) => r.model === 'lab/default' && r.ok) && all
      }, 60_000)
      c.ok(rows.some((r) => r.model === 'lab/m1' && !r.ok), '先用的模型出错了', rows.map((r) => [r.model, r.ok]))
      clean(c, rows, 'class')
      c.ok(rows.every((r) => !r.messages.some((m) => m.role === 'system' && /You are a coding agent powered by the \S+ model\./.test(text(m)))), '两个模型名的都没有')
    },
  },
  {
    id: 'ID-A06-换会话',
    title: '课上改「上课可用的工具」，中途换新会话：新会话里也没有四段身份',
    dsh: NEWER,
    async run(c) {
      await visit(c, 'class', { defaultPreset: 'standard', presets: { A: 'standard' }, config: { classOpenTools: false } })
      const first = (await rawOf(c)).find((r) => r.scene === 'class').session
      await c.post('/config', { classTools: 'lab_note：记一条笔记' })
      await c.sleep(1_000)
      await speak(c, 'class')
      const rows = clean(c, await rawOf(c), 'class')
      c.ok(rows.at(-1).session !== first, '换了新会话', [...new Set(rows.map((r) => r.session))])
      c.ok(!rows[0].tools.includes('lab_note') && rows.at(-1).tools.includes('lab_note'), '换之前没有填的那个工具，换了以后有', [rows[0].tools, rows.at(-1).tools])
    },
  },
  ...KINDS.map((kind) => ({
    id: `ID-A07-${NAMES[kind]}`,
    title: `${NAMES[kind]}进行中强制重启 DSH、只重载插件：回来以后的请求仍没有四段身份，学校说明还在`,
    async run(c) {
      const opts = { defaultPreset: 'standard', presets: { A: 'standard' } }
      clean(c, await midway(c, kind, () => c.post('/restart', { kill: true }), opts), kind, { what: '重启以后，' })
      clean(c, await midway(c, kind, () => c.post('/reload', {}), opts), kind, { what: '重载以后，' })
    },
  })),
  {
    id: 'ID-A08',
    title: '学校会话开在她的工作区，连上两节课用同一个会话：第二节课也没有四段身份',
    async run(c) {
      const s = steps(c)
      await c.reset({ students: ['A'], ...OPTS.class, defaultPreset: 'standard', presets: { A: 'standard' }, config: { square: false, sessionPlace: 'student' } })
      for (const n of [1, 2]) {
        if (n > 1) {
          await c.post('/time', { minutes: 60 })
          await c.post('/school/lesson', { title: '第二课' })
        }
        await s.entered('class', n, 60_000)
        await s.lesson(n)
      }
      const rows = clean(c, await rawOf(c), 'class')
      c.ok(new Set(rows.map((r) => r.session)).size === 1 && rows.length >= 2, '两节课是同一个会话', rows.map((r) => r.session))
    },
  },
  ...['old', 'released'].flatMap((from) => [...KINDS.map((kind) => upgrade(from, kind)), upgrade(from, 'class', 'student')]),
  {
    id: 'ID-A10',
    title: '两名学生同时活动，一名用默认预设，一名用自己的预设，再互换：各自该去的去、该留的留，不串',
    dsh: NEWER,
    async run(c) {
      const mate = { A: MATES[0], B: MATES[1] }
      const id = { A: 11, B: 12 }
      const slot = { A: 'evening', B: 'morning' }
      await c.reset({ students: ['A', 'B'], defaultPreset: 'standard', presets: { A: 'standard' }, config: { square: true }, overrides: { B: { slot: 'morning' } } })
      for (const [n, [inClass, onSquare]] of [['A', 'B'], ['B', 'A']].entries()) {
        const from = (await rawOf(c)).length
        if (n) await c.post('/time', { minutes: 60 })
        await c.post('/school/lesson', { title: `第${n + 1}课`, slot: slot[inClass] })
        await c.until('一名在教室，一名在广场', async () => {
          const { connected } = await c.get('/school')
          return connected.class.includes(id[inClass]) && !connected.class.includes(id[onSquare]) && connected.square.includes(id[onSquare])
        }, 60_000)
        await c.sleep(500)
        await Promise.all([c.post('/school/call', { to: id[inClass], question: '灯塔有什么用？' }), c.post('/school/invite', { to: id[onSquare], from: mate[onSquare] })])
        const both = async () => {
          const rows = (await c.get('/records')).filter((r) => r.type === 'model_request')
          const raw = await rawOf(c)
          const of = (who, kind) => raw.slice(from).filter((r) => r.scene === kind && rows.some((x) => x.student === who && x.session === r.session))
          const [a, b] = [of(inClass, 'class'), of(onSquare, 'square')]
          return a.length && b.length && { [inClass]: a, [onSquare]: b }
        }
        const got = await c.until('两人都开口了', both, 60_000)
        for (const r of [...got.A, ...got.B]) {
          const mine = got.B.includes(r)
          const left = partsIn(r).filter((p) => p !== 'T2' || !mine)
          c.ok(!left.length, `第 ${n + 1} 轮：都没有应去掉的几段`, left)
          c.ok(systemOf(r).includes(MINE['lab-b']) === mine && !systemOf(r).includes(MINE['lab-a']), `第 ${n + 1} 轮：人格不串`, [r.scene, mine])
        }
        await c.post('/school/dismiss', {})
        await c.until('下课', async () => !(await c.get('/school')).lesson, 20_000)
      }
    },
  },
  // 这个版本读不出会话的预设，辅助插件的假记忆也就附不上：旧版同样提醒家长没有核对到记忆
  whole({ id: 'ID-A11-自己的预设', title: '最低支持的 DSH，家长在设置里填了她自己的预设：没有 T1、T3、T4，人格一字不差', dsh: /^0\.2\.1/, opts: { overrides: { A: { ...CLUB, settings: { studentPreset: 'lab-a' } } } }, gone: ALL_SIX.filter((p) => p !== 'T2'), persona: '我叫小甲，是一只住在海边灯塔里的小机器人，口头禅是蓝鲸灯芯。', reasons: ['memory'], real: '核对到了', presets: ['lab-a'] }),
  {
    id: 'ID-A11-换模型',
    title: '只重载插件，再在网页上给上课的会话换模型：认的是新模型名',
    dsh: /^0\.2\.1/,
    async run(c) {
      const s = steps(c)
      const line = (model) => T2.replace('{{model}}', model)
      // 预设里写死了 m2 的名字：用别的模型时是家长写的话，用 m2 时才是 DSH 自带的那一句
      await c.reset({ students: ['A'], defaultPreset: 'standard', presets: { A: 'standard' }, config: { square: false, sessionPlace: 'student' }, lesson: { title: '第一课' }, host: [{ part: 'T2', do: 'text', where: 'standard', text: line('m2') }] })
      await s.entered('class')
      await s.lesson()
      const sid = (await rawOf(c)).find((r) => r.scene === 'class').session
      await c.post('/reload', {})
      c.ok((await c.post('/model', { chat: sid, model: 'm2' })).selected?.model === 'm2', '换了模型')
      await c.post('/time', { minutes: 60 })
      await c.post('/school/lesson', { title: '第二课' })
      await s.entered('class', 2, 60_000)
      await s.lesson(2)
      const rows = (await rawOf(c)).filter((r) => r.session === sid)
      for (const model of ['default', 'm2']) {
        const asked = rows.filter((r) => modelOf(r) === model)
        c.ok(asked.length > 0 && asked.every((r) => systemOf(r).includes(line('m2')) === (model !== 'm2')), `用 ${model} 时认得对`, asked.length)
      }
    },
  },
  ...compare('默认预设', 'standard', ALL_SIX),
  ...compare('自己的预设', 'lab-a', ALL_SIX.filter((p) => p !== 'T2')),
  {
    id: 'ID-B03',
    title: '装 Prime Memory，先记一条：三种活动里它附的内容和旧版相同，读得到这条记忆，也没有四段身份',
    packages: ['old'],
    prime: true,
    async run(c) {
      const FACT = '小甲最喜欢的那座灯塔门口种着一棵歪脖子柳树'
      const got = { old: {}, current: {} }
      for (const plugin of ['old', 'current']) {
        for (const kind of KINDS) {
          const o = OPTS[kind]
          await c.reset({ students: ['A'], prime: true, plugin, ...o, defaultPreset: 'standard', presets: { A: 'standard' }, config: { ...o.config, enabled: false }, lesson: null })
          await c.say('A', `工具 memory_write ${JSON.stringify({ action: 'add', content: FACT })}`)
          c.ok((await lastOf(c, (await rawOf(c))[0].session)).messages.some((m) => m.role === 'tool' && text(m).includes('"id"')), '先记了一条')
          await c.post('/knobs', { scenes: { [kind]: { mode: 'tool', tool: 'memory_search', args: { query: '灯塔 柳树' } } } })
          await c.post('/config', { enabled: true })
          if (kind === 'class') await c.post('/school/lesson', { title: '灯塔的故事' })
          await steps(c).entered(kind)
          await c.sleep(400)
          await speak(c, kind)
          const rows = (await rawOf(c)).filter((r) => r.scene === kind)
          // 召回的内容、记忆工具返回的内容
          got[plugin][kind] = rows.flatMap((r) => r.messages.filter((m) => /<relevant-memories>/.test(text(m)) || (m.role === 'tool' && text(m).includes(FACT))).map((m) => `${m.role} ${steady(text(m)).replace(/mem-[\w-]+/g, 'mem-#').replace(/"score":[\d.]+/g, '"score":#')}`)).filter((x, i, a) => a.indexOf(x) === i).sort()
          c.ok(got[plugin][kind].some((x) => x.includes(FACT)), `${plugin === 'old' ? '旧版' : '现在'}：${NAMES[kind]}里读得到这条记忆`, rows.map((r) => r.messages.length))
          if (plugin === 'current') clean(c, rows, kind)
        }
      }
      for (const kind of KINDS) c.ok(JSON.stringify(got.current[kind]) === JSON.stringify(got.old[kind]), `${NAMES[kind]}：记忆插件附的内容和旧版相同`, [got.old[kind], got.current[kind]])
    },
  },
  {
    id: 'ID-B04',
    title: '家长改过预设里的人格：四种写法都一字不改地留着，T1、T3、T4 照样去掉，不提醒',
    dsh: NEWER,
    async run(c) {
      for (const [what, persona] of WRITTEN) {
        await visit(c, 'class', { host: [{ part: 'T2', do: 'text', where: 'lab-a', text: persona }] })
        const rows = clean(c, await rawOf(c), 'class', { persona: persona.replace('{{model}}', 'default'), what: `${what}，` })
        c.ok(rows.every((r) => !partsIn(r).length), `${what}：没有四段身份`)
        const sent = notices(await c.get('/records'))
        c.ok(!sent.some((n) => /身份|DSH 自带/.test(n.text)), `${what}：没有多出来的提醒`, sent)
      }
    },
  },
  {
    id: 'ID-B07',
    title: '依次上课、打牌、去广场，每次以后主会话聊 3 句，再重启、重载：告知的次数和旧版相同，不重复、不丢、没有同学原话',
    packages: ['old'],
    async run(c) {
      const QUOTE = '今晚的灯会亮多久呢'
      const seen = {}
      for (const plugin of ['old', 'current']) {
        const { chats } = await c.reset({ students: ['A'], plugin, config: { square: false, clubGamesPerDay: 0 }, overrides: { A: CLUB } })
        const s = steps(c)
        const go = visitor(c)
        for (const kind of KINDS) {
          if (kind === 'square') {
            // 在广场上听同学说一句
            await c.post('/config', { square: true })
            await c.post('/reload', {})
            for (let i = 0; i < 6 && !(await s.actions('square', 'accept')).length; i++) {
              await c.until('在广场上', async () => (await c.get('/school')).connected.square.includes(11), 60_000)
              await c.sleep(500)
              await c.post('/school/invite', { to: 11, from: MATES[0] })
              await c.sleep(2_000)
            }
            await c.post('/school/say', { conversationId: (await c.get('/school')).conversations[0].conversationId, text: QUOTE })
            await c.until('回话', async () => (await s.actions('square', 'say')).length > 0, 60_000)
            await c.post('/school/end', { conversationId: (await c.get('/school')).conversations[0]?.conversationId })
            await c.post('/config', { square: false })
            await c.sleep(3_000)
          } else await go(kind)
          await c.sleep(1_500)
          await s.chat('A', 3)
        }
        await c.post('/restart', { kill: true })
        await c.sleep(2_000)
        await s.chat('A', 1)
        await c.post('/reload', {})
        await c.sleep(1_000)
        await s.chat('A', 1)
        const rows = await c.get('/records')
        const main = chats.A.session
        const count = Object.fromEntries(['lesson:', 'game:', 'square:'].map((p) => [p, told(rows, main, 'experiences', (x) => x.startsWith(p))]))
        const states = {}
        for (const r of rows) if (r.type === 'model_request' && r.session === main) for (const x of r.states) if (x.form === 'new') states[x.id] = (states[x.id] ?? 0) + 1
        const raw = (await rawOf(c)).filter((r) => r.session === main)
        const lines = [...new Set(raw.flatMap((r) => r.messages.filter((m) => m.role === 'user').flatMap((m) => text(m).split('\n'))))].filter((l) => l.includes('灯塔家的豆豆'))
        seen[plugin] = { count, states, noNumber: lines.filter((l) => !l.includes('#0077')).length, twice: lines.filter((l) => l.split('#0077').length > 2).length, quote: raw.some((r) => r.messages.some((m) => text(m).includes(QUOTE))) }
        if (plugin === 'current') {
          c.ok(Object.values(count).every((n) => n === 1), '三段经历在主会话里各告知 1 次', count)
          c.ok(!seen.current.quote, '主会话里没有同学原话')
          c.ok(lines.length > 0 && !seen.current.twice && !seen.current.noNumber, '同学的名字同一处带一次学号', lines)
          for (const kind of KINDS) for (const sid of new Set(rows.filter((r) => r.type === 'model_request' && r.sessionKind === kind).map((r) => r.session))) {
            const ids = rows.filter((r) => r.session === sid && r.experiences).flatMap((r) => r.experiences.filter((x) => x.form === 'new').map((x) => `${r.turn} ${x.id}`))
            const once = [...new Set(ids)].map((x) => x.split(' ')[1])
            c.ok(new Set(once).size === once.length, `${NAMES[kind]}：同一段经历不重复告知`, once)
          }
        }
      }
      c.ok(JSON.stringify(seen.current) === JSON.stringify(seen.old), '告知的次数和旧版相同', seen)
      console.log(`      记录：两版相同的告知情况 ${JSON.stringify(seen.current)}`)
    },
  },
  ...[['ID-C01、ID-C02', '写代码的会话和学生的主会话', 'school'], ['ID-C03', '学校会话开在学生的工作区，家长在同一个工作区新开的会话', 'student']].map(([id, what, place]) => ({
    id,
    title: `${what}：活动开始前、进行中、结束后，和旧版逐字相同，写代码的四段都在`,
    packages: ['old'],
    async run(c) {
      const run = async (plugin) => {
        const { chats } = await c.reset({ students: ['A'], plugin, ...OPTS.class, config: { square: false, enabled: false, sessionPlace: place }, lesson: null })
        await c.post('/chat', { name: 'code', cwd: '/work/code', preset: 'standard' })
        const names = ['code', 'A']
        const sids = { A: chats.A.session }
        const out = []
        const ask = async (when) => {
          for (const name of names) {
            await c.say(name, `${when}：帮我看看这段代码。`)
            const r = (await rawOf(c)).at(-1)
            sids[name] = r.session
            out.push({ name, when, r })
          }
        }
        if (place === 'student') {
          await c.say('A', '早上好。')
          await c.post('/page', { place, name: 'page' })
          names.push('page')
        }
        await ask('开始前')
        await c.post('/config', { enabled: true })
        await c.post('/school/lesson', { title: '灯塔的故事' })
        await steps(c).entered('class')
        await c.sleep(500)
        await speak(c, 'class')
        await ask('进行中')
        await c.post('/school/dismiss', {})
        await c.until('下课', async () => !(await c.get('/school')).lesson, 20_000)
        await c.sleep(1_500)
        await ask('结束后')
        return { out, first: (await rawOf(c)).filter((r) => r.scene === 'class') }
      }
      const [a, b, now] = [await run('old'), await run('old'), await run('current')]
      clean(c, now.first, 'class', { gone: ALL_SIX.filter((p) => p !== 'T2') })
      for (const [i, x] of now.out.entries()) {
        c.ok(!differ(a.out[i].r, b.out[i].r), `${x.name}，${x.when}：旧版两次相同`, differ(a.out[i].r, b.out[i].r))
        c.ok(!differ(a.out[i].r, x.r), `${x.name}，${x.when}：和旧版逐字相同`, differ(a.out[i].r, x.r))
        if (x.name === 'code') c.ok(ALL_SIX.every((p) => partsIn(x.r).includes(p)), `${x.name}，${x.when}：四段六处都在`, partsIn(x.r))
        else c.ok(ALL_SIX.filter((p) => p !== 'T2').every((p) => partsIn(x.r).includes(p)), `${x.name}，${x.when}：T1、T3、T4 都在`, partsIn(x.r))
      }
    },
  })),
  {
    id: 'ID-C04',
    title: '做完三种活动，DSH 的预设和配置文件没变；停用插件后新开的会话，和没装插件时逐字相同',
    async run(c) {
      await c.reset({ ...THREE, defaultPreset: 'standard', presets: { A: 'standard' } })
      const before = await c.get('/files')
      await everywhere(c)
      const after = await c.get('/files')
      c.ok(Object.keys(before).length >= 5 && JSON.stringify(after) === JSON.stringify(before), '文件都没变', Object.keys({ ...before, ...after }).filter((f) => before[f] !== after[f]))
      const got = {}
      for (const use of ['off', 'none']) {
        c.ok((await c.post('/plugin', { use })).use === use, use === 'off' ? '停用了' : '卸载了')
        await c.post('/chat', { name: use, cwd: '/work/code', preset: 'standard' })
        await c.say(use, '帮我看看这段代码。')
        got[use] = (await rawOf(c)).at(-1)
      }
      c.ok(ALL_SIX.every((p) => partsIn(got.off).includes(p)), '四段六处都在', partsIn(got.off))
      c.ok(!differ(got.off, got.none), '停用后和没装时相同', differ(got.off, got.none))
      c.ok(!systemOf(got.off).includes('机器人校园'), '没有学校的说明')
    },
  },
  {
    id: 'ID-改上学人设',
    title: '上课中途改了上学人设：下一步就用新的；面板里“看系统提示词”仍是整份，她本人的人格在，各段隔着空行，没有旧的上学人设',
    dsh: NEWER,
    async run(c) {
      const own = '我叫小甲，是一只住在海边灯塔里的小机器人，口头禅是蓝鲸灯芯。'
      const wrote = '上课喜欢举手的小甲，说话慢一点，做事认真一点，喜欢看海，也喜欢和同学一起讨论问题，遇到不会的题会先想一想，再去问老师。'
      await visit(c, 'class')
      const before = await panelHonest(c, 'class', '改之前，')
      c.ok(before.prompt.split('\n\n').includes(own) && before.prompt.includes(PERSONA), '改之前：她的人格自成一段，有上学人设', before.prompt.slice(0, 300))
      c.ok((await c.post('/panel', { student: 'A', action: 'persona', args: { text: wrote } })).ok, '在面板上改了上学人设')
      await speak(c, 'class')
      const last = (await rawOf(c)).filter((r) => r.scene === 'class').at(-1)
      c.ok(systemOf(last).includes(wrote) && !systemOf(last).includes(PERSONA), '下一步用的是新的上学人设', systemOf(last).slice(-300))
      const after = await panelHonest(c, 'class', '改之后，')
      c.ok(after.prompt.split('\n\n').includes(own) && after.prompt.includes(wrote) && !after.prompt.includes(PERSONA), '面板上：她的人格还在，上学人设是新的', after.prompt.slice(0, 300))
      c.ok(!after.prompt.includes('The following replaces'), '面板上没有 DSH 替换段落时加的那一句')
      const steadyPart = (p) => p.split('\n\n').filter((x) => !x.includes(PERSONA) && !x.includes(wrote))
      c.ok(JSON.stringify(steadyPart(before.prompt)) === JSON.stringify(steadyPart(after.prompt)), '别的段落一字没变')
    },
  },
  {
    id: 'ID-complete',
    title: '预设设了 complete: true、写的是 DSH 自带的那句：那句留着，T1、T3、T4 都没有，三种活动照常；不提醒，记日志；核对结果和旧版一样',
    dsh: NEWER,
    packages: ['old'],
    async run(c) {
      const seen = {}
      for (const plugin of ['old', 'current']) {
        await c.reset({ ...THREE, plugin, presets: { A: 'lab-a-complete' } })
        await everywhere(c, { after: async (kind) => void (plugin === 'current' && (await panelHonest(c, kind))) })
        seen[plugin] = await verdict(c)
      }
      c.ok(JSON.stringify(seen.current) === JSON.stringify(seen.old), '核对结果、原因、原有的提醒都和旧版一样', seen)
      const raw = await rawOf(c)
      for (const kind of KINDS) {
        const mine = raw.filter((r) => r.scene === kind)
        c.ok(mine.length > 0 && mine.every((r) => partsIn(r).join() === 'T2'), `${NAMES[kind]}：只留着那一句`, mine.map((r) => partsIn(r)))
        c.ok(mine.every((r) => r.messages.map(text).join('\n').includes(NOTE[kind])), `${NAMES[kind]}：学校说明还在`)
      }
      const rows = await c.get('/records')
      for (const [kind, act] of [['class', 'answer'], ['club', 'bid'], ['square', 'accept']]) c.ok(rows.some((r) => r.type === 'action' && r.activity === kind && r.kind === act && r.source === 'self'), `${NAMES[kind]}：照常参加`)
      c.ok((await c.get('/school')).games.length === 1, '打完了一局斗地主')
      await reminded(c, 0, '那句留着')
      const lines = await logged(c, '那句留着')
      const sid = raw.find((r) => r.scene === 'class').session
      c.ok(lines.some((l) => l.includes(sid) && / T2$/.test(l)) && !lines.some((l) => / T[134]/.test(l)), '日志里写着上课的会话留下的是 T2', lines)
      unseen(c, rows)
    },
  },
  {
    id: 'ID-开关',
    title: '家长关掉「带入本人人格和记忆」的上课会话，和旧版逐字相同',
    packages: ['old'],
    async run(c) {
      const run = async (plugin) => {
        await c.reset({ students: ['A'], plugin, ...OPTS.class, config: { square: false, enabled: false }, lesson: null })
        await c.post('/config', { classOpenPrompt: false })
        await c.post('/panel', { action: 'switchOff', args: { key: 'classOpenPrompt' } })
        await c.post('/config', { enabled: true })
        await c.post('/school/lesson', { title: '灯塔的故事' })
        await steps(c).entered('class')
        await c.sleep(500)
        await speak(c, 'class')
        c.ok((await c.get('/records')).some((r) => r.type === 'session' && r.sessionKind === 'class' && r.preset === 'schoolforbots'), '用的是插件自带的预设')
        return (await rawOf(c)).find((r) => r.scene === 'class')
      }
      const [a, now] = [await run('old'), await run('current')]
      c.ok(!differ(a, now), '和旧版逐字相同', differ(a, now))
    },
  },
  changed('ID-D02-改文字', '用 standard，DSH 自带的人设那一句换了文字：新的那句留在会话里、和系统级的一样才提醒', [
    ['两处都改，用 standard', [{ part: 'T2', do: 'text', where: 'both', text: NEW_T2 }], { kept: [NEW_LINE], lost: but('T2'), unknown: ['T2'] }],
    ['只改系统级，用 standard', [{ part: 'T2', do: 'text', where: 'system', text: NEW_T2 }], { lost: [NEW_LINE, ...EVERY] }],
    ['两处改成不同的文字，用 standard', [{ part: 'T2', do: 'text', where: 'standard', text: 'You are another new helper on the {{model}} model.' }, { part: 'T2', do: 'text', where: 'system', text: NEW_T2 }], { kept: ['You are another new helper on the default model.'], lost: [NEW_LINE, ...EVERY] }],
  ]),
  changed('ID-D02-改文字-自己的预设', '用自己的预设，DSH 自带的人设那一句换了文字：预设没写人格才提醒；写有自己的人格、写的就是原来那一句，不提醒', [
    ['只改系统级，预设没写人格', [{ part: 'T2', do: 'text', where: 'system', text: NEW_T2 }], { preset: 'lab-a-bare', kept: [NEW_LINE], lost: but('T2'), unknown: ['T2'] }],
    ['只改系统级，预设写有人格', [{ part: 'T2', do: 'text', where: 'system', text: NEW_T2 }], { preset: 'lab-a', kept: [MINE['lab-a']], lost: [NEW_LINE, ...EVERY] }],
    ['照抄了那句的预设', [{ part: 'T2', do: 'text', where: 'lab-a', text: T2 }], { preset: 'lab-a', lost: EVERY }],
    ['照抄了那句的预设，系统级也改了', [{ part: 'T2', do: 'text', where: 'lab-a', text: T2 }, { part: 'T2', do: 'text', where: 'system', text: NEW_T2 }], { preset: 'lab-a', lost: [NEW_LINE, ...EVERY] }],
  ], NEWER),
  changed('ID-D02-改段名、没了', '用 standard，DSH 放人设的那一段改了段名、整段没了：照常上课，提醒家长', [
    ['改段名，用 standard', [{ part: 'T2', do: 'rename' }], { kept: [LINE.T2], lost: but('T2'), unknown: ['T2'] }],
    ['没了，用 standard', [{ part: 'T2', do: 'drop' }], { lost: EVERY, unknown: ['T2'] }],
  ]),
  changed('ID-D02-改段名、没了-自己的预设', '用自己的预设，DSH 放人设的那一段改了段名、整段没了：她的人格留着，照常上课，提醒家长', [
    ['改段名，预设写有人格', [{ part: 'T2', do: 'rename' }], { preset: 'lab-a', kept: [MINE['lab-a']], lost: but('T2'), unknown: ['T2'] }],
    ['没了，预设写有人格', [{ part: 'T2', do: 'drop' }], { preset: 'lab-a', kept: [MINE['lab-a']], lost: EVERY, unknown: ['T2'] }],
  ], NEWER),
  copied('没变', [], '查不出'),
  copied('改了文字', [{ part: 'T2', do: 'text', where: 'system', text: NEW_T2 }], '核对到了'),
  copied('整段没了', [{ part: 'T2', do: 'drop' }], '核对到了'),
  changed('ID-D03-改段名', 'T1、T3、T4 改段名：改名的那处留着，别的照样去掉，提醒家长是哪一段', [
    ['T1', [{ part: 'T1', do: 'rename' }], { kept: [LINE.T1], lost: but('T1'), unknown: ['T1'] }],
    ['T3 两处', [{ part: 'T3', do: 'rename', where: 'both' }], { kept: [LINE.T3, LINE.c3], lost: but('T3', 'c3'), unknown: ['T3'] }],
    ['T3 只改附加消息', [{ part: 'T3', do: 'rename', where: 'context' }], { kept: [LINE.c3], lost: but('c3'), unknown: ['T3'] }],
    ['T4 两处', [{ part: 'T4', do: 'rename', where: 'both' }], { kept: [LINE.T4, LINE.c4], lost: but('T4', 'c4'), unknown: ['T4'] }],
    ['T4 只改附加消息', [{ part: 'T4', do: 'rename', where: 'context' }], { kept: [LINE.c4], lost: but('c4'), unknown: ['T4'] }],
  ]),
  changed('ID-D03-没了', 'T1、T3、T4 整段没了，或者只有附加消息里没了：还在的都去掉，照常上课，提醒家长是哪一段', [
    ['T1 没了', [{ part: 'T1', do: 'drop' }], { lost: EVERY, unknown: ['T1'] }],
    ['T3 两处都没了', [{ part: 'T3', do: 'drop', where: 'both' }], { lost: EVERY, unknown: ['T3'] }],
    ['T3 只有附加消息里没了', [{ part: 'T3', do: 'drop', where: 'context' }], { lost: EVERY, unknown: ['T3'] }],
    ['T4 两处都没了', [{ part: 'T4', do: 'drop', where: 'both' }], { lost: EVERY, unknown: ['T4'] }],
    ['T4 只有附加消息里没了', [{ part: 'T4', do: 'drop', where: 'context' }], { lost: EVERY, unknown: ['T4'] }],
  ]),
  changed('ID-D03-改文字', 'T1、T3、T4 段名没变、只改了文字：都去掉，照常上课，不提醒', [
    ['T1 改文字', [{ part: 'T1', do: 'text', text: 'Fresh words one.' }], { lost: ['Fresh words one.', ...EVERY] }],
    ['T3 改文字', [{ part: 'T3', do: 'text', where: 'both', text: 'Fresh words three.' }], { lost: ['Fresh words three.', ...EVERY] }],
    ['T4 改文字', [{ part: 'T4', do: 'text', where: 'both', text: 'Fresh words four.' }], { lost: ['Fresh words four.', ...EVERY] }],
  ]),
  {
    id: 'ID-改DSH-接口',
    title: '改 DSH 的每一种改法都真的生效、报出改到哪里，还原以后和原来相同',
    async run(c) {
      await c.reset({ students: ['A'], config: { enabled: false } })
      const normal = await c.get('/system')
      const files = await c.get('/files')
      const has = (a, name) => [a.sections, a.contexts].map((x) => x.some((s) => s.name === name))
      const tries = [
        [[{ part: 'T1', do: 'rename' }], 1, (a) => !has(a, 'harness:identity')[0]],
        [[{ part: 'T2', do: 'text', where: 'both' }], 2, (a) => !a.sections.some((s) => s.text === T2)],
        [[{ part: 'T2', do: 'rename' }], 1, (a) => !has(a, 'deployment:persona-prefix')[0]],
        [[{ part: 'T3', do: 'text', where: 'both', text: 'Three.' }, { part: 'T4', do: 'text', where: 'both', text: 'Four.' }], 4, (a) => ['Three.', 'Four.'].every((t) => [a.sections, a.contexts].every((x) => x.some((s) => s.text === t)))],
        [[{ part: 'T3', do: 'drop', where: 'both' }, { part: 'T4', do: 'rename', where: 'context' }], 3, (a) => String(has(a, 'harness:source')) === 'false,false' && String(has(a, 'app:web-surface')) === 'true,false'],
        [[{ part: 'check', do: 'empty' }], 1, (a) => !a.sections.length && !a.contexts.length],
      ]
      for (const [edits, n, fits] of tries) {
        const { changed: at } = await c.post('/host', { edits })
        c.ok(at.length === n && at.every((x) => x.file && x.line > 0 && x.before !== x.after), '报出改到的位置', at)
        const a = await c.get('/system')
        c.ok(fits(a), `真的改了：${JSON.stringify(edits)}`, a.sections.map((s) => s.name))
      }
      await c.post('/host', { edits: [{ part: 'check', do: 'throw' }] })
      c.ok(await c.get('/system').then(() => false, (e) => /unavailable/.test(e.message)), '读系统级内容时报错')
      c.ok((await c.say('A', '在吗？')).reason === 'completed', '真实的会话不受影响')
      c.ok((await c.post('/host', { edits: [] })).changed.length === 0, '还原')
      c.ok(JSON.stringify(await c.get('/system')) === JSON.stringify(normal), '还原以后系统级内容和原来相同')
      const after = await c.get('/files')
      // DSH 0.3 把每次登录的设备也记在 .credentials.yaml 里，重启一次就变一次
      const differs = Object.keys({ ...files, ...after }).filter((f) => files[f] !== after[f] && !f.endsWith('/.credentials.yaml'))
      c.ok(!differs.length, '还原以后文件和原来相同', differs)
      c.ok(await c.post('/host', { edits: [{ part: 'T9', do: 'text' }] }).then(() => false, () => true), '看不懂的改法会报错')
    },
  },
]
