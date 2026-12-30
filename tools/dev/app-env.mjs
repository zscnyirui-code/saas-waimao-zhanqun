// 给应用进程构造环境变量。服务栈（stack.mjs 的 startApp）与单独启动（run-app.mjs）都调用这里的 buildAppEnv，
// 两边交给应用的环境因此一致。纯函数：不读文件、不改传进来的对象，只用 node 内置能力。

import { hkdfSync } from 'node:crypto'

/** 每类进程用自己的登录角色连库（与 packages/db/src/connect.ts 的 DB_ENTRIES 对应）：应用定义里的 db 写法 → 登录角色与 secrets.json 里的口令键 */
export const DB_LOGINS = Object.freeze({
  edge: Object.freeze({ role: 'app_login_edge', secret: 'pg_edge_password' }),
  admin: Object.freeze({ role: 'app_login_admin', secret: 'pg_admin_password' }),
  ops: Object.freeze({ role: 'app_login_ops', secret: 'pg_ops_password' }),
  worker: Object.freeze({ role: 'app_login_worker', secret: 'pg_worker_password' }),
  all: Object.freeze({ role: 'app_login', secret: 'pg_app_password' }),
})

/** 运营台会话签名密钥的最短长度，与 apps/ops 的 resolveOpsSessionSecret 一致 */
const OPS_KEY_MIN = 16

/** 运营台用自己的会话密钥：从服务器的 session_secret 单独派生，不和后台共用 */
const deriveOpsSessionSecret = (sessionSecret) =>
  Buffer.from(hkdfSync('sha256', sessionSecret, 'platform-ops-session-v1', 'ops:session-signing:v1', 32)).toString('base64url')

/** 应用绝不能拿到的变量：库所有者的连接串、超级用户口令。继承来的要去掉，应用定义里的 env 也塞不回来 */
export const NEVER_TO_APPS = Object.freeze(['DATABASE_OWNER_URL', 'PGPASSWORD'])

// Every documented spelling of the Turnstile pair: infra/deploy/README.md uses the lower-case secrets.json names,
// .env.example the upper-case variable names, and the sign-up page also reads NEXT_PUBLIC_TURNSTILE_SITE_KEY.
const TURNSTILE_SITE_NAMES = ['turnstile_site_key', 'TURNSTILE_SITE_KEY', 'NEXT_PUBLIC_TURNSTILE_SITE_KEY']
const TURNSTILE_SECRET_NAMES = ['turnstile_secret_key', 'turnstile_secret', 'TURNSTILE_SECRET_KEY']

/**
 * Put the Turnstile pair from secrets.json (or, failing that, the inherited environment) into env.
 * Returns a start-log line that carries names only, never values.
 * @param {Record<string, string>} env the environment being handed to the process (changed in place)
 * @param {Record<string, unknown>} secrets contents of .data/secrets.json
 * @param {{secret?: boolean}} [o] secret: false for a process that only writes pages and must not hold the secret key
 */
export function applyTurnstileKeys(env, secrets, { secret = true } = {}) {
  const find = (names) => {
    for (const [source, where] of [
      [secrets, '.data/secrets.json'],
      [env, 'environment'],
    ]) {
      for (const name of names) {
        const value = typeof source?.[name] === 'string' ? source[name].trim() : ''
        if (value) return { value, label: `${name} (${where})` }
      }
    }
    return null
  }
  const site = find(TURNSTILE_SITE_NAMES)
  const key = find(TURNSTILE_SECRET_NAMES)
  delete env.NEXT_PUBLIC_TURNSTILE_SITE_KEY
  delete env.TURNSTILE_SECRET_KEY
  delete env.TURNSTILE_GATE_READY
  if (site) env.TURNSTILE_SITE_KEY = site.value
  if (key && secret) env.TURNSTILE_SECRET_KEY = key.value
  // A process that must not hold the secret (admin) still needs to know the pair is complete:
  // TURNSTILE_GATE_READY=1 states that fact only, it carries no key material.
  if (site && key) env.TURNSTILE_GATE_READY = '1'
  if (site && key) return `Turnstile: key pair loaded from ${site.label} and ${key.label}.`
  if (site) return `Turnstile: incomplete key pair: ${site.label} is set, turnstile_secret_key is not. The bot check cannot pass.`
  if (key) return `Turnstile: incomplete key pair: ${key.label} is set, turnstile_site_key is not. The bot check cannot pass.`
  return `Turnstile: no key read under ${[...TURNSTILE_SITE_NAMES, ...TURNSTILE_SECRET_NAMES].join(', ')}.`
}

/**
 * Put the self-hosted Chatwoot base URL from secrets.json (chatwoot_base_url) into env as CHATWOOT_BASE_URL.
 * It is a public origin, not a credential. Only http(s) origins without credentials are accepted; anything
 * else is dropped so a bad value cannot point the widget or console links somewhere unexpected.
 * Returns a start-log line that carries names only, never values.
 * @param {Record<string, string>} env the environment being handed to the process (changed in place)
 * @param {Record<string, unknown>} secrets contents of .data/secrets.json
 */
