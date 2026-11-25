// tools/dev/mwg.mjs（现代 Web 指南的包装脚本）的验收测试。依据：docs/ADR/0007-引入现代Web指南.md、.claude/skills/modern-web-guidance/SKILL.md。
//
// 要证明的安全性质：
//   1. 只放行 search、list、retrieve、legacy-scan 与 --help/-h/--version/-v；其余一律退出码 2，且一个子进程都不起。
//   2. 子进程环境里 DISABLE_TELEMETRY 恒为 '1'，ENABLE_FILE_LOGGING、MODERN_WEB_LOG_DIR 被去掉。
//   3. 子进程的工作目录是项目根目录（上游从这里往上找 .mwgrc）。
//   4. legacy-scan 只扫项目目录之内的路径（按调用方的工作目录解析成绝对路径），并关掉 git 的 core.fsmonitor。
//   5. 真实运行 search 能离线返回 JSON 数组。
//
// 做法：用 NODE_OPTIONS=--import=<探针> 把一个预加载探针注入被测进程。
//   - stub 模式：替换 node:child_process 的各个起进程函数，只把参数、环境、工作目录记进临时文件，不真正执行（上游根本不运行）。
//   - guard 模式：包装脚本照常起上游；上游及其再起的进程里，除了 legacy-scan 要用的 git 之外一律拦下并记录；所有进程的网络访问都拦下并记录。
// 真实运行的测试（不带探针）保留 node --test 设的 NODE_TEST_CONTEXT：上游见到它就不发遥测，万一包装脚本坏了也不会真往外发。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = fs.realpathSync(path.join(HERE, '..', '..', '..'))
const WRAPPER = path.join(ROOT, 'tools', 'dev', 'mwg.mjs')
const PKG_DIR = path.join(ROOT, 'node_modules', 'modern-web-guidance')
const UPSTREAM = path.join(PKG_DIR, 'skills', 'modern-web-guidance', 'modern-web.mjs')
const UPSTREAM_VERSION = JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'package.json'), 'utf8')).version
const MWGRC = path.join(ROOT, '.mwgrc')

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
  const records = log && fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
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
function stubbed(args, opts = {}) {
  const r = mwg(args, { ...opts, probe: 'stub' })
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

// 拆出子进程的命令行：由谁执行、执行哪个脚本、脚本后面的参数
function commandLine(c) {
  const argv = c.fn === 'fork' ? [c.file, ...c.args] : c.args
  const i = argv.findIndex((a) => !a.startsWith('-'))
  return { runner: c.fn === 'fork' ? 'node' : path.basename(c.file), script: argv[i], rest: argv.slice(i + 1) }
}

// 子进程实际所在的工作目录（没给 cwd 时继承父进程的）
const effectiveCwd = (c) => fs.realpathSync(path.resolve(c.procCwd, c.cwd ?? '.'))

// ---------------------------------------------------------------- 1. 子命令白名单

const ALLOWED_CASES = [['search', 'light dismiss dialog'], ['list'], ['retrieve', 'light-dismiss-a-dialog,dialog'], ['--help'], ['-h'], ['--version'], ['-v']]

test('放行的子命令原样转交给项目里锁定版本的上游 CLI：由 node 直接执行，不经 npx、不经 shell', () => {
  for (const args of ALLOWED_CASES) {
    const c = theChild(stubbed(args), args)
    const { runner, script, rest } = commandLine(c)
    assert.match(runner, /^node(\.exe)?$/, `${JSON.stringify(args)} 应当由 node 执行，实际：${c.file}`)
    assert.equal(c.shell, false, '不经 shell')
    assert.equal(fs.realpathSync(script), fs.realpathSync(UPSTREAM), `执行的应当是项目 node_modules 里的上游 CLI，实际：${script}`)
    assert.deepEqual(
      rest.filter((a) => args.includes(a)),
      args,
      `参数应当按原样、按顺序转交（不拆分、不改写），实际：${JSON.stringify(rest)}`,
    )
  }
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
    assert.notEqual(r.stderr.trim(), '', `${JSON.stringify(args)} 被拒时应当在 stderr 说明`)
  }
})
