#!/usr/bin/env node
// 开发服务栈：一个进程托管本机的 PostgreSQL 与各个应用，并提供状态页。
// 由 .claude/launch.json 经 Desktop 的 Preview 通道启动（在 Bash 沙盒之外），
// 因为沙盒内既不能监听端口，也不能创建 PostgreSQL 需要的共享内存。
// 只用 node: 内置模块。安全边界：只监听 127.0.0.1；没有任何“执行任意命令”的接口。
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAppEnv } from './app-env.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const DATA = path.join(ROOT, '.data')
const PG_BIN = path.join(ROOT, '.tools', 'pg', 'bin')
const PG_DATA = path.join(DATA, 'pg')
const LOG_DIR = path.join(DATA, 'logs')
const SECRETS = path.join(DATA, 'secrets.json')
const RUNTIME = path.join(ROOT, '.eng', 'runtime')
const HEARTBEAT = path.join(RUNTIME, 'services.json')
const CONFIG = path.join(ROOT, 'tools', 'dev', 'stack.config.json')
// 命令行参数：--port <状态页端口>（优先于 PORT）、--no-apps（只起数据库、迁移和状态页；测试服务器的应用各有自己的 systemd 服务）
const ARGS = process.argv.slice(2)
const PORT = Number((ARGS.includes('--port') && ARGS[ARGS.indexOf('--port') + 1]) || process.env.PORT || 4000)
const NO_APPS = ARGS.includes('--no-apps')
const PGPORT = Number(process.env.PGPORT || 54329)
const DB_NAME = process.env.PGDATABASE || 'platform'
const ONLY = (process.env.STACK_ONLY || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)

const services = new Map() // name -> {name,kind,status,pid,port,started_at,restarts,detail,url,log:[]}
let shuttingDown = false

