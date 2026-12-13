// J4-DEPLOY-RELEASE-MANIFEST · dot1 S2。专用暂存树完全合成；不读取工作区产物、运行数据库、部署或备份。
// 证明的是调用方声明的 SHA 与候选材料指纹的一致性，不是来源证明、可启动性或可回滚性。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

const cli = resolve(import.meta.dirname, '../../../infra/deploy/release-manifest.mjs')
const tsx = import.meta.resolve('tsx')
const commit = '1abc234d'.repeat(5)
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const build = 'apps/admin/.next/'
const sql = 'packages/db/migrations/'
const lock = 'pnpm-lock.yaml'
const pin = "lockfileVersion: '9.0'\n# J4_FIXTURE_BYTES\n"
const roots = ['build-manifest.json', 'routes-manifest.json', 'prerender-manifest.json', 'required-server-files.json']
const scripts = {
  '1003_feature.sql': 'SELECT 3;\n',
  '0001_base.sql': '-- 合成基线\r\nSELECT 1;\r\n',
  '0990_clock.sql': 'SELECT 2;',
}
const outputs = {
  'static/chunks/main.js': '// J4_FIXTURE_BYTES\n',
  'server/app/[...section]/page.js': 'export default 1',
  'server/app/api/health/route.js': 'export const GET = 1',
  'server/app-paths-manifest.json': '{}',
  'static/media/example.woff2': Buffer.from([0, 128, 255, 0]),
  ...Object.fromEntries(roots.map((key, index) => [key, JSON.stringify({ version: index + 1 })])),
  BUILD_ID: 'demo_42-A\n',
}

// 预期值只从夹具定义算，不信任待测工具回报的文件列表、排序或摘要。
function expected(files = outputs) {
  return (
    JSON.stringify({
      schema: 1,
      source: 'caller',
      commit,
      lockSha256: sha(pin),
      buildId: files.BUILD_ID.trimEnd(),
      files: Object.keys(files)
        .sort()
        .map((path) => ({ path, sha256: sha(files[path]) })),
      migrations: Object.keys(scripts)
        .sort()
        .map((name) => ({ name, sha256: sha(scripts[name]) })),
    }) + '\n'
  )
}

