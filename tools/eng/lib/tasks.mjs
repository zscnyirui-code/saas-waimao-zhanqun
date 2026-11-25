// 任务、任务锁、Agent。任务锁文件只是“谁还活着”的凭据；互斥由全局写锁保证。
import fs from 'node:fs'
import path from 'node:path'
import { byPriority } from './checkpoint.mjs'
import { ACTIVE, depsSatisfied, KINDS, PRIORITIES, STATUSES, TRANSITIONS } from './reducer.mjs'
import { loadState, mutate, writeAtomic } from './store.mjs'
import { assertId, bootId, conflict, csv, fail, intOpt, nowIso, reqOpt, sameBoot, usage } from './util.mjs'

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
function writeLock(ctx, id, agent, ttl, prev) {
  const ts = nowIso()
  const lock = { task: id, agent, session: ctx.session, boot: bootId(), acquired_at: prev?.agent === agent ? prev.acquired_at : ts, heartbeat_at: ts, ttl_sec: ttl ?? prev?.ttl_sec ?? DEFAULT_TTL }
  writeAtomic(lockFile(ctx, id), JSON.stringify(lock, null, 2))
  return lock
}
export function removeLock(ctx, id) {
  fs.rmSync(lockFile(ctx, id), { force: true })
}
export function listLocks(ctx) {
  try {
    return fs.readdirSync(ctx.p.locks).filter((n) => /^task-.+\.lock$/.test(n)).map((n) => readLock(ctx, n.slice(5, -5))).filter(Boolean)
  } catch {
    return []
  }
}

