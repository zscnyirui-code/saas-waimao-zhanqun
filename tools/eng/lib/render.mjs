// 从状态生成给人看的文档。输出是确定性的：状态不变时重复运行不产生差异（不写当前时间）。
import fs from 'node:fs'
import path from 'node:path'
import { byPriority, latestCheckpointId } from './checkpoint.mjs'
import { reqStatsOf } from './records.mjs'
import { ACTIVE, STATUSES } from './reducer.mjs'
import { loadState, readProject, writeAtomic } from './store.mjs'

const START = '<!-- eng:auto:start -->'
const END = '<!-- eng:auto:end -->'
const STATUS_ZH = {
  pending: '等待依赖', ready: '就绪', in_progress: '进行中', interrupted: '已中断', under_review: '待审查', testing: '测试中',
  failed: '失败', blocked: '外部阻塞', passed: '已通过', completed: '已完成',
}
const REQ_ZH = { planned: '计划中', in_progress: '开发中', implemented: '已实现', verified: '已验证', accepted: '已验收', blocked: '阻塞', deferred: '以后再做', dropped: '不做' }
const cell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)]
const pct = (x) => `${(x * 100).toFixed(1)}%`
const byId = (a, b) => a.id.localeCompare(b.id, 'en', { numeric: true })

function writeIfChanged(file, text) {
  try {
    if (fs.readFileSync(file, 'utf8') === text) return false
  } catch {}
  writeAtomic(file, text)
  return true
}

function upsertAuto(file, title, intro, auto) {
  const block = `${START}\n${auto.trimEnd()}\n${END}`
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    text = null
  }
  if (text === null) return writeIfChanged(file, `# ${title}\n\n${intro}\n\n${block}\n`)
  const s = text.indexOf(START)
  const e = text.indexOf(END)
  let next
  if (s >= 0 && e > s) next = text.slice(0, s) + block + text.slice(e + END.length)
  else next = `${text.replace(/\s*$/, '')}\n\n${block}\n`
  return writeIfChanged(file, next)
}

function tasksDoc(state, project) {
  const tasks = Object.values(state.tasks)
  const L = ['# 任务清单', '', '> 本文件由 `node tools/eng/cli.mjs render` 生成，不要手工编辑；要改任务用 `eng task …` 命令。', '']
  L.push(`项目：${project?.name ?? ''} · 阶段：${project?.phase ?? ''} · 需求基线：${project?.baseline?.version ?? ''} · 共 ${tasks.length} 个任务`, '')
  L.push(...table(['状态', '数量'], STATUSES.map((s) => [`${STATUS_ZH[s]}（${s}）`, tasks.filter((t) => t.status === s).length])), '')
  const order = ['in_progress', 'under_review', 'testing', 'interrupted', 'failed', 'ready', 'blocked', 'pending', 'passed', 'completed']
  for (const s of order) {
    const rows = tasks.filter((t) => t.status === s).sort(s === 'ready' || s === 'pending' ? byPriority : byId)
    if (!rows.length) continue
    L.push(`## ${STATUS_ZH[s]}（${s}）· ${rows.length}`, '')
    L.push(...table(['ID', '标题', '类型', '优先级', '依赖', '模块', '认领者', '证据', '检查点'],
      rows.map((t) => [t.id, t.title + (t.status_reason ? `（${t.status_reason}）` : ''), t.kind, t.priority, t.deps.join('、'), t.module ?? '', t.claimed_by ?? '', (t.evidence || []).slice(-3).join('、'), t.checkpoint ?? ''])), '')
  }
  return `${L.join('\n').trimEnd()}\n`
}

