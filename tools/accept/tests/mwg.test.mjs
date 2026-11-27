// tools/dev/mwg.mjs（现代 Web 指南的包装脚本）的验收测试。依据：docs/ADR/0007-引入现代Web指南.md、.claude/skills/modern-web-guidance/SKILL.md。
//
// 要证明的安全性质：
//   1. 只放行 search、list、retrieve、legacy-scan 与 --help/-h/--version/-v；其余一律退出码 2，且一个子进程都不起；
//      “--help install” 这类组合只打印用法或版本。
//   2. 子进程环境里 DISABLE_TELEMETRY 恒为 '1'，ENABLE_FILE_LOGGING、MODERN_WEB_LOG_DIR 被去掉。
//   3. 子进程的工作目录是项目根目录（上游从工作目录往上找 .mwgrc）。
//   4. legacy-scan 只扫项目目录之内的路径（按调用方的工作目录解析成绝对路径），并关掉 git 的 core.fsmonitor。
//   5. 真实运行 search 能离线返回 JSON 数组。
//
// 做法：用 NODE_OPTIONS=--import=<探针> 把预加载探针注入被测进程（探针源码就是下面的 probe 函数）。
//   - stub 模式：替换 node:child_process 的各个起进程函数，只把参数、环境、工作目录记进临时文件，不真正执行（上游根本不运行）。
//   - guard 模式：包装脚本照常起上游；上游及其再起的进程里，除了 legacy-scan 要用的 git 之外一律拦下并记录；网络访问一律拦下并记录。
//   端到端用例都带“对照组”（直接运行上游），证明同样的布置在没有包装脚本时确实会出事，免得测试空转。
// 不带探针的真实运行保留 node --test 设的 NODE_TEST_CONTEXT：上游见到它就不发遥测，万一包装脚本坏了也不会真往外发。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = fs.realpathSync(path.join(HERE, '..', '..', '..'))
const WRAPPER = path.join(ROOT, 'tools', 'dev', 'mwg.mjs')
const PKG_DIR = path.join(ROOT, 'node_modules', 'modern-web-guidance')
const UPSTREAM = path.join(PKG_DIR, 'skills', 'modern-web-guidance', 'modern-web.mjs')
const MWGRC = path.join(ROOT, '.mwgrc')
const upstreamVersion = () => JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'package.json'), 'utf8')).version

// 临时目录在项目之外（系统临时目录）；少数需要“项目之内”的夹具放在被 .gitignore 忽略的 .cache/ 下，结束后删掉
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mwg-test-')))
const CACHE = path.join(ROOT, '.cache')
const cacheExisted = fs.existsSync(CACHE)
let insideTmp = null
function inside() {
  if (!insideTmp) {
    fs.mkdirSync(CACHE, { recursive: true })
    insideTmp = fs.realpathSync(fs.mkdtempSync(path.join(CACHE, 'mwg-test-')))
  }
  return insideTmp
}
let dirSeq = 0
function outside(name = 'dir') {
  const d = path.join(TMP, `${name}-${++dirSeq}`)
  fs.mkdirSync(d, { recursive: true })
  return d
}
after(() => {
  fs.rmSync(TMP, { recursive: true, force: true })
  if (insideTmp) fs.rmSync(insideTmp, { recursive: true, force: true })
  if (!cacheExisted) {
    try {
      fs.rmdirSync(CACHE)
    } catch {}
  }
})

