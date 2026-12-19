// FIX-UI-PR-POLICY-GATE（J2-03 测试先行）：验证纯 UI / UI 文档 PR 在满足写权限、同仓、非受保护路径、
// 不触碰锁定测试与无他支活跃租约冲突时，豁免缺失 Git-v2 租约与 [P0 硬门禁] P2/P3 阻断；
// 同时保持非 UI、混合后端/API、XR-*、他支活跃占锁与锁定测试改动 100% 失败关闭。
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { readGitClaimPolicyWithXr } from '../github/claims-git-v2-policy.mjs'
import { evaluatePolicyPriorityGate, isUiOnlyPrChange, isUiScopePath, loadLaunchDirective } from '../lib/directive.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const ENG_CLI = path.join(ROOT, 'tools', 'eng', 'cli.mjs')
const GH_CLI = path.join(ROOT, 'tools', 'eng', 'github', 'cli.mjs')
const DIRECTIVE_SRC = path.join(ROOT, 'docs', 'engineering', 'agents', 'launch-directive.json')
const TEST_TOKEN_PLACEHOLDER = 'test-token-placeholder-ui-policy-gate-0001'

const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex')

test('unit: isUiScopePath 与 isUiOnlyPrChange 精准识别纯 UI/UI文档 PR，拒绝后端/API/受保护/混合/XR PR', () => {
  // 正向 UI 路径
  assert.equal(isUiScopePath('apps/admin/src/components/ui/dialog.tsx'), true)
  assert.equal(isUiScopePath('apps/admin/src/app/settings/page.tsx'), true)
  assert.equal(isUiScopePath('apps/admin/tests/adm-ui-primitives.test.ts'), true)
  assert.equal(isUiScopePath('apps/ops/src/app/tenants/page.tsx'), true)
  assert.equal(isUiScopePath('apps/ops/src/components/review-gate/review-gate.tsx'), true)
  assert.equal(isUiScopePath('apps/www/src/app/templates/[slug]/page.tsx'), true)
  assert.equal(isUiScopePath('apps/renderer/src/buyer-site-themes.ts'), true)
  assert.equal(isUiScopePath('packages/design-tokens/src/tokens.css'), true)
  assert.equal(isUiScopePath('packages/launch-readiness/visual-baselines.json'), true)
  assert.equal(isUiScopePath('docs/engineering/frontend-ui-launch-2026-12-14/DISPATCH-2026-12-15.md'), true)
  assert.equal(isUiScopePath('docs/engineering/handover-ui-2026-12-14.md'), true)
  assert.equal(isUiScopePath('docs/engineering/evidence/ui-audit/desktop.png'), true)

  // 负向：服务端/API/数据库/受保护/文档非 UI
  assert.equal(isUiScopePath('apps/admin/src/app/api/merchant/quotes/route.ts'), false)
  assert.equal(isUiScopePath('apps/admin/src/server/editor-publish.ts'), false)
  assert.equal(isUiScopePath('apps/ops/src/app/api/ops/tenants/route.ts'), false)
  assert.equal(isUiScopePath('apps/ops/src/server/ops-workbench-loader.ts'), false)
  assert.equal(isUiScopePath('apps/www/src/app/api/quick-actions/consume/route.ts'), false)
  assert.equal(isUiScopePath('packages/db-repositories/src/site-and-inquiry-repo.ts'), false)
  assert.equal(isUiScopePath('apps/storefront-worker/src/api.ts'), false)
  assert.equal(isUiScopePath('tools/eng/github/cli.mjs'), false)
  assert.equal(isUiScopePath('.github/workflows/agents-policy.yml'), false)
  assert.equal(isUiScopePath('README.md'), false)
  assert.equal(isUiScopePath('docs/engineering/reviews/ADM-UI-cross-review.md'), false)
  assert.equal(isUiScopePath('apps/admin/src/components/../server/secret.ts'), false)

  // 纯 UI + inbox + 新锁清单 -> true
  assert.equal(
    isUiOnlyPrChange({
      taskIds: ['ADM-UI-PRIMITIVES'],
      files: [
        { path: 'apps/admin/src/components/ui/input.tsx', status: 'added' },
        { path: 'apps/admin/tests/adm-ui-input.test.ts', status: 'added' },
        { path: '.eng/inbox/ADM-UI-PRIMITIVES.json', status: 'added' },
        { path: '.eng/test-locks/adm-ui-primitives-tests.json', status: 'added' },
      ],
    }),
    true,
  )

  // 纯 UI 派工/需求文档 + inbox -> true
  assert.equal(
    isUiOnlyPrChange({
      taskIds: ['DOCS-UI-LAUNCH-DISPATCH'],
      files: [
        { path: '.eng/inbox/DOCS-UI-LAUNCH-DISPATCH.json', status: 'added' },
        { path: 'docs/engineering/frontend-ui-launch-2026-12-14/DISPATCH-2026-12-15.md', status: 'added' },
        { path: 'docs/engineering/frontend-ui-launch-2026-12-14/README.md', status: 'modified' },
      ],
    }),
    true,
  )

  // 仅 inbox 无 UI 文件 -> false
  assert.equal(
    isUiOnlyPrChange({
      taskIds: ['ONLY-INBOX'],
      files: [{ path: '.eng/inbox/ONLY-INBOX.json', status: 'added' }],
    }),
    false,
  )

  // 混合 UI + 后台 API -> false
  assert.equal(
    isUiOnlyPrChange({
      taskIds: ['ADM-MIXED'],
      files: [
        { path: 'apps/admin/src/components/ui/input.tsx', status: 'modified' },
        { path: 'apps/admin/src/app/api/merchant/products/route.ts', status: 'modified' },
      ],
    }),
    false,
  )

  // XR 交叉评审任务永不豁免 -> false
  assert.equal(
    isUiOnlyPrChange({
      taskIds: ['XR-ADM-UI'],
      files: [{ path: 'apps/admin/src/components/ui/input.tsx', status: 'modified' }],
    }),
    false,
  )

  // 改名离开受保护/服务端路径 -> false
  assert.equal(
    isUiOnlyPrChange({
      taskIds: ['ADM-RENAME'],
      files: [{ path: 'apps/admin/src/components/a.ts', previous: 'apps/admin/src/server/a.ts', status: 'renamed' }],
    }),
    false,
  )
})

