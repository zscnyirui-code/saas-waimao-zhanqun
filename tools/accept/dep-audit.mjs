#!/usr/bin/env node
// 依赖漏洞扫描：拿锁文件里的依赖去查已公开的安全通告（pnpm audit）。
//   node tools/accept/dep-audit.mjs [--json] [--level high|moderate|low|critical]
// 要联网访问 registry.npmjs.org。连不上时不算通过，也不算失败：退出码 3，报告里写明“没有验证”。
// 退出码：0 没有达到门槛的通告；5 有；3 没能完成扫描；2 用法错误。
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const args = process.argv.slice(2)
const LEVELS = ['low', 'moderate', 'high', 'critical']
const li = args.indexOf('--level')
const level = li >= 0 ? args[li + 1] : 'high'
if (!LEVELS.includes(level)) {
  process.stderr.write(`--level 只能是 ${LEVELS.join('、')}\n`)
  process.exit(2)
}
const json = args.includes('--json')
const emit = (obj, text, code) => {
  process.stdout.write(json ? `${JSON.stringify(obj)}\n` : `${text}\n`)
  process.exit(code)
}

const r = spawnSync('pnpm', ['audit', '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024 })
let report = null
try {
  report = JSON.parse(r.stdout || '')
} catch {}
const counts = report?.metadata?.vulnerabilities
if (!counts || report.error) {
  const why = report?.error?.message ?? (r.error ? r.error.message : (r.stderr || r.stdout || '').trim().split('\n').slice(-2).join(' / ')) ?? '没有输出'
  emit({ ok: false, verified: false, reason: why }, `依赖漏洞扫描没能完成（多半是连不上包仓库）：${why}\n这一项没有验证，不能当作通过。`, 3)
}
const over = LEVELS.slice(LEVELS.indexOf(level)).reduce((n, l) => n + (counts[l] ?? 0), 0)
const advisories = Object.values(report.advisories ?? {}).map((a) => ({ module: a.module_name, severity: a.severity, title: a.title, patched: a.patched_versions, url: a.url }))
const summary = LEVELS.map((l) => `${l} ${counts[l] ?? 0}`).join('，')
emit(
  { ok: over === 0, verified: true, level, counts, advisories },
  `依赖漏洞扫描：${summary}；门槛是 ${level} 及以上，${over === 0 ? '通过' : `有 ${over} 条不过`}${advisories.map((a) => `\n  ✗ ${a.module} [${a.severity}] ${a.title}（修复版本 ${a.patched}）`).join('')}`,
  over === 0 ? 0 : 5,
)
