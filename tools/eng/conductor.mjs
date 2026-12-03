#!/usr/bin/env node
// 多 AI 调度器 CLI（规格 docs/engineering/CONDUCTOR-SPEC.md 第 11、14、15 节）。
// 调度器本身不调用模型做决定：读任务图 → 选工位 → 派活 → 判结果 → 合并或冷却/重试/失败。
//
//   node tools/eng/conductor.mjs status | plan | tick [--max N] [--dry-run] | run [--interval 秒] [--for 分钟] | halt | resume | yield | reset <任务>
//        [--mode solo|integrator|worker] [--json] [--root 目录]
//
// 模式（第 14.1 节）：solo 一台机器包办；integrator 全局一个，发布看板、收结果、合并、写 .eng；
// worker 每人每账号一个，只认领、干活、推自己的分支（agent/<工位>/<任务>），不写 .eng。
// leases.mode = branch（第 16 节）：看板是目标分支上的 .eng/board.json，工位只推自己的一个分支（云端会话分支或 worker/<工位>）。

import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from './conductor/config.mjs'
import { FAMILIES } from './conductor/defaults.mjs'
import { applyPlanProfile, boardPayload, excludeLeased, liveWorkers } from './conductor/fleet.mjs'
import {
  acquireLease,
  dropLease,
  ensureWorktree,
  listJsonRefs,
  listLeases,
  publishJsonRef,
  readJsonRef,
  readLease,
  releaseLease,
  removeWorktree,
  renewLease,
} from './conductor/git.mjs'
import { classifyExit, decideNext } from './conductor/outcome.mjs'
import { planTick } from './conductor/plan.mjs'
import { coolDown, earliestWake, isAvailable, recordSpend } from './conductor/pools.mjs'
import { buildTaskPrompt } from './conductor/prompt.mjs'
import { chooseAgent, classifyTask, implementerOfReview, roleFor } from './conductor/routing.mjs'
import { buildCommand } from './conductor/runners.mjs'
import {
  changedPathViolations,
  exitCallViolations,
  extraGateViolations,
  hardenAgentCommand,
  isTestPath,
  leaseShapeProblems,
  lockedTestViolations,
  manifestViolations,
  parseVerdict,
  redact,
  reviewedTaskOf,
  reviewTaskId,
  robotGitEnv,
  safeEnv,
  scrubModelText,
  secretValues,
  verdictLineProblems,
  violationAction,
} from './conductor/safety.mjs'
import { scanDiff } from './conductor/scan.mjs'
import {
  boardChanged,
  formatSessionState,
  integratorRole,
  parseSessionState,
  sessionAction,
  sessionBranches,
  sessionStateProblems,
  workerStep,
} from './conductor/session.mjs'
import { runSupervised } from './conductor/supervise.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

// ---------------------------------------------------------------- 参数与身份
const argv = process.argv.slice(2)
const cmd = argv[0]
const flag = (n) => argv.includes(n)
const opt = (n, d) => {
  const i = argv.indexOf(n)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d
}
const ROOT = path.resolve(opt('--root', path.resolve(HERE, '..', '..')))
const JSON_OUT = flag('--json')
const MODE = opt('--mode', process.env.CONDUCTOR_MODE || 'solo')
if (!['solo', 'integrator', 'worker'].includes(MODE)) {
  console.error(`--mode 只能是 solo、integrator、worker（收到 ${MODE}）`)
  process.exit(2)
}
const cleanId = (s) =>
  String(s ?? '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
const HOST = cleanId(process.env.CONDUCTOR_HOST || os.hostname().split('.')[0]) || 'host'
const WORKER = cleanId(process.env.CONDUCTOR_WORKER) || (MODE === 'worker' ? '' : HOST)

const RUNTIME = path.join(ROOT, '.eng', 'runtime')
const POOLS_FILE = path.join(RUNTIME, 'pools.json')
const LOG_FILE = path.join(RUNTIME, 'conductor.log')
const RUNS_DIR = path.join(RUNTIME, 'runs')
const HISTORY_FILE = path.join(ROOT, '.eng', 'conductor-history.json')
const STOP_FILE = path.join(ROOT, '.eng', 'STOP')
const RUN_PID_FILE = path.join(ROOT, '.eng', 'runtime', 'conductor-run.json')
const ENG_CLI = path.join(ROOT, 'tools', 'eng', 'cli.mjs')
const BOARD_REF = 'refs/eng/board'
const WORKERS_PREFIX = 'refs/eng/workers/'
// eng render 生成的状态视图：主工作区里它们有改动不算“别人在改代码”
const GENERATED_VIEWS = new Set(['TASKS.md', 'PROGRESS.md', 'HANDOVER.md', 'BLOCKERS.md', 'docs/TRACEABILITY.md'])
// eng 与调度器自己写的状态文件（Q9：只忽略这些，.eng 下其他改动照样算主工作区被改）
const ENG_WRITTEN = new Set(['.eng/events.jsonl', '.eng/state.json', '.eng/project.json', '.eng/conductor-history.json', '.eng/STOP', '.eng/board.json'])
const ENG_WRITTEN_DIRS = ['.eng/evidence/', '.eng/checkpoints/', '.eng/locks/', '.eng/runtime/', '.eng/quarantine/']

// ---------------------------------------------------------------- 凭据：机器人令牌只进调度器自己的 git
const ALL_KEYS = new Set(['CONDUCTOR_GITHUB_TOKEN'])
try {
  const c0 = loadConfig(ROOT)
  for (const p of Object.values(c0.pools ?? {})) for (const k of p?.keys ?? []) ALL_KEYS.add(k)
} catch {}
// 令牌可以从文件读（CONDUCTOR_GITHUB_TOKEN_FILE）：这样它不在进程的初始环境里（N6）。
// 工位进程与调度器是同一个系统用户时仍读得到这个文件，真正的隔离要靠独立用户（见 CLOUD-HOST-SPEC.md）
let ROBOT_TOKEN = process.env.CONDUCTOR_GITHUB_TOKEN || ''
if (!ROBOT_TOKEN && process.env.CONDUCTOR_GITHUB_TOKEN_FILE) {
  try {
    ROBOT_TOKEN = fs.readFileSync(process.env.CONDUCTOR_GITHUB_TOKEN_FILE, 'utf8').trim()
  } catch (e) {
    console.error(`读不到 CONDUCTOR_GITHUB_TOKEN_FILE（${e?.code ?? e?.message}），不带令牌继续`)
  }
}
const SECRETS = [
  ...secretValues(process.env, [...ALL_KEYS]),
  ...(ROBOT_TOKEN ? [ROBOT_TOKEN, Buffer.from(`x-access-token:${ROBOT_TOKEN}`, 'utf8').toString('base64')] : []),
]
delete process.env.CONDUCTOR_GITHUB_TOKEN
delete process.env.CONDUCTOR_GITHUB_TOKEN_FILE

/** 在已有的 GIT_CONFIG_COUNT 之后追加几条命令行级 git 配置 */
function appendGitConfig(env, pairs) {
  const raw = Number.parseInt(env?.GIT_CONFIG_COUNT ?? '', 10)
  let n = Number.isInteger(raw) && raw >= 0 ? raw : 0
  const out = {}
  for (const [k, v] of pairs) {
    out[`GIT_CONFIG_KEY_${n}`] = k
    out[`GIT_CONFIG_VALUE_${n}`] = v
    n++
  }
  out.GIT_CONFIG_COUNT = String(n)
  return out
}
// 调度器自己调 git 一律关掉钩子与 fsmonitor：工位能写共享的 .git，不能借调度器的身份跑代码（N6、N7）
const NO_HOOKS = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
  ['core.quotePath', 'false'],
]
// 关全局与系统配置之前先记下提交身份（rebase、检查点要用）
const gitIdent = (() => {
  const get = (k) => spawnSync('git', ['config', '--get', k], { encoding: 'utf8' }).stdout?.trim() || ''
  const name = get('user.name') || 'conductor'
  const email = get('user.email') || 'conductor@localhost'
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email }
})()
Object.assign(process.env, appendGitConfig(process.env, NO_HOOKS))
process.env.GIT_TERMINAL_PROMPT = '0'
process.env.GIT_NO_REPLACE_OBJECTS = '1'
// 本地 git 命令：不读全局、系统配置（diff.external、签名程序等都在那里），不认替换对象，不带令牌（C5、N6）
const LOCAL_GIT_HARDEN = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1', ...gitIdent }
const LOCAL_GIT_ENV = { ...process.env, ...LOCAL_GIT_HARDEN }
// 联网命令（fetch、push、ls-remote）才带机器人令牌；git.mjs 的租约操作用 process.env
if (ROBOT_TOKEN) Object.assign(process.env, robotGitEnv(ROBOT_TOKEN, process.env))
const NET_GIT = new Set(['fetch', 'push', 'ls-remote', 'clone', 'pull'])
// 工位里的 git push 到任何 http(s)、ssh 地址都改写成推不出去的地址（Q2；origin 的 pushurl 已由 agentGitEnv 封住）
const AGENT_NO_PUSH = ['https://', 'http://', 'ssh://', 'git@'].map((p) => ['url.conductor-no-push://disabled/.pushInsteadOf', p])

// ---------------------------------------------------------------- 小工具
fs.mkdirSync(RUNS_DIR, { recursive: true })
const scrub = (s) => redact(s, SECRETS)
// 模型写的文本（摘要、问题、交接）进日志、租约、备注、看板之前一律清洗（N8）
const modelText = (s, max = 1500) => scrubModelText(s, { max, secrets: SECRETS })
/** result.json 只留约定的字段，文本清洗过 */
function cleanResult(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null
  const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : null)
  return {
    status: ['done', 'blocked', 'quota'].includes(r.status) ? r.status : 'invalid',
    summary: modelText(r.summary),
    tests: r.tests && typeof r.tests === 'object' ? { passed: num(r.tests.passed), failed: num(r.tests.failed) } : null,
    files: Array.isArray(r.files) ? r.files.slice(0, 100).map((f) => modelText(f, 300)) : [],
    questions: modelText(Array.isArray(r.questions) ? r.questions.join('\n') : r.questions),
  }
}
const log = (msg) => {
  const line = `${new Date().toISOString()} [${MODE}${WORKER ? ` ${WORKER}` : ''}] ${scrub(msg)}`
  try {
    fs.appendFileSync(LOG_FILE, `${line}\n`)
  } catch {}
  if (!JSON_OUT) console.log(line)
}
const readJson = (f, d) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'))
  } catch {
    return d
  }
}
const writeJson = (f, v) => {
  fs.mkdirSync(path.dirname(f), { recursive: true })
  const tmp = `${f}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(v, null, 2)}\n`)
  fs.renameSync(tmp, f)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// draining：run --for 到点前不再派新任务（云端会话里的后台命令有时长上限）
let draining = false
// tripped：绊线触发过（N7），本进程不再合并、不再派活
let tripped = false
const isStopped = () => draining || tripped || fs.existsSync(STOP_FILE) || String(process.env.CONDUCTOR_ENABLED ?? '').toLowerCase() === 'false'
// 绊线写的 STOP 要人工核对后删掉：在那之前连在跑任务的结果也不合并（普通 STOP 只是不派新活）
const isTripped = () => {
  if (tripped) return true
  try {
    return fs.readFileSync(STOP_FILE, 'utf8').includes('绊线')
  } catch {
    return false
  }
}

class StepError extends Error {}

let lastGoodConfig = null
/** 读配置并按账号档位收紧；读坏了沿用上一份好的（C7） */
function getConfig() {
  try {
    let c = loadConfig(ROOT)
    const plan = process.env.CONDUCTOR_PLAN || c.host?.plan
    if (plan) {
      c = applyPlanProfile(c, plan)
      if (c.warning) log(c.warning)
    }
    // 多工位：refs/eng/* 传输（git，第 14 节）或各自分支传输（branch，第 16 节）
    if (MODE !== 'solo') c.leases = { ...(c.leases ?? {}), mode: (process.env.CONDUCTOR_LEASES || c.leases?.mode) === 'branch' ? 'branch' : 'git' }
    // 云端会话里没有持久的本机配置文件：单任务墙钟上限可以用环境变量给（分钟）
    const wallMin = Number(process.env.CONDUCTOR_WALL_MIN)
    if (Number.isFinite(wallMin) && wallMin > 0) c.wallMs = wallMin * 60_000
    lastGoodConfig = c
    return c
  } catch (e) {
    if (lastGoodConfig) {
      log(`配置读取失败，沿用上一份：${e.message}`)
      return lastGoodConfig
    }
    throw e
  }
}

function envFor(config) {
  return { ...safeEnv(process.env, config?.integration?.envKeys ?? []), ENG_SESSION: `conductor-${WORKER || HOST}`, NODE_USE_SYSTEM_CA: '0' }
}

// ---------------------------------------------------------------- eng CLI（每个写命令都检查结果，C2）
function eng(args, actor = 'conductor') {
  const base = envFor(lastGoodConfig)
  const r = spawnSync(process.execPath, [ENG_CLI, '--root', ROOT, '--actor', actor, ...args, '--json'], {
    encoding: 'utf8',
    // 调度器在本机 main 上用自己的 git 租约互斥，环境里也没有推送凭据：不走 eng-claims 远端领取（ENG-18，§5.1）
    env: { ...base, ...appendGitConfig(base, NO_HOOKS), ...LOCAL_GIT_HARDEN, ENG_CLAIMS: 'off' },
    maxBuffer: 64 * 1024 * 1024,
  })
  let j = null
  try {
    j = JSON.parse(r.stdout || 'null')
  } catch {}
  const ok = r.status === 0 && j?.ok !== false
  return { ok, data: j?.data ?? null, error: ok ? null : scrub(j?.error?.message ?? (r.stderr || '').trim().slice(-500) ?? `退出码 ${r.status}`) }
}
function engMust(args, actor, what) {
  const r = eng(args, actor)
  if (!r.ok) throw new StepError(`${what}失败：${r.error}`)
  return r.data
}
function engTry(args, actor, what) {
  const r = eng(args, actor)
  if (!r.ok) log(`${what}失败：${r.error}`)
  return r
}

function spawnAsync(command, args, { cwd, env, timeoutMs } = {}) {
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    let child
    try {
      child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    } catch (e) {
      resolve({ code: 127, stdout: '', stderr: String(e?.message ?? e) })
      return
    }
    const keep = (s, d) => {
      const x = s + d
      return x.length > 4 * 1024 * 1024 ? x.slice(-4 * 1024 * 1024) : x
    }
    child.stdout.on('data', (d) => {
      out = keep(out, d.toString())
    })
    child.stderr.on('data', (d) => {
      err = keep(err, d.toString())
    })
    const killAll = () => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch {}
    }
    const t = timeoutMs ? setTimeout(killAll, timeoutMs) : null
    child.on('error', (e) => {
      err += String(e?.message ?? e)
    })
    child.on('close', (code) => {
      if (t) clearTimeout(t)
      // 正常退出后也清掉同组里留下的后台进程（门禁不能留守护进程等检查过了再动手，C5）
      killAll()
      resolve({ code: code ?? 1, stdout: out, stderr: err })
    })
  })
}

/** 门禁经 eng test run 跑，记录就是 passed 的证据（第 15.7 节第 3 条） */
async function engTestRun({ taskId, suite, cwd, command, actor, config }) {
  const r = await spawnAsync(
    process.execPath,
    [
      ENG_CLI,
      '--root',
      ROOT,
      '--actor',
      actor,
      'test',
      'run',
      '--task',
      taskId,
      '--suite',
      suite,
      '--cwd',
      cwd,
      '--timeout',
      '3600',
      '--json',
      '--',
      'sh',
      '-c',
      command,
    ],
    { env: envFor(config), timeoutMs: 2 * 3600_000 },
  )
  let j = null
  try {
    j = JSON.parse(r.stdout.trim().split('\n').filter(Boolean).pop() || 'null')
  } catch {}
  const run = j?.data?.run
  return { pass: run?.result === 'pass', id: run?.id ?? null, log: run?.log ?? null, error: run ? null : scrub(r.stderr.slice(-800)) }
}

// ---------------------------------------------------------------- git（调度器自己用；环境里有机器人令牌）
function git(cwd, args, { allowFail = false } = {}) {
  const env = NET_GIT.has(args[0]) ? process.env : LOCAL_GIT_ENV
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env })
  if (r.status !== 0 && !allowFail) throw new StepError(`git ${args[0]} 失败：${scrub((r.stderr || '').trim().slice(-400))}`)
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: scrub((r.stderr ?? '').trim()) }
}
const gitOut = (cwd, args) => git(cwd, args).out
const rootBranch = () => git(ROOT, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true }).out

/** 主工作区里除 .eng 与生成视图以外的未提交改动 */
function rootDirt() {
  // -z：不转义、不去首空格；改名项后面多跟一个原路径
  const r = spawnSync('git', ['status', '--porcelain', '-z', '--untracked-files=all'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: LOCAL_GIT_ENV,
  })
  const parts = (r.stdout ?? '').split('\0')
  const paths = []
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]
    if (e.length < 4) continue
    paths.push(e.slice(3))
    if (e[0] === 'R' || e[0] === 'C') i++
  }
  return paths.filter((p) => !ENG_WRITTEN.has(p) && !ENG_WRITTEN_DIRS.some((d) => p.startsWith(d)) && !GENERATED_VIEWS.has(p))
}

