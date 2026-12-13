// ENG-22：事件驱动自动合并判定（纯函数，失败关闭，不依赖 GitHub Enterprise 或 Merge Queue）。
// 核心底线：同 headSha 上来自 main 工作流的 agents-policy + agents-ci 均最新成功、无急停、非草稿、同仓、协作者写权限、无暂停标签。

export const HOLD_LABELS = ['agents:hold', 'do-not-merge']
export const WRITE_PERMISSIONS = ['admin', 'maintain', 'write']
export const REQUIRED_CHECK_WORKFLOWS = {
  policy: { name: 'agents-policy', path: '.github/workflows/agents-policy.yml', event: 'pull_request_target' },
  ci: { name: 'agents-ci', path: '.github/workflows/agents-ci.yml', event: 'pull_request' },
}

const SHA_RE = /^[0-9a-f]{40}$/
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

/**
 * 核验 check-run 所属的 workflow_run 确来自 main 上对应路径与事件（防止同名伪造检查）。
 */
export function isAuthenticWorkflowRun({ run, expectedPath, expectedEvent, prNumber, baseRef = 'main' } = {}) {
  if (!isObj(run)) return false
  const p = String(run.path ?? '')
  if (p !== expectedPath && p !== `${expectedPath}@refs/heads/${baseRef}`) return false
  if (run.event !== expectedEvent) return false
  if (Array.isArray(run.pull_requests) && run.pull_requests.length > 0) {
    return run.pull_requests.some((pr) => pr?.number === prNumber && pr?.base?.ref === baseRef)
  }
  return true
}

function runTimestamp(r) {
  const c = Date.parse(r?.completedAt ?? '')
  if (Number.isFinite(c)) return c
  const s = Date.parse(r?.startedAt ?? '')
  if (Number.isFinite(s)) return s
  return 0
}

function latestCheckProblem(label, runs, headSha) {
  const list = Array.isArray(runs) ? runs.filter((r) => isObj(r) && r.headSha === headSha) : []
  if (list.length === 0) return `缺少当前提交（${headSha.slice(0, 8)}）的 ${label} 检查记录`
  if (list.some((r) => r.status && r.status !== 'completed')) {
    return `${label} 在当前提交仍有运行中/排队中的检查`
  }
  const latest = [...list].sort((a, b) => runTimestamp(a) - runTimestamp(b)).at(-1)
  if (latest?.status !== 'completed' || latest?.conclusion !== 'success') {
    return `${label} 最新检查未通过（status=${String(latest?.status ?? 'unknown')}, conclusion=${String(latest?.conclusion ?? 'none')}）`
  }
  return null
}

/**
 * 判断单个 PR 是否满足无人值守自动合并条件（纯函数，失败关闭）。
 */
