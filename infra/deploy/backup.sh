#!/usr/bin/env bash
# 每天由 waimao-backup.timer 以 deploy 用户运行：导出数据库、打包买家站静态与上传文件，保留最近 BACKUP_KEEP 份，
# 配了 BACKUP_REMOTE（rsync 目标，如 user@host:/path/）就再拷到另一台机器。顺带截短服务栈自己写的日志。
# .data/secrets.json 按 docs/SECURITY.md 不进备份：所有者离线另存，恢复时要用原来那份。
# 设置写在 ../backup.env（默认 /srv/waimao/backup.env，部署同步不会覆盖它）。
set -euo pipefail
umask 077
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONF="${BACKUP_ENV:-$ROOT/../backup.env}"
# shellcheck disable=SC1090
[ ! -f "$CONF" ] || . "$CONF"
BACKUP_DIR="${BACKUP_DIR:-$ROOT/../backups}"
STATIC="${STOREFRONT_STATIC_ROOT:-/srv/waimao/storefront-static}"
KEEP="${BACKUP_KEEP:-7}"
PGBIN="$ROOT/.tools/pg/bin"
DB="${PGDATABASE:-platform}"

# stack.mjs 追加写 .data/logs/*.log，不轮转；超过 20 MB 的只留最后 5 MB（原地写回，写日志的进程不用重启）
for f in "$ROOT"/.data/logs/*.log; do
  [ -f "$f" ] && [ "$(stat -c %s "$f")" -gt $((20 * 1024 * 1024)) ] || continue
  tail -c 5M "$f" >"$f.tail" && cat "$f.tail" >"$f"
  rm -f "$f.tail"
done

PGPASSWORD="$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).pg_superuser_password' "$ROOT/.data/secrets.json")"
export PGPASSWORD PGHOST=127.0.0.1 PGPORT="${PGPORT:-54329}" PGUSER=postgres
mkdir -p "$BACKUP_DIR"
rm -rf "$BACKUP_DIR"/*.partial
# 盘不够就在写之前停下，不把数据库所在的盘写满
need=$(($(du -sk "$STATIC" | cut -f1) + $("$PGBIN/psql" -d "$DB" -Atc 'select pg_database_size(current_database()) / 1024') + 1048576))
free=$(df -Pk "$BACKUP_DIR" | awk 'NR==2 {print $4}')
[ "$free" -gt "$need" ] || { echo "错误：备份目录只剩 ${free} KB，需要 ${need} KB" >&2; exit 1; }

name="$(date -u +%Y%m%dT%H%M%SZ)"
tmp="$BACKUP_DIR/$name.partial"
mkdir "$tmp"
"$PGBIN/pg_dump" -Fc -d "$DB" -f "$tmp/db.dump"
# 打包时恰好有人发布，tar 以 1 退出（文件在读时变了）：已发布版本不改写，可以接受；其余错误照常失败
tar -C "$STATIC" -czf "$tmp/storefront-static.tar.gz" . || [ $? = 1 ]
(cd "$tmp" && sha256sum db.dump storefront-static.tar.gz >SHA256SUMS)
mv "$tmp" "$BACKUP_DIR/$name"
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*Z' | sort -r | tail -n +"$((KEEP + 1))" | xargs -r rm -rf
echo "备份完成：$BACKUP_DIR/$name（$(du -sh "$BACKUP_DIR/$name" | cut -f1)）"

if [ -n "${BACKUP_REMOTE:-}" ]; then
  rsync -a "$BACKUP_DIR/$name" "$BACKUP_REMOTE"
  echo "已拷到另一台机器"
else
  echo "警告：没有设置 BACKUP_REMOTE，备份只在本机这块盘上，盘坏了就一起没了" >&2
fi
