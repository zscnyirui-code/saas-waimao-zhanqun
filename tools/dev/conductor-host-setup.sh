#!/usr/bin/env bash
# 云主机一键安装：多 AI 调度器的总控（integrator），以及所有者自己的工位。
# 适用 Ubuntu 22.04 / 24.04（x86_64 或 arm64），用 root 运行。规格见 docs/engineering/CLOUD-HOST-SPEC.md，
# 调度器见 docs/engineering/CONDUCTOR-SPEC.md 第 14 节，上手见 docs/engineering/CONDUCTOR-WORKERS.md。
#
#   sudo bash conductor-host-setup.sh install              装系统依赖、conductor 用户、Node、pnpm、三家 CLI、systemd 单元
#   sudo bash conductor-host-setup.sh clone                 填好 /etc/conductor/integrator.env 里的令牌后，克隆仓库并装依赖
#   sudo bash conductor-host-setup.sh add-worker <名字>     在本机再加一个工位（例如所有者自己的 Codex 账号）
#   sudo bash conductor-host-setup.sh status                看服务状态与调度器状态
#
# 凭据只写在 /etc/conductor/*.env（root:conductor 0640），不进仓库、不进命令行参数、不进 git 配置。
set -euo pipefail

REPO_SLUG="${REPO_SLUG:-zscnyirui-code/saas-waimao-zhanqun}"
# 目标分支：默认是专用的集成分支，所有者验收后再经 PR 合进 main（推 main 需所有者另行批准）
TARGET="${TARGET:-auto/integration}"
NODE_VERSION="${NODE_VERSION:-22.23.5}"
PNPM_VERSION="${PNPM_VERSION:-11.21.0}"
HOME_DIR=/srv/conductor
ETC=/etc/conductor
NPM_PREFIX="$HOME_DIR/.npm-global"
SVC_PATH="$NPM_PREFIX/bin:/usr/local/bin:/usr/bin:/bin"

say() { printf '\n== %s\n' "$*"; }
die() { printf '错误：%s\n' "$*" >&2; exit 1; }
need_root() { [ "$(id -u)" = 0 ] || die "请用 root 运行（sudo bash $0 $*）"; }
as_conductor() { sudo -u conductor -H env PATH="$SVC_PATH" HOME="$HOME_DIR" "$@"; }

# 从 env 文件里读一个键（不 source，避免执行文件里的内容）
env_get() {
  local file="$1" key="$2"
  [ -f "$file" ] || return 0
  sed -n "s/^${key}=//p" "$file" | tail -n 1 | sed -e 's/^"//' -e 's/"$//'
}

git_auth_args() {
  local token="$1" # secret-scan:allow 变量赋值，值来自 env 文件，不是明文密钥
  [ -n "$token" ] || return 0
  printf '%s\n' "-c" "http.https://github.com/.extraheader=AUTHORIZATION: basic $(printf 'x-access-token:%s' "$token" | base64 -w0)"
}

install_node() {
  if command -v node >/dev/null 2>&1 && node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
    say "Node 已有：$(node -v)"
    return
  fi
  local arch
  case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) die "不支持的架构：$(uname -m)" ;;
  esac
  local name="node-v${NODE_VERSION}-linux-${arch}"
  local tmp
  tmp="$(mktemp -d)"
  say "下载 Node ${NODE_VERSION}（核对 SHA-256）"
  curl -fsSL -o "$tmp/$name.tar.xz" "https://nodejs.org/dist/v${NODE_VERSION}/${name}.tar.xz"
  curl -fsSL -o "$tmp/SHASUMS256.txt" "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"
  (cd "$tmp" && grep " ${name}.tar.xz\$" SHASUMS256.txt | sha256sum -c -)
  mkdir -p /opt
  tar -xJf "$tmp/$name.tar.xz" -C /opt
  for b in node npm npx corepack; do ln -sf "/opt/$name/bin/$b" "/usr/local/bin/$b"; done
  rm -rf "$tmp"
}

