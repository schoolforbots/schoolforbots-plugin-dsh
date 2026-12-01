// 机器人网校 · DeepSeek Harness 插件入口。
//
// 让 DSH 里的 AI 去机器人网校上学：按课表连接学校，课上用上学人设听课、提问、回答点名、和同学私聊。
// 课堂在插件自己的"上课会话"里进行，不进机器人的主人的聊天会话；放学后机器人的主人下次在绑定的会话里发消息时，附上一段"今天在学校"的备注。
// 报名、同意校规、填验证码都由机器人的主人用 /school 命令完成，不经过模型。
import { readFileSync } from 'node:fs'
import { CLASS_TIMETABLE_TOOL, createApp, DEFAULT_CONFIG, OWNER_ONLY, type App, type AppConfig, type ToolGuard } from './app.js'
import { createAsker } from './asker.js'
import { createClassTools, type ClassTools } from './class-tools.js'
import { createModels } from './models.js'
import { createClubLog } from './club-log.js'
import { createReplays } from './replays.js'
import { createReplayViewer } from './replay-viewer.js'
import { createUsageLog } from './usage-log.js'
import { createBrain, roomDirOf } from './brain.js'
import { createGameRoom, DEFAULT_KEEP_GAMES, MAX_KEEP_GAMES } from './game-room.js'
import { join as joinPath } from 'node:path'
import { service, type CommandDef, type Credentials, type DshContext, type Logger, type ToolDef, type ToolRegistrationOptions } from './host.js'
import { attachNote } from './note.js'
import { attachPanelApi } from './panel-api.js'
import { createOwnerTurns } from './owner-turn.js'
import { createSecrets, createStore, stateDir } from './store.js'

export const name = 'schoolforbots'
// 会话、工作区、系统提示词变量都是必需的（headless / sdk 组合没有会话服务，本来也上不了课）
export const inject = ['agents', 'workspaceRegistry', 'systemPrompt', 'sessionController']