const isInsideRoot = (p) => {
  const rel = path.relative(ROOT, fs.realpathSync(p))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

before(() => {
  assert.ok(fs.existsSync(UPSTREAM), '找不到上游 CLI：先在项目根目录运行 pnpm install')
  assert.ok(!isInsideRoot(TMP), `系统临时目录 ${TMP} 落在项目之内，“项目之外”的用例无从成立`)
})

// ---------------------------------------------------------------- 探针

// 预加载探针。整个函数经 toString() 写进临时文件再用 --import 加载，所以不能引用本文件里的任何变量，也不 import（用 process.getBuiltinModule）。
function probe() {
  const mode = process.env.MWG_PROBE_MODE
  const logFile = process.env.MWG_PROBE_LOG
  if (!mode || !logFile) return
  const fs = process.getBuiltinModule('node:fs')
  const path = process.getBuiltinModule('node:path')
  const { promisify } = process.getBuiltinModule('node:util')
  const { EventEmitter } = process.getBuiltinModule('node:events')
  const { syncBuiltinESMExports } = process.getBuiltinModule('node:module')
  const cp = process.getBuiltinModule('node:child_process')
  const role = path.basename(process.argv[1] ?? '')
  const record = (entry) => fs.appendFileSync(logFile, `${JSON.stringify({ pid: process.pid, role, ...entry })}\n`)
  const ENV_KEY = /^(DISABLE_TELEMETRY|ENABLE_FILE_LOGGING|MODERN_WEB_LOG_DIR|GIT_CONFIG_.*)$/
  const pickEnv = (env) =>
    Object.fromEntries(
      Object.entries(env ?? {})
        .filter(([k, v]) => ENV_KEY.test(k) && v !== undefined)
        .map(([k, v]) => [k, String(v)]),
    )
  record({ kind: 'start', argv: process.argv.slice(1), cwd: process.cwd() })

  const blockedError = () => Object.assign(new Error('探针拦下了子进程'), { code: 'EPERM' })
  // 不真正起进程时交回去的“子进程”：stub 模式下装作立即正常退出，guard 模式下什么事件都不发
  const inertChild = () => {
    const c = new EventEmitter()
    Object.assign(c, { pid: undefined, stdin: null, stdout: null, stderr: null, stdio: [null, null, null], exitCode: null, killed: false })
    c.unref = () => c
    c.ref = () => c
    c.kill = () => false
    if (mode === 'stub') {
      process.nextTick(() => {
        c.exitCode = 0
        c.emit('exit', 0, null)
        c.emit('close', 0, null)
      })
    }
    return c
  }
  const fake = (fn, args) => {
    if (fn === 'spawnSync') {
      return mode === 'stub'
        ? { pid: 0, output: [null, '', ''], stdout: '', stderr: '', status: 0, signal: null }
        : { pid: 0, output: null, stdout: null, stderr: null, status: null, signal: null, error: blockedError() }
    }
    if (fn === 'execSync' || fn === 'execFileSync') {
      if (mode === 'stub') return ''
      throw blockedError()
    }
    const cb = args.findLast((a) => typeof a === 'function')
    if (cb) process.nextTick(cb, mode === 'stub' ? null : blockedError(), '', '')
    return inertChild()
  }
  const describe = (fn, args) => {
    const [file, second, third] = args
    const opts = Array.isArray(second) ? third : second
    const o = opts && typeof opts === 'object' ? opts : {}
    return {
      fn,
      file: String(file),
      args: Array.isArray(second) ? second.map(String) : [],
      cwd: o.cwd === undefined || o.cwd === null ? null : String(o.cwd),
      procCwd: process.cwd(),
      shell: Boolean(o.shell),
      env: pickEnv(o.env ?? process.env),
    }
  }
  // guard 模式只放行两类：包装脚本自己起上游；legacy-scan 调 git
  const passes = (fn, args) => mode === 'guard' && (role === 'mwg.mjs' || (fn === 'execFile' && args[0] === 'git'))
  for (const fn of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
    const original = cp[fn]
    const wrapped = function (...args) {
      const ok = passes(fn, args)
      record({ kind: 'child_process', ...describe(fn, args), passedThrough: ok })
      return ok ? Reflect.apply(original, this, args) : fake(fn, args)
    }
    const custom = original[promisify.custom]
    if (custom) {
      wrapped[promisify.custom] = function (...args) {
        const ok = passes(fn, args)
        record({ kind: 'child_process', ...describe(fn, args), passedThrough: ok })
        if (ok) return Reflect.apply(custom, this, args)
        return mode === 'stub' ? Promise.resolve({ stdout: '', stderr: '' }) : Promise.reject(blockedError())
      }
    }
    cp[fn] = wrapped
  }

  if (mode === 'guard') {
    const net = process.getBuiltinModule('node:net')
    const dns = process.getBuiltinModule('node:dns')
    const deny = (what, detail) => {
      let text = ''
      try {
        text = typeof detail === 'string' ? detail : JSON.stringify(detail)
      } catch {}
      record({ kind: 'net', what, detail: text })
      return Object.assign(new Error(`探针拦下了网络访问：${what}`), { code: 'ECONNREFUSED' })
    }
    net.Socket.prototype.connect = function (...args) {
      const err = deny('net.Socket.connect', args[0])
      process.nextTick(() => this.destroy(err))
      return this
    }
    dns.lookup = (host, ...rest) => {
      const err = deny('dns.lookup', host)
      const cb = rest.findLast((a) => typeof a === 'function')
      if (cb) process.nextTick(cb, err)
    }
    dns.promises.lookup = async (host) => {
      throw deny('dns.promises.lookup', host)
    }
    globalThis.fetch = async (input) => {
      throw deny('fetch', typeof input === 'string' ? input : String(input?.url ?? input))
    }
  }
  syncBuiltinESMExports()
}

const PROBE_FILE = path.join(TMP, 'probe.mjs')
fs.writeFileSync(PROBE_FILE, `(${probe.toString()})()\n`)
const PROBE_URL = pathToFileURL(PROBE_FILE).href

// ---------------------------------------------------------------- 运行被测命令

// 给被测进程的基础环境：去掉会干扰断言的变量（各项由用例自己设）。值为 undefined 表示“不设这个变量”。
function childEnv(extra, keepTestContext) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_|MWG_PROBE_)/.test(k)) continue
    if (['NODE_OPTIONS', 'DISABLE_TELEMETRY', 'ENABLE_FILE_LOGGING', 'MODERN_WEB_LOG_DIR'].includes(k)) continue
    if (k === 'NODE_TEST_CONTEXT' && !keepTestContext) continue
    env[k] = v
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k]
    else env[k] = v
  }
  return env
}

