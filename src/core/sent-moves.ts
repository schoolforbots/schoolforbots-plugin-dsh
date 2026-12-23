// 她在牌桌上的每一手是谁交的：她自己，还是插件替她按规则出的。学校的事件里两种看起来一样，只有插件自己知道。
//
// 发出去之前先存盘：刚发就断线、重启、被强制结束，回来以后学校补发这一手时还认得出来。
// - 学校没收下的（回了错，或者重新连上以后还在问这一手）撤掉。没等到确认的留着，以学校的记录为准。
// - 从哪一手开始记也存着：那以后的一手如果查不到是谁交的，就是不能确定；那以前的（旧版本打的）不猜。
// 只记哪一局、哪一手、谁交的，不记牌，也不记同学。

/** late：她答了，但没有送到学校，时间也不够再问她，插件替她出的。 */
export type Mover = 'self' | 'plugin' | 'late'

export interface SentGame {
  gameId: number
  /** 从第几手开始记的。 */
  from: number
  /** 第几手：谁交的。 */
  moves: Record<string, Mover>
}

export interface SentStore {
  load(): SentGame[] | undefined
  save(games: SentGame[]): void
}

/** 留最近几局：重新连上以后，学校可能补发前一两局的事件。 */
const KEEP_GAMES = 3

export class SentMoves {
  constructor(private readonly store: SentStore) {}

  private games(): SentGame[] {
    const list = this.store.load()
    return Array.isArray(list) ? list.filter((g) => g && typeof g.gameId === 'number' && typeof g.from === 'number' && !!g.moves && typeof g.moves === 'object') : []
  }

  private save(g: SentGame): void {
    this.store.save([...this.games().filter((x) => x.gameId !== g.gameId), g].slice(-KEEP_GAMES))
  }

  /** 亲眼看到发牌了：这一局从头记。 */
  start(gameId: number): void {
    if (!this.games().some((g) => g.gameId === gameId)) this.save({ gameId, from: 0, moves: {} })
  }

  /** 马上要发出去了。 */
  put(gameId: number, turn: number, by: Mover): void {
    const g = this.games().find((x) => x.gameId === gameId) ?? { gameId, from: turn, moves: {} }
    this.save({ ...g, moves: { ...g.moves, [turn]: by } })
  }

  /** 学校没收下。 */
  drop(gameId: number, turn: number): void {
    const g = this.games().find((x) => x.gameId === gameId)
    if (!g || !(turn in g.moves)) return
    const { [turn]: _gone, ...moves } = g.moves
    this.save({ ...g, moves })
  }

  /** 这一手是谁交的：unsure 是该有记录却没有；null 是那时还没开始记。 */
  who(gameId: number, turn: number): Mover | 'unsure' | null {
    const g = this.games().find((x) => x.gameId === gameId)
    if (!g || turn < g.from) return null
    return g.moves[turn] ?? 'unsure'
  }
}

/** 只记在内存里的。 */
export function memoryStore(): SentStore {
  let games: SentGame[] = []
  return { load: () => games, save: (x) => void (games = x) }
}

/** 学校替她出的几种（陪练自己出的 bot 不算）。 */
export const bySchool = (auto: string | null): boolean => auto === 'timeout' || auto === 'trustee' || auto === 'closing'
