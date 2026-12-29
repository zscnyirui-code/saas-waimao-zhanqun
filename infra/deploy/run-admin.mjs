#!/usr/bin/env node
// 测试服务器上以生产构建方式运行商户后台（next start），由 systemd 的 waimao-admin 服务启动。
// 环境变量与本机服务栈一致：经 tools/dev/app-env.mjs 的 buildAppEnv 构造（后台用自己的登录角色连库，
// 库所有者连接串与超级用户口令不交给应用），只多两处：NODE_ENV=production，只监听 127.0.0.1（对外只经 nginx）。
// 只读 .data/secrets.json，不生成也不改写；数据库由 waimao-stack 服务（tools/dev/stack.mjs）拉起。
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyTurnstileKeys, buildAppEnv } from '../../tools/dev/app-env.mjs'

// B-017：此入口始终运行生产构建。读密钥前先校验原始档位，不能让开发工具的 local 默认值掩盖漏配或错配。
const profile = process.env.APP_PROFILE
if (profile !== 'local') {
  console.error('测试服务器后台必须显式设置 APP_PROFILE=local，拒绝启动。')
  process.exit(1)
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const PORT = 3100
const staticRoot = (process.env.STOREFRONT_STATIC_ROOT || '/srv/waimao/storefront-static').trim()
const def = {
  name: 'admin',
  port: PORT,
  db: 'admin',
  env: {
    APP_PROFILE: profile,
    NODE_ENV: 'production',
    HOSTNAME: '127.0.0.1',
    STOREFRONT_STATIC_ROOT: staticRoot,
    ADMIN_AUTH_BACKEND: process.env.ADMIN_AUTH_BACKEND || 'pg',
    ADMIN_AUTO_PROVISION_ON_LOGIN: process.env.ADMIN_AUTO_PROVISION_ON_LOGIN || '0',
    // Tenant sites are <slug>.residential-agent.com: Cloudflare's certificate covers *.residential-agent.com, one level only
    PLATFORM_SITE_ROOT_DOMAIN: process.env.PLATFORM_SITE_ROOT_DOMAIN || 'residential-agent.com',
    SITE_DOMAIN: process.env.SITE_DOMAIN || 'residential-agent.com',
    // Links in mails (invitations, sign-in) use this address, never the host a request claims; the mail jobs have the same default
    ADMIN_PUBLIC_ORIGIN: process.env.ADMIN_PUBLIC_ORIGIN || 'https://admin.residential-agent.com',
  },
}

let secrets
try {
  secrets = JSON.parse(fs.readFileSync(path.join(ROOT, '.data/secrets.json'), 'utf8'))
} catch {
  // JSON 解析异常可能包含密钥文件的原文片段。
  console.error('无法读取或解析 .data/secrets.json：请检查 waimao-stack 服务、文件权限和 JSON 格式。')
  process.exit(3)
}
const built = buildAppEnv({ baseEnv: process.env, def, secrets, pgPort: Number(process.env.PGPORT || 54329), dbName: process.env.PGDATABASE || 'platform' })
if (!built.ok) {
  console.error(built.message)
  process.exit(3)
}
// Merchant sign-in and signup are public. The shared team password (site-password.txt, created by server-init.sh) only lets the
// team see one-time codes on the page at /__access; everyone else gets them by email. Start from a password nobody knows, so a
// missing file never shows codes to the public. The password is never printed.
built.env.ACCESS_GATE_PASSWORD = randomUUID()
if (!built.env.RESEND_API_KEY && secrets.resend_api_key) built.env.RESEND_API_KEY = secrets.resend_api_key
if (!built.env.RESEND_WEBHOOK_SECRET && secrets.resend_webhook_secret) built.env.RESEND_WEBHOOK_SECRET = secrets.resend_webhook_secret
// Published pages carry the site key; only the storefront process verifies tokens, so no secret key here
console.log(applyTurnstileKeys(built.env, secrets, { secret: false }))
if (!built.env.GOOGLE_VISION_API_KEY && secrets.google_vision_api_key) built.env.GOOGLE_VISION_API_KEY = secrets.google_vision_api_key
const SITE_PASSWORD_FILE = process.env.SITE_PASSWORD_FILE || '/srv/waimao/site-password.txt'
try {
  const accessPassword = fs
    .readFileSync(SITE_PASSWORD_FILE, 'utf8')
    .match(/^密码：(.+)$/m)?.[1]
    ?.trim()
  if (accessPassword) built.env.ACCESS_GATE_PASSWORD = accessPassword
  else console.error(`${SITE_PASSWORD_FILE} 中没有找到访问密码，团队访问密码不可用。`)
} catch {
  console.error(`未读到 ${SITE_PASSWORD_FILE}，团队访问密码不可用。`)
}
// Test payments: credits wallets without collecting money. Off unless secrets.json says payment_sandbox_enabled: true,
// and then only for the workspaces listed by slug in payment_sandbox_workspaces.
if (secrets.payment_sandbox_enabled === true) built.env.PAYMENT_SANDBOX_ENABLED = '1'
else delete built.env.PAYMENT_SANDBOX_ENABLED
built.env.PAYMENT_SANDBOX_WORKSPACES = Array.isArray(secrets.payment_sandbox_workspaces) ? secrets.payment_sandbox_workspaces.join(',') : ''
// Upload virus scan: the user-level clamd of install-clamav.sh. Nothing listening there means "not virus-scanned".
built.env.CLAMD_ADDRESS = process.env.CLAMD_ADDRESS || path.join(ROOT, '.tools/clamav/run/clamd.sock')
const cwd = path.join(ROOT, 'apps/admin')
if (!fs.existsSync(path.join(cwd, '.next', 'BUILD_ID'))) {
  console.error('apps/admin 还没有构建产物（.next）：先运行 infra/deploy/deploy.sh。')
  process.exit(4)
}
const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(PORT)], {
  cwd,
  env: built.env,
  stdio: 'inherit',
})
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig))
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
