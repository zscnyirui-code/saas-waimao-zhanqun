import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const ROOT = resolve(import.meta.dirname, '../../..')
const readText = (rel) => readFileSync(join(ROOT, rel), 'utf8')

test('run-www.mjs 与 run-ops.mjs 在未设或错误 APP_PROFILE 时必须在读密钥前 fail-closed 退出', (t) => {
  for (const launcher of ['infra/deploy/run-www.mjs', 'infra/deploy/run-ops.mjs']) {
    for (const profile of [undefined, '', 'production', 'staging']) {
      const dir = mkdtempSync(join(tmpdir(), 'deploy-multi-app-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      mkdirSync(join(dir, 'infra/deploy'), { recursive: true })
      mkdirSync(join(dir, 'tools/dev'), { recursive: true })
      copyFileSync(join(ROOT, launcher), join(dir, launcher))
      copyFileSync(join(ROOT, 'tools/dev/app-env.mjs'), join(dir, 'tools/dev/app-env.mjs'))

      const env = { HOME: dir, PATH: process.env.PATH ?? '' }
      if (profile !== undefined) env.APP_PROFILE = profile
      const res = spawnSync(process.execPath, [join(dir, launcher)], { cwd: dir, env, encoding: 'utf8', timeout: 10_000 })
      assert.notEqual(res.status, 0, `${launcher} 在 APP_PROFILE=${String(profile)} 时必须拒绝启动`)
      assert.match(res.stderr, /APP_PROFILE=local/, `${launcher} 应提示必须显式设置 APP_PROFILE=local`)
    }
  }
})

test('server-init.sh 配置 waimao-www/waimao-ops systemd 服务、升级 INIT_VERSION 并配置 residential-agent.com 三端反代', () => {
  const init = readText('infra/deploy/server-init.sh')
  const ver = Number(init.match(/^INIT_VERSION=(\d+)$/m)?.[1] ?? 0)
  assert.ok(ver >= 5, `INIT_VERSION 应至少升级至 5，当前为 ${ver}`)

  assert.match(init, /waimao-www\.service/)
  assert.match(init, /waimao-ops\.service/)
  assert.match(init, /infra\/deploy\/run-www\.mjs/)
  assert.match(init, /infra\/deploy\/run-ops\.mjs/)
  assert.match(init, /residential-agent\.com/)
  assert.match(init, /admin\.residential-agent\.com/)
  assert.match(init, /www\.residential-agent\.com/)
  assert.match(init, /ops\.residential-agent\.com/)
  assert.match(init, /proxy_pass http:\/\/127\.0\.0\.1:3100/)
  assert.match(init, /proxy_pass http:\/\/127\.0\.0\.1:3200/)
  assert.match(init, /proxy_pass http:\/\/127\.0\.0\.1:3300/)
  // 必须保留 default_server 80 块供 deploy.sh 校验 127.0.0.1 返回 401
  assert.match(init, /listen 80 default_server;/)
})

test('deploy.sh 构建 admin、www、ops 三端、通过 PartOf 级联重启且通过 bash -n 语法检查', () => {
  const init = readText('infra/deploy/server-init.sh')
  const deploy = readText('infra/deploy/deploy.sh')
  assert.match(deploy, /pnpm --filter @platform\/www run build/)
  assert.match(deploy, /pnpm --filter @platform\/ops run build/)
  assert.match(init, /PartOf=waimao-admin\.service/)
  assert.match(deploy, /127\.0\.0\.1:3200/)
  assert.match(deploy, /127\.0\.0\.1:3300\/api\/health/)

  for (const sh of ['infra/deploy/server-init.sh', 'infra/deploy/deploy.sh']) {
    const check = spawnSync('bash', ['-n', join(ROOT, sh)], { encoding: 'utf8' })
    assert.equal(check.status, 0, `${sh} bash -n 失败：${check.stderr}`)
  }
})

test('nginx-residential-agent.conf 模板涵盖三端域名与安全代理头', () => {
  const conf = readText('infra/deploy/nginx-residential-agent.conf')
  assert.match(conf, /server_name\s+residential-agent\.com\s+www\.residential-agent\.com;/)
  assert.match(conf, /server_name\s+admin\.residential-agent\.com;/)
  assert.match(conf, /server_name\s+ops\.residential-agent\.com;/)
  assert.match(conf, /proxy_set_header\s+X-Forwarded-Proto\s+\$scheme;/)
  // 所有者 2026-12-18 指示：官网对公众开放；admin./ops. 的访问密码改由应用内网页把关（DEPLOY-ACCESS-GATE-PAGE），模板不再引用 htpasswd
  assert.match(conf, /auth_basic\s+off;/)
  assert.doesNotMatch(conf, /auth_basic_user_file/)
})
