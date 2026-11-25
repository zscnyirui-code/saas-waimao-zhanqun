#!/usr/bin/env node
// 工程状态系统入口。规格：docs/engineering/ENG-STATE-SPEC.md
import fs from 'node:fs'
import * as backup from './lib/backup.mjs'
import * as cp from './lib/checkpoint.mjs'
import { gitSummary } from './lib/git.mjs'
import * as rec from './lib/records.mjs'
import { recover, reportText } from './lib/recover.mjs'
import { render } from './lib/render.mjs'
import { initProject, loadState, makeCtx, readEvents, readProject } from './lib/store.mjs'
import * as tk from './lib/tasks.mjs'
import { deriveStateReadOnly } from './lib/readonly.mjs'
import { assertId, EngError, fail, intOpt, parseArgs, reqOpt, usage } from './lib/util.mjs'
import { audit, repair, verify } from './lib/verify.mjs'

const STATUS_ZH = { pending: '等待依赖', ready: '就绪', in_progress: '进行中', interrupted: '已中断', under_review: '待审查', testing: '测试中', failed: '失败', blocked: '外部阻塞', passed: '已通过', completed: '已完成' }
const taskLine = (t) => `${t.id}  [${t.priority}] ${STATUS_ZH[t.status] ?? t.status}  ${t.title}${t.claimed_by ? `  ←${t.claimed_by}` : ''}`
const problemsText = (ps) => ps.map((p) => `  - ${p.code}${p.subject ? ` · ${p.subject}` : ''}：${p.detail ?? ''}`).join('\n')

const HELP = `用法：node tools/eng/cli.mjs <命令> [参数] [--json] [--root <目录>]

  init / project show|set / status / render / verify / repair / audit / recover
  task add|list|show|set|claim|release|block|unblock|note|dep        next
  agent register|heartbeat|finish|list
  test run|record|list          req import|set|list|stats          blocker add|resolve|list
  checkpoint save|list|show|verify|restore|commit
  backup create|list|verify|restore|prune
  env snapshot|check            db set|show            figma upsert|remove|show
  session start|end

规格见 docs/engineering/ENG-STATE-SPEC.md`

