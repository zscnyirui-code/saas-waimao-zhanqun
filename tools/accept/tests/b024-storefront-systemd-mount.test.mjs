// B024-STOREFRONT-SYSTEMD-MOUNT（J2-03 测试先行）：验证测试服 waimao-storefront.service 挂载、INIT_VERSION=5、
// run-storefront.mjs 最小权限 edge 登录角色、静态发布目录共享与 deploy.yml 双服务健康检查闭环（零修改既有锁测）。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

const ROOT = resolve(import.meta.dirname, '../../..')
const readText = (rel) => readFileSync(join(ROOT, rel), 'utf8')

test('B-024(1): server-init.sh 升级至 INIT_VERSION=5，声明 waimao-storefront.service 并通过 PartOf/Wants 与 waimao-admin 联动重启', () => {
  const init = readText('infra/deploy/server-init.sh')
  const ver = init.match(/^INIT_VERSION=(\d+)$/m)?.[1]
  assert.equal(ver, '5', 'server-init.sh 必须将 INIT_VERSION 升级为 5')
  assert.match(init, /storefront-static/, 'server-init.sh 必须初始化 /srv/waimao/storefront-static 静态产物目录')
  assert.match(init, /waimao-storefront\.service/, 'server-init.sh 必须安装并启用 waimao-storefront.service')
  assert.match(init, /PartOf=waimao-admin\.service/, 'waimao-storefront.service 必须声明 PartOf=waimao-admin.service 以随后台同步重启')
  assert.match(init, /Wants=waimao-stack\.service waimao-storefront\.service/, 'waimao-admin.service 必须声明 Wants 拉起买家站服务')
  assert.match(init, /ExecStart=\/usr\/bin\/env node infra\/deploy\/run-storefront\.mjs/, 'waimao-storefront 必须通过 run-storefront.mjs 启动')
  assert.match(init, /127\.0\.0\.1:3200/, 'nginx 配置必须包含转发至 127.0.0.1:3200 买家站服务的 server 块')
})

test('B-024(2): run-storefront.mjs 严格执行 APP_PROFILE=local 启动前守卫、使用 app_login_edge 最小权限角色且剥离高权连接串', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'storefront-launcher-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const put = (rel, body) => {
    const full = join(dir, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, body)
  }
  const copy = (rel) => {
    const full = join(dir, rel)
    mkdirSync(dirname(full), { recursive: true })
    copyFileSync(join(ROOT, rel), full)
  }

  copy('infra/deploy/run-storefront.mjs')
  copy('tools/dev/app-env.mjs')
  mkdirSync(join(dir, 'static-root'), { recursive: true })
  put(
    '.data/secrets.json',
    JSON.stringify({
      pg_edge_password: 'edge_pw_fixture_01',
      session_secret: 's'.repeat(40),
      field_encryption_key: 'f'.repeat(40),
    }),
  )
  put(
    'apps/storefront-worker/src/serve.ts',
    `
    import fs from 'node:fs'
    const keys = ['APP_PROFILE', 'NODE_ENV', 'HOST', 'PORT', 'DB_ENTRY', 'DATABASE_URL', 'STOREFRONT_SERVER_MODE', 'STOREFRONT_STATIC_ROOT', 'DATABASE_OWNER_URL', 'PGPASSWORD']
    const picked = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
    fs.writeFileSync('launched.json', JSON.stringify({ argv: process.argv.slice(2), picked }))
    `,
  )

  // 未显式设置 APP_PROFILE=local 时必须拒绝启动
  const bad = spawnSync(process.execPath, ['infra/deploy/run-storefront.mjs'], {
    cwd: dir,
    env: { HOME: dir, PATH: process.env.PATH, NODE_ENV: 'production' },
    encoding: 'utf8',
  })
  assert.notEqual(bad.status, 0)
  assert.equal(existsSync(join(dir, 'launched.json')), false)

  // 显式 APP_PROFILE=local 时使用 app_login_edge 角色并注入 STOREFRONT_STATIC_ROOT
  const good = spawnSync(process.execPath, ['infra/deploy/run-storefront.mjs'], {
    cwd: dir,
    env: {
      HOME: dir,
      PATH: process.env.PATH,
      APP_PROFILE: 'local',
      STOREFRONT_STATIC_ROOT: join(dir, 'static-root'),
      DATABASE_OWNER_URL: 'must-strip-owner',
      PGPASSWORD: 'must-strip-pgpassword',
    },
    encoding: 'utf8',
  })
  assert.equal(good.status, 0, good.stderr + good.stdout)
  const launched = JSON.parse(readFileSync(join(dir, 'launched.json'), 'utf8'))
  assert.equal(launched.picked.APP_PROFILE, 'local')
  assert.equal(launched.picked.NODE_ENV, 'production')
  assert.equal(launched.picked.HOST, '127.0.0.1')
  assert.equal(launched.picked.PORT, '3200')
  assert.equal(launched.picked.DB_ENTRY, 'edge')
  assert.equal(launched.picked.STOREFRONT_SERVER_MODE, 'live')
  assert.equal(launched.picked.STOREFRONT_STATIC_ROOT, join(dir, 'static-root'))
  assert.match(launched.picked.DATABASE_URL, /^postgres:\/\/app_login_edge:edge_pw_fixture_01@127\.0\.0\.1:54329\/platform$/)
  assert.equal(launched.picked.DATABASE_OWNER_URL, undefined)
  assert.equal(launched.picked.PGPASSWORD, undefined)
})

test('B-024(3): verify-storefront.sh 与 deploy.yml 接入买家站 /_api/health 失败关闭探针且通过 bash -n 校验', () => {
  const wf = readText('.github/workflows/deploy.yml')
  assert.match(wf, /verify-storefront\.sh/, 'deploy.yml 必须调用 infra/deploy/verify-storefront.sh 强校验买家站服务健康')
  const checkSyntax = spawnSync('bash', ['-n', join(ROOT, 'infra/deploy/verify-storefront.sh')], { encoding: 'utf8' })
  assert.equal(checkSyntax.status, 0, checkSyntax.stderr)
})
