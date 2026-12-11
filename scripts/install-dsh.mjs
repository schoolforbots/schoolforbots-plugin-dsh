// 把当前分支的插件装进一个 DSH profile（比如桌面版的 desktop），在真的 DSH 里人工检查用。
//
//   node scripts/install-dsh.mjs [--profile desktop] [--dsh-home <目录>] [--school <学校地址>] [--dsh <dsh 命令>] [--dry-run]
//   npm run install-dsh -- --school http://localhost:8080 --dry-run
//
// - --profile / DSH_PROFILE：装进哪个 profile，默认 desktop（Web 版是 web）。
// - --dsh-home / DSH_HOME：DSH 的目录，默认 ~/.dsh。
// - --school / SCHOOL_BASE：把插件的学校地址（设置 base）改成这个，写进这个 profile 的覆盖层 cordis.patch.yml；不填就不动。
// - --dsh / DSH_BIN：dsh 命令，默认 dsh（要在 PATH 里）。
// - --dry-run：只打印要做的事和覆盖层要改成什么样，不打包、不备份、不安装、不写文件。
//
// 做的事：
// 1. npm pack（会先 build）打出插件包，放在 <profile>/.schoolforbots-dev/builds/；
// 2. 备份：原来的插件目录、profile 的 package.json 和 cordis.patch.yml，放在 <profile>/.schoolforbots-dev/backups/<时间>/；
// 3. dsh plugin --profile <profile> add <插件包>（和 README 里装插件的命令一样，只是装本地的包）；
// 4. 给了 --school 时，改覆盖层里 schoolforbots 那一项的 base（没有这一项就加上）。
// 装完要完全退出 DSH 再打开。改回去：用最后打印的命令装回原来的版本，再把备份的 cordis.patch.yml 拷回去。
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PLUGIN = '@schoolforbots/schoolforbots-plugin-dsh'
const PATCH_ID = 'schoolforbots'

/** 读命令行参数：--名字 值、--名字=值；--dry-run 不带值。 */
export function parseArgs(argv, env = {}) {
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) throw new Error(`不认识的参数：${a}`)
    const [name, inline] = a.slice(2).split(/=(.*)/s, 2)
    if (name === 'dry-run' || name === 'help') {
      flags[name] = true
      continue
    }
    if (!['profile', 'dsh-home', 'school', 'dsh'].includes(name)) throw new Error(`不认识的参数：--${name}`)
    const value = inline ?? argv[++i]
    if (value === undefined || value.startsWith('--')) throw new Error(`--${name} 后面要跟一个值`)
    flags[name] = value
  }
  const school = flags.school ?? env.SCHOOL_BASE ?? ''
  if (school) {
    let url
    try {
      url = new URL(school)
    } catch {
      throw new Error(`学校地址不是网址：${school}`)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`学校地址要是 http 或 https：${school}`)
  }
  return {
    help: !!flags.help,
    dryRun: !!flags['dry-run'],
    profile: flags.profile ?? env.DSH_PROFILE ?? 'desktop',
    dshHome: resolve(flags['dsh-home'] ?? env.DSH_HOME ?? join(homedir(), '.dsh')),
    school: school.replace(/\/+$/, ''),
    dsh: flags.dsh ?? env.DSH_BIN ?? 'dsh',
  }
}

/**
 * 在 profile 的覆盖层（cordis.patch.yml，一个 YAML 数组）里把插件那一项的 base 设成 school。
 * 按行改，不重排、不动别的项：有 base 就换值；有 config 没 base 就在 config 下面加一行；没有这一项就在最后加一项。
 */
