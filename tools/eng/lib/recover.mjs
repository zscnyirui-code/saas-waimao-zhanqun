// 恢复流程：新会话的第一条命令。只保全、只标记、只报告；不提交、不清理、不重置。
import fs from 'node:fs'
import path from 'node:path'
import { byPriority, checkpointSave, checkpointVerify, cpWipRef, latestCheckpointId, readServices } from './checkpoint.mjs'
import { gitSummary } from './git.mjs'
import { envCheckOf, figmaSummary } from './records.mjs'
import { ACTIVE } from './reducer.mjs'
import { loadState, mutate, readEvents, readProject } from './store.mjs'
import { lockIsLive, readLock, removeLock } from './tasks.mjs'
import { auditOf, repair, verify } from './verify.mjs'
import { nowIso } from './util.mjs'

export function recover(ctx, o = {}) {
  const dry = !!o['dry-run']
  const assumeDead = o['assume-dead'] && o['assume-dead'] !== true ? String(o['assume-dead']) : null
  const report = {
    integrity: { ok: true, repaired: [], problems: [] },
    git: null, interrupted: [], active_foreign: [], audit: { ok: true, problems: [] },
    checkpoint: { latest: null, ok: true, problems: [], drift: null },
    env: { diffs: [], missing: [] }, services: { fresh: false, services: [] }, db: {},
    figma: { files: [], counts: {}, reverify_required: true }, blockers: { open: [] }, queue: { ready: [], resumable: [] }, next_actions: [],
  }

  // 1. 状态文件完整性；能修的修
  const v = verify(ctx)
  const needsRepair = v.problems.some((p) => ['events_missing', 'torn_tail', 'chain_broken', 'seq_gap', 'state_missing', 'state_unparseable', 'state_mismatch'].includes(p.code))
  if (needsRepair) {
    if (dry) {
      report.integrity = { ok: false, repaired: [], problems: v.problems }
      const ev = readEvents(ctx)
      if (ev.broken || !ev.exists) {
        report.next_actions.push('状态文件损坏：去掉 --dry-run 重新运行 recover，或运行 repair')
        return report
      }
    } else {
      const r = repair(ctx) // 修不好会抛退出码 3
      report.integrity = { ok: true, repaired: r.actions, problems: r.remaining_problems }
    }
  } else report.integrity = { ok: true, repaired: [], problems: v.problems }

  // 2. Git 现场
  const g = gitSummary(ctx.root, { maxFiles: 50 })
  report.git = { available: g.available, head: g.head, branch: g.branch, dirty: g.dirty, changed_count: g.changed_count, changed_files: g.changed_files, worktrees: g.worktrees, in_progress_op: g.in_progress_op, wip_snapshot: { created: false, ref: null, error: null } }

  // 3. 保全未提交改动（只有状态文件自身的改动不算）
  const engRel = `${path.relative(ctx.root, ctx.p.eng).split(path.sep).join('/')}/`
  const outside = g.changed_files.filter((f) => !f.path.startsWith(engRel) && `${f.path}/` !== engRel)
  if (g.available && outside.length > 0 && !o['no-wip'] && !dry) {
    try {
      const r = checkpointSave(ctx, { note: '恢复前保全未提交改动', trigger: 'recover', wip: true })
      if (r.git_written) report.git.wip_snapshot = { created: true, ref: cpWipRef(r.checkpoint.id), error: null }
      else report.git.wip_snapshot = { created: false, ref: null, error: r.checkpoint.git.write_error || '未能写入 Git' }
    } catch (e) {
      report.git.wip_snapshot = { created: false, ref: null, error: e.message }
    }
  }

  // 4. 中断的任务
  const pre = loadState(ctx, { heal: !dry })
  const toInterrupt = []
  for (const t of Object.values(pre.tasks)) {
    if (!ACTIVE.has(t.status)) continue
    const lock = readLock(ctx, t.id)
    let reason = null
    if (!lock) reason = 'no_lock'
    else if (assumeDead && (assumeDead === 'all' ? lock.session !== ctx.session : lock.session === assumeDead)) reason = 'assume_dead'
    else if (!lockIsLive(lock)) reason = 'stale_lock'
    if (reason) toInterrupt.push({ task: t.id, title: t.title, prev_agent: lock?.agent ?? t.claimed_by ?? null, reason })
    else if (lock.session !== ctx.session) {
      report.active_foreign.push({ task: t.id, agent: lock.agent, session: lock.session, heartbeat_age_sec: Math.max(0, Math.round((Date.parse(nowIso()) - Date.parse(lock.heartbeat_at)) / 1000)) })
    }
  }
  report.interrupted = toInterrupt
  if (toInterrupt.length && !dry) {
    mutate(ctx, (state, emit) => {
      for (const it of toInterrupt) {
        const t = state.tasks[it.task]
        if (!t || !ACTIVE.has(t.status)) continue
        emit('task.interrupted', { id: it.task, prev_agent: it.prev_agent, reason: it.reason })
        for (const a of Object.values(state.agents)) {
          if (a.status === 'active' && a.task === it.task) emit('agent.finished', { id: a.id, result: 'interrupted', summary: `recover：${it.reason}` })
        }
      }
    })
    for (const it of toInterrupt) removeLock(ctx, it.task)
  }

  const state = loadState(ctx, { heal: !dry })

  // 5. 状态记录与实际是否一致
  report.audit = auditOf(ctx, state)

  // 6. 最新检查点
  const latest = latestCheckpointId(state)
  if (latest) {
    const cv = checkpointVerify(ctx, latest)
    report.checkpoint = { latest, ok: cv.ok, problems: cv.problems, drift: cv.drift }
  }

  // 7–9. 环境、服务、数据库、Figma
  const env = envCheckOf(ctx, state)
  report.env = { diffs: env.diffs, missing: env.missing }
  const svc = readServices(ctx)
  report.services = { fresh: svc.fresh, services: svc.services }
  report.db = state.db || {}
  const fg = figmaSummary(state)
  report.figma = { files: fg.files, counts: fg.counts, reverify_required: true }
  report.blockers = { open: Object.values(state.blockers).filter((b) => b.status === 'open').map((b) => ({ id: b.id, title: b.title, kind: b.kind })) }

  // 10. 队列与下一步
  const tasks = Object.values(state.tasks)
  const brief = (t) => ({ id: t.id, title: t.title, priority: t.priority, status: t.status })
  report.queue = {
    ready: tasks.filter((t) => t.status === 'ready').sort(byPriority).slice(0, 20).map(brief),
    resumable: tasks.filter((t) => t.status === 'interrupted' || t.status === 'failed').sort(byPriority).slice(0, 20).map(brief),
  }
  const na = report.next_actions
  if (report.integrity.repaired.length) na.push(`状态文件已修复（${report.integrity.repaired.length} 项），留意是否丢了最近的记录`)
  if (g.in_progress_op) na.push(`Git 有做到一半的 ${g.in_progress_op}：先弄清楚再决定继续还是中止`)
  if (outside.length) na.push(`工作区有 ${outside.length} 个未提交的文件：先确认属于哪个任务，不要丢弃${report.git.wip_snapshot.created ? `（已保全到 ${report.git.wip_snapshot.ref}）` : report.git.wip_snapshot.error ? '（保全失败：需要对 checkpoint save --wip 单独申请写 Git 的权限）' : ''}`)
  for (const it of toInterrupt) na.push(`任务 ${it.task} 已标为中断（${it.reason}，原持有者 ${it.prev_agent ?? '未知'}）：按 agent-recovery 技能评估现场后接续`)
  if (report.active_foreign.length) na.push(`有 ${report.active_foreign.length} 个任务正由其他会话持有，不要碰：${report.active_foreign.map((x) => x.task).join('、')}`)
  if (!report.audit.ok) na.push(`状态记录与实际有 ${report.audit.problems.length} 处不一致：逐条核对并修正（node tools/eng/cli.mjs audit）`)
  if (!report.checkpoint.ok) na.push('最新检查点校验未通过：补一个新的检查点')
  if (report.env.missing.length) na.push(`环境缺失：${report.env.missing.join('、')}，按 environment-recovery 技能恢复`)
  if (report.env.diffs.length) na.push(`工具版本与上次记录不同（${report.env.diffs.map((d) => d.tool).join('、')}）：确认无碍后重新 env snapshot`)
  if (!report.services.fresh) na.push('开发服务栈没有心跳：需要数据库或页面时，用 Preview 启动 stack')
  if (fg.files.length) na.push('接着做设计之前，先按 figma-state-recovery 技能回到真实的 Figma 核对')
  if (report.blockers.open.length) na.push(`有 ${report.blockers.open.length} 个未解决的阻塞项等所有者处理，见 BLOCKERS.md`)
  const nextTask = report.queue.resumable[0] || report.queue.ready[0]
  na.push(nextTask ? `继续任务 ${nextTask.id}「${nextTask.title}」（${nextTask.status}）：按 task-continuation 技能` : tasks.length ? '没有可执行的任务：全部完成，或都被阻塞（看 BLOCKERS.md）' : '任务表为空：先导入任务')

  if (!dry) {
    try {
      fs.mkdirSync(ctx.p.runtime, { recursive: true })
      fs.writeFileSync(path.join(ctx.p.runtime, 'recovery-report.md'), reportText(ctx, report))
    } catch {}
  }
  return report
}

