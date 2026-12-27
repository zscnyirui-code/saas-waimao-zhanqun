#!/usr/bin/env bash
# 在测试服务器上以 deploy 用户运行（代码已由 GitHub 的 deploy 流程同步到 /srv/waimao/app）：
#   装依赖 → 首次把 PostgreSQL 18 装进 .tools/pg → 构建后台 → 重启数据库服务（启动时自动跑迁移）→ 重启后台 → 健康检查。
# 任何一步失败都以非零退出，GitHub 上这次部署会标红；不输出任何口令。
set -euo pipefail
[[ $# == 1 && ${1:-} =~ ^[0-9a-f]{40}$ ]] || { echo '未部署：需要一个完整的提交 SHA' >&2; exit 1; }
readonly TARGET_SHA="$1"
# SSH 只把核验后的回执送回工作流；依赖安装、构建及服务日志不进入回执。
exec 3>&1 1>&2

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
ROOT="$(pwd)"
[ -f "$ROOT/pnpm-workspace.yaml" ] || { echo "错误：不在仓库根目录" >&2; exit 1; }
[ "$(id -u)" != 0 ] || { echo "错误：不要用 root 运行（PostgreSQL 拒绝以 root 运行）" >&2; exit 1; }
export NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 CI=1
say() { printf '\n== %s\n' "$*"; }
# 失败时只把停在哪一步（固定代号，不含任何服务器输出）送回工作流；成功时回执不变
STAGE=disk
CLEAN=''
on_exit() {
  local rc=$?
  [ -z "$CLEAN" ] || "$CLEAN" || true
  [ "$rc" = 0 ] || echo "部署停在：$STAGE" >&3
}
trap on_exit EXIT

# 盘不够就在动任何东西之前停下：新版连同构建缓存要和正在运行的旧版并排放，写满盘会连数据库一起拖垮。
# 需要的量按现有三个 .next 的一倍半再加 1 GB，最少 2 GB；上次失败留下的 .next.build 马上会清掉，算作可用
kb() { local d t=0; for d in "$@"; do [ ! -d "$d" ] || t=$((t + $(du -sk "$d" | cut -f1))); done; echo "$t"; }
free_kb=$(($(df -Pk "$ROOT" | awk 'NR==2 {print $4}') + $(kb "$ROOT"/apps/{admin,www,ops}/.next.build)))
need_kb=$(($(kb "$ROOT"/apps/{admin,www,ops}/.next) * 3 / 2 + 1048576))
[ "$need_kb" -ge 2097152 ] || need_kb=2097152
# 病毒扫描第一次装要解开约 1.5 GB（这一版装过就不用了；内存不到 3.5 GB 的机器 install-clamav.sh 本来就不装）
if [ -f "$ROOT/infra/deploy/install-clamav.sh" ] &&
  [ ! -x "$ROOT/.tools/clamav/$(sed -n 's/^VERSION=//p' "$ROOT/infra/deploy/install-clamav.sh")/usr/local/sbin/clamd" ] &&
  [ "$(awk '/^MemTotal:/ {print int($2 / 1024)}' /proc/meminfo)" -ge 3500 ]; then
  need_kb=$((need_kb + 1572864))
fi
if [ "$free_kb" -lt "$need_kb" ]; then
  echo "错误：磁盘空间不够，什么都没有改动：可用 $((free_kb / 1024)) MB，本次部署需要 $((need_kb / 1024)) MB。清理后重新部署" >&2
  exit 1
fi

STAGE=pnpm
say "pnpm（核对预装版本与 package.json 的 packageManager 一致，严禁以 root 运行 npm）"
WANT="$(node -p 'require("./package.json").packageManager.split("@")[1]')"
case "$WANT" in ''|*[!0-9.]*) echo "错误：package.json 的 packageManager 版本不是纯数字版本号：$WANT" >&2; exit 1;; esac
HAVE="$(pnpm -v 2>/dev/null || true)"
if [ "$HAVE" != "$WANT" ]; then
  echo "错误：服务器预装 pnpm 版本（${HAVE:-未安装}）与 package.json 要求（$WANT）不一致；请由管理员在初始化阶段预装，日常部署禁止提权安装全局包" >&2
  exit 1
fi
echo "node $(node -v) · pnpm $(pnpm -v)"

STAGE=setup
say "依赖、.env、PostgreSQL 18 + pgvector（已装的会跳过）"
bash tools/dev/setup.sh --with-pg
[ -x .tools/pg/bin/postgres ] || { echo "错误：.tools/pg 没装上" >&2; exit 1; }

STAGE=build-admin
say "构建商户后台、平台官网与运营台"
# 旧进程正从 .next 里读文件，next build 一开始就清掉输出目录：新版建在旁边的 .next.build，迁移过了、重启前再换上
drop_new_builds() { rm -rf "$ROOT"/apps/{admin,www,ops}/.next.build; }
drop_new_builds
CLEAN=drop_new_builds
# tsconfig 收着 .next/types：上一版的路由类型会和新代码一起被类型检查（运行时用不到）
rm -rf "$ROOT"/apps/{admin,www,ops}/.next/types
# 带上构建缓存（复制，旧版还在用原目录）；复制不成就当没有缓存来建
for app in admin www ops; do
  dir="$ROOT/apps/$app"
  [ -d "$dir/.next/cache" ] || continue
  mkdir -p "$dir/.next.build"
  cp -a "$dir/.next/cache" "$dir/.next.build/cache" || { echo "警告：$app 的构建缓存没有复制成，本次不用缓存" >&2; rm -rf "$dir/.next.build/cache"; }
done
export NEXT_DIST_DIR=.next.build
pnpm --filter @platform/admin run build
STAGE=build-www
pnpm --filter @platform/www run build
STAGE=build-ops
pnpm --filter @platform/ops run build
unset NEXT_DIST_DIR

STAGE=migrate
MIGRATIONS_DIR="$ROOT/packages/db/migrations"
EXPECTED_TOTAL=""
EXPECTED_LATEST=""
if [ -d "$MIGRATIONS_DIR" ]; then
  mig_meta="$(node --input-type=module -e '
    import { readdirSync } from "node:fs";
    const dir = process.argv[1];
    const files = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(".sql")).map((e) => e.name);
    if (files.length === 0) { console.log("EMPTY"); process.exit(0); }
    const re = /^\d{4}_[a-z0-9_]+\.sql$/;
    const seen = new Map();
    for (const f of files) {
      if (!re.test(f)) { console.error("错误：迁移文件命名不合法：" + f); process.exit(1); }
      const p = f.slice(0, 4);
      if (seen.has(p)) { console.error("错误：发现重复编号迁移：" + seen.get(p) + " 与 " + f); process.exit(1); }
      seen.set(p, f);
    }
    files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    console.log(files.length + " " + files[files.length - 1]);
  ' "$MIGRATIONS_DIR")"
  if [ "$mig_meta" != "EMPTY" ]; then
    EXPECTED_TOTAL="${mig_meta%% *}"
    EXPECTED_LATEST="${mig_meta#* }"
  fi
