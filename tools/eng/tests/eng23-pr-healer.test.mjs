import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { DIAG_MARKER_PREFIX, formatDiagnosisComment, parseDiagnosisMarker, planPrHeal, STALE_DRAFT_HOURS, STALE_LABEL } from '../github/healer.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')

const SHA_A = '1111111111111111111111111111111111111111'
const NOW_MS = Date.parse('2026-12-13T02:00:00Z')

function basePr(overrides = {}) {
  return {
    number: 600,
    state: 'open',
    draft: false,
    mergeable: true,
    mergeable_state: 'clean',
    updated_at: '2026-12-13T01:30:00Z',
    base: { ref: 'main', repo: { full_name: 'zscnyirui-code/saas-waimao-zhanqun' } },
    head: { ref: 'agent/dot2-demo', sha: SHA_A, repo: { full_name: 'zscnyirui-code/saas-waimao-zhanqun' } },
    labels: [],
    user: { login: 'yaoyi73' },
    ...overrides,
  }
}

test('ENG-23 healer: 落后 main 且无冲突的正式 PR 自动触发 update_branch；草稿与 hold 不触发', () => {
  const behind = planPrHeal({
    pr: basePr({ mergeable: true, mergeable_state: 'behind' }),
    nowMs: NOW_MS,
    policyRuns: [],
    ciRuns: [],
    existingComments: [],
  })
  assert.ok(behind.actions.some((a) => a.type === 'update_branch' && a.sha === SHA_A))

  const draftBehind = planPrHeal({
    pr: basePr({ draft: true, mergeable: true, mergeable_state: 'behind' }),
    nowMs: NOW_MS,
    policyRuns: [],
    ciRuns: [],
    existingComments: [],
  })
  assert.equal(
    draftBehind.actions.some((a) => a.type === 'update_branch'),
    false,
  )

  const holdBehind = planPrHeal({
    pr: basePr({ mergeable: true, mergeable_state: 'behind', labels: [{ name: 'agents:hold' }] }),
    nowMs: NOW_MS,
    policyRuns: [],
    ciRuns: [],
    existingComments: [],
  })
  assert.equal(
    holdBehind.actions.some((a) => a.type === 'update_branch'),
    false,
  )
})

test('ENG-23 healer: 冲突或 policy/ci 失败生成精准诊断评论，且同一 SHA 同原因严格去重', () => {
  const dirtyAndFailed = planPrHeal({
    pr: basePr({ mergeable: false, mergeable_state: 'dirty' }),
    nowMs: NOW_MS,
    policyRuns: [{ name: 'agents-policy', headSha: SHA_A, status: 'completed', conclusion: 'failure', completedAt: '2026-12-13T01:40:00Z' }],
    ciRuns: [{ name: 'agents-ci', headSha: SHA_A, status: 'completed', conclusion: 'failure', completedAt: '2026-12-13T01:45:00Z' }],
    existingComments: [],
  })
  const diag = dirtyAndFailed.actions.find((a) => a.type === 'diagnose_comment')
  assert.ok(diag, '应生成 diagnose_comment 动作')
  assert.ok(diag.body.includes(DIAG_MARKER_PREFIX))
  assert.ok(diag.body.includes('.eng/inbox/'))
  assert.ok(diag.body.includes('agents:manual'))
  const parsed = parseDiagnosisMarker(diag.body)
  assert.deepEqual(parsed, { sha: SHA_A, reasons: ['ci_failed', 'conflict', 'policy_failed'] })

  // 已有同 sha + 同 reasons 的机器人评论时不得重复刷屏
  const deduped = planPrHeal({
    pr: basePr({ mergeable: false, mergeable_state: 'dirty' }),
    nowMs: NOW_MS,
    policyRuns: [{ name: 'agents-policy', headSha: SHA_A, status: 'completed', conclusion: 'failure', completedAt: '2026-12-13T01:40:00Z' }],
    ciRuns: [{ name: 'agents-ci', headSha: SHA_A, status: 'completed', conclusion: 'failure', completedAt: '2026-12-13T01:45:00Z' }],
    existingComments: [{ author: 'github-actions[bot]', body: diag.body }],
  })
  assert.equal(
    deduped.actions.some((a) => a.type === 'diagnose_comment'),
    false,
  )

  // 非机器人评论不能抑制诊断
  const userComment = planPrHeal({
    pr: basePr({ mergeable: false, mergeable_state: 'dirty' }),
    nowMs: NOW_MS,
    policyRuns: [],
    ciRuns: [],
    existingComments: [{ author: 'random-user', body: formatDiagnosisComment({ sha: SHA_A, reasons: ['conflict'] }) }],
  })
  assert.ok(userComment.actions.some((a) => a.type === 'diagnose_comment'))
})

