#!/usr/bin/env node
// 统一验收（ENG-08）：一条命令跑完类型检查、规范检查、全部测试、许可闸门、密钥扫描、工程底座自检，输出报告。
//
//   pnpm accept                         全部必过项
//   pnpm accept --with-audit            另跑依赖漏洞扫描（要联网，放行 registry.npmjs.org）
//   pnpm accept --with-build            另跑 apps/* 的构建（各自 package.json 里的 build 脚本，如 next build；默认不跑）
//   pnpm accept --only test:core,lint   只跑这些步骤（写步骤名，或写前缀：test、typecheck）
//   pnpm accept --skip test:db          跳过这些步骤（同上；写错的步骤名报用法错误）
//   pnpm accept --exclude-locked        test:<包> 不跑锁定的测试文件：只给 agents-ci 用，同一提交上由 locked-tests 分片逐个执行核验
//   pnpm accept --json                  标准输出只给一份 JSON 报告
//
// 判定（第一轮审查 L10 L16 L31，总控决定 5、6）：
//   - 必过项全部通过才算通过；一个必过项都没跑（全被 --skip 跳过）不算通过。被跳过的必过项列在 summary.skipped_required；
//   - --with-audit、--with-build 显式要的步骤都是必过项。依赖漏洞扫描有高危及以上的通告即失败；没能完成扫描（离线，
//     退出码 3）记为 unverified（没有验证），同样不算通过；中低危通告写进 summary.advisory；
//   - 工作区里每个包（apps/*、packages/*）都要有 typecheck 或 test 脚本：两样都没有、又没在自己的 package.json 里写
//     "acceptance": { "exempt": "<理由>" } 的包，workspace:scripts 这一步失败；只缺一样的，相应步骤跳过，
//     包名列在 summary.packages_missing_scripts 与报告里。
//
// 报告同时写到 .eng/runtime/accept/latest.json 与 latest.md（运行时目录，不入库）；要留证据时用
//   node tools/eng/cli.mjs test run --task <ID> --suite accept -- node tools/accept/run.mjs
// 退出码：通过为 0；不通过为 1；用法错误为 2。
//
// 说明：数据库测试默认用进程内的 PGlite（沙盒里能跑）；连真实 PostgreSQL 的那一遍要脱离沙盒单独跑：
//   node tools/dev/with-db-env.mjs --real -- pnpm --filter @platform/db run test
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
// 运行时目录不入库：全新克隆（CI、写回的 verify 作业）里没有它，而有些测试（m-j2-collab 的 J2-03、J2-04）直接往里写。
// 在跑任何步骤之前建好，免得这类测试只在全新克隆里失败。
fs.mkdirSync(path.join(ROOT, '.eng', 'runtime'), { recursive: true })
const args = process.argv.slice(2)
const KNOWN_FLAGS = ['--only', '--skip', '--with-audit', '--with-build', '--exclude-locked', '--json']
const flag = (name) => args.includes(name)
const listOpt = (name) => {
  const i = args.indexOf(name)
  if (i < 0) return null
  const v = args[i + 1]
  if (!v || v.startsWith('--')) usage(`${name} 后面要写步骤名，逗号分隔`)
  return v.split(',').map((s) => s.trim()).filter(Boolean)
}
function usage(msg) {
  process.stderr.write(`${msg}\n用法：node tools/accept/run.mjs [--only a,b] [--skip a,b] [--with-audit] [--with-build] [--exclude-locked] [--json]\n`)
  process.exit(2)
}
for (const a of args) if (a.startsWith('--') && !KNOWN_FLAGS.includes(a)) usage(`不认识的参数：${a}`)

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
      const rel = path.relative(ROOT, pkgDir).split(path.sep).join('/')
      let pkg
      try {
        pkg = JSON.parse(fs.readFileSync(pj, 'utf8'))
      } catch (e) {
        out.push({ short: name, group, dir: pkgDir, rel, scripts: {}, exempt: null, broken: e.message })
        continue
      }
      const exempt = typeof pkg.acceptance?.exempt === 'string' && pkg.acceptance.exempt.trim() ? pkg.acceptance.exempt.trim() : null
      out.push({ short: name, group, dir: pkgDir, rel, scripts: pkg.scripts ?? {}, exempt, broken: null })
    }
  }
  return out
}

const bin = (dir, tool) => path.join(dir, 'node_modules', '.bin', tool)
const node = process.execPath
const hasTypecheck = (p) => !!p.scripts.typecheck && fs.existsSync(path.join(p.dir, 'tsconfig.json'))
const hasTest = (p) => !!p.scripts.test

