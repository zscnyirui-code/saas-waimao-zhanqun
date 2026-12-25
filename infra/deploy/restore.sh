#!/usr/bin/env bash
# 把 backup.sh 的一份备份恢复到本机。用法：restore.sh <备份目录> [--replace]
# 前提：已放回原来的 .data/secrets.json 并部署过一次（waimao-stack 在运行，角色已由迁移建好），应用服务已停。
# 目标库里已有商户时要显式给 --replace（新机器上自动建的演示租户也算）。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STATIC="${STOREFRONT_STATIC_ROOT:-/srv/waimao/storefront-static}"
PGBIN="$ROOT/.tools/pg/bin"
dir="${1:?用法：restore.sh <备份目录> [--replace]}"
(cd "$dir" && sha256sum --quiet -c SHA256SUMS)
PGPASSWORD="$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).pg_superuser_password' "$ROOT/.data/secrets.json")"
export PGPASSWORD PGHOST=127.0.0.1 PGPORT="${PGPORT:-54329}" PGUSER=postgres
if [ "${2:-}" != --replace ]; then
  has="$("$PGBIN/psql" -d platform -Atc "select to_regclass('public.tenant') is not null")"
  [ "$has" = f ] || [ "$("$PGBIN/psql" -d platform -Atc 'select count(*) from tenant')" = 0 ] || { echo "错误：目标库里已有商户；确认要整库换掉就加 --replace" >&2; exit 1; }
fi
"$PGBIN/psql" -q -d postgres -c 'DROP DATABASE IF EXISTS platform WITH (FORCE)'
# pg_restore 直接连库时把 search_path 置空，而部分 CHECK 约束用的 SQL 函数按不带模式名的写法互相调用（例如页面文档的
# c_page_document_ok），灌 page 表时就失败。所以转成 SQL 再执行，把那一行改回 public（转出的对象名本来就带模式名）。
"$PGBIN/pg_restore" --create -f - "$dir/db.dump" |
  sed "s/^SELECT pg_catalog.set_config('search_path', '', false);\$/SELECT pg_catalog.set_config('search_path', 'public', false);/" |
  "$PGBIN/psql" -q -v ON_ERROR_STOP=1 -d postgres >/dev/null
mkdir -p "$STATIC"
tar -C "$STATIC" -xzf "$dir/storefront-static.tar.gz"
echo "恢复完成。重启 waimao-stack 与 waimao-admin，然后登录核对商户站点与钱包余额"
