#!/usr/bin/env node
// 本地调用 modern-web-guidance（GoogleChrome 出品，Apache-2.0）的包装。见 docs/ADR/0007 与 .claude/skills/modern-web-guidance。
//
// 为什么不照上游写法用 `npx -y modern-web-guidance@latest`：
// - 那样每次都去 npm 拉最新版并执行，等于每次运行一份没审查过的代码，也绕过了“只装发布满 14 天的版本”（pnpm-workspace.yaml）。
//   这里用根 package.json 里精确锁定、锁文件带完整性哈希的那一版，离线运行。
// - 上游默认开遥测：把搜索词原文、结果、操作系统、所用 Agent 发到 play.googleapis.com。项目资料不发给未经批准的第三方，
//   所以这里一律设 DISABLE_TELEMETRY=1（设了之后它连上报进程都不起）。
// - 只放行只读的子命令。install、update、uninstall 会再去 npx 联网装东西，set-* 会改配置文件（浏览器支持策略在 .mwgrc 里人工维护），一律拦下。
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ALLOWED = new Set(['search', 'list', 'retrieve', 'legacy-scan', '--version', '-v', '--help', '-h'])
const USAGE = `用法：node tools/dev/mwg.mjs <search|list|retrieve|legacy-scan> [参数]
  search "<2–5 个英文词>"     按能力或界面模式找指南，返回 [{ id, description }]
  retrieve "<id>[,<id>…]"     取指南全文（可以一次取几个，逗号分隔）
  list                        列出全部指南
  legacy-scan <路径> --json   扫出旧写法（只在做整体现代化审计时用）`

const args = process.argv.slice(2)
const cmd = args[0]
if (!cmd || !ALLOWED.has(cmd)) {
  console.error(cmd ? `不允许的子命令：${cmd}\n\n${USAGE}` : USAGE)
  process.exit(2)
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const cli = join(root, 'node_modules', 'modern-web-guidance', 'skills', 'modern-web-guidance', 'modern-web.mjs')
if (!existsSync(cli)) {
  console.error('找不到 modern-web-guidance：先在项目根目录运行 pnpm install（它是根 package.json 里锁定版本的开发依赖）。')
  process.exit(3)
}

const env = { ...process.env, DISABLE_TELEMETRY: '1' }
const r = spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit', env })
if (r.error) {
  console.error(`运行失败：${r.error.message}`)
  process.exit(1)
}
process.exit(r.status ?? 1)
