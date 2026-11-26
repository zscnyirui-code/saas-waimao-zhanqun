#!/usr/bin/env node
// 本地调用 modern-web-guidance（GoogleChrome 出品，Apache-2.0）的包装。见 docs/ADR/0007 与 .claude/skills/modern-web-guidance。
//
// 为什么不照上游写法用 `npx -y modern-web-guidance@latest`：
// - 那样每次都去 npm 拉最新版并执行，等于每次运行一份没审查过的代码，也绕过了“只装发布满 14 天的版本”（pnpm-workspace.yaml）。
//   这里用根 package.json 里精确锁定、锁文件带完整性哈希的那一版，离线运行。
// - 上游默认开遥测：把搜索词原文、结果、操作系统、所用 Agent 发到 play.googleapis.com。项目资料不发给未经批准的第三方，
//   所以这里一律设 DISABLE_TELEMETRY=1（设了之后它连上报进程都不起），调用方改不了。
// - 只放行只读的子命令。install、update、uninstall 会再去 npx 联网装东西，set-* 会改配置文件（浏览器支持策略在 .mwgrc 里人工维护），一律拦下。
// - 子进程的工作目录固定为项目根目录：它从工作目录往上找 .mwgrc，在项目之外运行会读到 ~/.mwgrc，把项目策略顶替掉。
// - legacy-scan 会调用本机 git（git ls-files），而 git 会执行被扫仓库配置的 core.fsmonitor 命令：
//   这里强制关掉 fsmonitor，并且只允许扫描项目目录之内的路径（不要拿它扫第三方或下载来的代码）。
// - 它支持往当前目录或任意目录写日志（ENABLE_FILE_LOGGING、MODERN_WEB_LOG_DIR）：这两个变量一律去掉。
import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ALLOWED = new Set(['search', 'list', 'retrieve', 'legacy-scan', '--version', '-v', '--help', '-h'])
const USAGE = `用法：node tools/dev/mwg.mjs <search|list|retrieve|legacy-scan> [参数]
  search "<2–5 个英文词>"     按能力或界面模式找指南，返回 [{ id, description }]
  retrieve "<id>[,<id>…]"     取指南全文（可以一次取几个，逗号分隔）
  list                        列出全部指南
  legacy-scan <路径> --json   扫出旧写法（只在做整体现代化审计时用；路径必须在项目目录之内）`

const args = process.argv.slice(2)
const cmd = args[0]
if (!cmd || !ALLOWED.has(cmd)) {
  console.error(cmd ? `不允许的子命令：${cmd}\n\n${USAGE}` : USAGE)
  process.exit(2)
}

const root = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..'))
const cli = join(root, 'node_modules', 'modern-web-guidance', 'skills', 'modern-web-guidance', 'modern-web.mjs')
if (!existsSync(cli)) {
  console.error('找不到 modern-web-guidance：先在项目根目录运行 pnpm install（它是根 package.json 里锁定版本的开发依赖）。')
  process.exit(3)
}

const env = { ...process.env, DISABLE_TELEMETRY: '1' }
delete env.ENABLE_FILE_LOGGING
delete env.MODERN_WEB_LOG_DIR

let childArgs = args
if (cmd === 'legacy-scan') {
  // 路径参数按调用方的工作目录解析成绝对路径，并且必须落在项目目录之内
  const callerCwd = process.cwd()
  childArgs = [cmd]
  // 带值的选项：后面那个参数是选项的值（指南编号、版本号），不是路径
  const VALUE_OPTIONS = new Set(['--guide', '--skill-version'])
  const rest = args.slice(1)
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (a.startsWith('-')) {
      childArgs.push(a)
      if (VALUE_OPTIONS.has(a) && i + 1 < rest.length) childArgs.push(rest[++i])
      continue
    }
    const abs = resolve(callerCwd, a)
    let real
    try {
      real = realpathSync(abs)
    } catch {
      console.error(`路径不存在：${a}`)
      process.exit(2)
    }
    const rel = relative(root, real)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      console.error(`legacy-scan 只扫项目目录之内的路径：${a}`)
      process.exit(2)
    }
    childArgs.push(real)
  }
  // 关掉被扫仓库的 fsmonitor 钩子（git 2.31 起支持用环境变量追加配置）。
  // 调用方环境里的 GIT_CONFIG_PARAMETERS（git -c 传给子进程的配置）优先级更高，会盖过下面的设置，一并去掉。
  delete env.GIT_CONFIG_PARAMETERS
  const n = Number(env.GIT_CONFIG_COUNT ?? 0) || 0
  env.GIT_CONFIG_COUNT = String(n + 1)
  env[`GIT_CONFIG_KEY_${n}`] = 'core.fsmonitor'
  env[`GIT_CONFIG_VALUE_${n}`] = 'false'
}

const r = spawnSync(process.execPath, [cli, ...childArgs], { stdio: 'inherit', env, cwd: root })
if (r.error) {
  console.error(`运行失败：${r.error.message}`)
  process.exit(1)
}
process.exit(r.status ?? 1)