function now() {
  return new Date().toISOString()
}
function log(name, line) {
  const s = services.get(name)
  const text = `[${now()}] ${line}`
  if (s) {
    s.log.push(text)
    if (s.log.length > 300) s.log.splice(0, s.log.length - 300)
  }
  try {
    fs.appendFileSync(path.join(LOG_DIR, `${name}.log`), text + '\n')
  } catch {}
  process.stdout.write(`${name} | ${line}\n`)
}
function svc(name, kind, extra = {}) {
  const s = { name, kind, status: 'starting', pid: null, port: null, started_at: null, restarts: 0, detail: '', url: null, log: [], ...extra }
  services.set(name, s)
  return s
}
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, file)
}
function heartbeat() {
  const body = {
    updated_at: now(),
    supervisor_pid: process.pid,
    dashboard_port: PORT,
    host: os.hostname(),
    services: [...services.values()].map(({ log: _l, proc: _p, ...rest }) => rest),
  }
  try {
    writeAtomic(HEARTBEAT, JSON.stringify(body, null, 2))
  } catch {}
}
/** 集群一旦建好就不能自动重生的密钥：数据库超级用户口令、字段加密密钥 */
const BOUND_KEYS = ['pg_superuser_password', 'field_encryption_key']
const SECRET_KEYS = [
  'pg_superuser_password',
  'pg_owner_password',
  'pg_app_password',
  'pg_edge_password',
  'pg_admin_password',
  'pg_ops_password',
  'pg_worker_password',
  'session_secret',
  'field_encryption_key',
]
function loadSecrets() {
  let s = {}
  // secrets.json 不进备份（docs/SECURITY.md 第 3 节）：报错只能让人修好它，或换回所有者离线另存的那份
  const OFFLINE = '这个文件不在任何备份里：请修好它，或换回你离线另存的那份（见 docs/SECURITY.md 第 3 节）'
  const present = fs.existsSync(SECRETS)
  if (present) {
    // 文件在、却读不出来：绝不能当它不存在而整份重新生成——那会让已有的数据库连不上、已加密的字段再也解不开
    try {
      s = JSON.parse(fs.readFileSync(SECRETS, 'utf8'))
    } catch (e) {
      throw new Error(`.data/secrets.json 存在但读不出来或不是合法的 JSON（${e.message}）。本进程不会覆盖它。${OFFLINE}。`)
    }
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error(`.data/secrets.json 的内容不是一个对象。本进程不会覆盖它。${OFFLINE}。`)
  }
  const clusterExists = fs.existsSync(path.join(PG_DATA, 'PG_VERSION'))
  const lost = BOUND_KEYS.filter((k) => !s[k])
  if (clusterExists && lost.length) {
    const what = present ? `.data/secrets.json 里缺少 ${lost.join('、')}` : '.data/secrets.json 不见了'
    throw new Error(
      `数据库目录 .data/pg 已经存在，但 ${what}。${lost.join('、')} 不能重新生成（旧数据会连不上或解不开），本进程不会凭空生成新的 secrets.json。` +
        `secrets.json 不在任何备份里：请放回你离线另存的那份；没有另存的话，按 docs/SECURITY.md 第 3 节重设数据库超级用户口令，已加密的字段将无法解密。`,
    )
  }
  let changed = false
  for (const k of SECRET_KEYS) {
    if (!s[k]) {
      s[k] = crypto.randomBytes(32).toString('base64url')
      changed = true
    }
  }
  if (changed) {
    fs.mkdirSync(DATA, { recursive: true })
    const tmp = `${SECRETS}.tmp-${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, SECRETS)
  }
  // 每次启动都核对权限：只有本人可读写
  if ((fs.statSync(SECRETS).mode & 0o077) !== 0) fs.chmodSync(SECRETS, 0o600)
  return s
}
/** 本地算出 SCRAM-SHA-256 口令摘要：发给数据库的是摘要，明文口令不进 SQL、不进日志（与 packages/db/src/scram.ts 同一算法） */
function scramVerifier(password, salt = crypto.randomBytes(16), iterations = 4096) {
  const salted = crypto.pbkdf2Sync(password.normalize('NFKC'), salt, iterations, 32, 'sha256')
  const clientKey = crypto.createHmac('sha256', salted).update('Client Key').digest()
  const storedKey = crypto.createHash('sha256').update(clientKey).digest()
  const serverKey = crypto.createHmac('sha256', salted).update('Server Key').digest()
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`
}
function scramMatches(verifier, password) {
  const m = /^SCRAM-SHA-256\$(\d+):([A-Za-z0-9+/=]+)\$/.exec(verifier || '')
  return !!m && scramVerifier(password, Buffer.from(m[2], 'base64'), Number(m[1])) === verifier
}
function portOpen(port, host = '127.0.0.1', timeout = 800) {
  return new Promise((resolve) => {
    const c = net.connect({ port, host })
    const done = (v) => {
      c.destroy()
      resolve(v)
    }
    c.setTimeout(timeout, () => done(false))
    c.on('connect', () => done(true))
    c.on('error', () => done(false))
  })
}
async function waitPort(port, ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await portOpen(port)) return true
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}
function pgEnv(secrets, user = 'postgres') {
  const pw = user === 'postgres' ? secrets.pg_superuser_password : user === 'app_owner' ? secrets.pg_owner_password : secrets.pg_app_password
  // PGREQUIREAUTH：对方不用 SCRAM 认证就不连，免得把口令明文交给一个冒名占着端口的程序
  return { ...process.env, PGPASSWORD: pw, PGHOST: '127.0.0.1', PGPORT: String(PGPORT), PGUSER: user, PGREQUIREAUTH: 'scram-sha-256', LC_ALL: 'C', TZ: 'UTC' }
}
/** SQL 经标准输入交给 psql，不放在命令行参数里；出错信息用简略格式，不带出语句上下文 */
function psql(secrets, db, sql, user = 'postgres') {
  return spawnSync(path.join(PG_BIN, 'psql'), ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse', '-d', db, '-At', '-f', '-'], {
    env: pgEnv(secrets, user),
    encoding: 'utf8',
    input: sql,
  })
}
/** 端口上的监听者是不是我们自己的数据库：比对数据目录里的 postmaster.pid（第 1 行进程号，第 4 行端口） */
function ownPostmasterAlive() {
  try {
    const lines = fs.readFileSync(path.join(PG_DATA, 'postmaster.pid'), 'utf8').split('\n')
    const pid = Number(lines[0])
    const port = Number(lines[3])
    if (!Number.isInteger(pid) || pid <= 0 || port !== PGPORT) return false
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
function lit(s) {
  return `'${String(s).replace(/'/g, "''")}'`
}

// ---------- PostgreSQL ----------
async function startPostgres(secrets) {
  const s = svc('postgres', 'database', { port: PGPORT })
  if (!fs.existsSync(path.join(PG_BIN, 'postgres'))) {
    s.status = 'not_installed'
    s.detail = '缺少 .tools/pg：按 environment-recovery 技能重新安装工具链'
    log('postgres', s.detail)
    return false
  }
  fs.mkdirSync(LOG_DIR, { recursive: true })
  if (await portOpen(PGPORT)) {
    if (!ownPostmasterAlive()) {
      // 不认识的程序占着端口：不向它发送任何口令
      s.status = 'failed'
      s.detail = `端口 ${PGPORT} 被别的程序占用，而且不是本项目 .data/pg 的数据库；换端口（PGPORT）或先停掉它`
      log('postgres', s.detail)
      return false
    }
    s.status = 'external'
    s.detail = `端口 ${PGPORT} 上是上一次留下的本项目数据库，本进程不接管它的生命周期`
    log('postgres', s.detail)
  } else {
    if (!fs.existsSync(path.join(PG_DATA, 'PG_VERSION'))) {
      log('postgres', '首次启动：初始化数据目录 .data/pg')
      const pwfile = path.join(DATA, `.pwfile-${process.pid}`)
      fs.mkdirSync(DATA, { recursive: true })
      fs.writeFileSync(pwfile, secrets.pg_superuser_password + '\n', { mode: 0o600 })
      const r = spawnSync(
        path.join(PG_BIN, 'initdb'),
        [
          '-D',
          PG_DATA,
          '-U',
          'postgres',
          '--auth=scram-sha-256',
          `--pwfile=${pwfile}`,
          '--encoding=UTF8',
          '--locale-provider=builtin',
          '--builtin-locale=C.UTF-8',
          '--locale=C',
        ],
        { env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }, encoding: 'utf8' },
      )
      fs.rmSync(pwfile, { force: true })
      if (r.status !== 0) {
        s.status = 'failed'
        s.detail = 'initdb 失败'
        log('postgres', (r.stderr || r.stdout || '').trim().split('\n').slice(-5).join(' / '))
        return false
      }
    }
    spawnPostgres(s)
    if (!(await waitPort(PGPORT, 30000))) {
      s.status = 'failed'
      s.detail = '30 秒内没有就绪'
      log('postgres', s.detail)
      return false
    }
    s.status = 'running'
    s.detail = ''
  }
  // 库与角色（幂等）。应用连接用的角色与行级安全角色由 packages/db 的迁移负责。
  // 库所有者：跑迁移、建测试库。不是超级用户。口令只在变了的时候才改，发过去的是摘要。
  const current = psql(secrets, 'postgres', "SELECT coalesce((SELECT rolpassword FROM pg_authid WHERE rolname = 'app_owner'), '')")
  if (current.status !== 0) {
    log('postgres', '读不到角色信息：' + (current.stderr || '').trim())
    s.detail = '连不上数据库'
    return false
  }
  const ownerPassword = scramMatches((current.stdout || '').trim(), secrets.pg_owner_password) ? '' : ` PASSWORD '${scramVerifier(secrets.pg_owner_password)}'`
  const steps = [
    [
      'postgres',
      `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='app_owner') THEN CREATE ROLE app_owner LOGIN CREATEROLE CREATEDB${ownerPassword}; ELSE ALTER ROLE app_owner LOGIN CREATEROLE CREATEDB NOSUPERUSER NOBYPASSRLS${ownerPassword}; END IF; END $$;`,
    ],
    // 角色是整个集群共用的。PG16 起，角色是谁建的会影响库所有者自动得到哪些资格；这里把选项写全，
    // 不管角色当初由谁创建，结果都一样：所有者能管理它们、能切到三个行级安全角色，但不继承任何权限。
    [
      'postgres',
      `DO $$ DECLARE r text; BEGIN
      FOREACH r IN ARRAY ARRAY['app_user','app_public','app_platform'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('GRANT %I TO app_owner WITH ADMIN OPTION, INHERIT FALSE, SET TRUE', r); END IF;
      END LOOP;
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname = 'app_login' OR rolname LIKE 'app!_login!_%' ESCAPE '!' LOOP
        EXECUTE format('GRANT %I TO app_owner WITH ADMIN OPTION, INHERIT FALSE, SET FALSE', r);
      END LOOP;
    END $$;`,
    ],
    // 新建的库（包括测试时临时建的库）都自带 pgvector
    ['template1', 'CREATE EXTENSION IF NOT EXISTS vector'],
  ]
  for (const [db, sql] of steps) {
    const r = psql(secrets, db, sql)
    if (r.status !== 0) {
      log('postgres', '建角色失败：' + (r.stderr || '').trim())
      s.detail = '建角色失败'
      return false
    }
  }
  const exists = psql(secrets, 'postgres', `SELECT 1 FROM pg_database WHERE datname=${lit(DB_NAME)}`)
  if ((exists.stdout || '').trim() !== '1') {
    const r = psql(secrets, 'postgres', `CREATE DATABASE "${DB_NAME}" OWNER app_owner`)
    if (r.status !== 0) {
      log('postgres', '建库失败：' + (r.stderr || '').trim())
    } else log('postgres', `已创建数据库 ${DB_NAME}`)
  }
  const ext = psql(secrets, DB_NAME, 'CREATE EXTENSION IF NOT EXISTS vector')
  if (ext.status !== 0) log('postgres', 'pgvector 扩展未启用：' + (ext.stderr || '').trim())
  const ver = psql(secrets, DB_NAME, 'SHOW server_version')
  s.detail = `PostgreSQL ${(ver.stdout || '').trim()} · 库 ${DB_NAME}`
  s.url = `postgres://app_owner@127.0.0.1:${PGPORT}/${DB_NAME}`
  log('postgres', '就绪：' + s.detail)
  return true
}
function spawnPostgres(s) {
  const args = [
    '-D',
    PG_DATA,
    '-p',
    String(PGPORT),
    '-c',
    'listen_addresses=127.0.0.1',
    '-c',
    'unix_socket_directories=',
    '-c',
    'shared_buffers=128MB',
    '-c',
    'max_connections=100',
    '-c',
    'timezone=UTC',
    '-c',
    'log_timezone=UTC',
    '-c',
    'log_min_messages=warning',
  ]
  const p = spawn(path.join(PG_BIN, 'postgres'), args, { env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'pipe'] })
  s.proc = p
  s.pid = p.pid
  s.started_at = now()
  s.status = 'starting'
  const onData = (d) => {
    for (const l of String(d).split('\n').filter(Boolean)) log('postgres', l)
  }
  p.stdout.on('data', onData)
  p.stderr.on('data', onData)
  p.on('exit', (code, sig) => {
    s.pid = null
    if (shuttingDown) {
      s.status = 'stopped'
      return
    }
    log('postgres', `意外退出 code=${code} signal=${sig}`)
    if (s.restarts < 5) {
      s.restarts++
      s.status = 'restarting'
      setTimeout(() => {
        if (!shuttingDown) {
          spawnPostgres(s)
          waitPort(PGPORT, 30000).then((ok) => {
            s.status = ok ? 'running' : 'failed'
          })
        }
      }, 1000 * s.restarts)
    } else {
      s.status = 'failed'
      s.detail = '连续重启 5 次仍失败，已放弃'
      exitForSupervisor(s.detail)
    }
  })
}

