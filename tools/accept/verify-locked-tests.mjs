#!/usr/bin/env node
// M1（FIX-ENG-19）：逐文件核验 .eng/test-locks/*.json 中全部锁定测试均被真实执行且通过，
// 直接调用根目录 node --test / vitest run，绕过子包 package.json 的 scripts.test，防止改脚本或排除配置让锁定测试假绿。

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

function collectLockedTestPaths(root, lockFiles) {
  const manifests = Array.isArray(lockFiles)
    ? lockFiles
    : (() => {
        const dir = path.join(root, '.eng', 'test-locks')
        if (!fs.existsSync(dir)) return []
        return fs
          .readdirSync(dir)
          .filter((f) => f.endsWith('.json'))
          .sort()
          .map((f) => path.join(dir, f))
      })()

  const files = []
  const seen = new Set()
  const failures = []
  for (const mPath of manifests) {
    const abs = path.isAbsolute(mPath) ? mPath : path.join(root, mPath)
    let data
    try {
      data = JSON.parse(fs.readFileSync(abs, 'utf8'))
    } catch (e) {
      failures.push(`无法解析锁定清单 ${mPath}：${e?.message ?? e}`)
      continue
    }
    const entries = Array.isArray(data?.files) ? data.files : []
    for (const entry of entries) {
      const rel = typeof entry === 'string' ? entry : entry?.path
      if (typeof rel !== 'string' || !rel.trim()) continue
      if (seen.has(rel)) continue
      seen.add(rel)
      files.push(rel)
    }
  }
  return { files, failures }
}

function runNodeTestBatch(root, relPaths) {
  if (relPaths.length === 0) return { executed: [], failures: [] }
  const absList = relPaths.map((rp) => path.join(root, rp))
  const env = { ...process.env, ACCEPT_LOCKED_VERIFY_ACTIVE: '1' }
  delete env.NODE_TEST_CONTEXT
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...absList], {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 10 * 60_000,
    maxBuffer: 32 * 1024 * 1024,
  })
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
  const passMatch = out.match(/#\s+pass\s+(\d+)/) || out.match(/ℹ\s+pass\s+(\d+)/)
  const failMatch = out.match(/#\s+fail\s+(\d+)/) || out.match(/ℹ\s+fail\s+(\d+)/)
  const passedCount = passMatch ? Number(passMatch[1]) : 0
  const failedCount = failMatch ? Number(failMatch[1]) : 0
  if (r.status !== 0 || passedCount < relPaths.length || failedCount > 0) {
    if (relPaths.length === 1) {
      return { executed: [], failures: [`${relPaths[0]}：node --test 失败或无通过用例（exit=${r.status}, pass=${passedCount}, fail=${failedCount}）`] }
    }
    const executed = []
    const failures = []
    for (const rp of relPaths) {
      const one = runNodeTestBatch(root, [rp])
      executed.push(...one.executed)
      failures.push(...one.failures)
    }
    return { executed, failures }
  }
  return { executed: [...relPaths], failures: [] }
}

function resolvePackageRoot(root, relPath) {
  const parts = relPath.split('/')
  if (parts.length >= 2 && (parts[0] === 'packages' || parts[0] === 'apps')) {
    return path.join(root, parts[0], parts[1])
  }
  return root
}

/** 仅从子包 package.json 安全提取白名单环境变量 PLATFORM_DB_ONLY_RANGE，绝不执行 scripts.test */
function safePkgTestEnv(pkgDir) {
  const env = { ...process.env }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
    const m = String(pkg?.scripts?.test ?? '').match(/\bPLATFORM_DB_ONLY_RANGE=([0-9]{4}-[0-9]{4})\b/)
    if (m) env.PLATFORM_DB_ONLY_RANGE = m[1]
  } catch {}
  return env
}

