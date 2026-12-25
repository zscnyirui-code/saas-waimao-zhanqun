#!/usr/bin/env node
// M1（FIX-ENG-19）：逐文件核验 .eng/test-locks/*.json 中全部锁定测试均被真实执行且通过，
// 直接调用根目录 node --test / vitest run，绕过子包 package.json 的 scripts.test，防止改脚本或排除配置让锁定测试假绿。

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const DEFAULT_VITEST_BATCH_SIZE = 30
const DEFAULT_CONCURRENCY = 2
const MAX_CONCURRENCY = 4
export const DEFAULT_VITEST_BATCH_TIMEOUT_MS = 25 * 60_000

function resolveConcurrency(override) {
  const raw = override ?? process.env.ACCEPT_LOCKED_CONCURRENCY
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 1) return DEFAULT_CONCURRENCY
  return Math.min(MAX_CONCURRENCY, Math.floor(n))
}

export function collectLockedTestPaths(root, lockFiles) {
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

function appendTail(prev, chunk, maxChars = 4096) {
  const next = prev + (typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
  return next.length > maxChars ? next.slice(-maxChars) : next
}

function compactSnippet(text, maxLen = 220) {
  const cleaned = String(text ?? '')
    .split(/[\r\n]+/)
    .map((line) => line.replace(/\t+/g, ' ').trim())
    .filter(Boolean)
    .join(' | ')
  if (!cleaned) return ''
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 3)}...` : cleaned
}

function extractFailedAssertionHint(tr) {
  const assertions = Array.isArray(tr?.assertionResults) ? tr.assertionResults : []
  const failed =
    assertions.find((a) => a?.status === 'failed') ??
    assertions.find((a) => a?.status !== 'passed' && a?.status !== 'pending' && a?.status !== 'skipped')
  const name = compactSnippet(failed?.fullName || failed?.title || '', 110)
  const rawMsg = (Array.isArray(failed?.failureMessages) ? failed.failureMessages[0] : '') || tr?.message || ''
  const firstMsgLine = String(rawMsg).split(/[\r\n]+/).find((line) => line.trim()) ?? ''
  const msg = compactSnippet(firstMsgLine, 140)
  if (name && msg) return ` [${name}: ${msg}]`
  if (name) return ` [${name}]`
  if (msg) return ` [${msg}]`
  return ''
}

function spawnVitestAsync(bin, args, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    let settled = false
    let timedOut = false
    let exitCode = null
    let spawnErr = null
    let killTimer = null
    let stdoutTail = ''
    let stderrTail = ''

    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    // 必须排空输出流防止子进程阻塞在 pipe 缓冲区，仅保留尾部排障片段
    child.stdout?.on('data', (chunk) => {
      stdoutTail = appendTail(stdoutTail, chunk)
    })
    child.stderr?.on('data', (chunk) => {
      stderrTail = appendTail(stderrTail, chunk)
    })

    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      resolve({ status: exitCode, timedOut, error: spawnErr, stdoutTail, stderrTail })
    }

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill('SIGTERM')
      } catch {}
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {}
      }, 5000)
      killTimer.unref?.()
    }, timeoutMs)
    timer.unref?.()

    child.on('error', (err) => {
      spawnErr = err
      finish()
    })
    child.on('close', (code) => {
      exitCode = code
      finish()
    })
  })
}

async function runVitestGroupAsync(
  root,
  pkgDir,
  relPaths,
  { batchIndex = 0, totalBatches = 1, timeoutMs = DEFAULT_VITEST_BATCH_TIMEOUT_MS } = {},
) {
  const t0 = Date.now()
  const pkgRel = path.relative(root, pkgDir).split(path.sep).join('/') || '.'
  const batchTag = `批次 #${batchIndex + 1}/${totalBatches} (${pkgRel})`
  const vitestBin = path.join(root, 'node_modules', '.bin', 'vitest')
  const pkgVitestBin = path.join(pkgDir, 'node_modules', '.bin', 'vitest')
  const bin = fs.existsSync(pkgVitestBin) ? pkgVitestBin : vitestBin
  const relToPkg = relPaths.map((rp) => path.relative(pkgDir, path.join(root, rp)))
  const outFile = path.join(os.tmpdir(), `vitest-locked-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`)
  const r = await spawnVitestAsync(bin, ['run', '--reporter=json', `--outputFile=${outFile}`, ...relToPkg], {
    cwd: pkgDir,
    env: safePkgTestEnv(pkgDir),
    timeoutMs,
  })
  const ms = Date.now() - t0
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

  const outputTail = compactSnippet(r.stderrTail || r.stdoutTail, 240)
  if (r.timedOut || r.error || !report || !Array.isArray(report.testResults)) {
    const reason = r.timedOut
      ? 'timeout'
      : r.error
        ? (r.error.code ?? r.error.message ?? 'spawn_error')
        : !report
          ? '报告缺失或无法解析'
          : '报告缺少 testResults'
    for (const rp of relPaths) {
      failures.push(`${rp}：锁定测试未核验（${batchTag}, exit=${r.status}, ${reason}）`)
    }
    const tailPart = outputTail ? `, tail=${outputTail}` : ''
    failures.push(`[${batchTag}] 批次未核验（exit=${r.status}, ${reason}, 耗时 ${(ms / 1000).toFixed(1)}s${tailPart}）`)
    return { executed, failures, pkgRel, count: relPaths.length, ms }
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
    if (!tr) {
      failures.push(`${rp}：锁定测试未被执行（${batchTag}, exit=${r.status}, status=missing）`)
    } else if (tr.status !== 'passed' || passedAsserts <= 0) {
      const hint = extractFailedAssertionHint(tr)
      failures.push(`${rp}：锁定测试失败（${batchTag}, status=${tr.status}, passed=${passedAsserts}${hint}）`)
    } else {
      executed.push(rp)
    }
  }
  if (r.status !== 0 && failures.length === 0) {
    const tailPart = outputTail ? `, tail=${outputTail}` : ''
    failures.push(`[${batchTag}] vitest 进程非零退出（exit=${r.status}, 耗时 ${(ms / 1000).toFixed(1)}s${tailPart}）`)
  }
  return { executed, failures, pkgRel, count: relPaths.length, ms }
}

