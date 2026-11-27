#!/usr/bin/env node
// 单独启动服务栈里登记的某一个应用（tools/dev/stack.config.json），不碰数据库迁移。
// 用途：迁移目录里有还没完成或没审查的迁移时，不能重启整个服务栈（它启动时会自动迁移真实开发库），
// 但又要在浏览器里看某个应用——就用这个，经 Preview 通道运行（.claude/launch.json 里的同名配置）。
//
//   node tools/dev/run-app.mjs admin
//
// 环境变量与服务栈给应用的一致：两边都经 tools/dev/app-env.mjs 的 buildAppEnv 构造（数据库登录角色按应用的 db 写法挑，
// 口令取自 .data/secrets.json；库所有者连接串与超级用户口令绝不交给应用）。
// 这里只读 secrets.json，绝不生成或改写它；数据库要已经由服务栈拉起。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAppEnv } from './app-env.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const PGPORT = Number(process.env.PGPORT || 54329)
const DB_NAME = process.env.PGDATABASE || 'platform'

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
let secrets
try {
  secrets = JSON.parse(fs.readFileSync(secretsFile, 'utf8'))
} catch (e) {
  secrets = null
  console.error(`.data/secrets.json 读不出来（${e.message}）。这里只读它、绝不改写；修好它或换回离线另存的那份（见 docs/SECURITY.md 第 3 节）。`)
  process.exit(3)
}
if (!secrets || typeof secrets !== 'object' || Array.isArray(secrets)) {
  console.error('.data/secrets.json 的内容不是一个对象。这里只读它、绝不改写；修好它或换回离线另存的那份（见 docs/SECURITY.md 第 3 节）。')
  process.exit(3)
}

const built = buildAppEnv({ baseEnv: process.env, def, secrets, pgPort: PGPORT, dbName: DB_NAME })
if (!built.ok) {
  console.error(built.code === 'missing_secret' ? `${built.message}：重启一次服务栈让它补上。` : built.message)
  process.exit(built.code === 'bad_db' ? 2 : 3)
}

const child = spawn(def.cmd, def.args || [], { cwd: path.join(ROOT, def.cwd || '.'), env: built.env, stdio: 'inherit' })
const stop = (sig) => child.kill(sig)
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
