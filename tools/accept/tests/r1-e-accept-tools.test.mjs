// tools/accept/tests/r1-e-accept-tools.test.mjs
//
// 第一轮独立审查（.eng/runtime/review/eng-tooling-r1.json）E 组 · 统一验收工具的回归测试。
// 覆盖的发现：#14 #27 #20；低级 L6 L7 L8 L9 L10 L16 L17 L23 L26 L27 L31。
// 期望值来自审查发现与总控对本组的决定，不来自实现；测试名里带发现编号便于对照。
//
// 约定：
// - 被测脚本按自身位置推算项目根，所以一律复制到临时目录里的“项目副本”再运行；
//   绝不在真实项目上执行 Hook、eng 的写命令或统一验收。真实项目只读，只从这里复制被测脚本。
// - 这个文件里所有“像密钥”的字符串都是运行时拼出来的假值（关键字、分隔符、取值分开写），
//   免得真实项目的密钥扫描把测试文件自己报出来。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { childEnv, configRepo, gitIn, INIT_ARGS, snapshotTree, treeDiff } from '../../eng/tests/helpers.mjs'
import { classify, collectPackages, evaluate } from '../license-gate.mjs'
import { scan, scanText } from '../secret-scan.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
/** 真实项目根：只读 */
const REAL = path.resolve(HERE, '..', '..', '..')
const TMP = fs.realpathSync(os.tmpdir())

const bases = []
function tmpBase(tag) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `r1e-${tag}-`)))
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

const noise = (s) => String(s ?? '').split('\n').filter((l) => !l.includes('trust settings')).join('\n')
/** 一次子进程执行的现场，接在断言信息后面 */
const outOf = (r) => `\n  退出码：${r.status}${r.signal ? `（信号 ${r.signal}）` : ''}${r.error ? `（${r.error.message}）` : ''}\n  stdout：${String(r.stdout ?? '').slice(-3000)}\n  stderr：${noise(r.stderr).slice(-2000)}`

// =====================================================================================
// 一、check-engineering 的 Hook 检查（#14 #27 L6）
//
// 总控决定 1：不在真实项目上执行 Hook。在临时目录建最小项目（eng init），把每条 Hook 命令里的 --root 与
// CLAUDE_PROJECT_DIR 指到临时项目，去掉末尾的 “>/dev/null 2>&1 || true” 再执行，要求退出码为 0；
// checkpoint save 类命令要有预期结果（写了检查点或报告没有变化）。跑完后真实项目的 .eng 不能有任何变化。
//
// 这里的“真实项目”由一个项目副本扮演：复制 tools/eng、tools/accept、.claude 配置与 .gitignore，
// git init 并 eng init，全部入库。被测的是副本里的 check-engineering.mjs（它以副本为项目根）。
// =====================================================================================

function makeHookProject() {
  const root = path.join(tmpBase('hooks'), 'proj')
  fs.mkdirSync(root)
  for (const rel of ['tools/eng', 'tools/accept']) fs.cpSync(path.join(REAL, rel), path.join(root, rel), { recursive: true })
  for (const rel of ['.claude/settings.json', '.claude/launch.json', '.gitignore']) {
    if (fs.existsSync(path.join(REAL, rel))) fs.cpSync(path.join(REAL, rel), path.join(root, rel))
  }
  gitIn(root, ['init', '-q', '-b', 'main'])
  configRepo(root)
  const init = spawnSync(process.execPath, [path.join(root, 'tools', 'eng', 'cli.mjs'), ...INIT_ARGS, '--root', root, '--json'], {
    cwd: root,
    env: childEnv(),
    encoding: 'utf8',
    timeout: 60_000,
  })
  assert.equal(init.status, 0, `测试准备失败：副本里 eng init 没有成功${outOf(init)}`)
  gitIn(root, ['add', '-A'])
  gitIn(root, ['commit', '-q', '-m', '项目副本'])
  return root
}

/** 改副本里 .claude/settings.json 的某个事件的 Hook 命令 */
function editHook(root, event, fn) {
  const file = path.join(root, '.claude', 'settings.json')
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'))
  const h = (cfg.hooks?.[event] ?? []).flatMap((g) => g.hooks ?? []).find((x) => x.type === 'command')
  assert.ok(h, `测试准备失败：settings.json 里没有 ${event} 的命令 Hook`)
  const was = h.command
  h.command = fn(h.command)
  assert.notEqual(h.command, was, `测试准备失败：没能改动 ${event} 的命令`)
  fs.writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`)
}

/** 在副本的 tools/eng/cli.mjs 开头（shebang 之后）插一段代码，模拟 eng 命令本身坏掉 */
function injectIntoCli(root, code) {
  const file = path.join(root, 'tools', 'eng', 'cli.mjs')
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  lines.splice(lines[0].startsWith('#!') ? 1 : 0, 0, code)
  fs.writeFileSync(file, lines.join('\n'))
}

/** 跑副本里的 check-engineering.mjs hooks。CLAUDE_PROJECT_DIR 指向副本，模拟在 Claude Code 里对这个项目跑验收。 */
function runHookCheck(root) {
  return spawnSync(process.execPath, [path.join(root, 'tools', 'accept', 'check-engineering.mjs'), 'hooks'], {
    cwd: root,
    env: childEnv({ CLAUDE_PROJECT_DIR: root }),
    encoding: 'utf8',
    timeout: 120_000,
    killSignal: 'SIGKILL',
  })
}

function projectState(root) {
  return {
    eng: snapshotTree(path.join(root, '.eng')),
    status: gitIn(root, ['status', '--porcelain=v1', '--untracked-files=all']).stdout,
    refs: gitIn(root, ['for-each-ref', '--format=%(refname) %(objectname)']).stdout,
  }
}

function assertUntouched(root, before, what) {
  const now = projectState(root)
  const d = treeDiff(before.eng, now.eng)
  assert.equal(d, '', `${what}：Hook 检查跑完后，项目的 .eng 必须没有任何变化（总控决定 1；#14 #27 L6）。差异：\n${d}`)
  assert.equal(now.status, before.status, `${what}：Hook 检查不能在项目里留下改动或新文件（git status 变了）`)
  assert.equal(now.refs, before.refs, `${what}：Hook 检查不能改动项目的 Git 引用`)
}

/** 检查器给人看的报告（stdout 与 stderr 都算） */
const reportOf = (r) => `${r.stdout ?? ''}\n${noise(r.stderr)}`

test('#14 #27 L6 Hook 检查不在项目上执行 Hook：跑完后项目的 .eng 与 Git 状态一字不变，四条正常的 Hook 照常通过', () => {
  const root = makeHookProject()
  const before = projectState(root)
  const r = runHookCheck(root)
  assert.equal(r.status, 0, `settings.json 里四条 Hook 都是好的，检查应当通过${outOf(r)}`)
  assertUntouched(root, before, '正常的 Hook')
})

test('#14 #27 Hook 命令的子命令写错（checkpoint sav）必须被报出', () => {
  const root = makeHookProject()
  editHook(root, 'PreCompact', (c) => c.replace('checkpoint save', 'checkpoint sav'))
  const before = projectState(root)
  const r = runHookCheck(root)
  assert.notEqual(r.status, 0, `PreCompact 的命令已经坏了（去掉 “|| true” 直接执行是用法错误），检查必须失败${outOf(r)}`)
  assert.match(reportOf(r), /PreCompact/, `报告里要指出坏掉的是 PreCompact 的 Hook${outOf(r)}`)
  assertUntouched(root, before, '子命令写错')
})

