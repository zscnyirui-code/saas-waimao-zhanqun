// 多模型协作走 GitHub 原生（ENG-15）：纯函数。规格 docs/engineering/AGENTS-ON-GITHUB.md 第 3 节。
// 不读文件、不联网、不看时钟；输入相同，输出相同。
import { FAMILIES } from '../conductor/defaults.mjs'
import { chooseAgent, roleFor } from '../conductor/routing.mjs'
import {
  changedPathViolations,
  exitCallViolations,
  extraGateViolations,
  isTestPath as isSafetyTestPath,
  lockedTestViolations,
  manifestViolations,
  reviewedTaskOf,
  reviewTaskId,
} from '../conductor/safety.mjs'

export const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
export const WORKER_RE = /^[a-z0-9][a-z0-9-]{0,38}$/
export const ROLES = Object.freeze(['test', 'implement', 'review'])
export const TIERS = Object.freeze(['strong', 'build', 'light'])
const PRIOS = ['P0', 'P1', 'P2', 'P3']
const BODY_MAX = 65536

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isWorker = (w) => typeof w === 'string' && WORKER_RE.test(w)
const isTask = (t) => typeof t === 'string' && TASK_ID_RE.test(t)
const labelsOf = (issue) => (Array.isArray(issue?.labels) ? issue.labels.filter((l) => typeof l === 'string') : [])
const lanesOf = (issue) =>
  labelsOf(issue)
    .filter((l) => l.startsWith('lane:'))
    .map((l) => l.slice(5))
const prioRank = (p) => {
  const i = PRIOS.indexOf(p)
  return i < 0 ? PRIOS.indexOf('P2') : i
}
const prioOfIssue = (issue) =>
  prioRank(
    labelsOf(issue)
      .find((l) => l.startsWith('prio:'))
      ?.slice(5),
  )
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

// ---------------------------------------------------------------- 3.1 标记

function parseMarker(body, prefix) {
  if (typeof body !== 'string' || body.length > BODY_MAX) return null
  const open = `<!-- ${prefix} `
  const first = body.indexOf(open)
  if (first < 0 || body.indexOf(open, first + 1) >= 0) return null
  const end = body.indexOf(' -->', first + open.length)
  if (end < 0) return null
  const json = body.slice(first + open.length, end)
  if (json.includes('\n')) return null
  try {
    const v = JSON.parse(json)
    return isObj(v) ? v : null
  } catch {
    return null
  }
}

function validCore(v) {
  return isTask(v.task) && ROLES.includes(v.role) && FAMILIES.includes(v.family) && TIERS.includes(v.tier)
}

export function formatIssueMarker(m) {
  const avoid = Array.isArray(m?.avoid) ? m.avoid : []
  return `<!-- agents-task ${JSON.stringify({ task: m.task, role: m.role, family: m.family, tier: m.tier, avoid })} -->`
}

export function parseIssueMarker(body) {
  const v = parseMarker(body, 'agents-task')
  if (!v || !validCore(v)) return null
  const avoid = v.avoid === undefined ? [] : v.avoid
  if (!Array.isArray(avoid) || !avoid.every(isWorker)) return null
  return { task: v.task, role: v.role, family: v.family, tier: v.tier, avoid: [...avoid] }
}

export function formatPrMarker(m) {
  return `<!-- agents-pr ${JSON.stringify({ task: m.task, role: m.role, family: m.family, tier: m.tier, worker: m.worker, issue: m.issue })} -->`
}

export function parsePrMarker(body) {
  const v = parseMarker(body, 'agents-pr')
  if (!v || !validCore(v) || !isWorker(v.worker) || !Number.isInteger(v.issue) || v.issue <= 0) return null
  return { task: v.task, role: v.role, family: v.family, tier: v.tier, worker: v.worker, issue: v.issue }
}

// ---------------------------------------------------------------- 3.2 任务 → Issue

const ROLE_ZH = { test: '写验收测试', implement: '实现', review: '交叉评审' }

export function taskIssue({ task, role, family, tier, avoid = [] }) {
  const title = `[${task.id}] ${task.title ?? ''}`.slice(0, 256)
  const priority = PRIOS.includes(task.priority) ? task.priority : 'P2'
  const body = [
    formatIssueMarker({ task: task.id, role, family, tier, avoid }),
    '',
    `**角色**：${ROLE_ZH[role] ?? role}　**家族**：${family}　**档位**：${tier}`,
    '',
    '**验收标准**',
    '',
    String(task.accept ?? '（eng 里没有写验收标准）'),
    '',
    '做法见 docs/engineering/AGENTS-ON-GITHUB.md 与 docs/engineering/agents/。只接带 `lane:<你的工位名>` 标签的 Issue；',
    'PR 说明里写 agents-pr 标记，并写 `Refs #<本 Issue 编号>`（不要写 Closes：合并后由写回流程收尾）。本 Issue 由同步流程维护，请不要手改标记行。',
  ].join('\n')
  return { title, body, labels: ['agents', `role:${role}`, `family:${family}`, `tier:${tier}`, `prio:${priority}`] }
}

// ---------------------------------------------------------------- 3.3 同步计划

