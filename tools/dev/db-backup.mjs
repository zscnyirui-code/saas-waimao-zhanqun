#!/usr/bin/env node
// 本机数据库的导出与恢复演练。要连本机数据库端口：沙盒内跑不了，需对这条命令单独申请脱离沙盒。
//   node tools/dev/db-backup.mjs dump [--out <文件>]        导出（自定义格式）。不带 --out 时写到环境变量 ENG_DB_DUMP_OUT
//   node tools/dev/db-backup.mjs verify-restore <导出文件>   恢复到一个临时库，逐表核对行数后删掉临时库（中途失败也删）
// 强制了行级安全的表，库所有者自己也读不到，所以导出与核对都用超级用户；口令从 .data/secrets.json 读，不出现在命令行里。
// 把口令交给数据库客户端之前，先核对端口上就是本项目 .data/pg 的数据库（postmaster.pid）；每次连接都只接受 SCRAM 认证
// （PGREQUIREAUTH）；连上之后再核对服务器报出的数据目录与系统标识，对不上就拒绝。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const BIN = path.join(ROOT, '.tools', 'pg', 'bin')
const PG_DATA = path.join(ROOT, '.data', 'pg')
const PORT = Number(process.env.PGPORT || 54329)
const DB = process.env.PGDATABASE || 'platform'

/** 出错就抛它，由最外层统一报错并设置退出码——不在中途 process.exit，finally 里的清理才一定会执行 */
class Stop extends Error {
  constructor(message, exitCode = 1) {
    super(message)
    this.exitCode = exitCode
  }
}
const die = (msg, code = 1) => {
  throw new Stop(msg, code)
}

function sameDir(a, b) {
  try {
    const x = fs.statSync(a)
    const y = fs.statSync(b)
    return x.isDirectory() && x.dev === y.dev && x.ino === y.ino
  } catch {
    return false
  }
}

/** 端口上是不是本项目 .data/pg 的数据库：postmaster.pid 的进程号（还活着）、数据目录、端口都要对得上。对得上返回 null，否则返回原因 */
function ownPostmasterProblem() {
  let lines
  try {
    lines = fs.readFileSync(path.join(PG_DATA, 'postmaster.pid'), 'utf8').split('\n')
  } catch {
    return '没有 .data/pg/postmaster.pid，本项目的数据库没在运行'
  }
  const pid = Number(lines[0])
  if (!Number.isInteger(pid) || pid <= 0) return 'postmaster.pid 里的进程号不对'
  try {
    process.kill(pid, 0)
  } catch (e) {
    if (e.code !== 'EPERM') return `postmaster.pid 里的进程 ${pid} 已经不在了`
  }
  if (Number(lines[3]) !== PORT) return `postmaster.pid 记着端口 ${String(lines[3]).trim() || '（空）'}，不是 ${PORT}`
  if (!sameDir(String(lines[1]).trim(), PG_DATA)) return `postmaster.pid 记着数据目录 ${String(lines[1]).trim() || '（空）'}，不是 ${PG_DATA}`
  return null
}

