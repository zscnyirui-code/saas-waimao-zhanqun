// FIX-HEALER-SHARDED-CI（J2-03 测试先行）：验证 agents-pr-healer 识别分片 agents-ci.yml 子作业失败、防伪造、及重跑转绿后不误报。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { planPrHeal, shouldFetchCommentsForHeal } from '../github/healer.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const CLI = path.join(ROOT, 'tools', 'eng', 'github', 'cli.mjs')

const NOW_MS = Date.parse('2026-12-15T03:00:00Z')
const SHA_FAIL = 'a'.repeat(40)
const SHA_SPOOF = 'b'.repeat(40)
const SHA_THIRD = 'c'.repeat(40)
const SHA_RERUN = 'd'.repeat(40)
const SHA_GREEN = 'e'.repeat(40)

function makePr(overrides = {}) {
  return {
    number: 1215,
    state: 'open',
    draft: false,
    mergeable: true,
    mergeable_state: 'clean',
    created_at: '2026-12-15T00:00:00Z',
    updated_at: '2026-12-15T02:55:00Z',
    labels: [],
    base: { ref: 'main', repo: { full_name: 'owner/repo' } },
    head: { ref: 'agent/swarm-b-p0-publish', sha: SHA_FAIL, repo: { full_name: 'owner/repo' } },
    ...overrides,
  }
}

async function startMockGitHub(handler) {
  const requests = []
  const srv = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', async () => {
      const rawBody = Buffer.concat(chunks).toString('utf8')
      let body = null
      try {
        body = rawBody ? JSON.parse(rawBody) : null
      } catch {
        body = rawBody
      }
      const u = new URL(req.url, 'http://127.0.0.1')
      requests.push({ method: req.method, path: u.pathname, query: u.searchParams, fullPath: req.url, body })
      try {
        const reply = await handler({ method: req.method, path: u.pathname, query: u.searchParams, fullPath: req.url, body })
        res.statusCode = reply?.status ?? 200
        if (res.statusCode !== 204) res.setHeader('content-type', 'application/json')
        res.end(res.statusCode === 204 ? '' : JSON.stringify(reply?.body ?? null))
      } catch (err) {
        res.statusCode = 500
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ message: err?.message ?? String(err) }))
      }
    })
  })
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const addr = srv.address()
  return {
    apiUrl: `http://127.0.0.1:${addr.port}`,
    requests,
    close: () => new Promise((resolve, reject) => srv.close((err) => (err ? reject(err) : resolve()))),
  }
}

async function runHealCli({ apiUrl }) {
  return await new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, 'heal'], {
      cwd: ROOT,
      env: {
        ...process.env,
        AGENTS_ROOT: ROOT,
        GITHUB_API_URL: apiUrl,
        GITHUB_REPOSITORY: 'owner/repo',
        GITHUB_TOKEN: 'test-token',
        GITHUB_EVENT_NAME: 'schedule',
        AGENTS_STOP: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => {
      stdout += d.toString()
    })
    child.stderr.on('data', (d) => {
      stderr += d.toString()
    })
    child.on('close', (status) => {
      let json = null
      try {
        json = JSON.parse(stdout.trim())
      } catch {}
      resolve({ status, stdout, stderr, json })
    })
  })
}

