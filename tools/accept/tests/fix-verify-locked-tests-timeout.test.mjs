// tools/accept/tests/fix-verify-locked-tests-timeout.test.mjs
//
// FIX-VERIFY-LOCKED-TESTS-TIMEOUT 独立验收测试（J2-03）：
// 验证 verify:locked-tests 在保持 100% 全量执行与 fail-closed 的前提下：
// 1. 对超大包（>80 文件）自动分片批量执行，避免单进程 vitest 内存/超时风险；
// 2. 跨批/跨包有界并发执行（默认并发 2，可配置 1..4），消除 36 个包串行冷启动阻塞；
// 3. 任意批/文件失败或跳过仍严格 fail-closed 返回 ok: false；
// 4. tools/accept/run.mjs 的 verify:locked-tests 保持 required: true 且超时预算 >= 35 分钟，
//    .github/workflows/agents-ci.yml 的 timeout-minutes >= 90。

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { verifyLockedTestsExecuted } from '../verify-locked-tests.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const TMP = fs.realpathSync(os.tmpdir())

const tempDirs = []
function makeTempDir(tag) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `vlt-timeout-${tag}-`)))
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

function makeFakeVitestScript({ pkgDir, timingDir, delayMs = 0, failRelSet = new Set(), skipRelSet = new Set() }) {
  const script = [
    `#!${process.execPath}`,
    "import fs from 'node:fs'",
    "import path from 'node:path'",
    "const args = process.argv.slice(2)",
    "let outFile = ''",
    "const files = []",
    "for (const a of args) {",
    "  if (a.startsWith('--outputFile=')) outFile = a.slice('--outputFile='.length)",
    "  else if (!a.startsWith('-') && a !== 'run') files.push(a)",
    "}",
    `const pkgDir = ${JSON.stringify(pkgDir)}`,
    `const timingDir = ${JSON.stringify(timingDir)}`,
    `const delayMs = ${delayMs}`,
    `const failRelSet = new Set(${JSON.stringify([...failRelSet])})`,
    `const skipRelSet = new Set(${JSON.stringify([...skipRelSet])})`,
    "const start = Date.now()",
    "if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))",
    "const end = Date.now()",
    "fs.mkdirSync(timingDir, { recursive: true })",
    "const rec = path.join(timingDir, `${process.pid}-${start}-${Math.random().toString(16).slice(2)}.json`)",
    "fs.writeFileSync(rec, JSON.stringify({ pkg: path.basename(pkgDir), count: files.length, files, start, end }))",
    "const testResults = []",
    "for (const f of files) {",
    "  const norm = f.replaceAll('\\\\', '/')",
    "  if (skipRelSet.has(norm)) continue",
    "  const failed = failRelSet.has(norm)",
    "  testResults.push({",
    "    name: path.resolve(pkgDir, f),",
    "    status: failed ? 'failed' : 'passed',",
    "    assertionResults: [{ status: failed ? 'failed' : 'passed' }],",
    "  })",
    "}",
    "if (outFile) fs.writeFileSync(outFile, JSON.stringify({ testResults }))",
    "process.exit(0)",
    '',
  ].join('\n')
  return writeFile(path.join(pkgDir, 'node_modules', '.bin', 'vitest'), script, 0o755)
}

function readTimingRecords(timingDir) {
  if (!fs.existsSync(timingDir)) return []
  return fs
    .readdirSync(timingDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(timingDir, f), 'utf8')))
}

test('大包（>80 个锁定文件）自动分片执行，每批不超过 80 个文件且全部文件均被核验通过', async () => {
  const root = makeTempDir('chunk')
  const pkgDir = path.join(root, 'packages', 'mega-pkg')
  const timingDir = path.join(root, '.timing')
  writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@t/mega-pkg', scripts: { test: 'vitest run' } }))
  makeFakeVitestScript({ pkgDir, timingDir })

  const lockEntries = []
  for (let i = 1; i <= 125; i++) {
    const rel = `packages/mega-pkg/tests/case-${String(i).padStart(3, '0')}.test.ts`
    const src = `// locked test ${i}\n`
    writeFile(path.join(root, rel), src)
    lockEntries.push({ path: rel, sha256: sha256Of(src) })
  }
  const lockPath = writeFile(
    path.join(root, '.eng', 'test-locks', 'locks-mega.json'),
    JSON.stringify({ schema: 1, created_at: '2026-12-14T00:00:00.000Z', files: lockEntries }, null, 2),
  )

  const res = await verifyLockedTestsExecuted({ root, lockFiles: [lockPath] })
  assert.equal(res.ok, true, `125 个锁定测试应全部通过：${JSON.stringify(res)}`)
  assert.equal(res.checkedFiles, 125)
  assert.equal(res.executedFiles.length, 125)
  assert.deepEqual(res.failures, [])

  const recs = readTimingRecords(timingDir)
  assert.ok(recs.length >= 2, `125 个文件应被拆成至少 2 批执行，实际 ${recs.length} 批`)
  for (const r of recs) {
    assert.ok(r.count <= 80, `单批文件数不能超过 80，实际 ${r.count}`)
  }
  const seen = new Set(recs.flatMap((r) => r.files))
  assert.equal(seen.size, 125, '所有 125 个测试文件必须不重不漏传入 vitest')
})

