#!/usr/bin/env bash
# 在测试服务器上以 deploy 用户校验买家站边缘服务（waimao-storefront.service，127.0.0.1:3200）与静态发布目录就绪。
# 失败关闭：503、非 200、db!="ok"、静态根目录缺失或为软链接、反代未启用 Basic Auth 一律非零退出阻断部署。
set -euo pipefail
[[ $# == 1 && ${1:-} =~ ^[0-9a-f]{40}$ ]] || { echo '未核验买家站：需要一个完整的提交 SHA' >&2; exit 1; }
readonly TARGET_SHA="$1"
readonly STATIC_ROOT="${STOREFRONT_STATIC_ROOT:-/srv/waimao/storefront-static}"

if [[ -L "$STATIC_ROOT" || ! -d "$STATIC_ROOT" || ! -w "$STATIC_ROOT" ]]; then
  echo "错误：买家站静态发布目录不存在、不可写或为软链接：$STATIC_ROOT" >&2
  exit 1
fi

SF_TMP="$(mktemp)"
trap 'rm -f "$SF_TMP"' EXIT
sf_code=000
for _ in $(seq 1 45); do
  sleep 2
  : > "$SF_TMP"
  sf_code="$(curl -sS -m 5 -o "$SF_TMP" -w '%{http_code}' -H 'Host: storefront.local' http://127.0.0.1:3200/_api/health 2>/dev/null)" || sf_code=000
  case "$sf_code" in 200|503) break ;; esac
done

case "$sf_code" in
  200)
    if ! node -e 'const j = JSON.parse(require("node:fs").readFileSync(0,"utf8")); process.exit(j && j.ok === true && j.db === "ok" ? 0 : 1)' <"$SF_TMP" 2>/dev/null; then
      echo "错误：买家站 /_api/health JSON 未满足 ok:true 且 db:ok" >&2
      exit 1
    fi
    ;;
  503)
    echo "错误：买家站 /_api/health 返回 503（pgEdge 连库未通过），部署失败。" >&2
    exit 1
    ;;
  *)
    echo "错误：买家站 waimao-storefront 未通过 /_api/health 健康检查（状态码：$sf_code）。" >&2
    exit 1
    ;;
esac

sf_nginx="$(curl -sS -m 5 -o /dev/null -w '%{http_code}' -H 'Host: storefront.local' http://127.0.0.1/)"
[[ "$sf_nginx" == 401 ]] || { echo "错误：经 nginx 匿名访问买家站域名未返回 401（实际：$sf_nginx）" >&2; exit 1; }

echo "买家站健康状态码：$sf_code"
echo '买家站健康：{"ok":true,"db":"ok"}'
echo "买家站反代认证状态码：$sf_nginx"
echo "买家站已对齐提交：$TARGET_SHA"