test('healer.mjs 纯函数: 分片子作业失败而 agents-ci 被 skipped 时触发诊断；新 aggregate success 覆盖旧失败', () => {
  const pr = makePr()

  // 1) locked-tests (3) 先失败，accept-core 后成功，汇总 agents-ci 被 skipped -> 必须判定 ci_failed
  const shardedFailRuns = [
    { name: 'locked-tests (3)', headSha: SHA_FAIL, status: 'completed', conclusion: 'failure', completedAt: '2026-12-15T02:05:00Z' },
    { name: 'accept-core', headSha: SHA_FAIL, status: 'completed', conclusion: 'success', completedAt: '2026-12-15T02:18:00Z' },
    { name: 'agents-ci', headSha: SHA_FAIL, status: 'completed', conclusion: 'skipped', completedAt: '2026-12-15T02:18:01Z' },
  ]
  assert.equal(shouldFetchCommentsForHeal({ pr, policyRuns: [], ciRuns: shardedFailRuns }), true)
  const diagPlan = planPrHeal({ pr, nowMs: NOW_MS, policyRuns: [], ciRuns: shardedFailRuns, existingComments: [] })
  const diag = diagPlan.actions.find((a) => a.type === 'diagnose_comment')
  assert.ok(diag, '分片失败 + agents-ci skipped 必须生成诊断评论动作')
  assert.match(diag.body, /agents-ci/)

  // 2) 旧分片失败之后，同一提交有更新的真实汇总 agents-ci 成功 -> 不得误报 ci_failed
  const rerunPassedRuns = [
    { name: 'locked-tests (3)', headSha: SHA_FAIL, status: 'completed', conclusion: 'failure', completedAt: '2026-12-15T02:05:00Z' },
    { name: 'agents-ci', headSha: SHA_FAIL, status: 'completed', conclusion: 'success', completedAt: '2026-12-15T02:35:00Z' },
  ]
  assert.equal(shouldFetchCommentsForHeal({ pr, policyRuns: [], ciRuns: rerunPassedRuns }), false)
  const passPlan = planPrHeal({ pr, nowMs: NOW_MS, policyRuns: [], ciRuns: rerunPassedRuns, existingComments: [] })
  assert.equal(
    passPlan.actions.some((a) => a.type === 'diagnose_comment'),
    false,
  )

  // 3) 先成功一次 agents-ci，随后重跑 locked-tests (3) 失败 -> 必须重新触发 ci_failed
  const regressedRuns = [
    { name: 'agents-ci', headSha: SHA_FAIL, status: 'completed', conclusion: 'success', completedAt: '2026-12-15T02:00:00Z' },
    { name: 'locked-tests (3)', headSha: SHA_FAIL, status: 'completed', conclusion: 'failure', completedAt: '2026-12-15T02:40:00Z' },
  ]
  assert.equal(shouldFetchCommentsForHeal({ pr, policyRuns: [], ciRuns: regressedRuns }), true)
  const regressedPlan = planPrHeal({ pr, nowMs: NOW_MS, policyRuns: [], ciRuns: regressedRuns, existingComments: [] })
  assert.ok(regressedPlan.actions.some((a) => a.type === 'diagnose_comment'))
})

