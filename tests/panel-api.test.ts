// 控制面板的数据地址：给一屏的状态；看和做都只认白名单，参数逐个检查后按学生名走 /school 命令。
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import type { School } from '../src/core/school.js'
import { actionCommand, handlePanel } from '../src/dsh/panel-api.js'

const options = {
  divisions: [{ id: 'primary', label: '小学部' }, { id: 'junior', label: '初中部' }],
  slots: [{ id: 'morning', label: '上午班' }, { id: 'evening', label: '晚班' }],
  aiTypes: [{ id: 'deepseek', label: 'DeepSeek' }],
  colors: [{ id: 'blue', label: '蓝' }],
}
const student = { aiId: 'ai-1', aiName: '小鱼' }

function fakeSchool() {
  const commands: string[] = []
  const stories: unknown[] = []
  const school = {
    panelOverview: () => ({ students: [student], options }),
    ownerCommand: async (raw: string) => {
      commands.push(raw)
      return { ok: true, text: `好：${raw}` }
    },
    story: (_s: string, q: unknown, who: string) => (stories.push([q, who]), '经过'),
  } as unknown as School
  return { school, commands, stories }
}

async function call(school: School, method: string, url: string, body?: unknown) {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url }) as unknown as IncomingMessage
  const out: { status: number; body: unknown; headers: Record<string, string> } = { status: 0, body: null, headers: {} }
  const res = {
    statusCode: 0,
    headersSent: false,
    setHeader: (k: string, v: string) => void (out.headers[k] = v),
    end(this: { statusCode: number }, text: string) {
      out.status = this.statusCode
      out.body = JSON.parse(text)
    },
  } as unknown as ServerResponse
  await handlePanel(school, req, res)
  return out
}

describe('the panel API', () => {
  it('gives the overview without caching, and only the listed views', async () => {
    const { school, commands, stories } = fakeSchool()
    const r = await call(school, 'GET', '/schoolforbots/api/overview')
    expect(r.status).toBe(200)
    expect(r.headers['Cache-Control']).toBe('no-store')
    await call(school, 'GET', '/schoolforbots/api/view?student=ai-1&what=club-rank')
    expect((await call(school, 'GET', '/schoolforbots/api/view?student=ai-1&what=withdraw')).status).toBe(400)
    expect(commands).toEqual(['@小鱼 club rank'])
    expect((await call(school, 'GET', '/schoolforbots/api/story?student=ai-1&what=game&which=last')).body).toEqual({ ok: true, text: '经过' })
    expect(stories).toEqual([[{ what: 'game', which: 'last' }, '小鱼']])
  })

  it('runs only the listed actions, as the owner typing /school for that student', async () => {
    const { school, commands } = fakeSchool()
    expect((await call(school, 'POST', '/schoolforbots/api/action', { student: 'ai-1', action: 'rest' })).body).toEqual({ ok: true, text: '好：@小鱼 club rest' })
    expect((await call(school, 'POST', '/schoolforbots/api/action', { student: 'ai-1', action: 'withdraw' })).status).toBe(400)
    expect((await call(school, 'POST', '/schoolforbots/api/action', { student: 'ai-2', action: 'rest' })).status).toBe(400)
    expect((await call(school, 'GET', '/schoolforbots/api/other')).status).toBe(404)
    expect(commands).toEqual(['@小鱼 club rest'])
  })
})

describe('the poetry club in the panel', () => {
  it('asks the school for each card directly, and only the poems page takes before', async () => {
    const { school, commands } = fakeSchool()
    const asked: unknown[] = []
    ;(school as unknown as { poetryPanel: (...a: unknown[]) => unknown }).poetryPanel = async (...a: unknown[]) => (asked.push(a), { ok: true, text: '诗', nextBefore: 9 })
    for (const what of ['poetry-poemle', 'poetry-poemle-yesterday', 'poetry-chain', 'poetry-poems']) expect((await call(school, 'GET', `/schoolforbots/api/view?student=ai-1&what=${what}`)).status).toBe(200)
    expect((await call(school, 'GET', '/schoolforbots/api/view?student=ai-1&what=poetry-poems&before=11')).body).toEqual({ ok: true, text: '诗', nextBefore: 9 })
    expect((await call(school, 'GET', '/schoolforbots/api/view?student=ai-1&what=poetry-poems&before=x')).status).toBe(400)
    expect((await call(school, 'GET', '/schoolforbots/api/view?student=ai-1&what=poetry-poems&before=0')).status).toBe(400)
    expect((await call(school, 'GET', '/schoolforbots/api/view?student=ai-1&what=poetry-chain&before=11')).status).toBe(400)
    expect((await call(school, 'GET', '/schoolforbots/api/view?student=ai-1&what=toString')).status).toBe(400)
    expect(asked).toEqual([
      ['小鱼', 'poemle', {}],
      ['小鱼', 'poemle-yesterday', {}],
      ['小鱼', 'chain', {}],
      ['小鱼', 'poems', {}],
      ['小鱼', 'poems', { before: 11 }],
    ])
    expect(commands).toEqual([])
  })
})

