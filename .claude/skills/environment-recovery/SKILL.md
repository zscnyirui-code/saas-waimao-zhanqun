---
name: environment-recovery
description: 恢复本机开发环境：开发服务栈没在运行、数据库连不上、.tools 或 node_modules 丢失、工具版本变了、系统或应用重启之后、换了一台机器之后使用。
---

# 环境恢复

先读 `docs/ENVIRONMENT.md` 里的沙盒边界：Bash 沙盒里不能监听端口、不能连本机端口、不能写 `.git/`，服务必须经 Preview 通道启动。

## 1. 检查

```bash
node tools/eng/cli.mjs env check --json     # 工具版本与上次快照的差异、缺失的目录
cat .eng/runtime/services.json              # 服务栈心跳；updated_at 超过 15 秒没更新就是没在跑
```

## 2. 依赖（`node_modules` 丢失或锁文件变了）

```bash
NODE_USE_SYSTEM_CA=0 pnpm install
```

要放行的域名：`registry.npmjs.org`。store 与缓存在项目内的 `.tools/`，不要改到用户主目录。

## 3. 工具链（`.tools/pg` 或 `.tools/bin/micromamba` 丢失）

全部装在项目目录里，不做系统级安装。

```bash
# micromamba：从官方发布页下载并核对校验和（放行 github.com、release-assets.githubusercontent.com）
mkdir -p .tools/bin .tools/dl
curl -sSL -o .tools/dl/micromamba-osx-arm64 https://github.com/mamba-org/micromamba-releases/releases/latest/download/micromamba-osx-arm64
curl -sSL -o .tools/dl/micromamba-osx-arm64.sha256 https://github.com/mamba-org/micromamba-releases/releases/latest/download/micromamba-osx-arm64.sha256
[ "$(cut -c1-64 .tools/dl/micromamba-osx-arm64.sha256)" = "$(shasum -a 256 .tools/dl/micromamba-osx-arm64 | cut -c1-64)" ] && cp .tools/dl/micromamba-osx-arm64 .tools/bin/micromamba && chmod +x .tools/bin/micromamba
```

```bash
# PostgreSQL 18 + pgvector（放行 conda.anaconda.org）。缓存与主目录都重定向到项目内，否则沙盒会拒绝
export MAMBA_ROOT_PREFIX="$PWD/.tools/mamba" XDG_CACHE_HOME="$PWD/.tools/cache" XDG_CONFIG_HOME="$PWD/.tools/config" XDG_DATA_HOME="$PWD/.tools/share" CONDA_PKGS_DIRS="$PWD/.tools/mamba/pkgs" HOME="$PWD/.tools/home"
mkdir -p "$HOME" && .tools/bin/micromamba create -y -q -p "$PWD/.tools/pg" -c conda-forge --override-channels 'postgresql=18' 'pgvector=0.8.6'
.tools/pg/bin/postgres --version
```

校验和不一致就停下来告诉所有者，不要继续安装。

## 4. 开发服务栈

用 Preview 工具启动 `.claude/launch.json` 里的 `stack`（`preview_start`，name 为 `stack`）。它会：数据目录不存在时初始化 `.data/pg`、启动 PostgreSQL（只监听 `127.0.0.1:54329`）、建库与角色、应用迁移、启动 `tools/dev/stack.config.json` 里列的应用。状态页在它的端口上，日志用 `preview_logs` 看。

- 状态页显示 `postgres: failed`：看日志。常见原因是上次异常退出留下的进程还占着端口——状态会显示 `external`，这时数据库其实可用。
- `migrate: failed`：转到 `database-recovery` 技能。
- 应用起不来：看该应用的日志（状态页的“日志”链接），多半是依赖没装或类型错误。
- Desktop 应用或系统重启后服务不会自己回来：重新 `preview_start` 即可，`.data/pg` 里的数据还在。不要为此建开机自启或后台守护进程。

## 5. 收尾

```bash
node tools/eng/cli.mjs env snapshot    # 环境确实变了（升级、换机器）才需要
node tools/eng/cli.mjs recover         # 确认 services.fresh 为 true、env 无差异
pnpm test                              # 沙盒内的测试（PGlite）应全部通过
```

## 需要所有者处理的情况

- 要装系统级软件（Docker、OrbStack、Homebrew）或要管理员密码：记到 `BLOCKERS.md`，不要自己装。
- 沙盒拦住了任务必需的操作：对那一条命令申请脱离沙盒；不要改沙盒或权限设置。
- 换了机器：先用 `project-bootstrap` 技能。
