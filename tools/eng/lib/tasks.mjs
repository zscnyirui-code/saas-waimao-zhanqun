// 任务、任务锁、Agent。互斥由全局写锁保证；任务锁文件是“谁还活着”的凭据。
// 任务锁文件的创建、续期、删除一律在全局写锁之内做，并与对应的事件在同一个临界区（mutate 的 tx.onCommit）；
// 删锁只删持有者本人的那一把（规格 §5）。
import fs from 'node:fs'
import path from 'node:path'
import { byPriority } from './checkpoint.mjs'
import { ACTIVE, depsSatisfied, isValidPassEvidence, KINDS, PRIORITIES, STATUSES, TRANSITIONS } from './reducer.mjs'
import { acquireStateLock, holdsStateLock, loadState, mutate, releaseStateLock, writeAtomic } from './store.mjs'
import { assertId, bootId, conflict, csv, fail, getOwn, intOpt, nowIso, reqOpt, sameBoot, usage } from './util.mjs'

const DEFAULT_TTL = 1800
export const lockFile = (ctx, id) => path.join(ctx.p.locks, `task-${id}.lock`)

export function readLock(ctx, id) {
  try {
    return JSON.parse(fs.readFileSync(lockFile(ctx, id), 'utf8'))
  } catch {
    return null
  }
}
export function lockIsLive(lock) {
  if (!lock) return false
  const age = (Date.parse(nowIso()) - Date.parse(lock.heartbeat_at)) / 1000
  return Number.isFinite(age) && age <= (lock.ttl_sec ?? DEFAULT_TTL) && sameBoot(lock.boot, bootId())
}
/** 该 Agent 登记时的会话（agent register 记下的 Agent.session）；没登记过返回 null */
function registeredSession(state, agent) {
  const a = state && agent ? getOwn(state.agents, agent) : null
  return a && typeof a.session === 'string' && a.session ? a.session : null
}

/**
 * 写任务锁（只在全局写锁之内调用）。
 * 锁里的 session 是“持有者在哪个会话里跑”：§5 的按会话续期与 recover 的“本会话持有不判失效”只认它，
 * 所以只能由持有者那一侧的命令来定（规格 §5）：
 * - take=true：认领——task claim（含同一 Agent 重复认领续期、--steal 接手）、task set 从非进行中进入进行中。
 *   执行命令的就是持有者，记当前会话；
 * - take=false（默认）：别人也可能执行的操作——进行中三态互转、agent heartbeat、按会话续期。持有者没变就沿用锁里
 *   原来的会话，只续心跳；锁文件丢了要重建时，用该 Agent 登记时的会话，没登记过才记当前会话。
 * acquired_at 只在持有者没变时沿用；ttl 依次取参数、原锁的 ttl、默认值。
 */
function writeLock(ctx, id, agent, ttl, prev, { take = false, state = null } = {}) {
  const ts = nowIso()
  const kept = !!prev && prev.agent === agent
  const session = take ? ctx.session : (kept && typeof prev.session === 'string' && prev.session) || registeredSession(state, agent) || ctx.session
  const lock = { task: id, agent, session, boot: bootId(), acquired_at: kept && prev.acquired_at ? prev.acquired_at : ts, heartbeat_at: ts, ttl_sec: ttl ?? prev?.ttl_sec ?? DEFAULT_TTL }
  writeAtomic(lockFile(ctx, id), JSON.stringify(lock, null, 2))
  return lock
}
/** 无条件删任务锁（只在全局写锁之内调用） */
export function removeLock(ctx, id) {
  fs.rmSync(lockFile(ctx, id), { force: true })
}
/**
 * 删任务锁，但只删 holder 持有的那一把：锁文件已归别的 Agent 时不动它。
 * holder 为空（状态里没有记录持有者）时，有锁就删；锁文件读不出内容也删（它不属于任何人）。只在全局写锁之内调用。
 */
export function removeLockOf(ctx, id, holder) {
  const cur = readLock(ctx, id)
  if (cur && holder && cur.agent !== holder) return false
  removeLock(ctx, id)
  return true
}

/** 是不是“本会话、本次开机”写下的锁：这样的锁由本会话的命令自动续期，recover 不判它失效（规格 §5、§11） */
export function isOwnSessionLock(ctx, lock) {
  return !!lock && !!ctx.session && ctx.session !== 'nosession' && lock.session === ctx.session && sameBoot(lock.boot, bootId())
}

