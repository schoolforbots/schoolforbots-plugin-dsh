// 学校的会话（上课、牌局、广场）开在哪个工作区：设置「学校会话开在哪」。
//
// - “学校自己的工作区”（school，默认）：每个学生一个子目录 school/<学号>，各登记成一个工作区，标题「机器人校园·插件自用（别在这里聊天）·学生名」。
//   按工作区、按目录存的记忆（比如记忆库放在工作区目录下的插件）这样不会几个学生共用一份。
//   同一个学生、同一类会话最多留 KEEP_PER_KIND 个没归档的，开下一个时把最旧的归档（各个 room 自己做）。
//   以前的版本几个学生都开在 school/ 里：那里的会话按“不在该在的目录”换新、照常按数量归档；school/ 这个工作区不删、不取消登记。
// - “学生所在的工作区”（student）：开在她主会话所在的工作区（student-preset.ts 的 workspace：绑定的主会话 > 家长最近亲手聊天的会话）。
//   每类只留一个会话，一直接着用（太长时 DSH 自己压缩）。按工作区、按目录生效的人格、记忆插件这样才带得进学校的会话。
//   还不知道她在哪个工作区：先开在学校自己的工作区里她单独的位置（school/<学号>），照常参加，提醒家长一次（opening.ts）；
//   找到以后从下一次活动起改回她的工作区。
//   一个 DSH 里几个学生各在各的工作区时，各进各的。
// 以前的版本把上课、牌局、广场分别开在 room/、games/、square/ 三个工作区：那里的会话不再用（每个 room 按“会话不在该在的目录”换新会话，
// 旧的照常按数量归档；当天广场的进度由新会话的第一条消息补上）。
import { mkdirSync } from 'node:fs'
import { join, resolve as resolvePath } from 'node:path'
import { service, type DshContext, type Logger, type Workspace, type WorkspaceRegistry } from './host.js'
import type { StudentPresets } from './student-preset.js'

export const SCHOOL_WORKSPACE_TITLE = '机器人校园·插件自用（别在这里聊天）'
/** 学校自己的工作区里，同一个学生、同一类会话最多留几个没归档的。 */
export const KEEP_PER_KIND = 3

export type PlaceMode = 'school' | 'student'

export const PLACE_TEXT: Record<PlaceMode, string> = { school: '学校自己的工作区', student: '学生所在的工作区' }

/** 找不到学生所在的工作区时给家长的话。lostPreset：因此在学校的工作区里也用不了的预设。 */
export const workspaceMissingNotice = (display: string, aiName: string, lostPreset?: string, split?: string) =>
  `设置「学校会话开在哪」选的是「学生所在的工作区」，可没找到「${display}」在哪个工作区，先开在学校自己的工作区里她单独的位置，照常参加。`
  + (lostPreset ? `她的预设「${lostPreset}」在那里也用不了，先用 DSH 默认的预设，可能没带上她自己的人格和记忆${split ? `，${split}` : ''}。` : '按工作区设置的人格和记忆可能没带上。')
  + `怎么改：在她的会话里亲手说一句话，或者在那个会话里打 /school @${aiName} bind${lostPreset ? '；也可以把这个预设登记成各个工作区都能用' : ''}。找到以后，从下一次活动起改回她的工作区。`

/**
 * 选了“学生所在的工作区”、几个学生的主会话又在同一个工作区：按工作区存记忆、选人设的插件会让她们共用一份。
 * 插件不替家长拆开（她们在家里本来就在一起），只提醒一次；她们照样去。
 */
export const workspaceSharedText = (names: string[], path: string) =>
  `「${names.join('」「')}」的主会话在同一个工作区（${path}），学校的会话也开在这里，按工作区存的记忆和人设会共用。想分开，把设置「学校会话开在哪」改成「学校自己的工作区」，或者把她们的主会话放到不同的工作区`

/** 路径比较用：绝对路径、统一分隔符、去掉末尾斜杠；Windows 上不分大小写。 */
export function samePath(a: string, b: string): boolean {
  const n = (p: string) => {
    const s = resolvePath(p).replace(/[\\/]+/g, '/').replace(/\/+$/, '')
    return process.platform === 'win32' ? s.toLowerCase() : s
  }
  return !!a && !!b && n(a) === n(b)
}

/** 学校会话的标题：「上课·MM-DD·名字」。日期按学校时区（东八区）算。 */
export function sessionTitle(kind: '上课' | '斗地主' | '广场', at: number, name: string): string {
  return `${kind}·${new Date(at + 8 * 3_600_000).toISOString().slice(5, 10)}·${name}`
}