function buildVitestBatches(vitestByPkg, batchSize = DEFAULT_VITEST_BATCH_SIZE) {
  const batches = []
  for (const [pkgDir, group] of vitestByPkg) {
    for (let i = 0; i < group.length; i += batchSize) {
      batches.push({
        index: batches.length,
        pkgDir,
        relPaths: group.slice(i, i + batchSize),
      })
    }
  }
  return batches
}

async function runVitestBatchesConcurrently(root, batches, concurrency, batchTimeoutMs) {
  if (batches.length === 0) return []
  const results = new Array(batches.length)
  // LPT 调度：大包/大 batch 先启动，缩短尾延迟
  const queue = [...batches].sort((a, b) => b.relPaths.length - a.relPaths.length || a.index - b.index)
  const workerCount = Math.min(concurrency, queue.length)
  const timeoutOpt = Number.isFinite(batchTimeoutMs) && batchTimeoutMs > 0 ? { timeoutMs: batchTimeoutMs } : {}
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (queue.length > 0) {
        const batch = queue.shift()
        if (!batch) break
        results[batch.index] = await runVitestGroupAsync(root, batch.pkgDir, batch.relPaths, {
          batchIndex: batch.index,
          totalBatches: batches.length,
          ...timeoutOpt,
        })
      }
    }),
  )
  return results
}

/**
 * 逐文件直接执行并校验锁定清单中的所有测试文件。
 * - skipToolsNodeTests=true（全仓 run.mjs 已直接通过 node --test 执行 tools/eng/tests 与 tools/accept/tests 时）：
 *   仍校验 tools/ 下的锁定 .test.mjs 真实存在且位于受保护目录内，避免重复跑 140s；所有 packages/ 与 apps/ 的锁定测试一律绕过子包 scripts.test 直接用 vitest 执行。
 * - 大包（>30 文件）自动分片并以有界并发（默认 2）执行，避免单批超时与单进程内存膨胀。
 */
export function parseShardSpec(spec) {
  const raw = String(spec ?? '').trim()
  const m = /^(\d+)\/(\d+)$/.exec(raw)
  if (!m) throw new Error(`非法 --shard 参数：${raw}（格式必须为 <index>/<total>，如 1/3）`)
  const shardIndex = Number.parseInt(m[1], 10)
  const shardTotal = Number.parseInt(m[2], 10)
  if (!Number.isSafeInteger(shardIndex) || !Number.isSafeInteger(shardTotal) || shardTotal < 1 || shardIndex < 1 || shardIndex > shardTotal) {
    throw new Error(`非法 --shard 范围：${raw}（须满足 1 <= index <= total）`)
  }
  return { shardIndex, shardTotal }
}