export function planSync({ wanted = [], issues = [], maxCreate = 20 } = {}) {
  const want = new Map()
  for (const w of wanted) {
    const key = `${w.task.id}#${w.role}`
    if (!want.has(key)) want.set(key, w)
  }
  const invalid = []
  const byKey = new Map()
  for (const issue of issues) {
    if (issue?.state !== 'open' || !labelsOf(issue).includes('agents')) continue
    const m = parseIssueMarker(issue.body)
    if (!m) {
      invalid.push(issue.number)
      continue
    }
    const key = `${m.task}#${m.role}`
    if (!byKey.has(key)) byKey.set(key, [])
    byKey.get(key).push({ issue, m })
  }
  const close = []
  const relabel = []
  const create = []
  for (const [key, list] of byKey) {
    list.sort((a, b) => a.issue.number - b.issue.number)
    for (const extra of list.slice(1)) close.push({ number: extra.issue.number, reason: 'duplicate' })
    const { issue } = list[0]
    const w = want.get(key)
    if (!w) {
      close.push({ number: issue.number, reason: 'not-ready' })
      continue
    }
    if (lanesOf(issue).length) continue
    const labels = labelsOf(issue)
    const add = []
    const remove = []
    for (const [kind, value] of [
      ['family', w.family],
      ['tier', w.tier],
    ]) {
      const cur = labels.filter((l) => l.startsWith(`${kind}:`))
      if (cur.length === 1 && cur[0] === `${kind}:${value}`) continue
      add.push(`${kind}:${value}`)
      remove.push(...cur.filter((l) => l !== `${kind}:${value}`))
    }
    if (add.length || remove.length) relabel.push({ number: issue.number, add, remove })
  }
  const missing = [...want.entries()]
    .filter(([key]) => !byKey.has(key))
    .map(([, w]) => w)
    .sort((a, b) => prioRank(a.task.priority) - prioRank(b.task.priority) || cmp(a.task.id, b.task.id) || cmp(a.role, b.role))
  for (const w of missing.slice(0, Math.max(0, maxCreate))) create.push(taskIssue(w))
  close.sort((a, b) => a.number - b.number)
  relabel.sort((a, b) => a.number - b.number)
  invalid.sort((a, b) => a - b)
  return { create, close, relabel, invalid }
}

// ---------------------------------------------------------------- 3.4 分派

function rosterWorkers(roster) {
  const list = Array.isArray(roster?.workers) ? roster.workers : []
  return list.filter((w) => isObj(w) && isWorker(w.name) && Array.isArray(w.families) && w.families.length > 0)
}

export function planDispatch({ issues = [], roster } = {}) {
  const workers = rosterWorkers(roster)
  const names = new Set(workers.map((w) => w.name))
  const max = Number.isInteger(roster?.maxPerWorker) && roster.maxPerWorker > 0 ? roster.maxPerWorker : 1
  const open = issues.filter((i) => i?.state === 'open' && labelsOf(i).includes('agents'))
  const load = new Map(workers.map((w) => [w.name, 0]))
  const stale = []
  for (const issue of open)
    for (const lane of lanesOf(issue)) {
      if (load.has(lane)) load.set(lane, load.get(lane) + 1)
      else if (!names.has(lane)) stale.push({ number: issue.number, lane })
    }
  const candidates = open
    .filter((i) => !lanesOf(i).length && !labelsOf(i).includes('agents:hold'))
    .map((issue) => ({ issue, m: parseIssueMarker(issue.body) }))
    .filter((c) => c.m)
    .sort((a, b) => prioOfIssue(a.issue) - prioOfIssue(b.issue) || a.issue.number - b.issue.number)
  const assign = []
  for (const { issue, m } of candidates) {
    const fit = workers
      .filter(
        (w) => w.families.includes(m.family) && (!Array.isArray(w.tiers) || w.tiers.includes(m.tier)) && !m.avoid.includes(w.name) && load.get(w.name) < max,
      )
      .sort((a, b) => load.get(a.name) - load.get(b.name) || cmp(a.name, b.name))
    const w = fit[0]
    if (!w) continue
    assign.push({ number: issue.number, lane: w.name })
    load.set(w.name, load.get(w.name) + 1)
  }
  stale.sort((a, b) => a.number - b.number || cmp(a.lane, b.lane))
  return { assign, stale }
}

// ---------------------------------------------------------------- 3.5 PR 策略检查

const FORBIDDEN_PREFIXES = ['.github/', '.claude/', 'claude/', 'gpt/', 'gemini/', 'Claude outputs/', 'tools/accept/', 'tools/eng/github/', '.eng/']
const FORBIDDEN_FILES = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', 'tools/eng/collab.mjs']
const LOCKS_DIR = '.eng/test-locks/'

// 代理说明文件在任何目录下都不能改（Codex 会读子目录里的 AGENTS.md）
const AGENT_DOCS = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']
const forbidden = (p) => FORBIDDEN_FILES.includes(p) || AGENT_DOCS.includes(p.split('/').at(-1)) || FORBIDDEN_PREFIXES.some((x) => p.startsWith(x))
const isTestPath = (p) => {
  const parts = p.split('/')
  const name = parts.at(-1)
  return parts.slice(0, -1).some((s) => ['test', 'tests', '__tests__', 'fixtures'].includes(s)) || /\.(test|spec)\./.test(name)
}

