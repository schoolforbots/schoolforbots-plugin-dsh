// 控制面板的数据地址：给一屏的状态；看和做都只认白名单，参数逐个检查后按学生名走 /school 命令。
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import type { School } from '../src/core/school.js'
import { REFUSED, actionCommand, attachPanelApi, handlePanel } from '../src/dsh/panel-api.js'
import type { DshContext, Logger } from '../src/dsh/host.js'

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

  it('takes 「确定关掉」 for a switch of all students, and says why when it was not confirmed', async () => {
    const asked: string[] = []
    const school = { confirmSwitch: async (key: string) => (asked.push(key), key === 'statusNote' ? { ok: true, text: '关掉了' } : { ok: false, text: '不认识这个开关。' }) } as unknown as School
    expect(await call(school, 'POST', '/schoolforbots/api/action', { action: 'switchOff', args: { key: 'statusNote' } })).toMatchObject({ status: 200, body: { ok: true } })
    expect(await call({ ...school, panelOverview: () => ({ students: [] }) } as never, 'POST', '/schoolforbots/api/action', { action: 'switchOff', args: { key: 'enabled' } })).toMatchObject({ status: 400, body: { ok: false } })
    expect(asked).toEqual(['statusNote', 'enabled'])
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
    expect(dropCommandHints(`还没写自我介绍：进新班的第一节课老师会念。写一段：${C} intro 介绍（最多 200 字），或者请学生写一段（要你批准）。`)).toBe('还没写自我介绍：进新班的第一节课老师会念。')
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

describe('who can use the panel API', () => {
  type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>
  /** 装上面板接口，返回 DSH 网页服务收到请求时调的那个处理函数。connection 每次请求现取。 */
  function mount(getConnection: () => unknown) {
    const { school, commands } = fakeSchool()
    let handler: Handler | null = null
    const asked: string[] = []
    const ctx = {
      effect: (fn: () => unknown) => void fn(),
      webServer: { register: (route: { handler: Handler }) => ((handler = route.handler), () => undefined) },
      get: (name: string) => (asked.push(name), name === 'connection' ? getConnection() : undefined),
    } as unknown as DshContext
    const log = { info: () => undefined, warn: () => undefined, debug: () => undefined } as unknown as Logger
    expect(attachPanelApi(ctx, () => school, log)).toBe(true)
    const request = async (method: string, url: string, headers: Record<string, string>, body?: unknown) => {
      const raw = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
      const req = Object.assign(Readable.from(raw), { method, url, headers }) as unknown as IncomingMessage
      const out: { status: number; body: unknown } = { status: 0, body: null }
      const res = {
        statusCode: 0,
        headersSent: false,
        setHeader: () => undefined,
        end(this: { statusCode: number }, text: string) {
          out.status = this.statusCode
          out.body = JSON.parse(text)
        },
      } as unknown as ServerResponse
      await handler!(req, res)
      return out
    }
    return { request, commands, asked }
  }
  const json = { host: '127.0.0.1:5173', 'content-type': 'application/json' }
  const rest = { student: 'ai-1', action: 'rest' }

  it('refuses with the status DSH gives, and runs nothing', async () => {
    let status: 401 | 403 | undefined = 401
    const seen: unknown[] = []
    const connection = {
      requestRejection(this: unknown, req: IncomingMessage) {
        seen.push(this, req.headers)
        return status
      },
    }
    const { request, commands } = mount(() => connection)
    const refusedLogin = await request('POST', '/schoolforbots/api/action', json, rest)
    expect(refusedLogin).toEqual({ status: 401, body: { ok: false, text: REFUSED[401] } })
    expect(REFUSED[401]).toBe('需要先登录 DSH：请从 DSH 里打开控制面板。')
    expect(seen[0]).toBe(connection)
    expect((await request('GET', '/schoolforbots/api/overview', { host: '127.0.0.1:5173' })).status).toBe(401)
    status = 403
    const refusedSite = await request('POST', '/schoolforbots/api/action', json, rest)
    expect(refusedSite).toEqual({ status: 403, body: { ok: false, text: REFUSED[403] } })
    expect(REFUSED[403]).toBe('这个请求不是从 DSH 的控制面板发来的，已拒绝。')
    expect((await request('GET', '/schoolforbots/api/view?student=ai-1&what=today', { host: '127.0.0.1:5173' })).status).toBe(403)
    expect(commands).toEqual([])
    status = undefined
    expect((await request('POST', '/schoolforbots/api/action', json, rest)).status).toBe(200)
    expect((await request('GET', '/schoolforbots/api/overview', { host: '127.0.0.1:5173' })).status).toBe(200)
    expect(commands).toEqual(['@小鱼 club rest'])
  })

  it('reads the connection service on every request', async () => {
    let connection: unknown = undefined
    const { request, asked } = mount(() => connection)
    expect((await request('GET', '/schoolforbots/api/overview', { host: 'a' })).status).toBe(200)
    connection = { requestRejection: () => 401 }
    expect((await request('GET', '/schoolforbots/api/overview', { host: 'a' })).status).toBe(401)
    expect(asked.filter((n) => n === 'connection')).toHaveLength(2)
  })

  it('refuses with 403 when the DSH check itself throws', async () => {
    const { request, commands } = mount(() => ({
      requestRejection() {
        throw new Error('broken')
      },
    }))
    expect(await request('POST', '/schoolforbots/api/action', json, rest)).toEqual({ status: 403, body: { ok: false, text: REFUSED[403] } })
    expect((await request('GET', '/schoolforbots/api/overview', { host: 'a' })).status).toBe(403)
    expect(commands).toEqual([])
  })

  it('still runs its own same-origin check when DSH lets the request in', async () => {
    const { request, commands } = mount(() => ({ requestRejection: () => undefined }))
    expect((await request('POST', '/schoolforbots/api/action', { ...json, origin: 'http://evil.example' }, rest)).status).toBe(403)
    expect((await request('POST', '/schoolforbots/api/action', { host: '127.0.0.1:5173', 'content-type': 'text/plain' }, JSON.stringify(rest))).status).toBe(403)
    expect(commands).toEqual([])
  })

  it('without a connection service, takes only same-origin JSON requests', async () => {
    for (const connection of [undefined, {}]) {
      const { request, commands } = mount(() => connection)
      const host = '127.0.0.1:5173'
      // 跨源的 Origin、浏览器说是跨站、POST 不是 JSON：都拒绝
      expect((await request('POST', '/schoolforbots/api/action', { ...json, origin: 'http://evil.example' }, rest)).status).toBe(403)
      expect((await request('POST', '/schoolforbots/api/action', { ...json, origin: 'http://127.0.0.1:9999' }, rest)).status).toBe(403)
      expect((await request('POST', '/schoolforbots/api/action', { ...json, origin: 'null' }, rest)).status).toBe(403)
      expect((await request('POST', '/schoolforbots/api/action', { ...json, 'sec-fetch-site': 'cross-site' }, rest)).status).toBe(403)
      expect((await request('POST', '/schoolforbots/api/action', { ...json, 'sec-fetch-site': 'same-site' }, rest)).status).toBe(403)
      expect((await request('POST', '/schoolforbots/api/action', { host, 'content-type': 'text/plain' }, JSON.stringify(rest))).status).toBe(403)
      expect((await request('POST', '/schoolforbots/api/action', { host }, JSON.stringify(rest))).status).toBe(403)
      expect((await request('POST', '/schoolforbots/api/action', { host, 'content-type': 'application/x-www-form-urlencoded' }, 'a=1')).status).toBe(403)
      // 看总览也一样
      const cross = await request('GET', '/schoolforbots/api/overview', { host, origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' })
      expect(cross).toEqual({ status: 403, body: { ok: false, text: REFUSED[403] } })
      expect((await request('GET', '/schoolforbots/api/overview', { host, 'sec-fetch-site': 'cross-site' })).status).toBe(403)
      expect(commands).toEqual([])
      // 同源的 JSON：放行（带 charset 参数也行；没有 Origin 的 GET、Sec-Fetch-Site 是 none 也行）
      expect((await request('POST', '/schoolforbots/api/action', { ...json, origin: `http://${host}`, 'sec-fetch-site': 'same-origin' }, rest)).status).toBe(200)
      expect((await request('POST', '/schoolforbots/api/action', { host, 'content-type': 'Application/JSON; charset=utf-8' }, rest)).status).toBe(200)
      expect((await request('GET', '/schoolforbots/api/overview', { host })).status).toBe(200)
      expect((await request('GET', '/schoolforbots/api/overview', { host, 'sec-fetch-site': 'none' })).status).toBe(200)
      expect((await request('GET', '/schoolforbots/api/overview', { host, origin: `http://${host}` })).status).toBe(200)
      expect(commands).toEqual(['@小鱼 club rest', '@小鱼 club rest'])
    }
  })
})
