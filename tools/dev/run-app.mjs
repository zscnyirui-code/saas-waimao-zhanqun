#!/usr/bin/env node
// 单独启动服务栈里登记的某一个应用（tools/dev/stack.config.json），不碰数据库迁移。
// 用途：迁移目录里有还没完成或没审查的迁移时，不能重启整个服务栈（它启动时会自动迁移真实开发库），
// 但又要在浏览器里看某个应用——就用这个，经 Preview 通道运行（.claude/launch.json 里的同名配置）。
//
//   node tools/dev/run-app.mjs admin
//
// 环境变量与服务栈给应用的一致（见 stack.mjs 的 startApp）：数据库登录角色按应用的 db 写法挑，密码取自 .data/secrets.json。
// 这里只读 secrets.json，绝不生成或改写它；数据库要已经由服务栈拉起。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const PGPORT = Number(process.env.PGPORT || 54329)
const DB_NAME = process.env.PGDATABASE || 'platform'
const DB_LOGINS = {
  edge: { role: 'app_login_edge', secret: 'pg_edge_password' },
  admin: { role: 'app_login_admin', secret: 'pg_admin_password' },
  ops: { role: 'app_login_ops', secret: 'pg_ops_password' },
  worker: { role: 'app_login_worker', secret: 'pg_worker_password' },
  all: { role: 'app_login', secret: 'pg_app_password' },
}

const name = process.argv[2]
const apps = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/dev/stack.config.json'), 'utf8')).apps ?? []
const def = apps.find((a) => a.name === name)
if (!def) {
  console.error(`stack.config.json 里没有叫 ${name ?? '（未指定）'} 的应用。可选：${apps.map((a) => a.name).join('、') || '（空）'}`)
  process.exit(2)
}

const secretsFile = path.join(ROOT, '.data/secrets.json')
if (!fs.existsSync(secretsFile)) {
  console.error('.data/secrets.json 不存在：先用 Preview 通道启动一次服务栈（stack），由它生成密钥并拉起数据库。')
  process.exit(3)
}
const secrets = JSON.parse(fs.readFileSync(secretsFile, 'utf8'))

const env = {
  ...process.env,
  APP_PROFILE: 'local',
  PORT: String(def.port),
  PGPORT: String(PGPORT),
  SESSION_SECRET: secrets.session_secret,
  FIELD_ENCRYPTION_KEY: secrets.field_encryption_key,
  ...(def.env || {}),
}
if (def.db) {
  const login = DB_LOGINS[def.db]
  if (!login) {
    console.error(`stack.config.json 里 ${def.name} 的 db 写法不对：${def.db}`)
    process.exit(2)
  }
  if (!secrets[login.secret]) {
    console.error(`.data/secrets.json 里缺少 ${login.secret}：重启一次服务栈让它补上。`)
    process.exit(3)
  }
  env.DB_ENTRY = def.db
  env.DATABASE_URL = `postgres://${login.role}:${encodeURIComponent(secrets[login.secret])}@127.0.0.1:${PGPORT}/${DB_NAME}`
}

const child = spawn(def.cmd, def.args || [], { cwd: path.join(ROOT, def.cwd || '.'), env, stdio: 'inherit' })
const stop = (sig) => child.kill(sig)
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
