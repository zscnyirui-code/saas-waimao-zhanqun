// DEPLOY-AUTOMERGE-HANDOFF-TEST：离线合成事件验收测试（不接触真实凭据、不直推、不触发真实部署）。
// 验证同一主线 SHA 经同提交双绿自动合并后只移交一次 deploy.yml（workflow_dispatch），
// 重复、失败、非主线、停工、SHA 漂移与未核验合并均失败关闭且不下发；同时守护工作流环境保护与最小权限边界。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { evaluateDeployHandoff } from '../github/automerge.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const GH_CLI_PATH = path.join(REPO_ROOT, 'tools', 'eng', 'github', 'cli.mjs')
const TEST_TOKEN_PLACEHOLDER = 'test-token-placeholder-deploy-handoff-0001'

const SHA_BEFORE = '1'.repeat(40)
const SHA_PR_HEAD = '2'.repeat(40)
const SHA_MERGE = '3'.repeat(40)
const SHA_TARGET = '4'.repeat(40)
const SHA_OTHER = '5'.repeat(40)

function makeMergedProof(overrides = {}) {
  const headSha = overrides.headSha ?? SHA_PR_HEAD
  return {
    number: 801,
    baseRef: 'main',
    headSha,
    mergeSha: SHA_MERGE,
    policy: { headSha, status: 'completed', conclusion: 'success' },
    ci: { headSha, status: 'completed', conclusion: 'success' },
    ...overrides,
  }
}

function makeDeployRun(overrides = {}) {
  return {
    id: 9001,
    name: 'deploy',
    path: '.github/workflows/deploy.yml',
    head_branch: 'main',
    head_sha: SHA_TARGET,
    event: 'workflow_dispatch',
    status: 'queued',
    conclusion: null,
    ...overrides,
  }
}

function baseHandoffInput(overrides = {}) {
  return {
    ref: 'refs/heads/main',
    targetSha: SHA_TARGET,
    beforeSha: SHA_BEFORE,
    eventName: 'workflow_run',
    workflowRun: { status: 'completed', conclusion: 'success' },
    mergedPrs: [makeMergedProof()],
    existingDeployRuns: [],
    stopVar: '',
    stopIssuesCount: 0,
    ...overrides,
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
        GITHUB_REF: 'refs/heads/main',
        GITHUB_EVENT_NAME: '',
        GITHUB_EVENT_PATH: '',
        GITHUB_STEP_SUMMARY: '',
        BEFORE_SHA: '',
        TARGET_SHA: '',
        AUTOMERGE_HANDOFF_FILE: '',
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

test('evaluateDeployHandoff: 同提交双绿自动合并推进主线且无重复部署记录时放行单次移交', () => {
  const res = evaluateDeployHandoff(baseHandoffInput())
  assert.equal(res.shouldDispatch, true, res.problems.join('; '))
  assert.equal(res.reason, 'eligible')
  assert.equal(res.sha, SHA_TARGET)
  assert.equal(res.ref, 'main')
  assert.equal(res.workflow, 'deploy.yml')
  assert.deepEqual(res.problems, [])

  // 旧 SHA 或其他工作流的运行记录不阻挡当前目标 SHA 首次移交
  const withOtherRuns = evaluateDeployHandoff(
    baseHandoffInput({
      existingDeployRuns: [
        makeDeployRun({ head_sha: SHA_OTHER, status: 'completed', conclusion: 'success' }),
        makeDeployRun({ path: '.github/workflows/other.yml', head_sha: SHA_TARGET }),
      ],
    }),
  )
  assert.equal(withOtherRuns.shouldDispatch, true, withOtherRuns.problems.join('; '))

  // schedule / workflow_dispatch 路径在存在已核验双绿合并时同样放行
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ eventName: 'schedule', workflowRun: null })).shouldDispatch, true)
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ eventName: 'workflow_dispatch', workflowRun: null })).shouldDispatch, true)
})

