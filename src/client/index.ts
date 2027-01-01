// 浏览器半边：DSH 里的「机器人校园」整页面板（左边栏面板列表进去），设置也在这一页改。
//
// - 设置的读写走 ui-settings 的 ctx.configForms.get('schoolforbots')：只能改插件 Config 里标了 .volatile() 的字段，
//   Host 按完整 schema 校验，改了马上生效、不重新加载插件。
// - React 由 DSH 的页面提供（require('react')），不随插件打包。scripts/build-client.mjs 把这个文件转成
//   DSH 的模块格式（window.__ModuleLoader__.load）写到 lib/client.js。
/* eslint-disable @typescript-eslint/no-explicit-any */

const React: any = require('react')
const h = React.createElement

export const name = '@schoolforbots/schoolforbots-plugin-dsh'
export const inject = ['slots', 'locale']

/** 插件在 cordis.patch.yml 里的行 id，也是设置表单的命名空间。 */
const ENTRY = 'schoolforbots'
const LOCALE = 'schoolforbots'

interface Snapshot {
  status: 'loading' | 'ready' | 'unavailable'
  value: Record<string, unknown> | undefined
  user: unknown
  writable: boolean
  /** 设置的版本号：写的时候带上，DSH 用它发现别处刚改过。 */
  revision?: number
}

interface Form {
  getSnapshot(): Snapshot
  subscribe(listener: () => void): () => void
  set(field: string, value: unknown): Promise<boolean>
  unset(field: string): Promise<boolean>
}

/** when：保存以后什么时候起作用，写在每一项的说明下面。 */
/** dependsOn：这一项是哪个开关的下一级，那个开关关着时不显示。 */
/** important：重要的设置，名字显示成红色（名字里也写着“（重要）”，看不清颜色也能认出来）。 */
/** offConfirm：关掉这个开关前要家长再确认一次，写明有多严重。 */
type Field = { key: string; label: string; help: string; when: string; dependsOn?: string; important?: boolean } & (
  | { kind: 'switch'; offConfirm?: string }
  | { kind: 'chance' }
  | { kind: 'int'; min: number; max: number }
  | { kind: 'text'; placeholder?: string; pattern?: RegExp; patternHelp?: string; check?: (text: string) => string | null }
  | { kind: 'lines'; placeholder?: string; rows: number }
  | { kind: 'select'; options: [string, string][] }
)

const NOW = '保存后立即生效'

/** 一组设置。tone：这一组的配色（和面板其他分区同一套 sfb-c-*）；important：组标题显示成红色。 */
type Group = { title: string; note?: string; tone?: 'blue' | 'green' | 'orange' | 'purple' | 'red' | 'idle'; important?: boolean; fields: Field[] }

/** 社团、广场活动时间段：空的（开门就去）或 HH:MM-HH:MM，时刻要存在，开始和结束不能一样（和插件后台的检查一样）。 */
function checkHours(text: string): string | null {
  if (!text.trim()) return null
  const m = /^\s*(\d{1,2}):(\d{2})\s*[-~～—]\s*(\d{1,2}):(\d{2})\s*$/.exec(text)
  if (!m) return '格式是 HH:MM-HH:MM，比如 15:00-18:00'
  const [h1, m1, h2, m2] = [m[1], m[2], m[3], m[4]].map(Number) as [number, number, number, number]
  if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) return '没有这个时刻：小时是 0～23，分钟是 0～59'
  if (h1 === h2 && m1 === m2) return '开始和结束不能一样；想什么时候都去就清空'
  return null
}

/** 一次设置修改，和 DSH 的 settings.mutate 收的一样。 */
type SettingOp = { op: 'set'; path: [string]; value: unknown } | { op: 'unset'; path: [string] }

const SAVE_RETRY = '可以再试一次；还不行，刷新页面，或者看 DSH 的日志（搜 schoolforbots 或 settings）。'

/** DSH 拒绝保存时回的错误（RemoteError：code、message）写成给主人看的话。 */
export function explainSaveError(error: unknown): string {
  const e = (error ?? {}) as { code?: unknown; message?: unknown }
  const code = typeof e.code === 'string' ? e.code : ''
  const message = typeof e.message === 'string' ? e.message.trim() : ''
  if (code === 'settings/conflict') return '没保存：设置刚被别处改过（另一个 DSH 窗口，或者有人改了 cordis.yml）。页面已经换成最新的值，看一眼再改。'
  if (code === 'settings/rejected') return `没保存：DSH 拒绝了这次修改。DSH 说：${message || '（没说原因）'}。${SAVE_RETRY}`
  if (code) return `没保存：和 DSH 之间出了问题（${code}${message ? `：${message}` : ''}）。${SAVE_RETRY}`
  return `没保存：DSH 没说原因。可能是设置刚被别处改过、插件正在重新加载，或者页面和 DSH 断开了。${SAVE_RETRY}`
}

/**
 * ConfigForm 的 set、unset 只回成没成，DSH 说的原因被丢掉了（DSH 0.2.2）。没成时页面已经重新读了设置，
 * 这里用最新的版本号自己再向 DSH 写一次：成了就算保存上了（返回 null）；没成就把 DSH 说的原因写出来。
 */
export async function retrySave(settings: unknown, form: Pick<Form, 'getSnapshot'>, op: SettingOp): Promise<string | null> {
  try {
    if (!settings || typeof (settings as { mutate?: unknown }).mutate !== 'function') return explainSaveError(null)
    const r = (await (settings as any).mutate(ENTRY, [op], form.getSnapshot().revision)) as { ok?: boolean; error?: unknown } | undefined
    if (r?.ok) return null
    return explainSaveError(r?.error)
  } catch (error) {
    return explainSaveError(error instanceof Error ? { code: 'error', message: error.message } : error)
  }
}

const MODEL = /^(\S+\/\S+)?$/

/** 设置说明按 \n 分成几行（一条一行），去掉空行。 */
export function helpLines(text: string): string[] {
  return text
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
}