test('#14 #27 Hook 命令的脚本路径写错（cli.mjsX）必须被报出', () => {
  const root = makeHookProject()
  editHook(root, 'Stop', (c) => c.replace('/tools/eng/cli.mjs"', '/tools/eng/cli.mjsX"'))
  const before = projectState(root)
  const r = runHookCheck(root)
  assert.notEqual(r.status, 0, `Stop 的命令指向不存在的脚本，检查必须失败${outOf(r)}`)
  assert.match(reportOf(r), /Stop/, `报告里要指出坏掉的是 Stop 的 Hook${outOf(r)}`)
  assertUntouched(root, before, '脚本路径写错')
})

test('#14 #27 checkpoint save 本身出错（退出码 1）时 Hook 检查必须失败', () => {
  const root = makeHookProject()
  injectIntoCli(root, "if (process.argv.includes('save')) { process.stderr.write('错误（internal_error）：测试注入的故障\\n'); process.exit(1) }")
  const before = projectState(root)
  const r = runHookCheck(root)
  assert.notEqual(r.status, 0, `三条自动保存 Hook 调用的 checkpoint save 都会失败，检查必须失败${outOf(r)}`)
  assert.match(reportOf(r), /PreCompact|Stop|SessionEnd/, `报告里要指出是哪个事件的 Hook 坏了${outOf(r)}`)
  assertUntouched(root, before, 'checkpoint save 出错')
})

test('#14 #27 checkpoint save 假装成功（退出码 0，却既没写检查点、也没报告“没有变化”）时 Hook 检查必须失败', () => {
  const root = makeHookProject()
  injectIntoCli(root, "if (process.argv.includes('save')) process.exit(0)")
  const before = projectState(root)
  const r = runHookCheck(root)
  assert.notEqual(r.status, 0, `checkpoint save 类命令要有预期结果（写了检查点或报告没有变化，总控决定 1），检查必须失败${outOf(r)}`)
  assert.match(reportOf(r), /PreCompact|Stop|SessionEnd/, `报告里要指出是哪个事件的 Hook 坏了${outOf(r)}`)
  assertUntouched(root, before, 'checkpoint save 假装成功')
})

