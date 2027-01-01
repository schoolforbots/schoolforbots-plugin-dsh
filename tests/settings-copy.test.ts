// 设置的说明：面板（src/client/index.ts）和 DSH 的配置说明（src/dsh/index.ts）用同一段文字；
// 通用的设置不提具体社团、不用某个玩法的词；重要的设置有标记，名字里也写着“（重要）”。
import { readFileSync } from 'node:fs'
import { SWITCH_TEXT } from '../src/core/switches.js'
import Module from 'node:module'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const client = read('src/client/index.ts')
const dsh = read('src/dsh/index.ts')

// 浏览器半边从页面取 React（require('react')），插件不装 React：这里只用到不碰 React 的 helpLines
const M = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }
const load = M._load
let helpLines: (text: string) => string[]
beforeAll(async () => {
  M._load = function (request: string, ...rest: unknown[]) {
    return request === 'react' ? { createElement: () => null, Component: class {} } : load.call(this, request, ...rest)
  }
  helpLines = (await import('../src/client/index.js')).helpLines
})
afterAll(() => {
  M._load = load
})

/** 面板上的每一项：key、名字、说明、所在分组、是不是重要。 */
function fields() {
  const start = client.indexOf('const GROUPS: Group[] = [')
  const end = client.indexOf('\nconst color = {', start)
  const body = client.slice(start, end)
  const out: { key: string; label: string; help: string; group: string; important: boolean }[] = []
  let group = ''
  for (const part of body.split(/(?=\n\s+(?:title|\{ key|key): )/)) {
    const t = /^\n\s+title: '(.+?)',/.exec(part)
    if (t) group = t[1]!
    const k = /key: '(\w+)'/.exec(part)
    if (!k) continue
    out.push({
      key: k[1]!,
      label: /label: '(.+?)',/.exec(part)![1]!,
      help: /help: '(.+?)',/.exec(part)![1]!,
      group,
      important: /important: true/.test(part),
    })
  }
  return out
}

const GAME_WORDS = ['斗地主', '打牌', '牌', '桌', '叫分', '出牌', '手牌', '地主', '炸弹', '打够']

describe('setting descriptions', () => {
  it('explains when a football strategy carries over and where to check older schools', () => {
    const note = client.slice(client.indexOf("title: '点球大战的策略'"), client.indexOf("title: '最近的比赛结果'"))
    expect(note).toContain('学校支持沿用策略时')
    expect(note).toContain('仍有参赛资格的社员首次提交成功后就能持续参赛')
    expect(note).toContain('截止前最后一次成功提交且适用于该场的策略')
    expect(note).toContain('新策略生效后替换旧策略')
    expect(note).toContain('没交过策略就不参赛，学校不会代写')
    expect(note).toContain('旧版学校请以上方「下一场的策略」显示为准')
    expect(note).not.toContain('没交就不参加那一场')
  })

  const all = fields()

  it('reads every field of the panel', () => {
    expect(all.length).toBe(33)
  })

  it('asks once more before turning off a switch that keeps her herself or lets her know what happened at school', () => {
    const start = client.indexOf('const GROUPS: Group[] = [')
    const body = client.slice(start, client.indexOf('\nconst color = {', start))
    for (const key of ['classOpenPrompt', 'classOpenTools', 'clubOpenPrompt', 'clubOpenTools', 'userSource', 'statusNote', 'memoryAccess']) {
      const line = body.split('\n').find((l) => l.includes(`key: '${key}'`))
      expect(line, key).toMatch(/offConfirm: '.+确定要关吗？'/)
    }
  })

  it('asks the same on the panel as /school switch does', () => {
    for (const [key, t] of Object.entries(SWITCH_TEXT)) {
      const line = client.split('\n').find((l) => l.includes(`key: '${key}'`))
      expect(line, key).toContain(`offConfirm: '${t.ask}'`)
      expect(line, key).toContain(`label: '${t.label}`)
    }
  })

  it('uses the same text in the panel and in the DSH config', () => {
    for (const f of all) {
      const line = new RegExp(`^\\s+${f.key}: live\\(.*\\.description\\('(.*)'\\),$`, 'm').exec(dsh)
      expect(line, f.key).not.toBeNull()
      expect(line![1], f.key).toContain(f.help)
    }
  })

  it('does not name a club or use a game word in settings that are not one club\'s own', () => {
    for (const f of all.filter((x) => x.group !== '古诗词社')) {
      for (const w of GAME_WORDS) {
        expect(`${f.label} ${f.help}`, `${f.key}: ${w}`).not.toContain(w)
        const line = new RegExp(`^\\s+${f.key}: live\\(.*\\.description\\('(.*)'\\),$`, 'm').exec(dsh)![1]!
        expect(line, `${f.key} (DSH): ${w}`).not.toContain(w)
      }
    }
  })

  it('calls the people only parents and students: no 主人, no AI, no 机器人 outside the school name', () => {
    // 面板里不算注释的每一行，加上 DSH 配置的每一段说明
    const panel = client.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    const descriptions = [...dsh.matchAll(/\.description\('(.*?)'\)/g)].map((m) => m[1]!)
    for (const [name, text] of [['panel', panel], ...descriptions.map((d, i) => [`DSH config ${i}`, d])] as const) {
      expect(text, name).not.toContain('主人')
      expect(text.replaceAll('机器人校园', ''), name).not.toContain('机器人')
      expect(text, name).not.toMatch(/(?<![A-Za-z_])AI(?![A-Za-z_])/)
    }
  })

  it('writes the help in the agreed ways', () => {
    for (const f of all) expect(f.help, f.key).toMatch(/^(启用：|配置：|选「|调大：|进了房间)/)
  })

  it('keeps 填错 for settings where a wrong value has a consequence, and gives ranges as 取值范围', () => {
    const wrongable = ['classModel', 'classTools', 'studentPreset', 'clubHours', 'clubModel', 'squareHours', 'clubToolsAfter', 'clubToolsBefore', 'clubToolsDuring']
    expect(all.filter((f) => f.help.includes('填错：')).map((f) => f.key).sort()).toEqual(wrongable.sort())
    const ranged = { questionChance: '0～1', initiateChance: '0～1', clubReactChance: '0～1', maxRounds: '1～50 的整数', clubGamesPerDay: '0～100 的整数', clubSessionKeep: '1～20 的整数', squareLinesPerDay: '0～500 的整数' }
    for (const [key, range] of Object.entries(ranged)) expect(all.find((f) => f.key === key)!.help, key).toContain(`取值范围：${range}。`)
  })

  it('uses a colon after 启用, 配置, 调大 and the like, not 会', () => {
    const readme = read('README.md')
    for (const [name, text] of [['client', client], ['dsh', dsh], ['README', readme]] as const) {
      for (const w of ['启用会', '关闭会', '配置会', '留空会', '越大会', '越小会', '调大会', '调小会', '填错会', '」会']) expect(text, `${name}: ${w}`).not.toContain(w)
    }
  })

  it('puts each part of the help on its own line, in the panel and in the DSH config', () => {
    // 源码里写的是 \n 两个字符；关闭：、留空：、填错：、调小：、取值范围：、后面的选「…」：和（选项值：每条另起一行
    const part = /(?<!^|\\n)(关闭：|留空：|填错：|调小：|取值范围：|选「[^」]*」：|（选项值：)/
    const descriptions = [...dsh.matchAll(/\.description\('(.*?)'\)/g)].map((m) => m[1]!)
    expect(descriptions.length).toBe(36)
    for (const f of all) {
      expect(f.help, f.key).not.toMatch(part)
      expect(f.help, f.key).not.toMatch(/\\n(\\n|$)|^\\n/)
    }
    for (const d of descriptions) {
      expect(d).not.toMatch(part)
      // 名字单独一行，说明从第二行开始
      expect(d).toMatch(/^[^\\]+?[。？]\\n(启用：|配置：|调大：|选「|进了房间)/)
    }
  })

  it('shows the help one line per part on the panel', () => {
    expect(client).toMatch(/helpLines\(field\.help\)\.map\(/)
    expect(helpLines('启用：去。\n关闭：不去。')).toEqual(['启用：去。', '关闭：不去。'])
    expect(helpLines('\n启用：去。\n\n关闭：不去。 \n')).toEqual(['启用：去。', '关闭：不去。'])
    expect(helpLines('调大：多。')).toEqual(['调大：多。'])
  })

  it('marks the important settings, and says so in the name too', () => {
    const marked = all.filter((f) => f.important).map((f) => f.key).sort()
    expect(marked).toEqual(['classOpenPrompt', 'classOpenTools', 'classTools', 'clubOpenPrompt', 'clubOpenTools', 'clubToolsAfter', 'clubToolsBefore', 'clubToolsDuring', 'playEverywhere', 'studentPreset', 'sessionPlace', 'userSource'].sort())
    for (const f of all.filter((x) => x.important && !x.label.startsWith('└'))) expect(f.label, f.key).toContain('（重要）')
    expect(client).toMatch(/title: '和其他插件一起用（重要）',\s+tone: 'red',\s+important: true,/)
  })
})