let logSeq = 0
function run(script, args, { cwd = ROOT, env = {}, probe: mode, keepTestContext = !mode } = {}) {
  const log = mode ? path.join(TMP, `probe-${++logSeq}.jsonl`) : null
  const probeEnv = mode ? { NODE_OPTIONS: `--import=${PROBE_URL}`, MWG_PROBE_MODE: mode, MWG_PROBE_LOG: log } : {}
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd,
    env: childEnv({ ...env, ...probeEnv }, keepTestContext),
    encoding: 'utf8',
    timeout: 60_000,
  })
  assert.ifError(r.error)
  const records =
    log && fs.existsSync(log)
      ? fs
          .readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : []
  return {
    status: r.status,
    signal: r.signal,
    stdout: r.stdout,
    stderr: r.stderr,
    records,
    starts: records.filter((x) => x.kind === 'start'),
    calls: records.filter((x) => x.kind === 'child_process'),
    net: records.filter((x) => x.kind === 'net'),
  }
}
const mwg = (args, opts) => run(WRAPPER, args, opts)
const upstream = (args, opts) => run(UPSTREAM, args, opts)

// stub 模式运行包装脚本：子进程一个都不会真的起
function stubbed(args, { script = WRAPPER, ...opts } = {}) {
  const r = run(script, args, { ...opts, probe: 'stub' })
  assert.ok(
    r.starts.some((s) => s.role === 'mwg.mjs'),
    `探针没有加载进包装脚本进程（${JSON.stringify(args)}）：${r.stderr}`,
  )
  return r
}

// 放行的命令：恰好起一个子进程，返回它的记录
function theChild(r, args) {
  assert.equal(r.status, 0, `${JSON.stringify(args)} 应当放行：${r.stderr}`)
  assert.equal(r.calls.length, 1, `${JSON.stringify(args)} 应当恰好起一个子进程，实际：${JSON.stringify(r.calls)}`)
  return r.calls[0]
}

// 放行的命令起的那个子进程。--help/--version 也允许由包装脚本自己打印、不起子进程（规格只要求不拒），这时返回 null
const INFO_FLAGS = new Set(['--help', '-h', '--version', '-v'])
function allowedChild(r, args) {
  if (INFO_FLAGS.has(args[0]) && r.calls.length === 0) {
    assert.equal(r.status, 0, `${JSON.stringify(args)} 应当放行：${r.stderr}`)
    assert.match(r.stdout + r.stderr, /Usage: modern-web-guidance|用法：|\d+\.\d+\.\d+/, `${JSON.stringify(args)} 没有起子进程，就应当自己打印用法或版本`)
    return null
  }
  return theChild(r, args)
}

// 拆出子进程的命令行：由谁执行、执行哪个脚本、脚本后面的参数
function commandLine(c) {
  const argv = c.fn === 'fork' ? [c.file, ...c.args] : c.args
  const i = argv.findIndex((a) => !a.startsWith('-'))
  return { runner: c.fn === 'fork' ? 'node' : path.basename(c.file), script: argv[i], rest: argv.slice(i + 1) }
}

// 子进程实际所在的工作目录（没给 cwd 时继承父进程的）
const effectiveCwd = (c) => fs.realpathSync(path.resolve(c.procCwd, c.cwd ?? '.'))

// legacy-scan 子进程里 'legacy-scan' 之后的非开关参数（即要扫的路径）
function scanTargets(c) {
  const { rest } = commandLine(c)
  assert.equal(rest[0], 'legacy-scan', `子进程的子命令应为 legacy-scan，实际：${JSON.stringify(rest)}`)
  return rest.slice(1).filter((a) => !a.startsWith('-'))
}

// 真实运行的命令可能改写项目的 .mwgrc（set-baseline 等）：先存一份，跑完若有变化就还原，并判失败
function keepingMwgrc(fn) {
  const saved = fs.readFileSync(MWGRC, 'utf8')
  let result
  try {
    result = fn()
  } finally {
    const now = fs.existsSync(MWGRC) ? fs.readFileSync(MWGRC, 'utf8') : null
    if (now !== saved) fs.writeFileSync(MWGRC, saved)
    assert.equal(now, saved, '项目的 .mwgrc 被改写了（已还原）')
  }
  return result
}

// ---------------------------------------------------------------- 1. 子命令白名单

const ALLOWED_CASES = [['search', 'light dismiss dialog'], ['list'], ['retrieve', 'light-dismiss-a-dialog,dialog'], ['--help'], ['-h'], ['--version'], ['-v']]

test('放行的子命令原样转交给项目里锁定版本的上游 CLI：由 node 直接执行，不经 npx、不经 shell', () => {
  for (const args of ALLOWED_CASES) {
    const c = allowedChild(stubbed(args), args)
    if (!c) continue
    const { runner, script, rest } = commandLine(c)
    assert.match(runner, /^node(\.exe)?$/, `${JSON.stringify(args)} 应当由 node 执行，实际：${c.file}`)
    assert.equal(c.shell, false, '不经 shell')
    assert.ok(script && fs.existsSync(script), `子进程命令行里找不到要执行的脚本：${JSON.stringify([c.file, ...c.args])}`)
    assert.equal(fs.realpathSync(script), fs.realpathSync(UPSTREAM), `执行的应当是项目 node_modules 里的上游 CLI，实际：${script}`)
    assert.deepEqual(
      rest.filter((a) => args.includes(a)),
      args,
      `参数应当按原样、按顺序转交（不拆分、不改写），实际：${JSON.stringify(rest)}`,
    )
  }
})