/** .eng/locks 下的任务锁 [{id, lock}]：id 取自文件名；不是普通文件的不读（免得卡在 FIFO 之类上），读不出内容的跳过 */
function lockEntries(ctx) {
  let names
  try {
    names = fs.readdirSync(ctx.p.locks)
  } catch {
    return []
  }
  const out = []
  for (const n of names) {
    if (!/^task-.+\.lock$/.test(n)) continue
    try {
      if (!fs.lstatSync(path.join(ctx.p.locks, n)).isFile()) continue
    } catch {
      continue
    }
    const id = n.slice(5, -5)
    const lock = readLock(ctx, id)
    if (lock && typeof lock === 'object') out.push({ id, lock })
  }
  return out
}
export function listLocks(ctx) {
  return lockEntries(ctx).map((e) => e.lock)
}

/**
 * 按会话自动续期（规格 §5）：锁文件里的会话等于当前会话、且是这次开机写下的任务锁，把心跳续到现在——
 * 即使已经过了有效期。只改锁文件，不写事件、不改任务。cli 在每条命令执行时调用（含会话 Hook 调用的命令）。
 * 在全局写锁之内做；waitMs 内拿不到全局写锁就跳过，下一条命令再续。返回续上的任务 ID。
 */
export function renewSessionLocks(ctx, { waitMs = 2000 } = {}) {
  if (!ctx.session || ctx.session === 'nosession') return []
  const due = () => {
    const now = nowIso()
    return lockEntries(ctx).filter(({ lock }) => isOwnSessionLock(ctx, lock) && lock.heartbeat_at !== now)
  }
  if (due().length === 0) return []
  const held = !!ctx.stateLockToken
  if (!held && !acquireStateLock(ctx, { waitMs, optional: true })) return []
  try {
    if (!holdsStateLock(ctx)) return []
    const renewed = []
    for (const { id, lock } of due()) {
      writeLock(ctx, id, lock.agent, lock.ttl_sec, lock)
      renewed.push(id)
    }
    return renewed
  } finally {
    if (!held) releaseStateLock(ctx)
  }
}

const need = (state, id) => {
  assertId(id, '任务 ID')
  const t = getOwn(state.tasks, id)
  if (!t) throw fail('not_found', `任务不存在：${id}`)
  return t
}

function hasCycle(state, id, dep) {
  // 加上 id → dep 之后，从 dep 出发能不能走回 id
  const seen = new Set()
  const stack = [dep]
  while (stack.length) {
    const cur = stack.pop()
    if (cur === id) return true
    if (seen.has(cur)) continue
    seen.add(cur)
    for (const d of getOwn(state.tasks, cur)?.deps || []) stack.push(d)
  }
  return false
}

export function taskAdd(ctx, o) {
  const id = assertId(reqOpt(o, 'id'), '任务 ID')
  const title = reqOpt(o, 'title')
  const kind = o.kind ?? 'feature'
  const priority = o.priority ?? 'P2'
  if (!KINDS.includes(kind)) throw usage(`--kind 只能是 ${KINDS.join(' | ')}`)
  if (!PRIORITIES.includes(priority)) throw usage(`--priority 只能是 ${PRIORITIES.join(' | ')}`)
  const deps = csv(o.deps).map((d) => assertId(d, '依赖 ID'))
  return mutate(ctx, (state, emit) => {
    if (getOwn(state.tasks, id)) throw conflict('exists', `任务已存在：${id}`)
    for (const d of deps) {
      if (d === id) throw conflict('dep_cycle', '任务不能依赖自己')
      if (!getOwn(state.tasks, d)) throw fail('dep_unknown', `依赖的任务不存在：${d}`)
    }
    if (o.parent) {
      assertId(o.parent, '父任务 ID')
      if (!getOwn(state.tasks, o.parent)) throw fail('not_found', `父任务不存在：${o.parent}`)
    }
    emit('task.added', { id, title, kind, priority, deps, module: o.module, line: o.line !== undefined ? Number(o.line) : undefined, fps: csv(o.fps), accept: o.accept, parent: o.parent })
    return { task: state.tasks[id] }
  })
}

export function taskList(ctx, o) {
  const state = loadState(ctx)
  const statuses = csv(o.status)
  for (const s of statuses) if (!STATUSES.includes(s)) throw usage(`未知状态：${s}`)
  let tasks = Object.values(state.tasks)
  if (statuses.length) tasks = tasks.filter((t) => statuses.includes(t.status))
  if (o.kind) tasks = tasks.filter((t) => t.kind === o.kind)
  if (o.module) tasks = tasks.filter((t) => t.module === o.module)
  return { tasks: tasks.sort((a, b) => (a.id < b.id ? -1 : 1)) }
}

