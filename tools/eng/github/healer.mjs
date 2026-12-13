// ENG-23：PR 防停工自愈规划器（纯函数，不直接调网络）。
// 职责：
// 1) 无冲突但落后 main 的正式 PR 自动触发 update_branch；
// 2) 合并冲突或 agents-policy / agents-ci 失败时生成去重精准诊断评论，指导工位快速修复或触发熔断切轨；
// 3) 超过 24 小时无活动的草稿 PR 自动标记 agents:stale-takeover 供接管，恢复活跃或转正式后自动摘除。

export const STALE_DRAFT_HOURS = 24
export const STALE_LABEL = 'agents:stale-takeover'
export const DIAG_MARKER_PREFIX = '<!-- agents-diag '
const HOLD_LABELS = new Set(['agents:hold', 'do-not-merge'])
const BOT_LOGIN = 'github-actions[bot]'
const SHA_RE = /^[0-9a-f]{40}$/
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

function runTs(r) {
  const c = Date.parse(r?.completedAt ?? '')
  if (Number.isFinite(c)) return c
  const s = Date.parse(r?.startedAt ?? '')
  if (Number.isFinite(s)) return s
  return 0
}

function latestFailedForSha(runs, headSha) {
  const list = Array.isArray(runs) ? runs.filter((r) => isObj(r) && r.headSha === headSha && r.status === 'completed') : []
  if (list.length === 0) return false
  const latest = [...list].sort((a, b) => runTs(a) - runTs(b)).at(-1)
  return latest?.conclusion === 'failure' || latest?.conclusion === 'timed_out'
}

export function parseDiagnosisMarker(body) {
  if (typeof body !== 'string') return null
  const idx = body.indexOf(DIAG_MARKER_PREFIX)
  if (idx < 0) return null
  const end = body.indexOf(' -->', idx + DIAG_MARKER_PREFIX.length)
  if (end < 0) return null
  const raw = body.slice(idx + DIAG_MARKER_PREFIX.length, end).trim()
  try {
    const parsed = JSON.parse(raw)
    if (!isObj(parsed) || !SHA_RE.test(String(parsed.sha ?? '')) || !Array.isArray(parsed.reasons)) return null
    return { sha: parsed.sha, reasons: parsed.reasons.map(String).sort() }
  } catch {
    return null
  }
}

export function formatDiagnosisComment({ sha, reasons }) {
  const sorted = [...new Set((Array.isArray(reasons) ? reasons : []).map(String))].sort()
  const marker = `${DIAG_MARKER_PREFIX}${JSON.stringify({ sha, reasons: sorted })} -->`
  const tips = []
  if (sorted.includes('conflict')) {
    tips.push(
      '- **合并冲突**：请同步 `origin/main` 解决冲突；若冲突位于 `.eng/events.jsonl`、`.eng/state.json` 或 `DEVELOPMENT.html`，请改为仅新增 1–2 KB 的 `.eng/inbox/<任务编号>.json` 分片，不再直接改动全局台账。',
    )
  }
  if (sorted.includes('policy_failed')) {
    tips.push(
      '- **策略检查（`agents-policy`）未通过**：请查看运行摘要。确认已在本分支完成 Git-v2 领取且标题含 `[<任务编号>]`；若改动受保护路径，请在最新提交推送后**摘掉重贴 `agents:manual`**；绝不修改锁定测试与已有锁定清单。',
    )
  }
  if (sorted.includes('ci_failed')) {
    tips.push(
      '- **持续集成（`agents-ci`）未通过**：请查看失败步骤修复后重新推送；同一阻碍最多尝试 2 次，第 3 次仍受阻请按熔断铁律写入 `.eng/inbox/<任务编号>-blocked.json` 后切换下一个就绪任务，不要原地空等。',
    )
  }
  return [
    marker,
    `### 自动诊断（提交 \`${sha.slice(0, 10)}\`）`,
    '',
    ...tips,
    '',
    '_本评论由 `agents-pr-healer` 自动生成，同一提交与同类原因不会重复发送。_',
  ].join('\n')
}

function sameDiagAlreadyPosted(existingComments, sha, reasons) {
  const target = [...new Set(reasons)].sort()
  for (const c of Array.isArray(existingComments) ? existingComments : []) {
    if (c?.author !== BOT_LOGIN) continue
    const parsed = parseDiagnosisMarker(c?.body)
    if (!parsed || parsed.sha !== sha) continue
    if (parsed.reasons.length === target.length && parsed.reasons.every((r, i) => r === target[i])) return true
  }
  return false
}