/** 缺 typecheck 或 test 脚本的包（相应步骤会被跳过） */
function missingScripts(pkgs) {
  const out = []
  for (const p of pkgs) {
    const missing = []
    if (!hasTypecheck(p)) missing.push(p.scripts.typecheck ? 'typecheck（没有 tsconfig.json）' : 'typecheck')
    if (!hasTest(p)) missing.push('test')
    if (missing.length || p.broken) out.push({ package: p.rel, missing, ...(p.exempt ? { exempt: p.exempt } : {}), ...(p.broken ? { broken: p.broken } : {}) })
  }
  return out
}

/** workspace:scripts：两样脚本都没有、又没豁免的包，统一验收管不到它们，判失败 */
function scriptsPolicy(missing) {
  const broken = missing.filter((m) => m.broken)
  const bare = missing.filter((m) => !m.broken && m.missing.length === 2 && !m.exempt)
  const partial = missing.filter((m) => !m.broken && m.missing.length === 1)
  const exempted = missing.filter((m) => !m.broken && m.missing.length === 2 && m.exempt)
  const lines = []
  if (broken.length) lines.push(`这些包的 package.json 读不了：${broken.map((m) => `${m.package}（${m.broken}）`).join('、')}`)
  if (bare.length) lines.push(`这些包既没有 typecheck 也没有 test 脚本，统一验收管不到它们：${bare.map((m) => m.package).join('、')}。补上脚本，或在它的 package.json 里写 "acceptance": { "exempt": "<理由>" }`)
  if (partial.length) lines.push(`只缺一样脚本、相应步骤被跳过的包：${partial.map((m) => `${m.package}（缺 ${m.missing[0]}）`).join('、')}`)
  if (exempted.length) lines.push(`已豁免的包：${exempted.map((m) => `${m.package}（${m.exempt}）`).join('、')}`)
  return { status: broken.length || bare.length ? 'failed' : 'passed', tail: lines.join('\n') || '每个包都有 typecheck 与 test 脚本' }
}

/** 依赖漏洞扫描（dep-audit --json）的输出：给报告的说明，以及中低危通告的提示 */
function auditOutcome(r) {
  let j = null
  try {
    j = JSON.parse(String(r.stdout ?? '').trim().split('\n').pop())
  } catch {}
  if (!j) return {}
  if (j.verified === false) return { tail: `依赖漏洞扫描没能完成（多半是连不上包仓库），这一项没有验证：${j.reason ?? ''}` }
  const counts = j.counts ?? {}
  const list = Array.isArray(j.advisories) ? j.advisories : []
  const sev = ['critical', 'high', 'moderate', 'low']
  const tail = [`依赖漏洞扫描：${sev.map((l) => `${l} ${counts[l] ?? 0}`).join('，')}；门槛是 ${j.level ?? 'high'} 及以上`, ...list.map((a) => `  [${a.severity}] ${a.module}：${a.title}（修复版本 ${a.patched ?? '无'}）`)].join('\n')
  const minor = list.filter((a) => !['critical', 'high'].includes(a.severity))
  const advisory = minor.length ? `gate:audit：${minor.length} 条中低危通告（${minor.map((a) => `${a.module} [${a.severity}]`).join('、')}），不算失败` : null
  return { tail, advisory }
}

