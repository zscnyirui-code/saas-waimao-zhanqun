// tools/accept/tests/fix-ci-sharding-and-policy-lease.test.mjs
//
// FIX-CI-SHARDING-AND-POLICY-LEASE 独立验收测试（J2-03）：
// 1. verify-locked-tests.mjs 支持 --shard <index>/<total> 确定性分片：
//    - 3 分片并集严格覆盖 100% 锁定测试文件且互不重复；
//    - 非法分片参数（0/3、4/3、非数字）严格 fail-closed 报错；
// 2. .github/workflows/agents-ci.yml 拆分为 accept-core + locked-tests（3 分片并行）+ agents-ci 汇总门禁，
//    保持首处 timeout-minutes >= 110 且保留必需检查名 agents-ci；
// 3. claims-git-v2-policy.mjs 的 readGitClaimPolicyWithXr 支持 allowExpiredSameBranch：
//    - 开启时，已有开放 PR 的同分支过期租约（未被抢占/未释放）自动放行，XR 仍严守不同分支与不同 owner 独立性；
//    - 他分支过期租约、缺失租约仍严格拒绝；默认关闭时保持原过期拒绝契约；
//    - tools/eng/github/cli.mjs 调用 readGitClaimPolicyWithXr 时显式传入 allowExpiredSameBranch: true。

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readGitClaimPolicyWithXr } from '../../eng/github/claims-git-v2-policy.mjs'
import { parseShardSpec, verifyLockedTestsExecuted } from '../verify-locked-tests.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const TMP = fs.realpathSync(os.tmpdir())

const tempDirs = []
function makeTempDir(tag) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `ci-shard-${tag}-`)))
  tempDirs.push(dir)
  return dir
}
after(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

function writeFile(file, content, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf8')
  if (mode !== undefined) fs.chmodSync(file, mode)
  return file
}

function sha256Of(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

function makeMockVitest(pkgDir) {
  const script = [
    `#!${process.execPath}`,
    "const fs = require('node:fs')",
    "const path = require('node:path')",
    'const args = process.argv.slice(2)',
    'let outFile = null',
    'const files = []',
    'for (let i = 0; i < args.length; i++) {',
    "  if (args[i].startsWith('--outputFile=')) { outFile = args[i].slice('--outputFile='.length); continue }",
    "  if (args[i] === '--outputFile') { outFile = args[++i]; continue }",
    "  if (args[i] === 'run' || args[i] === '--reporter=json' || args[i].startsWith('--')) continue",
    '  files.push(args[i])',
    '}',
    `const pkgDir = ${JSON.stringify(pkgDir)}`,
    'const testResults = files.map((f) => ({',
    '  name: path.resolve(pkgDir, f),',
    "  status: 'passed',",
    "  assertionResults: [{ title: 'passes', status: 'passed' }],",
    '}))',
    'if (outFile) fs.writeFileSync(outFile, JSON.stringify({ testResults }))',
    'process.exit(0)',
    '',
  ].join('\n')
  return writeFile(path.join(pkgDir, 'node_modules', '.bin', 'vitest'), script, 0o755)
}

test('verify-locked-tests.mjs 支持确定性 --shard 分片且 3 分片并集覆盖 100% 锁定文件', async () => {
  assert.deepEqual(parseShardSpec('1/3'), { shardIndex: 1, shardTotal: 3 })
  assert.deepEqual(parseShardSpec('3/3'), { shardIndex: 3, shardTotal: 3 })
  assert.throws(() => parseShardSpec('0/3'))
  assert.throws(() => parseShardSpec('4/3'))
  assert.throws(() => parseShardSpec('bad'))

  const root = makeTempDir('union')
  const pkgDir = path.join(root, 'apps', 'admin')
  writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@t/admin', scripts: { test: 'vitest run' } }))
  makeMockVitest(pkgDir)

  const lockEntries = []
  const allRels = []
  for (let i = 1; i <= 30; i++) {
    const rel = `apps/admin/tests/case-${String(i).padStart(3, '0')}.test.ts`
    const src = `// shard case ${i}\n`
    writeFile(path.join(root, rel), src)
    lockEntries.push({ path: rel, sha256: sha256Of(src) })
    allRels.push(rel)
  }
  const lockPath = writeFile(
    path.join(root, '.eng', 'test-locks', 'locks-shard.json'),
    JSON.stringify({ schema: 1, created_at: '2026-12-15T00:00:00.000Z', files: lockEntries }, null, 2),
  )

  const seen = []
  for (let shardIndex = 1; shardIndex <= 3; shardIndex++) {
    const res = await verifyLockedTestsExecuted({
      root,
      lockFiles: [lockPath],
      batchSize: 5,
      concurrency: 2,
      shardIndex,
      shardTotal: 3,
    })
    assert.equal(res.ok, true, `分片 ${shardIndex}/3 应通过：${JSON.stringify(res.failures)}`)
    assert.ok(res.executedFiles.length > 0 && res.executedFiles.length < allRels.length)
    seen.push(...res.executedFiles)
  }

  assert.equal(seen.length, allRels.length, '各分片不应重复执行同一锁定文件')
  assert.deepEqual([...seen].sort(), [...allRels].sort(), '3 分片并集应完整覆盖 100% 锁定测试文件')
})

test('.github/workflows/agents-ci.yml 已拆分为 accept-core + locked-tests(3 分片) + agents-ci 汇总门禁', () => {
  const yml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'agents-ci.yml'), 'utf8')
  const firstTimeout = /timeout-minutes:\s*(\d+)/.exec(yml)
  assert.ok(firstTimeout && Number(firstTimeout[1]) >= 110, `首处 timeout-minutes 应 >= 110，实际：${firstTimeout?.[0]}`)
  assert.match(yml, /^\s{2}accept-core:/m)
  assert.match(yml, /pnpm accept --skip verify:locked-tests --with-audit/)
  assert.match(yml, /^\s{2}locked-tests:/m)
  assert.match(yml, /shard:\s*\[1,\s*2,\s*3\]/)
  assert.match(yml, /verify-locked-tests\.mjs --skip-tools-node --shard \$\{\{ matrix\.shard \}\}\/3/)
  assert.match(yml, /^\s{2}agents-ci:/m)
  assert.match(yml, /needs:\s*\[accept-core,\s*locked-tests\]/)
})

