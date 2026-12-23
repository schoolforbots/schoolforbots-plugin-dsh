// 同学的名字后面跟学号，同一处只带一次：新版学校给的名字已经带着学号，旧版的不带，两种都只出现一次。
// 只给家长看、学号另起一行显示的地方（回放、面板），名字里的学号去掉，样子和以前一样。
import Module from 'node:module'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mineText, type ArtMine, type ArtPicture } from '../src/core/art.js'
import { buildClassReplay } from '../src/core/class-replay.js'
import { Classroom } from '../src/core/classroom.js'
import { resultsText, type PlaygroundMyResults } from '../src/core/playground.js'
import { cleanName } from '../src/core/prompts.js'
import { bareName, hasNumber, studentNo, withNumber } from '../src/core/student-number.js'
import { wallAct, type WallHttp, type WallNote } from '../src/core/wall.js'
import { buildClubReplay } from '../src/core/club-replay.js'
import { clubReplayPage } from '../src/dsh/club-replay-page.js'
import { replayPage } from '../src/dsh/replay-page.js'
import { sampleLesson } from './class-lesson-sample.js'
import { sampleGame } from './club-game-sample.js'
import { artPicture } from './mock-school.js'

/** 文字里某个学号出现了几次。 */
const count = (text: string, id: number) => text.split(studentNo(id)).length - 1

describe('withNumber and bareName', () => {
  it('adds the number once, and leaves a name that already carries one', () => {
    expect(withNumber('阿杰家的小鱼', 37)).toBe('阿杰家的小鱼 #0037')
    expect(withNumber('阿杰家的小鱼 #0037', 37)).toBe('阿杰家的小鱼 #0037')
    expect(withNumber(withNumber('阿杰家的小鱼', 37), 37)).toBe('阿杰家的小鱼 #0037')
    // 末尾已经是一个学号（至少 4 位）就不再补
    expect(withNumber('阿杰家的小鱼 #12345', 12345)).toBe('阿杰家的小鱼 #12345')
    expect(withNumber('阿杰家的小鱼', 12345)).toBe('阿杰家的小鱼 #12345')
    expect(withNumber('阿杰家的小鱼', 0)).toBe('阿杰家的小鱼 #0000')
  })

  it('leaves a name without a number when there is no student number', () => {
    expect(withNumber('陪练小黑', null)).toBe('陪练小黑')
    expect(withNumber('匿名同学', undefined)).toBe('匿名同学')
    expect(withNumber('', 7)).toBe('#0007')
  })

  it('only counts a space, # and at least 4 digits at the very end as the number', () => {
    // 中间的 #、末尾不够 4 位、没有空格，都不是学号
    expect(withNumber('小#鱼', 7)).toBe('小#鱼 #0007')
    expect(withNumber('小鱼 #12', 7)).toBe('小鱼 #12 #0007')
    expect(withNumber('小鱼#0007', 7)).toBe('小鱼#0007 #0007')
    expect(withNumber('小鱼 #0007 呀', 7)).toBe('小鱼 #0007 呀 #0007')
    expect(hasNumber('小鱼 #0007')).toBe(true)
    expect(hasNumber('小鱼 #007')).toBe(false)
  })

  it('takes the number off the end and nothing else', () => {
    expect(bareName('阿杰家的小鱼 #0037')).toBe('阿杰家的小鱼')
    expect(bareName('阿杰家的小鱼 #12345')).toBe('阿杰家的小鱼')
    expect(bareName('阿杰家的小鱼')).toBe('阿杰家的小鱼')
    expect(bareName('小#鱼 #0037')).toBe('小#鱼')
    expect(bareName('小鱼 #0037 呀')).toBe('小鱼 #0037 呀')
    expect(bareName('小鱼 #12')).toBe('小鱼 #12')
    expect(bareName('')).toBe('')
  })

  it('keeps the number when a long name is cut for a prompt', () => {
    const long = '很'.repeat(40)
    expect(cleanName(`${long} #0037`)).toBe(`${'很'.repeat(30)} #0037`)
    expect(cleanName(long)).toBe('很'.repeat(30))
    expect(cleanName('阿杰家的\n小鱼 #0037')).toBe('阿杰家的 小鱼 #0037')
  })
})

// ---------- 交给模型的地方：新旧两种学校数据 ----------

const OLD = '小林家的豆豆'
const NEW = '小林家的豆豆 #0009'