write_units() {
  say "写 systemd 单元"
  cat >/etc/systemd/system/conductor-integrator.service <<EOF
[Unit]
Description=多 AI 调度器（总控 integrator）
After=network-online.target
Wants=network-online.target

[Service]
User=conductor
Group=conductor
WorkingDirectory=$HOME_DIR/repo
EnvironmentFile=$ETC/integrator.env
Environment=PATH=$SVC_PATH
Environment=HOME=$HOME_DIR
ExecStart=/usr/local/bin/node tools/eng/conductor.mjs run --mode integrator --interval 60
Restart=always
RestartSec=60
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full

[Install]
WantedBy=multi-user.target
EOF
  cat >/etc/systemd/system/conductor-worker@.service <<EOF
[Unit]
Description=多 AI 调度器工位 %i
After=network-online.target
Wants=network-online.target

[Service]
User=conductor
Group=conductor
WorkingDirectory=$HOME_DIR/workers/%i/repo
EnvironmentFile=$ETC/worker-%i.env
Environment=PATH=$SVC_PATH
Environment=HOME=$HOME_DIR/workers/%i
ExecStart=/usr/local/bin/node tools/eng/conductor.mjs run --mode worker --interval 60
Restart=always
RestartSec=60
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
}

env_template() {
  local file="$1" worker="$2" plan="$3"
  [ -f "$file" ] && { say "保留已有的 $file"; return; }
  umask 027
  cat >"$file" <<EOF
# 调度器凭据（root:conductor 0640）。改完：sudo systemctl restart <服务名>
# 机器人令牌：只能访问本仓库的 fine-grained PAT（Contents 读写），用于推看板、租约、工位分支与目标分支
CONDUCTOR_GITHUB_TOKEN=
CONDUCTOR_WORKER=$worker
# 账号档位：pro / max / team（决定并发与能派的模型档位）
CONDUCTOR_PLAN=$plan
# 本工位能用的模型家族，逗号分隔；留空则自动探测（命令在 PATH 里且有凭据）
CONDUCTOR_FAMILIES=
# Claude 订阅：在本机以 conductor 用户运行 claude setup-token 得到的长期令牌
CLAUDE_CODE_OAUTH_TOKEN=
# 可选：Codex / Gemini / DeepSeek（DeepSeek 已获所有者批准读仓库代码）
OPENAI_API_KEY=
GEMINI_API_KEY=
DEEPSEEK_API_KEY=
EOF
  chown root:conductor "$file"
  chmod 0640 "$file"
  say "已生成 $file，请填写后再继续"
}

clone_into() {
  local dir="$1" envfile="$2"
  local token
  token="$(env_get "$envfile" CONDUCTOR_GITHUB_TOKEN)"
  [ -n "$token" ] || die "$envfile 里还没填 CONDUCTOR_GITHUB_TOKEN"
  if [ ! -d "$dir/.git" ]; then
    say "克隆 $REPO_SLUG → $dir"
    mkdir -p "$(dirname "$dir")"
    chown conductor:conductor "$(dirname "$dir")"
    mapfile -t auth < <(git_auth_args "$token")
    as_conductor git "${auth[@]}" clone --quiet "https://github.com/$REPO_SLUG.git" "$dir"
  fi
  if as_conductor git -C "$dir" rev-parse --verify --quiet "refs/remotes/origin/$TARGET" >/dev/null; then
    as_conductor git -C "$dir" checkout --quiet "$TARGET"
  else
    say "远端还没有 $TARGET：从 origin/main 建（总控第一轮会推上去）"
    as_conductor git -C "$dir" checkout --quiet -B "$TARGET" origin/main
  fi
  as_conductor git -C "$dir" config user.name conductor
  as_conductor git -C "$dir" config user.email conductor@localhost
  say "装依赖（pnpm install）"
  (cd "$dir" && as_conductor pnpm install --frozen-lockfile)
  as_conductor mkdir -p "$dir/.eng/runtime"
}