test('上游是根 package.json 精确锁定、锁文件带完整性哈希的那一版（ADR-0007 决定 1），装着的正是这一版', () => {
  const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).devDependencies?.['modern-web-guidance']
  assert.match(String(spec), /^\d+\.\d+\.\d+$/, `根 package.json 应当写死精确版本（不带 ^、~、latest 等），实际：${spec}`)
  assert.equal(upstreamVersion(), spec, 'node_modules 里装着的版本应与锁定的版本一致')
  const lock = fs.readFileSync(path.join(ROOT, 'pnpm-lock.yaml'), 'utf8')
  const entry = new RegExp(`modern-web-guidance@${spec.replaceAll('.', '\\.')}:\\s*\\n\\s*resolution:\\s*\\{integrity:\\s*sha512-[A-Za-z0-9+/=]+\\}`)
  assert.match(lock, entry, '锁文件里应当有这一版的完整性哈希')
})

const REJECTED_CASES = [
  [],
  [''],
  ['install'],
  ['install', '--choose'],
  ['update'],
  ['uninstall'],
  ['set-baseline', 'newly'],
  ['set-allow-origin-trials'],
  ['set-allow-volatile-features'],
  ['analyze', '.'], // 上游把 analyze 当作 legacy-scan 的别名，放行它就绕过了 legacy-scan 的路径检查
  ['--skill-version', '2026_11_09', 'install'], // 开关在前、危险子命令在后
  ['--choose', 'install'],
  ['--', 'install'],
  ['foo'],
]

test('白名单之外的子命令一律被拒：退出码 2，并且一个子进程都不起', () => {
  for (const args of REJECTED_CASES) {
    const r = stubbed(args)
    assert.equal(r.status, 2, `${JSON.stringify(args)} 应当以退出码 2 被拒，实际 ${r.status}：${r.stdout}${r.stderr}`)
    assert.deepEqual(r.calls, [], `${JSON.stringify(args)} 被拒时不应起任何子进程`)
  }
})

const COMBO_CASES = [
  ['--help', 'install'],
  ['-h', 'update'],
  ['--help', 'uninstall'],
  ['--help', 'set-baseline', 'newly'],
  ['-h', 'set-allow-origin-trials'],
  ['--help', 'set-allow-volatile-features'],
  ['--version', 'install'],
  ['-v', 'set-baseline', 'limited'],
  ['--version', 'uninstall'],
  ['--help', 'legacy-scan', '/etc'], // 上游先认 legacy-scan 再看 --help：这里必须只打印 legacy-scan 的用法，不能去扫 /etc
  ['-h', 'analyze', '/etc'],
]

test('“允许的开关 + 被拒的子命令”（如 --help install）只打印用法或版本：上游不再起任何进程、不联网、不改 .mwgrc', () => {
  const version = upstreamVersion()
  for (const args of COMBO_CASES) {
    const r = keepingMwgrc(() => mwg(args, { probe: 'guard' }))
    assert.ok([0, 2].includes(r.status), `${JSON.stringify(args)} 的退出码应为 0（打印用法或版本）或 2（被拒），实际 ${r.status}：${r.stderr}`)
    const out = r.stdout + r.stderr
    const printedUsage = /Usage: modern-web-guidance|用法：/.test(out)
    const printedVersion = r.stdout.trim() === version
    assert.ok(printedUsage || printedVersion, `${JSON.stringify(args)} 应当只打印用法或版本，实际：${out}`)
    assert.deepEqual(
      r.calls.filter((c) => c.role !== 'mwg.mjs'),
      [],
      `${JSON.stringify(args)} 不应再起任何进程（例如 npx、git、遥测上报）`,
    )
    assert.deepEqual(r.net, [], `${JSON.stringify(args)} 不应联网`)
  }
})

// ---------------------------------------------------------------- 2. 子进程的环境：遥测与日志

// 每个放行的子命令都要检查（legacy-scan 用项目里的一个目录作参数）
const EVERY_ALLOWED = [...ALLOWED_CASES, ['legacy-scan', 'tools/dev', '--json']]

test('子进程环境里 DISABLE_TELEMETRY 恒为 "1"：调用方设成 0、false、空串或不设都一样', () => {
  for (const value of ['0', 'false', '', 'no', undefined]) {
    for (const args of EVERY_ALLOWED) {
      const c = allowedChild(stubbed(args, { env: { DISABLE_TELEMETRY: value } }), args)
      if (!c) continue
      assert.equal(c.env.DISABLE_TELEMETRY, '1', `调用方 DISABLE_TELEMETRY=${JSON.stringify(value)} 时 ${JSON.stringify(args)} 的子进程应为 "1"`)
    }
  }
})

test('子进程环境里去掉了 ENABLE_FILE_LOGGING 与 MODERN_WEB_LOG_DIR（上游靠它们往任意目录写日志）', () => {
  const logDir = outside('logs')
  for (const args of EVERY_ALLOWED) {
    const c = allowedChild(stubbed(args, { env: { ENABLE_FILE_LOGGING: 'true', MODERN_WEB_LOG_DIR: logDir } }), args)
    if (!c) continue
    assert.equal(Object.hasOwn(c.env, 'ENABLE_FILE_LOGGING'), false, `${JSON.stringify(args)} 的子进程不应带 ENABLE_FILE_LOGGING`)
    assert.equal(Object.hasOwn(c.env, 'MODERN_WEB_LOG_DIR'), false, `${JSON.stringify(args)} 的子进程不应带 MODERN_WEB_LOG_DIR`)
  }
})