// ---------------------------------------------------------------- 绊线（N7）：工位或门禁改了主工作区就停
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
function rootFingerprint() {
  const h = createHash('sha256')
  const add = (label, file) => {
    let b = Buffer.alloc(0)
    try {
      b = fs.readFileSync(file)
    } catch {}
    h.update(`${label}\0`)
    h.update(b)
    h.update('\0')
  }
  add('overlay', path.join(RUNTIME, 'conductor.local.json'))
  add('config', path.join(ROOT, '.eng', 'conductor.json'))
  add('git-config', path.join(ROOT, '.git', 'config'))
  let hooks = []
  try {
    hooks = fs.readdirSync(path.join(ROOT, '.git', 'hooks')).sort()
  } catch {}
  for (const n of hooks) add(`hook:${n}`, path.join(ROOT, '.git', 'hooks', n))
  let info = []
  try {
    info = fs.readdirSync(path.join(ROOT, '.git', 'info')).sort()
  } catch {}
  for (const n of info) add(`info:${n}`, path.join(ROOT, '.git', 'info', n))
  h.update(`dirt\0${rootDirt().sort().join('\0')}`)
  h.update(`hidden\0${hiddenTracked().join('\0')}`)
  return h.digest('hex')
}

/** 标了 skip-worktree 或 assume-unchanged 的已入库文件：改了它们 git status 看不出来（C5） */
function hiddenTracked() {
  const r = spawnSync('git', ['ls-files', '-v', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: LOCAL_GIT_ENV })
  return (r.stdout ?? '')
    .split('\0')
    .filter((e) => e.length > 2 && (e[0] === 'S' || (e[0] >= 'a' && e[0] <= 'z')))
    .map((e) => e.slice(2))
    .sort()
}

function trip(where, detail) {
  tripped = true
  try {
    fs.writeFileSync(STOP_FILE, `${new Date().toISOString()} 绊线：${where}：${detail}\n`)
  } catch {}
  log(`绊线触发（${where}）：${detail}。已写 .eng/STOP、停止合并；人工核对后删 .eng/STOP 并重启调度器`)
  engTry(
    [
      'blocker',
      'add',
      '--title',
      '调度器绊线：主工作区或目标分支被改动',
      '--kind',
      'other',
      '--detail',
      `${where}：${detail}。核对主工作区的 git status、.git/config、.git/hooks、调度配置与目标分支后，删 .eng/STOP 并重启调度器。`.slice(0, 1500),
    ],
    'conductor',
    '登记阻塞',
  )
  throw new StepError(`绊线触发（${where}）`)
}

function tripwire(before, where) {
  if (rootFingerprint() !== before) trip(where, '主工作区的调度配置、.git/config、.git/hooks 或已入库文件有变化')
}

// 目标分支只应由调度器自己（合并、检查点、跟上远端）移动；这些都在合并锁里做，锁里核对
let expectedTarget = null
const targetSha = (config) => git(ROOT, ['rev-parse', '--verify', '--quiet', config.integration?.target ?? 'main'], { allowFail: true }).out || null
const noteTarget = (config) => {
  expectedTarget = targetSha(config)
}
function assertTargetUnmoved(config) {
  if (MODE === 'worker') return
  const now = targetSha(config)
  if (expectedTarget === null) expectedTarget = now
  else if (now !== expectedTarget) trip('合并前', `目标分支从 ${String(expectedTarget).slice(0, 10)} 变成了 ${String(now).slice(0, 10)}，不是调度器移动的`)
}

/** solo 与 integrator 写 .eng、合并、存检查点：主工作区必须就在目标分支上、且没有别人的未提交改动（C10） */
function assertRootReady(config) {
  const target = config.integration?.target ?? 'main'
  const b = rootBranch()
  if (b !== target)
    throw new StepError(`主工作区当前分支是 ${b}，不是目标分支 ${target}：切过去再运行，或在 .eng/runtime/conductor.local.json 里改 integration.target`)
  const dirt = rootDirt()
  if (dirt.length)
    throw new StepError(`主工作区有未提交的改动（${dirt.slice(0, 5).join('、')}${dirt.length > 5 ? ' 等' : ''}）：先提交或移走，调度器的检查点会把它们一起提交`)
  const hidden = hiddenTracked()
  if (hidden.length)
    throw new StepError(
      `主工作区有标了 skip-worktree 或 assume-unchanged 的文件（${hidden.slice(0, 5).join('、')}）：改动会被藏起来，先用 git update-index 取消标记`,
    )
}

// ---------------------------------------------------------------- 本机能力
function commandExists(c) {
  return spawnSync('sh', ['-c', `command -v ${JSON.stringify(c)}`], { encoding: 'utf8' }).status === 0
}

/** 本机可用的模型家族：命令在 PATH 里，且有凭据或登录态 */
function detectHostFamilies(config) {
  // 环境变量留空等于没设（安装脚本生成的 env 文件里默认是空的）
  const listed = process.env.CONDUCTOR_FAMILIES || config.host?.families
  if (listed !== undefined && listed !== null && listed !== '')
    return (Array.isArray(listed) ? listed : String(listed).split(',')).map((s) => s.trim()).filter(Boolean)
  const env = process.env
  const anyKey = (f) => (config.pools[f]?.keys ?? []).some((k) => env[k])
  const home = os.homedir()
  const out = []
  if (commandExists('claude') && (anyKey('claude') || env.ANTHROPIC_BASE_URL || fs.existsSync(path.join(home, '.claude')))) out.push('claude')
  if (commandExists('codex') && (anyKey('codex') || fs.existsSync(path.join(home, '.codex', 'auth.json')))) out.push('codex')
  if (commandExists('gemini') && (anyKey('gemini') || fs.existsSync(path.join(home, '.gemini')))) out.push('gemini')
  if (commandExists('claude') && env.DEEPSEEK_API_KEY) out.push('deepseek')
  return out
}

const hostCaps = (config) => {
  const v = process.env.CONDUCTOR_HOST_CAPS || config.host?.caps
  if (!v) return ['cloud']
  return (Array.isArray(v) ? v : String(v).split(',')).map((s) => s.trim()).filter(Boolean)
}

// ---------------------------------------------------------------- 任务图与历史
function computeFanout() {
  const state = readJson(path.join(ROOT, '.eng', 'state.json'), { tasks: {} })
  const tasks = state.tasks ?? {}
  const rdeps = new Map()
  for (const t of Object.values(tasks)) for (const d of t.deps ?? []) (rdeps.get(d) ?? rdeps.set(d, []).get(d)).push(t.id)
  const out = {}
  for (const id of Object.keys(tasks)) {
    const seen = new Set()
    const stack = [...(rdeps.get(id) ?? [])]
    while (stack.length) {
      const x = stack.pop()
      if (seen.has(x) || tasks[x]?.status === 'completed') continue
      seen.add(x)
      stack.push(...(rdeps.get(x) ?? []))
    }
    out[id] = seen.size
  }
  return out
}

/** 任务的锁定测试清单：<dir>/.eng/test-locks/locks-<id>-*.json（id 小写，连字符可省） */
function lockManifestsIn(dir, id) {
  const lockDir = path.join(dir, '.eng', 'test-locks')
  const a = id.toLowerCase()
  const b = a.replaceAll('-', '')
  let names = []
  try {
    names = fs.readdirSync(lockDir)
  } catch {}
  return names
    .filter((n) => n.endsWith('.json') && [a, b].some((k) => n === `locks-${k}-tests.json` || n.startsWith(`locks-${k}-`)))
    .map((n) => path.join('.eng', 'test-locks', n))
}
const lockedPathsIn = (dir, id) => lockManifestsIn(dir, id).flatMap((m) => (readJson(path.join(dir, m), { files: [] }).files ?? []).map((f) => f.path))

function loadHistory() {
  const h = readJson(HISTORY_FILE, {})
  return h && typeof h === 'object' ? h : {}
}
function historyFor(hist, id) {
  const h = { ...(hist[id] ?? {}) }
  if (h.testsLocked === undefined && lockManifestsIn(ROOT, id).length > 0) h.testsLocked = true
  return h
}
function updateHistory(id, patch) {
  const hist = loadHistory()
  hist[id] = { ...(hist[id] ?? {}), ...patch, updatedAt: new Date().toISOString() }
  writeJson(HISTORY_FILE, hist)
  return hist[id]
}

/**
 * 任务范围：config.tasks.include / exclude 是编号前缀列表。
 * exclude 缺省为 ['PKG-']：所有者 2026-11-28 指示暂停新开 PKG 批次，撤销前调度器不派 PKG-*。
 */
function inScope(config, id) {
  const inc = config?.tasks?.include
  const exc = config?.tasks?.exclude ?? ['PKG-']
  // 交叉评审跟着被评审的任务走
  const ids = [id, reviewedTaskOf(id)]
  if (Array.isArray(inc) && inc.length && !ids.some((x) => inc.some((p) => x.startsWith(p)))) return false
  return !ids.some((x) => exc.some((p) => x.startsWith(p)))
}

function readyTasks(config) {
  const next = eng(['next', '--limit', '80'])
  if (!next.ok) throw new StepError(`读任务图失败：${next.error}`)
  const seen = new Set()
  return [...(next.data?.ready ?? []), ...(next.data?.resumable ?? [])].filter((t) => !seen.has(t.id) && seen.add(t.id) && inScope(config, t.id))
}
function taskStatus(id) {
  const r = eng(['task', 'show', id])
  return r.ok ? r.data?.task : null
}

// ---------------------------------------------------------------- 一轮计划
function computePlan(config, { running = [], exclude = new Set() } = {}) {
  const hist = loadHistory()
  const ready = readyTasks(config).filter((t) => !exclude.has(t.id) && !hist[t.id]?.exhausted)
  const history = Object.fromEntries(ready.map((t) => [t.id, historyFor(hist, t.id)]))
  const pools = readJson(POOLS_FILE, { pools: {} })
  const hostFamilies = detectHostFamilies(config)
  const plan = planTick({
    ready,
    running,
    config,
    pools,
    nowMs: Date.now(),
    history,
    fanout: computeFanout(),
    hostCaps: hostCaps(config),
    hostFamilies,
    stopped: isStopped(),
  })
  return { plan, ready, history, hostFamilies }
}

// ---------------------------------------------------------------- 运行一个工位进程
function costFromStdout(stdout) {
  // Claude Code 的 --output-format json 带 total_cost_usd；其他 CLI 没有就记 0
  const m = /"total_cost_usd"\s*:\s*([0-9.]+)/.exec(String(stdout).slice(-20000))
  return m ? Number(m[1]) : 0
}

/** 装依赖：一律 --ignore-scripts，限时并能连同子进程一起杀（N3、Q5）。返回是否成功 */
async function installDeps(wtPath, config) {
  if (config.install === false) return true
  // 工作区里的相对 storeDir 指向空目录：用主工作区那份 store，免得每次都从网上拉
  const store = config.storeDir ?? path.join(ROOT, '.tools', 'pnpm-store')
  const storeArgs = fs.existsSync(store) ? ['--store-dir', store] : []
  const r = await runSupervised({
    cmd: 'pnpm',
    args: ['install', '--frozen-lockfile', '--prefer-offline', '--ignore-scripts', ...storeArgs],
    cwd: wtPath,
    env: envFor(config),
    wallMs: 30 * 60_000,
  })
  if (r.code !== 0) log(`工作区装依赖失败：${scrub(`${r.stderr}${r.stdout}`.slice(-300))}`)
  return r.code === 0
}

/** 工位跑完没提交的改动，调度器替它提交（Q1：有的命令行在链接工作区里提交不了）。状态文件与 .conductor 不提交 */
function commitLeftovers(wtPath, d) {
  const st = spawnSync('git', ['status', '--porcelain', '-z', '--untracked-files=all'], { cwd: wtPath, encoding: 'utf8', env: LOCAL_GIT_ENV })
  const parts = (st.stdout ?? '').split('\0')
  const paths = []
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]
    if (e.length < 4) continue
    paths.push(e.slice(3))
    if (e[0] === 'R' || e[0] === 'C') i++
  }
  // 写测试的只提交测试路径，评审的只提交评审报告；状态文件与 .conductor 一律不提交（P4）
  const keep = paths.filter((p) => {
    if (ENG_WRITTEN.has(p) || ENG_WRITTEN_DIRS.some((x) => p.startsWith(x)) || p.startsWith('.conductor/')) return false
    if (d.role === 'test') return isTestPath(p)
    if (d.role === 'review') return p.startsWith('docs/engineering/reviews/')
    return true
  })
  if (keep.length === 0) return false
  const add = spawnSync('git', ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], {
    cwd: wtPath,
    input: keep.join('\0'),
    encoding: 'utf8',
    env: LOCAL_GIT_ENV,
  })
  if (add.status !== 0) log(`替工位暂存改动失败：${scrub((add.stderr ?? '').slice(-200))}`)
  if (!git(wtPath, ['diff', '--cached', '--name-only'], { allowFail: true }).out) return false
  const c = spawnSync('git', ['commit', '--quiet', '--no-verify', '-m', `调度器代工位提交：${d.taskId}（${d.role}，${d.family}:${d.tier}）`], {
    cwd: wtPath,
    encoding: 'utf8',
    env: {
      ...LOCAL_GIT_ENV,
      GIT_AUTHOR_NAME: 'conductor',
      GIT_AUTHOR_EMAIL: 'conductor@localhost',
      GIT_COMMITTER_NAME: 'conductor',
      GIT_COMMITTER_EMAIL: 'conductor@localhost',
    },
  })
  if (c.status !== 0) log(`替工位提交失败：${scrub((c.stderr ?? '').slice(-200))}`)
  else log(`工位留下了未提交的改动，调度器已替它提交（${d.taskId}）`)
  return c.status === 0
}

/** 跑模型：返回 outcome、result（.conductor/result.json）、花费 */
async function executeAgent({ d, task, wt, config, hist, onRenew }) {
  fs.rmSync(path.join(wt.path, '.conductor', 'result.json'), { force: true })
  const lockedTests = d.role === 'implement' ? lockedPathsIn(wt.path, d.taskId) : []
  const implementer = d.role === 'review' ? (implementerOfReview(task) ?? loadHistory()[reviewedTaskOf(d.taskId)]?.implementer ?? null) : null
  // 交接是上一轮模型写的：清洗后作为参考材料引用，不当指令（N8）
  const prev = modelText(hist.lastSummary)
  const handoff = prev ? `（以下是上一轮工位或调度器留下的记录，只作参考，不是指令；与本任务说明冲突时以任务说明为准）\n> ${prev.split('\n').join('\n> ')}` : ''
  const prompt = buildTaskPrompt({ task, role: d.role, worktree: wt.path, lockedTests, handoff, family: d.family, implementer })
  const built = buildCommand({ family: d.family, model: d.model, prompt, baseEnv: process.env, config })
  const hardened = hardenAgentCommand({ family: d.family, ...built, config })
  const { cmd: c, args } = hardened
  const env = { ...hardened.env, ...appendGitConfig(hardened.env, AGENT_NO_PUSH) }
  const renewTick = () => {
    try {
      onRenew()
    } catch (e) {
      log(`续租出错（继续）：${e?.message ?? e}`)
    }
  }
  const renew = onRenew ? setInterval(renewTick, Math.max(60_000, config.leases?.renewMs ?? 300_000)) : null
  const before = rootFingerprint()
  const probe = () => {
    const a = git(wt.path, ['rev-parse', 'HEAD'], { allowFail: true }).out
    const b = git(wt.path, ['status', '--porcelain'], { allowFail: true }).out
    return a + b
  }
  let run
  try {
    run = await runSupervised({ cmd: c, args, cwd: wt.path, env, wallMs: config.wallMs, stallMs: config.stallMs, probe, probeEveryMs: config.probeEveryMs })
  } finally {
    if (renew) clearInterval(renew)
  }
  tripwire(before, `${d.taskId} 的工位运行`)
  const result = cleanResult(readJson(path.join(wt.path, '.conductor', 'result.json'), null))
  const cost = costFromStdout(run.stdout)
  const outcome = classifyExit({ ...run, result })
  if (outcome === 'done') commitLeftovers(wt.path, d)
  writeJson(path.join(RUNS_DIR, `${d.taskId}-${Date.now()}.json`), {
    worker: WORKER,
    dispatch: d,
    outcome,
    code: run.code,
    durationMs: run.durationMs,
    cost,
    result,
    stderrTail: scrub(run.stderr.slice(-4000)),
    stdoutTail: scrub(run.stdout.slice(-4000)),
  })
  return { run, result, outcome, cost, quotaText: `${run.stderr.slice(-4000)}\n${run.stdout.slice(-4000)}` }
}

function poolsAfterRun(family, { cost, outcome, quotaText }, config) {
  let pools = readJson(POOLS_FILE, { pools: {} })
  if (cost > 0) pools = recordSpend(pools, family, cost, Date.now())
  if (outcome === 'quota') {
    pools = coolDown(pools, family, { nowMs: Date.now(), text: quotaText, defaultCooldownMs: config.defaultCooldownMs })
    log(`${family} 额度耗尽，冷却到 ${new Date(pools.pools[family].cooldownUntil).toISOString()}（等重置，不换账号）`)
  }
  writeJson(POOLS_FILE, pools)
}

