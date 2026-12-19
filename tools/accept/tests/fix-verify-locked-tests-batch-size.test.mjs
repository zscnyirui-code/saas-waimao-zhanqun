// tools/accept/tests/fix-verify-locked-tests-batch-size.test.mjs
//
// FIX-VERIFY-LOCKED-TESTS-BATCH-SIZE 独立验收测试（J2-03）：
// 针对 apps/admin（306+ 锁定测试）在 80 文件巨批下仍贴近 25 分钟单批超时线（导致 P0 PR #1222 在 45m 精确超时）的瓶颈，验证：
// 1. tools/accept/verify-locked-tests.mjs 导出 DEFAULT_VITEST_BATCH_SIZE 且控制在 10..35 之间（30），显著小于旧值 80；
// 2. 75 个模拟锁定测试文件会自动拆为 >= 3 批执行，每批文件数严格 <= DEFAULT_VITEST_BATCH_SIZE（<= 35），且 75 个文件全部被核验通过；
// 3. 缩小单批规模后，单文件失败与跳过仍严格 fail-closed（ok: false），准确指出失败文件与批次编号；
// 4. 保持 DEFAULT_VITEST_BATCH_TIMEOUT_MS >= 25 分钟，以及 run.mjs verify:locked-tests required: true、timeoutMs >= 60 分钟不变。

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as lockedTests from '../verify-locked-tests.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const TMP = fs.realpathSync(os.tmpdir())

const tempDirs = []
function makeTempDir(tag) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `vlt-batch-${tag}-`)))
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

function makeFakeVitest({ pkgDir, timingDir, failRelSet = new Set(), omitRelSet = new Set() }) {
  const script = [
    `#!${process.execPath}`,
    "import fs from 'node:fs'",
    "import path from 'node:path'",
    'const args = process.argv.slice(2)',
    "let outFile = ''",
    'const files = []',
    'for (const a of args) {',
    "  if (a.startsWith('--outputFile=')) outFile = a.slice('--outputFile='.length)",
    "  else if (!a.startsWith('-') && a !== 'run') files.push(a)",
    '}',
    `const pkgDir = ${JSON.stringify(pkgDir)}`,
    `const timingDir = ${JSON.stringify(timingDir)}`,
    `const failRelSet = new Set(${JSON.stringify([...failRelSet])})`,
    `const omitRelSet = new Set(${JSON.stringify([...omitRelSet])})`,
    'fs.mkdirSync(timingDir, { recursive: true })',
    "const rec = path.join(timingDir, `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`)",
    'fs.writeFileSync(rec, JSON.stringify({ count: files.length, files }))',
    'const testResults = []',
    'let hasFailure = false',
    'let hasOmitted = false',
    'for (const f of files) {',
    "  const norm = f.replaceAll('\\\\', '/')",
    '  if (omitRelSet.has(norm)) {',
    '    hasOmitted = true',
    '    continue',
    '  }',
    '  const failed = failRelSet.has(norm)',
    '  if (failed) hasFailure = true',
    '  testResults.push({',
    '    name: path.resolve(pkgDir, f),',
    "    status: failed ? 'failed' : 'passed',",
    '    assertionResults: [{',
    '      title: failed ? "batch failure check" : "passes",',
    "      status: failed ? 'failed' : 'passed',",
    "      ...(failed ? { failureMessages: ['AssertionError: expected true'] } : {}),",
    '    }],',
    '  })',
    '}',
    'if (outFile) fs.writeFileSync(outFile, JSON.stringify({ testResults }))',
    'process.exit(hasFailure || hasOmitted ? 1 : 0)',
    '',
  ].join('\n')
  return writeFile(path.join(pkgDir, 'node_modules', '.bin', 'vitest'), script, 0o755)
}

function readRecords(timingDir) {
  if (!fs.existsSync(timingDir)) return []
  return fs
    .readdirSync(timingDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(timingDir, f), 'utf8')))
}