test('evaluateDeployHandoff: 同一主线 SHA 已有任意 deploy.yml 运行或列表缺失时拒绝重复下发', () => {
  for (const runOverride of [
    { event: 'workflow_dispatch', status: 'queued', conclusion: null },
    { event: 'workflow_dispatch', status: 'in_progress', conclusion: null },
    { event: 'workflow_dispatch', status: 'completed', conclusion: 'success' },
    { event: 'workflow_dispatch', status: 'completed', conclusion: 'failure' },
    { event: 'push', status: 'completed', conclusion: 'success' },
    { path: '.github/workflows/deploy.yml@refs/heads/main', event: 'push', status: 'queued', conclusion: null },
  ]) {
    const res = evaluateDeployHandoff(baseHandoffInput({ existingDeployRuns: [makeDeployRun(runOverride)] }))
    assert.equal(res.shouldDispatch, false)
    assert.equal(res.reason, 'already_dispatched')
  }

  assert.equal(evaluateDeployHandoff(baseHandoffInput({ existingDeployRuns: null })).shouldDispatch, false)
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ existingDeployRuns: undefined })).shouldDispatch, false)
})

test('evaluateDeployHandoff: 停工、非主线、失败事件、主线未推进及双绿证据不全均失败关闭', () => {
  // 停工
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ stopVar: '1' })).shouldDispatch, false)
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ stopIssuesCount: 1 })).shouldDispatch, false)
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ stopIssuesCount: null })).shouldDispatch, false)
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ stopIssuesCount: undefined })).shouldDispatch, false)

  // 非主线
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ ref: 'refs/heads/agent/dot1-test' })).shouldDispatch, false)
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ ref: '' })).shouldDispatch, false)
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ mergedPrs: [makeMergedProof({ baseRef: 'develop' })] })).shouldDispatch, false)

  // 触发事件失败或未完成
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ workflowRun: { status: 'completed', conclusion: 'failure' } })).shouldDispatch, false)
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ workflowRun: { status: 'completed', conclusion: 'cancelled' } })).shouldDispatch, false)
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ workflowRun: { status: 'in_progress', conclusion: null } })).shouldDispatch, false)
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ workflowRun: null })).shouldDispatch, false)

  // 主线未推进或目标 SHA 非法
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ beforeSha: SHA_TARGET })).shouldDispatch, false)
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ targetSha: 'not-a-sha' })).shouldDispatch, false)

  // 无合并记录或同提交双绿证据缺失/不匹配
  assert.equal(evaluateDeployHandoff(baseHandoffInput({ mergedPrs: [] })).shouldDispatch, false)
  assert.equal(
    evaluateDeployHandoff(
      baseHandoffInput({
        mergedPrs: [makeMergedProof({ policy: { headSha: SHA_OTHER, status: 'completed', conclusion: 'success' } })],
      }),
    ).shouldDispatch,
    false,
  )
  assert.equal(
    evaluateDeployHandoff(
      baseHandoffInput({
        mergedPrs: [makeMergedProof({ ci: { headSha: SHA_PR_HEAD, status: 'completed', conclusion: 'failure' } })],
      }),
    ).shouldDispatch,
    false,
  )
  assert.equal(
    evaluateDeployHandoff(
      baseHandoffInput({
        mergedPrs: [makeMergedProof({ ci: { headSha: SHA_PR_HEAD, status: 'in_progress', conclusion: null } })],
      }),
    ).shouldDispatch,
    false,
  )
})