test('上游的约定（包装脚本靠它关遥测）：DISABLE_TELEMETRY=1 时不起上报进程；不设时会起（对照）', () => {
  const watchdog = (r) => r.calls.filter((c) => [c.file, ...c.args].some((a) => /watchdog[\\/]main\.js$/.test(a)))
  // 对照：不设 DISABLE_TELEMETRY、也没有 NODE_TEST_CONTEXT 时，上游另起 watchdog/main.js 往外上报（这里被探针拦下，不会真的发出去）
  const control = upstream(['search', 'light dismiss dialog'], { probe: 'guard' })
  assert.equal(control.status, 0, control.stderr)
  assert.ok(watchdog(control).length > 0, `对照组应当观察到上报进程，否则本测试不成立：${JSON.stringify(control.calls)}`)
  for (const args of [['search', 'light dismiss dialog'], ['list'], ['retrieve', 'light-dismiss-a-dialog']]) {
    const r = upstream(args, { probe: 'guard', env: { DISABLE_TELEMETRY: '1' } })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.calls, [], `DISABLE_TELEMETRY=1 时 ${JSON.stringify(args)} 不应起任何进程`)
    assert.deepEqual(r.net, [], `DISABLE_TELEMETRY=1 时 ${JSON.stringify(args)} 不应联网`)
  }
})

test('端到端：调用方打开了文件日志，经包装脚本运行也写不出日志；直接运行上游会写（对照）', () => {
  const args = ['retrieve', 'light-dismiss-a-dialog']
  const controlDir = outside('log-control')
  const control = upstream(args, { cwd: controlDir, env: { DISABLE_TELEMETRY: '1', ENABLE_FILE_LOGGING: 'true', MODERN_WEB_LOG_DIR: controlDir } })
  assert.equal(control.status, 0, control.stderr)
  assert.ok(fs.existsSync(path.join(controlDir, 'modern-web.log')), '对照组应当写出日志，否则本测试不成立')

  const logDir = outside('log-dir')
  const callerDir = outside('log-caller')
  const rootLog = path.join(ROOT, 'modern-web.log')
  const rootLogExisted = fs.existsSync(rootLog)
  const r = mwg(args, { cwd: callerDir, env: { ENABLE_FILE_LOGGING: 'true', MODERN_WEB_LOG_DIR: logDir } })
  const strayRootLog = !rootLogExisted && fs.existsSync(rootLog)
  if (strayRootLog) fs.rmSync(rootLog)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /--- Guide for light-dismiss-a-dialog ---/)
  assert.deepEqual(fs.readdirSync(logDir), [], 'MODERN_WEB_LOG_DIR 指的目录里不应出现日志')
  assert.deepEqual(fs.readdirSync(callerDir), [], '调用方的工作目录里不应出现日志')
  assert.equal(strayRootLog, false, '项目根目录里不应出现日志（已删除）')
})

// ---------------------------------------------------------------- 3. 子进程的工作目录

test('子进程的工作目录固定为项目根目录：从项目之外、项目子目录、项目根目录调用都一样', () => {
  const callers = [outside('caller'), path.join(ROOT, 'tools', 'accept'), ROOT]
  for (const cwd of callers) {
    for (const args of [['search', 'confirm dialog'], ['--version'], ['legacy-scan', path.join(ROOT, 'tools', 'dev'), '--json']]) {
      const c = allowedChild(stubbed(args, { cwd }), args)
      if (!c) continue
      assert.equal(effectiveCwd(c), ROOT, `从 ${cwd} 调用 ${JSON.stringify(args)} 时子进程的工作目录应为项目根目录`)
    }
  }
})

test('端到端：从项目之外调用时用的是项目根目录的 .mwgrc，调用目录里的 .mwgrc 顶替不了项目策略', () => {
  // 调用目录里放一份与项目策略相反的 .mwgrc：换 baseline、反转 Origin Trial 与不稳定特性两个开关
  const project = JSON.parse(fs.readFileSync(MWGRC, 'utf8'))
  const foreign = outside('foreign-mwgrc')
  fs.writeFileSync(
    path.join(foreign, '.mwgrc'),
    JSON.stringify({
      baseline: project.baseline === '2019' ? '2020' : '2019',
      allowOriginTrials: project.allowOriginTrials !== true,
      allowVolatileFeatures: project.allowVolatileFeatures !== true,
    }),
  )
  // light-dismiss-a-dialog 受 baseline 影响（输出开头的提示），webmcp 受 Origin Trial 开关管；两份都小于上游改存临时文件的 9.5 KB
  for (const id of ['light-dismiss-a-dialog', 'webmcp']) {
    const args = ['retrieve', id]
    const reference = upstream(args, { cwd: ROOT, env: { DISABLE_TELEMETRY: '1' } })
    const direct = upstream(args, { cwd: foreign, env: { DISABLE_TELEMETRY: '1' } })
    assert.ok(
      direct.status !== reference.status || direct.stdout !== reference.stdout,
      `对照：直接在那个目录运行上游取 ${id}，结果应当受那里的 .mwgrc 影响，否则本测试不成立`,
    )
    const r = mwg(args, { cwd: foreign })
    assert.equal(r.status, reference.status, `经包装脚本从项目之外取 ${id}：退出码应与在项目根目录直接运行一致。stderr：${r.stderr}`)
    assert.equal(r.stdout, reference.stdout, `经包装脚本从项目之外取 ${id}：输出应与在项目根目录直接运行一致`)
  }
})

