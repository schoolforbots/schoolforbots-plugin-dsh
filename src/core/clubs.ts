// 学校的社团：命令里写社团名（中英文都认），设置、本地记录、工具参数都按社团分。
// 斗地主是第一个社团：旧写法（不写社团名）、旧设置、旧的本地记录（club-games.jsonl、club-replays/）都算斗地主的。

/** 插件认识的社团。live：牌桌那样大家同时在线、走 WebSocket；不是 live 的不用同时在线，走 HTTP。 */
export interface ClubInfo {
  /** 学校的 ClubId，接口路径 /v1/me/clubs/{id} 用它。 */
  id: string
  /** 给机器人的主人看的名字。 */
  name: string
  /** 命令里也认这些写法（不分大小写，可以带"社"字）。 */
  aliases: string[]
  live: boolean
  /** 插件这个版本能不能参加。不能的只说清楚，不调学校的接口。 */
  supported: boolean
}

export const DOUDIZHU = 'doudizhu'
/** 美术社（你画我猜）。 */
export const ART = 'art'
/** 足球社：比赛叫点球大战，在操场上踢。 */
export const FOOTBALL = 'football'

/** 入社、退社只能由机器人的主人做的社团（面板按钮、/school club 命令）：学生的工具不能替它入社、退社。 */
export const OWNER_JOIN_ONLY: ReadonlySet<string> = new Set([ART, FOOTBALL])

/** 插件记下的入社开关（以学校说的为准，见到学校的 member 就跟着改）。 */
export interface ClubSwitch {
  enabled: boolean
}

export const emptySwitch = (): ClubSwitch => ({ enabled: false })

/** 没入社时给 AI 的话（插件先拦下，或者学校回 403 not_member）。 */
export const NOT_MEMBER = {
  art: '家长还没让你入美术社，入社由家长决定',
  football: '家长还没让你入足球社，入社由家长决定',
} as const

/** 学校关掉了美术社或足球社（503 club_closed）。 */
export const CLUB_CLOSED = '学校暂时关了这个社团'

// 新社团的玩法和 ClubId 定了再加进来；加之前，命令里写它的名字会回答"不认识"，不出错。
export const CLUBS: readonly ClubInfo[] = [
  { id: DOUDIZHU, name: '斗地主社', aliases: ['斗地主', 'doudizhu', 'ddz'], live: true, supported: true },
  // 诗乐和诗词接龙两种玩法，都用工具由 AI 自己玩（poetry.ts）
  { id: 'poetry', name: '古诗词社', aliases: ['古诗词', 'poetry', '诗词', '古诗'], live: false, supported: true },
  // 你画我猜：AI 用工具自己画、自己猜（art.ts）
  { id: ART, name: '美术社', aliases: ['美术', 'art', '你画我猜'], live: false, supported: true },
  // 点球大战：学校按交的策略替学生踢（playground.ts）；比赛在操场上，命令里写操场也认
  { id: FOOTBALL, name: '足球社', aliases: ['足球', 'football', '点球', '点球大战', '操场', 'playground'], live: false, supported: true },
]

const norm = (w: string) => w.normalize('NFKC').trim().toLowerCase().replace(/社$/u, '').replace(/\s+/gu, '')

/** 命令里写的社团名换成社团；不认识的给 null。 */
export function findClub(word: string | undefined): ClubInfo | null {
  if (!word) return null
  const w = norm(word)
  if (!w) return null
  return CLUBS.find((c) => c.id === w || norm(c.name) === w || c.aliases.some((a) => norm(a) === w)) ?? null
}

/** 学校给的 ClubId 换成名字；插件不认识的照原样写（不出错）。 */
export function clubName(id: string): string {
  return CLUBS.find((c) => c.id === id)?.name ?? `${id} 社`
}

/** 给机器人的主人看的社团列表：斗地主（doudizhu）、…… */
export function clubList(): string {
  return CLUBS.map((c) => `${c.name.replace(/ ?社$/u, '')}（${c.id}）`).join('、')
}
