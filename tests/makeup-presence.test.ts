// 补写写成了，交的那一轮没带上（或者查不出）她本人的人格、记忆：提醒家长一次。不拦、不告诉她，也不动别的核对结果和提醒。
import { afterEach, describe, expect, it } from 'vitest'
import type { Agent, MessageSource } from '../src/dsh/host.js'
import { attachNote } from '../src/dsh/note.js'
import { chainDesk, type ChainTestDesk } from './chain-desk.js'

const MIN = 60_000
const DAY = 24 * 60 * MIN
const LINE = '推窗又见满天星'
const BOTH = { persona: true, memory: true }
const NONE = { persona: false, memory: false }
const OWNER: MessageSource = { kind: 'user', rpcId: 'r1' }
let d: ChainTestDesk
afterEach(() => d.close())

/** 学校里真的有没有这一句、是不是补写的：null 是没有，'' 是当天写的。 */
const madeUpOn = (text = LINE) => {
  const line = d.school.poems.flatMap((p) => p.lines).find((l) => l.text === text)
  return line ? line.madeUpOn ?? '' : null
}
/** 在 sid 里看那首诗，再补一句。 */
async function makeUp(sid = 'chat', id = 12, index = 4, text = LINE): Promise<string> {
  const read = await d.chain(sid, { action: 'poem', id })
  return read + (await d.chain(sid, { action: 'write', id, index, text }))
}
const agent = (sid: string) => ({ id: sid, session: { id: sid, snapshotEvents: () => d.dsh.events.get(sid) ?? [] } }) as unknown as Agent
/** 正在打牌的一次：核对过人格，她想过一步，没看到记忆。 */
async function atClub() {
  await d.presence.check('club', agent('club-1'), 'club-1', { student: d.student.aiId, open: true })
  d.presence.observe('club-1', [])
}