export function policyProblems({ pr, issue, files = [], lockedPaths = [] } = {}) {
  const m = parsePrMarker(pr?.body)
  if (!m) return ['PR 说明里没有合法的 agents-pr 标记']
  const problems = []
  const head = String(pr?.headRef ?? '')
  if (!head.startsWith('claude/') && !head.startsWith('agent/')) problems.push(`分支 ${head} 不是 claude/ 或 agent/ 开头`)
  if (!issue) problems.push(`找不到 Issue #${m.issue}`)
  else {
    const im = parseIssueMarker(issue.body)
    if (issue.state !== 'open') problems.push(`Issue #${issue.number} 不是开着的`)
    if (issue.number !== m.issue) problems.push(`Issue 编号 ${issue.number} 与标记的 ${m.issue} 不同`)
    if (!im) problems.push(`Issue #${issue.number} 没有合法的 agents-task 标记`)
    else if (im.task !== m.task || im.role !== m.role || im.family !== m.family) problems.push(`Issue #${issue.number} 的任务、角色或家族与 PR 标记不同`)
    if (!labelsOf(issue).includes(`lane:${m.worker}`)) problems.push(`Issue #${issue.number} 没有分派给 ${m.worker}`)
  }
  if (!files.length) {
    problems.push('PR 没有改动任何文件')
    return problems
  }
  const locked = new Set(lockedPaths)
  let newLocks = 0
  for (const f of files) {
    const paths = [f.path, ...(f.status === 'renamed' && f.previous ? [f.previous] : [])]
    const newLock = m.role === 'test' && f.status === 'added' && f.path.startsWith(LOCKS_DIR)
    if (newLock) newLocks++
    for (const p of paths) if (forbidden(p) && !(newLock && p === f.path)) problems.push(`不能改 ${p}`)
    if (m.role === 'test' && !newLock && !forbidden(f.path) && !isTestPath(f.path)) problems.push(`写测试的 PR 只能改测试路径：${f.path}`)
    // 锁定的测试谁都不能改、删、改名（写测试的 PR 也不能借机改别的任务已锁定的测试）
    if (f.status !== 'added' && paths.some((p) => locked.has(p))) problems.push(`不能改锁定的测试：${paths.find((p) => locked.has(p))}`)
  }
  if (m.role === 'test' && newLocks === 0) problems.push('写测试的 PR 必须新增 .eng/test-locks/ 下的锁定清单')
  if (m.role === 'review') {
    const want = `docs/engineering/reviews/${reviewedTaskOf(m.task)}-cross-review.md`
    const ok = files.length === 1 && files[0].path === want && ['added', 'modified'].includes(files[0].status)
    if (!ok) problems.push(`评审的 PR 只能新增或修改 ${want} 这一个文件`)
  }
  return problems
}

// ---------------------------------------------------------------- 3.6 合并后写回

// task、history 是规格里的输入，现在的步骤不依赖它们（留给以后按状态跳步）
export function writebackSteps({ marker, mergedSha, review } = {}) {
  const agentId = `${marker.worker}.${marker.family}`
  const id = marker.task
  const eng = (...args) => ({ kind: 'eng', args })
  if (marker.role === 'test') {
    return [
      {
        kind: 'history',
        task: id,
        patch: { testsLocked: true, testAuthor: marker.family, testTier: marker.tier, testAuthorWorker: marker.worker, testsSha: mergedSha },
      },
      eng('task', 'note', id, '--text', `验收测试由 ${marker.worker}（${marker.family}:${marker.tier}）写完并锁定，合并提交 ${String(mergedSha).slice(0, 10)}`),
    ]
  }
  if (marker.role === 'implement') {
    return [
      eng('task', 'claim', id, '--agent', agentId),
      { kind: 'test-run', task: id, suite: 'gate', command: 'pnpm accept' },
      eng('task', 'set', id, '--status', 'testing'),
      eng('task', 'set', id, '--status', 'passed', '--evidence', '$EVIDENCE'),
      {
        kind: 'history',
        task: id,
        patch: { implementer: marker.family, implementerTier: marker.tier, implementerWorker: marker.worker, mergedSha },
      },
      eng('task', 'note', id, '--text', `由 ${marker.worker}（${marker.family}:${marker.tier}）实现，合并提交 ${String(mergedSha).slice(0, 10)}`),
      { kind: 'checkpoint', note: `合并 ${id}（实现，${marker.worker}）` },
    ]
  }
  // review
  if (review?.ok !== true || !['APPROVED', 'CHANGES_REQUESTED'].includes(review.verdict))
    return [{ kind: 'error', message: `评审报告没通过校验：${(review?.problems ?? []).join('；') || '没有结论'}` }]
  const orig = reviewedTaskOf(id)
  const why = `交叉评审 ${id} 要求修改`
  const steps = [
    eng('task', 'claim', id, '--agent', agentId),
    {
      kind: 'test-run',
      task: id,
      suite: 'review',
      command: `node tools/eng/collab.mjs verify-review docs/engineering/reviews/${orig}-cross-review.md`,
    },
    eng('task', 'set', id, '--status', 'testing'),
    eng('task', 'set', id, '--status', 'passed', '--evidence', '$EVIDENCE'),
    eng('task', 'set', id, '--status', 'completed'),
  ]
  if (review.verdict === 'APPROVED') steps.push(eng('task', 'set', orig, '--status', 'completed'))
  else
    steps.push(
      eng('task', 'set', orig, '--status', 'in_progress', '--agent', agentId, '--reason', why),
      eng('task', 'release', orig, '--agent', agentId, '--to', 'ready', '--reason', why),
      { kind: 'history', task: orig, patch: { failures: 0, xrVerdict: 'CHANGES_REQUESTED' } },
    )
  steps.push({ kind: 'history', task: id, patch: { reviewer: marker.family, verdict: review.verdict } })
  steps.push({ kind: 'checkpoint', note: `交叉评审 ${id} 结项：${orig} ${review.verdict === 'APPROVED' ? 'completed' : '退回重做'}` })
  return steps
}

// ---------------------------------------------------------------- 3.7 就绪任务 → wanted

