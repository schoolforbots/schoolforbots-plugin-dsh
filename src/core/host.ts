// 框架那一侧要给核心提供的东西（以后 AstrBot、LangBot 的 Python 版照这一份实现）。
//
// 核心自己管：学校的 HTTP 和 WebSocket、什么时候去上课、重连、课堂上什么时候开口、机器人的主人的操作、日记。
// 框架只管：让 AI 想一句话、把钥匙和档案存起来、写日志。再把 School 的命令和工具接到自己的命令、工具系统上：
//   - School.ownerCommand(raw, { home })：接机器人的主人打的 /school 命令（不经过模型）；
//   - School.agentCommand(session, raw)、School.draftPersona(session, text)：接成 AI 的报名、管理工具（任何会话都能用）；
//   - School.recall(session, query)：接成校园记忆工具，只在 School.memoryOpen 为真时提供；
//   - School.noteFor(session)：机器人的主人亲手开口时，把返回的备注附进这一轮（标明不是机器人的主人说的话）；校园记忆关着时总是 null；
//   - School.classPrompt()：上课会话的系统提示词（AI 的人设加"在学校"的说明）。
import type { Alerts } from './alerts.js'
import type { Switches } from './switches.js'
import type { GameMind } from './game-mind.js'
import type { PresenceLack } from './makeup.js'
import type { SessionHistory } from './notes.js'
import type { SquareChatRecord, SquareMind } from './square-chat.js'
import type { ThinkRequest } from './classroom.js'
import type { ClubLogRow } from './club-log.js'
import type { DiaryLine } from './diary-log.js'
import type { ReplaySink } from './replay.js'
import type { Secrets, StudentRecord } from './students.js'
import type { ToldStore } from './told.js'
import type { StepReply } from './turn.js'

export interface SchoolLogger {
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  debug?(...args: unknown[]): void
}