test('cli.mjs heal 端到端: 真实分片 CI 失败发一次去重评论；伪造/第三方失败与重跑转绿不触发；全绿 PR 零 workflow 查询', async () => {
  const prs = new Map([
    [1215, makePr({ number: 1215, head: { ref: 'agent/swarm-b-p0-publish', sha: SHA_FAIL, repo: { full_name: 'owner/repo' } } })],
    [1216, makePr({ number: 1216, head: { ref: 'agent/dot2-spoof', sha: SHA_SPOOF, repo: { full_name: 'owner/repo' } } })],
    [1217, makePr({ number: 1217, head: { ref: 'agent/dot3-third-party', sha: SHA_THIRD, repo: { full_name: 'owner/repo' } } })],
    [1218, makePr({ number: 1218, head: { ref: 'agent/agy1-rerun-ok', sha: SHA_RERUN, repo: { full_name: 'owner/repo' } } })],
    [1219, makePr({ number: 1219, head: { ref: 'agent/dot1-all-green', sha: SHA_GREEN, repo: { full_name: 'owner/repo' } } })],
  ])

  const commentsByPr = new Map()
  const postedComments = []

  const checkRunsBySha = {
    [SHA_FAIL]: [
      {
        name: 'agents-policy',
        head_sha: SHA_FAIL,
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-12-15T02:00:00Z',
        completed_at: '2026-12-15T02:00:10Z',
        check_suite: { id: 10 },
      },
      {
        name: 'locked-tests (1)',
        head_sha: SHA_FAIL,
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-12-15T02:00:00Z',
        completed_at: '2026-12-15T02:05:00Z',
        check_suite: { id: 42 },
      },
      {
        name: 'locked-tests (3)',
        head_sha: SHA_FAIL,
        status: 'completed',
        conclusion: 'failure',
        started_at: '2026-12-15T02:00:00Z',
        completed_at: '2026-12-15T02:05:37Z',
        check_suite: { id: 42 },
      },
      {
        name: 'accept-core',
        head_sha: SHA_FAIL,
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-12-15T02:00:00Z',
        completed_at: '2026-12-15T02:18:16Z',
        check_suite: { id: 42 },
      },
      {
        name: 'agents-ci',
        head_sha: SHA_FAIL,
        status: 'completed',
        conclusion: 'skipped',
        started_at: '2026-12-15T02:18:16Z',
        completed_at: '2026-12-15T02:18:16Z',
        check_suite: { id: 42 },
      },
    ],
    [SHA_SPOOF]: [
      {
        name: 'locked-tests (3)',
        head_sha: SHA_SPOOF,
        status: 'completed',
        conclusion: 'failure',
        started_at: '2026-12-15T02:00:00Z',
        completed_at: '2026-12-15T02:05:00Z',
        check_suite: { id: 99 },
      },
      {
        name: 'agents-ci',
        head_sha: SHA_SPOOF,
        status: 'completed',
        conclusion: 'skipped',
        started_at: '2026-12-15T02:05:01Z',
        completed_at: '2026-12-15T02:05:01Z',
        check_suite: { id: 99 },
      },
    ],
    [SHA_THIRD]: [
      {
        name: 'agents-policy',
        head_sha: SHA_THIRD,
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-12-15T02:00:00Z',
        completed_at: '2026-12-15T02:00:10Z',
        check_suite: { id: 10 },
      },
      {
        name: 'agents-ci',
        head_sha: SHA_THIRD,
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-12-15T02:00:00Z',
        completed_at: '2026-12-15T02:18:00Z',
        check_suite: { id: 87 },
      },
      {
        name: 'third-party-scan',
        head_sha: SHA_THIRD,
        status: 'completed',
        conclusion: 'failure',
        started_at: '2026-12-15T02:00:00Z',
        completed_at: '2026-12-15T02:02:00Z',
        check_suite: { id: 88 },
      },
    ],
    [SHA_RERUN]: [
      {
        name: 'locked-tests (3)',
        head_sha: SHA_RERUN,
        status: 'completed',
        conclusion: 'failure',
        started_at: '2026-12-15T01:00:00Z',
        completed_at: '2026-12-15T01:05:00Z',
        check_suite: { id: 50 },
      },
      {
        name: 'agents-ci',
        head_sha: SHA_RERUN,
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-12-15T02:00:00Z',
        completed_at: '2026-12-15T02:18:00Z',
        check_suite: { id: 51 },
      },
    ],
    [SHA_GREEN]: [
      {
        name: 'agents-policy',
        head_sha: SHA_GREEN,
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-12-15T02:00:00Z',
        completed_at: '2026-12-15T02:00:10Z',
        check_suite: { id: 10 },
      },
      {
        name: 'agents-ci',
        head_sha: SHA_GREEN,
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-12-15T02:00:00Z',
        completed_at: '2026-12-15T02:18:00Z',
        check_suite: { id: 60 },
      },
    ],
  }

  const workflowRunsBySuite = {
    42: [
      {
        id: 49444958913,
        path: '.github/workflows/agents-ci.yml',
        event: 'pull_request',
        pull_requests: [{ number: 1215, base: { ref: 'main' } }],
      },
    ],
    50: [
      {
        id: 49444000001,
        path: '.github/workflows/agents-ci.yml',
        event: 'pull_request',
        pull_requests: [{ number: 1218, base: { ref: 'main' } }],
      },
    ],
    51: [
      {
        id: 49444000002,
        path: '.github/workflows/agents-ci.yml',
        event: 'pull_request',
        pull_requests: [{ number: 1218, base: { ref: 'main' } }],
      },
    ],
    87: [
      {
        id: 49444000003,
        path: '.github/workflows/agents-ci.yml',
        event: 'pull_request',
        pull_requests: [{ number: 1217, base: { ref: 'main' } }],
      },
    ],
    88: [],
    99: [
      {
        id: 49444000004,
        path: '.github/workflows/untrusted.yml',
        event: 'pull_request',
        pull_requests: [{ number: 1216, base: { ref: 'main' } }],
      },
    ],
  }

  const srv = await startMockGitHub(async (req) => {
    if (req.path === '/repos/owner/repo/issues') return { body: [] }
    if (req.path === '/repos/owner/repo/pulls' && req.method === 'GET') return { body: [...prs.values()] }
    const prMatch = /^\/repos\/owner\/repo\/pulls\/(\d+)$/.exec(req.path)
    if (prMatch && req.method === 'GET') return { body: prs.get(Number(prMatch[1])) }
    const crMatch = /^\/repos\/owner\/repo\/commits\/([0-9a-f]{40})\/check-runs$/.exec(req.path)
    if (crMatch) return { body: { check_runs: checkRunsBySha[crMatch[1]] ?? [] } }
    if (req.path === '/repos/owner/repo/actions/runs') {
      const suiteId = Number(req.query.get('check_suite_id'))
      return { body: { workflow_runs: workflowRunsBySuite[suiteId] ?? [] } }
    }
    const cmMatch = /^\/repos\/owner\/repo\/issues\/(\d+)\/comments$/.exec(req.path)
    if (cmMatch && req.method === 'GET') {
      return { body: commentsByPr.get(Number(cmMatch[1])) ?? [] }
    }
    if (cmMatch && req.method === 'POST') {
      const prNum = Number(cmMatch[1])
      const entry = { user: { login: 'github-actions[bot]' }, body: req.body?.body, created_at: '2026-12-15T03:00:00Z' }
      commentsByPr.set(prNum, [...(commentsByPr.get(prNum) ?? []), entry])
      postedComments.push({ pr: prNum, body: req.body?.body })
      return { status: 201, body: { id: postedComments.length } }
    }
    throw new Error(`unexpected route ${req.method} ${req.fullPath}`)
  })

  try {
    const firstRun = await runHealCli({ apiUrl: srv.apiUrl })
    assert.equal(firstRun.status, 0, firstRun.stderr)
    assert.equal(firstRun.json?.ok, true)

    assert.equal(postedComments.length, 1, '仅真实分片失败的 #1215 应获一条诊断评论')
    assert.equal(postedComments[0].pr, 1215)
    assert.match(postedComments[0].body, /<!-- agents-diag /)
    assert.match(postedComments[0].body, /"ci_failed"/)
    assert.match(postedComments[0].body, /agents-ci/)

    // 伪造/第三方/重跑恢复/全绿 PR 不得触发评论拉取
    const fetchedCommentPrs = srv.requests
      .filter((r) => r.method === 'GET' && /\/issues\/\d+\/comments$/.test(r.path))
      .map((r) => r.path)
    assert.deepEqual(fetchedCommentPrs, ['/repos/owner/repo/issues/1215/comments'])

    // 全绿 PR #1219（check_suite 60）零 /actions/runs 查询
    const suiteQueries = srv.requests
      .filter((r) => r.path === '/repos/owner/repo/actions/runs')
      .map((r) => r.query.get('check_suite_id'))
    assert.equal(suiteQueries.includes('60'), false)
    assert.equal(suiteQueries.includes('10'), false)

    // 第二次巡检：#1215 已有同提交机器人诊断评论，不得重复发评
    const secondRun = await runHealCli({ apiUrl: srv.apiUrl })
    assert.equal(secondRun.status, 0, secondRun.stderr)
    assert.equal(secondRun.json?.ok, true)
    assert.equal(postedComments.length, 1, '同 headSha 再次运行 heal 不得重复发评')
  } finally {
    await srv.close()
  }
})
