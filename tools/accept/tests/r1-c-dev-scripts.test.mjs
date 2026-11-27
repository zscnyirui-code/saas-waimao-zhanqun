// tools/accept/tests/r1-c-dev-scripts.test.mjs
//
// 第一轮独立审查（.eng/runtime/review/eng-tooling-r1.json）C 组「备份与恢复」里与脚本有关的回归测试：
//   L18  drill-backup.mjs 打印的“排除的密钥类文件”永远是（无）
//   L19  db-backup.mjs：verify-restore 失败时临时库不清理；导出时不要求 SCRAM、不核对端口上的数据库；
//        run-app.mjs 与 stack.mjs 给应用的环境变量不一致
//   L30  stack.mjs 让人“从备份恢复 secrets.json”，而备份里本来就没有它
//
// 期望值来自审查发现与总控对本组的决定（断言信息里写作“决定 n”）：
//   决定 7：drill-backup 取对字段（created.data.manifest.excluded_secrets）；不往真实项目里放诱饵文件。
//   决定 8：db-backup 的 verify-restore 失败也清理临时库；导出前核对连接确实走口令认证（SCRAM），
//           并核对端口上的数据库就是本项目的；run-app 与 stack 给应用的环境变量一致（共用 tools/dev/app-env.mjs）。
//   决定 9：stack.mjs 里让人“从备份恢复 secrets”的报错改成与文档一致（secrets.json 不进备份，由所有者离线另存）。
//
// 安全做法：被测脚本一律复制到临时目录里的“假项目根”下运行（它们按自身位置推算项目根），
// 绝不在真实项目上跑；数据库客户端（psql、pg_dump、pg_restore…）换成记录调用的假程序，不连任何端口；
// stack.mjs 只跑到“读 secrets.json 就失败退出”的那一步，不会监听端口、不会拉起数据库。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { childEnv, makeProject, snapshotTree, treeDiff } from '../../eng/tests/helpers.mjs';

/** 真实项目根（只用来复制 tools/，从不在这里运行任何被测脚本）。 */
const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

/** 把真实项目的 tools/ 复制到临时假项目根 root 下。 */
function copyTools(root) {
  fs.cpSync(path.join(PROJECT_ROOT, 'tools'), path.join(root, 'tools'), { recursive: true });
}