export const schoolDirOf = (dir: string) => join(dir, 'school')

/** 学校自己的工作区里，这个学生的子目录（school/<学号>）。 */
export const studentSchoolDir = (schoolDir: string, studentId: number) => join(schoolDir, String(studentId))

/** 学校自己的工作区里，这个学生的那个工作区的标题。 */
export const studentWorkspaceTitle = (name: string) => `${SCHOOL_WORKSPACE_TITLE}·${name}`

export interface Place {
  id: string
  path: string
  /** 学生所在的工作区（一类只留一个会话，一直接着用）。 */
  student: boolean
  /** 该开在学生所在的工作区，可是没找到，先开在学校自己的工作区。 */
  moved?: true
}

export interface SchoolPlaceOptions {
  ctx: DshContext
  log: Logger
  /** 学校自己的工作区的目录（插件目录下的 school/）。 */
  dir: string
  /**
   * 学生的学号和名字：学校自己的工作区里每个学生开在 school/<学号>，工作区标题带她的名字。没有学号（还没报完名）是 null，不去学校。
   * 不给（只在单独测试某个 room 时）：都开在 dir 这一个工作区里。
   */
  who?: (student: string) => { studentId: number | null; name: string } | null
  mode: () => PlaceMode
  presets: Pick<StudentPresets, 'workspace' | 'locate'>
  /** 学到了学生所在的工作区（locate 读到的）：让上学循环重新看一遍。 */
  onFound?: (student: string) => void
  /** 所有学生（选了“学生所在的工作区”时看有没有别的学生和她在同一个工作区）。不给就不看。 */
  students?: () => string[]
}

function directory(reg: WorkspaceRegistry, ws: Workspace): string | undefined {
  if (ws.defaultEnvironmentId === undefined) return ws.path
  try {
    return reg.environments?.mainDirectory(ws.defaultEnvironmentId)
  } catch {
    // 一项登记损坏时，继续找别的工作区，不拿旧路径猜。
    return undefined
  }
}

function registered(reg: WorkspaceRegistry | undefined, path: string) {
  if (!reg) return null
  for (const ws of reg.list()) {
    const dir = directory(reg, ws)
    if (dir && samePath(dir, path)) return { ws, path: dir }
  }
  return null
}

