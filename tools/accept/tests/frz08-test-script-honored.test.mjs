// tools/accept/tests/frz08-test-script-honored.test.mjs
//
// FRZ-08 · 统一验收的 test:<包短名> 步骤要执行包自己 package.json 里的 test 脚本。
//
// 缺陷：tools/accept/run.mjs 的 test:<包短名> 步骤直接调用 <包目录>/node_modules/.bin/vitest run，绕过了包的 test 脚本。
// 脚本写成 “PLATFORM_DB_ONLY_RANGE=0001-0006 vitest run” 的包，用 pnpm --filter <包> run test 跑会失败，统一验收却显示通过。
// 目标行为（与现有的 build:<app> 步骤一样）：在包目录下用 /bin/sh -c <test 脚本> 执行，
// PATH 依次是包的 node_modules/.bin、根目录的 node_modules/.bin、原来的 PATH。
// 期望值来自这条目标行为，不来自实现；本文件由不负责实现的一方编写，实现者不改它。
//
// 做法：把真实项目 tools/accept 下的文件复制到临时目录里的项目副本（门禁脚本换成立即成功的桩，被测的 run.mjs 原样复制），
// 各包的 tsc、根目录的 biome 换成 sh 桩；vitest 换成“探针”桩：按 ACCEPT_PROBE 与参数决定退出码，并把每次调用
// （哪个桩、ACCEPT_PROBE、物理工作目录、参数）记进调用日志。断言既看统一验收的 --json 报告，也看调用日志。
// 真实项目只读，只从这里复制被测脚本；临时目录在全部用例结束后删除。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { childEnv } from '../../eng/tests/helpers.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
/** 真实项目根：只读 */
const REAL = path.resolve(HERE, '..', '..', '..')
const TMP = fs.realpathSync(os.tmpdir())