test('cli.mjs 端到端合成事件：自动合并双绿 PR 后只移交一次 deploy.yml，重复/失败/非主线/停工/漂移均不下发', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-handoff-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
  const handoffFile = path.join(tmpDir, 'handoff.json')
  const okEventPath = path.join(tmpDir, 'workflow-run-ok.json')
  const failEventPath = path.join(tmpDir, 'workflow-run-fail.json')
  fs.writeFileSync(
    okEventPath,
    JSON.stringify({
      workflow_run: {
        status: 'completed',
        conclusion: 'success',
        head_branch: 'agent/dot2-demo',
        pull_requests: [{ number: 801, base: { ref: 'main' } }],
      },
    }),
  )
  fs.writeFileSync(
    failEventPath,
    JSON.stringify({
      workflow_run: {
        status: 'completed',
        conclusion: 'failure',
        head_branch: 'agent/dot2-demo',
        pull_requests: [{ number: 801, base: { ref: 'main' } }],
      },
    }),
  )

  const state = {
    dispatches: [],
    deployRuns: [],
    remoteMainSha: SHA_TARGET,
    stopIssues: [],
    failIssuesApi: false,
  }

  const srv = await startMockGitHub(async (req) => {
    if (req.path === '/repos/owner/repo/issues') {
      if (state.failIssuesApi) return { status: 403, body: { message: 'API rate limit exceeded' } }
      return { body: state.stopIssues }
    }
    if (req.path === '/repos/owner/repo/pulls/801' && req.method === 'GET') {
      return {
        body: {
          number: 801,
          state: 'open',
          draft: false,
          user: { login: 'dot2' },
          base: { ref: 'main', repo: { full_name: 'owner/repo' } },
          head: { ref: 'agent/dot2-demo', sha: SHA_PR_HEAD, repo: { full_name: 'owner/repo' } },
          mergeable: true,
          mergeable_state: 'clean',
          labels: [],
        },
      }
    }
    if (req.path === '/repos/owner/repo/collaborators/dot2/permission') {
      return { body: { permission: 'write' } }
    }
    if (req.path === `/repos/owner/repo/commits/${SHA_PR_HEAD}/check-runs`) {
      return {
        body: {
          check_runs: [
            {
              name: 'agents-policy',
              head_sha: SHA_PR_HEAD,
              status: 'completed',
              conclusion: 'success',
              started_at: '2026-12-13T12:00:00Z',
              completed_at: '2026-12-13T12:00:10Z',
              check_suite: { id: 301 },
            },
            {
              name: 'agents-ci',
              head_sha: SHA_PR_HEAD,
              status: 'completed',
              conclusion: 'success',
              started_at: '2026-12-13T12:00:00Z',
              completed_at: '2026-12-13T12:02:00Z',
              check_suite: { id: 302 },
            },
          ],
        },
      }
    }
    if (req.path === '/repos/owner/repo/actions/runs') {
      const suiteId = Number(new URLSearchParams(req.search).get('check_suite_id'))
      const isPolicy = suiteId === 301
      return {
        body: {
          workflow_runs: [
            {
              path: isPolicy ? '.github/workflows/agents-policy.yml' : '.github/workflows/agents-ci.yml',
              event: isPolicy ? 'pull_request_target' : 'pull_request',
              pull_requests: [{ number: 801, base: { ref: 'main' } }],
            },
          ],
        },
      }
    }
    if (req.path === '/repos/owner/repo/pulls/801/merge' && req.method === 'PUT') {
      return { body: { sha: SHA_MERGE } }
    }
    if (req.path === '/repos/owner/repo/git/ref/heads/main' && req.method === 'GET') {
      return { body: { object: { sha: state.remoteMainSha } } }
    }
    if (req.path === '/repos/owner/repo/actions/workflows/deploy.yml/runs' && req.method === 'GET') {
      const params = new URLSearchParams(req.search)
      assert.equal(params.get('branch'), 'main')
      const wantedSha = params.get('head_sha')
      return {
        body: {
          workflow_runs: state.deployRuns.filter((r) => r.head_sha === wantedSha),
        },
      }
    }
    if (req.path === '/repos/owner/repo/actions/workflows/deploy.yml/dispatches' && req.method === 'POST') {
      state.dispatches.push(req.body)
      state.deployRuns.push(makeDeployRun({ head_sha: state.remoteMainSha, status: 'queued', conclusion: null }))
      return { status: 204 }
    }
    throw new Error(`unexpected route ${req.method} ${req.fullPath}`)
  })

  try {
    // 1) automerge 合并双绿 PR 并写入移交证明文件
    const rMerge = await runGhCli('automerge', {
      apiUrl: srv.apiUrl,
      extraEnv: {
        GITHUB_EVENT_NAME: 'workflow_run',
        GITHUB_EVENT_PATH: okEventPath,
        AUTOMERGE_HANDOFF_FILE: handoffFile,
      },
    })
    assert.equal(rMerge.status, 0, rMerge.stderr)
    assert.equal(rMerge.json?.data?.merged?.length, 1)
    assert.equal(fs.existsSync(handoffFile), true, '合并成功后应写入 AUTOMERGE_HANDOFF_FILE')

    // 2) 首次 deploy-handoff：只下发一次 workflow_dispatch（ref=main）
    const rFirst = await runGhCli('deploy-handoff', {
      apiUrl: srv.apiUrl,
      extraEnv: {
        GITHUB_REF: 'refs/heads/main',
        GITHUB_EVENT_NAME: 'workflow_run',
        GITHUB_EVENT_PATH: okEventPath,
        BEFORE_SHA: SHA_BEFORE,
        TARGET_SHA: SHA_TARGET,
        AUTOMERGE_HANDOFF_FILE: handoffFile,
      },
    })
    assert.equal(rFirst.status, 0, rFirst.stderr)
    assert.equal(rFirst.json?.data?.dispatched, true)
    assert.equal(rFirst.json?.data?.sha, SHA_TARGET)
    assert.deepEqual(state.dispatches, [{ ref: 'main' }])

    // 3) 同一主线 SHA 重复触发 deploy-handoff：检测到已有 deploy.yml 运行，不再下发
    const rDup = await runGhCli('deploy-handoff', {
      apiUrl: srv.apiUrl,
      extraEnv: {
        GITHUB_REF: 'refs/heads/main',
        GITHUB_EVENT_NAME: 'workflow_run',
        GITHUB_EVENT_PATH: okEventPath,
        BEFORE_SHA: SHA_BEFORE,
        TARGET_SHA: SHA_TARGET,
        AUTOMERGE_HANDOFF_FILE: handoffFile,
      },
    })
    assert.equal(rDup.status, 0, rDup.stderr)
    assert.equal(rDup.json?.data?.dispatched, false)
    assert.equal(rDup.json?.data?.reason, 'already_dispatched')
    assert.equal(state.dispatches.length, 1)

    // 清理已记录运行以验证其余负例都能独立拦截（不会误下发）
    state.deployRuns = []

    // 4) 失败的 workflow_run 事件：不下发
    const rFail = await runGhCli('deploy-handoff', {
      apiUrl: srv.apiUrl,
      extraEnv: {
        GITHUB_REF: 'refs/heads/main',
        GITHUB_EVENT_NAME: 'workflow_run',
        GITHUB_EVENT_PATH: failEventPath,
        BEFORE_SHA: SHA_BEFORE,
        TARGET_SHA: SHA_TARGET,
        AUTOMERGE_HANDOFF_FILE: handoffFile,
      },
    })
    assert.equal(rFail.status, 0, rFail.stderr)
    assert.equal(rFail.json?.data?.dispatched, false)
    assert.equal(state.dispatches.length, 1)

    // 5) 非主线分支：不下发
    const rNonMain = await runGhCli('deploy-handoff', {
      apiUrl: srv.apiUrl,
      extraEnv: {
        GITHUB_REF: 'refs/heads/agent/dot1-preview',
        GITHUB_EVENT_NAME: 'workflow_run',
        GITHUB_EVENT_PATH: okEventPath,
        BEFORE_SHA: SHA_BEFORE,
        TARGET_SHA: SHA_TARGET,
        AUTOMERGE_HANDOFF_FILE: handoffFile,
      },
    })
    assert.equal(rNonMain.status, 0, rNonMain.stderr)
    assert.equal(rNonMain.json?.data?.dispatched, false)
    assert.equal(state.dispatches.length, 1)

    // 6) 停工变量 AGENTS_STOP=1 与开放 agents:stop Issue：均不下发
    const rStopVar = await runGhCli('deploy-handoff', {
      apiUrl: srv.apiUrl,
      extraEnv: {
        AGENTS_STOP: '1',
        GITHUB_REF: 'refs/heads/main',
        GITHUB_EVENT_NAME: 'workflow_run',
        GITHUB_EVENT_PATH: okEventPath,
        BEFORE_SHA: SHA_BEFORE,
        TARGET_SHA: SHA_TARGET,
        AUTOMERGE_HANDOFF_FILE: handoffFile,
      },
    })
    assert.equal(rStopVar.status, 0, rStopVar.stderr)
    assert.equal(rStopVar.json?.data?.dispatched, false)
    assert.equal(rStopVar.json?.data?.stopped, true)

    state.stopIssues = [{ number: 99, labels: [{ name: 'agents:stop' }] }]
    const rStopIssue = await runGhCli('deploy-handoff', {
      apiUrl: srv.apiUrl,
      extraEnv: {
        GITHUB_REF: 'refs/heads/main',
        GITHUB_EVENT_NAME: 'workflow_run',
        GITHUB_EVENT_PATH: okEventPath,
        BEFORE_SHA: SHA_BEFORE,
        TARGET_SHA: SHA_TARGET,
        AUTOMERGE_HANDOFF_FILE: handoffFile,
      },
    })
    assert.equal(rStopIssue.status, 0, rStopIssue.stderr)
    assert.equal(rStopIssue.json?.data?.dispatched, false)
    assert.equal(rStopIssue.json?.data?.stopped, true)
    state.stopIssues = []

    // 7) 急停检查 API 异常：严格失败退出且不下发
    state.failIssuesApi = true
    const rApiErr = await runGhCli('deploy-handoff', {
      apiUrl: srv.apiUrl,
      extraEnv: {
        GITHUB_REF: 'refs/heads/main',
        GITHUB_EVENT_NAME: 'workflow_run',
        GITHUB_EVENT_PATH: okEventPath,
        BEFORE_SHA: SHA_BEFORE,
        TARGET_SHA: SHA_TARGET,
        AUTOMERGE_HANDOFF_FILE: handoffFile,
      },
    })
    assert.equal(rApiErr.status, 1)
    assert.equal(rApiErr.json?.ok, false)
    state.failIssuesApi = false

    // 8) 远端 main HEAD 与目标 SHA 不一致（并发漂移）：失败关闭，不下发
    state.remoteMainSha = SHA_OTHER
    const rDrift = await runGhCli('deploy-handoff', {
      apiUrl: srv.apiUrl,
      extraEnv: {
        GITHUB_REF: 'refs/heads/main',
        GITHUB_EVENT_NAME: 'workflow_run',
        GITHUB_EVENT_PATH: okEventPath,
        BEFORE_SHA: SHA_BEFORE,
        TARGET_SHA: SHA_TARGET,
        AUTOMERGE_HANDOFF_FILE: handoffFile,
      },
    })
    assert.equal(rDrift.status, 0, rDrift.stderr)
    assert.equal(rDrift.json?.data?.dispatched, false)
    assert.equal(rDrift.json?.data?.reason, 'main_sha_mismatch')
    state.remoteMainSha = SHA_TARGET

    // 9) 无合并证明文件（本轮未自动合并任何 PR）：不下发
    const rNoMerge = await runGhCli('deploy-handoff', {
      apiUrl: srv.apiUrl,
      extraEnv: {
        GITHUB_REF: 'refs/heads/main',
        GITHUB_EVENT_NAME: 'workflow_run',
        GITHUB_EVENT_PATH: okEventPath,
        BEFORE_SHA: SHA_BEFORE,
        TARGET_SHA: SHA_TARGET,
        AUTOMERGE_HANDOFF_FILE: path.join(tmpDir, 'missing.json'),
      },
    })
    assert.equal(rNoMerge.status, 0, rNoMerge.stderr)
    assert.equal(rNoMerge.json?.data?.dispatched, false)
    assert.equal(state.dispatches.length, 1)
  } finally {
    await srv.close()
  }
})