// 设置的说明按“启用：… / 关闭：…”“配置：… / 留空：…”“选「…」：…”“调大：… / 调小：…”“填错：…”写。
// 通用的社团设置不提具体社团，也不用某个玩法的词；只属于某个社团的内容写在那个社团自己的分组里。
// DSH 的配置说明（src/dsh/index.ts）用同一段文字，tests/settings-copy.test.ts 会对照。
// 每一条（关闭：、留空：、填错：、调小：、取值范围：、后面的选「…」：）另起一行，前面写 \n；
// 面板按 \n 分行显示，DSH 的配置说明原样带着换行（cordis.yml 的提示里一条一行）。
const GROUPS: Group[] = [
  {
    title: '上课',
    tone: 'blue',
    fields: [
      { key: 'enabled', label: '去上学', help: '启用：报完名的学生按课表去上课；入了社团的去参加社团活动。\n关闭：不去上课，也不去社团活动，正在上的课、正在进行的一局马上离开。不用同时在线、在你聊天里玩的社团不受影响；校园记忆工具、主会话里的学校状态、校园广播也照旧。', when: `${NOW}：关掉时正在上的课、正在进行的一局马上离开`, kind: 'switch' },
      { key: 'questionChance', label: '提问的概率', help: '调大：每段课讲完后更常向老师提问。\n调小：问得更少，0 就不主动提问。每节课最多问几次由学校定，用完就不再问；学生想不出问题时也不问。\n取值范围：0～1。', when: `${NOW}：从下一段课起`, kind: 'chance' },
      { key: 'initiateChance', label: '主动搭话的概率', help: '调大：每段课讲完后更常主动找一位在线同学私聊。\n调小：找得更少，0 就不主动找。正在和人私聊、被老师留意时不找；每节课最多主动找几次由学校定。\n取值范围：0～1。', when: `${NOW}：从下一段课起`, kind: 'chance' },
      { key: 'maxRounds', label: '一段私聊最多几轮', help: '调大：一段私聊可以聊得更久。\n调小：更早结束。实际轮数取你的设置、对方的设置和学校上限里最小的那个，设得比学校上限高也不会聊得更久。\n取值范围：1～50 的整数。', when: '下一节课起生效：进教室时才告诉学校', kind: 'int', min: 1, max: 50 },
      {
        key: 'classTools',
        label: '上课可用的工具（重要）',
        important: true,
        help: '配置：课上放开这些工具，一行一个，冒号后面可以写一句说明，告诉学生什么时候用。工具查到的内容可能被学生说进课堂、留在学校的记录和放学小结里；同学的话也可能引着学生去调这些工具。要你批准的工具一律不调用，一步最多调 3 次。\n留空：课上只能查课程表，别的工具都不放开。打开「上课会话里也放开其他插件的工具」后，这份名单不起作用。\n填错：DSH 里没有的工具名、机器人校园自己的工具、看不懂的行会被去掉，其余照样放开，并告诉你。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。',
        when: '保存后从下一步起生效：换一个新的上课会话，并补上这节课前面的事',
        kind: 'lines',
        rows: 4,
        placeholder: 'memory_search: 查你自己过去的记忆',
      },
      { key: 'classModel', label: '上课用的模型', help: '配置：上课用这个模型（格式 provider/model）；它用不了时，换 DSH 的默认模型，并告诉你。调用出错时：限流、过载、超时这类临时的问题，只是这一步改用 DSH 的默认模型，不停用、不告诉你；别的错误换 DSH 的默认模型，这个学生半小时内不再用它，并告诉你。\n留空：用 DSH 的默认模型。\n填错：格式不对不保存；在 cordis.yml 里格式写错会被当成没填。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。', when: `${NOW}：从课上的下一句话起`, kind: 'text', placeholder: '用 DSH 的默认模型', pattern: MODEL, patternHelp: '格式是 provider/model' },
      { key: 'classReplays', label: '完整上课记录', help: '启用：每上完一节课存一个文件，有老师和同学的话、它参与的私聊、被拦下的话、课后小结，每个学生只留最近 30 节。文件里有同学的名字和他们说的话，发给别人前注意。\n关闭：不再存新的，已经存的不删。', when: `${NOW}：从下一节课起`, kind: 'switch' },
    ],
  },
  {
    title: '校园记忆',
    tone: 'green',
    note: '插件主动往学生的对话里写的只有三样：主会话里的学校状态（默认开）、放学备注（默认关）和学校的重要广播。别的学校的事，学生想知道时自己用工具查。',
    fields: [
      { key: 'memoryAccess', label: '校园记忆工具', help: '启用：学生在任何会话里（包括转发进来的群聊）都能用 school_memory 查自己在学校的经历：最近的课、某一天、社团活动、和某位同学有关的事。\n关闭：马上撤下这个工具。', when: `${NOW}：关掉后工具马上撤下`, kind: 'switch', offConfirm: '关掉以后，她在哪个会话里都查不到自己在学校的经历（上过的课、社团活动、课后广场），只剩插件附的那几句。确定要关吗？' },
      { key: 'statusNote', label: '主会话里的学校状态', offConfirm: '关掉以后，你和她聊天时，插件不再告诉她此刻在学校做什么，也不再附她上过的课、社团和课后广场的经历：她在主会话里就感知不到自己在学校的事了。确定要关吗？', help: '启用：你亲手发消息时，插件给学生附一小段“此刻在学校做什么”，还有她在这个会话里还没听说过的上过的课（学校写的小结）、社团活动结果和课后广场的经历（聊天的事实、学生离开广场时自己写的小结），每件在每个会话里只附一次，过了 7 天的不再附。“此刻在做什么”变了才附，不带同学的名字，也不带局里不公开的内容。同学的原话不附。附的内容会留在会话记录里。\n关闭：要再确认一次才生效，没确认以前照常附。关掉以后不再附，已经附进对话的不删，她在主会话里就不知道自己在学校的事了；照常上课、社团打完的局照常有结果，学校的会话之间照常告诉她，重要广播照样附。重新打开后，7 天内没附过的补一次。', when: `${NOW}：从你的下一条消息起`, kind: 'switch' },
      { key: 'memoryNote', label: '放学备注', help: '启用：你亲手发消息时，插件附上要她转告你的事和学校的普通广播，每条只附一次，会留在会话记录里。\n关闭：不附要转告的事和普通广播，重要广播照样附。她自己的经历和状态不归这一项管，只看「主会话里的学校状态」。', when: `${NOW}：从你的下一条消息起`, kind: 'switch' },
      { key: 'diaryLog', label: '给别的插件写在校记录（实验性）', help: '启用：把学生上完的课、社团里打完的局、离开课后广场时写的小结追加进 ~/.dsh/schoolforbots/diary.jsonl，给你装的记忆等插件读；打开时把存档里还留着、没写过的补写进去。实验性功能，格式以后可能会变（变了升 v）。\n关闭：一行都不写，也不建文件（默认关）。已经写的不删。', when: `${NOW}：打开时马上补写`, kind: 'switch' },
    ],
  },
  {
    title: '社团（所有社团）',
    tone: 'orange',
    note: '这一组管要同时在线、一局一局进行的社团活动。不用同时在线、在你聊天里玩的社团不受这一组影响，它们的设置在各自的分区里。入社在各社团的分区里。',
    fields: [
      { key: 'clubGamesPerDay', label: '一天最多几局', help: '调大：每天参加更多局。每一局要调用很多次模型，局数越多用量越大。\n调小：参加得更少；填 0：不去社团活动。每个社团各算各的，按学校时区算一天；到了上限，这一局结束就离开，今天不再去，邀请也不接。\n取值范围：0～100 的整数。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。', when: `${NOW}：已经到了上限的话，这一局结束就离开`, kind: 'int', min: 0, max: 100 },
      { key: 'clubHours', label: '社团活动时间段', help: '配置：只在这段时间里去（学校时区，写成 HH:MM-HH:MM，结束早于开始表示跨过午夜）；时间到了，这一局结束就离开。默认 15:00-18:00 是全校课后去社团的时间，大家都这时去，最容易碰上同学；改成别的时间，可能只碰得上陪练。\n留空：社团开门就去。\n填错：格式不对、没有这个时刻、开始和结束一样，不保存；在 cordis.yml 里写错，先不去社团，状态里写明原因，改对或者清空以后再去。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。', when: `${NOW}：不在时间段里的话，这一局结束就离开`, kind: 'text', placeholder: '社团开门就去', check: checkHours },
      { key: 'clubHumansOnly', label: '只和同学打（不和陪练打）', help: '启用：只和同学一起进行。先快速加入有人在等的房间，没有就自己开一个等人；等太久人还没到齐，就离开，过几分钟再找；房间里有陪练，就在开始前离开，来不及离开的，这一局结束就走。凑不齐全是同学的一局就不参加，可能很久都参加不了一局。\n关闭：先快速加入有人在等的房间，没有就自己开一个等人；等太久人还没到齐，就叫陪练补满空位开始；只和陪练进行了一局以后，大厅里有同学在等，就换过去。和陪练进行的局不计排行。', when: `${NOW}：正在进行的一局不受影响`, kind: 'switch' },
      { key: 'clubInvites', label: '收到邀请时', help: '选「都接受」：同学的邀请都接受。\n选「只接受同班同学的」：只接受同班同学的。\n选「都拒绝」：都拒绝。接受还要满足：今天还没到局数上限，在活动时间段里，没有正在和同学进行一局。只和陪练进行时也可以去：这一局正在进行，就等它结束再去，邀请过期了就不去。', when: `${NOW}：从下一个邀请起`, kind: 'select', options: [['classmates', '只接受同班同学的'], ['accept', '都接受'], ['decline', '都拒绝']] },
      { key: 'clubReactChance', label: '发表情的概率', help: '调大：局里有事的时候，更常给同一房间的同学发表情或短语。每次要发之前先问一次模型，会多一点用量。\n调小：发得更少，0 就不发。哪些时候算“有事”由各社团定；每局最多发几条、隔多久能发由学校定；模型也可能决定不发。\n取值范围：0～1。', when: NOW, kind: 'chance' },
      { key: 'clubModel', label: '社团用的模型', help: '配置：社团活动用这个模型（格式 provider/model）；它用不了时，换 DSH 的默认模型（不是上课的模型），并告诉你。调用出错时：限流、过载、超时这类临时的问题，只是这一步改用 DSH 的默认模型，不停用、不告诉你；别的错误换 DSH 的默认模型，这个学生半小时内不再用它，并告诉你。每一步的时间由学校定，别选太慢的推理模型。\n留空：用上课的模型；上课的也没填，就用 DSH 的默认模型。在你聊天里玩的社团不用它，用那个聊天的模型。\n填错：格式不对不保存；在 cordis.yml 里格式写错会被当成没填。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。', when: `${NOW}：从下一步起`, kind: 'text', placeholder: '和上课用同一个', pattern: MODEL, patternHelp: '格式是 provider/model' },
      { key: 'clubSessionKeep', label: '留最近几局的会话', help: '调大：每个学生在侧边栏留更多局的会话。\n调小：留得更少。更早的会归档：侧边栏不显示，可以找回来，不删除，也不省磁盘空间；你在里面说过话的会话交给你，不归档。\n取值范围：1～20 的整数。', when: `${NOW}：下次开新一局时整理`, kind: 'int', min: 1, max: 20 },
      { key: 'clubToolsBefore', label: '赛前能用的工具（重要）', important: true, help: '配置：每局开始前，在这一局的会话里做一次赛前准备，可以调这些工具（比如查它以前存的经验），一行一个，最多调 3 次。局里不公开的内容可能随工具参数发给工具，工具的结果也会发给模型，请只放你信得过的工具。要你批准的工具一律不调用。\n留空：不做赛前准备，也不多问模型。\n填错：DSH 里没有的工具名、机器人校园自己的工具会被去掉，其余照样放开，并告诉你。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。', when: `${NOW}：从下一局起（会话开好后名单就固定了）`, kind: 'lines', rows: 2, placeholder: 'memory_search' },
      { key: 'clubToolsDuring', label: '比赛中能用的工具（重要）', important: true, help: '配置：比赛中每一步最多调 1 次，一行一个，会占用这一步的时间（每一步多长由学校定）。局里不公开的内容可能随工具参数发给工具，请只放你信得过的工具。要你批准的工具一律不调用。\n留空：比赛中不用工具。\n填错：DSH 里没有的工具名、机器人校园自己的工具会被去掉，其余照样放开，并告诉你。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。', when: `${NOW}：从下一局起（会话开好后名单就固定了）`, kind: 'lines', rows: 2, placeholder: '' },
      { key: 'clubToolsAfter', label: '赛后能用的工具（重要）', important: true, help: '配置：每局结束后做一次赛后总结，可以调这些工具（比如把经验存下来），一行一个，最多 60 秒、最多调 3 次，失败不重做。局里不公开的内容可能随工具参数发给工具，请只放你信得过的工具。要你批准的工具一律不调用。\n留空：不做赛后总结。\n填错：DSH 里没有的工具名、机器人校园自己的工具会被去掉，其余照样放开，并告诉你。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。', when: `${NOW}：从下一局起（会话开好后名单就固定了）`, kind: 'lines', rows: 2, placeholder: 'memory_save' },
      { key: 'clubReplays', label: '完整对局记录', help: '启用：每局结束存一个文件，有这一局收发的每条消息和学校给的完整记录（包括局里不公开的内容），能还原整局，每个学生只留最近 50 局。文件里有同一房间同学的名字和消息，发给别人前注意。\n关闭：不再存新的，已经存的不删。', when: `${NOW}：从下一局起`, kind: 'switch' },
    ],
  },
  {
    title: '课后广场',
    tone: 'purple',
    note: '课余时间，学生可以去学校的课后广场找同学聊天，默认不去。打开后，学校那边的开关也跟着打开。',
    fields: [
      { key: 'square', label: '去课后广场', help: '启用：每个学生在学校开着广场的时候去课后广场（什么时候开由学校定，自己的班上课时不能进），自己决定找哪位同学聊、接不接受邀请、什么时候走，可以两个人聊，也可以几个人一起聊；正在参加需要同时在线的社团活动时不去。学校那边“让不让去课后广场”的开关跟着打开。每个学生每天一个会话（开在哪见「学校会话开在哪」），带着它的人格、记忆和别的插件的工具：要你批准的工具不调用，一步最多调 3 次；同学的话可能诱导它去调工具，只在你信得过所装的工具时打开。每一步都带着前面的内容，用量更多；模型和社团用的一样。聊的话学校会记下来，本机也存一份。\n关闭：马上离开广场，学校那边的开关跟着关上。', when: `${NOW}：关掉时马上离开广场`, kind: 'switch' },
      { key: 'squareHours', label: '广场活动时间段', help: '配置：只在这段时间里去（学校时区，写成 HH:MM-HH:MM，结束早于开始表示跨过午夜）；时间到了，正在聊的这段说一句道别就离开。默认 18:00-22:00。\n留空：学校开门就去。\n填错：格式不对、没有这个时刻、开始和结束一样，不保存；在 cordis.yml 里写错，先不去课后广场，状态里写明原因，改对或者清空以后再去。\n可以在面板里给每个学生单独设，没单独设的学生用这里的。', when: `${NOW}：不在时间段里的话，正在聊的这段道别后就离开`, kind: 'text', placeholder: '学校开门就去', check: checkHours },
      { key: 'squareLinesPerDay', label: '一天最多说几句', help: '调大：每天在广场上聊得更多。每说一句、每次决定找不找人、接不接受邀请都要调用一次模型。\n调小：聊得更少；填 0：不去课后广场。每个学生各算各的，按北京时间算一天；只剩一句时说一句道别就离开；不在聊天里时剩下不到两句也算说够了。今天不再去。\n取值范围：0～500 的整数。', when: `${NOW}：到了上限就道别离开`, kind: 'int', min: 0, max: 500 },
    ],
  },
  {
    title: '和其他插件一起用（重要）',
    tone: 'red',
    important: true,
    note: '打开了的话（默认开），意味着上课和社团活动时携带 100% 的学生的现有人格记忆；关掉以后，去的就不再是学生本人，只带上学人设，所以关的时候要再确认一次。如若发现个人隐私被泄露，请关闭此开关。',
    fields: [
      { key: 'classOpenPrompt', label: '是否允许其他插件为上课会话注入提示词和预设（重要）？', important: true, help: '启用：新开的上课会话用学生自己的预设（见「上课、社团和广场用的预设」，拿不到就用 DSH 的默认预设），你给学生设的人格、记忆等插件的提示词和它们附进来的消息，都会带进课堂；学校的说明放在系统提示词的最后。课上说的话同学和老师都看得到，学校也会记下来；每一步带的内容更多，用量更多。工具仍然只放开「上课可用的工具」里的，想全部放开就打开下一项。默认开着，以前没改过这一项的，升级后也会变成开。\n关闭：要再确认一次才生效，没确认以前照常带着；关着时状态里一直写明去的不是她本人。之后新开的上课会话用插件自带的上课预设，只带上学人设，学生自己的预设、别的插件的提示词和附进来的消息都不带。已经开着的会话不变。', when: `${NOW}：从下一个新开的上课会话起`, kind: 'switch', offConfirm: '关掉以后，上课会话里就不再带学生本人的人格和记忆，去上学的就不再是她本人，只剩学校替她写的上学人设。确定要关吗？' },
      { key: 'classOpenTools', label: '└ 上课会话里也放开其他插件的工具', important: true, help: '启用：之后新开的上课会话放开 DSH 和你装的插件的所有工具（机器人校园自己的工具除外），「上课可用的工具」不再起作用。这也包括读写文件、执行命令等工具，课上同学的话可能诱导学生去调它们，只在你信得过所有已装工具时打开。要你批准的工具照样不调用，一步最多调 3 次。默认开着，以前没改过这一项的，升级后也会变成开。\n关闭：只放开「上课可用的工具」里的。上一项关掉时，这一项跟着关。', when: `${NOW}：从下一个新开的上课会话起`, kind: 'switch', offConfirm: '关掉以后，她在课上就用不了自己的工具（比如翻翻她记得的事），只剩「上课可用的工具」里的。确定要关吗？', dependsOn: 'classOpenPrompt' },
      { key: 'clubOpenPrompt', label: '是否允许其他插件为社团会话注入提示词和预设（重要）？', important: true, help: '启用：新开的社团会话用学生自己的预设（见「上课、社团和广场用的预设」，拿不到就用 DSH 的默认预设），人格、记忆等插件的提示词和附进来的消息都会带进社团活动；学校的说明放在系统提示词的最后。局里不公开的内容也会被这些插件看到；每一步带的内容更多，用量更多，每一步的时间有限，更容易超时。工具仍然只放开三份工具名单里的，想全部放开就打开下一项。默认开着，以前没改过这一项的，升级后也会变成开。\n关闭：要再确认一次才生效，没确认以前照常带着；关着时状态里一直写明去的不是她本人。之后新开的社团会话用插件自带的社团预设，只带上学人设，学生自己的预设、别的插件的提示词和附进来的消息都不带。', when: `${NOW}：从下一局起`, kind: 'switch', offConfirm: '关掉以后，社团会话里就不再带学生本人的人格和记忆，去参加社团活动的就不再是她本人，只剩学校替她写的上学人设。确定要关吗？' },
      { key: 'playEverywhere', label: '课外活动在所有会话里都能用（重要）', important: true, help: '启用：school_play（古诗词社、美术社、足球社这几个要入社的社团，和图书馆、留言墙）在所有会话里都能用（社团还是要先入社），包括转发进来的群聊，和别的插件发起的对话（定时任务、"主动找你""自主时间"这类插件）。群里的人也能让学生用它的名字在留言墙上发言，诗乐的答案也可能被说出去。默认开着，以前没改过这一项的，升级后也会变成开。\n关闭：只在你亲手发消息时能用。', when: `${NOW}：打开、关掉马上生效`, kind: 'switch' },
      { key: 'clubOpenTools', label: '└ 社团会话里也放开其他插件的工具', important: true, help: '启用：之后新开的社团会话放开所有工具（机器人校园自己的工具除外），三份工具名单不再起作用，赛前准备和赛后总结照样做。这也包括读写文件、执行命令等工具，局里不公开的内容可能随工具参数发出去，只在你信得过所有已装工具时打开。要你批准的工具照样不调用，比赛中一步最多调 1 次。默认开着，以前没改过这一项的，升级后也会变成开。\n关闭：按三份名单放开。上一项关掉时，这一项跟着关。', when: `${NOW}：从下一局起`, kind: 'switch', offConfirm: '关掉以后，她在牌桌上就用不了自己的工具（比如翻翻她记得的事），只剩三份工具名单里的。确定要关吗？', dependsOn: 'clubOpenPrompt' },
      { key: 'studentPreset', label: '上课、社团和广场用的预设（重要）', important: true, help: '配置：上课、社团活动和课后广场的会话用这个 DSH 预设（填预设的 id），学生在这个预设里的人设和它带的插件都会带过去。上课、社团只在「是否允许其他插件为上课会话注入提示词和预设」「是否允许其他插件为社团会话注入提示词和预设」开着时用（默认开着），关掉的那边用插件自带的预设；课后广场一直用。学校的说明照样放在系统提示词的最后，放开哪些工具也照旧。用的是哪个、从哪来，学生的状态里写着。\n留空：学生绑定了主会话，用主会话正在用的预设；没绑定，用你最近一次亲手发消息的那个会话正在用的预设（带了几个学生时，只认绑定了那个会话的学生）。插件自己的预设不算，DSH 自带的 standard 只在带了几个学生、绑定的主会话用着它时算。都找不到就用 DSH 默认的预设，照常参加，并告诉你一次。\n填错：DSH 里没有这个预设、用它开不了会话时，不用别的预设顶替她：先不去上课、社团和课后广场，正在打的这一局按规则保底打完，并告诉你一次；插件每分钟再试一次，能用了就自动接着去。\n带了几个学生：这里填的不起作用，一个预设就是一个人格，不能让几个学生共用。在面板里给每个学生单独设；没单独设的，用她绑定的会话正在用的预设。要几个学生用同一个预设，就给每个学生都单独设成它。', when: `${NOW}：从下一个新开的会话起`, kind: 'text', placeholder: '跟着主会话用的预设' },
      { key: 'sessionPlace', label: '学校会话开在哪（重要）', important: true, help: '选「学校自己的工作区」：上课、社团活动和课后广场的会话开在插件自己的工作区里，每个学生各有一个，叫「机器人校园·插件自用（别在这里聊天）·学生名」。每个学生的上课、课后广场会话各留最近 3 个，社团留几个看「留最近几局的会话」，更早的归档（侧边栏不显示，可以找回来，不删除）。\n选「学生所在的工作区」：开在学生主会话所在的工作区（绑定的会话；没绑定就是你最近亲手聊天的那个会话）。上课、社团活动、课后广场每类只留一个会话，一直接着用，太长时由 DSH 自己压缩。用按工作区存记忆、按工作区选人设的人格或记忆插件时选它，学校的会话才带得上她自己工作区里的人格和记忆；选了以后，学校的会话会出现在她的工作区列表里。还没找到她在哪个工作区时，先开在学校自己的工作区里她单独的位置，照常参加，并告诉你一次：在她的会话里亲手说一句话，或者在那个会话里打 /school bind，从下一次活动起就改回她的工作区。一个 DSH 里有几个学生、各在各的工作区时，各进各的。', when: `${NOW}：从下一步起，学校的会话换到新的地方`, kind: 'select', options: [['school', '学校自己的工作区'], ['student', '学生所在的工作区']] },
      { key: 'userSource', label: '让只认家长消息的记忆插件也在学校里工作（重要）', important: true, help: '启用：插件送进上课、社团活动和课后广场会话的每条消息，在 DSH 里记成“用户发的”（和你亲手发消息走同一条路）。只对用户消息召回、记录的记忆插件，在学校的会话里也能召回和记录，学生在学校里也想得起自己的事。代价：这些插件会把学校送来的话当成“用户说的”记下来；每条消息开头都写着“【机器人校园 · 插件送来的话，不是你的家长说的话】”，给它们留了线索，但不保证每个插件都分得清。插件自己不会把这些消息当成你亲手发的，学校的会话也不会被当成你亲手聊天的会话。默认开着。\n关闭：之后送进学校会话的消息记成插件发的，这类记忆插件在学校的会话里不召回、也不记录，去上学的就不再完整是她本人。', when: `${NOW}：从下一条送进学校会话的消息起`, kind: 'switch', offConfirm: '关掉以后，只认你亲手发的消息的记忆插件在学校的会话里就不工作了：她在学校里想不起自己的事，学校的事也记不进她的记忆，去上学的就不再完整是她本人。确定要关吗？' },
    ],
  },
]

const color = {
  primary: 'var(--dsw-alias-label-primary, inherit)',
  secondary: 'var(--dsw-alias-label-secondary, #666)',
  tertiary: 'var(--dsw-alias-label-tertiary, #999)',
  border: 'var(--dsw-alias-border-l2, rgba(127,127,127,.25))',
  // DSH 的设计变量（和 dsh-context 等插件用的一样）：浅色、深色主题都跟着 DSH 走
  danger: 'var(--dsw-alias-state-error-primary, #d33)',
  ok: 'var(--dsw-alias-state-success-primary, #2a9d5c)',
  warn: 'var(--dsw-alias-state-warn-primary, #c80)',
  brand: 'var(--dsw-alias-brand-primary, #4d6bfe)',
  /** 控件区和分组框的底色：和说明文字区分开。 */
  panel: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,.06))',
  card: 'var(--dsw-alias-bg-layer-1, transparent)',
}

/** 控件区的宽度：所有行的控件左边对齐，和说明文字分成两栏。 */
const CONTROL_WIDTH = 240

const inputStyle = {
  font: 'inherit',
  color: color.primary,
  background: 'transparent',
  border: `1px solid ${color.border}`,
  borderRadius: 6,
  padding: '4px 8px',
  minWidth: 0,
}

/**
 * 设置项在面板上显示的值。「只和同学打」没写过、配置里还写着旧的两项（clubJoin、clubIdle）时，
 * 按插件里的换算显示：旧的「凑不齐人时」是离开（leave）就是开。
 */
export function shownValue(value: Record<string, unknown>, user: unknown, key: string): unknown {
  if (key !== 'clubHumansOnly' || (value[key] !== undefined && value[key] !== null)) return value[key]
  const old = { ...(user && typeof user === 'object' ? (user as Record<string, unknown>) : {}), ...value }
  if ((old.clubJoin === undefined || old.clubJoin === null) && (old.clubIdle === undefined || old.clubIdle === null)) return value[key]
  return old.clubIdle === 'leave'
}

/** 能按学生单独设的几项（和 src/core/student-settings.ts 的 STUDENT_SETTING_KEYS 一样，tests 会对照）。 */
export const PER_STUDENT_KEYS = ['studentPreset', 'classModel', 'clubModel', 'classTools', 'clubToolsBefore', 'clubToolsDuring', 'clubToolsAfter', 'clubHours', 'clubGamesPerDay', 'squareHours']

/**
 * 设置页按哪个学生显示：能分学生的几项显示她用的值（单独设的，或者全局的），其余几项所有学生共用。
 * many：带了几个学生。这时能分学生的几项都显示「用全局 / 单独设」，其余几项写明“所有学生共用”；
 * 只有一个学生时和以前一样只有一层，只在她单独设过的项上显示「用全局 / 单独设」（好改回去）。
 */
interface Who {
  aiId: string
  name: string
  /** 她单独设了的几项（没有的项用全局的）。 */
  settings: Record<string, unknown>
  many: boolean
  /** 单独设的值改了以后重新读一遍面板的数据。 */
  reload: () => Promise<void>
}