test('verify-locked-tests.mjs 导出 DEFAULT_VITEST_BATCH_SIZE 且收敛至 10..35 之间以防大包单批超时', () => {
  assert.equal(typeof lockedTests.DEFAULT_VITEST_BATCH_SIZE, 'number', '应导出 DEFAULT_VITEST_BATCH_SIZE')
  assert.ok(
    lockedTests.DEFAULT_VITEST_BATCH_SIZE >= 10 && lockedTests.DEFAULT_VITEST_BATCH_SIZE <= 35,
    `DEFAULT_VITEST_BATCH_SIZE 应在 10..35 之间（建议 30），实际：${lockedTests.DEFAULT_VITEST_BATCH_SIZE}`,
  )
  assert.ok(
    lockedTests.DEFAULT_VITEST_BATCH_TIMEOUT_MS >= 25 * 60_000,
    `DEFAULT_VITEST_BATCH_TIMEOUT_MS 应保持 >= 25 分钟，实际：${lockedTests.DEFAULT_VITEST_BATCH_TIMEOUT_MS}`,
  )

  const runSrc = fs.readFileSync(path.join(ROOT, 'tools', 'accept', 'run.mjs'), 'utf8')
  const stepLine = runSrc
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('//') && l.includes('verify-locked-tests'))
  assert.ok(stepLine, 'run.mjs 应保留 verify-locked-tests 步骤')
  assert.match(stepLine, /required:\s*true/)
  const m = /timeoutMs:\s*(\d+)\s*\*\s*60_000/.exec(stepLine)
  assert.ok(m && Number(m[1]) >= 60, `verify:locked-tests timeoutMs 应 >= 60 分钟，实际：${stepLine}`)
})

test('75 个同包锁定测试默认拆分为 >= 3 批（每批 <= 35 个文件）且全部核验通过', async () => {
  const root = makeTempDir('split-75')
  const pkgDir = path.join(root, 'apps', 'admin')
  const timingDir = path.join(root, '.timing')
  writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@t/admin', scripts: { test: 'vitest run' } }))
  makeFakeVitest({ pkgDir, timingDir })

  const lockEntries = []
  for (let i = 1; i <= 75; i++) {
    const rel = `apps/admin/tests/case-${String(i).padStart(3, '0')}.test.ts`
    const src = `// locked test ${i}\n`
    writeFile(path.join(root, rel), src)
    lockEntries.push({ path: rel, sha256: sha256Of(src) })
  }
  const lockPath = writeFile(
    path.join(root, '.eng', 'test-locks', 'locks-split-75.json'),
    JSON.stringify({ schema: 1, created_at: '2026-12-15T00:00:00.000Z', files: lockEntries }, null, 2),
  )

  const res = await lockedTests.verifyLockedTestsExecuted({ root, lockFiles: [lockPath] })
  assert.equal(res.ok, true, `75 个锁定测试应全部通过：${JSON.stringify(res)}`)
  assert.equal(res.checkedFiles, 75)
  assert.equal(res.executedFiles.length, 75)
  assert.deepEqual(res.failures, [])

  const recs = readRecords(timingDir)
  assert.ok(recs.length >= 3, `75 个文件应拆为 >= 3 批，实际：${recs.length} 批`)
  for (const r of recs) {
    assert.ok(r.count <= 35, `单批文件数必须 <= 35，实际：${r.count}`)
  }
  const seen = new Set(recs.flatMap((r) => r.files))
  assert.equal(seen.size, 75, '75 个测试文件必须不重不漏执行')
})

test('缩小批大小后，任一批次存在失败或未执行文件仍严格 fail-closed 并精确报出问题文件', async () => {
  const root = makeTempDir('fail-closed-small-batch')
  const pkgDir = path.join(root, 'apps', 'admin')
  const timingDir = path.join(root, '.timing')
  writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@t/admin', scripts: { test: 'vitest run' } }))
  makeFakeVitest({
    pkgDir,
    timingDir,
    failRelSet: new Set(['tests/case-038.test.ts']),
    omitRelSet: new Set(['tests/case-040.test.ts']),
  })

  const lockEntries = []
  for (let i = 1; i <= 42; i++) {
    const rel = `apps/admin/tests/case-${String(i).padStart(3, '0')}.test.ts`
    const src = `// locked test ${i}\n`
    writeFile(path.join(root, rel), src)
    lockEntries.push({ path: rel, sha256: sha256Of(src) })
  }
  const lockPath = writeFile(
    path.join(root, '.eng', 'test-locks', 'locks-fail-42.json'),
    JSON.stringify({ schema: 1, created_at: '2026-12-15T00:00:00.000Z', files: lockEntries }, null, 2),
  )

  const res = await lockedTests.verifyLockedTestsExecuted({ root, lockFiles: [lockPath] })
  assert.equal(res.ok, false)
  assert.equal(res.checkedFiles, 42)
  assert.equal(res.executedFiles.length, 40)
  assert.equal(res.failures.length, 2)
  assert.ok(res.failures.some((f) => f.includes('apps/admin/tests/case-038.test.ts') && f.includes('锁定测试失败')))
  assert.ok(res.failures.some((f) => f.includes('apps/admin/tests/case-040.test.ts') && f.includes('status=missing')))
})
