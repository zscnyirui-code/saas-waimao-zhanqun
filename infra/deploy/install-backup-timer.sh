#!/usr/bin/env bash
# 部署时以 deploy 用户运行（deploy.sh 调用）：装每日备份定时任务（用户级 systemd，不需要 root，可重复运行）。
# 与 install-timers.sh 分开，是因为后者装哪几个单元由验收测试固定。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
DEST="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$DEST"
for unit in "$ROOT"/infra/deploy/systemd-backup/waimao-backup.*; do
  sed "s|@ROOT@|$ROOT|g" "$unit" >"$DEST/$(basename "$unit")"
done
systemctl --user daemon-reload
systemctl --user enable waimao-backup.timer
systemctl --user restart waimao-backup.timer
