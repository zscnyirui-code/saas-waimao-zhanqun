#!/bin/sh
# 本机仓库自动上云：把 main、检查点标签 cp/* 与保全快照 refs/eng/wip/* 推到 origin（GitHub 私有仓库）。
# 由 LaunchAgent local.trade-platform.autopush 每 10 分钟运行一次，登录后也会先跑一次（见 docs/ENVIRONMENT.md）。
# 只做快进推送：远端分叉时推送失败并记日志，绝不 --force。日志在 .eng/runtime/autopush.log（不入库）。
# 手动跑一次：sh tools/dev/autopush.sh；停用：launchctl bootout gui/$(id -u)/local.trade-platform.autopush

ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)" || exit 0
cd "$ROOT" || exit 0
mkdir -p "$ROOT/.eng/runtime"
LOG="$ROOT/.eng/runtime/autopush.log"
log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >>"$LOG"; }

git rev-parse --git-dir >/dev/null 2>&1 || exit 0
git remote get-url origin >/dev/null 2>&1 || {
  log "没有配置 origin，跳过"
  exit 0
}

# 同一时间只跑一个；锁超过 30 分钟视为上次异常退出的残留
LOCK="$ROOT/.eng/runtime/autopush.lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  [ -n "$(find "$LOCK" -maxdepth 0 -mmin +30 2>/dev/null)" ] || exit 0
  rmdir "$LOCK" 2>/dev/null
  mkdir "$LOCK" 2>/dev/null || exit 0
fi
trap 'rmdir "$LOCK" 2>/dev/null' EXIT

# 后台运行不能停下来等输入；网速低于 1KB/s 持续 60 秒就放弃，下一轮再试
export GIT_TERMINAL_PROMPT=0
out="$(git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=60 push --porcelain origin \
  'refs/heads/main:refs/heads/main' 'refs/tags/cp/*:refs/tags/cp/*' 'refs/eng/wip/*:refs/eng/wip/*' 2>&1)"
rc=$?
if [ "$rc" -ne 0 ]; then
  log "推送失败（退出码 ${rc}）：$(printf '%s' "$out" | tr '\n' ' ' | cut -c1-500)"
  exit 0
fi
# --porcelain 每个引用一行：标志、制表符、源:目标。标志为空格（快进）、*（新建）时表示这次真的推了东西；=（已是最新）不记
TAB="$(printf '\t')"
pushed="$(printf '%s\n' "$out" | grep -E "^[ *]${TAB}" | cut -f2 | cut -d: -f2 | tr '\n' ' ')"
[ -n "$pushed" ] && log "已推送：$pushed"
exit 0