/** 服务器上（--no-apps，由 systemd Restart=always 托管）：数据库起不来时本进程要退出，否则服务仍显示在运行，再也没有人拉它（磁盘写满、内存不足之后） */
function exitForSupervisor(why) {
  if (!NO_APPS) return
  log('postgres', `${why}；30 秒后本进程退出，由 systemd 重新拉起`)
  setTimeout(() => process.exit(1), 30000)
}

// ---------- 数据库迁移 ----------
function runMigrations(secrets) {
  const script = path.join(ROOT, 'packages', 'db', 'scripts', 'migrate.ts')
  const s = svc('migrate', 'job')
  if (!fs.existsSync(script)) {
    s.status = 'skipped'
    s.detail = 'packages/db 还没有迁移脚本'
    return true
  }
  // 迁移只拿到库所有者的连接串和各登录角色的口令；超级用户的口令不给它
  // APP_PROFILE=local 要显式给：迁移脚本只在本机档位下才给全功能的 app_login 设口令，没写就按线上处理（禁止它登录）
  const env = {
    ...process.env,
    APP_PROFILE: 'local',
    DATABASE_OWNER_URL: `postgres://app_owner:${encodeURIComponent(secrets.pg_owner_password)}@127.0.0.1:${PGPORT}/${DB_NAME}`,
    PG_APP_PASSWORD: secrets.pg_app_password,
    PG_EDGE_PASSWORD: secrets.pg_edge_password,
    PG_ADMIN_PASSWORD: secrets.pg_admin_password,
    PG_OPS_PASSWORD: secrets.pg_ops_password,
    PG_WORKER_PASSWORD: secrets.pg_worker_password,
  }
  for (const k of ['DATABASE_URL', 'PLATFORM_DB_ONLY_RANGE', 'PGPASSWORD']) env[k] = undefined
  const r = spawnSync(process.execPath, [script, 'up', '--json'], { cwd: ROOT, env, encoding: 'utf8' })
  for (const l of (r.stderr || '').split('\n').filter(Boolean).slice(-40)) log('migrate', l)
  s.started_at = now()
  let out = null
  try {
    out = JSON.parse((r.stdout || '').trim().split('\n').pop())
  } catch {}
  if (r.status === 0 && out?.ok) {
    s.status = 'done'
    s.detail = out.applied.length ? `本次应用 ${out.applied.length} 个迁移，最新 ${out.latest}` : `没有待应用的迁移，最新 ${out.latest ?? '（无）'}`
    log('migrate', s.detail)
    // 把迁移版本记进工程状态，恢复流程据此核对
    const eng = path.join(ROOT, 'tools', 'eng', 'cli.mjs')
    if (out.latest && fs.existsSync(eng) && fs.existsSync(path.join(ROOT, '.eng', 'project.json'))) {
      let known = null
      try {
        known = JSON.parse(fs.readFileSync(path.join(ROOT, '.eng', 'state.json'), 'utf8')).db?.migration_version ?? null
      } catch {}
      if (known !== out.latest)
        spawnSync(process.execPath, [eng, 'db', 'set', '--migration-version', out.latest, '--migrated-at', now(), '--actor', 'stack'], {
          cwd: ROOT,
          encoding: 'utf8',
        })
    }
    return true
  }
  s.status = 'failed'
  s.detail = `迁移失败：${out?.error ?? `退出码 ${r.status}`}`
  log('migrate', s.detail)
  return false
}

