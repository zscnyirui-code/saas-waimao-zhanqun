// 存储层：根目录解析、全局写锁、事件日志（哈希链）、原子写快照、崩溃后的自愈。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { applyEvent, initialState, replay } from './reducer.mjs'
import { actorId, canonical, conflict, EngError, nowIso, pretty, randomToken, sessionId, sha256, sleepSync, ZERO_HASH } from './util.mjs'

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

// ---------- 全局写锁（规格 §3）----------
// 锁文件 locks/state.lock 用 open(path,'wx') 独占创建，内容 {pid,session,actor,at,token}；token 是随机令牌，用来认人。
// 失效：按锁文件里的 at 与当前时间（nowIso，和事件时间戳同一个时钟，测试里可由 ENG_NOW 覆盖）比较，超过 30 秒算失效；
// 读不出 at（持有者在“创建文件”和“写入内容”之间被杀）时看文件的 mtime（真实时钟），存在超过 2 秒算失效。
// 接管失效锁必须串行并核对令牌：先独占建立“破锁锁” state.lock.break，持有它时重读 state.lock，
// 还是刚才判定失效的那一份（内容含令牌、inode 都没变）才删除，然后照常用 'wx' 抢锁。
// 破锁锁只在这一小段持有；存在超过 10 秒（真实时钟）视为遗留（持有者在接管途中被杀），可以删除。
// 释放只删令牌与自己相同的锁；追加事件、写快照之前再核对一次锁仍属于自己，不属于就报错退出、不写。
const LOCK_STALE_MS = 30_000
const LOCK_WAIT_MS = 10_000
const LOCK_INCOMPLETE_MS = 2_000
const BREAK_STALE_MS = 10_000

const breakLockPath = (ctx) => `${ctx.p.stateLock}.break`

/** 独占创建锁文件并写入内容；已存在返回 false，其它错误照常抛出 */
function createLockFile(file, body) {
  let fd
  try {
    fd = fs.openSync(file, 'wx')
  } catch (e) {
    if (e.code === 'EEXIST') return false
    throw e
  }
  try {
    fs.writeSync(fd, JSON.stringify(body))
  } finally {
    fs.closeSync(fd)
  }
  return true
}

/**
 * 读一个锁文件：在同一个文件描述符上取 inode、mtime 与内容，保证三者属于同一个文件。
 * 不存在、不是普通文件或读不了时返回 null。以非阻塞方式打开，万一路径上是 FIFO 也不会卡住。
 */
function inspectLockFile(file) {
  let fd
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
  } catch {
    return null
  }
  try {
    const st = fs.fstatSync(fd)
    if (!st.isFile()) return null
    const raw = fs.readFileSync(fd, 'utf8')
    let info = null
    try {
      const j = JSON.parse(raw)
      if (j && typeof j === 'object' && !Array.isArray(j)) info = j
    } catch {}
    return { ino: st.ino, mtimeMs: st.mtimeMs, raw, info }
  } catch {
    return null
  } finally {
    try { fs.closeSync(fd) } catch {}
  }
}

/** 全局写锁是否已失效（规格 §3） */
function stateLockIsStale(l) {
  const at = Date.parse(l.info?.at)
  if (Number.isNaN(at)) return Date.now() - l.mtimeMs > LOCK_INCOMPLETE_MS
  return Date.parse(nowIso()) - at > LOCK_STALE_MS
}

/** 删掉一份遗留的破锁锁：先改名到唯一的名字，确认挪走的正是判定为遗留的那一份（inode 与内容都对）再删；挪错了就放回去 */
function removeStaleBreakLock(ctx, seen) {
  const file = breakLockPath(ctx)
  const grave = `${file}.stale-${process.pid}-${randomToken().slice(0, 8)}`
  try {
    fs.renameSync(file, grave)
  } catch {
    return // 已经被别人删掉了
  }
  const moved = inspectLockFile(grave)
  if (moved && (moved.ino !== seen.ino || moved.raw !== seen.raw)) {
    // 挪走的是别人刚建的新破锁锁：原样放回（link 不会覆盖已存在的文件）
    try { fs.linkSync(grave, file) } catch {}
  }
  try { fs.rmSync(grave, { force: true }) } catch {}
}