test('#14 #27（回归保护）SessionStart 的命令坏了、某个事件的 Hook 缺失，照样报出', () => {
  const root = makeHookProject()
  editHook(root, 'SessionStart', (c) => c.replace('/tools/eng/cli.mjs"', '/tools/eng/cli.mjsX"'))
  const r = runHookCheck(root)
  assert.notEqual(r.status, 0, `SessionStart 的命令指向不存在的脚本，检查必须失败${outOf(r)}`)
  assert.match(reportOf(r), /SessionStart/, `报告里要指出坏掉的是 SessionStart 的 Hook${outOf(r)}`)

  const root2 = makeHookProject()
  const file = path.join(root2, '.claude', 'settings.json')
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'))
  delete cfg.hooks.SessionEnd
  fs.writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`)
  const r2 = runHookCheck(root2)
  assert.notEqual(r2.status, 0, `SessionEnd 的 Hook 缺失，检查必须失败${outOf(r2)}`)
  assert.match(reportOf(r2), /SessionEnd/, `报告里要指出缺的是 SessionEnd${outOf(r2)}`)
})

// =====================================================================================
// 二、密钥扫描（#20 L8 L26）
//
// 总控决定 2：(1) .env 与 .env.*（.env.example 除外）里任何非空值都算命中；(2) 名字明确的口令、密钥赋值
// （password、passwd、secret、token、api_key、access_key 等）即使熵低也命中，只放过明显的占位值（空串、changeme、
// example、xxx、<…>、${…}、your-…）；以 test 开头的值只在测试路径（tests/、__tests__/、*.test.*、fixtures/）里
// 视为占位；(3) 加 Bearer 令牌规则；(4) 超长行分块扫描，不整行跳过；(5) 二进制文件和超大文件按文件名判断
// （tools/eng/lib/secret-paths.mjs 的 isSecretPath）；(6) 每条规则都有命中与不命中的测试，Git 模式的文件枚举有测试。
// =====================================================================================

const j = (...parts) => parts.join('')
/** 名字明确的键名（拆开写） */
const K = { password: j('pass', 'word'), passwd: j('pass', 'wd'), secret: j('sec', 'ret'), token: j('tok', 'en'), apiKey: j('api', '_key'), accessKey: j('access', '_key') }
const KK = Object.fromEntries(Object.entries(K).map(([k, v]) => [k, v.toUpperCase()]))
/** 各类假密钥（运行时拼出） */
const fake = {
  pem: j('-----BEGIN ', 'OPENSSH ', 'PRIVATE', ' KEY-----'),
  aws: j('AK', 'IA', 'IOSFODNN7', 'EXAMPLE'),
  github: j('gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0'.repeat(2)),
  slack: j('xo', 'xb-', '2938475610', '-', 'Zq8Wv3Lp6Rt1'),
  stripe: j('sk', '_li', 've_', 'Zx9Kq2Lm8Vb4Nc6R'),
  anthropic: j('sk-', 'ant-', 'api03-', 'Zx9Kq2Lm8Vb4Nc6Rt1Yw'),
  openai: j('sk-', 'proj-', 'Zx9Kq2Lm8Vb4Nc6Rt1YwPq3Hs7Jd5Fg0Ka'),
  google: j('AI', 'za', 'Sy', 'A1b2C3d4E5f6G7h8I9j0'.repeat(2).slice(0, 33)),
  jwt: j('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'JzdWIiOiIxMjM0NTY3ODkwIn0', '.', 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'),
  urlPw: j('postgres://', 'app_owner', ':', 'Tr0ub4dor-3xQz9', '@db.internal:5432/platform'),
  strong: j('Tr0ub4dor', '-3xQz9', '-Lm2Vb'),
  bearer: j('h7Gk2LmQ9xZp', '4RtV8wYc1NbE6sJdF3aU'),
}
assert.equal(fake.google.length, 39, '测试自身：Google API key 的假值应为 AIza 加 35 个字符')

/** 一行文字在某个路径下的扫描结果 */
const hits = (line, file = 'deploy/settings.yml') => scanText(line, file)
/** 断言报出了，且输出打了码 */
function assertHit(line, file, secret, what) {
  const found = hits(line, file)
  assert.ok(found.length >= 1, `${what}：应当报出（${file}）`)
  for (const f of found) assert.ok(!String(f.match).includes(secret), `${what}：输出里不能带完整的密钥`)
  return found
}
function assertClean(line, file, what) {
  assert.deepEqual(hits(line, file), [], `${what}：不应报出（${file}）`)
}
/** 去重后的 [文件, 行号] 列表 */
const fileLines = (findings) => [...new Set(findings.map((f) => `${f.file}#${f.line}`))].sort()
const filesOf = (findings) => [...new Set(findings.map((f) => f.file))].sort()

test('#20 现有规则（含 slack、stripe、openai、google、jwt）各有命中：由对应的规则报出，输出打码', () => {
  const cases = [
    ['private-key', fake.pem, fake.pem],
    ['aws-access-key', `const awsId = '${fake.aws}'`, fake.aws],
    ['github-token', `const gh = "${fake.github}"`, fake.github],
    ['slack-token', `const hook = '${fake.slack}'`, fake.slack],
    ['stripe-live-key', `const sk = '${fake.stripe}'`, fake.stripe],
    ['anthropic-key', `const k = "${fake.anthropic}"`, fake.anthropic],
    ['openai-key', `const o = "${fake.openai}"`, fake.openai],
    ['google-api-key', `const g = '${fake.google}'`, fake.google],
    ['jwt', `const id = '${fake.jwt}'`, fake.jwt],
    ['url-with-password', `DATABASE_URL=${fake.urlPw}`, 'Tr0ub4dor-3xQz9'],
    ['assigned-secret', j('const ', K.secret, 'Key = "', fake.strong, '"'), fake.strong],
    // 3000 多字符、还不到 4000 的行（压缩过的配置常见），一直都要扫
    ['github-token', j('{"pad":"', 'abc '.repeat(750), '","t":"', fake.github, '"}'), fake.github],
  ]
  for (const [rule, line, secret] of cases) {
    const found = assertHit(line, 'src/app.ts', secret, rule)
    assert.ok(found.some((f) => f.rule === rule && f.line === 1), `${rule}：应由 ${rule} 规则报出，实际 ${JSON.stringify(found)}`)
  }
})

test('#20 现有规则各有不命中：长得像但不是密钥的写法不报', () => {
  const clean = [
    ['private-key', '-----BEGIN PUBLIC KEY-----'],
    ['private-key', '-----BEGIN CERTIFICATE-----'],
    ['aws-access-key', j('AK', 'IA', '1234')],
    ['aws-access-key', j('ak', 'ia', 'iosfodnn7example')],
    ['github-token', j('gh', 'p_', 'short123')],
    ['github-token', j('gh', 'x_', 'a1B2c3D4e5F6g7H8i9J0'.repeat(2))],
    ['slack-token', j('xo', 'xb-', '12')],
    ['slack-token', j('xo', 'xq-', '2938475610-Zq8Wv3Lp6Rt1')],
    ['stripe-live-key', j('sk', '_te', 'st_', 'Zx9Kq2Lm8Vb4Nc6R')],
    ['stripe-live-key', j('pk', '_li', 've_', 'Zx9Kq2Lm8Vb4Nc6R')],
    ['anthropic-key', j('sk-', 'ant-', 'short')],
    ['openai-key', j('sk-', 'short1234')],
    ['google-api-key', j('AI', 'za', 'SyA1b2C3d4E5')],
    ['jwt', j('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'JzdWIiOiIxMjM0NTY3ODkwIn0')],
    ['url-with-password', 'DATABASE_URL=postgres://app_login@127.0.0.1:54329/platform'],
    ['url-with-password', 'https://example.com:8443/path/to/page'],
    ['url-with-password', j('postgres://', 'app', ':', '${PGPASSWORD}', '@db.internal/platform')],
  ]
  for (const [rule, line] of clean) assertClean(line, 'src/app.ts', `${rule} 的反例 ${line}`)
})

test('#20 L8 L26 名字明确的口令、密钥赋值即使熵低也报（决定 2）', () => {
  const weak = [
    [j('DB_', KK.password, '="P@ssw0rd2024!"'), 'P@ssw0rd2024!'],
    [j('SMTP_', KK.password, '=Summer2024Sale'), 'Summer2024Sale'],
    [j(K.password, ': "hunter2hunter2"'), 'hunter2hunter2'],
    [j(K.password, ": 'Hunter2Hunter2'"), 'Hunter2Hunter2'],
    [j('SMTP_', KK.password, '=correcthorsebatterystaple'), 'correcthorsebatterystaple'],
    [j('ADMIN_', KK.token, '=Abc123Abc123Abc123'), 'Abc123Abc123Abc123'],
    [j('DB_', KK.password, '=Hunter2xyz'), 'Hunter2xyz'],
    [j('POSTGRES_', KK.password, '=Summer2026!'), 'Summer2026!'],
    [j('DB_', KK.password, '=hunter2hunter2'), 'hunter2hunter2'],
    [j('POSTGRES_', KK.password, '=Pg_Pass_2024'), 'Pg_Pass_2024'],
    [j(K.passwd, '=Summer2024Sale'), 'Summer2024Sale'],
    [j('client_', K.secret, ': Summer2024Sale'), 'Summer2024Sale'],
    [j(KK.apiKey, '=Summer2024Sale'), 'Summer2024Sale'],
    [j(K.accessKey, ': "Summer2024Sale"'), 'Summer2024Sale'],
  ]
  for (const [line, secret] of weak) assertHit(line, 'deploy/settings.yml', secret, line.split(/[:=]/)[0])
})

test('#20 L8 名字明确的赋值：明显的占位值不报（空串、changeme、example、xxx、<…>、${…}、your-…）', () => {
  const placeholders = [
    j(KK.password, '='),
    j(K.password, ': ""'),
    j(K.password, ": ''"),
    j('DB_', KK.password, '=changeme'),
    j(KK.apiKey, '=example'),
    j(KK.token, '=xxx'),
    j(KK.token, '=xxxxxxxxxxxx'),
    j(K.password, ': <your-db-password>'),
    j(K.token, ": '<token>'"),
    j('DB_', KK.password, '=${DB_PASSWORD}'),
    j(K.apiKey, ': "${API_KEY}"'),
    j(K.secret, '_key: "your-secret-key"'),
    j(KK.password, '=your-password'),
  ]
  for (const line of placeholders) assertClean(line, 'deploy/settings.yml', line)
})

test('#20 L8 以 test 开头的值只在测试路径里算占位：普通路径照报', () => {
  const value = 'testKj83hsPq0Zm2'
  const shellLine = j('export PG', KK.password, '=', value)
  const propLine = j(K.password, ': "', value, '"')
  assertHit(shellLine, 'scripts/seed.sh', value, '普通路径 scripts/seed.sh')
  assertHit(propLine, 'packages/core/src/auth.ts', value, '普通路径 packages/core/src/auth.ts')
  assertHit(propLine, 'deploy/settings.yml', value, '普通路径 deploy/settings.yml')
  assertClean(shellLine, 'packages/db/tests/seed.sh', '测试路径 tests/')
  for (const file of ['packages/db/tests/seed.ts', 'apps/web/__tests__/env.js', 'packages/core/src/auth.test.ts', 'tools/accept/fixtures/env.yml']) {
    assertClean(propLine, file, `测试路径 ${file}`)
  }
})

test('#20 L26 .env 与 .env.* 里任何非空值都报；注释、空值不报；.env.example 照常按规则扫', () => {
  const dir = tmpBase('envscan')
  writeFile(path.join(dir, '.env'), ['PORT=3000', '# 本机开发用', '', j('DB_', KK.password, '=Hunter2xyz'), 'EMPTY_VALUE=', ''].join('\n'))
  writeFile(path.join(dir, 'apps', 'admin', '.env.local'), 'APP_NAME=demo\n')
  writeFile(path.join(dir, '.env.production'), 'NEXT_PUBLIC_SITE_URL=https://shop.example\n')
  writeFile(path.join(dir, '.env.example'), ['PORT=3000', j('DB_', KK.password, '=changeme'), j(KK.apiKey, '='), 'APP_NAME=demo', ''].join('\n'))
  const result = scan(dir)
  const got = fileLines(result.findings)
  for (const want of ['.env#1', '.env#4', `${path.join('apps', 'admin', '.env.local')}#1`, '.env.production#1']) {
    assert.ok(got.includes(want), `应当报出 ${want}（.env 类文件里任何非空值都算，决定 2(1)），实际 ${JSON.stringify(got)}`)
  }
  for (const no of ['.env#2', '.env#3', '.env#5']) assert.ok(!got.includes(no), `${no} 是注释、空行或空值，不应报出，实际 ${JSON.stringify(got)}`)
  assert.ok(!got.some((x) => x.startsWith('.env.example#')), `.env.example 只有空值与占位值，不应报出，实际 ${JSON.stringify(got)}`)
  const r = spawnSync(process.execPath, [path.join(HERE, '..', 'secret-scan.mjs'), '--dir', dir, '--json'], { encoding: 'utf8' })
  assert.equal(r.status, 5, `扫到疑似密钥时命令退出码为 5${outOf(r)}`)
  assert.ok(!r.stdout.includes('Hunter2xyz'), '输出里不能带完整的口令')
})

test('#20 L8 Bearer 令牌：请求头里的令牌报出；引用变量、占位、说明文字不报', () => {
  const header = j('Author', 'ization: Bea', 'rer ')
  assertHit(j(header, fake.bearer), 'docs/api.md', fake.bearer, 'Authorization 请求头')
  assertHit(j('curl -H "', header, fake.bearer, '" https://api.example.com/v1/orders'), 'scripts/call.sh', fake.bearer, 'curl 命令里的请求头')
  const clean = [
    j(header, '${token}'),
    j('headers.Author', 'ization = `Bea', 'rer ${accessToken}`'),
    j(header, '<token>'),
    j("const header = 'Bea", "rer ' + accessToken"),
    j('接口要求在请求头里带 Bea', 'rer 令牌'),
    j('Use a Bea', 'rer token in the Authorization header'),
  ]
  for (const line of clean) assertClean(line, 'src/client.ts', line)
})

test('#20 L8 L26 超过 4000 字符的长行不整行跳过：长行里的密钥照样报出', () => {
  const json = j('{"k":"', 'abc '.repeat(1250), '","t":"', fake.github, '"}')
  assert.ok(json.length > 5000)
  assert.ok(hits(json, 'data/blob.json').some((f) => f.rule === 'github-token' && f.line === 1), '5000 多个字符之后的 GitHub 令牌应当报出')
  const long = j('x'.repeat(100_000), ' ', fake.aws)
  assert.ok(hits(long, 'dist/app.min.js').some((f) => f.rule === 'aws-access-key'), '10 万字符长行末尾的 AWS key 应当报出')
  const pw = j('a'.repeat(4001), ' ', K.password, '="', fake.strong, '"')
  assertHit(pw, 'data/one-line.json', fake.strong, '4001 个字符之后的口令赋值')
  const dir = tmpBase('longline')
  writeFile(path.join(dir, 'public', 'bundle.js'), j('// 第一行很短\n', 'var a=1;'.repeat(800), `var t="${fake.github}";`, 'var b=2;'.repeat(800), '\n'))
  const res = scan(dir)
  assert.deepEqual(fileLines(res.findings), [`${path.join('public', 'bundle.js')}#2`], `压成一行的脚本里的令牌应当报出，行号为 2，实际 ${JSON.stringify(res.findings)}`)
})

test('#20 L26 长行分块扫描：密钥落在任何位置（包括块与块的交界处）都要报出', () => {
  const total = 20_000
  const missed = []
  for (let at = 0; at <= total; at += 31) {
    const line = j(' '.repeat(at), fake.github, ' '.repeat(total - at))
    if (!hits(line, 'data/blob.txt').some((f) => f.rule === 'github-token')) missed.push(at)
  }
  assert.deepEqual(missed.slice(0, 20), [], `长行里这些位置上的 GitHub 令牌没有报出（偏移）：${missed.slice(0, 20).join('、')}${missed.length > 20 ? ` 等共 ${missed.length} 处` : ''}`)
})

test('#20 L26 二进制文件和超大文件按文件名判断：.p12、.key、id_ed25519、超大的 .pem 报出；其它二进制与超大文件不报', () => {
  const dir = tmpBase('binscan')
  const der = Buffer.from([0x30, 0x82, 0x0a, 0x00, 0x02, 0x01, 0x03, 0x00, 0xff, 0x10])
  writeFile(path.join(dir, 'certs', 'client.p12'), der)
  writeFile(path.join(dir, 'deploy', 'server.key'), der)
  writeFile(path.join(dir, 'keys', 'id_ed25519'), Buffer.concat([der, Buffer.from('openssh-key-v1')]))
  writeFile(path.join(dir, 'big', 'bundle.pem'), `${'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA'.repeat(2)}\n`.repeat(30_000))
  writeFile(path.join(dir, 'assets', 'blob.bin'), der)
  writeFile(path.join(dir, 'assets', 'logo.png'), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]), der]))
  writeFile(path.join(dir, 'logs', 'huge.txt'), 'nothing to see here\n'.repeat(150_000))
  assert.ok(fs.statSync(path.join(dir, 'big', 'bundle.pem')).size > 2 * 1024 * 1024, '测试自身：超大 .pem 应超过 2MB')
  assert.ok(fs.statSync(path.join(dir, 'logs', 'huge.txt')).size > 2 * 1024 * 1024, '测试自身：超大 .txt 应超过 2MB')
  const files = filesOf(scan(dir).findings)
  for (const want of [path.join('certs', 'client.p12'), path.join('deploy', 'server.key'), path.join('keys', 'id_ed25519'), path.join('big', 'bundle.pem')]) {
    assert.ok(files.includes(want), `${want} 是密钥类文件，二进制或超大也要按文件名报出（决定 2(5)），实际 ${JSON.stringify(files)}`)
  }
  for (const no of [path.join('assets', 'blob.bin'), path.join('assets', 'logo.png'), path.join('logs', 'huge.txt')]) {
    assert.ok(!files.includes(no), `${no} 不是密钥类文件，不应报出，实际 ${JSON.stringify(files)}`)
  }
  const r = spawnSync(process.execPath, [path.join(HERE, '..', 'secret-scan.mjs'), '--dir', dir, '--json'], { encoding: 'utf8' })
  assert.equal(r.status, 5, `扫到密钥类文件时命令退出码为 5${outOf(r)}`)
})

