// tools/accept/tests/fix-verify-locked-tests-report.test.mjs
//
// FIX-VERIFY-LOCKED-TESTS-REPORT 独立验收测试（J2-03）：
// 验证 verify:locked-tests 在保持 100% fail-closed 的前提下：
// 1. Vitest 非零退出但存在合法 JSON 报告时，不把整批虚标为全失败，只把实际失败/未执行文件写入 failures，
//    并附带批次编号与首个失败断言摘要；已通过的锁定文件保留在 executedFiles；
// 2. Vitest 非零退出且报告内所有匹配文件均看似 passed（如进程崩溃）时，仍严格 fail-closed（ok: false）并附批次号、exit 与 stderr 尾部；
// 3. 报告缺失或超时/进程异常时严格 fail-closed（executedFiles 为空），全部文件标“未核验”且保留批次诊断与输出尾部；
// 4. 非零退出伴随部分文件未执行（missing）时，精确报告失败文件与 missing 文件，仍严格 ok: false。

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { verifyLockedTestsExecuted } from '../verify-locked-tests.mjs'

const TMP = fs.realpathSync(os.tmpdir())
const tempDirs = []

function makeTempDir(tag) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `vlt-report-${tag}-`)))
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

function makeFakeVitestScript({
  pkgDir,
  exitCode = 0,
  writeReport = true,
  failDetails = {},
  omitRelSet = new Set(),
  stderrText = '',
  sleepMs = 0,
}) {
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
    `const exitCode = ${exitCode}`,
    `const writeReport = ${JSON.stringify(writeReport)}`,
    `const failDetails = ${JSON.stringify(failDetails)}`,
    `const omitRelSet = new Set(${JSON.stringify([...omitRelSet])})`,
    `const stderrText = ${JSON.stringify(stderrText)}`,
    `const sleepMs = ${sleepMs}`,
    'const testResults = []',
    'for (const f of files) {',
    "  const norm = f.replaceAll('\\\\', '/')",
    '  if (omitRelSet.has(norm)) continue',
    '  const detail = failDetails[norm]',
    '  if (detail) {',
    '    testResults.push({',
    '      name: path.resolve(pkgDir, f),',
    "      status: 'failed',",
    '      assertionResults: [',
    '        {',
    '          fullName: detail.fullName,',
    '          title: detail.title,',
    "          status: 'failed',",
    '          failureMessages: [detail.message],',
    '        },',
    '      ],',
    '    })',
    '  } else {',
    '    testResults.push({',
    '      name: path.resolve(pkgDir, f),',
    "      status: 'passed',",
    "      assertionResults: [{ status: 'passed', title: 'passes' }],",
    '    })',
    '  }',
    '}',
    'if (writeReport && outFile) {',
    '  fs.writeFileSync(outFile, JSON.stringify({ testResults }))',
    '}',
    'if (stderrText) process.stderr.write(stderrText)',
    'if (sleepMs > 0) await new Promise((r) => setTimeout(r, sleepMs))',
    'process.exit(exitCode)',
    '',
  ].join('\n')
  return writeFile(path.join(pkgDir, 'node_modules', '.bin', 'vitest'), script, 0o755)
}

function setupLockedFiles(root, pkgRel, relNames) {
  const pkgDir = path.join(root, pkgRel)
  writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@t/pkg', scripts: { test: 'vitest run' } }))
  const lockEntries = []
  for (const name of relNames) {
    const rel = `${pkgRel}/${name}`
    const src = `// ${rel}\n`
    writeFile(path.join(root, rel), src)
    lockEntries.push({ path: rel, sha256: sha256Of(src) })
  }
  const lockPath = writeFile(
    path.join(root, '.eng', 'test-locks', 'locks-report.json'),
    JSON.stringify({ schema: 1, created_at: '2026-12-14T00:00:00.000Z', files: lockEntries }, null, 2),
  )
  return { pkgDir, lockPath, lockPaths: lockEntries.map((e) => e.path) }
}

