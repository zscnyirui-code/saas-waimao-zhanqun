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

say "pnpm（核对预装版本与 package.json 的 packageManager 一致，严禁以 root 运行 npm）"
WANT="$(node -p 'require("./package.json").packageManager.split("@")[1]')"
case "$WANT" in ''|*[!0-9.]*) echo "错误：package.json 的 packageManager 版本不是纯数字版本号：$WANT" >&2; exit 1;; esac
HAVE="$(pnpm -v 2>/dev/null || true)"
if [ "$HAVE" != "$WANT" ]; then
  echo "错误：服务器预装 pnpm 版本（${HAVE:-未安装}）与 package.json 要求（$WANT）不一致；请由管理员在初始化阶段预装，日常部署禁止提权安装全局包" >&2
  exit 1
fi
echo "node $(node -v) · pnpm $(pnpm -v)"
DEPLOYED_SHA="$(tr -d '[:space:]' < "$ROOT/.deployed-commit" 2>/dev/null || true)"
[ -n "$DEPLOYED_SHA" ] && echo "已部署提交：$DEPLOYED_SHA"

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
    ready*) echo "迁移就绪：${state#ready }"; ok=1; break ;;
    failed*) echo "错误：${state#failed }" >&2; break ;;
  esac
done
if [ "$ok" != 1 ]; then
  echo "数据库或迁移没有就绪。最近的日志：" >&2
  { tail -n 40 .data/logs/migrate.log .data/logs/postgres.log 2>/dev/null || true; } >&2
  sudo -n /usr/bin/journalctl -u waimao-stack.service -n 20 --no-pager >&2 || true
  exit 1
fi

say "重启后台并强校验健康检查（仅 200 且 ok:true、db:ok 算成功，503 一律判部署失败）"
sudo -n /usr/bin/systemctl restart waimao-admin.service
HEALTH_TMP="$(mktemp)"
trap 'rm -f "$HEALTH_TMP"' EXIT
code=000
for _ in $(seq 1 45); do
  sleep 2
  code="$(curl -sS -m 5 -o "$HEALTH_TMP" -w '%{http_code}' http://127.0.0.1:3100/api/health 2>/dev/null || true)"
  case "$code" in 200|503) break ;; esac
done
case "$code" in
  200)
    HEALTH_BODY="$(cat "$HEALTH_TMP")"
    echo "后台健康：$HEALTH_BODY"
    if ! node -e 'const j = JSON.parse(process.argv[1]); process.exit(j && j.ok === true && j.db === "ok" ? 0 : 1)' "$HEALTH_BODY" 2>/dev/null; then
      echo "错误：后台健康 JSON 未满足 ok:true 且 db:ok" >&2
      sudo -n /usr/bin/journalctl -u waimao-admin.service -n 40 --no-pager >&2 || true
      exit 1
    fi
    ;;
  503)
    echo "错误：后台健康检查返回 503（连库或迁移校验未通过），部署失败：" >&2
    cat "$HEALTH_TMP" >&2 || true
    printf '\n' >&2
    sudo -n /usr/bin/journalctl -u waimao-admin.service -n 40 --no-pager >&2 || true
    exit 1
    ;;
  *)
    echo "错误：后台没有响应（http://127.0.0.1:3100/api/health，最后状态码 $code）。最近的日志：" >&2
    sudo -n /usr/bin/journalctl -u waimao-admin.service -n 40 --no-pager >&2 || true
    exit 1
    ;;
esac
curl -fsS -m 5 -o /dev/null -w '经 nginx 访问（不带密码应为 401）：%{http_code}\n' http://127.0.0.1/ || true
say "部署完成"
