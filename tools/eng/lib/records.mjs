// 测试证据、需求追踪、阻塞项、项目信息、数据库与 Figma 记录、环境快照、概览。
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { latestCheckpointId } from './checkpoint.mjs'
import { gitSummary, headOf, isRepo } from './git.mjs'
import { ACTIVE, FIGMA_KINDS, REQ_STATUSES } from './reducer.mjs'
import { loadState, mutate, readProject, writeProject } from './store.mjs'
import { assertId, canonical, conflict, csv, fail, intOpt, nowIso, pad, reqOpt, usage } from './util.mjs'

// ---------- 测试证据 ----------
const TAIL_LINES = 200
const TAIL_BYTES = 64 * 1024

function tailOf(text) {
  let lines = text.split('\n')
  if (lines.length > TAIL_LINES) lines = lines.slice(-TAIL_LINES)
  let out = lines.join('\n')
  if (Buffer.byteLength(out) > TAIL_BYTES) out = Buffer.from(out).subarray(-TAIL_BYTES).toString('utf8')
  return out
}

function recordRun(ctx, partial, logText) {
  return mutate(ctx, (state, emit) => {
    if (!state.tasks[partial.task]) throw fail('not_found', `任务不存在：${partial.task}`)
    const id = `TR-${pad(state.counters.TR + 1, 6)}`
    const log = `evidence/${id}.log`
    fs.mkdirSync(ctx.p.evidence, { recursive: true })
    fs.writeFileSync(path.join(ctx.p.eng, log), logText ?? '')
    const run = { id, ...partial, log }
    emit('test.recorded', { run })
    return { run: state.tests[id] }
  })
}

