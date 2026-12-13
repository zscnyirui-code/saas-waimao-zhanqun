import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { selectCatchupPrNumbersFromGraphql } from '../github/automerge.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const GH_CLI_PATH = path.join(REPO_ROOT, 'tools', 'eng', 'github', 'cli.mjs')
const TEST_TOKEN_PLACEHOLDER = 'test-token-placeholder-catchup-0001'

function makeCheckRun(name, status, conclusion, startedAt, completedAt = startedAt) {
  return { __typename: 'CheckRun', name, status, conclusion, startedAt, completedAt }
}

function makeGraphqlPr({
  number,
  isDraft = false,
  mergeable = 'MERGEABLE',
  baseRefName = 'main',
  headRefOid = 'a'.repeat(40),
  commitOid = headRefOid,
  baseRepo = 'owner/repo',
  headRepo = 'owner/repo',
  labels = [],
  updatedAt = '2026-12-13T05:00:00Z',
  contexts = [
    makeCheckRun('agents-policy', 'COMPLETED', 'SUCCESS', '2026-12-13T05:00:10Z'),
    makeCheckRun('agents-ci', 'COMPLETED', 'SUCCESS', '2026-12-13T05:05:00Z'),
  ],
} = {}) {
  return {
    number,
    isDraft,
    mergeable,
    baseRefName,
    headRefOid,
    updatedAt,
    baseRepository: baseRepo ? { nameWithOwner: baseRepo } : null,
    headRepository: headRepo ? { nameWithOwner: headRepo } : null,
    labels: { nodes: labels.map((name) => ({ name })) },
    commits: {
      nodes: [
        {
          commit: {
            oid: commitOid,
            statusCheckRollup: { contexts: { nodes: contexts } },
          },
        },
      ],
    },
  }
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
    res.writeHead(status, { 'content-type': 'application/json', ...(out?.headers ?? {}) })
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

function runGhCli(cmd, { apiUrl, extraEnv = {}, extraArgs = [] } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [GH_CLI_PATH, cmd, ...extraArgs], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GITHUB_TOKEN: TEST_TOKEN_PLACEHOLDER,
        GITHUB_REPOSITORY: 'owner/repo',
        GITHUB_API_URL: apiUrl,
        GITHUB_GRAPHQL_URL: `${apiUrl}/graphql`,
        AGENTS_ROOT: REPO_ROOT,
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
    child.stdout.on('data', (c) => {
      stdout += c
    })
    child.stderr.on('data', (c) => {
      stderr += c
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

test('automerge.mjs: selectCatchupPrNumbersFromGraphql 严格筛出滞留双绿 PR 并按最早更新优先排序', () => {
  const graphqlPayload = {
    data: {
      repository: {
        pullRequests: {
          nodes: [
            // 合法但较晚更新
            makeGraphqlPr({ number: 452, updatedAt: '2026-12-13T05:03:00Z' }),
            // 较早更新，且经历过 403 失败后重跑成功（旧 FAILURE + 新 SUCCESS）
            makeGraphqlPr({
              number: 409,
              updatedAt: '2026-12-13T04:28:00Z',
              contexts: [
                makeCheckRun('agents-policy', 'COMPLETED', 'FAILURE', '2026-12-13T04:15:00Z'),
                makeCheckRun('agents-ci', 'COMPLETED', 'SUCCESS', '2026-12-13T04:25:00Z'),
                makeCheckRun('agents-policy', 'COMPLETED', 'SUCCESS', '2026-12-13T05:26:00Z'),
              ],
            }),
            // 合法，mergeable=UNKNOWN 也允许进入（交由 REST evaluateAutomerge 复核）
            makeGraphqlPr({ number: 451, mergeable: 'UNKNOWN', updatedAt: '2026-12-13T05:00:00Z' }),
            // 排除项：草稿、冲突、hold、fork、非 main、commit oid 不一致、CI 运行中、最新失败
            makeGraphqlPr({ number: 501, isDraft: true }),
            makeGraphqlPr({ number: 502, mergeable: 'CONFLICTING' }),
            makeGraphqlPr({ number: 503, labels: ['agents:hold'] }),
            makeGraphqlPr({ number: 504, labels: ['do-not-merge'] }),
            makeGraphqlPr({ number: 505, headRepo: 'fork/repo' }),
            makeGraphqlPr({ number: 506, baseRefName: 'dev' }),
            makeGraphqlPr({ number: 507, commitOid: 'b'.repeat(40) }),
            makeGraphqlPr({
              number: 508,
              contexts: [
                makeCheckRun('agents-policy', 'COMPLETED', 'SUCCESS', '2026-12-13T05:00:10Z'),
                makeCheckRun('agents-ci', 'IN_PROGRESS', null, '2026-12-13T05:01:00Z', null),
              ],
            }),
            makeGraphqlPr({
              number: 509,
              contexts: [
                makeCheckRun('agents-policy', 'COMPLETED', 'SUCCESS', '2026-12-13T05:00:10Z'),
                makeCheckRun('agents-ci', 'COMPLETED', 'SUCCESS', '2026-12-13T05:02:00Z'),
                makeCheckRun('agents-ci', 'COMPLETED', 'FAILURE', '2026-12-13T05:10:00Z'),
              ],
            }),
            makeGraphqlPr({ number: 510, updatedAt: '2026-12-13T04:00:00Z' }),
          ],
        },
      },
    },
  }

  const picked = selectCatchupPrNumbersFromGraphql(graphqlPayload, {
    baseRef: 'main',
    excludeNumbers: [510],
    maxCount: 2,
  })
  assert.deepEqual(picked, [409, 451])

  const allPicked = selectCatchupPrNumbersFromGraphql(graphqlPayload, {
    baseRef: 'main',
    excludeNumbers: [510],
    maxCount: 10,
  })
  assert.deepEqual(allPicked, [409, 451, 452])
  assert.deepEqual(selectCatchupPrNumbersFromGraphql(null), [])
})

test('workflows: agents-automerge.yml 在 workflow_run 路径于 automerge 后、inbox-rollup 前执行 automerge-catchup', () => {
  const wfPath = path.join(REPO_ROOT, '.github', 'workflows', 'agents-automerge.yml')
  const raw = fs.readFileSync(wfPath, 'utf8')
  const idxAutomerge = raw.indexOf('tools/eng/github/cli.mjs automerge\n')
  const idxCatchup = raw.indexOf('tools/eng/github/cli.mjs automerge-catchup')
  const idxRollup = raw.indexOf('tools/eng/github/cli.mjs inbox-rollup')
  assert.ok(idxAutomerge >= 0, '缺少 automerge 步骤')
  assert.ok(idxCatchup > idxAutomerge, '缺少 automerge-catchup 步骤或顺序不在 automerge 之后')
  assert.ok(idxRollup > idxCatchup, 'automerge-catchup 必须在 inbox-rollup 之前运行')
  assert.match(raw, /github\.event_name\s*==\s*'workflow_run'/)
})

test('cli.mjs automerge-catchup: 急停/403 失败关闭；无滞留 PR 零 REST 详查；有滞留 PR 走严格 REST 鉴权补合并阻断伪造', async () => {
  // 1) 403 / 急停 Issue / AGENTS_STOP=1 均严格遵循现有门禁
  const srv403 = await startMockGitHub(async () => ({
    status: 403,
    body: { message: 'API rate limit exceeded' },
  }))
  try {
    const r403 = await runGhCli('automerge-catchup', { apiUrl: srv403.apiUrl })
    assert.equal(r403.status, 1)
    assert.equal(r403.json?.ok, false)

    const beforeStop = srv403.requests.length
    const rStopVar = await runGhCli('automerge-catchup', {
      apiUrl: srv403.apiUrl,
      extraEnv: { AGENTS_STOP: '1' },
    })
    assert.equal(rStopVar.status, 0)
    assert.equal(srv403.requests.length, beforeStop)
  } finally {
    await srv403.close()
  }

  const srvIssue = await startMockGitHub(async (req) => {
    if (req.path === '/repos/owner/repo/issues') return { body: [{ number: 1, labels: [{ name: 'agents:stop' }] }] }
    throw new Error(`unexpected call when stop issue open: ${req.method} ${req.fullPath}`)
  })
  try {
    const rStopIssue = await runGhCli('automerge-catchup', { apiUrl: srvIssue.apiUrl })
    assert.equal(rStopIssue.status, 0)
    assert.equal(rStopIssue.json?.data?.stopped, true)
  } finally {
    await srvIssue.close()
  }

  // 2) 无滞留双绿 PR 时：仅 1 次 /issues + 1 次 /graphql，绝不请求 /pulls/{n} 或 /check-runs
  const srvEmpty = await startMockGitHub(async (req) => {
    if (req.path === '/repos/owner/repo/issues') return { body: [] }
    if (req.path === '/graphql') {
      return {
        body: {
          data: {
            repository: {
              pullRequests: {
                nodes: [
                  makeGraphqlPr({ number: 700, isDraft: true }),
                  makeGraphqlPr({
                    number: 701,
                    contexts: [
                      makeCheckRun('agents-policy', 'COMPLETED', 'SUCCESS', '2026-12-13T05:00:00Z'),
                      makeCheckRun('agents-ci', 'IN_PROGRESS', null, '2026-12-13T05:00:00Z', null),
                    ],
                  }),
                ],
              },
            },
          },
        },
      }
    }
    throw new Error(`unexpected REST call when no stranded PRs: ${req.method} ${req.fullPath}`)
  })
  try {
    const rEmpty = await runGhCli('automerge-catchup', { apiUrl: srvEmpty.apiUrl })
    assert.equal(rEmpty.status, 0, rEmpty.stderr)
    assert.deepEqual(rEmpty.json?.data?.merged, [])
    assert.equal(srvEmpty.requests.filter((r) => r.path === '/graphql').length, 1)
  } finally {
    await srvEmpty.close()
  }

  // 3) 有滞留双绿 PR 时：严格走 REST 鉴权，只合并真过门禁的 PR，伪造 workflow 路径被 REST 拦截
  const shaOk = '1'.repeat(40)
  const shaSpoof = '2'.repeat(40)
  const shaRead = '3'.repeat(40)
  const prMap = new Map([
    [
      101,
      {
        number: 101,
        state: 'open',
        draft: false,
        user: { login: 'dot1' },
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
        head: { sha: shaOk, repo: { full_name: 'owner/repo' } },
        mergeable: true,
        mergeable_state: 'clean',
        labels: [],
      },
    ],
    [
      102,
      {
        number: 102,
        state: 'open',
        draft: false,
        user: { login: 'dot2' },
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
        head: { sha: shaSpoof, repo: { full_name: 'owner/repo' } },
        mergeable: true,
        mergeable_state: 'clean',
        labels: [],
      },
    ],
    [
      103,
      {
        number: 103,
        state: 'open',
        draft: false,
        user: { login: 'reader' },
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
        head: { sha: shaRead, repo: { full_name: 'owner/repo' } },
        mergeable: true,
        mergeable_state: 'clean',
        labels: [],
      },
    ],
  ])

  const mergedCalls = []
  const srvCatchup = await startMockGitHub(async (req) => {
    if (req.path === '/repos/owner/repo/issues') return { body: [] }
    if (req.path === '/graphql') {
      return {
        body: {
          data: {
            repository: {
              pullRequests: {
                nodes: [
                  makeGraphqlPr({ number: 101, headRefOid: shaOk, updatedAt: '2026-12-13T05:00:00Z' }),
                  makeGraphqlPr({ number: 102, headRefOid: shaSpoof, updatedAt: '2026-12-13T05:01:00Z' }),
                  makeGraphqlPr({ number: 103, headRefOid: shaRead, updatedAt: '2026-12-13T05:02:00Z' }),
                ],
              },
            },
          },
        },
      }
    }
    const prMatch = /^\/repos\/owner\/repo\/pulls\/(\d+)$/.exec(req.path)
    if (prMatch && req.method === 'GET') return { body: prMap.get(Number(prMatch[1])) }
    const mergeMatch = /^\/repos\/owner\/repo\/pulls\/(\d+)\/merge$/.exec(req.path)
    if (mergeMatch && req.method === 'PUT') {
      mergedCalls.push({ number: Number(mergeMatch[1]), sha: req.body?.sha })
      return { body: { sha: `merged-${mergeMatch[1]}` } }
    }
    if (req.path === '/repos/owner/repo/collaborators/reader/permission') return { body: { permission: 'read' } }
    if (req.path.startsWith('/repos/owner/repo/collaborators/')) return { body: { permission: 'write' } }
    const crMatch = /^\/repos\/owner\/repo\/commits\/([0-9a-f]{40})\/check-runs$/.exec(req.path)
    if (crMatch) {
      const sha = crMatch[1]
      const baseSuite = sha === shaOk ? 100 : 200
      return {
        body: {
          check_runs: [
            {
              name: 'agents-policy',
              head_sha: sha,
              status: 'completed',
              conclusion: 'success',
              started_at: '2026-12-13T05:00:00Z',
              completed_at: '2026-12-13T05:00:10Z',
              check_suite: { id: baseSuite + 1 },
            },
            {
              name: 'agents-ci',
              head_sha: sha,
              status: 'completed',
              conclusion: 'success',
              started_at: '2026-12-13T05:00:00Z',
              completed_at: '2026-12-13T05:02:00Z',
              check_suite: { id: baseSuite + 2 },
            },
          ],
        },
      }
    }
    if (req.path === '/repos/owner/repo/actions/runs') {
      const suiteId = Number(new URLSearchParams(req.search).get('check_suite_id'))
      const isOk = suiteId < 200
      const isPolicy = suiteId % 2 === 1
      return {
        body: {
          workflow_runs: [
            {
              path: isOk ? (isPolicy ? '.github/workflows/agents-policy.yml' : '.github/workflows/agents-ci.yml') : '.github/workflows/spoofed.yml',
              event: isPolicy ? 'pull_request_target' : 'pull_request',
              pull_requests: [{ number: isOk ? 101 : 102, base: { ref: 'main' } }],
            },
          ],
        },
      }
    }
    throw new Error(`unexpected route ${req.method} ${req.fullPath}`)
  })
  try {
    const r = await runGhCli('automerge-catchup', { apiUrl: srvCatchup.apiUrl })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(mergedCalls, [{ number: 101, sha: shaOk }])
    assert.deepEqual(
      r.json?.data?.merged?.map((m) => m.number),
      [101],
    )
    assert.equal(
      r.json?.data?.skipped?.some((s) => s.number === 102),
      true,
    )
    assert.equal(
      r.json?.data?.skipped?.some((s) => s.number === 103),
      true,
    )
  } finally {
    await srvCatchup.close()
  }
})