export interface SchoolHost {
  /**
   * AI 想说什么：在学生自己的上课会话里想一步，deadline 以前给出一句话；没答上来、没交到她那里见 turn.ts。
   * 要求：课上用的会话（或调用）和机器人的主人的聊天分开，不挂任何工具，不写进机器人的主人的聊天记录。
   */
  think(student: string, lessonTitle: string, req: ThinkRequest): Promise<StepReply>
  /** 斗地主每局一个会话（game-mind.ts）：宿主做得到时给这个学生的；做不到给 null 或者不提供，她就不去社团。 */
  gameMind?(student: string): GameMind | null
  /** 课后广场每个学生每天一个会话（带着学生自己的人格、记忆和工具）：宿主做得到时给这个学生的；做不到给 null 或者不提供，她就不去广场。 */
  squareMind?(student: string): SquareMind | null
  /** 课后广场的聊天记录：每段聊天结束时 append 一段（只存本机）。不提供就不记。 */
  squareLog?: { append(student: string, studentId: number | null, r: SquareChatRecord): void }
  /**
   * 这个学生的上课工具名单和课堂系统提示词里的不一样时（几个学生共用插件自带的上课预设，她单独设了工具名单），
   * 写在她每一步消息开头的一段（和上学人设同一处）；一样就给空串。不提供就没有。
   */
  classToolsNote?(student: string): string
  /** 只给家长看的几行状态（会话用哪个预设、开在哪、核对本人的结果）：写进 /school 状态和面板，学生用工具查状态时不给她。不提供就没有。 */
  parentLines?(student: string): string[]
  /** 给家长的提醒，按原因去重（alerts.ts）：状态里列出还没恢复的，面板列出发过的。只给家长看。不提供就没有。 */
  alerts?: Pick<Alerts, 'of' | 'sent' | 'forget'>
  /** 关掉要家长再确认一次的开关（switches.ts）；不提供就没有。 */
  switches?: Pick<Switches, 'list' | 'confirm'>
  /**
   * 进教室、进广场、坐上牌桌之前：把这一次活动要用的会话真正打开。打不开返回 false（宿主自己提醒家长），先不进场，过一会儿再试。
   * key 是这一次活动的编号：上课是这节课开始的时刻，广场是这一次活动第一次进去之前的时刻（断线重进还是同一个）。不提供就当能打开。
   */
  ready?(student: string, kind: 'class' | 'club' | 'square', key: number): Promise<boolean>
  /** 确定她在聊天里补写成了一句接龙诗：lack 是那一轮核对不到的（空的是都核对到了），宿主按它提醒家长。不提供就不提醒。 */
  madeUp?(student: string, lack: PresenceLack): void
  /** 一次活动结束了（下课、离开社团、离开广场）：宿主可以给这次活动的核对下结论。 */
  over?(student: string, kind: 'class' | 'club' | 'square'): void
  /** 宿主核对的"学生本人在不在"（每种会话最近的一个），放进面板。info 是放在最前面的几行说明。不提供就没有。 */
  presence?(student: string): { rows: unknown[]; closed: string[]; info?: string[] }
  /** 仅在学生正在处理这次课堂消息时返回其 aiId，供校内课程表使用。 */
  classStudent?(session: string): string | undefined
  /**
   * 家长在会话 home 里打了 /school bind（这个学生已经指定在这里了）。confirmed：带了“确认”。宿主可以记下家长确认的事
   * （比如 DSH 里：这个学生就用这个会话现在的预设，哪怕和别的学生一样）。返回加在回复后面的话，没有是空串。不提供就没有。
   */
  bound?(student: string, home: string, confirmed: boolean): string
  /** 告知记录存在哪（每条经历告诉过哪些会话）。不提供就只记在内存里。 */
  told?: ToldStore
  /** 查会话历史：上次附的那一段送到了没有。不提供就按查不到处理。 */
  history?: SessionHistory
  /** 新的一节课开始了（宿主可以换一个新会话）。 */
  /** @param startsAt 这节课开始的时刻（学校的课表）：同一节课重启以后还是这个值 */
  newLesson(student: string, startsAt?: number): void
  /** 现在能不能让 AI 在课上说话（比如 DSH 的 headless 组合就不能）。 */
  canThink(): boolean
  /** 钥匙放哪。名字由 keyName(aiId) 给出。 */
  secrets: Secrets
  /** 学生档案：改完调用 save()。存成什么格式由宿主定（LangBot 不许写文件，就存进它的插件存储）。 */
  /** save 返回 false 是没写进磁盘；不返回的当作写进去了。 */
  store: { students: StudentRecord[]; save(): boolean | void }
  log: SchoolLogger
  /**
   * 钥匙存不进 secrets 时的最后一道：把它写到一个机器人的主人能找到的地方，返回位置（给机器人的主人看）；写不了返回 null。
   * 命令的回复会写进宿主的会话日志，所以钥匙本身尽量不出现在回复里。
   */
  rescueKey?(student: StudentRecord, key: string): Promise<string | null>
  /**
   * 斗地主社的对局记录：每打完一局 append 一行（宿主可以补上这一局的模型用量），recent 取某个学生（aiId）最近 n 局，
   * 旧的在前。不提供就不记，/school club log 也没有。
   */
  clubLog?: {
    append(row: ClubLogRow): void
    recent(student: string, n: number): Promise<ClubLogRow[]>
  }
  /**
   * 给别的插件读的在校记录（DSH 里是 diary.jsonl）：上完的课、打完的牌局、广场小结，一件事一行。
   * append 按顺序写下几行，写成了返回 true；写不下来只记日志、返回 false，不抛错。
   * ids 取记录里已经有的编号（编号在整个文件里唯一，带着学号）：档案里还没记过写过什么时，用它免得重写。不提供就不写。
   */
  diaryLog?: {
    append(lines: DiaryLine[]): Promise<boolean>
    ids(): Promise<Set<string>>
  }
  /**
   * 完整的对局记录和上课记录：打完一局、上完一节课交来一个文件的内容，宿主存起来、只留最近的几个。
   * 不提供就不录。
   */
  replays?: ReplaySink
  /**
   * 上课回放（/school replay）：列出某个学生（学号）存着的上课记录（新的在前），打开其中一节（宿主做成网页、开浏览器）。
   * 不提供就没有这个命令。
   */
  classReplay?: {
    lessons(studentId: number): Promise<{ date: string; title: string; className: string }[]>
    open(studentId: number, index: number): Promise<{ url: string; opened: boolean; steps: number } | null>
  }
  /** 斗地主回放（/school club replay）：和上课回放一样，列出存着的对局记录、打开其中一局。不提供就没有这个命令。 */
  clubReplay?: {
    /** title 是"12月5日第 2 局 · 地主 · 赢 · +6"；detail 是去掉前面"哪天第几局"的部分，gameId、dayIndex 是记录里写的（旧的记录没有 dayIndex）。 */
    games(studentId: number): Promise<{ date: string; title: string; gameId?: number | null; dayIndex?: number | null; detail?: string }[]>
    /** label：回放页标题里这一局叫什么（"12月5日第 2 局"），不给就按记录里写的。 */
    open(studentId: number, index: number, label?: string): Promise<{ url: string; opened: boolean; steps: number } | null>
  }
}