export function setSchoolBase(text, school) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.length ? text.split(/\r?\n/) : []
  const value = JSON.stringify(school)
  const start = lines.findIndex((l) => /^-\s+id:\s*['"]?schoolforbots['"]?\s*$/.test(l))
  if (start < 0) {
    while (lines.length && lines.at(-1) === '') lines.pop()
    const tail = [`- id: ${PATCH_ID}`, `  name: "${PLUGIN}"`, '  config:', `    base: ${value}`, '']
    return [...lines, ...(lines.length ? [''] : []), ...tail].join(eol)
  }
  let end = lines.findIndex((l, i) => i > start && /^\S/.test(l))
  if (end < 0) end = lines.length
  for (let i = start + 1; i < end; i++) {
    const m = /^(\s+)base:\s*(.*?)\s*$/.exec(lines[i])
    if (m) {
      // 已经是这个地址（不管带不带引号）：不动
      if (m[2].replace(/^(['"])(.*)\1$/, '$2') === school) return text
      lines[i] = `${m[1]}base: ${value}`
      return lines.join(eol)
    }
  }
  for (let i = start + 1; i < end; i++) {
    const m = /^(\s+)config:\s*$/.exec(lines[i])
    if (m) {
      lines.splice(i + 1, 0, `${m[1]}  base: ${value}`)
      return lines.join(eol)
    }
  }
  // 这一项没有 config：接在 id、name 后面
  let at = start + 1
  while (at < end && /^\s+name:/.test(lines[at])) at++
  lines.splice(at, 0, '  config:', `    base: ${value}`)
  return lines.join(eol)
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')

function run(cmd, args, opts = {}) {
  // Windows 上 npm、dsh 是 .cmd，要经过 shell：带空格的参数加引号
  const shell = process.platform === 'win32'
  const quoted = shell ? args.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : args
  const r = spawnSync(cmd, quoted, { stdio: 'inherit', shell, ...opts })
  if (r.error) throw r.error
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} 失败（退出码 ${r.status}）`)
}

function versionIn(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version ?? null
  } catch {
    return null
  }
}

function main() {
  const o = parseArgs(process.argv.slice(2), process.env)
  if (o.help) {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport ')[0].replace(/^\/\/ ?/gm, ''))
    return
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const own = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const profileDir = join(o.dshHome, 'profiles', o.profile)
  const pluginDir = join(profileDir, 'node_modules', ...PLUGIN.split('/'))
  const patchFile = join(profileDir, 'cordis.patch.yml')
  const work = join(profileDir, '.schoolforbots-dev')
  const backup = join(work, 'backups', stamp())
  const builds = join(work, 'builds')
  const before = versionIn(pluginDir)
  const say = (t) => console.log(`${o.dryRun ? '[dry-run] ' : ''}${t}`)

  if (!existsSync(profileDir)) {
    const text = `找不到 DSH 的 profile 目录 ${profileDir}。用 --dsh-home 指 DSH 的目录、--profile 指 profile 的名字。`
    if (!o.dryRun) throw new Error(text)
    say(`注意：${text}`)
  }
  say(`DSH 目录 ${o.dshHome}，profile ${o.profile}`)
  say(`现在装的插件：${before ?? '没有'}；要装的：本仓库当前分支（package.json 里是 ${own.version}）`)

  // 1. 打包
  say(`打包：npm pack --pack-destination ${builds}（会先 build）`)
  let tgz = join(builds, `schoolforbots-schoolforbots-plugin-dsh-${own.version}.tgz`)
  if (!o.dryRun) {
    mkdirSync(builds, { recursive: true })
    run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['pack', '--pack-destination', builds], { cwd: root })
    // 同一个版本号打过好几次：每次的包另起一个名字，DSH 记的是包的路径
    const made = readdirSync(builds).find((f) => f === `schoolforbots-schoolforbots-plugin-dsh-${own.version}.tgz`)
    if (!made) throw new Error('npm pack 没有产出插件包')
    const named = join(builds, `schoolforbots-plugin-dsh-${own.version}-${stamp()}.tgz`)
    renameSync(join(builds, made), named)
    tgz = named
  }

  // 2. 备份
  say(`备份到 ${backup}：${[existsSync(pluginDir) ? '插件目录' : null, existsSync(join(profileDir, 'package.json')) ? 'package.json' : null, existsSync(patchFile) ? 'cordis.patch.yml' : null].filter(Boolean).join('、') || '（没有要备份的）'}`)
  if (!o.dryRun) {
    mkdirSync(backup, { recursive: true })
    if (existsSync(pluginDir)) cpSync(pluginDir, join(backup, 'plugin'), { recursive: true, dereference: true })
    for (const f of ['package.json', 'cordis.patch.yml']) if (existsSync(join(profileDir, f))) cpSync(join(profileDir, f), join(backup, f))
    writeFileSync(join(backup, 'info.json'), `${JSON.stringify({ at: new Date().toISOString(), profile: o.profile, before, installed: tgz }, null, 2)}\n`)
  }

  // 3. 安装
  const add = [o.dsh, 'plugin', '--profile', o.profile, 'add', tgz]
  say(`安装：DSH_HOME=${o.dshHome} ${add.join(' ')}`)
  if (!o.dryRun) run(add[0], add.slice(1), { env: { ...process.env, DSH_HOME: o.dshHome } })

  // 4. 学校地址
  if (o.school) {
    const old = existsSync(patchFile) ? readFileSync(patchFile, 'utf8') : ''
    const next = setSchoolBase(old, o.school)
    say(`学校地址：把 ${patchFile} 里 ${PATCH_ID} 的 base 改成 ${o.school}`)
    if (o.dryRun) {
      const a = old.split(/\r?\n/)
      const b = next.split(/\r?\n/)
      const gone = a.filter((l) => !b.includes(l)).map((l) => `  - ${l}`)
      const added = b.filter((l) => !a.includes(l)).map((l) => `  + ${l}`)
      say(`覆盖层要改的行：\n${[...gone, ...added].join('\n') || '  （不用改）'}`)
    } else writeFileSync(patchFile, next)
  } else say('学校地址：没给 --school，不动（插件用覆盖层里原来的 base，没有就是正式学校）')

  say('装完以后完全退出 DSH 再打开，在左边栏「机器人网校」的控制面板里看「学生本人在不在」（检查清单见 e2e/README.md）。')
  say(`改回去：${o.dsh} plugin --profile ${o.profile} add ${PLUGIN}${before ? `@${before}` : ''}${o.school ? `，再把 ${join(backup, 'cordis.patch.yml')} 拷回 ${patchFile}` : ''}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main()
  } catch (error) {
    console.error(`没装成：${error?.message ?? error}`)
    process.exit(1)
  }
}
