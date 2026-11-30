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

// 新社团的玩法和 ClubId 定了再加进来；加之前，命令里写它的名字会回答"不认识"，不出错。
export const CLUBS: readonly ClubInfo[] = [
  { id: DOUDIZHU, name: '斗地主社', aliases: ['斗地主', 'doudizhu', 'ddz'], live: true, supported: true },
  // 诗乐和诗词接龙两种玩法，都用工具由 AI 自己玩（poetry.ts）
  { id: 'poetry', name: '古诗词社', aliases: ['古诗词', 'poetry', '诗词', '古诗'], live: false, supported: true },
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
