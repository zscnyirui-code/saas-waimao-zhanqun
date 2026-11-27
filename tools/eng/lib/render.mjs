// 从状态生成给人看的文档。输出是确定性的：状态不变时重复运行不产生差异（不写当前时间）。
import fs from 'node:fs'
import path from 'node:path'
import { byPriority, latestCheckpointId } from './checkpoint.mjs'
import { reqStatsOf } from './records.mjs'
import { ACTIVE, STATUSES } from './reducer.mjs'
import { loadState, readProject, writeAtomic } from './store.mjs'
import { EngError } from './util.mjs'

const START = '<!-- eng:auto:start -->'
const END = '<!-- eng:auto:end -->'
const STATUS_ZH = {
  pending: '等待依赖', ready: '就绪', in_progress: '进行中', interrupted: '已中断', under_review: '待审查', testing: '测试中',
  failed: '失败', blocked: '外部阻塞', passed: '已通过', completed: '已完成',
}
const REQ_ZH = { planned: '计划中', in_progress: '开发中', implemented: '已实现', verified: '已验证', accepted: '已验收', blocked: '阻塞', deferred: '以后再做', dropped: '不做' }
/**
 * 生成的文本里不许出现 HTML 注释的开头（决定 5）：自动区标记本身就是 HTML 注释，标题、命令里带着标记字面量原样写进去，
 * 会让文件里多出标记、下一次 render 认错自动区。一律把 "<!--" 写成 "&lt;!--"（Markdown 里显示的仍是 "<!--"）。
 */
const escapeMarkers = (s) => String(s).split('<!--').join('&lt;!--')
const cell = (v) => escapeMarkers(String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' '))
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)]
const pct = (x) => `${(x * 100).toFixed(1)}%`
const byId = (a, b) => a.id.localeCompare(b.id, 'en', { numeric: true })
const countOf = (text, s) => text.split(s).length - 1

/** 读文件；不存在返回 null。别的读错误照常抛出：读不出来的文件不能当成不存在而被覆盖 */
function readOrNull(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw new EngError('render_unreadable', `读不了 ${file}（${e.code ?? e.message}），没有改动它`, 1)
  }
}

function writeIfChanged(file, text) {
  if (readOrNull(file) === text) return false
  writeAtomic(file, text)
  return true
}

/**
 * 只替换自动区（规格 §12.1、决定 5）。文件里的标记必须是下面两种之一：
 * - 恰好一个开始标记和一个结束标记，开始在前：替换两者之间的内容；
 * - 一个标记都没有：在文件末尾追加自动区。
 * 其余情况（缺一个、多个、顺序颠倒）一律不改这个文件，返回问题，由 render 报出来——绝不删标记之外的人工内容。
 * 返回 {changed, problem}。
 */
function upsertAuto(file, rel, title, intro, auto) {
  const block = `${START}\n${escapeMarkers(auto.trimEnd())}\n${END}`
  const text = readOrNull(file)
  if (text === null) return { changed: writeIfChanged(file, `# ${title}\n\n${intro}\n\n${block}\n`), problem: null }
  const s = countOf(text, START)
  const e = countOf(text, END)
  if (s === 0 && e === 0) return { changed: writeIfChanged(file, `${text.replace(/\s*$/, '')}\n\n${block}\n`), problem: null }
  const i = text.indexOf(START)
  const j = text.indexOf(END)
  if (s === 1 && e === 1 && i < j) return { changed: writeIfChanged(file, text.slice(0, i) + block + text.slice(j + END.length)), problem: null }
  const why = s === 1 && e === 1 ? '结束标记在开始标记之前'
    : s === 0 ? `只有结束标记（${e} 个），缺开始标记`
      : e === 0 ? `只有开始标记（${s} 个），缺结束标记`
        : `开始标记 ${s} 个、结束标记 ${e} 个，应各恰好一个`
  return { changed: false, problem: { code: 'render_markers_invalid', file: rel, detail: `${rel} 的自动区标记不成对：${why}；这个文件没有改动` } }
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
  // 分支与 worktree：任务记录里有就用（agent register 时记下的），否则看上一个 Agent 的登记；都没有写“—”（锁里不记这两项）
  const lastAgent = (t) => {
    const id = t.last_claimed_by ?? t.claimed_by
    const a = id && Object.hasOwn(state.agents, id) ? state.agents[id] : null
    return a && a.task === t.id ? a : null
  }
  const orDash = (v) => (v === undefined || v === null || v === '' ? '—' : v)
  L.push('### 中断或失败、等待接续的任务', '', ...(stopped.length ? table(['ID', '标题', '状态', '原因', '上一个 Agent', '分支', 'worktree'], stopped.map((t) => {
    const a = lastAgent(t)
    return [t.id, t.title, STATUS_ZH[t.status], t.status_reason ?? '', t.last_claimed_by ?? '', orDash(t.branch ?? a?.branch), orDash(t.worktree ?? a?.worktree)]
  })) : ['没有。']), '')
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
  const files = ['TASKS.md', 'PROGRESS.md', 'HANDOVER.md', 'BLOCKERS.md', 'docs/TRACEABILITY.md']
  const changed = []
  const problems = []
  const mark = (rel, did) => { if (did) changed.push(rel) }
  const zone = (rel, title, intro, auto) => {
    const r = upsertAuto(path.join(root, rel), rel, title, intro, auto)
    mark(rel, r.changed)
    if (r.problem) problems.push(r.problem)
  }
  mark('TASKS.md', writeIfChanged(path.join(root, 'TASKS.md'), escapeMarkers(tasksDoc(state, project))))
  zone('PROGRESS.md', '开发进度', '自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。', progressAuto(state))
  zone('HANDOVER.md', '会话交接', '自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的交接说明写在自动区之外。', handoverAuto(state, project))
  zone('BLOCKERS.md', '阻塞事项', '自动区由 `node tools/eng/cli.mjs render` 维护；需要所有者处理的事项集中写在这里。', blockersAuto(state))
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true })
  mark('docs/TRACEABILITY.md', writeIfChanged(path.join(root, 'docs', 'TRACEABILITY.md'), escapeMarkers(traceDoc(state, project))))
  if (problems.length) {
    // 其余文件照常生成；标记坏掉的文件原样不动，以非零退出码报出来，等人修好标记（决定 5）
    const fix = `请把标记修成恰好一个 ${START} 在前、一个 ${END} 在后（或两个都删掉，让 render 在文件末尾追加自动区），再重新运行 render。`
    const rest = changed.length ? `其余文件已更新：${changed.join('、')}。` : '其余文件没有变化。'
    throw new EngError('render_markers_invalid', `${problems.map((p) => p.detail).join('；')}。${fix}${rest}`, 1, { files, changed, problems })
  }
  return { files, changed }
}
