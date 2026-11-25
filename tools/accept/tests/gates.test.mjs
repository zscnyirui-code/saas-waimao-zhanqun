// 质量门禁的测试：许可闸门能拦下禁用许可的依赖，密钥扫描能拦下提交进来的密钥（FRZ-08 的验收）。
// 这个文件里的“密钥”都是运行时拼出来的假值，免得扫描器把测试文件自己报出来。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { classify, collectPackages, evaluate } from '../license-gate.mjs'
import { scan, scanText } from '../secret-scan.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const dirs = []
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gates-'))
  dirs.push(d)
  return d
}
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
})
function install(root, name, version, license) {
  const dir = path.join(root, 'node_modules', ...name.split('/'))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version, ...(license === undefined ? {} : { license }) }))
}
const run = (script, args) => spawnSync(process.execPath, [path.join(HERE, '..', script), ...args], { encoding: 'utf8' })

// ---------------------------------------------------------------- 许可闸门

test('许可分类：宽松许可直接可用，传染性许可有条件，限制多租户与托管的禁用', () => {
  for (const id of ['MIT', 'Apache-2.0', 'BSD-3-Clause', 'BSD-2-Clause', 'ISC', 'MPL-2.0', '0BSD']) assert.equal(classify(id), 'allowed', id)
  for (const id of ['AGPL-3.0', 'AGPL-3.0-only', 'GPL-3.0-or-later', 'GPL-2.0', 'LGPL-2.1']) assert.equal(classify(id), 'conditional', id)
  for (const id of ['SSPL-1.0', 'BUSL-1.1', 'Elastic-2.0', 'Sustainable Use License', 'UNLICENSED', 'PolyForm-Noncommercial-1.0.0', 'CC-BY-NC-4.0', 'SEE LICENSE IN LICENSE.md']) assert.equal(classify(id), 'forbidden', id)
  assert.equal(classify(''), 'forbidden', '没有声明许可')
  assert.equal(classify('My-Own-License'), 'unknown')
})

test('许可表达式：OR 可以任选其一，AND 都得满足', () => {
  assert.equal(classify('MIT OR GPL-3.0'), 'allowed')
  assert.equal(classify('(MIT OR Apache-2.0)'), 'allowed')
  assert.equal(classify('MIT AND GPL-3.0'), 'conditional')
  assert.equal(classify('MIT AND SSPL-1.0'), 'forbidden')
  assert.equal(classify('(MIT AND BSD-3-Clause) OR SSPL-1.0'), 'allowed')
  assert.equal(classify('GPL-2.0 WITH Classpath-exception-2.0'), 'conditional')
  assert.equal(classify('Apache-2.0 WITH LLVM-exception'), 'allowed')
})

test('闸门拦下禁用许可的依赖，命令退出码为 5', () => {
  const root = tmp()
  install(root, 'good-lib', '1.0.0', 'MIT')
  install(root, '@scope/also-good', '2.1.0', 'Apache-2.0')
  install(root, 'no-multi-tenant', '3.0.0', 'SSPL-1.0')
  const r = run('license-gate.mjs', ['--root', root, '--json', '--waivers', path.join(root, 'none.json')])
  assert.equal(r.status, 5)
  const out = JSON.parse(r.stdout)
  assert.equal(out.total, 3)
  assert.deepEqual(out.violations.map((v) => [v.name, v.kind]), [['no-multi-tenant', 'forbidden']])
})

test('没有声明许可的依赖被拦下', () => {
  const root = tmp()
  install(root, 'mystery', '0.0.1', undefined)
  const result = evaluate(collectPackages(root))
  assert.equal(result.ok, false)
  assert.equal(result.violations[0].kind, 'forbidden')
})

test('有条件的许可：没有豁免不过；豁免要写明理由和批准人；禁用的不能豁免', () => {
  const root = tmp()
  install(root, 'copyleft-tool', '1.0.0', 'AGPL-3.0')
  install(root, 'forbidden-tool', '1.0.0', 'BUSL-1.1')
  const pkgs = collectPackages(root)
  assert.deepEqual(evaluate(pkgs).violations.map((v) => v.name).sort(), ['copyleft-tool', 'forbidden-tool'])
  const incomplete = [{ name: 'copyleft-tool', license: 'AGPL-3.0', reason: '只经网络接口调用' }]
  assert.equal(evaluate(pkgs, incomplete).violations.length, 2, '没写批准人的豁免不算数')
  const waivers = [
    { name: 'copyleft-tool', license: 'AGPL-3.0', reason: '独立进程，只经网络接口调用；改动公开在单独的仓库', approved_by: 'owner' },
    { name: 'forbidden-tool', license: 'BUSL-1.1', reason: '想用', approved_by: 'owner' },
  ]
  const r = evaluate(pkgs, waivers)
  assert.deepEqual(r.violations.map((v) => v.name), ['forbidden-tool'])
  assert.deepEqual(r.waived.map((v) => v.name), ['copyleft-tool'])
  // 豁免是按许可给的：许可变了，旧豁免失效
  assert.equal(evaluate(pkgs, [{ ...waivers[0], license: 'AGPL-1.0' }]).violations.length, 2)
})

test('自托管系统的组件清单同样过闸门', () => {
  const root = tmp()
  install(root, 'good-lib', '1.0.0', 'MIT')
  fs.mkdirSync(path.join(root, 'infra'))
  fs.writeFileSync(path.join(root, 'infra', 'components.json'), JSON.stringify({ components: [{ name: 'some-workflow-engine', version: '1.2.3', license: 'Sustainable Use License' }] }))
  const r = run('license-gate.mjs', ['--root', root, '--json', '--waivers', path.join(root, 'none.json')])
  assert.equal(r.status, 5)
  assert.deepEqual(JSON.parse(r.stdout).violations.map((v) => v.name), ['some-workflow-engine'])
})