export function taskShow(ctx, id) {
  const state = loadState(ctx)
  return { task: need(state, id), lock: readLock(ctx, id) }
}

export function taskSet(ctx, id, o) {
  const to = reqOpt(o, 'status')
  if (!STATUSES.includes(to)) throw usage(`--status 只能是 ${STATUSES.join(' | ')}`)
  const force = !!o.force
  if (force && (!o.reason || o.reason === true)) throw usage('--force 必须同时给出 --reason', 'reason_required')
  return mutate(ctx, (state, emit, _ts, tx) => {
    const t = need(state, id)
    const from = t.status
    const holder = t.claimed_by ?? null // 流转之前的持有者：离开进行中时只删它的锁
    const data = { id, to }
    if (o.reason && o.reason !== true) data.reason = o.reason
    if (!force) {
      if (!TRANSITIONS[from].includes(to)) throw conflict('invalid_transition', `不允许从 ${from} 流转到 ${to}`)
      if ((from === 'passed' || from === 'completed') && to === 'in_progress' && !data.reason) throw usage('重新打开已通过的任务必须给出 --reason', 'reason_required')
      if (to === 'ready' && !depsSatisfied(state, t)) throw conflict('invalid_transition', '依赖还没有全部通过，不能设为 ready')
    } else data.forced = true
    if (o.evidence) {
      assertId(o.evidence, '证据 ID')
      const r = getOwn(state.tests, o.evidence)
      if (!r) throw fail('not_found', `测试记录不存在：${o.evidence}`)
      // 证据只能是本任务自己的测试记录（规格 §4.1 规则 2）；--force 也不能把别的任务的记录挂上来
      if (r.task !== id) throw conflict('evidence_mismatch', `测试记录 ${o.evidence} 属于任务 ${r.task ?? '（未知）'}，不是 ${id}：证据只能用本任务自己的测试记录`)
      data.evidence = o.evidence
    }
    if (to === 'passed' && !force) {
      // 显式给了 --evidence：这一条本身必须是有效的通过证据；没给：任务名下有一条有效的就行
      const ok = data.evidence ? isValidPassEvidence(state, t, data.evidence) : (t.evidence || []).some((rid) => isValidPassEvidence(state, t, rid))
      if (!ok) throw conflict('evidence_required', '标为 passed 需要一条本任务自己的通过记录，且记录时间不早于任务最近一次进入 in_progress')
    }
    if (to === 'completed') {
      let cp = o.checkpoint
      if (cp) {
        assertId(cp, '检查点 ID')
        if (!getOwn(state.checkpoints, cp)) {
          if (!force) throw conflict('checkpoint_required', `检查点不存在：${cp}`)
          cp = undefined
        }
      } else if (!force) {
        const since = t.passed_at || ''
        const cand = Object.values(state.checkpoints).filter((c) => c.saved_at >= since).sort((a, b) => (a.id < b.id ? 1 : -1))[0]
        if (!cand) throw conflict('checkpoint_required', '标为 completed 需要一个在任务通过之后保存的检查点（用 --checkpoint 指定，或先保存一个）')
        cp = cand.id
      }
      if (cp) data.checkpoint = cp
    }
    if (to === 'in_progress' && !ACTIVE.has(from)) data.agent = (o.agent && o.agent !== true ? assertId(o.agent, 'Agent ID') : null) || ctx.actor
    emit('task.status', data)
    const after = state.tasks[id]
    // 锁跟着状态走：进入进行中就有锁，离开就没有。与 task.status 事件在同一个临界区里完成
    if (ACTIVE.has(to)) {
      // 从非进行中进入进行中等于认领：新锁归新的持有者、记当前会话、重新计时（之前残留的锁文件不作数）。
      // 进行中三态互转谁都可能做（别的会话、终端里的手工命令）：持有者和它的会话都不变，只续心跳（§5）
      const take = !ACTIVE.has(from)
      tx.onCommit(() => {
        const prev = take ? null : readLock(ctx, id)
        writeLock(ctx, id, data.agent || prev?.agent || after.claimed_by || ctx.actor, undefined, prev, { take, state })
      })
    } else tx.onCommit(() => removeLockOf(ctx, id, holder))
    return { task: after }
  })
}

