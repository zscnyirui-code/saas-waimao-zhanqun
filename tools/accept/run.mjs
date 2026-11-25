#!/usr/bin/env node
// 统一验收（ENG-08）：一条命令跑完类型检查、规范检查、全部测试、许可闸门、密钥扫描、工程底座自检，输出报告。
//
//   pnpm accept                         全部必过项
//   pnpm accept --with-audit            另跑依赖漏洞扫描（要联网，放行 registry.npmjs.org）
//   pnpm accept --only test:core,lint   只跑这些步骤（写步骤名，或写前缀：test、typecheck）
//   pnpm accept --skip test:db          跳过这些步骤（同上）
//   pnpm accept --json                  标准输出只给一份 JSON 报告
//
// 报告同时写到 .eng/runtime/accept/latest.json 与 latest.md（运行时目录，不入库）；要留证据时用
//   node tools/eng/cli.mjs test run --task <ID> --suite accept -- node tools/accept/run.mjs
// 退出码：必过项全部通过为 0；有必过项失败为 1；用法错误为 2。
//
// 说明：数据库测试默认用进程内的 PGlite（沙盒里能跑）；连真实 PostgreSQL 的那一遍要脱离沙盒单独跑：
//   node tools/dev/with-db-env.mjs --real -- pnpm --filter @platform/db run test
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const listOpt = (name) => {
  const i = args.indexOf(name)
  if (i < 0) return null
  const v = args[i + 1]
  if (!v || v.startsWith('--')) usage(`${name} 后面要写步骤名，逗号分隔`)
  return v.split(',').map((s) => s.trim()).filter(Boolean)
}
function usage(msg) {
  process.stderr.write(`${msg}\n用法：node tools/accept/run.mjs [--only a,b] [--skip a,b] [--with-audit] [--json]\n`)
  process.exit(2)
}
for (const a of args) if (a.startsWith('--') && !['--only', '--skip', '--with-audit', '--json'].includes(a)) usage(`不认识的参数：${a}`)

const json = flag('--json')
const only = listOpt('--only')
const skip = listOpt('--skip') ?? []

// ---------------------------------------------------------------- 步骤清单

/** 工作区里的包：有 package.json 的 apps/* 与 packages/* */
function workspacePackages() {
  const out = []
  for (const group of ['packages', 'apps']) {
    const dir = path.join(ROOT, group)
    if (!fs.existsSync(dir)) continue
    for (const name of fs.readdirSync(dir).sort()) {
      const pkgDir = path.join(dir, name)
      const pj = path.join(pkgDir, 'package.json')
      if (!fs.existsSync(pj)) continue
      const pkg = JSON.parse(fs.readFileSync(pj, 'utf8'))
      out.push({ short: name, dir: pkgDir, rel: path.relative(ROOT, pkgDir), scripts: pkg.scripts ?? {} })
    }
  }
  return out
}

const bin = (dir, tool) => path.join(dir, 'node_modules', '.bin', tool)
const node = process.execPath