/** 每个处理函数返回 { data, text?, exitCode? } */
async function dispatch(ctx, pos, o, rest) {
  const [c1, c2, c3, c4, c5] = pos
  const sub = (list) => { if (!list.includes(c2)) throw usage(`用法：${c1} ${list.join('|')}`) }
  switch (c1) {
    case 'init': {
      const r = initProject(ctx, { project_id: assertId(reqOpt(o, 'project-id'), '项目 ID'), name: reqOpt(o, 'name'), baseline_version: o['baseline-version'], baseline_file: o['baseline-file'], arch_version: o['arch-version'], arch_doc: o['arch-doc'], phase: o.phase })
      return { data: r, text: r.created ? `已初始化工程状态：${ctx.p.eng}` : '已经初始化过，未做改动。' }
    }
    case 'project': {
      sub(['show', 'set'])
      if (c2 === 'show') {
        const p = readProject(ctx)
        if (!p) throw fail('project_missing', '还没有初始化')
        return { data: { project: p }, text: JSON.stringify(p, null, 2) }
      }
      const r = rec.projectSet(ctx, o)
      return { data: r, text: `项目信息已更新：阶段 ${r.project.phase}，基线 ${r.project.baseline?.version ?? '—'}，架构 ${r.project.architecture?.version ?? '—'}` }
    }
    case 'status': {
      const s = rec.status(ctx)
      const L = [`项目：${s.project?.name}（${s.project?.project_id}）· 阶段 ${s.project?.phase} · 基线 ${s.project?.baseline?.version ?? '—'}`]
      L.push(`任务：${Object.entries(s.counts).map(([k, n]) => `${STATUS_ZH[k] ?? k} ${n}`).join('，') || '无'}`)
      L.push(`需求：本轮 ${s.requirements.this_round}，已验证 ${s.requirements.verified}，已验收 ${s.requirements.accepted}，覆盖率 ${(s.requirements.coverage * 100).toFixed(1)}%`)
      if (s.in_progress.length) L.push('进行中：', ...s.in_progress.map((t) => `  ${taskLine(t)}`))
      if (s.interrupted.length) L.push('已中断：', ...s.interrupted.map((t) => `  ${taskLine(t)}`))
      if (s.blockers_open.length) L.push('未解决的阻塞项：', ...s.blockers_open.map((b) => `  ${b.id}（${b.kind}）${b.title}`))
      L.push(`最近检查点：${s.checkpoint_latest ? `${s.checkpoint_latest.id}（${s.checkpoint_latest.saved_at}）${s.checkpoint_latest.note}` : '还没有'}`)
      L.push(s.git.available ? `Git：${s.git.branch ?? '游离'} @ ${(s.git.head ?? '').slice(0, 10) || '无提交'}，未提交文件 ${s.git.changed_count}` : 'Git：不是仓库')
      return { data: s, text: L.join('\n') }
    }
    case 'task': {
      sub(['add', 'list', 'show', 'set', 'claim', 'release', 'block', 'unblock', 'note', 'dep'])
      if (c2 === 'add') { const r = tk.taskAdd(ctx, o); return { data: r, text: `已添加任务 ${taskLine(r.task)}` } }
      if (c2 === 'list') { const r = tk.taskList(ctx, o); return { data: r, text: r.tasks.map(taskLine).join('\n') || '没有符合条件的任务。' } }
      if (c2 === 'dep') { const r = tk.taskDep(ctx, c3, c4, c5); return { data: r, text: `任务 ${r.task.id} 的依赖：${r.task.deps.join('、') || '无'}（当前 ${STATUS_ZH[r.task.status]}）` } }
      if (!c3) throw usage(`用法：task ${c2} <ID> …`)
      if (c2 === 'show') {
        const r = tk.taskShow(ctx, c3)
        const t = r.task
        const L = [taskLine(t), `  类型 ${t.kind} · 依赖 ${t.deps.join('、') || '无'} · 模块 ${t.module ?? '—'} · 尝试 ${t.attempts} 次`]
        if (t.accept) L.push(`  验收：${t.accept}`)
        if (t.fps?.length) L.push(`  功能点：${t.fps.join('、')}`)
        if (t.evidence?.length) L.push(`  证据：${t.evidence.join('、')}`)
        if (t.checkpoint) L.push(`  检查点：${t.checkpoint}`)
        if (r.lock) L.push(`  锁：${r.lock.agent}（会话 ${r.lock.session}，心跳 ${r.lock.heartbeat_at}，有效期 ${r.lock.ttl_sec} 秒）`)
        for (const n of t.notes || []) L.push(`  · ${n.ts} ${n.actor}：${n.text}`)
        return { data: r, text: L.join('\n') }
      }
      const fns = { set: tk.taskSet, claim: tk.taskClaim, release: tk.taskRelease, block: tk.taskBlock, unblock: tk.taskUnblock, note: tk.taskNote }
      const r = fns[c2](ctx, c3, o)
      return { data: r, text: `${taskLine(r.task)}${r.renewed ? '（已续期）' : ''}` }
    }
    case 'next': {
      const r = tk.next(ctx, o)
      const L = []
      if (r.resumable.length) L.push('可接续（中断或失败）：', ...r.resumable.map((t) => `  ${taskLine(t)}`))
      L.push('就绪：', ...(r.ready.length ? r.ready.map((t) => `  ${taskLine(t)}`) : ['  无']))
      return { data: r, text: L.join('\n') }
    }
    case 'agent': {
      sub(['register', 'heartbeat', 'finish', 'list'])
      if (c2 === 'list') { const r = tk.agentList(ctx, o); return { data: r, text: r.agents.map((a) => `${a.id}  ${a.status}  ${a.role}  任务 ${a.task}  心跳 ${a.heartbeat_at}`).join('\n') || '没有 Agent 记录。' } }
      const r = { register: tk.agentRegister, heartbeat: tk.agentHeartbeat, finish: tk.agentFinish }[c2](ctx, o)
      return { data: r, text: `Agent ${r.agent.id}：${r.agent.status}（任务 ${r.agent.task}）${r.interrupted_tasks?.length ? `；已中断任务 ${r.interrupted_tasks.join('、')}` : ''}` }
    }
    case 'test': {
      sub(['run', 'record', 'list'])
      if (c2 === 'list') { const r = rec.testList(ctx, o); return { data: r, text: r.runs.map((x) => `${x.id}  ${x.result}  ${x.task}  ${x.suite}  ${x.recorded_at}`).join('\n') || '没有测试记录。' } }
      if (c2 === 'record') { const r = rec.testRecord(ctx, o); return { data: r, text: `已记录 ${r.run.id}：${r.run.suite} ${r.run.result}` } }
      const r = await rec.testRun(ctx, o, rest)
      return { data: { run: r.run }, text: `\n已记录 ${r.run.id}：${r.run.suite} ${r.run.result}（${r.run.duration_ms} 毫秒，日志 .eng/${r.run.log}）`, exitCode: r.exitCode }
    }
    case 'req': {
      sub(['import', 'set', 'list', 'stats'])
      if (c2 === 'import') { const r = rec.reqImport(ctx, o); return { data: r, text: `功能点 ${r.total} 个：新增 ${r.added}，更新 ${r.updated}` } }
      if (c2 === 'set') { if (!c3) throw usage('用法：req set <功能点> …'); const r = rec.reqSet(ctx, c3, o); return { data: r, text: `${r.requirement.id} ${r.requirement.title}：${r.requirement.status}` } }
      if (c2 === 'list') { const r = rec.reqList(ctx, o); return { data: r, text: r.requirements.map((x) => `${x.id}  ${x.status}  ${x.title}`).join('\n') || '没有符合条件的功能点。' } }
      const r = rec.reqStats(ctx)
      return { data: r, text: `功能点 ${r.total} 个，本轮 ${r.this_round} 个，覆盖率 ${(r.coverage * 100).toFixed(1)}%\n${Object.entries(r.by_status).map(([k, n]) => `  ${k}: ${n}`).join('\n')}` }
    }
    case 'blocker': {
      sub(['add', 'resolve', 'list'])
      if (c2 === 'list') { const r = rec.blockerList(ctx, o); return { data: r, text: r.blockers.map((b) => `${b.id}  ${b.status}  （${b.kind}）${b.title}`).join('\n') || '没有阻塞项。' } }
      if (c2 === 'resolve' && !c3) throw usage('用法：blocker resolve <ID>')
      const r = c2 === 'add' ? rec.blockerAdd(ctx, o) : rec.blockerResolve(ctx, c3, o)
      return { data: r, text: `${r.blocker.id}（${r.blocker.kind}）${r.blocker.title}：${r.blocker.status}` }
    }
    case 'checkpoint': {
      sub(['save', 'list', 'show', 'verify', 'restore', 'commit'])
      if (c2 === 'save') {
        const r = cp.checkpointSave(ctx, { note: o.note, task: o.task, trigger: o.trigger, todo: o.todo, commit: !!o.commit, wip: !!o.wip, noGit: !!o['no-git'], ifChanged: !!o['if-changed'] })
        const g = r.checkpoint.git
        const tail = r.skipped ? '（没有变化，沿用上一个）' : g.write_error ? `；Git 未写入：${g.write_error}` : r.commit ? `；提交 ${r.commit.slice(0, 10)}，标签 ${g.tag}` : r.wip_commit ? `；未提交内容已保全到 ${g.wip_ref}` : ''
        return { data: r, text: `检查点 ${r.checkpoint.id}：${r.checkpoint.note}${tail}` }
      }
      if (c2 === 'list') {
        const all = Object.values(loadState(ctx).checkpoints).sort((a, b) => (a.id < b.id ? -1 : 1))
        const list = o.last !== undefined ? all.slice(-intOpt(o, 'last', 10)) : all
        return { data: { checkpoints: list }, text: list.map((c) => `${c.id}  ${c.saved_at}  ${c.trigger}  ${c.note}`).join('\n') || '还没有检查点。' }
      }
      if (c2 === 'verify') {
        const id = c3 || cp.latestCheckpointId(loadState(ctx))
        if (!id) throw fail('not_found', '还没有检查点')
        assertId(id, '检查点 ID')
        const r = cp.checkpointVerify(ctx, id)
        return { data: r, text: r.ok ? `检查点 ${id} 完好${r.drift ? `；之后的提交 ${r.drift.commits_since ?? '未知'} 个，未提交文件 ${r.drift.dirty_files} 个` : ''}` : `检查点 ${id} 校验未通过：\n${problemsText(r.problems)}`, exitCode: r.ok ? 0 : 5 }
      }
      if (!c3) throw usage(`用法：checkpoint ${c2} <CP>`)
      assertId(c3, '检查点 ID')
      if (c2 === 'show') { const m = cp.readManifest(ctx, c3); return { data: { checkpoint: m }, text: JSON.stringify(m, null, 2) } }
      if (c2 === 'restore') { const r = cp.checkpointRestore(ctx, c3, o.to); return { data: r, text: `检查点 ${c3} 的内容已取回到 ${r.restored_to}（来源：${r.source}，提交 ${r.commit.slice(0, 10)}）。当前工作区没有被改动。` } }
      const r = cp.checkpointCommit(ctx, c3)
      return { data: r, text: r.git_written ? `检查点 ${c3} 的 Git 部分已补上${r.commit ? `：提交 ${r.commit.slice(0, 10)}` : ''}` : `仍未能写入 Git：${r.checkpoint.git.write_error}` }
    }
    case 'verify': {
      const r = verify(ctx)
      return { data: r, text: r.ok ? `状态文件完好：${r.events} 条事件${r.warnings.length ? `\n提示：\n${problemsText(r.warnings)}` : ''}` : `状态文件有问题：\n${problemsText(r.problems)}\n运行 repair 修复。`, exitCode: r.ok ? 0 : 5 }
    }
    case 'repair': {
      const r = repair(ctx, o)
      return { data: r, text: r.actions.length ? `已修复：\n${r.actions.map((a) => `  - ${a}`).join('\n')}` : '没有需要修复的地方。' }
    }
    case 'audit': {
      const r = audit(ctx)
      return { data: r, text: r.ok ? '状态记录与实际一致。' : `发现 ${r.problems.length} 处不一致：\n${problemsText(r.problems)}`, exitCode: r.ok ? 0 : 5 }
    }
    case 'recover': {
      const r = recover(ctx, o)
      return { data: r, text: reportText(ctx, r) }
    }
    case 'render': {
      const r = render(ctx)
      return { data: r, text: r.changed.length ? `已更新：${r.changed.join('、')}` : '文档已是最新，没有变化。' }
    }
    case 'env': {
      sub(['snapshot', 'check'])
      if (c2 === 'snapshot') { const r = rec.envSnapshot(ctx); return { data: r, text: r.changed ? '已记录新的环境快照。' : '环境没有变化，未写入新记录。' } }
      const r = rec.envCheck(ctx)
      return { data: r, text: [r.diffs.length ? `与上次记录的差异：\n${r.diffs.map((d) => `  - ${d.tool}：${d.was} → ${d.now}`).join('\n')}` : '工具版本与上次记录一致。', r.missing.length ? `缺失：${r.missing.join('、')}` : '依赖目录齐全。'].join('\n') }
    }
    case 'db': {
      sub(['set', 'show'])
      const r = c2 === 'set' ? rec.dbSet(ctx, o) : rec.dbShow(ctx)
      return { data: r, text: Object.keys(r.db).length ? `迁移版本 ${r.db.migration_version ?? '未记录'}；迁移时间 ${r.db.migrated_at ?? '未记录'}；最近备份 ${r.db.backup_at ?? '未记录'}` : '还没有数据库记录。' }
    }
    case 'figma': {
      sub(['upsert', 'remove', 'show'])
      if (c2 === 'upsert') { const r = rec.figmaUpsert(ctx, o); return { data: r, text: `已登记 ${r.kind} ${r.item.id}` } }
      if (c2 === 'remove') { const r = rec.figmaRemove(ctx, o); return { data: r, text: `已移除 ${r.removed}` } }
      const r = rec.figmaShow(ctx)
      return { data: r, text: `文件 ${r.files.length}，页面 ${r.pages.length}，组件 ${r.components.length}，令牌集 ${r.token_sets.length}。\n记录只是线索：动手前必须回到真实的 Figma 核对。` }
    }
    case 'backup': {
      sub(['create', 'list', 'verify', 'restore', 'prune'])
      if (c2 === 'create') { const r = backup.backupCreate(ctx, o); return { data: r, text: `备份 ${r.backup.id} 已生成：${r.backup.dir}（${(r.backup.size / 1024).toFixed(0)} KB，${r.backup.has_db ? '含' : '不含'}数据库）${r.manifest.excluded_secrets.length ? `\n已排除密钥文件：${r.manifest.excluded_secrets.join('、')}` : ''}${r.manifest.notes.length ? `\n注意：${r.manifest.notes.join('；')}` : ''}` } }
      if (c2 === 'list') { const r = backup.backupList(ctx, o); return { data: r, text: r.backups.map((b) => `${b.id}  ${b.created_at}  ${b.exists ? '在' : '已不在磁盘上'}  ${b.dir}`).join('\n') || '还没有备份。' } }
      if (c2 === 'verify') { const r = backup.backupVerify(ctx, c3); return { data: r, text: r.ok ? `备份完好（${r.files} 个文件）` : `备份校验未通过：\n${problemsText(r.problems)}`, exitCode: r.ok ? 0 : 5 } }
      if (c2 === 'restore') { const r = backup.backupRestore(ctx, c3, o); return { data: r, text: `已恢复到 ${r.restored_to}；其中的状态文件${r.verify_ok ? '校验通过' : '校验未通过'}。原项目目录没有被改动。` } }
      const r = backup.backupPrune(ctx, o)
      return { data: r, text: `保留 ${r.kept} 份，删除 ${r.removed.length} 份。` }
    }
    case 'session': {
      sub(['start', 'end'])
      if (c2 === 'start') return sessionStart(ctx)
      try {
        const r = cp.checkpointSave(ctx, { note: '会话结束自动保存', trigger: 'session_end' })
        return { data: { checkpoint: r.checkpoint.id }, text: `已保存检查点 ${r.checkpoint.id}` }
      } catch (e) {
        return { data: { checkpoint: null, error: e.message }, text: `未能保存检查点：${e.message}` }
      }
    }
    default:
      throw usage(HELP)
  }
}

