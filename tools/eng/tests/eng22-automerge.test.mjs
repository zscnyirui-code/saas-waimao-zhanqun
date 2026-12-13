import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { evaluateAutomerge, isAuthenticWorkflowRun } from '../github/automerge.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

function baseInput(overrides = {}) {
  return {
    pr: {
      number: 500,
      state: 'open',
      draft: false,
      mergeable: true,
      mergeable_state: 'clean',
      base: { ref: 'main', repo: { full_name: 'zscnyirui-code/saas-waimao-zhanqun' } },
      head: { ref: 'agent/dot2-demo', sha: SHA_A, repo: { full_name: 'zscnyirui-code/saas-waimao-zhanqun' } },
      labels: [],
      user: { login: 'yaoyi73' },
    },
    authorPermission: 'write',
    policyRuns: [{ name: 'agents-policy', headSha: SHA_A, status: 'completed', conclusion: 'success', completedAt: '2026-12-13T01:00:00Z' }],
    ciRuns: [{ name: 'agents-ci', headSha: SHA_A, status: 'completed', conclusion: 'success', completedAt: '2026-12-13T01:05:00Z' }],
    stopVar: '',
    stopIssuesCount: 0,
    ...overrides,
  }
}

test('ENG-22 automerge: 全部门禁与权限条件满足时放行合并并返回精确 SHA', () => {
  const res = evaluateAutomerge(baseInput())
  assert.equal(res.eligible, true, res.problems.join('; '))
  assert.equal(res.sha, SHA_A)
  assert.deepEqual(res.problems, [])
})

test('ENG-22 automerge: 急停开关、急停 Issue 或无法核实急停状态时一律失败关闭', () => {
  assert.equal(evaluateAutomerge(baseInput({ stopVar: '1' })).eligible, false)
  assert.equal(evaluateAutomerge(baseInput({ stopIssuesCount: 1 })).eligible, false)
  assert.equal(evaluateAutomerge(baseInput({ stopIssuesCount: null })).eligible, false)
  assert.equal(evaluateAutomerge(baseInput({ stopIssuesCount: undefined })).eligible, false)
})

test('ENG-22 automerge: 拒绝草稿、fork、非 main 目标、暂停标签、冲突与无写权限账号', () => {
  const base = baseInput()
  assert.equal(evaluateAutomerge(baseInput({ pr: { ...base.pr, draft: true } })).eligible, false)
  assert.equal(evaluateAutomerge(baseInput({ pr: { ...base.pr, state: 'closed' } })).eligible, false)
  assert.equal(evaluateAutomerge(baseInput({ pr: { ...base.pr, base: { ...base.pr.base, ref: 'release' } } })).eligible, false)
  assert.equal(
    evaluateAutomerge(baseInput({ pr: { ...base.pr, head: { ...base.pr.head, repo: { full_name: 'attacker/saas-waimao-zhanqun' } } } })).eligible,
    false,
  )
  assert.equal(evaluateAutomerge(baseInput({ pr: { ...base.pr, labels: [{ name: 'agents:hold' }] } })).eligible, false)
  assert.equal(evaluateAutomerge(baseInput({ pr: { ...base.pr, labels: [{ name: 'do-not-merge' }] } })).eligible, false)
  assert.equal(evaluateAutomerge(baseInput({ pr: { ...base.pr, mergeable: false, mergeable_state: 'dirty' } })).eligible, false)
  assert.equal(evaluateAutomerge(baseInput({ authorPermission: 'read' })).eligible, false)
  assert.equal(evaluateAutomerge(baseInput({ authorPermission: null })).eligible, false)
})