const need = (state, id) => {
  assertId(id, '任务 ID')
  const t = state.tasks[id]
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
    for (const d of state.tasks[cur]?.deps || []) stack.push(d)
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
    if (state.tasks[id]) throw conflict('exists', `任务已存在：${id}`)
    for (const d of deps) {
      if (d === id) throw conflict('dep_cycle', '任务不能依赖自己')
      if (!state.tasks[d]) throw fail('dep_unknown', `依赖的任务不存在：${d}`)
    }
    if (o.parent) {
      assertId(o.parent, '父任务 ID')
      if (!state.tasks[o.parent]) throw fail('not_found', `父任务不存在：${o.parent}`)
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

function passEvidence(state, t, explicit) {
  const ids = [...new Set([...(t.evidence || []), ...(explicit ? [explicit] : [])])]
  return ids.some((rid) => {
    const r = state.tests[rid]
    return r && r.result === 'pass' && (!t.in_progress_since || r.recorded_at >= t.in_progress_since)
  })
}

export function taskSet(ctx, id, o) {
  const to = reqOpt(o, 'status')
  if (!STATUSES.includes(to)) throw usage(`--status 只能是 ${STATUSES.join(' | ')}`)
  const force = !!o.force
  if (force && (!o.reason || o.reason === true)) throw usage('--force 必须同时给出 --reason', 'reason_required')
  const out = mutate(ctx, (state, emit) => {
    const t = need(state, id)
    const from = t.status
    const data = { id, to }
    if (o.reason && o.reason !== true) data.reason = o.reason
    if (!force) {
      if (!TRANSITIONS[from].includes(to)) throw conflict('invalid_transition', `不允许从 ${from} 流转到 ${to}`)
      if ((from === 'passed' || from === 'completed') && to === 'in_progress' && !data.reason) throw usage('重新打开已通过的任务必须给出 --reason', 'reason_required')
      if (to === 'ready' && !depsSatisfied(state, t)) throw conflict('invalid_transition', '依赖还没有全部通过，不能设为 ready')
    } else data.forced = true
    if (o.evidence) {
      assertId(o.evidence, '证据 ID')
      if (!state.tests[o.evidence]) throw fail('not_found', `测试记录不存在：${o.evidence}`)
      data.evidence = o.evidence
    }
    if (to === 'passed' && !force && !passEvidence(state, t, data.evidence)) {
      throw conflict('evidence_required', '标为 passed 需要一条通过的测试记录，且记录时间不早于任务最近一次进入 in_progress')
    }
    if (to === 'completed') {
      let cp = o.checkpoint
      if (cp) {
        assertId(cp, '检查点 ID')
        if (!state.checkpoints[cp]) {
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
    return { task: state.tasks[id], from, to, agent: data.agent }
  })
  // 锁跟着状态走：进入进行中就有锁，离开就没有
  if (ACTIVE.has(out.to)) {
    const prev = readLock(ctx, id)
    writeLock(ctx, id, out.agent || prev?.agent || out.task.claimed_by || ctx.actor, undefined, prev)
  } else removeLock(ctx, id)
  return { task: out.task }
}

export function taskClaim(ctx, id, o) {
  const agent = assertId(reqOpt(o, 'agent'), 'Agent ID')
  const ttl = intOpt(o, 'ttl', DEFAULT_TTL)
  return mutate(ctx, (state, emit) => {
    const t = need(state, id)
    const lock = readLock(ctx, id)
    if (ACTIVE.has(t.status)) {
      if (lock && lock.agent === agent) return { task: t, lock: writeLock(ctx, id, agent, ttl, lock), renewed: true }
      if (lock && lockIsLive(lock)) throw conflict('locked', `任务 ${id} 正由 ${lock.agent} 持有（会话 ${lock.session}）`, { lock })
      if (!o.steal) throw conflict('stale_lock', `任务 ${id} 处于进行中，但持有者 ${lock?.agent ?? t.claimed_by ?? '未知'} 的锁已失效；确认它确实不在了再用 --steal 接管`, { lock })
      emit('task.interrupted', { id, prev_agent: lock?.agent ?? t.claimed_by ?? null, reason: 'stale_lock' })
    } else if (!['ready', 'interrupted', 'failed'].includes(t.status)) {
      throw conflict('invalid_transition', `任务 ${id} 当前是 ${t.status}，不能认领（需要 ready、interrupted 或 failed）`)
    }
    if (!depsSatisfied(state, state.tasks[id])) throw conflict('invalid_transition', `任务 ${id} 的依赖还没有全部通过`)
    emit('task.claimed', { id, agent, ttl })
    return { task: state.tasks[id], lock: writeLock(ctx, id, agent, ttl, null), renewed: false }
  })
}

export function taskRelease(ctx, id, o) {
  const agent = assertId(reqOpt(o, 'agent'), 'Agent ID')
  const to = o.to ?? 'interrupted'
  if (!['ready', 'interrupted'].includes(to)) throw usage('--to 只能是 ready 或 interrupted')
  const out = mutate(ctx, (state, emit) => {
    const t = need(state, id)
    if (!ACTIVE.has(t.status)) throw conflict('invalid_transition', `任务 ${id} 不在进行中（当前 ${t.status}）`)
    if (t.claimed_by && t.claimed_by !== agent) throw conflict('locked', `任务 ${id} 的持有者是 ${t.claimed_by}，不是 ${agent}`)
    if (to === 'interrupted') emit('task.interrupted', { id, prev_agent: agent, reason: o.reason && o.reason !== true ? o.reason : 'released' })
    else {
      // under_review / testing 不在“可直接回到 ready”的流转表里，释放属于显式操作，按强制流转留痕
      emit('task.status', { id, to: 'ready', reason: o.reason && o.reason !== true ? o.reason : 'released', forced: t.status !== 'in_progress' || undefined })
    }
    return { task: state.tasks[id] }
  })
  removeLock(ctx, id)
  return out
}

export function taskBlock(ctx, id, o) {
  const reason = reqOpt(o, 'reason')
  const out = mutate(ctx, (state, emit) => {
    const t = need(state, id)
    if (t.status === 'passed' || t.status === 'completed') throw conflict('invalid_transition', '已通过的任务不能标为 blocked')
    if (t.status === 'blocked') return { task: t }
    emit('task.status', { id, to: 'blocked', reason, forced: !TRANSITIONS[t.status].includes('blocked') || undefined })
    return { task: state.tasks[id] }
  })
  removeLock(ctx, id)
  return out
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
      if (!state.tasks[dep]) throw fail('dep_unknown', `依赖的任务不存在：${dep}`)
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
    if (!state.tasks[task]) throw fail('not_found', `任务不存在：${task}`)
    emit('agent.registered', { id, role, task, boot: bootId(), branch: o.branch, worktree: o.worktree, files: csv(o.files), expects: o.expects, accept: o.accept })
    return { agent: state.agents[id] }
  })
}

export function agentHeartbeat(ctx, o) {
  const id = assertId(reqOpt(o, 'id'), 'Agent ID')
  return mutate(ctx, (state, emit) => {
    if (!state.agents[id]) throw fail('not_found', `Agent 不存在：${id}`)
    emit('agent.heartbeat', { id, note: o.note && o.note !== true ? o.note : undefined })
    const renewed = []
    for (const l of listLocks(ctx)) {
      if (l.agent === id) {
        writeLock(ctx, l.task, id, l.ttl_sec, l)
        renewed.push(l.task)
      }
    }
    return { agent: state.agents[id], renewed }
  })
}

export function agentFinish(ctx, o) {
  const id = assertId(reqOpt(o, 'id'), 'Agent ID')
  const result = reqOpt(o, 'result')
  if (!['done', 'failed', 'interrupted'].includes(result)) throw usage('--result 只能是 done | failed | interrupted')
  const released = []
  const out = mutate(ctx, (state, emit) => {
    if (!state.agents[id]) throw fail('not_found', `Agent 不存在：${id}`)
    if (result !== 'done') {
      for (const t of Object.values(state.tasks)) {
        if (ACTIVE.has(t.status) && t.claimed_by === id) {
          emit('task.interrupted', { id: t.id, prev_agent: id, reason: `agent_${result}` })
          released.push(t.id)
        }
      }
    }
    emit('agent.finished', { id, result, summary: o.summary && o.summary !== true ? o.summary : undefined })
    return { agent: state.agents[id], interrupted_tasks: released }
  })
  for (const t of released) removeLock(ctx, t)
  return out
}

export function agentList(ctx, o) {
  const state = loadState(ctx)
  let agents = Object.values(state.agents)
  if (o.active) agents = agents.filter((a) => a.status === 'active')
  return { agents: agents.sort((a, b) => (a.id < b.id ? -1 : 1)) }
}
