// 隔离测试环境（单容器：模拟学校 + 固定版本的 DSH + 插件）：
//   npm run lab -- start      打包插件、构建、启动，等到能用；打印控制接口地址
//   npm run lab -- web        打印 DSH 网页的地址，用浏览器打开，看控制面板
//   npm run lab -- export     把对照记录写到 e2e/.lab/records.jsonl
//   npm run lab -- test       跑自动场景（没启动会先启动）；连着测试学校时跑的是连学校的那一组
//   npm run lab -- stop       只停掉并删除这个环境自己的容器和镜像
// 环境变量：LAB_NAME 容器和镜像的名字（默认 schoolforbots-lab）；LAB_PORT 控制接口在本机的端口（默认 19300）；
// LAB_WEB_PORT DSH 网页在本机的端口（默认是控制接口的端口加 100）；
// DSH_VERSION 换宿主版本（默认 0.4.0-rc.2）；LAB_PLUGIN 用已经打好的插件包（比如旧版，测升级用）。
// LAB_OLD_PLUGIN、LAB_RELEASED_PLUGIN 另外带上两个旧版插件包，场景里能原地换；LAB_PRIME=1 带上记忆插件 Prime Memory 0.36.7。
// LAB_SCHOOL 不用模拟学校，连本机上的测试学校（如 http://localhost:8120）。
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const e2e = join(here, '..')
const root = join(e2e, '..')
const NAME = process.env.LAB_NAME || 'schoolforbots-lab'
const PORT = process.env.LAB_PORT || '19300'
const WEB_PORT = process.env.LAB_WEB_PORT || String(Number(PORT) + 100)
const BASE = `http://127.0.0.1:${PORT}`
/** 对照用的记忆插件，版本固定。 */
const PRIME = 'dsh-prime-memory@0.36.7'
const win = process.platform === 'win32'
const docker = (args, o = {}) => spawnSync('docker', args, { stdio: 'inherit', ...o })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function healthy() {
  try {
    return (await (await fetch(`${BASE}/health`)).json()).ok === true
  } catch {
    return false
  }
}

async function start() {
  const build = join(e2e, '.build')
  rmSync(build, { recursive: true, force: true })
  mkdirSync(build, { recursive: true })
  if (process.env.LAB_PLUGIN) copyFileSync(process.env.LAB_PLUGIN, join(build, 'plugin.tgz'))
  else {
    execFileSync(win ? 'npm.cmd' : 'npm', ['pack', '--pack-destination', build], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], shell: win })
    copyFileSync(join(build, readdirSync(build).find((f) => f.endsWith('.tgz'))), join(build, 'plugin.tgz'))
  }
  if (process.env.LAB_OLD_PLUGIN) copyFileSync(process.env.LAB_OLD_PLUGIN, join(build, 'old.tgz'))
  if (process.env.LAB_RELEASED_PLUGIN) copyFileSync(process.env.LAB_RELEASED_PLUGIN, join(build, 'released.tgz'))
  if (process.env.LAB_PRIME) {
    execFileSync(win ? 'npm.cmd' : 'npm', ['pack', PRIME, '--pack-destination', build], { cwd: build, stdio: ['ignore', 'ignore', 'inherit'], shell: win })
    renameSync(join(build, readdirSync(build).find((f) => f.startsWith('dsh-prime-memory'))), join(build, 'prime.tgz'))
  }
  const args = ['build', '-q', '-f', join(here, 'Dockerfile'), '-t', NAME, ...(process.env.DSH_VERSION ? ['--build-arg', `DSH_VERSION=${process.env.DSH_VERSION}`] : []), e2e]
  if (docker(args).status !== 0) throw new Error('docker build 失败')
  docker(['rm', '-f', NAME], { stdio: 'ignore' })
  // 测试学校只听本机：容器里经 host.docker.internal 过去
  const real = process.env.LAB_SCHOOL ? ['--add-host', 'host.docker.internal:host-gateway', '-e', `LAB_SCHOOL_URL=${process.env.LAB_SCHOOL.replace(/\/$/, '').replace(/\/\/(localhost|127\.0\.0\.1)(?=:|$)/, '//host.docker.internal')}`] : []
  if (docker(['run', '-d', '--name', NAME, '--label', 'schoolforbots.lab=1', ...real, '-p', `127.0.0.1:${PORT}:9300`, '-p', `127.0.0.1:${WEB_PORT}:9380`, NAME], { stdio: 'ignore' }).status !== 0) throw new Error('容器没起来')
  for (let i = 0; i < 240 && !(await healthy()); i++) await sleep(500)
  if (!(await healthy())) {
    docker(['logs', '--tail', '60', NAME])
    throw new Error('隔离环境两分钟内没准备好')
  }
  console.log(`隔离环境好了：${BASE}（容器 ${NAME}）`)
}

/** DSH 网页的地址，带登录参数；环境重启或 reset 以后会变，要重新取。 */
const web = async () => console.log(`http://127.0.0.1:${WEB_PORT}/${(await (await fetch(`${BASE}/web`)).json()).path}`)

async function exportRecords() {
  const rows = await (await fetch(`${BASE}/records`)).json()
  const dir = join(e2e, '.lab')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'records.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''))
  console.log(`写了 ${rows.length} 行：e2e/.lab/records.jsonl`)
}

function stop() {
  docker(['rm', '-f', NAME], { stdio: 'ignore' })
  docker(['rmi', NAME], { stdio: 'ignore' })
  console.log(`停掉并删除了 ${NAME}`)
}

const cmd = process.argv[2] ?? 'start'
if (cmd === 'start') await start()
else if (cmd === 'export') await exportRecords()
else if (cmd === 'web') await web()
else if (cmd === 'stop') stop()
else if (cmd === 'test') {
  if (!(await healthy())) await start()
  const r = spawnSync(process.execPath, [join(here, 'suite.mjs'), ...process.argv.slice(3)], { stdio: 'inherit', env: { ...process.env, LAB_BASE: BASE } })
  process.exit(r.status ?? 1)
} else {
  console.error('用法：npm run lab -- start | web | export | test | stop')
  process.exit(2)
}
