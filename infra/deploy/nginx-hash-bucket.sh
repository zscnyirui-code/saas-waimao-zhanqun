#!/usr/bin/env bash
# Run as root by install-certificates.sh. With nginx's default server_names_hash_bucket_size of 64 a merchant
# hostname of 47 characters or more fails `nginx -t`. Sets it to 256 in the http block, once; keeps a larger value.
# NGINX_ETC, NGINX_TEST and NGINX_RELOAD exist for tests.
set -euo pipefail
ETC="${NGINX_ETC:-/etc/nginx}"
SIZE=256
OWN="$ETC/conf.d/waimao-hash-bucket.conf"
read -r -a TEST <<<"${NGINX_TEST:-nginx -t}"
read -r -a RELOAD <<<"${NGINX_RELOAD:-systemctl reload nginx}"

PATTERN='^[[:space:]]*server_names_hash_bucket_size[[:space:]]+'
PLACES=()
for p in "$ETC/nginx.conf" "$ETC/conf.d" "$ETC/sites-enabled"; do [ -e "$p" ] && PLACES+=("$p"); done
FOUND="$(grep -RlE "$PATTERN" "${PLACES[@]}" | head -n 1 || true)"

BACKUP="$(mktemp)"
trap 'rm -f "$BACKUP"' EXIT
if [ -n "$FOUND" ]; then
  CURRENT="$(grep -E "$PATTERN" "$FOUND" | head -n 1 | sed -E "s/$PATTERN([0-9]+).*/\1/")"
  [ "$CURRENT" -ge "$SIZE" ] && exit 0
  cp -p "$FOUND" "$BACKUP"
  sed -i --follow-symlinks -E "s/($PATTERN)[0-9]+;/\1$SIZE;/" "$FOUND"
  restore() { cat "$BACKUP" >"$FOUND"; }
else
  # conf.d is included inside the http block
  printf 'server_names_hash_bucket_size %s;\n' "$SIZE" >"$OWN"
  restore() { rm -f "$OWN"; }
fi

if ! "${TEST[@]}"; then
  restore
  echo "nginx -t failed: the server name bucket size was not changed" >&2
  exit 1
fi
"${RELOAD[@]}"