fi

say "重启数据库服务并等待迁移完成"
pre_stack="$(curl -fsS -m 3 http://127.0.0.1:4000/health 2>/dev/null || true)"
sudo -n /usr/bin/systemctl restart waimao-stack.service
ok=0
for attempt in $(seq 1 90); do
  sleep 2
  stack="$(curl -fsS -m 3 http://127.0.0.1:4000/health 2>/dev/null)" || continue
  if [ "$attempt" = 1 ] && [ -n "$pre_stack" ] && [ "${SKIP_PRE_STACK_DEDUPE:-0}" != "1" ] && [ "$stack" = "$pre_stack" ]; then
    continue
  fi
  state="$(node -e '
    const expectedTotalRaw = process.argv[1];
    const expectedLatest = process.argv[2];
    const hasExpected = expectedTotalRaw !== "" && expectedLatest !== "";
    const expectedTotal = hasExpected ? Number(expectedTotalRaw) : 0;
    let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{
      const by=Object.fromEntries(JSON.parse(s).services.map(x=>[x.name,x]));
      const pg=by.postgres?.status, mig=by.migrate?.status;
      if(pg==="failed"||pg==="not_installed"||mig==="failed") console.log("failed");
      else if((pg==="running"||pg==="external")&&mig==="done") {
        const detail=by.migrate.detail;
        const valid=/^(?:本次应用 ([1-9]\d*) 个迁移|没有待应用的迁移)，最新 (\d{4}_[a-z0-9_]+\.sql)$/;
        const m = typeof detail==="string" ? valid.exec(detail) : null;
        if(!m){ console.log("failed"); return; }
        const applied = m[1] ? Number(m[1]) : 0;
        const latest = m[2];
        if(!Number.isSafeInteger(applied)){ console.log("failed"); return; }
        if(hasExpected && (latest !== expectedLatest || applied > expectedTotal)) {
          console.log("failed");
          return;
        }
        console.log("ready "+detail);
      }
      else console.log("waiting");
    }catch{console.log("waiting")}})' "$EXPECTED_TOTAL" "$EXPECTED_LATEST" <<<"$stack")"
  case "$state" in
    "ready "*) migration="${state#ready }"; ok=1; break ;;
    failed) break ;;
  esac