test('unit: evaluatePolicyPriorityGate 放行纯 UI P2/P3 PR，但继续拦截非 UI、混合及未传 files 的 P2/P3', () => {
  const directive = loadLaunchDirective(ROOT)
  assert.ok(directive)
  const stateTasks = {
    'LAUNCH-P0-ADMIN-CORE-WIRING': { id: 'LAUNCH-P0-ADMIN-CORE-WIRING', priority: 'P0', status: 'ready' },
    'ADM-UI-PRIMITIVES': { id: 'ADM-UI-PRIMITIVES', priority: 'P2', status: 'ready' },
    'BACKEND-MINOR-P2': { id: 'BACKEND-MINOR-P2', priority: 'P2', status: 'ready' },
  }

  // 纯 UI PR 豁免 P0 硬门禁
  assert.deepEqual(
    evaluatePolicyPriorityGate({
      directive,
      headRef: 'agent/agy2-adm-ui-primitives',
      taskIds: ['ADM-UI-PRIMITIVES'],
      stateTasks,
      files: [
        { path: 'apps/admin/src/components/ui/input.tsx', status: 'added' },
        { path: '.eng/inbox/ADM-UI-PRIMITIVES.json', status: 'added' },
      ],
    }),
    [],
  )

  // 未传 files 保持原有拦截契约（保护所有既有锁定测试）
  const legacyBlocked = evaluatePolicyPriorityGate({
    directive,
    headRef: 'agent/agy2-adm-ui-primitives',
    taskIds: ['ADM-UI-PRIMITIVES'],
    stateTasks,
  })
  assert.equal(legacyBlocked.length, 1)
  assert.match(legacyBlocked[0], /P0 硬门禁/)

  // 混合后端 API 文件仍被拦截
  const mixedBlocked = evaluatePolicyPriorityGate({
    directive,
    headRef: 'agent/agy2-adm-ui-primitives',
    taskIds: ['ADM-UI-PRIMITIVES'],
    stateTasks,
    files: [
      { path: 'apps/admin/src/components/ui/input.tsx', status: 'added' },
      { path: 'apps/admin/src/app/api/merchant/quotes/route.ts', status: 'modified' },
    ],
  })
  assert.equal(mixedBlocked.length, 1)
  assert.match(mixedBlocked[0], /P0 硬门禁/)
})