/** 取破锁锁，返回令牌；到 deadline（真实时钟毫秒）还拿不到返回 null */
function acquireBreakLock(ctx, deadline) {
  const file = breakLockPath(ctx)
  for (;;) {
    const token = randomToken()
    if (createLockFile(file, { pid: process.pid, session: ctx.session, actor: ctx.actor, at: nowIso(), token })) return token
    const cur = inspectLockFile(file)
    if (cur && Date.now() - cur.mtimeMs > BREAK_STALE_MS) {
      removeStaleBreakLock(ctx, cur)
      continue
    }
    if (Date.now() > deadline) return null
    sleepSync(2 + Math.floor(Math.random() * 8))
  }
}

function releaseBreakLock(ctx, token) {
  const cur = inspectLockFile(breakLockPath(ctx))
  if (cur?.info?.token === token) {
    try { fs.rmSync(breakLockPath(ctx), { force: true }) } catch {}
  }
}

/**
 * 接管一把判定为失效的全局写锁：持破锁锁重读，仍是刚才那一份（内容含令牌、inode 都没变）且仍失效才删。
 * 返回 'broken'（删掉了）、'changed'（锁已换人或已释放，没动它）、'timeout'（到期限也没拿到破锁锁）。
 */
function breakStaleStateLock(ctx, seen, deadline) {
  const token = acquireBreakLock(ctx, deadline)
  if (!token) return 'timeout'
  try {
    const cur = inspectLockFile(ctx.p.stateLock)
    if (cur && cur.ino === seen.ino && cur.raw === seen.raw && stateLockIsStale(cur)) {
      fs.rmSync(ctx.p.stateLock, { force: true })
      return 'broken'
    }
    return 'changed'
  } finally {
    releaseBreakLock(ctx, token)
  }
}

/**
 * 拿全局写锁。waitMs 内拿不到：默认抛 state_locked（退出码 4）；optional=true 时返回 false。
 * 拿到后把令牌记在 ctx.stateLockToken 上。不可重入：已持锁时不要再调用。
 */
export function acquireStateLock(ctx, { waitMs = LOCK_WAIT_MS, optional = false } = {}) {
  fs.mkdirSync(ctx.p.locks, { recursive: true })
  const deadline = Date.now() + waitMs
  for (;;) {
    const token = randomToken()
    if (createLockFile(ctx.p.stateLock, { pid: process.pid, session: ctx.session, actor: ctx.actor, at: nowIso(), token })) {
      ctx.stateLockToken = token
      return true
    }
    const seen = inspectLockFile(ctx.p.stateLock)
    if (seen && stateLockIsStale(seen) && breakStaleStateLock(ctx, seen, deadline) !== 'timeout') continue
    if (Date.now() > deadline) {
      if (optional) return false
      throw conflict('state_locked', `状态正被另一个进程写入，等待 ${Math.round(waitMs / 1000)} 秒后仍未释放`)
    }
    // 读不到（多半是刚好被释放了）就很快重抢；锁被活着的进程占着就抖动退避
    sleepSync(seen ? 20 + Math.floor(Math.random() * 80) : 1 + Math.floor(Math.random() * 4))
  }
}

/** 全局写锁此刻是否仍属于本进程（锁文件里的令牌与 ctx 上记的相同） */
export function holdsStateLock(ctx) {
  if (!ctx.stateLockToken) return false
  return inspectLockFile(ctx.p.stateLock)?.info?.token === ctx.stateLockToken
}

/** 写状态文件之前调用：锁已被接管（本进程持锁太久被判失效）就报错退出，什么都不写 */
export function assertStateLockHeld(ctx) {
  if (!holdsStateLock(ctx)) {
    throw conflict('state_lock_lost', '全局写锁已不属于本进程（持锁超过 30 秒被判失效，已由别的进程接管）：这次的改动没有写入，请重新执行这条命令')
  }
}

