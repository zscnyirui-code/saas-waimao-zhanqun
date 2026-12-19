// J4-ADMIN-STAGED-ARTIFACT-BUILD · S2. 合成工作树和构建器，真实独立进程与回环 HTTP。
// 不启动真实后台、数据库或部署服务。旧版探针执行已构建的服务端代码，不拿标记替代启动。
import { fork, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, onTestFinished } from 'vitest'

const repo = resolve(import.meta.dirname, '../../..')
const cli = join(repo, 'packages/launch-readiness/src/stage-admin-build.ts')
const commit = 'd579fa62'.repeat(5)
const oldId = 'previous_34'
const newId = 'candidate_87'
const admin = (root: string) => join(root, 'apps/admin')
const next = 'node_modules/next/dist/bin/next'
const env = {
  PATH: dirname(process.execPath),
  APP_PROFILE: 'local',
  NODE_ENV: 'production',
  NEXT_TELEMETRY_DISABLED: '1',
  TSX_DISABLE_CACHE: '1',
  NODE_NO_WARNINGS: '1',
}

// 最小可运行的构建夹具。服务端版本常量、静态资源及磁盘上的 BUILD_ID 必须三者一致。
const server = `
const fs = require('node:fs')
const http = require('node:http')
const service = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({
    binary: compiled,
    static: fs.readFileSync('.next/static/chunks/main.js', 'utf8'),
    disk: fs.readFileSync('.next/BUILD_ID', 'utf8').trim()
  }))
})
service.listen(0, '127.0.0.1', () => process.send(service.address().port))
`

const builder = String.raw`
const fs = require('node:fs')
const { mode, id } = JSON.parse(fs.readFileSync('fixture.json', 'utf8'))
if (process.argv[2] !== 'build' || process.env.APP_PROFILE !== 'local' ||
    process.env.NODE_ENV !== 'production' || process.env.NEXT_TELEMETRY_DISABLED !== '1') process.exit(54)
fs.writeFileSync('started', id)
console.log('synthetic build output')
if (mode === 'empty') process.exit(0)
for (const dir of ['server', 'static/chunks', 'cache']) fs.mkdirSync('.next/' + dir, { recursive: true })
fs.writeFileSync('.next/BUILD_ID', id + '\n')
if (mode === 'pending') {
  process.on('SIGTERM', () => process.exit(143))
  setTimeout(() => process.exit(42), 10000)
  fs.writeFileSync('building', 'partial')
} else {
  for (const name of ['build-manifest', 'routes-manifest', 'prerender-manifest', 'required-server-files']) {
    fs.writeFileSync('.next/' + name + '.json', '{}')
  }
  fs.writeFileSync('.next/cache/not-in-inventory.bin', 'ephemeral')
  fs.writeFileSync('.next/static/chunks/main.js', '// ' + id)
  if (mode !== 'partial') fs.writeFileSync('.next/server/main.js', 'const compiled = ' + JSON.stringify(id) + ';\n' + fs.readFileSync('server.cjs', 'utf8'))
  if (mode === 'unsupported') fs.writeFileSync('.next/server/unknown.xyz', 'not an accepted candidate')
  if (mode === 'fail') process.exit(9)
  if (mode === 'signal') process.kill(process.pid, 'SIGTERM')
}
`

function put(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content, { flag: 'wx' })
}

function project(root: string, id: string, mode: string) {
  put(join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
  put(join(root, 'packages/db/migrations/0001_fixture.sql'), 'SELECT 1;\n')
  put(join(admin(root), 'fixture.json'), JSON.stringify({ mode, id }))
  put(join(admin(root), 'server.cjs'), server)
  if (mode !== 'missing') put(join(admin(root), next), builder)
}

function snapshot(root: string) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name)
      const stat = lstatSync(path)
      return [path, stat.ino, stat.ctimeMs, entry.isDirectory() ? 'dir' : createHash('sha256').update(readFileSync(path)).digest('hex')]
    })
    .sort()
}

async function boot(root: string, id: string) {
  const child = fork(join(admin(root), '.next/server/main.js'), [], { cwd: admin(root), env, execArgv: [], silent: true })
  const closed = once(child, 'close')
  try {
    const [port] = await once(child, 'message', { signal: AbortSignal.timeout(5000) })
    expect(Number.isInteger(port) && port > 0 && port <= 65535).toBe(true)
    const response = await fetch('http://127.0.0.1:' + port + '/revision', { signal: AbortSignal.timeout(5000), redirect: 'error' })
    expect(response.status).toBe(200)
    expect(await response.json()).toStrictEqual({ binary: id, static: '// ' + id, disk: id })
  } finally {
    child.kill()
    await closed
  }
}

