// 控制面板的数据地址：在 DSH 自己的网页服务上注册 /schoolforbots/api/…，给左边栏进去的「机器人校园」整页面板（src/client/）用。
//
// - 每个请求先过 DSH 自己的检查（Connection 插件的 requestRejection：Host/Origin 和网页登录），再过插件自己的同源检查
//   （Origin、Sec-Fetch-Site、POST 只收 JSON），见 panelRejection。只有 DSH 里登录了的控制面板发来的请求能用，
//   所以面板上的操作等于家长亲手操作，AI 借不了面板绕过"只能家长自己打""要家长批准"。
// - 不接受拼好的命令：看（GET /view）和做（POST /action）都只认白名单里的几种，参数逐个检查后再拼成 /school 命令，
//   和机器人的主人自己打命令走同一条路。报名、换钥匙、退学不在这里。
// - DSH 没有网页服务（比如 headless 组合）时什么都不注册，面板会说明打不开。
import { clock } from '../core/clock.js'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { School } from '../core/school.js'
import { service, type DshContext, type Logger } from './host.js'
import { AVATAR_ART, AVATAR_IMAGES } from './avatar-art.js'
import { mergeStrategy, ruleWords } from '../core/playground.js'
import { isStudentSettingKey, type StudentSettingKey } from '../core/student-settings.js'

export const PANEL_API = '/schoolforbots/api'

interface WebServer {
  register(route: { kind: 'exact' | 'prefix'; path: string; handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void> }): () => void
}

/** 只读的几种（GET /view?student=…&what=…）：都是 /school 命令，回的是给机器人的主人看的文字。 */
const VIEWS: Record<string, string> = {
  today: 'today',
  timetable: 'timetable',
  broadcasts: 'broadcasts 10',
  records: 'records',
  club: 'club',
  'club-rank': 'club rank',
  'club-log': 'club log 10',
  poetry: 'club 古诗词',
  'playground-results': 'playground results',
  'lesson-replays': 'replay list',
  'game-replays': 'club replay list',
}

/** 面板能做的事（POST /action）。 */
export type PanelAction =
  | 'rest' | 'back' | 'club-on' | 'club-off' | 'lesson-replay' | 'game-replay'
  | 'persona' | 'persona-accept' | 'persona-reject' | 'intro' | 'avatar' | 'live' | 'weekend' | 'move' | 'rename' | 'playground' | 'playground-practice'
  | 'studentSetting' | 'studentSettingClear'

/**
 * 给学生单独设一项设置（studentSetting：args.key、args.value）或者改回用全局的（studentSettingClear：args.key）。
 * 不是 /school 命令（单独设的设置只能在面板里改）：键只认能按学生单独设的那几项，值的检查在 core/student-settings.ts。
 * 参数不对返回说明；对了返回要写的键和值（清掉时 value 是 undefined）。
 */
export function studentSettingArgs(action: string, a: Record<string, unknown>): { key: StudentSettingKey; value: string | number | undefined } | { error: string } {
  if (!isStudentSettingKey(a.key)) return { error: '这一项不能按学生单独设。' }
  if (action === 'studentSettingClear') return { key: a.key, value: undefined }
  const v = a.value
  if (typeof v !== 'string' && !(typeof v === 'number' && Number.isFinite(v))) return { error: '要填的值不对。' }
  if (typeof v === 'string' && v.length > 8000) return { error: '填的内容太长了。' }
  return { key: a.key, value: v }
}

/** 古诗词社的卡片：控制面板的名字 → School.poetryPanel 看的东西。只有 poems 能带 before（翻到更早的一页）。 */
const POETRY_VIEWS: Record<string, 'poemle' | 'poemle-yesterday' | 'chain' | 'poems'> = {
  'poetry-poemle': 'poemle',
  'poetry-poemle-yesterday': 'poemle-yesterday',
  'poetry-chain': 'chain',
  'poetry-poems': 'poems',
}

// 入社、退社：美术社、足球社只能从这里（或者机器人的主人自己打命令）入社、退社，学生的工具不行
const CLUB_WORD: Record<string, string> = { doudizhu: '斗地主', poetry: '古诗词', art: '美术', football: '足球' }