export function wantedFromReady({ ready = [], history = {}, config = {}, roster } = {}) {
  const hostFamilies = [...new Set(rosterWorkers(roster).flatMap((w) => w.families))]
  const out = []
  for (const task of ready) {
    const placement = config?.placement && Object.hasOwn(config.placement, task.id) ? config.placement[task.id] : 'cloud'
    if (placement !== 'cloud') continue
    const h = isObj(history) && Object.hasOwn(history, task.id) ? history[task.id] : undefined
    if (h?.exhausted) continue
    const role = roleFor(task, config, h)
    const pick = chooseAgent({ task, role, config, pools: { pools: {} }, nowMs: 0, history: h, hostFamilies })
    if (!pick?.family) continue
    const other = role === 'implement' ? h?.testAuthorWorker : role === 'test' ? h?.implementerWorker : null
    out.push({
      task: { id: task.id, title: task.title, priority: task.priority, accept: task.accept },
      role,
      family: pick.family,
      tier: pick.tier,
      avoid: other ? [other] : [],
    })
  }
  return out
}

// ---------------------------------------------------------------- 3.8 要登记的交叉评审

export function pendingReviews({ tasks = [], history = {} } = {}) {
  const ids = tasks.map((t) => t.id)
  const out = []
  for (const t of tasks) {
    if (t.status !== 'passed' || String(t.id).startsWith('XR-')) continue
    const h = isObj(history) && Object.hasOwn(history, t.id) ? history[t.id] : undefined
    if (!h?.mergedSha || h.xrFor === h.mergedSha) continue
    const open = tasks.find((x) => String(x.id).startsWith('XR-') && reviewedTaskOf(x.id) === t.id && !['completed', 'failed', 'blocked'].includes(x.status))
    out.push(
      open
        ? { task: t.id, xr: open.id, existing: true, implementer: h.implementer ?? null }
        : { task: t.id, xr: reviewTaskId(t.id, ids), existing: false, implementer: h.implementer ?? null },
    )
  }
  return out.sort((a, b) => cmp(a.task, b.task))
}

// ---------------------------------------------------------------- 3.9 git diff --raw -z

const MODE_RE = /^[0-7]{6}$/

export function parseRawDiff(text) {
  if (typeof text !== 'string') return null
  if (text === '') return []
  const parts = text.split('\0')
  if (parts.at(-1) === '') parts.pop()
  const out = []
  let i = 0
  while (i < parts.length) {
    const head = parts[i++]
    if (!head.startsWith(':')) return null
    const fields = head.slice(1).split(' ')
    if (fields.length !== 5) return null
    const [oldMode, newMode, , , st] = fields
    if (!MODE_RE.test(oldMode) || !MODE_RE.test(newMode)) return null
    let status = null
    let two = false
    if (/^R\d+$/.test(st)) [status, two] = ['renamed', true]
    else if (/^C\d+$/.test(st)) [status, two] = ['added', true]
    else if (st === 'A') status = 'added'
    else if (st === 'D') status = 'removed'
    else if (st === 'M' || st === 'T') status = 'modified'
    else return null
    const a = parts[i++]
    if (!a) return null
    if (two) {
      const b = parts[i++]
      if (!b) return null
      out.push(status === 'renamed' ? { path: b, status, previous: a, mode: newMode } : { path: b, status, mode: newMode })
    } else out.push({ path: a, status, mode: status === 'removed' ? oldMode : newMode })
  }
  return out
}

// ---------------------------------------------------------------- 3.10 复用单机调度器的改动检查

const RULE_ZH = {
  'unsafe-path': '路径里有控制字符、引号或反斜杠',
  'agent-config': '代理配置',
  'git-attributes': 'git 属性文件',
  'state-file': '工程状态文件',
  'process-exit': '非测试代码里新加了 process.exit 之类',
  'other-locked-test': '锁定的测试',
  'manifest-modified': '已有的锁定清单',
  'foreign-manifest': '不是本任务的锁定清单',
  link: '符号链接或子模块',
  'existing-test': '实现不能改、删、改名已有的测试',
  'gate-definition': '门禁与工程工具',
  'gate-script': 'package.json 里的门禁脚本',
  'package-manifest': '依赖清单',
  'test-config': '测试与构建配置',
}

export function changeFindings({ role, task, files = [], diff = '', lockedPaths = [], lockManifests = [] } = {}) {
  const list = Array.isArray(files) ? files : []
  const changed = []
  for (const f of list) {
    changed.push(f.path)
    if (f.status === 'renamed' && f.previous) changed.push(f.previous)
  }
  const collect = () => {
    const out = []
    const seen = new Set()
    const add = (path, rule, extra = '') => {
      const k = `${path}\u0000${rule}`
      if (seen.has(k)) return
      seen.add(k)
      out.push(`${RULE_ZH[rule] ?? rule}：${path}${extra}`)
    }
    return { out, add }
  }
  const r = collect()
  const h = collect()
  const paths = changedPathViolations({ role, changed, diff })
  for (const v of extraGateViolations({ changed })) r.add(v.path, v.rule)
  for (const v of paths) if (v.rule === 'state-file') r.add(v.path, v.rule)
  for (const v of exitCallViolations({ diff })) r.add(v.path, v.rule)
  for (const v of lockedTestViolations({ role, taskId: task, changed, lockedPaths, manifests: lockManifests })) r.add(v.path, v.rule)
  for (const f of list) if (f.status !== 'removed' && (f.mode === '120000' || f.mode === '160000')) r.add(f.path, 'link')
  if (role === 'implement')
    for (const f of list) {
      if (f.status === 'added') continue
      if ([f.path, f.previous].some((p) => typeof p === 'string' && p && isSafetyTestPath(p)))
        r.add(f.path, 'existing-test', f.status === 'renamed' && f.previous ? `（原 ${f.previous}）` : '')
    }
  for (const v of paths) if (v.rule === 'gate-definition' || v.rule === 'gate-script') h.add(v.path, v.rule)
  for (const v of manifestViolations({ changed })) h.add(v.path, v.rule)
  return { reject: r.out, human: h.out }
}