test('unit: readGitClaimPolicyWithXr 在 allowUnclaimedNonXr=true 时仅放行无主/过期非 XR 任务，仍拦截他支活跃租约与损坏租约', async () => {
  const activeCommit = 'a'.repeat(40)
  const leaseCommit = 'b'.repeat(40)
  const myBranch = 'agent/gemini-docs-ui-launch-dispatch'
  const otherBranch = 'agent/agy2-other-branch'
  const taskId = 'DOCS-UI-LAUNCH-DISPATCH'

  const makeGetter = (leaseObj) => async (endpoint) => {
    if (endpoint === '/git/ref/heads/eng-claim-v2-active') return { object: { type: 'commit', sha: activeCommit } }
    if (endpoint === '/git/ref/heads/eng-claims') return null
    if (endpoint === `/git/ref/heads/eng-claim-v2/${sha256(taskId)}`) {
      return leaseObj ? { object: { type: 'commit', sha: leaseCommit } } : null
    }
    if (endpoint === `/contents/lease.json?ref=${leaseCommit}`) {
      if (leaseObj === 'corrupt') return { encoding: 'base64', content: Buffer.from('{bad', 'utf8').toString('base64') }
      return { encoding: 'base64', content: Buffer.from(JSON.stringify(leaseObj), 'utf8').toString('base64') }
    }
    return null
  }

  // 1) 无租约且 allowUnclaimedNonXr=true -> 放行
  const missingOk = await readGitClaimPolicyWithXr([taskId], myBranch, makeGetter(null), 1000, {
    allowExpiredSameBranch: true,
    allowUnclaimedNonXr: true,
  })
  assert.equal(missingOk.mode, 'git-v2')
  assert.deepEqual(missingOk.problems, [])
  assert.equal(missingOk.claims[taskId]?.branch, myBranch)

  // 2) 他支租约已过期 -> 放行
  const expiredOtherOk = await readGitClaimPolicyWithXr(
    [taskId],
    myBranch,
    makeGetter({ schema: 1, owner: sha256('o1'), branch: sha256(`eng-claim-branch-v2:${otherBranch}`), expiry: 500 }),
    1000,
    { allowExpiredSameBranch: true, allowUnclaimedNonXr: true },
  )
  assert.deepEqual(expiredOtherOk.problems, [])
  assert.equal(expiredOtherOk.claims[taskId]?.branch, myBranch)

  // 3) 他支持有活跃租约 -> 必须拦截（不可抢单）
  const activeOtherBlocked = await readGitClaimPolicyWithXr(
    [taskId],
    myBranch,
    makeGetter({ schema: 1, owner: sha256('o1'), branch: sha256(`eng-claim-branch-v2:${otherBranch}`), expiry: 2000 }),
    1000,
    { allowExpiredSameBranch: true, allowUnclaimedNonXr: true },
  )
  assert.notEqual(activeOtherBlocked.claims[taskId]?.branch, myBranch)

  // 4) 租约记录损坏 -> 严格失败关闭
  const corruptBlocked = await readGitClaimPolicyWithXr([taskId], myBranch, makeGetter('corrupt'), 1000, {
    allowExpiredSameBranch: true,
    allowUnclaimedNonXr: true,
  })
  assert.equal(corruptBlocked.claims, null)
  assert.ok(corruptBlocked.problems.length > 0)
})

function makeEngRunner(dir) {
  return (actor, args) => {
    const r = spawnSync(process.execPath, [ENG_CLI, '--root', dir, '--actor', actor, ...args, '--json'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, ENG_CLAIMS: 'off' },
    })
    let parsed = null
    try {
      parsed = JSON.parse((r.stdout ?? '').trim().split('\n').filter(Boolean).pop() || 'null')
    } catch {}
    return {
      ok: r.status === 0 && parsed?.ok !== false,
      data: parsed?.data,
      error: parsed?.error?.message ?? (r.stderr ?? '').slice(-500),
    }
  }
}