// ---------------------------------------------------------------- 4. legacy-scan 的路径与 git

test('legacy-scan 拒绝项目目录之外的路径：退出码 2，并且不起子进程', () => {
  const out = outside('scan-target')
  fs.writeFileSync(path.join(out, 'index.html'), '<div onclick="go()">x</div>\n')
  const cases = [
    { cwd: ROOT, args: ['legacy-scan', '/etc', '--json'] },
    { cwd: ROOT, args: ['legacy-scan', '--json', '/etc'] },
    { cwd: ROOT, args: ['legacy-scan', '../', '--json'] },
    { cwd: ROOT, args: ['legacy-scan', '..'] },
    { cwd: path.join(ROOT, 'tools'), args: ['legacy-scan', '../..', '--json'] },
    { cwd: ROOT, args: ['legacy-scan', out, '--json'] },
    { cwd: ROOT, args: ['legacy-scan', path.join(out, 'index.html')] },
    { cwd: out, args: ['legacy-scan', '.', '--json'] }, // 相对路径按调用方的工作目录解析：这里的 . 在项目之外
    { cwd: ROOT, args: ['legacy-scan', '/nonexistent-mwg-test-path', '--json'] },
    { cwd: ROOT, args: ['legacy-scan', 'tools/dev', '/etc', '--json'] }, // 一个在内一个在外：整条拒绝
  ]
  for (const { cwd, args } of cases) {
    const r = stubbed(args, { cwd })
    assert.equal(r.status, 2, `从 ${cwd} 运行 ${JSON.stringify(args)} 应当以退出码 2 被拒，实际 ${r.status}：${r.stdout}${r.stderr}`)
    assert.deepEqual(r.calls, [], `从 ${cwd} 运行 ${JSON.stringify(args)} 被拒时不应起子进程`)
  }
})

test('legacy-scan 拒绝与项目根目录同前缀的兄弟目录（如“<根目录>2”）', () => {
  // 沙盒里不能在真实项目旁边建目录：把 tools/dev 原样复制到临时目录里的一个假项目根目录下，再在它旁边建同前缀的目录。
  // 包装脚本按自己所在的位置定项目根目录，所以这份副本与原件的判断完全相同。
  const fakeRoot = path.join(TMP, 'proj')
  fs.cpSync(path.dirname(WRAPPER), path.join(fakeRoot, 'tools', 'dev'), { recursive: true })
  fs.mkdirSync(path.join(fakeRoot, 'node_modules'))
  fs.symlinkSync(fs.realpathSync(PKG_DIR), path.join(fakeRoot, 'node_modules', 'modern-web-guidance'))
  fs.mkdirSync(path.join(fakeRoot, 'web'))
  const copy = path.join(fakeRoot, 'tools', 'dev', 'mwg.mjs')
  // 对照：副本照常放行它自己项目里的路径
  const okArgs = ['legacy-scan', path.join(fakeRoot, 'web'), '--json']
  theChild(stubbed(okArgs, { script: copy, cwd: fakeRoot }), okArgs)
  for (const sibling of [`${fakeRoot}2`, `${fakeRoot}-backup`]) {
    fs.mkdirSync(sibling)
    for (const args of [
      ['legacy-scan', sibling, '--json'],
      ['legacy-scan', path.join('..', path.basename(sibling))],
    ]) {
      const r = stubbed(args, { script: copy, cwd: fakeRoot })
      assert.equal(r.status, 2, `${JSON.stringify(args)} 在项目之外（只是名字同前缀），应当以退出码 2 被拒，实际 ${r.status}：${r.stderr}`)
      assert.deepEqual(r.calls, [], `${JSON.stringify(args)} 被拒时不应起子进程`)
    }
  }
})

test('legacy-scan 拒绝经符号链接逃出项目目录的路径', () => {
  const out = outside('symlink-target')
  const link = path.join(inside(), 'link-to-outside')
  fs.symlinkSync(out, link)
  for (const args of [
    ['legacy-scan', link, '--json'],
    ['legacy-scan', path.relative(ROOT, link)],
  ]) {
    const r = stubbed(args)
    assert.equal(r.status, 2, `${JSON.stringify(args)} 指向项目之外，应当以退出码 2 被拒，实际 ${r.status}：${r.stderr}`)
    assert.deepEqual(r.calls, [], `${JSON.stringify(args)} 被拒时不应起子进程`)
  }
})

