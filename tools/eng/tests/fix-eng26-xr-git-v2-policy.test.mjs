import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { readGitClaimPolicy, readGitClaimPolicyWithXr } from '../github/claims-git-v2-policy.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const ENG_CLI = path.join(ROOT, 'tools', 'eng', 'cli.mjs')
const GH_CLI = path.join(ROOT, 'tools', 'eng', 'github', 'cli.mjs')
const TEST_TOKEN_PLACEHOLDER = 'test-token-placeholder-eng26-xr-0001'

const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex')
const ACTIVE_PATH = '/git/ref/heads/eng-claim-v2-active'
const LEGACY_PATH = '/git/ref/heads/eng-claims'
const leasePath = (id) => `/git/ref/heads/eng-claim-v2/${sha256(id)}`
const encoded = (data) => ({ encoding: 'base64', content: Buffer.from(JSON.stringify(data), 'utf8').toString('base64') })

test('unit: readGitClaimPolicy 保持原阻断契约；readGitClaimPolicyWithXr 按独立性放行或拒绝 XR-*', async () => {
  const reviewBranch = 'agent/swarm-b-xr-fix-a'
  const implBranch = 'agent/dot1-fix-a'
  const commitXr = 'a'.repeat(40)
  const commitOrig = 'b'.repeat(40)
  const commitR2 = 'c'.repeat(40)

  const makeGetter = ({ xrLease, origLease, r2Lease } = {}) => {
    return async (p) => {
      if (p === LEGACY_PATH) return null
      if (p === ACTIVE_PATH) return { object: { type: 'commit', sha: '1'.repeat(40) } }
      if (p === leasePath('XR-FIX-A')) return xrLease ? { object: { type: 'commit', sha: commitXr } } : null
      if (p === leasePath('XR-FIX-A-r2')) return r2Lease ? { object: { type: 'commit', sha: commitR2 } } : null
      if (p === leasePath('FIX-A')) return origLease ? { object: { type: 'commit', sha: commitOrig } } : null
      if (p === `/contents/lease.json?ref=${commitXr}`) return xrLease === 'corrupt' ? { encoding: 'base64', content: 'bm90LWpzb24=' } : encoded(xrLease)
      if (p === `/contents/lease.json?ref=${commitR2}`) return encoded(r2Lease)
      if (p === `/contents/lease.json?ref=${commitOrig}`) return origLease === 'corrupt' ? { encoding: 'base64', content: 'e30=' } : encoded(origLease)
      return null
    }
  }

  // 1) 原函数 readGitClaimPolicy 仍对 XR-* 返回 1 条错误（保护已有锁定测试）
  const legacyRes = await readGitClaimPolicy(
    ['XR-FIX-A'],
    reviewBranch,
    makeGetter({
      xrLease: { schema: 1, owner: sha256('rev'), branch: sha256(`eng-claim-branch-v2:${reviewBranch}`), expiry: 200 },
    }),
    100,
  )
  assert.equal(legacyRes.problems.length, 1)

  // 2) 无 active 标记回退 legacy
  assert.deepEqual(await readGitClaimPolicyWithXr(['XR-FIX-A'], reviewBranch, async () => null, 100), {
    mode: 'legacy',
    claims: null,
    problems: [],
  })

  // 3) 独立分支 + 不同 owner（即使 orig 租约已过期或不存在）均放行
  const okWithOrig = await readGitClaimPolicyWithXr(
    ['XR-FIX-A'],
    reviewBranch,
    makeGetter({
      xrLease: { schema: 1, owner: sha256('rev-owner'), branch: sha256(`eng-claim-branch-v2:${reviewBranch}`), expiry: 200 },
      origLease: { schema: 1, owner: sha256('impl-owner'), branch: sha256(`eng-claim-branch-v2:${implBranch}`), expiry: 50 },
    }),
    100,
  )
  assert.equal(okWithOrig.mode, 'git-v2')
  assert.deepEqual(okWithOrig.problems, [])
  assert.equal(okWithOrig.claims['XR-FIX-A']?.branch, reviewBranch)
  assert.notEqual(okWithOrig.claims['FIX-A']?.branch, reviewBranch)

  const okPreCutover = await readGitClaimPolicyWithXr(
    ['XR-FIX-A-r2'],
    reviewBranch,
    makeGetter({
      r2Lease: { schema: 1, owner: sha256('rev-owner'), branch: sha256(`eng-claim-branch-v2:${reviewBranch}`), expiry: 200 },
      origLease: null,
    }),
    100,
  )
  assert.equal(okPreCutover.mode, 'git-v2')
  assert.deepEqual(okPreCutover.problems, [])
  assert.equal(okPreCutover.claims['XR-FIX-A-r2']?.branch, reviewBranch)

  // 4) 同实现分支（即使原租约已过期）必须拒绝
  const sameBranch = await readGitClaimPolicyWithXr(
    ['XR-FIX-A'],
    reviewBranch,
    makeGetter({
      xrLease: { schema: 1, owner: sha256('rev-owner'), branch: sha256(`eng-claim-branch-v2:${reviewBranch}`), expiry: 200 },
      origLease: { schema: 1, owner: sha256('impl-owner'), branch: sha256(`eng-claim-branch-v2:${reviewBranch}`), expiry: 10 },
    }),
    100,
  )
  assert.ok(sameBranch.problems.some((m) => m.includes('XR-FIX-A') && m.includes('FIX-A')))
  assert.equal(sameBranch.claims['FIX-A']?.branch, reviewBranch)

  // 5) 同 owner 身份必须拒绝
  const sharedOwner = sha256('same-owner')
  const sameOwner = await readGitClaimPolicyWithXr(
    ['XR-FIX-A'],
    reviewBranch,
    makeGetter({
      xrLease: { schema: 1, owner: sharedOwner, branch: sha256(`eng-claim-branch-v2:${reviewBranch}`), expiry: 200 },
      origLease: { schema: 1, owner: sharedOwner, branch: sha256(`eng-claim-branch-v2:${implBranch}`), expiry: 200 },
    }),
    100,
  )
  assert.ok(sameOwner.problems.some((m) => m.includes('XR-FIX-A') && m.includes('FIX-A')))

  // 6) XR 租约过期或属他支均不得作为有效领取放行
  const expiredXr = await readGitClaimPolicyWithXr(
    ['XR-FIX-A'],
    reviewBranch,
    makeGetter({
      xrLease: { schema: 1, owner: sha256('rev-owner'), branch: sha256(`eng-claim-branch-v2:${reviewBranch}`), expiry: 100 },
    }),
    100,
  )
  assert.equal(expiredXr.claims['XR-FIX-A'], undefined)

  const otherBranchXr = await readGitClaimPolicyWithXr(
    ['XR-FIX-A'],
    reviewBranch,
    makeGetter({
      xrLease: { schema: 1, owner: sha256('rev-owner'), branch: sha256(`eng-claim-branch-v2:${implBranch}`), expiry: 200 },
    }),
    100,
  )
  assert.notEqual(otherBranchXr.claims['XR-FIX-A']?.branch, reviewBranch)

  // 7) 损坏的原任务 lease 严格失败关闭
  const corruptOrig = await readGitClaimPolicyWithXr(
    ['XR-FIX-A'],
    reviewBranch,
    makeGetter({
      xrLease: { schema: 1, owner: sha256('rev-owner'), branch: sha256(`eng-claim-branch-v2:${reviewBranch}`), expiry: 200 },
      origLease: 'corrupt',
    }),
    100,
  )
  assert.equal(corruptOrig.claims, null)
  assert.ok(corruptOrig.problems.length > 0)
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
      error: parsed?.error?.message ?? (r.stderr ?? '').slice(-400),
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
    child.stdout.on('data', (d) => {
      stdout += d
    })
    child.stderr.on('data', (d) => {
      stderr += d
    })
    child.on('error', reject)
    child.on('close', (status) => {
      let json = null
      try {
        const last = stdout.trim().split('\n').filter(Boolean).pop()
        if (last) json = JSON.parse(last)
      } catch {}
      resolve({ status, stdout, stderr, json })
    })
  })
}

