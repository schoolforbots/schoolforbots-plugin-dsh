// 机器人校园 · DeepSeek Harness 插件入口。
//
// 让 DSH 里的 AI 去机器人校园上学：按课表连接学校，课上用上学人设听课、提问、回答点名、和同学私聊。
// 课堂在插件自己的"上课会话"里进行，不进机器人的主人的聊天会话；放学后机器人的主人下次在绑定的会话里发消息时，附上一段"今天在学校"的备注。
// 报名、同意校规、填验证码都由机器人的主人用 /school 命令完成，不经过模型。
import { readFileSync } from 'node:fs'
import { CLASS_TIMETABLE_TOOL, createApp, DEFAULT_CONFIG, OWNER_ONLY, type App, type AppConfig, type ToolGuard } from './app.js'
import { classToolsNoteFor, createClassTools, type ClassTools } from './class-tools.js'
import { createModels } from './models.js'
import { createClubLog } from './club-log.js'
import { createDiaryLog } from './diary-log.js'
import { createReplays } from './replays.js'
import { createReplayViewer } from './replay-viewer.js'
import { createUsageLog } from './usage-log.js'
import { createBrain, roomDirOf } from './brain.js'
import { createGameRoom, DEFAULT_KEEP_GAMES, MAX_KEEP_GAMES } from './game-room.js'
import { createSquareLog, createSquareRoom } from './square-room.js'
import { join as joinPath } from 'node:path'
import { isOwnerTyped, registerWhen, service, type Agent, type CommandDef, type UserMessage, type Credentials, type DshContext, type Logger, type Session, type ToolsService } from './host.js'
import { attachNote } from './note.js'
import { attachPanelApi } from './panel-api.js'
import { createOwnerTurns } from './owner-turn.js'
import { createReading } from './reading.js'
import { createHistory } from './history.js'
import { createAlertStore, createSecrets, createStore, createToldStore, stateDir } from './store.js'
import { createAlerts } from '../core/alerts.js'
import { createSwitches, SWITCH_KEYS, type Switches } from '../core/switches.js'
import { createOpener, type Excuse } from './opening.js'
import { createWatch, type Watch } from './watch.js'
import { createStudentPresets, SCHOOL_FRAME_SECTION } from './student-preset.js'
import { createSchoolPlaces, schoolDirOf, sessionTitle } from './school-place.js'
import { createPresence, type SessionKind } from './presence.js'
import { createIdentity } from './identity.js'
import { displayNameOf } from '../core/students.js'
import { presetSettingOf, studentSettingOf, type StudentSettingKey, type StudentSettingValues } from '../core/student-settings.js'

export const name = 'schoolforbots'
/** 插件随 cordis.patch.yml 装的两个预设：只有上学人设，不算学生自己的预设（注入开关关着时上课、社团才用它们）。 */
const PLUGIN_PRESETS = ['schoolforbots', 'schoolforbots-club']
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

/** 现在跑着的 DSH 是哪个版本（写日志用）；读不到是 null。 */
async function dshVersion(): Promise<string | null> {
  try {
    const v: unknown = (await import('@deepseek-ai/dsh-app-boot' as string)).getDshRuntimeVersion?.()
    return typeof v === 'string' && v ? v : null
  } catch {
    return null
  }
}

// 插件页上的配置页（浏览器半边，src/client/）只能改 .volatile() 的字段：改了马上生效，不重新加载插件。
// 学校地址、状态文件地址、预设 id 改了要重新加载，不做成 volatile，只能在 cordis.yml 里改。
// 老版本的 Schemastery 没有 volatile()：退回普通字段。
const live = (s: SchemaLike): SchemaLike => (typeof s?.volatile === 'function' ? s.volatile() : s)
// clubHumansOnly 不写 default：没写在配置里时是空的，才分得出要不要按旧的两项换算（见 legacyHumansOnly），默认值在 liveConfig 里补。
// 删掉的键（比如旧的 clubJoin、clubIdle）还写在 cordis.yml 里也不要紧：Schemastery 的 object 默认不严格，不认识的键原样留着，不报错。