test('ENG-23 healer: 超过 24 小时停滞草稿自动贴 agents:stale-takeover；恢复活跃或转正式后自动摘除', () => {
  assert.equal(STALE_DRAFT_HOURS, 24)
  assert.equal(STALE_LABEL, 'agents:stale-takeover')

  const stale = planPrHeal({
    pr: basePr({ draft: true, updated_at: '2026-12-11T20:00:00Z' }),
    nowMs: NOW_MS,
    policyRuns: [],
    ciRuns: [],
    existingComments: [],
  })
  assert.ok(stale.actions.some((a) => a.type === 'mark_stale_draft'))

  // 已贴过标签不再重复贴
  const alreadyStale = planPrHeal({
    pr: basePr({ draft: true, updated_at: '2026-12-11T20:00:00Z', labels: [{ name: STALE_LABEL }] }),
    nowMs: NOW_MS,
    policyRuns: [],
    ciRuns: [],
    existingComments: [],
  })
  assert.equal(
    alreadyStale.actions.some((a) => a.type === 'mark_stale_draft'),
    false,
  )

  // 草稿恢复活跃或转为正式 PR 后自动摘除标签
  const recovered = planPrHeal({
    pr: basePr({ draft: false, updated_at: '2026-12-13T01:55:00Z', labels: [{ name: STALE_LABEL }] }),
    nowMs: NOW_MS,
    policyRuns: [],
    ciRuns: [],
    existingComments: [],
  })
  assert.ok(recovered.actions.some((a) => a.type === 'unmark_stale_draft'))

  // fork PR 一律跳过，不产生任何动作
  const forkPr = planPrHeal({
    pr: basePr({
      draft: true,
      updated_at: '2026-12-10T00:00:00Z',
      head: { ref: 'agent/dot2-demo', sha: SHA_A, repo: { full_name: 'attacker/saas-waimao-zhanqun' } },
    }),
    nowMs: NOW_MS,
    policyRuns: [],
    ciRuns: [],
    existingComments: [],
  })
  assert.deepEqual(forkPr.actions, [])
})

test('ENG-23 workflow & docs: agents-pr-healer.yml 与 dot-fleet-briefs.md 防停工铁律齐备', () => {
  const wfPath = path.join(ROOT, '.github', 'workflows', 'agents-pr-healer.yml')
  assert.equal(fs.existsSync(wfPath), true, '缺少 .github/workflows/agents-pr-healer.yml')
  const wf = fs.readFileSync(wfPath, 'utf8')
  assert.match(wf, /workflow_run:/)
  assert.match(wf, /agents-policy/)
  assert.match(wf, /agents-ci/)
  assert.match(wf, /schedule:/)
  assert.match(wf, /vars\.AGENTS_STOP\s*!=\s*'1'/)
  assert.match(wf, /ref:\s*main/)
  assert.match(wf, /tools\/eng\/github\/cli\.mjs\s+heal/)

  const briefsPath = path.join(ROOT, 'docs', 'engineering', 'agents', 'dot-fleet-briefs.md')
  const briefs = fs.readFileSync(briefsPath, 'utf8')
  assert.match(briefs, /\.eng\/inbox\//)
  assert.match(briefs, /agents-automerge/)
  assert.match(briefs, /agents:stale-takeover/)
  assert.match(briefs, /熔断/)
})