// ---------- 本机演示租户种子（P1-1） ----------
function runLocalDemoSeed(secrets) {
  const script = path.join(ROOT, 'packages', 'db-repositories', 'scripts', 'seed-local-demo.ts')
  const s = svc('seed', 'job')
  if (!fs.existsSync(script)) {
    s.status = 'skipped'
    s.detail = '没有本机演示种子脚本'
    return true
  }
  const env = {
    ...process.env,
    APP_PROFILE: 'local',
    DB_ENTRY: 'worker',
    DATABASE_URL: `postgres://app_login_worker:${encodeURIComponent(secrets.pg_worker_password)}@127.0.0.1:${PGPORT}/${DB_NAME}`,
  }
  for (const k of ['DATABASE_OWNER_URL', 'PLATFORM_DB_ONLY_RANGE', 'PGPASSWORD']) delete env[k]
  const r = spawnSync(process.execPath, [script, '--json'], { cwd: ROOT, env, encoding: 'utf8' })
  for (const l of (r.stderr || '').split('\n').filter(Boolean).slice(-20)) log('seed', l)
  s.started_at = now()
  let out = null
  try {
    out = JSON.parse((r.stdout || '').trim().split('\n').pop())
  } catch {}
  if (r.status === 0 && out?.ok) {
    s.status = out.seeded ? 'done' : 'skipped'
    s.detail = out.seeded
      ? `演示租户 ${out.tenantId} 就绪（成员 ${out.members?.length ?? 0}，新增产品 ${out.productsInserted ?? 0}，新增询盘 ${out.inquiriesInserted ?? 0}）`
      : `已跳过：${out.skippedReason ?? 'profile'}`
    log('seed', s.detail)
    return true
  }
  s.status = 'failed'
  s.detail = `演示种子失败：${out?.error ?? `退出码 ${r.status}`}`
  log('seed', s.detail)
  return false
}