done
if [ "$ok" != 1 ]; then
  echo "数据库或迁移没有就绪，或缺少确定的迁移版本。" >&2
  exit 1
fi

STAGE=after-migrate
if [ -f "$ROOT/infra/deploy/publish-legal-versions.mjs" ] && [ -f "$ROOT/.data/secrets.json" ]; then
  say "发布官网生效法务条款版本（幂等）"
  node "$ROOT/infra/deploy/publish-legal-versions.mjs"
fi

if [ -f "$ROOT/infra/deploy/rollup-analytics-daily.mjs" ] && [ -f "$ROOT/.data/secrets.json" ]; then
  say "归档已完成 UTC 自然日的真实浏览量与有效询盘日汇总（幂等）"
  node "$ROOT/infra/deploy/rollup-analytics-daily.mjs"
fi

# 上一次没删完的旧目录先清掉
rm -rf "$ROOT"/apps/{admin,www,ops}/.next.old
# 迁移过了，换上新构建（服务器上原来的 .next 就是普通目录，第一次按本办法部署也一样换）
for app in admin www ops; do
  dir="$ROOT/apps/$app"
  [ -d "$dir/.next.build" ] || continue
  [ ! -d "$dir/.next" ] || mv "$dir/.next" "$dir/.next.old"
  mv "$dir/.next.build" "$dir/.next"
done
CLEAN=''

STAGE=admin-health
say "重启后台（经 systemd PartOf 同步级联重启官网与运营台）并强校验健康检查（仅 200 且 ok:true、db:ok 算成功，503 一律判部署失败）"
sudo -n /usr/bin/systemctl restart waimao-admin.service
# 换和重启之间只改名不删东西：删一份旧构建要十几秒，这段时间旧进程找不到自己的文件
rm -rf "$ROOT"/apps/{admin,www,ops}/.next.old
HEALTH_TMP="$(mktemp)"
COMMIT_TMP=''
drop_temp() { rm -f "$HEALTH_TMP"; if [[ -n "$COMMIT_TMP" ]]; then rm -f "$COMMIT_TMP"; fi; }
CLEAN=drop_temp
code=000
for _ in $(seq 1 45); do
  sleep 2
  : > "$HEALTH_TMP"
  code="$(curl -sS -m 5 -o "$HEALTH_TMP" -w '%{http_code}' http://127.0.0.1:3100/api/health 2>/dev/null)" || code=000
  [[ "$code" == 200 ]] && break
