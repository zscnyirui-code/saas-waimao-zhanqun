// 纯函数：事件 → 状态。state.json 只能由这里重放事件得到；不读时钟、不读文件、不做任何副作用。
export const ACTIVE = new Set(['in_progress', 'under_review', 'testing'])
export const DONE = new Set(['passed', 'completed'])
export const STATUSES = ['pending', 'ready', 'in_progress', 'interrupted', 'under_review', 'testing', 'failed', 'blocked', 'passed', 'completed']
export const TRANSITIONS = {
  pending: ['ready', 'blocked'],
  ready: ['in_progress', 'blocked', 'pending'],
  in_progress: ['under_review', 'testing', 'interrupted', 'failed', 'blocked', 'ready'],
  interrupted: ['in_progress', 'ready', 'blocked', 'failed'],
  under_review: ['testing', 'in_progress', 'failed', 'interrupted'],
  testing: ['passed', 'failed', 'in_progress', 'interrupted'],
  failed: ['in_progress', 'ready', 'blocked'],
  blocked: ['ready', 'pending'],
  passed: ['completed', 'in_progress'],
  completed: ['in_progress'],
}
export const PRIORITIES = ['P0', 'P1', 'P2', 'P3']
export const KINDS = ['infra', 'freeze', 'module', 'chain', 'feature', 'fix', 'review', 'ops']
export const REQ_STATUSES = ['planned', 'in_progress', 'implemented', 'verified', 'accepted', 'blocked', 'deferred', 'dropped']
export const FIGMA_KINDS = { file: 'files', page: 'pages', component: 'components', token_set: 'token_sets' }

export function initialState() {
  return {
    schema: 1,
    seq: 0,
    head: '0'.repeat(64),
    tasks: {},
    agents: {},
    requirements: {},
    blockers: {},
    tests: {},
    checkpoints: {},
    figma: { files: {}, pages: {}, components: {}, token_sets: {} },
    db: {},
    env: {},
    backups: {},
    counters: { TR: 0, CP: 0, BK: 0, B: 0 },
  }
}

/** 只取对象自己的属性：ID 是 constructor、toString 之类的名字时不能命中 Object.prototype */
const own = (obj, key) => (obj != null && key != null && Object.hasOwn(obj, key) ? obj[key] : undefined)

export const depsSatisfied = (state, task) => task.deps.every((d) => DONE.has(own(state.tasks, d)?.status))

/**
 * rid 是不是任务 t 当前有效的通过证据（规格 §4.1 规则 2）：记录存在、属于 t（TestRun.task 等于 t.id）、
 * result=pass、记录时间不早于 t 最近一次进入 in_progress 的时间。
 */
export function isValidPassEvidence(state, t, rid) {
  const r = own(state.tests, rid)
  return !!r && r.task === t.id && r.result === 'pass' && (!t.in_progress_since || r.recorded_at >= t.in_progress_since)
}

/** 自动就绪：依赖全部通过的 pending → ready；依赖不满足的 ready → pending */
function recomputeReadiness(state, ts) {
  let changed = true
  while (changed) {
    changed = false
    for (const t of Object.values(state.tasks)) {
      if (t.status === 'pending' && depsSatisfied(state, t)) {
        t.status = 'ready'
        t.updated_at = ts
        changed = true
      } else if (t.status === 'ready' && !depsSatisfied(state, t)) {
        t.status = 'pending'
        t.updated_at = ts
        changed = true
      }
    }
  }
}

function setStatus(task, to, ts, d = {}) {
  const from = task.status
  task.status = to
  task.updated_at = ts
  if (d.reason !== undefined) task.status_reason = d.reason
  else if (to !== from) delete task.status_reason
  if (to === 'in_progress' && from !== 'in_progress') {
    // 每次进入 in_progress 都算一次尝试，并重置证据窗口：返工之前的测试记录不能再当通过的证据
    task.attempts = (task.attempts || 0) + 1
    task.in_progress_since = ts
  }
  if (d.agent) task.claimed_by = d.agent
  if (!ACTIVE.has(to)) {
    if (task.claimed_by) task.last_claimed_by = task.claimed_by
    delete task.claimed_by
  }
  if (to === 'passed') task.passed_at = ts
  if (to === 'completed') task.completed_at = ts
  if (d.checkpoint) task.checkpoint = d.checkpoint
  if (DONE.has(from) && to === 'in_progress') {
    delete task.checkpoint
    delete task.passed_at
    delete task.completed_at
  }
}