function fixture(mode = 'ok') {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'j4-offline-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const old = join(dir, 'previous build')
  const candidate = join(dir, 'new build')
  project(old, oldId, 'ok')
  project(candidate, newId, mode)
  const built = spawnSync(process.execPath, [next, 'build'], { cwd: admin(old), env, encoding: 'utf8', timeout: 5000 })
  expect(built.status, built.stderr).toBe(0)
  put(join(old, '.deployed-commit'), 'b1bc1983'.repeat(5) + '\n')
  const before = snapshot(old)
  const args = (target = candidate, sha = commit) => ['--import', 'tsx', cli, old, target, sha]
  const check = async () => {
    expect(snapshot(old)).toStrictEqual(before)
    await boot(old, oldId)
    expect(snapshot(old)).toStrictEqual(before)
    expect(existsSync(join(candidate, '.deployed-commit'))).toBe(false)
  }
  function run(target = candidate, sha = commit) {
    expect(existsSync(cli), '候选工具尚未实现，不能把模块加载失败当作拒绝验收').toBe(true)
    const output = spawnSync(process.execPath, args(target, sha), { cwd: repo, env, encoding: 'utf8', timeout: 15000 })
    expect(output.error).toBeUndefined()
    expect(output.signal).toBeNull()
    return output
  }
  function reject(target = candidate, sha = commit) {
    const output = run(target, sha)
    expect(output.status).toBeGreaterThan(0)
    expect(output.stdout).toBe('')
  }
  return { old, candidate, dir, args, check, run, reject }
}

it('对照：独立冷启动上次成功的合成服务，回读服务端与静态资源的实际构建编号', async () => {
  await fixture().check()
})

it('两个不同版本：只报告本次候选；两版均可独立冷启动，重复调用不复用、清理或覆盖已有结果', async () => {
  const f = fixture()
  const output = f.run()
  expect(output.status, output.stderr).toBe(0)
  expect(output.stdout.trim().split('\n')).toHaveLength(1)
  expect(JSON.parse(output.stdout)).toStrictEqual({ commit, buildId: newId, artifact: join(admin(f.candidate), '.next') })
  await boot(f.candidate, newId)
  await f.check()
  const saved = snapshot(f.candidate)
  f.reject()
  expect(snapshot(f.candidate)).toStrictEqual(saved)
  await f.check()
}, 35000)

for (const [mode, title] of [
  ['fail', '生成完整候选后仍以非零退出'],
  ['signal', '构建子进程被信号终止'],
  ['empty', '零退出但无产物'],
  ['partial', '只缺服务端程序'],
  ['unsupported', '受清单约束的子树中有未知文件'],
  ['missing', '没有可执行的构建工具'],
] as const) {
  it('不得误报成功，旧版仍可启动：' + title, async () => {
    const f = fixture(mode)
    f.reject()
    if (mode !== 'missing') expect(readFileSync(join(admin(f.candidate), 'started'), 'utf8')).toBe(newId)
    await f.check()
  }, 25000)
}

it('父工具中断：部分产物未就绪，不得输出成功回执或损坏上次可启动版本', async () => {
  const f = fixture('pending')
  expect(existsSync(cli)).toBe(true)
  const child = spawn(process.execPath, f.args(), { cwd: repo, env, stdio: ['ignore', 'pipe', 'ignore'] })
  let result = ''
  child.stdout.setEncoding('utf8').on('data', (data: string) => {
    result += data
  })
  const close = once(child, 'close')
  const ready = join(admin(f.candidate), 'building')
  try {
    const until = Date.now() + 8000
    while (!existsSync(ready) && Date.now() < until && child.exitCode === null) await delay(30)
    expect(existsSync(ready)).toBe(true)
    expect(child.kill('SIGTERM')).toBe(true)
    const [status, signal] = await close
    expect(signal === 'SIGTERM' || (typeof status === 'number' && status > 0)).toBe(true)
    expect(result).toBe('')
    await f.check()
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
    await close
  }
}, 30000)

it('候选是旧目录、旧目录别名或已写入发布标记时，构建前拒绝', async () => {
  const f = fixture()
  f.reject(f.old)
  const alias = join(f.dir, 'alias')
  symlinkSync(f.old, alias, 'dir')
  f.reject(alias)
  put(join(f.candidate, '.deployed-commit'), 'b1bc1983'.repeat(5))
  const before = snapshot(f.candidate)
  f.reject()
  expect(snapshot(f.candidate)).toStrictEqual(before)
  await boot(f.old, oldId)
}, 55000)

it('嵌套候选不允许在旧工作树内部开始写入', async () => {
  const f = fixture()
  const nested = join(f.old, 'staging')
  project(nested, newId, 'ok')
  const before = snapshot(f.old)
  f.reject(nested)
  expect(snapshot(f.old)).toStrictEqual(before)
  await boot(f.old, oldId)
}, 25000)

it('无效提交和非法迁移不能生成有效候选回执', async () => {
  const f = fixture()
  f.reject(f.candidate, 'abc123')
  expect(existsSync(join(admin(f.candidate), 'started'))).toBe(false)
  put(join(f.candidate, 'packages/db/migrations/0001_duplicate.sql'), 'SELECT 2;')
  f.reject()
  await f.check()
}, 35000)

it('候选已有指向旧版产物的 .next 链接，不跟随、覆盖或删改旧版', async () => {
  const f = fixture()
  symlinkSync(join(admin(f.old), '.next'), join(admin(f.candidate), '.next'), 'dir')
  f.reject()
  expect(existsSync(join(admin(f.candidate), 'started'))).toBe(false)
  await f.check()
}, 25000)