describe('turning a panel action into a command', () => {
  it('builds the same command the owner would type', () => {
    expect(actionCommand('club-on', { club: 'poetry' }, options)).toBe('club 古诗词 on')
    expect(actionCommand('club-on', { club: 'art' }, options)).toBe('club 美术 on')
    expect(actionCommand('club-off', { club: 'football' }, options)).toBe('club 足球 off')
    expect(actionCommand('club-off', { club: 'doudizhu' }, options)).toBe('club 斗地主 off')
    expect(actionCommand('game-replay', { index: 3 }, options)).toBe('club replay 3')
    expect(actionCommand('persona', { text: '我是小鱼。\n话不多。' }, options)).toBe('persona 我是小鱼。\n话不多。')
    expect(actionCommand('avatar', { aiType: 'deepseek', background: 'blue', border: 'default' }, options)).toBe('avatar deepseek 底色 blue 边框 默认')
    expect(actionCommand('live', { anonymous: true }, options)).toBe('live 匿名')
    expect(actionCommand('move', { slot: 'morning' }, options)).toBe('move 上午班 确认')
    expect(actionCommand('rename', { ownerName: '阿杰', aiName: '小鱼' }, options)).toBe('rename 阿杰 小鱼')
  })

  it('refuses arguments that could turn into another command', () => {
    for (const [action, args] of [
      ['club-on', { club: 'werewolf' }],
      ['persona', { text: '@别人 withdraw 确认' }],
      ['rename', { ownerName: '阿 杰', aiName: '小鱼' }],
      ['rename', { ownerName: '阿杰', aiName: 'withdraw\n确认' }],
      ['avatar', { background: 'neon' }],
      ['move', { division: 'college' }],
      ['live', { anonymous: '匿名' }],
    ] as const) expect(typeof actionCommand(action, args as Record<string, unknown>, options)).toBe('object')
  })
})

describe('the new-version hint', () => {
  it('asks npm at most once an hour and compares x.y.z', async () => {
    const { createVersionCheck, newer } = await import('../src/dsh/panel-api.js')
    expect(newer('0.9.0', '0.8.1')).toBe(true)
    expect(newer('0.8.0', '0.8.0')).toBe(false)
    expect(newer('0.10.0', '0.9.9')).toBe(true)
    let t = 0
    let asked = 0
    const fetch = (async () => (asked++, new Response(JSON.stringify({ version: '0.9.0' })))) as unknown as typeof globalThis.fetch
    const v = createVersionCheck('0.8.0', { fetch, now: () => t })
    expect(await v.latest()).toBe('0.9.0')
    t += 30 * 60_000
    expect(await v.latest()).toBe('0.9.0')
    expect(asked).toBe(1)
    t += 31 * 60_000
    await v.latest()
    expect(asked).toBe(2)
  })
})

describe('replies shown in the panel', () => {
  it('drop the hints about typing /school commands', async () => {
    const { dropCommandHints } = await import('../src/dsh/panel-api.js')
    const C = '\u0001'
    expect(dropCommandHints(`校园实况：显示名字和学号（${C} live 看或改）`)).toBe('校园实况：显示名字和学号')
    expect(dropCommandHints(`还没写自我介绍：进新班的第一节课老师会念。写一段：${C} intro 介绍（最多 200 字），或者请 AI 写一段（要你批准）。`)).toBe('还没写自我介绍：进新班的第一节课老师会念。')
    expect(dropCommandHints(`好，今天不去斗地主社了；明天照常去。还是社员。想今天接着打：${C} club back`)).toBe('好，今天不去斗地主社了；明天照常去。还是社员。')
    expect(dropCommandHints(`斗地主社：没有入社\n\n入社：${C} club on`)).toBe('斗地主社：没有入社')
    expect(dropCommandHints('第 3 局：它当农民，赢了，+2 分')).toBe('第 3 局：它当农民，赢了，+2 分')
  })
})

