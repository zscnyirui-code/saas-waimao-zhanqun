#!/usr/bin/env bash
# 在 GitHub Actions 的机器上准备到测试服务器的 SSH 连接（deploy 与 deploy-init 两个流程共用）。
# 读环境变量：DEPLOY_SSH_KEY（私钥，来自仓库密钥）、DEPLOY_HOST、DEPLOY_USER、DEPLOY_HOST_FINGERPRINT。
# 结果：~/.ssh/config 里有一个叫 deploy-target 的主机；向 $GITHUB_OUTPUT 写 ready=true|false。
# 没配密钥或服务器还没初始化时写 ready=false 并给出提示（REQUIRE_KEY=1 时没密钥算失败；SKIP_INIT_CHECK=1 时不查初始化）。
# 私钥只写进权限 0600 的文件，不回显。
set -euo pipefail
out() { echo "$1" >>"${GITHUB_OUTPUT:-/dev/null}"; }

if [ -z "${DEPLOY_SSH_KEY:-}" ]; then
  if [ "${REQUIRE_KEY:-0}" = 1 ]; then echo "::error::还没有配置仓库密钥 DEPLOY_SSH_KEY，见 infra/deploy/README.md"; exit 1; fi
  echo "::warning::还没有配置仓库密钥 DEPLOY_SSH_KEY，这次不部署。见 infra/deploy/README.md"
  out ready=false; exit 0
fi
: "${DEPLOY_HOST:?}" "${DEPLOY_USER:?}" "${DEPLOY_HOST_FINGERPRINT:?}"

umask 077
mkdir -p ~/.ssh
printf '%s\n' "$DEPLOY_SSH_KEY" | tr -d '\r' >~/.ssh/deploy_key

# 取服务器的主机公钥，指纹与登记的一致才写进 known_hosts
scan="$(ssh-keyscan -T 15 -t ed25519 "$DEPLOY_HOST" 2>/dev/null || true)"
[ -n "$scan" ] || { echo "::error::连不上服务器 $DEPLOY_HOST 的 22 端口"; exit 1; }
got="$(printf '%s\n' "$scan" | ssh-keygen -lf - | awk '{print $2}' | head -n 1)"
if [ "$got" != "$DEPLOY_HOST_FINGERPRINT" ]; then
  echo "::error::服务器指纹对不上（登记的是 $DEPLOY_HOST_FINGERPRINT，实际是 $got），已停止。服务器重装过的话，更新仓库变量 DEPLOY_HOST_FINGERPRINT"
  exit 1
fi
printf '%s\n' "$scan" >~/.ssh/known_hosts_deploy
cat >>~/.ssh/config <<CFG
Host deploy-target
  HostName $DEPLOY_HOST
  User $DEPLOY_USER
  IdentityFile ~/.ssh/deploy_key
  IdentitiesOnly yes
  UserKnownHostsFile ~/.ssh/known_hosts_deploy
  StrictHostKeyChecking yes
  BatchMode yes
  ConnectTimeout 20
  ServerAliveInterval 30
CFG

ssh deploy-target true || { echo "::error::密钥登录失败：检查 DEPLOY_SSH_KEY 是否是 deploy 用户的那把私钥"; exit 1; }
if [ "${SKIP_INIT_CHECK:-0}" != 1 ]; then
  want="$(sed -n 's/^INIT_VERSION=//p' infra/deploy/server-init.sh | head -n 1)"
  have="$(ssh deploy-target 'cat /srv/waimao/.initialized 2>/dev/null || true')"
  if [ -z "$have" ]; then
    echo "::warning::服务器还没有初始化，这次不部署。请所有者先在 Actions 页面运行一次 deploy-init（输入 init）"
    out ready=false; exit 0
  fi
  if [ "$have" != "$want" ]; then
    echo "::warning::服务器的初始化内容有更新（需要版本 $want），这次不部署。请所有者在 Actions 页面再运行一次 deploy-init（输入 init），然后重新运行 deploy"
    out ready=false; exit 0
  fi
fi
out ready=true