const bases = []
function tmpBase(tag) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `frz08-${tag}-`)))
  bases.push(d)
  return d
}
after(() => {
  for (const d of bases) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function writeFile(file, data, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data)
  if (mode !== undefined) fs.chmodSync(file, mode)
  return file
}

const noise = (s) =>
  String(s ?? '')
    .split('\n')
    .filter((l) => !l.includes('trust settings'))
    .join('\n')
/** sh 的单引号转义 */
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`

/** 原来的 PATH 去掉各处的 node_modules/.bin（比如经 pnpm 启动时带进来的真实项目的），免得真实的 vitest 混进副本 */
const OUTER_PATH = (process.env.PATH ?? '')
  .split(path.delimiter)
  .filter((d) => d && !/node_modules[\\/]\.bin[\\/]?$/.test(d))
  .join(path.delimiter)

// =====================================================================================
// 桩
// =====================================================================================

const SH_OK = '#!/bin/sh\nexit 0\n'
/** 换成桩的门禁脚本；tools/accept 下其余文件（含被测的 run.mjs）原样复制 */
const GATE_STUBS = new Set([
  'license-gate.mjs',
  'secret-scan.mjs',
  'check-engineering.mjs',
  'check-links.mjs',
  'check-workflows.mjs',
  'drill-backup.mjs',
  'drill-stack.mjs',
])
/** 门禁桩：只在被当作脚本执行时退出 0（被 import 时什么也不做） */
const gateStub = () =>
  `import path from 'node:path'\nimport { fileURLToPath } from 'node:url'\nif (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(0)\n`

const UNSET = '__unset__'
/** 桩的第一件事：把这次调用记进日志——标签、ACCEPT_PROBE（没设置记作 __unset__）、物理工作目录、全部参数，制表符分隔 */
const record = (tag, log) => `printf '%s\\t%s\\t%s\\t%s\\n' ${shq(tag)} "\${ACCEPT_PROBE-${UNSET}}" "$(pwd -P)" "$*" >> ${shq(log)}\n`
const say = (text) => `echo ${shq(text)}`

/** vitest 探针桩的判定规则 */
const RULES = {
  // ACCEPT_PROBE=bad 时退出 7，否则退出 0。复现缺陷：直接调用 vitest 能过，按包的 test 脚本执行会失败
  'fail-if-bad': (tag) =>
    `if [ "\${ACCEPT_PROBE-}" = bad ]; then\n  ${say(`${tag}：收到 ACCEPT_PROBE=bad，按约定失败`)} >&2\n  exit 7\nfi\n${say(`${tag}：没收到 ACCEPT_PROBE=bad，通过`)}\nexit 0\n`,
  // 只有 ACCEPT_PROBE=good 且第一个参数是 run 时退出 0；变量缺失、取值不对都退出 1
  'need-good': (tag) =>
    `if [ "\${ACCEPT_PROBE-}" = good ] && [ "$1" = run ]; then\n  ${say(`${tag}：收到 ACCEPT_PROBE=good 与参数 run，通过`)}\n  exit 0\nfi\necho "${tag}：要 ACCEPT_PROBE=good 且第一个参数是 run 才通过；实际 ACCEPT_PROBE=\${ACCEPT_PROBE-${UNSET}}，参数：$*" >&2\nexit 1\n`,
  // 普通的 vitest run：第一个参数是 run 就退出 0
  'need-run': (tag) =>
    `if [ "$1" = run ]; then\n  ${say(`${tag}：收到参数 run，通过`)}\n  exit 0\nfi\necho "${tag}：第一个参数应是 run，实际：$*" >&2\nexit 1\n`,
  // 总是退出 1：放在根目录 node_modules/.bin，检验包自己的 node_modules/.bin 排在它前面
  'always-fail': (tag) => `${say(`${tag}：根目录 node_modules/.bin 里的 vitest 被调用了，应当优先用包自己 node_modules/.bin 里的`)} >&2\nexit 1\n`,
}
const vitestStub = (tag, rule, log) => `#!/bin/sh\n${record(tag, log)}${RULES[rule](tag)}`
/** 假的 pnpm / npm / npx：默认步骤不该调用它们；调用了就记进日志并失败（也免得在沙盒里联网挂住） */
const forbiddenStub = (tool, log) =>
  `#!/bin/sh\n${record(tool, log)}${say(`测试桩：统一验收的默认步骤调用了 ${tool}；目标做法是在包目录下用 /bin/sh -c 直接执行包的 test 脚本`)} >&2\nexit 1\n`

// =====================================================================================
// 项目副本与执行
// =====================================================================================

/**
 * 建项目副本。
 * packages：[{ short, test, vitest }]，放在 packages/<short> 下；test 是 package.json 里的 test 脚本；
 *   vitest 是包自己 node_modules/.bin/vitest 桩的规则（null 表示包里没有 vitest）。
 * rootVitest：根目录 node_modules/.bin/vitest 桩的规则（null 表示不放）。
 */
function makeProject({ packages, rootVitest = null }) {
  const base = tmpBase('accept')
  const root = path.join(base, 'proj')
  const fakeBin = path.join(base, 'bin')
  const log = path.join(base, 'calls.log')
  const acceptDir = path.join(REAL, 'tools', 'accept')
  for (const f of fs.readdirSync(acceptDir)) {
    const src = path.join(acceptDir, f)
    if (!fs.statSync(src).isFile()) continue
    writeFile(path.join(root, 'tools', 'accept', f), GATE_STUBS.has(f) ? gateStub() : fs.readFileSync(src))
  }
  fs.cpSync(path.join(REAL, 'tools', 'eng', 'lib'), path.join(root, 'tools', 'eng', 'lib'), { recursive: true })
  writeFile(path.join(root, 'tools', 'eng', 'cli.mjs'), gateStub())
  writeFile(path.join(root, 'package.json'), `${JSON.stringify({ name: 'accept-probe', private: true, type: 'module' }, null, 2)}\n`)
  writeFile(path.join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n  - "packages/*"\n')
  writeFile(path.join(root, 'node_modules', '.bin', 'biome'), SH_OK, 0o755)
  const stubs = {}
  if (rootVitest) stubs.root = writeFile(path.join(root, 'node_modules', '.bin', 'vitest'), vitestStub('root', rootVitest, log), 0o755)
  const dirs = {}
  for (const p of packages) {
    const dir = path.join(root, 'packages', p.short)
    dirs[p.short] = dir
    const scripts = { typecheck: 'tsc -p tsconfig.json --noEmit', test: p.test }
    writeFile(path.join(dir, 'package.json'), `${JSON.stringify({ name: `@t/${p.short}`, version: '0.0.0', private: true, scripts }, null, 2)}\n`)
    writeFile(path.join(dir, 'tsconfig.json'), '{ "compilerOptions": { "strict": true } }\n')
    writeFile(path.join(dir, 'node_modules', '.bin', 'tsc'), SH_OK, 0o755)
    if (p.vitest) stubs[p.short] = writeFile(path.join(dir, 'node_modules', '.bin', 'vitest'), vitestStub(`pkg:${p.short}`, p.vitest, log), 0o755)
  }
  for (const tool of ['pnpm', 'npm', 'npx']) writeFile(path.join(fakeBin, tool), forbiddenStub(tool, log), 0o755)
  return { root, fakeBin, log, dirs, stubs }
}

/** 在项目副本上跑统一验收（默认 --json），返回子进程结果，外加解析好的报告 report */
function runAccept(proj, args = ['--json']) {
  const r = spawnSync(process.execPath, [path.join(proj.root, 'tools', 'accept', 'run.mjs'), ...args], {
    cwd: proj.root,
    // ACCEPT_PROBE 一律不从外面带进来：它只能来自包的 test 脚本
    env: childEnv({ PATH: `${proj.fakeBin}${path.delimiter}${OUTER_PATH}`, CLAUDE_PROJECT_DIR: proj.root, ACCEPT_PROBE: undefined }),
    encoding: 'utf8',
    timeout: 180_000,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024,
  })
  let report = null
  try {
    report = JSON.parse(r.stdout)
  } catch {
    report = null
  }
  return Object.assign(r, { report })
}

/** 调用日志：[{ tag, probe, cwd, args }]，按调用先后 */
function calls(proj) {
  let text = ''
  try {
    text = fs.readFileSync(proj.log, 'utf8')
  } catch {
    text = ''
  }
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [tag, probe, cwd, args] = line.split('\t')
      return { tag, probe, cwd, args }
    })
}

/** 测试准备：不经统一验收、直接执行桩，确认它按 ACCEPT_PROBE 区分得开（不然用例是空的）；查完清掉调用日志 */
function selfCheck(proj, file, expectations) {
  for (const [probe, wantZero] of expectations) {
    const env = { PATH: OUTER_PATH }
    if (probe !== undefined) env.ACCEPT_PROBE = probe
    const r = spawnSync(file, ['run'], { cwd: path.dirname(file), env, encoding: 'utf8', timeout: 30_000 })
    assert.equal(
      r.status === 0,
      wantZero,
      `测试准备失败：桩 ${path.relative(proj.root, file)} 在 ACCEPT_PROBE=${probe ?? '（不设置）'} 时退出码为 ${r.status}，应当${wantZero ? '为 0' : '非 0'}`,
    )
  }
  fs.rmSync(proj.log, { force: true })
}

const stepOf = (r, name) => (r.report?.steps ?? []).find((s) => s.name === name)
/** 接在断言信息后面的现场：这一步的结果、桩的调用记录、统一验收的退出码与报告结论、stderr 尾部 */
function scene(r, proj, name) {
  const step = stepOf(r, name)
  const shown = step ? { status: step.status, exit: step.exit, tail: step.tail } : '（报告里没有这一步）'
  return [
    '',
    `  ${name}：${JSON.stringify(shown)}`,
    `  桩的调用记录（标签 / ACCEPT_PROBE / 工作目录 / 参数）：${JSON.stringify(calls(proj))}`,
    `  统一验收：退出码 ${r.status}${r.signal ? `（信号 ${r.signal}）` : ''}${r.error ? `（${r.error.message}）` : ''}；报告 ok=${r.report?.ok}，failed_required=${JSON.stringify(r.report?.summary?.failed_required ?? null)}`,
    `  stderr：${noise(r.stderr).slice(-1500)}`,
  ].join('\n')
}

// =====================================================================================
// 用例
// =====================================================================================

test('FRZ-08 用例1：test 脚本是 “ACCEPT_PROBE=bad vitest run”、按脚本执行会失败的包：统一验收整体失败，test:probe-bad 判为 failed', () => {
  const proj = makeProject({ packages: [{ short: 'probe-bad', test: 'ACCEPT_PROBE=bad vitest run', vitest: 'fail-if-bad' }] })
  selfCheck(proj, proj.stubs['probe-bad'], [
    ['bad', false],
    [undefined, true],
  ])
  const name = 'test:probe-bad'
  const r = runAccept(proj)
  assert.ok(r.report, `--json 应输出报告${scene(r, proj, name)}`)
  assert.ok(stepOf(r, name), `报告里应有 ${name} 这一步${scene(r, proj, name)}`)
  assert.equal(
    r.status,
    1,
    `包 probe-bad 的 test 脚本按脚本执行会失败，统一验收必须判不通过（退出码 1）；判了通过，说明 ${name} 绕过了包的 test 脚本${scene(r, proj, name)}`,
  )
  assert.equal(r.report.ok, false, `报告的 ok 应为 false${scene(r, proj, name)}`)
  assert.equal(stepOf(r, name).status, 'failed', `${name} 应判为 failed${scene(r, proj, name)}`)
  assert.ok(r.report.summary.failed_required.includes(name), `summary.failed_required 应列出 ${name}${scene(r, proj, name)}`)
  assert.ok(
    calls(proj).some((c) => c.tag === 'pkg:probe-bad' && c.probe === 'bad'),
    `失败应来自包的 test 脚本：包自己的 vitest 应收到 ACCEPT_PROBE=bad${scene(r, proj, name)}`,
  )
})

test('FRZ-08 用例2：test 脚本是 “ACCEPT_PROBE=good vitest run” 的包：脚本里的环境变量前缀传到了 vitest，test:probe-good 通过', () => {
  const proj = makeProject({ packages: [{ short: 'probe-good', test: 'ACCEPT_PROBE=good vitest run', vitest: 'need-good' }] })
  selfCheck(proj, proj.stubs['probe-good'], [
    ['good', true],
    [undefined, false],
    ['bad', false],
  ])
  const name = 'test:probe-good'
  const r = runAccept(proj)
  assert.ok(stepOf(r, name), `报告里应有 ${name} 这一步${scene(r, proj, name)}`)
  assert.equal(
    stepOf(r, name).status,
    'passed',
    `包自己的 vitest 只在收到 ACCEPT_PROBE=good 时通过；这一步没过，说明执行的不是包的 test 脚本，脚本里的环境变量前缀没传到 vitest${scene(r, proj, name)}`,
  )
  assert.ok(
    calls(proj).some((c) => c.tag === 'pkg:probe-good' && c.probe === 'good' && c.args === 'run'),
    `包自己的 vitest 应以参数 run 被调用，并收到 ACCEPT_PROBE=good${scene(r, proj, name)}`,
  )
  assert.equal(r.status, 0, `其余步骤都是成功的桩，统一验收应通过${scene(r, proj, name)}`)
  assert.equal(r.report?.ok, true, `报告的 ok 应为 true${scene(r, proj, name)}`)
})

test('FRZ-08 用例3（回归）：test 脚本是普通 “vitest run” 的包照常通过，vitest 在包目录下以参数 run 执行', () => {
  const proj = makeProject({ packages: [{ short: 'plain', test: 'vitest run', vitest: 'need-run' }] })
  const name = 'test:plain'
  const r = runAccept(proj)
  assert.ok(stepOf(r, name), `报告里应有 ${name} 这一步${scene(r, proj, name)}`)
  assert.equal(stepOf(r, name).status, 'passed', `普通 “vitest run” 脚本的包应照常通过${scene(r, proj, name)}`)
  const call = calls(proj).find((c) => c.tag === 'pkg:plain' && c.args === 'run')
  assert.ok(call, `包自己的 vitest 应以参数 run 被调用${scene(r, proj, name)}`)
  assert.equal(call.cwd, proj.dirs.plain, `vitest 应在包目录下执行${scene(r, proj, name)}`)
  assert.equal(r.status, 0, `统一验收应通过${scene(r, proj, name)}`)
  assert.equal(r.report?.ok, true, `报告的 ok 应为 true${scene(r, proj, name)}`)
})

test('FRZ-08 用例4：PATH 顺序——包自己 node_modules/.bin 里的 vitest 优先于根目录 node_modules/.bin 里总是失败的同名桩', () => {
  const proj = makeProject({ packages: [{ short: 'probe-order', test: 'ACCEPT_PROBE=good vitest run', vitest: 'need-good' }], rootVitest: 'always-fail' })
  selfCheck(proj, proj.stubs['probe-order'], [
    ['good', true],
    [undefined, false],
  ])
  selfCheck(proj, proj.stubs.root, [['good', false]])
  const name = 'test:probe-order'
  const r = runAccept(proj)
  assert.ok(stepOf(r, name), `报告里应有 ${name} 这一步${scene(r, proj, name)}`)
  assert.ok(
    !calls(proj).some((c) => c.tag === 'root'),
    `根目录 node_modules/.bin 里的 vitest 不应被调用：PATH 里包自己的 node_modules/.bin 要排在根目录的前面${scene(r, proj, name)}`,
  )
  assert.equal(stepOf(r, name).status, 'passed', `应执行包的 test 脚本、用包自己的 vitest，这一步才能通过${scene(r, proj, name)}`)
  assert.ok(
    calls(proj).some((c) => c.tag === 'pkg:probe-order' && c.probe === 'good' && c.args === 'run'),
    `包自己的 vitest 应以参数 run 被调用，并收到 ACCEPT_PROBE=good${scene(r, proj, name)}`,
  )
  assert.equal(r.status, 0, `统一验收应通过${scene(r, proj, name)}`)
})

test('FRZ-08 用例5：PATH 顺序——包里没有 vitest 时，用根目录 node_modules/.bin 里的，仍在包目录下执行', () => {
  const proj = makeProject({ packages: [{ short: 'hoisted', test: 'vitest run', vitest: null }], rootVitest: 'need-run' })
  const name = 'test:hoisted'
  const r = runAccept(proj)
  assert.ok(stepOf(r, name), `报告里应有 ${name} 这一步${scene(r, proj, name)}`)
  assert.equal(stepOf(r, name).status, 'passed', `PATH 的第二段是根目录的 node_modules/.bin，包里没有 vitest 时应找到根目录的${scene(r, proj, name)}`)
  const call = calls(proj).find((c) => c.tag === 'root' && c.args === 'run')
  assert.ok(call, `根目录 node_modules/.bin 里的 vitest 应以参数 run 被调用${scene(r, proj, name)}`)
  assert.equal(call.cwd, proj.dirs.hoisted, `vitest 应在包目录下执行${scene(r, proj, name)}`)
  assert.equal(r.status, 0, `统一验收应通过${scene(r, proj, name)}`)
})