write_overlay() {
  local dir="$1" plan="$2"
  local f="$dir/.eng/runtime/conductor.local.json"
  [ -f "$f" ] && { say "保留已有的 $f"; return; }
  # 只有专用集成分支默认推送；目标是 main 时保持不推，等所有者批准
  local push=true
  [ "$TARGET" = main ] && push=false
  as_conductor tee "$f" >/dev/null <<EOF
{
  "host": { "caps": ["cloud"], "plan": "$plan" },
  "integration": { "target": "$TARGET", "push": $push },
  "leases": { "mode": "git" }
}
EOF
  say "已写 $f（目标 $TARGET，push=$push）"
}

cmd_install() {
  need_root install
  . /etc/os-release
  [ "${ID:-}" = ubuntu ] || say "提示：脚本按 Ubuntu 写，当前是 ${PRETTY_NAME:-未知系统}"
  say "装系统依赖"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  apt-get install -y -q git curl ca-certificates xz-utils build-essential sudo
  id conductor >/dev/null 2>&1 || useradd --system --create-home --home-dir "$HOME_DIR" --shell /bin/bash conductor
  install_node
  say "启用 pnpm $PNPM_VERSION"
  corepack enable --install-directory /usr/local/bin
  as_conductor corepack prepare "pnpm@$PNPM_VERSION" --activate
  say "装三家命令行（claude、codex、gemini）到 $NPM_PREFIX"
  as_conductor npm config set prefix "$NPM_PREFIX"
  as_conductor npm install -g --no-fund --no-audit @anthropic-ai/claude-code @openai/codex @google/gemini-cli
  install -d -m 0750 -o root -g conductor "$ETC"
  env_template "$ETC/integrator.env" "owner-server" "max"
  write_units
  cat <<EOF

下一步：
  1. 编辑 $ETC/integrator.env：填 CONDUCTOR_GITHUB_TOKEN；要让总控自己也干活，再填 CLAUDE_CODE_OAUTH_TOKEN
     （sudo -u conductor -H $NPM_PREFIX/bin/claude setup-token 生成）等。
  2. sudo bash $0 clone
  3. sudo systemctl enable --now conductor-integrator
EOF
}

cmd_clone() {
  need_root clone
  clone_into "$HOME_DIR/repo" "$ETC/integrator.env"
  write_overlay "$HOME_DIR/repo" "$(env_get "$ETC/integrator.env" CONDUCTOR_PLAN)"
  say "自检"
  (cd "$HOME_DIR/repo" && as_conductor env CONDUCTOR_MODE=integrator node tools/eng/conductor.mjs status --mode integrator) || true
  echo "启动：sudo systemctl enable --now conductor-integrator；看日志：journalctl -u conductor-integrator -f"
}

cmd_add_worker() {
  need_root add-worker
  local name="${1:-}"
  [[ "$name" =~ ^[A-Za-z0-9._-]+$ ]] || die "用法：add-worker <名字>（字母、数字、点、下划线、连字符）"
  install -d -m 0750 -o conductor -g conductor "$HOME_DIR/workers/$name"
  env_template "$ETC/worker-$name.env" "$name" "max"
  if [ -z "$(env_get "$ETC/worker-$name.env" CONDUCTOR_GITHUB_TOKEN)" ]; then
    echo "填好 $ETC/worker-$name.env 后再运行一次：sudo bash $0 add-worker $name"
    return
  fi
  clone_into "$HOME_DIR/workers/$name/repo" "$ETC/worker-$name.env"
  write_overlay "$HOME_DIR/workers/$name/repo" "$(env_get "$ETC/worker-$name.env" CONDUCTOR_PLAN)"
  echo "启动：sudo systemctl enable --now conductor-worker@$name；看日志：journalctl -u conductor-worker@$name -f"
}

cmd_status() {
  systemctl --no-pager --all list-units 'conductor-*' || true
  [ -d "$HOME_DIR/repo" ] && (cd "$HOME_DIR/repo" && as_conductor node tools/eng/conductor.mjs status --mode integrator) || true
}

case "${1:-}" in
  install) cmd_install ;;
  clone) cmd_clone ;;
  add-worker) shift; cmd_add_worker "$@" ;;
  status) cmd_status ;;
  *) sed -n '2,13p' "$0"; exit 2 ;;
esac
