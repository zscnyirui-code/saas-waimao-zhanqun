// DEPLOY-ADMIN-PROFILE / B-017，dot1 S2。只复制启动器和开发环境构造器，所有输入均由夹具合成。
// server-init.sh 只作文本读取；不运行 Next、初始化、真实 SSH 或部署，不继承工作站环境。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

const root = resolve(import.meta.dirname, '../../..')
const launcher = 'infra/deploy/run-admin.mjs'
const initFile = 'infra/deploy/server-init.sh'
const init = readFileSync(join(root, initFile), 'utf8')
const version = init.match(/^INIT_VERSION=(\d+)$/m)?.[1]

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'admin-profile-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = (name) => join(dir, name)
  function write(name, body, mode = 0o600) {
    mkdirSync(dirname(path(name)), { recursive: true })
    writeFileSync(path(name), body, { mode })
  }
  function copy(name) {
    mkdirSync(dirname(path(name)), { recursive: true })
    copyFileSync(join(root, name), path(name))
  }
  function run(command, args, env) {
    const r = spawnSync(command, args, {
      cwd: dir,
      env: { HOME: dir, PATH: path('bin'), ...env },
      encoding: 'utf8',
      timeout: 15_000,
    })
    assert.ifError(r.error)
    assert.equal(r.signal, null)
    return { code: r.status, log: r.stdout + r.stderr }
  }
  return { path, copy, write, run }
}

const fixtures = Object.fromEntries(['pg_admin_password', 'session_secret', 'field_encryption_key'].map((key) => [key, 'test /# ' + key]))

function launch(t, profile, { nodeEnv, secrets = true, built = true } = {}) {
  const box = sandbox(t)
  box.copy(launcher)
  box.copy('tools/dev/app-env.mjs')
  if (secrets) box.write('.data/secrets.json', JSON.stringify(fixtures))
  if (built) box.write('apps/admin/.next/BUILD_ID', 'test-only')
  // 观察真实启动器的读操作，即使它能读到完整数据、随后自行退出，也不能误判为“拒绝发生在读之前”。
  box.write(
    'observe.mjs',
    `
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    for (const api of [fs, fs.promises]) {
      for (const name of ['readFileSync', 'readFile', 'createReadStream', 'open', 'openSync']) {
        const original = api[name]
        if (!original) continue
        api[name] = function (file, ...args) {
          if (String(file).endsWith('secrets.json')) fs.writeFileSync('read-attempt', 'yes')
          return original.call(this, file, ...args)
        }
      }
    }
    syncBuiltinESMExports()
  `,
  )
  // 替身是临时目录中唯一的 Next 文件；只记录合成环境中的验收字段。
  box.write(
    'apps/admin/node_modules/next/dist/bin/next',
    `
    const env = process.env
    const fields = ['APP_PROFILE', 'NODE_ENV', 'HOSTNAME', 'PORT', 'DB_ENTRY', 'DATABASE_URL', 'DATABASE_OWNER_URL', 'PGPASSWORD']
    const selected = Object.fromEntries(fields.map(key => [key, env[key]]))
    require('node:fs').writeFileSync('../../started', JSON.stringify({ argv: process.argv.slice(2), selected }))
  `,
  )
  const env = {
    DB_ENTRY: 'all',
    DATABASE_URL: 'test-inherited',
    DATABASE_OWNER_URL: 'test-owner',
    PGPASSWORD: 'test-superuser',
  }
  if (profile !== undefined) env.APP_PROFILE = profile
  if (nodeEnv !== undefined) env.NODE_ENV = nodeEnv
  const result = box.run(process.execPath, ['--import', './observe.mjs', launcher], env)
  const started = box.path('started')
  return {
    ...result,
    read: existsSync(box.path('read-attempt')),
    next: existsSync(started) ? JSON.parse(readFileSync(started, 'utf8')) : null,
  }
}

