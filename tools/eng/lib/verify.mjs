// verify：状态文件自身是否完好（只读）。repair：修复状态文件。audit：状态记录与真实情况是否一致。
import fs from 'node:fs'
import path from 'node:path'
import { cpFile } from './checkpoint.mjs'
import { git, isRepo } from './git.mjs'
import { ACTIVE, DONE, replay } from './reducer.mjs'
import { acquireStateLock, eventHash, loadState, parseEvents, quarantine, readEvents, releaseStateLock, writeAtomic } from './store.mjs'
import { listLocks, readLock } from './tasks.mjs'
import { actorId, canonical, EngError, nowIso, pretty, sessionId, sha256, ZERO_HASH } from './util.mjs'

const manifestHash = (m) => {
  const { sha256: _omit, ...rest } = m
  return sha256(canonical(rest))
}

export function verify(ctx) {
  const problems = []
  const warnings = []
  if (!fs.existsSync(ctx.p.project)) problems.push({ code: 'project_missing', detail: '找不到 .eng/project.json' })
  const ev = readEvents(ctx)
  if (!ev.exists) problems.push({ code: 'events_missing', detail: '找不到 .eng/events.jsonl' })
  if (ev.tornTail) problems.push({ code: 'torn_tail', detail: '事件日志末尾有写到一半的半行' })
  if (ev.broken) problems.push({ code: ev.broken.code, detail: ev.broken.detail })
  const head = ev.events.length ? ev.events[ev.events.length - 1].hash : ZERO_HASH
  let derived = null
  if (ev.exists && !ev.broken) {
    derived = replay(ev.events)
    let snap = null
    let raw = null
    try {
      raw = fs.readFileSync(ctx.p.state, 'utf8')
    } catch (e) {
      if (e.code === 'ENOENT') problems.push({ code: 'state_missing', detail: '找不到 .eng/state.json' })
      else throw e
    }
    if (raw !== null) {
      try {
        snap = JSON.parse(raw)
        if (!snap || typeof snap !== 'object' || snap.schema !== 1 || typeof snap.seq !== 'number') throw new Error('shape')
      } catch {
        snap = null
        problems.push({ code: 'state_unparseable', detail: 'state.json 不是合法的状态快照' })
      }
    }
    if (snap) {
      if (snap.seq < ev.events.length && snap.head === (snap.seq === 0 ? ZERO_HASH : ev.events[snap.seq - 1]?.hash)) {
        const caught = replay(ev.events.slice(snap.seq), JSON.parse(JSON.stringify(snap)))
        if (canonical(caught) === canonical(derived)) warnings.push({ code: 'state_behind', detail: `快照落后 ${ev.events.length - snap.seq} 条事件，下次读状态时会自动补上` })
        else problems.push({ code: 'state_mismatch', detail: '快照补放后与事件重放的结果不一致' })
      } else if (canonical(snap) !== canonical(derived)) {
        problems.push({ code: 'state_mismatch', detail: '快照与事件重放的结果不一致' })
      }
    }
    for (const id of Object.keys(derived.checkpoints).sort()) {
      let m
      try {
        m = JSON.parse(fs.readFileSync(cpFile(ctx, id), 'utf8'))
      } catch (e) {
        problems.push({ code: e.code === 'ENOENT' ? 'checkpoint_file_missing' : 'checkpoint_hash_mismatch', detail: `${id}：${e.code === 'ENOENT' ? '清单文件不存在' : '清单文件无法解析'}` })
        continue
      }
      if (m.sha256 !== manifestHash(m)) problems.push({ code: 'checkpoint_hash_mismatch', detail: `${id}：清单内容与记录的 sha256 不一致` })
    }
  }
  return { ok: problems.length === 0, problems, warnings, events: ev.events.length, head }
}