// ---------------------------------------------------------------- 3.11 只认流水线自己建、自己分派的 Issue

export function trustProblems({ marker, issue, roster, wanted = [], laneActor = null, botLogin = 'github-actions[bot]' } = {}) {
  if (!issue) return [`找不到 Issue #${marker?.issue}`]
  const problems = []
  if (issue.isPr) problems.push(`#${issue.number} 是 PR，不是 Issue`)
  if (!labelsOf(issue).includes('agents')) problems.push(`Issue #${issue.number} 没有 agents 标签`)
  if (issue.author !== botLogin) problems.push(`Issue #${issue.number} 不是同步流程建的（建的人是 ${issue.author ?? '未知'}）`)
  if (laneActor !== botLogin) problems.push(`Issue #${issue.number} 的 lane:${marker.worker} 不是分派流程贴的（贴的人是 ${laneActor ?? '没有记录'}）`)
  const w = rosterWorkers(roster).find((x) => x.name === marker.worker)
  if (!w) problems.push(`名单里没有工位 ${marker.worker}`)
  else {
    if (!w.families.includes(marker.family)) problems.push(`工位 ${marker.worker} 不做 ${marker.family}`)
    if (Array.isArray(w.tiers) && !w.tiers.includes(marker.tier)) problems.push(`工位 ${marker.worker} 不做 ${marker.tier} 档`)
  }
  const want = (Array.isArray(wanted) ? wanted : []).find((x) => x?.task?.id === marker.task && x.role === marker.role)
  if (!want) problems.push(`${marker.task} 现在不需要做“${marker.role}”这一步`)
  else {
    if (want.family !== marker.family) problems.push(`${marker.task} 的这一步现在派给 ${want.family}，不是 ${marker.family}`)
    if (Array.isArray(want.avoid) && want.avoid.includes(marker.worker)) problems.push(`工位 ${marker.worker} 不能接 ${marker.task} 的这一步（避开名单）`)
  }
  return problems
}

// ---------------------------------------------------------------- 3.12 写回闸门

export function writebackGate({ pr, marker, issue, policyRuns = [], lastEditedAt = null, history = {} } = {}) {
  if (!marker) return ['PR 说明里没有合法的 agents-pr 标记']
  const problems = []
  if (pr?.baseRef !== 'main') problems.push(`PR 的目标分支是 ${pr?.baseRef}，不是 main`)
  const head = String(pr?.headRef ?? '')
  if (!head.startsWith('claude/') && !head.startsWith('agent/')) problems.push(`分支 ${head} 不是 claude/ 或 agent/ 开头`)
  const merged = Date.parse(pr?.mergedAt)
  let latest = null
  let latestAt = Number.NEGATIVE_INFINITY
  for (const r of Array.isArray(policyRuns) ? policyRuns : []) {
    if (r?.name !== 'agents-policy' || r.headSha !== pr?.headSha || r.app !== 'github-actions' || !r.completedAt) continue
    const at = Date.parse(r.completedAt)
    if (!(at <= merged)) continue
    if (at >= latestAt) [latest, latestAt] = [r, at]
  }
  if (!latest) problems.push('合并前没有 agents-policy 的检查记录')
  else {
    if (latest.conclusion !== 'success') problems.push(`合并前最后一次 agents-policy 的结论是 ${latest.conclusion ?? '没有'}`)
    if (lastEditedAt && Date.parse(lastEditedAt) > Date.parse(latest.startedAt)) problems.push('PR 说明在最后一次策略检查开始之后被改过')
  }
  const im = issue ? parseIssueMarker(issue.body) : null
  if (!issue || issue.number !== marker.issue || !im || im.task !== marker.task || im.role !== marker.role || im.family !== marker.family)
    problems.push(`Issue #${marker.issue} 不存在，或它的标记与 PR 标记对不上`)
  if (marker.role === 'review') {
    const orig = reviewedTaskOf(marker.task)
    const h = isObj(history) && Object.hasOwn(history, orig) ? history[orig] : undefined
    if (h?.implementer && h.implementer === marker.family) problems.push(`${orig} 是 ${marker.family} 实现的，不能由同一家族评审`)
  }
  return problems
}

// ---------------------------------------------------------------- 3.13 大小写冲突与 .lfsconfig

const prefixesOf = (p) => {
  const parts = p.split('/')
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
}
const isLfsConfig = (p) => typeof p === 'string' && p.split('/').at(-1).toLowerCase() === '.lfsconfig'