export async function testRun(ctx, o, rest) {
  const task = assertId(reqOpt(o, 'task'), '任务 ID')
  const suite = reqOpt(o, 'suite')
  if (!rest || rest.length === 0) throw usage('用法：test run --task <ID> --suite <name> -- <命令> [参数…]')
  const timeoutSec = intOpt(o, 'timeout', 1800)
  const cwd = o.cwd && o.cwd !== true ? path.resolve(o.cwd) : ctx.root
  if (!loadState(ctx).tasks[task]) throw fail('not_found', `任务不存在：${task}`)
  const started_at = nowIso()
  const t0 = Date.now()
  const repo = isRepo(ctx.root)
  const git_head = repo ? headOf(ctx.root) : null
  const dirty = repo ? gitSummary(ctx.root).dirty : false
  const [cmd, args] = rest.length === 1 ? ['sh', ['-c', rest[0]]] : [rest[0], rest.slice(1)]
  let buf = ''
  const sink = o.json ? process.stderr : process.stdout
  const outcome = await new Promise((resolve) => {
    let done = false
    const finish = (v) => { if (!done) { done = true; resolve(v) } }
    let child
    try {
      child = spawn(cmd, args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      finish({ result: 'error', exit_code: null, note: e.message })
      return
    }
    const onData = (target) => (chunk) => {
      const s = chunk.toString()
      buf += s
      if (buf.length > TAIL_BYTES * 4) buf = buf.slice(-TAIL_BYTES * 2)
      target.write(s)
    }
    child.stdout.on('data', onData(sink))
    child.stderr.on('data', onData(process.stderr))
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      finish({ result: 'timeout', exit_code: null, note: `超过 ${timeoutSec} 秒` })
    }, timeoutSec * 1000)
    child.on('error', (e) => { clearTimeout(timer); finish({ result: 'error', exit_code: null, note: e.message }) })
    child.on('close', (code) => { clearTimeout(timer); finish({ result: code === 0 ? 'pass' : 'fail', exit_code: code, note: null }) })
  })
  const display = rest.length === 1 ? rest[0] : rest.map((a) => (/[\s"'$]/.test(a) ? JSON.stringify(a) : a)).join(' ')
  const partial = { task, suite, cmd: display, cwd: path.relative(ctx.root, cwd) || '.', started_at, duration_ms: Date.now() - t0, exit_code: outcome.exit_code, result: outcome.result, git_head, dirty }
  if (o.summary && o.summary !== true) partial.summary = o.summary
  else if (outcome.note) partial.summary = outcome.note
  const out = recordRun(ctx, partial, tailOf(buf))
  return { ...out, exitCode: outcome.result === 'pass' ? 0 : 1 }
}

export function testRecord(ctx, o) {
  const task = assertId(reqOpt(o, 'task'), '任务 ID')
  const suite = reqOpt(o, 'suite')
  const result = reqOpt(o, 'result')
  if (!['pass', 'fail'].includes(result)) throw usage('--result 只能是 pass | fail')
  let logText = ''
  if (o.log && o.log !== true) {
    try { logText = tailOf(fs.readFileSync(path.resolve(o.log), 'utf8')) } catch (e) { throw fail('not_found', `读不到日志文件：${e.message}`) }
  }
  const repo = isRepo(ctx.root)
  const partial = { task, suite, cmd: o.cmd && o.cmd !== true ? o.cmd : null, cwd: '.', started_at: nowIso(), duration_ms: 0, exit_code: result === 'pass' ? 0 : 1, result, git_head: repo ? headOf(ctx.root) : null, dirty: repo ? gitSummary(ctx.root).dirty : false }
  const counts = {}
  for (const k of ['passed', 'failed', 'skipped']) if (o[k] !== undefined) counts[k] = intOpt(o, k, 0)
  if (Object.keys(counts).length) partial.counts = { passed: 0, failed: 0, skipped: 0, ...counts }
  if (o.summary && o.summary !== true) partial.summary = o.summary
  return recordRun(ctx, partial, logText)
}

export function testList(ctx, o) {
  const state = loadState(ctx)
  let runs = Object.values(state.tests).sort((a, b) => (a.id < b.id ? -1 : 1))
  if (o.task) runs = runs.filter((r) => r.task === o.task)
  if (o.last !== undefined) runs = runs.slice(-intOpt(o, 'last', 10))
  return { runs }
}

// ---------- 需求追踪 ----------
export function reqImport(ctx, o) {
  const file = path.resolve(reqOpt(o, 'manifest'))
  let manifest
  try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) { throw fail('manifest_unreadable', `读不了 manifest：${e.message}`) }
  if (!Array.isArray(manifest.modules)) throw fail('manifest_invalid', 'manifest 里没有 modules 数组')
  const incoming = []
  for (const m of manifest.modules) {
    for (const fp of m.function_points || []) {
      assertId(fp.id, '功能点 ID')
      incoming.push({ id: fp.id, title: fp.title, module: m.id, module_name: m.name, domain: m.domain, line: m.line ?? null, release: fp.release ?? m.release ?? null, this_round: !!fp.this_round })
    }
  }
  return mutate(ctx, (state, emit) => {
    const meta = (r) => canonical({ title: r.title, module: r.module, module_name: r.module_name, domain: r.domain, line: r.line ?? null, release: r.release ?? null, this_round: !!r.this_round })
    const upserts = incoming.filter((u) => !state.requirements[u.id] || meta(state.requirements[u.id]) !== meta(u))
    const added = upserts.filter((u) => !state.requirements[u.id]).length
    if (upserts.length) emit('req.imported', { upserts, source: path.basename(file) })
    return { total: incoming.length, added, updated: upserts.length - added }
  })
}

export function reqSet(ctx, id, o) {
  assertId(id, '功能点 ID')
  if (o.status !== undefined && !REQ_STATUSES.includes(o.status)) throw usage(`--status 只能是 ${REQ_STATUSES.join(' | ')}`)
  return mutate(ctx, (state, emit) => {
    const r = state.requirements[id]
    if (!r) throw fail('not_found', `功能点不存在：${id}`)
    const data = { id }
    if (o.status) data.status = o.status
    if (o.task !== undefined && o.task !== true) {
      assertId(o.task, '任务 ID')
      if (!state.tasks[o.task]) throw fail('not_found', `任务不存在：${o.task}`)
      data.task = o.task
    }
    if (o.note !== undefined && o.note !== true) data.note = o.note
    if (o.code) data.code = csv(o.code)
    if (o.test) data.tests = csv(o.test)
    if (o.evidence) {
      data.evidence = csv(o.evidence)
      for (const e of data.evidence) if (!state.tests[e]) throw fail('not_found', `测试记录不存在：${e}`)
    }
    if (data.status === 'verified' || data.status === 'accepted') {
      const ev = [...r.evidence, ...(data.evidence || [])]
      const tests = [...r.tests, ...(data.tests || [])]
      const hasPass = ev.some((e) => state.tests[e]?.result === 'pass')
      const hasTestFile = tests.some((p) => fs.existsSync(path.resolve(ctx.root, p)))
      if (!hasPass || !hasTestFile) throw conflict('evidence_required', `标为 ${data.status} 需要至少一条通过的测试证据，和至少一个真实存在的测试文件路径`)
    }
    if (Object.keys(data).length > 1) emit('req.updated', data)
    return { requirement: state.requirements[id] }
  })
}

export function reqList(ctx, o) {
  const state = loadState(ctx)
  let reqs = Object.values(state.requirements)
  if (o.module) reqs = reqs.filter((r) => r.module === o.module)
  if (o.status) reqs = reqs.filter((r) => csv(o.status).includes(r.status))
  return { requirements: reqs.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true })) }
}