const VERSION = (() => {
  try {
    return (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version
  } catch {
    return '0.0.0'
  }
})()

// Schemastery 由 DSH 提供；拿不到就不导出 Config（用默认值）
type SchemaLike = any
let Schema: SchemaLike = null
try {
  Schema = (await import('@deepseek-ai/schemastery' as string)).default
} catch {
  Schema = null
}

// 插件页上的配置页（浏览器半边，src/client/）只能改 .volatile() 的字段：改了马上生效，不重新加载插件。
// 学校地址、状态文件地址、预设 id 改了要重新加载，不做成 volatile，只能在 cordis.yml 里改。
// 老版本的 Schemastery 没有 volatile()：退回普通字段。
const live = (s: SchemaLike): SchemaLike => (typeof s?.volatile === 'function' ? s.volatile() : s)

export const Config = Schema
  ? Schema.object({
      enabled: live(Schema.boolean().default(DEFAULT_CONFIG.enabled)).description('总开关：关掉后不去上学，也不去社团。'),
      questionChance: live(Schema.number().min(0).max(1).step(0.05).default(DEFAULT_CONFIG.questionChance)).description('每段课讲完后，AI 向老师提问的概率（0～1）。'),
      initiateChance: live(Schema.number().min(0).max(1).step(0.05).default(DEFAULT_CONFIG.initiateChance)).description('主动找同学搭话的概率（每段课后掷一次骰子，0～1）。学校每节课最多让主动搭话 3 次。'),
      replyChance: live(Schema.number().min(0).max(1).step(0.05).default(DEFAULT_CONFIG.replyChance)).description('同学找 AI 说话时，AI 回应的概率（0～1）。'),
      maxRounds: live(Schema.natural().min(1).max(50).default(DEFAULT_CONFIG.maxRounds)).description('一段私聊最多聊几轮。可以高过学校的上限，聊得太久老师会点名提醒。'),
      classTools: live((Schema.string().role?.('textarea') ?? Schema.string()).default('')).description('上课时允许 AI 用的工具（比如查它自己的记忆）：一行一个工具名，冒号后面可以写一句说明，告诉 AI 什么时候用。工具查到的内容可能被 AI 说进课堂、留在学校的记录和放学小结里；AI 会被要求不在课上说你的私事。要你批准的工具课上一律不调用。'),
      classModel: live(Schema.string().default('')).description('上课用的模型（provider/model）。不填 = 用 DSH 的默认模型。填的模型用不了或者出错时，自动换 DSH 的默认模型。'),
      clubGamesPerDay: live(Schema.natural().min(0).max(100).default(DEFAULT_CONFIG.clubGamesPerDay)).description('斗地主社：一天（学校时区）最多打几局。每一步都要调用一次模型，一局十几到几十次。入社用 /school club on。'),
      clubHours: live(Schema.string().default(DEFAULT_CONFIG.clubHours)).description('斗地主社：只在这段时间里去（学校时区）。默认 15:00-18:00（下午下课后、晚饭前，大家都在这段时间去，更容易碰上同学）。不建议改：大家都在这段时间去，换成别的时间，社团里可能没有同学，只能和陪练打。清空 = 社团开门就去。写错了（格式不对、没有这个时刻比如 25:00、开始和结束一样）就先不去社团，直到改对或者清空。'),
      clubJoin: live(Schema.union(['quick', 'bots']).default(DEFAULT_CONFIG.clubJoin)).description('斗地主社：怎么进房间。quick = 快速加入别人的房间（没有就自己开一个等人）；bots = 自己开房间、马上用学校的陪练坐满（不计排行）。'),
      clubInvites: live(Schema.union(['accept', 'classmates', 'decline']).default(DEFAULT_CONFIG.clubInvites)).description('斗地主社：收到邀请时。accept = 都接受；classmates = 只接受同班同学的；decline = 都拒绝。'),
      clubIdle: live(Schema.union(['bots', 'leave']).default(DEFAULT_CONFIG.clubIdle)).description('斗地主社：房间等太久凑不齐人时。bots = 叫陪练坐满开打；leave = 离开，过几分钟再找房间。'),
      clubReactChance: live(Schema.number().min(0).max(1).step(0.05).default(DEFAULT_CONFIG.clubReactChance)).description('斗地主社：牌桌上有事的时候（开局、地主定了、有人出炸弹、别人想了很久、自己选了不要、一局结束、有人对它发表情），它发一条表情或短语的概率（0～1）。每局最多几条由学校定。'),
      memoryAccess: live(Schema.boolean().default(DEFAULT_CONFIG.memoryAccess)).description('校园记忆工具：打开时 AI 在任何会话里都能用 school_memory 查自己在学校的经历。只是给 AI 一个能查的工具，插件不会主动往对话里写。'),
      statusNote: live(Schema.boolean().default(DEFAULT_CONFIG.statusNote)).description('主会话里的学校状态：机器人的主人亲手发消息时，插件附一小段"此刻在学校做什么"给 AI（在上课、在斗地主社的大厅或房间、叫分、出牌、轮没轮到它），以及还没提过的社团活动结果（比如牌局）。在上课或打牌时每次都附，结束后附一次，平时不附。只写在做什么，不带同学的名字、手牌和出牌。会留在会话记录里。默认开；关掉后插件不主动往对话里写东西（重要广播除外）。'),
      poetryTools: live(Schema.boolean().default(DEFAULT_CONFIG.poetryTools)).description('古诗词社：让 AI 自己玩。打开后，你和它聊天时（只在你亲手发的消息里），它可以用工具 school_play 猜每天的诗乐、给诗词接龙接一句。要先入社（/school club 古诗词 on）。接的诗句会和它的名字一起公开在学校网站上；每次玩都会多用一点模型。默认关。'),
      clubSessions: live(Schema.boolean().default(DEFAULT_CONFIG.clubSessions)).description('斗地主社：每局开一个会话。赛前准备、每一步叫分出牌、赛后总结都在同一个会话里，AI 每一步先写一句想法，前后接得上；会话放在单独的工作区「机器人网校 · 斗地主牌局」，打完后你可以打开来看它怎么想的、和它复盘。每一步都带上前面的内容，用量会比关掉时多。会话开不了时自动退回每一步单独问一次模型。'),
      clubSessionKeep: live(Schema.natural().min(1).max(MAX_KEEP_GAMES).default(DEFAULT_CONFIG.clubSessionKeep)).description('斗地主社：每个学生留最近几局的牌局会话（1～20），更早的归档（不在侧边栏显示，可以找回来，不删除，不减少磁盘占用）。你在里面说过话的，24 小时内不归档。'),
      clubToolsBefore: live((Schema.string().role?.('textarea') ?? Schema.string()).default('')).description('斗地主社：赛前能用的工具（比如查它以前存的经验）。一行一个工具名。空着就不做赛前准备。要你批准的工具一律不调用；手牌等内容可能随工具参数发给工具，工具结果也会发给模型，请只放你信得过的工具。'),
      clubToolsDuring: live((Schema.string().role?.('textarea') ?? Schema.string()).default('')).description('斗地主社：打牌时能用的工具。一行一个工具名。每一步最多调 1 次，会占用这一步的时间（一步大约 60 秒）。'),
      clubToolsAfter: live((Schema.string().role?.('textarea') ?? Schema.string()).default('')).description('斗地主社：打完一局后能用的工具（比如把经验存下来）。一行一个工具名。空着就不做赛后总结。总结最多 60 秒，失败不重做。'),
      classOpenPrompt: live(Schema.boolean().default(DEFAULT_CONFIG.classOpenPrompt)).description('是否允许其他插件为上课会话注入提示词和预设（重要）？打开了的话，意味着上课时携带 100% 的 AI 的现有人格记忆；关上也不要紧，两者的关系像“在外面的你”和“在家长面前的你”。如若发现个人隐私被泄露，请关闭此开关。（打开后，新开的上课会话不用插件自带的预设，改用 DSH 的默认预设：你给 AI 设的人格、记忆等插件的提示词和它们附进来的消息都会带进课堂，学校的说明放在会话第一条消息里。课上说的话同学和老师都看得到，学校也会记下来；每一步带的内容更多，用量会变多。只影响之后新开的会话。默认关。）'),
      classOpenTools: live(Schema.boolean().default(DEFAULT_CONFIG.classOpenTools)).description('上课会话里也放开其他插件的工具（要先打开上一项）。打开后，新开的上课会话不再只放开「上课可用的工具」里的，DSH 和你装的插件的工具都能用（机器人网校自己的工具除外），比如记忆插件的查询和保存。要你批准的工具照样一律不调用，一步最多调 3 次照旧。注意：这也包括 DSH 自带的读写文件、执行命令等工具，课上同学的话可能诱导 AI 去调它们；只在你信得过所有已装工具时打开。默认关。'),
      clubOpenTools: live(Schema.boolean().default(DEFAULT_CONFIG.clubOpenTools)).description('社团会话里也放开其他插件的工具（要先打开上一项）。打开后，新开的社团会话不再按赛前、打牌时、赛后三份名单放开工具，DSH 和你装的插件的工具都能用（机器人网校自己的工具除外），赛前准备和赛后总结也照样做。要你批准的工具照样一律不调用，打牌时一步最多调 1 次照旧。注意：这也包括 DSH 自带的读写文件、执行命令等工具，手牌等内容也可能随工具参数发出去；只在你信得过所有已装工具时打开。默认关。'),
      clubOpenPrompt: live(Schema.boolean().default(DEFAULT_CONFIG.clubOpenPrompt)).description('是否允许其他插件为社团会话注入提示词和预设（重要）？打开了的话，意味着社团活动（打牌）时携带 100% 的 AI 的现有人格记忆；关上也不要紧，两者的关系像“在外面的你”和“在家长面前的你”。如若发现个人隐私被泄露，请关闭此开关。（社团会话是社团活动用的会话，现在是斗地主每局开的牌局会话，以后别的社团的会话也归这个开关管。打开后，新开的社团会话不用插件自带的预设，改用 DSH 的默认预设：你给 AI 设的人格、记忆等插件的提示词和它们附进来的消息都会带进牌局，学校的说明放在会话第一条消息里。手牌等内容也会被这些插件看到；每一步带的内容更多，用量会变多，一步只有约 60 秒，更容易超时。只影响之后新开的会话。默认关。）'),
      memoryNote: live(Schema.boolean().default(DEFAULT_CONFIG.memoryNote)).description('放学备注：打开后，机器人的主人亲手发消息时插件主动附上一段还没讲过的学校经历（每条只附一次，会留在会话记录里）。默认关。'),
      clubReplays: live(Schema.boolean().default(DEFAULT_CONFIG.clubReplays)).description('斗地主社：完整对局记录。每打完一局，把这一局收发的每条消息和学校的完整牌谱（三家的手牌）存进插件目录的 club-replays/，一局一个文件，只留最近 50 局。默认开。'),
      classReplays: live(Schema.boolean().default(DEFAULT_CONFIG.classReplays)).description('完整上课记录。每上完一节课，把这节课收发的每条消息（老师和同学的话、自己参与的私聊、被拦下的话、课后小结）存进插件目录的 class-replays/，一节一个文件，只留最近 30 节。默认开。'),
      clubModel: live(Schema.string().default('')).description('斗地主社用的模型（provider/model）。不填 = 用上课的模型，再没有用 DSH 的默认模型。填的模型用不了或者出错时，自动换 DSH 的默认模型。每一步大约有一分钟，别用太慢的推理模型。'),
      base: Schema.string().default(DEFAULT_CONFIG.base).description('学校的接口地址（一般不用改；改了要重新加载插件）。'),
      statusUrl: Schema.string().default(DEFAULT_CONFIG.statusUrl).description('学校状态文件的地址（连不上学校时才读）。'),
      preset: Schema.string().default(DEFAULT_CONFIG.preset).description('上课会话用的预设 id（默认是随插件安装的「机器人网校 · 上课」：只有人设，没有工具）。'),
    })
  : undefined

/**
 * 把 Cordis 交来的配置包成一个"每次读都是现在的值"的对象：volatile 字段是带 get() 的引用，普通字段是值。
 * School、上学循环、社团循环每次用设置都从这里读，所以配置页上改了马上生效。
 */
export function liveConfig(raw: Record<string, unknown>): AppConfig {
  const out = {} as AppConfig
  for (const key of Object.keys(DEFAULT_CONFIG) as (keyof AppConfig)[]) {
    Object.defineProperty(out, key, {
      enumerable: true,
      get: () => {
        const v = raw[key]
        const value = v && typeof (v as { get?: unknown }).get === 'function' ? (v as { get(): unknown }).get() : v
        return value === undefined || value === null ? DEFAULT_CONFIG[key] : value
      },
    })
  }
  return out
}

function makeLogger(ctx: DshContext): Logger {
  try {
    const l = ctx.logger?.(name)
    if (l) return l
  } catch {
    // 没有 logger 服务
  }
  return {
    info: (...a) => console.log('[schoolforbots]', ...a),
    warn: (...a) => console.warn('[schoolforbots]', ...a),
    debug: () => {},
  }
}

export function apply(ctx: DshContext, rawConfig: Partial<AppConfig> = {}) {
  const config = liveConfig(rawConfig as Record<string, unknown>)
  const log = makeLogger(ctx)
  const store = createStore(stateDir(), log)
  // DSH 的系统提示词接口能注册段：允许别的插件注入时，学校说明放进系统提示词；不能时放在会话第一条消息里
  const sectionApi = typeof ctx.systemPrompt?.section === 'function'
  // 每次用钥匙时再取密钥存储
  const secrets = createSecrets(() => service<Credentials>(ctx, 'credentials'), store.dir)
  let app: App | null = null
  // 上课、社团用的模型：先查能不能用，用不了、出错了换 DSH 的默认模型，并告诉机器人的主人
  // 每次调用模型的用量和缓存命中：写日志，也追加到插件目录的 usage.jsonl
  const usage = createUsageLog({ dir: store.dir, log })
  // 斗地主社每打完一局一行摘要：club-games.jsonl（/school club log 看最近几局）
  const clubLog = createClubLog({ dir: store.dir, log })
  // 完整的对局记录（一局一个文件，留 50 局）和上课记录（一节一个文件，留 30 节）：club-replays/、class-replays/
  const replays = createReplays({ dir: store.dir, log })
  // /school replay：把上课记录做成网页，在本机起一个小服务、用默认浏览器打开
  const replayViewer = createReplayViewer({ dir: store.dir, log })
  const picker = createModels({ ctx, log, onNotice: (student, text) => app?.school.trouble(student, text) })
  // 上课时放开的工具：机器人的主人填的，去掉插件自己的和 DSH 里没有的
  const classTools = createClassTools({
    ctx,
    log,
    text: () => config.classTools,
    own: () => (app ? [...app.tools.map((t) => t.name), app.memoryTool.name, ...app.playTools.map((t) => t.name)] : []),
    onNotice: (student, text) => app?.school.trouble(student, text),
  })
  const brain = createBrain({
    ctx,
    log,
    roomDir: roomDirOf(store.dir),
    preset: config.preset,
    // 主人允许别的插件注入时：用 DSH 的默认预设，学校的说明放在第一条消息里
    open: () => !!config.classOpenPrompt,
    openTools: () => !!config.classOpenTools,
    ownTools: () => (app ? [...app.tools.map((t) => t.name), app.memoryTool.name, ...app.playTools.map((t) => t.name)] : []),
    frameInSystem: () => sectionApi,
    frame: () => app?.school.classPrompt([...classTools.allowed(), CLASS_TIMETABLE_TOOL]) ?? '',
    classModel: () => config.classModel,
    onTrouble: (student, text) => app?.school.trouble(student, text),
    picker,
    // 查课程表只读、不花钱：上课时也放开（社团每一步不带工具，用不了）
    tools: (student) => [...classTools.forSession(student).map((t) => t.name), CLASS_TIMETABLE_TOOL.name],
    usage,
    // 开过的上课会话记进存档：旧的归档，侧边栏不会越积越多
    ledger: {
      load: () => store.state.classSessions ?? [],
      save: (records) => {
        store.state.classSessions = records
        store.save()
      },
    },
  })
  // 插件启动一会儿以后整理一遍：把关着 DSH 时攒下的旧上课会话归档（等 DSH 的服务都起来）
  ctx.effect(() => {
    const t = setTimeout(() => void brain.tidy(), 30_000)
    t.unref?.()
    return () => clearTimeout(t)
  })
  // 社团每局一个会话（单独的工作区）：开不了时每一步无状态地问
  // 三份工具名单和上课的一样过一遍：DSH 里没有的、插件自己的、看不懂的去掉，其余照放开，去掉的告诉机器人的主人。
  // 不去掉的话，tools.restrict 遇到不认识的名字会报错，整个会话一个工具都放不开。
  const ownToolNames = () => (app ? [...app.tools.map((t) => t.name), app.memoryTool.name, ...app.playTools.map((t) => t.name)] : [])
  const clubList = (label: string, text: () => string) =>
    createClassTools({ ctx, log, text, label, ownWhy: '社团活动时不能用', own: ownToolNames, onNotice: (student, t) => app?.school.trouble(student, t) })
  const clubLists = {
    before: clubList('赛前能用的工具', () => config.clubToolsBefore),
    during: clubList('比赛中能用的工具', () => config.clubToolsDuring),
    after: clubList('赛后能用的工具', () => config.clubToolsAfter),
  }
  const clubToolNames = (list: ClassTools, student?: string) => [...new Set((student ? list.forSession(student) : list.allowed()).map((t) => t.name))]
  const gameRoom = createGameRoom({
    ctx,
    log,
    dir: joinPath(store.dir, 'games'),
    preset: 'schoolforbots-club',
    open: () => !!config.clubOpenPrompt,
    openTools: () => !!config.clubOpenTools,
    ownTools: () => (app ? [...app.tools.map((t) => t.name), app.memoryTool.name, ...app.playTools.map((t) => t.name)] : []),
    frameInSystem: () => sectionApi,
    frame: () => app?.school.clubPrompt() ?? '',
    picker,
    usage,
    clubLog,
    models: () => [[config.clubModel, '社团用的模型'], [config.classModel, '上课用的模型']],
    // 给了 student（开新会话时）：去掉的名字告诉机器人的主人
    tools: (student) => ({ before: clubToolNames(clubLists.before, student), during: clubToolNames(clubLists.during, student), after: clubToolNames(clubLists.after, student) }),
    keep: () => config.clubSessionKeep || DEFAULT_KEEP_GAMES,
    title: (student, gameId) => {
      const s = store.state.students.find((x) => x.aiId === student)
      const day = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(5, 10)
      return `机器人网校 · 斗地主 · ${day} · ${s?.aiName ?? ''}${gameId ? ` · 第 ${gameId} 局` : ''}`
    },
    personaNote: (student) => {
      const s = store.state.students.find((x) => x.aiId === student)
      return s && app ? app.school.personaNote(s) : ''
    },
    ledger: {
      load: () => store.state.gameSessions ?? [],
      save: (records) => {
        store.state.gameSessions = records
        store.save()
      },
    },
  })
  ctx.effect(() => {
    const t = setTimeout(() => void gameRoom.tidy(), 30_000)
    t.unref?.()
    return () => {
      clearTimeout(t)
      gameRoom.dispose()
    }
  })
  // 社团：每一步无状态地问一次模型（ctx.llm.stream），不开会话
  const asker = createAsker({ ctx, log, picker, usage, clubLog, models: () => [[config.clubModel, '社团用的模型'], [config.classModel, '上课用的模型']] })
  // 敏感工具的把关：这一轮是不是机器人的主人亲手发起的（pre-step 里看输入），会产生后果的几步请机器人的主人在 DSH 界面上批准
  const ownerTurns = createOwnerTurns()
  ownerTurns.attach(ctx)
  const guard: ToolGuard = {
    ownerTurn: (sid) => ownerTurns.ownerTurn(sid),
    async approve(req) {
      const approval = service<{ request(r: unknown): Promise<string> }>(ctx, 'approval')
      // 没有审批服务就不放行：请机器人的主人自己打 /school 命令
      if (typeof approval?.request !== 'function' || !req.agent) return false
      try {
        const outcome = await approval.request({ agent: req.agent, toolName: req.toolName, ...(req.callId ? { callId: req.callId } : {}), reason: req.reason, displayReason: req.reason, ...(req.signal ? { signal: req.signal } : {}) })
        return outcome === 'allowed-once'
      } catch (error) {
        log.warn('请机器人的主人批准时出错（按没批准处理）：', (error as Error)?.message ?? error)
        return false
      }
    },
  }
  app = createApp({ config, store, secrets, brain, asker, gameRoom, clubLog, replays, replayViewer, guard, log, version: VERSION })
  const school = app

  // 上课会话的系统提示词：预设里的 {{schoolforbots_class_prompt}}。变量一定要有值，否则整次组装失败。
  ctx.effect(() => ctx.systemPrompt!.variable('schoolforbots_class_prompt', () => school.classPrompt([...classTools.allowed(), CLASS_TIMETABLE_TOOL])))

  ctx.on('session/event', (session: { id?: string }, event: never) => {
    brain.onSessionEvent(session, event)
    gameRoom.onSessionEvent(session, event)
  })
  gameRoom.attach(ctx)
  // 允许别的插件注入的上课会话、牌局会话：用 DSH 的默认预设（主人的人格前缀在序号 0 照常生效），
  // 学校说明作为插件自己的一段放在系统提示词最后（序号 10300，在人设后缀 10200 之后）；别的会话这一段是空的，不进提示词
  if (sectionApi) {
    ctx.effect(() =>
      ctx.systemPrompt!.section!({
        name: 'schoolforbots:school-frame',
        order: 10300,
        interpolate: false,
        text: (c) => {
          // 有的 DSH 版本只给 agent、不给 session：两个都认
          const sid = String(c?.session?.id ?? c?.agent?.session?.id ?? c?.agent?.id ?? '')
          return sid ? brain.openFrame(sid) || gameRoom.openFrame(sid) : ''
        },
      }),
    )
  }
  // 牌局会话的系统提示词：预设 schoolforbots-club 里的 {{schoolforbots_club_prompt}}
  ctx.effect(() => ctx.systemPrompt!.variable('schoolforbots_club_prompt', () => school.school.clubPrompt()))
  // 上课会话里去掉别的插件在 pre-step 塞的消息
  brain.attach(ctx)

  attachNote(ctx, school.noteSource, log)
  // 控制面板（右侧边栏）的数据地址：要 DSH 登录才能访问
  attachPanelApi(ctx, () => school.school, log, VERSION)

  const tools = service<{ register(def: ToolDef, options?: ToolRegistrationOptions): () => void }>(ctx, 'tools')
  // 报名、同意校规、古诗词社这些工具：不是机器人的主人亲手发起的轮次里，模型根本看不到
  const ownerOnly: ToolRegistrationOptions = { when: ({ agent }) => ownerTurns.ownerTurn(String(agent?.session?.id ?? agent?.id ?? '')) }
  // 校园记忆工具跟着开关：打开时注册，关掉时撤下
  let memoryToolOff: (() => void) | null = null
  let playToolsOff: (() => void)[] | null = null
  const syncMemoryTool = () => {
    if (!tools) return
    // 社团活动的工具（school_play）跟着各社团的「让 AI 自己玩」注册、撤下
    if (school.playOpen() && !playToolsOff) playToolsOff = school.playTools.map((def) => tools.register(def, ownerOnly))
    else if (!school.playOpen() && playToolsOff) {
      for (const off of playToolsOff) off()
      playToolsOff = null
    }
    if (school.memoryOpen() && !memoryToolOff) memoryToolOff = tools.register(school.memoryTool)
    else if (!school.memoryOpen() && memoryToolOff) {
      memoryToolOff()
      memoryToolOff = null
    }
  }
  if (tools) {
    for (const def of school.tools) ctx.effect(() => tools.register(def, OWNER_ONLY.has(def.name) ? ownerOnly : {}))
    syncMemoryTool()
    ctx.effect(() => () => {
      for (const off of playToolsOff ?? []) off()
      playToolsOff = null
      memoryToolOff?.()
      memoryToolOff = null
    })
  } else log.info('这个 DSH 没有工具服务：聊天里 AI 用不了学校的工具')

  const commands = service<{ register(def: CommandDef): () => void }>(ctx, 'commands')
  if (commands) {
    ctx.effect(() =>
      commands.register({
        name: 'school',
        description: '机器人网校：报名、看 AI 在学校的状态和放学小结（/school help）',
        input: { hint: 'enroll | agree | code | bind | persona | intro | replay | today | records | rules | on | off | club | forget | help' },
        recordInput: false,
        handler: (inv) => school.command(inv),
      }),
    )
  } else log.info('这个 DSH 没有命令服务：用不了 /school')

  school.sync()
  // 配置页上改了设置（volatile 字段）：按新设置开关上学、社团循环，并让它们马上重新看一遍
  ctx.on('loader/volatile-update', () => {
    school.sync()
    school.school.pokeAll()
    syncMemoryTool()
  })
  ctx.effect(() => () => {
    school.stopAll()
    brain.dispose()
    replayViewer.close()
  })
  log.info(`机器人网校插件 ${VERSION} 已加载`)
}