test('#20 Git 模式的文件枚举：已跟踪、已暂存、未跟踪且未忽略的新文件（含中文和空格的文件名）都扫；被忽略的与已删除的不扫', () => {
  const repo = path.join(tmpBase('gitscan'), 'repo')
  fs.mkdirSync(repo)
  gitIn(repo, ['init', '-q', '-b', 'main'])
  configRepo(repo)
  writeFile(path.join(repo, '.gitignore'), 'ignored.log\nnode_modules/\n')
  writeFile(path.join(repo, 'tracked.ts'), `export const gh = "${fake.github}"\n`)
  writeFile(path.join(repo, 'docs', '说明 文件.md'), `示例：${fake.aws}\n`)
  writeFile(path.join(repo, 'gone.ts'), `export const s = '${fake.slack}'\n`)
  gitIn(repo, ['add', '-A'])
  gitIn(repo, ['commit', '-q', '-m', 'init'])
  fs.rmSync(path.join(repo, 'gone.ts'))
  writeFile(path.join(repo, 'staged.ts'), `export const sk = '${fake.stripe}'\n`)
  gitIn(repo, ['add', 'staged.ts'])
  writeFile(path.join(repo, 'new-untracked.ts'), `export const hook = '${fake.slack}'\n`)
  writeFile(path.join(repo, 'ignored.log'), `${fake.github}\n`)
  writeFile(path.join(repo, 'node_modules', 'x', 'index.js'), `${fake.pem}\n`)
  const saved = { global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM }
  process.env.GIT_CONFIG_GLOBAL = os.devNull // 不让本机的全局忽略规则影响枚举
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  let result
  try {
    result = scan(repo, { viaGit: true })
  } finally {
    if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = saved.global
    if (saved.nosystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM
    else process.env.GIT_CONFIG_NOSYSTEM = saved.nosystem
  }
  assert.deepEqual(filesOf(result.findings), [path.join('docs', '说明 文件.md'), 'new-untracked.ts', 'staged.ts', 'tracked.ts'].sort(), `Git 模式应扫到已跟踪、已暂存与未跟踪的新文件，不扫被忽略的，实际 ${JSON.stringify(result.findings)}`)
})

// =====================================================================================
// 三、Workflow 脚本的非确定写法检查（L7 L17 L27）
//
// 总控决定 3：先去掉注释和字符串再匹配，覆盖 Date.now 及其空格、方括号变体、Date() 调用、不带参数或不带括号的
// new Date、Math.random、performance.now、crypto.randomUUID、crypto.getRandomValues；每种写法有命中与不命中
// （写在字符串或注释里）的测试。
// 做法：把 check-workflows.mjs 复制到临时项目，tools/workflows 下每个探针一个文件，跑一次 --json，看每个探针
// 有没有被报出。探针都是语法正确、没有 agent() 调用的最小脚本，被报出只可能是因为非确定写法。
// =====================================================================================

const WF_PROBES = {
  // 写在代码里：应当报出
  'h-date-now': 'const t = Date.now()',
  'h-date-now-space': 'const t = Date.now ()',
  'h-date-dot-space': 'const t = Date . now()',
  'h-date-bracket-single': "const t = Date['now']()",
  'h-date-bracket-double': 'const t = Date["now"]()',
  'h-date-now-ref': 'const clock = Date.now\nlog(clock)',
  'h-date-call': 'const s = Date()',
  'h-new-date-empty': 'const d = new Date()',
  'h-new-date-space': 'const d = new Date( )',
  'h-new-date-bare': 'const d = new Date;\nlog(d)',
  'h-math-random': 'const r = Math.random()',
  'h-math-random-space': 'const r = Math.random ()',
  'h-math-random-ref': 'const shuffled = [1, 2, 3].sort(Math.random)',
  'h-performance-now': 'const p = performance.now()',
  'h-random-uuid': 'const id = crypto.randomUUID()',
  'h-get-random-values': 'crypto.getRandomValues(new Uint8Array(8))',
  'h-template-expr': 'const s = `run-${Date.now()}`',
  'h-after-url-string': "const u = 'https://example.com/a'; const t = Date.now()",
  'h-after-apostrophe-comment': "// don't keep this\nconst t = Date.now()",
  // 写在注释或字符串里，或者根本不是非确定调用：不应报出
  'n-date-now-line-comment': '// Date.now() 会破坏续跑\nlog(1)',
  'n-date-block-comment': "/* Date.now () 与 Date['now']() 都不许用 */\nlog(1)",
  'n-date-now-string': "log('不要用 Date.now()')",
  'n-date-bracket-string': 'log("Date[\'now\']() 也不行")',
  'n-date-now-template-text': 'log(`模板里的文字 Date.now() 不算`)',
  'n-date-call-string': 'log("Date() 调用也会")',
  'n-to-date': 'const v = toDate(args)',
  'n-new-date-comment': '// new Date() 和 new Date 都不行\nlog(1)',
  'n-new-date-string': "const hint = 'new Date()'",
  'n-new-date-arg': 'const d = new Date(args.startedAt)',
  'n-new-date-zero': 'const d = new Date(0)',
  'n-math-random-comment': '// Math.random()\nlog(1)',
  'n-math-random-string': 'const s = "Math.random ()"',
  'n-performance-comment': '/* performance.now() */\nlog(1)',
  'n-random-uuid-string': "log('crypto.randomUUID()')",
  'n-get-random-values-string': 'const note = "crypto.getRandomValues(buf)"',
}

let wfResult = null
function workflowCheck() {
  if (wfResult) return wfResult
  const root = path.join(tmpBase('wf'), 'proj')
  writeFile(path.join(root, 'tools', 'accept', 'check-workflows.mjs'), fs.readFileSync(path.join(HERE, '..', 'check-workflows.mjs')))
  for (const [name, body] of Object.entries(WF_PROBES)) {
    writeFile(path.join(root, 'tools', 'workflows', `${name}.workflow.js`), `export const meta = {\n  name: '${name}',\n  description: '非确定写法探针',\n}\n${body}\n`)
  }
  const r = spawnSync(process.execPath, [path.join(root, 'tools', 'accept', 'check-workflows.mjs'), '--json'], { cwd: root, env: childEnv(), encoding: 'utf8', timeout: 120_000 })
  let out = null
  try {
    out = JSON.parse(r.stdout)
  } catch {
    out = null
  }
  assert.ok(out && Array.isArray(out.problems) && Array.isArray(out.checked), `check-workflows --json 应输出 {ok, checked, problems}${outOf(r)}`)
  const checked = out.checked.join('\n')
  for (const name of Object.keys(WF_PROBES)) assert.ok(checked.includes(`${name}.workflow.js`), `测试自身：探针 ${name} 应当被检查到`)
  const flagged = new Set()
  for (const p of out.problems) {
    const text = typeof p === 'string' ? p : JSON.stringify(p)
    for (const name of Object.keys(WF_PROBES)) if (text.includes(`${name}.workflow.js`)) flagged.add(name)
  }
  wfResult = { flagged, problems: out.problems }
  return wfResult
}
function expectWorkflow(hitNames, cleanNames, what) {
  const { flagged, problems } = workflowCheck()
  const missed = hitNames.filter((n) => !flagged.has(n))
  assert.deepEqual(missed, [], `${what}：这些探针在代码里用了非确定写法，应当报出：${missed.map((n) => WF_PROBES[n]).join(' ｜ ')}\n全部问题：${JSON.stringify(problems, null, 1)}`)
  const wrong = cleanNames.filter((n) => flagged.has(n))
  assert.deepEqual(wrong, [], `${what}：这些探针的写法在注释或字符串里（或不是非确定调用），不应报出：${wrong.map((n) => WF_PROBES[n]).join(' ｜ ')}\n全部问题：${JSON.stringify(problems, null, 1)}`)
}

test('L7 L17 L27 Date.now 及其空格、方括号变体、不带括号的引用：写在代码里报出，写在注释和字符串里不报', () => {
  expectWorkflow(
    ['h-date-now', 'h-date-now-space', 'h-date-dot-space', 'h-date-bracket-single', 'h-date-bracket-double', 'h-date-now-ref'],
    ['n-date-now-line-comment', 'n-date-block-comment', 'n-date-now-string', 'n-date-bracket-string', 'n-date-now-template-text'],
    'Date.now',
  )
})

test('L27 Date() 调用：写在代码里报出，写在字符串里不报；toDate() 之类的不报', () => {
  expectWorkflow(['h-date-call'], ['n-date-call-string', 'n-to-date'], 'Date()')
})

test('L7 L27 不带参数或不带括号的 new Date：写在代码里报出，写在注释和字符串里不报，带参数的不报', () => {
  expectWorkflow(['h-new-date-empty', 'h-new-date-space', 'h-new-date-bare'], ['n-new-date-comment', 'n-new-date-string', 'n-new-date-arg', 'n-new-date-zero'], 'new Date')
})

test('L7 L17 Math.random（含空格变体、不带括号的引用）：写在代码里报出，写在注释和字符串里不报', () => {
  expectWorkflow(['h-math-random', 'h-math-random-space', 'h-math-random-ref'], ['n-math-random-comment', 'n-math-random-string'], 'Math.random')
})

test('L7 L17 L27 performance.now：写在代码里报出，写在注释里不报', () => {
  expectWorkflow(['h-performance-now'], ['n-performance-comment'], 'performance.now')
})

test('L7 L17 L27 crypto.randomUUID：写在代码里报出，写在字符串里不报', () => {
  expectWorkflow(['h-random-uuid'], ['n-random-uuid-string'], 'crypto.randomUUID')
})

test('L7 crypto.getRandomValues：写在代码里报出，写在字符串里不报', () => {
  expectWorkflow(['h-get-random-values'], ['n-get-random-values-string'], 'crypto.getRandomValues')
})

test('L7 去掉注释和字符串时不能吞掉真正的代码：模板字符串 ${} 里的、URL 字符串之后的、带撇号的注释之后的调用都要报出', () => {
  expectWorkflow(['h-template-expr', 'h-after-url-string', 'h-after-apostrophe-comment'], [], '剥离注释与字符串')
})

// =====================================================================================
// 四、许可闸门（L9 L23）
//
// 总控决定 4：SPDX 表达式里 WITH 后的例外只认已知的放宽例外（LLVM-exception、Classpath-exception-2.0、
// GCC-exception-3.1 等）；Commons-Clause 等限制性附加条款一律禁用且不可豁免；license 字段为对象或数组的旧写法
// 要能解析；private:true 只跳过本工作区自己的包（按路径判断），已安装的第三方私有包照常检查；豁免的版本核对有测试。
// =====================================================================================

function installPkg(root, rel, pkg) {
  writeFile(path.join(root, rel, 'package.json'), JSON.stringify(pkg))
}
const kinds = (r) => r.violations.map((v) => [v.name, v.kind]).sort((a, b) => (a[0] < b[0] ? -1 : 1))

test('L9 WITH 后面是 Commons-Clause 之类的限制性附加条款：一律禁用，写了豁免也不放行', () => {
  for (const expr of ['Apache-2.0 WITH Commons-Clause', 'MIT WITH Commons-Clause-1.0', '(Apache-2.0 WITH Commons-Clause)', 'MIT AND (Apache-2.0 WITH Commons-Clause)']) {
    assert.equal(classify(expr), 'forbidden', `${expr} 带 Commons Clause（不得对外托管或商用），应判为禁用`)
  }
  const pkgs = [{ name: 'cc-lib', version: '1.0.0', license: 'Apache-2.0 WITH Commons-Clause' }]
  const waivers = [{ name: 'cc-lib', version: '1.0.0', license: 'Apache-2.0 WITH Commons-Clause', reason: '想用', approved_by: 'owner' }]
  const r = evaluate(pkgs, waivers)
  assert.equal(r.ok, false, '禁用的许可不能豁免')
  assert.deepEqual(kinds(r), [['cc-lib', 'forbidden']])
  assert.deepEqual(r.waived, [])
})

test('L9 已知的放宽例外按主许可算（LLVM-exception、Classpath-exception-2.0、GCC-exception-3.1）', () => {
  assert.equal(classify('Apache-2.0 WITH LLVM-exception'), 'allowed')
  assert.equal(classify('(Apache-2.0 WITH LLVM-exception) OR MIT'), 'allowed')
  assert.equal(classify('GPL-2.0-only WITH Classpath-exception-2.0'), 'conditional')
  assert.equal(classify('GPL-3.0-or-later WITH GCC-exception-3.1'), 'conditional')
})

test('L9 认不出来的 WITH 例外不能当成放宽、按主许可直接放行', () => {
  for (const expr of ['MIT WITH Totally-Made-Up-Exception', 'Apache-2.0 WITH Some-Vendor-Addendum-1.0']) {
    assert.notEqual(classify(expr), 'allowed', `${expr}：WITH 后面不是已知的放宽例外，不能按主许可判为 allowed`)
  }
})

test('L23 已安装的第三方私有包（private:true）照常检查：SSPL、BUSL、Elastic 的私有包被拦下', () => {
  const root = tmpBase('lic-private')
  installPkg(root, 'node_modules/good-lib', { name: 'good-lib', version: '1.0.0', license: 'MIT' })
  installPkg(root, 'node_modules/.pnpm/evil-db@1.0.0/node_modules/evil-db', { name: 'evil-db', version: '1.0.0', license: 'SSPL-1.0', private: true })
  installPkg(root, 'node_modules/priv-flat', { name: 'priv-flat', version: '2.0.0', license: 'BUSL-1.1', private: true })
  installPkg(root, 'node_modules/.pnpm/linked-priv@3.0.0/node_modules/linked-priv', { name: 'linked-priv', version: '3.0.0', license: 'Elastic-2.0', private: true })
  fs.symlinkSync(path.join('.pnpm', 'linked-priv@3.0.0', 'node_modules', 'linked-priv'), path.join(root, 'node_modules', 'linked-priv'))
  const names = collectPackages(root).map((p) => p.name)
  for (const n of ['evil-db', 'priv-flat', 'linked-priv']) assert.ok(names.includes(n), `已安装的第三方包 ${n} 声明了 private:true 也要收集进来检查，实际 ${JSON.stringify(names)}`)
  assert.deepEqual(kinds(evaluate(collectPackages(root))), [['evil-db', 'forbidden'], ['linked-priv', 'forbidden'], ['priv-flat', 'forbidden']])
  const r = spawnSync(process.execPath, [path.join(HERE, '..', 'license-gate.mjs'), '--root', root, '--json', '--waivers', path.join(root, 'none.json')], { encoding: 'utf8' })
  assert.equal(r.status, 5, `有禁用许可的依赖时命令退出码为 5${outOf(r)}`)
})

test('L23 本工作区自己的包（从 node_modules 链接到 packages/、apps/ 下）照旧跳过，即使没写许可或写了 UNLICENSED', () => {
  const root = tmpBase('lic-ws')
  writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'ws-root', version: '0.0.0', private: true }))
  writeFile(path.join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n  - "packages/*"\n')
  installPkg(root, 'packages/mylib', { name: '@ws/mylib', version: '0.0.1', private: true })
  installPkg(root, 'apps/web', { name: '@ws/web', version: '0.0.1', private: true, license: 'UNLICENSED' })
  installPkg(root, 'node_modules/good-lib', { name: 'good-lib', version: '1.0.0', license: 'MIT' })
  fs.mkdirSync(path.join(root, 'node_modules', '@ws'), { recursive: true })
  fs.symlinkSync(path.join('..', '..', 'packages', 'mylib'), path.join(root, 'node_modules', '@ws', 'mylib'))
  fs.symlinkSync(path.join('..', '..', 'apps', 'web'), path.join(root, 'node_modules', '@ws', 'web'))
  fs.mkdirSync(path.join(root, 'node_modules', '.pnpm', 'node_modules', '@ws'), { recursive: true })
  fs.symlinkSync(path.join('..', '..', '..', '..', 'packages', 'mylib'), path.join(root, 'node_modules', '.pnpm', 'node_modules', '@ws', 'mylib'))
  const names = collectPackages(root).map((p) => p.name)
  assert.ok(!names.includes('@ws/mylib') && !names.includes('@ws/web'), `工作区自己的包不过闸门，实际收集到 ${JSON.stringify(names)}`)
  assert.ok(names.includes('good-lib'))
  assert.equal(evaluate(collectPackages(root)).ok, true)
})