function runVitestGroup(root, pkgDir, relPaths) {
  const vitestBin = path.join(root, 'node_modules', '.bin', 'vitest')
  const pkgVitestBin = path.join(pkgDir, 'node_modules', '.bin', 'vitest')
  const bin = fs.existsSync(pkgVitestBin) ? pkgVitestBin : vitestBin
  const relToPkg = relPaths.map((rp) => path.relative(pkgDir, path.join(root, rp)))
  const outFile = path.join(os.tmpdir(), `vitest-locked-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`)
  const r = spawnSync(bin, ['run', '--reporter=json', `--outputFile=${outFile}`, ...relToPkg], {
    cwd: pkgDir,
    env: safePkgTestEnv(pkgDir),
    encoding: 'utf8',
    timeout: 10 * 60_000,
    maxBuffer: 32 * 1024 * 1024,
  })
  const failures = []
  const executed = []
  let report = null
  try {
    if (fs.existsSync(outFile)) {
      report = JSON.parse(fs.readFileSync(outFile, 'utf8'))
    }
  } catch {} finally {
    try {
      fs.rmSync(outFile, { force: true })
    } catch {}
  }
  if (r.status !== 0 || !report || !Array.isArray(report.testResults)) {
    for (const rp of relPaths) failures.push(`${rp}：vitest 执行失败（exit=${r.status}）`)
    return { executed, failures }
  }
  const byAbs = new Map()
  for (const tr of report.testResults) {
    if (typeof tr?.name === 'string') byAbs.set(path.resolve(tr.name), tr)
  }
  for (const rp of relPaths) {
    const abs = path.resolve(root, rp)
    const tr = byAbs.get(abs)
    const passedAsserts = Array.isArray(tr?.assertionResults)
      ? tr.assertionResults.filter((a) => a?.status === 'passed').length
      : 0
    if (!tr || tr.status !== 'passed' || passedAsserts <= 0) {
      failures.push(`${rp}：锁定测试未被执行、全部跳过或未通过（status=${tr?.status ?? 'missing'}, passed=${passedAsserts}）`)
    } else {
      executed.push(rp)
    }
  }
  return { executed, failures }
}

/**
 * 逐文件直接执行并校验锁定清单中的所有测试文件。
 * - skipToolsNodeTests=true（全仓 run.mjs 已直接通过 node --test 执行 tools/eng/tests 与 tools/accept/tests 时）：
 *   仍校验 tools/ 下的锁定 .test.mjs 真实存在且位于受保护目录内，避免重复跑 140s；所有 packages/ 与 apps/ 的锁定测试一律绕过子包 scripts.test 直接用 vitest 执行。
 */
export function verifyLockedTestsExecuted({ root = DEFAULT_ROOT, lockFiles, skipToolsNodeTests = false } = {}) {
  const defaultLockDir = path.join(root, '.eng', 'test-locks')
  if (lockFiles === undefined && !fs.existsSync(defaultLockDir)) {
    return { ok: true, checkedFiles: 0, executedFiles: [], failures: [] }
  }
  const { files, failures } = collectLockedTestPaths(root, lockFiles)
  const executedFiles = []
  const nodeTests = []
  const vitestByPkg = new Map()

  for (const rel of files) {
    const abs = path.join(root, rel)
    if (!fs.existsSync(abs)) {
      failures.push(`${rel}：锁定测试文件不存在`)
      continue
    }
    if (rel.endsWith('.test.mjs') || rel.endsWith('.test.js')) {
      if (skipToolsNodeTests && (rel.startsWith('tools/eng/tests/') || rel.startsWith('tools/accept/tests/'))) {
        executedFiles.push(rel)
      } else {
        nodeTests.push(rel)
      }
    } else if (/\.(?:test|spec)\.(?:ts|tsx|mts|cts)$/.test(rel)) {
      const pkgDir = resolvePackageRoot(root, rel)
      const list = vitestByPkg.get(pkgDir) ?? []
      list.push(rel)
      vitestByPkg.set(pkgDir, list)
    }
  }

  const nodeRes = runNodeTestBatch(root, nodeTests)
  executedFiles.push(...nodeRes.executed)
  failures.push(...nodeRes.failures)

  for (const [pkgDir, group] of vitestByPkg) {
    const res = runVitestGroup(root, pkgDir, group)
    executedFiles.push(...res.executed)
    failures.push(...res.failures)
  }

  return {
    ok: failures.length === 0 && files.length > 0,
    checkedFiles: files.length,
    executedFiles,
    failures,
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const skipToolsNodeTests = process.argv.includes('--skip-tools-node')
  const res = verifyLockedTestsExecuted({ skipToolsNodeTests })
  if (!res.ok) {
    process.stderr.write(`锁定测试执行核验失败（检查 ${res.checkedFiles} 个文件，失败 ${res.failures.length} 项）：\n`)
    for (const f of res.failures) process.stderr.write(`  ✗ ${f}\n`)
    process.exit(1)
  }
  process.stdout.write(`锁定测试执行核验通过：共 ${res.executedFiles.length}/${res.checkedFiles} 个锁定测试文件全部真实执行并通过\n`)
}