done
case "$code" in
  200)
    if ! node -e 'const j = JSON.parse(require("node:fs").readFileSync(0,"utf8")); process.exit(j !== null && typeof j === "object" && !Array.isArray(j) && Object.getPrototypeOf(j) === Object.prototype && j.ok === true && j.db === "ok" ? 0 : 1)' <"$HEALTH_TMP" 2>/dev/null; then
      echo "错误：后台健康 JSON 未满足 ok:true 且 db:ok" >&2
      exit 1
    fi
    ;;
  503)
    echo "错误：后台健康检查返回 503（连库或迁移校验未通过），部署失败。" >&2
    exit 1
    ;;
  *)
    echo "错误：后台没有通过 /api/health 检查。" >&2
    exit 1
    ;;
esac

STAGE=www-ops-health
default_multi_app=0
[ -f /etc/systemd/system/waimao-www.service ] && default_multi_app=1
if [ "${CHECK_MULTI_APP:-$default_multi_app}" = "1" ]; then
  www_code=000
  for _ in $(seq 1 30); do
    sleep 1
    www_code="$(curl -sS -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3200/ 2>/dev/null)" || www_code=000
    [[ "$www_code" == 200 ]] && break
  done
  [[ "$www_code" == 200 ]] || { echo "错误：平台官网 http://127.0.0.1:3200/ 健康检查失败（HTTP $www_code）" >&2; exit 1; }

  ops_code=000
  for _ in $(seq 1 30); do
    sleep 1
    ops_code="$(curl -sS -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3300/api/health 2>/dev/null)" || ops_code=000
    [[ "$ops_code" == 200 ]] && break
  done
  [[ "$ops_code" == 200 ]] || { echo "错误：平台运营台 http://127.0.0.1:3300/api/health 健康检查失败（HTTP $ops_code）" >&2; exit 1; }
fi

STAGE=nginx
nginx="$(curl -sS -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1/)"
[[ "$nginx" == 401 ]] || { echo "错误：经 nginx 匿名访问未返回 401" >&2; exit 1; }

STAGE=finish
if [ -f "$ROOT/infra/deploy/install-timers.sh" ]; then
  say "安装定时任务（周一经营周报、每日访问数据汇总；幂等）"
  # 应用此时已通过全部探测；定时器装不上只告警，不让提交标记停在旧版本
  bash "$ROOT/infra/deploy/install-timers.sh" || echo "警告：定时任务没有装上，周报与每日汇总不会按时运行" >&2
fi

if [ -f "$ROOT/infra/deploy/install-backup-timer.sh" ]; then
  say "安装每日备份定时任务（幂等）"
  bash "$ROOT/infra/deploy/install-backup-timer.sh" || echo "警告：备份定时任务没有装上，不会自动备份" >&2
fi

if [ -f "$ROOT/infra/deploy/install-clamav.sh" ]; then
  say "安装上传病毒扫描（ClamAV，deploy 用户级服务；幂等）"
  # 装不上只告警：没有扫描器时上传照常，文件保持“未经病毒扫描”
  timeout -k 30 900 bash "$ROOT/infra/deploy/install-clamav.sh" || echo "警告：病毒扫描没有装上，上传文件保持未扫描状态" >&2
fi

# 标记表示最后一次通过全部探测的提交，不表示工作区已回滚。临时文件与标记同目录。
COMMIT_TMP="$(mktemp "$ROOT/.deployed-commit.XXXXXXXX")"
printf '%s\n' "$TARGET_SHA" > "$COMMIT_TMP"
mv -fT -- "$COMMIT_TMP" "$ROOT/.deployed-commit"
COMMIT_TMP=''
cmp -s "$ROOT/.deployed-commit" <(printf '%s\n' "$TARGET_SHA") || { echo '错误：部署标记读回不一致' >&2; exit 1; }
{
  echo "迁移就绪：$migration"
  echo "后台健康状态码：$code"
  echo '后台健康：{"ok":true,"db":"ok"}'
  echo "经 nginx 访问（不带密码应为 401）：$nginx"
  echo "已部署提交：$TARGET_SHA"
} >&3