/** 本机数据目录的系统标识：优先用 pg_controldata，读不到再直接读 global/pg_control 开头的 8 个字节（小端） */
function localSystemId() {
  const r = spawnSync(path.join(BIN, 'pg_controldata'), ['-D', PG_DATA], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
  const m = /Database system identifier:\s*(\d+)/.exec(r.stdout || '')
  if (r.status === 0 && m) return m[1]
  try {
    const buf = fs.readFileSync(path.join(PG_DATA, 'global', 'pg_control'))
    return buf.length >= 8 ? buf.readBigUInt64LE(0).toString() : null
  } catch {
    return null
  }
}

let connEnv = null
/** 连数据库用的环境：超级用户口令只放在这里；只接受 SCRAM；去掉能把连接引到别处的继承变量 */
function pgEnv() {
  if (connEnv) return connEnv
  let secrets
  try {
    secrets = JSON.parse(fs.readFileSync(path.join(ROOT, '.data', 'secrets.json'), 'utf8'))
  } catch {
    die('读不到 .data/secrets.json：先用 Preview 启动 stack。')
  }
  if (!secrets?.pg_superuser_password) die('.data/secrets.json 里没有 pg_superuser_password。')
  connEnv = { ...process.env }
  for (const k of ['PGHOSTADDR', 'PGSERVICE', 'PGSERVICEFILE', 'PGPASSFILE', 'PGDATABASE', 'PGOPTIONS']) delete connEnv[k]
  // PGREQUIREAUTH：对方不用 SCRAM 认证就不连（与 stack.mjs 相同），免得把口令交给一个冒名占着端口的程序
  Object.assign(connEnv, { PGPASSWORD: secrets.pg_superuser_password, PGHOST: '127.0.0.1', PGPORT: String(PORT), PGUSER: 'postgres', PGREQUIREAUTH: 'scram-sha-256', LC_ALL: 'C', TZ: 'UTC' })
  return connEnv
}
const run = (bin, args, opts = {}) => spawnSync(path.join(BIN, bin), args, { env: pgEnv(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts })
/** SQL 经标准输入交给 psql，不放在命令行参数里 */
const psql = (db, text) => run('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse', '-d', db, '-f', '-'], { input: text })
function sql(db, text) {
  const r = psql(db, text)
  if (r.status !== 0) die(`SQL 执行失败（库 ${db}）：${(r.stderr || '').trim()}`)
  return (r.stdout || '').trim()
}

/** 交出口令之前与连上之后各核对一次：端口上就是本项目的数据库 */
function assertOwnDatabase() {
  const why = ownPostmasterProblem()
  if (why) die(`不能确认端口 ${PORT} 上是本项目 .data/pg 的数据库（${why}），不把口令交给它。先用 Preview 启动 stack。`)
  const dataDir = sql('postgres', 'SHOW data_directory')
  if (!sameDir(dataDir, PG_DATA)) die(`端口 ${PORT} 上的数据库的数据目录是 ${dataDir || '（读不到）'}，不是本项目的 ${PG_DATA}：拒绝继续。`)
  const serverId = sql('postgres', 'SELECT system_identifier FROM pg_control_system()')
  const localId = localSystemId()
  if (!localId || serverId !== localId) die(`端口 ${PORT} 上的数据库的系统标识 ${serverId || '（读不到）'} 与本项目 .data/pg 的 ${localId ?? '（读不到）'} 不一致：拒绝继续。`)
}

/** 每张表的行数（精确计数；本机库很小） */
function rowCounts(db) {
  const tables = sql(db, "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p') ORDER BY 1")
    .split('\n')
    .filter(Boolean)
  const out = {}
  for (const t of tables) out[t] = Number(sql(db, `SELECT count(*) FROM public."${t.replace(/"/g, '""')}"`))
  return out
}

function dump(rest) {
  const i = rest.indexOf('--out')
  const out = i >= 0 ? rest[i + 1] : process.env.ENG_DB_DUMP_OUT
  if (!out) die('用法：db-backup.mjs dump --out <文件>（或设置 ENG_DB_DUMP_OUT）', 2)
  assertOwnDatabase()
  const file = path.resolve(out)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const r = run('pg_dump', ['-Fc', '--no-owner', '-d', DB, '-f', file])
  if (r.status !== 0) {
    fs.rmSync(file, { force: true })
    die(`pg_dump 失败：${(r.stderr || '').trim()}`)
  }
  const counts = rowCounts(DB)
  process.stdout.write(`已导出 ${DB}：${Object.keys(counts).length} 张表，${Object.values(counts).reduce((a, b) => a + b, 0)} 行，${fs.statSync(file).size} 字节 → ${out}\n`)
  return 0
}

function verifyRestore(rest) {
  const file = rest[0]
  if (!file || !fs.existsSync(file)) die('用法：db-backup.mjs verify-restore <导出文件>', 2)
  assertOwnDatabase()
  const scratch = `restore_check_${Date.now().toString(36)}`
  sql('postgres', `CREATE DATABASE "${scratch}"`)
  let ok = false
  let dropped = true
  try {
    const r = run('pg_restore', ['--no-owner', '--exit-on-error', '-d', scratch, path.resolve(file)])
    if (r.status !== 0) die(`pg_restore 失败：${(r.stderr || '').trim().split('\n').slice(-3).join(' / ')}`)
    const a = rowCounts(DB)
    const b = rowCounts(scratch)
    const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
    const diff = names.filter((n) => a[n] !== b[n]).map((n) => `${n}: 源库 ${a[n] ?? '无此表'}，恢复库 ${b[n] ?? '无此表'}`)
    // 行级安全、策略、触发器这些也得原样回来
    const meta = (db) =>
      sql(
        db,
        "SELECT (SELECT count(*) FROM pg_policies WHERE schemaname='public') || '/' || (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal) || '/' || (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relforcerowsecurity)",
      )
    const ma = meta(DB)
    const mb = meta(scratch)
    process.stdout.write(`恢复到临时库 ${scratch}：${names.length} 张表，行数差异 ${diff.length} 处；策略/触发器/强制行级安全的表数：源库 ${ma}，恢复库 ${mb}\n`)
    for (const d of diff.slice(0, 20)) process.stdout.write(`  差异 ${d}\n`)
    ok = diff.length === 0 && ma === mb
  } finally {
    // 不管上面成功与否都删掉临时库，不留在本机集群里。这里不抛错，免得盖住上面真正的失败原因
    const r = psql('postgres', `DROP DATABASE IF EXISTS "${scratch}" WITH (FORCE)`)
    if (r.status !== 0) {
      dropped = false
      process.stderr.write(`临时库 ${scratch} 没能删掉，请手工删除：${(r.stderr || '').trim()}\n`)
    }
  }
  process.stdout.write(ok && dropped ? '恢复演练通过：临时库已删除\n' : `恢复演练未通过${dropped ? '（临时库已删除）' : ''}\n`)
  return ok && dropped ? 0 : 1
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  if (cmd === 'dump') return dump(rest)
  if (cmd === 'verify-restore') return verifyRestore(rest)
  return die('用法：db-backup.mjs dump [--out <文件>] | verify-restore <导出文件>', 2)
}

try {
  process.exitCode = main()
} catch (e) {
  process.stderr.write(`${e instanceof Stop ? e.message : e?.stack || e}\n`)
  process.exitCode = e instanceof Stop ? e.exitCode : 1
}