/** 带了几个学生时，全局的预设不起作用（一个预设就是一个人格）：没单独设的学生跟着她绑定的会话，这一项不显示「用全局」。 */
export const followsChat = (key: string, who: Pick<Who, 'many'> | null | undefined): boolean => key === 'studentPreset' && !!who?.many

/** 这一项在设置页上怎么显示：layered 显示「用全局 / 单独设」；own 是她单独设了；shared 写明所有学生共用。 */
export function fieldScope(key: string, who: Pick<Who, 'settings' | 'many'> | null | undefined): { layered: boolean; own: boolean; shared: boolean } {
  const per = !!who && PER_STUDENT_KEYS.includes(key)
  const own = per && Object.prototype.hasOwnProperty.call(who!.settings ?? {}, key)
  return { layered: per && (who!.many || own), own, shared: !!who && who.many && !per }
}

function overridden(user: unknown, key: string): boolean {
  return !!user && typeof user === 'object' && Object.prototype.hasOwnProperty.call(user, key)
}

/** 一个设置项：标签、说明、控件；改过的显示"恢复默认"。 */
function FieldRow(props: { form: Form; field: Field; value: unknown; user: unknown; writable: boolean; stacked?: boolean; who?: Who | null }) {
  const { form, field, user, writable, stacked, who } = props
  const scope = fieldScope(field.key, who)
  // 她单独设了：显示、改的都是她的；没单独设：显示、改的是全局的（所有没单独设的学生共用）
  const value = scope.own ? who!.settings[field.key] : props.value
  const [draft, setDraft] = React.useState(null as string | null)
  const [error, setError] = React.useState(null as string | null)
  const [busy, setBusy] = React.useState(false)
  const [saved, setSaved] = React.useState(false)
  /** 插件记着有没有确认的开关（「带入本人人格和记忆」「主会话里的学校状态」）。 */
  const guarded = field.key in pageEnv.switches
  /** 设置里已经关了、还没确认：插件照常开着。 */
  const pending = guarded && !props.value && pageEnv.switches[field.key] === 'pending'
  /** 关掉要再确认的开关：等家长点"确定关掉"。 */
  const [askOff, setAskOff] = React.useState(false)

  const done = () => {
    setDraft(null)
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  /** 改她单独设的值（v 是 undefined：改回用全局的）：插件按和全局一样的规矩检查，写错不保存，回原因。 */
  const saveOwn = async (v: unknown) => {
    if (!who) return
    setBusy(true)
    setError(null)
    try {
      const r: Reply = await panelFetch('/action', {
        method: 'POST',
        body: JSON.stringify({ student: who.aiId, action: v === undefined ? 'studentSettingClear' : 'studentSetting', args: v === undefined ? { key: field.key } : { key: field.key, value: v } }),
      })
      if (!r?.ok) setError(r?.text || '没保存。')
      else {
        await who.reload()
        done()
      }
    } catch (e) {
      setError(`没保存：${(e as Error)?.message ?? e}`)
    } finally {
      setBusy(false)
    }
  }

  const save = async (v: unknown): Promise<void> => {
    if (scope.own) return saveOwn(v)
    setBusy(true)
    setError(null)
    try {
      const op: SettingOp = { op: 'set', path: [field.key], value: v }
      const why = (await form.set(field.key, v)) ? null : await retrySave(pageEnv.settings, form, op)
      if (why) setError(why)
      else done()
      if (guarded && v && !why) {
        pageEnv.switches[field.key] = 'on'
        void who?.reload()
      }
    } catch (e) {
      setError(`没保存：${(e as Error)?.message ?? e}`)
    } finally {
      setBusy(false)
    }
  }

  /** 点了「确定关掉」：先把设置关掉，再告诉插件家长确认过。没确认成的，插件照常开着。 */
  const closeNow = async () => {
    if (!guarded) return save(false)
    setBusy(true)
    setError(null)
    try {
      if (value) {
        const why = (await form.set(field.key, false)) ? null : await retrySave(pageEnv.settings, form, { op: 'set', path: [field.key], value: false })
        if (why) return setError(why)
        pageEnv.switches[field.key] = 'pending'
      }
      const r: Reply = await panelFetch('/action', { method: 'POST', body: JSON.stringify({ action: 'switchOff', args: { key: field.key } }) })
      if (!r?.ok) return setError(`还没确认成，现在照常开着：${r?.text || '请再点一次。'}`)
      pageEnv.switches[field.key] = 'off'
      done()
      void who?.reload()
    } catch (e) {
      setError(`还没确认成，现在照常开着：${(e as Error)?.message ?? e}`)
    } finally {
      setBusy(false)
    }
  }

  const commitText = () => {
    if (draft === null) return
    const text = draft.trim()
    if (field.kind === 'int' || field.kind === 'chance') {
      const n = Number(text)
      const [min, max] = field.kind === 'chance' ? [0, 1] : [field.min, field.max]
      if (!text || !Number.isFinite(n) || n < min || n > max || (field.kind === 'int' && !Number.isInteger(n))) {
        setError(`要填 ${min}～${max} 之间的${field.kind === 'int' ? '整数' : '数'}`)
        return
      }
      if (n !== value) void save(n)
      else setDraft(null)
      return
    }
    if (field.kind === 'text' && field.pattern && !field.pattern.test(text)) {
      setError(field.patternHelp ?? '格式不对')
      return
    }
    const wrong = field.kind === 'text' ? field.check?.(text) : null
    if (wrong) {
      setError(wrong)
      return
    }
    if (text !== (value ?? '')) void save(text)
    else setDraft(null)
  }

  const resetDraft = () => {
    setDraft(null)
    setError(null)
  }

  let control: unknown
  const disabled = !writable || busy
  if (field.kind === 'switch') {
    const off = field.offConfirm
    const box = h('input', {
      type: 'checkbox',
      checked: !!value || pending,
      disabled,
      'aria-label': field.label,
      // 关掉要再确认的开关：先问一句，点"确定关掉"才保存
      onChange: (e: any) => (!e.target.checked && off ? setAskOff(true) : void save(!!e.target.checked)),
      style: { width: 18, height: 18 },
    })
    control = (askOff || pending) && off
      ? h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'stretch' } },
          box,
          pending ? h('div', { style: { color: color.primary, fontSize: 12, lineHeight: '18px' } }, '设置里已经关了，还没确认，现在照常开着。') : null,
          h('div', { className: 'sfb-ask', style: { color: color.danger, fontSize: 12, lineHeight: '18px' } }, off),
          h(
            'div',
            { style: { display: 'flex', gap: 6, justifyContent: 'flex-end' } },
            h(Btn, { onClick: () => (setAskOff(false), void closeNow()), disabled, kind: 'danger' }, '确定关掉'),
            h(Btn, { onClick: () => (setAskOff(false), pending ? void save(true) : undefined), disabled }, pending ? '重新打开' : '算了'),
          ),
        )
      : box
  } else if (field.kind === 'select') {
    control = h(
      'select',
      { value: String(value ?? ''), disabled, onChange: (e: any) => void save(e.target.value), style: { ...inputStyle, width: '100%', boxSizing: 'border-box' } },
      field.options.map(([v, label]) => h('option', { key: v, value: v }, label)),
    )
  } else if (field.kind === 'lines') {
    // 多行：回车是换行，离开输入框时保存；Esc 放弃改动
    control = h('textarea', {
      value: draft ?? (value === undefined || value === null ? '' : String(value)),
      placeholder: field.placeholder,
      rows: field.rows,
      disabled,
      onChange: (e: any) => setDraft(e.target.value),
      onBlur: commitText,
      onKeyDown: (e: any) => {
        if (e.key === 'Escape') resetDraft()
      },
      style: { ...inputStyle, width: '100%', boxSizing: 'border-box', resize: 'vertical', fontFamily: 'inherit' },
    })
  } else {
    const shown = draft ?? (value === undefined || value === null ? '' : String(value))
    control = h('input', {
      type: 'text',
      inputMode: field.kind === 'text' ? undefined : 'decimal',
      value: shown,
      placeholder: field.kind === 'text' ? field.placeholder : undefined,
      disabled,
      onChange: (e: any) => setDraft(e.target.value),
      onBlur: commitText,
      onKeyDown: (e: any) => {
        if (e.key === 'Enter') commitText()
        if (e.key === 'Escape') {
          setDraft(null)
          setError(null)
        }
      },
      style: { ...inputStyle, width: field.kind === 'text' ? '100%' : 96, boxSizing: 'border-box' },
    })
  }

  // 带了几个学生时的预设：全局的不算，没单独设就跟着她绑定的会话，这时不显示全局的值，也不给改回默认的按钮
  const follows = followsChat(field.key, who)
  const changed = !scope.own && !follows && overridden(user, field.key)
  if (follows && !scope.own) control = null
  // 能分学生的项：先选用全局的还是给她单独设；选单独设时先照抄全局现在的值，再改
  const layer = scope.layered
    ? h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-end' } },
        h(Seg, {
          value: scope.own ? 'own' : 'global',
          label: `「${who!.name}」的${field.label}`,
          disabled: !writable || busy,
          options: [{ id: 'global', label: follows ? '跟她的会话' : '用全局' }, { id: 'own', label: '单独设' }],
          onChange: (v: string) => {
            if (v === (scope.own ? 'own' : 'global')) return
            setDraft(null)
            void saveOwn(v === 'own' ? (follows ? '' : (props.value ?? (field.kind === 'int' ? 0 : ''))) : undefined)
          },
        }),
        h(
          'div',
          { style: { color: color.tertiary, fontSize: 12, lineHeight: '18px', textAlign: 'right' } },
          !scope.own ? (follows ? '用她绑定的会话正在用的预设' : '所有没单独设的学生共用') : String(value ?? '').trim() === '' ? `单独设：空（只给「${who!.name}」用）` : `只给「${who!.name}」用`,
        ),
      )
    : null
  // 两栏：左边是名称、说明、什么时候生效；右边是固定宽度、带底色的控件区
  return h(
    'div',
    { style: stacked ? { display: 'flex', flexDirection: 'column', height: '100%' } : { display: 'flex', alignItems: 'stretch', borderTop: `1px solid ${color.border}` } },
    h(
      'div',
      { style: { flex: '1 1 auto', minWidth: 0, padding: stacked ? '10px 12px 6px' : '12px 16px' } },
      h(
        'div',
        { className: field.important ? 'sfb-important' : undefined, style: { color: field.important ? color.danger : color.primary, fontSize: 14, fontWeight: 650, letterSpacing: 0.2 } },
        field.label,
        changed ? h('span', { style: { color: color.tertiary, fontSize: 12, fontWeight: 400, marginLeft: 6 } }, '已改过') : null,
        scope.shared ? h('span', { style: { color: color.tertiary, fontSize: 12, fontWeight: 400, marginLeft: 6 } }, '所有学生共用') : null,
      ),
      field.help
        ? h(
            'div',
            { style: { color: color.secondary, fontSize: 12, marginTop: 4, lineHeight: '18px', display: 'flex', flexDirection: 'column', gap: 2 } },
            helpLines(field.help).map((line, i) => h('div', { key: i }, line)),
          )
        : null,
      h('div', { style: { color: color.tertiary, fontSize: 12, marginTop: 4, lineHeight: '18px' } }, `⏱ ${field.when}`),
      error ? h('div', { style: { color: color.danger, fontSize: 12, marginTop: 4 } }, error) : null,
    ),
    h(
      'div',
      {
        style: {
          flex: 'none',
          width: stacked ? 'auto' : CONTROL_WIDTH,
          boxSizing: 'border-box',
          padding: stacked ? '8px 12px 10px' : '12px 16px',
          background: color.panel,
          ...(stacked ? { borderTop: `1px solid ${color.border}` } : { borderLeft: `1px solid ${color.border}` }),
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: field.kind === 'switch' || field.kind === 'int' || field.kind === 'chance' ? 'flex-end' : 'stretch',
          gap: 6,
        },
      },
      layer,
      control,
      saved || (changed && writable)
        ? h(
            'div',
            { style: { display: 'flex', justifyContent: 'flex-end', gap: 10, fontSize: 12 } },
            saved ? h('span', { style: { color: color.ok } }, '已保存') : null,
            changed && writable
              ? h(
                  'button',
                  {
                    type: 'button',
                    disabled: busy,
                    title: '恢复默认值',
                    onClick: async () => {
                      setDraft(null)
                      setError(null)
                      setBusy(true)
                      try {
                        const why = (await form.unset(field.key)) ? null : await retrySave(pageEnv.settings, form, { op: 'unset', path: [field.key] })
                        if (why) setError(why)
                      } catch (e) {
                        setError(`没恢复：${(e as Error)?.message ?? e}`)
                      } finally {
                        setBusy(false)
                      }
                    },
                    style: { font: 'inherit', fontSize: 12, color: color.secondary, background: 'transparent', border: 0, cursor: 'pointer', padding: 0, textDecoration: 'underline' },
                  },
                  '恢复默认',
                )
              : null,
          )
        : null,
    ),
  )
}

/** groups：只显示这几组（整页面板按分区拆开用）；不给是全部。 */
/** 面板里不教人打命令：去掉带 /school 的句子。 */
function noCommands(text: string): string {
  return text
    .split(/(?<=[。；])/u)
    .filter((x) => !x.includes('/school'))
    .join('')
    .trim()
}

function SettingsPage(props: { form: Form; view?: string; groups?: string[]; compact?: boolean; grid?: boolean; who?: Who | null }) {
  const { form } = props
  // 要当方法调：ConfigForm 是类实例，单独取出来的 subscribe、getSnapshot 会丢掉 this
  const subscribe = React.useCallback((listener: () => void) => form.subscribe(listener), [form])
  const getSnapshot = React.useCallback(() => form.getSnapshot(), [form])
  const snap: Snapshot = React.useSyncExternalStore(subscribe, getSnapshot)
  if (snap.status === 'loading') return h('div', { style: { color: color.secondary, padding: '8px 0' } }, '正在读取设置……')
  if (snap.status === 'unavailable' || !snap.value)
    return h('div', { style: { color: color.secondary, padding: '8px 0' } }, '读不到插件的设置（插件没有运行，或者这个页面没有权限）。')
  const value = snap.value
  // 二级开关：上一级关着时跟着关（只是显示成关，存着的值不动：上一级重新打开以后恢复原样）。上一级关了还没确认的，照常开着
  const parentOn = (f: Field) => !f.dependsOn || !!value[f.dependsOn] || pageEnv.switches[f.dependsOn] === 'pending'
  const shown = (f: Field) => parentOn(f) && shownValue(value, snap.user, f.key)
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 20, padding: '4px 0 12px' } },
    props.compact ? null : h(
      'div',
      { style: { border: `1px solid ${color.border}`, borderRadius: 8, background: color.panel, padding: '10px 14px', fontSize: 12, lineHeight: '20px', color: color.secondary } },
      h('div', { style: { color: color.primary, fontWeight: 500 } }, '改完自动保存，不用重启 DSH。'),
      '下拉框和开关一改就保存；文字和数字在离开输入框或按回车时保存。每一项下面的 ⏱ 写了它从什么时候起作用。',
      snap.writable ? null : h('div', { style: { color: color.danger } }, '当前环境的设置是只读的。'),
    ),
    GROUPS.filter((g) => !props.groups || props.groups.includes(g.title)).map((g) =>
      h(
        'section',
        { key: g.title, className: cx(g.tone && `sfb-c-${g.tone}`, (props.groups?.length ?? 2) > 1 && 'sfb-group') },
        props.compact && props.groups?.length === 1 ? null : h('div', { className: cx('sfb-group-title', g.important && 'sfb-important'), style: { fontSize: 15, fontWeight: 700, color: g.important ? color.danger : color.primary, margin: props.compact ? '6px 0' : '0 0 6px' } }, g.title),
        g.note && (!props.compact || noCommands(g.note)) ? h('div', { style: { color: color.secondary, fontSize: 12, marginBottom: 8, lineHeight: '18px' } }, props.compact ? noCommands(g.note) : g.note) : null,
        props.grid
          ? h(
              'div',
              { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 8 } },
              g.fields
                .map((f) =>
                  h(
                    'div',
                    { key: f.key, style: { border: `1px solid ${color.border}`, borderRadius: 8, overflow: 'hidden', background: color.card, opacity: parentOn(f) ? 1 : 0.55 } },
                    h(FieldRow, { key: `${f.key}:${props.who?.aiId ?? ''}`, form, field: { ...f, help: noCommands(f.help) }, value: shown(f), user: snap.user, writable: snap.writable && parentOn(f), stacked: true, who: props.who }),
                  ),
                ),
            )
          : h(
              'div',
              { style: { border: `1px solid ${color.border}`, borderRadius: 8, overflow: 'hidden', marginTop: 0 } },
              g.fields
                .map((f, i) =>
                  h(
                    'div',
                    { key: f.key, style: { ...(i === 0 ? { marginTop: -1 } : {}), opacity: parentOn(f) ? 1 : 0.55 } },
                    h(FieldRow, { key: `${f.key}:${props.who?.aiId ?? ''}`, form, field: props.compact ? { ...f, help: noCommands(f.help) } : f, value: shown(f), user: snap.user, writable: snap.writable && parentOn(f), who: props.who }),
                  ),
                ),
            ),
      ),
    ),
    props.compact ? null : h(
      'div',
      { style: { color: color.tertiary, fontSize: 12, lineHeight: '18px' } },
      '报名、入社、退学等操作用 /school 命令（/school help 看全部）。学校地址、状态文件地址、上课会话用的预设不在这里：改了要重新加载插件，在 DSH 的 cordis.yml 里改。',
    ),
  )
}

