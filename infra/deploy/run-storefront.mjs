#!/usr/bin/env node
// 测试服务器上以生产模式运行买家站边缘网关（由 systemd 的 waimao-storefront.service 启动，默认回环端口 3400）。
// 经 tools/dev/app-env.mjs 的 buildAppEnv 使用最小权限登录角色 app_login_edge（db: 'edge'）连库，绝不暴露高权连接串；
// 在进程启动时刻读取一次 .release-commit 作为运行版本标识 APP_COMMIT 交给 infra/deploy/storefront-entry.mjs，
// 从而只能反映当前在线进程启动时加载的代码版本，杜绝未重启旧进程冒充新提交。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyTurnstileKeys, buildAppEnv } from '../../tools/dev/app-env.mjs'

const profile = process.env.APP_PROFILE
if (profile !== 'local') {
  console.error('测试服务器买家站服务必须显式设置 APP_PROFILE=local，拒绝启动。')
  process.exit(1)
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const PORT = Number(process.env.STOREFRONT_PORT || 3400)
const staticRoot = (process.env.STOREFRONT_STATIC_ROOT || '/srv/waimao/storefront-static').trim()

let releaseCommit
try {
  const rawCommit = fs.readFileSync(path.join(ROOT, '.release-commit'), 'utf8').trim().toLowerCase()
  if (/^[0-9a-f]{40}$/.test(rawCommit)) {
    releaseCommit = rawCommit
  }
} catch {
  // 未提供 .release-commit 时不注入伪造版本；部署后核验将因读不到匹配运行版本而失败关闭
}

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
    ...(releaseCommit ? { APP_COMMIT: releaseCommit } : {}),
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
// 询盘确认邮件由站点服务发出，和 run-admin.mjs 用同一把邮件密钥；没有密钥时邮件留在待发状态
if (!built.env.RESEND_API_KEY && secrets.resend_api_key) built.env.RESEND_API_KEY = secrets.resend_api_key
if (!built.ok) {
  console.error(built.message)
  process.exit(3)
}
// Virus scan of the files buyers attach to an inquiry: the same clamd as run-admin.mjs
built.env.CLAMD_ADDRESS = process.env.CLAMD_ADDRESS || path.join(ROOT, '.tools/clamav/run/clamd.sock')
// Bot check on inquiry forms: the site key goes into the pages, the secret key only into this process
console.log(applyTurnstileKeys(built.env, secrets))
if (!releaseCommit) {
  delete built.env.APP_COMMIT
}

const entry = path.join(ROOT, 'infra/deploy/storefront-entry.mjs')
const workerServe = path.join(ROOT, 'apps/storefront-worker/src/serve.ts')
if (!fs.existsSync(entry) || !fs.existsSync(workerServe)) {
  console.error('缺少买家站入口文件 infra/deploy/storefront-entry.mjs 或 apps/storefront-worker/src/serve.ts。')
  process.exit(4)
}

const child = spawn(process.execPath, [entry, String(PORT)], {
  cwd: ROOT,
  env: built.env,
  stdio: 'inherit',
})
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig))
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
