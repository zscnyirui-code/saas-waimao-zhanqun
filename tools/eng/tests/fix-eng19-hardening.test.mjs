// tools/eng/tests/fix-eng19-hardening.test.mjs
//
// FIX-ENG-19（ENG-19 交叉评审 H1 / H2 / M1 / M2 / L1 安全加固）独立验收测试（J2-03）。
// 实现者不得修改本文件。
// 依据：docs/engineering/reviews/ENG-19-cross-review.md 与 FIX-ENG-19 契约约定。
// 使用命名空间导入 / 动态导入，使尚未创建或尚未导出的模块在红灯阶段逐条用例清晰报错。

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import * as plan from '../github/plan.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

// ---------------------------------------------------------------- 公共辅助

function requirePlanFn(name) {
  const f =
    name === 'isPackageManagerConfigPath'
      ? plan.isPackageManagerConfigPath
      : name === 'hardenedClaimedPrProblems'
        ? plan.hardenedClaimedPrProblems
        : undefined
  assert.equal(typeof f, 'function', `tools/eng/github/plan.mjs 应导出函数 ${name}`)
  return f
}

async function loadMergeDiffFn() {
  const mod = await import('../github/merge-diff.mjs')
  assert.equal(typeof mod.resolvePrMergeDiff, 'function', 'tools/eng/github/merge-diff.mjs 应导出函数 resolvePrMergeDiff')
  return mod.resolvePrMergeDiff
}