function stage(t) {
  const dir = mkdtempSync(join(tmpdir(), 'j4-inventory-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'staged files')
  const manifest = join(dir, 'expected.json')
  const path = (name) => join(root, name)
  function write(name, data) {
    mkdirSync(dirname(path(name)), { recursive: true })
    writeFileSync(path(name), data)
  }
  write(lock, pin)
  for (const [name, data] of Object.entries(outputs)) write(build + name, data)
  for (const [name, data] of Object.entries(scripts)) write(sql + name, data)
  writeFileSync(manifest, expected())
  function run(args, code, stdout = '') {
    const r = spawnSync(process.execPath, ['--import', tsx, cli, ...args], {
      cwd: dir,
      env: { HOME: dir, NODE_NO_WARNINGS: '1', TSX_DISABLE_CACHE: '1' },
      encoding: 'utf8',
      timeout: 15_000,
    })
    assert.ifError(r.error)
    assert.equal(r.signal, null)
    assert.equal(r.status, code)
    assert.equal(r.stdout, stdout)
    assert.ok(!r.stderr.includes(dir) && !r.stderr.includes(cli) && !r.stderr.includes('J4_FIXTURE_BYTES'), '不得输出绝对路径、输入内容或异常栈')
  }
  const create = (code, text) => run(['create', root, commit], code, text)
  const verify = (code) => run(['verify', root, commit, manifest], code)
  return { dir, root, manifest, path, write, run, create, verify }
}

test('完整清单按 POSIX 相对路径排序、原字节哈希，重复生成与独立复核无改写', (t) => {
  const box = stage(t)
  const snapshot = () =>
    readdirSync(box.dir, { recursive: true, withFileTypes: true })
      .map((e) => {
        const name = join(e.parentPath, e.name)
        return [name, e.isDirectory() ? 'dir' : sha(readFileSync(name))]
      })
      .sort()
  const before = snapshot()
  box.create(0, expected())
  box.verify(0)
  box.create(0, expected())
  assert.deepEqual(snapshot(), before)
})

test('BUILD_ID 可无换行并达到 128 字节；只保留结果摘要，不输出构建脚本或锁文件原文', (t) => {
  const box = stage(t)
  const id = 'a0_-'.repeat(32)
  box.write(build + 'BUILD_ID', id)
  box.create(0, expected({ ...outputs, BUILD_ID: id }))
})

for (const [name, change] of [
  ['锁文件变化', (s) => s.write(lock, pin + '# changed')],
  ['构建编号变化', (s) => s.write(build + 'BUILD_ID', 'other')],
  ['仅去掉编号末尾 LF，原字节仍不同', (s) => s.write(build + 'BUILD_ID', 'demo_42-A')],
  ['改写同长度后台脚本', (s) => s.write(build + 'server/app/[...section]/page.js', 'export default 2')],
  ['删除单个后台文件', (s) => rmSync(s.path(build + 'server/app/[...section]/page.js'))],
  ['新增深层静态产物', (s) => s.write(build + 'static/chunks/extra/chunk.js', 'void 0')],
  ['修改路由清单', (s) => s.write(build + 'routes-manifest.json', '{}')],
  ['移除较早的迁移', (s) => rmSync(s.path(sql + '0990_clock.sql'))],
  ['新增迁移', (s) => s.write(sql + '1011_story.sql', 'SELECT 4;')],
  ['迁移换行变化', (s) => s.write(sql + '0001_base.sql', scripts['0001_base.sql'].replaceAll('\r\n', '\n'))],
]) {
  test('复核不一致：' + name, (t) => {
    const box = stage(t)
    change(box)
    box.verify(1)
  })
}

test('声明的 SHA 与清单不一致，不能只比文件哈希', (t) => {
  const box = stage(t)
  box.run(['verify', box.root, 'b'.repeat(40), box.manifest], 1)
})

for (const [name, altered] of [
  ['截断', expected().slice(0, -3)],
  ['重复字段', expected().replace('{"schema":1', '{"schema":1,"schema":1')],
  ['额外声明', expected().replace('{"schema":1', '{"schema":1,"deployed":true')],
  ['非规范字节', expected().trimEnd()],
  ['无效 UTF-8', Buffer.from([255, 254])],
  ['损坏内容不得回显', 'J4_FIXTURE_BYTES'],
]) {
  test('按精确字节拒绝清单：' + name, (t) => {
    const box = stage(t)
    writeFileSync(box.manifest, altered)
    box.verify(1)
  })
}

for (const [name, change] of [
  ...[lock, ...roots.map((n) => build + n), build + 'BUILD_ID', build + 'server', build + 'static', sql].map((file) => [
    '缺失 ' + file,
    (s) => rmSync(s.path(file), { recursive: true }),
  ]),
  ['空锁文件', (s) => s.write(lock, '')],
  ['空根清单', (s) => s.write(build + 'build-manifest.json', '')],
  ['静态树只有空脚本与非脚本文件', (s) => s.write(build + 'static/chunks/main.js', '')],
  ['后台树没有脚本', (s) => rmSync(s.path(build + 'server/app'), { recursive: true })],
  [
    '迁移目录为空',
    (s) => {
      for (const n of Object.keys(scripts)) rmSync(s.path(sql + n))
    },
  ],
  ['空迁移', (s) => s.write(sql + '0001_base.sql', '')],
  ['重复迁移编号', (s) => s.write(sql + '0990_another.sql', 'SELECT 9;')],
  ['正式迁移器不允许自管事务', (s) => s.write(sql + '1011_invalid.sql', 'BEGIN; SELECT 0; COMMIT;')],
  ['非法 UTF-8 迁移不能按替换字符哈希', (s) => s.write(sql + '0001_base.sql', Buffer.from([255]))],
  ['根目录夹带材料', (s) => s.write('extra.txt', 'J4_FIXTURE_BYTES')],
  ['暂存迁移混入其他文件', (s) => s.write(sql + 'notes.txt', 'none')],
  ['后台构建根额外缓存', (s) => s.write(build + 'cache/unused', 'none')],
  ...['.hidden', 'node_modules/example/index.js', 'test.pem', 'demo.key', 'secrets.json', 'with\\slash.js', 'two\nlines.js'].map((part) => [
    '不在白名单内的文件名 ' + JSON.stringify(part),
    (s) => s.write(build + 'server/' + part, 'J4_FIXTURE_BYTES'),
  ]),
  ...['', ' ', 'ABC\n\n', 'alpha beta', 'a'.repeat(129)].map((id) => [
    '非法 BUILD_ID ' + JSON.stringify(id.slice(0, 12)),
    (s) => s.write(build + 'BUILD_ID', id),
  ]),
  ['跨目录软链接', (s) => symlinkSync(s.manifest, s.path(build + 'static/linked.js'))],
  [
    '目录软链接',
    (s) => {
      const from = s.path(build + 'server')
      const to = join(s.dir, 'relocated')
      renameSync(from, to)
      symlinkSync(to, from)
    },
  ],
  ['外部硬链接', (s) => linkSync(s.path(lock), join(s.dir, 'alias'))],
  ['路径深度越界', (s) => s.write(build + 'static/' + 'a/'.repeat(35) + 'x.js', 'ok')],
  ['路径长度越界', (s) => s.write(build + 'static/' + ('p'.repeat(180) + '/').repeat(3) + 'x.js', 'ok')],
  ['单个构建材料超过 32 MiB', (s) => truncateSync(s.path(build + 'static/chunks/main.js'), 32 * 1024 * 1024 + 1)],
  ['单个迁移超过 1 MiB', (s) => truncateSync(s.path(sql + '0001_base.sql'), 1024 * 1024 + 1)],
]) {
  test('拒绝不完整或越界的暂存树：' + name, (t) => {
    const box = stage(t)
    change(box)
    box.create(2)
  })
}

for (const [name, change] of [
  [
    '软链接',
    (s) => {
      const to = join(s.dir, 'relocated.json')
      renameSync(s.manifest, to)
      symlinkSync(to, s.manifest)
    },
  ],
  ['硬链接', (s) => linkSync(s.manifest, join(s.dir, 'alias.json'))],
  ['缺失', (s) => rmSync(s.manifest)],
  ['超过 8 MiB', (s) => truncateSync(s.manifest, 8 * 1024 * 1024 + 1)],
]) {
  test('复核拒绝无效的外部清单文件：' + name, (t) => {
    const box = stage(t)
    change(box)
    box.verify(2)
  })
}

test('不允许用软链接作为暂存根', (t) => {
  const box = stage(t)
  const alias = join(box.dir, 'alias')
  symlinkSync(box.root, alias)
  box.run(['create', alias, commit], 2)
})

for (const value of [commit.toUpperCase(), commit.slice(0, 12), '0'.repeat(40), 'g'.repeat(40)]) {
  test('不接受无效调用方提交：' + value, (t) => {
    const box = stage(t)
    box.run(['create', box.root, value], 2)
  })
}

test('必须明确选择命令并提供全部参数，不能默认使用当前目录或写文件', (t) => {
  const box = stage(t)
  box.run(['verify', box.root, commit], 2)
  box.run(['create', box.root, commit, box.manifest], 2)
  box.run(['deploy', box.root, commit], 2)
})
