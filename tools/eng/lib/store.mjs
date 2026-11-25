// 存储层：根目录解析、全局写锁、事件日志（哈希链）、原子写快照、崩溃后的自愈。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { applyEvent, initialState, replay } from './reducer.mjs'
import { actorId, canonical, conflict, EngError, nowIso, pretty, sessionId, sha256, sleepSync, ZERO_HASH } from './util.mjs'

export function resolveRoot(opts = {}) {
  if (typeof opts.root === 'string' && opts.root) return path.resolve(opts.root)
  if (process.env.ENG_ROOT) return path.resolve(process.env.ENG_ROOT)
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' })
  if (r.status === 0) {
    const common = r.stdout.trim()
    if (common && path.basename(common) === '.git') return path.dirname(common)
  }
  return process.cwd()
}

export function pathsOf(root) {
  const eng = path.join(root, '.eng')
  return {
    root, eng,
    project: path.join(eng, 'project.json'),
    events: path.join(eng, 'events.jsonl'),
    state: path.join(eng, 'state.json'),
    checkpoints: path.join(eng, 'checkpoints'),
    evidence: path.join(eng, 'evidence'),
    runtime: path.join(eng, 'runtime'),
    locks: path.join(eng, 'locks'),
    stateLock: path.join(eng, 'locks', 'state.lock'),
    quarantine: path.join(eng, 'quarantine'),
  }
}

export function makeCtx(opts = {}) {
  const root = resolveRoot(opts)
  return { root, p: pathsOf(root), opts, actor: actorId(opts), session: sessionId(), warnings: [] }
}

export function warn(ctx, msg) {
  ctx.warnings.push(msg)
  process.stderr.write(`警告：${msg}\n`)
}

// ---------- 原子写 ----------
function fsyncDir(dir) {
  try {
    const fd = fs.openSync(dir, 'r')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  } catch {}
}
export function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeSync(fd, text)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, file)
  fsyncDir(path.dirname(file))
}

export function quarantine(ctx, file, label) {
  if (!fs.existsSync(file)) return null
  fs.mkdirSync(ctx.p.quarantine, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const dest = path.join(ctx.p.quarantine, `${path.basename(file)}.${label}.${stamp}.${process.pid}`)
  fs.copyFileSync(file, dest)
  return dest
}

// ---------- 全局写锁（用真实时钟判断失效，与 ENG_NOW 无关）----------
const LOCK_STALE_MS = 30_000
const LOCK_WAIT_MS = 10_000
/**
 * 全局写锁是否已失效：按锁文件里的 at 与当前时间（nowIso，测试里可由 ENG_NOW 覆盖）比较。
 * 锁文件内容不完整（持有者在“创建文件”和“写入内容”之间被杀）时没有 at 可看：
 * 正常的持有者创建后立刻写入，所以文件存在超过 2 秒仍读不出 at，就说明持有者已经不在了。
 */
function stateLockIsStale(ctx) {
  let raw
  let mtimeMs
  try {
    mtimeMs = fs.statSync(ctx.p.stateLock).mtimeMs
    raw = fs.readFileSync(ctx.p.stateLock, 'utf8')
  } catch {
    return false // 刚好被释放了，回去重新抢
  }
  let at = Number.NaN
  try {
    at = Date.parse(JSON.parse(raw).at)
  } catch {}
  if (Number.isNaN(at)) return Date.now() - mtimeMs > 2000
  return Date.parse(nowIso()) - at > LOCK_STALE_MS
}

export function acquireStateLock(ctx) {
  fs.mkdirSync(ctx.p.locks, { recursive: true })
  const deadline = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      const fd = fs.openSync(ctx.p.stateLock, 'wx')
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, session: ctx.session, actor: ctx.actor, at: nowIso() }))
      fs.closeSync(fd)
      return
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
    // 锁已存在：at 超过 30 秒视为失效（规格 §3）。用改名抢占，保证多个等待者里只有一个能清掉它
    if (stateLockIsStale(ctx)) {
      const grave = `${ctx.p.stateLock}.stale-${process.pid}-${Date.now()}`
      try {
        fs.renameSync(ctx.p.stateLock, grave)
        fs.rmSync(grave, { force: true })
        continue
      } catch {}
    }
    if (Date.now() > deadline) throw conflict('state_locked', '状态正被另一个进程写入，等待 10 秒后仍未释放')
    sleepSync(20 + Math.floor(Math.random() * 80))
  }
}
export function releaseStateLock(ctx) {
  try { fs.rmSync(ctx.p.stateLock, { force: true }) } catch {}
}