async function loadVerifyLockedTestsFn() {
  const mod = await import('../../accept/verify-locked-tests.mjs')
  assert.equal(
    typeof mod.verifyLockedTestsExecuted,
    'function',
    'tools/accept/verify-locked-tests.mjs 应导出函数 verifyLockedTestsExecuted',
  )
  return mod.verifyLockedTestsExecuted
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function git(cwd, args) {
  return execFileSync('git', ['-c', 'user.name=Test Bot', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function writeRel(root, relPath, content) {
  const full = path.join(root, relPath)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content, 'utf8')
  return full
}

function sha256Of(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex')
}

const HEAD = 'claude/fix-eng19-head'
const OTHER = 'claude/fix-eng19-other'

const claim = (branch, agent = 'claude-session-1', extra = {}) => ({
  branch,
  agent,
  heartbeat_at: '2026-12-09T00:00:00.000Z',
  ...extra,
})

const basePrInput = (over = {}) => ({
  headRef: HEAD,
  title: '[FIX-A] 常规任务改动',
  prNumber: 101,
  author: 'member-login',
  sameRepo: true,
  permission: 'write',
  files: [{ path: 'packages/core/src/feature.ts', status: 'modified' }],
  lockedPaths: [],
  lockManifests: [],
  claims: { 'FIX-A': claim(HEAD, 'claude-impl') },
  stateTasks: { 'FIX-A': { status: 'in_progress' } },
  pulls: [],
  manualBy: null,
  owners: ['owner-login'],
  ...over,
})

const baseXrInput = (over = {}) =>
  basePrInput({
    title: '[XR-FIX-A] 交叉评审 FIX-A',
    files: [{ path: 'docs/engineering/reviews/FIX-A-cross-review.md', status: 'added' }],
    claims: {
      'XR-FIX-A': claim(HEAD, 'gemini-reviewer'),
      'FIX-A': claim(OTHER, 'claude-impl'),
    },
    stateTasks: {
      'XR-FIX-A': { status: 'in_progress' },
      'FIX-A': { status: 'passed' },
    },
    pulls: [{ number: 88, title: '[FIX-A] 实现', headRef: OTHER }],
    ...over,
  })

// ================================================================ H1：merge-tree 真实合并树与交叉合并拦截（3 条）

test('H1(a)：交叉合并历史（两个互不为祖先的共同祖先）→ resolvePrMergeDiff 返回 ok: false 且给出拒绝原因', async () => {
  const resolvePrMergeDiff = await loadMergeDiffFn()
  const dir = makeTempDir('fix-eng19-h1-crisscross-')
  try {
    git(dir, ['init', '-b', 'main'])
    // 共同基点 A
    writeRel(dir, 'tools/guard.mjs', 'export const guard = "v1"\n')
    writeRel(dir, 'notes.txt', 'base\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'A: base'])

    // 分支 b1：升级受保护文件 tools/guard.mjs -> v2
    git(dir, ['checkout', '-b', 'b1'])
    writeRel(dir, 'tools/guard.mjs', 'export const guard = "v2-hardened"\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'B1: harden guard'])

    // 分支 b2：从 A 改普通文件
    git(dir, ['checkout', 'main'])
    git(dir, ['checkout', '-b', 'b2'])
    writeRel(dir, 'other.txt', 'from-b2\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'B2: touch other'])

    // main 向前推进到 B1 并合并 B2（M1：guard 保持 v2）
    git(dir, ['checkout', 'main'])
    git(dir, ['merge', '--ff-only', 'b1'])
    git(dir, ['merge', '--no-edit', 'b2'])

    // pr 分支从 B2 合并 B1，但在合并提交中暗中把 tools/guard.mjs 回滚为 v1（M2）
    git(dir, ['checkout', '-b', 'pr', 'b2'])
    git(dir, ['merge', '--no-commit', '--no-ff', 'b1'])
    writeRel(dir, 'tools/guard.mjs', 'export const guard = "v1"\n')
    git(dir, ['add', 'tools/guard.mjs'])
    git(dir, ['commit', '-m', 'M2: criss-cross rollback guard'])
    // 再追加一个看似无害的提交
    writeRel(dir, 'notes.txt', 'harmless update\n')
    git(dir, ['add', 'notes.txt'])
    git(dir, ['commit', '-m', 'P: harmless note'])

    // 确认测试仓库确实构造出了 >= 2 个共同祖先
    const bases = git(dir, ['merge-base', '--all', 'main', 'pr']).split('\n').filter(Boolean)
    assert.ok(bases.length >= 2, `测试前置条件：应有 >= 2 个 merge-base，实际 ${bases.length}`)

    const res = await resolvePrMergeDiff({ cwd: dir, baseRef: 'main', headRef: 'pr' })
    assert.equal(res.ok, false, `交叉合并历史必须被拒绝，实际：${JSON.stringify(res)}`)
    assert.ok(Array.isArray(res.problems) && res.problems.length > 0, `应返回非空 problems：${JSON.stringify(res)}`)
    assert.deepEqual(res.files, [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('H1(b)：与基线存在合并冲突的 PR → resolvePrMergeDiff 返回 ok: false 且给出拒绝原因', async () => {
  const resolvePrMergeDiff = await loadMergeDiffFn()
  const dir = makeTempDir('fix-eng19-h1-conflict-')
  try {
    git(dir, ['init', '-b', 'main'])
    writeRel(dir, 'shared.txt', 'line1\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'base'])

    git(dir, ['checkout', '-b', 'pr'])
    writeRel(dir, 'shared.txt', 'pr-side-change\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'pr change'])

    git(dir, ['checkout', 'main'])
    writeRel(dir, 'shared.txt', 'main-side-change\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'main change'])

    const res = await resolvePrMergeDiff({ cwd: dir, baseRef: 'main', headRef: 'pr' })
    assert.equal(res.ok, false, `存在合并冲突的 PR 必须被拒绝，实际：${JSON.stringify(res)}`)
    assert.ok(Array.isArray(res.problems) && res.problems.length > 0, `应返回非空 problems：${JSON.stringify(res)}`)
    assert.deepEqual(res.files, [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('H1(c)：正常单 merge-base 无冲突提交 → resolvePrMergeDiff 返回 ok: true 且 files 包含真实改动路径', async () => {
  const resolvePrMergeDiff = await loadMergeDiffFn()
  const dir = makeTempDir('fix-eng19-h1-clean-')
  try {
    git(dir, ['init', '-b', 'main'])
    writeRel(dir, 'README.md', '# repo\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'base'])

    git(dir, ['checkout', '-b', 'pr'])
    writeRel(dir, 'packages/core/src/new-feature.ts', 'export const ok = true\n')
    writeRel(dir, 'README.md', '# repo updated\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'add feature'])

    // main 上并行推进一个无冲突文件
    git(dir, ['checkout', 'main'])
    writeRel(dir, 'docs/main-only.md', 'main doc\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '-m', 'main doc'])

    const res = await resolvePrMergeDiff({ cwd: dir, baseRef: 'main', headRef: 'pr' })
    assert.equal(res.ok, true, `正常无冲突提交应返回 ok: true，实际：${JSON.stringify(res)}`)
    assert.equal(typeof res.mergedTree, 'string')
    assert.match(res.mergedTree, /^[0-9a-f]{40}$/)
    assert.deepEqual(res.problems, [])
    const paths = res.files.map((f) => f.path).sort()
    assert.deepEqual(paths, ['README.md', 'packages/core/src/new-feature.ts'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ================================================================ H2 / L1：包管理器配置与 .env* 加固（3 条）

test('H2/L1(a)：isPackageManagerConfigPath 识别全部包管理器配置与 .envrc/.env-*，且不误报普通源码', () => {
  const isPackageManagerConfigPath = requirePlanFn('isPackageManagerConfigPath')

  const shouldMatch = [
    '.npmrc',
    'packages/a/.npmrc',
    'apps/admin/.NPMRC',
    'pnpm-workspace.yaml',
    'sub/pnpm-workspace.yaml',
    'pnpm-lock.yaml',
    'PNPM-LOCK.YAML',
    '.pnpmfile.cjs',
    '.pnpmfile.mjs',
    'packages/a/.pnpmfile.cjs',
    '.envrc',
    'apps/api/.ENVRC',
    '.env-local',
    'packages/db/.env-production',
  ]
  for (const p of shouldMatch) {
    assert.equal(isPackageManagerConfigPath(p), true, `应识别为受保护配置路径：${p}`)
  }

  const shouldNotMatch = [
    'packages/core/src/index.ts',
    'README.md',
    'docs/env-guide.md',
    'packages/core/src/npmrc-parser.ts',
    '',
  ]
  for (const p of shouldNotMatch) {
    assert.equal(isPackageManagerConfigPath(p), false, `不应误报普通路径：${p}`)
  }
})

test('H2/L1(b)：hardenedClaimedPrProblems 拦截包管理器配置与 .envrc/.env-* 改动，所有者贴 agents:manual 时放行', () => {
  const hardenedClaimedPrProblems = requirePlanFn('hardenedClaimedPrProblems')

  const guardedPaths = [
    '.npmrc',
    'packages/a/.npmrc',
    'pnpm-workspace.yaml',
    'pnpm-lock.yaml',
    '.pnpmfile.cjs',
    '.envrc',
    '.env-local',
  ]
  for (const p of guardedPaths) {
    const problems = hardenedClaimedPrProblems(
      basePrInput({
        files: [{ path: p, status: 'modified' }],
      }),
    )
    assert.ok(Array.isArray(problems) && problems.length > 0, `改动 ${p} 必须被拦截`)
    assert.ok(
      problems.some((msg) => msg.includes(p)),
      `拒绝理由应包含违规路径 ${p}，实际：${JSON.stringify(problems)}`,
    )
  }

  // 所有者有效 manualBy 放行
  const manualProblems = hardenedClaimedPrProblems(
    basePrInput({
      files: [
        { path: '.npmrc', status: 'modified' },
        { path: 'pnpm-lock.yaml', status: 'modified' },
      ],
      manualBy: 'owner-login',
      owners: ['owner-login'],
    }),
  )
  assert.deepEqual(manualProblems, [])
})

test('H2/L1(c)：.github/CODEOWNERS 已包含包管理器配置与 .envrc', () => {
  const codeownersPath = path.join(ROOT, '.github', 'CODEOWNERS')
  const raw = fs.readFileSync(codeownersPath, 'utf8')
  const activeLines = raw
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))

  const requiredPatterns = ['.npmrc', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', '.pnpmfile.cjs', '.envrc']
  for (const pat of requiredPatterns) {
    assert.ok(
      activeLines.some((line) => line.includes(pat)),
      `.github/CODEOWNERS 有效规则中应包含 ${pat}`,
    )
  }
})

// ================================================================ M1：锁定测试直接执行校验（3 条）

test('M1(a)：verifyLockedTestsExecuted 对临时清单中真实通过的 .test.mjs 返回 ok: true 且记录 executedFiles', async () => {
  const verifyLockedTestsExecuted = await loadVerifyLockedTestsFn()
  const tmpDir = makeTempDir('fix-eng19-m1-pass-')
  try {
    const testRel = 'tests/pass.test.mjs'
    const testContent = [
      "import assert from 'node:assert/strict'",
      "import test from 'node:test'",
      "test('smoke pass', () => { assert.equal(1 + 1, 2) })",
      '',
    ].join('\n')
    writeRel(tmpDir, testRel, testContent)

    const lockPath = writeRel(
      tmpDir,
      '.eng/test-locks/locks-tmp-pass.json',
      JSON.stringify(
        {
          schema: 1,
          created_at: '2026-12-09T00:00:00.000Z',
          files: [{ path: testRel, sha256: sha256Of(testContent) }],
        },
        null,
        2,
      ),
    )

    const res = await verifyLockedTestsExecuted({ root: tmpDir, lockFiles: [lockPath] })
    assert.equal(res.ok, true, `真实通过的锁定测试应返回 ok: true，实际：${JSON.stringify(res)}`)
    assert.equal(res.checkedFiles, 1)
    assert.ok(
      Array.isArray(res.executedFiles) && res.executedFiles.includes(testRel),
      `executedFiles 应包含 ${testRel}，实际：${JSON.stringify(res.executedFiles)}`,
    )
    assert.deepEqual(res.failures, [])
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('M1(b)：verifyLockedTestsExecuted 对临时清单中会失败的 .test.mjs 返回 ok: false 并在 failures 中列出路径', async () => {
  const verifyLockedTestsExecuted = await loadVerifyLockedTestsFn()
  const tmpDir = makeTempDir('fix-eng19-m1-fail-')
  try {
    const testRel = 'tests/fail.test.mjs'
    const testContent = [
      "import assert from 'node:assert/strict'",
      "import test from 'node:test'",
      "test('intentional fail', () => { assert.equal(1, 2) })",
      '',
    ].join('\n')
    writeRel(tmpDir, testRel, testContent)

    const lockPath = writeRel(
      tmpDir,
      '.eng/test-locks/locks-tmp-fail.json',
      JSON.stringify(
        {
          schema: 1,
          created_at: '2026-12-09T00:00:00.000Z',
          files: [{ path: testRel, sha256: sha256Of(testContent) }],
        },
        null,
        2,
      ),
    )

    const res = await verifyLockedTestsExecuted({ root: tmpDir, lockFiles: [lockPath] })
    assert.equal(res.ok, false, `失败的锁定测试必须返回 ok: false，实际：${JSON.stringify(res)}`)
    assert.ok(
      Array.isArray(res.failures) && res.failures.some((f) => f.includes(testRel)),
      `failures 应包含 ${testRel}，实际：${JSON.stringify(res.failures)}`,
    )
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('M1(c)：tools/accept/run.mjs 已注册 verify-locked-tests 必过步骤', () => {
  const runMjs = fs.readFileSync(path.join(ROOT, 'tools', 'accept', 'run.mjs'), 'utf8')
  const codeLines = runMjs
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('//'))
  const stepLine = codeLines.find((l) => l.includes('verify-locked-tests'))
  assert.ok(stepLine, 'tools/accept/run.mjs 应在代码行中注册 verify-locked-tests 步骤')
  assert.match(stepLine, /required:\s*true/, `verify-locked-tests 步骤必须标记为 required: true：${stepLine}`)
})

// ================================================================ M2：XR PR 路径白名单、任务状态与同 agent 自审拦截（5 条）

test('M2(a)：XR PR 夹带业务源码 packages/core/src/x.ts 被拒', () => {
  const hardenedClaimedPrProblems = requirePlanFn('hardenedClaimedPrProblems')
  const problems = hardenedClaimedPrProblems(
    baseXrInput({
      files: [
        { path: 'docs/engineering/reviews/FIX-A-cross-review.md', status: 'added' },
        { path: 'packages/core/src/x.ts', status: 'modified' },
      ],
    }),
  )
  assert.ok(problems.length > 0, 'XR PR 夹带业务源码应被拒绝')
  assert.ok(
    problems.some((m) => m.includes('packages/core/src/x.ts')),
    `拒绝理由应包含违规路径 packages/core/src/x.ts，实际：${JSON.stringify(problems)}`,
  )
})

test('M2(b)：XR PR 改了其他任务的评审报告 docs/engineering/reviews/OTHER-cross-review.md 被拒', () => {
  const hardenedClaimedPrProblems = requirePlanFn('hardenedClaimedPrProblems')
  const otherReport = 'docs/engineering/reviews/OTHER-cross-review.md'
  const problems = hardenedClaimedPrProblems(
    baseXrInput({
      files: [
        { path: 'docs/engineering/reviews/FIX-A-cross-review.md', status: 'added' },
        { path: otherReport, status: 'modified' },
      ],
    }),
  )
  assert.ok(problems.length > 0, 'XR PR 修改其他任务评审报告应被拒绝')
  assert.ok(
    problems.some((m) => m.includes(otherReport)),
    `拒绝理由应包含违规路径 ${otherReport}，实际：${JSON.stringify(problems)}`,
  )
})

test('M2(c)：XR PR 仅改对应评审报告与 .eng/state.json、DEVELOPMENT.html 通过', () => {
  const hardenedClaimedPrProblems = requirePlanFn('hardenedClaimedPrProblems')
  const problems = hardenedClaimedPrProblems(
    baseXrInput({
      files: [
        { path: 'docs/engineering/reviews/FIX-A-cross-review.md', status: 'added' },
        { path: '.eng/state.json', status: 'modified' },
        { path: 'DEVELOPMENT.html', status: 'modified' },
      ],
    }),
  )
  assert.deepEqual(problems, [], `合规 XR PR 应通过，实际：${JSON.stringify(problems)}`)
})

test('M2(d)：标题编号不在 stateTasks 中或状态为 completed 被拒', () => {
  const hardenedClaimedPrProblems = requirePlanFn('hardenedClaimedPrProblems')

  // 不在 stateTasks 中
  const missingProblems = hardenedClaimedPrProblems(
    basePrInput({
      title: '[GHOST-99] 虚构编号',
      claims: { 'GHOST-99': claim(HEAD, 'claude-impl') },
      stateTasks: { 'FIX-A': { status: 'in_progress' } },
    }),
  )
  assert.ok(missingProblems.length > 0, '不在 stateTasks 中的任务编号应被拒绝')
  assert.ok(
    missingProblems.some((m) => m.includes('GHOST-99')),
    `拒绝理由应包含 GHOST-99，实际：${JSON.stringify(missingProblems)}`,
  )

  // 状态为 completed
  const completedProblems = hardenedClaimedPrProblems(
    basePrInput({
      title: '[FIX-A] 已完成任务',
      claims: { 'FIX-A': claim(HEAD, 'claude-impl') },
      stateTasks: { 'FIX-A': { status: 'completed' } },
    }),
  )
  assert.ok(completedProblems.length > 0, '已 completed 的任务编号应被拒绝')
  assert.ok(
    completedProblems.some((m) => m.includes('FIX-A')),
    `拒绝理由应包含 FIX-A，实际：${JSON.stringify(completedProblems)}`,
  )
})

test('M2(e)：同 agent 换分支自审（claims[orig].agent === claims[xr].agent）被拒', () => {
  const hardenedClaimedPrProblems = requirePlanFn('hardenedClaimedPrProblems')
  const problems = hardenedClaimedPrProblems(
    baseXrInput({
      claims: {
        'XR-FIX-A': claim(HEAD, 'claude-same-actor'),
        'FIX-A': claim(OTHER, 'claude-same-actor'),
      },
    }),
  )
  assert.ok(problems.length > 0, '同 agent 换分支自审应被拒绝')
  assert.ok(
    problems.some((m) => m.includes('XR-FIX-A')),
    `拒绝理由应包含 XR-FIX-A，实际：${JSON.stringify(problems)}`,
  )
})