test('多包锁定测试以有界并发（默认 2）真实并行执行，缩短总耗时且不超并发上限', async () => {
  const root = makeTempDir('parallel')
  const timingDir = path.join(root, '.timing')
  const lockEntries = []
  for (const name of ['p1', 'p2', 'p3', 'p4']) {
    const pkgDir = path.join(root, 'packages', name)
    writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name: `@t/${name}`, scripts: { test: 'vitest run' } }))
    makeFakeVitestScript({ pkgDir, timingDir, delayMs: 300 })
    const rel = `packages/${name}/tests/smoke.test.ts`
    const src = `// ${name}\n`
    writeFile(path.join(root, rel), src)
    lockEntries.push({ path: rel, sha256: sha256Of(src) })
  }
  const lockPath = writeFile(
    path.join(root, '.eng', 'test-locks', 'locks-parallel.json'),
    JSON.stringify({ schema: 1, created_at: '2026-12-14T00:00:00.000Z', files: lockEntries }, null, 2),
  )

  const res = await verifyLockedTestsExecuted({ root, lockFiles: [lockPath] })
  assert.equal(res.ok, true, `并发执行应通过：${JSON.stringify(res)}`)
  assert.equal(res.executedFiles.length, 4)

  const recs = readTimingRecords(timingDir)
  assert.equal(recs.length, 4)
  let hasOverlap = false
  let maxConcurrent = 1
  for (let i = 0; i < recs.length; i++) {
    let activeAtStart = 0
    for (let j = 0; j < recs.length; j++) {
      if (recs[j].start <= recs[i].start && recs[j].end > recs[i].start) activeAtStart++
      if (i !== j && recs[i].start < recs[j].end && recs[j].start < recs[i].end) hasOverlap = true
    }
    if (activeAtStart > maxConcurrent) maxConcurrent = activeAtStart
  }
  assert.equal(hasOverlap, true, `多包锁定测试应存在并行重叠窗口：${JSON.stringify(recs)}`)
  assert.ok(maxConcurrent <= 2, `默认并发度应严格有界 <= 2，实际 ${maxConcurrent}`)
})

test('并发批中任意测试失败或被跳过仍严格 fail-closed 返回 ok: false 并指出具体文件', async () => {
  const root = makeTempDir('fail-closed')
  const timingDir = path.join(root, '.timing')
  const lockEntries = []

  const okPkg = path.join(root, 'packages', 'ok-pkg')
  writeFile(path.join(okPkg, 'package.json'), JSON.stringify({ name: '@t/ok-pkg', scripts: { test: 'vitest run' } }))
  makeFakeVitestScript({ pkgDir: okPkg, timingDir })
  const okRel = 'packages/ok-pkg/tests/ok.test.ts'
  writeFile(path.join(root, okRel), '// ok\n')
  lockEntries.push({ path: okRel, sha256: sha256Of('// ok\n') })

  const badPkg = path.join(root, 'packages', 'bad-pkg')
  writeFile(path.join(badPkg, 'package.json'), JSON.stringify({ name: '@t/bad-pkg', scripts: { test: 'vitest run' } }))
  makeFakeVitestScript({
    pkgDir: badPkg,
    timingDir,
    failRelSet: new Set(['tests/fail.test.ts']),
    skipRelSet: new Set(['tests/skip.test.ts']),
  })
  for (const name of ['fail.test.ts', 'skip.test.ts']) {
    const rel = `packages/bad-pkg/tests/${name}`
    writeFile(path.join(root, rel), `// ${name}\n`)
    lockEntries.push({ path: rel, sha256: sha256Of(`// ${name}\n`) })
  }

  const lockPath = writeFile(
    path.join(root, '.eng', 'test-locks', 'locks-fail.json'),
    JSON.stringify({ schema: 1, created_at: '2026-12-14T00:00:00.000Z', files: lockEntries }, null, 2),
  )

  const res = await verifyLockedTestsExecuted({ root, lockFiles: [lockPath] })
  assert.equal(res.ok, false)
  assert.equal(res.checkedFiles, 3)
  assert.deepEqual(res.executedFiles, [okRel])
  assert.ok(res.failures.some((f) => f.includes('packages/bad-pkg/tests/fail.test.ts')))
  assert.ok(res.failures.some((f) => f.includes('packages/bad-pkg/tests/skip.test.ts')))
})

test('tools/accept/run.mjs 与 .github/workflows/agents-ci.yml 已配置足够超时预算且保持必需门禁', () => {
  const runSrc = fs.readFileSync(path.join(ROOT, 'tools', 'accept', 'run.mjs'), 'utf8')
  const stepLine = runSrc
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('//') && l.includes('verify-locked-tests'))
  assert.ok(stepLine, 'run.mjs 应保留 verify-locked-tests 步骤')
  assert.match(stepLine, /required:\s*true/)
  const m = /timeoutMs:\s*(\d+)\s*\*\s*60_000/.exec(stepLine)
  assert.ok(m && Number(m[1]) >= 35, `verify:locked-tests timeoutMs 应 >= 35 分钟，实际：${stepLine}`)

  const ciYml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'agents-ci.yml'), 'utf8')
  const jm = /timeout-minutes:\s*(\d+)/.exec(ciYml)
  assert.ok(jm && Number(jm[1]) >= 90, `agents-ci.yml timeout-minutes 应 >= 90，实际：${jm?.[0] ?? '缺失'}`)
})