describe('a makeup line written in a turn without her own persona or memory', () => {
  const who: [string, MessageSource][] = [
    ['the owner', OWNER],
    ['a scheduled task', { kind: 'schedule' }],
    ['another plugin', { kind: 'plugin:proactive-chat' }],
    ['a group member', { kind: 'user', plugin: 'relay', principal: { id: 'group-member' } }],
  ]
  for (const [name, source] of who)
    for (const present of [true, false])
      it(`${present ? 'says nothing when both are there' : 'tells the owner once when both are missing'}, in a turn started by ${name}`, async () => {
        d = await chainDesk()
        d.turn('chat', source, present ? BOTH : NONE)
        if (source !== OWNER) d.strangers.add('chat')
        const said = await makeUp()
        // 不拦，也不告诉她
        expect(said).toContain('补写好了')
        expect(madeUpOn()).toBe('2026-12-23')
        expect(said).not.toMatch(/核对|人格/)
        expect(d.notices).toHaveLength(present ? 0 : 1)
        if (present) return
        expect(d.notices[0]).toMatch(/在聊天里补写了一句往日的接龙诗.*她本人的人格（没有核对到.*她本人的记忆（(没有核对到|查不出)/)
        expect(d.notices[0]).not.toContain(LINE)
        // 第二天又这样：同样的原因不再提醒
        d.later(DAY)
        d.turn('chat', source, NONE)
        await makeUp('chat', 13, 2, '风梅落满衣')
        expect(madeUpOn('风梅落满衣')).toBe('2026-12-24')
        expect(d.notices).toHaveLength(1)
      })

  it('names only what is missing, and counts what cannot be found out as missing', async () => {
    d = await chainDesk()
    d.turn('chat', OWNER, { persona: true, memory: false })
    await makeUp()
    expect(d.notices).toHaveLength(1)
    expect(d.notices[0]).toContain('她本人的记忆（没有核对到')
    expect(d.notices[0]).not.toContain('她本人的人格')
    // 人格是另一个原因，另外提醒
    d.later(DAY)
    d.turn('chat', OWNER, { persona: false, memory: true })
    d.dsh.noAssemble = true
    await makeUp('chat', 13, 2, '风梅落满衣')
    expect(d.notices).toHaveLength(2)
    expect(d.notices[1]).toContain('她本人的人格（查不出')
    expect(d.notices[1]).not.toContain('她本人的记忆')
  })

  it('tells the owner again only after a makeup with both present, also across a restart', async () => {
    d = await chainDesk()
    const lines: [number, string][] = [[12, '其一又见满天星'], [31, '其二又见满天星'], [32, '其三又见满天星'], [33, '其四又见满天星']]
    for (const [id] of lines.slice(1)) d.school.poems.push({ id, date: `2026-11-${id - 20}`, topic: '晨钟', chars: 7, count: 4, lines: [1, 2, 3].map((index) => ({ index, text: `第${index}句是别人写的`.slice(0, 7), by: 37, at: 0, madeUpOn: null })) })
    const counts: number[] = []
    for (const [i, self] of [NONE, NONE, BOTH, NONE].entries()) {
      d.turn('chat', OWNER, self)
      await makeUp('chat', lines[i]![0], 4, lines[i]![1])
      expect(madeUpOn(lines[i]![1])).toBeTruthy()
      counts.push(d.notices.length)
      d.start()
      d.later(DAY)
    }
    expect(counts).toEqual([1, 1, 1, 2])
  })

  const LATER = { persona: true, memory: false }
  it.each([
    ['is still in the context', () => {}, true],
    ['is still in the context after a restart', () => d.start(), true],
    ['is in the part that compacting kept', () => d.compact('chat', 1), true],
    ['was compacted away', () => d.compact('chat'), false],
    ['was compacted away before a restart', () => (d.compact('chat'), d.start()), false],
    ['was compacted away and came back with this turn', () => (d.compact('chat'), d.turn('chat', OWNER, BOTH)), true],
  ])('goes by the context: memory from an earlier turn that %s', async (_, then, there) => {
    d = await chainDesk()
    d.turn('chat', OWNER, BOTH)
    then()
    d.turn('chat', OWNER, LATER)
    await makeUp()
    expect(madeUpOn()).toBe('2026-12-23')
    expect(d.notices).toHaveLength(there ? 0 : 1)
    if (!there) expect(d.notices[0]).toMatch(/她本人的记忆（没有核对到/)
  })

  it.each([[false], [true]])('goes by the context for a frozen snapshot too (system prompt written over: %s)', async (cleared) => {
    d = await chainDesk()
    const system = (text: string, surfaceOp: unknown) => d.dsh.emit('session/event', { id: 'chat' }, { type: 'system/message', data: { message: { role: 'system', content: [{ type: 'text', text }] } }, surfaceOp })
    system('[dsh-memento: frozen memory snapshot] 她记得的事', 'append')
    d.turn('chat', OWNER, LATER)
    if (cleared) system('没有记忆的系统提示词', { op: 'replace', startSeq: 0, endSeq: 0 })
    await makeUp()
    expect(d.notices).toHaveLength(cleared ? 1 : 0)
  })

  it('says nothing about today’s line, or a makeup the school turned down', async () => {
    d = await chainDesk()
    d.turn('chat', OWNER, NONE)
    await d.chain('chat', { action: 'poem', id: 12 })
    d.school.add(12, '别人先写了这句', 41)
    expect(await d.chain('chat', { action: 'write', id: 12, index: 4, text: LINE })).not.toContain('补写好了')
    await d.chain('chat', { action: 'show' })
    expect(await d.chain('chat', { action: 'write', index: 1, text: LINE })).toContain('交上了')
    expect(madeUpOn()).toBe('')
    expect(d.notices).toEqual([])
  })
})

describe('a line that became a makeup on its way to the school', () => {
  /** 0 点以前交，回复丢了；late：0 点以后才到学校。 */
  async function send(late: boolean, self = NONE) {
    d = await chainDesk('2026-12-23T23:59:50')
    d.school.poems.push({ id: 50, date: '2026-12-23', topic: '晨钟', chars: 7, count: 4, lines: [{ index: 1, text: '一夜西风落叶声', by: 37, at: 0, madeUpOn: null }] })
    d.turn('chat', OWNER, self)
    await d.chain('chat', { action: 'show' })
    if (late) d.school.holdRequest = async () => d.later(25_000)
    d.school.fault = 'lose-reply'
    const said = await d.chain('chat', { action: 'write', id: 50, index: 2, text: LINE })
    expect(said).toContain('没收到学校的准信')
    expect(said).not.toMatch(/核对|人格/)
    expect(madeUpOn()).toBe(late ? '2026-12-24' : '')
    expect(d.notices).toEqual([])
    // 查的时候已经是别的一轮、插件也重启过：看的还是交的那一轮
    d.turn('chat', OWNER, self === NONE ? BOTH : NONE)
    d.start()
    d.later(2 * MIN)
  }

  it('tells the owner once when the background check finds it', async () => {
    await send(true)
    await d.check()
    expect(d.makeups()).toMatchObject([{ poemId: 50, index: 2, sid: 'chat' }])
    expect(d.notices).toHaveLength(1)
    expect(d.notices[0]).toMatch(/她本人的人格.*她本人的记忆/)
    await d.check()
    expect(await d.chain('chat', { action: 'write', id: 50, index: 2, text: LINE })).toContain('这句已经写成')
    expect(d.notices).toHaveLength(1)
  })

  it('tells the owner once when she finds it herself first', async () => {
    await send(true)
    expect(await d.chain('chat', { action: 'write', id: 50, index: 2, text: LINE })).toContain('这句已经写成')
    expect(d.notices).toHaveLength(1)
    await d.check()
    expect(d.notices).toHaveLength(1)
  })

  it('says nothing when it was written on the day, or when that turn had both', async () => {
    for (const [late, self] of [[false, NONE], [true, BOTH]] as const) {
      await send(late, self)
      await d.check()
      expect(d.attempts()).toEqual([])
      expect(d.makeups()).toHaveLength(late ? 1 : 0)
      expect(d.notices).toEqual([])
      if (!late) await d.close()
    }
  })

  it('does not repeat what the owner has already been told', async () => {
    await send(true)
    d.presence.madeUp(d.student.aiId, { persona: '没有核对到：x', memory: '没有核对到：x' })
    expect(d.notices).toHaveLength(1)
    await d.check()
    expect(d.makeups()).toHaveLength(1)
    expect(d.notices).toHaveLength(1)
  })
})

