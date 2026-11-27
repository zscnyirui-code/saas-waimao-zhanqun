// verify：状态文件自身是否完好（只读）。repair：修复状态文件。audit：状态记录与真实情况是否一致。
import fs from 'node:fs'
import path from 'node:path'
import * as cpm from './checkpoint.mjs'
import { git, isRepo } from './git.mjs'
import { ACTIVE, DONE, isValidPassEvidence, replay } from './reducer.mjs'
import { acquireStateLock, assertStateLockHeld, eventHash, loadState, parseEvents, quarantine, readEvents, releaseStateLock, writeAtomic } from './store.mjs'
import { listLocks, readLock } from './tasks.mjs'
import { actorId, canonical, EngError, getOwn, nowIso, pretty, sessionId, sha256, ZERO_HASH } from './util.mjs'

/** 事件日志与快照的问题：repair 修不好就算状态损坏（退出码 3） */
export const STATE_FILE_CODES = ['events_missing', 'torn_tail', 'chain_broken', 'seq_gap', 'state_missing', 'state_unparseable', 'state_mismatch']
/** project.json 的问题：repair 能从 Git 取回（project_id 与事件日志对得上的版本）就取回，取不回给出手工步骤 */
export const PROJECT_CODES = ['project_missing', 'project_unparseable', 'project_mismatch']

const manifestHash = (m) => {
  const { sha256: _omit, ...rest } = m
  return sha256(canonical(rest))
}

/** project.json 的情况：{status:'ok', project} | {status:'missing'} | {status:'unparseable', reason} */
export function projectFileStatus(ctx) {
  let raw
  try {
    raw = fs.readFileSync(ctx.p.project, 'utf8')
  } catch (e) {
    return e.code === 'ENOENT' ? { status: 'missing' } : { status: 'unparseable', reason: e.message }
  }
  try {
    const j = JSON.parse(raw)
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { status: 'unparseable', reason: '内容不是 JSON 对象' }
    return { status: 'ok', project: j }
  } catch (e) {
    return { status: 'unparseable', reason: e.message }
  }
}

/** 项目的身份：事件日志第一条 project.init 事件记的 project_id（与它的 seq）；没有这条事件时返回 null */
export function projectIdentity(events) {
  const first = events.find((e) => e?.type === 'project.init')
  return first && typeof first.data?.project_id === 'string' ? { project_id: first.data.project_id, seq: first.seq } : null
}

/** project.json 与事件日志是不是同一个项目（§10）：有身份时 project_id 必须相同 */
const identityMismatch = (pj, ident) => pj.status === 'ok' && !!ident && pj.project.project_id !== ident.project_id

/** 一份检查点清单的问题：优先用 checkpoint.mjs 与 checkpoint verify 共用的核对（含事件里记录的 sha256、id 与文件名）；没有时只核对自身的哈希 */
function checkpointFileProblems(ctx, id, recorded) {
  if (typeof cpm.manifestProblems === 'function') return cpm.manifestProblems(ctx, id, { recorded }).problems
  let m
  try {
    m = JSON.parse(fs.readFileSync(cpm.cpFile(ctx, id), 'utf8'))
  } catch (e) {
    return [{ code: e.code === 'ENOENT' ? 'checkpoint_file_missing' : 'checkpoint_hash_mismatch', detail: `${id}：${e.code === 'ENOENT' ? '清单文件不存在' : '清单文件无法解析'}` }]
  }
  return m.sha256 === manifestHash(m) ? [] : [{ code: 'checkpoint_hash_mismatch', detail: `${id}：清单内容与记录的 sha256 不一致` }]
}

export function verify(ctx) {
  const problems = []
  const warnings = []
  const pj = projectFileStatus(ctx)
  const ev = readEvents(ctx)
  if (pj.status === 'missing') problems.push({ code: 'project_missing', detail: '找不到 .eng/project.json' })
  else if (pj.status === 'unparseable') problems.push({ code: 'project_unparseable', detail: `.eng/project.json 无法解析：${pj.reason}` })
  // 身份核对：project.json 被重新 init 或手工改错时，阶段、基线与备份配置可能已静默丢失（§10）
  const ident = projectIdentity(ev.events)
  if (identityMismatch(pj, ident)) {
    problems.push({ code: 'project_mismatch', detail: `.eng/project.json 的 project_id 是 ${JSON.stringify(pj.project.project_id ?? null)}，事件日志第一条 project.init（seq ${ident.seq}）记的是 ${JSON.stringify(ident.project_id)}：它多半是丢失后被重新 init 过或手工改错了，原来的阶段、基线与备份配置可能已丢失` })
  }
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
    for (const id of Object.keys(derived.checkpoints).sort()) problems.push(...checkpointFileProblems(ctx, id, derived.checkpoints[id]))
  }
  return { ok: problems.length === 0, problems, warnings, events: ev.events.length, head }
}

