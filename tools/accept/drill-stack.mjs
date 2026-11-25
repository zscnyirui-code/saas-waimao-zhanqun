#!/usr/bin/env node
// 开发服务栈的验收与崩溃演练（ENG-05、恢复验收 R06）。
//   node tools/accept/drill-stack.mjs            只检查：心跳新鲜、数据库在跑、迁移已全部应用
//   node tools/accept/drill-stack.mjs --crash    再做一次崩溃演练：强杀数据库进程，确认监管进程把它拉起来、数据还在
// 要看别的进程、给它发信号、连本机端口：沙盒内做不了，需对这条命令单独申请脱离沙盒。
// 只动本项目 .data/pg 的那个数据库进程（进程号取自心跳文件，并与数据目录里的 postmaster.pid 核对）。
// 退出码：0 通过；5 不通过；3 前提不满足（服务栈没在跑）。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const HEARTBEAT = path.join(ROOT, '.eng', 'runtime', 'services.json')
const PG_DATA = path.join(ROOT, '.data', 'pg')
const crash = process.argv.includes('--crash')
const lines = []
const say = (ok, text) => {
  lines.push(`${ok ? '✓' : '✗'} ${text}`)
  return ok
}
const finish = (code) => {
  process.stdout.write(`${lines.join('\n')}\n`)
  process.exit(code)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function heartbeat() {
  try {
    const hb = JSON.parse(fs.readFileSync(HEARTBEAT, 'utf8'))
    return { ...hb, ageMs: Date.now() - Date.parse(hb.updated_at), pg: hb.services.find((s) => s.name === 'postgres'), migrate: hb.services.find((s) => s.name === 'migrate') }
  } catch {
    return null
  }
}
function postmasterPid() {
  try {
    return Number(fs.readFileSync(path.join(PG_DATA, 'postmaster.pid'), 'utf8').split('\n')[0])
  } catch {
    return null
  }
}
function sql(text) {
  const secrets = JSON.parse(fs.readFileSync(path.join(ROOT, '.data', 'secrets.json'), 'utf8'))
  const env = { ...process.env, PGPASSWORD: secrets.pg_owner_password, PGHOST: '127.0.0.1', PGPORT: String(process.env.PGPORT || 54329), PGUSER: 'app_owner', PGREQUIREAUTH: 'scram-sha-256', LC_ALL: 'C', TZ: 'UTC' }
  const r = spawnSync(path.join(ROOT, '.tools', 'pg', 'bin', 'psql'), ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', process.env.PGDATABASE || 'platform', '-f', '-'], { env, encoding: 'utf8', input: text })
  if (r.status !== 0) throw new Error((r.stderr || '').trim() || 'psql 失败')
  return (r.stdout || '').trim()
}

const hb = heartbeat()
if (!hb || hb.ageMs > 15_000 || !hb.pg) {
  say(false, `服务栈没在跑或心跳过期（${hb ? `${Math.round(hb.ageMs / 1000)} 秒前` : '没有心跳文件'}）：先用 Preview 启动 stack`)
  finish(3)
}
let ok = true
ok = say(true, `心跳新鲜（${Math.round(hb.ageMs / 1000)} 秒前），监管进程 ${hb.supervisor_pid}`) && ok
ok = say(['running', 'external'].includes(hb.pg.status), `数据库状态：${hb.pg.status}，端口 ${hb.pg.port}，${hb.pg.detail}`) && ok
ok = say(hb.migrate?.status === 'done', `迁移任务：${hb.migrate?.status ?? '没有记录'}（${hb.migrate?.detail ?? ''}）`) && ok

const files = fs.readdirSync(path.join(ROOT, 'packages', 'db', 'migrations')).filter((n) => n.endsWith('.sql')).sort()
let applied
try {
  applied = sql('SELECT name FROM schema_migration ORDER BY name').split('\n').filter(Boolean)
  ok = say(JSON.stringify(applied) === JSON.stringify(files), `已应用的迁移与仓库一致：${applied.length} 个，最新 ${applied.at(-1)}`) && ok
  const who = sql("SELECT session_user || ' super=' || (SELECT rolsuper FROM pg_roles WHERE rolname = session_user)")
  ok = say(who === 'app_owner super=false', `迁移身份不是超级用户：${who}`) && ok
} catch (e) {
  ok = say(false, `连不上数据库：${e.message}`)
}

if (crash && ok) {
  const pid = hb.pg.pid
  const real = postmasterPid()
  if (!pid || pid !== real) {
    say(false, `心跳里的数据库进程号（${pid}）与数据目录里的 postmaster.pid（${real}）对不上，不动它`)
    finish(5)
  }
  const marker = `drill_${Date.now().toString(36)}`
  sql(`CREATE TABLE IF NOT EXISTS public._stack_drill (marker text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now()); INSERT INTO public._stack_drill (marker) VALUES ('${marker}');`)
  process.kill(pid, 'SIGKILL')
  say(true, `已强杀数据库进程 ${pid}（重启次数原为 ${hb.pg.restarts}）`)
  let back = null
  for (let i = 0; i < 80; i++) {
    await sleep(500)
    const now = heartbeat()
    if (now?.pg?.status === 'running' && now.pg.pid && now.pg.pid !== pid && now.pg.restarts > hb.pg.restarts) {
      back = now
      break
    }
  }
  ok = say(!!back, back ? `监管进程把数据库重新拉起来了：新进程 ${back.pg.pid}，重启次数 ${back.pg.restarts}` : '40 秒内没有看到数据库被重新拉起') && ok
  if (back) {
    let seen = ''
    for (let i = 0; i < 20 && seen !== marker; i++) {
      try {
        seen = sql(`SELECT marker FROM public._stack_drill WHERE marker = '${marker}'`)
      } catch {
        await sleep(500) // 崩溃恢复还在回放日志
      }
    }
    ok = say(seen === marker, seen === marker ? '崩溃前提交的数据还在' : '崩溃前提交的数据读不回来') && ok
    try {
      sql('DROP TABLE IF EXISTS public._stack_drill')
    } catch {}
  }
}
finish(ok ? 0 : 5)