function candidatesFor(ctx, fromFile) {
  const list = []
  const add = (source, text) => {
    if (typeof text !== 'string') return
    const p = parseEvents(text)
    // 候选必须整条链完好；末尾半行可以容忍（取完好的前缀）
    if (!p.broken) list.push({ source, events: p.events })
  }
  if (fromFile) {
    try { add(`file:${fromFile}`, fs.readFileSync(path.resolve(fromFile), 'utf8')) } catch {}
  }
  if (isRepo(ctx.root)) {
    const rel = path.relative(ctx.root, ctx.p.events).split(path.sep).join('/')
    const head = git(ctx.root, ['show', `HEAD:${rel}`])
    if (head.status === 0) add('git:HEAD', head.stdout)
    const tags = git(ctx.root, ['tag', '-l', 'cp/*', '--sort=-refname'])
    if (tags.status === 0) {
      for (const tag of tags.stdout.split('\n').filter(Boolean).slice(0, 5)) {
        const r = git(ctx.root, ['show', `${tag}:${rel}`])
        if (r.status === 0) add(`git:${tag}`, r.stdout)
      }
    }
  }
  return list
}

export function repair(ctx, o = {}) {
  if (!fs.existsSync(ctx.p.project)) throw new EngError('project_missing', '找不到 .eng/project.json，无从修复；如有备份请用 backup restore', 3)
  const actions = []
  let restoredFrom = null
  let lostAfter = null
  acquireStateLock(ctx)
  try {
    let ev = readEvents(ctx)
    if (ev.exists && ev.tornTail && !ev.broken) {
      quarantine(ctx, ctx.p.events, 'torn-tail')
      fs.truncateSync(ctx.p.events, ev.tornAt)
      actions.push('截掉了事件日志末尾的半行')
      ev = readEvents(ctx)
    }
    if (!ev.exists || ev.broken) {
      const prefix = ev.events
      const cands = candidatesFor(ctx, o.from && o.from !== true ? o.from : null)
      // 损坏文件自身完好的前缀也算一份副本，但空的不算：什么都恢复不出来不叫修好
      if (prefix.length > 0) cands.push({ source: 'damaged-file-prefix', events: prefix })
      cands.sort((a, b) => b.events.length - a.events.length)
      const best = cands[0]
      if (!best || best.events.length === 0) {
        throw new EngError('repair_failed', '事件日志损坏，且找不到任何完好的副本（Git 的 HEAD、cp/* 检查点标签里都没有，损坏文件也没有完好的前缀）。请用 repair --from <完好的 events.jsonl> 指定一份，例如从备份的 eng-state.tar.gz 里取。', 3)
      }
      if (ev.exists) {
        const q = quarantine(ctx, ctx.p.events, 'broken')
        actions.push(`损坏的事件日志已复制到 ${path.relative(ctx.root, q)}`)
      }
      const restored = best.events.slice()
      const prevHead = restored.length ? restored[restored.length - 1].hash : ZERO_HASH
      const body = {
        seq: restored.length + 1, ts: nowIso(), type: 'repair.restored', actor: actorId(ctx.opts), session: sessionId(),
        data: { restored_from: best.source, restored_seq: restored.length, lost_after_seq: restored.length, reason: ev.exists ? ev.broken.detail : '事件日志缺失' },
      }
      restored.push({ ...body, prev: prevHead, hash: eventHash(prevHead, body) })
      writeAtomic(ctx.p.events, `${restored.map((e) => JSON.stringify(e)).join('\n')}\n`)
      restoredFrom = best.source
      lostAfter = body.data.restored_seq
      actions.push(`从 ${best.source} 恢复了 ${body.data.restored_seq} 条事件；seq ${body.data.restored_seq} 之后的事件已丢失`)
      ev = readEvents(ctx)
    }
    const derived = replay(ev.events)
    let snapOk = false
    try {
      snapOk = canonical(JSON.parse(fs.readFileSync(ctx.p.state, 'utf8'))) === canonical(derived)
    } catch {}
    if (!snapOk) {
      if (fs.existsSync(ctx.p.state)) quarantine(ctx, ctx.p.state, 'rebuilt')
      writeAtomic(ctx.p.state, pretty(derived))
      actions.push('由事件重建了状态快照')
    }
  } finally {
    releaseStateLock(ctx)
  }
  const after = verify(ctx)
  const fatal = after.problems.filter((p) => ['events_missing', 'torn_tail', 'chain_broken', 'seq_gap', 'state_missing', 'state_unparseable', 'state_mismatch'].includes(p.code))
  if (fatal.length) throw new EngError('repair_failed', `修复后仍有问题：${fatal.map((p) => p.code).join('、')}`, 3)
  return { actions, restored_from: restoredFrom, lost_after_seq: lostAfter, remaining_problems: after.problems }
}