/** 事件日志的候选副本：--from 指定的文件、git HEAD、最近几个 cp/* 标签（repo=false 时不调 git） */
function eventCandidates(ctx, fromFile, repo) {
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
  if (repo) {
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

/**
 * project.json 的候选副本（按优先顺序）：git HEAD 里入库的那份，再是最近几个检查点（cp/* 标签、refs/eng/wip/*）里的。
 * 每份带上它的 project_id：用哪一份要等拿到锁、事件日志定下来之后按项目的身份筛（repair）。
 */
function projectCandidates(ctx, repo) {
  if (!repo) return []
  const rel = path.relative(ctx.root, ctx.p.project).split(path.sep).join('/')
  const out = []
  const add = (source, ref) => {
    const r = git(ctx.root, ['show', `${ref}:${rel}`])
    if (r.status !== 0) return
    try {
      const j = JSON.parse(r.stdout)
      if (j && typeof j === 'object' && !Array.isArray(j)) out.push({ source, text: r.stdout, project_id: typeof j.project_id === 'string' ? j.project_id : null })
    } catch {}
  }
  add('git:HEAD', 'HEAD')
  const tags = git(ctx.root, ['tag', '-l', 'cp/*', '--sort=-refname'])
  if (tags.status === 0) for (const tag of tags.stdout.split('\n').filter(Boolean).slice(0, 5)) add(`git:${tag}`, tag)
  const wips = git(ctx.root, ['for-each-ref', '--sort=-refname', '--count=5', '--format=%(refname)', 'refs/eng/wip/'])
  if (wips.status === 0) for (const ref of wips.stdout.split('\n').filter(Boolean)) add(`git:${ref}`, ref)
  return out
}

/** project.json 取不回时给人的手工步骤 */
export function projectManualSteps(code, repo) {
  if (code === 'project_mismatch') {
    return [
      '.eng/project.json 与事件日志对不上：它的 project_id 不是事件日志第一条 project.init 事件记的那个——多半是丢失后被重新 init 过，或手工改错了，原来的阶段、基线与备份配置可能已丢失；',
      repo ? 'Git 的 HEAD 与最近的检查点（cp/* 标签、refs/eng/wip/*）里也没有 project_id 对得上的版本。' : '这里不是 Git 仓库，没有入库的版本可取。',
      '不要运行 init。手工恢复：① 有备份时：backup restore <备份目录> --to <新目录>，把新目录里的 .eng/project.json 复制回 .eng/；',
      '② 没有备份时：把 project_id 与 name 改回第一条 project.init 事件记的值，再用 project set 补回阶段、基线、架构与备份配置；',
      '③ 之后运行 verify 确认。',
    ].join('')
  }
  const what = code === 'project_missing' ? '不见了' : '已损坏、无法解析'
  const where = repo ? 'Git 的 HEAD 与最近的检查点（cp/* 标签、refs/eng/wip/*）里都没有可用的版本（必须是合法的 JSON 对象，且 project_id 与事件日志第一条 project.init 事件记的相同）' : '这里不是 Git 仓库，没有入库的版本可取'
  return [
    `.eng/project.json ${what}，而且${where}。不要运行 init（它会新建一份，丢掉原来的阶段、基线与备份配置）。手工恢复：`,
    '① 有备份时：backup restore <备份目录> --to <新目录>，把新目录里的 .eng/project.json 复制回 .eng/；',
    '② 没有备份时：损坏的先看能不能手工修好；修不好就按 docs/engineering/ENG-STATE-SPEC.md §2 的格式手写一份（schema 为 1，project_id 与 name 见事件日志第一条 project.init 事件），再用 project set 补回阶段、基线、架构与备份配置；',
    '③ 之后运行 verify 确认。',
  ].join('')
}

export function repair(ctx, o = {}) {
  if (!fs.existsSync(ctx.p.eng)) throw new EngError('project_missing', '这里没有 .eng/ 目录，无从修复：还没初始化就先运行 init；原来有工程状态的，用 backup restore 从备份恢复。', 3)
  const fromFile = o.from && o.from !== true ? o.from : null
  // 0. 锁外准备：看清哪些文件坏了；要到 Git 里找副本的先在锁外找好（§3：调 git 属于长时间操作，不许持锁）
  const pre = readEvents(ctx)
  const needEvents = !pre.exists || !!pre.broken
  const pjPre = projectFileStatus(ctx)
  const needProject = pjPre.status !== 'ok' || identityMismatch(pjPre, projectIdentity(pre.events))
  const repo = needEvents || needProject ? isRepo(ctx.root) : false
  const eventCands = needEvents ? eventCandidates(ctx, fromFile, repo) : null
  // 事件日志要从副本恢复时，项目的身份要等恢复之后才定：project.json 的候选也先在锁外收集好，锁里再按身份筛
  const projCands = needProject || needEvents ? projectCandidates(ctx, repo) : []

  const actions = []
  let restoredFrom = null
  let lostAfter = null
  acquireStateLock(ctx)
  try {
    let ev = readEvents(ctx)
    if (ev.exists && ev.tornTail && !ev.broken) {
      assertStateLockHeld(ctx)
      quarantine(ctx, ctx.p.events, 'torn-tail')
      fs.truncateSync(ctx.p.events, ev.tornAt)
      actions.push('截掉了事件日志末尾的半行')
      ev = readEvents(ctx)
    }
    if (!ev.exists || ev.broken) {
      // 准备时还好、拿到锁时才坏（极少见）：锁里不调 git，只能用 --from 指定的文件与损坏文件自身的前缀
      const cands = eventCands ? eventCands.slice() : eventCandidates(ctx, fromFile, false)
      // 损坏文件自身完好的前缀也算一份副本，但空的不算：什么都恢复不出来不叫修好
      if (ev.events.length > 0) cands.push({ source: 'damaged-file-prefix', events: ev.events })
      cands.sort((a, b) => b.events.length - a.events.length)
      const best = cands[0]
      if (!best || best.events.length === 0) {
        throw new EngError('repair_failed', '事件日志损坏，且找不到任何完好的副本（Git 的 HEAD、cp/* 检查点标签里都没有，损坏文件也没有完好的前缀）。请用 repair --from <完好的 events.jsonl> 指定一份，例如从备份的 eng-state.tar.gz 里取。', 3)
      }
      assertStateLockHeld(ctx)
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
      assertStateLockHeld(ctx)
      if (fs.existsSync(ctx.p.state)) quarantine(ctx, ctx.p.state, 'rebuilt')
      writeAtomic(ctx.p.state, pretty(derived))
      actions.push('由事件重建了状态快照')
    }
    // project.json：缺失、无法解析或与事件日志对不上时，从 Git 里入库的历史（HEAD、最近的检查点）取回。
    // 有身份（第一条 project.init 事件）时只取 project_id 对得上的那份：重新 init 过的版本不算
    const ident = projectIdentity(ev.events)
    const pj = projectFileStatus(ctx)
    const mismatch = identityMismatch(pj, ident)
    const usable = projCands.filter((c) => !ident || c.project_id === ident.project_id)
    if ((pj.status !== 'ok' || mismatch) && usable.length) {
      assertStateLockHeld(ctx)
      const best = usable[0]
      let note = ''
      if (pj.status === 'unparseable' || mismatch) {
        const q = quarantine(ctx, ctx.p.project, mismatch ? 'mismatch' : 'unparseable')
        if (q) note = `（${mismatch ? '原来那份' : '损坏的文件'}已复制到 ${path.relative(ctx.root, q)}）`
      }
      writeAtomic(ctx.p.project, best.text)
      const why = mismatch ? `：原来那份的 project_id 是 ${JSON.stringify(pj.project.project_id ?? null)}，与事件日志记的 ${JSON.stringify(ident.project_id)} 对不上` : ''
      actions.push(`从 ${best.source} 取回了 .eng/project.json${why}${note}`)
    }
  } finally {
    releaseStateLock(ctx)
  }
  const after = verify(ctx)
  const fatal = after.problems.filter((p) => STATE_FILE_CODES.includes(p.code))
  if (fatal.length) throw new EngError('repair_failed', `修复后仍有问题：${fatal.map((p) => p.code).join('、')}`, 3)
  const projectLeft = after.problems.find((p) => PROJECT_CODES.includes(p.code))
  if (projectLeft) throw new EngError('project_unrecoverable', projectManualSteps(projectLeft.code, repo), 3, { problem: projectLeft.code, actions })
  return { actions, restored_from: restoredFrom, lost_after_seq: lostAfter, remaining_problems: after.problems }
}

export function auditOf(ctx, state) {
  const problems = []
  const add = (code, subject, detail) => problems.push({ code, subject, detail })
  const tasks = state.tasks
  for (const t of Object.values(tasks)) {
    // 挂在任务上的每条证据都必须是它自己的测试记录（§4.1 规则 2）
    for (const rid of t.evidence || []) {
      const r = getOwn(state.tests, rid)
      if (r && r.task !== t.id) add('evidence_mismatch', t.id, `evidence[] 里的 ${rid} 是任务 ${r.task ?? '（未知）'} 的测试记录，不算 ${t.id} 的证据`)
    }
    if (DONE.has(t.status) && !(t.evidence || []).some((rid) => isValidPassEvidence(state, t, rid))) {
      add('passed_without_evidence', t.id, `任务是 ${t.status}，但没有本任务自己的有效通过记录`)
    }
    if (t.status === 'completed' && (!t.checkpoint || !fs.existsSync(cpm.cpFile(ctx, t.checkpoint)))) {
      add('completed_without_checkpoint', t.id, t.checkpoint ? `关联的检查点 ${t.checkpoint} 的清单文件不存在` : '没有关联检查点')
    }
    if (ACTIVE.has(t.status) && !readLock(ctx, t.id)) add('in_progress_without_lock', t.id, `任务是 ${t.status}，但没有任务锁`)
    for (const d of t.deps) if (!getOwn(tasks, d)) add('dep_unknown', t.id, `依赖的任务不存在：${d}`)
  }
  // 依赖成环
  const color = new Map()
  const visit = (id, trail) => {
    if (color.get(id) === 2) return
    if (color.get(id) === 1) {
      add('dep_cycle', id, `循环依赖：${[...trail.slice(trail.indexOf(id)), id].join(' → ')}`)
      return
    }
    color.set(id, 1)
    for (const d of getOwn(tasks, id)?.deps || []) if (getOwn(tasks, d)) visit(d, [...trail, id])
    color.set(id, 2)
  }
  for (const id of Object.keys(tasks).sort()) visit(id, [])
  for (const l of listLocks(ctx)) {
    const t = getOwn(tasks, l.task)
    if (!t || !ACTIVE.has(t.status)) add('lock_without_task', l.task, t ? `有任务锁，但任务是 ${t.status}` : '有任务锁，但任务不存在')
  }
  for (const a of Object.values(state.agents)) {
    const at = getOwn(tasks, a.task)
    if (a.status === 'active' && !(at && ACTIVE.has(at.status))) add('agent_active_task_mismatch', a.id, `Agent 仍是 active，但它的任务 ${a.task} 不在进行中`)
  }
  for (const r of Object.values(state.tests)) {
    if (r.log && !fs.existsSync(path.join(ctx.p.eng, r.log))) add('evidence_log_missing', r.id, `日志文件不存在：.eng/${r.log}`)
  }
  for (const r of Object.values(state.requirements)) {
    for (const p of r.code || []) if (!fs.existsSync(path.resolve(ctx.root, p))) add('req_code_missing', r.id, `代码路径不存在：${p}`)
    for (const p of r.tests || []) if (!fs.existsSync(path.resolve(ctx.root, p))) add('req_test_missing', r.id, `测试路径不存在：${p}`)
    if ((r.status === 'verified' || r.status === 'accepted') && !(r.evidence || []).some((e) => getOwn(state.tests, e)?.result === 'pass')) {
      add('req_verified_without_evidence', r.id, `需求是 ${r.status}，但没有通过的测试证据`)
    }
  }
  return { ok: problems.length === 0, problems }
}
export const audit = (ctx) => auditOf(ctx, loadState(ctx))
