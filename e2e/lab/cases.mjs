// 隔离环境的场景。每个场景从 reset 开始，互不依赖；核对只看对照记录和学校收到的动作。
export const cases = [
  {
    id: 'A01',
    title: '上课：被点名时由她本人的会话回答',
    async run({ reset, post, get, until, ok }) {
      await reset({ students: ['A'], config: { square: false }, lesson: { title: '灯塔的故事' } })
      await until('甲进教室', async () => (await get('/records')).some((r) => r.type === 'action' && r.activity === 'class' && r.kind === 'enter'), 30_000)
      await post('/school/segment', { index: 0, text: '灯塔立在海边，夜里给船指路。' })
      await post('/school/call', { to: 11, question: '灯塔有什么用？' })
      const answer = await until('甲回答', async () => (await get('/records')).find((r) => r.type === 'action' && r.kind === 'answer'), 60_000)
      ok(answer.accepted, '学校收下了回答', answer)
      const rows = (await get('/records')).filter((r) => r.type === 'model_request' && r.sessionKind === 'class')
      ok(rows.length > 0 && rows.every((r) => r.markers.some((m) => m.id === 'A')), '上课会话的每次请求都带着甲的人格', rows.at(-1))
      ok(rows.every((r) => r.parentOnlyHits === 0), '学生看不到核对结果', rows.at(-1))
    },
  },
]