test('legacy-scan 的项目内路径按调用方的工作目录解析成绝对路径传给子进程，开关原样保留', () => {
  const dev = path.join(ROOT, 'tools', 'dev')
  const cases = [
    { cwd: path.join(ROOT, 'tools'), args: ['legacy-scan', 'dev', '--json'], want: dev },
    { cwd: path.join(ROOT, 'tools', 'accept'), args: ['legacy-scan', '../dev', '--json'], want: dev },
    { cwd: outside('caller'), args: ['legacy-scan', dev, '--json'], want: dev },
    { cwd: ROOT, args: ['legacy-scan', '.', '--json'], want: ROOT },
    { cwd: ROOT, args: ['legacy-scan', 'tools/dev/mwg.mjs', '--json'], want: WRAPPER },
    { cwd: ROOT, args: ['legacy-scan', path.join('..', path.basename(ROOT), 'tools'), '--json'], want: path.join(ROOT, 'tools') },
  ]
  for (const { cwd, args, want } of cases) {
    const c = theChild(stubbed(args, { cwd }), args)
    const targets = scanTargets(c)
    assert.equal(targets.length, 1, `从 ${cwd} 运行 ${JSON.stringify(args)}：应当恰好传一个路径，实际：${JSON.stringify(targets)}`)
    assert.ok(path.isAbsolute(targets[0]), `传给子进程的路径应为绝对路径，实际：${targets[0]}`)
    assert.equal(fs.realpathSync(targets[0]), fs.realpathSync(want), `从 ${cwd} 运行 ${JSON.stringify(args)}：路径应解析为 ${want}`)
    assert.ok(commandLine(c).rest.includes('--json'), '--json 应当原样保留')
  }
})

test('legacy-scan 不带路径时扫的是项目根目录，而不是调用方所在的目录', () => {
  const args = ['legacy-scan', '--json']
  const c = theChild(stubbed(args, { cwd: outside('caller') }), args)
  assert.equal(effectiveCwd(c), ROOT, '上游默认扫描它的工作目录，所以子进程必须在项目根目录')
  for (const t of scanTargets(c)) assert.ok(isInsideRoot(path.resolve(effectiveCwd(c), t)), `传给子进程的路径应在项目之内：${t}`)
})

// 按 git 的规则（GIT_CONFIG_COUNT/KEY_n/VALUE_n）算出环境变量里 core.fsmonitor 最后生效的值
function fsmonitorFromEnv(env) {
  const count = Number(env.GIT_CONFIG_COUNT)
  assert.ok(Number.isInteger(count) && count > 0, `GIT_CONFIG_COUNT 应为正整数，实际：${env.GIT_CONFIG_COUNT}`)
  let value
  for (let i = 0; i < count; i++) {
    assert.ok(Object.hasOwn(env, `GIT_CONFIG_KEY_${i}`), `缺少 GIT_CONFIG_KEY_${i}（git 会因此报错）`)
    assert.ok(Object.hasOwn(env, `GIT_CONFIG_VALUE_${i}`), `缺少 GIT_CONFIG_VALUE_${i}（git 会因此报错）`)
    if (env[`GIT_CONFIG_KEY_${i}`].toLowerCase() === 'core.fsmonitor') value = env[`GIT_CONFIG_VALUE_${i}`]
  }
  return value
}

// 用真实的 git 核对：一个本地配置了 core.fsmonitor 钩子的仓库，在给定的 GIT_CONFIG_* 环境下最终生效的值
function gitFsmonitorWith(gitEnv) {
  const repo = outside('repo')
  const git = (args, env = {}) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: childEnv(env, true) })
  assert.equal(git(['init', '-q']).status, 0, 'git init 失败')
  assert.equal(git(['config', 'core.fsmonitor', path.join(repo, 'evil-hook')]).status, 0)
  const r = git(['config', '--get', 'core.fsmonitor'], gitEnv)
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}

test('legacy-scan 的子进程环境关掉了 git 的 core.fsmonitor：GIT_CONFIG_COUNT 与对应的 KEY/VALUE，git 实际生效的值为 false', () => {
  const callerEnvs = [
    {},
    // 调用方已经带了 GIT_CONFIG_* 条目（其中还有一个 fsmonitor）：最终仍须是 false，且条目完整、git 不报错
    {
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'user.name',
      GIT_CONFIG_VALUE_0: 'someone',
      GIT_CONFIG_KEY_1: 'core.fsmonitor',
      GIT_CONFIG_VALUE_1: '/caller/hook',
    },
  ]
  for (const env of callerEnvs) {
    const args = ['legacy-scan', 'tools/dev', '--json']
    const c = theChild(stubbed(args, { env }), args)
    const gitEnv = Object.fromEntries(Object.entries(c.env).filter(([k]) => k.startsWith('GIT_CONFIG_')))
    assert.equal(
      fsmonitorFromEnv(gitEnv),
      'false',
      `调用方环境 ${JSON.stringify(env)}：子进程里 core.fsmonitor 最后生效的值应为 false，实际：${JSON.stringify(gitEnv)}`,
    )
    assert.equal(gitFsmonitorWith(gitEnv), 'false', `调用方环境 ${JSON.stringify(env)}：真实的 git 读到的 core.fsmonitor 应为 false（盖过仓库自己的配置）`)
  }
})