export function applyChatwootBase(env, secrets) {
  const raw = typeof secrets?.chatwoot_base_url === 'string' ? secrets.chatwoot_base_url.trim() : ''
  delete env.CHATWOOT_BASE_URL
  if (!raw) return 'Chatwoot: no chatwoot_base_url in .data/secrets.json; live chat stays unconnected.'
  let url
  try {
    url = new URL(raw)
  } catch {
    return 'Chatwoot: chatwoot_base_url in .data/secrets.json is not a URL; ignoring it.'
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
    return 'Chatwoot: chatwoot_base_url must be an http(s) origin without credentials; ignoring it.'
  }
  env.CHATWOOT_BASE_URL = url.origin
  return 'Chatwoot: base URL loaded from chatwoot_base_url (.data/secrets.json).'
}

/**
 * 构造交给应用的环境变量。
 * @param {object} o
 * @param {Record<string, string|undefined>} o.baseEnv 继承的环境（一般是 process.env）
 * @param {{name: string, port: number|string, db?: string, env?: Record<string, string>}} o.def stack.config.json 里的应用定义
 * @param {Record<string, string>} o.secrets .data/secrets.json 的内容
 * @param {number|string} o.pgPort 本机数据库端口
 * @param {string} o.dbName 库名
 * @returns {{ok: true, env: Record<string, string>} | {ok: false, code: 'bad_db' | 'missing_secret', message: string}}
 */
export function buildAppEnv({ baseEnv, def, secrets, pgPort, dbName }) {
  const env = { ...(baseEnv ?? {}) }
  // 继承来的数据库连接一律不要：连接串只按应用自己的 db 写法给，不需要数据库的应用不给
  for (const k of [...NEVER_TO_APPS, 'DATABASE_URL', 'DB_ENTRY']) delete env[k]
  Object.assign(env, {
    NODE_ENV: 'development',
    // 开发期工具的遥测一律关闭（docs/SECURITY.md）
    NEXT_TELEMETRY_DISABLED: '1',
    TURBO_TELEMETRY_DISABLED: '1',
    DO_NOT_TRACK: '1',
    APP_PROFILE: 'local',
    PORT: String(def.port),
    PGPORT: String(pgPort),
    SESSION_SECRET: secrets?.session_secret,
    FIELD_ENCRYPTION_KEY: secrets?.field_encryption_key,
    ...(def.env || {}),
  })
  // D3-11 收买家回信：两项都配了才开启。后台只拿收信域名（给回复地址用），验签密钥只给接收回调的买家站进程
  const inboundDomain = secrets?.inbound_mail_domain
  const inboundSecret = secrets?.resend_inbound_webhook_secret
  if (inboundDomain && inboundSecret && (def.db === 'edge' || def.db === 'admin' || def.db === 'all')) {
    env.INBOUND_MAIL_DOMAIN = inboundDomain
    if (def.db !== 'admin') env.INBOUND_MAIL_WEBHOOK_SECRET = inboundSecret
  }
  // Chatwoot base URL: merchant admin (console link + connected state) and buyer edge (widget injection) only
  if (def.db === 'edge' || def.db === 'admin' || def.db === 'all') {
    applyChatwootBase(env, secrets)
  } else {
    delete env.CHATWOOT_BASE_URL
  }
  // The platform's payment account is for the merchant admin only, and only from the secrets file
  for (const key of ['airwallex_client_id', 'airwallex_api_key', 'airwallex_webhook_secret', 'airwallex_env']) {
    delete env[key.toUpperCase()]
    if (def.name === 'admin') env[key.toUpperCase()] = secrets?.[key]
  }
  if (def.db) {
    const login = typeof def.db === 'string' && Object.hasOwn(DB_LOGINS, def.db) ? DB_LOGINS[def.db] : null
    if (!login) return { ok: false, code: 'bad_db', message: `stack.config.json 里 ${def.name} 的 db 写法不对：${def.db}` }
    const password = secrets?.[login.secret]
    if (!password) return { ok: false, code: 'missing_secret', message: `.data/secrets.json 里缺少 ${login.secret}` }
    env.DB_ENTRY = def.db
    env.DATABASE_URL = `postgres://${login.role}:${encodeURIComponent(password)}@127.0.0.1:${pgPort}/${dbName}`
  }
  // 运营台没显式配置就派生一个；配得太短或派生不出来就拒绝启动，免得应用退回内置的开发密钥
  if (def.db === 'ops') {
    const explicit = String(env.OPS_SESSION_SECRET ?? '').trim()
    if (explicit) {
      if (explicit.length < OPS_KEY_MIN) return { ok: false, code: 'missing_secret', message: `OPS_SESSION_SECRET 太短（至少 ${OPS_KEY_MIN} 个字符）` }
    } else {
      const source = String(secrets?.session_secret ?? '').trim()
      if (source.length < OPS_KEY_MIN)
        return { ok: false, code: 'missing_secret', message: '.data/secrets.json 里缺少 session_secret 或长度不够，运营台不启动' }
      env.OPS_SESSION_SECRET = deriveOpsSessionSecret(source)
    }
  }
  for (const k of NEVER_TO_APPS) delete env[k]
  // 值一律是字符串；没有值的键直接不给（子进程拿到的是“没有这个变量”，而不是字符串 "undefined"）
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || v === null) delete env[k]
    else if (typeof v !== 'string') env[k] = String(v)
  }
  return { ok: true, env }
}