test('L23 豁免只对写明的版本有效；省略 version 时对所有版本有效', () => {
  const pkgs = [
    { name: 'copyleft-tool', version: '1.0.0', license: 'AGPL-3.0' },
    { name: 'copyleft-tool', version: '2.0.0', license: 'AGPL-3.0' },
  ]
  const w = { name: 'copyleft-tool', license: 'AGPL-3.0', reason: '独立进程，只经网络接口调用；改动公开在单独的仓库', approved_by: 'owner' }
  const pinned = evaluate(pkgs, [{ ...w, version: '1.0.0' }])
  assert.deepEqual(pinned.waived.map((p) => p.version), ['1.0.0'], '写了 version 的豁免只放行那个版本')
  assert.deepEqual(pinned.violations.map((p) => p.version), ['2.0.0'], '别的版本照样拦下')
  const other = evaluate(pkgs, [{ ...w, version: '3.0.0' }])
  assert.deepEqual(other.violations.map((p) => p.version), ['1.0.0', '2.0.0'], '版本对不上的豁免不算数')
  const any = evaluate(pkgs, [w])
  assert.equal(any.ok, true, '省略 version 的豁免对所有版本有效')
  assert.deepEqual(any.waived.map((p) => p.version), ['1.0.0', '2.0.0'])
})