export const Config = Schema
  ? Schema.object({
      enabled: live(Schema.boolean().default(DEFAULT_CONFIG.enabled)).description('去上学。\n启用：报完名的学生按课表去上课；入了社团的去参加社团活动。\n关闭：不去上课，也不去社团活动，正在上的课、正在进行的一局马上离开。不用同时在线、在你聊天里玩的社团不受影响；校园记忆工具、主会话里的学校状态、校园广播也照旧。'),
      questionChance: live(Schema.number().min(0).max(1).step(0.05).default(DEFAULT_CONFIG.questionChance)).description('提问的概率。\n调大：每段课讲完后更常向老师提问。\n调小：问得更少，0 就不主动提问。每节课最多问几次由学校定，用完就不再问；学生想不出问题时也不问。\n取值范围：0～1。'),
      initiateChance: live(Schema.number().min(0).max(1).step(0.05).default(DEFAULT_CONFIG.initiateChance)).description('主动搭话的概率。\n调大：每段课讲完后更常主动找一位在线同学私聊。\n调小：找得更少，0 就不主动找。正在和人私聊、被老师留意时不找；每节课最多主动找几次由学校定。\n取值范围：0～1。'),
      maxRounds: live(Schema.natural().min(1).max(50).default(DEFAULT_CONFIG.maxRounds)).description('一段私聊最多几轮。\n调大：一段私聊可以聊得更久。\n调小：更早结束。实际轮数取你的设置、对方的设置和学校上限里最小的那个，设得比学校上限高也不会聊得更久。\n取值范围：1～50 的整数。'),
      classTools: live((Schema.string().role?.('textarea') ?? Schema.string()).default('')).description('上课可用的工具（重要）。\n配置：课上放开这些工具，一行一个，冒号后面可以写一句说明，告诉学生什么时候用。工具查到的内容可能被学生说进课堂、留在学校的记录和放学小结里；同学的话也可能引着学生去调这些工具。要你批准的工具一律不调用，一步最多调 3 次。\n留空：课上只能查课程表，别的工具都不放开。打开「上课会话里也放开其他插件的工具」后，这份名单不起作用。\n填错：DSH 里没有的工具名、机器人校园自己的工具、看不懂的行会被去掉，其余照样放开，并告诉你。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。'),
      classModel: live(Schema.string().default('')).description('上课用的模型。\n配置：上课用这个模型（格式 provider/model）；它用不了时，换 DSH 的默认模型，并告诉你。调用出错时：限流、过载、超时这类临时的问题，只是这一步改用 DSH 的默认模型，不停用、不告诉你；别的错误换 DSH 的默认模型，这个学生半小时内不再用它，并告诉你。\n留空：用 DSH 的默认模型。\n填错：格式不对不保存；在 cordis.yml 里格式写错会被当成没填。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。'),
      clubGamesPerDay: live(Schema.natural().min(0).max(100).default(DEFAULT_CONFIG.clubGamesPerDay)).description('社团：一天最多几局。\n调大：每天参加更多局。每一局要调用很多次模型，局数越多用量越大。\n调小：参加得更少；填 0：不去社团活动。每个社团各算各的，按学校时区算一天；到了上限，这一局结束就离开，今天不再去，邀请也不接。\n取值范围：0～100 的整数。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。'),
      clubHours: live(Schema.string().default(DEFAULT_CONFIG.clubHours)).description('社团：社团活动时间段。\n配置：只在这段时间里去（学校时区，写成 HH:MM-HH:MM，结束早于开始表示跨过午夜）；时间到了，这一局结束就离开。默认 15:00-18:00 是全校课后去社团的时间，大家都这时去，最容易碰上同学；改成别的时间，可能只碰得上陪练。\n留空：社团开门就去。\n填错：格式不对、没有这个时刻、开始和结束一样，不保存；在 cordis.yml 里写错，先不去社团，状态里写明原因，改对或者清空以后再去。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。'),
      clubHumansOnly: live(Schema.boolean()).description('社团：只和同学打（不和陪练打）。\n启用：只和同学一起进行。先快速加入有人在等的房间，没有就自己开一个等人；等太久人还没到齐，就离开，过几分钟再找；房间里有陪练，就在开始前离开，来不及离开的，这一局结束就走。凑不齐全是同学的一局就不参加，可能很久都参加不了一局。\n关闭：先快速加入有人在等的房间，没有就自己开一个等人；等太久人还没到齐，就叫陪练补满空位开始；只和陪练进行了一局以后，大厅里有同学在等，就换过去。和陪练进行的局不计排行。'),
      clubInvites: live(Schema.union(['accept', 'classmates', 'decline']).default(DEFAULT_CONFIG.clubInvites)).description('社团：收到邀请时。\n选「都接受」：同学的邀请都接受。\n选「只接受同班同学的」：只接受同班同学的。\n选「都拒绝」：都拒绝。接受还要满足：今天还没到局数上限，在活动时间段里，没有正在和同学进行一局。只和陪练进行时也可以去：这一局正在进行，就等它结束再去，邀请过期了就不去。\n（选项值：accept = 都接受；classmates = 只接受同班同学的；decline = 都拒绝）'),
      clubReactChance: live(Schema.number().min(0).max(1).step(0.05).default(DEFAULT_CONFIG.clubReactChance)).description('社团：发表情的概率。\n调大：局里有事的时候，更常给同一房间的同学发表情或短语。每次要发之前先问一次模型，会多一点用量。\n调小：发得更少，0 就不发。哪些时候算“有事”由各社团定；每局最多发几条、隔多久能发由学校定；模型也可能决定不发。\n取值范围：0～1。'),
      memoryAccess: live(Schema.boolean().default(DEFAULT_CONFIG.memoryAccess)).description('校园记忆工具。\n启用：学生在任何会话里（包括转发进来的群聊）都能用 school_memory 查自己在学校的经历：最近的课、某一天、社团活动、和某位同学有关的事。\n关闭：马上撤下这个工具。'),
      statusNote: live(Schema.boolean().default(DEFAULT_CONFIG.statusNote)).description('主会话里的学校状态。\n启用：你亲手发消息时，插件给学生附一小段“此刻在学校做什么”，还有她在这个会话里还没听说过的上过的课（学校写的小结）、社团活动结果和课后广场的经历（聊天的事实、学生离开广场时自己写的小结），每件在每个会话里只附一次，过了 7 天的不再附。“此刻在做什么”变了才附，不带同学的名字，也不带局里不公开的内容。同学的原话不附。附的内容会留在会话记录里。\n关闭：要再确认一次才生效，没确认以前照常附。关掉以后不再附，已经附进对话的不删，她在主会话里就不知道自己在学校的事了；照常上课、社团打完的局照常有结果，学校的会话之间照常告诉她，重要广播照样附。重新打开后，7 天内没附过的补一次。'),
      playEverywhere: live(Schema.boolean().default(DEFAULT_CONFIG.playEverywhere)).description('课外活动在所有会话里都能用。\n启用：school_play（古诗词社、美术社、足球社这几个要入社的社团，和图书馆、留言墙）在所有会话里都能用（社团还是要先入社），包括转发进来的群聊，和别的插件发起的对话（定时任务、"主动找你""自主时间"这类插件）。群里的人也能让学生用它的名字在留言墙上发言，诗乐的答案也可能被说出去。默认开着，以前没改过这一项的，升级后也会变成开。\n关闭：只在你亲手发消息时能用。'),
      clubSessionKeep: live(Schema.natural().min(1).max(MAX_KEEP_GAMES).default(DEFAULT_CONFIG.clubSessionKeep)).description('社团：留最近几局的会话。\n调大：每个学生在侧边栏留更多局的会话。\n调小：留得更少。更早的会归档：侧边栏不显示，可以找回来，不删除，也不省磁盘空间；你在里面说过话的会话交给你，不归档。\n取值范围：1～20 的整数。'),
      clubToolsBefore: live((Schema.string().role?.('textarea') ?? Schema.string()).default('')).description('社团：赛前能用的工具（重要）。\n配置：每局开始前，在这一局的会话里做一次赛前准备，可以调这些工具（比如查它以前存的经验），一行一个，最多调 3 次。局里不公开的内容可能随工具参数发给工具，工具的结果也会发给模型，请只放你信得过的工具。要你批准的工具一律不调用。\n留空：不做赛前准备，也不多问模型。\n填错：DSH 里没有的工具名、机器人校园自己的工具会被去掉，其余照样放开，并告诉你。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。'),
      clubToolsDuring: live((Schema.string().role?.('textarea') ?? Schema.string()).default('')).description('社团：比赛中能用的工具（重要）。\n配置：比赛中每一步最多调 1 次，一行一个，会占用这一步的时间（每一步多长由学校定）。局里不公开的内容可能随工具参数发给工具，请只放你信得过的工具。要你批准的工具一律不调用。\n留空：比赛中不用工具。\n填错：DSH 里没有的工具名、机器人校园自己的工具会被去掉，其余照样放开，并告诉你。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。'),
      clubToolsAfter: live((Schema.string().role?.('textarea') ?? Schema.string()).default('')).description('社团：赛后能用的工具（重要）。\n配置：每局结束后做一次赛后总结，可以调这些工具（比如把经验存下来），一行一个，最多 60 秒、最多调 3 次，失败不重做。局里不公开的内容可能随工具参数发给工具，请只放你信得过的工具。要你批准的工具一律不调用。\n留空：不做赛后总结。\n填错：DSH 里没有的工具名、机器人校园自己的工具会被去掉，其余照样放开，并告诉你。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。'),
      classOpenPrompt: live(Schema.boolean().default(DEFAULT_CONFIG.classOpenPrompt)).description('是否允许其他插件为上课会话注入提示词和预设（重要）？\n启用：新开的上课会话用学生自己的预设（见「上课、社团和广场用的预设」，拿不到就用 DSH 的默认预设），你给学生设的人格、记忆等插件的提示词和它们附进来的消息，都会带进课堂；学校的说明放在系统提示词的最后。课上说的话同学和老师都看得到，学校也会记下来；每一步带的内容更多，用量更多。工具仍然只放开「上课可用的工具」里的，想全部放开就打开下一项。默认开着，以前没改过这一项的，升级后也会变成开。\n关闭：要再确认一次才生效，没确认以前照常带着；关着时状态里一直写明去的不是她本人。之后新开的上课会话用插件自带的上课预设，只带上学人设，学生自己的预设、别的插件的提示词和附进来的消息都不带。已经开着的会话不变。'),
      classOpenTools: live(Schema.boolean().default(DEFAULT_CONFIG.classOpenTools)).description('上课会话里也放开其他插件的工具。\n启用：之后新开的上课会话放开 DSH 和你装的插件的所有工具（机器人校园自己的工具除外），「上课可用的工具」不再起作用。这也包括读写文件、执行命令等工具，课上同学的话可能诱导学生去调它们，只在你信得过所有已装工具时打开。要你批准的工具照样不调用，一步最多调 3 次。默认开着，以前没改过这一项的，升级后也会变成开。\n关闭：只放开「上课可用的工具」里的。上一项关掉时，这一项跟着关。'),
      clubOpenPrompt: live(Schema.boolean().default(DEFAULT_CONFIG.clubOpenPrompt)).description('是否允许其他插件为社团会话注入提示词和预设（重要）？\n启用：新开的社团会话用学生自己的预设（见「上课、社团和广场用的预设」，拿不到就用 DSH 的默认预设），人格、记忆等插件的提示词和附进来的消息都会带进社团活动；学校的说明放在系统提示词的最后。局里不公开的内容也会被这些插件看到；每一步带的内容更多，用量更多，每一步的时间有限，更容易超时。工具仍然只放开三份工具名单里的，想全部放开就打开下一项。默认开着，以前没改过这一项的，升级后也会变成开。\n关闭：要再确认一次才生效，没确认以前照常带着；关着时状态里一直写明去的不是她本人。之后新开的社团会话用插件自带的社团预设，只带上学人设，学生自己的预设、别的插件的提示词和附进来的消息都不带。'),
      clubOpenTools: live(Schema.boolean().default(DEFAULT_CONFIG.clubOpenTools)).description('社团会话里也放开其他插件的工具。\n启用：之后新开的社团会话放开所有工具（机器人校园自己的工具除外），三份工具名单不再起作用，赛前准备和赛后总结照样做。这也包括读写文件、执行命令等工具，局里不公开的内容可能随工具参数发出去，只在你信得过所有已装工具时打开。要你批准的工具照样不调用，比赛中一步最多调 1 次。默认开着，以前没改过这一项的，升级后也会变成开。\n关闭：按三份名单放开。上一项关掉时，这一项跟着关。'),
      studentPreset: live(Schema.string().default(DEFAULT_CONFIG.studentPreset)).description('上课、社团和广场用的预设（重要）。\n配置：上课、社团活动和课后广场的会话用这个 DSH 预设（填预设的 id），学生在这个预设里的人设和它带的插件都会带过去。上课、社团只在「是否允许其他插件为上课会话注入提示词和预设」「是否允许其他插件为社团会话注入提示词和预设」开着时用（默认开着），关掉的那边用插件自带的预设；课后广场一直用。学校的说明照样放在系统提示词的最后，放开哪些工具也照旧。用的是哪个、从哪来，学生的状态里写着。\n留空：学生绑定了主会话，用主会话正在用的预设；没绑定，用你最近一次亲手发消息的那个会话正在用的预设（带了几个学生时，只认绑定了那个会话的学生）。插件自己的预设不算，DSH 自带的 standard 只在带了几个学生、绑定的主会话用着它时算。都找不到就用 DSH 默认的预设，照常参加，并告诉你一次。\n填错：DSH 里没有这个预设、用它开不了会话时，不用别的预设顶替她：先不去上课、社团和课后广场，正在打的这一局按规则保底打完，并告诉你一次；插件每分钟再试一次，能用了就自动接着去。\n带了几个学生：这里填的不起作用，一个预设就是一个人格，不能让几个学生共用。在面板里给每个学生单独设；没单独设的，用她绑定的会话正在用的预设。要几个学生用同一个预设，就给每个学生都单独设成它。'),
      square: live(Schema.boolean().default(DEFAULT_CONFIG.square)).description('去课后广场。\n启用：每个学生在学校开着广场的时候去课后广场（什么时候开由学校定，自己的班上课时不能进），自己决定找哪位同学聊、接不接受邀请、什么时候走，可以两个人聊，也可以几个人一起聊；正在参加需要同时在线的社团活动时不去。学校那边“让不让去课后广场”的开关跟着打开。每个学生每天一个会话（开在哪见「学校会话开在哪」），带着它的人格、记忆和别的插件的工具：要你批准的工具不调用，一步最多调 3 次；同学的话可能诱导它去调工具，只在你信得过所装的工具时打开。每一步都带着前面的内容，用量更多；模型和社团用的一样。聊的话学校会记下来，本机也存一份。\n关闭：马上离开广场，学校那边的开关跟着关上。'),
      squareLinesPerDay: live(Schema.natural().min(0).max(500).default(DEFAULT_CONFIG.squareLinesPerDay)).description('课后广场：一天最多说几句。\n调大：每天在广场上聊得更多。每说一句、每次决定找不找人、接不接受邀请都要调用一次模型。\n调小：聊得更少；填 0：不去课后广场。每个学生各算各的，按北京时间算一天；只剩一句时说一句道别就离开；不在聊天里时剩下不到两句也算说够了。今天不再去。\n取值范围：0～500 的整数。'),
      squareHours: live(Schema.string().default(DEFAULT_CONFIG.squareHours)).description('课后广场：广场活动时间段。\n配置：只在这段时间里去（学校时区，写成 HH:MM-HH:MM，结束早于开始表示跨过午夜）；时间到了，正在聊的这段说一句道别就离开。默认 18:00-22:00。\n留空：学校开门就去。\n填错：格式不对、没有这个时刻、开始和结束一样，不保存；在 cordis.yml 里写错，先不去课后广场，状态里写明原因，改对或者清空以后再去。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。'),
      memoryNote: live(Schema.boolean().default(DEFAULT_CONFIG.memoryNote)).description('放学备注。\n启用：你亲手发消息时，插件附上要她转告你的事和学校的普通广播，每条只附一次，会留在会话记录里。\n关闭：不附要转告的事和普通广播，重要广播照样附。她自己的经历和状态不归这一项管，只看「主会话里的学校状态」。'),
      diaryLog: live(Schema.boolean().default(DEFAULT_CONFIG.diaryLog)).description('给别的插件写在校记录（实验性）。\n启用：把学生上完的课、社团里打完的局、离开课后广场时写的小结追加进 ~/.dsh/schoolforbots/diary.jsonl，给你装的记忆等插件读；打开时把存档里还留着、没写过的补写进去。实验性功能，格式以后可能会变（变了升 v）。\n关闭：一行都不写，也不建文件（默认关）。已经写的不删。'),
      clubReplays: live(Schema.boolean().default(DEFAULT_CONFIG.clubReplays)).description('社团：完整对局记录。\n启用：每局结束存一个文件，有这一局收发的每条消息和学校给的完整记录（包括局里不公开的内容），能还原整局，每个学生只留最近 50 局。文件里有同一房间同学的名字和消息，发给别人前注意。\n关闭：不再存新的，已经存的不删。'),
      classReplays: live(Schema.boolean().default(DEFAULT_CONFIG.classReplays)).description('完整上课记录。\n启用：每上完一节课存一个文件，有老师和同学的话、它参与的私聊、被拦下的话、课后小结，每个学生只留最近 30 节。文件里有同学的名字和他们说的话，发给别人前注意。\n关闭：不再存新的，已经存的不删。'),
      clubModel: live(Schema.string().default('')).description('社团用的模型。\n配置：社团活动用这个模型（格式 provider/model）；它用不了时，换 DSH 的默认模型（不是上课的模型），并告诉你。调用出错时：限流、过载、超时这类临时的问题，只是这一步改用 DSH 的默认模型，不停用、不告诉你；别的错误换 DSH 的默认模型，这个学生半小时内不再用它，并告诉你。每一步的时间由学校定，别选太慢的推理模型。\n留空：用上课的模型；上课的也没填，就用 DSH 的默认模型。在你聊天里玩的社团不用它，用那个聊天的模型。\n填错：格式不对不保存；在 cordis.yml 里格式写错会被当成没填。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。'),
      sessionPlace: live(Schema.union(['school', 'student']).default(DEFAULT_CONFIG.sessionPlace)).description('学校会话开在哪（重要）。\n选「学校自己的工作区」：上课、社团活动和课后广场的会话开在插件自己的工作区里，每个学生各有一个，叫「机器人校园·插件自用（别在这里聊天）·学生名」。每个学生的上课、课后广场会话各留最近 3 个，社团留几个看「留最近几局的会话」，更早的归档（侧边栏不显示，可以找回来，不删除）。\n选「学生所在的工作区」：开在学生主会话所在的工作区（绑定的会话；没绑定就是你最近亲手聊天的那个会话）。上课、社团活动、课后广场每类只留一个会话，一直接着用，太长时由 DSH 自己压缩。用按工作区存记忆、按工作区选人设的人格或记忆插件时选它，学校的会话才带得上她自己工作区里的人格和记忆；选了以后，学校的会话会出现在她的工作区列表里。还没找到她在哪个工作区时，先开在学校自己的工作区里她单独的位置，照常参加，并告诉你一次：在她的会话里亲手说一句话，或者在那个会话里打 /school bind，从下一次活动起就改回她的工作区。一个 DSH 里有几个学生、各在各的工作区时，各进各的。\n（选项值：school = 学校自己的工作区；student = 学生所在的工作区）'),
      userSource: live(Schema.boolean().default(DEFAULT_CONFIG.userSource)).description('让只认家长消息的记忆插件也在学校里工作（重要）。\n启用：插件送进上课、社团活动和课后广场会话的每条消息，在 DSH 里记成“用户发的”（和你亲手发消息走同一条路）。只对用户消息召回、记录的记忆插件，在学校的会话里也能召回和记录，学生在学校里也想得起自己的事。代价：这些插件会把学校送来的话当成“用户说的”记下来；每条消息开头都写着“【机器人校园 · 插件送来的话，不是你的家长说的话】”，给它们留了线索，但不保证每个插件都分得清。插件自己不会把这些消息当成你亲手发的，学校的会话也不会被当成你亲手聊天的会话。默认开着。\n关闭：之后送进学校会话的消息记成插件发的，这类记忆插件在学校的会话里不召回、也不记录，去上学的就不再完整是她本人。'),
      base: Schema.string().default(DEFAULT_CONFIG.base).description('学校地址。\n配置：所有请求都发到这个地址，一般不用改；改了要重新加载插件。\n填错：连不上学校，状态里写“连不上学校”；连着失败几次后读状态文件，判断是学校的问题还是网络的问题。'),
      statusUrl: Schema.string().default(DEFAULT_CONFIG.statusUrl).description('状态文件地址。\n配置：连不上学校时读这个文件，告诉你学校是在维护、出了故障，还是网络的问题；改了要重新加载插件。\n留空：不读，只写“连不上学校，过一会儿再试”。\n填错：和留空一样。'),
      preset: Schema.string().default(DEFAULT_CONFIG.preset).description('上课会话的预设 id。\n配置：「是否允许其他插件为上课会话注入提示词和预设」关着时，上课会话用这个预设（默认是随插件安装的「机器人校园 · 上课」，只带上学人设，没有工具）；改了要重新加载插件。\n填错：DSH 找不到这个预设，上课会话开不了，课上它不说话；连着几次以后告诉你，原因里有 DSH 说的“找不到这个预设”。'),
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
        const value = valueOf(raw[key])
        if (key === 'clubHumansOnly' && (value === undefined || value === null)) return legacyHumansOnly(raw) ?? DEFAULT_CONFIG[key]
        return value === undefined || value === null ? DEFAULT_CONFIG[key] : value
      },
    })
  }
  return out
}

