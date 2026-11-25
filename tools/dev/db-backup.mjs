#!/usr/bin/env node
// 本机数据库的导出与恢复演练。要连本机数据库端口：沙盒内跑不了，需对这条命令单独申请脱离沙盒。
//   node tools/dev/db-backup.mjs dump [--out <文件>]        导出（自定义格式）。不带 --out 时写到环境变量 ENG_DB_DUMP_OUT
//   node tools/dev/db-backup.mjs verify-restore <导出文件>   恢复到一个临时库，逐表核对行数后删掉临时库
// 强制了行级安全的表，库所有者自己也读不到，所以导出与核对都用超级用户；密码从 .data/secrets.json 读，不出现在命令行里。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const BIN = path.join(ROOT, '.tools', 'pg', 'bin')
const PORT = process.env.PGPORT || '54329'
const DB = process.env.PGDATABASE || 'platform'

function die(msg, code = 1) {
  process.stderr.write(`${msg}\n`)
  process.exit(code)
}
let secrets
try {
  secrets = JSON.parse(fs.readFileSync(path.join(ROOT, '.data', 'secrets.json'), 'utf8'))
} catch {
  die('读不到 .data/secrets.json：先用 Preview 启动 stack。')
}
const env = { ...process.env, PGPASSWORD: secrets.pg_superuser_password, PGHOST: '127.0.0.1', PGPORT: PORT, PGUSER: 'postgres', LC_ALL: 'C', TZ: 'UTC' }
const run = (bin, args) => spawnSync(path.join(BIN, bin), args, { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const sql = (db, text) => {
  const r = run('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', db, '-c', text])
  if (r.status !== 0) die(`SQL 执行失败：${(r.stderr || '').trim()}`)
  return (r.stdout || '').trim()
}
/** 每张表的行数（精确计数；本机库很小） */
function rowCounts(db) {
  const tables = sql(db, "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p') ORDER BY 1").split('\n').filter(Boolean)
  const out = {}
  for (const t of tables) out[t] = Number(sql(db, `SELECT count(*) FROM public."${t.replace(/"/g, '""')}"`))
  return out
}

const [cmd, ...rest] = process.argv.slice(2)
if (cmd === 'dump') {
  const i = rest.indexOf('--out')
  const out = i >= 0 ? rest[i + 1] : process.env.ENG_DB_DUMP_OUT
  if (!out) die('用法：db-backup.mjs dump --out <文件>（或设置 ENG_DB_DUMP_OUT）', 2)
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
  const r = run('pg_dump', ['-Fc', '--no-owner', '-d', DB, '-f', path.resolve(out)])
  if (r.status !== 0) die(`pg_dump 失败：${(r.stderr || '').trim()}`)
  const counts = rowCounts(DB)
  process.stdout.write(`已导出 ${DB}：${Object.keys(counts).length} 张表，${Object.values(counts).reduce((a, b) => a + b, 0)} 行，${fs.statSync(path.resolve(out)).size} 字节 → ${out}\n`)
} else if (cmd === 'verify-restore') {
  const file = rest[0]
  if (!file || !fs.existsSync(file)) die('用法：db-backup.mjs verify-restore <导出文件>', 2)
  const scratch = `restore_check_${Date.now().toString(36)}`
  sql('postgres', `CREATE DATABASE "${scratch}"`)
  let ok = false
  try {
    const r = run('pg_restore', ['--no-owner', '--exit-on-error', '-d', scratch, path.resolve(file)])
    if (r.status !== 0) die(`pg_restore 失败：${(r.stderr || '').trim().split('\n').slice(-3).join(' / ')}`)
    const a = rowCounts(DB)
    const b = rowCounts(scratch)
    const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
    const diff = names.filter((n) => a[n] !== b[n]).map((n) => `${n}: 源库 ${a[n] ?? '无此表'}，恢复库 ${b[n] ?? '无此表'}`)
    // 行级安全、策略、触发器这些也得原样回来
    const meta = (db) => sql(db, "SELECT (SELECT count(*) FROM pg_policies WHERE schemaname='public') || '/' || (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal) || '/' || (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relforcerowsecurity)")
    const ma = meta(DB)
    const mb = meta(scratch)
    process.stdout.write(`恢复到临时库 ${scratch}：${names.length} 张表，行数差异 ${diff.length} 处；策略/触发器/强制行级安全的表数：源库 ${ma}，恢复库 ${mb}\n`)
    for (const d of diff.slice(0, 20)) process.stdout.write(`  差异 ${d}\n`)
    ok = diff.length === 0 && ma === mb
  } finally {
    sql('postgres', `DROP DATABASE IF EXISTS "${scratch}" WITH (FORCE)`)
  }
  process.stdout.write(ok ? '恢复演练通过：临时库已删除\n' : '恢复演练未通过\n')
  process.exit(ok ? 0 : 1)
} else die('用法：db-backup.mjs dump [--out <文件>] | verify-restore <导出文件>', 2)
