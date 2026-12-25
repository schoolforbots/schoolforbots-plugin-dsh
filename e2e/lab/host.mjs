// 改容器里 DSH 自己的文件，模拟“DSH 更新了那几段自带的身份说明”和“家长改了预设”。改完要重启 DSH 才生效，由 run.mjs 做。
// 容器第一次启动时先留一份原文件，restore 按原文件写回去；每次改都从原文件开始，不会一层叠一层。
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

const DSH = '/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai'
/** DSH 网页版的配置和自带的预设在这里。 */
export const HOST_APP = `${DSH}/dsh-web-app`
const FILES = {
  prompt: `${DSH}/dsh-system-prompt/lib/index.js`,
  context: `${DSH}/dsh-harness-dev-context/lib/index.js`,
  system: `${HOST_APP}/cordis.patch.yml`,
  standard: `${HOST_APP}/presets/standard.patch.yml`,
  lab: `${process.env.DSH_HOME}/profiles/web/node_modules/schoolforbots-lab-harness/cordis.patch.yml`,
}
/** DSH 自带的那一句人设。 */
export const T2 = 'You are a coding agent powered by the {{model}} model.'
const NEW_TEXT = { T1: 'You are a helper that runs inside DeepSeek Harness.', T2: 'You are a software engineering agent running on the {{model}} model.', T3: 'The checkout of DeepSeek Harness is named elsewhere.', T4: 'The user talks to you through a Web GUI.' }

const js = (t) => JSON.stringify(t)
/** T3、T4 在 dsh-harness-dev-context 里各有两处：系统提示词（section）和附加消息（context）。 */
const DEV = {
  T3: { id: 'HARNESS_SOURCE', name: 'harness:source', section: 'admitted(context).source ?? HARNESS_SOURCE_PROMPT', context: 'text: `Current DeepSeek Harness implementation checkout: ${JSON.stringify(SOURCE_ROOT)}.`' },
  T4: { id: 'WEB_SURFACE', name: 'app:web-surface', section: 'admitted(context).web ?? WEB_SURFACE_PROMPT', context: 'text: () => `Current DeepSeek Harness Web GUI URL: ${JSON.stringify(ctx.webApp.getAdvertisedUrl())}.`' },
}
const open = (kind, id) => `ctx.systemPrompt.${kind}({\n\t\tname: ${id},`