export function pathProblems({ files = [], basePaths = [] } = {}) {
  const list = Array.isArray(files) ? files : []
  const known = new Set()
  for (const p of Array.isArray(basePaths) ? basePaths : []) if (typeof p === 'string' && p) for (const q of prefixesOf(p)) known.add(q)
  const knownLower = new Map()
  for (const q of known) if (!knownLower.has(q.toLowerCase())) knownLower.set(q.toLowerCase(), q)
  const fresh = list.map((f) => ((f?.status === 'added' || f?.status === 'renamed') && typeof f.path === 'string' && f.path ? prefixesOf(f.path) : null))
  const freshLower = new Map()
  for (const ps of fresh)
    for (const q of ps ?? []) {
      const l = q.toLowerCase()
      if (!freshLower.has(l)) freshLower.set(l, new Set())
      freshLower.get(l).add(q)
    }
  const out = []
  list.forEach((f, i) => {
    for (const q of fresh[i] ?? []) {
      if (known.has(q)) continue
      const l = q.toLowerCase()
      if (knownLower.has(l)) {
        out.push(`大小写与已有路径冲突：${f.path}（已有 ${knownLower.get(l)}）`)
        break
      }
      if ([...freshLower.get(l)].some((x) => x !== q)) {
        out.push(`同一次改动里有只差大小写的路径：${f.path}`)
        break
      }
    }
    for (const p of [f?.path, f?.status === 'renamed' ? f.previous : null]) if (isLfsConfig(p)) out.push(`不能改 git-lfs 配置：${p}`)
  })
  return out
}

// ---------------------------------------------------------------- 3.14 没有标记的 PR

export function manualProblems({ headRef, files = [], lockedPaths = [], manualBy = null, owners = [] } = {}) {
  const own = Array.isArray(owners) ? owners : []
  if (typeof manualBy === 'string' && own.includes(manualBy)) return []
  const out = []
  const head = String(headRef ?? '')
  if (head.startsWith('claude/') || head.startsWith('agent/'))
    out.push('流水线分支的 PR 必须在说明里写 agents-pr 标记；人工的 PR 请所有者贴 agents:manual 标签')
  const paths = []
  for (const f of Array.isArray(files) ? files : []) {
    if (typeof f?.path === 'string') paths.push(f.path)
    if (f?.status === 'renamed' && typeof f.previous === 'string') paths.push(f.previous)
  }
  const uniq = [...new Set(paths)]
  for (const p of uniq) if (p.startsWith('.eng/')) out.push(`没有流水线标记的 PR 改了工程状态 ${p}：要所有者贴 agents:manual`)
  const locked = new Set(Array.isArray(lockedPaths) ? lockedPaths : [])
  for (const p of uniq) if (locked.has(p)) out.push(`没有流水线标记的 PR 改了锁定的测试 ${p}：要所有者贴 agents:manual`)
  return out
}

// ---------------------------------------------------------------- 3.15 工位自驱 PR

// 已废弃（ENG-19 起由 3.16 取代），不得接入 policy；保留导出仅为兼容旧测试
export function formatAutoMarker(m) {
  return `<!-- agents-auto ${JSON.stringify({ task: m.task, worker: m.worker })} -->`
}

// 已废弃（ENG-19 起由 3.16 取代），不得接入 policy；保留导出仅为兼容旧测试
export function parseAutoMarker(body) {
  const v = parseMarker(body, 'agents-auto')
  if (!v || !isTask(v.task) || !isWorker(v.worker)) return null
  return { task: v.task, worker: v.worker }
}

// 已废弃（ENG-19 起由 3.16 取代），不得接入 policy；保留导出仅为兼容旧测试
export function autoProblems({ marker, headRef, files = [], lockedPaths = [], lockManifests = [], roster, author, sameRepo } = {}) {
  if (!isObj(marker)) return ['自驱 PR 的说明里要有恰好一行合法的 agents-auto 标记']
  const out = []
  const head = String(headRef ?? '')
  if (!(head.startsWith('claude/') || head.startsWith('agent/'))) out.push('自驱 PR 的分支要以 claude/ 或 agent/ 开头')
  const listed = rosterWorkers(roster).some((w) => w.name === marker.worker && w.kind === 'claude-routine')
  if (!listed) out.push(`工位 ${String(marker.worker)} 不是名单里的 claude-routine 工位`)
  if (typeof author !== 'string' || author.toLowerCase() !== marker.worker) out.push(`自驱 PR 要由工位 ${String(marker.worker)} 对应的 GitHub 账号自己开`)
  if (sameRepo !== true) out.push('自驱 PR 的分支要在本仓库里（fork 来的不算）')
  const list = Array.isArray(files) ? files : []
  if (list.length === 0) out.push('PR 没有任何改动')
  const paths = []
  for (const f of list) for (const p of [f?.path, f?.status === 'renamed' ? f.previous : null]) if (typeof p === 'string' && !paths.includes(p)) paths.push(p)
  const locked = new Set(Array.isArray(lockedPaths) ? lockedPaths : [])
  for (const p of paths) if (locked.has(p)) out.push(`自驱 PR 改了锁定的测试 ${p}`)
  const manifests = new Set(Array.isArray(lockManifests) ? lockManifests : [])
  for (const p of paths) if (manifests.has(p)) out.push(`自驱 PR 改了已有的锁定清单 ${p}（只能新增清单）`)
  return out
}

// ---------------------------------------------------------------- 3.16 领取即授权的 PR

const TITLE_TASK_RE = /^[A-Z][A-Z0-9]*(?:-[A-Za-z0-9]+)+$/

export function titleTaskIds(title) {
  if (typeof title !== 'string') return []
  const out = []
  for (const m of title.matchAll(/\[([^[\]]*)\]/g)) {
    const id = m[1]
    if (id.length <= 64 && TITLE_TASK_RE.test(id) && !out.includes(id)) out.push(id)
  }
  return out
}

const PROTECTED_PREFIXES = ['.github/', 'tools/', 'infra/deploy/', 'infra/environments/']
const PROTECTED_DIRS = new Set(['.claude', '.agents', '.gemini', '.codex'])
const PROTECTED_NAMES = new Set(['claude.md', 'agents.md', 'gemini.md', '.mcp.json', '.gitattributes', '.gitmodules', '.lfsconfig'])