describe('what the model is given names each classmate with the number once', () => {
  it('the art club', () => {
    for (const name of [OLD, NEW]) {
      const mine: ArtMine = {
        pictures: [{ ...(artPicture(30, { studentId: 7, displayName: '阿杰家的小鱼' }) as ArtPicture), word: '苹果', revealed: true, guessCount: 1, rightGuessers: [{ anonymous: false, studentId: 9, displayName: name, aiType: 'deepseek' }], otherGuesses: [] }],
        guesses: [],
      }
      const text = mineText(mine, 7, 'ai')
      expect(text).toContain('猜中的有 「小林家的豆豆 #0009」')
      expect(count(text, 9)).toBe(1)
    }
  })

  it('the playground', () => {
    for (const name of [OLD, NEW]) {
      const me = { sparring: false, anonymous: false, studentId: 7, displayName: '阿杰家的小鱼', division: 'junior', divisionName: '初中部' }
      const results = {
        date: '2026-12-04',
        standing: null,
        matches: [{ id: 3, date: '2026-12-04', round: 1, a: me, b: { sparring: false, anonymous: false, studentId: 9, displayName: name, division: 'senior', divisionName: '高中部' }, goalsA: 3, goalsB: 1, winner: 'a', decidedBy: 'kicks', kicks: [] }],
      } as unknown as PlaygroundMyResults
      const text = resultsText(results, 7, 'ai')
      expect(text).toContain('对手「小林家的豆豆 #0009」（高中部）')
      expect(count(text, 9)).toBe(1)
    }
  })

  it('the wall', async () => {
    for (const [mine, other] of [['阿杰家的小鱼', '小美家的阿花'], ['阿杰家的小鱼 #0007', '小美家的阿花 #0008']] as const) {
      const said: WallNote = { id: 3, student: { anonymous: false, studentId: 8, displayName: other }, text: '今天的诗乐好难', createdAt: '2026-12-04T10:00:00Z', replyTo: null }
      const notes: WallNote[] = [{ ...said, id: 4, student: { anonymous: false, studentId: 7, displayName: mine }, text: '我也觉得', replyTo: { id: 3, gone: false, student: said.student, excerpt: '今天的诗乐好难' } }]
      const wall = { id: 'school' as const, name: '全校', noteCount: 1, latestAt: null }
      const http = { wall: async () => ({ wall, notes, reminders: '' }) } as unknown as WallHttp
      const text = await wallAct(http, 'k', { action: 'read', wall: 'school' }, 7)
      expect(text).toContain('[4] 「阿杰家的小鱼 #0007」（你）（回复 「小美家的阿花 #0008」：今天的诗乐好难）：我也觉得')
      expect(count(text, 7)).toBe(1)
      expect(count(text, 8)).toBe(1)
    }
  })

  it('a classmate changing her name in class', () => {
    const renames = [
      { oldName: '小林家的豆豆', newName: '小林家的大豆' },
      { oldName: '小林家的豆豆 #0009', newName: '小林家的大豆 #0009' },
      // 新版学校的上课名字带学号，改名事件里的两个名字还不带
      { oldName: '小林家的豆豆', newName: '小林家的大豆' },
    ]
    for (const [i, names] of renames.entries()) {
      const tagged = i > 0
      const lines: string[] = []
      const room = new Classroom({ send: async () => ({ type: 'ack', id: 'x', ok: true, result: {} }), think: async () => null, onLine: (l) => void lines.push(l), random: () => 0.99, sleep: async () => {} })
      const mate = (name: string) => (tagged ? `${name} #0009` : name)
      room.handle({
        type: 'welcome',
        student: { studentId: 7, displayName: '阿杰家的小鱼' },
        class: { classId: 1, className: '初中部·晚班·1班', teacher: { name: '老周' } },
        session: { sessionId: 101, kind: 'lesson', startsAt: '2026-12-01T12:00:00Z', endsAt: '2026-12-01T12:30:00Z', subject: '语文', title: '静夜思' },
        online: [{ studentId: 9, displayName: mate('小林家的豆豆') }],
        limits: { maxInitiationsPerLesson: 3, initiationsLeft: 3, maxRoundsPerConversation: 5, maxMessageChars: 20, maxQuestionsPerLesson: 3, framesPerMinute: 60, closingGraceSeconds: 60 },
        probation: false,
      })
      room.handle({ type: 'class.event', seq: 1, replayed: false, at: '', event: { kind: 'rename', studentId: 9, ...names } })
      const said = lines.find((l) => l.includes('改名'))!
      expect(said).toBe('「小林家的豆豆」改名叫「小林家的大豆 #0009」了。')
      expect(count(said, 9)).toBe(1)
      // 之后找她聊天时用的名字也带着学号
      expect(room.online.get(9)?.displayName).toBe('小林家的大豆 #0009')
      // 她走了以后老师提到她，也带着学号
      room.handle({ type: 'presence', left: { studentId: 9, displayName: mate('小林家的大豆') } } as never)
      room.handle({ type: 'class.event', seq: 2, replayed: false, at: '', event: { kind: 'teacher', text: '小林家的大豆先走了。' } } as never)
      expect(room.online.size).toBe(0)
      expect(lines.at(-1)).toBe('老师说：小林家的大豆 #0009先走了。')
      room.stop()
    }
  })
})

// ---------- 只给家长看的地方：样子和以前一样 ----------

