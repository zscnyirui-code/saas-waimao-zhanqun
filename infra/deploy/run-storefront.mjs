#!/usr/bin/env node
// 测试服务器上以生产模式运行买家站边缘网关（apps/storefront-worker/src/serve.ts），由 systemd 的 waimao-storefront 服务启动。
// 经 tools/dev/app-env.mjs 的 buildAppEnv 使用最小权限登录角色 app_login_edge（db: 'edge'）连库，绝不暴露高权连接串；
// 显式注入 STOREFRONT_SERVER_MODE=live 与 STOREFRONT_STATIC_ROOT，按真实 Host 头热读取商户已发布静态产物。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAppEnv } from '../../tools/dev/app-env.mjs'

const profile = process.env.APP_PROFILE
if (profile !== 'local') {
  console.error('测试服务器买家站服务必须显式设置 APP_PROFILE=local，拒绝启动。')
  process.exit(1)
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const PORT = 3200
const staticRoot = (process.env.STOREFRONT_STATIC_ROOT || '/srv/waimao/storefront-static').trim()
const def = {
  name: 'storefront-worker',
  port: PORT,
  db: 'edge',
  env: {
    APP_PROFILE: profile,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    STOREFRONT_SERVER_MODE: 'live',
    STOREFRONT_STATIC_ROOT: staticRoot,
  },
}

let secrets
try {
  secrets = JSON.parse(fs.readFileSync(path.join(ROOT, '.data/secrets.json'), 'utf8'))
} catch {
  console.error('无法读取或解析 .data/secrets.json：请检查 waimao-stack 服务、文件权限和 JSON 格式。')
  process.exit(3)
}

const built = buildAppEnv({
  baseEnv: process.env,
  def,
  secrets,
  pgPort: Number(process.env.PGPORT || 54329),
  dbName: process.env.PGDATABASE || 'platform',
})
if (!built.ok) {
  console.error(built.message)
  process.exit(3)
}

const entry = path.join(ROOT, 'apps/storefront-worker/src/serve.ts')
if (!fs.existsSync(entry)) {
  console.error('缺少买家站入口文件 apps/storefront-worker/src/serve.ts。')
  process.exit(4)
}

const child = spawn(process.execPath, [entry, String(PORT)], {
  cwd: ROOT,
  env: built.env,
  stdio: 'inherit',
})
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig))
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