export function taskClaim(ctx, id, o) {
  const agent = assertId(reqOpt(o, 'agent'), 'Agent ID')
  const ttl = intOpt(o, 'ttl', DEFAULT_TTL)
  return mutate(ctx, (state, emit, _ts, tx) => {
    const t = need(state, id)
    const lock = readLock(ctx, id)
    if (ACTIVE.has(t.status)) {
      // 同一个 Agent 重复认领等于续期（幂等）；锁文件丢了而任务仍记在它名下，也直接重建锁。
      // 认领是持有者本人在当前会话里声明“我在这里”，锁的会话记为当前会话（换了会话的持有者靠它把锁接回来，§5）
      if ((lock && lock.agent === agent) || (!lock && t.claimed_by === agent)) {
        const out = { task: t, lock: null, renewed: true }
        tx.onCommit(() => {
          out.lock = writeLock(ctx, id, agent, ttl, lock, { take: true })
        })
        return out
      }
      if (lock && lockIsLive(lock)) throw conflict('locked', `任务 ${id} 正由 ${lock.agent} 持有（会话 ${lock.session}）`, { lock })
      if (!o.steal) throw conflict('stale_lock', `任务 ${id} 处于进行中，但持有者 ${lock?.agent ?? t.claimed_by ?? '未知'} 的锁已失效；确认它确实不在了再用 --steal 接管`, { lock })
      emit('task.interrupted', { id, prev_agent: lock?.agent ?? t.claimed_by ?? null, reason: 'stale_lock' })
    } else if (!['ready', 'interrupted', 'failed'].includes(t.status)) {
      throw conflict('invalid_transition', `任务 ${id} 当前是 ${t.status}，不能认领（需要 ready、interrupted 或 failed）`)
    }
    if (!depsSatisfied(state, state.tasks[id])) throw conflict('invalid_transition', `任务 ${id} 的依赖还没有全部通过`)
    emit('task.claimed', { id, agent, ttl })
    const out = { task: state.tasks[id], lock: null, renewed: false }
    tx.onCommit(() => {
      out.lock = writeLock(ctx, id, agent, ttl, null, { take: true })
    })
    return out
  })
}

export function taskRelease(ctx, id, o) {
  const agent = assertId(reqOpt(o, 'agent'), 'Agent ID')
  const to = o.to ?? 'interrupted'
  if (!['ready', 'interrupted'].includes(to)) throw usage('--to 只能是 ready 或 interrupted')
  return mutate(ctx, (state, emit, _ts, tx) => {
    const t = need(state, id)
    if (!ACTIVE.has(t.status)) throw conflict('invalid_transition', `任务 ${id} 不在进行中（当前 ${t.status}）`)
    if (t.claimed_by && t.claimed_by !== agent) throw conflict('locked', `任务 ${id} 的持有者是 ${t.claimed_by}，不是 ${agent}`)
    if (to === 'interrupted') emit('task.interrupted', { id, prev_agent: agent, reason: o.reason && o.reason !== true ? o.reason : 'released' })
    else {
      // under_review / testing 不在“可直接回到 ready”的流转表里，释放属于显式操作，按强制流转留痕
      emit('task.status', { id, to: 'ready', reason: o.reason && o.reason !== true ? o.reason : 'released', forced: t.status !== 'in_progress' || undefined })
    }
    // 只删自己持有的那把锁：锁文件已归别的 Agent 时不动它
    tx.onCommit(() => removeLockOf(ctx, id, agent))
    return { task: state.tasks[id] }
  })
}

export function taskBlock(ctx, id, o) {
  const reason = reqOpt(o, 'reason')
  return mutate(ctx, (state, emit, _ts, tx) => {
    const t = need(state, id)
    if (t.status === 'passed' || t.status === 'completed') throw conflict('invalid_transition', '已通过的任务不能标为 blocked')
    const holder = t.claimed_by ?? null
    if (t.status !== 'blocked') emit('task.status', { id, to: 'blocked', reason, forced: !TRANSITIONS[t.status].includes('blocked') || undefined })
    tx.onCommit(() => removeLockOf(ctx, id, holder))
    return { task: state.tasks[id] }
  })
}

export function taskUnblock(ctx, id) {
  return mutate(ctx, (state, emit) => {
    const t = need(state, id)
    if (t.status !== 'blocked') throw conflict('invalid_transition', `任务 ${id} 不是 blocked（当前 ${t.status}）`)
    emit('task.status', { id, to: 'pending' })
    return { task: state.tasks[id] }
  })
}