for (const [profile, nodeEnv] of [
  [undefined, undefined],
  [undefined, 'production'],
  [undefined, 'development'],
  ['', 'production'],
  ['  \t', 'production'],
  ['Local', 'production'],
  [' local', 'production'],
  ['local ', 'production'],
  ['preview', 'production'],
  ['staging', undefined],
  ['production', 'production'],
  ['test-profile-not-for-logs', 'development'],
]) {
  test('启动入口先拒绝 APP_PROFILE=' + JSON.stringify(profile) + '，父进程 NODE_ENV=' + nodeEnv, (t) => {
    const r = launch(t, profile, { nodeEnv })
    assert.deepEqual({ read: r.read, started: r.next !== null }, { read: false, started: false })
    assert.notEqual(r.code, 0)
    assert.match(r.log, /APP_PROFILE/)
    assert.doesNotMatch(r.log, /test-profile-not-for-logs|test-inherited|test-owner|test-superuser|test \/# /)
  })
}

test('显式 local：真实构造器使用后台登录角色，清理继承值并只让生产构建监听回环地址', (t) => {
  const r = launch(t, 'local', { nodeEnv: 'development' })
  assert.equal(r.code, 0, r.log)
  assert.equal(r.read, true, '必须能观测到正例中的密钥读取')
  assert.deepEqual(r.next, {
    argv: ['start', '--hostname', '127.0.0.1', '--port', '3100'],
    selected: {
      APP_PROFILE: 'local',
      NODE_ENV: 'production',
      HOSTNAME: '127.0.0.1',
      PORT: '3100',
      DB_ENTRY: 'admin',
      DATABASE_URL: 'postgres://app_login_admin:' + encodeURIComponent(fixtures.pg_admin_password) + '@127.0.0.1:54329/platform',
    },
  })
  assert.doesNotMatch(r.log, /test-inherited|test-owner|test-superuser|test \/# /)
})

for (const [name, options] of [
  ['缺密钥文件', { secrets: false }],
  ['缺构建产物', { built: false }],
]) {
  test('显式 local 仍拒绝' + name, (t) => {
    const r = launch(t, 'local', options)
    assert.equal(r.read, true)
    assert.notEqual(r.code, 0)
    assert.equal(r.next, null)
  })
}

test('只有后台的 systemd 服务段显式设置 local，不依靠注释、数据库服务或外部继承', () => {
  function profiles(name) {
    const start = init.indexOf('cat >/etc/systemd/system/waimao-' + name + '.service <<UNIT\n')
    assert.notEqual(start, -1)
    const unit = init.slice(start).split('\nUNIT\n')[0]
    const service = unit.split(/^\[Service\]$/m)[1]?.split(/^\[/m)[0]
    assert.ok(service)
    if (name === 'admin') assert.match(service, /^ExecStart=.*infra\/deploy\/run-admin\.mjs$/m)
    assert.doesNotMatch(service, /^\s*UnsetEnvironment=.*APP_PROFILE/m)
    return [...service.matchAll(/^\s*Environment=(.*)$/gm)]
      .flatMap(([, line]) => line.trim().split(/\s+/))
      .map((part) => part.replace(/["']/g, ''))
      .filter((part) => part.startsWith('APP_PROFILE='))
  }
  assert.deepEqual(profiles('stack'), [])
  assert.deepEqual(profiles('admin'), ['APP_PROFILE=local'])
})

test('systemd 服务变更必须提升部署前置检查读取的初始化版本，不能复用第 3 版', () => {
  assert.equal([...init.matchAll(/^INIT_VERSION=/gm)].length, 1)
  assert.ok(Number(version) > 3)
})

// 只在临时目录运行已有的前置检查。PATH 独立且仅含文本工具和三个本地替身，不运行 server-init。
for (const [label, have, expected] of [
  ['旧版 3', '3', 'false'],
  ['与脚本版本一致', version, 'true'],
]) {
  test('部署前置检查：' + label + ' → ready=' + expected, (t) => {
    const box = sandbox(t)
    const check = 'infra/deploy/ci-ssh-setup.sh'
    box.copy(check)
    box.copy(initFile)
    function stub(name, body) {
      box.write('bin/' + name, '#!/bin/sh\nset -eu\n' + body + '\n', 0o700)
    }
    stub('ssh-keyscan', 'echo test-host')
    stub('ssh-keygen', 'cat >/dev/null; echo "256 test-fingerprint"')
    stub('ssh', 'case "$2" in true) exit 0;; *".initialized"*) echo "$TEST_VERSION";; *) exit 91;; esac')
    for (const name of ['awk', 'cat', 'head', 'mkdir', 'sed', 'tr']) symlinkSync('/usr/bin/' + name, box.path('bin/' + name))
    const r = box.run('/bin/bash', [check], {
      TEST_VERSION: have,
      DEPLOY_HOST: 'example.invalid',
      DEPLOY_HOST_FINGERPRINT: 'test-fingerprint',
      DEPLOY_USER: 'test-user',
      DEPLOY_SSH_KEY: 'test-placeholder',
      GITHUB_OUTPUT: box.path('outputs'),
    })
    assert.equal(r.code, 0, r.log)
    assert.equal(readFileSync(box.path('outputs'), 'utf8').trim(), 'ready=' + expected)
  })
}