function git(cwd, args) {
  return execFileSync('git', ['-c', 'user.name=Test Bot', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function makeSyntheticRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-policy-gate-e2e-'))
  const runEng = makeEngRunner(dir)
  assert.equal(
    runEng('test', [
      'init',
      '--project-id',
      'ui-policy-gate-test',
      '--name',
      'UI Policy Gate E2E Test',
      '--baseline-version',
      'V4.4',
      '--baseline-file',
      'README.md',
      '--arch-version',
      'A1',
      '--arch-doc',
      'ARCHITECTURE.md',
    ]).ok,
    true,
  )
  for (const [id, title, priority] of [
    ['LAUNCH-P0-ADMIN-CORE-WIRING', '商户后台核心操作页接真库 API', 'P0'],
    ['ADM-UI-PRIMITIVES', '后台通用表单原语', 'P2'],
    ['NON-UI-TASK', '非 UI 变更任务', 'P1'],
  ]) {
    assert.equal(runEng('test', ['task', 'add', '--id', id, '--title', title, '--priority', priority]).ok, true)
  }

  fs.mkdirSync(path.join(dir, '.eng', 'test-locks'), { recursive: true })
  fs.mkdirSync(path.join(dir, '.github', 'agents'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'docs', 'engineering', 'agents'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'apps', 'admin', 'tests'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, '.github', 'agents', 'workers.json'),
    JSON.stringify({ version: 1, maxPerWorker: 1, owners: ['owner-login'], labelers: [], workers: [] }, null, 2),
  )
  fs.writeFileSync(path.join(dir, '.gitignore'), '.eng/runtime/\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'README.md'), '# repo\n', 'utf8')
  fs.copyFileSync(DIRECTIVE_SRC, path.join(dir, 'docs', 'engineering', 'agents', 'launch-directive.json'))
  const lockedTestContent = '// locked test\n'
  fs.writeFileSync(path.join(dir, 'apps', 'admin', 'tests', 'locked-ui.test.ts'), lockedTestContent, 'utf8')
  fs.writeFileSync(
    path.join(dir, '.eng', 'test-locks', 'locks-locked-ui-tests.json'),
    JSON.stringify({ schema: 1, files: [{ path: 'apps/admin/tests/locked-ui.test.ts', sha256: sha256(lockedTestContent) }] }, null, 2),
    'utf8',
  )

  git(dir, ['init', '-b', 'main'])
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-m', 'chore: init synthetic main'])
  return dir
}

function commitBranch(dir, branch, writeFilesFn) {
  git(dir, ['checkout', '-b', branch, 'main'])
  writeFilesFn(dir)
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-m', `feat: ${branch}`])
  const sha = git(dir, ['rev-parse', 'HEAD'])
  git(dir, ['checkout', 'main'])
  return sha
}

async function startMockServer({ prNumber, title, headRef, headSha, activeLeases = {} }) {
  const leaseCommitByTask = new Map()
  const leasePayloadByCommit = new Map()
  let idx = 1
  for (const [taskId, lease] of Object.entries(activeLeases)) {
    const c = String(idx++).padStart(40, 'e')
    leaseCommitByTask.set(`/repos/owner/repo/git/ref/heads/eng-claim-v2/${sha256(taskId)}`, c)
    leasePayloadByCommit.set(c, lease)
  }

  const server = http.createServer((req, res) => {
    req.resume()
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const p = parsedUrl.pathname
    if (p === `/repos/owner/repo/pulls/${prNumber}`) {
      return send(200, {
        number: prNumber,
        state: 'open',
        title,
        body: 'synthetic ui policy test',
        base: { ref: 'main', repo: { full_name: 'owner/repo' } },
        head: { ref: headRef, sha: headSha, repo: { full_name: 'owner/repo' } },
        labels: [],
        user: { login: 'dev-login' },
      })
    }
    if (p.startsWith('/repos/owner/repo/collaborators/')) return send(200, { permission: 'write' })
    if (p === `/repos/owner/repo/issues/${prNumber}/events`) return send(200, [])
    if (p === '/repos/owner/repo/activity') return send(200, [{ ref: `refs/heads/${headRef}`, after: headSha, timestamp: '2026-12-15T00:00:00Z' }])
    if (p === '/repos/owner/repo/git/ref/heads/eng-claim-v2-active') return send(200, { object: { type: 'commit', sha: 'c'.repeat(40) } })
    if (p === '/repos/owner/repo/git/ref/heads/eng-claims') return send(404, { message: 'Not Found' })
    if (leaseCommitByTask.has(p)) return send(200, { object: { type: 'commit', sha: leaseCommitByTask.get(p) } })
    if (p === '/repos/owner/repo/contents/lease.json') {
      const ref = parsedUrl.searchParams.get('ref')
      if (leasePayloadByCommit.has(ref)) {
        return send(200, {
          encoding: 'base64',
          content: Buffer.from(JSON.stringify(leasePayloadByCommit.get(ref)), 'utf8').toString('base64'),
        })
      }
      return send(404, { message: 'Not Found' })
    }
    if (p.startsWith('/repos/owner/repo/git/ref/heads/eng-claim-v2/')) return send(404, { message: 'Not Found' })
    return send(404, { message: `unexpected ${p}` })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  return { apiUrl: `http://127.0.0.1:${addr.port}`, close: () => new Promise((resolve) => server.close(resolve)) }
}

function runPolicyCli({ dir, apiUrl, prNumber, headSha }) {
  const eventPath = path.join(dir, '.eng', 'runtime', `event-${prNumber}.json`)
  fs.mkdirSync(path.dirname(eventPath), { recursive: true })
  fs.writeFileSync(eventPath, JSON.stringify({ pull_request: { number: prNumber, head: { sha: headSha } } }))
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [GH_CLI, 'policy', '--event', eventPath], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GITHUB_TOKEN: TEST_TOKEN_PLACEHOLDER,
        GITHUB_REPOSITORY: 'owner/repo',
        GITHUB_API_URL: apiUrl,
        AGENTS_ROOT: dir,
        AGENTS_STOP: '',
        GITHUB_EVENT_NAME: 'pull_request_target',
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_STEP_SUMMARY: '',
      },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('error', reject)
    child.on('close', (status) => {
      let json = null
      try {
        json = JSON.parse(stdout.trim().split('\n').filter(Boolean).pop() || 'null')
      } catch {}
      resolve({ status, stdout, stderr, json })
    })
  })
}

test('e2e: cli.mjs policy 放行纯 UI 文档与纯 UI P2 PR（无租约），继续拦截他支占锁、改锁测、混合 API 与非 UI 无租约 PR', async () => {
  const dir = makeSyntheticRepo()
  try {
    // 1) 纯 UI 派工文档 PR（经 inbox 新增任务且无 Git-v2 租约）-> 通过
    const shaDocs = commitBranch(dir, 'agent/gemini-docs-ui-launch-dispatch', (d) => {
      fs.mkdirSync(path.join(d, '.eng', 'inbox'), { recursive: true })
      fs.mkdirSync(path.join(d, 'docs', 'engineering', 'frontend-ui-launch-2026-12-14'), { recursive: true })
      fs.writeFileSync(
        path.join(d, '.eng', 'inbox', 'DOCS-UI-LAUNCH-DISPATCH.json'),
        JSON.stringify({
          schema: 1,
          actor: 'gemini',
          operations: [{ op: 'task_add', id: 'DOCS-UI-LAUNCH-DISPATCH', title: 'UI 派工清单', priority: 'P1', kind: 'ops' }],
        }),
        'utf8',
      )
      fs.writeFileSync(path.join(d, 'docs', 'engineering', 'frontend-ui-launch-2026-12-14', 'DISPATCH.md'), '# dispatch\n', 'utf8')
    })
    const srv1 = await startMockServer({
      prNumber: 1319,
      title: '[DOCS-UI-LAUNCH-DISPATCH] 前端 UI 上线派工清单',
      headRef: 'agent/gemini-docs-ui-launch-dispatch',
      headSha: shaDocs,
    })
    try {
      const r1 = await runPolicyCli({ dir, apiUrl: srv1.apiUrl, prNumber: 1319, headSha: shaDocs })
      assert.equal(r1.status, 0, r1.stderr)
      assert.deepEqual(r1.json?.data?.problems, [])
    } finally {
      await srv1.close()
    }

    // 2) agy2 纯 UI P2 PR（无租约，且 LAUNCH-P0-ADMIN-CORE-WIRING 仍为 ready）-> 通过
    const shaUiP2 = commitBranch(dir, 'agent/agy2-adm-ui-primitives', (d) => {
      fs.mkdirSync(path.join(d, 'apps', 'admin', 'src', 'components', 'ui'), { recursive: true })
      fs.writeFileSync(path.join(d, 'apps', 'admin', 'src', 'components', 'ui', 'input.tsx'), 'export const Input = () => null\n', 'utf8')
    })
    const srv2 = await startMockServer({
      prNumber: 1254,
      title: '[ADM-UI-PRIMITIVES] 后台通用表单原语',
      headRef: 'agent/agy2-adm-ui-primitives',
      headSha: shaUiP2,
    })
    try {
      const r2 = await runPolicyCli({ dir, apiUrl: srv2.apiUrl, prNumber: 1254, headSha: shaUiP2 })
      assert.equal(r2.status, 0, r2.stderr)
      assert.deepEqual(r2.json?.data?.problems, [])
    } finally {
      await srv2.close()
    }

    // 3) 纯 UI PR 但他支持有活跃租约 -> 必须拦截
    const srv3 = await startMockServer({
      prNumber: 1255,
      title: '[ADM-UI-PRIMITIVES] 后台通用表单原语',
      headRef: 'agent/agy2-adm-ui-primitives',
      headSha: shaUiP2,
      activeLeases: {
        'ADM-UI-PRIMITIVES': {
          schema: 1,
          owner: sha256('other-worker'),
          branch: sha256('eng-claim-branch-v2:agent/dot4-adm-ui-primitives'),
          expiry: Date.now() + 3600_000,
        },
      },
    })
    try {
      const r3 = await runPolicyCli({ dir, apiUrl: srv3.apiUrl, prNumber: 1255, headSha: shaUiP2 })
      assert.notEqual(r3.status, 0)
      assert.ok((r3.json?.data?.problems ?? []).some((m) => m.includes('ADM-UI-PRIMITIVES')))
    } finally {
      await srv3.close()
    }

    // 4) 纯 UI PR 篡改锁定测试 -> 必须拦截
    const shaLocked = commitBranch(dir, 'agent/agy2-adm-ui-locked-tamper', (d) => {
      fs.writeFileSync(path.join(d, 'apps', 'admin', 'tests', 'locked-ui.test.ts'), '// tampered\n', 'utf8')
    })
    const srv4 = await startMockServer({
      prNumber: 1256,
      title: '[ADM-UI-PRIMITIVES] 篡改锁测',
      headRef: 'agent/agy2-adm-ui-locked-tamper',
      headSha: shaLocked,
    })
    try {
      const r4 = await runPolicyCli({ dir, apiUrl: srv4.apiUrl, prNumber: 1256, headSha: shaLocked })
      assert.notEqual(r4.status, 0)
      assert.ok((r4.json?.data?.problems ?? []).some((m) => m.includes('锁定的测试')))
    } finally {
      await srv4.close()
    }

    // 5) 混合 UI + 后台 API 路由无租约 -> 必须拦截
    const shaMixed = commitBranch(dir, 'agent/agy2-adm-mixed-api', (d) => {
      fs.mkdirSync(path.join(d, 'apps', 'admin', 'src', 'components', 'ui'), { recursive: true })
      fs.mkdirSync(path.join(d, 'apps', 'admin', 'src', 'app', 'api', 'merchant'), { recursive: true })
      fs.writeFileSync(path.join(d, 'apps', 'admin', 'src', 'components', 'ui', 'btn.tsx'), 'export const Btn = () => null\n', 'utf8')
      fs.writeFileSync(path.join(d, 'apps', 'admin', 'src', 'app', 'api', 'merchant', 'route.ts'), 'export async function GET() {}\n', 'utf8')
    })
    const srv5 = await startMockServer({
      prNumber: 1257,
      title: '[ADM-UI-PRIMITIVES] 混合 API',
      headRef: 'agent/agy2-adm-mixed-api',
      headSha: shaMixed,
    })
    try {
      const r5 = await runPolicyCli({ dir, apiUrl: srv5.apiUrl, prNumber: 1257, headSha: shaMixed })
      assert.notEqual(r5.status, 0)
      assert.ok((r5.json?.data?.problems ?? []).some((m) => m.includes('没有领取记录')))
    } finally {
      await srv5.close()
    }

    // 6) 非 UI PR（README.md）无租约 -> 必须拦截
    const shaNonUi = commitBranch(dir, 'agent/agy1-non-ui-task', (d) => {
      fs.writeFileSync(path.join(d, 'README.md'), '# updated\n', 'utf8')
    })
    const srv6 = await startMockServer({
      prNumber: 1258,
      title: '[NON-UI-TASK] 非 UI 改动',
      headRef: 'agent/agy1-non-ui-task',
      headSha: shaNonUi,
    })
    try {
      const r6 = await runPolicyCli({ dir, apiUrl: srv6.apiUrl, prNumber: 1258, headSha: shaNonUi })
      assert.notEqual(r6.status, 0)
      assert.ok((r6.json?.data?.problems ?? []).some((m) => m.includes('没有领取记录')))
    } finally {
      await srv6.close()
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
