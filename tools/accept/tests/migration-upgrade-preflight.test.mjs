// J4-MIGRATION-UPGRADE-PREFLIGHT：S2 独立验收。只向命令行交付离线合成清单，不从数据库取得任何信息。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../migration-upgrade-preflight.mjs', import.meta.url))
const repoMigrations = fileURLToPath(new URL('../../../packages/db/migrations/', import.meta.url))
const sha = (text) => createHash('sha256').update(text).digest('hex')
const row = (name, text) => ({ name, sha256: sha(text) })

// 模拟 #338 前后的编号拓扑；内容是合成的，不能把空库通过当成保留库也能前滚。
const a = '0001_base.sql'
const b = '0990_j5_provision_step_clock.sql'
const c = '1003_d2_platform_first_reply.sql'
const d = '1011_b3_story_revision.sql'
const files = { [d]: 'SELECT 4;', [a]: '-- 合成基线\r\nSELECT 1;\r\n', [c]: 'SELECT 3;', [b]: 'SELECT 2;' }
const applied = (...names) => names.map((name) => row(name, files[name]))
const invalid = { ok: false, error: 'invalid_input' }

function fixture(t, history, target = files) {
  const dir = mkdtempSync(join(tmpdir(), 'j4-offline-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'history only.json')
  const migrations = join(dir, 'sql files')
  mkdirSync(migrations)
  if (history !== undefined) writeFileSync(path, typeof history === 'string' ? history : JSON.stringify(history))
  for (const [name, sql] of Object.entries(target)) writeFileSync(join(migrations, name), sql)
  const snapshot = () =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .map((item) => {
        const file = join(item.parentPath, item.name)
        return [file, item.isDirectory() ? 'dir' : sha(readFileSync(file))]
      })
      .sort()
  const args = ['--history', path, '--migrations', migrations]
  return (exit, expected, argv = args) => {
    const before = snapshot()
    const result = spawnSync(process.execPath, [cli, ...argv], { encoding: 'utf8', cwd: dir, env: { NODE_NO_WARNINGS: '1' }, timeout: 15000 })
    assert.ifError(result.error)
    assert.deepEqual(snapshot(), before, '预检不得改写清单、SQL 或生成旁路文件')
    assert.equal(result.status, exit)
    assert.ok(!result.stdout.includes(dir) && !result.stderr.includes(dir), '输出不得泄漏离线清单或目录路径')
    assert.ok(!result.stdout.includes('J4_PRIVATE_FIXTURE') && !result.stderr.includes('J4_PRIVATE_FIXTURE'), '无效输入不得被回显')
    assert.deepEqual(JSON.parse(result.stdout), expected)
  }
}

function report(appliedCount, latestApplied, pending, { targetCount = 4, missing = [], modified = [], outOfOrder = [] } = {}) {
  return { ok: missing.length + modified.length + outOfOrder.length === 0, appliedCount, targetCount, latestApplied, pending, missing, modified, outOfOrder }
}

test('#338：已到 1003，不能补入 0990；不能用末尾待应用的 1011 掩盖前面的倒序', (t) => {
  fixture(t, applied(c, a))(1, report(2, c, [b, d], { outOfOrder: [b] }))
})

test('显式空历史只表示从零开始，所有目标都待应用', (t) => {
  fixture(t, [])(0, report(0, null, [a, b, c, d]))
})

test('顺序追加：清单乱序不影响最大编号，摘要按原始 UTF-8 和换行核对', (t) => {
  fixture(t, applied(c, b, a))(0, report(3, c, [d]))
})

test('已完整应用且重试时结果一致', (t) => {
  const verify = fixture(t, applied(b, d, a, c))
  const expected = report(4, d, [])
  verify(0, expected)
  verify(0, expected)
})

test('任意编号：同号换名既丢失旧文件又不是追加，不能按文件名字符串大小放行', (t) => {
  const old = '0543_aaa.sql'
  const next = '0543_zzz.sql'
  fixture(t, [row(old, 'SELECT 5;')], { [next]: 'SELECT 5;' })(1, report(1, old, [next], { targetCount: 1, missing: [old], outOfOrder: [next] }))
})

test('删除、摘要变化、事后插入和可追加并存时一次列全，结果稳定排序', (t) => {
  const history = [row('1005_absent.sql', 'gone'), row(c, 'changed'), row('0002_absent.sql', 'gone'), row(a, 'changed')]
  fixture(t, history)(1, report(4, '1005_absent.sql', [b, d], { missing: ['0002_absent.sql', '1005_absent.sql'], modified: [a, c], outOfOrder: [b] }))
})

test('只改已应用的 SQL 一字节仍然失败，不能只检查名称和顺序', (t) => {
  fixture(t, applied(a), { ...files, [a]: files[a] + ' ' })(1, report(1, a, [b, c, d], { modified: [a] }))
})

test('未指定迁移目录时从仓库位置取清单，不依赖调用方当前目录', (t) => {
  const names = readdirSync(repoMigrations)
    .filter((name) => name.endsWith('.sql'))
    .sort()
  assert.ok(names.includes(b) && names.includes(c) && names.includes(d))
  fixture(t, [])(0, report(0, null, names, { targetCount: names.length }), ['--history', 'history only.json'])
})

for (const [label, input] of [
  ['没有历史文件', undefined],
  ['历史空白', '  '],
  ['损坏 JSON', '[J4_PRIVATE_FIXTURE'],
  ['未核验的状态对象', { ok: true, applied: [], pending: [] }],
  ['非记录元素', [null]],
  ['缺少摘要', [{ name: a }]],
  ['错误长度', [{ name: a, sha256: 'a'.repeat(63) }]],
  ['大写摘要', [{ name: a, sha256: 'A'.repeat(64) }]],
  ['非十六进制摘要', [{ name: a, sha256: 'z'.repeat(64) }]],
  ['非法迁移名', [row('J4_PRIVATE_FIXTURE.sql', 'text')]],
  ['历史同名重复', applied(a, a)],
  ['历史同号重复', [...applied(a), row('0001_another.sql', 'other')]],
  ['含额外字段', [{ ...row(a, files[a]), note: 'J4_PRIVATE_FIXTURE' }]],
]) {
  test('拒绝无效证据：' + label, (t) => fixture(t, input)(2, invalid))
}

for (const [label, target] of [
  ['没有 SQL 文件', { 'note.txt': 'J4_PRIVATE_FIXTURE' }],
  ['目标文件名不合规', { '99_invalid.sql': 'SELECT 1;' }],
  ['目标同号重复', { ...files, '0990_second.sql': 'SELECT 1;' }],
  ['迁移器禁止的事务控制', { '2345_bad.sql': '-- J4_PRIVATE_FIXTURE\nCOMMIT;' }],
]) {
  test('拒绝无效目标：' + label, (t) => fixture(t, [], target)(2, invalid))
}

for (const [label, args] of [
  ['没有参数', []],
  ['缺少参数值', ['--history']],
  ['选项不是值', ['--history', '--migrations', 'sql files']],
  ['未定义选项', ['--history', 'history only.json', '--J4_PRIVATE_FIXTURE']],
  ['重复历史选项', ['--history', 'history only.json', '--history', 'history only.json']],
  ['重复目录选项', ['--history', 'history only.json', '--migrations', 'sql files', '--migrations', 'sql files']],
  ['不存在的目标目录', ['--history', 'history only.json', '--migrations', 'J4_PRIVATE_FIXTURE']],
]) {
  test('拒绝无效命令：' + label, (t) => fixture(t, [])(2, invalid, args))
}