// ---------- 事件日志 ----------
export function eventHash(prev, body) {
  return sha256(`${prev}\n${canonical({ seq: body.seq, ts: body.ts, type: body.type, actor: body.actor, session: body.session, data: body.data })}`)
}

/**
 * 读并校验整条哈希链。
 * 返回 { exists, events（完好的前缀）, tornTail（末尾是否有半行）, tornBytes, endsWithNewline, broken（中段损坏的描述或 null）, size }
 */
export function readEvents(ctx) {
  let raw
  try {
    raw = fs.readFileSync(ctx.p.events, 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT') return { exists: false, events: [], tornTail: false, tornAt: 0, endsWithNewline: true, broken: null, size: 0 }
    throw e
  }
  return parseEvents(raw)
}

/** 校验一段事件日志文本（供 readEvents 与 repair 挑选候选副本时共用） */
export function parseEvents(raw) {
  const out = { exists: true, events: [], tornTail: false, tornAt: 0, endsWithNewline: true, broken: null, size: 0 }
  out.size = Buffer.byteLength(raw)
  out.endsWithNewline = raw === '' || raw.endsWith('\n')
  const lines = raw.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  let prev = ZERO_HASH
  let offset = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const isLast = i === lines.length - 1
    let ev = null
    let problem = null
    try {
      ev = JSON.parse(line)
    } catch {
      problem = { code: 'chain_broken', detail: `第 ${i + 1} 行不是合法的 JSON` }
    }
    if (ev) {
      if (ev.seq !== i + 1) problem = { code: 'seq_gap', detail: `第 ${i + 1} 行的 seq 是 ${ev.seq}，应为 ${i + 1}` }
      else if (ev.prev !== prev) problem = { code: 'chain_broken', detail: `seq ${ev.seq} 的 prev 与上一条的 hash 对不上` }
      else if (ev.hash !== eventHash(prev, ev)) problem = { code: 'chain_broken', detail: `seq ${ev.seq} 的 hash 校验失败` }
    }
    if (problem) {
      // 最后一行且文件不以换行结尾：写到一半断电留下的半行，不算链断裂
      if (isLast && !out.endsWithNewline) {
        out.tornTail = true
        out.tornAt = offset
      } else {
        out.broken = { ...problem, line: i + 1, valid_seq: out.events.length }
      }
      break
    }
    out.events.push(ev)
    prev = ev.hash
    offset += Buffer.byteLength(line) + 1
  }
  return out
}

function readSnapshot(ctx) {
  try {
    const s = JSON.parse(fs.readFileSync(ctx.p.state, 'utf8'))
    if (!s || typeof s !== 'object' || s.schema !== 1 || typeof s.seq !== 'number') return { state: null, problem: 'state_unparseable' }
    return { state: s, problem: null }
  } catch (e) {
    return { state: null, problem: e.code === 'ENOENT' ? 'state_missing' : 'state_unparseable' }
  }
}

/** 由事件得到当前状态；快照可用就在它上面补放，否则从头重放。返回 { state, snapshotProblem, behind } */
export function deriveState(ctx, events) {
  const snap = readSnapshot(ctx)
  const headAt = (seq) => (seq === 0 ? ZERO_HASH : events[seq - 1]?.hash)
  if (snap.state && snap.state.seq <= events.length && snap.state.head === headAt(snap.state.seq)) {
    if (snap.state.seq === events.length) return { state: snap.state, snapshotProblem: null, behind: 0 }
    const behind = events.length - snap.state.seq
    return { state: replay(events.slice(snap.state.seq), snap.state), snapshotProblem: null, behind }
  }
  const problem = snap.problem || 'state_mismatch'
  return { state: replay(events), snapshotProblem: problem, behind: 0 }
}

export function ensureInitialized(ctx) {
  if (!fs.existsSync(ctx.p.project)) throw new EngError('project_missing', `这里还没有初始化工程状态（找不到 ${path.relative(process.cwd(), ctx.p.project) || ctx.p.project}）。先运行 init。`, 1)
}

function corrupted(broken) {
  return new EngError('state_corrupted', `事件日志损坏（${broken.detail}）。请运行 repair。`, 3)
}

/**
 * 只读取得状态。heal=true 时，快照有问题会在持锁后重建并落盘（坏文件移到 quarantine）。
 * 日志末尾的半行只在内存里忽略并告警，不在读路径上截断。
 */