export function auditOf(ctx, state) {
  const problems = []
  const add = (code, subject, detail) => problems.push({ code, subject, detail })
  const tasks = state.tasks
  for (const t of Object.values(tasks)) {
    if (DONE.has(t.status)) {
      const ok = (t.evidence || []).some((id) => {
        const r = state.tests[id]
        return r && r.result === 'pass' && (!t.in_progress_since || r.recorded_at >= t.in_progress_since)
      })
      if (!ok) add('passed_without_evidence', t.id, `任务是 ${t.status}，但没有有效的通过记录`)
    }
    if (t.status === 'completed' && (!t.checkpoint || !fs.existsSync(cpFile(ctx, t.checkpoint)))) {
      add('completed_without_checkpoint', t.id, t.checkpoint ? `关联的检查点 ${t.checkpoint} 的清单文件不存在` : '没有关联检查点')
    }
    if (ACTIVE.has(t.status) && !readLock(ctx, t.id)) add('in_progress_without_lock', t.id, `任务是 ${t.status}，但没有任务锁`)
    for (const d of t.deps) if (!tasks[d]) add('dep_unknown', t.id, `依赖的任务不存在：${d}`)
  }
  // 依赖成环
  const color = {}
  const visit = (id, trail) => {
    if (color[id] === 2) return
    if (color[id] === 1) {
      add('dep_cycle', id, `循环依赖：${[...trail.slice(trail.indexOf(id)), id].join(' → ')}`)
      return
    }
    color[id] = 1
    for (const d of tasks[id]?.deps || []) if (tasks[d]) visit(d, [...trail, id])
    color[id] = 2
  }
  for (const id of Object.keys(tasks).sort()) visit(id, [])
  for (const l of listLocks(ctx)) {
    const t = tasks[l.task]
    if (!t || !ACTIVE.has(t.status)) add('lock_without_task', l.task, t ? `有任务锁，但任务是 ${t.status}` : '有任务锁，但任务不存在')
  }
  for (const a of Object.values(state.agents)) {
    if (a.status === 'active' && !(tasks[a.task] && ACTIVE.has(tasks[a.task].status))) add('agent_active_task_mismatch', a.id, `Agent 仍是 active，但它的任务 ${a.task} 不在进行中`)
  }
  for (const r of Object.values(state.tests)) {
    if (r.log && !fs.existsSync(path.join(ctx.p.eng, r.log))) add('evidence_log_missing', r.id, `日志文件不存在：.eng/${r.log}`)
  }
  for (const r of Object.values(state.requirements)) {
    for (const p of r.code || []) if (!fs.existsSync(path.resolve(ctx.root, p))) add('req_code_missing', r.id, `代码路径不存在：${p}`)
    for (const p of r.tests || []) if (!fs.existsSync(path.resolve(ctx.root, p))) add('req_test_missing', r.id, `测试路径不存在：${p}`)
    if ((r.status === 'verified' || r.status === 'accepted') && !(r.evidence || []).some((e) => state.tests[e]?.result === 'pass')) {
      add('req_verified_without_evidence', r.id, `需求是 ${r.status}，但没有通过的测试证据`)
    }
  }
  return { ok: problems.length === 0, problems }
}
export const audit = (ctx) => auditOf(ctx, loadState(ctx))
