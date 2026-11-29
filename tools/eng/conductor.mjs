#!/usr/bin/env node
// 多 AI 调度器 CLI（规格 docs/engineering/CONDUCTOR-SPEC.md 第 11、14、15 节）。
// 调度器本身不调用模型做决定：读任务图 → 选工位 → 派活 → 判结果 → 合并或冷却/重试/失败。
//
//   node tools/eng/conductor.mjs status | plan | tick [--max N] [--dry-run] | run [--interval 秒] [--for 分钟] | halt | resume | reset <任务>
//        [--mode solo|integrator|worker] [--json] [--root 目录]
//
// 模式（第 14.1 节）：solo 一台机器包办；integrator 全局一个，发布看板、收结果、合并、写 .eng；
// worker 每人每账号一个，只认领、干活、推自己的分支（agent/<工位>/<任务>），不写 .eng。

import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from './conductor/config.mjs'
import { FAMILIES } from './conductor/defaults.mjs'
import { applyPlanProfile, boardPayload, excludeLeased, leaseActions, liveWorkers } from './conductor/fleet.mjs'
import {
  acquireLease,
  dropLease,
  ensureWorktree,
  listJsonRefs,
  listLeases,
  publishJsonRef,
  readJsonRef,
  releaseLease,
  removeWorktree,
  renewLease,
} from './conductor/git.mjs'
import { classifyExit, decideNext } from './conductor/outcome.mjs'
import { planTick } from './conductor/plan.mjs'
import { coolDown, earliestWake, isAvailable, recordSpend } from './conductor/pools.mjs'
import { buildTaskPrompt } from './conductor/prompt.mjs'
import { implementerOfReview } from './conductor/routing.mjs'
import { buildCommand } from './conductor/runners.mjs'
import {
  changedPathViolations,
  hardenAgentCommand,
  parseVerdict,
  redact,
  reviewedTaskOf,
  reviewTaskId,
  robotGitEnv,
  safeEnv,
  secretValues,
  violationAction,
} from './conductor/safety.mjs'
import { scanDiff } from './conductor/scan.mjs'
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
const ENG_CLI = path.join(ROOT, 'tools', 'eng', 'cli.mjs')
const BOARD_REF = 'refs/eng/board'
const WORKERS_PREFIX = 'refs/eng/workers/'
// eng render 生成的状态视图：主工作区里它们有改动不算“别人在改代码”
const GENERATED_VIEWS = new Set(['TASKS.md', 'PROGRESS.md', 'HANDOVER.md', 'BLOCKERS.md', 'docs/TRACEABILITY.md'])

// ---------------------------------------------------------------- 凭据：机器人令牌只进调度器自己的 git
const ALL_KEYS = new Set(['CONDUCTOR_GITHUB_TOKEN'])
try {
  const c0 = loadConfig(ROOT)
  for (const p of Object.values(c0.pools ?? {})) for (const k of p?.keys ?? []) ALL_KEYS.add(k)
} catch {}
const SECRETS = secretValues(process.env, [...ALL_KEYS])
const ROBOT_TOKEN = process.env.CONDUCTOR_GITHUB_TOKEN
if (ROBOT_TOKEN) {
  Object.assign(process.env, robotGitEnv(ROBOT_TOKEN, process.env))
  delete process.env.CONDUCTOR_GITHUB_TOKEN
}
process.env.GIT_TERMINAL_PROMPT = '0'

// ---------------------------------------------------------------- 小工具
fs.mkdirSync(RUNS_DIR, { recursive: true })
const scrub = (s) => redact(s, SECRETS)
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
const isStopped = () => draining || fs.existsSync(STOP_FILE) || String(process.env.CONDUCTOR_ENABLED ?? '').toLowerCase() === 'false'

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
    if (MODE !== 'solo') c.leases = { ...(c.leases ?? {}), mode: 'git' }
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
  const r = spawnSync(process.execPath, [ENG_CLI, '--root', ROOT, '--actor', actor, ...args, '--json'], {
    encoding: 'utf8',
    env: envFor(lastGoodConfig),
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
      child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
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
    const t = timeoutMs ? setTimeout(() => child.kill('SIGKILL'), timeoutMs) : null
    child.on('error', (e) => {
      err += String(e?.message ?? e)
    })
    child.on('close', (code) => {
      if (t) clearTimeout(t)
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
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: process.env })
  if (r.status !== 0 && !allowFail) throw new StepError(`git ${args[0]} 失败：${scrub((r.stderr || '').trim().slice(-400))}`)
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: scrub((r.stderr ?? '').trim()) }
}
const gitOut = (cwd, args) => git(cwd, args).out
const rootBranch = () => git(ROOT, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true }).out

