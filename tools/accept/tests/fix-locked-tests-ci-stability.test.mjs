// tools/accept/tests/fix-locked-tests-ci-stability.test.mjs
//
// FIX-LOCKED-TESTS-CI-STABILITY 独立验收测试（J2-03）：
// 针对 CI 分片 3/3 在默认并发 2 下的并发竞争假红及失败详情仅写 stderr 导致 Actions 摘要/注解完全盲区的问题，验证：
// 1. .github/workflows/agents-ci.yml 的 locked-tests 分片作业显式配置 ACCEPT_LOCKED_CONCURRENCY: '1'，
//    同时保持三片矩阵、--shard ${{ matrix.shard }}/3、accept-core timeout-minutes >= 110 及 agents-ci 汇总门禁不变；
// 2. tools/accept/verify-locked-tests.mjs 保持本地默认并发 = 2 不变，但导出 formatLockedTestsFailureDiagnostics 与
//    runVerifyLockedTestsCli，并在失败退出时：
//    - 将脱敏且有界截断的 Markdown 失败摘要写入 GITHUB_STEP_SUMMARY（配置时）；
//    - 在 GITHUB_ACTIONS=true 时向 stdout 输出按行/百分号安全转义且绑定 file= 的 ::error 注解；
//    - 通过时零报错注解、不写入失败摘要；
// 3. 脱敏逻辑遮蔽 Bearer / gh* / sk- / AIza / figd_ 样式串并剥离控制字符，不向摘要或注解泄漏凭据。

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as lockedTests from '../verify-locked-tests.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const SCRIPT_PATH = path.join(ROOT, 'tools', 'accept', 'verify-locked-tests.mjs')
const CI_WORKFLOW_PATH = path.join(ROOT, '.github', 'workflows', 'agents-ci.yml')
const TMP = fs.realpathSync(os.tmpdir())

const tempDirs = []
function makeTempDir(tag) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `vlt-ci-${tag}-`)))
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

function makeFakeVitest({ pkgDir, exitCode = 0, failRelSet = new Set(), failMsgByRel = {} }) {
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
    `const failRelSet = new Set(${JSON.stringify([...failRelSet])})`,
    `const failMsgByRel = ${JSON.stringify(failMsgByRel)}`,
    'const testResults = files.map((f) => {',
    "  const norm = f.replaceAll('\\\\', '/')",
    '  const failed = failRelSet.has(norm)',
    '  return {',
    '    name: path.resolve(pkgDir, f),',
    "    status: failed ? 'failed' : 'passed',",
    '    assertionResults: [{',
    "      title: failed ? 'stability assertion' : 'passes',",
    "      status: failed ? 'failed' : 'passed',",
    "      ...(failed ? { failureMessages: [failMsgByRel[norm] ?? 'AssertionError: expected ok'] } : {}),",
    '    }],',
    '  }',
    '})',
    'if (outFile) fs.writeFileSync(outFile, JSON.stringify({ testResults }))',
    `process.exit(${exitCode})`,
    '',
  ].join('\n')
  return writeFile(path.join(pkgDir, 'node_modules', '.bin', 'vitest'), script, 0o755)
}