export function reqStatsOf(state) {
  const reqs = Object.values(state.requirements)
  const by_status = {}
  const by_module = {}
  let thisRound = 0
  let good = 0
  for (const r of reqs) {
    by_status[r.status] = (by_status[r.status] || 0) + 1
    by_module[r.module] ||= { total: 0, verified: 0, accepted: 0 }
    const m = by_module[r.module]
    m.total++
    if (r.status === 'verified') m.verified++
    if (r.status === 'accepted') m.accepted++
    if (r.this_round) {
      thisRound++
      if (r.status === 'verified' || r.status === 'accepted') good++
    }
  }
  return { total: reqs.length, this_round: thisRound, by_status, by_module, coverage: thisRound ? good / thisRound : 0 }
}
export const reqStats = (ctx) => reqStatsOf(loadState(ctx))

// ---------- 阻塞项 ----------
const BLOCKER_KINDS = ['owner_approval', 'external_credential', 'external_review', 'environment', 'other']
export function blockerAdd(ctx, o) {
  const title = reqOpt(o, 'title')
  const kind = reqOpt(o, 'kind')
  if (!BLOCKER_KINDS.includes(kind)) throw usage(`--kind 只能是 ${BLOCKER_KINDS.join(' | ')}`)
  return mutate(ctx, (state, emit) => {
    const id = o.id && o.id !== true ? assertId(o.id, '阻塞项 ID') : `B-${pad(state.counters.B + 1, 3)}`
    if (state.blockers[id]) throw conflict('exists', `阻塞项已存在：${id}`)
    const affects = csv(o.affects)
    for (const t of affects) if (!state.tasks[t]) throw fail('not_found', `任务不存在：${t}`)
    emit('blocker.added', { id, title, kind, detail: o.detail && o.detail !== true ? o.detail : undefined, needs: o.needs && o.needs !== true ? o.needs : undefined, affects })
    return { blocker: state.blockers[id] }
  })
}
export function blockerResolve(ctx, id, o) {
  assertId(id, '阻塞项 ID')
  return mutate(ctx, (state, emit) => {
    const b = state.blockers[id]
    if (!b) throw fail('not_found', `阻塞项不存在：${id}`)
    if (b.status !== 'resolved') emit('blocker.resolved', { id, resolution: o.resolution && o.resolution !== true ? o.resolution : undefined })
    return { blocker: state.blockers[id] }
  })
}
export function blockerList(ctx, o) {
  const state = loadState(ctx)
  let list = Object.values(state.blockers).sort((a, b) => (a.id < b.id ? -1 : 1))
  if (o.open) list = list.filter((b) => b.status === 'open')
  return { blockers: list }
}