/** 主工作区里除 .eng 与生成视图以外的未提交改动 */
function rootDirt() {
  // -z：不转义、不去首空格；改名项后面多跟一个原路径
  const r = spawnSync('git', ['status', '--porcelain', '-z', '--untracked-files=all'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const parts = (r.stdout ?? '').split('\0')
  const paths = []
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]
    if (e.length < 4) continue
    paths.push(e.slice(3))
    if (e[0] === 'R' || e[0] === 'C') i++
  }
  return paths.filter((p) => !p.startsWith('.eng/') && !GENERATED_VIEWS.has(p))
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

async function installDeps(wtPath, config) {
  if (config.install === false) return
  const r = await spawnAsync('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], { cwd: wtPath, env: envFor(config), timeoutMs: 30 * 60_000 })
  if (r.code !== 0) log(`工作区装依赖失败（继续，工位可自行处理）：${r.stderr.slice(-300)}`)
}

/** 跑模型：返回 outcome、result（.conductor/result.json）、花费 */
async function executeAgent({ d, task, wt, config, hist, onRenew }) {
  fs.rmSync(path.join(wt.path, '.conductor', 'result.json'), { force: true })
  const lockedTests = d.role === 'implement' ? lockedPathsIn(wt.path, d.taskId) : []
  const implementer = d.role === 'review' ? (implementerOfReview(task) ?? loadHistory()[reviewedTaskOf(d.taskId)]?.implementer ?? null) : null
  const prompt = buildTaskPrompt({ task, role: d.role, worktree: wt.path, lockedTests, handoff: hist.lastSummary, family: d.family, implementer })
  const built = buildCommand({ family: d.family, model: d.model, prompt, baseEnv: process.env, config })
  const { cmd: c, args, env } = hardenAgentCommand({ family: d.family, ...built, config })
  const renew = onRenew ? setInterval(onRenew, Math.max(60_000, config.leases?.renewMs ?? 300_000)) : null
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
  const result = readJson(path.join(wt.path, '.conductor', 'result.json'), null)
  const cost = costFromStdout(run.stdout)
  const outcome = classifyExit({ ...run, result })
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

/**
 * 检查一个工位分支并（除写测试外）快进合并到目标分支。
 * 返回 { ok, kind: 'reject'|'needs_human'|'requeue', reason, evidence, verdict, headSha }
 */
async function integrate({ d, wt, config, actor }) {
  const target = config.integration?.target ?? 'main'
  return withMergeLock(async () => {
    // 0. 只看已提交的内容（C1、P6）：丢掉工位钩子留下的脏文件和未跟踪文件
    git(wt.path, ['reset', '--hard', '--quiet'])
    git(wt.path, ['clean', '-fdxq', '-e', 'node_modules'])
    fs.mkdirSync(path.join(wt.path, '.eng', 'runtime'), { recursive: true })

    const ahead = gitOut(wt.path, ['rev-list', '--count', `${target}..HEAD`])
    if (ahead === '0') return reject('工位分支没有新提交')
    const hist = d.history ?? {}
    const lockedPaths = d.role === 'test' ? [] : lockedPathsIn(wt.path, d.taskId)
    // 1. 实现角色先单独看自己的改动：分支从写测试那次提交长出来时，范围是 testsSha..HEAD，
    //    否则是目标分支到 HEAD。锁定测试与锁定清单在这个范围里不能有任何改动
    if (d.role === 'implement') {
      // 测试提交已经在目标分支里（重做、或测试本来就合在目标上）时，自己的改动就是 target...HEAD
      const isAnc = (a, b) => git(wt.path, ['merge-base', '--is-ancestor', a, b], { allowFail: true }).ok
      const fromTests = hist.testsSha && !isAnc(hist.testsSha, target) && isAnc(hist.testsSha, 'HEAD')
      const range = fromTests ? [hist.testsSha, 'HEAD'] : [`${target}...HEAD`]
      const own = gitOut(wt.path, ['diff', '--name-only', ...range])
        .split('\n')
        .filter(Boolean)
      const touched = own.filter((p) => p.startsWith('.eng/test-locks/') || lockedPaths.includes(p))
      if (touched.length) return reject(`改了锁定测试或锁定清单：${touched.join('、')}`)
      const findings = scanDiff(gitOut(wt.path, ['diff', ...range]), { lockedPaths })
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
    // 3. 路径检查（目标分支到 HEAD 的全部改动）与反偷懒扫描
    const changed = gitOut(wt.path, ['diff', '--name-only', `${target}...HEAD`])
      .split('\n')
      .filter(Boolean)
    const diff = gitOut(wt.path, ['diff', `${target}...HEAD`])
    const violations = changedPathViolations({ role: d.role, changed, diff })
    const act = violationAction(violations)
    const vText = violations.map((v) => `${v.rule} ${v.path}`).join('；')
    if (act === 'needs_human') return { ok: false, kind: 'needs_human', reason: `改了门禁或调度规则：${vText}` }
    if (act === 'reject') return reject(`路径检查：${vText}`)
    if (d.role === 'implement') {
      for (const m of lockManifestsIn(wt.path, d.taskId)) {
        const v = spawnSync(process.execPath, ['tools/eng/collab.mjs', 'verify-tests', m], { cwd: wt.path, encoding: 'utf8', env: envFor(config) })
        if (v.status !== 0) return reject(`测试锁核对失败：${m}`)
      }
    } else {
      const findings = scanDiff(diff, { lockedPaths: [] })
      if (findings.length) return reject(`反偷懒扫描：${findings.map((f) => `${f.rule} ${f.file}`).join('；')}`)
    }
    if (d.role === 'test') {
      const added = changed.filter((p) => p.startsWith('.eng/test-locks/') && p.endsWith('.json'))
      if (added.length === 0) return reject('写测试的工位没有生成测试锁定清单')
      for (const m of added) {
        const v = spawnSync(process.execPath, ['tools/eng/collab.mjs', 'verify-tests', m], { cwd: wt.path, encoding: 'utf8', env: envFor(config) })
        if (v.status !== 0) return reject(`测试锁核对失败：${m}`)
      }
    }

    // 4. 门禁（记录即证据）
    let report = null
    let gateCmds
    if (d.role === 'review') {
      report = `docs/engineering/reviews/${reviewedTaskOf(d.taskId)}-cross-review.md`
      if (!changed.includes(report)) return reject(`评审没有写 ${report}`)
      gateCmds = [`node tools/eng/collab.mjs verify-review ${report}`]
    } else if (d.role === 'test') gateCmds = config.integration?.testGate ?? ['pnpm lint', 'pnpm gate:secrets']
    else gateCmds = config.integration?.gate ?? ['pnpm accept']
    const tr = await engTestRun({
      taskId: d.taskId,
      suite: `conductor-${d.role}-gate`,
      cwd: wt.path,
      command: gateCmds.join(' && '),
      actor,
      config,
    })
    if (!tr.id) return reject(`门禁没能记录：${tr.error ?? '未知原因'}`)
    if (!tr.pass) return reject(`门禁失败：${gateCmds.join(' && ')}（记录 ${tr.id}，日志 .eng/${tr.log}）`)

    let verdict = null
    if (d.role === 'review') {
      const text = fs.readFileSync(path.join(wt.path, report), 'utf8')
      verdict = parseVerdict(text)
      if (!verdict) return reject('评审报告里没有唯一明确的“评审结论：APPROVED 或 CHANGES_REQUESTED”')
      const vr = spawnSync(process.execPath, ['tools/eng/collab.mjs', 'verify-review', report, '--json'], {
        cwd: wt.path,
        encoding: 'utf8',
        env: envFor(config),
      })
      let info = null
      try {
        info = JSON.parse(vr.stdout)
        info = info?.data ?? info
      } catch {}
      if (!info?.reviewer || !String(info.reviewer).toLowerCase().includes(d.family)) {
        return reject(`评审报告的“评审作者”（${info?.reviewer ?? '缺'}）不是派工家族 ${d.family}`)
      }
    }
    const headSha = gitOut(wt.path, ['rev-parse', 'HEAD'])
    if (d.role === 'test') return { ok: true, evidence: tr.id, headSha }

    // 5. 快进合并到目标分支（主工作区就在目标分支上，启动时已核对）
    if (rootBranch() !== target) return { ok: false, kind: 'requeue', reason: `主工作区不在 ${target} 上，暂不合并` }
    const dirt = rootDirt()
    if (dirt.length) return { ok: false, kind: 'requeue', reason: `主工作区有别人的未提交改动（${dirt.slice(0, 3).join('、')}），暂不合并` }
    const ff = git(ROOT, ['merge', '--ff-only', '--quiet', wt.branch], { allowFail: true })
    if (!ff.ok) return { ok: false, kind: 'requeue', reason: `快进合并到 ${target} 失败（目标分支有新提交，下轮重来）` }
    log(`已合并 ${wt.branch} → ${target}（${headSha.slice(0, 10)}）`)
    return { ok: true, evidence: tr.id, verdict, headSha }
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
  const r = engTry(
    ['checkpoint', 'save', '--note', note, ...(taskId ? ['--task', taskId] : []), '--trigger', 'conductor', '--commit'],
    'conductor',
    '保存检查点',
  )
  return r.ok ? r.data : null
}

// ---------------------------------------------------------------- 合并之后的工程记录
function afterTestAccepted({ d, agentId, merged, result, branch }) {
  const summary = result?.summary ?? ''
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

function afterImplementMerged({ d, task, agentId, merged, result, config }) {
  const summary = result?.summary ?? ''
  engMust(['task', 'set', d.taskId, '--status', 'testing'], d.family, '转 testing')
  engMust(['task', 'set', d.taskId, '--status', 'passed', '--evidence', merged.evidence], d.family, '标 passed')
  updateHistory(d.taskId, {
    implementer: d.family,
    implementerTier: d.tier,
    failures: 0,
    quotaStreak: 0,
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
  const ids = (eng(['task', 'list']).data?.tasks ?? []).map((t) => t.id)
  const xr = reviewTaskId(d.taskId, ids)
  const reviewers = ['codex', 'gemini', 'claude'].filter((f) => f !== d.family)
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
      d.taskId,
      '--title',
      `交叉评审 ${d.taskId}（实现 ${d.family} → 评审须为 ${reviewers.join(' 或 ')}）：${String(task?.title ?? '').slice(0, 60)}`,
      '--accept',
      `按 docs/engineering/templates/cross-review.md 写 docs/engineering/reviews/${d.taskId}-cross-review.md，覆盖 J2-04 六维；collab.mjs verify-review 通过；高、中级发现重开 ${d.taskId}`,
    ],
    'conductor',
    `登记 ${xr}`,
  )
  checkpoint(`调度器合并 ${d.taskId}（实现，${d.family}:${d.tier}），登记 ${xr}`, d.taskId)
  pushTarget(config)
}

function afterReviewMerged({ d, agentId, merged, result, config }) {
  const orig = reviewedTaskOf(d.taskId)
  const summary = result?.summary ?? ''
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
    if (quota && streak >= (config.maxQuotaStreak ?? 6)) {
      return settleFailure({ d, agentId, kind: 'reject', outcome: 'error', reason: `连续 ${streak} 次撞额度上限`, result, config, branch })
    }
    updateHistory(d.taskId, { quotaStreak: streak, lastSummary: result?.summary ?? hist.lastSummary })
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
  updateHistory(d.taskId, { failures, quotaStreak: 0, avoidFamilies: [...avoid], lastSummary: `${reason}。${result?.summary ?? ''}`.slice(0, 1500) })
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
  const merged = await integrate({ d, wt, config, actor: d.family })
  if (!merged.ok) return settleFailure({ d, agentId, kind: merged.kind, outcome: 'error', reason: merged.reason, result, config, branch: wt.branch })
  updateHistory(d.taskId, { quotaStreak: 0 })
  if (d.role === 'test') return afterTestAccepted({ d, agentId, merged, result, branch: wt.branch })
  // 合并成功的分支删掉，下次同一任务从目标分支重新开始
  const cleanup = () => {
    removeWorktree({ root: ROOT, path: wt.path })
    git(ROOT, ['branch', '-D', wt.branch], { allowFail: true })
  }
  if (d.role === 'implement') afterImplementMerged({ d, task, agentId, merged, result, config })
  else afterReviewMerged({ d, agentId, merged, result, config })
  cleanup()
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
    log(`${d.taskId} 的测试提交 ${h.testsSha} 取不到，改从 ${target} 开始`)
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
  let settled = false
  let wt = null
  try {
    wt = ensureWorktree({ root: ROOT, task: d.taskId, actor: WORKER, base: baseFor(d, config), dir: wtBase(config) })
    await installDeps(wt.path, config)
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
    await settle({ d, task, wt, config, agentId, exec })
    settled = true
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
const remoteAgentId = (lease) => `${lease.holder}.${lease.family ?? 'unknown'}`

function trackRemote(lease, config) {
  const agentId = remoteAgentId(lease)
  const t = taskStatus(lease.task)
  if (!t) return false
  if (['in_progress', 'testing', 'under_review'].includes(t.status) && t.claimed_by === agentId) {
    eng(['task', 'claim', lease.task, '--agent', agentId, '--ttl', String(Math.ceil((config.leases?.ttlMs ?? 900_000) / 1000) * 2)], lease.family)
    return true
  }
  if (['ready', 'interrupted', 'failed'].includes(t.status)) {
    const r = eng(['task', 'claim', lease.task, '--agent', agentId, '--ttl', String(Math.ceil((config.leases?.ttlMs ?? 900_000) / 1000) * 2)], lease.family)
    if (r.ok) log(`登记远端工位 ${lease.holder} 在做 ${lease.task}（${lease.family}:${lease.tier}，${lease.role}）`)
    return r.ok
  }
  return false
}

async function integrateRemote(lease, config, tasksById) {
  const remote = config.leases?.remote ?? 'origin'
  const agentId = remoteAgentId(lease)
  const d = { taskId: lease.task, role: lease.role, family: lease.family, tier: lease.tier, model: lease.model, history: historyFor(loadHistory(), lease.task) }
  const task = tasksById.get(lease.task) ?? taskStatus(lease.task)
  if (!trackRemote(lease, config)) {
    log(`远端结果 ${lease.task}（${lease.holder}）对不上任务当前状态，丢弃租约`)
    dropLease({ repoDir: ROOT, remote, task: lease.task, expectSha: lease.sha })
    return
  }
  const exec = {
    outcome: lease.state === 'done' ? 'done' : lease.state === 'quota' ? 'quota' : (lease.result?.outcome ?? 'error'),
    result: lease.result ?? null,
  }
  let wt = null
  let settled = false
  try {
    if (exec.outcome === 'done') {
      // 取回工位分支，核对它推上来的提交就是租约里报的那个
      const branch = lease.branch ?? `agent/${lease.holder}/${lease.task}`
      const dir = path.join(wtBase(config), '_incoming', lease.holder)
      const wtPath = path.join(dir, lease.task)
      if (fs.existsSync(wtPath)) removeWorktree({ root: ROOT, path: wtPath })
      const f = git(ROOT, ['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${branch}:refs/conductor/incoming/${lease.task}`], { allowFail: true })
      if (!f.ok) throw new StepError(`取不回工位分支 ${branch}：${f.err.slice(-200)}`)
      const got = gitOut(ROOT, ['rev-parse', `refs/conductor/incoming/${lease.task}`])
      if (lease.headSha && got !== lease.headSha)
        throw new StepError(`工位分支 ${branch} 的提交 ${got.slice(0, 10)} 与租约里报的 ${String(lease.headSha).slice(0, 10)} 不一致`)
      git(ROOT, ['branch', '-f', branch, got])
      wt = ensureWorktree({ root: ROOT, task: lease.task, actor: lease.holder, base: got, dir })
      if (wt.branch !== branch) throw new StepError(`工位分支名不合约定：${branch}`)
      await installDeps(wt.path, config)
    } else wt = { path: null, branch: lease.branch ?? `agent/${lease.holder}/${lease.task}` }
    log(`收到远端结果 ${lease.task}（${lease.holder}，${lease.family}:${lease.tier}，${lease.role}）：${exec.outcome}`)
    await settle({ d, task, wt, config, agentId, exec })
    settled = true
  } catch (e) {
    log(`处理远端结果 ${lease.task} 出错：${e instanceof StepError ? e.message : (e?.stack ?? e)}`)
    try {
      settleFailure({ d, agentId, kind: 'reject', outcome: 'error', reason: e?.message ?? String(e), result: exec.result, config, branch: wt?.branch })
      settled = true
    } catch (e2) {
      log(`落账失败：${e2.message}`)
    }
  } finally {
    if (settled) dropLease({ repoDir: ROOT, remote, task: lease.task, expectSha: lease.sha })
    if (wt?.path && fs.existsSync(wt.path)) removeWorktree({ root: ROOT, path: wt.path })
  }
}

// ---------------------------------------------------------------- 工位模式（第 14.4 节）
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
  let wt = null
  try {
    // 基线：看板里的目标提交；实现角色用写测试那次的提交
    const target = board.target ?? config.integration?.target ?? 'main'
    git(ROOT, ['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${target}:refs/conductor/target`])
    let base =
      board.targetSha && git(ROOT, ['cat-file', '-e', `${board.targetSha}^{commit}`], { allowFail: true }).ok ? board.targetSha : 'refs/conductor/target'
    const h = d.history ?? {}
    if (d.role === 'implement' && h.testsSha && h.testsBranch) {
      git(ROOT, ['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${h.testsBranch}:refs/conductor/tests/${d.taskId}`], { allowFail: true })
      const merged = git(ROOT, ['merge-base', '--is-ancestor', h.testsSha, 'refs/conductor/target'], { allowFail: true }).ok
      if (!merged && git(ROOT, ['cat-file', '-e', `${h.testsSha}^{commit}`], { allowFail: true }).ok) base = h.testsSha
    }
    wt = ensureWorktree({ root: ROOT, task: d.taskId, actor: WORKER, base, dir: wtBase(config) })
    await installDeps(wt.path, config)
    const exec = await executeAgent({
      d,
      task,
      wt,
      config,
      hist: h,
      onRenew: () => renewLease({ repoDir: ROOT, remote, task: d.taskId, holder: WORKER, nowMs: Date.now(), ttlMs: ttl, extra: { state: 'running' } }),
    })
    poolsAfterRun(d.family, exec, config)
    log(`结果 ${d.taskId}：${exec.outcome}（退出码 ${exec.run.code}，${Math.round(exec.run.durationMs / 1000)} 秒，约 ${exec.cost.toFixed(3)} 美元）`)
    const result = exec.result ? { summary: exec.result.summary, tests: exec.result.tests, files: exec.result.files, questions: exec.result.questions } : null
    if (exec.outcome === 'quota') {
      const pools = readJson(POOLS_FILE, { pools: {} })
      return report('quota', { result: { ...result, outcome: 'quota' }, cooldownUntil: pools.pools?.[d.family]?.cooldownUntil ?? null })
    }
    if (exec.outcome !== 'done') return report('failed', { result: { ...result, outcome: exec.outcome, code: exec.run.code } })
    // 推自己的分支（命名空间 agent/<工位>/ 归本工位所有，可以覆盖）
    git(wt.path, ['reset', '--hard', '--quiet'])
    const headSha = gitOut(wt.path, ['rev-parse', 'HEAD'])
    const p = git(wt.path, ['push', '--quiet', '--force', remote, `${headSha}:refs/heads/${branch}`], { allowFail: true })
    if (!p.ok) return report('failed', { result: { ...result, outcome: 'error', summary: `推不上工位分支 ${branch}：${p.err.slice(-200)}` } })
    report('done', { result: { ...result, outcome: 'done' }, headSha, branch })
  } catch (e) {
    log(`派工 ${d.taskId} 出错：${e instanceof StepError ? e.message : (e?.stack ?? e)}`)
    report('failed', { result: { outcome: 'error', summary: `工位异常：${scrub(e?.message ?? String(e)).slice(0, 500)}` } })
  } finally {
    if (wt) removeWorktree({ root: ROOT, path: wt.path })
  }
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
  const board = boardPayload({
    ready: isStopped() ? [] : ready,
    history: Object.fromEntries(ready.map((t) => [t.id, historyFor(hist, t.id)])),
    fanout: computeFanout(),
    target,
    targetSha: gitOut(ROOT, ['rev-parse', target]),
    nowMs: Date.now(),
  })
  if (!publishJsonRef({ repoDir: ROOT, remote, ref: BOARD_REF, payload: board }).ok) log('看板推不上去：检查机器人令牌与网络放行')
  return leased
}

/** 总控先跟上远端目标分支（别人合进来的提交）；分叉了就只记日志，不动手 */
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
  const ff = git(ROOT, ['merge', '--ff-only', '--quiet', 'refs/conductor/remote-target'], { allowFail: true })
  if (ff.ok) log(`跟上远端 ${target}：快进 ${ahead} 个提交`)
  else log(`跟不上远端 ${target}（远端多 ${ahead} 个提交）：${ff.err.slice(-200)}。总控运行期间别人不要直接往 ${target} 写 .eng；需人工处理`)
}

async function integratorTick(config, { running, inflight }) {
  const remote = config.leases?.remote ?? 'origin'
  if (inflight.size === 0) syncTarget(config)
  const tasksById = new Map(readyTasks(config).map((t) => [t.id, t]))
  // 1. 远端租约：收结果、收回过期的、登记在做的
  for (const a of leaseActions(listLeases({ repoDir: ROOT, remote }), Date.now())) {
    if (a.holder === WORKER || inflight.has(a.task)) continue
    if (a.action === 'track') trackRemote(a.lease, config)
    else if (a.action === 'expire') {
      const t = taskStatus(a.task)
      const agentId = remoteAgentId(a.lease)
      if (t?.claimed_by === agentId)
        engTry(
          ['task', 'release', a.task, '--agent', agentId, '--to', 'interrupted', '--reason', `工位 ${a.holder} 的租约过期`],
          a.lease.family ?? 'conductor',
          '收回过期任务',
        )
      dropLease({ repoDir: ROOT, remote, task: a.task, expectSha: a.lease.sha })
      log(`收回 ${a.task}：工位 ${a.holder} 的租约过期`)
    } else {
      inflight.add(a.task)
      integrateRemote(a.lease, config, tasksById)
        .catch((e) => log(`处理远端结果 ${a.task} 出错：${e?.stack ?? e}`))
        .finally(() => {
          inflight.delete(a.task)
          engTry(['render'], 'conductor', '渲染状态视图')
          // 落完账马上换板，工位不用多等一轮
          try {
            publishBoard(config, inflight)
          } catch (e) {
            log(`换板失败：${e.message}`)
          }
        })
    }
  }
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
  return mode === 'worker' ? workerTick : mode === 'integrator' ? integratorTick : soloTick
}

function preflight(config) {
  if (MODE === 'worker') {
    if (!process.env.CONDUCTOR_WORKER) throw new StepError('工位模式必须设 CONDUCTOR_WORKER（例如 shaoyi-cloud-claude1）')
  } else assertRootReady(config)
}

async function runLoop(intervalSec, forMinutes) {
  const running = new Map()
  const inflight = new Set()
  const config0 = getConfig()
  preflight(config0)
  const deadline = Number.isFinite(forMinutes) && forMinutes > 0 ? Date.now() + forMinutes * 60_000 : null
  log(
    `调度器启动（主机 ${HOST}，能力 ${hostCaps(config0).join(',')}，家族 ${detectHostFamilies(config0).join(',') || '无'}，档位 ${process.env.CONDUCTOR_PLAN || config0.host?.plan || '未声明'}）`,
  )
  const tickFn = tickFor(MODE)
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
        if (MODE === 'worker') publishHeartbeat(getConfig(), running)
        return
      }
      const cfg = getConfig()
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
  if (MODE !== 'solo' || flag('--remote')) {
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
  '用法：node tools/eng/conductor.mjs status | plan | tick [--max N] [--dry-run] | run [--interval 秒] [--for 分钟] | halt | resume | reset <任务>  [--mode solo|integrator|worker] [--json] [--root 目录]'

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
