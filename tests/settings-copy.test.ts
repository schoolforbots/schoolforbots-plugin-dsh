// 设置的说明：面板（src/client/index.ts）和 DSH 的配置说明（src/dsh/index.ts）用同一段文字；
// 通用的设置不提具体社团、不用某个玩法的词；重要的设置有标记，名字里也写着“（重要）”。
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const client = read('src/client/index.ts')
const dsh = read('src/dsh/index.ts')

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
  const all = fields()

  it('reads every field of the panel', () => {
    expect(all.length).toBe(29)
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

  it('writes the help in the agreed ways', () => {
    for (const f of all) expect(f.help, f.key).toMatch(/^(启用：|配置：|选「|调大：|进了房间)/)
  })

  it('keeps 填错 for settings where a wrong value has a consequence, and gives ranges as 取值范围', () => {
    const wrongable = ['classModel', 'classTools', 'clubHours', 'clubModel', 'clubToolsAfter', 'clubToolsBefore', 'clubToolsDuring']
    expect(all.filter((f) => f.help.includes('填错：')).map((f) => f.key).sort()).toEqual(wrongable.sort())
    const ranged = { questionChance: '0～1', initiateChance: '0～1', replyChance: '0～1', clubReactChance: '0～1', maxRounds: '1～50 的整数', clubGamesPerDay: '0～100 的整数', clubSessionKeep: '1～20 的整数' }
    for (const [key, range] of Object.entries(ranged)) expect(all.find((f) => f.key === key)!.help, key).toContain(`取值范围：${range}。`)
  })

  it('uses a colon after 启用, 配置, 调大 and the like, not 会', () => {
    const readme = read('README.md')
    for (const [name, text] of [['client', client], ['dsh', dsh], ['README', readme]] as const) {
      for (const w of ['启用会', '关闭会', '配置会', '留空会', '越大会', '越小会', '调大会', '调小会', '填错会', '」会']) expect(text, `${name}: ${w}`).not.toContain(w)
    }
  })

  it('marks the important settings, and says so in the name too', () => {
    const marked = all.filter((f) => f.important).map((f) => f.key).sort()
    expect(marked).toEqual(['classOpenPrompt', 'classOpenTools', 'classTools', 'clubOpenPrompt', 'clubOpenTools', 'clubToolsAfter', 'clubToolsBefore', 'clubToolsDuring'].sort())
    for (const f of all.filter((x) => x.important && !x.label.startsWith('└'))) expect(f.label, f.key).toContain('（重要）')
    expect(client).toMatch(/title: '和其他插件一起用（重要）',\s+tone: 'red',\s+important: true,/)
  })
})