export function applyEvent(state, ev) {
  const d = ev.data || {}
  const ts = ev.ts
  switch (ev.type) {
    case 'task.added': {
      state.tasks[d.id] = {
        id: d.id, title: d.title, kind: d.kind || 'feature', priority: d.priority || 'P2', status: 'pending',
        // 数组复制一份：状态不能与事件对象共用数组，否则后续的 push 会改到事件，同一批事件重放第二次就不一样了
        deps: [...(d.deps || [])], module: d.module, line: d.line, fps: [...(d.fps || [])], accept: d.accept, parent: d.parent,
        created_at: ts, updated_at: ts, attempts: 0, notes: [], evidence: [],
      }
      break
    }
    case 'task.status': {
      const t = own(state.tasks, d.id)
      if (!t) break
      setStatus(t, d.to, ts, d)
      if (d.forced) t.last_forced = { at: ts, to: d.to, reason: d.reason }
      if (d.evidence && !t.evidence.includes(d.evidence)) t.evidence.push(d.evidence)
      break
    }
    case 'task.claimed': {
      const t = own(state.tasks, d.id)
      if (!t) break
      setStatus(t, 'in_progress', ts, { agent: d.agent })
      break
    }
    case 'task.interrupted': {
      const t = own(state.tasks, d.id)
      if (!t) break
      setStatus(t, 'interrupted', ts, { reason: d.reason })
      break
    }
    case 'task.noted': {
      const t = own(state.tasks, d.id)
      if (!t) break
      t.notes.push({ ts, actor: ev.actor, text: d.text })
      if (t.notes.length > 20) t.notes.splice(0, t.notes.length - 20)
      t.updated_at = ts
      break
    }
    case 'task.dep_added': {
      const t = own(state.tasks, d.id)
      if (t && !t.deps.includes(d.dep)) t.deps = [...t.deps, d.dep]
      break
    }
    case 'task.dep_removed': {
      const t = own(state.tasks, d.id)
      if (t) t.deps = t.deps.filter((x) => x !== d.dep)
      break
    }
    case 'task.patched': {
      const t = own(state.tasks, d.id)
      if (t) Object.assign(t, d.patch, { updated_at: ts })
      break
    }
    case 'agent.registered': {
      const prev = own(state.agents, d.id)
      state.agents[d.id] = {
        id: d.id, role: d.role, task: d.task, session: ev.session, boot: d.boot, branch: d.branch, worktree: d.worktree,
        files: d.files || [], expects: d.expects, accept: d.accept, status: 'active',
        registered_at: prev?.registered_at || ts, heartbeat_at: ts,
      }
      const t = own(state.tasks, d.task)
      if (t && (d.branch || d.worktree)) {
        if (d.branch) t.branch = d.branch
        if (d.worktree) t.worktree = d.worktree
      }
      break
    }
    case 'agent.heartbeat': {
      const a = own(state.agents, d.id)
      if (a) {
        a.heartbeat_at = ts
        if (d.note) a.last_note = d.note
      }
      break
    }
    case 'agent.finished': {
      const a = own(state.agents, d.id)
      if (a) {
        a.status = d.result
        a.finished_at = ts
        if (d.summary !== undefined) a.summary = d.summary
      }
      break
    }
    case 'test.recorded': {
      const r = d.run
      state.tests[r.id] = { ...r, recorded_at: ts }
      state.counters.TR = Math.max(state.counters.TR, Number(r.id.slice(3)))
      const t = own(state.tasks, r.task)
      if (t && !t.evidence.includes(r.id)) t.evidence.push(r.id)
      break
    }
    case 'req.imported': {
      for (const u of d.upserts || []) {
        const prev = own(state.requirements, u.id)
        if (prev) Object.assign(prev, { title: u.title, module: u.module, module_name: u.module_name, domain: u.domain, line: u.line, release: u.release, this_round: u.this_round, updated_at: ts })
        else state.requirements[u.id] = { ...u, status: u.this_round ? 'planned' : 'deferred', code: [], tests: [], evidence: [], updated_at: ts }
      }
      break
    }
    case 'req.updated': {
      const r = own(state.requirements, d.id)
      if (!r) break
      if (d.status) r.status = d.status
      if (d.task !== undefined) r.task = d.task
      if (d.note !== undefined) r.note = d.note
      for (const k of ['code', 'tests', 'evidence']) for (const v of d[k] || []) if (!r[k].includes(v)) r[k].push(v)
      r.updated_at = ts
      break
    }
    case 'blocker.added': {
      state.blockers[d.id] = { id: d.id, title: d.title, kind: d.kind, detail: d.detail, needs: d.needs, affects: d.affects || [], status: 'open', opened_at: ts }
      const m = /^B-(\d+)$/.exec(d.id)
      if (m) state.counters.B = Math.max(state.counters.B, Number(m[1]))
      break
    }
    case 'blocker.resolved': {
      const b = own(state.blockers, d.id)
      if (b) Object.assign(b, { status: 'resolved', resolved_at: ts, resolution: d.resolution })
      break
    }
    case 'checkpoint.saved': {
      state.checkpoints[d.id] = { id: d.id, saved_at: ts, note: d.note, trigger: d.trigger, task: d.task ?? null, sha256: d.sha256, commit_requested: !!d.commit_requested, wip_requested: !!d.wip_requested, write_error: d.write_error ?? null, seq: ev.seq }
      state.counters.CP = Math.max(state.counters.CP, Number(d.id.slice(3)))
      break
    }
    case 'checkpoint.updated': {
      const c = own(state.checkpoints, d.id)
      if (c) Object.assign(c, { sha256: d.sha256, write_error: d.write_error ?? null, commit_requested: d.commit_requested ?? c.commit_requested, wip_requested: d.wip_requested ?? c.wip_requested })
      break
    }
    case 'db.set': {
      Object.assign(state.db, d.patch, { updated_at: ts })
      break
    }
    case 'figma.upserted': {
      const bucket = state.figma[FIGMA_KINDS[d.kind]]
      if (bucket) bucket[d.id] = { ...(own(bucket, d.id) || {}), ...d.obj, id: d.id, updated_at: ts }
      break
    }
    case 'figma.removed': {
      const bucket = state.figma[FIGMA_KINDS[d.kind]]
      if (bucket) delete bucket[d.id]
      break
    }
    case 'env.snapshot': {
      state.env = { ...d.env, taken_at: ts }
      break
    }
    case 'backup.created': {
      state.backups[d.record.id] = { ...d.record }
      state.counters.BK += 1
      break
    }
    case 'backup.pruned': {
      for (const id of d.ids || []) delete state.backups[id]
      break
    }
    default:
      // project.*、lock.*、repair.*、session.* 等只留痕、不改状态
      break
  }
  recomputeReadiness(state, ts)
  state.seq = ev.seq
  state.head = ev.hash
  return state
}

export function replay(events, from = initialState()) {
  let s = from
  for (const ev of events) s = applyEvent(s, ev)
  return s
}