export function isProtectedPath(p) {
  if (typeof p !== 'string') return false
  const lower = p.toLowerCase()
  if (lower === 'package.json') return true
  if (PROTECTED_PREFIXES.some((x) => lower.startsWith(x))) return true
  const parts = lower.split('/')
  const name = parts.at(-1)
  if (parts.slice(0, -1).some((d) => PROTECTED_DIRS.has(d))) return true
  if (PROTECTED_NAMES.has(name)) return true
  return name === '.env' || name.startsWith('.env.')
}

const REVIEW_FILE_RE = /^docs\/engineering\/reviews\/(.+)-cross-review\.md$/
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const mentions = (title, id) => typeof title === 'string' && new RegExp(`(^|[^A-Za-z0-9-])${escRe(id)}($|[^A-Za-z0-9-])`).test(title)
const ownClaim = (claims, id) => (isObj(claims) && Object.hasOwn(claims, id) && isObj(claims[id]) ? claims[id] : null)
const WRITE_PERMS = ['admin', 'maintain', 'write']

export function claimedPrProblems({
  headRef,
  title,
  prNumber,
  author,
  sameRepo,
  permission,
  files = [],
  lockedPaths = [],
  lockManifests = [],
  claims,
  pulls = [],
  manualBy = null,
  owners = [],
} = {}) {
  if (typeof manualBy === 'string' && Array.isArray(owners) && owners.includes(manualBy)) return []
  const out = []
  const head = String(headRef ?? '')
  if (!(head.startsWith('claude/') || head.startsWith('agent/'))) out.push('自动合并的 PR 分支要以 claude/ 或 agent/ 开头')
  if (sameRepo !== true) out.push('PR 的分支要在本仓库里（fork 来的不算）')
  if (!WRITE_PERMS.includes(permission)) out.push(`开 PR 的账号 ${typeof author === 'string' ? author : '（未知）'} 对本仓库没有写权限（或权限读不到）`)
  const list = Array.isArray(files) ? files : []
  if (list.length === 0) out.push('PR 没有任何改动')
  const tasks = titleTaskIds(title)
  if (tasks.length === 0) out.push('PR 标题里要写领取的任务编号，形如 [FRZ-09]（先 task claim，再开 PR）')
  for (const id of tasks) {
    const c = ownClaim(claims, id)
    if (!c || typeof c.branch !== 'string' || !c.branch) out.push(`任务 ${id} 在 eng-claims 上没有领取记录：先在本分支运行 task claim ${id}，再触发重跑`)
    else if (c.branch !== head) out.push(`任务 ${id} 在 eng-claims 上由分支 ${c.branch} 领取，不是本分支`)
  }
  for (const id of tasks) {
    if (!id.startsWith('XR-')) continue
    const orig = reviewedTaskOf(id)
    const same =
      tasks.includes(orig) ||
      ownClaim(claims, orig)?.branch === head ||
      (Array.isArray(pulls) ? pulls : []).some((p) => isObj(p) && p.number !== prNumber && p.headRef === head && mentions(p.title, orig))
    if (same) out.push(`交叉评审 ${id} 不能由实现 ${orig} 的同一个分支来做：换一个会话（分支）评审`)
  }
  const paths = []
  for (const f of list) for (const p of [f?.path, f?.status === 'renamed' ? f.previous : null]) if (typeof p === 'string' && !paths.includes(p)) paths.push(p)
  for (const p of paths) {
    const t = REVIEW_FILE_RE.exec(p)?.[1]
    if (t !== undefined && !tasks.some((id) => id.startsWith('XR-') && reviewedTaskOf(id) === t))
      out.push(`评审报告 ${p} 只能出现在标题含 [XR-${t}] 的评审 PR 里`)
  }
  const locked = new Set(Array.isArray(lockedPaths) ? lockedPaths : [])
  for (const p of paths) if (locked.has(p)) out.push(`改了锁定的测试 ${p}`)
  const manifests = new Set(Array.isArray(lockManifests) ? lockManifests : [])
  for (const p of paths) if (manifests.has(p)) out.push(`改了已有的锁定清单 ${p}（只能新增清单）`)
  for (const p of paths) if (isProtectedPath(p)) out.push(`改了受保护的路径 ${p}：要在当前 head 上贴 agents:manual（有写权限的会话可以自己贴，不需要所有者批准）`)
  return out
}

// ---------------------------------------------------------------- 3.17 认领后仍不放过的底线（所有者 2026-12-12）

/**
 * 会话可以自己贴 agents:manual 之后（3.17），标签放行也绕不过的底线：锁定的测试与已有的锁定清单。
 * 只在 manualBy 有效、上面的函数整体短路时由策略检查追加调用。不修改入参。
 */
export function lockedChangeProblems({ files = [], lockedPaths = [], lockManifests = [] } = {}) {
  const paths = []
  for (const f of Array.isArray(files) ? files : [])
    for (const p of [f?.path, f?.status === 'renamed' ? f.previous : null]) if (typeof p === 'string' && !paths.includes(p)) paths.push(p)
  const locked = new Set(Array.isArray(lockedPaths) ? lockedPaths : [])
  const manifests = new Set(Array.isArray(lockManifests) ? lockManifests : [])
  const out = []
  for (const p of paths) if (locked.has(p)) out.push(`改了锁定的测试 ${p}（贴了 agents:manual 也不放行）`)
  for (const p of paths) if (manifests.has(p)) out.push(`改了已有的锁定清单 ${p}（只能新增清单，贴了 agents:manual 也不放行）`)
  return out
}