test('ENG-22 automerge: 必须同 headSha 双绿，旧 SHA 绿灯或最新失败/运行中均拒绝', () => {
  // policy 只过了旧 SHA
  assert.equal(
    evaluateAutomerge(
      baseInput({
        policyRuns: [{ name: 'agents-policy', headSha: SHA_B, status: 'completed', conclusion: 'success', completedAt: '2026-12-13T01:00:00Z' }],
      }),
    ).eligible,
    false,
  )

  // ci 先绿后红，以最新为准必须拒绝
  assert.equal(
    evaluateAutomerge(
      baseInput({
        ciRuns: [
          { name: 'agents-ci', headSha: SHA_A, status: 'completed', conclusion: 'success', completedAt: '2026-12-13T01:05:00Z' },
          { name: 'agents-ci', headSha: SHA_A, status: 'completed', conclusion: 'failure', completedAt: '2026-12-13T01:10:00Z' },
        ],
      }),
    ).eligible,
    false,
  )

  // ci 仍在运行中，必须拒绝
  assert.equal(
    evaluateAutomerge(
      baseInput({
        ciRuns: [
          { name: 'agents-ci', headSha: SHA_A, status: 'completed', conclusion: 'success', completedAt: '2026-12-13T01:05:00Z' },
          { name: 'agents-ci', headSha: SHA_A, status: 'in_progress', conclusion: null, startedAt: '2026-12-13T01:12:00Z' },
        ],
      }),
    ).eligible,
    false,
  )

  // 缺失任意一项检查均拒绝
  assert.equal(evaluateAutomerge(baseInput({ policyRuns: [] })).eligible, false)
  assert.equal(evaluateAutomerge(baseInput({ ciRuns: [] })).eligible, false)
})

test('ENG-22 automerge: isAuthenticWorkflowRun 防止同名假 workflow 冒充', () => {
  assert.equal(
    isAuthenticWorkflowRun({
      run: {
        path: '.github/workflows/agents-policy.yml',
        event: 'pull_request_target',
        pull_requests: [{ number: 500, base: { ref: 'main' } }],
      },
      expectedPath: '.github/workflows/agents-policy.yml',
      expectedEvent: 'pull_request_target',
      prNumber: 500,
    }),
    true,
  )
  assert.equal(
    isAuthenticWorkflowRun({
      run: {
        path: '.github/workflows/agents-ci.yml',
        event: 'pull_request',
        pull_requests: [{ number: 500, base: { ref: 'main' } }],
      },
      expectedPath: '.github/workflows/agents-ci.yml',
      expectedEvent: 'pull_request',
      prNumber: 500,
    }),
    true,
  )
  // 假路径或错误事件类型必须拒绝
  assert.equal(
    isAuthenticWorkflowRun({
      run: { path: '.github/workflows/fake.yml', event: 'pull_request_target', pull_requests: [{ number: 500, base: { ref: 'main' } }] },
      expectedPath: '.github/workflows/agents-policy.yml',
      expectedEvent: 'pull_request_target',
      prNumber: 500,
    }),
    false,
  )
  assert.equal(
    isAuthenticWorkflowRun({
      run: { path: '.github/workflows/agents-policy.yml', event: 'pull_request', pull_requests: [{ number: 500, base: { ref: 'main' } }] },
      expectedPath: '.github/workflows/agents-policy.yml',
      expectedEvent: 'pull_request_target',
      prNumber: 500,
    }),
    false,
  )
  assert.equal(
    isAuthenticWorkflowRun({
      run: { path: '.github/workflows/agents-ci.yml', event: 'pull_request', pull_requests: [{ number: 999, base: { ref: 'main' } }] },
      expectedPath: '.github/workflows/agents-ci.yml',
      expectedEvent: 'pull_request',
      prNumber: 500,
    }),
    false,
  )
})

test('ENG-22 workflow: agents-automerge.yml 满足事件驱动、安全隔离与合并后立即归并契约', () => {
  const wfPath = path.join(ROOT, '.github', 'workflows', 'agents-automerge.yml')
  assert.equal(fs.existsSync(wfPath), true, '缺少 .github/workflows/agents-automerge.yml')
  const raw = fs.readFileSync(wfPath, 'utf8')
  assert.match(raw, /workflow_run:/)
  assert.match(raw, /agents-policy/)
  assert.match(raw, /agents-ci/)
  assert.match(raw, /schedule:/)
  assert.match(raw, /workflow_dispatch:/)
  assert.match(raw, /group:\s*eng-main-write/)
  assert.match(raw, /cancel-in-progress:\s*false/)
  assert.match(raw, /vars\.AGENTS_STOP\s*!=\s*'1'/)
  assert.match(raw, /ref:\s*main/)
  assert.match(raw, /tools\/eng\/github\/cli\.mjs\s+automerge/)
  assert.match(raw, /tools\/eng\/github\/cli\.mjs\s+inbox-rollup/)
})