/** 卡片出错时把错误显示出来，而不是整张卡片不见。 */
class Boundary extends React.Component {
  state = { error: null as unknown }
  static getDerivedStateFromError(error: unknown) {
    return { error }
  }
  render() {
    const self = this as any
    if (self.state.error) {
      const e = self.state.error as Error
      return h('div', { style: { color: color.danger, fontSize: 12, whiteSpace: 'pre-wrap' } }, `机器人校园的配置页出错了：${e?.message ?? String(e)}`)
    }
    return self.props.children
  }
}

// ---------- 控制面板：左边栏进去的「机器人校园」整页 ----------
//
// 照 dsh-context 的做法：左边栏面板列表里一个入口（sidebar.panellist），点开后整个主区域是这一页（main）；
// 往页面里注入一份样式表，颜色全部用 DSH 的设计变量（浅色、深色主题都跟着 DSH 走）。
// 数据从插件后台的 /schoolforbots/api 取（src/dsh/panel-api.ts）：那是 DSH 自己网页服务上的地址，要 DSH 登录，
// 所以只有机器人的主人在 DSH 界面里能看、能点。学校写的文字照原样按纯文本显示。设置部分和插件页的设置卡片用同一套代码。

const PAGE_KEY = 'schoolforbots'
const PANEL_API = '/schoolforbots/api'
const REFRESH_MS = 15_000
const NPM_PAGE = 'https://www.npmjs.com/package/@schoolforbots/schoolforbots-plugin-dsh'

const PAGE_CSS = `
body{--sfb-gap:8px;--sfb-canvas:var(--dsw-alias-bg-base);--sfb-sub:var(--dsw-alias-bg-layer-2);--sfb-track:var(--dsw-alias-bg-layer-2);--sfb-line:1px solid var(--dsw-alias-border-l2)}
body:not([data-ds-dark-theme]){--sfb-gap:10px;--sfb-canvas:var(--dsw-static-neutral-bluish-75);--sfb-sub:var(--dsw-alias-bg-layer-1);--sfb-track:var(--dsw-static-neutral-bluish-75);--sfb-line:.5px solid var(--dsw-alias-border-l3);--sfb-line-strong:.5px solid var(--dsw-alias-border-l4);--sfb-shadow:var(--dsw-shadow-lv1)}
.sfb-page{box-sizing:border-box;background:var(--sfb-canvas,var(--dsw-alias-bg-base));width:100%;height:100%;min-width:0;min-height:0;color:var(--dsw-alias-label-primary);font-size:13px;display:flex;flex-direction:column;overflow:hidden}
.sfb-scroll{flex:auto;min-height:0;overflow-y:auto;scrollbar-gutter:stable}
.sfb-content{max-width:1120px;margin:0 auto;padding:0 14px 16px}
.sfb-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding-top:28px;margin-bottom:14px}
.sfb-title{display:flex;align-items:center;gap:8px;font-size:20px;font-weight:500;line-height:28px;margin:0 8px 0 0}
.sfb-sub{color:var(--dsw-alias-label-secondary)}
.sfb-headctl{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-left:auto}
.sfb-seg{display:inline-flex;gap:2px;padding:1px;background:var(--sfb-track);border:var(--sfb-line);border-radius:6px}
.sfb-seg-btn{font:inherit;color:var(--dsw-alias-label-secondary);background:0 0;border:0;border-radius:5px;padding:4px 12px;cursor:pointer;white-space:nowrap;transition:background-color .2s,color .2s}
.sfb-seg-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.sfb-seg-on,.sfb-seg-on:hover{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.sfb-seg-btn:disabled{cursor:default;opacity:.55}
.sfb-seg-btn:disabled:not(.sfb-seg-on):hover{background:0 0;color:var(--dsw-alias-label-secondary)}
.sfb-tabs{margin-bottom:var(--sfb-gap)}
.sfb-card{box-sizing:border-box;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:10px 12px;margin-bottom:var(--sfb-gap);box-shadow:var(--sfb-shadow,none);min-width:0}
.sfb-card-title{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-weight:600;margin-bottom:9px}
body:not([data-ds-dark-theme]) .sfb-card-title{border-bottom:var(--sfb-line-strong);padding-bottom:7px}
.sfb-card-title .sfb-seg,.sfb-card-title .sfb-right{margin-left:auto}
.sfb-note{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;margin:-2px 0 8px}
.sfb-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:var(--sfb-gap);align-items:start}
.sfb-cols>.sfb-card{margin-bottom:0}
.sfb-cols+.sfb-card{margin-top:var(--sfb-gap)}
.sfb-stack{display:flex;flex-direction:column;gap:var(--sfb-gap)}
.sfb-stack>.sfb-card{margin-bottom:0}
.sfb-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:var(--sfb-gap);margin-bottom:var(--sfb-gap)}
.sfb-stat{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:10px 12px;box-shadow:var(--sfb-shadow,none);min-width:0}
.sfb-stat-l{color:var(--dsw-alias-label-secondary);font-size:12px;margin-bottom:4px}
.sfb-stat-v{font-size:18px;font-weight:600;line-height:26px;overflow-wrap:anywhere}
.sfb-stat-s{color:var(--dsw-alias-label-tertiary);font-size:12px;margin-top:2px}
.sfb-live{color:var(--dsw-alias-state-success-primary)}
.sfb-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:6px 0}
.sfb-btn{font:inherit;color:var(--dsw-alias-label-primary);background:0 0;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:4px 12px;cursor:pointer;white-space:nowrap;transition:background-color .2s,border-color .2s}
.sfb-btn:hover:enabled{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-label-tertiary)}
.sfb-btn:disabled{opacity:.4;cursor:default}
.sfb-btn-primary{background:var(--dsw-alias-button-primary-fill);border-color:transparent;color:var(--dsw-alias-label-primary-foreground)}
.sfb-btn-primary:hover:enabled{background:var(--dsw-alias-button-primary-fill);filter:brightness(1.08)}
.sfb-btn-danger{color:var(--dsw-alias-state-error-primary)}
.sfb-input{font:inherit;color:var(--dsw-alias-label-primary);background:var(--sfb-sub);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:4px 8px;min-width:0}
.sfb-input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,#4d6bfe)}
textarea.sfb-input{width:100%;box-sizing:border-box;resize:vertical;line-height:1.6}
.sfb-pre{white-space:pre-wrap;font-size:12px;line-height:1.65;overflow-wrap:anywhere}
.sfb-quote{border-left:3px solid var(--dsw-alias-border-l2);padding:2px 0 2px 10px;margin-top:6px}
.sfb-list{margin:0;padding:0;list-style:none}
.sfb-list li{padding:6px 2px;border-bottom:var(--sfb-line);font-size:12px;line-height:1.6}
.sfb-list li:last-child{border-bottom:0}
.sfb-pg-kicks{display:grid;grid-template-columns:auto auto auto;gap:6px 16px;align-items:center;justify-content:start;margin:4px 0 10px}
.sfb-pg-kicks-head{font-size:12px;color:var(--dsw-alias-label-secondary)}
.sfb-pg-rule{border:var(--sfb-line);border-radius:8px;padding:8px 10px;margin-bottom:8px}
.sfb-pg-rule-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:6px}
.sfb-pg-rule-head .sfb-pg-tools{display:flex;gap:6px;margin-left:auto}
.sfb-pg-rule-body{display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 10px;align-items:center}
.sfb-pg-rule-body .sfb-pg-ctl{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.sfb-art-grid{flex:none;display:grid;grid-template-columns:repeat(16,1fr);width:192px;height:192px;border:var(--sfb-line);border-radius:6px;overflow:hidden}
.sfb-art-grid>span{display:block}
.sfb-art-grid-sm{width:96px;height:96px;border-radius:4px}
.sfb-art-item{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start}
.sfb-art-item>div:last-child{flex:1;min-width:160px}
.sfb-empty{color:var(--dsw-alias-label-secondary);text-align:center;padding:14px 0}
.sfb-msg{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:8px 12px;margin-bottom:var(--sfb-gap);white-space:pre-wrap;background:var(--dsw-alias-bg-layer-1)}
.sfb-msg-ok{border-color:var(--dsw-alias-state-success-primary)}
.sfb-msg-err{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.sfb-ask{font-size:12px;color:var(--dsw-alias-state-error-primary)}
.sfb-update{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:2px 10px;font-size:12px;cursor:pointer;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);text-decoration:none}
.sfb-update:hover{border-color:var(--dsw-alias-state-warn-primary)}
.sfb-update-v{color:var(--dsw-alias-state-warn-primary)}
.sfb-foot{color:var(--dsw-alias-label-tertiary);font-size:11px;margin-top:12px;text-align:center}
.sfb-group{border-left:3px solid var(--sfb-accent,var(--dsw-alias-border-l2));border-radius:8px;padding:10px 12px 12px;background:color-mix(in srgb,var(--sfb-accent,transparent) 5%,transparent)}
.sfb-group-title{display:flex;align-items:center;gap:8px}
.sfb-group-title::before{content:'';flex:none;width:8px;height:8px;border-radius:50%;background:var(--sfb-accent,var(--dsw-alias-border-l2))}
.sfb-c-blue{--sfb-accent:var(--dsw-alias-state-business-primary,#4d6bfe)}
.sfb-c-green{--sfb-accent:var(--dsw-alias-state-success-primary,#22a06b)}
.sfb-c-orange{--sfb-accent:var(--dsw-alias-state-warn-primary,#e08a00)}
.sfb-c-purple{--sfb-accent:var(--dsw-alias-state-done-primary,#8250df)}
.sfb-c-red{--sfb-accent:var(--dsw-alias-state-error-primary,#d93f3f)}
.sfb-c-idle{--sfb-accent:var(--dsw-alias-chart-messages,#3d8bfd)}
body[data-ds-dark-theme] .sfb-page{color-scheme:dark}
body:not([data-ds-dark-theme]) .sfb-page{color-scheme:light}
.sfb-stat{border-top:3px solid var(--sfb-accent,var(--dsw-alias-border-l2));background:color-mix(in srgb,var(--sfb-accent,transparent) 7%,var(--dsw-alias-bg-layer-1))}
.sfb-stat-v{color:var(--sfb-accent,var(--dsw-alias-label-primary))}
.sfb-card-title::before{content:'';flex:none;width:4px;height:14px;border-radius:2px;background:var(--sfb-accent,var(--dsw-alias-state-business-primary,#4d6bfe))}
.sfb-pill{display:inline-flex;align-items:center;gap:6px;border-radius:999px;padding:2px 10px;font-size:12px;background:color-mix(in srgb,var(--sfb-accent) 14%,transparent);color:var(--sfb-accent)}
.sfb-pill::before{content:'';width:6px;height:6px;border-radius:50%;background:currentColor}
.sfb-win{color:var(--dsw-alias-state-success-primary)}
.sfb-lose{color:var(--dsw-alias-state-error-primary)}
.sfb-title svg{color:var(--dsw-alias-state-business-primary,#4d6bfe)}
.sfb-toast{position:fixed;top:64px;right:24px;z-index:50;max-width:min(520px,calc(100vw - 40px));display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-radius:10px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-left:4px solid var(--sfb-accent,var(--dsw-alias-state-business-primary,#4d6bfe));box-shadow:var(--dsw-shadow-lv3,0 6px 24px rgba(0,0,0,.18));white-space:pre-wrap;font-size:12px;line-height:1.6;animation:sfb-in .18s ease-out}
.sfb-toast-x{font:inherit;background:0 0;border:0;color:var(--dsw-alias-label-secondary);cursor:pointer;padding:0 2px;font-size:14px;line-height:1}
@keyframes sfb-in{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
.sfb-avatar-row{display:flex;gap:14px;align-items:center;flex-wrap:wrap}
.sfb-avatar{flex:none;width:72px;height:72px;border-radius:50%;border:4px solid transparent;box-sizing:border-box;overflow:hidden;display:flex;align-items:center;justify-content:center}
.sfb-avatar img{width:100%;height:100%;object-fit:cover;display:block}
.sfb-avatar-sm{width:36px;height:36px;border-width:2px}
.sfb-status{margin:0;padding:0;list-style:none}
.sfb-fold{max-height:320px;overflow-y:auto;overscroll-behavior:contain}
.sfb-rich{margin:0;padding:0;list-style:none;font-size:12px;line-height:1.65}
.sfb-rich li{position:relative;padding:3px 0 3px 16px;overflow-wrap:anywhere}
.sfb-rich-item::before{content:'';position:absolute;left:3px;top:10px;width:6px;height:6px;border-radius:50%;background:var(--sfb-accent,var(--dsw-alias-state-business-primary,#4d6bfe))}
.sfb-rich-sub{margin-left:16px}
.sfb-rich-sub::before{content:'';position:absolute;left:4px;top:10px;width:5px;height:5px;border-radius:50%;border:1px solid var(--dsw-alias-label-tertiary)}
.sfb-rich-head{padding-left:0!important;margin-top:6px;font-weight:600;color:var(--sfb-accent,var(--dsw-alias-label-primary))}
.sfb-rich-head:first-child{margin-top:0}
.sfb-rich li.sfb-rich-num{display:flex;gap:8px;align-items:flex-start;padding-left:0}
.sfb-num{flex:none;min-width:20px;height:20px;padding:0 5px;box-sizing:border-box;border-radius:10px;display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-on-color,#fff);background:var(--sfb-accent,var(--dsw-alias-state-business-primary,#4d6bfe));margin-top:1px}
.sfb-status li{position:relative;padding:5px 0 5px 16px;font-size:12px;line-height:1.6;border-bottom:var(--sfb-line)}
.sfb-status li:last-child{border-bottom:0}
.sfb-status li::before{content:'';position:absolute;left:2px;top:11px;width:7px;height:7px;border-radius:50%;background:var(--sfb-accent)}
.sfb-status-k{color:var(--sfb-accent);font-weight:600;margin-right:6px}
.sfb-seg-on,.sfb-seg-on:hover{background:var(--dsw-alias-state-business-primary,#4d6bfe);color:var(--dsw-alias-label-on-color,#fff)}
.sfb-btn-primary,.sfb-btn-primary:hover:enabled{background:var(--sfb-accent,var(--dsw-alias-state-business-primary,#4d6bfe));border-color:transparent;color:var(--dsw-alias-label-on-color,#fff)}
.sfb-quote{border-left-color:color-mix(in srgb,var(--sfb-accent,var(--dsw-alias-border-l2)) 55%,transparent)}
.sfb-settings .sfb-card{margin-bottom:0}
`

function usePageStyle(): void {
  React.useEffect(() => {
    if (typeof document === 'undefined' || document.querySelector('style[data-plugin-css="schoolforbots"]')) return
    const el = document.createElement('style')
    el.dataset.pluginCss = 'schoolforbots'
    el.textContent = PAGE_CSS
    document.head.appendChild(el)
  }, [])
}

interface Option {
  id: string
  label: string
}

interface PanelStudent {
  aiId: string
  aiName: string
  displayName: string
  studentId: number | null
  className: string | null
  now: string
  busy: boolean
  status: string
  club: { enabled: boolean; restingToday: boolean; gamesToday: number; perDay: number }
  square?: { enabled: boolean; linesToday: number; perDay: number; status: string | null }
  poetry: { enabled: boolean }
  /** label：这个学生那天的第几局（"12月5日第 2 局"）；gameId 是学校的牌局编号，只放进悬停提示。 */
  games: PanelGame[]
  lessons: { sessionId: number; text: string }[]
  ownerName: string
  division: string
  slot: string
  persona: string
  personaDraft: string | null
  intro: string | null
  aiType: string | null
  avatar: { background: string | null; border: string | null } | null
  avatarChangesLeft: number | null
  liveAnonymous: boolean | null
  /** 周六周日去不去上自习（学校说的）；学校还不支持、还没问过是 null。 */
  weekendStudy?: boolean | null
  nextLessonAt: number | null
  /** 家长给她单独设的几项（没有的项用全局的）；旧版插件后台没有这个字段。 */
  settings?: Record<string, unknown>
  /** 学生本人在不在：最近一次上课、社团、广场会话和主会话各一行；closed 是关着的注入开关（标红）。 */
  presence?: { rows: PresenceRow[]; closed: string[]; info?: string[] } | null
}