test('agents-ci.yml 的 locked-tests 分片显式配置 ACCEPT_LOCKED_CONCURRENCY=1 且保持分片与汇总门禁完整', () => {
  const yml = fs.readFileSync(CI_WORKFLOW_PATH, 'utf8')
  const lockedBlock = /^\s{2}locked-tests:\r?\n([\s\S]*?)(?=^\s{2}[A-Za-z0-9_-]+:|(?![\s\S]))/m.exec(yml)?.[1] ?? ''
  assert.ok(lockedBlock.length > 0, 'agents-ci.yml 应包含 locked-tests 作业')
  assert.match(lockedBlock, /ACCEPT_LOCKED_CONCURRENCY:\s*['"]?1['"]?/, 'locked-tests 应显式设置 ACCEPT_LOCKED_CONCURRENCY: 1 消除批间 CPU/内存竞争')
  assert.match(lockedBlock, /shard:\s*\[1,\s*2,\s*3\]/)
  assert.match(lockedBlock, /verify-locked-tests\.mjs --skip-tools-node --shard \$\{\{ matrix\.shard \}\}\/3/)
  assert.match(yml, /^\s{2}agents-ci:/m)
  assert.match(yml, /needs:\s*\[accept-core,\s*locked-tests\]/)
})

test('formatLockedTestsFailureDiagnostics 生成脱敏转义的 Markdown 摘要与有界 file= 注解', () => {
  assert.equal(typeof lockedTests.formatLockedTestsFailureDiagnostics, 'function', 'verify-locked-tests.mjs 应导出 formatLockedTestsFailureDiagnostics')

  const fakeBearer = ['Bearer ', 'ghp', '_fakeTestToken1234567890'].join('')
  const fakeSk = ['sk', '-fakeSecretKey1234567890'].join('')
  const failures = [
    `apps/admin/tests/case-a.test.ts：锁定测试失败（批次 #1/1 (apps/admin)）：100% failed\nauth=${fakeBearer}\u0007`,
    `packages/core/tests/case-b.test.ts：锁定测试未核验（批次 #2/2 (packages/core), key=${fakeSk})`,
    '[批次 #3/3 (apps/ops)] 批次未核验（exit=1）',
    ...Array.from({ length: 15 }, (_, i) => `apps/admin/tests/extra-${i}.test.ts：锁定测试失败（extra ${i}）`),
  ]

  const diag = lockedTests.formatLockedTestsFailureDiagnostics(failures, {
    shard: '3/3',
    checkedFiles: 1133,
    maxAnnotations: 5,
    maxSummaryItems: 10,
  })

  assert.match(diag.summaryMarkdown, /3\/3/)
  assert.match(diag.summaryMarkdown, /1133/)
  assert.match(diag.summaryMarkdown, /apps\/admin\/tests\/case-a\.test\.ts/)
  assert.ok(diag.summaryMarkdown.includes('还有 8 项'), `摘要应体现截断剩余条数：${diag.summaryMarkdown}`)
  assert.equal(diag.summaryMarkdown.includes('fakeTestToken1234567890'), false, '摘要不得回显 Bearer/ghp 令牌')
  assert.equal(diag.summaryMarkdown.includes('fakeSecretKey1234567890'), false, '摘要不得回显 sk- 令牌')

  assert.equal(diag.annotations.length, 5, 'annotations 数量必须受 maxAnnotations 有界限制')
  assert.match(diag.annotations[0], /^::error file=apps\/admin\/tests\/case-a\.test\.ts::/)
  assert.equal(diag.annotations[0].includes('\n'), false, '单条注解不得含未转义换行')
  assert.equal(diag.annotations[0].includes('\u0007'), false, '注解不得含控制字符')
  assert.match(diag.annotations[0], /100%25/, '注解必须将 % 转义为 %25')
  assert.equal(diag.annotations[0].includes('fakeTestToken1234567890'), false, '注解不得泄漏令牌')
  assert.match(diag.annotations[1], /^::error file=packages\/core\/tests\/case-b\.test\.ts::/)
  assert.equal(diag.annotations[1].includes('fakeSecretKey1234567890'), false)
  assert.match(diag.annotations[2], /^::error::/)
})

test('runVerifyLockedTestsCli 失败时写入 GITHUB_STEP_SUMMARY 并输出 ::error 注解，成功时不写入失败摘要或错误注解', async () => {
  assert.equal(typeof lockedTests.runVerifyLockedTestsCli, 'function', 'verify-locked-tests.mjs 应导出 runVerifyLockedTestsCli')

  // 1) 失败用例
  const failRoot = makeTempDir('cli-fail')
  const failPkg = path.join(failRoot, 'packages', 'core')
  writeFile(path.join(failPkg, 'package.json'), JSON.stringify({ name: '@t/core', scripts: { test: 'vitest run' } }))
  const failRel = 'packages/core/tests/broken-check.test.ts'
  const failSrc = '// broken\n'
  writeFile(path.join(failRoot, failRel), failSrc)
  writeFile(
    path.join(failRoot, '.eng', 'test-locks', 'locks-fail.json'),
    JSON.stringify({ schema: 1, created_at: '2026-12-15T00:00:00.000Z', files: [{ path: failRel, sha256: sha256Of(failSrc) }] }, null, 2),
  )
  const fakeToken = ['AIza', 'FakeApiKeyExample1234567890'].join('')
  makeFakeVitest({
    pkgDir: failPkg,
    exitCode: 1,
    failRelSet: new Set(['tests/broken-check.test.ts']),
    failMsgByRel: { 'tests/broken-check.test.ts': `AssertionError: failure with ${fakeToken}` },
  })
  const failSummary = path.join(failRoot, 'step-summary.md')
  let failOut = ''
  let failErr = ''
  const prevConcurrency = process.env.ACCEPT_LOCKED_CONCURRENCY
  process.env.ACCEPT_LOCKED_CONCURRENCY = '1'
  let failExit = -1
  try {
    failExit = await lockedTests.runVerifyLockedTestsCli({
      argv: ['--skip-tools-node', '--shard', '1/1'],
      root: failRoot,
      env: { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: failSummary, ACCEPT_LOCKED_CONCURRENCY: '1' },
      writeStdout: (s) => {
        failOut += s
      },
      writeStderr: (s) => {
        failErr += s
      },
    })
  } finally {
    if (prevConcurrency === undefined) delete process.env.ACCEPT_LOCKED_CONCURRENCY
    else process.env.ACCEPT_LOCKED_CONCURRENCY = prevConcurrency
  }
  assert.equal(failExit, 1, `失败退出码应为 1，stdout=${failOut} stderr=${failErr}`)
  assert.match(failOut, /并发=1/, 'ACCEPT_LOCKED_CONCURRENCY=1 应生效于执行统计')
  assert.match(failOut, /^::error file=packages\/core\/tests\/broken-check\.test\.ts::/m, `应输出 file= 错误注解：${failOut}`)
  assert.equal(failOut.includes(fakeToken), false)
  const summaryText = fs.readFileSync(failSummary, 'utf8')
  assert.match(summaryText, /锁定测试执行核验失败/)
  assert.match(summaryText, /packages\/core\/tests\/broken-check\.test\.ts/)
  assert.equal(summaryText.includes(fakeToken), false)

  // 2) 通过用例
  const okRoot = makeTempDir('cli-pass')
  const okPkg = path.join(okRoot, 'packages', 'core')
  writeFile(path.join(okPkg, 'package.json'), JSON.stringify({ name: '@t/core', scripts: { test: 'vitest run' } }))
  const okRel = 'packages/core/tests/clean-check.test.ts'
  const okSrc = '// ok\n'
  writeFile(path.join(okRoot, okRel), okSrc)
  writeFile(
    path.join(okRoot, '.eng', 'test-locks', 'locks-ok.json'),
    JSON.stringify({ schema: 1, created_at: '2026-12-15T00:00:00.000Z', files: [{ path: okRel, sha256: sha256Of(okSrc) }] }, null, 2),
  )
  makeFakeVitest({ pkgDir: okPkg, exitCode: 0 })
  const okSummary = path.join(okRoot, 'step-summary.md')
  let okOut = ''
  let okErr = ''
  const okExit = await lockedTests.runVerifyLockedTestsCli({
    argv: ['--skip-tools-node', '--shard', '1/1'],
    root: okRoot,
    env: { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: okSummary, ACCEPT_LOCKED_CONCURRENCY: '1' },
    writeStdout: (s) => {
      okOut += s
    },
    writeStderr: (s) => {
      okErr += s
    },
  })
  assert.equal(okExit, 0, `通过退出码应为 0，stderr=${okErr}`)
  assert.equal(okOut.includes('::error'), false)
  assert.equal(fs.existsSync(okSummary), false)
})

test('CLI 入口参数校验保持 fail-closed（非法分片参数直接报错退出）', () => {
  const bad = spawnSync(process.execPath, [SCRIPT_PATH, '--shard', '0/3'], { cwd: ROOT, encoding: 'utf8' })
  assert.notEqual(bad.status, 0)
  assert.match(bad.stderr, /非法 --shard 参数|1 <= index <= total/)
})
