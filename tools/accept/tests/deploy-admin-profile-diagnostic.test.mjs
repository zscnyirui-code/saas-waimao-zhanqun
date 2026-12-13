// DEPLOY-ADMIN-PROFILE / B-017，S2 补充：启动失败的日志不能包含配置内容或原始解析异常。
// 仅在隔离副本放入损坏的示例文本；不继承工作站变量，不读取项目的 .data，不启动真实服务。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

const root = resolve(import.meta.dirname, '../../..')
const launcher = 'infra/deploy/run-admin.mjs'

test('显式 local：配置 JSON 损坏时只输出固定的、简短的排障提示；不回显内容或解析异常，不启动 Next', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'admin-diagnostic-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  function target(name) {
    const path = join(dir, name)
    mkdirSync(dirname(path), { recursive: true })
    return path
  }
  for (const name of [launcher, 'tools/dev/app-env.mjs']) copyFileSync(join(root, name), target(name))
  writeFileSync(target('apps/admin/.next/BUILD_ID'), 'test-only')
  writeFileSync(target('apps/admin/node_modules/next/dist/bin/next'), "require('node:fs').writeFileSync('../../started', 'yes')")

  const messages = []
  for (const data of ['DEMO_A', '{"sample":DEMO_B}', '{"sample":']) {
    writeFileSync(target('.data/secrets.json'), data, { mode: 0o600 })
    const r = spawnSync(process.execPath, [launcher], {
      cwd: dir,
      env: { HOME: dir, PATH: join(dir, 'bin'), APP_PROFILE: 'local', NODE_ENV: 'production' },
      encoding: 'utf8',
      timeout: 15_000,
    })
    assert.ifError(r.error)
    assert.equal(r.signal, null)
    assert.equal(r.status, 3)
    assert.equal(existsSync(join(dir, 'started')), false)
    assert.equal(r.stdout, '')
    assert.doesNotMatch(r.stderr, /DEMO_[AB]|sample|SyntaxError|Unexpected|not valid JSON|JSON\.parse|position \d+|line \d+|column \d+/i)
    assert.match(r.stderr, /secrets\.json|密钥|配置/)
    assert.match(r.stderr, /^[^\r\n]{1,180}\n?$/u)
    messages.push(r.stderr)
  }
  assert.equal(new Set(messages).size, 1, '损坏内容和出错位置不同，提示也应完全一致')
})