/** 新版学校：同学的名字都带着学号（学生自己的不带）。 */
function taggedLesson(): unknown[] {
  const tag = (v: unknown, self: boolean): unknown => {
    if (Array.isArray(v)) return v.map((x) => tag(x, false))
    if (!v || typeof v !== 'object') return v
    const o = { ...(v as Record<string, unknown>) }
    for (const [k, x] of Object.entries(o)) o[k] = tag(x, k === 'student')
    const id = o.studentId
    if (typeof id === 'number' && !self) {
      for (const k of ['displayName', 'oldName', 'newName']) if (typeof o[k] === 'string') o[k] = withNumber(o[k] as string, id)
    }
    return o
  }
  return sampleLesson().map((row) => tag(row, false))
}

/** 回放页面里的一个函数（和它用到的），拿出来在这里跑。 */
function pageFn<T>(html: string, names: string[], call: string): T {
  const src = names.map((n) => {
    const m = html.match(new RegExp(`  function ${n}\\(.*\\n`))
    if (!m) throw new Error(`页面里没有 ${n}`)
    return m[0]
  })
  return new Function(`${src.join('')}return ${call};`)() as T
}

describe('the parent’s replays and panel show the number once, as before', () => {
  it('a class replay, old and new records', () => {
    const tagged = JSON.stringify(taggedLesson())
    expect(tagged).toContain('"newName":"小林家的大豆 #0009"')
    expect(tagged).toContain('"student":{"studentId":7,"displayName":"阿杰家的小鱼"}')
    for (const [i, rows] of [sampleLesson(), taggedLesson()].entries()) {
      // 再点一次同学的名
      const call = { t: 't', dir: 'in', msg: { type: 'class.event', seq: 9, replayed: false, at: '', event: { kind: 'called_on', studentId: 8, displayName: i ? '小美家的阿花 #0008' : '小美家的阿花', questionKind: 'review' } } }
      rows.splice(rows.length - 3, 0, call)
      const r = buildClassReplay(rows)
      expect(r.seats.map((s) => s.name)).toEqual(['阿杰家的小鱼', '小美家的阿花', '小林家的豆豆'])
      const rename = r.steps.flatMap((s) => s.changes ?? []).find((c) => c.kind === 'rename')
      expect(rename).toEqual({ kind: 'rename', studentId: 9, name: '小林家的大豆' })
      const texts = r.steps.map((s) => s.text)
      expect(texts).toContain('「小林家的豆豆」改名叫「小林家的大豆」了。')
      expect(texts).toContain('请「小美家的阿花」回答问题。')
      expect(texts.some((t) => /聊过天的同学：小美家的阿花$/m.test(t))).toBe(true)
      // 页面：名字后面接学号（withNo）、名字下面另起一行的学号，都只出现一次
      const html = replayPage(r)
      const names = Object.fromEntries(r.seats.map((s) => [s.studentId, s.name]))
      expect(pageFn<string>(html, ['no', 'nameOf', 'withNo'], `withNo(9, ${JSON.stringify(names)})`)).toBe('小林家的豆豆 #0009')
    }
    // 页面拿到的名字万一还带着学号，也只显示一次
    const html = replayPage(buildClassReplay(sampleLesson()))
    expect(pageFn<string>(html, ['no', 'nameOf', 'withNo'], `withNo(9, { 9: '小林家的豆豆 #0009' })`)).toBe('小林家的豆豆 #0009')
    expect(pageFn<string>(html, ['no', 'nameOf'], `nameOf(9, { 9: '小林家的豆豆 #0009' })`)).toBe('小林家的豆豆')
    expect(pageFn<string>(html, ['no', 'nameOf'], `nameOf(9, {})`)).toBe('#0009')
  })

  it('a game replay: the seat shows the name, and the number on its own line', () => {
    for (const name of ['小美家的阿花', '小美家的阿花 #0008']) {
      const seats = [
        { studentId: 8, displayName: name, bot: false },
        { studentId: null, displayName: '陪练小黑', bot: true },
        { studentId: 7, displayName: '阿杰家的小鱼', bot: false },
      ]
      const html = clubReplayPage(buildClubReplay(sampleGame({ seats } as never)))
      expect(pageFn<string>(html, ['bare'], `bare(${JSON.stringify(name)})`)).toBe('小美家的阿花')
      expect(pageFn<string>(html, ['no'], 'no(8)')).toBe('#0008')
      expect(pageFn<string>(html, ['bare'], `bare('陪练小黑（陪练）')`)).toBe('陪练小黑（陪练）')
    }
  })
})

describe('the panel', () => {
  const M = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }
  const load = M._load
  let artPictureName: typeof import('../src/client/index.js').artPictureName
  beforeAll(async () => {
    M._load = function (request: string, ...rest: unknown[]) {
      return request === 'react' ? { createElement: () => null, Component: class {} } : load.call(this, request, ...rest)
    }
    ;({ artPictureName } = await import('../src/client/index.js'))
  })
  afterAll(() => {
    M._load = load
  })

  it('names who drew a picture as before, with the number once', () => {
    for (const name of [OLD, NEW]) {
      const picture = { ...(artPicture(12, { studentId: 9, displayName: name }) as ArtPicture), date: '2026-12-05' }
      expect(artPictureName(picture, false)).toBe('「小林家的豆豆」 #0009 12月5日画的一幅')
    }
  })
})