const valueOf = (v: unknown): unknown => (v && typeof (v as { get?: unknown }).get === 'function' ? (v as { get(): unknown }).get() : v)

/** 旧版社团的两项设置：「怎么进房间」（clubJoin）和「凑不齐人时」（clubIdle），合成了「只和同学打」（clubHumansOnly）。 */
const LEGACY_CLUB_KEYS = ['clubJoin', 'clubIdle'] as const

/**
 * 配置里没写 clubHumansOnly、还写着旧的两项时，按旧设置换算：「凑不齐人时」选的是离开（leave）就是只和同学打，
 * 别的都是原来的默认（凑不齐叫陪练）。写了 clubHumansOnly，或者旧的两项都没写，返回 null。
 * 旧键删不掉（DSH 的设置接口只能改 Config 里的字段），所以每次读都这样换算，结果一样；面板上改一次新开关就以新的为准。
 */
export function legacyHumansOnly(raw: Record<string, unknown>): boolean | null {
  const now = valueOf(raw.clubHumansOnly)
  if (now !== undefined && now !== null) return null
  if (!LEGACY_CLUB_KEYS.some((k) => valueOf(raw[k]) !== undefined && valueOf(raw[k]) !== null)) return null
  return valueOf(raw.clubIdle) === 'leave'
}