test('能认出 pnpm 的目录结构，并输出软件物料清单', () => {
  const root = tmp()
  const store = path.join(root, 'node_modules', '.pnpm', 'dep-a@1.0.0', 'node_modules', 'dep-a')
  fs.mkdirSync(store, { recursive: true })
  fs.writeFileSync(path.join(store, 'package.json'), JSON.stringify({ name: 'dep-a', version: '1.0.0', license: 'ISC' }))
  const sbomFile = path.join(root, 'sbom.json')
  const r = run('license-gate.mjs', ['--root', root, '--sbom', sbomFile])
  assert.equal(r.status, 0, r.stdout + r.stderr)
  const sbom = JSON.parse(fs.readFileSync(sbomFile, 'utf8'))
  assert.equal(sbom.bomFormat, 'CycloneDX')
  assert.deepEqual(sbom.components.map((c) => [c.name, c.version, c.licenses[0].expression, c.purl]), [['dep-a', '1.0.0', 'ISC', 'pkg:npm/dep-a@1.0.0']])
})

test('本仓库当前安装的依赖全部过闸门', () => {
  const r = run('license-gate.mjs', ['--json'])
  const out = JSON.parse(r.stdout)
  assert.deepEqual(out.violations, [])
  assert.equal(r.status, 0)
  assert.ok(out.total > 20)
})

// ---------------------------------------------------------------- 密钥扫描

const fake = {
  aws: `${'AKIA'}${'IOSFODNN7'}${'EXAMPLE'}`,
  pem: `-----BEGIN ${'RSA'} PRIVATE KEY-----`,
  github: `ghp_${'a1B2c3D4e5F6g7H8i9J0'.repeat(2)}`,
  anthropic: `sk-ant-${'api03-'}${'Zx9Kq2Lm8Vb4Nc6Rt1Yw'}`,
  password: ['Tr0ub4dor', '3xQz9', 'Lm2Vb'].join('-'),
}

test('扫描器认得出各类密钥，输出里打了码', () => {
  const cases = [
    ['aws-access-key', `aws_access_key_id = ${fake.aws}`],
    ['private-key', fake.pem],
    ['github-token', `GITHUB_TOKEN=${fake.github}`],
    ['anthropic-key', `const k = "${fake.anthropic}"`],
    ['url-with-password', `DATABASE_URL=postgres://app_owner:${fake.password}@db.internal:5432/platform`],
    ['assigned-secret', `password: "${fake.password}"`],
    ['assigned-secret', `SESSION_SECRET=${fake.password}`],
  ]
  for (const [rule, line] of cases) {
    const found = scanText(line, 'f.txt')
    assert.equal(found.length, 1, `应当报出：${rule}`)
    assert.equal(found[0].rule, rule)
    assert.equal(found[0].line, 1)
    for (const secret of Object.values(fake)) assert.ok(!found[0].match.includes(secret), '输出里不能带完整的密钥')
  }
})

test('占位符、引用环境变量、说明文字不算密钥', () => {
  const clean = [
    'DEEPSEEK_API_KEY=',
    'PASSWORD=changeme',
    'api_key: "your-api-key-here"',
    'const token = process.env.API_TOKEN',
    'password: secrets.pg_owner_password,',
    'DATABASE_URL=postgres://app_login@127.0.0.1:54329/platform',
    'token: "${TOKEN}"',
    'secret = <paste-your-secret>',
    '密钥隔离：每个系统只拿到它自己需要的密钥',
    'const passwordPolicy = "at least twelve characters"',
  ]
  for (const line of clean) assert.deepEqual(scanText(line, 'f.txt'), [], line)
})

test('行尾标了 secret-scan:allow 的那一行放过', () => {
  assert.equal(scanText(`key = ${fake.aws}`, 'f').length, 1)
  assert.deepEqual(scanText(`key = ${fake.aws} // secret-scan:allow 文档里的示例值`, 'f'), [])
})

test('扫一个目录：拦下提交进来的密钥，命令退出码为 5，报出文件和行号；跳过锁文件、二进制和 node_modules', () => {
  const dir = tmp()
  fs.writeFileSync(path.join(dir, 'ok.ts'), 'export const x = 1\n')
  fs.mkdirSync(path.join(dir, 'config'))
  fs.writeFileSync(path.join(dir, 'config', 'prod.env'), `# 生产\n\nAPI_TOKEN=${fake.github}\n`)
  fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), `integrity: ${fake.aws}\n`)
  fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(fake.aws)]))
  fs.mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'node_modules', 'x', 'k.js'), fake.pem)
  const result = scan(dir)
  assert.deepEqual(result.findings.map((f) => [f.file, f.line, f.rule]), [[path.join('config', 'prod.env'), 3, 'github-token']])
  const r = run('secret-scan.mjs', ['--dir', dir, '--json'])
  assert.equal(r.status, 5)
  assert.ok(!r.stdout.includes(fake.github))
  fs.rmSync(path.join(dir, 'config'), { recursive: true })
  assert.equal(run('secret-scan.mjs', ['--dir', dir]).status, 0)
})

test('本仓库当前没有提交进来的密钥', () => {
  const r = run('secret-scan.mjs', ['--json'])
  const out = JSON.parse(r.stdout)
  assert.deepEqual(out.findings, [])
  assert.equal(r.status, 0)
  assert.ok(out.scanned > 100)
})