export function taskNote(ctx, id, o) {
  const text = reqOpt(o, 'text')
  return mutate(ctx, (state, emit) => {
    need(state, id)
    emit('task.noted', { id, text })
    return { task: state.tasks[id] }
  })
}

export function taskDep(ctx, action, id, dep) {
  if (!['add', 'rm'].includes(action)) throw usage('用法：task dep add|rm <ID> <DEP>')
  if (!id || !dep) throw usage('用法：task dep add|rm <ID> <DEP>')
  assertId(dep, '依赖 ID')
  return mutate(ctx, (state, emit) => {
    const t = need(state, id)
    if (action === 'add') {
      if (!getOwn(state.tasks, dep)) throw fail('dep_unknown', `依赖的任务不存在：${dep}`)
      if (dep === id || hasCycle(state, id, dep)) throw conflict('dep_cycle', `加上 ${id} → ${dep} 会形成循环依赖`)
      if (!t.deps.includes(dep)) emit('task.dep_added', { id, dep })
    } else if (t.deps.includes(dep)) emit('task.dep_removed', { id, dep })
    return { task: state.tasks[id] }
  })
}

export function next(ctx, o) {
  const limit = intOpt(o, 'limit', 10)
  const state = loadState(ctx)
  const tasks = Object.values(state.tasks)
  const free = (t) => {
    const l = readLock(ctx, t.id)
    return !(l && lockIsLive(l))
  }
  return {
    ready: tasks.filter((t) => t.status === 'ready' && free(t)).sort(byPriority).slice(0, limit),
    resumable: tasks.filter((t) => t.status === 'interrupted' || t.status === 'failed').sort(byPriority).slice(0, limit),
  }
}

// ---------- Agent ----------
export function agentRegister(ctx, o) {
  const id = assertId(reqOpt(o, 'id'), 'Agent ID')
  const role = reqOpt(o, 'role')
  const task = assertId(reqOpt(o, 'task'), '任务 ID')
  return mutate(ctx, (state, emit) => {
    if (!getOwn(state.tasks, task)) throw fail('not_found', `任务不存在：${task}`)
    emit('agent.registered', { id, role, task, boot: bootId(), branch: o.branch, worktree: o.worktree, files: csv(o.files), expects: o.expects, accept: o.accept })
    return { agent: state.agents[id] }
  })
}

export function agentHeartbeat(ctx, o) {
  const id = assertId(reqOpt(o, 'id'), 'Agent ID')
  return mutate(ctx, (state, emit, _ts, tx) => {
    if (!getOwn(state.agents, id)) throw fail('not_found', `Agent 不存在：${id}`)
    emit('agent.heartbeat', { id, note: o.note && o.note !== true ? o.note : undefined })
    const out = { agent: state.agents[id], renewed: [] }
    tx.onCommit(() => {
      // 只续心跳：谁替这个 Agent 发心跳，锁的会话都还是持有者原来的会话（§5）
      for (const { id: task, lock } of lockEntries(ctx)) {
        if (lock.agent === id) {
          writeLock(ctx, task, id, lock.ttl_sec, lock)
          out.renewed.push(task)
        }
      }
    })
    return out
  })
}

export function agentFinish(ctx, o) {
  const id = assertId(reqOpt(o, 'id'), 'Agent ID')
  const result = reqOpt(o, 'result')
  if (!['done', 'failed', 'interrupted'].includes(result)) throw usage('--result 只能是 done | failed | interrupted')
  return mutate(ctx, (state, emit, _ts, tx) => {
    if (!getOwn(state.agents, id)) throw fail('not_found', `Agent 不存在：${id}`)
    const released = []
    if (result !== 'done') {
      for (const t of Object.values(state.tasks)) {
        if (ACTIVE.has(t.status) && t.claimed_by === id) {
          emit('task.interrupted', { id: t.id, prev_agent: id, reason: `agent_${result}` })
          released.push(t.id)
        }
      }
    }
    emit('agent.finished', { id, result, summary: o.summary && o.summary !== true ? o.summary : undefined })
    tx.onCommit(() => {
      for (const t of released) removeLockOf(ctx, t, id)
    })
    return { agent: state.agents[id], interrupted_tasks: released }
  })
}

export function agentList(ctx, o) {
  const state = loadState(ctx)
  let agents = Object.values(state.agents)
  if (o.active) agents = agents.filter((a) => a.status === 'active')
  return { agents: agents.sort((a, b) => (a.id < b.id ? -1 : 1)) }
}