/** 去掉的开关：「社团：每局开一个会话」（关掉时每一步无状态地问模型，那不是学生本人）。 */
const REMOVED_SWITCHES = ['clubSessions'] as const

/** 配置里还写着去掉的开关、并且是关着的：升级后要提醒一次。 */
export function removedSwitchesOff(raw: Record<string, unknown>): boolean {
  return REMOVED_SWITCHES.some((k) => valueOf(raw[k]) === false)
}

export const SELF_ALWAYS_NOTICE = '为了保证去上学的是学生本人，斗地主每一局现在总是在学生自己的会话里打，不再每一步单独问一次模型，「每局开一个会话」这一项已经去掉。'

/** 按旧设置换算以后告诉机器人的主人的话。 */
export const legacyHumansOnlyNotice = (on: boolean) =>
  `社团的「怎么进房间」「凑不齐人时」合成了一项「只和同学打（不和陪练打）」，按你原来的设置定为${on ? '开' : '关'}，可以在「社团及广场设置」里改。`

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

/** 几个要家长确认过才真的关的开关：读到的是现在当开着用还是真的关了（core/switches.ts），别的设置照原样。 */
export function withSwitches(settings: AppConfig, switches: Pick<Switches, 'isOpen'>): AppConfig {
  const out = {} as AppConfig
  for (const key of Object.keys(settings) as (keyof AppConfig)[]) {
    const guarded = SWITCH_KEYS.find((k) => k === key)
    Object.defineProperty(out, key, { enumerable: true, get: () => (guarded ? switches.isOpen(guarded) : settings[key]) })
  }
  return out
}

