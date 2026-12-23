// 给家长的提醒按原因去重（src/core/alerts.ts）：同一个问题只提醒一次，重启后不重来；恢复了再出现时再提醒一次；共用的按那几个学生合成一组。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createAlerts, SETTLE_MS, type Alert, type AlertState } from '../src/core/alerts.js'
import { createAlertStore } from '../src/dsh/store.js'

function setup() {
  const clock = { t: 1_000_000 }
  const saved: { state: AlertState | null } = { state: null }
  const sent: Alert[] = []
  const open = () => createAlerts({
    store: { load: () => structuredClone(saved.state), save: (s) => void (saved.state = structuredClone(s)) },
    now: () => clock.t,
    onSend: (a) => void sent.push(a),
  })
  return { clock, saved, sent, open }
}

describe('reminders for the parent', () => {
  it('tells once per student and reason, not again after a restart, and again after it was put right and came back', () => {
    const h = setup()
    let a = h.open()
    expect(a.raise('persona', 'a', '没有核对到她本人的人格')).toBe(true)
    expect(a.raise('persona', 'a', '没有核对到她本人的人格')).toBe(false)
    // 另一个学生、另一个原因：各算各的
    expect(a.raise('persona', 'b', 'x')).toBe(true)
    expect(a.raise('memory', 'a', 'y')).toBe(true)
    a = h.open()
    expect(a.raise('persona', 'a', '没有核对到她本人的人格')).toBe(false)
    expect(h.sent).toHaveLength(3)
    a.clear('persona', 'a')
    expect(a.isOpen('persona', 'a')).toBe(false)
    a = h.open()
    expect(a.raise('persona', 'a', '没有核对到她本人的人格')).toBe(true)
    expect(h.sent).toHaveLength(4)
    // 清掉的是这个学生的：别的学生的还开着
    expect(a.isOpen('persona', 'b')).toBe(true)
  })

  it('keeps the wording up to date without telling again', () => {
    const h = setup()
    const a = h.open()
    a.raise('session', 'a', '打不开：甲')
    expect(a.raise('session', 'a', '打不开：乙')).toBe(false)
    expect(a.of('a').map((x) => x.text)).toEqual(['打不开：乙'])
    expect(h.sent.map((x) => x.text)).toEqual(['打不开：甲'])
  })

  it('puts several reasons in one reminder, tells again only for a reason that is new, and lists the text once', () => {
    const h = setup()
    const a = h.open()
    expect(a.raiseTogether(['persona', 'memory'], 'a', '人格和记忆')).toBe(true)
    expect(h.sent).toHaveLength(1)
    expect(a.of('a')).toHaveLength(1)
    a.clear('memory', 'a')
    expect(a.raiseTogether(['persona'], 'a', '人格')).toBe(false)
    expect(a.raiseTogether(['persona', 'memory'], 'a', '人格和记忆')).toBe(true)
    expect(h.sent).toHaveLength(2)
  })

  it('tells a group once, again only when a student joins it, and not when one leaves', () => {
    const h = setup()
    let a = h.open()
    const group = (...students: string[]) => [{ students, text: students.join('、') }]
    a.share('shared-memory', group('a', 'b'))
    a.share('shared-memory', group('a', 'b'))
    a = h.open()
    a.share('shared-memory', group('a', 'b'))
    expect(h.sent.map((x) => x.text)).toEqual(['a、b'])
    a.share('shared-memory', group('a', 'b', 'c'))
    expect(h.sent.map((x) => x.text)).toEqual(['a、b', 'a、b、c'])
    // c 退出：不提醒；满一分钟才算退出了，那以后再加进来才再提醒
    a.share('shared-memory', group('a', 'b'))
    expect(a.isOpen('shared-memory', 'c')).toBe(true)
    a.share('shared-memory', group('a', 'b', 'c'))
    expect(h.sent).toHaveLength(2)
    a.share('shared-memory', group('a', 'b'))
    h.clock.t += SETTLE_MS
    a.share('shared-memory', group('a', 'b'))
    expect(a.isOpen('shared-memory', 'c')).toBe(false)
    expect(h.sent).toHaveLength(2)
    a.share('shared-memory', group('a', 'b', 'c'))
    expect(h.sent).toHaveLength(3)
  })

  it('does not take the first looks after a restart, before the other plugins are loaded, for "put right"', () => {
    const h = setup()
    const group = [{ students: ['a', 'b'], text: '共用' }]
    h.open().share('shared-memory', group)
    h.clock.t += 3_600_000
    const a = h.open()
    a.share('shared-memory', group)
    a.share('shared-memory', [])
    h.clock.t += SETTLE_MS / 2
    a.share('shared-memory', [])
    a.share('shared-memory', group)
    expect(h.sent).toHaveLength(1)
    // 一直没再判断出来满一分钟：恢复了；再出现再提醒
    h.clock.t += SETTLE_MS
    a.share('shared-memory', [])
    expect(a.of('a')).toEqual([])
    a.share('shared-memory', group)
    expect(h.sent).toHaveLength(2)
  })

  it('keeps the two shared reasons apart and forgets a student who is gone', () => {
    const h = setup()
    const a = h.open()
    a.share('shared-memory', [{ students: ['a', 'b'], text: '记忆' }])
    a.share('shared-preset', [{ students: ['a', 'b'], text: '预设' }])
    expect(h.sent.map((x) => x.reason)).toEqual(['shared-memory', 'shared-preset'])
    a.raise('preset', 'b', '没找到')
    a.forget('b')
    expect(a.of('a')).toEqual([])
    expect(a.of('b')).toEqual([])
  })

  it('waits for every activity that failed, also after a restart, and not for one she no longer attends', () => {
    const h = setup()
    let a = h.open()
    expect(a.raise('session', 'a', '上课打不开', 'class')).toBe(true)
    expect(a.raise('session', 'a', '广场打不开', 'square')).toBe(false)
    a = h.open()
    a.clear('session', 'a', 'club')
    a.clear('session', 'a', 'square')
    // 广场好了，上课还没好：不算恢复，说法换成还没好的那种
    expect(a.of('a').map((x) => x.text)).toEqual(['上课打不开'])
    expect(a.raise('session', 'a', '上课打不开', 'class')).toBe(false)
    a.raise('session', 'a', '广场打不开', 'square')
    a.raise('session', 'b', '广场打不开', 'square')
    a.raise('persona', 'a', 'x')
    a = h.open()
    a.keepOnly('session', (_, kind) => kind !== 'square')
    expect(a.of('a').map((x) => x.text)).toEqual(['上课打不开', 'x'])
    expect(a.of('b')).toEqual([])
    a.clear('session', 'a', 'class')
    expect(a.raise('session', 'a', '上课打不开', 'class')).toBe(true)
    expect(a.raise('session', 'b', '广场打不开', 'square')).toBe(true)
  })

  it('takes a file from before it said which activity: any one that works again counts as put right', () => {
    const h = setup()
    h.open().raise('session', 'a', '上课打不开')
    const a = h.open()
    a.keepOnly('session', () => false)
    expect(a.isOpen('session', 'a')).toBe(true)
    a.clear('session', 'a', 'square')
    expect(a.isOpen('session', 'a')).toBe(false)
    expect(a.raise('session', 'a', '上课打不开', 'class')).toBe(true)
  })

  it('keeps its file across restarts and starts clean when the file is damaged', async () => {
    const { writeFileSync } = await import('node:fs')
    const dir = mkdtempSync(join(tmpdir(), 'sfb-alerts-'))
    const log = { info: () => {}, warn: () => {}, debug: () => {} }
    try {
      createAlerts({ store: createAlertStore(dir, log) }).raise('persona', 'a', 'x')
      expect(createAlerts({ store: createAlertStore(dir, log) }).raise('persona', 'a', 'x')).toBe(false)
      writeFileSync(join(dir, 'alerts.json'), '{坏了')
      expect(createAlerts({ store: createAlertStore(dir, log) }).of('a')).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
