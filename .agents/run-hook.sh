#!/bin/sh
# 兼容 Antigravity 桌面端 / IDE / 多账号环境的 POSIX Node 路径解析包装器
# 工作目录由 Antigravity 设为包含 hooks.json 的 .agents/ 目录
set -e

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)"

if command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
else
  NODE_BIN=""
  for candidate in \
    "$HOME/.nvm/versions/node/"*/bin/node \
    "/opt/homebrew/bin/node" \
    "/usr/local/bin/node"
  do
    if [ -x "$candidate" ]; then
      NODE_BIN="$candidate"
    fi
  done
fi

if [ -z "$NODE_BIN" ]; then
  printf '{}\n'
  exit 0
fi

# ENG-11：钩子进程拿不到 ANTIGRAVITY_* 变量，钩子里起的 eng 命令（回合结束自动检查点等）以前都署名成 cli
ENG_ACTOR="${ENG_ACTOR:-gemini}"
export ENG_ACTOR

exec "$NODE_BIN" "$REPO_ROOT/tools/eng/agy-relay.mjs" "$@" --root "$REPO_ROOT"