/** 会话启动 Hook：只读、极快、永不失败 */
function sessionStart(ctx) {
  try {
    if (!fs.existsSync(ctx.p.project)) return { data: { initialized: false }, text: '[工程状态] 这个目录还没有初始化工程状态系统。' }
    const project = readProject(ctx)
    const ev = readEvents(ctx)
    if (ev.broken) return { data: { initialized: true, corrupted: true }, text: `[工程状态] ⚠ 事件日志损坏（${ev.broken.detail}）。先运行：node tools/eng/cli.mjs repair` }
    const state = deriveStateReadOnly(ctx, ev.events)
    const counts = {}
    const tasks = Object.values(state.tasks)
    for (const t of tasks) counts[t.status] = (counts[t.status] || 0) + 1
    const g = gitSummary(ctx.root, { maxFiles: 5 })
    const cpId = cp.latestCheckpointId(state)
    const L = [`[工程状态] ${project?.name} · 需求基线 ${project?.baseline?.version ?? '—'} · 阶段 ${project?.phase ?? '—'}`]
    L.push(`任务：${Object.entries(counts).map(([k, n]) => `${STATUS_ZH[k] ?? k} ${n}`).join('，') || '（空）'}`)
    const active = tasks.filter((t) => ['in_progress', 'under_review', 'testing', 'interrupted'].includes(t.status))
    if (active.length) L.push(`上次未收尾的任务：${active.slice(0, 8).map((t) => `${t.id}（${STATUS_ZH[t.status]}）`).join('、')}`)
    L.push(`最近检查点：${cpId ? `${cpId}（${state.checkpoints[cpId].saved_at}）${state.checkpoints[cpId].note}` : '还没有'}`)
    if (g.available && g.dirty) L.push(`工作区有 ${g.changed_count} 个未提交的文件。`)
    const open = Object.values(state.blockers).filter((b) => b.status === 'open').length
    if (open) L.push(`有 ${open} 个阻塞项等所有者处理（见 BLOCKERS.md）。`)
    L.push('→ 新会话先恢复，不要重新规划：使用 project-recovery 技能，或运行 `node tools/eng/cli.mjs recover`，然后按它给出的“下一步”继续。')
    return { data: { initialized: true, counts, checkpoint_latest: cpId, dirty: g.dirty }, text: L.join('\n') }
  } catch (e) {
    return { data: { initialized: true, error: e.message }, text: `[工程状态] 读取失败：${e.message}。请运行 node tools/eng/cli.mjs verify` }
  }
}