// ---------- 项目 ----------
export function projectSet(ctx, o) {
  const p = readProject(ctx)
  if (!p) throw fail('project_missing', '还没有初始化')
  const before = canonical(p)
  if (o.phase && o.phase !== true) p.phase = o.phase
  p.baseline ||= {}
  p.architecture ||= {}
  p.backup ||= {}
  if (o['baseline-version'] && o['baseline-version'] !== true) p.baseline.version = o['baseline-version']
  if (o['baseline-file'] && o['baseline-file'] !== true) p.baseline.file = o['baseline-file']
  if (o['arch-version'] && o['arch-version'] !== true) p.architecture.version = o['arch-version']
  if (o['arch-doc'] && o['arch-doc'] !== true) p.architecture.doc = o['arch-doc']
  if (o['backup-dest'] && o['backup-dest'] !== true) p.backup.dest = o['backup-dest']
  if (o['db-dump-cmd'] && o['db-dump-cmd'] !== true) p.backup.db_dump_cmd = o['db-dump-cmd']
  if (o['backup-keep'] !== undefined) p.backup.keep = intOpt(o, 'backup-keep', 10)
  if (o['commit-trailer'] !== undefined && o['commit-trailer'] !== true) p.commit_trailer = o['commit-trailer']
  if (canonical(p) !== before) {
    writeProject(ctx, p)
    mutate(ctx, (_s, emit) => emit('project.set', { phase: p.phase, baseline: p.baseline, architecture: p.architecture }))
  }
  return { project: p }
}

// ---------- 数据库、Figma ----------
export function dbSet(ctx, o) {
  const patch = {}
  for (const [flag, key] of [['migration-version', 'migration_version'], ['migrated-at', 'migrated_at'], ['backup-at', 'backup_at'], ['note', 'note']]) {
    if (o[flag] !== undefined && o[flag] !== true) patch[key] = o[flag]
  }
  if (!Object.keys(patch).length) throw usage('至少给出一个：--migration-version、--migrated-at、--backup-at、--note')
  return mutate(ctx, (state, emit) => {
    emit('db.set', { patch })
    return { db: state.db }
  })
}
export const dbShow = (ctx) => ({ db: loadState(ctx).db })

export function figmaUpsert(ctx, o) {
  const kind = reqOpt(o, 'kind')
  if (!FIGMA_KINDS[kind]) throw usage(`--kind 只能是 ${Object.keys(FIGMA_KINDS).join(' | ')}`)
  const id = reqOpt(o, 'id')
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 就是要拒绝带控制字符的编号
  if (typeof id !== 'string' || id.length > 200 || /[\0-\x1f]/.test(id)) throw usage('--id 不合法', 'invalid_id')
  let obj
  const payload = o['json-payload'] ?? (typeof o.json === 'string' ? o.json : undefined)
  if (payload === undefined) throw usage('缺少载荷：--json \'{"name":"…"}\'')
  try { obj = JSON.parse(payload) } catch { throw usage('--json 后面要跟一个 JSON 对象') }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw usage('--json 后面要跟一个 JSON 对象')
  return mutate(ctx, (state, emit) => {
    emit('figma.upserted', { kind, id, obj })
    return { kind, item: state.figma[FIGMA_KINDS[kind]][id] }
  })
}
export function figmaRemove(ctx, o) {
  const kind = reqOpt(o, 'kind')
  if (!FIGMA_KINDS[kind]) throw usage(`--kind 只能是 ${Object.keys(FIGMA_KINDS).join(' | ')}`)
  const id = reqOpt(o, 'id')
  return mutate(ctx, (state, emit) => {
    if (state.figma[FIGMA_KINDS[kind]][id]) emit('figma.removed', { kind, id })
    return { removed: id }
  })
}
export function figmaSummary(state) {
  const f = state.figma || {}
  const counts = {}
  for (const k of ['pages', 'components', 'token_sets']) {
    for (const it of Object.values(f[k] || {})) {
      const key = `${k}.${it.status || 'unknown'}`
      counts[key] = (counts[key] || 0) + 1
    }
  }
  return {
    files: Object.values(f.files || {}), pages: Object.values(f.pages || {}), components: Object.values(f.components || {}), token_sets: Object.values(f.token_sets || {}),
    counts, reverify_required: true,
  }
}
export const figmaShow = (ctx) => figmaSummary(loadState(ctx))