function buildSteps() {
  const steps = []
  const pkgs = workspacePackages()
  for (const p of pkgs) {
    if (p.scripts.typecheck && fs.existsSync(path.join(p.dir, 'tsconfig.json'))) {
      steps.push({ name: `typecheck:${p.short}`, kind: 'typecheck', cwd: p.rel, cmd: bin(p.dir, 'tsc'), args: ['-p', 'tsconfig.json', '--noEmit'], required: true })
    }
  }
  steps.push({ name: 'lint', kind: 'lint', cwd: '.', cmd: bin(ROOT, 'biome'), args: ['lint', '.'], required: true })
  for (const p of pkgs) {
    if (p.scripts.test) steps.push({ name: `test:${p.short}`, kind: 'test', cwd: p.rel, cmd: bin(p.dir, 'vitest'), args: ['run'], required: true, timeoutMs: 20 * 60_000 })
  }
  const globTests = (dir) =>
    fs.existsSync(path.join(ROOT, dir))
      ? fs
          .readdirSync(path.join(ROOT, dir))
          .filter((f) => f.endsWith('.test.mjs'))
          .sort()
          .map((f) => path.join(dir, f))
      : []
  const engTests = globTests('tools/eng/tests')
  if (engTests.length) steps.push({ name: 'test:eng', kind: 'test', cwd: '.', cmd: node, args: ['--test', ...engTests], required: true, timeoutMs: 20 * 60_000 })
  const gateTests = globTests('tools/accept/tests')
  if (gateTests.length) steps.push({ name: 'test:gates', kind: 'test', cwd: '.', cmd: node, args: ['--test', ...gateTests], required: true })
  steps.push({ name: 'gate:license', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/license-gate.mjs'], required: true })
  steps.push({ name: 'gate:secrets', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/secret-scan.mjs'], required: true })
  steps.push({ name: 'check:engineering', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/check-engineering.mjs'], required: true })
  steps.push({ name: 'check:links', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/check-links.mjs'], required: true })
  steps.push({ name: 'check:workflows', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/check-workflows.mjs'], required: true })
  steps.push({ name: 'eng:verify', kind: 'gate', cwd: '.', cmd: node, args: ['tools/eng/cli.mjs', 'verify'], required: true })
  // 依赖漏洞扫描要联网；退出码 3 表示没能核实（离线），不算通过也不算失败
  steps.push({ name: 'gate:audit', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/dep-audit.mjs'], required: false, optIn: true })
  return steps
}

const matches = (step, patterns) => patterns.some((p) => step.name === p || step.kind === p || step.name.startsWith(`${p}:`))

const all = buildSteps()
const selected = all.filter((s) => {
  if (s.optIn && !flag('--with-audit') && !(only && matches(s, only))) return false
  if (only && !matches(s, only)) return false
  if (matches(s, skip)) return false
  return true
})
if (only) {
  const unknown = only.filter((p) => !all.some((s) => matches(s, [p])))
  if (unknown.length) usage(`没有这些步骤：${unknown.join('、')}。可选：${all.map((s) => s.name).join('、')}`)
}

// ---------------------------------------------------------------- 执行

const log = (line) => {
  if (!json) process.stdout.write(`${line}\n`)
}
const tail = (text, lines = 40) => text.split('\n').filter((l) => !l.includes('failed to copy trust settings')).slice(-lines).join('\n')

const started = new Date()
log(`统一验收：${selected.length} 个步骤（${started.toISOString()}）`)
const results = []
for (const s of selected) {
  const t0 = Date.now()
  if (!fs.existsSync(s.cmd) && s.cmd !== node) {
    results.push({ name: s.name, kind: s.kind, required: s.required, status: 'error', exit: null, ms: 0, tail: `找不到 ${path.relative(ROOT, s.cmd)}：先在项目根目录运行 pnpm install` })
    log(`  ✗ ${s.name}  找不到工具`)
    continue
  }
  const r = spawnSync(s.cmd, s.args, { cwd: path.join(ROOT, s.cwd), encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' }, timeout: s.timeoutMs ?? 10 * 60_000, maxBuffer: 256 * 1024 * 1024 })
  const ms = Date.now() - t0
  const output = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
  let status
  if (r.error) status = r.error.code === 'ETIMEDOUT' ? 'timeout' : 'error'
  else if (r.status === 0) status = 'passed'
  else if (s.name === 'gate:audit' && r.status === 3) status = 'unverified'
  else status = 'failed'
  results.push({ name: s.name, kind: s.kind, required: s.required, status, exit: r.status, ms, tail: status === 'passed' ? tail(output, 6) : tail(output) })
  const mark = status === 'passed' ? '✓' : status === 'unverified' ? '?' : s.required ? '✗' : '!'
  log(`  ${mark} ${s.name}  ${status}  ${(ms / 1000).toFixed(1)}s`)
}

const failedRequired = results.filter((r) => r.required && r.status !== 'passed')
const report = {
  ok: failedRequired.length === 0,
  started_at: started.toISOString(),
  finished_at: new Date().toISOString(),
  steps: results,
  summary: {
    total: results.length,
    passed: results.filter((r) => r.status === 'passed').length,
    failed_required: failedRequired.map((r) => r.name),
    advisory: results.filter((r) => !r.required).map((r) => `${r.name}:${r.status}`),
  },
}

// ---------------------------------------------------------------- 报告

const outDir = path.join(ROOT, '.eng', 'runtime', 'accept')
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'latest.json'), `${JSON.stringify(report, null, 2)}\n`)
const md = [
  `# 统一验收报告`,
  '',
  `- 时间：${report.started_at} → ${report.finished_at}`,
  `- 结论：${report.ok ? '必过项全部通过' : `有 ${failedRequired.length} 个必过项没过：${failedRequired.map((r) => r.name).join('、')}`}`,
  '',
  '| 步骤 | 类型 | 必过 | 结果 | 用时 |',
  '|---|---|---|---|---|',
  ...results.map((r) => `| ${r.name} | ${r.kind} | ${r.required ? '是' : '否'} | ${r.status} | ${(r.ms / 1000).toFixed(1)}s |`),
  '',
  ...results
    .filter((r) => r.status !== 'passed')
    .flatMap((r) => [`## ${r.name}（${r.status}，退出码 ${r.exit ?? '无'}）`, '', '```text', r.tail, '```', '']),
].join('\n')
fs.writeFileSync(path.join(outDir, 'latest.md'), `${md}\n`)

if (json) process.stdout.write(`${JSON.stringify(report)}\n`)
else {
  log('')
  log(report.ok ? `结论：必过项全部通过（${report.summary.passed}/${report.summary.total}）` : `结论：有必过项没过：${report.summary.failed_required.join('、')}`)
  for (const r of results.filter((x) => x.status !== 'passed' && x.status !== 'unverified')) log(`\n--- ${r.name} 输出尾部 ---\n${r.tail}`)
  log(`\n报告：${path.relative(ROOT, path.join(outDir, 'latest.md'))}`)
}
process.exit(report.ok ? 0 : 1)