test('L23 license 字段的旧写法能解析：对象 {type}、licenses 数组', () => {
  const root = tmpBase('lic-legacy')
  installPkg(root, 'node_modules/obj-mit', { name: 'obj-mit', version: '1.0.0', license: { type: 'MIT', url: 'https://opensource.org/licenses/MIT' } })
  installPkg(root, 'node_modules/arr-mit-apache', { name: 'arr-mit-apache', version: '1.0.0', licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] })
  installPkg(root, 'node_modules/arr-str', { name: 'arr-str', version: '1.0.0', licenses: ['ISC'] })
  installPkg(root, 'node_modules/obj-sspl', { name: 'obj-sspl', version: '1.0.0', license: { type: 'SSPL-1.0' } })
  installPkg(root, 'node_modules/arr-busl', { name: 'arr-busl', version: '1.0.0', licenses: [{ type: 'BUSL-1.1' }] })
  const r = evaluate(collectPackages(root))
  assert.equal(r.total, 5)
  assert.deepEqual(kinds(r), [['arr-busl', 'forbidden'], ['obj-sspl', 'forbidden']], '对象与数组写法的宽松许可放行，禁用许可拦下')
})

test('L23 license 字段本身写成数组的旧写法也能解析', () => {
  const root = tmpBase('lic-arr')
  installPkg(root, 'node_modules/license-arr-obj', { name: 'license-arr-obj', version: '1.0.0', license: [{ type: 'MIT' }] })
  installPkg(root, 'node_modules/license-arr-str', { name: 'license-arr-str', version: '1.0.0', license: ['Apache-2.0'] })
  installPkg(root, 'node_modules/license-arr-bad', { name: 'license-arr-bad', version: '1.0.0', license: [{ type: 'SSPL-1.0' }] })
  const r = evaluate(collectPackages(root))
  assert.deepEqual(kinds(r), [['license-arr-bad', 'forbidden']], `license 写成数组时也要读出许可，实际 ${JSON.stringify(r.violations)}`)
})