test('e2e cli.mjs policy: Git-v2 下合规 XR PR 放行，同分支自审/历史 PR 同分支/夹带业务源码严格拦截', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eng26-xr-policy-e2e-'))
  try {
    const runEng = makeEngRunner(dir)
    assert.equal(
      runEng('test', [
        'init',
        '--project-id',
        'eng26-xr-test',
        '--name',
        'ENG-26 XR Policy Test',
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
    assert.equal(runEng('test', ['task', 'add', '--id', 'FIX-A', '--title', '原实现任务', '--priority', 'P0']).ok, true)
    assert.equal(runEng('test', ['task', 'add', '--id', 'XR-FIX-A', '--title', '独立交叉评审 FIX-A', '--kind', 'review', '--priority', 'P0']).ok, true)

    fs.mkdirSync(path.join(dir, '.eng', 'test-locks'), { recursive: true })
    fs.mkdirSync(path.join(dir, '.github', 'agents'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, '.github', 'agents', 'workers.json'),
      JSON.stringify({ version: 1, maxPerWorker: 1, owners: ['owner-login'], labelers: [], workers: [] }, null, 2),
    )
    fs.writeFileSync(path.join(dir, 'README.md'), '# test\n', 'utf8')
    git(dir, ['init', '-b', 'main'])
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-m', 'init main'])

    const commitOnBranch = (branch, fn) => {
      git(dir, ['checkout', '-b', branch, 'main'])
      fn(dir)
      git(dir, ['add', '-A'])
      git(dir, ['commit', '-m', 'xr commit'])
      const sha = git(dir, ['rev-parse', 'HEAD'])
      git(dir, ['checkout', 'main'])
      return sha
    }

    const reviewBranch = 'agent/swarm-b-xr-fix-a'
    const implBranch = 'agent/dot1-fix-a'

    const shaClean = commitOnBranch(reviewBranch, (d) => {
      fs.mkdirSync(path.join(d, 'docs', 'engineering', 'reviews'), { recursive: true })
      fs.writeFileSync(path.join(d, 'docs', 'engineering', 'reviews', 'FIX-A-cross-review.md'), '# FIX-A review\n', 'utf8')
      fs.mkdirSync(path.join(d, '.eng', 'inbox'), { recursive: true })
      fs.writeFileSync(
        path.join(d, '.eng', 'inbox', 'XR-FIX-A.json'),
        JSON.stringify({ schema: 1, actor: 'gemini:swarm', operations: [{ op: 'task_note', id: 'XR-FIX-A', text: 'APPROVED' }] }),
      )
    })

    const shaDirtyCode = commitOnBranch('agent/swarm-b-xr-fix-a-dirty', (d) => {
      fs.mkdirSync(path.join(d, 'docs', 'engineering', 'reviews'), { recursive: true })
      fs.writeFileSync(path.join(d, 'docs', 'engineering', 'reviews', 'FIX-A-cross-review.md'), '# FIX-A review\n', 'utf8')
      fs.mkdirSync(path.join(d, 'packages', 'core', 'src'), { recursive: true })
      fs.writeFileSync(path.join(d, 'packages', 'core', 'src', 'sneaky.ts'), 'export const bad = 1\n', 'utf8')
    })

    let scenario = 'clean'
    const xrCommit = 'e'.repeat(40)
    const origCommit = 'f'.repeat(40)
    const server = http.createServer((req, res) => {
      req.resume()
      const u = new URL(req.url ?? '/', 'http://127.0.0.1')
      const p = u.pathname
      const send = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      if (p === '/repos/owner/repo/pulls/801') {
        const isDirty = scenario === 'dirty-code'
        const isSameBranch = scenario === 'same-branch'
        return send(200, {
          number: 801,
          state: 'open',
          title: '[XR-FIX-A] 独立交叉评审 FIX-A',
          body: 'review',
          base: { ref: 'main', repo: { full_name: 'owner/repo' } },
          head: {
            ref: isSameBranch ? implBranch : isDirty ? 'agent/swarm-b-xr-fix-a-dirty' : reviewBranch,
            sha: isDirty ? shaDirtyCode : shaClean,
            repo: { full_name: 'owner/repo' },
          },
          labels: [],
          user: { login: 'dev-login' },
        })
      }
      if (p === '/repos/owner/repo/pulls') {
        if (scenario === 'history-pr-same-branch') {
          return send(200, [{ number: 700, title: '[FIX-A] 原实现', head: { ref: reviewBranch } }])
        }
        return send(200, [{ number: 700, title: '[FIX-A] 原实现', head: { ref: implBranch } }])
      }
      if (p.startsWith('/repos/owner/repo/collaborators/')) return send(200, { permission: 'write' })
      if (p === ACTIVE_PATH.replace(/^/, '/repos/owner/repo')) return send(200, { object: { type: 'commit', sha: '1'.repeat(40) } })
      if (p === LEGACY_PATH.replace(/^/, '/repos/owner/repo')) return send(404, { message: 'Not Found' })
      if (p === `/repos/owner/repo${leasePath('XR-FIX-A')}`) return send(200, { object: { type: 'commit', sha: xrCommit } })
      if (p === `/repos/owner/repo${leasePath('FIX-A')}`) return send(200, { object: { type: 'commit', sha: origCommit } })
      if (p === '/repos/owner/repo/contents/lease.json') {
        const ref = u.searchParams.get('ref')
        if (ref === xrCommit) {
          const activeBranch = scenario === 'same-branch' ? implBranch : scenario === 'dirty-code' ? 'agent/swarm-b-xr-fix-a-dirty' : reviewBranch
          const branchHash = sha256(`eng-claim-branch-v2:${activeBranch}`)
          return send(200, encoded({ schema: 1, owner: sha256('reviewer'), branch: branchHash, expiry: Date.now() + 3600_000 }))
        }
        if (ref === origCommit) {
          return send(200, encoded({ schema: 1, owner: sha256('impl'), branch: sha256(`eng-claim-branch-v2:${implBranch}`), expiry: 100 }))
        }
      }
      return send(404, { message: 'Not Found' })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const apiUrl = `http://127.0.0.1:${server.address().port}`
    try {
      // 1) 合规 XR PR 放行
      scenario = 'clean'
      const okRes = await runPolicyCli({ dir, apiUrl, prNumber: 801, headSha: shaClean })
      assert.equal(okRes.status, 0, `合规 XR PR 应放行：${okRes.stdout}\n${okRes.stderr}`)
      assert.deepEqual(okRes.json?.data?.problems, [])

      // 2) 同实现分支自审（即使原任务租约已过期）拦截
      scenario = 'same-branch'
      const sameRes = await runPolicyCli({ dir, apiUrl, prNumber: 801, headSha: shaClean })
      assert.notEqual(sameRes.status, 0)
      assert.ok(sameRes.json?.data?.problems?.some((m) => m.includes('FIX-A')))

      // 3) 历史 PR 显示同分支曾打开过 FIX-A -> 拦截
      scenario = 'history-pr-same-branch'
      const histRes = await runPolicyCli({ dir, apiUrl, prNumber: 801, headSha: shaClean })
      assert.notEqual(histRes.status, 0)
      assert.ok(histRes.json?.data?.problems?.length > 0)

      // 4) XR PR 夹带业务源码 -> 拦截
      scenario = 'dirty-code'
      const dirtyRes = await runPolicyCli({ dir, apiUrl, prNumber: 801, headSha: shaDirtyCode })
      assert.notEqual(dirtyRes.status, 0)
      assert.ok(dirtyRes.json?.data?.problems?.some((m) => m.includes('packages/core/src/sneaky.ts')))
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
