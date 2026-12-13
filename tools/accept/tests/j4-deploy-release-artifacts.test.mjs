// J4-DEPLOY-RELEASE-MANIFEST · S2 补充。只使用临时合成材料，检验两棵构建子树的文件类型边界。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

const cli = resolve(import.meta.dirname, '../../../infra/deploy/release-manifest.mjs')
const commit = 'abcd1234'.repeat(5)
const output = {
  BUILD_ID: 'candidate',
  'build-manifest.json': '{}',
  'required-server-files.json': '{}',
  'routes-manifest.json': '{}',
  'prerender-manifest.json': '{}',
  'server/app-paths-manifest.json': '{}',
  'server/app/page.js': 'export default 1',
  'server/app/index.rsc': 'component',
  'server/app/index.html': '<p>example</p>',
  'server/app/health.body': 'body',
  'server/app/health.meta': '{}',
  'static/chunks/main.js': 'void 0',
  'static/chunks/style.css': 'p{}',
  'static/media/example.svg': '<svg/>',
  'static/media/example.woff2': Buffer.from([0, 255, 42]),
}

function create(t, extra) {
  const dir = mkdtempSync(join(tmpdir(), 'j4-artifacts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const stage = join(dir, 'stage')
  function write(path, data) {
    const to = join(stage, path)
    mkdirSync(dirname(to), { recursive: true })
    writeFileSync(to, data)
  }
  write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n")
  write('packages/db/migrations/0001_init.sql', 'SELECT 1;')
  for (const [path, data] of Object.entries(output)) write('apps/admin/.next/' + path, data)
  if (extra) write('apps/admin/.next/' + extra, 'SYNTHETIC_NONBUILD')
  const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), cli, 'create', stage, commit], {
    cwd: dir,
    env: { HOME: dir, NODE_NO_WARNINGS: '1', TSX_DISABLE_CACHE: '1' },
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.ifError(r.error)
  assert.equal(r.signal, null)
  assert.ok(!r.stderr.includes(dir) && !r.stderr.includes('SYNTHETIC_NONBUILD'))
  return r
}

test('允许服务端渲染产物、路由响应体及元数据、静态样式、图片和字体，指纹不能遗漏', (t) => {
  const r = create(t)
  assert.equal(r.status, 0)
  const files = Object.keys(output)
    .sort()
    .map((path) => ({ path, sha256: createHash('sha256').update(output[path]).digest('hex') }))
  assert.deepEqual(JSON.parse(r.stdout).files, files)
})

for (const name of [
  'server/runtime.log',
  'static/dump.sql',
  'server/db.sqlite',
  'static/old.bak',
  'server/credentials.json',
  'server/app/record.unknown',
  'static/chunks/archive.zip',
  'static/media/not-an-artifact',
]) {
  test('拒绝非构建文件，不得纳入指纹或静默略过：' + name, (t) => {
    const r = create(t, name)
    assert.equal(r.status, 2)
    assert.equal(r.stdout, '')
  })
}