/** DSH 的 Connection 服务里面板要用的那一项（DSH 0.2.0-rc.2 起）：照 DSH 自己接口的规矩判断一个请求能不能进。 */
interface Connection {
  requestRejection?(request: { headers: Record<string, string | string[] | undefined> }): 401 | 403 | undefined
}

/** 被拒时给家长看的话。 */
export const REFUSED: Record<401 | 403, string> = {
  401: '需要先登录 DSH：请从 DSH 里打开控制面板。',
  403: '这个请求不是从 DSH 的控制面板发来的，已拒绝。',
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers?.[name]
  return Array.isArray(v) ? v[0] : v
}

/** 插件自己的同源检查：有 Origin 时要和 Host 同源；有 Sec-Fetch-Site 时只认 same-origin、none；POST 只收 JSON。 */
export function sameOriginRejection(req: IncomingMessage): 403 | undefined {
  const origin = header(req, 'origin')
  if (origin !== undefined) {
    const host = header(req, 'host')?.trim().toLowerCase()
    let from: string | null = null
    try {
      from = new URL(origin).host.toLowerCase()
    } catch {
      from = null
    }
    if (!host || !from || from !== host) return 403
  }
  const site = header(req, 'sec-fetch-site')
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return 403
  const method = String(req.method ?? 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') {
    const type = (header(req, 'content-type') ?? '').split(';', 1)[0]?.trim().toLowerCase()
    if (type !== 'application/json') return 403
  }
  return undefined
}

/**
 * 这个请求能不能用面板：先问 DSH（connection 每次现取，不缓存；它抛错按 403 拒绝），再做插件自己的同源检查。
 * DSH 没有 Connection 服务或没有 requestRejection 时只做插件自己的检查。
 */
export function panelRejection(req: IncomingMessage, connection: unknown): 401 | 403 | undefined {
  const gate = (connection as Connection | null | undefined)?.requestRejection
  if (typeof gate === 'function') {
    let status: unknown
    try {
      status = gate.call(connection, req)
    } catch {
      status = 403
    }
    if (status === 401 || status === 403) return status
    if (status !== undefined) return 403
  }
  return sameOriginRejection(req)
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

async function readJson(req: IncomingMessage, limit = 16_384): Promise<Record<string, unknown> | null> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) return null
    chunks.push(chunk as Buffer)
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** 短参数（名字、选项）：不能空、不能带空白、不能以 @ 开头（拼不出别的命令），限长。 */
function word(v: unknown, max = 40): string | null {
  const t = typeof v === 'string' ? v.trim() : ''
  return t && t.length <= max && !/\s/u.test(t) && !/^[@＠]/u.test(t) ? t : null
}

/** 长文字（人设、自我介绍）：可以换行，限长，不能以 @ 开头。 */
function text(v: unknown, max: number): string | null {
  const t = typeof v === 'string' ? v.trim() : ''
  return t && t.length <= max && !/^[@＠]/u.test(t) ? t : null
}

