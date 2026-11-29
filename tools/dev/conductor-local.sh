#!/bin/sh
# 本地 Mac 接入多 AI 调度器（规格 docs/engineering/CONDUCTOR-SPEC.md 第 16 节，各自分支传输）。
# 由所有者亲自在终端运行（Claude Code 沙盒里推不出去，所以调度器由 LaunchAgent 在沙盒外跑）：
#
#   sh tools/dev/conductor-local.sh install worker <工位名> [max|pro|team] [家族,家族]   本机当工位，推 worker/<工位名>
#   sh tools/dev/conductor-local.sh install integrator [总控名]                          本机待命顶替总控，只推目标分支
#   sh tools/dev/conductor-local.sh status worker <工位名> | status integrator [总控名]
#   sh tools/dev/conductor-local.sh uninstall worker <工位名> | uninstall integrator [总控名]
#
# 做的事：
#   1. 在 ~/conductor/ 下给这个角色单独克隆一份仓库，检出目标分支（不碰你平时用的 main 工作区：
#      事件日志只能有一个写入方，第 13 节）。推送沿用本仓库已经配好的部署密钥（setup-deploy-key.sh）。
#   2. 在克隆里装依赖，写本机配置 .eng/runtime/conductor.local.json（leases.mode = branch）。
#   3. 登记 LaunchAgent local.trade-platform.conductor-<角色>-<名字>：登录后启动，异常退出自动重启；
#      看到 .eng/STOP 正常退出后不再重启。
# 停：在克隆目录里运行 node tools/eng/conductor.mjs halt；彻底停用：uninstall。
#
# 注意：工位里的模型在沙盒外、以你的用户身份运行，读得到你主目录下的文件。只在你愿意这样做时安装工位；
# 只装 integrator 时本机不跑模型（host.families 为空），只做合并与门禁。
set -eu

REPO=zscnyirui-code/saas-waimao-zhanqun
TARGET="${CONDUCTOR_TARGET:-claude/project-thread-8qwfrx}"
ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)"
BASE="${CONDUCTOR_LOCAL_HOME:-$HOME/conductor}"
AGENTS="$HOME/Library/LaunchAgents"

die() {
  echo "错误：$*" >&2
  exit 1
}
usage() {
  sed -n '4,8p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
}
valid_name() { printf '%s' "$1" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' && ! printf '%s' "$1" | grep -q '\.\.'; }

cmd="${1:-}"
role="${2:-}"
[ -n "$cmd" ] && [ -n "$role" ] || usage
case "$role" in
  worker)
    name="${3:-}"
    [ -n "$name" ] || die "工位要有名字，例如 shaoyi-mac-claude1"
    plan="${4:-max}"
    families="${5:-claude}"
    ;;
  integrator)
    name="${3:-$(scutil --get LocalHostName 2>/dev/null || hostname -s)-integrator}"
    plan=""
    families=""
    ;;
  *) usage ;;
esac
valid_name "$name" || die "名字只能用字母、数字、点、下划线、连字符：$name"
LABEL="local.trade-platform.conductor-$role-$name"
PLIST="$AGENTS/$LABEL.plist"
DIR="$BASE/saas-waimao-zhanqun-$role-$name"

install() {
  command -v node >/dev/null || die "找不到 node"
  command -v pnpm >/dev/null || die "找不到 pnpm"
  ssh_cmd="$(git -C "$ROOT" config --local --get core.sshCommand || true)"
  [ -n "$ssh_cmd" ] || die "本仓库还没配部署密钥：先运行 sh tools/dev/setup-deploy-key.sh"
  mkdir -p "$BASE" "$AGENTS"
  if [ -d "$DIR/.git" ]; then
    echo "1. 克隆已存在，沿用：$DIR"
  else
    git -c core.sshCommand="$ssh_cmd" clone --quiet --reference-if-able "$ROOT" --dissociate -b "$TARGET" "git@github.com:$REPO.git" "$DIR"
    echo "1. 已克隆到 $DIR（目标分支 $TARGET）"
  fi
  git -C "$DIR" config --local core.sshCommand "$ssh_cmd"
  git -C "$DIR" config --local user.name "conductor $name"
  git -C "$DIR" config --local user.email "conductor@localhost"
  git -C "$DIR" fetch --quiet origin "$TARGET"
  git -C "$DIR" checkout --quiet "$TARGET"
  git -C "$DIR" merge --ff-only --quiet "origin/$TARGET" || die "克隆里的 $TARGET 与远端分叉，先人工处理"

  (cd "$DIR" && pnpm install --frozen-lockfile --prefer-offline >/dev/null)
  echo "2. 依赖已装好"
  mkdir -p "$DIR/.eng/runtime"
  if [ "$role" = worker ]; then
    fam_json="$(printf '%s' "$families" | tr ',' '\n' | sed 's/.*/"&"/' | paste -sd, -)"
    cat >"$DIR/.eng/runtime/conductor.local.json" <<JSON
{"host":{"caps":["local"],"families":[$fam_json],"plan":"$plan"},"integration":{"target":"$TARGET"},"leases":{"mode":"branch"}}
JSON
  else
    cat >"$DIR/.eng/runtime/conductor.local.json" <<JSON
{"host":{"caps":["local"],"families":[]},"integration":{"target":"$TARGET","push":true,"syncFromRemote":false,"trustRemoteReviews":false},"leases":{"mode":"branch"},"maxConcurrent":1}
JSON
  fi
  echo "3. 本机配置已写：$DIR/.eng/runtime/conductor.local.json"

  node_bin="$(command -v node)"
  path_env="$(dirname "$node_bin"):$(dirname "$(command -v pnpm)"):/usr/local/bin:/usr/bin:/bin"
  cat >"$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>ProgramArguments</key>
  <array><string>$node_bin</string><string>tools/eng/conductor.mjs</string><string>run</string><string>--interval</string><string>60</string></array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$path_env</string>
    <key>CONDUCTOR_MODE</key><string>$role</string>
    <key>CONDUCTOR_WORKER</key><string>$name</string>
    <key>CONDUCTOR_LEASES</key><string>branch</string>
$([ "$role" = worker ] && printf '    <key>CONDUCTOR_PLAN</key><string>%s</string>\n    <key>CONDUCTOR_FAMILIES</key><string>%s</string>\n' "$plan" "$families")
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>$DIR/.eng/runtime/launchd.log</string>
  <key>StandardErrorPath</key><string>$DIR/.eng/runtime/launchd.err.log</string>
</dict>
</plist>
PLIST
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  echo "4. 已登记并启动 LaunchAgent $LABEL"
  if [ "$role" = worker ]; then
    echo "完成。本工位推 worker/$name；日志：$DIR/.eng/runtime/conductor.log"
  else
    echo "完成。本机总控先待命，云端总控停下且有工位等结论超过 30 分钟时接手；日志：$DIR/.eng/runtime/conductor.log"
  fi
}

case "$cmd" in
  install) install ;;
  status)
    launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | grep -E '^\s*(state|pid|last exit code)' || echo "LaunchAgent $LABEL 没在运行"
    [ -d "$DIR" ] && (cd "$DIR" && CONDUCTOR_MODE="$role" CONDUCTOR_WORKER="$name" CONDUCTOR_LEASES=branch node tools/eng/conductor.mjs status)
    ;;
  uninstall)
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "已停用并删除 LaunchAgent $LABEL；克隆 $DIR 保留（不再需要时自己删）"
    ;;
  *) usage ;;
esac