test('非零退出且报告有效（11 过 1 败）时，仅报错实际失败文件并保留批次号与失败断言，已过文件保留在 executedFiles', async () => {
  const root = makeTempDir('11-pass-1-fail')
  const names = Array.from({ length: 12 }, (_, i) => `tests/case-${String(i + 1).padStart(2, '0')}.test.ts`)
  const { pkgDir, lockPath } = setupLockedFiles(root, 'packages/core', names)

  makeFakeVitestScript({
    pkgDir,
    exitCode: 1,
    writeReport: true,
    failDetails: {
      'tests/case-07.test.ts': {
        fullName: 'core > receipt guard > should enforce strict receipt',
        title: 'should enforce strict receipt',
        message: 'AssertionError: expected false to be true\n    at tests/case-07.test.ts:42:5',
      },
    },
  })

  const res = await verifyLockedTestsExecuted({ root, lockFiles: [lockPath] })
  assert.equal(res.ok, false, '非零退出必须 fail-closed')
  assert.equal(res.checkedFiles, 12)
  assert.equal(res.executedFiles.length, 11, `11 个通过文件应计入 executedFiles，实际：${res.executedFiles.length}`)
  assert.equal(res.executedFiles.includes('packages/core/tests/case-07.test.ts'), false)
  assert.equal(res.failures.length, 1, `应只报 1 个真实失败文件而非全部 12 个：${JSON.stringify(res.failures)}`)
  assert.match(res.failures[0], /packages\/core\/tests\/case-07\.test\.ts/)
  assert.match(res.failures[0], /批次 #1\/1 \(packages\/core\)/)
  assert.match(res.failures[0], /should enforce strict receipt/)
  assert.match(res.failures[0], /AssertionError: expected false to be true/)
})

test('非零退出但报告内全部匹配文件看似 passed 时，仍严格 fail-closed 并报批次号、exit 与 stderr 尾部', async () => {
  const root = makeTempDir('all-pass-nonzero')
  const { pkgDir, lockPath } = setupLockedFiles(root, 'packages/core', ['tests/a.test.ts', 'tests/b.test.ts'])

  makeFakeVitestScript({
    pkgDir,
    exitCode: 1,
    writeReport: true,
    stderrText: 'Unhandled error\nFATAL: Worker terminated due to out of memory\n',
  })

  const res = await verifyLockedTestsExecuted({ root, lockFiles: [lockPath] })
  assert.equal(res.ok, false, '全部匹配文件通过但进程非零退出时必须严格 fail-closed')
  assert.equal(res.executedFiles.length, 2)
  assert.ok(
    res.failures.some((f) => f.includes('批次 #1/1 (packages/core)') && f.includes('exit=1') && f.includes('FATAL: Worker terminated')),
    `应保留批次号、exit=1 与 stderr 尾部：${JSON.stringify(res.failures)}`,
  )
})

test('报告缺失时严格 fail-closed（executedFiles 为空），全部文件标未核验且保留批次诊断与 stderr 尾部', async () => {
  const root = makeTempDir('missing-report')
  const { pkgDir, lockPath, lockPaths } = setupLockedFiles(root, 'packages/core', ['tests/a.test.ts', 'tests/b.test.ts'])

  makeFakeVitestScript({
    pkgDir,
    exitCode: 1,
    writeReport: false,
    stderrText: 'SyntaxError: Unexpected token in worker bootstrap\n',
  })

  const res = await verifyLockedTestsExecuted({ root, lockFiles: [lockPath] })
  assert.equal(res.ok, false)
  assert.deepEqual(res.executedFiles, [])
  for (const rp of lockPaths) {
    assert.ok(
      res.failures.some((f) => f.includes(rp) && f.includes('未核验') && f.includes('批次 #1/1 (packages/core)')),
      `缺失报告应把 ${rp} 标为未核验：${JSON.stringify(res.failures)}`,
    )
  }
  const lastLine = res.failures.at(-1) ?? ''
  assert.match(lastLine, /批次 #1\/1 \(packages\/core\)/)
  assert.match(lastLine, /SyntaxError: Unexpected token/)
})

test('批次超时即使提前写出部分报告也严格 fail-closed（executedFiles 为空）并标未核验与 timeout', async () => {
  const root = makeTempDir('timeout-partial')
  const { pkgDir, lockPath, lockPaths } = setupLockedFiles(root, 'packages/core', ['tests/a.test.ts', 'tests/hang.test.ts'])

  makeFakeVitestScript({
    pkgDir,
    exitCode: 0,
    writeReport: true,
    omitRelSet: new Set(['tests/hang.test.ts']),
    sleepMs: 2500,
    stderrText: 'running slow suite...\n',
  })

  const res = await verifyLockedTestsExecuted({ root, lockFiles: [lockPath], batchTimeoutMs: 250 })
  assert.equal(res.ok, false)
  assert.deepEqual(res.executedFiles, [], '超时批次禁止采信部分报告为已核验')
  for (const rp of lockPaths) {
    assert.ok(
      res.failures.some((f) => f.includes(rp) && f.includes('未核验') && f.includes('timeout')),
      `超时批次应将 ${rp} 标为未核验：${JSON.stringify(res.failures)}`,
    )
  }
  const lastLine = res.failures.at(-1) ?? ''
  assert.match(lastLine, /批次 #1\/1 \(packages\/core\)/)
  assert.match(lastLine, /timeout/)
})

test('非零退出且部分文件未执行（missing）时，精确区分通过、失败与 missing 文件', async () => {
  const root = makeTempDir('partial-missing')
  const { pkgDir, lockPath } = setupLockedFiles(root, 'packages/core', ['tests/ok.test.ts', 'tests/fail.test.ts', 'tests/missing.test.ts'])

  makeFakeVitestScript({
    pkgDir,
    exitCode: 1,
    writeReport: true,
    failDetails: {
      'tests/fail.test.ts': {
        fullName: 'core > should fail cleanly',
        title: 'should fail cleanly',
        message: 'Error: boom',
      },
    },
    omitRelSet: new Set(['tests/missing.test.ts']),
  })

  const res = await verifyLockedTestsExecuted({ root, lockFiles: [lockPath] })
  assert.equal(res.ok, false)
  assert.deepEqual(res.executedFiles, ['packages/core/tests/ok.test.ts'])
  assert.equal(res.failures.length, 2)
  assert.ok(res.failures.some((f) => f.includes('packages/core/tests/fail.test.ts') && f.includes('锁定测试失败') && f.includes('Error: boom')))
  assert.ok(res.failures.some((f) => f.includes('packages/core/tests/missing.test.ts') && f.includes('status=missing')))
})