// ---------- 环境 ----------
function version(cmd, args = ['--version']) {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 8000, env: { ...process.env, NODE_USE_SYSTEM_CA: '0' } })
    if (r.error || r.status !== 0) return null
    const m = /(\d+\.\d+(?:\.\d+)?(?:[-.\w]*)?)/.exec(`${r.stdout}\n${r.stderr}`.split('\n').filter((l) => /\d+\.\d+/.test(l) && !/ERROR|failed to/i.test(l)).pop() || '')
    return m ? m[1] : null
  } catch {
    return null
  }
}
export function collectEnv(ctx) {
  const tools = {
    node: process.version.replace(/^v/, ''), npm: version('npm'), pnpm: version('pnpm'), git: version('git'), python3: version('python3'), sqlite3: version('sqlite3'),
  }
  const pg = path.join(ctx.root, '.tools', 'pg', 'bin', 'postgres')
  const mm = path.join(ctx.root, '.tools', 'bin', 'micromamba')
  const local = {}
  if (fs.existsSync(pg)) local.postgres = version(pg)
  if (fs.existsSync(mm)) local.micromamba = version(mm)
  return { tools, local_tools: local, platform: process.platform, arch: process.arch, cpus: os.cpus().length, mem_gb: Math.round(os.totalmem() / 2 ** 30) }
}
const envCore = (e) => canonical({ tools: e?.tools || {}, local_tools: e?.local_tools || {}, platform: e?.platform, arch: e?.arch, cpus: e?.cpus, mem_gb: e?.mem_gb })

export function envSnapshot(ctx) {
  const env = collectEnv(ctx)
  return mutate(ctx, (state, emit) => {
    const changed = envCore(state.env) !== envCore(env)
    if (changed) emit('env.snapshot', { env })
    return { env: state.env, changed }
  })
}
export function envCheckOf(ctx, state) {
  const now = collectEnv(ctx)
  const was = state.env || {}
  const diffs = []
  for (const group of ['tools', 'local_tools']) {
    const keys = new Set([...Object.keys(was[group] || {}), ...Object.keys(now[group] || {})])
    for (const k of keys) {
      const a = was[group]?.[k] ?? null
      const b = now[group]?.[k] ?? null
      if (was.tools && a !== b) diffs.push({ tool: k, was: a, now: b })
    }
  }
  for (const k of ['platform', 'arch', 'cpus', 'mem_gb']) if (was[k] !== undefined && was[k] !== now[k]) diffs.push({ tool: k, was: was[k], now: now[k] })
  const missing = []
  if (fs.existsSync(path.join(ctx.root, 'package.json')) && !fs.existsSync(path.join(ctx.root, 'node_modules'))) missing.push('node_modules')
  const hadLocal = Object.values(was.local_tools || {}).some((v) => v != null)
  if (hadLocal && !fs.existsSync(path.join(ctx.root, '.tools'))) missing.push('.tools')
  return { diffs, missing, snapshot_taken_at: was.taken_at ?? null }
}
export const envCheck = (ctx) => envCheckOf(ctx, loadState(ctx))

// ---------- 概览 ----------
export function statusOf(ctx, state) {
  const tasks = Object.values(state.tasks)
  const counts = {}
  for (const t of tasks) counts[t.status] = (counts[t.status] || 0) + 1
  const brief = (t) => ({ id: t.id, title: t.title, status: t.status, claimed_by: t.claimed_by ?? null, priority: t.priority })
  const cpId = latestCheckpointId(state)
  const cp = cpId ? state.checkpoints[cpId] : null
  const g = gitSummary(ctx.root, { maxFiles: 50 })
  const rs = reqStatsOf(state)
  return {
    project: readProject(ctx),
    counts,
    in_progress: tasks.filter((t) => ACTIVE.has(t.status)).map(brief),
    interrupted: tasks.filter((t) => t.status === 'interrupted').map(brief),
    blocked: tasks.filter((t) => t.status === 'blocked').map(brief),
    blockers_open: Object.values(state.blockers).filter((b) => b.status === 'open').map((b) => ({ id: b.id, title: b.title, kind: b.kind })),
    checkpoint_latest: cp ? { id: cp.id, saved_at: cp.saved_at, note: cp.note } : null,
    git: { available: g.available, head: g.head, branch: g.branch, dirty: g.dirty, changed_count: g.changed_count },
    requirements: { this_round: rs.this_round, verified: rs.by_status.verified || 0, accepted: rs.by_status.accepted || 0, coverage: rs.coverage },
  }
}
export const status = (ctx) => statusOf(ctx, loadState(ctx))
