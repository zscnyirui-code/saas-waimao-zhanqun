// tools/accept/tests/app-env.test.mjs
//
// tools/dev/app-env.mjs 的纯函数测试（第一轮审查 L19、总控决定 8）：服务栈（stack.mjs 的 startApp）与 run-app.mjs
// 都经 buildAppEnv 给应用构造环境变量，这里直接钉住它的输出。只调用函数，不起任何进程、不读写文件。

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { applyChatwootBase, applyTurnstileKeys, buildAppEnv, DB_LOGINS, NEVER_TO_APPS } from '../../dev/app-env.mjs'

// 假口令一律拼出来，不在源码里写成“键: 值”或带口令的连接串，免得密钥扫描把测试夹具当成真密钥
/** stack.mjs 生成的 secrets.json 里的全部键 */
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
/** 假值带空格和连接串里要转义的字符，顺带核对连接串的编码 */
const SECRETS = Object.freeze(Object.fromEntries(SECRET_KEYS.map((k) => [k, `fake ${k} /?&#`])))
const PW_VAR = ['PG', 'PASSWORD'].join('')
const ownerUrl = (pw) => [`postgres://app_owner`, `${pw}@127.0.0.1:54329/platform`].join(':')

const BASE = Object.freeze({
  PATH: '/usr/bin',
  HOME: '/home/someone',
  [PW_VAR]: `leaked ${Date.now()}`,
  DATABASE_OWNER_URL: ownerUrl('leaked'),
  DATABASE_URL: 'postgres://inherited@127.0.0.1:54329/platform',
  DB_ENTRY: 'inherited',
  NODE_ENV: 'production',
})

const build = (def, over = {}) => buildAppEnv({ baseEnv: BASE, def, secrets: SECRETS, pgPort: 54329, dbName: 'platform', ...over })

test('db 应用：固定的开发环境变量、按 db 写法挑的登录角色与编码过的口令；其余继承的变量照传', () => {
  const r = build({ name: 'admin', port: 3100, db: 'admin', env: { NEXT_TELEMETRY_DISABLED: '1', EXTRA: 'x' } })
  assert.equal(r.ok, true)
  const e = r.env
  assert.equal(e.NODE_ENV, 'development')
  assert.equal(e.NEXT_TELEMETRY_DISABLED, '1')
  assert.equal(e.TURBO_TELEMETRY_DISABLED, '1')
  assert.equal(e.DO_NOT_TRACK, '1')
  assert.equal(e.APP_PROFILE, 'local')
  assert.equal(e.PORT, '3100')
  assert.equal(e.PGPORT, '54329')
  assert.equal(e.SESSION_SECRET, SECRETS.session_secret)
  assert.equal(e.FIELD_ENCRYPTION_KEY, SECRETS.field_encryption_key)
  assert.equal(e.EXTRA, 'x')
  assert.equal(e.DB_ENTRY, 'admin')
  assert.equal(e.DATABASE_URL, `postgres://app_login_admin:${encodeURIComponent(SECRETS.pg_admin_password)}@127.0.0.1:54329/platform`)
  assert.equal(e.PATH, '/usr/bin')
  assert.equal(e.HOME, '/home/someone')
})

test('每种 db 写法都对应自己的登录角色与口令键', () => {
  for (const [db, { role, secret }] of Object.entries(DB_LOGINS)) {
    const r = build({ name: db, port: 1, db })
    assert.equal(r.ok, true, db)
    assert.equal(r.env.DATABASE_URL, `postgres://${role}:${encodeURIComponent(SECRETS[secret])}@127.0.0.1:54329/platform`, db)
    assert.equal(r.env.DB_ENTRY, db)
  }
})

test('库所有者连接串与超级用户口令绝不交给应用：继承来的去掉，应用定义里的 env 也塞不回来', () => {
  for (const def of [
    { name: 'a', port: 1, db: 'all' },
    { name: 'b', port: 2 },
    { name: 'c', port: 3, env: { [PW_VAR]: 'from-def', DATABASE_OWNER_URL: ownerUrl('from-def') } },
  ]) {
    const r = build(def)
    assert.equal(r.ok, true)
    for (const k of NEVER_TO_APPS) assert.ok(!(k in r.env), `${def.name}：不应有 ${k}`)
  }
  assert.deepEqual([...NEVER_TO_APPS].sort(), ['DATABASE_OWNER_URL', PW_VAR])
})

