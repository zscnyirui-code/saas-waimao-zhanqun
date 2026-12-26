#!/usr/bin/env bash
# 部署时以 deploy 用户运行（deploy.sh 调用）：把定时任务装成该用户的 systemd 单元，不需要 root，可重复运行。
# 依赖 server-init.sh 已执行的 loginctl enable-linger（否则退出登录后定时器会停）。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
DEST="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

if [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)" != yes ]; then
  echo "错误：$(id -un) 没有开启 linger，定时任务装了也不会常驻；请所有者在 Actions 再运行一次 deploy-init" >&2
  exit 1
fi
mkdir -p "$DEST"
for unit in "$ROOT"/infra/deploy/systemd-user/waimao-*; do
  sed "s|@ROOT@|$ROOT|g" "$unit" >"$DEST/$(basename "$unit")"
done
systemctl --user daemon-reload
# A timer whose unit files are not in this checkout is left out; a unit whose script is not there is
# skipped by systemd (ConditionPathExists). Neither may fail the deploy.
# 定时发布每分钟一次；单元是 oneshot，上一次没结束不会再起
TIMERS=()
for name in weekly-report analytics-rollup scheduled-publish kyb-retention; do
  if [ -f "$ROOT/infra/deploy/systemd-user/waimao-$name.service" ] && [ -f "$ROOT/infra/deploy/systemd-user/waimao-$name.timer" ]; then
    TIMERS+=("waimao-$name.timer")
  fi
done
if [ "${#TIMERS[@]}" -gt 0 ]; then
  systemctl --user enable "${TIMERS[@]}"
  systemctl --user restart "${TIMERS[@]}"
fi
# 商户域名证书：只有所有者装过 root 脚本（install-certificates.sh）才启用，没装不影响部署
# WAIMAO_CERT_HELPER exists for tests.
if [ -x "${WAIMAO_CERT_HELPER:-/usr/local/sbin/waimao-cert}" ] && [ -f "$ROOT/infra/deploy/certificates/waimao-site-certificates.timer" ]; then
  for unit in "$ROOT"/infra/deploy/certificates/waimao-*; do
    sed "s|@ROOT@|$ROOT|g" "$unit" >"$DEST/$(basename "$unit")"
  done
  systemctl --user daemon-reload
  systemctl --user enable waimao-site-certificates.timer
  systemctl --user restart waimao-site-certificates.timer
fi