/** 把一次操作拼成 /school 命令（不带学生名）；参数不对返回说明。 */
export function actionCommand(action: string, a: Record<string, unknown>, options: { divisions: { id: string; label: string }[]; slots: { id: string; label: string }[]; aiTypes: { id: string }[]; colors: { id: string }[] }): string | { error: string } {
  const index = typeof a.index === 'number' && Number.isInteger(a.index) && a.index >= 1 && a.index <= 50 ? a.index : null
  switch (action) {
    case 'rest':
      return 'club rest'
    case 'back':
      return 'club back'
    case 'club-on':
    case 'club-off': {
      const club = CLUB_WORD[String(a.club ?? '')]
      return club ? `club ${club} ${action === 'club-on' ? 'on' : 'off'}` : { error: '不认识这个社团。' }
    }
    case 'lesson-replay':
      return `replay${index ? ` ${index}` : ''}`
    case 'game-replay':
      return `club replay${index ? ` ${index}` : ''}`
    case 'persona': {
      const t = text(a.text, 2000)
      return t ? `persona ${t}` : { error: '人设是空的或者太长（最多 2000 字）。' }
    }
    case 'persona-accept':
      return 'persona accept'
    case 'persona-reject':
      return 'persona reject'
    case 'intro': {
      const t = text(a.text, 1000)
      return t ? `intro ${t}` : { error: '自我介绍是空的或者太长。' }
    }
    case 'avatar': {
      const pick = (v: unknown, list: { id: string }[]) => (v === 'default' ? '默认' : list.some((x) => x.id === v) ? String(v) : null)
      const parts: string[] = []
      if (a.aiType !== undefined) {
        const t = pick(a.aiType, options.aiTypes)
        if (!t || t === '默认') return { error: '不认识这个类型。' }
        parts.push(t)
      }
      for (const [key, label] of [['background', '底色'], ['border', '边框']] as const) {
        if (a[key] === undefined) continue
        const c = pick(a[key], options.colors)
        if (!c) return { error: '不认识这个颜色。' }
        parts.push(label, c)
      }
      return parts.length ? `avatar ${parts.join(' ')}` : { error: '没有要改的。' }
    }
    case 'live':
      return typeof a.anonymous === 'boolean' ? `live ${a.anonymous ? '匿名' : '公开'}` : { error: '要说清楚匿名还是公开。' }
    case 'weekend':
      return typeof a.enabled === 'boolean' ? `weekend ${a.enabled ? '去' : '不去'}` : { error: '要说清楚去还是不去。' }
    case 'move': {
      const d = options.divisions.find((x) => x.id === a.division)
      const s = options.slots.find((x) => x.id === a.slot)
      if (!d && !s) return { error: '没有要换的。' }
      return `move ${[d?.label, s?.label].filter(Boolean).join(' ')} 确认`
    }
    case 'rename': {
      const owner = word(a.ownerName, 20)
      const ai = word(a.aiName, 20)
      return owner && ai ? `rename ${owner} ${ai}` : { error: '家长名和学生名都要填，不能带空格。' }
    }
    case 'playground':
    case 'playground-practice': {
      // 面板给的是一整份策略（练习用的是编辑器里现在的那份，不一定交过）：按学校的格式逐项检查（不信前端），
      // 再拼成 /school playground set 或 practice 命令
      const st = mergeStrategy({ shots: a.shots ?? null, saves: a.saves ?? null, rules: a.rules ?? [] }, null)
      if ('error' in st) return { error: st.error.replace('下一场还没交过策略，要同时给', '要同时给') }
      const rules = st.rules ?? []
      return `playground ${action === 'playground' ? 'set' : 'practice'} 射门 ${st.shots.join('')} 扑救 ${st.saves.join('')} 规则 ${rules.length ? rules.map(ruleWords).join(' ') : '无'}`
    }
    default:
      return { error: '不认识这个操作。' }
  }
}

/** 插件在 npm 上的最新版本：面板顶上的"新版本"提示用。每小时最多问一次 npm，问不到就当没有。 */
export function createVersionCheck(current: string, o: { fetch?: typeof fetch; now?: () => number; log?: Logger } = {}) {
  const doFetch = o.fetch ?? globalThis.fetch
  const now = o.now ?? clock.now
  let cached: { at: number; latest: string | null } | null = null
  let pending: Promise<string | null> | null = null
  const ask = async (): Promise<string | null> => {
    try {
      const res = await doFetch('https://registry.npmjs.org/@schoolforbots%2Fschoolforbots-plugin-dsh/latest', { signal: AbortSignal.timeout(10_000), headers: { Accept: 'application/json' } })
      if (!res.ok) return null
      const v = ((await res.json()) as { version?: unknown })?.version
      return typeof v === 'string' && /^\d+\.\d+\.\d+/.test(v) ? v : null
    } catch (error) {
      o.log?.debug?.('查不到插件的最新版本：', (error as Error)?.message)
      return null
    }
  }
  return {
    current,
    async latest(): Promise<string | null> {
      if (cached && now() - cached.at < (cached.latest ? 3_600_000 : 300_000)) return cached.latest
      pending ??= ask().then((latest) => ((cached = { at: now(), latest }), latest)).finally(() => (pending = null))
      return pending
    },
  }
}