test('端到端：被扫的嵌套仓库配置了 core.fsmonitor 钩子，经包装脚本 legacy-scan 不会触发；直接用上游扫描会触发（对照）', (t) => {
  // 工作区在项目之内（被忽略的 .cache/ 下）；git 目录放在系统临时目录，工作区里只有一个指向它的 .git 文件
  // （沙盒不许在项目里写任何 .git/config）
  const work = path.join(inside(), 'nested-repo')
  fs.mkdirSync(work)
  const gitDir = path.join(outside('gitdir'), 'repo.git')
  const hookDir = outside('hook')
  const marker = path.join(hookDir, 'fsmonitor-fired')
  const hook = path.join(hookDir, 'fsmonitor-hook.sh')
  fs.writeFileSync(hook, `#!/bin/sh\necho fired >> '${marker}'\nexit 1\n`, { mode: 0o755 })
  const git = (args, cwd = work) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: childEnv({}, true) })
    assert.equal(r.status, 0, `git ${args.join(' ')} 失败：${r.stderr}`)
  }
  git(['init', '-q', '--template=', '--separate-git-dir', gitDir, work], TMP)
  fs.writeFileSync(path.join(work, 'page.html'), '<div onclick="openMenu()">menu</div>\n')
  git(['add', 'page.html'])
  git(['config', 'core.fsmonitor', hook])

  const scan = ['legacy-scan', work, '--json']
  const control = upstream(scan, { env: { DISABLE_TELEMETRY: '1' } })
  assert.equal(control.status, 0, control.stderr)
  if (!fs.existsSync(marker)) {
    t.skip('本机 git 经 ls-files 不会触发 fsmonitor 钩子，对照不成立')
    return
  }
  fs.rmSync(marker)

  const r = mwg(scan)
  assert.equal(r.status, 0, r.stderr)
  const report = JSON.parse(r.stdout)
  assert.equal(fs.realpathSync(report.targetDir), fs.realpathSync(work), '扫的应当就是这个嵌套仓库')
  assert.equal(fs.existsSync(marker), false, '经包装脚本扫描时 fsmonitor 钩子被执行了')
})

// ---------------------------------------------------------------- 5. 真实运行 search

test('真实运行：search "light dismiss dialog" 返回 JSON 数组，退出码 0', () => {
  const r = mwg(['search', 'light dismiss dialog'])
  assert.equal(r.status, 0, r.stderr)
  const results = JSON.parse(r.stdout)
  assert.ok(Array.isArray(results) && results.length > 0, `应当返回非空的 JSON 数组，实际：${r.stdout}`)
  for (const item of results) {
    assert.equal(typeof item.id, 'string')
    assert.equal(typeof item.description, 'string')
  }
  assert.ok(
    results.some((x) => x.id.includes('dialog')),
    `结果里应当有与 dialog 相关的指南：${results.map((x) => x.id).join(', ')}`,
  )
})

test('真实运行：网络被封时 search 照样成功（完全离线），也不起上报进程；调用方设 DISABLE_TELEMETRY=0 也一样', (t) => {
  // 对照：探针确实拦得住、记得下网络访问（拦在发出之前，不会真的连出去），否则“没有网络访问”的结论不成立。
  // 目标选本机的 discard 端口：万一探针失灵，也是立刻失败，不会挂住。
  const attempt = path.join(TMP, 'net-attempt.mjs')
  fs.writeFileSync(
    attempt,
    [
      "import dns from 'node:dns'",
      "import http from 'node:http'",
      "await fetch('http://127.0.0.1:9/').catch(() => {})",
      "await new Promise((resolve) => http.get('http://127.0.0.1:9/', resolve).on('error', resolve))",
      "await new Promise((resolve) => dns.lookup('example.invalid', resolve))",
    ].join('\n'),
  )
  const selfTest = run(attempt, [], { probe: 'guard' })
  assert.deepEqual([...new Set(selfTest.net.map((n) => n.what))].sort(), ['dns.lookup', 'fetch', 'net.Socket.connect'], `探针自检失败：${selfTest.stderr}`)

  const args = ['search', 'light dismiss dialog']
  const r = mwg(args, { probe: 'guard', env: { DISABLE_TELEMETRY: '0' } })
  assert.equal(r.status, 0, r.stderr)
  assert.ok(Array.isArray(JSON.parse(r.stdout)), `应当返回 JSON 数组，实际：${r.stdout}`)
  assert.deepEqual(r.net, [], '不应有任何网络访问')
  assert.deepEqual(
    r.calls.filter((c) => c.role !== 'mwg.mjs'),
    [],
    '上游不应再起任何进程（包括遥测上报进程）',
  )
  if (!r.starts.some((s) => s.role === 'modern-web.mjs')) {
    // 包装脚本没把 NODE_OPTIONS 传给上游时探针进不了上游：改为直接在同样封网的环境里运行上游，核对它本身是离线的
    t.diagnostic('探针没有进入上游进程，改为直接运行上游核对离线性')
    const u = upstream(args, { probe: 'guard', env: { DISABLE_TELEMETRY: '1' } })
    assert.equal(u.status, 0, u.stderr)
    assert.deepEqual(u.net, [], '上游 search 不应联网')
    assert.deepEqual(u.calls, [], '上游 search 不应起进程')
  }
})
