import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { evaluateAutomerge } from '../github/automerge.mjs'
import { planPrHeal } from '../github/healer.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')

test('agents-policy.yml: 按 PR 编号配置 concurrency 取消同 PR 重复排队运行并保持安全边界', () => {
  const wfPath = path.join(ROOT, '.github', 'workflows', 'agents-policy.yml')
  assert.equal(fs.existsSync(wfPath), true, '缺少 .github/workflows/agents-policy.yml')
  const raw = fs.readFileSync(wfPath, 'utf8')

  assert.match(raw, /on:\s*\n\s*pull_request_target:/, '必须保留 pull_request_target 触发边界')
  assert.match(raw, /permissions:\s*\{\s*\}/, '顶层 permissions 必须保持 {}')
  assert.match(raw, /concurrency:\s*\n\s*group:\s*agents-policy-\$\{\{\s*github\.event\.pull_request\.number\s*\}\}/, '必须按 PR 编号收敛并发组')
  assert.match(raw, /cancel-in-progress:\s*true/, '同 PR 新事件必须取消旧的重复 agents-policy 排队/运行')
  assert.match(raw, /node tools\/eng\/github\/cli\.mjs policy/, '必须保留 policy 入口命令')
})

test('evaluateAutomerge & planPrHeal: 旧 agents-policy 因并发去重被取消后，最新同提交成功仍可自动合并且不误发诊断评论', () => {
  const headSha = 'a'.repeat(40)
  const pr = {
    number: 1094,
    state: 'open',
    draft: false,
    base: { ref: 'main', repo: { full_name: 'zscnyirui-code/saas-waimao-zhanqun' } },
    head: { ref: 'agent/dot1-sample', sha: headSha, repo: { full_name: 'zscnyirui-code/saas-waimao-zhanqun' } },
    labels: [],
    mergeable: true,
    mergeable_state: 'clean',
    updated_at: '2026-12-14T07:05:00Z',
  }
  const policyRuns = [
    {
      name: 'agents-policy',
      headSha,
      status: 'completed',
      conclusion: 'cancelled',
      startedAt: '2026-12-14T07:00:00Z',
      completedAt: '2026-12-14T07:00:02Z',
    },
    {
      name: 'agents-policy',
      headSha,
      status: 'completed',
      conclusion: 'success',
      startedAt: '2026-12-14T07:00:05Z',
      completedAt: '2026-12-14T07:00:25Z',
    },
  ]
  const ciRuns = [
    {
      name: 'agents-ci',
      headSha,
      status: 'completed',
      conclusion: 'success',
      startedAt: '2026-12-14T07:00:01Z',
      completedAt: '2026-12-14T07:05:00Z',
    },
  ]

  const verdict = evaluateAutomerge({
    pr,
    authorPermission: 'write',
    policyRuns,
    ciRuns,
    stopVar: '',
    stopIssuesCount: 0,
  })
  assert.equal(verdict.eligible, true, `预期可自动合并，实际问题：${verdict.problems.join('; ')}`)
  assert.equal(verdict.sha, headSha)

  const heal = planPrHeal({
    pr,
    nowMs: Date.parse('2026-12-14T07:06:00Z'),
    policyRuns,
    ciRuns,
    existingComments: [],
  })
  assert.deepEqual(heal.actions, [])
})