// ---------- 应用进程 ----------
function loadApps() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG, 'utf8')).apps || []
  } catch {
    return []
  }
}
function startApp(def, secrets) {
  const cwd = path.join(ROOT, def.cwd || '.')
  const s = svc(def.name, 'app', { port: def.port, url: `http://localhost:${def.port}${def.path || '/'}` })
  if (!fs.existsSync(path.join(cwd, 'package.json'))) {
    s.status = 'skipped'
    s.detail = `${def.cwd} 还不存在`
    return
  }
  // 环境变量与 run-app.mjs 共用 app-env.mjs 的 buildAppEnv：每类进程用自己的登录角色连库，不需要数据库的应用不给连接串，
  // 库所有者连接串与超级用户口令绝不交给应用
  const built = buildAppEnv({ baseEnv: process.env, def, secrets, pgPort: PGPORT, dbName: DB_NAME })
  if (!built.ok) {
    s.status = 'failed'
    s.detail = built.message
    return
  }
  const env = built.env
  const launch = () => {
    const p = spawn(def.cmd, def.args || [], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    s.proc = p
    s.pid = p.pid
    s.started_at = now()
    s.status = 'starting'
    const onData = (d) => {
      for (const l of String(d).split('\n').filter(Boolean)) log(def.name, l)
    }
    p.stdout.on('data', onData)
    p.stderr.on('data', onData)
    p.on('error', (e) => {
      s.status = 'failed'
      s.detail = e.message
      log(def.name, '启动失败：' + e.message)
    })
    p.on('exit', (code, sig) => {
      s.pid = null
      if (shuttingDown) {
        s.status = 'stopped'
        return
      }
      log(def.name, `退出 code=${code} signal=${sig}`)
      if (s.restarts < 5) {
        s.restarts++
        s.status = 'restarting'
        setTimeout(() => {
          if (!shuttingDown) launch()
        }, 1500 * s.restarts)
      } else {
        s.status = 'failed'
        s.detail = '连续重启 5 次仍失败，已放弃'
      }
    })
    waitPort(def.port, def.ready_timeout_ms || 120000).then((ok) => {
      if (s.pid && s.status === 'starting') {
        s.status = ok ? 'running' : 'unhealthy'
        if (!ok) s.detail = '端口迟迟没有打开'
      }
    })
  }
  launch()
}

// ---------- 状态页 ----------
function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
}
function page() {
  const rows = [...services.values()]
    .map(
      (s) =>
        `<tr><td><b>${esc(s.name)}</b></td><td>${esc(s.kind)}</td><td class="st-${esc(s.status)}">${esc(s.status)}</td><td>${s.port ?? ''}</td><td>${s.pid ?? ''}</td><td>${s.restarts}</td><td>${esc(s.detail)}</td><td>${s.kind === 'app' && s.status === 'running' ? `<a href="${esc(s.url)}">打开</a>` : ''} <a href="/logs/${esc(s.name)}">日志</a></td></tr>`,
    )
    .join('')
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="refresh" content="5"><title>开发服务栈</title>
<style>body{font:14px/1.5 -apple-system,system-ui,sans-serif;margin:24px;color:#1f2328}table{border-collapse:collapse;width:100%}td,th{border:1px solid #d0d7de;padding:6px 10px;text-align:left}th{background:#f6f8fa}
.st-running,.st-done{color:#1a7f37;font-weight:600}.st-failed,.st-unhealthy,.st-not_installed{color:#cf222e;font-weight:600}.st-starting,.st-restarting{color:#9a6700}.st-skipped,.st-stopped,.st-external{color:#57606a}small{color:#57606a}</style></head>
<body><h1>开发服务栈</h1><p><small>项目根 ${esc(ROOT)} · 监听 127.0.0.1:${PORT} · 更新于 ${now()}（每 5 秒刷新）</small></p>
<table><tr><th>服务</th><th>类型</th><th>状态</th><th>端口</th><th>PID</th><th>重启</th><th>说明</th><th></th></tr>${rows}</table>
<p><small>心跳文件 .eng/runtime/services.json 每 5 秒写一次，供 <code>node tools/eng/cli.mjs recover</code> 读取。本页没有任何写操作接口。</small></p></body></html>`
}
function serve() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    if (req.method !== 'GET') {
      res.writeHead(405).end()
      return
    }
    if (u.pathname === '/health') {
      const body = {
        ok: [...services.values()].every((s) => !['failed', 'unhealthy', 'not_installed'].includes(s.status)),
        services: [...services.values()].map(({ log: _l, proc: _p, ...r }) => r),
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body))
      return
    }
    const m = u.pathname.match(/^\/logs\/([A-Za-z0-9_-]+)$/)
    if (m && services.has(m[1])) {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(services.get(m[1]).log.join('\n') || '(暂无日志)')
      return
    }
    if (u.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page())
      return
    }
    res.writeHead(404).end('not found')
  })
  server.listen(PORT, '127.0.0.1', () => process.stdout.write(`stack | 状态页 http://localhost:${PORT}\n`))
  return server
}

// ---------- 启停 ----------
async function stopAll(server) {
  if (shuttingDown) return
  shuttingDown = true
  process.stdout.write('stack | 正在停止…\n')
  const apps = [...services.values()].filter((s) => s.kind === 'app' && s.proc && s.pid)
  apps.forEach((s) => {
    try {
      s.proc.kill('SIGTERM')
    } catch {}
  })
  await new Promise((r) => setTimeout(r, apps.length ? 1500 : 0))
  apps.forEach((s) => {
    if (s.pid) {
      try {
        s.proc.kill('SIGKILL')
      } catch {}
    }
  })
  const pg = services.get('postgres')
  if (pg?.proc && pg.pid) {
    await new Promise((resolve) => {
      pg.proc.once('exit', resolve)
      try {
        pg.proc.kill('SIGINT')
      } catch {
        resolve()
      }
      setTimeout(resolve, 15000)
    }) // SIGINT = fast shutdown
  }
  for (const s of services.values()) if (s.kind !== 'job' && !['skipped', 'not_installed', 'external'].includes(s.status)) s.status = 'stopped'
  heartbeat()
  server?.close()
  process.exit(0)
}

async function main() {
  fs.mkdirSync(LOG_DIR, { recursive: true })
  fs.mkdirSync(RUNTIME, { recursive: true })
  let secrets
  try {
    secrets = loadSecrets()
  } catch (e) {
    process.stderr.write(`stack | ${e.message}\n`)
    process.exit(1)
  }
  const server = serve()
  process.on('SIGTERM', () => stopAll(server))
  process.on('SIGINT', () => stopAll(server))
  process.on('SIGHUP', () => stopAll(server))
  setInterval(heartbeat, 5000).unref?.()
  heartbeat()
  const pgOk = await startPostgres(secrets)
  heartbeat()
  if (!pgOk) exitForSupervisor('数据库没有启动')
  const migOk = pgOk ? runMigrations(secrets) : false
  heartbeat()
  if (pgOk && migOk) {
    runLocalDemoSeed(secrets)
    heartbeat()
  }
  for (const def of NO_APPS ? [] : loadApps()) {
    if (ONLY.length && !ONLY.includes(def.name)) continue
    if ((def.needs_db || def.db) && !(pgOk && migOk)) {
      const s = svc(def.name, 'app', { port: def.port })
      s.status = 'skipped'
      s.detail = '数据库未就绪'
      continue
    }
    startApp(def, secrets)
  }
  heartbeat()
}
main().catch((e) => {
  process.stderr.write(`stack | 致命错误：${e.stack || e}\n`)
  process.exit(1)
})