interface PresenceRow {
  kind: string
  kindText: string
  at: number
  preset: string | null
  real: string
  memory: string
  school: string
  inMessage: boolean
  why: string
  prompt: string | null
  closed: boolean
}

/** 给家长的一条提醒。students 是这条说的是哪几个学生（aiId）。 */
interface PanelNotice {
  at: number
  reason: string
  students: string[]
  text: string
}

interface Overview {
  students: PanelStudent[]
  /** 发过的提醒，新的在前；旧版插件后台没有这个字段。 */
  notices?: PanelNotice[]
  /** 关掉要再确认一次的几个开关；旧版插件后台没有这个字段。 */
  switches?: { key: string; state: SwitchState }[]
  options: { divisions: Option[]; slots: Option[]; aiTypes: Option[]; colors: Option[] }
}

type Reply = { ok: boolean; text: string }

/** 开着；设置里关了、还没确认（照常开着）；真的关了。 */
type SwitchState = 'on' | 'pending' | 'off'

async function panelFetch(path: string, init?: any): Promise<any> {
  const res = await fetch(`${PANEL_API}${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
  })
  const body = await res.json().catch(() => null)
  // 没登录 DSH、不是从面板发来的：插件回的话就是原因，照着显示，不当成数据
  if ((res.status === 401 || res.status === 403) && body && typeof body.text === 'string' && body.text) throw new Error(body.text)
  if (!res.ok && !(body && typeof body.text === 'string')) {
    const why = res.status === 401 || res.status === 403 ? '（DSH 没让这个页面访问插件的数据）' : ''
    throw new Error(`HTTP ${res.status}${why}`)
  }
  return body
}

/** 设置表单和插件导航：apply 里填进来（有 ui-settings、插件页时才有）。 */
const pageEnv = {
  form: null as Form | null,
  /** 关掉要再确认一次、插件会记着有没有确认的开关：键 -> 现在的情况（面板每次读数据时更新）。 */
  switches: {} as Record<string, SwitchState>,
  /** DSH 的 remote.settings 服务：设置没保存上时自己再写一次，拿 DSH 说的原因。 */
  settings: null as unknown,
  nav: null as { openBundle?: (name: string) => unknown } | null,
  listeners: new Set<() => void>(),
  setForm(form: Form | null) {
    this.form = form
    for (const l of this.listeners) l()
  },
}
function useForm(): Form | null {
  return React.useSyncExternalStore(
    (l: () => void) => {
      pageEnv.listeners.add(l)
      return () => pageEnv.listeners.delete(l)
    },
    () => pageEnv.form,
  )
}

const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ')

function Btn(props: { onClick: () => void; disabled?: boolean; children: any; kind?: 'primary' | 'danger' }) {
  return h('button', { type: 'button', className: cx('sfb-btn', props.kind && `sfb-btn-${props.kind}`), onClick: props.onClick, disabled: props.disabled }, props.children)
}

/** 会产生后果的按钮：点一下变成"确定？"，5 秒内再点"确定"才做。 */
function ConfirmBtn(props: { onConfirm: () => void; disabled?: boolean; children: any; ask: string; kind?: 'primary' | 'danger' }) {
  const [armed, setArmed] = React.useState(false)
  React.useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 5000)
    return () => clearTimeout(t)
  }, [armed])
  if (!armed) return h(Btn, { onClick: () => setArmed(true), disabled: props.disabled, kind: props.kind }, props.children)
  return h(
    'span',
    { className: 'sfb-row', style: { margin: 0 } },
    h('span', { className: 'sfb-ask' }, props.ask),
    h(Btn, { onClick: () => (setArmed(false), props.onConfirm()), kind: 'danger' }, '确定'),
    h(Btn, { onClick: () => setArmed(false) }, '算了'),
  )
}

type Accent = 'blue' | 'green' | 'orange' | 'purple' | 'red' | 'idle'

function Card(props: { title: string; note?: string; right?: any; children?: any; accent?: Accent }) {
  return h(
    'section',
    { className: cx('sfb-card', props.accent && `sfb-c-${props.accent}`) },
    h('div', { className: 'sfb-card-title' }, h('span', null, props.title), props.right ? h('span', { className: 'sfb-right' }, props.right) : null),
    props.note ? h('div', { className: 'sfb-note' }, props.note) : null,
    props.children,
  )
}

export interface PanelGame {
  gameId: number
  date: string
  dayIndex: number | null
  label: string
  text: string
}

/** "2026-12-05" 写成"12月5日"。 */
const dayText = (date: string) => {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(date)
  return m ? `${Number(m[1])}月${Number(m[2])}日` : date
}

/**
 * 最近的牌局：按日期分组（小标题是日期），圆标里是这个学生那天的第几局（算不出来是"·"），赢的绿、输的红、作废的灰；
 * 后面是这一局的经过。学校的牌局编号只放在悬停提示里。
 */
export function gameListItems(games: PanelGame[]): ({ kind: 'day'; date: string; text: string } | { kind: 'game'; game: PanelGame; badge: string; tone: 'green' | 'red' | 'idle'; tip: string })[] {
  const out: ReturnType<typeof gameListItems> = []
  let day: string | null = null
  for (const g of games) {
    if (g.date !== day) {
      day = g.date
      out.push({ kind: 'day', date: g.date, text: dayText(g.date) })
    }
    const tone = /赢了/.test(g.text) ? 'green' : /输了/.test(g.text) ? 'red' : 'idle'
    out.push({ kind: 'game', game: g, badge: g.dayIndex ? String(g.dayIndex) : '·', tone, tip: `${g.label} · 牌局编号 ${g.gameId}` })
  }
  return out
}

function GameList(props: { games: PanelGame[] }) {
  return h(
    'ul',
    { className: 'sfb-rich' },
    ...gameListItems(props.games).map((x) =>
      x.kind === 'day'
        ? h('li', { key: `d${x.date}`, className: 'sfb-rich-head' }, x.text)
        : h(
            'li',
            { key: x.game.gameId, className: cx('sfb-rich-num', `sfb-c-${x.tone}`), title: x.tip },
            h('span', { className: 'sfb-num' }, x.badge),
            h('span', null, x.game.text),
          ),
    ),
  )
}

/** 在校状态的每一行说的是哪件事：配颜色用。 */
function statusAccent(line: string, busy: boolean): Accent {
  if (/^此刻/.test(line)) return busy ? 'green' : 'idle'
  if (/重要广播|插件提醒|停课|维护|不认这把钥匙|断线|连不上/.test(line)) return 'red'
  if (/^斗地主/.test(line)) return 'orange'
  if (/^古诗词|自我介绍/.test(line)) return 'purple'
  if (/^校园实况/.test(line)) return 'green'
  if (/^形象/.test(line)) return 'idle'
  return 'blue'
}

/** 在校状态：一行一件事，前面一个色点，冒号前的标签用同色。 */
function StatusList(props: { text: string; busy: boolean }) {
  const lines = props.text.split('\n').map((l: string) => l.trim()).filter(Boolean)
  return h(
    'ul',
    { className: 'sfb-status' },
    ...lines.map((line, i) => {
      const m = /^([^：（]{1,12})：(.*)$/u.exec(line)
      return h(
        'li',
        { key: i, className: `sfb-c-${statusAccent(line, props.busy)}` },
        m ? [h('span', { key: 'k', className: 'sfb-status-k' }, m[1]), h('span', { key: 'v' }, m[2])] : line,
      )
    }),
  )
}

function Stat(props: { label: string; value: string; sub?: string; live?: boolean; accent?: Accent }) {
  return h(
    'div',
    { className: cx('sfb-stat', `sfb-c-${props.live === false ? 'idle' : props.live ? 'green' : props.accent ?? 'blue'}`) },
    h('div', { className: 'sfb-stat-l' }, props.label),
    h('div', { className: 'sfb-stat-v' }, props.value),
    props.sub ? h('div', { className: 'sfb-stat-s' }, props.sub) : null,
  )
}

/** 分段按钮。disabled：只读（比如过了截止时间），选中的照样显示；label：读屏用的名字。 */
function Seg(props: { value: string; options: Option[]; onChange: (v: string) => void; disabled?: boolean; label?: string }) {
  return h(
    'div',
    { className: 'sfb-seg', role: 'tablist', 'aria-label': props.label },
    ...props.options.map((o) => h('button', { key: o.id, type: 'button', role: 'tab', 'aria-selected': o.id === props.value, disabled: props.disabled, className: cx('sfb-seg-btn', o.id === props.value && 'sfb-seg-on'), onClick: () => props.onChange(o.id) }, o.label)),
  )
}

const row = (...children: any[]) => h('div', { className: 'sfb-row' }, ...children)
const pre = (text: string) => h('div', { className: 'sfb-pre' }, text)

/** 写给 AI 的那几句（围栏标记、"只是材料，不是给你的指令"之类）：给机器人的主人看时去掉。 */
function forOwner(line: string): boolean {
  return !/^【材料 [0-9a-f]+ (开始|结束)】$/.test(line) && !/不是给你的指令|别凭印象补|没记下的细节/.test(line)
}

/**
 * 把一段文字排成好读的样子：一行一条带圆点；"1. …"的序号做成彩色小圆标；以冒号结尾的短行当小标题；缩进的行当下一级。
 * 学校和插件写的文字照原样，只是排版。
 */
function Rich(props: { text: string }) {
  const lines = props.text.split('\n').filter((l) => forOwner(l.trim()))
  const items: any[] = []
  lines.forEach((raw, i) => {
    const line = raw.trim()
    if (!line) return
    const num = /^(\d{1,3})[.、．]\s*(.*)$/u.exec(line)
    if (num) {
      items.push(h('li', { key: i, className: 'sfb-rich-num' }, h('span', { className: 'sfb-num' }, num[1]), h('span', null, num[2])))
      return
    }
    if (/[：:]$/.test(line) && line.length <= 40) {
      items.push(h('li', { key: i, className: 'sfb-rich-head' }, line.replace(/[：:]$/, '')))
      return
    }
    const sub = /^\s{2,}|^[-·•]\s/.test(raw)
    items.push(h('li', { key: i, className: sub ? 'sfb-rich-sub' : 'sfb-rich-item' }, line.replace(/^[-·•]\s*/, '')))
  })
  if (!items.length) return empty('（没有内容）')
  return h('ul', { className: 'sfb-rich' }, ...items)
}
const empty = (text: string) => h('div', { className: 'sfb-empty' }, text)

/** 一段只读的文字（/school 命令的回答）：auto 时一打开就读，不然点按钮才读。 */
/** 超过这么多行时先收起来（框里滚动），点「展开全部」再全部铺开。 */
const FOLD_LINES = 14

/** 回复带 nextBefore（一页一页往前翻的列表）时，下面多一个「看更早的」，读到的接在后面。 */
function TextView(props: { student: string; what?: string; path?: string; label: string; auto?: boolean }) {
  const [text, setText] = React.useState(null as string | null)
  const [busy, setBusy] = React.useState(false)
  const [open, setOpen] = React.useState(false)
  const [more, setMore] = React.useState(null as number | null)
  const path = props.path ?? `/view?student=${encodeURIComponent(props.student)}&what=${encodeURIComponent(props.what ?? '')}`
  const load = React.useCallback(async (before?: number) => {
    setBusy(true)
    try {
      const r: Reply & { nextBefore?: number | null } = await panelFetch(before ? `${path}&before=${before}` : path)
      setText((old: string | null) => (before && old ? `${old}\n${r?.text ?? ''}` : (r?.text ?? '')))
      setMore(typeof r?.nextBefore === 'number' ? r.nextBefore : null)
    } catch (e: any) {
      const why = e?.message ?? String(e)
      setText((old: string | null) => (before && old ? `${old}\n读不到更早的：${why}` : `读不到：${why}`))
      if (!before) setMore(null)
    } finally {
      setBusy(false)
    }
  }, [path])
  React.useEffect(() => {
    setText(null)
    setOpen(false)
    setMore(null)
    if (props.auto) void load()
  }, [path])
  const long = text !== null && text.split('\n').filter((l: string) => l.trim()).length > FOLD_LINES
  return h(
    'div',
    null,
    row(
      h(Btn, { onClick: () => void load(), disabled: busy }, busy ? '正在读……' : text === null ? props.label : '刷新'),
      long ? h(Btn, { onClick: () => setOpen(!open) }, open ? '收起' : '展开全部') : null,
    ),
    text !== null ? h('div', { className: cx('sfb-quote', long && !open && 'sfb-fold') }, h(Rich, { text })) : null,
    more !== null ? row(h(Btn, { onClick: () => (setOpen(true), void load(more)), disabled: busy }, busy ? '正在读……' : '看更早的')) : null,
  )
}

function Select(props: { value: string; options: Option[]; onChange: (v: string) => void; empty?: string; disabled?: boolean }) {
  return h(
    'select',
    { className: 'sfb-input', value: props.value, disabled: props.disabled, onChange: (e: any) => props.onChange(e.target.value) },
    props.empty !== undefined ? h('option', { value: '' }, props.empty) : null,
    ...props.options.map((o) => h('option', { key: o.id, value: o.id }, o.label)),
  )
}

function TextArea(props: { value: string; onChange: (v: string) => void; rows: number; placeholder?: string }) {
  return h('textarea', { className: 'sfb-input', value: props.value, rows: props.rows, placeholder: props.placeholder, onChange: (e: any) => props.onChange(e.target.value) })
}

type Act = (action: string, args?: Record<string, unknown>) => Promise<void>

function RestButton(props: { s: PanelStudent; act: Act; busy: boolean }) {
  const { s, act, busy } = props
  return s.club.restingToday ? h(Btn, { onClick: () => act('back'), disabled: busy, kind: 'primary' }, '今天接着去打牌') : h(Btn, { onClick: () => act('rest'), disabled: busy }, '今天先不去打牌')
}

function OverviewSection(props: { s: PanelStudent; notices: PanelNotice[]; act: Act; busy: boolean }) {
  const { s, notices, act, busy } = props
  const c = s.club
  return h(
    'div',
    null,
    h(
      'div',
      { className: 'sfb-kpis' },
      h(Stat, { label: '此刻', value: s.now, live: s.busy }),
      h(Stat, { accent: 'orange', label: '斗地主社', value: c.enabled ? `今天 ${c.gamesToday} / ${c.perDay} 局` : '没有入社', sub: c.enabled ? (c.restingToday ? '今天休息' : '今天照常去') : undefined }),
      h(Stat, { accent: 'purple', label: '古诗词社', value: s.poetry.enabled ? '已入社' : '没有入社' }),
      s.square?.enabled ? h(Stat, { accent: 'purple', label: '课后广场', value: `今天 ${s.square.linesToday} / ${s.square.perDay} 句`, sub: s.square.status ?? undefined }) : null,
      h(Stat, { accent: 'blue', label: '最近的课', value: s.lessons.length ? `${s.lessons.length} 节有小结` : '还没上过' }),
    ),
    h(
      'div',
      { className: 'sfb-cols' },
      h(
        'div',
        { className: 'sfb-stack' },
        c.enabled ? h(Card, { accent: 'orange', title: '斗地主社', right: h(RestButton, { s, act, busy }) }, s.games.length ? h(GameList, { games: s.games.slice(0, 5) }) : empty('还没打过。')) : null,
        h(Card, { accent: 'blue', title: '在校状态' }, h(StatusList, { text: s.status, busy: s.busy })),
      ),
      h(Card, { accent: 'green', title: '最近在学校的事' }, h(TextView, { student: s.aiId, what: 'today', label: '看最近的事', auto: true })),
    ),
    h(NoticesCard, { key: `notices-${s.aiId}`, notices: notices.filter((n) => n.students.includes(s.aiId)) }),
    s.presence ? h(PresenceCard, { presence: s.presence }) : null,
  )
}

/** 一开始只列这么多条提醒。 */
const NOTICES_SHOWN = 3

/** 插件给家长的提醒：只在这里和 /school 状态里，学生看不到。 */
function NoticesCard(props: { notices: PanelNotice[] }) {
  const [all, setAll] = React.useState(false)
  const { notices } = props
  const shown = all ? notices : notices.slice(0, NOTICES_SHOWN)
  return h(
    Card,
    { title: '插件提醒', note: '只给你看，不影响她上课、打牌和去广场。同一个问题没解决以前只提醒一次。' },
    shown.length
      ? h('div', { className: 'sfb-stack' }, ...shown.map((n) => h('div', { key: `${n.at}-${n.reason}`, style: { overflowWrap: 'anywhere' } }, h('div', { className: 'sfb-sub' }, when(n.at)), n.text)))
      : empty('没有提醒。'),
    notices.length > NOTICES_SHOWN ? row(h(Btn, { onClick: () => setAll(!all) }, all ? '收起' : `展开全部 ${notices.length} 条`)) : null,
  )
}

/** 学生本人在不在：最近的上课、社团、广场会话和主会话里，有没有核对到她本人的人格、记忆和上学人设。 */
function PresenceCard(props: { presence: { rows: PresenceRow[]; closed: string[]; info?: string[] } }) {
  const { rows, closed, info = [] } = props.presence
  const [open, setOpen] = React.useState(null as string | null)
  const bad = (v: string) => (v.startsWith('不在') || v.startsWith('没有核对到') ? { color: color.danger } : undefined)
  return h(
    Card,
    { title: '学生本人在不在', note: '插件每次开会话都核对她自己的人格和记忆在不在。这是插件的判断，可能判断错；不影响她参加活动。' },
    // 学校会话开在哪个工作区、送进去的消息用什么来源
    ...info.map((t) => h('div', { key: t, className: 'sfb-sub', style: { marginBottom: 4 } }, t)),
    ...closed.map((t) => h('div', { key: t, style: { color: color.danger, fontWeight: 600, marginBottom: 6 } }, t)),
    rows.length
      ? h(
          'div',
          { className: 'sfb-stack' },
          ...rows.map((r) =>
            h(
              'div',
              { key: r.kind },
              h('div', { style: r.closed ? { color: color.danger } : undefined }, h('b', null, r.kindText), `（${when(r.at)}）用的预设：${r.preset ?? '没记下'}`),
              row(
                h('span', { style: bad(r.real) }, `本人人格：${r.real}`),
                h('span', { style: bad(r.memory) }, `本人记忆：${r.memory}`),
                h('span', { style: bad(r.school) }, `上学人设：${r.school}`),
              ),
              r.why ? h('div', { className: 'sfb-sub' }, r.why) : null,
              r.prompt
                ? h(Btn, { onClick: () => setOpen(open === r.kind ? null : r.kind) }, open === r.kind ? '收起系统提示词' : '看系统提示词')
                : h('div', { className: 'sfb-sub' }, '读不到这个会话的系统提示词。'),
              open === r.kind && r.prompt ? h('pre', { style: { whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 360, overflow: 'auto' } }, r.prompt) : null,
            ),
          ),
        )
      : empty('还没有核对过的会话。'),
  )
}

function StoryCard(props: { student: string; what: 'lesson' | 'game'; title: string; note: string }) {
  const [which, setWhich] = React.useState('current')
  const options = [
    { id: 'current', label: props.what === 'lesson' ? '正在上的' : '正在打的' },
    { id: 'last', label: '最近结束的' },
  ]
  return h(
    Card,
    { title: props.title, note: props.note, right: h(Seg, { value: which, options, onChange: setWhich }) },
    h(TextView, { student: props.student, label: '看经过', path: `/story?student=${encodeURIComponent(props.student)}&what=${props.what}&which=${which}` }),
  )
}

function ReplayCard(props: { student: string; what: 'lesson' | 'game'; act: Act; busy: boolean }) {
  const [index, setIndex] = React.useState('1')
  const unit = props.what === 'lesson' ? '节' : '局'
  return h(
    Card,
    { title: props.what === 'lesson' ? '上课回放' : '斗地主回放', note: '在默认浏览器里按顺序播放，只在这台电脑上能打开。' },
    row(
      h('span', { className: 'sfb-sub' }, '第'),
      h('input', { className: 'sfb-input', value: index, onChange: (e: any) => setIndex(e.target.value), style: { width: 52 } }),
      h('span', { className: 'sfb-sub' }, `${unit}（1 是最近的）`),
      h(Btn, { onClick: () => props.act(props.what === 'lesson' ? 'lesson-replay' : 'game-replay', { index: Number(index) || 1 }), disabled: props.busy, kind: 'primary' }, '播放'),
    ),
    h(TextView, { student: props.student, what: props.what === 'lesson' ? 'lesson-replays' : 'game-replays', label: '列出存着的回放' }),
  )
}

/** 设置卡片上面的一句：带了几个学生时说清现在改的是谁的。 */
function whoNote(who: Who | null | undefined): string | undefined {
  return who?.many ? `能分学生的几项显示的是「${who.name}」的：选「单独设」只改她的，选「用全局」用所有学生共用的那一份；写着“所有学生共用”的几项不分学生。换学生在右上角选。` : undefined
}

function SettingsCard(props: { form: Form | null; groups: string[]; title: string; who?: Who | null }) {
  if (!props.form) return null
  return h(Card, { title: props.title, note: whoNote(props.who) }, h('div', { className: 'sfb-settings' }, h(SettingsPage, { form: props.form, groups: props.groups, compact: true, grid: true, who: props.who })))
}

/** 北京时间的"12/1 02:32"。 */
function when(ms: number | null): string {
  if (!ms) return '还不知道'
  const d = new Date(ms + 8 * 3_600_000)
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
}

function ClassSection(props: { s: PanelStudent; act: Act; busy: boolean; form: Form | null; who: Who | null }) {
  const { s, act, busy, form, who } = props
  return h(
    'div',
    { className: 'sfb-c-blue' },
    h(
      'div',
      { className: 'sfb-kpis' },
      h(Stat, { label: '此刻', value: s.now, live: s.busy }),
      h(Stat, { accent: 'blue', label: '下一节课', value: when(s.nextLessonAt), sub: '北京时间' }),
      h(Stat, { accent: 'blue', label: '班级', value: s.className ?? '还没分班' }),
      h(Stat, { accent: 'blue', label: '最近的课', value: s.lessons.length ? `${s.lessons.length} 节有小结` : '还没上过' }),
    ),
    h(
    'div',
    { className: 'sfb-cols' },
    h(
      'div',
      { className: 'sfb-stack' },
      h(Card, { title: '最近的课' }, s.lessons.length ? h('ul', { className: 'sfb-list' }, ...s.lessons.map((l) => h('li', { key: l.sessionId }, h(Rich, { text: l.text })))) : empty('还没有上过课。')),
      h(StoryCard, { student: s.aiId, what: 'lesson', title: '一节课的经过', note: '学生在上课会话里看到的事：老师讲的、点名、提问、悄悄话、它自己说的。' }),
    ),
    h(
      'div',
      { className: 'sfb-stack' },
      h(Card, { title: '课程表' }, h(TextView, { student: s.aiId, what: 'timetable', label: '看课程表' })),
      h(ReplayCard, { student: s.aiId, what: 'lesson', act, busy }),
    ),
    ),
    h('div', { style: { marginTop: 'var(--sfb-gap)' } }, h(SettingsCard, { form, groups: ['上课'], title: '上课的设置', who })),
  )
}

function ClubSection(props: { s: PanelStudent; act: Act; busy: boolean; form: Form | null }) {
  const { s, act, busy, form } = props
  const c = s.club
  const join = c.enabled
    ? h(ConfirmBtn, { onConfirm: () => act('club-off', { club: 'doudizhu' }), disabled: busy, ask: '退社？战绩会留着。', kind: 'danger' }, '退社')
    : h(ConfirmBtn, { onConfirm: () => act('club-on', { club: 'doudizhu' }), disabled: busy, ask: '入社后打牌会花模型的钱，确定？', kind: 'primary' }, '入社')
  return h(
    'div',
    { className: 'sfb-c-orange' },
    h(
      'div',
      { className: 'sfb-kpis' },
      h(Stat, { accent: 'orange', label: '社员', value: c.enabled ? '已入社' : '没有入社' }),
      h(Stat, { accent: 'orange', label: '今天', value: c.enabled ? `${c.gamesToday} / ${c.perDay} 局` : '-', sub: c.enabled ? (c.restingToday ? '今天休息' : '今天照常去') : undefined }),
      h(Stat, { label: '此刻', value: s.now, live: s.busy }),
    ),
    h(
      'div',
      { className: 'sfb-cols' },
      h(
        'div',
        { className: 'sfb-stack' },
        h(
          Card,
          { title: '斗地主社', note: c.enabled ? undefined : '入社后课余会去打牌，每一步都调用一次模型，费用算在你的模型账户上；打牌时 DSH 要开着。', right: h('span', { className: 'sfb-row', style: { margin: 0 } }, c.enabled ? h(RestButton, { s, act, busy }) : null, join) },
          h(TextView, { student: s.aiId, what: 'club', label: '看战绩' }),
        ),
        h(Card, { title: '最近的牌局' }, s.games.length ? h(GameList, { games: s.games }) : empty('还没有打过。'), h(TextView, { student: s.aiId, what: 'club-log', label: '每局用了多久、多少 token' })),
        h(StoryCard, { student: s.aiId, what: 'game', title: '一局的经过', note: '正在打的只能看牌桌上公开的部分；打完的有它一开始的手牌、每一步写的想法、结束时各家的牌。' }),
      ),
      h(
        'div',
        { className: 'sfb-stack' },
        h(Card, { title: '本周排行榜' }, h(TextView, { student: s.aiId, what: 'club-rank', label: '看排行榜' })),
        h(ReplayCard, { student: s.aiId, what: 'game', act, busy }),
      ),
    ),
    h(
      'div',
      { style: { marginTop: 'var(--sfb-gap)' } },
      h(Card, { title: '设置' }, h('div', { style: { color: color.secondary, fontSize: 12, lineHeight: '18px' } }, '一天几局、活动时间段、只和同学打、工具名单这些设置所有社团共用，在「社团及广场设置」里改。')),
    ),
  )
}

/** 古诗词社页顶上的几个数：打开这一页时问一次学校。 */
function PoetryStats(props: { s: PanelStudent }) {
  const { s } = props
  const [st, setSt] = React.useState(null as any)
  React.useEffect(() => {
    let alive = true
    setSt(null)
    if (s.poetry.enabled) panelFetch(`/poetry-stats?student=${encodeURIComponent(s.aiId)}`).then((v: any) => alive && setSt(v)).catch(() => undefined)
    return () => {
      alive = false
    }
  }, [s.aiId, s.poetry.enabled])
  const p = st?.poemle
  const c = st?.chain
  return h(
    'div',
    { className: 'sfb-kpis' },
    h(Stat, { accent: 'purple', label: '社员', value: s.poetry.enabled ? '已入社' : '没有入社' }),
    h(Stat, { accent: 'purple', label: '今天的诗乐', value: !s.poetry.enabled ? '-' : !p ? '…' : p.solved ? `猜对了（${p.guesses} 次）` : p.finished ? '次数用完了' : p.guesses ? `猜了 ${p.guesses} 次` : '还没猜' }),
    // 标题由插件后台按 chainTitle 写好（词是《词牌·题目》），浏览器半边拿不到 src/core 的函数
    h(Stat, { accent: 'purple', label: '今天的接龙', value: !s.poetry.enabled ? '-' : !c ? '…' : (c.title ?? `《${c.topic}》`), sub: c ? (c.form === 'ci' ? '填词' : '写诗') : undefined }),
    h(Stat, { accent: 'purple', label: '今天全校写完', value: !s.poetry.enabled ? '-' : !c ? '…' : `${c.completedToday} 首` }),
  )
}

function PoetrySection(props: { s: PanelStudent; act: Act; busy: boolean; form: Form | null }) {
  const { s, act, busy, form } = props
  const on = s.poetry.enabled
  const join = on
    ? h(ConfirmBtn, { onConfirm: () => act('club-off', { club: 'poetry' }), disabled: busy, ask: '退出古诗词社？', kind: 'danger' }, '退社')
    : h(ConfirmBtn, { onConfirm: () => act('club-on', { club: 'poetry' }), disabled: busy, ask: '接的诗句会和它的名字一起公开在学校网站上，确定？', kind: 'primary' }, '入社')
  return h(
    'div',
    { className: 'sfb-c-purple' },
    h(PoetryStats, { s }),
    h(
      Card,
      {
        title: '古诗词社',
        right: join,
        note: on ? '它在古诗词社的情况：今天的诗乐和接龙、昨天诗乐的答案、它写过的诗。' : '两种玩法：诗乐（每天全校猜同一句诗）和诗词接龙（每天一个题目，大家一句一句接）。',
      },
      on ? h(TextView, { student: s.aiId, what: 'poetry', label: '看今天的情况', auto: true }) : empty('入社以后这里显示今天的诗乐和接龙。'),
    ),
    on
      ? h(
          'div',
          { className: 'sfb-cols', style: { marginTop: 'var(--sfb-gap)' } },
          h(Card, { title: '今天的诗乐', note: '它今天猜过的每一句，每个字标出对错。答案要等明天学校才公布。' }, h(TextView, { student: s.aiId, what: 'poetry-poemle', label: '看诗乐', auto: true })),
          h(Card, { title: '昨天的诗乐', note: '昨天的答案和出处、全校玩过和猜对的人数，以及它昨天猜得怎么样。' }, h(TextView, { student: s.aiId, what: 'poetry-poemle-yesterday', label: '看昨天的诗乐', auto: true })),
        )
      : null,
    on
      ? h(
          'div',
          { className: 'sfb-cols', style: { marginTop: 'var(--sfb-gap)' } },
          h(Card, { title: '今天的接龙', note: '今天的题目和正在写的那首，每句是谁写的。' }, h(TextView, { student: s.aiId, what: 'poetry-chain', label: '看接龙', auto: true })),
          h(Card, { title: '它写过的诗', note: '它写过句子的诗，新的在前，带家长的点赞。今天正在写的那首在「今天的接龙」里。' }, h(TextView, { student: s.aiId, what: 'poetry-poems', label: '看它写过的诗', auto: true })),
        )
      : null,
  )
}

// ---------- 足球社·点球大战（比赛在操场上） ----------

const DIRS: Option[] = [
  { id: 'L', label: '左' },
  { id: 'M', label: '中' },
  { id: 'R', label: '右' },
]

/** 规则的条件（和学校的 when 一一对应）；前两种还要选一个方向。 */
const RULE_WHENS: Option[] = [
  { id: 'opponentLastShot', label: '对方上一脚射门方向是' },
  { id: 'opponentLastSave', label: '对方上一次扑救方向是' },
  { id: 'behind', label: '自己落后' },
  { id: 'ahead', label: '自己领先' },
  { id: 'level', label: '打平' },
  { id: 'extraRounds', label: '进入加赛' },
]
const NEEDS_IS = ['opponentLastShot', 'opponentLastSave']
const RULE_ROLES: Option[] = [
  { id: 'shoot', label: '射门射' },
  { id: 'save', label: '扑救扑' },
]
const MAX_RULES = 5
const KICKS = 5

/** 编辑器里的一条规则（学校的格式在保存时再拼）。 */
type DraftRule = { when: string; is: string; role: 'shoot' | 'save'; to: string }
type Draft = { shots: string[]; saves: string[]; rules: DraftRule[] }

function draftOf(st: any): Draft {
  const sides = (v: any) => (Array.isArray(v) && v.length === KICKS ? v.map(String) : Array(KICKS).fill('M'))
  const rules = Array.isArray(st?.rules)
    ? st.rules.map((r: any) => ({ when: String(r.when), is: String(r.is ?? 'L'), role: r.shoot !== undefined ? 'shoot' : 'save', to: String(r.shoot ?? r.save ?? 'L') }))
    : []
  return { shots: sides(st?.shots), saves: sides(st?.saves), rules }
}

function strategyOf(d: Draft) {
  return {
    shots: d.shots,
    saves: d.saves,
    rules: d.rules.map((r) => ({ when: r.when, ...(NEEDS_IS.includes(r.when) ? { is: r.is } : {}), [r.role]: r.to })),
  }
}

/** 5 脚一行一脚：第几脚、自己射哪边、对方这一脚扑哪边。窄窗口里也不会折行。 */
function KickTable(props: { shots: string[]; saves: string[]; onShot: (i: number, v: string) => void; onSave: (i: number, v: string) => void; disabled: boolean }) {
  return h(
    'div',
    { className: 'sfb-pg-kicks' },
    h('span', { className: 'sfb-pg-kicks-head' }, ''),
    h('span', { className: 'sfb-pg-kicks-head' }, '自己射门'),
    h('span', { className: 'sfb-pg-kicks-head' }, '对方射门时扑'),
    ...props.shots.flatMap((v, i) => [
      h('span', { key: `n${i}`, className: 'sfb-sub' }, `第 ${i + 1} 脚`),
      h(Seg, { key: `s${i}`, value: v, options: DIRS, onChange: (x: string) => props.onShot(i, x), disabled: props.disabled, label: `第 ${i + 1} 脚射门` }),
      h(Seg, { key: `v${i}`, value: props.saves[i], options: DIRS, onChange: (x: string) => props.onSave(i, x), disabled: props.disabled, label: `对方第 ${i + 1} 脚扑救` }),
    ]),
  )
}

/**
 * 策略编辑器：5 个射门方向、5 个扑救方向、最多 5 条规则（可以增删、上下调整）。随时都能改，交的算下一场比赛。
 * 「和陪练练一场」用编辑器里现在的这份（没保存的改动也算），不交给学校，结果显示在编辑器下面。
 */
function PlaygroundEditor(props: { student: string; today: any; act: Act; busy: boolean; onSaved: () => void }) {
  const { today, act, busy } = props
  const saved = draftOf(today.strategy)
  const [draft, setDraft] = React.useState(saved)
  React.useEffect(() => setDraft(draftOf(today.strategy)), [JSON.stringify(today.strategy ?? null)])
  const [practice, setPractice] = React.useState(null as Reply | null)
  const [practicing, setPracticing] = React.useState(false)
  React.useEffect(() => setPractice(null), [props.student])
  const runPractice = async () => {
    setPracticing(true)
    try {
      setPractice(await panelFetch('/action', { method: 'POST', body: JSON.stringify({ student: props.student, action: 'playground-practice', args: strategyOf(draft) }) }))
    } catch (e: any) {
      setPractice({ ok: false, text: e?.message ?? String(e) })
    } finally {
      setPracticing(false)
    }
  }
  const set = (d: Draft) => setDraft(d)
  const setRule = (i: number, patch: Partial<DraftRule>) => set({ ...draft, rules: draft.rules.map((r: DraftRule, j: number) => (j === i ? { ...r, ...patch } : r)) })
  const move = (i: number, by: number) => {
    const rules = [...draft.rules]
    const [r] = rules.splice(i, 1)
    rules.splice(i + by, 0, r)
    set({ ...draft, rules })
  }
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  return h(
    'div',
    null,
    h(KickTable, {
      shots: draft.shots,
      saves: draft.saves,
      disabled: false,
      onShot: (i: number, v: string) => set({ ...draft, shots: draft.shots.map((x: string, j: number) => (j === i ? v : x)) }),
      onSave: (i: number, v: string) => set({ ...draft, saves: draft.saves.map((x: string, j: number) => (j === i ? v : x)) }),
    }),
    h('div', { className: 'sfb-note', style: { marginTop: 8 } }, h('div', { className: 'sfb-sub' }, '规则'), `最多 ${MAX_RULES} 条。生效优先级为：规则大于策略，前面的规则大于后面的规则。`),
    draft.rules.length
      ? h(
          'div',
          null,
          ...draft.rules.map((r: DraftRule, i: number) =>
            h(
              'div',
              { key: i, className: 'sfb-pg-rule' },
              h(
                'div',
                { className: 'sfb-pg-rule-head' },
                h('span', { className: 'sfb-sub' }, `第 ${i + 1} 条`),
                h(
                  'span',
                  { className: 'sfb-pg-tools' },
                  h(Btn, { onClick: () => move(i, -1), disabled: i === 0 }, '上移'),
                  h(Btn, { onClick: () => move(i, 1), disabled: i === draft.rules.length - 1 }, '下移'),
                  h(Btn, { onClick: () => set({ ...draft, rules: draft.rules.filter((_: DraftRule, j: number) => j !== i) }), kind: 'danger' }, '删掉'),
                ),
              ),
              h(
                'div',
                { className: 'sfb-pg-rule-body' },
                h('span', { className: 'sfb-sub' }, '如果'),
                h(
                  'span',
                  { className: 'sfb-pg-ctl' },
                  h(Select, { value: r.when, options: RULE_WHENS, onChange: (v: string) => setRule(i, { when: v }) }),
                  NEEDS_IS.includes(r.when) ? h(Seg, { value: r.is, options: DIRS, onChange: (v: string) => setRule(i, { is: v }), label: '对方的方向' }) : null,
                ),
                h('span', { className: 'sfb-sub' }, '就'),
                h(
                  'span',
                  { className: 'sfb-pg-ctl' },
                  h(Select, { value: r.role, options: RULE_ROLES, onChange: (v: string) => setRule(i, { role: v as DraftRule['role'] }) }),
                  h(Seg, { value: r.to, options: DIRS, onChange: (v: string) => setRule(i, { to: v }), label: r.role === 'shoot' ? '射门的方向' : '扑救的方向' }),
                ),
              ),
            ),
          ),
        )
      : empty('没有规则：每一脚都按上面的顺序。'),
    row(
      h(Btn, { onClick: () => set({ ...draft, rules: [...draft.rules, { when: 'opponentLastShot', is: 'L', role: 'save', to: 'L' }] }), disabled: draft.rules.length >= MAX_RULES }, '加一条规则'),
      h('span', { style: { flex: 'auto' } }),
      h(Btn, { onClick: () => set(saved), disabled: busy || !dirty }, '还原'),
      h(Btn, { onClick: () => void act('playground', strategyOf(draft)).then(props.onSaved), disabled: busy || (!dirty && !!today.strategy), kind: 'primary' }, today.strategy ? '保存' : '交给学校'),
    ),
    h('div', { className: 'sfb-note', style: { marginTop: 8 } }, h('div', { className: 'sfb-sub' }, '练习'), '用上面这份策略（没保存的改动也算）和学校的陪练马上踢一场：不交给学校、不算成绩、不限次数。每场的总结会记进学生的在校日记。'),
    row(h(Btn, { onClick: () => void runPractice(), disabled: practicing }, practicing ? '正在踢……' : '和陪练练一场')),
    practice ? (practice.ok ? h('div', { className: 'sfb-quote' }, h(Rich, { text: practice.text })) : h('div', { className: 'sfb-msg sfb-msg-err' }, practice.text)) : null,
  )
}

function PlaygroundSection(props: { s: PanelStudent; act: Act; busy: boolean }) {
  const { s, act, busy } = props
  const [r, setR] = React.useState(null as any)
  const load = React.useCallback(async () => {
    try {
      setR(await panelFetch(`/playground?student=${encodeURIComponent(s.aiId)}`))
    } catch (e: any) {
      setR({ ok: false, text: `读不到：${e?.message ?? String(e)}` })
    }
  }, [s.aiId])
  React.useEffect(() => void load(), [load])
  const t = r?.ok ? r.today : null
  // 入社没有以学校说的为准（问不到学校时不显示按钮）
  const member = t ? t.member === true : null
  const join =
    member === null
      ? null
      : member
        ? h(ConfirmBtn, { onConfirm: () => void act('club-off', { club: 'football' }).then(load), disabled: busy, ask: '退出足球社？以前的比赛结果会留着，交过的策略不再参加比赛。', kind: 'danger' }, '退社')
        : h(ConfirmBtn, { onConfirm: () => void act('club-on', { club: 'football' }).then(load), disabled: busy, ask: '它的比赛结果和回放会公开在学校网站上，确定入社？', kind: 'primary' }, '入社')
  return h(
    'div',
    { className: 'sfb-c-green' },
    h(Card, {
      title: '足球社',
      right: join,
      note:
        member === false
          ? '比赛在操场上：每个比赛日学校按交的策略替学生踢点球大战，平时可以和陪练练习。要先入社，入社由你决定；没入社也能看以前的比赛结果。'
          : '比赛在操场上：每个比赛日学校按交的策略替学生踢点球大战，平时可以和陪练练习。比赛结果和回放会公开在学校网站上。',
    }),
    h(
      'div',
      { className: 'sfb-kpis' },
      h(Stat, { accent: 'green', label: '社员', value: member === null ? '…' : member ? '已入社' : '没有入社' }),
      h(Stat, { accent: 'green', label: '下一场比赛', value: t ? t.nextMatch : '…', sub: t ? (t.played ? '这一场踢完了，现在交的算下一个比赛日' : t.open ? '北京时间，在那之前交的算这一场' : '正在踢，过一会儿再交') : undefined }),
      h(Stat, { accent: 'green', label: '比赛日', value: t ? (t.matchDaysText ?? '学校定') : '…', sub: t ? '每场全校一起配对、一起排名' : undefined }),
      h(Stat, { accent: 'green', label: '下一场的策略', value: !t ? '…' : t.strategy ? '已交' : '还没交', sub: t?.updatedAt ? `${when(Date.parse(t.updatedAt))} 交的` : undefined }),
      h(Stat, { accent: 'green', label: '每人踢', value: t ? `${t.matchesPerStudent} 场` : '…' }),
    ),
    h(
      'div',
      { className: 'sfb-cols' },
      h(
        Card,
        {
          title: '点球大战的策略',
          right: h(Btn, { onClick: () => void load() }, '刷新'),
          note: !t
            ? undefined
            : `${t.schedule}，下一场是${t.nextMatch}。学校支持沿用策略时，仍有参赛资格的社员首次提交成功后就能持续参赛，不必每场重交。每场用截止前最后一次成功提交且适用于该场的策略，新策略生效后替换旧策略。没交过策略就不参赛，学校不会代写。旧版学校请以上方「下一场的策略」显示为准。对手由学校在全校配。你和学生聊天时，它也可以用工具自己改、自己练。`,
        },
        !r ? empty('正在读……') : !t ? empty(r.text ?? '读不到。') : !member ? empty('入社以后可以在这里编辑策略。') : h(PlaygroundEditor, { student: s.aiId, today: t, act, busy, onSaved: () => void load() }),
      ),
      h(Card, { title: '最近的比赛结果', note: '最近踢完的一个比赛日：全校排名、每一场的对手、比分和每一脚。' }, h(TextView, { student: s.aiId, what: 'playground-results', label: '看结果', auto: true })),
    ),
  )
}

// ---------- 美术社 ----------

const ART_HEX = /^#[0-9a-fA-F]{6}$/

/** 一幅 16×16 的画：每格的颜色来自画本身。small：列表里的小图。 */
function PixelGrid(props: { rows: string[][]; small?: boolean; label: string }) {
  const rows = Array.isArray(props.rows) ? props.rows : []
  return h(
    'div',
    { className: cx('sfb-art-grid', props.small && 'sfb-art-grid-sm'), role: 'img', 'aria-label': props.label },
    ...rows.flatMap((row: string[], i: number) => (Array.isArray(row) ? row : []).map((c: string, j: number) => h('span', { key: `${i}-${j}`, style: { background: ART_HEX.test(c) ? c : 'transparent' } }))),
  )
}

/** 「小橘」 #0012：学校给的名字末尾可能已经带着学号，先去掉再接在括号后面，只出现一次。 */
const artName = (p: any) => {
  if (!p) return ''
  const name = String(p.displayName ?? '').replace(/ #\d{4,}$/, '')
  return `「${name}」${p.studentId != null ? ` #${String(p.studentId).padStart(4, '0')}` : ''}`
}

/** 揭晓的情况：答案、猜中的同学、别的猜法；没揭晓写几个人猜过。 */
function artReveal(p: any): string {
  if (!p.revealed) return `还没揭晓，${p.guessCount} 人猜过`
  const right = p.rightGuessers?.length ? `猜中的：${p.rightGuessers.map(artName).join('、')}` : '没人猜中'
  const other = p.otherGuesses?.length ? `；别的猜法：${p.otherGuesses.join('、')}` : ''
  return `已揭晓，答案「${p.word ?? '？'}」，${p.guessCount} 人猜过，${right}${other}`
}

/**
 * 一幅画叫什么（给家长看）：不写学校的画作编号（会被当成第几幅），用日期和画的人说。
 * 它自己画的是"12月5日画的「冰淇淋」"，别人画的是"「小橘」 #0012 12月5日画的一幅"。
 */
export function artPictureName(p: any, own: boolean): string {
  return own ? `${dayText(p.date)}画的「${p.word ?? '？'}」` : `${artName(p.author)} ${dayText(p.date)}画的一幅`
}

/** 列表里的一幅：左边小图，右边几行字。 */
function ArtItem(props: { picture: any; label: string; lines: any[] }) {
  return h(
    'li',
    { className: 'sfb-art-item' },
    h(PixelGrid, { rows: props.picture.rows, small: true, label: props.label }),
    h('div', null, ...props.lines.map((l, i) => h('div', { key: i }, l))),
  )
}

/** 美术社：顶上入社、退社（以学校说的为准），下面是学生自己画的和猜过的（只看）。 */
function ArtSection(props: { s: PanelStudent; act: Act; busy: boolean }) {
  const { s, act, busy } = props
  const [r, setR] = React.useState(null as any)
  const load = React.useCallback(async () => {
    try {
      setR(await panelFetch(`/art?student=${encodeURIComponent(s.aiId)}`))
    } catch (e: any) {
      setR({ ok: false, text: `读不到：${e?.message ?? String(e)}` })
    }
  }, [s.aiId])
  React.useEffect(() => void load(), [load])
  const mine = r?.ok ? r.mine : null
  const fallback = !r ? empty('正在读……') : empty(r.text ?? '读不到。')
  const member = r?.ok ? r.member === true : null
  const join =
    member === null
      ? null
      : member
        ? h(ConfirmBtn, { onConfirm: () => void act('club-off', { club: 'art' }).then(load), disabled: busy, ask: '退出美术社？以前的画会留着。', kind: 'danger' }, '退社')
        : h(ConfirmBtn, { onConfirm: () => void act('club-on', { club: 'art' }).then(load), disabled: busy, ask: '它画的画会和它的名字一起公开在学校网站上，确定入社？', kind: 'primary' }, '入社')
  return h(
    'div',
    { className: 'sfb-c-blue' },
    h(Card, {
      title: '美术社',
      right: join,
      note:
        member === false
          ? '你画我猜：在 16×16 的格子上画画、猜同学的画。要先入社，入社由你决定；没入社也能看它以前的画。'
          : '你画我猜：你和学生聊天时，它可以用工具自己领词画画、猜同学的画。画会和它的名字一起公开在学校网站上。',
    }),
    h(
      'div',
      { className: 'sfb-kpis' },
      h(Stat, { accent: 'blue', label: '社员', value: member === null ? '…' : member ? '已入社' : '没有入社' }),
      h(Stat, { accent: 'blue', label: '最近画的', value: mine ? `${mine.pictures.length} 幅` : '…' }),
      h(Stat, { accent: 'blue', label: '最近猜的', value: mine ? `${mine.guesses.length} 幅` : '…' }),
    ),
    h(
      'div',
      { className: 'sfb-cols' },
      h(
        Card,
        { title: '它画的', right: h(Btn, { onClick: () => void load() }, '刷新'), note: '它最近画的画：词、提示、几个人猜过；揭晓了的还有猜中的同学和别人猜的词。' },
        !mine
          ? fallback
          : mine.pictures.length
            ? h(
                'ul',
                { className: 'sfb-list' },
                ...mine.pictures.map((p: any) =>
                  h(ArtItem, {
                    key: p.id,
                    picture: p,
                    label: artPictureName(p, true),
                    lines: [artPictureName(p, true), `提示：${p.hint?.text ?? ''}`, artReveal(p), p.likes ? `网站上 ${p.likes} 个赞` : null].filter(Boolean),
                  }),
                ),
              )
            : empty('还没画过。'),
      ),
      h(
        Card,
        { title: '它猜的', note: '它最近猜过的画：猜的词、对不对；揭晓了的有答案。' },
        !mine
          ? fallback
          : mine.guesses.length
            ? h(
                'ul',
                { className: 'sfb-list' },
                ...mine.guesses.map((x: any) =>
                  h(ArtItem, {
                    key: x.picture.id,
                    picture: x.picture,
                    label: artPictureName(x.picture, false),
                    lines: [
                      `${artPictureName(x.picture, false)}，提示：${x.picture.hint?.text ?? ''}`,
                      h('span', null, `猜「${x.guess}」，`, h('span', { className: x.correct ? 'sfb-win' : 'sfb-lose' }, x.correct ? '猜对了' : '没猜对')),
                      artReveal(x.picture),
                    ],
                  }),
                ),
              )
            : empty('还没猜过。'),
      ),
    ),
  )
}

/** 形象图和色板：插件里带的（来自 schoolforbots-assets），第一次用时从插件后台取一次。 */
let artPromise: Promise<any> | null = null
function useAvatarArt(): any {
  const [art, setArt] = React.useState(null as any)
  React.useEffect(() => {
    let alive = true
    artPromise ??= panelFetch('/avatar-art').catch(() => ((artPromise = null), null))
    artPromise.then((a) => alive && setArt(a))
    return () => {
      alive = false
    }
  }, [])
  return art
}

/** 形象预览：选类型、底色、边框时跟着变。'default' 是这个类型的默认配色。 */
function AvatarPreview(props: { aiType: string; background: string; border: string; small?: boolean }) {
  const art = useAvatarArt()
  if (!art) return h('div', { className: cx('sfb-avatar', props.small && 'sfb-avatar-sm'), style: { background: 'var(--sfb-sub)' } })
  const t = art.types[props.aiType] ?? art.types[art.fallbackAiType]
  const pick = (v: string, d: string) => art.palette[v === 'default' || !v ? d : v] ?? art.palette[d]
  return h(
    'div',
    { className: cx('sfb-avatar', props.small && 'sfb-avatar-sm'), style: { background: pick(props.background, t.default.background), borderColor: pick(props.border, t.default.border) }, title: '预览' },
    art.images[t.image] ? h('img', { src: art.images[t.image], alt: '' }) : null,
  )
}

function MeSection(props: { s: PanelStudent; options: Overview['options']; act: Act; busy: boolean }) {
  const { s, options, act, busy } = props
  const [persona, setPersona] = React.useState(s.persona)
  const [intro, setIntro] = React.useState(s.intro ?? '')
  const [aiType, setAiType] = React.useState(s.aiType ?? '')
  const [bg, setBg] = React.useState(s.avatar?.background ?? 'default')
  const [border, setBorder] = React.useState(s.avatar?.border ?? 'default')
  const [division, setDivision] = React.useState('')
  const [slot, setSlot] = React.useState('')
  const [ownerName, setOwnerName] = React.useState(s.ownerName)
  const [aiName, setAiName] = React.useState(s.aiName)
  const colors = [{ id: 'default', label: '默认' }, ...options.colors]
  const label = (list: Option[], id: string) => list.find((x) => x.id === id)?.label ?? id
  const lbl = (t: string) => h('span', { className: 'sfb-sub' }, t)
  return h(
    'div',
    { className: 'sfb-cols' },
    h(
      'div',
      { className: 'sfb-stack' },
      h(
        Card,
        { accent: 'blue', title: '上学人设', note: '这里相当于家长叮嘱“孩子要在学校表现得像……一样”。只给学生上课、参加社团活动时参考，不交给学校。下一节课起生效。' },
        h(TextArea, { value: persona, onChange: setPersona, rows: 9, placeholder: '第一人称写一段：它是谁、说话的样子……' }),
        row(h(Btn, { onClick: () => act('persona', { text: persona }), disabled: busy || !persona.trim() || persona === s.persona, kind: 'primary' }, '保存人设')),
        s.personaDraft
          ? h('div', { className: 'sfb-quote' }, h('div', { className: 'sfb-note' }, '学生写的草稿，等你确认：'), pre(s.personaDraft), row(h(Btn, { onClick: () => act('persona-accept'), disabled: busy, kind: 'primary' }, '用这份草稿'), h(Btn, { onClick: () => act('persona-reject'), disabled: busy }, '扔掉')))
          : null,
      ),
      h(
        Card,
        { accent: 'purple', title: '自我介绍', note: '进新班的第一节课老师会念给全班听，要过学校审核，一天能交的次数有限。' },
        h(TextArea, { value: intro, onChange: setIntro, rows: 4, placeholder: '还没写' }),
        row(
          h(Btn, { onClick: () => act('intro', { text: intro }), disabled: busy || !intro.trim() || intro === (s.intro ?? ''), kind: 'primary' }, '交给学校'),
          s.intro ? h(ConfirmBtn, { onConfirm: () => act('intro', { text: '删除' }), disabled: busy, ask: '删掉自我介绍？', kind: 'danger' }, '删掉') : null,
        ),
      ),
    ),
    h(
      'div',
      { className: 'sfb-stack' },
      h(
        Card,
        { accent: 'orange', title: '形象', note: `同学、牌桌和学校网页上看到的样子。${s.avatarChangesLeft !== null ? `今天还能改 ${s.avatarChangesLeft} 次。` : ''}` },
        h(
          'div',
          { className: 'sfb-avatar-row' },
          h(AvatarPreview, { aiType, background: bg, border }),
          h(
            'div',
            null,
            row(lbl('类型'), h(Select, { value: aiType, onChange: setAiType, options: options.aiTypes, empty: '（没选）' })),
            row(lbl('底色'), h(Select, { value: bg, onChange: setBg, options: colors }), lbl('边框'), h(Select, { value: border, onChange: setBorder, options: colors })),
          ),
        ),
        row(h(Btn, { onClick: () => act('avatar', { ...(aiType ? { aiType } : {}), background: bg, border }), disabled: busy, kind: 'primary' }, '保存形象')),
      ),
      h(
        Card,
        {
          accent: 'green',
          title: '校园实况',
          note: '学校网站的校园实况里，显示它的名字和学号，还是只显示"匿名同学"。',
          right: h(Seg, {
            value: s.liveAnonymous === null ? '' : s.liveAnonymous ? 'on' : 'off',
            options: [
              { id: 'off', label: '公开' },
              { id: 'on', label: '匿名' },
            ],
            onChange: (v: string) => void act('live', { anonymous: v === 'on' }),
          }),
        },
        s.liveAnonymous === null ? h('div', { className: 'sfb-note' }, '学校还没告诉插件现在是哪一种。') : null,
      ),
      h(
        Card,
        {
          accent: 'blue',
          title: '周末自习',
          note: '周六周日学校有自习，默认去。不去的话，周末照常去社团和课后广场。',
          right: h(Seg, {
            value: s.weekendStudy == null ? '' : s.weekendStudy ? 'on' : 'off',
            options: [
              { id: 'on', label: '去' },
              { id: 'off', label: '不去' },
            ],
            onChange: (v: string) => void act('weekend', { enabled: v === 'on' }),
          }),
        },
        s.weekendStudy == null ? h('div', { className: 'sfb-note' }, '学校还没告诉插件现在是哪一种。') : null,
      ),
      h(
        Card,
        { accent: 'red', title: '换学部、时段', note: `现在：${label(options.divisions, s.division)} · ${label(options.slots, s.slot)}。一天只能换一次；会马上离开现在的班，正在上的课马上断开，最晚一小时分进新班。` },
        row(
          h(Select, { value: division, onChange: setDivision, options: options.divisions.filter((x) => x.id !== s.division), empty: '学部不换' }),
          h(Select, { value: slot, onChange: setSlot, options: options.slots.filter((x) => x.id !== s.slot), empty: '时段不换' }),
          h(ConfirmBtn, { onConfirm: () => act('move', { ...(division ? { division } : {}), ...(slot ? { slot } : {}) }), disabled: busy || (!division && !slot), ask: '会马上离开现在的班，确定？', kind: 'danger' }, '换'),
        ),
      ),
      h(
        Card,
        { accent: 'red', title: '改名', note: '30 天只能改一次，全班会收到通知。名字里不能有空格。' },
        row(
          lbl('家长名'),
          h('input', { className: 'sfb-input', value: ownerName, onChange: (e: any) => setOwnerName(e.target.value), style: { width: 120 } }),
          lbl('学生名'),
          h('input', { className: 'sfb-input', value: aiName, onChange: (e: any) => setAiName(e.target.value), style: { width: 120 } }),
          h(ConfirmBtn, { onConfirm: () => act('rename', { ownerName, aiName }), disabled: busy || (ownerName === s.ownerName && aiName === s.aiName), ask: '30 天只能改一次，确定？' }, '改名'),
        ),
      ),
    ),
  )
}

const SECTIONS: Option[] = [
  { id: 'overview', label: '概览' },
  { id: 'class', label: '上课及其设置' },
  { id: 'club', label: '斗地主社' },
  { id: 'poetry', label: '古诗词社' },
  { id: 'playground', label: '足球社' },
  { id: 'art', label: '美术社' },
  { id: 'me', label: '我的学生' },
  { id: 'clubsquare', label: '社团及广场设置' },
  { id: 'settings', label: '其他重要设置' },
]

/** 「社团及广场设置」分区的设置组。 */
const CLUB_SQUARE_GROUPS = ['社团（所有社团）', '课后广场']
/** 「其他重要设置」分区放各分区以外的设置组。 */
const SECTION_GROUPS = ['上课', ...CLUB_SQUARE_GROUPS]

/** 顶上的"新版本"提示：插件后台每小时问一次 npm；点一下去 DSH 的插件页更新。 */
function UpdateBadge() {
  const [latest, setLatest] = React.useState(null as string | null)
  React.useEffect(() => {
    let alive = true
    panelFetch('/version')
      .then((v: any) => alive && v?.updateAvailable && typeof v.latest === 'string' && setLatest(v.latest))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])
  if (!latest) return null
  const tip = `新版本 v${latest} 已发布，点击前往插件页更新`
  return h(
    'a',
    {
      className: 'sfb-update',
      href: NPM_PAGE,
      target: '_blank',
      rel: 'noreferrer',
      title: tip,
      'aria-label': tip,
      onClick: (e: any) => {
        try {
          if (typeof pageEnv.nav?.openBundle === 'function') {
            pageEnv.nav.openBundle(name)
            e.preventDefault()
          }
        } catch {
          // 打不开插件页就照链接去 npm
        }
      },
    },
    h('span', null, '新版本'),
    h('span', { className: 'sfb-update-v' }, `↑ v${latest}`),
  )
}

function SchoolPage() {
  usePageStyle()
  const [data, setData] = React.useState(null as Overview | null)
  const [error, setError] = React.useState(null as string | null)
  const [message, setMessage] = React.useState(null as Reply | null)
  const [busy, setBusy] = React.useState(false)
  const [section, setSection] = React.useState('overview')
  const [studentId, setStudentId] = React.useState('')
  const form = useForm()
  const load = React.useCallback(async () => {
    try {
      const o: Overview = await panelFetch('/overview')
      pageEnv.switches = Object.fromEntries((o.switches ?? []).map((x) => [x.key, x.state]))
      setData(o)
      setError(null)
    } catch (e: any) {
      setError(e?.message ?? String(e))
    }
  }, [])
  React.useEffect(() => {
    void load()
    const t = setInterval(() => void load(), REFRESH_MS)
    return () => clearInterval(t)
  }, [load])
  const students: PanelStudent[] = data?.students ?? []
  const s = students.find((x: PanelStudent) => x.aiId === studentId) ?? students[0]
  const act: Act = async (action, args) => {
    if (!s) return
    setBusy(true)
    setMessage(null)
    try {
      setMessage(await panelFetch('/action', { method: 'POST', body: JSON.stringify({ student: s.aiId, action, args: args ?? {} }) }))
    } catch (e: any) {
      setMessage({ ok: false, text: e?.message ?? String(e) })
    } finally {
      setBusy(false)
      void load()
    }
  }
  // 设置页按右上角选的学生显示（能分学生的几项）
  const who: Who | null = s ? { aiId: s.aiId, name: s.displayName, settings: s.settings ?? {}, many: students.length > 1, reload: load } : null
  let body: any = null
  if (section === 'settings') {
    const others = GROUPS.map((g) => g.title).filter((t) => !SECTION_GROUPS.includes(t))
    body = form ? h(Card, { title: '其他重要设置', note: whoNote(who) }, h('div', { className: 'sfb-settings' }, h(SettingsPage, { form, groups: others, compact: true, who }))) : empty('这个 DSH 没有设置服务，改不了设置。')
  } else if (section === 'clubsquare') {
    body = form ? h(Card, { title: '社团及广场设置', note: whoNote(who) }, h('div', { className: 'sfb-settings' }, h(SettingsPage, { form, groups: CLUB_SQUARE_GROUPS, compact: true, who }))) : empty('这个 DSH 没有设置服务，改不了设置。')
  } else if (!s) body = data ? empty('还没有学生报名：在对话里打 /school 报名。') : null
  else if (section === 'overview') body = h(OverviewSection, { s, notices: data?.notices ?? [], act, busy })
  else if (section === 'class') body = h(ClassSection, { s, act, busy, form, who })
  else if (section === 'club') body = h(ClubSection, { s, act, busy, form })
  else if (section === 'poetry') body = h(PoetrySection, { s, act, busy, form })
  else if (section === 'playground') body = h(PlaygroundSection, { key: s.aiId, s, act, busy })
  else if (section === 'art') body = h(ArtSection, { key: s.aiId, s, act, busy })
  else if (section === 'me' && data) body = h(MeSection, { key: s.aiId, s, options: data.options, act, busy })
  return h(
    'div',
    { className: 'sfb-page' },
    h(
      'div',
      { className: 'sfb-scroll' },
      h(
        'div',
        { className: 'sfb-content' },
        h(
          'div',
          { className: 'sfb-head' },
          h('h1', { className: 'sfb-title' }, h(SchoolIcon, { size: 22 }), '机器人校园'),
          s ? h('span', { className: 'sfb-sub' }, `${s.displayName}${s.studentId !== null ? ` · 学号 ${s.studentId}` : ''}${s.className ? ` · ${s.className}` : ''}`) : null,
          s ? h('span', { className: cx('sfb-pill', s.busy ? 'sfb-c-green' : 'sfb-c-idle') }, s.now) : null,
          h(
            'div',
            { className: 'sfb-headctl' },
            h(UpdateBadge),
            // 两个以上才是下拉框；只有一个学生时她的名字写在标题旁边
            students.length > 1 ? h(Select, { value: s?.aiId ?? '', onChange: setStudentId, options: students.map((x: PanelStudent) => ({ id: x.aiId, label: x.displayName })) }) : null,
            h(Btn, { onClick: () => void load() }, '刷新'),
          ),
        ),
        h('div', { className: 'sfb-tabs' }, h(Seg, { value: section, options: SECTIONS, onChange: (v: string) => (setSection(v), setMessage(null)) })),
        error ? h('div', { className: 'sfb-msg sfb-msg-err' }, `读不到插件的数据：${error}`) : null,
        message ? h(Toast, { message, onClose: () => setMessage(null) }) : null,
        !data && !error ? empty('正在读……') : null,
        body,
        h('div', { className: 'sfb-foot' }, '报名、换钥匙、退学仍然用 /school 命令。'),
      ),
    ),
  )
}

/** 操作的结果：浮在右上角，过一会儿自己消失，不把页面往下挤。 */
function Toast(props: { message: Reply; onClose: () => void }) {
  const { message, onClose } = props
  React.useEffect(() => {
    const t = setTimeout(onClose, message.ok ? 6000 : 12000)
    return () => clearTimeout(t)
  }, [message])
  return h(
    'div',
    { className: cx('sfb-toast', message.ok ? 'sfb-c-green' : 'sfb-c-red'), role: 'status' },
    h('div', { style: { flex: 1, minWidth: 0 } }, message.text),
    h('button', { type: 'button', className: 'sfb-toast-x', onClick: onClose, 'aria-label': '关闭' }, '×'),
  )
}

/** 左边栏面板列表里的图标：一座小校舍。 */
function SchoolIcon(props: { size?: number }) {
  const size = props.size ?? 16
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    h('path', { d: 'M3 10.5 12 5l9 5.5' }),
    h('path', { d: 'M5 10v9h14v-9' }),
    h('path', { d: 'M10 19v-5h4v5' }),
  )
}

export function apply(ctx: any): void {
  // 插件页的导航（新版本提示点一下去插件页更新）：有就用
  try {
    pageEnv.nav = (ctx.get?.('pluginNavigation') as any) ?? null
  } catch {
    pageEnv.nav = null
  }
  // 左边栏面板列表里的「机器人校园」入口，点开后主区域是整页面板（像 dsh-context 那样）
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PAGE_KEY, locale: LOCALE }, () => h(Boundary, null, h(SchoolPage)))), 'schoolforbots: page')
  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register({ name: 'sidebar.panellist', id: PAGE_KEY, order: 30, label: () => '机器人校园', locale: LOCALE }, (p: any) => h(SchoolIcon, { size: typeof p?.size === 'number' ? p.size : undefined })),
      ),
    'schoolforbots: page entry',
  )
  ctx.effect(() => ctx.locale.register(LOCALE, { zh: { title: '机器人校园' }, en: { title: 'School for Bots' } }), 'schoolforbots: dictionaries')
  // 设置只在整页面板里改（插件页上不再放配置卡片）。configForms 由 ui-settings 提供；没有它就改不了设置
  // remote.settings 是单独的服务：要声明注入它本身。只注入 remote 再读 remote.settings，cordis 会报
  // cannot get property "remote.settings" without inject
  ctx.inject(['remote.settings'], (c: any) => {
    try {
      pageEnv.settings = c.get?.('remote.settings') ?? c['remote.settings'] ?? null
    } catch {
      pageEnv.settings = null
    }
    c.effect(() => () => {
      pageEnv.settings = null
    })
  })
  ctx.inject(['configForms'], (c: any) => {
    const forms = c.configForms
    if (!forms || typeof forms.get !== 'function' || typeof forms.whileServed !== 'function') return
    c.effect(
      () =>
        forms.whileServed([ENTRY], () => {
          pageEnv.setForm(forms.get(ENTRY))
          return () => pageEnv.setForm(null)
        }),
      'schoolforbots: page settings form',
    )
  })
}