function buildSteps(pkgs, missing) {
  const steps = []
  // 执行包自己的脚本时用的 PATH：包的 node_modules/.bin 优先，其次根目录的，最后是原来的 PATH
  const scriptPath = (p) => [bin(p.dir, ''), bin(ROOT, ''), process.env.PATH ?? ''].join(path.delimiter)
  steps.push({ name: 'workspace:scripts', kind: 'policy', required: true, check: () => scriptsPolicy(missing) })
  for (const p of pkgs) {
    if (hasTypecheck(p)) steps.push({ name: `typecheck:${p.short}`, kind: 'typecheck', cwd: p.rel, cmd: bin(p.dir, 'tsc'), args: ['-p', 'tsconfig.json', '--noEmit'], required: true })
  }
  steps.push({ name: 'lint', kind: 'lint', cwd: '.', cmd: bin(ROOT, 'biome'), args: ['lint', '.'], required: true })
  for (const p of pkgs) {
    // 执行包自己 package.json 里的 test 脚本（与 build 步骤同一种做法），脚本里的环境变量前缀照样生效。
    // 以前直接调 node_modules/.bin/vitest run、绕过了脚本，脚本写坏了也照样通过（FRZ-08，PLATFORM_DB_ONLY_RANGE 的编号段写法）
    if (hasTest(p)) steps.push({ name: `test:${p.short}`, kind: 'test', cwd: p.rel, cmd: '/bin/sh', args: ['-c', p.scripts.test], env: { PATH: scriptPath(p) }, required: true, timeoutMs: 30 * 60_000 })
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
  if (process.env.ACCEPT_LOCKED_VERIFY_ACTIVE !== '1') {
    steps.push({ name: 'verify:locked-tests', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/verify-locked-tests.mjs', '--skip-tools-node'], required: true, timeoutMs: 60 * 60_000 })
  }
  steps.push({ name: 'eng:verify', kind: 'gate', cwd: '.', cmd: node, args: ['tools/eng/cli.mjs', 'verify'], required: true })
  // 按需的步骤：显式要了才跑，跑了就是必过项。依赖漏洞扫描要联网；退出码 3 表示没能核实（离线），记为 unverified，不算通过
  steps.push({ name: 'gate:audit', kind: 'gate', cwd: '.', cmd: node, args: ['tools/accept/dep-audit.mjs', '--json'], required: true, optIn: '--with-audit', outcome: auditOutcome })
  for (const p of pkgs) {
    if (p.group !== 'apps' || !p.scripts.build) continue
    steps.push({ name: `build:${p.short}`, kind: 'build', cwd: p.rel, cmd: '/bin/sh', args: ['-c', p.scripts.build], env: { PATH: scriptPath(p) }, required: true, optIn: '--with-build', timeoutMs: 20 * 60_000 })
  }
  return steps
}

/** --exclude-locked：从包的 `vitest run` 里排除 verify-locked-tests.mjs 会逐个执行核验的那些文件（同一份清单），两个 CI 作业合起来仍跑全部 */
async function excludeLockedTests(pkgs, steps) {
  const { collectLockedTestPaths } = await import('./verify-locked-tests.mjs')
  const { files } = collectLockedTestPaths(ROOT)
  for (const p of pkgs) {
    const step = steps.find((s) => s.name === `test:${p.short}`)
    if (!step || !/(^|\s)vitest run$/.test(p.scripts.test)) continue
    // 名字里带 glob 或引号字符的不排除，照常在这里也跑
    const locked = new Set(files.filter((f) => f.startsWith(`${p.rel}/`) && /^[\w./-]+\.(?:test|spec)\.(?:ts|tsx|mts|cts)$/.test(f)).map((f) => f.slice(p.rel.length + 1)))
    if (!locked.size) continue
    const unlocked = fs
      .readdirSync(p.dir, { recursive: true })
      .map((f) => f.split(path.sep).join('/'))
      .filter((f) => !/(^|\/)(node_modules|dist|\.next)\//.test(f) && /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f) && !locked.has(f))
    const extra = [...locked].map((f) => ` --exclude '${f}'`).join('')
    // 整个包的测试都锁定时 vitest 一个文件也选不到，只有这种情况允许空跑
    step.args = ['-c', `${p.scripts.test}${extra}${unlocked.length ? '' : ' --passWithNoTests'}`]
    step.note = `${locked.size} 个锁定文件交给 locked-tests`
  }
}

const matches = (step, patterns) => patterns.some((p) => step.name === p || step.kind === p || step.name.startsWith(`${p}:`))

const pkgs = workspacePackages()
const missing = missingScripts(pkgs)
const all = buildSteps(pkgs, missing)
if (flag('--exclude-locked')) await excludeLockedTests(pkgs, all)
for (const [opt, list] of [['--only', only ?? []], ['--skip', skip]]) {
  const unknown = list.filter((p) => !all.some((s) => matches(s, [p])))
  if (unknown.length) usage(`${opt} 里没有这些步骤：${unknown.join('、')}。可选：${all.map((s) => s.name).join('、')}`)
}
const selected = all.filter((s) => {
  // 按需的步骤：带了对应参数，或在 --only 里写了它的全名，才跑
  if (s.optIn && !flag(s.optIn) && !only?.includes(s.name)) return false
  if (only && !matches(s, only)) return false
  if (matches(s, skip)) return false
  return true
})

// ---------------------------------------------------------------- 执行

const log = (line) => {
  if (!json) process.stdout.write(`${line}\n`)
}
const tail = (text, lines = 40) => text.split('\n').filter((l) => !l.includes('failed to copy trust settings')).slice(-lines).join('\n')

const started = new Date()
log(`统一验收：${selected.length} 个步骤（${started.toISOString()}）`)
const results = []
const advisory = []
for (const s of selected) {
  const t0 = Date.now()
  if (s.check) {
    const c = s.check()
    results.push({ name: s.name, kind: s.kind, required: s.required, status: c.status, exit: null, ms: Date.now() - t0, tail: c.tail })
    log(`  ${c.status === 'passed' ? '✓' : '✗'} ${s.name}  ${c.status}  ${((Date.now() - t0) / 1000).toFixed(1)}s`)
    continue
  }
  if (!fs.existsSync(s.cmd) && s.cmd !== node) {
    results.push({ name: s.name, kind: s.kind, required: s.required, status: 'error', exit: null, ms: 0, tail: `找不到 ${path.relative(ROOT, s.cmd)}：先在项目根目录运行 pnpm install` })
    log(`  ✗ ${s.name}  找不到工具`)
    continue
  }
  const r = spawnSync(s.cmd, s.args, { cwd: path.join(ROOT, s.cwd), encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', ...(s.env ?? {}) }, timeout: s.timeoutMs ?? 10 * 60_000, maxBuffer: 256 * 1024 * 1024 })
  const ms = Date.now() - t0
  const output = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
  let status
  if (r.error) status = r.error.code === 'ETIMEDOUT' ? 'timeout' : 'error'
  else if (r.status === 0) status = 'passed'
  else if (s.name === 'gate:audit' && r.status === 3) status = 'unverified'
  else status = 'failed'
  const extra = s.outcome ? s.outcome(r) : {}
  if (extra.advisory) advisory.push(extra.advisory)
  results.push({ name: s.name, kind: s.kind, required: s.required, status, exit: r.status, ms, tail: extra.tail ?? (status === 'passed' ? tail(output, 6) : tail(output)) })
  const mark = status === 'passed' ? '✓' : status === 'unverified' ? '?' : '✗'
  log(`  ${mark} ${s.name}  ${status}  ${(ms / 1000).toFixed(1)}s${s.note ? `（${s.note}）` : ''}`)
}

const ranRequired = results.filter((r) => r.required)
const failedRequired = ranRequired.filter((r) => r.status !== 'passed')
const skippedRequired = all.filter((s) => s.required && !s.optIn && !selected.includes(s)).map((s) => s.name)
const report = {
  ok: ranRequired.length > 0 && failedRequired.length === 0,
  started_at: started.toISOString(),
  finished_at: new Date().toISOString(),
  steps: results,
  summary: {
    total: results.length,
    passed: results.filter((r) => r.status === 'passed').length,
    failed_required: failedRequired.map((r) => r.name),
    unverified: results.filter((r) => r.status === 'unverified').map((r) => r.name),
    skipped_required: skippedRequired,
    nothing_required_ran: ranRequired.length === 0,
    advisory,
    packages_missing_scripts: missing,
  },
}
const verdict = report.ok
  ? `必过项全部通过（${report.summary.passed}/${report.summary.total}）`
  : ranRequired.length === 0
    ? '一个必过项都没跑（全被跳过），不算通过'
    : `有 ${failedRequired.length} 个必过项没过：${failedRequired.map((r) => `${r.name}（${r.status}）`).join('、')}`

// ---------------------------------------------------------------- 报告

const outDir = path.join(ROOT, '.eng', 'runtime', 'accept')
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'latest.json'), `${JSON.stringify(report, null, 2)}\n`)
const md = [
  `# 统一验收报告`,
  '',
  `- 时间：${report.started_at} → ${report.finished_at}`,
  `- 结论：${verdict}`,
  ...(skippedRequired.length ? [`- 跳过的必过项：${skippedRequired.join('、')}`] : []),
  ...(missing.length ? [`- 缺少脚本的包：${missing.map((m) => `${m.package}（${m.broken ? 'package.json 读不了' : `缺 ${m.missing.join('、')}`}${m.exempt ? `；已豁免：${m.exempt}` : ''}）`).join('、')}`] : []),
  ...advisory.map((a) => `- 提示：${a}`),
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
  log(`结论：${verdict}`)
  if (skippedRequired.length) log(`跳过的必过项：${skippedRequired.join('、')}`)
  for (const a of advisory) log(`提示：${a}`)
  for (const r of results.filter((x) => x.status !== 'passed')) log(`\n--- ${r.name} 输出尾部 ---\n${r.tail}`)
  log(`\n报告：${path.relative(ROOT, path.join(outDir, 'latest.md'))}`)
}
process.exit(report.ok ? 0 : 1)