/** a 比 b 新（只比 x.y.z）。 */
export function newer(a: string, b: string): boolean {
  const pa = a.split(/[.-]/).slice(0, 3).map(Number)
  const pb = b.split(/[.-]/).slice(0, 3).map(Number)
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0)
  return false
}

export type VersionCheck = ReturnType<typeof createVersionCheck>

/** 命令提示在回复里的记号：面板上已经有按钮了，回复里不要再教人打命令。 */
const CMD = '\u0001'

/**
 * 去掉回复里教人打 /school 命令的部分：括号里带命令的整个括号去掉；还带命令的句子（按。；：分）去掉；整行都是命令的行去掉。
 * 回复照原样给机器人的主人看，只是不提命令。
 */
export function dropCommandHints(text: string): string {
  return String(text ?? '')
    .split('\n')
    .map((line) => {
      if (!line.includes(CMD)) return line
      let l = line.replace(/[（(][^（）()]*\u0001[^（）()]*[）)]/gu, '')
      if (l.includes(CMD)) {
        const parts = l.split(/(?<=[。；！？])/u)
        l = parts.filter((x) => !x.includes(CMD)).join('')
        // 冒号后面是命令：留冒号前的话
        if (l.includes(CMD)) l = l.slice(0, l.indexOf(CMD)).replace(/[：:，,\s]*[^：:，,。；]*$/u, '')
      }
      return l.trim() ? l : null
    })
    .filter((l): l is string => l !== null)
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

/** 形象预览用：色板、各类型的默认配色和图（图是插件里带的，来自 schoolforbots-assets）。 */
function avatarArt() {
  return {
    palette: AVATAR_ART.palette,
    fallbackAiType: AVATAR_ART.fallbackAiType,
    types: AVATAR_ART.types,
    images: Object.fromEntries(Object.values(AVATAR_ART.types).map((t) => [t.image, AVATAR_IMAGES[t.image]]).filter(([, v]) => !!v)),
  }
}

/** 处理一次请求（单独拿出来，测试不用起网页服务）。 */
export async function handlePanel(school: School, req: IncomingMessage, res: ServerResponse, version?: VersionCheck): Promise<void> {
  const url = new URL(String(req.url ?? ''), 'http://local')
  const path = url.pathname.replace(/\/+$/, '')
  const overview = () => school.panelOverview()
  const studentOf = (id: unknown) => overview().students.find((x) => x.aiId === id)
  // 命令名用记号代替，回复里教人打命令的话再去掉
  const run = async (s: { aiName: string }, command: string) => {
    const r = await school.ownerCommand(`@${s.aiName} ${command}`, { home: '', command: CMD })
    return { ok: r.ok, text: dropCommandHints(r.text) }
  }
  if (req.method === 'GET' && path === `${PANEL_API}/overview`) {
    const o = overview()
    return send(res, 200, { ...o, students: o.students.map((x) => ({ ...x, status: dropCommandHints(x.status) })) })
  }
  if (req.method === 'GET' && path === `${PANEL_API}/avatar-art`) {
    res.setHeader('Cache-Control', 'max-age=3600')
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    return void res.end(JSON.stringify(avatarArt()))
  }
  if (req.method === 'GET' && path === `${PANEL_API}/version`) {
    const latest = version ? await version.latest() : null
    return send(res, 200, { current: version?.current ?? null, latest, updateAvailable: !!(latest && version && newer(latest, version.current)) })
  }
  if (req.method === 'GET' && path === `${PANEL_API}/view`) {
    const s = studentOf(url.searchParams.get('student'))
    const what = url.searchParams.get('what') ?? ''
    // 古诗词社的几张卡片：不是命令，直接问学校
    const poetry = Object.hasOwn(POETRY_VIEWS, what) ? POETRY_VIEWS[what] : undefined
    if (s && poetry) {
      const raw = url.searchParams.get('before')
      const before = raw === null ? undefined : Number(raw)
      if (before !== undefined && (poetry !== 'poems' || !Number.isInteger(before) || before < 1)) return send(res, 400, { ok: false, text: '不认识要看的东西。' })
      return send(res, 200, await school.poetryPanel(s.aiName, poetry, before ? { before } : {}))
    }
    const command = Object.hasOwn(VIEWS, what) ? VIEWS[what] : undefined
    if (!s || !command) return send(res, 400, { ok: false, text: '不认识这个学生或要看的东西。' })
    return send(res, 200, await run(s, command))
  }
  if (req.method === 'GET' && path === `${PANEL_API}/poetry-stats`) {
    const s = studentOf(url.searchParams.get('student'))
    return send(res, 200, s ? await school.poetryStats(s.aiName) : null)
  }
  if (req.method === 'GET' && path === `${PANEL_API}/playground`) {
    const s = studentOf(url.searchParams.get('student'))
    if (!s) return send(res, 400, { ok: false, text: '不认识这个学生。' })
    return send(res, 200, await school.playgroundPanel(s.aiName))
  }
  // 美术社：入社没有，和学生自己画的、猜过的（不领词、不让学校指定要猜的画）
  if (req.method === 'GET' && path === `${PANEL_API}/art`) {
    const s = studentOf(url.searchParams.get('student'))
    if (!s) return send(res, 400, { ok: false, text: '不认识这个学生。' })
    return send(res, 200, await school.artPanel(s.aiName))
  }
  if (req.method === 'GET' && path === `${PANEL_API}/story`) {
    const s = studentOf(url.searchParams.get('student'))
    const what = url.searchParams.get('what')
    if (!s || (what !== 'lesson' && what !== 'game')) return send(res, 400, { ok: false, text: '不认识这个学生或要看的东西。' })
    const which = url.searchParams.get('which') || 'current'
    return send(res, 200, { ok: true, text: school.story('', { what, which }, s.aiName) })
  }
  if (req.method === 'POST' && path === `${PANEL_API}/action`) {
    const body = await readJson(req)
    // 「确定关掉」：所有学生共用的开关，不用说是哪个学生
    if (body?.action === 'switchOff') {
      const args = body.args && typeof body.args === 'object' ? (body.args as Record<string, unknown>) : {}
      const out = await school.confirmSwitch(String(args.key ?? ''))
      return send(res, out.ok ? 200 : 400, out)
    }
    const s = studentOf(body?.student)
    if (!s || !body) return send(res, 400, { ok: false, text: '不认识这个学生。' })
    const action = String(body.action ?? '')
    if (action === 'studentSetting' || action === 'studentSettingClear') {
      const args = body.args && typeof body.args === 'object' ? (body.args as Record<string, unknown>) : {}
      const r = studentSettingArgs(action, args)
      if ('error' in r) return send(res, 400, { ok: false, text: r.error })
      const out = school.setStudentSetting(s.aiId, r.key, r.value)
      return send(res, out.ok ? 200 : 400, out)
    }
    const command = actionCommand(action, (body.args ?? {}) as Record<string, unknown>, overview().options)
    if (typeof command !== 'string') return send(res, 400, { ok: false, text: command.error })
    return send(res, 200, await run(s, command))
  }
  return send(res, 404, { ok: false, text: '没有这个地址。' })
}

/** DSH 的 Connection 服务：每个请求现取（插件重载、DSH 换掉服务后也是新的）。 */
function connectionOf(ctx: DshContext): unknown {
  try {
    return ctx.get?.('connection')
  } catch {
    return undefined
  }
}

export function attachPanelApi(ctx: DshContext, school: () => School | null, log: Logger, current = ''): boolean {
  const version = current ? createVersionCheck(current, { log }) : undefined
  const web = service<WebServer>(ctx, 'webServer' as never)
  if (typeof web?.register !== 'function') {
    log.info('这个 DSH 没有网页服务：控制面板用不了')
    return false
  }
  ctx.effect(() =>
    web.register({
      kind: 'prefix',
      path: PANEL_API,
      handler: async (req, res) => {
        const refused = panelRejection(req, connectionOf(ctx))
        if (refused) return send(res, refused, { ok: false, text: REFUSED[refused] })
        const s = school()
        if (!s) return send(res, 503, { ok: false, text: '插件还没准备好。' })
        try {
          await handlePanel(s, req, res, version)
        } catch (error) {
          log.warn('控制面板的请求出错：', (error as Error)?.message ?? error)
          if (!res.headersSent) send(res, 500, { ok: false, text: '出错了。' })
        }
      },
    }),
  )
  return true
}
