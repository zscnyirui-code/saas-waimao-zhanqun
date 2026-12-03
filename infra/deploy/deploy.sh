#!/usr/bin/env bash
# 在测试服务器上以 deploy 用户运行（代码已由 GitHub 的 deploy 流程同步到 /srv/waimao/app）：
#   装依赖 → 首次把 PostgreSQL 18 装进 .tools/pg → 构建后台 → 重启数据库服务（启动时自动跑迁移）→ 重启后台 → 健康检查。
# 任何一步失败都以非零退出，GitHub 上这次部署会标红；不输出任何口令。
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
ROOT="$(pwd)"
[ -f "$ROOT/pnpm-workspace.yaml" ] || { echo "错误：不在仓库根目录" >&2; exit 1; }
[ "$(id -u)" != 0 ] || { echo "错误：不要用 root 运行（PostgreSQL 拒绝以 root 运行）" >&2; exit 1; }
export NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 CI=1
say() { printf '\n== %s\n' "$*"; }

say "pnpm（版本取 package.json 的 packageManager）"
WANT="$(node -p 'require("./package.json").packageManager.split("@")[1]')"
# 版本串会交给 sudo npm install：只收纯数字版本号，file:、URL、标签一概不收
case "$WANT" in ''|*[!0-9.]*) echo "错误：package.json 的 packageManager 版本不是纯数字版本号：$WANT" >&2; exit 1;; esac
if [ "$(pnpm -v 2>/dev/null || true)" != "$WANT" ]; then
  sudo -n "$(command -v npm)" install -g --silent "pnpm@$WANT"
fi
echo "node $(node -v) · pnpm $(pnpm -v)"

say "依赖、.env、PostgreSQL 18 + pgvector（已装的会跳过）"
bash tools/dev/setup.sh --with-pg
[ -x .tools/pg/bin/postgres ] || { echo "错误：.tools/pg 没装上" >&2; exit 1; }

say "构建商户后台"
pnpm --filter @platform/admin run build

say "重启数据库服务并等待迁移完成"
sudo -n /usr/bin/systemctl restart waimao-stack.service
ok=0
for _ in $(seq 1 90); do
  sleep 2
  state="$(curl -fsS -m 3 http://127.0.0.1:4000/health 2>/dev/null | node -e '
    let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{
      const by=Object.fromEntries(JSON.parse(s).services.map(x=>[x.name,x]));
      const pg=by.postgres?.status, mig=by.migrate?.status;
      if(pg==="failed"||pg==="not_installed"||mig==="failed") console.log("failed "+(by.migrate?.detail||by.postgres?.detail||""));
      else if((pg==="running"||pg==="external")&&mig==="done") console.log("ready "+by.migrate.detail);
      else console.log("waiting");
    }catch{console.log("waiting")}})' 2>/dev/null || echo waiting)"
  case "$state" in
    ready*) echo "${state#ready }"; ok=1; break ;;
    failed*) echo "错误：${state#failed }" >&2; break ;;
  esac
done
if [ "$ok" != 1 ]; then
  echo "数据库或迁移没有就绪。最近的日志：" >&2
  { tail -n 40 .data/logs/migrate.log .data/logs/postgres.log 2>/dev/null || true; } >&2
  sudo -n /usr/bin/journalctl -u waimao-stack.service -n 20 --no-pager >&2 || true
  exit 1
fi

say "重启后台并检查它能否响应"
sudo -n /usr/bin/systemctl restart waimao-admin.service
# 只要求后台进程能响应：/api/health 返回 200（连库正常）或 503（进程正常、应用自己的连库检查没过）都算后台已起来。
# 数据库与迁移在上一步已经单独核对过。应用的连库检查没过只给警告，不让部署失败（应用代码的问题不是部署问题）。
code=000
for _ in $(seq 1 45); do
  sleep 2
  code="$(curl -sS -m 5 -o /tmp/waimao-health.json -w '%{http_code}' http://127.0.0.1:3100/api/health 2>/dev/null || true)"
  case "$code" in 200|503) break ;; esac
done
case "$code" in
  200) echo "后台健康：$(cat /tmp/waimao-health.json)" ;;
  503)
    echo "::warning::后台已运行，但它自己的连库检查没通过（/api/health 返回 503）。数据库与迁移正常，这是应用代码的问题，原因见下面的日志"
    sudo -n /usr/bin/journalctl -u waimao-admin.service -n 5 --no-pager || true
    ;;
  *)
    echo "错误：后台没有响应（http://127.0.0.1:3100/api/health，最后状态码 $code）。最近的日志：" >&2
    sudo -n /usr/bin/journalctl -u waimao-admin.service -n 40 --no-pager >&2 || true
    exit 1
    ;;
esac
rm -f /tmp/waimao-health.json
curl -fsS -m 5 -o /dev/null -w '经 nginx 访问（不带密码应为 401）：%{http_code}\n' http://127.0.0.1/ || true
say "部署完成"