test('workflows 安全边界：agents-automerge.yml 仅以内置令牌在主线归并后移交 deploy-handoff，不引入新凭据且保留 deploy.yml 环境与最小权限', () => {
  const automergeRaw = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'agents-automerge.yml'), 'utf8')
  const deployRaw = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'deploy.yml'), 'utf8')

  // agents-automerge.yml：不挂载部署环境、不接触部署密钥、不引入新凭据
  assert.doesNotMatch(automergeRaw, /\benvironment:\s*test-server/)
  assert.doesNotMatch(automergeRaw, /DEPLOY_SSH_KEY|DEPLOY_INIT_SSH_KEY|secrets\./)
  assert.match(automergeRaw, /^\s*actions:\s*write\s*$/m, '移交 workflow_dispatch 需最小 actions: write 权限')
  assert.match(automergeRaw, /AUTOMERGE_HANDOFF_FILE/)
  assert.match(automergeRaw, /GITHUB_REF/)

  const idxRollup = automergeRaw.indexOf('tools/eng/github/cli.mjs inbox-rollup')
  const idxHandoff = automergeRaw.indexOf('tools/eng/github/cli.mjs deploy-handoff')
  assert.ok(idxRollup >= 0, '缺少 inbox-rollup 步骤')
  assert.ok(idxHandoff > idxRollup, 'deploy-handoff 必须在 inbox-rollup 之后执行')

  // deploy.yml：保留环境保护、最小权限、main 约束与 workflow_dispatch 入口
  assert.match(deployRaw, /^\s*workflow_dispatch:\s*$/m)
  assert.match(deployRaw, /^\s*environment:\s*test-server\s*$/m)
  assert.match(deployRaw, /^\s*contents:\s*read\s*$/m)
  assert.match(deployRaw, /github\.ref\s*==\s*'refs\/heads\/main'/)
})