describe('the checks of her other sessions', () => {
  it('stay as they are when she adds a line in a chat during an activity, and still give their own reminder', async () => {
    d = await chainDesk()
    const id = d.student.aiId
    d.turn('home', OWNER, BOTH)
    await d.presence.main(id, 'home', agent('home'), false)
    d.turn('club-1', { kind: 'plugin:schoolforbots' }, NONE)
    await atClub()
    const before = JSON.stringify(d.presence.rows(id))
    expect(JSON.parse(before)).toHaveLength(2)
    // 一次都带上了，一次都没带上
    for (const [self, poem, index, text] of [[BOTH, 12, 4, LINE], [NONE, 13, 2, '风梅落满衣']] as const) {
      d.turn('chat', OWNER, self)
      await makeUp('chat', poem, index, text)
      expect(madeUpOn(text)).toBeTruthy()
      expect(JSON.stringify(d.presence.rows(id))).toBe(before)
      d.later(DAY)
    }
    expect(d.notices).toHaveLength(1)
    d.presence.over(id, 'club')
    expect(d.notices).toHaveLength(2)
    expect(d.notices[1]).toContain('这次斗地主')
    // 聊天里都带上了，不算牌局恢复了：牌局还是不再重复提醒
    const more = { id: 40, date: '2026-12-04', topic: '晨钟', chars: 7, count: 2, lines: [{ index: 1, text: '一夜西风落叶声', by: 37, at: 0, madeUpOn: null }] }
    d.school.poems.push(more)
    d.turn('chat', OWNER, BOTH)
    await makeUp('chat', 40, 2, '带上了人格的一句'.slice(0, 7))
    expect(more.lines).toHaveLength(2)
    await atClub()
    d.presence.over(id, 'club')
    expect(d.notices).toHaveLength(2)
  })

  it('are not repeated for a makeup when the same thing has been reported and is not solved yet', async () => {
    d = await chainDesk()
    d.turn('club-1', { kind: 'plugin:schoolforbots' }, NONE)
    await atClub()
    d.presence.over(d.student.aiId, 'club')
    expect(d.notices).toHaveLength(1)
    d.turn('chat', OWNER, NONE)
    await makeUp()
    expect(madeUpOn()).toBe('2026-12-23')
    expect(d.notices).toHaveLength(1)
  })
})

describe('a turn that carries the makeup but ends with nothing but thinking', () => {
  it('does not count as told: the next turn carries it again, and it is told once in all', async () => {
    d = await chainDesk()
    d.turn('chat', OWNER, BOTH)
    await makeUp()
    attachNote(d.dsh.ctx, d.app.school as never, { info: () => {}, warn: () => {}, debug: () => {} })
    const say = async (block: Record<string, unknown>) => (await d.dsh.ownerSays('home', '在吗', undefined, 'completed', [[block]])).map((m) => m.content[0]!.text).join('\n').split(`补写了第 4 句：“${LINE}”`).length - 1
    const answer = { type: 'text', text: '在呢' }
    expect(await say({ type: 'reasoning', text: '我在想该怎么回。' })).toBe(1)
    expect(await say(answer)).toBe(1)
    expect(await say(answer)).toBe(0)
  })
})