export function evaluateAutomerge({ pr, authorPermission, policyRuns, ciRuns, stopVar = '', stopIssuesCount } = {}) {
  const problems = []
  if (stopVar === '1') problems.push('仓库变量 AGENTS_STOP=1，已急停')
  if (stopIssuesCount !== 0) problems.push(`存在开放的 agents:stop 急停 Issue 或无法核实数量（count=${String(stopIssuesCount)}）`)

  if (!isObj(pr)) {
    return { eligible: false, reason: 'missing_pr', problems: [...problems, '缺少 PR 对象'], sha: null }
  }
  if (pr.state !== 'open') problems.push(`PR 状态不是 open（${String(pr.state ?? '')}）`)
  if (pr.draft === true) problems.push('草稿 PR 不自动合并')
  if (pr.base?.ref !== 'main') problems.push(`目标分支不是 main（${String(pr.base?.ref ?? '')}）`)

  const baseRepo = pr.base?.repo?.full_name
  const headRepo = pr.head?.repo?.full_name
  if (typeof baseRepo !== 'string' || !baseRepo || baseRepo !== headRepo) {
    problems.push('跨仓 fork PR 禁止自动合并')
  }

  const headSha = typeof pr.head?.sha === 'string' ? pr.head.sha : ''
  if (!SHA_RE.test(headSha)) {
    problems.push(`PR head SHA 非法：${headSha}`)
  }

  const labelNames = (Array.isArray(pr.labels) ? pr.labels : []).map((l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean)
  const hold = labelNames.filter((l) => HOLD_LABELS.includes(l))
  if (hold.length > 0) problems.push(`PR 带有暂停合并标签：${hold.join('、')}`)

  if (pr.mergeable === false || pr.mergeable_state === 'dirty') {
    problems.push('PR 与 main 存在合并冲突')
  }

  if (!WRITE_PERMISSIONS.includes(authorPermission)) {
    problems.push(`PR 作者对仓库没有写权限（permission=${String(authorPermission ?? 'null')}）`)
  }

  if (SHA_RE.test(headSha)) {
    const pErr = latestCheckProblem('agents-policy', policyRuns, headSha)
    if (pErr) problems.push(pErr)
    const cErr = latestCheckProblem('agents-ci', ciRuns, headSha)
    if (cErr) problems.push(cErr)
  }

  return {
    eligible: problems.length === 0,
    reason: problems.length === 0 ? 'eligible' : 'blocked',
    problems,
    sha: problems.length === 0 ? headSha : null,
  }
}

/**
 * 从 PR 列表阶段快速过滤明确无望自动合并的项（草稿、非 open、非 main、fork、含暂停标签），避免后续详情/检查请求。
 */
export function isListCandidateForAutomerge(pr, baseRef = 'main') {
  if (!isObj(pr) || pr.state !== 'open' || pr.draft !== false) return false
  if (pr.base?.ref !== baseRef) return false
  const baseRepo = pr.base?.repo?.full_name
  const headRepo = pr.head?.repo?.full_name
  if (typeof baseRepo !== 'string' || !baseRepo || baseRepo !== headRepo) return false
  const labelNames = (Array.isArray(pr.labels) ? pr.labels : []).map((l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean)
  if (labelNames.some((l) => HOLD_LABELS.includes(l))) return false
  return true
}

/**
 * 在查询 /check-runs 与 /actions/runs 之前，先短路冲突、无写权限或缺少合法 headSha 的 PR。
 */
export function isQuickBlockedForAutomerge(pr, authorPermission, baseRef = 'main') {
  if (!isListCandidateForAutomerge(pr, baseRef)) return true
  if (pr.mergeable === false || pr.mergeable_state === 'dirty') return true
  const headSha = typeof pr.head?.sha === 'string' ? pr.head.sha : ''
  if (!SHA_RE.test(headSha)) return true
  if (!WRITE_PERMISSIONS.includes(authorPermission)) return true
  return false
}

function graphqlCheckRunTimestamp(c) {
  const completed = Date.parse(c?.completedAt ?? '')
  if (Number.isFinite(completed)) return completed
  const started = Date.parse(c?.startedAt ?? '')
  if (Number.isFinite(started)) return started
  return 0
}

function isGraphqlCheckDoubleGreen(contexts) {
  if (!Array.isArray(contexts) || contexts.length === 0) return false
  for (const requiredName of ['agents-policy', 'agents-ci']) {
    const runs = contexts.filter((c) => isObj(c) && (!c.__typename || c.__typename === 'CheckRun') && c.name === requiredName)
    if (runs.length === 0) return false
    if (runs.some((r) => r.status && r.status !== 'COMPLETED')) return false
    const latest = [...runs].sort((a, b) => graphqlCheckRunTimestamp(a) - graphqlCheckRunTimestamp(b)).at(-1)
    if (latest?.status !== 'COMPLETED' || latest?.conclusion !== 'SUCCESS') return false
  }
  return true
}

/**
 * 从单次 GraphQL 开放 PR 快照中 fail-closed 筛选因并发取消或重跑遗漏的双绿 PR 编号（最早更新优先）。
 * 选出的 PR 仍须经过严格 REST 真实 workflow_run 与权限核验后才会合并。
 */
export function selectCatchupPrNumbersFromGraphql(graphqlData, { baseRef = 'main', excludeNumbers = [], maxCount = 8 } = {}) {
  const nodes = graphqlData?.data?.repository?.pullRequests?.nodes
  if (!Array.isArray(nodes) || !Number.isInteger(maxCount) || maxCount <= 0) return []
  const excluded = new Set(Array.isArray(excludeNumbers) ? excludeNumbers : [])
  const eligible = []
  for (const pr of nodes) {
    if (!isObj(pr) || !Number.isSafeInteger(pr.number) || pr.number <= 0) continue
    if (excluded.has(pr.number)) continue
    if (pr.isDraft !== false) continue
    if (typeof pr.baseRefName === 'string' && pr.baseRefName !== baseRef) continue
    const baseRepo = pr.baseRepository?.nameWithOwner
    const headRepo = pr.headRepository?.nameWithOwner
    if (typeof baseRepo !== 'string' || !baseRepo || baseRepo !== headRepo) continue
    if (pr.mergeable === 'CONFLICTING') continue
    const headSha = typeof pr.headRefOid === 'string' ? pr.headRefOid : ''
    if (!SHA_RE.test(headSha)) continue
    const labels = (Array.isArray(pr.labels?.nodes) ? pr.labels.nodes : []).map((l) => l?.name).filter(Boolean)
    if (labels.some((l) => HOLD_LABELS.includes(l))) continue
    const headCommit = Array.isArray(pr.commits?.nodes) ? pr.commits.nodes[0]?.commit : null
    if (typeof headCommit?.oid === 'string' && headCommit.oid !== headSha) continue
    const contexts = headCommit?.statusCheckRollup?.contexts?.nodes
    if (!isGraphqlCheckDoubleGreen(contexts)) continue
    const updatedMs = Date.parse(pr.updatedAt ?? '')
    eligible.push({ number: pr.number, updatedMs: Number.isFinite(updatedMs) ? updatedMs : 0 })
  }
  eligible.sort((a, b) => a.updatedMs - b.updatedMs || a.number - b.number)
  return eligible.slice(0, maxCount).map((x) => x.number)
}

export const DEPLOY_WORKFLOW_FILE = 'deploy.yml'
export const DEPLOY_WORKFLOW_PATH = `.github/workflows/${DEPLOY_WORKFLOW_FILE}`
const DEPLOY_HANDOFF_EVENTS = ['push', 'workflow_dispatch']

function isVerifiedDoubleGreenMerge(item, baseRef = 'main') {
  if (!isObj(item)) return false
  if (!Number.isSafeInteger(item.number) || item.number <= 0) return false
  if (item.baseRef !== baseRef) return false
  const headSha = typeof item.headSha === 'string' ? item.headSha : ''
  if (!SHA_RE.test(headSha)) return false
  for (const key of ['policy', 'ci']) {
    const check = item[key]
    if (!isObj(check)) return false
    if (check.headSha !== headSha) return false
    if (check.status !== 'completed' || check.conclusion !== 'success') return false
  }
  return true
}

function isMatchingDeployRun(run, targetSha, baseRef = 'main') {
  if (!isObj(run)) return false
  const p = String(run.path ?? '')
  if (p !== DEPLOY_WORKFLOW_PATH && p !== `${DEPLOY_WORKFLOW_PATH}@refs/heads/${baseRef}`) return false
  if (run.head_branch !== baseRef) return false
  if (run.head_sha !== targetSha) return false
  if (!DEPLOY_HANDOFF_EVENTS.includes(run.event)) return false
  return true
}

/**
 * 判定自动合并后是否应向测试服 deploy.yml 移交一次受控 workflow_dispatch（纯函数，失败关闭）。
 * 同一主线 SHA 仅允许移交一次；停工、非主线、失败事件、未推进或无同提交双绿合并记录均不下发。
 */
export function evaluateDeployHandoff({
  ref = '',
  targetSha = '',
  beforeSha = '',
  eventName = '',
  workflowRun = null,
  mergedPrs = [],
  existingDeployRuns = null,
  stopVar = '',
  stopIssuesCount,
  baseRef = 'main',
} = {}) {
  const problems = []
  if (stopVar === '1') problems.push('仓库变量 AGENTS_STOP=1，已急停')
  if (stopIssuesCount !== 0) problems.push(`存在开放的 agents:stop 急停 Issue 或无法核实数量（count=${String(stopIssuesCount)}）`)

  const expectedRef = `refs/heads/${baseRef}`
  if (ref !== expectedRef) {
    problems.push(`非主线分支禁止移交部署（ref=${String(ref ?? '')}）`)
  }
  if (typeof targetSha !== 'string' || !SHA_RE.test(targetSha)) {
    problems.push(`目标主线 SHA 非法：${String(targetSha ?? '')}`)
  }
  if (typeof beforeSha === 'string' && SHA_RE.test(beforeSha) && beforeSha === targetSha) {
    problems.push('主线提交未推进，无需移交部署')
  }

  if (eventName === 'workflow_run') {
    if (!isObj(workflowRun)) {
      problems.push('缺少触发 workflow_run 载荷')
    } else {
      if (workflowRun.status && workflowRun.status !== 'completed') {
        problems.push(`触发 workflow_run 尚未完成（status=${String(workflowRun.status)}）`)
      }
      if (workflowRun.conclusion !== 'success') {
        problems.push(`触发 workflow_run 未成功（conclusion=${String(workflowRun.conclusion ?? 'none')}）`)
      }
    }
  }

  const validMerges = Array.isArray(mergedPrs) ? mergedPrs.filter((m) => isVerifiedDoubleGreenMerge(m, baseRef)) : []
  if (validMerges.length === 0) {
    problems.push('缺少经同提交双绿核验的主线自动合并记录')
  } else if (Array.isArray(mergedPrs) && validMerges.length !== mergedPrs.length) {
    problems.push('自动合并移交记录包含未通过同提交双绿核验的条目')
  }

  let alreadyDispatched = false
  if (!Array.isArray(existingDeployRuns)) {
    problems.push('无法核实目标主线 SHA 是否已存在 deploy.yml 运行记录')
  } else if (SHA_RE.test(targetSha) && existingDeployRuns.some((r) => isMatchingDeployRun(r, targetSha, baseRef))) {
    alreadyDispatched = true
    problems.push(`主线提交 ${targetSha.slice(0, 8)} 已存在 deploy.yml 运行记录，拒绝重复移交`)
  }

  if (problems.length === 0) {
    return {
      shouldDispatch: true,
      reason: 'eligible',
      problems: [],
      sha: targetSha,
      ref: baseRef,
      workflow: DEPLOY_WORKFLOW_FILE,
    }
  }
  return {
    shouldDispatch: false,
    reason: alreadyDispatched && problems.length === 1 ? 'already_dispatched' : 'blocked',
    problems,
    sha: SHA_RE.test(targetSha) ? targetSha : null,
    ref: baseRef,
    workflow: DEPLOY_WORKFLOW_FILE,
  }
}