export function loadState(ctx, { heal = true } = {}) {
  ensureInitialized(ctx)
  const ev = readEvents(ctx)
  if (ev.broken) throw corrupted(ev.broken)
  if (ev.tornTail) warn(ctx, '事件日志末尾有写到一半的半行，已忽略；下一次写操作会自动截掉它')
  const d = deriveState(ctx, ev.events)
  if (heal && (d.snapshotProblem || d.behind > 0)) {
    acquireStateLock(ctx)
    try {
      const ev2 = readEvents(ctx)
      if (!ev2.broken) {
        const d2 = deriveState(ctx, ev2.events)
        if (d2.snapshotProblem) quarantine(ctx, ctx.p.state, d2.snapshotProblem)
        if (d2.snapshotProblem || d2.behind > 0) writeAtomic(ctx.p.state, pretty(d2.state))
        return d2.state
      }
    } finally {
      releaseStateLock(ctx)
    }
  }
  return d.state
}

/**
 * 读改写。fn(state, emit) 里用 emit(type, data) 产生事件；事件立即作用到 state 上。
 * fn 抛错则什么都不落盘。持锁期间不要做耗时操作。
 */
export function mutate(ctx, fn) {
  ensureInitialized(ctx)
  acquireStateLock(ctx)
  try {
    let ev = readEvents(ctx)
    if (ev.broken) throw corrupted(ev.broken)
    if (ev.tornTail) {
      quarantine(ctx, ctx.p.events, 'torn-tail')
      fs.truncateSync(ctx.p.events, ev.tornAt)
      warn(ctx, '事件日志末尾的半行已截掉（原文件已复制到 .eng/quarantine/）')
      ev = readEvents(ctx)
    }
    const d = deriveState(ctx, ev.events)
    if (d.snapshotProblem) quarantine(ctx, ctx.p.state, d.snapshotProblem)
    const state = d.state
    const pending = []
    let seq = ev.events.length
    let head = seq ? ev.events[seq - 1].hash : ZERO_HASH
    const ts = nowIso()
    const emit = (type, data = {}) => {
      seq += 1
      const body = { seq, ts, type, actor: ctx.actor, session: ctx.session, data }
      const event = { ...body, prev: head, hash: eventHash(head, body) }
      head = event.hash
      pending.push(event)
      applyEvent(state, JSON.parse(JSON.stringify(event)))
      return event
    }
    const result = fn(state, emit, ts)
    if (pending.length) {
      const text = `${ev.endsWithNewline ? '' : '\n'}${pending.map((e) => JSON.stringify(e)).join('\n')}\n`
      const fd = fs.openSync(ctx.p.events, 'a')
      try {
        fs.writeSync(fd, text)
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
    }
    if (pending.length || d.snapshotProblem || d.behind > 0) writeAtomic(ctx.p.state, pretty(state))
    return result
  } finally {
    releaseStateLock(ctx)
  }
}

// ---------- project.json ----------
export function readProject(ctx) {
  try {
    return JSON.parse(fs.readFileSync(ctx.p.project, 'utf8'))
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw new EngError('project_unparseable', `project.json 无法解析：${e.message}`, 3)
  }
}
export function writeProject(ctx, project) {
  writeAtomic(ctx.p.project, pretty(project))
}

export function initProject(ctx, fields) {
  if (fs.existsSync(ctx.p.project)) return { created: false, project: readProject(ctx) }
  for (const d of [ctx.p.eng, ctx.p.checkpoints, ctx.p.evidence, ctx.p.runtime, ctx.p.locks]) fs.mkdirSync(d, { recursive: true })
  const project = {
    schema: 1, project_id: fields.project_id, name: fields.name, created_at: nowIso(),
    baseline: { version: fields.baseline_version ?? null, file: fields.baseline_file ?? null },
    architecture: { version: fields.arch_version ?? null, doc: fields.arch_doc ?? null },
    phase: fields.phase ?? 'bootstrap', backup: {},
  }
  writeProject(ctx, project)
  if (!fs.existsSync(ctx.p.events)) fs.writeFileSync(ctx.p.events, '')
  if (!fs.existsSync(ctx.p.state)) writeAtomic(ctx.p.state, pretty(initialState()))
  mutate(ctx, (_s, emit) => emit('project.init', { project_id: project.project_id, name: project.name }))
  return { created: true, project }
}