export function reportText(ctx, r) {
  const p = readProject(ctx)
  const L = []
  L.push(`# 恢复报告 · ${p?.name ?? ''}`, '', `- 生成时间：${nowIso()}`, `- 阶段：${p?.phase ?? '未知'} · 需求基线：${p?.baseline?.version ?? '未知'} · 架构：${p?.architecture?.version ?? '未知'}`, '')
  L.push('## 下一步（按顺序）', '', ...r.next_actions.map((a, i) => `${i + 1}. ${a}`), '')
  L.push('## 状态文件', '', r.integrity.ok ? '完好。' : `有问题：${r.integrity.problems.map((x) => x.code).join('、')}`, ...r.integrity.repaired.map((a) => `- 已修复：${a}`), '')
  if (r.git) {
    L.push('## Git', '', r.git.available ? `- 分支 ${r.git.branch ?? '（游离）'} @ ${(r.git.head ?? '').slice(0, 10) || '（无提交）'}` : '- 这里不是 Git 仓库')
    if (r.git.available) {
      L.push(`- 未提交文件：${r.git.changed_count}`, ...r.git.changed_files.slice(0, 20).map((f) => `  - ${f.status} ${f.path}`))
      if (r.git.worktrees.length > 1) L.push(`- worktree：${r.git.worktrees.map((w) => `${w.path}（${w.branch ?? '游离'}）`).join('；')}`)
      if (r.git.in_progress_op) L.push(`- 进行到一半的操作：${r.git.in_progress_op}`)
      if (r.git.wip_snapshot.created) L.push(`- 未提交改动已保全到 ${r.git.wip_snapshot.ref}`)
      else if (r.git.wip_snapshot.error) L.push(`- 未提交改动保全失败：${r.git.wip_snapshot.error}`)
    }
    L.push('')
  }
  L.push('## 任务', '')
  if (r.interrupted.length) L.push('本次标为中断：', ...r.interrupted.map((x) => `- ${x.task} ${x.title}（${x.reason}，原持有者 ${x.prev_agent ?? '未知'}）`), '')
  if (r.active_foreign.length) L.push('其他会话持有中（未触碰）：', ...r.active_foreign.map((x) => `- ${x.task}：${x.agent}，会话 ${x.session}，心跳 ${x.heartbeat_age_sec} 秒前`), '')
  L.push('可接续：', ...(r.queue.resumable.length ? r.queue.resumable.map((t) => `- ${t.id} [${t.priority}] ${t.title}（${t.status}）`) : ['- 无']), '')
  L.push('就绪：', ...(r.queue.ready.length ? r.queue.ready.map((t) => `- ${t.id} [${t.priority}] ${t.title}`) : ['- 无']), '')
  L.push('## 核对', '', r.audit.ok ? '状态记录与实际一致。' : '不一致之处：', ...r.audit.problems.slice(0, 50).map((x) => `- ${x.code} · ${x.subject}：${x.detail}`), '')
  L.push('## 检查点', '', r.checkpoint.latest ? `最新 ${r.checkpoint.latest}：${r.checkpoint.ok ? '完好' : r.checkpoint.problems.map((x) => x.code).join('、')}${r.checkpoint.drift ? `；之后的提交 ${r.checkpoint.drift.commits_since ?? '未知'} 个，未提交文件 ${r.checkpoint.drift.dirty_files} 个` : ''}` : '还没有检查点。', '')
  L.push('## 环境与服务', '', r.env.missing.length ? `缺失：${r.env.missing.join('、')}` : '依赖目录齐全。', ...r.env.diffs.map((d) => `- ${d.tool}：${d.was} → ${d.now}`), `服务栈心跳：${r.services.fresh ? '新鲜' : '无或已过期'}`, ...r.services.services.map((s) => `- ${s.name}：${s.status}${s.port ? `（端口 ${s.port}）` : ''}`), '')
  L.push('## 数据库', '', Object.keys(r.db).length ? `迁移版本：${r.db.migration_version ?? '未记录'}；迁移时间：${r.db.migrated_at ?? '未记录'}；最近备份：${r.db.backup_at ?? '未记录'}` : '还没有记录。', '')
  L.push('## Figma', '', r.figma.files.length ? `已登记 ${r.figma.files.length} 个文件。记录只是线索，动手前必须回到真实 Figma 核对。` : '还没有登记任何 Figma 文件。', ...Object.entries(r.figma.counts).map(([k, n]) => `- ${k}：${n}`), '')
  if (r.blockers.open.length) L.push('## 未解决的阻塞项', '', ...r.blockers.open.map((b) => `- ${b.id}（${b.kind}）${b.title}`), '')
  return `${L.join('\n')}\n`
}
