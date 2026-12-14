// tools/accept/tests/fix-verify-locked-tests-budget.test.mjs
//
// FIX-VERIFY-LOCKED-TESTS-BUDGET 独立验收测试（J2-03）：
// 针对 985+ 清单 / 1122+ 锁定测试在低配置或并发竞争的 CI Runner 上偶发超过 35m / 单批 15m 的阻塞，验证：
// 1. tools/accept/run.mjs 的 verify:locked-tests 保持 required: true，超时预算 >= 60 分钟；
// 2. .github/workflows/agents-ci.yml 的 timeout-minutes >= 110；
// 3. tools/accept/verify-locked-tests.mjs 导出的 DEFAULT_VITEST_BATCH_TIMEOUT_MS >= 25 分钟；
// 4. 显式传入小 batchTimeoutMs 覆盖仍按时触发超时并严格 fail-closed（不破坏已有失败报告语义）。

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DEFAULT_VITEST_BATCH_TIMEOUT_MS, verifyLockedTestsExecuted } from '../verify-locked-tests.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const TMP = fs.realpathSync(os.tmpdir())

const tempDirs = []
function makeTempDir(tag) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `vlt-budget-${tag}-`)))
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

test('tools/accept/run.mjs 与 .github/workflows/agents-ci.yml 已将 verify:locked-tests 预算提升至 >= 60 分钟与 >= 110 分钟', () => {
  const runSrc = fs.readFileSync(path.join(ROOT, 'tools', 'accept', 'run.mjs'), 'utf8')
  const stepLine = runSrc
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('//') && l.includes('verify-locked-tests'))
  assert.ok(stepLine, 'run.mjs 应保留 verify-locked-tests 步骤')
  assert.match(stepLine, /required:\s*true/)
  const m = /timeoutMs:\s*(\d+)\s*\*\s*60_000/.exec(stepLine)
  assert.ok(m && Number(m[1]) >= 60, `verify:locked-tests timeoutMs 应 >= 60 分钟，实际：${stepLine}`)

  const ciYml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'agents-ci.yml'), 'utf8')
  const jm = /timeout-minutes:\s*(\d+)/.exec(ciYml)
  assert.ok(jm && Number(jm[1]) >= 110, `agents-ci.yml timeout-minutes 应 >= 110，实际：${jm?.[0] ?? '缺失'}`)
})

test('verify-locked-tests.mjs 默认单批超时预算 >= 25 分钟，且显式小超时仍严格 fail-closed', async () => {
  assert.equal(typeof DEFAULT_VITEST_BATCH_TIMEOUT_MS, 'number', '应导出 DEFAULT_VITEST_BATCH_TIMEOUT_MS')
  assert.ok(DEFAULT_VITEST_BATCH_TIMEOUT_MS >= 25 * 60_000, `默认单批超时预算应 >= 25 分钟，实际：${DEFAULT_VITEST_BATCH_TIMEOUT_MS}`)

  const root = makeTempDir('override-timeout')
  const pkgDir = path.join(root, 'packages', 'core')
  writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@t/core', scripts: { test: 'vitest run' } }))
  const slowVitest = [
    `#!${process.execPath}`,
    'setTimeout(() => process.exit(0), 2000)',
    '',
  ].join('\n')
  writeFile(path.join(pkgDir, 'node_modules', '.bin', 'vitest'), slowVitest, 0o755)

  const rel = 'packages/core/tests/slow.test.ts'
  const src = '// slow test\n'
  writeFile(path.join(root, rel), src)
  const lockPath = writeFile(
    path.join(root, '.eng', 'test-locks', 'locks-budget.json'),
    JSON.stringify({ schema: 1, created_at: '2026-12-14T00:00:00.000Z', files: [{ path: rel, sha256: sha256Of(src) }] }, null, 2),
  )

  const res = await verifyLockedTestsExecuted({ root, lockFiles: [lockPath], batchTimeoutMs: 150 })
  assert.equal(res.ok, false)
  assert.deepEqual(res.executedFiles, [])
  assert.ok(
    res.failures.some((f) => f.includes(rel) && f.includes('timeout')),
    `显式小 batchTimeoutMs 超时时应 fail-closed 并报 timeout：${JSON.stringify(res.failures)}`,
  )
})
