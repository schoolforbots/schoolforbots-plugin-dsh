// scripts/check-dsh.mjs 用的，装进它启动的那个 DSH 里。同一个文件有两个用处：
// - `node --import`：只在这个进程里换掉读到的一处内容（改坏的样本），磁盘上的文件不动；
// - DSH 的插件：等 DSH 起来，读它组装好的内容写出去，然后退出。
import fs from 'node:fs'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const edit = process.env.CHECK_DSH_EDIT ? JSON.parse(process.env.CHECK_DSH_EDIT) : null
const state = (globalThis.checkDsh ??= { edited: 0, hooked: false })
if (edit && !state.hooked) {
  state.hooked = true
  const at = resolve(edit.file)
  const isIt = (f) => {
    try {
      return resolve(f instanceof URL || String(f).startsWith('file:') ? fileURLToPath(f) : String(f)) === at
    } catch {
      return false
    }
  }
  const change = (text) => {
    if (text.split(edit.from).length !== 2) return text
    state.edited = 1
    return text.replace(edit.from, () => edit.to)
  }
  const like = (data) => (typeof data === 'string' ? change(data) : Buffer.from(change(data.toString('utf8'))))
  registerHooks({
    load(url, context, next) {
      const r = next(url, context)
      return isIt(url) && r.source ? { ...r, source: change(Buffer.from(r.source).toString('utf8')) } : r
    },
  })
  const { readFileSync } = fs
  const { readFile } = fs.promises
  fs.readFileSync = (f, ...rest) => (isIt(f) ? like(readFileSync(f, ...rest)) : readFileSync(f, ...rest))
  fs.promises.readFile = async (f, ...rest) => (isIt(f) ? like(await readFile(f, ...rest)) : readFile(f, ...rest))
  syncBuiltinESMExports()
}

export const name = 'check-dsh-probe'
export const inject = ['systemPrompt', 'agentPresets', 'webApp']

export function apply(ctx) {
  const plain = ({ sections, contexts, variables }) => ({ sections, contexts, variables })
  const read = async () => {
    const system = plain(await ctx.systemPrompt.assemble({}))
    const lease = await ctx.agentPresets.acquireScope('standard')
    try {
      return { system, standard: plain(await ctx.systemPrompt.assemble({ scope: lease.key })) }
    } finally {
      await lease[Symbol.asyncDispose]()
    }
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const run = async () => {
    // 几段由不同的服务登记，有先有后：连着 2 秒没再变，才算起好了
    let last = ''
    for (let same = 0, i = 0; same < 4 && i < 60; i++) {
      const seen = await read().then((x) => JSON.stringify([x.system.sections, x.system.contexts].map((l) => l.map((s) => s.name))), () => '')
      same = seen && seen === last ? same + 1 : 0
      last = seen
      await sleep(500)
    }
    return { ...(await read()), edited: state.edited }
  }
  void run()
    .catch((error) => ({ error: String(error?.stack ?? error) }))
    .then((r) => {
      fs.writeFileSync(process.env.CHECK_DSH_OUT, JSON.stringify(r))
      process.exit(0)
    })
}