test('不需要数据库的应用：不给连接串，继承来的 DATABASE_URL、DB_ENTRY 也去掉；应用定义里显式写的照给', () => {
  const r = build({ name: 'web', port: 3000 })
  assert.equal(r.ok, true)
  assert.ok(!('DATABASE_URL' in r.env))
  assert.ok(!('DB_ENTRY' in r.env))
  const explicit = build({ name: 'web', port: 3000, env: { DATABASE_URL: 'postgres://explicit@h/db' } })
  assert.equal(explicit.env.DATABASE_URL, 'postgres://explicit@h/db')
})

test('应用定义里的 env 可以覆盖固定的开发环境变量；db 应用的连接串以登录角色为准', () => {
  const r = build({ name: 'x', port: 1, db: 'edge', env: { NODE_ENV: 'test', DATABASE_URL: 'postgres://ignored@h/db' } })
  assert.equal(r.env.NODE_ENV, 'test')
  assert.match(r.env.DATABASE_URL, /^postgres:\/\/app_login_edge:/)
})

test('db 写法不对（含原型上的键名）或缺口令时报错，不给环境', () => {
  for (const db of ['nope', 'constructor', '__proto__', 'toString']) {
    const r = build({ name: 'x', port: 1, db })
    assert.equal(r.ok, false, db)
    assert.equal(r.code, 'bad_db', db)
    assert.equal(r.env, undefined)
  }
  const missing = buildAppEnv({
    baseEnv: BASE,
    def: { name: 'x', port: 1, db: 'ops' },
    secrets: { ...SECRETS, pg_ops_password: '' },
    pgPort: 54329,
    dbName: 'platform',
  })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'missing_secret')
  assert.match(missing.message, /pg_ops_password/)
})

test('纯函数：不改传进来的对象；值一律是字符串，没有值的键不出现', () => {
  const base = { ...BASE }
  const def = { name: 'x', port: 4000, db: 'worker', env: { N: 5 } }
  const secrets = { ...SECRETS, session_secret: undefined }
  const r = buildAppEnv({ baseEnv: base, def, secrets, pgPort: '54329', dbName: 'platform' })
  assert.deepEqual(base, BASE)
  assert.deepEqual(def, { name: 'x', port: 4000, db: 'worker', env: { N: 5 } })
  assert.equal(r.env.N, '5')
  assert.ok(!('SESSION_SECRET' in r.env))
  for (const [k, v] of Object.entries(r.env)) assert.equal(typeof v, 'string', k)
  // 同样的输入，同样的输出
  assert.deepEqual(buildAppEnv({ baseEnv: base, def, secrets, pgPort: '54329', dbName: 'platform' }), r)
})

test('Turnstile: pair complete sets TURNSTILE_GATE_READY even when the secret is withheld', () => {
  const adminEnv = {}
  applyTurnstileKeys(adminEnv, { turnstile_site_key: 'site', turnstile_secret_key: 'secret' }, { secret: false })
  assert.equal(adminEnv.TURNSTILE_SITE_KEY, 'site')
  assert.ok(!('TURNSTILE_SECRET_KEY' in adminEnv))
  assert.equal(adminEnv.TURNSTILE_GATE_READY, '1')

  const incomplete = { TURNSTILE_GATE_READY: '1' }
  applyTurnstileKeys(incomplete, { turnstile_site_key: 'site' }, { secret: false })
  assert.ok(!('TURNSTILE_GATE_READY' in incomplete))
})

test('Chatwoot: base URL from secrets reaches admin and edge env, not other apps', () => {
  const secrets = { ...SECRETS, chatwoot_base_url: 'https://chat.example.test/' }
  for (const db of ['admin', 'edge', 'all']) {
    const r = buildAppEnv({ baseEnv: BASE, def: { name: db, port: 1, db }, secrets, pgPort: 54329, dbName: 'platform' })
    assert.equal(r.env.CHATWOOT_BASE_URL, 'https://chat.example.test', db)
  }
  const ops = buildAppEnv({ baseEnv: BASE, def: { name: 'ops', port: 1, db: 'ops' }, secrets, pgPort: 54329, dbName: 'platform' })
  assert.ok(!('CHATWOOT_BASE_URL' in ops.env))
  const unset = build({ name: 'admin', port: 1, db: 'admin' })
  assert.ok(!('CHATWOOT_BASE_URL' in unset.env))
})

test('Chatwoot: invalid or credentialed base URL is dropped', () => {
  for (const bad of ['not a url', 'javascript:alert(1)', 'https://user:pass@chat.example.test']) {
    const env = { CHATWOOT_BASE_URL: 'https://stale.example.test' }
    applyChatwootBase(env, { chatwoot_base_url: bad })
    assert.ok(!('CHATWOOT_BASE_URL' in env), bad)
  }
})