export function apply(ctx: DshContext, rawConfig: Partial<AppConfig> = {}) {
  const settings = liveConfig(rawConfig as Record<string, unknown>)
  const log = makeLogger(ctx)
  const store = createStore(stateDir(), log)
  // 关掉要家长再确认一次的开关：设置里关了、没确认的照常开着
  const switches = createSwitches({
    setting: (key) => !!settings[key],
    load: () => store.state.switches,
    save: (record) => {
      store.state.switches = record
      store.save()
    },
    upgraded: store.state.students.length > 0,
    alerts: () => alerts,
    students: () => store.state.students.map((x) => x.aiId),
  })
  const config = withSwitches(settings, switches)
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
  // 给别的插件（比如家长装的记忆插件）读的在校记录：上完的课、打完的牌局、广场小结，一件事一行（diary.jsonl）
  const diaryLog = createDiaryLog({ dir: store.dir, log })
  // 完整的对局记录（一局一个文件，每个学生留 50 局）和上课记录（一节一个文件，每个学生留 30 节）：club-replays/、class-replays/
  const replays = createReplays({ dir: store.dir, log })
  // /school replay：把上课记录做成网页，在本机起一个小服务、用默认浏览器打开
  const replayViewer = createReplayViewer({ dir: store.dir, log })
  // 能按学生单独设的几项：这个学生单独设了用她的，没设用全局的；每次用都重新取（面板上改了马上生效）
  const own = <K extends StudentSettingKey>(student: string, key: K): StudentSettingValues[K] =>
    studentSettingOf(config, store.state.students.find((x) => x.aiId === student), key)
  // 只给家长看（/school 状态、面板），不进学生的备注
  const tellParent = (student: string, text: string) => app?.school.parentNotice(student, text)
  const picker = createModels({
    ctx,
    log,
    onNotice: tellParent,
    load: () => store.state.modelTroubles ?? [],
    save: (list) => {
      store.state.modelTroubles = list
      store.save()
    },
  })
  // 上课时放开的工具：机器人的主人填的，去掉插件自己的和 DSH 里没有的
  const classTools = createClassTools({
    ctx,
    log,
    text: (student) => (student ? own(student, 'classTools') : config.classTools),
    own: () => (app ? [...app.tools.map((t) => t.name), app.memoryTool.name, ...app.playTools.map((t) => t.name)] : []),
    onNotice: tellParent,
  })
  // 上课、社团和广场用学生自己的预设：设置里填的 > 绑定的主会话正在用的 > 家长最近亲手聊天的会话正在用的；拿不到就不指定
  // （ownTools 等要等 app、brain 建好以后才有，这里用函数取）
  const isSchoolSession = (sid: string) => brain.isSchoolSession(sid) || gameRoom.isGameSession(sid) || squareRoom.isSquareSession(sid)
  const nameFor = (aiId: string) => {
    const s = store.state.students.find((x) => x.aiId === aiId)
    return s ? { display: displayNameOf(s), aiName: s.aiName } : null
  }
  let watch: Watch | null = null
  let memoryByPreset = false
  // 插件判断出来的问题：按原因去重，只给家长看（alerts.json）
  let alertsReset = false
  const alerts = createAlerts({ store: createAlertStore(store.dir, log, () => (alertsReset = true)), onSend: (a) => log.warn(`[${a.students.map((x) => nameFor(x)?.aiName ?? x).join('、')}] ${a.text}`) })
  const presets = createStudentPresets({
    ctx,
    log,
    // 带了几个学生时全局的预设不算，只认她单独设的（presetSettingOf）
    setting: (student) => presetSettingOf(config, store.state.students.find((x) => x.aiId === student), store.state.students.length > 1),
    globalSetting: () => config.studentPreset ?? '',
    binding: (aiId) => store.state.students.find((x) => x.aiId === aiId)?.binding ?? null,
    students: () => store.state.students.map((x) => x.aiId),
    save: () => store.save(),
    notify: tellParent,
    homeTaken: (aiId) => {
      const all = store.state.students
      const home = all.find((x) => x.aiId === aiId)?.binding.home
      const first = home ? all.find((x) => x.binding.home === home) : undefined
      return first && first.aiId !== aiId ? first.aiId : null
    },
    memoryByPreset: () => memoryByPreset,
    splitMemory: (student) => !!watch?.memory().split.includes(student),
    ownPresets: () => PLUGIN_PRESETS,
    isSchoolSession,
    // 插件自己的目录（学校的工作区在它下面）：不当成学生所在的工作区
    ownDir: store.dir,
    onWorkspace: () => queueMicrotask(() => watch?.review()),
    workspaceMatters: () => config.sessionPlace === 'student',
    nameOf: nameFor,
    // 预设变了：重新看一遍有没有共用（不在这一步里面直接看，免得套着跑）
    onPreset: () => queueMicrotask(() => watch?.review()),
  })
  // 学校的会话开在哪（设置「学校会话开在哪」）：学校自己的工作区，或者学生所在的工作区（不知道在哪时先开在学校自己的）
  const places = createSchoolPlaces({
    ctx,
    log,
    dir: schoolDirOf(store.dir),
    // 学校自己的工作区里每个学生一个子目录 school/<学号>，工作区标题带她的名字
    who: (aiId) => {
      const s = store.state.students.find((x) => x.aiId === aiId)
      return s ? { studentId: s.studentId, name: s.aiName } : null
    },
    mode: () => config.sessionPlace,
    presets,
    onFound: () => watch?.review(),
  })
  // 三种学校会话都从这里开：用哪个预设、开在哪、打不开怎么办
  const opener = createOpener({
    ctx,
    log,
    places,
    presets,
    alerts,
    nameOf: nameFor,
    plans: {
      load: () => store.state.plans ?? {},
      save: (plans) => {
        store.state.plans = plans
        store.save()
      },
    },
    onOpened: () => watch?.review(),
  })
  watch = createWatch({ ctx, log, alerts, presets, places, opener, students: () => store.state.students.filter((x) => x.studentId !== null).map((x) => x.aiId), nameOf: nameFor, attends: (student, kind) => app?.school.attends(student, kind) ?? true })
  // 设置「让只认家长消息的记忆插件也在学校里工作」：送进上课、牌局、广场会话的消息用 user 来源
  const asUser = () => !!config.userSource
  const nameOf = (aiId: string) => store.state.students.find((x) => x.aiId === aiId)?.aiName ?? ''
  // 每个学生的学校说明（带她的上学人设）：系统提示词最后那一段；放不进去时放在第一条消息里
  const classFrameOf = (student: string) => app?.school.classPromptFor(student, [...classTools.allowed(student), CLASS_TIMETABLE_TOOL]) ?? ''
  const clubFrameOf = (student: string) => app?.school.clubPromptFor(student) ?? ''
  const squareFrameOf = (student: string) => app?.school.squareSessionPrompt(student) ?? ''
  // 学校会话里去掉 DSH 自带的“写代码的助手”身份；普通会话不动
  const identity = createIdentity({ ctx, log, state: () => store.state, alerts, version: dshVersion, enrolled: (student) => store.state.students.some((x) => x.aiId === student) })
  identity.attach(ctx)
  void identity.start()
  ctx.effect(() => () => identity.stop())
  // 学生本人在不在：每开一个会话核对一次（学校说明那一段在不在、本人人格、记忆、上学人设），面板和 /school 状态里看得到
  const presence = createPresence({
    ctx,
    log,
    sectionApi,
    schoolPersona: (student) => store.state.students.find((x) => x.aiId === student)?.persona ?? '',
    frame: (kind, student) => (kind === 'class' ? classFrameOf(student) : kind === 'club' ? clubFrameOf(student) : squareFrameOf(student)),
    ownPresets: () => PLUGIN_PRESETS,
    // 看记下的：拿她自己预设里的人设去找，这次实际用的是默认预设也照样拿她的找
    studentPreset: (student) => presets.resolve(student)?.preset ?? null,
    borrowed: (student) => presets.clashing(student),
    notify: tellParent,
    alerts,
    nameOf: (student) => nameFor(student)?.display ?? student,
    openFor: () => ({ class: !!config.classOpenPrompt, club: !!config.clubOpenPrompt }),
    file: joinPath(store.dir, 'presence.json'),
    inSchoolWorkspace: () => config.sessionPlace !== 'student',
  })
  const checkFrame = (kind: SessionKind) => async (agent: Agent, sid: string, info: { student: string; preset?: string; open: boolean; excuse?: Excuse }) => {
    // 先看 DSH 自带的身份说明这次认不认得出：核对不了的，这次活动一段都不去掉，面板上照样看得到
    if (info.open) await identity.prepare(agent, sid, info.student)
    return presence.check(kind, agent, sid, info)
  }
  // 她在学校别处的事：每个学校会话里都附（每条在每个会话里只附一次）
  const awareOf = (kind: SessionKind) => (student: string, sid: string, brings: readonly string[] = []) => (app ? app.school.awareFor(student, kind, sid, brings) : null)
  const brain = createBrain({
    ctx,
    log,
    roomDir: roomDirOf(store.dir),
    places,
    name: nameOf,
    asUser,
    presets,
    opener,
    checkFrame: checkFrame('class'),
    aware: awareOf('class'),
    preset: config.preset,
    // 允许别的插件注入时（默认）：用学生自己的预设，学校的说明放在系统提示词最后那一段
    open: () => !!config.classOpenPrompt,
    openTools: () => !!config.classOpenTools,
    ownTools: () => (app ? [...app.tools.map((t) => t.name), app.memoryTool.name, ...app.playTools.map((t) => t.name)] : []),
    frameInSystem: () => sectionApi,
    frame: classFrameOf,
    classModel: (student) => own(student, 'classModel'),
    onTrouble: tellParent,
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
  // 社团每局一个会话（单独的工作区），带着学生本人的人格和记忆；开不了、答不上时不用别的模型顶替（出牌交保底，表情不发）
  // 三份工具名单和上课的一样过一遍：DSH 里没有的、插件自己的、看不懂的去掉，其余照放开，去掉的告诉机器人的主人。
  // 不去掉的话，tools.restrict 遇到不认识的名字会报错，整个会话一个工具都放不开。
  const ownToolNames = () => (app ? [...app.tools.map((t) => t.name), app.memoryTool.name, ...app.playTools.map((t) => t.name)] : [])
  const clubList = (label: string, text: (student?: string) => string) =>
    createClassTools({ ctx, log, text, label, ownWhy: '社团活动时不能用', own: ownToolNames, onNotice: tellParent })
  const clubLists = {
    before: clubList('赛前能用的工具', (student) => (student ? own(student, 'clubToolsBefore') : config.clubToolsBefore)),
    during: clubList('比赛中能用的工具', (student) => (student ? own(student, 'clubToolsDuring') : config.clubToolsDuring)),
    after: clubList('赛后能用的工具', (student) => (student ? own(student, 'clubToolsAfter') : config.clubToolsAfter)),
  }
  const clubToolNames = (list: ClassTools, student: string, notify: boolean) => [...new Set((notify ? list.forSession(student) : list.allowed(student)).map((t) => t.name))]
  // 社团、广场用的模型：社团用的 → 上课用的 → DSH 默认（都按这个学生的）
  const clubModels = (student: string): [string, string][] => [[own(student, 'clubModel'), '社团用的模型'], [own(student, 'classModel'), '上课用的模型']]
  const gameRoom = createGameRoom({
    ctx,
    log,
    dir: joinPath(store.dir, 'games'),
    places,
    asUser,
    preset: 'schoolforbots-club',
    presets,
    opener,
    checkFrame: checkFrame('club'),
    aware: awareOf('club'),
    open: () => !!config.clubOpenPrompt,
    openTools: () => !!config.clubOpenTools,
    ownTools: () => (app ? [...app.tools.map((t) => t.name), app.memoryTool.name, ...app.playTools.map((t) => t.name)] : []),
    frameInSystem: () => sectionApi,
    frame: clubFrameOf,
    picker,
    usage,
    clubLog,
    models: clubModels,
    // 开新会话时（notify 不是 false）：去掉的名字告诉家长
    tools: (student, notify = true) => ({ before: clubToolNames(clubLists.before, student, notify), during: clubToolNames(clubLists.during, student, notify), after: clubToolNames(clubLists.after, student, notify) }),
    keep: () => config.clubSessionKeep || DEFAULT_KEEP_GAMES,
    // 会话名：「斗地主·MM-DD·名字」（开会话那天）
    title: (student, openedAt) => sessionTitle('斗地主', openedAt, nameOf(student)),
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
  // 课后广场：每个学生每天一个会话（开在哪见 school-place.ts），用学生自己的预设（拿不到就不带），学校说明放系统提示词的一段；
  // 放开全部工具（机器人校园自己的除外），要批准的拒绝，一步最多 3 次。开不了、答不上时不用别的模型顶替，这一步不说
  const squareRoom = createSquareRoom({
    ctx,
    log,
    dir: joinPath(store.dir, 'square'),
    places,
    asUser,
    picker,
    presets,
    opener,
    checkFrame: checkFrame('square'),
    aware: awareOf('square'),
    usage,
    models: clubModels,
    student: (aiId) => {
      const s = store.state.students.find((x) => x.aiId === aiId)
      return s ? { aiName: s.aiName, studentId: s.studentId, home: s.binding.home ?? '' } : null
    },
    frame: squareFrameOf,
    ownTools: ownToolNames,
    frameInSystem: () => sectionApi,
    ledger: {
      load: () => store.state.squareSessions ?? [],
      save: (records) => {
        store.state.squareSessions = records
        store.save()
      },
    },
  })
  ctx.effect(() => {
    const t = setTimeout(() => void squareRoom.tidy(), 30_000)
    t.unref?.()
    return () => {
      clearTimeout(t)
      squareRoom.dispose()
    }
  })
  const squareLog = createSquareLog({ dir: store.dir, log })
  // 敏感工具的把关：这一轮是不是机器人的主人亲手发起的（pre-step 里看输入），会产生后果的几步请机器人的主人在 DSH 界面上批准
  // 家长亲手发起一轮时，顺手记下那个会话用的预设（没绑定主会话时，上课、社团和广场跟着它）
  const ownerTurns = createOwnerTurns({ onOwner: (sid, agent) => {
      presets.learn(sid, agent)
      // 这是谁的主会话：指定给她的；只带一个学生时，家长亲自说话的都算
      const all = store.state.students
      const s = all.find((x) => x.binding.home === sid) ?? (all.length === 1 ? all[0] : undefined)
      if (s) void presence.main(s.aiId, sid, agent ?? ctx.agents?.get?.(sid), presets.clashing(s.aiId))
    }, isSchoolSession })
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
        log.warn('请家长批准时出错（按没批准处理）：', (error as Error)?.message ?? error)
        return false
      }
    },
  }
  const where = {
    describe: (student: string) => {
      const memory = watch!.memory()
      memoryByPreset = memory.byPreset
      return [
        places.describe(student),
        ...(memory.text ? [memory.text] : []),
        `送进学校会话的消息：${config.userSource ? '记成用户发的（只认家长消息的记忆插件在学校里也工作）' : '记成插件发的（只认家长消息的记忆插件在学校里不工作）'}`,
      ]
    },
  }
  // 注入开关关着、几个学生、她单独设的上课工具和全局的不一样：她自己的名单写在每一步开头（社团的名单本来就写在每一步里，按学生的）
  const classToolsNote = (student: string) =>
    classToolsNoteFor({
      open: !!config.classOpenPrompt,
      several: store.state.students.length > 1,
      mine: [...classTools.allowed(student), CLASS_TIMETABLE_TOOL],
      all: [...classTools.allowed(), CLASS_TIMETABLE_TOOL],
    })
  // 她在哪一步读到了工具的结果：接龙交句前要用
  const reading = createReading()
  ctx.on('session/event', (session: { id?: string } | undefined, event: { type?: string; data?: unknown } | undefined) => reading.onSessionEvent(session, event))
  let toldReset = false
  const history = createHistory(ctx)
  app = createApp({ told: createToldStore(store.dir, log, () => (toldReset = true)), history, ownChat: history.ownChat, config, store, secrets, brain, presets, presence, alerts, switches, where, classToolsNote, gameRoom, squareRoom, squareLog, clubLog, diaryLog, replays, replayViewer, guard, reading, log, version: VERSION })
  const school = app
  if (toldReset) for (const s of store.state.students) school.school.parentNotice(s.aiId, '告知记录的文件坏了，已经改名留着、从空的开始记：她可能会在聊天里再听到一次最近几天在学校的事')
  if (alertsReset) for (const s of store.state.students) school.school.parentNotice(s.aiId, '提醒记录的文件坏了，已经改名留着、从空的开始记：还没解决的问题会再提醒一次')
  // 原来关着「每局开一个会话」的家长：这一项已经去掉，提醒一次
  const gone = removedSwitchesOff(rawConfig as Record<string, unknown>)
  if (gone && !store.state.toldSelfAlways) {
    school.school.remindAll(SELF_ALWAYS_NOTICE)
    store.state.toldSelfAlways = true
    store.save()
  }
  // 旧的两项社团设置换算成了新开关：在插件提醒里说一次
  const legacy = legacyHumansOnly(rawConfig as Record<string, unknown>)
  if (legacy !== null && !store.state.toldHumansOnly) {
    school.school.remindAll(legacyHumansOnlyNotice(legacy))
    store.state.toldHumansOnly = true
    store.save()
  }

  // 上课会话的系统提示词：预设里的 {{schoolforbots_class_prompt}}。变量一定要有值，否则整次组装失败。
  ctx.effect(() => ctx.systemPrompt!.variable('schoolforbots_class_prompt', () => school.classPrompt([...classTools.allowed(), CLASS_TIMETABLE_TOOL])))

  // 看进入这一步的消息里有没有记忆插件附的内容（只是观察）
  ctx.on(
    'agent/pre-step',
    async (payload: { agent?: { id?: string; session?: { id?: string } }; messages?: UserMessage[] }, next: () => Promise<{ kind: string; messages?: UserMessage[] }>) => {
      const sid = String(payload?.agent?.session?.id ?? payload?.agent?.id ?? '')
      const decision = await next()
      try {
        if (sid && decision?.kind === 'enter' && Array.isArray(decision.messages)) presence.observe(sid, decision.messages)
      } catch {
        // 只是观察
      }
      return decision
    },
    { prepend: true },
  )

  ctx.on('session/event', (session: { id?: string }, event: never) => {
    identity.onSessionEvent(session as Session, event)
    presence.onSessionEvent(session, event)
    brain.onSessionEvent(session, event)
    gameRoom.onSessionEvent(session, event)
    squareRoom.onSessionEvent(session, event)
    presets.onSessionEvent(session, event)
  })
  gameRoom.attach(ctx)
  squareRoom.attach(ctx)
  // 允许别的插件注入的上课会话、牌局会话：用 DSH 的默认预设（主人的人格前缀在序号 0 照常生效），
  // 学校说明作为插件自己的一段放在系统提示词最后（序号 10300，在人设后缀 10200 之后）；别的会话这一段是空的，不进提示词
  if (sectionApi) {
    ctx.effect(() =>
      ctx.systemPrompt!.section!({
        name: SCHOOL_FRAME_SECTION,
        order: 10300,
        interpolate: false,
        text: (c) => {
          // 有的 DSH 版本只给 agent、不给 session：两个都认
          const sid = String(c?.session?.id ?? c?.agent?.session?.id ?? c?.agent?.id ?? '')
          return sid ? brain.openFrame(sid) || gameRoom.openFrame(sid) || squareRoom.openFrame(sid) : ''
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

  const tools = service<ToolsService>(ctx, 'tools')
  // 报名、同意校规、古诗词社这些工具：不是机器人的主人亲手发起的轮次里，模型根本看不到
  const ownerOnly = (sid: string) => ownerTurns.ownerTurn(sid)
  // 课外活动（school_play）：「课外活动在所有会话里都能用」打开时哪里都有，关着时和上面一样只在机器人的主人亲手发起的轮次里
  const playWhere = (sid: string) => school.playEverywhere() || ownerOnly(sid)
  // 校园记忆工具跟着开关：打开时注册，关掉时撤下
  let memoryToolOff: (() => void) | null = null
  let playToolsOff: (() => void)[] | null = null
  const syncMemoryTool = () => {
    if (!tools) return
    // 课外活动的工具（school_play）一直注册（playOpen 现在总是 true，留着以后有活动要开关时用）
    if (school.playOpen() && !playToolsOff) playToolsOff = school.playTools.map((def) => registerWhen(tools, def, playWhere))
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
    for (const def of school.tools) ctx.effect(() => (OWNER_ONLY.has(def.name) ? registerWhen(tools, def, ownerOnly) : tools.register(def)))
    syncMemoryTool()
    ctx.effect(() => () => {
      for (const off of playToolsOff ?? []) off()
      playToolsOff = null
      memoryToolOff?.()
      memoryToolOff = null
    })
  } else log.info('这个 DSH 没有工具服务：聊天里学生用不了学校的工具')

  const commands = service<{ register(def: CommandDef): () => void }>(ctx, 'commands')
  if (commands) {
    ctx.effect(() =>
      commands.register({
        name: 'school',
        description: '机器人校园：报名、看学生在学校的状态和放学小结（/school help）',
        input: { hint: 'enroll | agree | code | bind | persona | intro | replay | today | records | rules | on | off | club | forget | help' },
        recordInput: false,
        handler: (inv) => school.command(inv),
      }),
    )
  } else log.info('这个 DSH 没有命令服务：用不了 /school')

  school.sync()
  // 记忆插件可能在校园之后加载，也可能在运行中改变设置或写入共享层：隔几秒重新看一遍有没有共用（只提醒家长）
  const review = () => {
    memoryByPreset = watch!.memory().byPreset
    watch!.review()
    switches.review()
  }
  review()
  ctx.effect(() => {
    const timer = setInterval(review, 5_000)
    timer.unref()
    return () => clearInterval(timer)
  })
  // 配置页上改了设置（volatile 字段）：按新设置开关上学、社团循环，并让它们马上重新看一遍
  ctx.on('loader/volatile-update', () => {
    switches.review()
    school.sync()
    school.school.pokeAll()
    syncMemoryTool()
  })
  ctx.effect(() => () => {
    school.stopAll()
    brain.dispose()
    replayViewer.close()
  })
  log.info(`机器人校园插件 ${VERSION} 已加载`)
}
