#!/usr/bin/env node
// 重建本机的开发数据库：删掉 platform 库再建一个空的，然后跑全部迁移。
// 什么时候用：开发期间改了已经应用过的迁移文件，或者迁移的应用顺序和文件顺序对不上，
// 迁移器会拒绝继续（它不许改已应用的迁移）。本机的开发库没有要保留的数据，重建最干净。
//
//   node tools/dev/db-reset.mjs --yes-drop-local-dev-db
//
// 只动 127.0.0.1 上、数据目录在本项目 .data/pg 里的那个数据库；别的一概不碰。
// 要连本机数据库端口：沙盒内跑不了，需对这条命令单独申请脱离沙盒。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const BIN = path.join(ROOT, '.tools', 'pg', 'bin')
const PG_DATA = path.join(ROOT, '.data', 'pg')
const PORT = Number(process.env.PGPORT || 54329)
const DB = process.env.PGDATABASE || 'platform'

function die(msg, code = 1) {
  process.stderr.write(`${msg}\n`)
  process.exit(code)
}
if (!process.argv.includes('--yes-drop-local-dev-db')) {
  die('这条命令会删掉本机开发库里的全部数据。确认要做，请加上 --yes-drop-local-dev-db', 2)
}
if ((process.env.APP_PROFILE ?? 'local') !== 'local') die(`APP_PROFILE 是 ${process.env.APP_PROFILE}：这条命令只用于本机开发库`, 2)
if (!/^[a-z][a-z0-9_]{0,62}$/.test(DB)) die(`库名不合法：${DB}`, 2)

// 确认端口上的确是本项目的数据库，才把口令交给它
let own = false
try {
  const lines = fs.readFileSync(path.join(PG_DATA, 'postmaster.pid'), 'utf8').split('\n')
  own = Number(lines[3]) === PORT && process.kill(Number(lines[0]), 0)
} catch {}
if (!own) die(`端口 ${PORT} 上没有本项目 .data/pg 的数据库在运行：先用 Preview 启动 stack`)

let secrets
try {
  secrets = JSON.parse(fs.readFileSync(path.join(ROOT, '.data', 'secrets.json'), 'utf8'))
} catch {
  die('读不到 .data/secrets.json')
}
const env = { ...process.env, PGPASSWORD: secrets.pg_superuser_password, PGHOST: '127.0.0.1', PGPORT: String(PORT), PGUSER: 'postgres', PGREQUIREAUTH: 'scram-sha-256', LC_ALL: 'C', TZ: 'UTC' }
const psql = (db, sql) => {
  const r = spawnSync(path.join(BIN, 'psql'), ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse', '-d', db, '-f', '-'], { env, encoding: 'utf8', input: sql })
  if (r.status !== 0) die(`SQL 执行失败：${(r.stderr || '').trim()}`)
  return (r.stdout || '').trim()
}

const before = psql('postgres', `SELECT count(*) FROM pg_database WHERE datname = '${DB}'`)
psql('postgres', `DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`)
psql('postgres', `CREATE DATABASE "${DB}" OWNER app_owner`)
psql(DB, 'CREATE EXTENSION IF NOT EXISTS vector')
process.stdout.write(`${before === '1' ? '已删除并重建' : '已新建'}数据库 ${DB}\n`)

// 迁移由不带超级权限的库所有者执行；超级用户的口令不交给迁移脚本。
// APP_PROFILE=local 要显式给：迁移脚本只在本机档位下才给全功能的 app_login 设口令（并恢复它的 LOGIN），
// 没写就按线上处理，会在动库之前拒绝（因为这里给了 PG_APP_PASSWORD）
const menv = {
  ...process.env,
  APP_PROFILE: 'local',
  DATABASE_OWNER_URL: `postgres://app_owner:${encodeURIComponent(secrets.pg_owner_password)}@127.0.0.1:${PORT}/${DB}`,
  PG_APP_PASSWORD: secrets.pg_app_password,
  PG_EDGE_PASSWORD: secrets.pg_edge_password,
  PG_ADMIN_PASSWORD: secrets.pg_admin_password,
  PG_OPS_PASSWORD: secrets.pg_ops_password,
  PG_WORKER_PASSWORD: secrets.pg_worker_password,
}
for (const k of ['DATABASE_URL', 'PLATFORM_DB_ONLY_RANGE', 'PGPASSWORD']) menv[k] = undefined
const m = spawnSync(process.execPath, [path.join(ROOT, 'packages', 'db', 'scripts', 'migrate.ts'), 'up', '--json'], { cwd: ROOT, env: menv, encoding: 'utf8' })
let out = null
try {
  out = JSON.parse((m.stdout || '').trim().split('\n').pop())
} catch {}
if (m.status !== 0 || !out?.ok) die(`迁移失败：${out?.error ?? (m.stderr || '').trim().split('\n').slice(-3).join(' / ')}`)
process.stdout.write(`迁移完成：应用了 ${out.applied.length} 个，最新 ${out.latest}\n`)

const eng = path.join(ROOT, 'tools', 'eng', 'cli.mjs')
if (out.latest && fs.existsSync(eng)) {
  spawnSync(process.execPath, [eng, 'db', 'set', '--migration-version', out.latest, '--migrated-at', new Date().toISOString(), '--actor', 'db-reset'], { cwd: ROOT, encoding: 'utf8' })
}
