#!/bin/sh
# 把自动推送改用仓库专用的 SSH 部署密钥：只能访问 zscnyirui-code/saas-waimao-zhanqun 这一个仓库，
# 不依赖任何人的 gh 登录，也和桌面 Claude app、CLI、Gemini 用的是哪个账号无关。
# 由所有者亲自运行：sh tools/dev/setup-deploy-key.sh（要联网；会调用钥匙串里的 gh 登录令牌登记一次部署密钥）
#
# 做的事：
#   1. 在 ~/.ssh 生成专用密钥 saas-waimao-zhanqun_deploy（已有就沿用，不覆盖）
#   2. 从 GitHub 官方接口取主机公钥，写进专用的 known_hosts（不改 ~/.ssh/known_hosts）
#   3. 用 gh 把公钥登记为这个仓库的可写部署密钥（已登记就跳过）
#   4. 本仓库的 origin 改用 SSH，并只在本仓库的 Git 配置里指定这把密钥（不改全局配置）
#   5. 验证连接与推送权限
# 撤销：在 GitHub 仓库 Settings → Deploy keys 删除 autopush@…，再删 ~/.ssh/saas-waimao-zhanqun_deploy*
set -eu

REPO=zscnyirui-code/saas-waimao-zhanqun
ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)"
GH="$ROOT/.tools/bin/gh"
KEY="$HOME/.ssh/saas-waimao-zhanqun_deploy"
KH="$HOME/.ssh/known_hosts_github_saas-waimao-zhanqun"
HOSTTAG="autopush@$(scutil --get LocalHostName 2>/dev/null || hostname -s)"

mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
if [ -e "$KEY" ]; then
  echo "1. 密钥已存在，沿用：$KEY"
else
  ssh-keygen -q -t ed25519 -N "" -C "saas-waimao-zhanqun deploy key · $HOSTTAG" -f "$KEY"
  echo "1. 已生成密钥：$KEY"
fi
chmod 600 "$KEY"

"$GH" api meta --jq '.ssh_keys[]' | while read -r k; do
  printf 'github.com %s\n[ssh.github.com]:443 %s\n' "$k" "$k"
done >"$KH"
chmod 644 "$KH"
want="$("$GH" api meta --jq '.ssh_key_fingerprints.SHA256_ED25519')"
have="$(ssh-keygen -lf "$KH" | awk '/ED25519/ {print $2; exit}' | sed 's/^SHA256://')"
[ -n "$want" ] && [ "$want" = "$have" ] || {
  echo "GitHub 主机指纹核对不一致（官方 ${want}，文件里 ${have}），停止"
  exit 1
}
echo "2. GitHub 主机公钥已写入 ${KH}（ED25519 指纹 SHA256:${have} 与官方一致）"

if "$GH" repo deploy-key list --repo "$REPO" 2>/dev/null | grep -q "$HOSTTAG"; then
  echo "3. 部署密钥已登记过：$HOSTTAG"
else
  "$GH" repo deploy-key add "$KEY.pub" --repo "$REPO" --title "$HOSTTAG" --allow-write
  echo "3. 已登记可写部署密钥：$HOSTTAG"
fi

cd "$ROOT"
git config --local core.sshCommand "ssh -i '$KEY' -o IdentitiesOnly=yes -o UserKnownHostsFile='$KH' -o StrictHostKeyChecking=yes -o BatchMode=yes"
git remote set-url origin "git@github.com:$REPO.git"
git config --local --unset-all credential.https://github.com.helper 2>/dev/null || true
echo "4. origin 已改为 $(git remote get-url origin)，密钥只配在本仓库"

git ls-remote origin refs/heads/main >/dev/null
git push --dry-run origin main >/dev/null 2>&1
echo "5. SSH 连接与推送权限验证通过"
echo "完成。自动推送（LaunchAgent local.trade-platform.autopush）从下一轮起改用部署密钥。"
echo "可选：运行 $GH auth logout 退出 gh 登录，删除那个能访问你所有仓库的令牌；以后要管理仓库时再登录。"