/** 释放全局写锁：只删令牌与自己相同的锁，别人已接管的锁不动 */
export function releaseStateLock(ctx) {
  const token = ctx.stateLockToken
  ctx.stateLockToken = null
  if (!token) return
  try {
    if (inspectLockFile(ctx.p.stateLock)?.info?.token === token) fs.rmSync(ctx.p.stateLock, { force: true })
  } catch {}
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

/**
 * .eng/ 里还有没有原来的状态（规格 §10、§12）：事件日志非空，或快照里记着事件（seq > 0）。
 * project.json 不见了而这里还有状态，是状态损坏、不是没初始化：init 必须拒绝，别的命令提示 recover / repair。
 * 事件日志读不了（不是“不存在”）也按有状态算——宁可拦下，也不新建一份把原来的盖掉。
 */
export function hasPriorState(ctx) {
  try {
    if (fs.statSync(ctx.p.events).size > 0) return true
  } catch (e) {
    if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') return true
  }
  try {
    const s = JSON.parse(fs.readFileSync(ctx.p.state, 'utf8'))
    if (s && typeof s === 'object' && Number.isInteger(s.seq) && s.seq > 0) return true
  } catch {}
  return false
}

/** project.json 不见了、原来的状态还在时的错误（退出码 3，错误码 project_missing）：指向 recover / repair，明确不要 init */
export function projectLostError(lead = '') {
  return new EngError('project_missing', `${lead}.eng/project.json 不见了，但 .eng/ 里原来的状态（事件日志或快照）还在：这是状态损坏，不是没初始化。不要运行 init（会新建一份，丢掉原来的阶段、基线与备份配置，事后未必看得出来）。运行 recover 或 repair，从 Git 或检查点取回；取不回时按 repair 给出的手工步骤处理。`, 3)
}

export function ensureInitialized(ctx) {
  if (fs.existsSync(ctx.p.project)) return
  // project.json 丢了、原来的状态还在：这是状态损坏，不是没初始化。重新 init 会新建一份，丢掉原来的阶段、基线与备份配置
  if (hasPriorState(ctx)) {
    if (ctx.allowMissingProject) return // recover 要照常生成报告
    throw projectLostError()
  }
  throw new EngError('project_missing', `这里还没有初始化工程状态（找不到 ${path.relative(process.cwd(), ctx.p.project) || ctx.p.project}）。先运行 init。`, 1)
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
        // 自愈只是顺手把快照写回；锁已被接管就不写（快照可以随时重建）
        if ((d2.snapshotProblem || d2.behind > 0) && holdsStateLock(ctx)) {
          if (d2.snapshotProblem) quarantine(ctx, ctx.p.state, d2.snapshotProblem)
          writeAtomic(ctx.p.state, pretty(d2.state))
        }
        return d2.state
      }
    } finally {
      releaseStateLock(ctx)
    }
  }
  return d.state
}

/**
 * 读改写。fn(state, emit, ts, tx) 里用 emit(type, data) 产生事件；事件立即作用到 state 上。
 * fn 抛错则什么都不落盘。持锁期间不要做耗时操作。
 * tx.onCommit(cb)：登记一个回调，在事件追加、快照写好之后、释放全局写锁之前执行——
 * 任务锁文件的创建、续期、删除放在这里，与对应的事件在同一个临界区（规格 §5）。
 */
export function mutate(ctx, fn) {
  ensureInitialized(ctx)
  acquireStateLock(ctx)
  try {
    let ev = readEvents(ctx)
    if (ev.broken) throw corrupted(ev.broken)
    if (ev.tornTail) {
      assertStateLockHeld(ctx)
      quarantine(ctx, ctx.p.events, 'torn-tail')
      fs.truncateSync(ctx.p.events, ev.tornAt)
      warn(ctx, '事件日志末尾的半行已截掉（原文件已复制到 .eng/quarantine/）')
      ev = readEvents(ctx)
    }
    const d = deriveState(ctx, ev.events)
    if (d.snapshotProblem) quarantine(ctx, ctx.p.state, d.snapshotProblem)
    const state = d.state
    const pending = []
    const commits = []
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
    const tx = { onCommit: (cb) => commits.push(cb) }
    const result = fn(state, emit, ts, tx)
    const writeSnapshot = pending.length || d.snapshotProblem || d.behind > 0
    // 追加之前再核对一次：锁还是不是自己的（持锁太久会被别的进程判失效接管）
    if (writeSnapshot || commits.length) assertStateLockHeld(ctx)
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
    if (writeSnapshot) writeAtomic(ctx.p.state, pretty(state))
    for (const cb of commits) cb()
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
  // project.json 丢了、原来的状态还在：拒绝（规格 §12）。新建一份会静默丢掉原来的阶段、基线与备份配置，
  // 还会追加第二条 project.init 事件
  if (hasPriorState(ctx)) throw projectLostError('拒绝初始化：')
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