/**
 * 为单个开放 PR 规划自愈动作（纯函数，失败关闭，绝不处理 fork PR）。
 */
export function planPrHeal({ pr, nowMs = Date.now(), policyRuns = [], ciRuns = [], existingComments = [] } = {}) {
  const actions = []
  if (!isObj(pr) || pr.state !== 'open') return { actions }
  if (pr.base?.ref !== 'main') return { actions }
  const baseRepo = pr.base?.repo?.full_name
  const headRepo = pr.head?.repo?.full_name
  if (typeof baseRepo !== 'string' || !baseRepo || baseRepo !== headRepo) return { actions }

  const headSha = typeof pr.head?.sha === 'string' ? pr.head.sha : ''
  const labels = (Array.isArray(pr.labels) ? pr.labels : []).map((l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean)
  const hasHold = labels.some((l) => HOLD_LABELS.has(l))
  const hasStale = labels.includes(STALE_LABEL)

  // 1) 无冲突、非草稿、非 hold 且落后 main：自动同步分支
  if (pr.draft === false && !hasHold && pr.mergeable !== false && pr.mergeable_state === 'behind' && SHA_RE.test(headSha)) {
    actions.push({ type: 'update_branch', sha: headSha })
  }

  // 2) 冲突或 policy/ci 失败：生成去重诊断评论
  if (SHA_RE.test(headSha)) {
    const reasons = []
    if (pr.mergeable === false || pr.mergeable_state === 'dirty') reasons.push('conflict')
    if (latestFailedForSha(policyRuns, headSha)) reasons.push('policy_failed')
    if (latestFailedForSha(ciRuns, headSha)) reasons.push('ci_failed')
    if (reasons.length > 0 && !sameDiagAlreadyPosted(existingComments, headSha, reasons)) {
      actions.push({
        type: 'diagnose_comment',
        sha: headSha,
        reasons: [...reasons].sort(),
        body: formatDiagnosisComment({ sha: headSha, reasons }),
      })
    }
  }

  // 3) 24 小时停滞草稿自动贴 agents:stale-takeover；恢复活跃或转正式后自动摘除
  const updatedMs = Date.parse(pr.updated_at ?? '')
  const staleMs = STALE_DRAFT_HOURS * 3600 * 1000
  const isStaleDraft = pr.draft === true && Number.isFinite(updatedMs) && nowMs - updatedMs >= staleMs
  if (isStaleDraft && !hasStale && !hasHold) {
    actions.push({
      type: 'mark_stale_draft',
      label: STALE_LABEL,
      body: `本草稿 PR 已超过 ${STALE_DRAFT_HOURS} 小时无更新，已自动标记 \`${STALE_LABEL}\`，可由对应工作线或总控接管收尾。`,
    })
  } else if (hasStale && !isStaleDraft) {
    actions.push({ type: 'unmark_stale_draft', label: STALE_LABEL })
  }

  return { actions }
}

/**
 * 从 workflow_run 事件载荷提取指向目标基线分支（默认 main）的非重号 PR 编号清单。
 */
export function extractWorkflowRunPrNumbers(eventPayload, baseRef = 'main') {
  const prs = eventPayload?.workflow_run?.pull_requests
  if (!Array.isArray(prs)) return []
  const out = new Set()
  for (const pr of prs) {
    const n = pr?.number
    if (!Number.isSafeInteger(n) || n <= 0) continue
    if (typeof pr?.base?.ref === 'string' && pr.base.ref !== baseRef) continue
    out.add(n)
  }
  return [...out].sort((a, b) => a - b)
}

/**
 * 仅在 PR 存在合并冲突或最新 policy/ci 检查失败/超时时才需要拉取评论（避免健康 PR 空耗配额）。
 */
export function shouldFetchCommentsForHeal({ pr, policyRuns = [], ciRuns = [] } = {}) {
  if (!isObj(pr) || pr.state !== 'open') return false
  if (pr.base?.ref !== 'main') return false
  const baseRepo = pr.base?.repo?.full_name
  const headRepo = pr.head?.repo?.full_name
  if (typeof baseRepo !== 'string' || !baseRepo || baseRepo !== headRepo) return false
  const headSha = typeof pr.head?.sha === 'string' ? pr.head.sha : ''
  if (!SHA_RE.test(headSha)) return false
  return pr.mergeable === false || pr.mergeable_state === 'dirty' || latestFailedForSha(policyRuns, headSha) || latestFailedForSha(ciRuns, headSha)
}
