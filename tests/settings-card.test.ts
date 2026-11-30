// 插件页的设置卡片是自己画的：每个能在页面上改的设置（index.ts 里 live(...) 的）都要列在卡片里，不然主人改不了。
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

describe('the settings card', () => {
  it('lists every setting that can be changed on the page', () => {
    const live = [...read('src/dsh/index.ts').matchAll(/^\s+([a-zA-Z]+): live\(/gm)].map((m) => m[1])
    const card = new Set([...read('src/client/index.ts').matchAll(/key: '([a-zA-Z]+)'/g)].map((m) => m[1]))
    expect(live.length).toBeGreaterThan(10)
    expect(live.filter((k) => !card.has(k))).toEqual([])
  })
})