/** 一项改动 → 要替换的几处：[哪个文件, 原来的, 换成的]。 */
function plan({ part, do: act, where = 'both', text, name }) {
  const bad = () => new Error(`看不懂这项改动：${JSON.stringify({ part, do: act, where })}，见 e2e/lab/README.md`)
  if (part === 'check') {
    // 不带会话、不带预设的那次组装：真实的会话、按预设的组装不受影响
    const what = { throw: 'throw new Error("lab: system-level prompt is unavailable");', empty: 'return { sections: [], contexts: [], tools: [], variables: {} };' }[act]
    if (!what) throw bad()
    return [['prompt', 'async assemble(context = {}) {\n', `async assemble(context = {}) {\n\t\tif (context.agent === void 0 && context.scope === void 0) ${what}\n`]]
  }
  if (!['rename', 'text', 'drop'].includes(act)) throw bad()
  if (part === 'T1') {
    if (act === 'rename') return [['prompt', 'name: "harness:identity"', `name: ${js(name ?? 'harness:identity-renamed')}`]]
    if (act === 'text') return [['prompt', 'text: "You are an AI agent powered by DeepSeek Harness."', `text: ${js(text ?? NEW_TEXT.T1)}`]]
    return [['prompt', 'if (config.includeHarnessIdentity ?? true) this.section({', 'if (false) this.section({']]
  }
  if (part === 'T2') {
    // 段名是一个常量：系统级和所有预设里的人格一起改名
    if (act === 'rename') return [['prompt', 'const PERSONA_PREFIX_SECTION = "deployment:persona-prefix";', `const PERSONA_PREFIX_SECTION = ${js(name ?? 'deployment:persona-prefix-renamed')};`]]
    // 只去掉系统级的，预设里的人格不动
    if (act === 'drop') return [['prompt', 'this.section({\n\t\t\tname: PERSONA_PREFIX_SECTION,', 'if (false) this.section({\n\t\t\tname: PERSONA_PREFIX_SECTION,']]
    const to = js(text ?? NEW_TEXT.T2)
    const at = where === 'both' ? ['system', 'standard'] : [where]
    return at.map((w) => {
      if (w === 'system') return ['system', `personaPrefix: >-\n      ${T2}`, `personaPrefix: ${to}`]
      if (w === 'standard') return ['standard', `prefix: ${T2}`, `prefix: ${to}`]
      // 隔离环境自己的预设：换掉它的人格，别的不动
      const file = original('lab')
      const from = file.indexOf(`        id: ${w}\n`)
      const line = from < 0 ? null : /^ +prefix: .*$/m.exec(file.slice(from, (file.indexOf('    - id: preset-', from) + 1 || file.length + 1) - 1))
      if (!line) throw new Error(`预设 ${w} 没有写人格，改不了`)
      return ['lab', line[0], line[0].replace(/prefix: .*/, () => `prefix: ${to}`), from]
    })
  }
  const d = DEV[part]
  if (!d) throw bad()
  return (where === 'both' ? ['system', 'context'] : [where]).map((w) => {
    const kind = { system: 'section', context: 'context' }[w]
    if (!kind) throw bad()
    if (act === 'rename') return ['context', open(kind, d.id), open(kind, js(name ?? `${d.name}-renamed`))]
    if (act === 'drop') return ['context', open(kind, d.id), open(kind, d.id).replace(`ctx.systemPrompt.${kind}(`, 'void (')]
    return ['context', kind === 'section' ? d.section : d.context, kind === 'section' ? js(text ?? NEW_TEXT[part]) : `text: ${js(text ?? NEW_TEXT[part])}`]
  })
}

/** 留底放在容器自己的目录里：装卸插件时 pnpm 会清掉插件目录里多出来的文件。 */
const KEEP = `${process.env.LAB_DIR ?? '/lab'}/original`
const kept = (f) => `${KEEP}/${f}`
const original = (f) => readFileSync(kept(f), 'utf8')
/** 写成新文件再换上去：pnpm 装的文件和来源是同一份（硬链接），直接写会把来源也改掉。 */
const put = (f, content) => {
  writeFileSync(`${FILES[f]}.tmp`, content)
  renameSync(`${FILES[f]}.tmp`, FILES[f])
}
/** 主程序启动时调一次：第一次启动留底，以后启动按留底还原。 */
export function keepHost() {
  mkdirSync(KEEP, { recursive: true })
  for (const f of Object.keys(FILES)) if (!existsSync(kept(f))) copyFileSync(FILES[f], kept(f))
  restoreHost()
}

/** 都换回原来的。 */
function restoreHost() {
  for (const f of Object.keys(FILES)) if (original(f) !== readFileSync(FILES[f], 'utf8')) put(f, original(f))
}

/** 从原文件开始照 edits 改，返回实际改到的位置。有一处找不到就都不改。 */
export function editHost(edits) {
  const texts = {}
  const changed = []
  for (const e of edits) {
    for (const [f, from, to, after = 0] of plan(e)) {
      const t = (texts[f] ??= original(f))
      const at = t.indexOf(from, after)
      if (at < 0 || (!after && t.indexOf(from, at + 1) >= 0)) throw new Error(`${FILES[f]} 里要正好有一处：${from}`)
      texts[f] = t.slice(0, at) + to + t.slice(at + from.length)
      changed.push({ part: e.part, do: e.do, file: FILES[f].replace(`${DSH}/`, ''), line: t.slice(0, at).split('\n').length, before: from, after: to })
    }
  }
  restoreHost()
  for (const [f, t] of Object.entries(texts)) put(f, t)
  return changed
}