/** 在假项目根下以 node 运行 tools/<rel>，返回 {code, stdout, stderr}。 */
function runScript(root, rel, args = [], { env, input, timeout = 60_000 } = {}) {
  const r = spawnSync(process.execPath, [path.join(root, 'tools', rel), ...args], {
    cwd: root,
    env: childEnv(env),
    input,
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: (r.stderr ?? '').split('\n').filter((l) => !l.includes('trust settings')).join('\n') };
}

const show = (r) => `\n  退出码: ${r.code}${r.signal ? `（信号 ${r.signal}）` : ''}\n  stdout: ${r.stdout.trim().slice(-2000) || '（空）'}\n  stderr: ${r.stderr.trim().slice(-2000) || '（空）'}`;

// ---------------------------------------------------------------------------
// L18 备份演练打印的“排除的密钥类文件”
// ---------------------------------------------------------------------------

test('L18 drill-backup 打印的“排除的密钥类文件”取自这次备份的 MANIFEST.excluded_secrets；演练不往项目里放任何诱饵文件', (t) => {
  const p = makeProject();
  t.after(p.cleanup);

  // 假项目根：一个已 eng init 的 Git 仓库，带一份 tools/ 副本（drill-backup 按自身位置推算项目根，所以只会动这里）
  copyTools(p.root);
  p.write('.gitignore', ['.data/', '.backups/', '.eng/runtime/', '.eng/locks/', '.eng/quarantine/', ''].join('\n'));
  p.write('src/app.js', 'v1 已提交\n');
  p.commitAll('baseline');
  p.write('src/app.js', 'v2 未提交\n');
  p.write('dev.key', 'FAKE PRIVATE KEY（演练用的假密钥）\n'); // 工作区里未跟踪的密钥类文件

  const tmp = p.scratch('tmp');
  fs.mkdirSync(tmp);
  const before = snapshotTree(p.root).filter((l) => !/^[a-z?] \.(git|eng)(\/|$)/.test(l));
  const r = runScript(p.root, 'accept/drill-backup.mjs', ['--dest', p.scratch('backups')], { env: { TMPDIR: tmp }, timeout: 240_000 });
  assert.equal(r.code, 0, `测试准备：演练在干净的假项目上应通过${show(r)}`);

  const lines = r.stdout.split('\n').filter((l) => l.includes('排除的密钥类文件'));
  assert.ok(lines.length > 0, `L18：演练应打印“排除的密钥类文件”一行${show(r)}`);
  assert.ok(
    lines.some((l) => l.includes('dev.key')),
    `决定 7 / L18：这次备份的 MANIFEST.excluded_secrets 里有 dev.key，演练打印的“排除的密钥类文件”应列出它（不应是“（无）”）${show(r)}`,
  );

  const after = snapshotTree(p.root).filter((l) => !/^[a-z?] \.(git|eng)(\/|$)/.test(l));
  assert.equal(treeDiff(before, after), '', '决定 7：演练不往项目目录里放诱饵文件，也不改动项目里的任何文件（.git、.eng 之外）');
});

// ---------------------------------------------------------------------------
// L19 db-backup.mjs：用假的 PostgreSQL 客户端观察它做了什么
// ---------------------------------------------------------------------------

const PGPORT = '54329';
const SYSID_OURS = '7310000000000000001';
const SYSID_OTHER = '7320000000000000002';
/** stack.mjs 生成的 secrets.json 里的全部键。 */
const SECRET_KEYS = ['pg_superuser_password', 'pg_owner_password', 'pg_app_password', 'pg_edge_password', 'pg_admin_password', 'pg_ops_password', 'pg_worker_password', 'session_secret', 'field_encryption_key'];
/** 假值：带空格和连接串里要转义的字符，顺带核对连接串的编码与服务栈一致。 */
const FAKE_SECRETS = Object.fromEntries(SECRET_KEYS.map((k) => [k, `fake ${k} /?&#`]));

/**
 * 假的 psql / pg_dump / pg_restore / pg_controldata / pg_isready：把每次调用（参数、SQL、与认证有关的环境变量）
 * 记进 .tools/fakepg.log，按 .tools/fakepg.json 的设定作答。不连任何端口。
 */
const FAKE_PG = String.raw`
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const here = path.dirname(fileURLToPath(import.meta.url))
const cfg = JSON.parse(fs.readFileSync(path.join(here, 'fakepg.json'), 'utf8'))
const [tool, ...args] = process.argv.slice(2)
const pick = (names) => {
  const out = []
  for (let i = 0; i < args.length; i++) for (const n of names) {
    if (args[i] === n) out.push(args[i + 1])
    else if (n.startsWith('--') && args[i].startsWith(n + '=')) out.push(args[i].slice(n.length + 1))
  }
  return out
}
let db = pick(['-d', '--dbname'])[0] ?? process.env.PGDATABASE ?? ''
if (/^postgres(ql)?:\/\//.test(db)) { try { db = decodeURIComponent(new URL(db).pathname.slice(1)) } catch {} }
const conn = db || 'postgres'
let sql = pick(['-c', '--command']).join(';\n')
const file = pick(['-f', '--file'])[0]
if (tool === 'psql') {
  if (file === '-' || file === '/dev/stdin' || (!sql && file === undefined)) { try { sql += fs.readFileSync(0, 'utf8') } catch {} }
  else if (file) { try { sql += fs.readFileSync(file, 'utf8') } catch {} }
}
const e = process.env
fs.appendFileSync(path.join(here, 'fakepg.log'), JSON.stringify({ tool, args, db: conn, sql,
  env: { PGREQUIREAUTH: e.PGREQUIREAUTH ?? null, PGHOST: e.PGHOST ?? null, PGPORT: e.PGPORT ?? null, PGUSER: e.PGUSER ?? null, has_pw: Boolean(e['PG' + 'PASSWORD']) } }) + '\n')
const say = (s) => process.stdout.write(s ? s + '\n' : '')
if (['psql', 'pg_dump', 'pg_restore'].includes(tool) && conn === 'platform' && !cfg.has_platform) { process.stderr.write('FATAL:  database "platform" does not exist\n'); process.exit(2) }
if (tool === 'psql' && cfg.fail_db_prefix && conn.startsWith(cfg.fail_db_prefix)) { process.stderr.write('ERROR:  模拟的查询失败\n'); process.exit(1) }
if (tool === 'pg_dump') { if (file) fs.writeFileSync(file, 'PGDMP-FAKE'); else process.stdout.write('PGDMP-FAKE'); process.exit(0) }
if (tool === 'pg_restore') { if (cfg.restore_exit) { process.stderr.write('pg_restore: error: 模拟的恢复失败\n'); process.exit(cfg.restore_exit) } process.exit(0) }
if (tool === 'createdb' || tool === 'dropdb') process.exit(0)
if (tool === 'pg_controldata') { say('pg_control version number:            1800\nDatabase system identifier:           ' + cfg.local_sysid + '\nDatabase cluster state:               in production'); process.exit(0) }
if (tool === 'pg_isready') { say('127.0.0.1:' + (e.PGPORT || '54329') + ' - accepting connections'); process.exit(0) }
if (tool === 'psql') {
  const q = sql.toLowerCase()
  let ans = ''
  if (/pg_policies/.test(q)) ans = '0/0/0'
  else if (/data_directory/.test(q)) ans = cfg.data_directory
  else if (/system_identifier/.test(q)) ans = cfg.server_sysid
  else if (/current_database\(\)/.test(q)) ans = conn
  else if (/show\s+port|inet_server_port|'port'/.test(q)) ans = e.PGPORT || '54329'
  else if (/from\s+pg_class/.test(q)) ans = 'items'
  else if (/count\(\*\)\s+from\s+public\./.test(q)) ans = '3'
  else if (/pg_database/.test(q)) ans = cfg.has_platform ? '1' : '0'
  else if (/server_version|version\(\)/.test(q)) ans = 'PostgreSQL 18.1'
  else if (/^\s*select\s+1\b/.test(q)) ans = '1'
  say(ans)
  process.exit(0)
}
process.exit(0)
`;

/**
 * 建一个跑 db-backup.mjs 的假项目根：tools/ 副本、.data/secrets.json（假口令）、.data/pg（PG_VERSION、
 * global/pg_control、postmaster.pid）与 .tools/pg/bin 下的假客户端。
 * ours=true：端口上“就是本项目的库”——postmaster.pid 指向一个活着的进程与本端口、数据目录一致、系统标识一致；
 * ours=false：端口上是别人的库——没有 postmaster.pid，服务器报出的数据目录与系统标识都不是本项目的（但同样有 platform 库）。
 */
function makePgRoot(t, { ours = true, restoreExit = 0, failDbPrefix = null } = {}) {
  const p = makeProject({ git: false, init: false });
  t.after(p.cleanup);
  copyTools(p.root);
  p.write('.data/secrets.json', `${JSON.stringify(FAKE_SECRETS, null, 2)}\n`, { mode: 0o600 });
  const pgData = p.abs('.data/pg');
  p.write('.data/pg/PG_VERSION', '18\n');
  const control = Buffer.alloc(8192);
  control.writeBigUInt64LE(BigInt(SYSID_OURS), 0);
  fs.mkdirSync(path.join(pgData, 'global'), { recursive: true });
  fs.writeFileSync(path.join(pgData, 'global', 'pg_control'), control);
  if (ours) {
    p.write('.data/pg/postmaster.pid', [String(process.pid), pgData, String(Math.floor(Date.now() / 1000)), PGPORT, '', '127.0.0.1', '  5432001    65536', 'ready   ', ''].join('\n'));
  }
  p.write('.tools/fakepg.mjs', FAKE_PG);
  p.write('.tools/fakepg.json', JSON.stringify({
    has_platform: true,
    data_directory: ours ? pgData : '/var/lib/postgresql/18/someone-else',
    server_sysid: ours ? SYSID_OURS : SYSID_OTHER,
    local_sysid: SYSID_OURS,
    restore_exit: restoreExit,
    fail_db_prefix: failDbPrefix,
  }));
  for (const tool of ['psql', 'pg_dump', 'pg_restore', 'pg_controldata', 'pg_isready', 'createdb', 'dropdb']) {
    p.write(`.tools/pg/bin/${tool}`, `#!/bin/sh\nexec "${process.execPath}" "${p.abs('.tools/fakepg.mjs')}" ${tool} "$@"\n`, { mode: 0o755 });
  }
  const calls = () => {
    const f = p.abs('.tools/fakepg.log');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  return { p, calls };
}

/** db-backup.mjs 的环境：固定端口，去掉外面可能带进来的 PG* 连接变量。 */
const pgEnv = (extra = {}) => ({ PGPORT, PGDATABASE: undefined, PGHOST: undefined, PGUSER: undefined, PGPASSWORD: undefined, PGREQUIREAUTH: undefined, PGPASSFILE: undefined, ...extra });

/** 会连上数据库并做认证（要交出口令）的客户端；pg_controldata 只读本地文件，pg_isready 不认证，不在其列。 */
const AUTH_TOOLS = new Set(['psql', 'pg_dump', 'pg_restore', 'createdb', 'dropdb']);
/** 一次调用是否只接受 SCRAM 认证（环境变量 PGREQUIREAUTH，或连接串里的 require_auth）；不认证的工具不算。 */
const scramOnly = (c) => !AUTH_TOOLS.has(c.tool) || c.env.PGREQUIREAUTH === 'scram-sha-256' || c.args.some((a) => /require_auth=scram-sha-256/.test(String(a)));

const callText = (cs) => cs.map((c) => `  ${c.tool} -d ${c.db} ${JSON.stringify(c.sql).slice(0, 120)} PGREQUIREAUTH=${c.env.PGREQUIREAUTH}`).join('\n') || '  （没有任何调用）';

/** createdb / dropdb 的库名参数（最后一个不以 - 开头的参数）。 */
const dbArg = (c) => [...c.args].reverse().find((a) => !String(a).startsWith('-'));
/** 这次调用建的库名（psql 的 CREATE DATABASE，或 createdb）；不是建库返回 undefined。 */
const createdName = (c) => (c.tool === 'createdb' ? dbArg(c) : /create\s+database\s+"?([A-Za-z0-9_]+)"?/i.exec(c.sql)?.[1]);
/** 这次调用是否删掉了库 name（psql 的 DROP DATABASE，或 dropdb）。 */
const dropsDb = (c, name) => (c.tool === 'dropdb' ? dbArg(c) === name : new RegExp(`drop\\s+database\\s+(if\\s+exists\\s+)?"?${name}"?`, 'i').test(c.sql));

for (const [label, opts] of [
  ['pg_restore 失败', { restoreExit: 1 }],
  ['恢复后在临时库里计数失败', { failDbPrefix: 'restore_check_' }],
]) {
  test(`L19 db-backup verify-restore：${label}时也删掉临时库（DROP 与 CREATE 的库名相同），并以非零退出`, (t) => {
    const { p, calls } = makePgRoot(t, opts);
    const dump = p.write('backup/database.dump', 'PGDMP-FAKE');
    const r = runScript(p.root, 'dev/db-backup.mjs', ['verify-restore', dump], { env: pgEnv() });
    assert.notEqual(r.code, 0, `L19：${label}时 verify-restore 应以非零退出${show(r)}`);
    const cs = calls();
    const created = cs.map(createdName).find(Boolean);
    assert.ok(created, `测试准备：verify-restore 应先建一个临时库\n${callText(cs)}${show(r)}`);
    assert.ok(cs.some((c) => dropsDb(c, created)), `决定 8 / L19：${label}时也要删掉临时库 ${created}，不能留在本机集群里\n${callText(cs)}${show(r)}`);
  });
}

test('L19 db-backup dump：每次把口令交给数据库客户端都只接受 SCRAM 认证（PGREQUIREAUTH=scram-sha-256）；导出写到 ENG_DB_DUMP_OUT', (t) => {
  const { p, calls } = makePgRoot(t, { ours: true });
  const out = p.abs('out/database.dump');
  const r = runScript(p.root, 'dev/db-backup.mjs', ['dump'], { env: pgEnv({ ENG_DB_DUMP_OUT: out }) });
  assert.equal(r.code, 0, `测试准备：端口上是本项目的库时 dump 应成功${show(r)}\n${callText(calls())}`);
  assert.equal(fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null, 'PGDMP-FAKE', '测试准备：导出写到 ENG_DB_DUMP_OUT 指的文件');
  const cs = calls();
  assert.ok(cs.some((c) => c.tool === 'pg_dump'), `测试准备：dump 应调用 pg_dump\n${callText(cs)}`);
  const bad = cs.filter((c) => !scramOnly(c));
  assert.deepEqual(bad.map((c) => c.tool), [], `决定 8 / L19：导出前核对连接确实走口令认证（SCRAM），这些调用没有要求 SCRAM：\n${callText(bad)}`);
});

test('L19 db-backup dump：端口上的数据库不是本项目的（没有本项目的 postmaster.pid，数据目录与系统标识都对不上）时拒绝导出，不调用 pg_dump', (t) => {
  const { p, calls } = makePgRoot(t, { ours: false });
  const out = p.abs('out/database.dump');
  const r = runScript(p.root, 'dev/db-backup.mjs', ['dump'], { env: pgEnv({ ENG_DB_DUMP_OUT: out }) });
  const cs = calls();
  assert.notEqual(r.code, 0, `决定 8 / L19：端口上不是本项目的数据库时 dump 应拒绝（非零退出）${show(r)}\n${callText(cs)}`);
  assert.ok(!cs.some((c) => c.tool === 'pg_dump'), `决定 8 / L19：拒绝时不应调用 pg_dump\n${callText(cs)}`);
  assert.ok(!fs.existsSync(out), '决定 8 / L19：拒绝时不应生成导出文件');
  const bad = cs.filter((c) => !scramOnly(c));
  assert.deepEqual(bad.map((c) => c.tool), [], `决定 8 / L19：核对过程中把口令交给客户端时也只接受 SCRAM 认证：\n${callText(bad)}`);
});

// ---------------------------------------------------------------------------
// L19 run-app.mjs 与 stack.mjs 给应用的环境变量一致（共用 tools/dev/app-env.mjs）
// ---------------------------------------------------------------------------

test('L19 run-app 给应用的环境变量与服务栈 startApp 给的一致：NODE_ENV、三个遥测开关、APP_PROFILE、端口、会话与字段密钥、按 db 写法挑的登录角色；继承来的 DATABASE_OWNER_URL、PGPASSWORD 被去掉', (t) => {
  const p = makeProject({ git: false, init: false });
  t.after(p.cleanup);
  copyTools(p.root);
  p.write('.data/secrets.json', `${JSON.stringify(FAKE_SECRETS, null, 2)}\n`, { mode: 0o600 });
  const outFile = p.abs('probe-env.json');
  p.write('probe.mjs', `import fs from 'node:fs'\nfs.writeFileSync(${JSON.stringify(outFile)}, JSON.stringify(process.env))\n`);
  p.write('apps/probe/package.json', '{"name":"probe","private":true}\n');
  p.write('tools/dev/stack.config.json', `${JSON.stringify({
    apps: [
      { name: 'probe', cwd: 'apps/probe', cmd: process.execPath, args: [p.abs('probe.mjs')], port: 4999, db: 'admin', env: { PROBE_FROM_DEF: 'def-env' } },
      { name: 'probe-nodb', cwd: 'apps/probe', cmd: process.execPath, args: [p.abs('probe.mjs')], port: 4998 },
    ],
  }, null, 2)}\n`);

  // 外面带进来的环境：有超级用户口令与库所有者连接串（stack.mjs 会去掉它们），没有遥测开关与 NODE_ENV
  const PW_VAR = 'PGPASSWORD';
  const leaked = `leaked ${Date.now()}`;
  const outside = {
    PGPORT,
    PGDATABASE: undefined,
    DATABASE_OWNER_URL: ['postgres://app_owner', `${encodeURIComponent(leaked)}@127.0.0.1:54329/platform`].join(':'),
    [PW_VAR]: leaked,
    DATABASE_URL: 'postgres://inherited@127.0.0.1:54329/platform',
    NODE_ENV: undefined,
    NEXT_TELEMETRY_DISABLED: undefined,
    TURBO_TELEMETRY_DISABLED: undefined,
    DO_NOT_TRACK: undefined,
    APP_PROFILE: undefined,
    DB_ENTRY: undefined,
  };
  // 期望值就是 stack.mjs 的 startApp 给应用的环境
  const common = {
    NODE_ENV: 'development',
    NEXT_TELEMETRY_DISABLED: '1',
    TURBO_TELEMETRY_DISABLED: '1',
    DO_NOT_TRACK: '1',
    APP_PROFILE: 'local',
    PGPORT,
    SESSION_SECRET: FAKE_SECRETS.session_secret,
    FIELD_ENCRYPTION_KEY: FAKE_SECRETS.field_encryption_key,
  };
  const cases = [
    ['probe', outside, {
      ...common,
      PORT: '4999',
      PROBE_FROM_DEF: 'def-env',
      DB_ENTRY: 'admin',
      DATABASE_URL: `postgres://app_login_admin:${encodeURIComponent(FAKE_SECRETS.pg_admin_password)}@127.0.0.1:${PGPORT}/platform`,
    }, []],
    ['probe-nodb', { ...outside, DATABASE_URL: undefined }, { ...common, PORT: '4998' }, ['DB_ENTRY', 'DATABASE_URL']],
  ];
  for (const [name, env, expect, absentToo] of cases) {
    fs.rmSync(outFile, { force: true });
    const r = runScript(p.root, 'dev/run-app.mjs', [name], { env });
    assert.equal(r.code, 0, `测试准备：run-app ${name} 应启动探针应用并正常退出${show(r)}`);
    const got = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    for (const [k, v] of Object.entries(expect)) {
      assert.equal(got[k], v, `决定 8 / L19：run-app ${name} 给应用的 ${k} 应与服务栈一致（${JSON.stringify(v)}），实际 ${JSON.stringify(got[k])}`);
    }
    for (const k of ['DATABASE_OWNER_URL', PW_VAR, ...absentToo]) {
      assert.ok(!(k in got), `决定 8 / L19：run-app ${name} 不应把 ${k} 交给应用（服务栈会去掉它），实际 ${JSON.stringify(got[k])}`);
    }
  }
});

/** 源码里从 ./app-env.mjs 导入、并且被调用的函数（按导出名；命名空间导入按成员名）。只看 within 这段源码里的调用。 */
function appEnvCalls(src, within = src) {
  const called = new Set();
  const isCalled = (local) => new RegExp(`(^|[^\\w.$])${local.replace(/\$/g, '\\$')}\\s*\\(`).test(within);
  for (const m of src.matchAll(/import\s+([^;]*?)\s+from\s+['"]\.\/app-env\.mjs['"]/g)) {
    const clause = m[1];
    const named = /\{([^}]*)\}/.exec(clause);
    if (named) {
      for (const part of named[1].split(',').map((s) => s.trim()).filter(Boolean)) {
        const [orig, local = orig] = part.split(/\s+as\s+/).map((s) => s.trim());
        if (isCalled(local)) called.add(orig);
      }
    }
    const ns = /\*\s+as\s+([\w$]+)/.exec(clause);
    if (ns) for (const c of within.matchAll(new RegExp(`\\b${ns[1]}\\.([\\w$]+)\\s*\\(`, 'g'))) called.add(c[1]);
    const def = /^\s*([\w$]+)\s*(,|$)/.exec(clause);
    if (def && isCalled(def[1])) called.add('default');
  }
  return [...called];
}

test('L19 run-app.mjs 与 stack.mjs 都经 tools/dev/app-env.mjs 里的同一个函数构造应用的环境变量（stack.mjs 在 startApp 里调用它）', () => {
  const dev = path.join(PROJECT_ROOT, 'tools', 'dev');
  assert.ok(fs.existsSync(path.join(dev, 'app-env.mjs')), '决定 8：应新建 tools/dev/app-env.mjs，放两边共用的“给应用构造环境变量”的函数');
  const runApp = fs.readFileSync(path.join(dev, 'run-app.mjs'), 'utf8');
  const stack = fs.readFileSync(path.join(dev, 'stack.mjs'), 'utf8');
  const startApp = /\nfunction startApp\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/.exec(stack)?.[1];
  assert.ok(startApp, '测试准备：stack.mjs 里应能找到 startApp 函数');
  const fromRunApp = appEnvCalls(runApp);
  const fromStack = appEnvCalls(stack, startApp);
  assert.ok(fromRunApp.length > 0, `决定 8：run-app.mjs 应调用 ./app-env.mjs 导出的函数，实际 ${JSON.stringify(fromRunApp)}`);
  assert.ok(fromStack.length > 0, `决定 8：stack.mjs 的 startApp 应调用 ./app-env.mjs 导出的函数，实际 ${JSON.stringify(fromStack)}`);
  assert.ok(fromRunApp.some((n) => fromStack.includes(n)), `决定 8：两边应调用同一个函数，run-app ${JSON.stringify(fromRunApp)}，stack ${JSON.stringify(fromStack)}`);
});

// ---------------------------------------------------------------------------
// L30 secrets.json 丢失或损坏时 stack.mjs 的报错
// ---------------------------------------------------------------------------

for (const [label, content, withCluster] of [
  ['secrets.json 不是合法的 JSON', '{"pg_superuser_password": "x",', false],
  ['secrets.json 的内容不是对象', '[]\n', false],
  ['数据库目录已存在而 secrets.json 缺少集群绑定的密钥', '{"session_secret":"x"}\n', true],
  ['数据库目录已存在而 secrets.json 整个不见了', null, true],
]) {
  test(`L30 stack.mjs：${label}时拒绝启动、不改写 secrets.json，报错不让人“从备份恢复”（备份里本来就没有 secrets.json）`, (t) => {
    const p = makeProject({ git: false, init: false });
    t.after(p.cleanup);
    copyTools(p.root);
    if (content !== null) p.write('.data/secrets.json', content);
    if (withCluster) p.write('.data/pg/PG_VERSION', '18\n');
    // 只跑到读 secrets.json 那一步：失败就退出，不会监听端口，也不会拉起数据库
    const r = runScript(p.root, 'dev/stack.mjs', [], { env: { PORT: '0', PGPORT: '1', STACK_ONLY: 'none' }, timeout: 20_000 });
    assert.ok(r.code !== 0 && r.code !== null, `L30：${label}时 stack.mjs 应拒绝启动（非零退出）${show(r)}`);
    if (content !== null) assert.equal(fs.readFileSync(p.abs('.data/secrets.json'), 'utf8'), content, 'L30：不能覆盖或重新生成 secrets.json');
    else assert.ok(!fs.existsSync(p.abs('.data/secrets.json')), 'L30：数据库目录已存在时不能凭空重新生成 secrets.json');
    assert.match(r.stderr, /secrets\.json/, `L30：报错应指出是 .data/secrets.json 的问题${show(r)}`);
    assert.doesNotMatch(r.stderr, /(请|或)从备份恢复/, `决定 9 / L30：secrets.json 不进备份，报错不能让人“从备份恢复”它，应与文档一致（由所有者离线另存）${show(r)}`);
  });
}