export async function verifyLockedTestsExecuted({
  root = DEFAULT_ROOT,
  lockFiles,
  skipToolsNodeTests = false,
  concurrency,
  batchSize = DEFAULT_VITEST_BATCH_SIZE,
  batchTimeoutMs,
  shardIndex = 1,
  shardTotal = 1,
} = {}) {
  if (!Number.isSafeInteger(shardIndex) || !Number.isSafeInteger(shardTotal) || shardTotal < 1 || shardIndex < 1 || shardIndex > shardTotal) {
    throw new Error(`非法分片参数：${shardIndex}/${shardTotal}`)
  }
  const startedAt = Date.now()
  const defaultLockDir = path.join(root, '.eng', 'test-locks')
  if (lockFiles === undefined && !fs.existsSync(defaultLockDir)) {
    return { ok: true, checkedFiles: 0, executedFiles: [], failures: [], stats: { ms: 0, batches: 0, concurrency: 1, shard: `${shardIndex}/${shardTotal}`, byPackage: [] } }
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
        if (shardIndex === 1) executedFiles.push(rel)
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

  const shardedNodeTests = shardTotal > 1 ? nodeTests.filter((_, idx) => idx % shardTotal === shardIndex - 1) : nodeTests
  const nodeRes = runNodeTestBatch(root, shardedNodeTests)
  executedFiles.push(...nodeRes.executed)
  failures.push(...nodeRes.failures)

  const effectiveConcurrency = resolveConcurrency(concurrency)
  const allBatches = buildVitestBatches(vitestByPkg, batchSize)
  const batches =
    shardTotal > 1
      ? allBatches.filter((_, idx) => idx % shardTotal === shardIndex - 1).map((b, i) => ({ ...b, index: i }))
      : allBatches
  const batchResults = await runVitestBatchesConcurrently(root, batches, effectiveConcurrency, batchTimeoutMs)
  const byPkgMs = new Map()
  for (const res of batchResults) {
    executedFiles.push(...res.executed)
    failures.push(...res.failures)
    const prev = byPkgMs.get(res.pkgRel) ?? { pkg: res.pkgRel, files: 0, batches: 0, ms: 0 }
    prev.files += res.count
    prev.batches += 1
    prev.ms += res.ms
    byPkgMs.set(res.pkgRel, prev)
  }

  return {
    ok: failures.length === 0 && files.length > 0,
    checkedFiles: files.length,
    executedFiles,
    failures,
    stats: {
      ms: Date.now() - startedAt,
      batches: batches.length,
      totalBatches: allBatches.length,
      concurrency: effectiveConcurrency,
      shard: `${shardIndex}/${shardTotal}`,
      byPackage: [...byPkgMs.values()].sort((a, b) => b.ms - a.ms),
    },
  }
}

const FAILURE_SECRET_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bgh[pousr]_[A-Za-z0-9_]{12,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{16,}/g,
  /\bsk-[A-Za-z0-9_-]{12,}/g,
  /\bAIza[A-Za-z0-9_-]{16,}/g,
  /\bfigd_[A-Za-z0-9_-]{12,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
]

function sanitizeDiagnosticText(input) {
  let out = String(input ?? '')
  for (const re of FAILURE_SECRET_PATTERNS) {
    out = out.replace(re, '[REDACTED]')
  }
  let cleaned = ''
  for (const ch of out) {
    const code = ch.codePointAt(0) ?? 0
    if ((code >= 0x00 && code <= 0x1f && code !== 0x0a && code !== 0x0d) || (code >= 0x7f && code <= 0x9f)) {
      cleaned += ' '
    } else {
      cleaned += ch
    }
  }
  return cleaned.trim()
}

function escapeWorkflowData(text) {
  return String(text ?? '')
    .replaceAll('%', '%25')
    .replaceAll('\r', '%0D')
    .replaceAll('\n', '%0A')
}

function escapeWorkflowProp(text) {
  return escapeWorkflowData(text).replaceAll(':', '%3A').replaceAll(',', '%2C')
}

const FAILURE_PATH_RE = /^([A-Za-z0-9._/-]+\.(?:test|spec)\.[cm]?[jt]sx?)：([\s\S]*)$/

export function formatLockedTestsFailureDiagnostics(
  failures,
  { shard = '1/1', checkedFiles = 0, maxAnnotations = 10, maxSummaryItems = 30 } = {},
) {
  const list = Array.isArray(failures) ? failures : []
  const sanitized = list.map((item) => sanitizeDiagnosticText(item))
  const summarySlice = sanitized.slice(0, Math.max(1, maxSummaryItems))
  const lines = [
    `### 锁定测试执行核验失败（分片 ${sanitizeDiagnosticText(shard)}）`,
    '',
    `- 核验锁定文件数：${Number(checkedFiles) || 0}`,
    `- 失败条目数：${list.length}`,
    '',
    ...summarySlice.map((entry) => `- \`${entry.replaceAll('`', "'").replace(/\r?\n+/g, ' ').slice(0, 500)}\``),
  ]
  if (list.length > summarySlice.length) {
    lines.push('', `- …… 还有 ${list.length - summarySlice.length} 项未展示（完整列表见步骤 stderr 日志）`)
  }
  const annotations = []
  const cap = Math.max(0, maxAnnotations)
  for (const entry of sanitized.slice(0, cap)) {
    const matched = FAILURE_PATH_RE.exec(entry)
    const file = matched?.[1]
    const validRel = Boolean(file && !file.startsWith('/') && !file.includes('..'))
    if (validRel && matched) {
      const msg = (matched[2] || entry).slice(0, 600)
      annotations.push(`::error file=${escapeWorkflowProp(file)}::${escapeWorkflowData(msg)}`)
    } else {
      annotations.push(`::error::${escapeWorkflowData(entry.slice(0, 600))}`)
    }
  }
  return {
    summaryMarkdown: `${lines.join('\n')}\n`,
    annotations,
  }
}

export async function runVerifyLockedTestsCli({
  argv = process.argv.slice(2),
  root = DEFAULT_ROOT,
  env = process.env,
  writeStdout = (s) => process.stdout.write(s),
  writeStderr = (s) => process.stderr.write(s),
} = {}) {
  const skipToolsNodeTests = argv.includes('--skip-tools-node')
  const shardFlagIdx = argv.indexOf('--shard')
  const shardOpt = shardFlagIdx >= 0 ? parseShardSpec(argv[shardFlagIdx + 1]) : { shardIndex: 1, shardTotal: 1 }
  const res = await verifyLockedTestsExecuted({
    root,
    skipToolsNodeTests,
    concurrency: env.ACCEPT_LOCKED_CONCURRENCY,
    ...shardOpt,
  })
  const s = res.stats
  if (s && s.batches > 0) {
    const top = s.byPackage
      .slice(0, 5)
      .map((p) => `${p.pkg}:${(p.ms / 1000).toFixed(1)}s(${p.files}f/${p.batches}b)`)
      .join(', ')
    writeStdout(
      `锁定测试分片统计（分片 ${s.shard}）：总耗时 ${(s.ms / 1000).toFixed(1)}s，并发=${s.concurrency}，批数=${s.batches}/${s.totalBatches}${top ? `，最慢包=[${top}]` : ''}\n`,
    )
  }
  if (!res.ok) {
    writeStderr(`锁定测试执行核验失败（分片 ${shardOpt.shardIndex}/${shardOpt.shardTotal}，检查 ${res.checkedFiles} 个文件，失败 ${res.failures.length} 项）：\n`)
    for (const f of res.failures) writeStderr(`  ✗ ${f}\n`)
    const diag = formatLockedTestsFailureDiagnostics(res.failures, {
      shard: `${shardOpt.shardIndex}/${shardOpt.shardTotal}`,
      checkedFiles: res.checkedFiles,
    })
    const summaryPath = typeof env.GITHUB_STEP_SUMMARY === 'string' ? env.GITHUB_STEP_SUMMARY.trim() : ''
    if (summaryPath) {
      fs.appendFileSync(summaryPath, diag.summaryMarkdown, 'utf8')
    }
    if (env.GITHUB_ACTIONS === 'true') {
      for (const ann of diag.annotations) writeStdout(`${ann}\n`)
    }
    return 1
  }
  writeStdout(
    `锁定测试执行核验通过（分片 ${shardOpt.shardIndex}/${shardOpt.shardTotal}）：本分片共 ${res.executedFiles.length} 个（全仓 ${res.checkedFiles} 个）锁定测试文件全部真实执行并通过\n`,
  )
  return 0
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const code = await runVerifyLockedTestsCli()
  if (code !== 0) process.exit(code)
}
