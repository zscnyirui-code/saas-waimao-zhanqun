#!/usr/bin/env node
// 带上本机数据库的连接信息执行一条命令，密码从 .data/secrets.json 读，不出现在命令行和日志里。
//   node tools/dev/with-db-env.mjs [--real] -- <命令> [参数…]
// --real：让测试连真实的 PostgreSQL（TEST_DB=real），否则只注入连接串、测试仍用默认的 PGlite。
// 沙盒内连不了本机端口：带 --real 的命令需要单独申请脱离沙盒。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const argv = process.argv.slice(2)
const sep = argv.indexOf('--')
if (sep < 0 || sep === argv.length - 1) {
  process.stderr.write('用法：node tools/dev/with-db-env.mjs [--real] -- <命令> [参数…]\n')
  process.exit(2)
}
const flags = new Set(argv.slice(0, sep))
const cmd = argv.slice(sep + 1)
// 这里注入的是本机开发库的连接信息（含只给本机用的全功能登录角色 app_login），只用于本机档位
if ((process.env.APP_PROFILE ?? 'local') !== 'local') {
  process.stderr.write(`APP_PROFILE 是 ${process.env.APP_PROFILE}：这个工具只注入本机开发库的连接信息，只用于 APP_PROFILE=local\n`)
  process.exit(2)
}

let secrets
try {
  secrets = JSON.parse(fs.readFileSync(path.join(ROOT, '.data', 'secrets.json'), 'utf8'))
} catch {
  process.stderr.write('读不到 .data/secrets.json：先用 Preview 启动 stack，它会在首次启动时生成。\n')
  process.exit(1)
}
const port = process.env.PGPORT || '54329'
const db = process.env.PGDATABASE || 'platform'
const url = (user, pw, name = db) => `postgres://${user}:${encodeURIComponent(pw)}@127.0.0.1:${port}/${name}`
const env = {
  ...process.env,
  // 显式给出本机档位：全功能入口 all（connectFromEnv）与迁移脚本给 app_login 设口令，都只认显式的 APP_PROFILE=local，
  // 没写就按线上处理（迁移脚本会把 app_login 设成 NOLOGIN）
  APP_PROFILE: 'local',
  PGPORT: port,
  // 应用用的登录角色（全功能的那个，只在本机和测试里用）
  DATABASE_URL: url('app_login', secrets.pg_app_password),
  DB_ENTRY: 'all',
  // 迁移用的库所有者
  DATABASE_OWNER_URL: url('app_owner', secrets.pg_owner_password),
  // 测试：所有者负责建临时库和跑迁移，应用入口用登录角色连同一个临时库
  TEST_DATABASE_URL: url('app_owner', secrets.pg_owner_password, 'postgres'),
  TEST_APP_DATABASE_URL: url('app_login', secrets.pg_app_password, 'postgres'),
  SESSION_SECRET: secrets.session_secret,
  FIELD_ENCRYPTION_KEY: secrets.field_encryption_key,
}
if (flags.has('--real')) env.TEST_DB = 'real'

const child = spawn(cmd[0], cmd.slice(1), { cwd: process.cwd(), env, stdio: 'inherit' })
child.on('error', (e) => {
  process.stderr.write(`启动失败：${e.message}\n`)
  process.exit(1)
})
child.on('close', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