async function main() {
  let json = process.argv.includes('--json')
  try {
    const { pos, opts, rest } = parseArgs(process.argv.slice(2))
    json = !!opts.json
    if (opts.help || pos.length === 0) {
      process.stdout.write(json ? `${JSON.stringify({ ok: true, data: { help: HELP } })}\n` : `${HELP}\n`)
      return 0
    }
    const ctx = makeCtx(opts)
    const r = await dispatch(ctx, pos, opts, rest)
    if (json) process.stdout.write(`${JSON.stringify({ ok: true, data: r.data ?? {} })}\n`)
    else if (r.text) process.stdout.write(`${r.text}\n`)
    return r.exitCode ?? 0
  } catch (e) {
    const code = e instanceof EngError ? e.code : 'internal_error'
    const exit = e instanceof EngError ? e.exitCode : 1
    const message = e?.message ?? String(e)
    if (json) process.stdout.write(`${JSON.stringify({ ok: false, error: { code, message, ...(e instanceof EngError && e.extra ? { extra: e.extra } : {}) } })}\n`)
    else process.stderr.write(`错误（${code}）：${message}\n`)
    if (!(e instanceof EngError) && process.env.ENG_DEBUG) process.stderr.write(`${e?.stack}\n`)
    return exit
  }
}

process.exitCode = await main()
