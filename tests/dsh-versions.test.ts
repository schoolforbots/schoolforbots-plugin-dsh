import { readFileSync } from 'node:fs'
import semver from 'semver'
import { describe, expect, it } from 'vitest'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { engines: { dsh: string } }
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')) as { packages: Record<string, { engines?: { dsh?: string } }> }

/** DSH 启动时按这条规则决定加不加载插件（dsh-app-boot 的 satisfies，0.2.1-rc.2 到 0.4.0-rc.2 都一样）。 */
const loads = (dsh: string) => semver.satisfies(dsh, manifest.engines.dsh, { includePrerelease: true })

describe('支持的 DSH 版本', () => {
  it.each([
    ['0.2.1-rc.1', false],
    ['0.2.1-rc.2', true],
    ['0.2.2-rc.5', true],
    ['0.3.0-alpha.1', true],
    ['0.3.0-rc.5', true],
    ['0.3.0', true],
    ['0.3.1', true],
    ['0.4.0-rc.1', true],
    ['0.4.0-rc.2', true],
    ['0.4.0', true],
    ['0.4.1', true],
    ['0.5.0-alpha.1', false],
    ['0.5.0', false],
  ])('DSH %s：加载 %s', (dsh, expected) => {
    expect(loads(dsh)).toBe(expected)
  })

  it('锁文件里写的范围和 package.json 一样', () => {
    expect(lock.packages['']?.engines?.dsh).toBe(manifest.engines.dsh)
  })
})
