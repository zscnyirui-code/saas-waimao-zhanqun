#!/usr/bin/env node
// 测试服务器上以生产构建方式运行平台运营台（apps/ops，next start），由 systemd 的 waimao-ops 服务启动。
// 只监听 127.0.0.1:3300（对外经 nginx），使用最小权限 ops 数据库角色，遵循 B-017 显式档位守卫。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAppEnv } from '../../tools/dev/app-env.mjs'

const profile = process.env.APP_PROFILE
if (profile !== 'local') {
  console.error('测试服务器运营台必须显式设置 APP_PROFILE=local，拒绝启动。')
  process.exit(1)
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const PORT = 3300
// 运营台要读商户上传的企业验证文件（密文），与商户后台同一个存储目录；解密密钥由 buildAppEnv 从 secrets.json 注入
const staticRoot = (process.env.STOREFRONT_STATIC_ROOT || '/srv/waimao/storefront-static').trim()
const def = {
  name: 'ops',
  port: PORT,
  db: 'ops',
  env: { APP_PROFILE: profile, NODE_ENV: 'production', HOSTNAME: '127.0.0.1', OPS_OVERVIEW_PUBLIC_AGGREGATES: '1', STOREFRONT_STATIC_ROOT: staticRoot },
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
// DEPLOY-ACCESS-GATE-PAGE：测试服共用访问密码（server-init.sh 首次生成，存于 site-password.txt）交给应用，
// 由应用内的访问密码网页把关（admin./ops. 域名不再弹 nginx Basic Auth 框）。文件不存在时网关关闭；不打印密码。
const SITE_PASSWORD_FILE = process.env.SITE_PASSWORD_FILE || '/srv/waimao/site-password.txt'
try {
  const accessPassword = fs
    .readFileSync(SITE_PASSWORD_FILE, 'utf8')
    .match(/^密码：(.+)$/m)?.[1]
    ?.trim()
  if (accessPassword) built.env.ACCESS_GATE_PASSWORD = accessPassword
  else console.error(`${SITE_PASSWORD_FILE} 中没有找到访问密码，访问密码网页未启用。`)
} catch {
  console.error(`未读到 ${SITE_PASSWORD_FILE}，访问密码网页未启用。`)
}
const cwd = path.join(ROOT, 'apps/ops')
if (!fs.existsSync(path.join(cwd, '.next', 'BUILD_ID'))) {
  console.error('apps/ops 还没有构建产物（.next）：先运行 infra/deploy/deploy.sh。')
  process.exit(4)
}
const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(PORT)], {
  cwd,
  env: built.env,
  stdio: 'inherit',
})
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig))
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