function progressAuto(state) {
  const tasks = Object.values(state.tasks)
  const rs = reqStatsOf(state)
  const L = ['## 当前进度（自动生成）', '']
  L.push(...table(['状态', '任务数'], STATUSES.filter((s) => tasks.some((t) => t.status === s)).map((s) => [STATUS_ZH[s], tasks.filter((t) => t.status === s).length])), '')
  L.push(`需求覆盖：本轮 ${rs.this_round} 个功能点，已验证 ${rs.by_status.verified || 0}，已验收 ${rs.by_status.accepted || 0}，覆盖率 ${pct(rs.coverage)}。已实现待验证 ${rs.by_status.implemented || 0}。`, '')
  const cps = Object.values(state.checkpoints).sort((a, b) => (a.id < b.id ? 1 : -1)).slice(0, 10)
  L.push('### 最近的检查点', '', ...(cps.length ? table(['编号', '时间', '触发', '任务', '说明'], cps.map((c) => [c.id, c.saved_at, c.trigger, c.task ?? '', c.note])) : ['还没有。']), '')
  const runs = Object.values(state.tests).sort((a, b) => (a.id < b.id ? 1 : -1)).slice(0, 10)
  L.push('### 最近的测试记录', '', ...(runs.length ? table(['编号', '时间', '任务', '套件', '结果', '命令'], runs.map((r) => [r.id, r.recorded_at, r.task, r.suite, r.result, r.cmd ?? ''])) : ['还没有。']))
  return L.join('\n')
}

function handoverAuto(state, project) {
  const tasks = Object.values(state.tasks)
  const L = ['## 当前交接状态（自动生成）', '']
  L.push(`- 阶段：${project?.phase ?? '未知'}；需求基线：${project?.baseline?.version ?? '未知'}（${project?.baseline?.file ?? ''}）；架构版本：${project?.architecture?.version ?? '未知'}`)
  const cpId = latestCheckpointId(state)
  const cp = cpId ? state.checkpoints[cpId] : null
  L.push(`- 最近检查点：${cp ? `${cp.id}（${cp.saved_at}）${cp.note}` : '还没有'}`)
  L.push(`- 数据库迁移版本：${state.db?.migration_version ?? '未记录'}`, '')
  const active = tasks.filter((t) => ACTIVE.has(t.status)).sort(byId)
  L.push('### 进行中的任务', '', ...(active.length ? table(['ID', '标题', '状态', 'Agent', '分支', 'worktree'], active.map((t) => [t.id, t.title, STATUS_ZH[t.status], t.claimed_by ?? '', t.branch ?? '', t.worktree ?? ''])) : ['没有。']), '')
  const stopped = tasks.filter((t) => t.status === 'interrupted' || t.status === 'failed').sort(byPriority)
  L.push('### 中断或失败、等待接续的任务', '', ...(stopped.length ? table(['ID', '标题', '状态', '原因', '上一个 Agent'], stopped.map((t) => [t.id, t.title, STATUS_ZH[t.status], t.status_reason ?? '', t.last_claimed_by ?? ''])) : ['没有。']), '')
  const open = Object.values(state.blockers).filter((b) => b.status === 'open').sort(byId)
  L.push('### 未解决的阻塞项', '', ...(open.length ? table(['编号', '类型', '事项', '需要谁做什么'], open.map((b) => [b.id, b.kind, b.title, b.needs ?? ''])) : ['没有。']), '')
  const ready = tasks.filter((t) => t.status === 'ready').sort(byPriority).slice(0, 10)
  L.push('### 推荐的下一批任务', '', ...(ready.length ? table(['ID', '优先级', '标题', '验收条件'], ready.map((t) => [t.id, t.priority, t.title, t.accept ?? ''])) : ['没有就绪的任务。']), '')
  L.push('### 恢复指令', '', '新会话先运行 `node tools/eng/cli.mjs recover`（或使用 `project-recovery` 技能），按它给出的“下一步”继续。')
  return L.join('\n')
}