test('readGitClaimPolicyWithXr 在 allowExpiredSameBranch=true 时放行同分支过期租约且仍严防抢占与 XR 自审', async () => {
  const active = '/git/ref/heads/eng-claim-v2-active'
  const legacy = '/git/ref/heads/eng-claims'
  const leasePath = (id) => `/git/ref/heads/eng-claim-v2/${sha256Of(id)}`
  const encoded = (data) => ({ encoding: 'base64', content: Buffer.from(JSON.stringify(data), 'utf8').toString('base64') })
  const branch = 'agent/dot5-fix-demo'
  const otherBranch = 'agent/dot1-fix-demo'
  const commitA = 'a'.repeat(40)
  const commitB = 'b'.repeat(40)

  const makeGetter = ({ taskLease, origLease } = {}) => async (p) => {
    if (p === legacy) return null
    if (p === active) return { object: { type: 'commit', sha: '1'.repeat(40) } }
    if (p === leasePath('DEMO-1') || p === leasePath('XR-DEMO-1')) {
      return taskLease ? { object: { type: 'commit', sha: commitA } } : null
    }
    if (p === `/contents/lease.json?ref=${commitA}`) return encoded(taskLease)
    if (p === leasePath('ORIG-1')) return origLease ? { object: { type: 'commit', sha: commitB } } : null
    if (p === `/contents/lease.json?ref=${commitB}`) return encoded(origLease)
    return null
  }

  // 1) 同分支过期租约：默认拒绝，开启 allowExpiredSameBranch 时放行
  const expiredMine = makeGetter({
    taskLease: { schema: 1, owner: sha256Of('dot5'), branch: sha256Of(`eng-claim-branch-v2:${branch}`), expiry: 50 },
  })
  const strictRes = await readGitClaimPolicyWithXr(['DEMO-1'], branch, expiredMine, 100)
  assert.equal(strictRes.claims['DEMO-1'], undefined)

  const relaxedRes = await readGitClaimPolicyWithXr(['DEMO-1'], branch, expiredMine, 100, { allowExpiredSameBranch: true })
  assert.deepEqual(relaxedRes.problems, [])
  assert.equal(relaxedRes.claims['DEMO-1']?.branch, branch)

  // 2) 他分支过期租约（已被其他分支接管）：即使开启 allowExpiredSameBranch 也必须拒绝
  const expiredOther = makeGetter({
    taskLease: { schema: 1, owner: sha256Of('dot1'), branch: sha256Of(`eng-claim-branch-v2:${otherBranch}`), expiry: 50 },
  })
  const otherRes = await readGitClaimPolicyWithXr(['DEMO-1'], branch, expiredOther, 100, { allowExpiredSameBranch: true })
  assert.equal(otherRes.claims['DEMO-1'], undefined)

  // 3) 缺失租约（从未领取或已释放）：仍必须拒绝
  const missingRes = await readGitClaimPolicyWithXr(['DEMO-1'], branch, makeGetter({}), 100, { allowExpiredSameBranch: true })
  assert.equal(missingRes.claims['DEMO-1'], undefined)

  // 4) XR-* 同分支过期租约放行独立评审，但同 owner / 同分支自审仍严格阻断
  const expiredXrOk = makeGetter({
    taskLease: { schema: 1, owner: sha256Of('rev'), branch: sha256Of(`eng-claim-branch-v2:${branch}`), expiry: 50 },
    origLease: { schema: 1, owner: sha256Of('impl'), branch: sha256Of(`eng-claim-branch-v2:${otherBranch}`), expiry: 20 },
  })
  const xrOkRes = await readGitClaimPolicyWithXr(['XR-ORIG-1'], branch, async (p) => {
    if (p === leasePath('XR-ORIG-1')) return { object: { type: 'commit', sha: commitA } }
    return expiredXrOk(p)
  }, 100, { allowExpiredSameBranch: true })
  assert.deepEqual(xrOkRes.problems, [])
  assert.equal(xrOkRes.claims['XR-ORIG-1']?.branch, branch)

  const expiredXrSelf = makeGetter({
    taskLease: { schema: 1, owner: sha256Of('same'), branch: sha256Of(`eng-claim-branch-v2:${branch}`), expiry: 50 },
    origLease: { schema: 1, owner: sha256Of('same'), branch: sha256Of(`eng-claim-branch-v2:${otherBranch}`), expiry: 20 },
  })
  const xrSelfRes = await readGitClaimPolicyWithXr(['XR-ORIG-1'], branch, async (p) => {
    if (p === leasePath('XR-ORIG-1')) return { object: { type: 'commit', sha: commitA } }
    return expiredXrSelf(p)
  }, 100, { allowExpiredSameBranch: true })
  assert.ok(xrSelfRes.problems.length >= 1, '同 owner 自审必须继续拦截')

  // 5) cli.mjs 调用 readGitClaimPolicyWithXr 时显式启用 allowExpiredSameBranch
  const cliSrc = fs.readFileSync(path.join(ROOT, 'tools', 'eng', 'github', 'cli.mjs'), 'utf8')
  assert.match(cliSrc, /readGitClaimPolicyWithXr\([\s\S]*?allowExpiredSameBranch:\s*true/)
})