// =====================================================================================
// 五、统一验收的编排（L10 L16 L31）
//
// 总控决定 5：run.mjs 带 --with-audit 时，高危及以上通告让该步骤失败、pnpm accept 非零退出；中低危记 advisory。
// 总控决定 6：必过项一个都没跑（全被跳过）时判失败；报告列出因缺少脚本而被跳过的包；工作区里既没有 typecheck
// 也没有 test 脚本的包要么在配置里显式豁免（写明理由），要么判失败；加可选步骤 --with-build（默认不跑）构建 apps/admin。
//
// 做法：把 run.mjs 与 dep-audit.mjs 原样复制到临时项目（tools/accept 下的配置文件也原样复制），其余门禁脚本换成
// 立即成功的桩；各包的 tsc、vitest、next 与根目录的 biome 换成 sh 桩；PATH 最前面放一个假的 pnpm：pnpm audit
// 输出预先写好的通告，别的子命令直接成功。测的是 run.mjs 默认的、按目录结构生成的步骤清单。
// =====================================================================================

const SH_OK = '#!/bin/sh\nexit 0\n'
const STD_PACKAGES = [
  { dir: 'packages/alpha', name: '@t/alpha', scripts: { typecheck: 'tsc -p tsconfig.json --noEmit', test: 'vitest run' } },
  { dir: 'apps/admin', name: '@platform/admin', scripts: { typecheck: 'tsc -p tsconfig.json --noEmit', test: 'vitest run', build: 'next build' } },
]

/** pnpm audit --json 的输出（npm v6 格式）。advisories: [{module, severity, title}] */
function auditReport(advisories) {
  const counts = { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }
  const map = {}
  advisories.forEach((a, i) => {
    counts[a.severity] += 1
    const id = 1100001 + i
    map[id] = { id, module_name: a.module, severity: a.severity, title: a.title, vulnerable_versions: '<9.9.9', patched_versions: '>=9.9.9', url: `https://example.invalid/advisories/${id}`, findings: [{ version: '1.0.0', paths: [a.module] }] }
  })
  return { actions: [], advisories: map, muted: [], metadata: { vulnerabilities: counts, dependencies: advisories.length, devDependencies: 0, optionalDependencies: 0, totalDependencies: advisories.length } }
}

/** 换成桩的门禁脚本（统一验收把它们当作独立进程执行）；tools/accept 下其余文件原样复制 */
const GATE_STUBS = new Set(['license-gate.mjs', 'secret-scan.mjs', 'check-engineering.mjs', 'check-links.mjs', 'check-workflows.mjs', 'drill-backup.mjs', 'drill-stack.mjs'])
/** 桩：只在被当作脚本执行时退出（被 import 时什么也不做） */
const gateStub = (code, text = '') =>
  `import path from 'node:path'\nimport { fileURLToPath } from 'node:url'\nif (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {\n  process.stdout.write(${JSON.stringify(text)})\n  process.exit(${code})\n}\n`