/**
 * 3.18 同一个 PR 里登记的新任务：基线（main）台账加上 PR 合并树里**新增**的任务（基线没有的编号）。
 * 基线已有的编号一律以基线为准（PR 改不了已完成任务的状态）。基线读不到返回 null（不放宽，交给原规则）。不修改入参。
 */
export function effectiveStateTasks(baseTasks, mergedTasks) {
  if (!isObj(baseTasks)) return null
  const out = { ...baseTasks }
  if (isObj(mergedTasks))
    for (const [id, t] of Object.entries(mergedTasks)) if (!Object.hasOwn(baseTasks, id) && isObj(t)) out[id] = { ...t, addedInPr: true }
  return out
}

/** 贴 agents:manual 算数的登录名：workers.json 的 owners 加上 labelers（机器人账号），只收非空字符串、去重 */
export function manualLabelers(r) {
  const out = []
  for (const k of ['owners', 'labelers'])
    for (const x of Array.isArray(r?.[k]) ? r[k] : []) if (typeof x === 'string' && x && !out.includes(x)) out.push(x)
  return out
}

// ---------------------------------------------------------------- FIX-ENG-19 加固规则（H2 / L1 / M2）

const PKG_MGR_CONFIG_NAMES = new Set(['.npmrc', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', '.pnpmfile.cjs', '.pnpmfile.mjs', '.envrc'])

/** H2 / L1：任意目录下的包管理器配置（可能篡改 script-shell/依赖解析）及扩展 .env* 变体 */
export function isPackageManagerConfigPath(p) {
  if (typeof p !== 'string') return false
  const lower = p.toLowerCase()
  const name = lower.split('/').at(-1) ?? ''
  if (PKG_MGR_CONFIG_NAMES.has(name)) return true
  return name.startsWith('.env-')
}

const XR_ALLOWED_ROOT_FILES = new Set(['TASKS.md', 'PROGRESS.md', 'HANDOVER.md', 'BLOCKERS.md', 'DEVELOPMENT.html'])

function isAllowedXrPath(p, allowedReviewFiles) {
  if (allowedReviewFiles.has(p)) return true
  if (p.startsWith('.eng/') || p.startsWith('任务进度/')) return true
  return XR_ALLOWED_ROOT_FILES.has(p)
}

/**
 * FIX-ENG-19 运行时加固版策略校验（在保留原 claimedPrProblems 完整向后兼容基础上叠加 H2/L1/M2）：
 * - H2/L1：拦截 .npmrc / pnpm-workspace.yaml / pnpm-lock.yaml / .pnpmfile.cjs/.mjs / .envrc / .env-*（除非所有者贴 agents:manual）
 * - M2(a)：XR PR 仅允许改动对应评审报告与工程状态/日志文档，严禁夹带业务代码
 * - M2(b)：传入 stateTasks 时，标题任务编号须在 .eng/state.json 中存在且未完成（status !== 'completed'）
 * - M2(c)：XR 独立性同时校验 claims[orig].agent !== claims[xr].agent，阻止同 agent 换分支自审
 */
export function hardenedClaimedPrProblems(input = {}) {
  const { files = [], title, claims, stateTasks = null, mergeErrors = [], manualBy = null, owners = [] } = input
  if (typeof manualBy === 'string' && Array.isArray(owners) && owners.includes(manualBy)) return []
  const out = [...(Array.isArray(mergeErrors) ? mergeErrors : []), ...claimedPrProblems(input)]
  const list = Array.isArray(files) ? files : []
  const paths = []
  for (const f of list) {
    for (const p of [f?.path, f?.status === 'renamed' ? f.previous : null]) {
      if (typeof p === 'string' && !paths.includes(p)) paths.push(p)
    }
  }
  for (const p of paths) {
    if (isPackageManagerConfigPath(p)) {
      out.push(`改了受保护的包管理器或环境配置 ${p}：要在当前 head 上贴 agents:manual（有写权限的会话可以自己贴，不需要所有者批准）`)
    }
  }
  const tasks = titleTaskIds(title)
  if (isObj(stateTasks)) {
    for (const id of tasks) {
      if (!Object.hasOwn(stateTasks, id) || !isObj(stateTasks[id])) {
        out.push(`标题任务 ${id} 在 .eng/state.json 中不存在，禁止自动放行`)
      } else if (stateTasks[id].status === 'completed') {
        out.push(`标题任务 ${id} 已完成（completed），不可重复用于自动放行`)
      }
    }
  }
  const xrTasks = tasks.filter((id) => id.startsWith('XR-'))
  if (xrTasks.length > 0) {
    const allowedReviews = new Set(xrTasks.map((id) => `docs/engineering/reviews/${reviewedTaskOf(id)}-cross-review.md`))
    for (const p of paths) {
      if (!isAllowedXrPath(p, allowedReviews)) {
        out.push(`交叉评审 PR 仅允许改动对应评审报告与工程状态文档，不允许改动 ${p}`)
      }
    }
    for (const id of xrTasks) {
      const orig = reviewedTaskOf(id)
      const xrAgent = ownClaim(claims, id)?.agent
      const origAgent = ownClaim(claims, orig)?.agent
      if (typeof xrAgent === 'string' && xrAgent && typeof origAgent === 'string' && origAgent && xrAgent === origAgent) {
        out.push(`交叉评审 ${id} 不能由与实现 ${orig} 相同的 agent（${xrAgent}）执行`)
      }
    }
  }
  return out
}
