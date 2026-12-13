import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { HOLD_LABELS, isListCandidateForAutomerge, isQuickBlockedForAutomerge, WRITE_PERMISSIONS } from '../github/automerge.mjs'
import { createPolicyClaimGetter, readGitClaimLeaseFromGit, readGitClaimPolicy } from '../github/claims-git-v2-policy.mjs'
import { extractWorkflowRunPrNumbers, shouldFetchCommentsForHeal } from '../github/healer.mjs'
import { sha256 } from '../lib/util.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const GH_CLI_PATH = path.join(REPO_ROOT, 'tools', 'eng', 'github', 'cli.mjs')
const TEST_TOKEN_PLACEHOLDER = 'test-token-placeholder-ratelimit-0001'

function gitRun(cwd, args) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test Bot',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test Bot',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  }).trim()
}

function createTempClaimRemote({ taskId, branch, expiry = Date.now() + 3600_000, legacyExists = false, includeActive = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng-ratelimit-git-'))
  const bare = path.join(dir, 'origin.git')
  const seed = path.join(dir, 'seed')
  const clone = path.join(dir, 'clone')
  gitRun(dir, ['init', '--bare', bare])
  gitRun(dir, ['clone', bare, seed])
  gitRun(seed, ['checkout', '-b', 'main'])
  fs.mkdirSync(path.join(seed, '.github', 'agents'), { recursive: true })
  fs.mkdirSync(path.join(seed, '.eng', 'test-locks'), { recursive: true })
  fs.writeFileSync(
    path.join(seed, '.github', 'agents', 'workers.json'),
    JSON.stringify({ schema: 1, owners: ['owner1'], labelers: ['owner1'], workers: [] }, null, 2),
  )
  const initTasks = taskId
    ? {
        [taskId]: {
          id: taskId,
          title: `Test task ${taskId}`,
          status: 'in_progress',
          kind: 'feat',
          priority: 'P1',
          accept: 'test accept',
        },
      }
    : {}
  fs.writeFileSync(path.join(seed, '.eng', 'state.json'), JSON.stringify({ schema: 1, tasks: initTasks }, null, 2))
  fs.writeFileSync(path.join(seed, 'README.md'), 'seed\n')
  gitRun(seed, ['add', '.'])
  gitRun(seed, ['commit', '-m', 'init main'])
  gitRun(seed, ['push', 'origin', 'HEAD:refs/heads/main'])
  gitRun(bare, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
  const mainSha = gitRun(seed, ['rev-parse', 'HEAD'])

  if (includeActive) {
    gitRun(seed, ['checkout', '--orphan', 'eng-claim-v2-active'])
    gitRun(seed, ['rm', '-rf', '.'])
    fs.writeFileSync(path.join(seed, 'marker.json'), JSON.stringify({ schema: 1 }))
    gitRun(seed, ['add', 'marker.json'])
    gitRun(seed, ['commit', '-m', 'active marker'])
    gitRun(seed, ['push', 'origin', 'HEAD:refs/heads/eng-claim-v2-active'])
  }

  if (legacyExists) {
    gitRun(seed, ['checkout', '--orphan', 'eng-claims'])
    gitRun(seed, ['rm', '-rf', '.'])
    fs.writeFileSync(path.join(seed, 'claims.json'), JSON.stringify({ schema: 1, claims: {} }))
    gitRun(seed, ['add', 'claims.json'])
    gitRun(seed, ['commit', '-m', 'legacy claims'])
    gitRun(seed, ['push', 'origin', 'HEAD:refs/heads/eng-claims'])
  }

  let leaseSha = null
  if (taskId && branch) {
    const claimBranch = `eng-claim-v2/${sha256(taskId)}`
    gitRun(seed, ['checkout', '--orphan', 'tmp-lease'])
    gitRun(seed, ['rm', '-rf', '.'])
    const lease = {
      schema: 1,
      owner: sha256(`eng-claim-owner-v2:${taskId}`),
      branch: sha256(`eng-claim-branch-v2:${branch}`),
      expiry,
    }
    fs.writeFileSync(path.join(seed, 'lease.json'), JSON.stringify(lease))
    gitRun(seed, ['add', 'lease.json'])
    gitRun(seed, ['commit', '-m', 'lease'])
    gitRun(seed, ['push', 'origin', `HEAD:refs/heads/${claimBranch}`])
    leaseSha = gitRun(seed, ['rev-parse', 'HEAD'])
  }

  gitRun(dir, ['clone', '-b', 'main', bare, clone])
  return { dir, bare, seed, clone, mainSha, leaseSha }
}

async function startMockGitHub(handler) {
  const requests = []
  const server = http.createServer(async (req, res) => {
    let rawBody = ''
    for await (const chunk of req) rawBody += chunk
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    const entry = {
      method: req.method,
      path: parsedUrl.pathname,
      search: parsedUrl.search,
      fullPath: `${parsedUrl.pathname}${parsedUrl.search}`,
      body: rawBody ? JSON.parse(rawBody) : null,
    }
    requests.push(entry)
    const out = await handler(entry, requests)
    const status = out?.status ?? 200
    const payload = out?.body ?? {}
    const headers = { 'content-type': 'application/json', ...(out?.headers ?? {}) }
    res.writeHead(status, headers)
    res.end(status === 204 ? '' : JSON.stringify(payload))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  return {
    apiUrl: `http://127.0.0.1:${addr.port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

function runGhCli(cmd, { apiUrl, agentsRoot = REPO_ROOT, extraEnv = {}, extraArgs = [] } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [GH_CLI_PATH, cmd, ...extraArgs], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GITHUB_TOKEN: TEST_TOKEN_PLACEHOLDER,
        GITHUB_REPOSITORY: 'owner/repo',
        GITHUB_API_URL: apiUrl,
        AGENTS_ROOT: agentsRoot,
        AGENTS_STOP: '',
        GITHUB_EVENT_NAME: '',
        GITHUB_EVENT_PATH: '',
        GITHUB_STEP_SUMMARY: '',
        ...extraEnv,
      },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (status) => {
      let parsed = null
      try {
        const lines = stdout.trim().split('\n').filter(Boolean)
        if (lines.length > 0) parsed = JSON.parse(lines.at(-1))
      } catch {}
      resolve({ status, stdout, stderr, json: parsed })
    })
  })
}

test('workflows: agents-pr-healer.yml 不在 workflow_run success 时触发并传递 GITHUB_EVENT_NAME；agents-automerge.yml 传递 GITHUB_EVENT_NAME', () => {
  const healerYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'agents-pr-healer.yml'), 'utf8')
  const automergeYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'agents-automerge.yml'), 'utf8')

  assert.match(healerYml, /vars\.AGENTS_STOP\s*!=\s*'1'/)
  assert.match(healerYml, /github\.event_name\s*!=\s*'workflow_run'/)
  assert.match(healerYml, /github\.event\.workflow_run\.conclusion\s*==\s*'failure'/)
  assert.doesNotMatch(healerYml, /^\s*if:\s*vars\.AGENTS_STOP\s*!=\s*'1'\s*$/m)
  assert.match(healerYml, /GITHUB_EVENT_NAME:\s*\$\{\{\s*github\.event_name\s*\}\}/)
  assert.match(automergeYml, /GITHUB_EVENT_NAME:\s*\$\{\{\s*github\.event_name\s*\}\}/)
})

test('healer.mjs: extractWorkflowRunPrNumbers 与 shouldFetchCommentsForHeal 精确收敛扫描范围与评论请求', () => {
  const nums = extractWorkflowRunPrNumbers(
    {
      workflow_run: {
        pull_requests: [
          { number: 42, base: { ref: 'main' } },
          { number: 99, base: { ref: 'release/1.0' } },
          { number: 42, base: { ref: 'main' } },
          { number: 7 },
          { number: -1, base: { ref: 'main' } },
        ],
      },
    },
    'main',
  )
  assert.deepEqual(nums, [7, 42])
  assert.deepEqual(extractWorkflowRunPrNumbers({}, 'main'), [])

  const sha = 'a'.repeat(40)
  const basePr = {
    state: 'open',
    draft: false,
    base: { ref: 'main', repo: { full_name: 'owner/repo' } },
    head: { sha, repo: { full_name: 'owner/repo' } },
    mergeable: true,
    mergeable_state: 'clean',
    labels: [],
    updated_at: new Date(Date.now() - 30 * 3600_000).toISOString(),
  }

  assert.equal(shouldFetchCommentsForHeal({ pr: { ...basePr, mergeable_state: 'behind' }, policyRuns: [], ciRuns: [] }), false)
  assert.equal(shouldFetchCommentsForHeal({ pr: { ...basePr, draft: true }, policyRuns: [], ciRuns: [] }), false)
  assert.equal(
    shouldFetchCommentsForHeal({
      pr: basePr,
      policyRuns: [{ headSha: sha, status: 'completed', conclusion: 'success', completedAt: '2026-12-13T01:00:00Z' }],
      ciRuns: [{ headSha: sha, status: 'completed', conclusion: 'success', completedAt: '2026-12-13T01:00:00Z' }],
    }),
    false,
  )
  assert.equal(shouldFetchCommentsForHeal({ pr: { ...basePr, mergeable: false }, policyRuns: [], ciRuns: [] }), true)
  assert.equal(shouldFetchCommentsForHeal({ pr: { ...basePr, mergeable_state: 'dirty' }, policyRuns: [], ciRuns: [] }), true)
  assert.equal(
    shouldFetchCommentsForHeal({
      pr: basePr,
      policyRuns: [{ headSha: sha, status: 'completed', conclusion: 'failure', completedAt: '2026-12-13T01:00:00Z' }],
      ciRuns: [],
    }),
    true,
  )
  assert.equal(
    shouldFetchCommentsForHeal({
      pr: { ...basePr, head: { sha, repo: { full_name: 'fork/repo' } }, mergeable: false },
      policyRuns: [],
      ciRuns: [],
    }),
    false,
  )
})

test('automerge.mjs: isListCandidateForAutomerge 与 isQuickBlockedForAutomerge 提前过滤无效 PR', () => {
  const sha = 'b'.repeat(40)
  const cleanPr = {
    state: 'open',
    draft: false,
    base: { ref: 'main', repo: { full_name: 'owner/repo' } },
    head: { sha, repo: { full_name: 'owner/repo' } },
    mergeable: true,
    mergeable_state: 'clean',
    labels: [],
  }

  assert.equal(HOLD_LABELS.includes('agents:hold'), true)
  assert.equal(WRITE_PERMISSIONS.includes('write'), true)
  assert.equal(isListCandidateForAutomerge(cleanPr), true)
  assert.equal(isListCandidateForAutomerge({ ...cleanPr, draft: true }), false)
  assert.equal(isListCandidateForAutomerge({ ...cleanPr, state: 'closed' }), false)
  assert.equal(isListCandidateForAutomerge({ ...cleanPr, base: { ref: 'dev', repo: { full_name: 'owner/repo' } } }), false)
  assert.equal(isListCandidateForAutomerge({ ...cleanPr, head: { sha, repo: { full_name: 'other/repo' } } }), false)
  assert.equal(isListCandidateForAutomerge({ ...cleanPr, labels: [{ name: 'agents:hold' }] }), false)

  assert.equal(isQuickBlockedForAutomerge(cleanPr, 'write'), false)
  assert.equal(isQuickBlockedForAutomerge(cleanPr, 'admin'), false)
  assert.equal(isQuickBlockedForAutomerge(cleanPr, 'read'), true)
  assert.equal(isQuickBlockedForAutomerge(cleanPr, null), true)
  assert.equal(isQuickBlockedForAutomerge({ ...cleanPr, mergeable: false }, 'write'), true)
  assert.equal(isQuickBlockedForAutomerge({ ...cleanPr, mergeable_state: 'dirty' }, 'write'), true)
  assert.equal(isQuickBlockedForAutomerge({ ...cleanPr, head: { sha: 'bad-sha', repo: { full_name: 'owner/repo' } } }, 'write'), true)
})

test('claims-git-v2-policy.mjs: createPolicyClaimGetter 在 REST 403 时记录日志并降级精确 ref Git 核对，越权端点拒绝', async () => {
  const fixture = createTempClaimRemote({ taskId: 'T-77', branch: 'agent/dot1-t77' })
  try {
    const errors = []
    const gitFallback = (endpoint) => readGitClaimLeaseFromGit(endpoint, { cwd: fixture.clone })

    // 1) REST 403 -> Git fallback passes valid lease
    const getter403 = createPolicyClaimGetter({
      restGet: async (endpoint) => {
        throw new Error(`GitHub GET ${endpoint} 失败：403 API rate limit exceeded`)
      },
      gitFallback,
      onError: (info) => errors.push(info),
    })
    const okRes = await readGitClaimPolicy(['T-77'], 'agent/dot1-t77', getter403)
    assert.deepEqual(okRes, {
      mode: 'git-v2',
      claims: Object.assign(Object.create(null), { 'T-77': { branch: 'agent/dot1-t77' } }),
      problems: [],
    })
    assert.ok(errors.length >= 1)
    assert.match(String(errors[0]?.error?.message ?? ''), /403/)

    // 2) Wrong branch still denied under fallback
    const wrongBranch = await readGitClaimPolicy(['T-77'], 'agent/dot2-other', getter403)
    assert.equal(wrongBranch.mode, 'git-v2')
    assert.deepEqual(wrongBranch.claims, Object.create(null))

    // 3) REST 404 returns null without invoking gitFallback or onError
    let fallbackCalls = 0
    const errors404 = []
    const getter404 = createPolicyClaimGetter({
      restGet: async (endpoint) => {
        throw new Error(`GitHub GET ${endpoint} 失败：404 Not Found`)
      },
      gitFallback: async () => {
        fallbackCalls++
        return { shouldNot: 'happen' }
      },
      onError: (info) => errors404.push(info),
    })
    const missingRes = await getter404('/git/ref/heads/eng-claims')
    assert.equal(missingRes, null)
    assert.equal(fallbackCalls, 0)
    assert.equal(errors404.length, 0)

    // 4) Strict allowlist rejects non-claim or traversal endpoints
    assert.throws(() => readGitClaimLeaseFromGit('/git/matching-refs/heads/eng-claim-v2/', { cwd: fixture.clone }))
    assert.throws(() => readGitClaimLeaseFromGit('/contents/secrets.env?ref=' + 'c'.repeat(40), { cwd: fixture.clone }))

    // 5) Both REST and Git fail -> fail closed
    const badGetter = createPolicyClaimGetter({
      restGet: async () => {
        throw new Error('GitHub GET /git/ref/heads/eng-claim-v2-active 失败：403')
      },
      gitFallback: async () => {
        throw new Error('git ls-remote failed')
      },
      onError: (info) => errors.push(info),
    })
    const failClosed = await readGitClaimPolicy(['T-77'], 'agent/dot1-t77', badGetter)
    assert.equal(failClosed.claims, null)
    assert.deepEqual(failClosed.problems, ['Git 单任务领取或切换状态无法核对'])
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true })
  }
})

test('cli.mjs: openStopIssuesCount 403 严格非零退出；AGENTS_STOP=1 零请求退出；真实急停 Issue 停止但不报错', async () => {
  const srv403 = await startMockGitHub(async () => ({
    status: 403,
    body: { message: 'API rate limit exceeded for installation' },
  }))
  try {
    for (const cmd of ['automerge', 'heal']) {
      const r = await runGhCli(cmd, { apiUrl: srv403.apiUrl })
      assert.equal(r.status, 1, `${cmd} on 403 must exit 1`)
      assert.equal(r.json?.ok, false)
      assert.match(r.stderr, /403/)

      const beforeStop = srv403.requests.length
      const stopped = await runGhCli(cmd, { apiUrl: srv403.apiUrl, extraEnv: { AGENTS_STOP: '1' } })
      assert.equal(stopped.status, 0)
      assert.equal(srv403.requests.length, beforeStop, 'AGENTS_STOP=1 must make 0 HTTP calls')
    }
  } finally {
    await srv403.close()
  }

  const srvIssue = await startMockGitHub(async (req) => {
    if (req.path === '/repos/owner/repo/issues') {
      return { body: [{ number: 999, labels: [{ name: 'agents:stop' }] }] }
    }
    throw new Error(`unexpected call: ${req.fullPath}`)
  })
  try {
    for (const cmd of ['automerge', 'heal']) {
      const r = await runGhCli(cmd, { apiUrl: srvIssue.apiUrl })
      assert.equal(r.status, 0)
      assert.equal(r.json?.ok, true)
      assert.equal(r.json?.data?.stopped, true)
    }
  } finally {
    await srvIssue.close()
  }
})

test('cli.mjs automerge: workflow_run 收敛单 PR 且单次读取 check-runs；schedule 批量去重权限与跳过冲突/hold/fork', async () => {
  const sha1 = '1'.repeat(40)
  const sha2 = '2'.repeat(40)
  const shaHold = '3'.repeat(40)
  const shaDirty = '4'.repeat(40)
  const prMap = new Map([
    [
      42,
      {
        number: 42,
        state: 'open',
        draft: false,
        user: { login: 'dot1' },
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
        head: { sha: sha1, repo: { full_name: 'owner/repo' } },
        mergeable: true,
        mergeable_state: 'clean',
        labels: [],
      },
    ],
    [
      43,
      {
        number: 43,
        state: 'open',
        draft: false,
        user: { login: 'dot1' },
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
        head: { sha: sha2, repo: { full_name: 'owner/repo' } },
        mergeable: true,
        mergeable_state: 'clean',
        labels: [],
      },
    ],
    [
      44,
      {
        number: 44,
        state: 'open',
        draft: false,
        user: { login: 'dot1' },
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
        head: { sha: shaHold, repo: { full_name: 'owner/repo' } },
        mergeable: true,
        mergeable_state: 'clean',
        labels: [{ name: 'agents:hold' }],
      },
    ],
    [
      45,
      {
        number: 45,
        state: 'open',
        draft: false,
        user: { login: 'dot2' },
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
        head: { sha: shaDirty, repo: { full_name: 'owner/repo' } },
        mergeable: false,
        mergeable_state: 'dirty',
        labels: [],
      },
    ],
    [
      46,
      {
        number: 46,
        state: 'open',
        draft: false,
        user: { login: 'forkuser' },
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
        head: { sha: shaHold, repo: { full_name: 'fork/repo' } },
        mergeable: true,
        mergeable_state: 'clean',
        labels: [],
      },
    ],
  ])

  const srv = await startMockGitHub(async (req) => {
    if (req.path === '/repos/owner/repo/issues') return { body: [] }
    if (req.path === '/repos/owner/repo/pulls' && req.method === 'GET') {
      return { body: [prMap.get(42), prMap.get(43), prMap.get(44), prMap.get(45), prMap.get(46)] }
    }
    const prMatch = /^\/repos\/owner\/repo\/pulls\/(\d+)$/.exec(req.path)
    if (prMatch && req.method === 'GET') return { body: prMap.get(Number(prMatch[1])) }
    const mergeMatch = /^\/repos\/owner\/repo\/pulls\/(\d+)\/merge$/.exec(req.path)
    if (mergeMatch && req.method === 'PUT') return { body: { sha: `merged-${mergeMatch[1]}` } }
    if (req.path.startsWith('/repos/owner/repo/collaborators/')) return { body: { permission: 'write' } }
    const crMatch = /^\/repos\/owner\/repo\/commits\/([0-9a-f]{40})\/check-runs$/.exec(req.path)
    if (crMatch) {
      const sha = crMatch[1]
      const suitePolicy = sha === sha1 ? 101 : 201
      const suiteCi = sha === sha1 ? 102 : 202
      return {
        body: {
          check_runs: [
            {
              name: 'agents-policy',
              head_sha: sha,
              status: 'completed',
              conclusion: 'success',
              started_at: '2026-12-13T01:00:00Z',
              completed_at: '2026-12-13T01:00:10Z',
              check_suite: { id: suitePolicy },
            },
            {
              name: 'agents-ci',
              head_sha: sha,
              status: 'completed',
              conclusion: 'success',
              started_at: '2026-12-13T01:00:00Z',
              completed_at: '2026-12-13T01:01:00Z',
              check_suite: { id: suiteCi },
            },
          ],
        },
      }
    }
    if (req.path === '/repos/owner/repo/actions/runs') {
      const suiteId = Number(new URLSearchParams(req.search).get('check_suite_id'))
      const prNum = suiteId < 200 ? 42 : 43
      const isPolicy = suiteId % 2 === 1
      return {
        body: {
          workflow_runs: [
            {
              path: isPolicy ? '.github/workflows/agents-policy.yml' : '.github/workflows/agents-ci.yml',
              event: isPolicy ? 'pull_request_target' : 'pull_request',
              pull_requests: [{ number: prNum, base: { ref: 'main' } }],
            },
          ],
        },
      }
    }
    throw new Error(`unexpected route ${req.method} ${req.fullPath}`)
  })

  const evFile = path.join(os.tmpdir(), `ev-automerge-${Date.now()}.json`)
  fs.writeFileSync(
    evFile,
    JSON.stringify({
      workflow_run: {
        conclusion: 'success',
        pull_requests: [{ number: 42, base: { ref: 'main' } }],
      },
    }),
  )

  try {
    // 1) workflow_run scoped to PR #42
    const rScoped = await runGhCli('automerge', {
      apiUrl: srv.apiUrl,
      extraEnv: { GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: evFile },
    })
    assert.equal(rScoped.status, 0)
    assert.deepEqual(
      rScoped.json?.data?.merged?.map((m) => m.number),
      [42],
    )
    assert.equal(srv.requests.filter((r) => r.path === '/repos/owner/repo/pulls').length, 0)
    assert.equal(srv.requests.filter((r) => r.path === `/repos/owner/repo/commits/${sha1}/check-runs`).length, 1)

    // 2) schedule scan with caching + pre-filters
    srv.requests.length = 0
    const rSched = await runGhCli('automerge', { apiUrl: srv.apiUrl })
    assert.equal(rSched.status, 0)
    assert.deepEqual(
      rSched.json?.data?.merged?.map((m) => m.number),
      [42, 43],
    )
    assert.equal(srv.requests.filter((r) => r.path === '/repos/owner/repo/collaborators/dot1/permission').length, 1)
    assert.equal(srv.requests.filter((r) => r.path === '/repos/owner/repo/pulls/44').length, 0)
    assert.equal(srv.requests.filter((r) => r.path === '/repos/owner/repo/pulls/46').length, 0)
    assert.equal(srv.requests.filter((r) => r.path === `/repos/owner/repo/commits/${shaDirty}/check-runs`).length, 0)
  } finally {
    fs.rmSync(evFile, { force: true })
    await srv.close()
  }
})

test('cli.mjs heal: workflow_run 失败仅扫关联 PR；schedule 健康与 behind PR 零评论零 /actions/runs 调用且单次 filter=latest', async () => {
  const shaFail = '5'.repeat(40)
  const shaBehind = '6'.repeat(40)
  const prMap = new Map([
    [
      55,
      {
        number: 55,
        state: 'open',
        draft: false,
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
        head: { sha: shaFail, repo: { full_name: 'owner/repo' } },
        mergeable: true,
        mergeable_state: 'clean',
        labels: [],
        updated_at: new Date().toISOString(),
      },
    ],
    [
      61,
      {
        number: 61,
        state: 'open',
        draft: false,
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
        head: { sha: shaBehind, repo: { full_name: 'owner/repo' } },
        mergeable: true,
        mergeable_state: 'behind',
        labels: [],
        updated_at: new Date().toISOString(),
      },
    ],
  ])

  const srv = await startMockGitHub(async (req) => {
    if (req.path === '/repos/owner/repo/issues') return { body: [] }
    if (req.path === '/repos/owner/repo/pulls' && req.method === 'GET') {
      return { body: [prMap.get(61)] }
    }
    const prMatch = /^\/repos\/owner\/repo\/pulls\/(\d+)$/.exec(req.path)
    if (prMatch && req.method === 'GET') return { body: prMap.get(Number(prMatch[1])) }
    const crMatch = /^\/repos\/owner\/repo\/commits\/([0-9a-f]{40})\/check-runs$/.exec(req.path)
    if (crMatch) {
      assert.match(req.search, /filter=latest/)
      const sha = crMatch[1]
      if (sha === shaFail) {
        return {
          body: {
            check_runs: [
              {
                name: 'agents-policy',
                head_sha: shaFail,
                status: 'completed',
                conclusion: 'failure',
                started_at: '2026-12-13T01:00:00Z',
                completed_at: '2026-12-13T01:00:10Z',
                check_suite: { id: 555 },
              },
            ],
          },
        }
      }
      return {
        body: {
          check_runs: [
            {
              name: 'agents-policy',
              head_sha: shaBehind,
              status: 'completed',
              conclusion: 'success',
              started_at: '2026-12-13T01:00:00Z',
              completed_at: '2026-12-13T01:00:10Z',
              check_suite: { id: 666 },
            },
          ],
        },
      }
    }
    if (req.path === '/repos/owner/repo/actions/runs') {
      return {
        body: {
          workflow_runs: [
            {
              path: '.github/workflows/agents-policy.yml',
              event: 'pull_request_target',
              pull_requests: [{ number: 55, base: { ref: 'main' } }],
            },
          ],
        },
      }
    }
    if (req.path === '/repos/owner/repo/issues/55/comments' && req.method === 'GET') return { body: [] }
    if (req.path === '/repos/owner/repo/issues/55/comments' && req.method === 'POST') return { status: 201, body: { id: 1 } }
    if (req.path === '/repos/owner/repo/pulls/61/update-branch' && req.method === 'PUT') return { body: { message: 'Updating' } }
    throw new Error(`unexpected route ${req.method} ${req.fullPath}`)
  })

  const evFile = path.join(os.tmpdir(), `ev-heal-${Date.now()}.json`)
  fs.writeFileSync(
    evFile,
    JSON.stringify({
      workflow_run: {
        conclusion: 'failure',
        pull_requests: [{ number: 55, base: { ref: 'main' } }],
      },
    }),
  )

  try {
    // 1) workflow_run failure targets ONLY #55
    const rFail = await runGhCli('heal', {
      apiUrl: srv.apiUrl,
      extraEnv: { GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: evFile },
    })
    assert.equal(rFail.status, 0)
    assert.deepEqual(rFail.json?.data?.executed, [{ pr: 55, type: 'diagnose_comment' }])
    assert.equal(srv.requests.filter((r) => r.path === '/repos/owner/repo/pulls').length, 0)
    assert.equal(srv.requests.filter((r) => r.path === `/repos/owner/repo/commits/${shaFail}/check-runs`).length, 1)

    // 2) schedule run with passing behind PR #61 -> 0 comment GETs, 0 /actions/runs calls, 1 check-runs call
    srv.requests.length = 0
    const rSched = await runGhCli('heal', { apiUrl: srv.apiUrl })
    assert.equal(rSched.status, 0)
    assert.deepEqual(rSched.json?.data?.executed, [{ pr: 61, type: 'update_branch' }])
    assert.equal(srv.requests.filter((r) => r.path.endsWith('/comments')).length, 0)
    assert.equal(srv.requests.filter((r) => r.path === '/repos/owner/repo/actions/runs').length, 0)
    assert.equal(srv.requests.filter((r) => r.path === `/repos/owner/repo/commits/${shaBehind}/check-runs`).length, 1)
  } finally {
    fs.rmSync(evFile, { force: true })
    await srv.close()
  }
})

test('cli.mjs policy: Git-v2 REST 读取遇 403 时记录日志并降级精确 ref Git 放行合法分支、拒绝非法分支', async () => {
  const fixture = createTempClaimRemote({ taskId: 'T-99', branch: 'agent/dot1-t99' })
  const evFile = path.join(fixture.dir, 'ev-policy.json')
  try {
    // Prepare PR commit and fetch into refs/agents/pr-head just like agents-policy.yml does
    const prWork = path.join(fixture.dir, 'pr-work')
    gitRun(fixture.dir, ['clone', '-b', 'main', fixture.bare, prWork])
    gitRun(prWork, ['checkout', '-b', 'agent/dot1-t99'])
    fs.writeFileSync(path.join(prWork, 'feature.txt'), 'safe work\n')
    gitRun(prWork, ['add', 'feature.txt'])
    gitRun(prWork, ['commit', '-m', 'add feature'])
    gitRun(prWork, ['push', 'origin', 'HEAD:refs/pull/99/head'])
    const prHeadSha = gitRun(prWork, ['rev-parse', 'HEAD'])

    gitRun(fixture.clone, ['fetch', '--no-tags', '--quiet', 'origin', '+refs/pull/99/head:refs/agents/pr-head'])

    let currentHeadRef = 'agent/dot1-t99'
    const srv = await startMockGitHub(async (req) => {
      if (req.path === '/repos/owner/repo/pulls/99') {
        return {
          body: {
            number: 99,
            title: '[T-99] test PR',
            body: 'safe pr',
            user: { login: 'dot1' },
            base: { ref: 'main', repo: { full_name: 'owner/repo' } },
            head: { ref: currentHeadRef, sha: prHeadSha, repo: { full_name: 'owner/repo' } },
            labels: [],
          },
        }
      }
      if (req.path === '/repos/owner/repo/collaborators/dot1/permission') {
        return { body: { permission: 'write' } }
      }
      if (req.path.startsWith('/repos/owner/repo/git/ref/') || req.path.startsWith('/repos/owner/repo/contents/lease.json')) {
        return { status: 403, body: { message: 'API rate limit exceeded for installation' } }
      }
      throw new Error(`unexpected policy route ${req.method} ${req.fullPath}`)
    })

    fs.writeFileSync(
      evFile,
      JSON.stringify({
        pull_request: { number: 99, head: { ref: 'agent/dot1-t99', sha: prHeadSha } },
      }),
    )

    try {
      // 1) Valid branch passes via Git fallback despite REST 403
      const rOk = await runGhCli('policy', { apiUrl: srv.apiUrl, agentsRoot: fixture.clone, extraArgs: ['--event', evFile] })
      assert.equal(rOk.status, 0, `expected policy pass, stderr=${rOk.stderr} stdout=${rOk.stdout}`)
      assert.deepEqual(rOk.json?.data?.problems, [])
      assert.match(rOk.stderr, /403/)

      // 2) Wrong branch denied fail-closed under Git fallback
      currentHeadRef = 'agent/dot2-hijack'
      const rBad = await runGhCli('policy', { apiUrl: srv.apiUrl, agentsRoot: fixture.clone, extraArgs: ['--event', evFile] })
      assert.equal(rBad.status, 1)
      assert.ok((rBad.json?.data?.problems ?? []).length > 0)
    } finally {
      await srv.close()
    }
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true })
  }
})