export function createSchoolPlaces(o: SchoolPlaceOptions) {
  /** 登记过的学校工作区：目录 → 工作区。 */
  const own = new Map<string, { id: string; path: string }>()
  /** 正在 locate 的学生：别重复。 */
  const locating = new Set<string>()
  const registry = () => service<WorkspaceRegistry>(o.ctx, 'workspaceRegistry')

  /** 学校自己的工作区里，这个学生的目录和工作区标题；没有学号是 null。 */
  function ownOf(student: string): { dir: string; title: string } | null {
    if (!o.who) return { dir: o.dir, title: SCHOOL_WORKSPACE_TITLE }
    const w = o.who(student)
    if (!w || w.studentId === null) return null
    return { dir: studentSchoolDir(o.dir, w.studentId), title: studentWorkspaceTitle(w.name) }
  }

  /**
   * 学校自己的工作区（每个学生一个）。家长在侧边栏里把它移除了（DSH 只取消登记，目录和会话都还在）、把目录删了：重新登记、重新建目录，
   * 不拿已经不在的工作区 id 去开会话（那样 DSH 会报 workspace/not-found，上课、社团、广场全都去不了）。
   * 家长改了工作区的名字：插件重启后改回来，名字里写着“别在这里聊天”。
   */
  async function ensureOwn(at: { dir: string; title: string }): Promise<{ id: string; path: string }> {
    const reg = registry()
    if (!reg) throw new Error('这个 DSH 没有工作区服务（要用桌面版或 dsh web）')
    mkdirSync(at.dir, { recursive: true })
    const known = own.get(at.dir)
    if (known && reg.list().some((w) => w.id === known.id && samePath(directory(reg, w) ?? '', known.path))) return known
    if (known) o.log.info('学校自己的工作区不在 DSH 的工作区名单里了（可能被移除了），重新登记')
    own.delete(at.dir)
    const existing = registered(reg, at.dir)
    const ws = existing?.ws ?? (await reg.create(at.dir, at.title))
    const path = existing?.path ?? directory(reg, ws)
    if (!path) throw new Error('DSH 没有返回学校工作区的目录')
    if (ws.title !== at.title) await ws.setTitle?.(at.title).catch(() => undefined)
    const got = { id: ws.id, path }
    own.set(at.dir, got)
    return got
  }

  /** 学生所在的工作区（DSH 里登记了的）；不知道、DSH 里没有这个工作区是 null。 */
  function studentPlace(student: string): Place | null {
    const w = o.presets.workspace(student)
    if (!w) return null
    const found = registered(registry(), w.path)
    return found ? { id: found.ws.id, path: found.path, student: true } : null
  }

  /** 不知道她在哪：后台再看一眼主会话在哪个目录，看到了让上学循环重新看一遍。 */
  function lookup(student: string): void {
    if (locating.has(student)) return
    locating.add(student)
    void o.presets
      .locate(student)
      .then(() => {
        if (studentPlace(student)) o.onFound?.(student)
      })
      .catch(() => undefined)
      .finally(() => locating.delete(student))
  }

  const mode = (): PlaceMode => (o.mode() === 'student' ? 'student' : 'school')

  /** 选了“学生所在的工作区”时，和她在同一个工作区的别的学生（名字）；不是这样是空的。 */
  function sharing(student: string): { path: string; others: string[] } | null {
    if (mode() === 'school' || !o.students) return null
    const mine = studentPlace(student)
    if (!mine) return null
    const others = o.students().filter((t) => t !== student && samePath(studentPlace(t)?.path ?? '', mine.path))
    return others.length ? { path: mine.path, others: others.map((t) => o.who?.(t)?.name ?? t) } : null
  }

  async function ownPlace(student: string): Promise<Place | null> {
    const at = ownOf(student)
    return at ? { ...(await ensureOwn(at)), student: false } : null
  }

  return {
    mode,
    /**
     * 这个学生的学校会话开在哪。选了“学生所在的工作区”但还不知道时，先开在学校自己的工作区里她单独的位置（moved），
     * 并在后台再看一眼主会话在哪。没报完名是 null。没有工作区服务、建不了目录抛错。
     */
    async where(student: string): Promise<Place | null> {
      if (mode() === 'student') {
        const p = studentPlace(student)
        if (p) return p
        lookup(student)
        const own = await ownPlace(student)
        return own ? { ...own, moved: true } : null
      }
      return ownPlace(student)
    },
    /** 这次活动开始时定下的目录 path 现在的工作区；已经不在了是 null。 */
    async at(student: string, path: string): Promise<Place | null> {
      const own = ownOf(student)
      if (own && samePath(own.dir, path)) return ownPlace(student)
      const found = registered(registry(), path)
      return found ? { id: found.ws.id, path: found.path, student: true } : null
    },
    /** 学校自己的工作区里她单独的位置（定下的工作区中途没了时改到这里）。 */
    own: ownPlace,
    /** 找得到该开的地方：开在学校自己的工作区，或者知道她在哪个工作区。 */
    found: (student: string): boolean => mode() === 'school' || !!studentPlace(student),
    /** 主会话在同一个工作区的几组学生（选了“学生所在的工作区”时才有）。 */
    groups(students: string[]): { students: string[]; text: string }[] {
      if (mode() === 'school') return []
      const by = new Map<string, { path: string; students: string[] }>()
      for (const s of students) {
        const p = studentPlace(s)
        if (!p) continue
        const hit = [...by.values()].find((x) => samePath(x.path, p.path))
        if (hit) hit.students.push(s)
        else by.set(p.path, { path: p.path, students: [s] })
      }
      return [...by.values()].filter((x) => x.students.length > 1).map((x) => ({ students: x.students, text: workspaceSharedText(x.students.map((t) => o.who?.(t)?.name ?? t), x.path) }))
    },
    /** 给家长看的一行：学校会话开在哪。 */
    describe(student: string): string {
      if (mode() === 'school') return `学校会话开在：${PLACE_TEXT.school}「${ownOf(student)?.title ?? SCHOOL_WORKSPACE_TITLE}」`
      const w = o.presets.workspace(student)
      const p = studentPlace(student)
      const sh = sharing(student)
      const also = sh ? `；和「${sh.others.join('」「')}」在同一个工作区，按工作区存的记忆会共用` : ''
      if (p) return `学校会话开在：${PLACE_TEXT.student}（${p.path}，来自${w?.from === 'home' ? '绑定的会话' : '最近亲手聊天的会话'}），每类只留一个会话，一直接着用${also}`
      return `学校会话开在：${PLACE_TEXT.student}，还没找到她在哪个工作区，先开在${PLACE_TEXT.school}里她单独的位置`
    },
  }
}

export type SchoolPlaces = ReturnType<typeof createSchoolPlaces>