function makeAcceptProject({ packages = STD_PACKAGES, advisories = [], failing = [] } = {}) {
  const base = tmpBase('accept')
  const root = path.join(base, 'proj')
  const fakeBin = path.join(base, 'bin')
  const acceptDir = path.join(HERE, '..')
  for (const f of fs.readdirSync(acceptDir)) {
    const src = path.join(acceptDir, f)
    if (!fs.statSync(src).isFile()) continue
    const dst = path.join(root, 'tools', 'accept', f)
    if (GATE_STUBS.has(f)) writeFile(dst, failing.includes(f) ? gateStub(1, '测试桩：故意失败\n') : gateStub(0))
    else writeFile(dst, fs.readFileSync(src))
  }
  fs.cpSync(path.join(REAL, 'tools', 'eng', 'lib'), path.join(root, 'tools', 'eng', 'lib'), { recursive: true })
  writeFile(path.join(root, 'tools', 'eng', 'cli.mjs'), gateStub(0))
  writeFile(path.join(root, 'package.json'), `${JSON.stringify({ name: 'accept-probe', private: true, type: 'module' }, null, 2)}\n`)
  writeFile(path.join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n  - "packages/*"\n')
  writeFile(path.join(root, 'node_modules', '.bin', 'biome'), SH_OK, 0o755)
  for (const p of packages) {
    const dir = path.join(root, p.dir)
    writeFile(path.join(dir, 'package.json'), `${JSON.stringify({ name: p.name, version: '0.0.0', private: true, scripts: p.scripts }, null, 2)}\n`)
    writeFile(path.join(dir, 'tsconfig.json'), '{ "compilerOptions": { "strict": true } }\n')
    for (const tool of ['tsc', 'vitest', 'next']) writeFile(path.join(dir, 'node_modules', '.bin', tool), SH_OK, 0o755)
  }
  const auditFile = writeFile(path.join(base, 'audit.json'), JSON.stringify(auditReport(advisories)))
  writeFile(path.join(fakeBin, 'pnpm'), `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = "audit" ]; then cat '${auditFile}'; exit ${advisories.length ? 1 : 0}; fi\ndone\nexit 0\n`, 0o755)
  for (const tool of ['npm', 'npx', 'next', 'turbo']) writeFile(path.join(fakeBin, tool), SH_OK, 0o755)
  return { root, fakeBin }
}

function runAccept(proj, args) {
  const r = spawnSync(process.execPath, [path.join(proj.root, 'tools', 'accept', 'run.mjs'), ...args], {
    cwd: proj.root,
    env: childEnv({ PATH: `${proj.fakeBin}${path.delimiter}${process.env.PATH ?? ''}`, CLAUDE_PROJECT_DIR: proj.root }),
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
const latestMd = (proj) => {
  try {
    return fs.readFileSync(path.join(proj.root, '.eng', 'runtime', 'accept', 'latest.md'), 'utf8')
  } catch {
    return ''
  }
}
const auditStep = (report) => (report?.steps ?? []).find((s) => /audit/.test(s.name))
const isBuildStep = (s) => /build/i.test(`${s.name} ${s.kind ?? ''}`)

test('L16 编排：全部通过时退出码 0；有必过项失败时退出码 1，failed_required 列出它', () => {
  const ok = runAccept(makeAcceptProject(), ['--json'])
  assert.equal(ok.status, 0, `各步骤的桩都成功，统一验收应通过${outOf(ok)}`)
  assert.equal(ok.report?.ok, true)
  const names = ok.report.steps.map((s) => s.name)
  for (const n of ['typecheck:alpha', 'test:alpha', 'typecheck:admin', 'test:admin', 'lint', 'gate:license', 'gate:secrets', 'check:engineering', 'check:links', 'check:workflows', 'eng:verify']) {
    assert.ok(names.includes(n), `默认步骤里应有 ${n}，实际 ${JSON.stringify(names)}`)
  }
  const bad = runAccept(makeAcceptProject({ failing: ['check-links.mjs'] }), ['--json'])
  assert.equal(bad.status, 1, `有必过项失败时退出码为 1${outOf(bad)}`)
  assert.equal(bad.report?.ok, false)
  assert.ok(bad.report.summary.failed_required.includes('check:links'), `failed_required 应列出 check:links，实际 ${JSON.stringify(bad.report.summary)}`)
  // 只跳过部分必过项（文档里的用法，如 --skip test:db）：其余照常跑、照结果判定
  const partial = runAccept(makeAcceptProject(), ['--skip', 'test:alpha', '--json'])
  assert.equal(partial.status, 0, `只跳过 test:alpha，其余必过项都通过，应当通过${outOf(partial)}`)
  assert.ok(!partial.report.steps.some((s) => s.name === 'test:alpha' && s.status === 'passed'), 'test:alpha 被跳过，不应执行')
})

test('L16 必过项一个都没跑（全被 --skip 跳过）时判失败，不能报“必过项全部通过”', () => {
  const proj = makeAcceptProject()
  const full = runAccept(proj, ['--json'])
  assert.equal(full.status, 0, `测试准备：先完整跑一遍拿到全部步骤名${outOf(full)}`)
  const names = full.report.steps.map((s) => s.name)
  const r = runAccept(proj, ['--skip', names.join(','), '--json'])
  assert.notEqual(r.status, 0, `--skip 跳过了全部 ${names.length} 个步骤，一个必过项都没跑，统一验收必须判失败（决定 6）${outOf(r)}`)
  if (r.report) assert.notEqual(r.report.ok, true, '报告的 ok 不能是 true')
})

test('L10 默认不跑依赖漏洞扫描（要联网，按需加 --with-audit）', () => {
  const r = runAccept(makeAcceptProject({ advisories: [{ module: 'left-pad-evil', severity: 'high', title: '原型污染（测试用的假通告）' }] }), ['--json'])
  assert.equal(r.status, 0, `不带 --with-audit 不跑依赖漏洞扫描${outOf(r)}`)
  assert.equal(auditStep(r.report), undefined, '默认的步骤里不应有依赖漏洞扫描')
})

test('L10 带 --with-audit 时，高危及以上的通告让依赖漏洞扫描这一步失败，pnpm accept 非零退出', () => {
  for (const severity of ['high', 'critical']) {
    const r = runAccept(makeAcceptProject({ advisories: [{ module: 'left-pad-evil', severity, title: '原型污染（测试用的假通告）' }] }), ['--with-audit', '--json'])
    assert.notEqual(r.status, 0, `有 ${severity} 通告时统一验收必须非零退出（决定 5；FRZ-08 要求依赖漏洞 0 条）${outOf(r)}`)
    assert.equal(r.report?.ok, false, `有 ${severity} 通告时报告的 ok 应为 false`)
    const step = auditStep(r.report)
    assert.ok(step, `带 --with-audit 时应有依赖漏洞扫描这一步，实际 ${JSON.stringify(r.report?.steps?.map((s) => s.name))}`)
    assert.equal(step.status, 'failed', `有 ${severity} 通告时这一步应判为失败，实际 ${JSON.stringify(step)}`)
  }
})

test('L10 带 --with-audit 时，只有中低危通告：统一验收通过，通告记为 advisory', () => {
  const advisories = [
    { module: 'slow-regex', severity: 'moderate', title: '正则回溯（测试用的假通告）' },
    { module: 'old-dep', severity: 'low', title: '信息泄露（测试用的假通告）' },
  ]
  const r = runAccept(makeAcceptProject({ advisories }), ['--with-audit', '--json'])
  assert.equal(r.status, 0, `只有中低危通告时不算失败（决定 5）${outOf(r)}`)
  assert.equal(r.report?.ok, true)
  assert.ok(auditStep(r.report), '带 --with-audit 时应有依赖漏洞扫描这一步')
  assert.match(JSON.stringify(r.report.summary?.advisory ?? null), /audit|moderate|slow-regex/i, `中低危通告应记进 summary.advisory，实际 ${JSON.stringify(r.report.summary)}`)
})

test('L31 既没有 typecheck 也没有 test 脚本、又没在配置里豁免的包：统一验收判失败，并点名这个包', () => {
  const proj = makeAcceptProject({ packages: [...STD_PACKAGES, { dir: 'packages/bare-zq', name: '@t/bare-zq', scripts: {} }] })
  const r = runAccept(proj, ['--json'])
  assert.notEqual(r.status, 0, `packages/bare-zq 两种脚本都没有、也没有豁免，必须判失败（决定 6）${outOf(r)}`)
  assert.match(`${r.stdout}\n${r.stderr}\n${latestMd(proj)}`, /bare-zq/, '报告里要点名 bare-zq')
})

test('L31 报告列出因缺少 typecheck 或 test 脚本而被跳过的包（只缺一种不算失败）', () => {
  const proj = makeAcceptProject({
    packages: [
      ...STD_PACKAGES,
      { dir: 'packages/notest-zq', name: '@t/notest-zq', scripts: { typecheck: 'tsc -p tsconfig.json --noEmit' } },
      { dir: 'packages/notc-zq', name: '@t/notc-zq', scripts: { test: 'vitest run' } },
    ],
  })
  const r = runAccept(proj, ['--json'])
  assert.equal(r.status, 0, `只缺一种脚本的包列为跳过，不算失败${outOf(r)}`)
  assert.ok(r.report, `--json 应输出报告${outOf(r)}`)
  const md = latestMd(proj)
  for (const name of ['notest-zq', 'notc-zq']) {
    // 去掉这个包真正执行了的那一步（typecheck:notest-zq / test:notc-zq），剩下的报告里还要提到它
    const rest = { ...r.report, steps: r.report.steps.filter((s) => !(s.name.endsWith(`:${name}`) && s.status === 'passed')) }
    const mdRest = md.split('\n').filter((l) => !(l.startsWith('|') && l.includes(`:${name} |`))).join('\n')
    assert.ok(JSON.stringify(rest).includes(name) || mdRest.includes(name), `报告里要列出因缺少脚本而被跳过的包 ${name}（决定 6），实际报告：${JSON.stringify(r.report)}`)
  }
})

test('L31 --with-build：默认不跑构建；加上 --with-build 才有构建 apps/admin 的步骤', () => {
  const proj = makeAcceptProject()
  const plain = runAccept(proj, ['--json'])
  assert.equal(plain.status, 0, `默认跑一遍应通过${outOf(plain)}`)
  assert.ok(!plain.report.steps.some(isBuildStep), `默认不跑构建，实际步骤 ${JSON.stringify(plain.report.steps.map((s) => s.name))}`)
  const withBuild = runAccept(proj, ['--with-build', '--json'])
  assert.ok(withBuild.report, `--with-build 应当是认得的参数，并照常输出报告${outOf(withBuild)}`)
  assert.ok(withBuild.report.steps.some(isBuildStep), `加 --with-build 后应有构建步骤，实际 ${JSON.stringify(withBuild.report.steps.map((s) => s.name))}`)
})
