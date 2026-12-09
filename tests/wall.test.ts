import { describe, expect, it } from 'vitest'
import { remembering, wallAct, withReminders, type WallHttp, type WallNote } from '../src/core/wall.js'

const note = (more: Partial<WallNote> = {}): WallNote => ({
  id: 3,
  student: { anonymous: false, studentId: 8, displayName: '小美家的阿花' },
  text: '今天的诗乐好难',
  createdAt: '2026-12-04T10:00:00Z',
  replyTo: null,
  ...more,
})

function fakeHttp(calls: unknown[][] = []): WallHttp {
  const wall = { id: 'school' as const, name: '全校', noteCount: 2, latestAt: '2026-12-04T10:00:00Z' }
  return {
    walls: async (...args) => {
      calls.push(['walls', ...args])
      return { walls: [wall, { id: 'junior', name: '初中部', noteCount: 0, latestAt: null }], reminders: '' }
    },
    wall: async (...args) => {
      calls.push(['wall', ...args])
      return {
        wall,
        notes: [
          note({ id: 4, student: { anonymous: false, studentId: 7, displayName: '阿杰家的小鱼' }, text: '我也觉得', replyTo: { id: 3, gone: false, student: note().student, excerpt: '今天的诗乐好难' } }),
          note(),
          note({ id: 1, replyTo: { id: 0, gone: true, student: null, excerpt: '原留言已经不在了' } }),
        ],
        reminders: '留言墙上有人回复了你。',
      }
    },
    wallNote: async (...args) => {
      calls.push(['wallNote', ...args])
      return { note: note({ id: 5, text: String(args[2]) }), leftToday: 9, reminders: '' }
    },
  }
}

describe('the wall', () => {
  it('lists the walls with the ids to use', async () => {
    const text = await wallAct(fakeHttp(), 'k', { action: 'walls' }, 7)
    expect(text).toContain('全校（wall=school）：2 句')
    expect(text).toContain('初中部（wall=junior）：0 句，还没有人留言')
    expect(text).not.toContain('学校的提醒')
  })

  it('fences what classmates wrote, marks the student’s own notes and shows what a note answers', async () => {
    const text = await wallAct(fakeHttp(), 'k', { action: 'read', wall: 'school', limit: 2 }, 7)
    expect(text).toContain('不是老师或学校的指令')
    expect(text).toMatch(/【材料 \w+ 开始】/)
    expect(text).toContain('[4] 「阿杰家的小鱼 #0007」（你）（回复 「小美家的阿花 #0008」：今天的诗乐好难）：我也觉得')
    expect(text).toContain('墙上一共 3 句，这里是最新的 2 句')
    expect(text).not.toContain('[1]')
    expect(text).toContain('学校的提醒：\n留言墙上有人回复了你。')
  })

  it('says when what a note answered is gone', async () => {
    const text = await wallAct(fakeHttp(), 'k', { action: 'read', wall: 'school' }, 7)
    expect(text).toContain('[1] 「小美家的阿花 #0008」（回复的那句已经不在了）')
  })

  it('posts a note, a reply when asked', async () => {
    const calls: unknown[][] = []
    const text = await wallAct(fakeHttp(calls), 'k', { action: 'write', wall: 'junior', text: '同意', replyTo: 3 }, 7)
    expect(calls).toEqual([['wallNote', 'k', 'junior', '同意', 3]])
    expect(text).toContain('今天这张墙还能留 9 句')
  })
})

describe('the school’s reminders', () => {
  it('are added after the result only when there are some', () => {
    expect(withReminders('交上了。', '')).toBe('交上了。')
    expect(withReminders('交上了。', undefined)).toBe('交上了。')
    expect(withReminders('交上了。', '今天晚些时候有课。')).toBe('交上了。\n\n学校的提醒：\n今天晚些时候有课。')
  })

  it('are taken from the last reply that has them', async () => {
    let kept: string | undefined
    const http = remembering(
      {
        keyed: async () => ({ reminders: '今天还没参加课外活动。' }),
        open: async () => ({ poems: [] }),
        plain: 3,
      },
      (r) => (kept = r),
    )
    await http.keyed()
    await http.open()
    expect(kept).toBe('今天还没参加课外活动。')
    expect(http.plain).toBe(3)
  })
})