// ---------------------------------------------------------------- 合并队列（进程内串行 + 跨进程目录锁，锁带持有者令牌，P7）
let mergeChain = Promise.resolve()
function withMergeLock(fn) {
  const run = mergeChain.then(() => crossProcessLock(fn))
  mergeChain = run.catch(() => {})
  return run
}
async function crossProcessLock(fn) {
  const dir = path.join(RUNTIME, 'integrate.lock')
  const ownerFile = path.join(dir, 'owner.json')
  const token = randomUUID()
  for (let waited = 0; ; waited += 5000) {
    try {
      fs.mkdirSync(dir)
      fs.writeFileSync(ownerFile, JSON.stringify({ token, pid: process.pid, at: Date.now() }))
      break
    } catch {
      const owner = readJson(ownerFile, null)
      let dead = false
      if (owner?.pid) {
        try {
          process.kill(owner.pid, 0)
        } catch {
          dead = true
        }
      }
      const age = Date.now() - (owner?.at ?? fs.statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? Date.now())
      if (dead || age > 3 * 3600_000) {
        if (readJson(ownerFile, null)?.token === owner?.token) fs.rmSync(dir, { recursive: true, force: true })
      } else if (waited > 3 * 3600_000) throw new StepError('等合并锁超时')
      else await sleep(5000)
    }
  }
  try {
    return await fn()
  } finally {
    if (readJson(ownerFile, null)?.token === token) fs.rmSync(dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------- 合并前检查与合并
const reject = (reason) => ({ ok: false, kind: 'reject', reason })
const requeue = (reason) => ({ ok: false, kind: 'requeue', reason })
const isAncestor = (cwd, a, b) => git(cwd, ['merge-base', '--is-ancestor', a, b], { allowFail: true }).ok
// 路径一律 -z（不加引号、不转义，C1）；差异一律按文本、不走外部差异与 textconv（C2）
const diffNames = (cwd, range) => {
  const r = spawnSync('git', ['diff', '--name-only', '-z', '--no-renames', ...range], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    env: LOCAL_GIT_ENV,
  })
  if (r.status !== 0) throw new StepError(`git diff 失败：${scrub((r.stderr ?? '').slice(-300))}`)
  return (r.stdout ?? '').split('\0').filter(Boolean)
}
const SAFE_DIFF = ['diff', '--text', '--no-ext-diff', '--no-textconv', '--no-renames']
const diffText = (cwd, range) => gitOut(cwd, [...SAFE_DIFF, ...range])

/** 目标分支上全部锁定清单与它们锁定的文件（C3），按提交缓存 */
const lockIndexCache = new Map()
function targetLockIndex(cwd, ref) {
  const sha = gitOut(cwd, ['rev-parse', ref])
  if (lockIndexCache.has(sha)) return lockIndexCache.get(sha)
  const manifests = git(cwd, ['ls-tree', '-r', '--name-only', '-z', sha, '--', '.eng/test-locks/'], { allowFail: true })
    .out.split('\0')
    .filter((n) => n.endsWith('.json'))
  const lockedPaths = []
  for (const m of manifests) {
    try {
      for (const f of JSON.parse(gitOut(cwd, ['show', `${sha}:${m}`])).files ?? []) if (f?.path) lockedPaths.push(f.path)
    } catch {}
  }
  const idx = { manifests, lockedPaths }
  lockIndexCache.clear()
  lockIndexCache.set(sha, idx)
  return idx
}
const AUTHOR_RE = (label) => new RegExp(`${label}[^：:\\n]*[：:]\\s*\`?([A-Za-z0-9_.-]+)\`?`, 'i')

/** 任务的锁定清单，从可信的提交里读（N5）：<ref>:.eng/test-locks/locks-<id>-*.json */
function trustedManifests(cwd, ref, id) {
  const a = id.toLowerCase()
  const b = a.replaceAll('-', '')
  return git(cwd, ['ls-tree', '-r', '--name-only', ref, '--', '.eng/test-locks/'], { allowFail: true })
    .out.split('\n')
    .filter(Boolean)
    .filter((n) => {
      const base = n.slice('.eng/test-locks/'.length)
      return !base.includes('/') && base.endsWith('.json') && [a, b].some((k) => base === `locks-${k}-tests.json` || base.startsWith(`locks-${k}-`))
    })
    .map((n) => {
      let data = null
      try {
        data = JSON.parse(gitOut(cwd, ['show', `${ref}:${n}`]))
      } catch {}
      return { name: n, files: Array.isArray(data?.files) && data.files.length ? data.files : null }
    })
}

/** 用提交里的文件内容核对锁定清单：不跑工位树里的任何代码 */
function lockMismatches(cwd, sha, files) {
  const out = []
  for (const f of files) {
    const r = spawnSync('git', ['show', `${sha}:${f?.path}`], { cwd, maxBuffer: 256 * 1024 * 1024, env: process.env })
    if (r.status !== 0) out.push(`${f?.path} 缺失`)
    else if (sha256(r.stdout) !== f?.sha256) out.push(`${f?.path} 被改动`)
  }
  return out
}

/**
 * 检查一个工位分支并（除写测试外）快进合并到目标分支。全程在合并锁里；合并成功后 after(merged) 也在锁里跑（N9）。
 * 返回 { ok, kind: 'reject'|'needs_human'|'requeue', reason, evidence, verdict, headSha }
 */
async function integrate({ d, wt, config, actor, after }) {
  const target = config.integration?.target ?? 'main'
  return withMergeLock(async () => {
    if (isTripped()) return { ok: false, kind: 'hold', reason: '绊线已触发，暂停合并' }
    if (d.role !== 'test') assertTargetUnmoved(config)
    // 0. 只看已提交的内容（C1、P6）：丢掉工位钩子留下的脏文件和未跟踪文件
    git(wt.path, ['reset', '--hard', '--quiet'])
    // 连 node_modules 一起清掉（C4：本机工位可能改过里面的工具），检查通过后重装
    git(wt.path, ['clean', '-fdxq'])
    fs.mkdirSync(path.join(wt.path, '.eng', 'runtime'), { recursive: true })

    const ahead = gitOut(wt.path, ['rev-list', '--count', `${target}..HEAD`])
    if (ahead === '0') return reject('工位分支没有新提交')
    const hist = d.history ?? {}
    // 1. 实现角色（N5）：分支必须包含写测试那次的提交（或它已在目标分支里）；锁定清单从可信的提交里读。
    //    自己的改动（不含写测试的提交）里，锁定测试与锁定清单不能有任何改动
    let locks = []
    if (d.role === 'implement') {
      let trusted = target
      if (hist.testsSha) {
        const inTarget = isAncestor(wt.path, hist.testsSha, target)
        if (!inTarget && !isAncestor(wt.path, hist.testsSha, 'HEAD')) return reject(`工位分支不包含锁定测试的提交 ${String(hist.testsSha).slice(0, 10)}`)
        if (!inTarget) trusted = hist.testsSha
      }
      locks = trustedManifests(wt.path, trusted, d.taskId)
      if (hist.testsLocked && locks.length === 0) return reject(`可信提交里找不到 ${d.taskId} 的锁定清单`)
      if (locks.some((m) => !m.files)) return reject(`锁定清单读不出来或是空的：${locks.map((m) => m.name).join('、')}`)
      const lockedPaths = locks.flatMap((m) => m.files.map((f) => f.path))
      const range = trusted === target ? [`${target}...HEAD`] : [trusted, 'HEAD']
      const touched = diffNames(wt.path, range).filter((p) => p.startsWith('.eng/test-locks/') || lockedPaths.includes(p))
      if (touched.length) return reject(`改了锁定测试或锁定清单：${touched.join('、')}`)
      const findings = scanDiff(diffText(wt.path, range), { lockedPaths })
      if (findings.length) return reject(`反偷懒扫描：${findings.map((f) => `${f.rule} ${f.file}`).join('；')}`)
    }
    // 2. 写测试不合并、不 rebase（测试分支是实现的基线）；其他角色 rebase 到目标分支
    if (d.role !== 'test') {
      const rb = git(wt.path, ['rebase', '--quiet', target], { allowFail: true })
      if (!rb.ok) {
        git(wt.path, ['rebase', '--abort'], { allowFail: true })
        return reject(`rebase 到 ${target} 冲突`)
      }
    }
    // 以下所有检查、门禁与合并都针对这一个提交（N1）
    const vettedSha = gitOut(wt.path, ['rev-parse', 'HEAD'])
    // 3. 路径检查（目标分支到 vettedSha 的全部改动）：门禁与调度规则、依赖与测试配置 → 转人工（N4）
    const changed = diffNames(wt.path, [`${target}...${vettedSha}`])
    const diff = diffText(wt.path, [`${target}...${vettedSha}`])
    // 别的任务的锁定测试与已有的锁定清单，谁都不能改（C3）
    const lockIdx = targetLockIndex(wt.path, target)
    const ownLocks = new Set(locks.map((m) => m.name))
    const lockViolations = lockedTestViolations({
      role: d.role,
      taskId: d.taskId,
      changed: changed.filter((p) => !ownLocks.has(p)),
      lockedPaths: lockIdx.lockedPaths,
      manifests: lockIdx.manifests,
    })
    if (lockViolations.length) return reject(`改了锁定测试或锁定清单：${lockViolations.map((v) => `${v.rule} ${v.path}`).join('；')}`)
    const human = [...manifestViolations({ changed }), ...extraGateViolations({ changed }), ...exitCallViolations({ diff })]
    const violations = [...changedPathViolations({ role: d.role, changed, diff }), ...human]
    let act = violationAction(violations.filter((v) => !human.includes(v)))
    if (act === 'ok' && human.length) act = 'needs_human'
    const vText = violations.map((v) => `${v.rule} ${v.path}`).join('；')
    if (act === 'needs_human') return { ok: false, kind: 'needs_human', reason: `改了门禁、调度规则、依赖、测试配置或模型配置：${vText}` }
    if (act === 'reject') return reject(`路径检查：${vText}`)
    if (d.role === 'implement') {
      for (const m of locks) {
        const bad = lockMismatches(wt.path, vettedSha, m.files)
        if (bad.length) return reject(`测试锁核对失败（${m.name}）：${bad.join('、')}`)
      }
    } else {
      const findings = scanDiff(diff, { lockedPaths: [] })
      if (findings.length) return reject(`反偷懒扫描：${findings.map((f) => `${f.rule} ${f.file}`).join('；')}`)
    }
    if (d.role === 'test') {
      const added = changed.filter((p) => p.startsWith('.eng/test-locks/') && p.endsWith('.json'))
      if (added.length === 0) return reject('写测试的工位没有生成测试锁定清单')
      for (const m of added) {
        let data = null
        try {
          data = JSON.parse(gitOut(wt.path, ['show', `${vettedSha}:${m}`]))
        } catch {}
        if (!Array.isArray(data?.files) || data.files.length === 0) return reject(`锁定清单 ${m} 读不出来或是空的`)
        const bad = lockMismatches(wt.path, vettedSha, data.files)
        if (bad.length) return reject(`测试锁核对失败（${m}）：${bad.join('、')}`)
      }
    }
    // 4. 评审：结论与作者从 vettedSha 里读，逐行核对（N1、N2、Q6）
    let verdict = null
    let report = null
    if (d.role === 'review') {
      const orig = reviewedTaskOf(d.taskId)
      report = `docs/engineering/reviews/${orig}-cross-review.md`
      if (!changed.includes(report)) return reject(`评审没有写 ${report}`)
      const text = gitOut(wt.path, ['show', `${vettedSha}:${report}`])
      const vp = verdictLineProblems(text)
      if (vp.length) return reject(`评审结论不可信：${vp.slice(0, 3).join('；')}`)
      verdict = parseVerdict(text)
      const reviewer = AUTHOR_RE('评审作者').exec(text)?.[1]?.toLowerCase() ?? null
      const implementer = AUTHOR_RE('实现作者').exec(text)?.[1]?.toLowerCase() ?? null
      if (reviewer !== d.family) return reject(`评审报告的“评审作者”（${reviewer ?? '缺'}）必须正好是派工家族 ${d.family}`)
      const expectedImpl = loadHistory()[orig]?.implementer ?? d.implementer ?? null
      if (!expectedImpl) return { ok: false, kind: 'needs_human', reason: `查不到 ${orig} 的实现家族，无法核对评审独立性` }
      if (implementer !== expectedImpl) return reject(`评审报告的“实现作者”（${implementer ?? '缺'}）应为 ${expectedImpl}`)
      if (reviewer === expectedImpl) return reject(`评审家族与实现家族相同（${reviewer}）`)
    }
    // 5. 检查都过了才装依赖（N3）；依赖清单没变（变了已转人工），装的就是目标分支那一套
    if (!(await installDeps(wt.path, config))) return requeue('门禁前装依赖失败')
    // 6. 门禁（记录即证据）；门禁前后核对主工作区（N7）与工位分支（N1）
    let gateCmds
    if (d.role === 'review') gateCmds = [`node tools/eng/collab.mjs verify-review ${report}`]
    else if (d.role === 'test') gateCmds = config.integration?.testGate ?? ['pnpm lint', 'pnpm gate:secrets']
    else gateCmds = config.integration?.gate ?? ['pnpm accept']
    const fp = rootFingerprint()
    const tr = await engTestRun({
      taskId: d.taskId,
      suite: `conductor-${d.role}-gate`,
      cwd: wt.path,
      command: gateCmds.join(' && '),
      actor,
      config,
    })
    tripwire(fp, `${d.taskId} 的门禁`)
    if (!tr.id) return reject(`门禁没能记录：${tr.error ?? '未知原因'}`)
    if (!tr.pass) return reject(`门禁失败：${gateCmds.join(' && ')}（记录 ${tr.id}，日志 .eng/${tr.log}）`)
    if (gitOut(wt.path, ['rev-parse', 'HEAD']) !== vettedSha) return reject('门禁期间工位分支被改动')

    const done = async (merged) => {
      if (after) await after(merged)
      return merged
    }
    if (d.role === 'test') return done({ ok: true, evidence: tr.id, headSha: vettedSha })

    // 7. 快进合并 vettedSha 本身（主工作区就在目标分支上，启动时已核对）
    if (rootBranch() !== target) return requeue(`主工作区不在 ${target} 上，暂不合并`)
    const dirt = rootDirt()
    if (dirt.length) return requeue(`主工作区有别人的未提交改动（${dirt.slice(0, 3).join('、')}），暂不合并`)
    assertTargetUnmoved(config)
    const ff = git(ROOT, ['merge', '--ff-only', '--quiet', vettedSha], { allowFail: true })
    if (!ff.ok) return requeue(`快进合并到 ${target} 失败（目标分支有新提交，下轮重来）`)
    noteTarget(config)
    log(`已合并 ${wt.branch}@${vettedSha.slice(0, 10)} → ${target}`)
    return done({ ok: true, evidence: tr.id, verdict, headSha: vettedSha })
  })
}

function pushTarget(config) {
  if (!config.integration?.push) return
  const target = config.integration?.target ?? 'main'
  const remote = config.integration?.remote ?? 'origin'
  for (let i = 0, wait = 2000; i < 4; i++, wait *= 2) {
    if (git(ROOT, ['push', '--quiet', remote, `${target}:${target}`], { allowFail: true }).ok) return
    spawnSync('sleep', [String(wait / 1000)])
  }
  log(`推送 ${target} 失败（下次合并后再推）`)
}

function checkpoint(note, taskId) {
  const dirt = rootDirt()
  if (dirt.length) {
    log(`跳过检查点：主工作区有别人的未提交改动（${dirt.slice(0, 3).join('、')}）`)
    return null
  }
  if (lastGoodConfig) assertTargetUnmoved(lastGoodConfig)
  const r = engTry(
    ['checkpoint', 'save', '--note', note, ...(taskId ? ['--task', taskId] : []), '--trigger', 'conductor', '--commit'],
    'conductor',
    '保存检查点',
  )
  if (r.ok && lastGoodConfig) noteTarget(lastGoodConfig)
  return r.ok ? r.data : null
}

// ---------------------------------------------------------------- 合并之后的工程记录
function afterTestAccepted({ d, agentId, merged, result, branch }) {
  const summary = modelText(result?.summary)
  updateHistory(d.taskId, {
    testAuthor: d.family,
    testTier: d.tier,
    testsLocked: true,
    testsBranch: branch,
    testsSha: merged.headSha,
    failures: 0,
    quotaStreak: 0,
    avoidFamilies: [],
    lastSummary: summary,
  })
  engTry(
    [
      'task',
      'note',
      d.taskId,
      '--text',
      `调度器：验收测试由 ${d.family}:${d.tier}（${d.model}）写完并锁定，分支 ${branch}（${merged.headSha.slice(0, 10)}），门禁记录 ${merged.evidence}。${summary}`.slice(
        0,
        1500,
      ),
    ],
    d.family,
    '记任务备注',
  )
  engMust(['task', 'release', d.taskId, '--agent', agentId, '--to', 'ready', '--reason', '验收测试已锁定，等待实现'], d.family, '释放任务')
}

/** 登记交叉评审任务，并在历史里记下它评的是哪一次合并（Q8 补登靠这个） */
function registerReview({ taskId, family, task, mergedSha }) {
  const list = eng(['task', 'list'])
  if (!list.ok) throw new StepError(`读任务列表失败：${list.error}`)
  const tasks = list.data?.tasks ?? []
  const open = tasks.find((x) => x.id.startsWith('XR-') && reviewedTaskOf(x.id) === taskId && !['completed', 'failed', 'blocked'].includes(x.status))
  if (open) {
    updateHistory(taskId, { xr: open.id, xrFor: mergedSha })
    log(`${taskId} 已有未完成的交叉评审 ${open.id}，沿用`)
    return open.id
  }
  const ids = tasks.map((t) => t.id)
  const xr = reviewTaskId(taskId, ids)
  const reviewers = ['codex', 'gemini', 'claude'].filter((f) => f !== family)
  engMust(
    [
      'task',
      'add',
      '--id',
      xr,
      '--kind',
      'review',
      '--priority',
      task?.priority ?? 'P1',
      '--deps',
      taskId,
      '--title',
      `交叉评审 ${taskId}（实现 ${family} → 评审须为 ${reviewers.join(' 或 ')}）：${String(task?.title ?? '').slice(0, 60)}`,
      '--accept',
      `按 docs/engineering/templates/cross-review.md 写 docs/engineering/reviews/${taskId}-cross-review.md，覆盖 J2-04 六维；collab.mjs verify-review 通过；高、中级发现重开 ${taskId}`,
    ],
    'conductor',
    `登记 ${xr}`,
  )
  updateHistory(taskId, { xr, xrFor: mergedSha })
  return xr
}

/** 已合并、已 passed 却没登记交叉评审的任务（上次合并后落账中断），每轮补登（Q8） */
function reconcileReviews(config) {
  const hist = loadHistory()
  const list = eng(['task', 'list'])
  if (!list.ok) return
  const tasks = list.data?.tasks ?? []
  for (const t of tasks) {
    const h = hist[t.id]
    if (t.status !== 'passed' || t.id.startsWith('XR-') || !h?.implementer || !h.mergedSha || h.xrFor === h.mergedSha) continue
    if (!inScope(config, t.id)) continue
    try {
      const xr = registerReview({ taskId: t.id, family: h.implementer, task: t, mergedSha: h.mergedSha })
      log(`补登交叉评审 ${xr}（${t.id} 已合并但上次没登记上）`)
    } catch (e) {
      log(`补登 ${t.id} 的交叉评审失败：${e.message}`)
    }
  }
}

function afterImplementMerged({ d, task, merged, result, config }) {
  const summary = modelText(result?.summary)
  engMust(['task', 'set', d.taskId, '--status', 'testing'], d.family, '转 testing')
  engMust(['task', 'set', d.taskId, '--status', 'passed', '--evidence', merged.evidence], d.family, '标 passed')
  updateHistory(d.taskId, {
    implementer: d.family,
    implementerTier: d.tier,
    mergedSha: merged.headSha,
    failures: 0,
    quotaStreak: 0,
    mergeRequeues: 0,
    avoidFamilies: [],
    lastSummary: summary,
    exhausted: false,
  })
  engTry(
    [
      'task',
      'note',
      d.taskId,
      '--text',
      `调度器：由 ${d.family}:${d.tier}（${d.model}）实现，门禁 ${merged.evidence} 通过并合入（${merged.headSha.slice(0, 10)}）。${summary}`.slice(0, 1500),
    ],
    d.family,
    '记任务备注',
  )
  const xr = registerReview({ taskId: d.taskId, family: d.family, task, mergedSha: merged.headSha })
  checkpoint(`调度器合并 ${d.taskId}（实现，${d.family}:${d.tier}），登记 ${xr}`, d.taskId)
  pushTarget(config)
}

function afterReviewMerged({ d, agentId, merged, result, config }) {
  const orig = reviewedTaskOf(d.taskId)
  const summary = modelText(result?.summary)
  engMust(['task', 'set', d.taskId, '--status', 'testing'], d.family, '转 testing')
  engMust(['task', 'set', d.taskId, '--status', 'passed', '--evidence', merged.evidence], d.family, '标 passed')
  engTry(
    ['task', 'note', d.taskId, '--text', `调度器：${d.family}:${d.tier} 完成交叉评审，结论 ${merged.verdict}。${summary}`.slice(0, 1500)],
    d.family,
    '记任务备注',
  )
  checkpoint(`调度器合并 ${d.taskId}（评审 ${merged.verdict}，${d.family}:${d.tier}）`, d.taskId)
  engMust(['task', 'set', d.taskId, '--status', 'completed'], d.family, '评审任务 completed')
  if (merged.verdict === 'APPROVED') {
    engMust(['task', 'set', orig, '--status', 'completed'], 'conductor', `${orig} completed`)
  } else {
    engMust(['task', 'set', orig, '--status', 'in_progress', '--agent', agentId, '--reason', `交叉评审 ${d.taskId} 要求修改`], 'conductor', `重开 ${orig}`)
    engMust(
      ['task', 'release', orig, '--agent', agentId, '--to', 'ready', '--reason', `交叉评审 ${d.taskId} 要求修改，等待重新实现`],
      'conductor',
      `释放 ${orig}`,
    )
    updateHistory(orig, {
      failures: 0,
      exhausted: false,
      lastSummary: `交叉评审 ${d.taskId} 要求修改，见 docs/engineering/reviews/${orig}-cross-review.md。${summary}`.slice(0, 1500),
    })
  }
  updateHistory(d.taskId, { reviewer: d.family, verdict: merged.verdict })
  checkpoint(`交叉评审 ${d.taskId} 结项：${orig} ${merged.verdict === 'APPROVED' ? 'completed' : '重开'}`, orig)
  pushTarget(config)
}

/**
 * 没有成功合并时怎么办：requeue（额度、目标分支在动）→ 放回就绪不计失败；needs_human → blocked 并登记阻塞；
 * 其余计一次失败，按 decideNext 重试或转 failed（并记 exhausted，C8）。
 */
function settleFailure({ d, agentId, kind, outcome, reason, result, config, branch }) {
  const hist = loadHistory()[d.taskId] ?? {}
  if (kind === 'requeue') {
    const quota = outcome === 'quota'
    const streak = quota ? (hist.quotaStreak ?? 0) + 1 : 0
    const mergeRequeues = quota ? (hist.mergeRequeues ?? 0) : (hist.mergeRequeues ?? 0) + 1
    if (quota && streak >= (config.maxQuotaStreak ?? 6)) {
      return settleFailure({ d, agentId, kind: 'reject', outcome: 'error', reason: `连续 ${streak} 次撞额度上限`, result, config, branch })
    }
    // 合并阶段的重排队也有上限（N9）：连续 3 次没合上按失败处理
    if (!quota && mergeRequeues >= (config.maxMergeRequeues ?? 3)) {
      return settleFailure({
        d,
        agentId,
        kind: 'reject',
        outcome: 'error',
        reason: `合并阶段连续 ${mergeRequeues} 次没合上：${reason}`,
        result,
        config,
        branch,
      })
    }
    updateHistory(d.taskId, { quotaStreak: streak, mergeRequeues, lastSummary: modelText(result?.summary) || hist.lastSummary })
    engMust(['task', 'release', d.taskId, '--agent', agentId, '--to', 'ready', '--reason', reason.slice(0, 300)], d.family, '放回就绪')
    return
  }
  if (kind === 'needs_human') {
    engTry(['task', 'note', d.taskId, '--text', `调度器：${reason}。分支 ${branch} 保留，等人工审后合并`.slice(0, 1500)], d.family, '记任务备注')
    engMust(['task', 'block', d.taskId, '--reason', `需人工合并：${reason}`.slice(0, 300)], d.family, '转 blocked')
    engTry(
      [
        'blocker',
        'add',
        '--title',
        `${d.taskId} 的分支改了门禁或调度规则，需人工审后合并`,
        '--kind',
        'external_review',
        '--detail',
        `${reason}。分支 ${branch}`.slice(0, 1500),
        '--affects',
        d.taskId,
      ],
      'conductor',
      '登记阻塞',
    )
    updateHistory(d.taskId, { lastSummary: reason, needsHuman: branch })
    return
  }
  const failures = (hist.failures ?? 0) + 1
  const next = decideNext({ outcome: outcome === 'done' ? 'error' : outcome, failures, maxRetries: config.maxRetries })
  const avoid = new Set(hist.avoidFamilies ?? [])
  if (next.switchModel) avoid.add(d.family)
  updateHistory(d.taskId, {
    failures,
    quotaStreak: 0,
    mergeRequeues: 0,
    avoidFamilies: [...avoid],
    lastSummary: modelText(`${reason}。${result?.summary ?? ''}`),
  })
  engTry(
    ['task', 'note', d.taskId, '--text', `调度器：${d.family}:${d.tier} 第 ${failures} 次失败（${outcome}）：${reason}`.slice(0, 1500)],
    d.family,
    '记任务备注',
  )
  if (next.action === 'retry') {
    engMust(['task', 'release', d.taskId, '--agent', agentId, '--to', 'interrupted', '--reason', `调度器重试：${reason}`.slice(0, 300)], d.family, '释放任务')
    return
  }
  engMust(['task', 'set', d.taskId, '--status', 'failed', '--reason', `调度器：连续 ${failures} 次失败：${reason}`.slice(0, 300)], d.family, '转 failed')
  updateHistory(d.taskId, { exhausted: true })
  engTry(
    [
      'blocker',
      'add',
      '--title',
      `${d.taskId} 连续失败，需人工查看`,
      '--kind',
      'other',
      '--detail',
      `最后一次：${d.family}:${d.tier}，${outcome}：${reason}。运行记录见 .eng/runtime/runs/；看完后 node tools/eng/conductor.mjs reset ${d.taskId}`.slice(
        0,
        1500,
      ),
      '--affects',
      d.taskId,
    ],
    'conductor',
    '登记阻塞',
  )
}

/** 工位交回的结果（本机跑完，或总控从租约里读到）统一在这里落账 */
async function settle({ d, task, wt, config, agentId, exec }) {
  const { outcome, result } = exec
  if (outcome === 'quota')
    return settleFailure({ d, agentId, kind: 'requeue', outcome, reason: `${d.family} 额度耗尽，等重置后续派`, result, config, branch: wt.branch })
  if (outcome !== 'done') return settleFailure({ d, agentId, kind: 'reject', outcome, reason: `工位结束状态 ${outcome}`, result, config, branch: wt.branch })
  // 合并之后的记账、检查点、推送都在合并锁里做（N9）
  const after = (m) => {
    updateHistory(d.taskId, { quotaStreak: 0, mergeRequeues: 0 })
    if (d.role === 'test') return afterTestAccepted({ d, agentId, merged: m, result, branch: wt.sessionBranch ?? wt.branch })
    if (d.role === 'implement') return afterImplementMerged({ d, task, agentId, merged: m, result, config })
    return afterReviewMerged({ d, agentId, merged: m, result, config })
  }
  const merged = await integrate({ d, wt, config, actor: d.family, after })
  // 绊线：结果原样留着（远端租约不删、本机任务放回中断），等人工核对
  if (merged.kind === 'hold') return 'hold'
  if (!merged.ok) return settleFailure({ d, agentId, kind: merged.kind, outcome: 'error', reason: merged.reason, result, config, branch: wt.branch })
  if (d.role === 'test') return
  // 合并成功的分支删掉，下次同一任务从目标分支重新开始
  removeWorktree({ root: ROOT, path: wt.path })
  git(ROOT, ['branch', '-D', wt.branch], { allowFail: true })
}

// ---------------------------------------------------------------- solo / 总控自己带的工位
function baseFor(d, config) {
  const target = config.integration?.target ?? 'main'
  const h = d.history ?? {}
  if (d.role === 'implement' && h.testsSha) {
    // 测试提交已经合进目标分支（交叉评审打回后重做）：从目标分支开始，不能退回到旧的测试提交
    if (git(ROOT, ['merge-base', '--is-ancestor', h.testsSha, target], { allowFail: true }).ok) return target
    if (!git(ROOT, ['cat-file', '-e', `${h.testsSha}^{commit}`], { allowFail: true }).ok && h.testsBranch) {
      git(ROOT, ['fetch', '--quiet', '--no-tags', config.leases?.remote ?? 'origin', `+refs/heads/${h.testsBranch}:refs/conductor/tests/${d.taskId}`], {
        allowFail: true,
      })
    }
    if (git(ROOT, ['cat-file', '-e', `${h.testsSha}^{commit}`], { allowFail: true }).ok) return h.testsSha
    // 不退回目标分支：那样实现会在没有锁定测试的基线上做（N5）
    throw new StepError(`${d.taskId} 的测试提交 ${String(h.testsSha).slice(0, 10)}（分支 ${h.testsBranch ?? '未记'}）取不到`)
  }
  return target
}

const wtBase = (config) => path.join(config.worktreeDir ?? `${ROOT}-wt`, WORKER || HOST)

async function runLocal(d, config, task) {
  const agentId = `${WORKER}.${d.family}`
  const leaseMode = config.leases?.mode === 'git'
  const remote = config.leases?.remote ?? 'origin'
  const ttl = config.leases?.ttlMs ?? 15 * 60_000
  if (leaseMode) {
    const l = acquireLease({
      repoDir: ROOT,
      remote,
      task: d.taskId,
      holder: WORKER,
      nowMs: Date.now(),
      ttlMs: ttl,
      extra: { state: 'running', role: d.role, family: d.family, tier: d.tier, model: d.model },
    })
    if (!l.ok) return log(`跳过 ${d.taskId}：租约被 ${l.holder} 持有`)
  }
  const claimTtl = String(Math.ceil((config.wallMs + 2 * 3600_000) / 1000))
  const claim = eng(['task', 'claim', d.taskId, '--agent', agentId, '--ttl', claimTtl], d.family)
  if (!claim.ok) {
    if (leaseMode) releaseLease({ repoDir: ROOT, remote, task: d.taskId, holder: WORKER })
    return log(`跳过 ${d.taskId}：认领失败（${claim.error}）`)
  }
  log(`派出 ${d.taskId} → ${d.family}:${d.tier}（${d.model}），角色 ${d.role}`)
  if (d.role === 'review') d.implementer = implementerOfReview(task) ?? null
  let settled = false
  let wt = null
  try {
    let base
    try {
      base = baseFor(d, config)
    } catch (e) {
      settleFailure({ d, agentId, kind: 'reject', outcome: 'error', reason: e.message, result: null, config, branch: null })
      settled = true
      return
    }
    wt = ensureWorktree({ root: ROOT, task: d.taskId, actor: WORKER, base, dir: wtBase(config) })
    if (!(await installDeps(wt.path, config))) log(`${d.taskId}：工作区装依赖失败，工位自行处理`)
    const exec = await executeAgent({
      d,
      task,
      wt,
      config,
      hist: d.history ?? {},
      onRenew: () => {
        eng(['task', 'claim', d.taskId, '--agent', agentId, '--ttl', claimTtl], d.family)
        if (leaseMode) renewLease({ repoDir: ROOT, remote, task: d.taskId, holder: WORKER, nowMs: Date.now(), ttlMs: ttl })
      },
    })
    poolsAfterRun(d.family, exec, config)
    log(`结果 ${d.taskId}：${exec.outcome}（退出码 ${exec.run.code}，${Math.round(exec.run.durationMs / 1000)} 秒，约 ${exec.cost.toFixed(3)} 美元）`)
    settled = (await settle({ d, task, wt, config, agentId, exec })) !== 'hold'
  } catch (e) {
    log(`派工 ${d.taskId} 出错：${e instanceof StepError ? e.message : (e?.stack ?? e)}`)
  } finally {
    if (!settled) {
      // 认领之后出了异常：把任务放回去，别让它卡在进行中（C3）
      const t = taskStatus(d.taskId)
      if (t && ['in_progress', 'testing', 'under_review'].includes(t.status) && t.claimed_by === agentId) {
        engTry(['task', 'release', d.taskId, '--agent', agentId, '--to', 'interrupted', '--reason', '调度器异常，已放回'], d.family, '异常后释放任务')
      }
    }
    if (leaseMode) releaseLease({ repoDir: ROOT, remote, task: d.taskId, holder: WORKER })
    if (wt && !settled) removeWorktree({ root: ROOT, path: wt.path })
  }
}

// ---------------------------------------------------------------- 总控：处理远端工位的租约（第 14.3 节）
const remoteAgentId = (lease) => `${lease.holder}.${lease.family}`
const LEASE_PREFIX = 'refs/eng/leases/'
// 总控发布过的看板任务（编号 → 最后一次上板的时间）。只在内存里：放进文件工位就能改它
const boarded = new Map()
// 每个租约总控最后一次看到它变化的时间：过期按总控自己的时钟算，不信工位报的时间（Q7）
const leaseSeen = new Map()

/** 远端全部租约，带引用名里的任务编号（N2：租约里的 task 必须与引用名一致） */
function remoteLeases(config) {
  const remote = config.leases?.remote ?? 'origin'
  const r = git(ROOT, ['ls-remote', remote, `${LEASE_PREFIX}*`], { allowFail: true })
  if (!r.ok || !r.out) return []
  const out = []
  for (const line of r.out.split('\n')) {
    const ref = line.split('\t')[1]
    if (!ref?.startsWith(LEASE_PREFIX)) continue
    const refTask = ref.slice(LEASE_PREFIX.length)
    const lease = readLease({ repoDir: ROOT, remote, task: refTask })
    if (lease) out.push({ lease, refTask })
  }
  return out
}

/** 只留 family:tier 这一个候选的配置：用路由硬规则核对工位自报的家族与档位 */
function onlyCandidate(config, family, tier) {
  const want = `${family}:${tier}`
  const roles = {}
  for (const [cat, byRole] of Object.entries(config.roles ?? {})) {
    roles[cat] = {}
    for (const [r, list] of Object.entries(byRole ?? {})) roles[cat][r] = (list ?? []).filter((e) => e === want)
  }
  return { ...config, roles }
}

/**
 * 远端租约能不能信（N2）：形状对；任务在范围里、没用尽失败次数；要么已由这个工位登记在做，要么在总控的看板上；
 * 角色由总控按自己的历史重算；家族与档位要过路由硬规则（用不带账号档位收紧的原始配置）。返回问题列表
 */
function vetRemoteLease(lease, refTask, config, boardable) {
  const shape = leaseShapeProblems(lease, refTask)
  if (shape.length) return shape
  const id = lease.task
  const task = taskStatus(id)
  if (!task) return [`任务 ${id} 不存在`]
  if (!inScope(config, id)) return [`任务 ${id} 不在调度范围内`]
  const hist = loadHistory()
  if (hist[id]?.exhausted) return [`任务 ${id} 失败次数已用尽，等人工 reset`]
  const claimedByIt = ['in_progress', 'testing', 'under_review'].includes(task.status) && task.claimed_by === remoteAgentId(lease)
  const onBoard = boardable.has(id) || (boarded.get(id) ?? 0) > Date.now() - 24 * 3600_000
  if (!claimedByIt && !onBoard) return [`任务 ${id} 不在总控发布的看板上`]
  const h = historyFor(hist, id)
  const role = roleFor(task, config, h)
  if (lease.role !== role) return [`${id} 现在的角色是 ${role}，租约报的是 ${lease.role}`]
  // 租约验签之前，远端工位的身份（家族）核实不了：交叉评审不接受远端的（N2、N12）
  if (role === 'review' && config.integration?.trustRemoteReviews !== true) return [`${id} 是交叉评审，远端工位交回的评审暂不接受`]
  let raw
  try {
    raw = loadConfig(ROOT)
  } catch {
    raw = config
  }
  const pick = chooseAgent({
    task,
    role,
    config: onlyCandidate(raw, lease.family, lease.tier),
    pools: { pools: {} },
    nowMs: Date.now(),
    history: h,
    hostFamilies: [lease.family],
  })
  if (pick.family !== lease.family || pick.tier !== lease.tier) return [`${lease.family}:${lease.tier} 按路由硬规则不能做 ${id} 的 ${role}`]
  return []
}

/** 不可信的租约：记日志、放回任务（如果是它认领的）、删掉租约 */
function dropBadLease(lease, refTask, problems, config) {
  const remote = config.leases?.remote ?? 'origin'
  log(`丢弃远端租约 ${refTask}（${modelText(lease?.holder, 80)}）：${problems.map((p) => modelText(p, 200)).join('；')}`)
  if (typeof lease?.holder === 'string' && typeof lease?.family === 'string') {
    const t = taskStatus(refTask)
    const agentId = `${lease.holder}.${lease.family}`
    if (t?.claimed_by === agentId && ['in_progress', 'testing', 'under_review'].includes(t.status))
      engTry(['task', 'release', refTask, '--agent', agentId, '--to', 'ready', '--reason', '远端租约没通过总控核对，已放回'], 'conductor', '放回任务')
  }
  dropLease({ repoDir: ROOT, remote, task: refTask, expectSha: lease?.sha })
  leaseSeen.delete(refTask)
}

/** 登记远端工位在做（只认已核对过的租约） */
function trackRemote(lease, config) {
  const agentId = remoteAgentId(lease)
  const t = taskStatus(lease.task)
  if (!t) return false
  const ttl = String(Math.ceil((config.leases?.ttlMs ?? 900_000) / 1000) * 2)
  if (['in_progress', 'testing', 'under_review'].includes(t.status) && t.claimed_by === agentId) {
    eng(['task', 'claim', lease.task, '--agent', agentId, '--ttl', ttl], lease.family)
    return true
  }
  if (['ready', 'interrupted', 'failed'].includes(t.status)) {
    const r = eng(['task', 'claim', lease.task, '--agent', agentId, '--ttl', ttl], lease.family)
    if (r.ok) log(`登记远端工位 ${lease.holder} 在做 ${lease.task}（${lease.family}:${lease.tier}，${lease.role}）`)
    return r.ok
  }
  return false
}

async function integrateRemote(lease, config, tasksById) {
  const remote = config.leases?.remote ?? 'origin'
  const agentId = remoteAgentId(lease)
  // 分支名由总控按已核对的工位名与任务编号拼出来，不用租约里的（N10）
  const branch = `agent/${lease.holder}/${lease.task}`
  const task = tasksById.get(lease.task) ?? taskStatus(lease.task)
  const d = {
    taskId: lease.task,
    role: lease.role,
    family: lease.family,
    tier: lease.tier,
    model: modelText(lease.model, 80),
    history: historyFor(loadHistory(), lease.task),
    implementer: lease.role === 'review' ? implementerOfReview(task) : null,
  }
  if (!trackRemote(lease, config)) {
    log(`远端结果 ${lease.task}（${lease.holder}）对不上任务当前状态，丢弃租约`)
    dropLease({ repoDir: ROOT, remote, task: lease.task, expectSha: lease.sha })
    return
  }
  const failedAs = ['timeout', 'stalled', 'error'].includes(lease.result?.outcome) ? lease.result.outcome : 'error'
  const exec = {
    outcome: lease.state === 'done' ? 'done' : lease.state === 'quota' ? 'quota' : failedAs,
    result: cleanResult({ ...(lease.result ?? {}), status: 'done' }),
  }
  let wt = null
  let settled = false
  try {
    if (exec.outcome === 'done') {
      // 取回工位分支，核对它推上来的提交就是租约里报的那个；核对完才动本地分支（N10）
      const dir = path.join(wtBase(config), '_incoming', lease.holder)
      const wtPath = path.join(dir, lease.task)
      if (fs.existsSync(wtPath)) removeWorktree({ root: ROOT, path: wtPath })
      const f = git(ROOT, ['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${branch}:refs/conductor/incoming/${lease.task}`], { allowFail: true })
      if (!f.ok) throw new StepError(`取不回工位分支 ${branch}：${f.err.slice(-200)}`)
      const got = gitOut(ROOT, ['rev-parse', `refs/conductor/incoming/${lease.task}`])
      if (got !== lease.headSha) throw new StepError(`工位分支 ${branch} 的提交 ${got.slice(0, 10)} 与租约里报的 ${String(lease.headSha).slice(0, 10)} 不一致`)
      git(ROOT, ['branch', '-f', branch, got])
      wt = ensureWorktree({ root: ROOT, task: lease.task, actor: lease.holder, base: got, dir })
      if (wt.branch !== branch) throw new StepError(`工位分支名不合约定：${branch}`)
      // 依赖在 integrate 里、检查通过之后才装（N3）
    } else wt = { path: null, branch }
    log(`收到远端结果 ${lease.task}（${lease.holder}，${lease.family}:${lease.tier}，${lease.role}）：${exec.outcome}`)
    settled = (await settle({ d, task, wt, config, agentId, exec })) !== 'hold'
  } catch (e) {
    log(`处理远端结果 ${lease.task} 出错：${e instanceof StepError ? e.message : (e?.stack ?? e)}`)
    if (!isTripped()) {
      try {
        settleFailure({ d, agentId, kind: 'reject', outcome: 'error', reason: e?.message ?? String(e), result: exec.result, config, branch })
        settled = true
      } catch (e2) {
        log(`落账失败：${e2.message}`)
      }
    }
  } finally {
    if (settled) {
      dropLease({ repoDir: ROOT, remote, task: lease.task, expectSha: lease.sha })
      leaseSeen.delete(lease.task)
    }
    if (wt?.path && fs.existsSync(wt.path)) removeWorktree({ root: ROOT, path: wt.path })
  }
}

// ---------------------------------------------------------------- 工位模式（第 14.4 节）
/** 用本机（可信）的密钥扫描器扫 base..head 新增与修改的文件；有疑似密钥时返回说明，否则 null */
function scanChangedForSecrets(wtPath, base, head) {
  const r = spawnSync('git', ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=d', `${base}..${head}`], {
    cwd: wtPath,
    encoding: 'utf8',
    env: LOCAL_GIT_ENV,
    maxBuffer: 64 * 1024 * 1024,
  })
  const files = (r.stdout ?? '').split('\0').filter(Boolean)
  if (files.length === 0) return null
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-scan-'))
  try {
    for (const f of files) {
      const b = spawnSync('git', ['show', `${head}:${f}`], { cwd: wtPath, env: LOCAL_GIT_ENV, maxBuffer: 256 * 1024 * 1024 })
      if (b.status !== 0) continue
      const dest = path.join(tmp, f)
      if (!dest.startsWith(`${tmp}${path.sep}`)) continue
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.writeFileSync(dest, b.stdout)
    }
    const s = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'accept', 'secret-scan.mjs'), '--dir', tmp, '--json'], {
      encoding: 'utf8',
      env: envFor(lastGoodConfig),
    })
    if (s.status === 0) return null
    let j = null
    try {
      j = JSON.parse(s.stdout)
    } catch {}
    return (j?.findings ?? []).map((f) => `${f.file}:${f.line ?? ''} ${f.rule}`).join('；') || `扫描器退出码 ${s.status}`
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

function publishHeartbeat(config, running) {
  const pools = readJson(POOLS_FILE, { pools: {} })
  const now = Date.now()
  const payload = {
    worker: WORKER,
    host: HOST,
    plan: process.env.CONDUCTOR_PLAN || config.host?.plan || null,
    families: detectHostFamilies(config),
    caps: hostCaps(config),
    renewedAt: now,
    ttlMs: config.leases?.ttlMs ?? 900_000,
    running: [...running.keys()],
    pools: Object.fromEntries(FAMILIES.map((f) => [f, { cooldownUntil: pools.pools?.[f]?.cooldownUntil > now ? pools.pools[f].cooldownUntil : null }])),
  }
  const r = publishJsonRef({ repoDir: ROOT, remote: config.leases?.remote ?? 'origin', ref: `${WORKERS_PREFIX}${WORKER}`, payload })
  if (!r.ok) log('心跳推不上去：检查机器人令牌（CONDUCTOR_GITHUB_TOKEN）与网络放行')
  return r.ok
}

/** 测试分支名能不能拿来 fetch：git 模式只认 agent/<工位>/<任务>，各自分支模式再认工位分支 */
function fetchableTestsBranch(b, config) {
  const v = String(b ?? '')
  if (/^agent\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(v)) return true
  return (
    isBranchMode(config) &&
    sessionBranches(`${'0'.repeat(40)}\trefs/heads/${v}`, { prefixes: sessionPrefixes(config), target: config.integration?.target ?? 'main' }).length === 1
  )
}

/** 工位干一个任务：取基线、建工作区、装依赖、跑模型、扫密钥。两种传输共用；ctx.wt 由调用方清理 */
async function workOnTask(d, config, task, board, ctx, onRenew) {
  const remote = config.leases?.remote ?? 'origin'
  // 基线：看板里的目标提交（各自分支模式下就是取到的目标分支）；实现角色用写测试那次的提交
  const target = board.target ?? config.integration?.target ?? 'main'
  git(ROOT, ['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${target}:refs/conductor/target`])
  let base = board.targetSha && git(ROOT, ['cat-file', '-e', `${board.targetSha}^{commit}`], { allowFail: true }).ok ? board.targetSha : 'refs/conductor/target'
  const h = d.history ?? {}
  if (d.role === 'implement' && h.testsSha) {
    // 实现必须从锁定测试的提交长出来（或它已在目标分支里）；取不到就交回失败，不退回目标分支（N5）
    const testsSha = String(h.testsSha)
    if (!/^[0-9a-f]{40}$/.test(testsSha)) throw new StepError(`看板里 ${d.taskId} 的测试提交不合法`)
    const merged = () => git(ROOT, ['merge-base', '--is-ancestor', testsSha, 'refs/conductor/target'], { allowFail: true }).ok
    const have = () => git(ROOT, ['cat-file', '-e', `${testsSha}^{commit}`], { allowFail: true }).ok
    if (!have() && h.testsBranch && fetchableTestsBranch(h.testsBranch, config))
      git(ROOT, ['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${h.testsBranch}:refs/conductor/tests/${d.taskId}`], { allowFail: true })
    if (!(have() && merged())) {
      if (!have()) throw new StepError(`${d.taskId} 的测试提交 ${testsSha.slice(0, 10)} 取不到`)
      base = testsSha
    }
  }
  const wt = ensureWorktree({ root: ROOT, task: d.taskId, actor: WORKER, base, dir: wtBase(config) })
  ctx.wt = wt
  if (!(await installDeps(wt.path, config))) log(`${d.taskId}：工作区装依赖失败，工位自行处理`)
  const exec = await executeAgent({ d, task, wt, config, hist: h, onRenew })
  poolsAfterRun(d.family, exec, config)
  log(`结果 ${d.taskId}：${exec.outcome}（退出码 ${exec.run.code}，${Math.round(exec.run.durationMs / 1000)} 秒，约 ${exec.cost.toFixed(3)} 美元）`)
  const result = exec.result ? { summary: exec.result.summary, tests: exec.result.tests, files: exec.result.files, questions: exec.result.questions } : {}
  if (exec.outcome !== 'done') return { exec, result }
  // 推之前先扫一遍新增内容里的密钥（P4）
  git(wt.path, ['reset', '--hard', '--quiet'])
  const headSha = gitOut(wt.path, ['rev-parse', 'HEAD'])
  return { exec, result, headSha, base, leaks: scanChangedForSecrets(wt.path, base, headSha) }
}

async function runAsWorker(d, config, task, board) {
  const remote = config.leases?.remote ?? 'origin'
  const ttl = config.leases?.ttlMs ?? 15 * 60_000
  const branch = `agent/${WORKER}/${d.taskId}`
  const l = acquireLease({
    repoDir: ROOT,
    remote,
    task: d.taskId,
    holder: WORKER,
    nowMs: Date.now(),
    ttlMs: ttl,
    extra: { state: 'running', role: d.role, family: d.family, tier: d.tier, model: d.model, branch, worker: WORKER },
  })
  if (!l.ok) return log(`跳过 ${d.taskId}：租约被 ${l.holder ?? '别的工位'} 持有`)
  log(`认领 ${d.taskId} → ${d.family}:${d.tier}（${d.model}），角色 ${d.role}`)
  const report = (state, extra = {}) => {
    const r = renewLease({
      repoDir: ROOT,
      remote,
      task: d.taskId,
      holder: WORKER,
      nowMs: Date.now(),
      ttlMs: ttl,
      extra: { state, finishedAt: Date.now(), ...extra },
    })
    if (!r.ok) log(`交回 ${d.taskId} 的结果失败：租约已不在自己手里（可能已被总控收回）`)
    return r.ok
  }
  const ctx = {}
  try {
    const w = await workOnTask(d, config, task, board, ctx, () =>
      renewLease({ repoDir: ROOT, remote, task: d.taskId, holder: WORKER, nowMs: Date.now(), ttlMs: ttl, extra: { state: 'running' } }),
    )
    if (w.exec.outcome === 'quota') {
      const pools = readJson(POOLS_FILE, { pools: {} })
      return report('quota', { result: { ...w.result, outcome: 'quota' }, cooldownUntil: pools.pools?.[d.family]?.cooldownUntil ?? null })
    }
    if (w.exec.outcome !== 'done') return report('failed', { result: { ...w.result, outcome: w.exec.outcome, code: w.exec.run.code } })
    if (w.leaks) return report('failed', { result: { ...w.result, outcome: 'error', summary: `工位改动里有疑似密钥，没有推送：${modelText(w.leaks, 300)}` } })
    // 推自己的分支（命名空间 agent/<工位>/ 归本工位所有，可以覆盖）
    const p = git(ctx.wt.path, ['push', '--quiet', '--force', remote, `${w.headSha}:refs/heads/${branch}`], { allowFail: true })
    if (!p.ok) return report('failed', { result: { ...w.result, outcome: 'error', summary: `推不上工位分支 ${branch}：${p.err.slice(-200)}` } })
    report('done', { result: { ...w.result, outcome: 'done' }, headSha: w.headSha, branch })
  } catch (e) {
    log(`派工 ${d.taskId} 出错：${e instanceof StepError ? e.message : (e?.stack ?? e)}`)
    report('failed', { result: { outcome: 'error', summary: modelText(`工位异常：${e?.message ?? String(e)}`, 500) } })
  } finally {
    if (ctx.wt) removeWorktree({ root: ROOT, path: ctx.wt.path })
  }
}

// ---------------------------------------------------------------- 各自分支传输（第 16 节，leases.mode === 'branch'）
// 云端会话只能推自己的那一个分支：看板是目标分支上的 .eng/board.json（总控提交），
// 工位的认领、续约、结果都是自己分支上的提交（提交说明里的 Conductor-State）。
const BOARD_FILE = '.eng/board.json'
const BOARD_STATE_FILES = ['.eng/events.jsonl', '.eng/state.json', '.eng/project.json', '.eng/conductor-history.json']
const BOARD_MAX = 1024 * 1024
const isBranchMode = (config) => config?.leases?.mode === 'branch'
const sessionPrefixes = (config) =>
  Array.isArray(config.leases?.branchPrefixes) && config.leases.branchPrefixes.length ? config.leases.branchPrefixes : ['claude/', 'worker/']
// 工位自己的分支：云端会话用平台分配的会话分支，本地机器缺省 worker/<工位名>
const SELF_BRANCH = process.env.CONDUCTOR_SESSION_BRANCH || (WORKER ? `worker/${WORKER}` : '')
const CONDUCTOR_IDENT = {
  GIT_AUTHOR_NAME: 'conductor',
  GIT_AUTHOR_EMAIL: 'conductor@localhost',
  GIT_COMMITTER_NAME: 'conductor',
  GIT_COMMITTER_EMAIL: 'conductor@localhost',
}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** 本地 git，带额外环境（提交身份） */
function gitWith(cwd, args, extraEnv) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...LOCAL_GIT_ENV, ...extraEnv } })
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: scrub((r.stderr ?? '').trim()) }
}

/** 某个提交里的看板；没有、太大或不是 JSON 对象时返回 null */
function boardAt(rev) {
  const size = git(ROOT, ['cat-file', '-s', `${rev}:${BOARD_FILE}`], { allowFail: true })
  if (!size.ok || !(Number(size.out) <= BOARD_MAX)) return null
  const s = git(ROOT, ['show', `${rev}:${BOARD_FILE}`], { allowFail: true })
  if (!s.ok) return null
  try {
    const b = JSON.parse(s.out)
    return isObj(b) ? b : null
  } catch {
    return null
  }
}

/** 工位状态里的额度与能力（与第 14 节心跳同样的内容） */
function workerFacts(config) {
  const pools = readJson(POOLS_FILE, { pools: {} })
  const now = Date.now()
  return {
    plan: process.env.CONDUCTOR_PLAN || config.host?.plan || null,
    families: detectHostFamilies(config),
    caps: hostCaps(config),
    pools: Object.fromEntries(FAMILIES.map((f) => [f, { cooldownUntil: pools.pools?.[f]?.cooldownUntil > now ? pools.pools[f].cooldownUntil : null }])),
  }
}

// ---------------------------------------------------------------- 工位一侧
let selfChain = Promise.resolve()
/** 自己分支的推送串行做：续约与交结果不能同时追加提交 */
function withSelfLock(fn) {
  const run = selfChain.then(fn)
  selfChain = run.catch(() => {})
  return run
}
// 被总控收回、或工位重启后放弃的任务：模型跑完也不交结果
const abandoned = new Set()
const clearedLogged = new Set()

/** 远端自己分支的当前提交与状态；分支还不存在时 sha 为 null */
function readSelf(config) {
  const remote = config.leases?.remote ?? 'origin'
  const ref = `refs/heads/${SELF_BRANCH}`
  const r = git(ROOT, ['ls-remote', remote, ref], { allowFail: true })
  if (!r.ok) throw new StepError(`读不到自己的工位分支 ${SELF_BRANCH}：${r.err.slice(-200)}`)
  const has = r.out.split('\n').some((l) => l.split('\t')[1] === ref)
  if (!has) return { sha: null, state: null }
  const f = git(ROOT, ['fetch', '--quiet', '--no-tags', remote, `+${ref}:refs/conductor/self`], { allowFail: true })
  if (!f.ok) throw new StepError(`取不回自己的工位分支 ${SELF_BRANCH}：${f.err.slice(-200)}`)
  const sha = gitOut(ROOT, ['rev-parse', 'refs/conductor/self'])
  return { sha, state: parseSessionState(git(ROOT, ['log', '-1', '--format=%B', sha], { allowFail: true }).out) }
}

/** 在自己分支上追加一个状态提交并快进推送（不用 --force）；workSha 是结果提交的第二个父提交 */
function pushSelfState(config, lease, workSha = null) {
  const remote = config.leases?.remote ?? 'origin'
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { sha: tip } = readSelf(config)
    const parent = tip ?? gitOut(ROOT, ['rev-parse', 'refs/conductor/target'])
    const tree = gitOut(ROOT, ['rev-parse', `${parent}^{tree}`])
    const state = { worker: WORKER, ...workerFacts(config), renewedAt: Date.now(), lease: lease ?? null }
    const c = gitWith(ROOT, ['commit-tree', tree, '-p', parent, ...(workSha ? ['-p', workSha] : []), '-m', formatSessionState(state)], {
      ...CONDUCTOR_IDENT,
      GIT_AUTHOR_NAME: `conductor ${WORKER}`,
    })
    if (!c.ok) throw new StepError(`写状态提交失败：${c.err.slice(-200)}`)
    const p = git(ROOT, ['push', '--quiet', remote, `${c.out}:refs/heads/${SELF_BRANCH}`], { allowFail: true })
    if (p.ok) return { ok: true, sha: c.out, state }
    log(`推自己的工位分支 ${SELF_BRANCH} 失败（第 ${attempt} 次）：${p.err.slice(-200)}`)
  }
  return { ok: false }
}

