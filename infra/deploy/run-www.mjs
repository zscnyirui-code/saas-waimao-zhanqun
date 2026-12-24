#!/usr/bin/env node
// 测试服务器上以生产构建方式运行平台官网（apps/www，next start），由 systemd 的 waimao-www 服务启动。
// 只监听 127.0.0.1:3200（对外经 nginx），使用 admin 登录角色仅向邀请核验开放 app_auth 查询，遵循 B-017 显式档位守卫。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAppEnv } from '../../tools/dev/app-env.mjs'

const profile = process.env.APP_PROFILE
if (profile !== 'local') {
  console.error('测试服务器官网必须显式设置 APP_PROFILE=local，拒绝启动。')
  process.exit(1)
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const PORT = 3200
const adminUrl = (process.env.ADMIN_URL || 'https://admin.residential-agent.com').trim()
const wwwHealthUrl = (process.env.WWW_HEALTH_URL || `http://127.0.0.1:${PORT}/api/health`).trim()
// Signup links to /legal/<doc>?version=<v>; the site answers 404 for a version that is not listed here
const legalDocs = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/www/src/components/messages/en.json'), 'utf8')).pages.legal.docs
const legalVersions = Object.fromEntries(Object.entries(legalDocs).flatMap(([slug, doc]) => (doc.version ? [[slug, [doc.version]]] : [])))
const def = {
  name: 'www',
  port: PORT,
  db: 'admin',
  env: {
    APP_PROFILE: profile,
    NODE_ENV: 'production',
    HOSTNAME: '127.0.0.1',
    ADMIN_URL: adminUrl,
    WWW_HEALTH_URL: wwwHealthUrl,
    WWW_APPROVED_LEGAL_VERSIONS: process.env.WWW_APPROVED_LEGAL_VERSIONS || JSON.stringify(legalVersions),
  },
}

let secrets
try {
  secrets = JSON.parse(fs.readFileSync(path.join(ROOT, '.data/secrets.json'), 'utf8'))
} catch {
  console.error('无法读取或解析 .data/secrets.json：请检查 waimao-stack 服务、文件权限和 JSON 格式。')
  process.exit(3)
}
const built = buildAppEnv({ baseEnv: process.env, def, secrets, pgPort: Number(process.env.PGPORT || 54329), dbName: process.env.PGDATABASE || 'platform' })
if (!built.ok) {
  console.error(built.message)
  process.exit(3)
}
// Bot check on the invite code form: the site key goes into the page, the secret key only into this process
if (secrets.turnstile_site_key && secrets.turnstile_secret_key) {
  built.env.TURNSTILE_SITE_KEY = secrets.turnstile_site_key
  built.env.TURNSTILE_SECRET_KEY = secrets.turnstile_secret_key
}
const cwd = path.join(ROOT, 'apps/www')
if (!fs.existsSync(path.join(cwd, '.next', 'BUILD_ID'))) {
  console.error('apps/www 还没有构建产物（.next）：先运行 infra/deploy/deploy.sh。')
  process.exit(4)
}
const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(PORT)], {
  cwd,
  env: built.env,
  stdio: 'inherit',
})
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig))
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