function blockersAuto(state) {
  const all = Object.values(state.blockers).sort(byId)
  const open = all.filter((b) => b.status === 'open')
  const done = all.filter((b) => b.status !== 'open')
  const L = ['## 阻塞项登记（自动生成）', '']
  L.push(`### 未解决 · ${open.length}`, '', ...(open.length ? table(['编号', '类型', '事项', '说明', '需要谁做什么', '影响的任务', '登记时间'], open.map((b) => [b.id, b.kind, b.title, b.detail ?? '', b.needs ?? '', (b.affects || []).join('、'), b.opened_at])) : ['没有。']), '')
  L.push(`### 已解决 · ${done.length}`, '', ...(done.length ? table(['编号', '类型', '事项', '解决方式', '解决时间'], done.map((b) => [b.id, b.kind, b.title, b.resolution ?? '', b.resolved_at ?? ''])) : ['没有。']))
  return L.join('\n')
}

function traceDoc(state, project) {
  const reqs = Object.values(state.requirements).sort(byId)
  const rs = reqStatsOf(state)
  const L = ['# 需求追踪矩阵', '', '> 本文件由 `node tools/eng/cli.mjs render` 生成，不要手工编辑；要改用 `eng req set …`。', '']
  L.push(`需求基线：${project?.baseline?.version ?? ''}（${project?.baseline?.file ?? ''}）。功能点共 ${rs.total} 个，本轮 ${rs.this_round} 个；已验证 ${rs.by_status.verified || 0}，已验收 ${rs.by_status.accepted || 0}，本轮覆盖率 ${pct(rs.coverage)}。`, '')
  L.push('状态含义：计划中 → 开发中 → 已实现（代码写完，还没有通过的测试证据）→ 已验证（有通过的测试证据和真实存在的测试文件）→ 已验收（所有者或阶段验收确认）。', '')
  L.push(...table(['状态', '数量'], Object.keys(REQ_ZH).filter((s) => rs.by_status[s]).map((s) => [REQ_ZH[s], rs.by_status[s]])), '')
  const modules = [...new Set(reqs.map((r) => r.module))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  L.push('## 按模块汇总', '', ...table(['模块', '名称', '线', '功能点', '已验证', '已验收'], modules.map((m) => {
    const rows = reqs.filter((r) => r.module === m)
    return [m, rows[0]?.module_name ?? '', rows[0]?.line ?? '', rows.length, rows.filter((r) => r.status === 'verified').length, rows.filter((r) => r.status === 'accepted').length]
  })), '')
  for (const m of modules) {
    const rows = reqs.filter((r) => r.module === m)
    L.push(`## ${m} ${rows[0]?.module_name ?? ''}`, '')
    L.push(...table(['功能点', '标题', '期', '状态', '任务', '代码', '测试', '证据'],
      rows.map((r) => [r.id, r.title, r.release ?? '', REQ_ZH[r.status] ?? r.status, r.task ?? '', (r.code || []).join('<br>'), (r.tests || []).join('<br>'), (r.evidence || []).join('、')])), '')
  }
  return `${L.join('\n').trimEnd()}\n`
}

export function render(ctx) {
  const state = loadState(ctx)
  const project = readProject(ctx)
  const root = ctx.root
  const changed = []
  const mark = (rel, did) => { if (did) changed.push(rel) }
  mark('TASKS.md', writeIfChanged(path.join(root, 'TASKS.md'), tasksDoc(state, project)))
  mark('PROGRESS.md', upsertAuto(path.join(root, 'PROGRESS.md'), '开发进度', '自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。', progressAuto(state)))
  mark('HANDOVER.md', upsertAuto(path.join(root, 'HANDOVER.md'), '会话交接', '自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的交接说明写在自动区之外。', handoverAuto(state, project)))
  mark('BLOCKERS.md', upsertAuto(path.join(root, 'BLOCKERS.md'), '阻塞事项', '自动区由 `node tools/eng/cli.mjs render` 维护；需要所有者处理的事项集中写在这里。', blockersAuto(state)))
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true })
  mark('docs/TRACEABILITY.md', writeIfChanged(path.join(root, 'docs', 'TRACEABILITY.md'), traceDoc(state, project)))
  return { files: ['TASKS.md', 'PROGRESS.md', 'HANDOVER.md', 'BLOCKERS.md', 'docs/TRACEABILITY.md'], changed }
}