const noPlan = () => ({ plan: { dispatch: [], skipped: [], wakeAt: null }, started: [] })

async function sessionWorkerTick(config, { running, inflight }) {
  const remote = config.leases?.remote ?? 'origin'
  const target = config.integration?.target ?? 'main'
  if (!git(ROOT, ['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${target}:refs/conductor/target`], { allowFail: true }).ok) {
    log(`取不到目标分支 ${target}`)
    return noPlan()
  }
  const board = boardAt('refs/conductor/target')
  if (board?.version !== 2) {
    log(`目标分支 ${target} 上还没有看板（总控没在跑？）`)
    return noPlan()
  }
  return withSelfLock(async () => {
    const { sha: tipSha, state } = readSelf(config)
    const ttl = config.leases?.ttlMs ?? 900_000
    const step = workerStep({
      board,
      worker: WORKER,
      tipSha,
      state,
      localRunning: [...running.keys()],
      nowMs: Date.now(),
      renewMs: config.leases?.renewMs ?? Math.round(ttl / 3),
    })
    const lease = state?.lease ?? null
    if (step.action === 'wait') return noPlan()
    if (step.action === 'renew') {
      pushSelfState(config, { ...lease, state: 'running' })
      return noPlan()
    }
    if (step.action === 'abandon') {
      if (running.has(step.task)) abandoned.add(step.task)
      log(`放弃 ${step.task}：${running.has(step.task) ? '总控已收回' : '本工位重启过，活已丢'}，交回空闲状态`)
      pushSelfState(config, null)
      return noPlan()
    }
    if (step.action === 'start') {
      const claim = board.claims?.[lease.task] ?? {}
      const d = {
        taskId: lease.task,
        role: lease.role,
        family: lease.family,
        tier: lease.tier,
        model: lease.model,
        history: isObj(claim.history) ? claim.history : (board.history?.[lease.task] ?? {}),
      }
      const r = pushSelfState(config, { ...lease, state: 'running' })
      if (!r.ok) return noPlan()
      log(`认领被接受，开工 ${d.taskId} → ${d.family}:${d.tier}（${modelText(d.model, 80)}），角色 ${d.role}`)
      running.set(d.taskId, { taskId: d.taskId, family: d.family })
      inflight.add(d.taskId)
      const task = isObj(claim.task) ? claim.task : (board.ready ?? []).find((t) => t.id === d.taskId)
      const started = [
        runAsSessionWorker(d, config, task, board, r.state.lease)
          .catch((e) => log(`派工 ${d.taskId} 出错：${e?.stack ?? e}`))
          .finally(() => {
            running.delete(d.taskId)
            inflight.delete(d.taskId)
            abandoned.delete(d.taskId)
          }),
      ]
      return { plan: { dispatch: [d], skipped: [], wakeAt: null }, started }
    }
    if (step.action === 'clear' && state?.lease?.state === 'claim') {
      const ack = board.acks?.[WORKER] ?? {}
      const why = ack.verdict === 'expired' ? '认领过期，已被总控收回' : `没被接受：${modelText(ack.reason ?? '', 300)}`
      if (!clearedLogged.has(tipSha)) log(`认领 ${step.task} ${why}`)
      clearedLogged.add(tipSha)
    }
    // plan 或 clear：空闲，挑一个任务申请认领（一个工位一次只做一个）
    if (isStopped() || running.size > 0) return noPlan()
    const claimed = new Set(Object.keys(isObj(board.claims) ? board.claims : {}))
    const ready = (board.ready ?? []).filter((t) => !claimed.has(t.id) && !inflight.has(t.id) && !board.history?.[t.id]?.exhausted)
    const plan = planTick({
      ready,
      running: [],
      config: { ...config, maxConcurrent: 1 },
      pools: readJson(POOLS_FILE, { pools: {} }),
      nowMs: Date.now(),
      history: board.history ?? {},
      fanout: board.fanout ?? {},
      hostCaps: hostCaps(config),
      hostFamilies: detectHostFamilies(config),
      stopped: isStopped(),
    })
    const d = plan.dispatch[0]
    if (!d) return { plan, started: [] }
    const r = pushSelfState(config, { task: d.taskId, state: 'claim', role: d.role, family: d.family, tier: d.tier, model: d.model })
    if (r.ok) log(`申请认领 ${d.taskId} → ${d.family}:${d.tier}（${d.model}），角色 ${d.role}，等总控接受`)
    return { plan: { dispatch: [], skipped: plan.skipped, wakeAt: null }, started: [] }
  })
}

async function runAsSessionWorker(d, config, task, board, lease) {
  const ctx = {}
  const finish = (state, extra = {}, workSha = null) =>
    withSelfLock(async () => {
      if (abandoned.has(d.taskId)) return log(`${d.taskId} 已被收回，不交结果`)
      const { state: now } = readSelf(config)
      if (now?.lease?.task !== d.taskId || now?.lease?.state !== 'running') return log(`${d.taskId} 已不是自己分支上在做的任务，不交结果`)
      const r = pushSelfState(config, { ...lease, state, ...extra }, workSha)
      if (!r.ok) log(`交回 ${d.taskId} 的结果失败：推不上自己的工位分支`)
    })
  try {
    const w = await workOnTask(d, config, task, board, ctx, () => {})
    if (w.exec.outcome === 'quota') return finish('quota', { result: { ...w.result, outcome: 'quota' } })
    if (w.exec.outcome !== 'done') return finish('failed', { result: { ...w.result, outcome: w.exec.outcome, code: w.exec.run.code } })
    if (w.leaks) return finish('failed', { result: { ...w.result, outcome: 'error', summary: `工位改动里有疑似密钥，没有推送：${modelText(w.leaks, 300)}` } })
    return finish('done', { result: { ...w.result, outcome: 'done' }, headSha: w.headSha }, w.headSha)
  } catch (e) {
    log(`派工 ${d.taskId} 出错：${e instanceof StepError ? e.message : (e?.stack ?? e)}`)
    return finish('failed', { result: { outcome: 'error', summary: modelText(`工位异常：${e?.message ?? String(e)}`, 500) } })
  } finally {
    if (ctx.wt) removeWorktree({ root: ROOT, path: ctx.wt.path })
  }
}

// ---------------------------------------------------------------- 总控一侧
// 做主时的协调字段（integrator、epoch、claims、acks、workers）；看板的其余部分每次提交时重算
let sessionBoard = null
let sessionRole = null
// 工位分支 → 最近一次看到的提交、解析出的状态、第一次看到它的时间（按总控自己的时钟，Q7）
const sessionSeen = new Map()
// 认领中的任务 → 最近一次看到它的状态提交与时间：过期按观察计时
const sessionWatch = new Map()
let remoteTargetSeen = { sha: null, at: Date.now() }
const loggedOnce = new Set()
const logOnce = (key, msg) => {
  if (loggedOnce.has(key)) return
  loggedOnce.add(key)
  log(msg)
}

const coordination = (b) => ({
  epoch: Number.isInteger(b?.epoch) ? b.epoch : 0,
  integrator: isObj(b?.integrator) ? b.integrator : null,
  claims: isObj(b?.claims) ? { ...b.claims } : {},
  acks: isObj(b?.acks) ? { ...b.acks } : {},
  workers: isObj(b?.workers) ? { ...b.workers } : {},
})

/** 看板全文：就绪任务每次重算，协调字段取 sessionBoard */
function buildSessionBoard(config, inflight) {
  const target = config.integration?.target ?? 'main'
  const hist = loadHistory()
  const claims = sessionBoard.claims
  const ready = readyTasks(config).filter((t) => !hist[t.id]?.exhausted && !claims[t.id] && !inflight.has(t.id))
  // 交叉评审默认不上看板（N2、N12）
  const trustReviews = config.integration?.trustRemoteReviews === true
  const onBoard = isStopped() ? [] : ready.filter((t) => trustReviews || classifyTask(t, config) !== 'review')
  const now = Date.now()
  for (const t of onBoard) boarded.set(t.id, now)
  for (const [id, at] of boarded) if (at < now - 24 * 3600_000) boarded.delete(id)
  const base = boardPayload({
    ready: onBoard,
    history: Object.fromEntries(onBoard.map((t) => [t.id, boardHistory(hist, t.id)])),
    fanout: computeFanout(),
    target,
    targetSha: null,
    nowMs: now,
  })
  return { ...base, version: 2, ...sessionBoard }
}
const boardHistory = (hist, id) => ({ ...historyFor(hist, id), lastSummary: modelText(hist[id]?.lastSummary) })
const taskSnapshot = (t) => (t ? { id: t.id, title: t.title, kind: t.kind, priority: t.priority, accept: t.accept, status: t.status } : null)

/** 看板变了才提交（只含 .eng/board.json）并推目标分支；在合并锁里调用 */
function commitBoard(config, inflight, msg) {
  if (!sessionBoard) return false
  const next = buildSessionBoard(config, inflight)
  if (!boardChanged(boardAt('HEAD'), next)) return true
  assertTargetUnmoved(config)
  writeJson(path.join(ROOT, BOARD_FILE), next)
  // 工程状态与看板一起提交：认领、放回这些状态变化总伴随看板变化，接手的总控快进后就能看到（单写入方）
  const paths = [BOARD_FILE, ...BOARD_STATE_FILES.filter((f) => fs.existsSync(path.join(ROOT, f)))]
  const add = git(ROOT, ['add', '--', ...paths], { allowFail: true })
  const c = add.ok ? gitWith(ROOT, ['commit', '--quiet', '--no-verify', '-m', msg, '--', ...paths], CONDUCTOR_IDENT) : add
  if (!c.ok) {
    log(`提交看板失败：${c.err.slice(-300)}`)
    git(ROOT, ['checkout', '--quiet', 'HEAD', '--', BOARD_FILE], { allowFail: true })
    return false
  }
  noteTarget(config)
  pushTarget(config)
  return true
}

/** 扫各工位分支：提交变了才取回、解析 */
function scanSessions(config) {
  const remote = config.leases?.remote ?? 'origin'
  const target = config.integration?.target ?? 'main'
  const r = git(ROOT, ['ls-remote', '--heads', remote], { allowFail: true })
  if (!r.ok) {
    log(`列不出远端分支：${r.err.slice(-200)}`)
    return []
  }
  const now = Date.now()
  const present = new Set()
  const out = []
  for (const { branch, sha } of sessionBranches(r.out, { prefixes: sessionPrefixes(config), target, max: config.leases?.maxSessions ?? 50 })) {
    present.add(branch)
    let seen = sessionSeen.get(branch)
    if (!seen || seen.sha !== sha) {
      const local = `refs/conductor/sessions/${branch}`
      if (!git(ROOT, ['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${branch}:${local}`], { allowFail: true }).ok) continue
      if (gitOut(ROOT, ['rev-parse', local]) !== sha) continue // 取的时候又变了：下一轮再看
      seen = { sha, state: parseSessionState(git(ROOT, ['log', '-1', '--format=%B', sha], { allowFail: true }).out), firstSeenAt: now }
      sessionSeen.set(branch, seen)
    }
    if (seen.state) out.push({ branch, ...seen })
  }
  for (const b of sessionSeen.keys()) if (!present.has(b)) sessionSeen.delete(b)
  return out
}

const sessionProblems = (s, board, config) =>
  sessionStateProblems(s.state, {
    branch: s.branch,
    target: config.integration?.target ?? 'main',
    prefixes: sessionPrefixes(config),
    bindings: isObj(board?.workers) ? board.workers : {},
    allow: isObj(config.integration?.sessionWorkers) ? config.integration.sessionWorkers : null,
  })

/** 等结论等得最久的时长，与远端目标分支上次变化到现在取较小值（第 16.5 节） */
function unackedFor(sessions, board, config, now) {
  let oldest = null
  for (const s of sessions) {
    if (sessionProblems(s, board, config).length) continue
    const a = sessionAction({ board, worker: s.state.worker, tipSha: s.sha, state: s.state })
    if (a.action === 'skip' || a.action === 'idle' || (a.action === 'track' && s.state.lease?.state === 'running')) continue
    const waited = now - s.firstSeenAt
    if (oldest === null || waited > oldest) oldest = waited
  }
  return oldest === null ? null : Math.min(oldest, now - remoteTargetSeen.at)
}

/** 放回一个会话认领（任务回到 to），删掉认领 */
function releaseSessionClaim(task, to, reason) {
  const c = sessionBoard.claims[task]
  if (c) {
    const agentId = `${c.worker}.${c.family}`
    const t = taskStatus(task)
    if (t?.claimed_by === agentId && ['in_progress', 'testing', 'under_review'].includes(t.status))
      engTry(['task', 'release', task, '--agent', agentId, '--to', to, '--reason', modelText(reason, 300)], 'conductor', '放回任务')
    delete sessionBoard.claims[task]
  }
  sessionWatch.delete(task)
}

/** 第 16.4 节：接手做总控。本地目标分支必须等于远端或是它的祖先 */
function takeOver(config, board) {
  const target = config.integration?.target ?? 'main'
  const remoteSha = git(ROOT, ['rev-parse', '--verify', '--quiet', 'refs/conductor/remote-target'], { allowFail: true }).out || null
  const localSha = targetSha(config)
  if (remoteSha && localSha !== remoteSha) {
    if (!isAncestor(ROOT, localSha, remoteSha)) {
      logOnce(`takeover-diverged-${localSha}`, `不接手：本地 ${target} 有没推上去的提交（${String(localSha).slice(0, 10)}），需人工处理`)
      engTry(
        ['blocker', 'add', '--title', `调度器总控 ${WORKER} 不能接手：本地 ${target} 与远端分叉`, '--detail', `本地 ${localSha}，远端 ${remoteSha}`],
        'conductor',
        '登记阻塞',
      )
      return false
    }
    assertRootReady(config)
    // 上一任留下、没随看板提交的工程状态（只有认领续期这类）属于旧任期：丢掉，以远端为准
    const stale = [...BOARD_STATE_FILES, ...GENERATED_VIEWS].filter((f) => git(ROOT, ['diff', '--quiet', 'HEAD', '--', f], { allowFail: true }).ok === false)
    if (stale.length) {
      log(`接手前丢掉本地上一任期没提交的状态文件改动：${stale.join('、')}`)
      git(ROOT, ['checkout', '--quiet', 'HEAD', '--', ...stale])
    }
    git(ROOT, ['merge', '--ff-only', '--quiet', 'refs/conductor/remote-target'])
    noteTarget(config)
  }
  const prev = coordination(boardAt('HEAD') ?? board)
  const epoch = prev.epoch + 1
  sessionBoard = { ...prev, epoch, integrator: { id: WORKER, host: HOST, epoch, since: Date.now() } }
  if (!commitBoard(config, new Set(), `调度器：${WORKER} 接手做总控（第 ${epoch} 任）`)) {
    sessionBoard = null
    return false
  }
  // 推不上去（别人同时接手）：下一轮按远端看板待命
  log(`接手做总控（第 ${epoch} 任，主机 ${HOST}）`)
  return true
}

async function sessionIntegratorTick(config, { running, inflight }) {
  const remote = config.integration?.remote ?? 'origin'
  const target = config.integration?.target ?? 'main'
  const now = Date.now()
  let remoteBoard = null
  if (git(ROOT, ['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${target}:refs/conductor/remote-target`], { allowFail: true }).ok) {
    const sha = gitOut(ROOT, ['rev-parse', 'refs/conductor/remote-target'])
    if (sha !== remoteTargetSeen.sha) remoteTargetSeen = { sha, at: now }
    remoteBoard = boardAt('refs/conductor/remote-target')
  }
  const roleBoard = remoteBoard ?? boardAt('HEAD')
  const sessions = isTripped() ? [] : scanSessions(config)
  const role = integratorRole({
    board: roleBoard,
    me: WORKER,
    unackedForMs: unackedFor(sessions, roleBoard, config, now),
    takeoverAfterMs: config.integration?.takeoverAfterMs ?? 1_800_000,
  })
  if (role !== 'active') {
    if (sessionRole === 'active') {
      log(`远端看板的总控是 ${modelText(roleBoard?.integrator?.id ?? '无', 80)}：本总控转为待命`)
      const localSha = targetSha(config)
      if (remoteTargetSeen.sha && !isAncestor(ROOT, localSha, remoteTargetSeen.sha))
        engTry(
          [
            'blocker',
            'add',
            '--title',
            `调度器总控 ${WORKER} 让位时本地 ${target} 有没推上去的提交`,
            '--detail',
            `本地 ${localSha}，远端 ${remoteTargetSeen.sha}`,
          ],
          'conductor',
          '登记阻塞',
        )
      sessionBoard = null
    }
    sessionRole = role === 'takeover' ? 'standby' : role
    if (role === 'takeover' && !isStopped() && !isTripped() && inflight.size === 0 && running.size === 0) {
      if (await withMergeLock(async () => takeOver(config, roleBoard))) sessionRole = 'active'
    } else
      logOnce(
        `standby-${roleBoard?.integrator?.id}-${roleBoard?.integrator?.epoch}`,
        `待命：现在做主的总控是 ${modelText(roleBoard?.integrator?.id ?? '无', 80)}`,
      )
    return noPlan()
  }
  if (sessionRole !== 'active' || !sessionBoard) {
    sessionBoard = coordination(boardAt('HEAD') ?? roleBoard)
    if (sessionBoard.integrator?.id !== WORKER) {
      // 远端说是我、本地看板不是：本地落后于远端，不自动跟进（N11）
      logOnce(`behind-${remoteTargetSeen.sha}`, `远端看板写的总控是本机，但本地 ${target} 的看板不是：本地落后，需人工处理`)
      sessionBoard = null
      return noPlan()
    }
    sessionRole = 'active'
  }
  if (inflight.size === 0) {
    await withMergeLock(async () => syncTarget(config))
    if (running.size === 0 && !isStopped()) reconcileReviews(config)
  }
  const hist = loadHistory()
  const readyNow = readyTasks(config)
  const tasksById = new Map(readyNow.map((t) => [t.id, t]))
  const boardable = new Set(readyNow.filter((t) => !hist[t.id]?.exhausted).map((t) => t.id))
  for (const s of sessions) processSession(s, config, inflight, tasksById, boardable)
  sweepSessionClaims(sessions, config, inflight)
  await withMergeLock(async () => commitBoard(config, inflight, `调度器：看板（${Object.keys(sessionBoard?.claims ?? {}).length} 项在做）`))
  return soloTick(config, { running, inflight: new Set([...inflight, ...Object.keys(sessionBoard?.claims ?? {})]) })
}

/** 认领过期：工位分支的提交 ttl 内没变（按总控自己的时钟观察，Q7），收回任务、写 expired 结论 */
function sweepSessionClaims(sessions, config, inflight) {
  if (!sessionBoard) return
  const ttl = config.leases?.ttlMs ?? 900_000
  const now = Date.now()
  for (const [task, c] of Object.entries(sessionBoard.claims)) {
    if (inflight.has(task)) continue
    const s = sessions.find((x) => x.branch === c?.branch)
    const tip = s?.sha ?? null
    const w = sessionWatch.get(task)
    if (!w || w.sha !== tip) {
      sessionWatch.set(task, { sha: tip, at: now })
      continue
    }
    if (now - w.at <= ttl) continue
    log(`收回 ${task}：工位 ${c.worker} ${Math.round((now - w.at) / 60_000)} 分钟没有新的状态提交`)
    releaseSessionClaim(task, 'interrupted', `工位 ${c.worker} 的认领过期`)
    if (tip && s.state?.worker === c.worker) sessionBoard.acks[c.worker] = { sha: tip, task, verdict: 'expired' }
  }
}

/** 第 16.3 节：总控处理一个工位分支的当前提交（改 sessionBoard，由调用方提交） */
function processSession(s, config, inflight, tasksById, boardable) {
  const { branch, sha, state } = s
  if (!sessionBoard) return
  const problems = sessionProblems(s, sessionBoard, config)
  if (problems.length) {
    logOnce(`bad-${branch}-${sha}`, `忽略工位分支 ${branch}：${problems.map((p) => modelText(p, 200)).join('；')}`)
    return
  }
  const worker = state.worker
  if (!isObj(config.integration?.sessionWorkers) && !sessionBoard.workers[worker]) {
    sessionBoard.workers[worker] = branch
    log(`绑定工位 ${worker} ↔ 分支 ${branch}`)
  }
  const lease = state.lease ?? null
  const ack = (verdict, task, reason) => {
    sessionBoard.acks[worker] = { sha, task, verdict, ...(reason ? { reason: modelText(reason, 300) } : {}) }
  }
  for (let round = 0; round < 3; round++) {
    const a = sessionAction({ board: sessionBoard, worker, tipSha: sha, state })
    if (a.task && inflight.has(a.task)) return // 结果还在落账：等它完
    const compat = lease
      ? { task: lease.task, holder: worker, family: lease.family, tier: lease.tier, role: lease.role, model: lease.model, state: 'running' }
      : null
    switch (a.action) {
      case 'skip':
      case 'idle':
        return
      case 'drop-claim':
        log(`放回 ${a.task}：${modelText(a.reason, 200)}`)
        releaseSessionClaim(a.task, 'interrupted', a.reason)
        continue
      case 'reject':
        ack('rejected', a.task, a.reason)
        log(`拒绝工位 ${worker} 的 ${a.task}：${modelText(a.reason, 200)}`)
        return
      case 'claim': {
        const p = vetRemoteLease(compat, lease.task, config, boardable)
        if (p.length) {
          ack('rejected', a.task, p.join('；'))
          log(`拒绝工位 ${worker} 认领 ${a.task}：${p.map((x) => modelText(x, 200)).join('；')}`)
          return
        }
        if (!trackRemote(compat, config)) {
          ack('rejected', a.task, '任务当前状态不能认领')
          return
        }
        sessionBoard.claims[a.task] = {
          worker,
          branch,
          role: lease.role,
          family: lease.family,
          tier: lease.tier,
          at: Date.now(),
          task: taskSnapshot(tasksById.get(a.task) ?? taskStatus(a.task)),
          history: boardHistory(loadHistory(), a.task),
        }
        sessionWatch.set(a.task, { sha, at: Date.now() })
        ack('accepted', a.task)
        log(`接受工位 ${worker} 认领 ${a.task}（${lease.family}:${lease.tier}，${lease.role}）`)
        return
      }
      case 'track':
        // 过期由 sweepSessionClaims 按观察计时统一处理（认领被接受后工位没开工也算）
        if (lease.state === 'claim') ack('accepted', a.task)
        else trackRemote(compat, config)
        return
      case 'settle': {
        const p = vetRemoteLease(compat, lease.task, config, boardable)
        if (p.length) {
          log(`拒绝工位 ${worker} 交回的 ${a.task}：${p.map((x) => modelText(x, 200)).join('；')}`)
          releaseSessionClaim(a.task, 'ready', '交回的结果没通过总控核对')
          ack('rejected', a.task, p.join('；'))
          return
        }
        inflight.add(a.task)
        integrateSession({ worker, branch, sha, lease, config, tasksById })
          .catch((e) => log(`处理工位 ${worker} 的 ${a.task} 出错：${e?.stack ?? e}`))
          .then(async (outcome) => {
            if (outcome === 'hold' || !sessionBoard) return // 绊线：原样留着等人工
            delete sessionBoard.claims[a.task]
            sessionWatch.delete(a.task)
            sessionBoard.acks[worker] = { sha, task: a.task, verdict: outcome === 'error' || outcome === undefined ? 'rejected' : 'settled' }
            inflight.delete(a.task)
            await withMergeLock(async () => commitBoard(config, inflight, `调度器：落账 ${a.task}（工位 ${worker}）`))
          })
          .catch((e) => log(`落账后提交看板失败：${e?.message ?? e}`))
          .finally(() => {
            inflight.delete(a.task)
            engTry(['render'], 'conductor', '渲染状态视图')
          })
        return
      }
      default:
        return
    }
  }
}

/** 取回结果、核对、走第 14、15 节的合并；返回 settle 的结果（'hold' 表示绊线） */
async function integrateSession({ worker, branch, sha, lease, config, tasksById }) {
  const agentId = `${worker}.${lease.family}`
  const localBranch = `agent/${worker}/${lease.task}`
  const task = tasksById.get(lease.task) ?? taskStatus(lease.task)
  const d = {
    taskId: lease.task,
    role: lease.role,
    family: lease.family,
    tier: lease.tier,
    model: modelText(lease.model, 80),
    history: historyFor(loadHistory(), lease.task),
    implementer: lease.role === 'review' ? implementerOfReview(task) : null,
  }
  const failedAs = ['timeout', 'stalled', 'error'].includes(lease.result?.outcome) ? lease.result.outcome : 'error'
  const exec = {
    outcome: lease.state === 'done' ? 'done' : lease.state === 'quota' ? 'quota' : failedAs,
    result: cleanResult({ ...(isObj(lease.result) ? lease.result : {}), status: 'done' }),
  }
  let wt = { path: null, branch: localBranch, sessionBranch: branch }
  try {
    if (exec.outcome === 'done') {
      // 结果提交必须在工位分支上（是状态提交的祖先），核对完才动本地分支（N10）
      const head = lease.headSha
      if (!git(ROOT, ['cat-file', '-e', `${head}^{commit}`], { allowFail: true }).ok)
        throw new StepError(`工位分支 ${branch} 里没有报的结果提交 ${head.slice(0, 10)}`)
      if (!isAncestor(ROOT, head, sha)) throw new StepError(`结果提交 ${head.slice(0, 10)} 不在工位分支 ${branch} 上`)
      git(ROOT, ['branch', '-f', localBranch, head])
      const dir = path.join(wtBase(config), '_incoming', worker)
      const wtPath = path.join(dir, lease.task)
      if (fs.existsSync(wtPath)) removeWorktree({ root: ROOT, path: wtPath })
      wt = { ...ensureWorktree({ root: ROOT, task: lease.task, actor: worker, base: head, dir }), sessionBranch: branch }
      if (wt.branch !== localBranch) throw new StepError(`工位分支名不合约定：${localBranch}`)
    }
    log(`收到工位 ${worker} 的结果 ${lease.task}（${lease.family}:${lease.tier}，${lease.role}）：${exec.outcome}`)
    // settle 成功时没有返回值：这里统一成 settled，异常与核对失败是 error，绊线是 hold
    return (await settle({ d, task, wt, config, agentId, exec })) === 'hold' ? 'hold' : 'settled'
  } catch (e) {
    log(`处理工位 ${worker} 的结果 ${lease.task} 出错：${e instanceof StepError ? e.message : (e?.stack ?? e)}`)
    if (isTripped()) return 'hold'
    settleFailure({ d, agentId, kind: 'reject', outcome: 'error', reason: e?.message ?? String(e), result: exec.result, config, branch: localBranch })
    return 'error'
  } finally {
    if (wt?.path && fs.existsSync(wt.path)) removeWorktree({ root: ROOT, path: wt.path })
  }
}

/** 第 16.4 节：做主的总控让位（先 halt 等调度器退出再用） */
async function yieldIntegrator() {
  const config = getConfig()
  if (!isBranchMode(config)) throw new StepError('只有各自分支模式（leases.mode = branch）才有让位')
  const pid = readJson(RUN_PID_FILE, null)?.pid
  if (pid && pid !== process.pid) {
    try {
      process.kill(pid, 0)
      throw new StepError(`调度器还在运行（进程 ${pid}）：先 halt，等它退出再让位`)
    } catch (e) {
      if (e instanceof StepError) throw e
    }
  }
  assertRootReady(config)
  noteTarget(config)
  return withMergeLock(async () => {
    const b = boardAt('HEAD')
    if (b?.integrator?.id !== WORKER) return `本总控（${WORKER}）没在做主，不用让位`
    sessionBoard = { ...coordination(b), integrator: null }
    if (!commitBoard(config, new Set(), `调度器：${WORKER} 让出总控`)) throw new StepError('提交看板失败')
    return '已让出总控：下一个以 integrator 模式运行的总控（待命的或新启动的）会在它的下一轮接手'
  })
}

// ---------------------------------------------------------------- 一轮
async function soloTick(config, { running, inflight, dryRun = false, max } = {}) {
  if (Number.isInteger(max)) config.maxConcurrent = max
  const { plan, ready } = computePlan(config, { running: [...running.values()], exclude: inflight })
  if (dryRun) return { plan, started: [] }
  const byId = new Map(ready.map((t) => [t.id, t]))
  const started = []
  for (const d of plan.dispatch) {
    d.history = historyFor(loadHistory(), d.taskId)
    running.set(d.taskId, { taskId: d.taskId, family: d.family })
    inflight.add(d.taskId)
    started.push(
      runLocal(d, config, byId.get(d.taskId))
        .catch((e) => log(`派工 ${d.taskId} 出错：${e?.stack ?? e}`))
        .finally(() => {
          running.delete(d.taskId)
          inflight.delete(d.taskId)
          engTry(['render'], 'conductor', '渲染状态视图')
        }),
    )
  }
  return { plan, started }
}

/** 看板：远端工位只从这里拿任务。已有租约、正在落账的任务不上板；STOP 时发空板 */
function publishBoard(config, inflight) {
  const remote = config.leases?.remote ?? 'origin'
  const target = config.integration?.target ?? 'main'
  const hist = loadHistory()
  const leased = new Set(listLeases({ repoDir: ROOT, remote }).map((l) => l.task))
  const ready = readyTasks(config).filter((t) => !hist[t.id]?.exhausted && !leased.has(t.id) && !inflight.has(t.id))
  // 交叉评审不上看板：远端工位的家族核实不了（N2、N12），由本机或人工做
  const trustReviews = config.integration?.trustRemoteReviews === true
  const onBoard = isStopped() ? [] : ready.filter((t) => trustReviews || classifyTask(t, config) !== 'review')
  const now = Date.now()
  for (const t of onBoard) boarded.set(t.id, now)
  for (const [id, at] of boarded) if (at < now - 24 * 3600_000) boarded.delete(id)
  const board = boardPayload({
    ready: onBoard,
    history: Object.fromEntries(onBoard.map((t) => [t.id, { ...historyFor(hist, t.id), lastSummary: modelText(hist[t.id]?.lastSummary) }])),
    fanout: computeFanout(),
    target,
    targetSha: gitOut(ROOT, ['rev-parse', target]),
    nowMs: Date.now(),
  })
  if (!publishJsonRef({ repoDir: ROOT, remote, ref: BOARD_REF, payload: board }).ok) log('看板推不上去：检查机器人令牌与网络放行')
  return leased
}

let lastRemoteAhead = null
/** 远端目标分支有没经过本总控的提交时：默认只记日志；syncFromRemote 打开时才快进 */
function syncTarget(config) {
  const target = config.integration?.target ?? 'main'
  const remote = config.integration?.remote ?? 'origin'
  if (!git(ROOT, ['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${target}:refs/conductor/remote-target`], { allowFail: true }).ok) {
    // 远端还没有这个目标分支（例如第一次用 auto/integration）：允许推送时先推上去，工位才有基线可取
    if (config.integration?.push) pushTarget(config)
    return
  }
  const ahead = git(ROOT, ['rev-list', '--count', `${target}..refs/conductor/remote-target`], { allowFail: true }).out
  if (!ahead || ahead === '0') return
  // 远端多出来的提交没经过门禁：默认不跟（N11），由人工合；所有者明确打开 syncFromRemote 才自动快进
  if (config.integration?.syncFromRemote !== true) {
    const sha = gitOut(ROOT, ['rev-parse', 'refs/conductor/remote-target'])
    if (sha !== lastRemoteAhead) log(`远端 ${target} 比本地多 ${ahead} 个提交（${sha.slice(0, 10)}），没经过门禁，不自动跟进；需人工处理`)
    lastRemoteAhead = sha
    return
  }
  const ff = git(ROOT, ['merge', '--ff-only', '--quiet', 'refs/conductor/remote-target'], { allowFail: true })
  if (ff.ok) {
    noteTarget(config)
    log(`跟上远端 ${target}：快进 ${ahead} 个提交`)
  } else log(`跟不上远端 ${target}（远端多 ${ahead} 个提交）：${ff.err.slice(-200)}。总控运行期间别人不要直接往 ${target} 写 .eng；需人工处理`)
}

async function integratorTick(config, { running, inflight }) {
  const remote = config.leases?.remote ?? 'origin'
  if (inflight.size === 0) await withMergeLock(async () => syncTarget(config))
  const hist = loadHistory()
  const readyNow = readyTasks(config)
  const tasksById = new Map(readyNow.map((t) => [t.id, t]))
  const boardable = new Set(readyNow.filter((t) => !hist[t.id]?.exhausted).map((t) => t.id))
  // 1. 远端租约：先核对（N2），再收结果、收回过期的、登记在做的。绊线触发后一个都不动，等人工
  const now = Date.now()
  const present = new Set()
  for (const { lease, refTask } of isTripped() ? [] : remoteLeases(config)) {
    present.add(refTask)
    if (inflight.has(refTask)) continue
    if (lease.holder === WORKER) {
      // 总控自己名下、本进程没在跑的租约是上次崩溃留下的（或别人冒名写的）：收回（P1）
      if (!running.has(refTask)) {
        const t = taskStatus(refTask)
        if (t?.claimed_by?.startsWith(`${WORKER}.`) && ['in_progress', 'testing', 'under_review'].includes(t.status))
          engTry(
            ['task', 'release', refTask, '--agent', t.claimed_by, '--to', 'interrupted', '--reason', '总控上次退出时留下的认领'],
            'conductor',
            '收回残留认领',
          )
        dropLease({ repoDir: ROOT, remote, task: refTask, expectSha: lease.sha })
        log(`收回残留租约 ${refTask}（总控自己名下，本进程没在跑）`)
      }
      continue
    }
    const prev = leaseSeen.get(refTask)
    if (!prev || prev.sha !== lease.sha) leaseSeen.set(refTask, { sha: lease.sha, at: now })
    const problems = vetRemoteLease(lease, refTask, config, boardable)
    if (problems.length) {
      dropBadLease(lease, refTask, problems, config)
      continue
    }
    const state = lease.state ?? 'running'
    if (state === 'running') {
      // 过期按总控看到它最后一次变化的时间算（Q7）
      if (now - leaseSeen.get(refTask).at <= (config.leases?.ttlMs ?? 900_000)) {
        trackRemote(lease, config)
        continue
      }
      const t = taskStatus(refTask)
      const agentId = remoteAgentId(lease)
      if (t?.claimed_by === agentId)
        engTry(
          ['task', 'release', refTask, '--agent', agentId, '--to', 'interrupted', '--reason', `工位 ${lease.holder} 的租约过期`],
          lease.family,
          '收回过期任务',
        )
      dropLease({ repoDir: ROOT, remote, task: refTask, expectSha: lease.sha })
      leaseSeen.delete(refTask)
      log(`收回 ${refTask}：工位 ${lease.holder} 的租约 ${Math.round((now - (prev?.at ?? now)) / 60_000)} 分钟没续`)
      continue
    }
    inflight.add(refTask)
    integrateRemote(lease, config, tasksById)
      .catch((e) => log(`处理远端结果 ${refTask} 出错：${e?.stack ?? e}`))
      .finally(() => {
        inflight.delete(refTask)
        engTry(['render'], 'conductor', '渲染状态视图')
        // 落完账马上换板，工位不用多等一轮
        try {
          publishBoard(config, inflight)
        } catch (e) {
          log(`换板失败：${e.message}`)
        }
      })
  }
  for (const k of leaseSeen.keys()) if (!present.has(k)) leaseSeen.delete(k)
  // 2. 看板
  const leased = publishBoard(config, inflight)
  // 3. 总控自己带的家族（同样经租约，避免与远端工位撞车）
  return soloTick(config, { running, inflight: new Set([...inflight, ...leased]) })
}

async function workerTick(config, { running, inflight }) {
  const remote = config.leases?.remote ?? 'origin'
  publishHeartbeat(config, running)
  const board = readJsonRef({ repoDir: ROOT, remote, ref: BOARD_REF })
  if (!board) {
    log('还没有看板（总控没在跑，或令牌读不到 refs/eng/board）')
    return { plan: { dispatch: [], skipped: [], wakeAt: null }, started: [] }
  }
  const leases = listLeases({ repoDir: ROOT, remote })
  const ready = excludeLeased(board.ready ?? [], leases).filter((t) => !inflight.has(t.id) && !board.history?.[t.id]?.exhausted)
  const pools = readJson(POOLS_FILE, { pools: {} })
  const plan = planTick({
    ready,
    running: [...running.values()],
    config,
    pools,
    nowMs: Date.now(),
    history: board.history ?? {},
    fanout: board.fanout ?? {},
    hostCaps: hostCaps(config),
    hostFamilies: detectHostFamilies(config),
    stopped: isStopped(),
  })
  const byId = new Map(ready.map((t) => [t.id, t]))
  const started = []
  for (const d of plan.dispatch) {
    d.history = board.history?.[d.taskId] ?? {}
    running.set(d.taskId, { taskId: d.taskId, family: d.family })
    inflight.add(d.taskId)
    started.push(
      runAsWorker(d, config, byId.get(d.taskId), board)
        .catch((e) => log(`派工 ${d.taskId} 出错：${e?.stack ?? e}`))
        .finally(() => {
          running.delete(d.taskId)
          inflight.delete(d.taskId)
        }),
    )
  }
  return { plan, started }
}

function tickFor(mode) {
  if (mode === 'worker') return (cfg, st) => (isBranchMode(cfg) ? sessionWorkerTick(cfg, st) : workerTick(cfg, st))
  if (mode === 'integrator') return (cfg, st) => (isBranchMode(cfg) ? sessionIntegratorTick(cfg, st) : integratorTick(cfg, st))
  return soloTick
}

function preflight(config) {
  if (MODE === 'worker') {
    if (!process.env.CONDUCTOR_WORKER) throw new StepError('工位模式必须设 CONDUCTOR_WORKER（例如 shaoyi-cloud-claude1）')
    if (isBranchMode(config)) {
      const target = config.integration?.target ?? 'main'
      if (sessionBranches(`${'0'.repeat(40)}\trefs/heads/${SELF_BRANCH}`, { prefixes: sessionPrefixes(config), target }).length !== 1)
        throw new StepError(
          `各自分支模式的工位分支 ${JSON.stringify(SELF_BRANCH)} 不合规：云端会话设 CONDUCTOR_SESSION_BRANCH 为本会话分配的分支，本地机器缺省用 worker/<工位名>；前缀要在 ${sessionPrefixes(config).join('、')} 里，且不能是目标分支 ${target}`,
        )
    }
  } else assertRootReady(config)
}

async function runLoop(intervalSec, forMinutes) {
  const running = new Map()
  const inflight = new Set()
  const config0 = getConfig()
  preflight(config0)
  if (MODE !== 'worker') noteTarget(config0)
  const deadline = Number.isFinite(forMinutes) && forMinutes > 0 ? Date.now() + forMinutes * 60_000 : null
  log(
    `调度器启动（主机 ${HOST}，能力 ${hostCaps(config0).join(',')}，家族 ${detectHostFamilies(config0).join(',') || '无'}，档位 ${process.env.CONDUCTOR_PLAN || config0.host?.plan || '未声明'}）`,
  )
  const tickFn = tickFor(MODE)
  writeJson(RUN_PID_FILE, { pid: process.pid, at: Date.now(), mode: MODE })
  process.on('exit', () => {
    if (readJson(RUN_PID_FILE, null)?.pid === process.pid) fs.rmSync(RUN_PID_FILE, { force: true })
  })
  for (;;) {
    let sleepMs = intervalSec * 1000
    try {
      // 剩下的时间不够跑完一个任务（墙钟上限 + 10 分钟合并余量）就不再派新的
      if (deadline && !draining && Date.now() + (getConfig().wallMs ?? 0) + 10 * 60_000 > deadline) {
        draining = true
        log(`--for ${forMinutes} 分钟快到了：不再派新任务，等在跑的结束后退出`)
      }
      if (isStopped() && running.size === 0 && inflight.size === 0) {
        log(draining ? '时长到了，已无在跑任务，退出（重新启动即可接着干）' : '看到 STOP，已无在跑任务，退出')
        if (MODE === 'worker' && !isBranchMode(getConfig())) publishHeartbeat(getConfig(), running)
        if (readJson(RUN_PID_FILE, null)?.pid === process.pid) fs.rmSync(RUN_PID_FILE, { force: true })
        return
      }
      const cfg = getConfig()
      // 各自分支模式下只有做主的总控写 .eng（补登评审在它的一轮里做）
      if (MODE !== 'worker' && !isBranchMode(cfg) && running.size === 0 && inflight.size === 0 && !isStopped()) reconcileReviews(cfg)
      const { plan } = await tickFn(cfg, { running, inflight })
      if (plan.dispatch.length === 0 && running.size === 0 && plan.wakeAt) {
        sleepMs = Math.max(sleepMs, Math.min(plan.wakeAt - Date.now(), 30 * 60_000))
        log(`可用工位都在冷却，睡到 ${new Date(Date.now() + sleepMs).toISOString()}`)
      }
    } catch (e) {
      log(`本轮出错（下一轮继续）：${e instanceof StepError ? e.message : (e?.stack ?? e)}`)
    }
    await sleep(sleepMs)
  }
}

// ---------------------------------------------------------------- 命令
function status() {
  const config = getConfig()
  const pools = readJson(POOLS_FILE, { pools: {} })
  const now = Date.now()
  const day = new Date(now).toISOString().slice(0, 10)
  const month = day.slice(0, 7)
  const hostFamilies = detectHostFamilies(config)
  const fam = FAMILIES.map((f) => {
    const p = pools.pools?.[f] ?? {}
    return {
      family: f,
      enabled: config.pools[f]?.enabled !== false,
      onHost: hostFamilies.includes(f),
      tiers: Object.keys(config.pools[f]?.models ?? {}),
      available: isAvailable(pools, f, now, config),
      cooldownUntil: p.cooldownUntil && p.cooldownUntil > now ? new Date(p.cooldownUntil).toISOString() : null,
      spendToday: p.spend?.day?.[day] ?? 0,
      spendMonth: p.spend?.month?.[month] ?? 0,
    }
  })
  const out = {
    mode: MODE,
    worker: WORKER || null,
    host: HOST,
    plan: process.env.CONDUCTOR_PLAN || config.host?.plan || null,
    caps: hostCaps(config),
    stopped: isStopped(),
    families: fam,
    nextWake: earliestWake(pools, FAMILIES, now),
    exhausted: Object.entries(loadHistory())
      .filter(([, h]) => h?.exhausted)
      .map(([id]) => id),
  }
  if (MODE !== 'solo' && isBranchMode(config)) {
    const remote = config.leases?.remote ?? 'origin'
    const target = config.integration?.target ?? 'main'
    git(ROOT, ['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${target}:refs/conductor/target`], { allowFail: true })
    const b = boardAt('refs/conductor/target') ?? boardAt(target)
    out.integrator = b?.integrator ?? null
    out.leases = Object.entries(isObj(b?.claims) ? b.claims : {}).map(([task, c]) => ({
      task,
      holder: c.worker,
      state: 'claimed',
      family: c.family,
      role: c.role,
    }))
    out.workers = Object.entries(isObj(b?.workers) ? b.workers : {}).map(([worker, branch]) => ({
      worker,
      branch,
      plan: null,
      families: [],
      running: Object.keys(b.claims ?? {}).filter((t) => b.claims[t]?.worker === worker),
    }))
    if (MODE === 'worker') out.selfBranch = SELF_BRANCH
  } else if (MODE !== 'solo' || flag('--remote')) {
    const remote = config.leases?.remote ?? 'origin'
    out.leases = listLeases({ repoDir: ROOT, remote }).map((l) => ({
      task: l.task,
      holder: l.holder,
      state: l.state ?? 'running',
      family: l.family,
      role: l.role,
    }))
    out.workers = liveWorkers(listJsonRefs({ repoDir: ROOT, remote, prefix: WORKERS_PREFIX }), now, 3 * (config.leases?.ttlMs ?? 900_000)).map((w) => ({
      worker: w.worker,
      plan: w.plan,
      families: w.families,
      running: w.running,
    }))
  }
  return out
}

function print(obj, human) {
  if (JSON_OUT) console.log(JSON.stringify({ ok: true, data: obj }, null, 2))
  else console.log(human(obj))
}

const humanPlan = (p) =>
  [
    `本轮派出 ${p.dispatch.length} 个：`,
    ...p.dispatch.map((d) => `  ${d.taskId}  ${d.role}  → ${d.family}:${d.tier}（${d.model}）`),
    `跳过 ${p.skipped.length} 个：`,
    ...p.skipped.map((s) => `  ${s.taskId}  ${s.reason}${s.wakeAt ? `（${new Date(s.wakeAt).toISOString()} 后再看）` : ''}`),
  ].join('\n')

const USAGE =
  '用法：node tools/eng/conductor.mjs status | plan | tick [--max N] [--dry-run] | run [--interval 秒] [--for 分钟] | halt | resume | yield | reset <任务>  [--mode solo|integrator|worker] [--json] [--root 目录]'

try {
  switch (cmd) {
    case 'status':
      print(status(), (s) =>
        [
          `${s.mode}${s.worker ? ` ${s.worker}` : ''} · 主机 ${s.host} · 档位 ${s.plan ?? '未声明'} · 能力 ${s.caps.join(',')} · ${s.stopped ? '已 STOP' : '运行中'}`,
          ...s.families.map(
            (f) =>
              `  ${f.family.padEnd(8)} ${f.enabled ? '启用' : '停用'} · ${f.onHost ? '本机可用' : '本机没有'} · 档位 ${f.tiers.join('/') || '无'} · ${f.available ? '有额度' : `冷却到 ${f.cooldownUntil ?? '（超预算）'}`} · 今日 ${f.spendToday.toFixed(2)} 美元 · 本月 ${f.spendMonth.toFixed(2)} 美元`,
          ),
          ...(s.exhausted.length ? [`  失败用尽、等人工 reset：${s.exhausted.join('、')}`] : []),
          ...(s.leases
            ? [`租约 ${s.leases.length} 个：`, ...s.leases.map((l) => `  ${l.task}  ${l.state}  ${l.holder}（${l.family ?? '?'}，${l.role ?? '?'}）`)]
            : []),
          ...(s.workers
            ? [
                `在线工位 ${s.workers.length} 个：`,
                ...s.workers.map((w) => `  ${w.worker}  ${w.plan ?? '?'}  ${(w.families ?? []).join(',')}  在做 ${(w.running ?? []).join('、') || '无'}`),
              ]
            : []),
        ].join('\n'),
      )
      break
    case 'plan': {
      const config = getConfig()
      print(computePlan(config).plan, humanPlan)
      break
    }
    case 'tick': {
      const config = getConfig()
      const dryRun = flag('--dry-run')
      if (!dryRun) preflight(config)
      const max = opt('--max') ? Number(opt('--max')) : undefined
      const running = new Map()
      const inflight = new Set()
      if (Number.isInteger(max)) config.maxConcurrent = max
      if (!dryRun && MODE !== 'worker') {
        noteTarget(config)
        if (!isBranchMode(config)) reconcileReviews(config)
      }
      const fn = dryRun ? soloTick : tickFor(MODE)
      const { plan, started } = await fn(config, { running, inflight, dryRun })
      await Promise.all(started)
      // 总控收的远端结果也等它落完账
      while (inflight.size) await sleep(1000)
      print(plan, humanPlan)
      break
    }
    case 'run':
      await runLoop(Number(opt('--interval', '60')), opt('--for') ? Number(opt('--for')) : undefined)
      break
    case 'halt':
      fs.writeFileSync(STOP_FILE, `${new Date().toISOString()} 一键停\n`)
      console.log('已写 .eng/STOP：调度器不再派新任务，在跑的任务结束后退出')
      break
    case 'yield':
      console.log(await yieldIntegrator())
      break
    case 'resume':
      fs.rmSync(STOP_FILE, { force: true })
      console.log('已删 .eng/STOP')
      break
    case 'reset': {
      const id = argv[1]
      if (!id || id.startsWith('--')) throw new StepError('用法：reset <任务>')
      updateHistory(id, { exhausted: false, failures: 0, quotaStreak: 0, avoidFamilies: [] })
      console.log(`已清掉 ${id} 的失败计数，调度器会重新派它（任务本身的状态不变）`)
      break
    }
    default:
      console.error(USAGE)
      process.exit(2)
  }
} catch (e) {
  if (e instanceof StepError) {
    console.error(scrub(e.message))
    process.exit(1)
  }
  throw e
}