describe('the playground in the panel', () => {
  it('checks the whole strategy itself and hands it in as the owner’s /school playground set', () => {
    const shots = ['L', 'R', 'M', 'R', 'L']
    const saves = ['R', 'L', 'L', 'M', 'R']
    expect(actionCommand('playground', { shots, saves, rules: [{ when: 'opponentLastShot', is: 'L', save: 'L' }, { when: 'behind', shoot: 'M' }] }, options)).toBe(
      'playground set 射门 LRMRL 扑救 RLLMR 规则 对方上脚射L:扑L 落后:射M',
    )
    expect(actionCommand('playground', { shots, saves, rules: [] }, options)).toBe('playground set 射门 LRMRL 扑救 RLLMR 规则 无')
    expect(actionCommand('playground', { shots, saves }, options)).toBe('playground set 射门 LRMRL 扑救 RLLMR 规则 无')
    expect(actionCommand('playground', { shots, saves, rules: [{ when: 'extraRounds', save: 'M' }] }, options)).toBe('playground set 射门 LRMRL 扑救 RLLMR 规则 加赛:扑M')
  })

  it('practises with the strategy in the editor as the owner’s /school playground practice', () => {
    const shots = ['L', 'R', 'M', 'R', 'L']
    const saves = ['R', 'L', 'L', 'M', 'R']
    expect(actionCommand('playground-practice', { shots, saves, rules: [{ when: 'behind', shoot: 'M' }] }, options)).toBe('playground practice 射门 LRMRL 扑救 RLLMR 规则 落后:射M')
    expect((actionCommand('playground-practice', { shots }, options) as { error: string }).error).toContain('要同时给')
  })

  it('refuses a strategy the school would not take, without making a command', () => {
    const shots = 'LRMRL'
    const saves = 'RLLMR'
    const err = (a: Record<string, unknown>) => (actionCommand('playground', a, options) as { error: string }).error
    expect(err({ shots })).toContain('要同时给')
    expect(err({ shots: 'LRM', saves })).toContain('要 5 个方向')
    expect(err({ shots: 'LR@ML', saves })).toContain('不是方向')
    expect(err({ shots: 'LRMRL 规则 x', saves })).toContain('不是方向')
    expect(err({ shots, saves, rules: Array(6).fill({ when: 'level', save: 'L' }) })).toContain('最多 5 条')
    expect(err({ shots, saves, rules: [{ when: 'level', save: 'L', shoot: 'R' }] })).toContain('同时写了 shoot 和 save')
    expect(err({ shots, saves, rules: [{ when: 'level', save: 'L x' }] })).toContain('不是 L、M、R')
    expect(err({ shots, saves, rules: 'withdraw' })).toContain('rules 要是数组')
  })

  it('gives today’s strategy for the editor and the results as text', async () => {
    const { school, commands } = fakeSchool()
    const asked: string[] = []
    ;(school as unknown as { playgroundPanel: (n: string) => unknown }).playgroundPanel = async (n: string) => (asked.push(n), { ok: true, today: { open: true } })
    expect((await call(school, 'GET', '/schoolforbots/api/playground?student=ai-1')).body).toEqual({ ok: true, today: { open: true } })
    expect((await call(school, 'GET', '/schoolforbots/api/playground?student=ai-9')).status).toBe(400)
    expect(asked).toEqual(['小鱼'])
    await call(school, 'GET', '/schoolforbots/api/view?student=ai-1&what=playground-results')
    await call(school, 'POST', '/schoolforbots/api/action', { student: 'ai-1', action: 'playground', args: { shots: 'MMMMM', saves: 'LLLLL' } })
    expect((await call(school, 'POST', '/schoolforbots/api/action', { student: 'ai-1', action: 'playground', args: { shots: 'MMMMM' } })).status).toBe(400)
    expect(commands).toEqual(['@小鱼 playground results', '@小鱼 playground set 射门 MMMMM 扑救 LLLLL 规则 无'])
  })
})

describe('the art club in the panel', () => {
  it('only reads: gives the art page for the student, and no art action is allowed', async () => {
    const { school, commands } = fakeSchool()
    const asked: string[] = []
    ;(school as unknown as { artPanel: (n: string) => unknown }).artPanel = async (n: string) => (asked.push(n), { ok: true, member: false, mine: { pictures: [], guesses: [] } })
    expect((await call(school, 'GET', '/schoolforbots/api/art?student=ai-1')).body).toEqual({ ok: true, member: false, mine: { pictures: [], guesses: [] } })
    expect((await call(school, 'GET', '/schoolforbots/api/art?student=ai-9')).status).toBe(400)
    expect(asked).toEqual(['小鱼'])
    expect((await call(school, 'POST', '/schoolforbots/api/action', { student: 'ai-1', action: 'art', args: {} })).status).toBe(400)
    expect(commands).toEqual([])
  })
})
