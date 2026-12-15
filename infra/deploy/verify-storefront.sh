#!/usr/bin/env bash
# 在测试服务器上以 deploy 用户经 nginx（默认 127.0.0.1:80）实测买家站三段式域名分流、同版页面与实际运行版本：
#   1. 配置的测试买家域（storefront.local 与 *.sites.neutral-host.test）匿名直达买家站（不套后台 401 Basic Auth），
#      /_api/health 返回 200 且 ok:true、service:"storefront-worker"、db:"ok"，且访问后台专属 /api/health 返回 404；
#   2. 从测试买家域 storefront.local 实际读回同版 HTML 页面，校验无 Set-Cookie、X-Content-Type-Options: nosniff、
#      响应体 SHA-256 与磁盘同版编译产物完全一致，且从页面响应体中提取实际运行版本 commit:<40位SHA> 与目标提交比对（绝不拿入参 SHA 冒充）；
#   3. 后台域（127.0.0.1 与 admin.neutral-host.test）匿名访问仍返回 401；
#   4. 未配置未知域（unconfigured-host.invalid）在 nginx 边缘直接拦截返回 421，不进后台也不进买家站应用。
set -euo pipefail
[[ $# == 1 && ${1:-} =~ ^[0-9a-f]{40}$ ]] || { echo '未核验买家站：需要一个完整的 40 位小写提交 SHA' >&2; exit 1; }
readonly TARGET_SHA="$1"
readonly STATIC_ROOT="${STOREFRONT_STATIC_ROOT:-/srv/waimao/storefront-static}"
readonly NGINX_ORIGIN="${STOREFRONT_VERIFY_ORIGIN:-http://127.0.0.1}"
exec 3>&1 1>&2

if [[ -L "$STATIC_ROOT" || ! -d "$STATIC_ROOT" || ! -w "$STATIC_ROOT" ]]; then
  echo "错误：买家站静态发布目录不存在、不可写或为软链接：$STATIC_ROOT" >&2
  exit 1
fi

WORK_TMP="$(mktemp -d)"
trap 'rm -rf "$WORK_TMP"' EXIT
HEALTH_BODY="$WORK_TMP/health.json"
HEALTH_HDR="$WORK_TMP/health.hdr"
PAGE_BODY="$WORK_TMP/page.html"
PAGE_HDR="$WORK_TMP/page.hdr"
SUB_BODY="$WORK_TMP/sub-health.json"
UNK_HDR="$WORK_TMP/unknown.hdr"

# 1. 等待重启后的买家站经 nginx 测试买家域 storefront.local 就绪（匿名访问，不得要求 Basic Auth）
sf_code=000
for _ in $(seq 1 45); do
  : > "$HEALTH_BODY"
  : > "$HEALTH_HDR"
  sf_code="$(curl -sS -m 5 -D "$HEALTH_HDR" -o "$HEALTH_BODY" -w '%{http_code}' -H 'Host: storefront.local' "$NGINX_ORIGIN/_api/health" 2>/dev/null)" || sf_code=000
  case "$sf_code" in
    200|401|503) break ;;
  esac
  sleep 2
done

case "$sf_code" in
  200)
    if grep -iq '^set-cookie:' "$HEALTH_HDR" || grep -iq '^www-authenticate:' "$HEALTH_HDR"; then
      echo "错误：测试买家域 /_api/health 泄漏了 Set-Cookie 或 WWW-Authenticate 头" >&2
      exit 1
    fi
    if ! grep -iq '^x-content-type-options:[[:space:]]*nosniff' "$HEALTH_HDR"; then
      echo "错误：测试买家域 /_api/health 缺少 X-Content-Type-Options: nosniff" >&2
      exit 1
    fi
    if ! node -e '
      const j = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
      process.exit(j && j.ok === true && j.service === "storefront-worker" && j.db === "ok" ? 0 : 1)
    ' <"$HEALTH_BODY" 2>/dev/null; then
      echo "错误：买家站 /_api/health JSON 未满足 ok:true、service:storefront-worker 且 db:ok" >&2
      exit 1
    fi
    ;;
  401)
    echo "错误：测试买家域 storefront.local 仍被套用 401 登录保护，违反买家入口免后台认证要求。" >&2
    exit 1
    ;;
  503)
    echo "错误：买家站 /_api/health 返回 503（pgEdge 连库未通过），部署失败。" >&2
    exit 1
    ;;
  *)
    echo "错误：经 nginx 访问测试买家域 /_api/health 未通过（状态码：$sf_code）。" >&2
    exit 1
    ;;
esac

# 校验泛解析买家子域名 *.sites.neutral-host.test 同样只路由至买家应用，且买家域绝不暴露后台 /api/health
sub_code="$(curl -sS -m 5 -o "$SUB_BODY" -w '%{http_code}' -H 'Host: tenant-probe.sites.neutral-host.test' "$NGINX_ORIGIN/_api/health")"
[[ "$sub_code" == 200 ]] || { echo "错误：测试买家泛子域 *.sites.neutral-host.test 未路由到买家站（状态码：$sub_code）" >&2; exit 1; }
node -e '
  const j = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  process.exit(j && j.ok === true && j.service === "storefront-worker" && j.db === "ok" ? 0 : 1)
' <"$SUB_BODY" 2>/dev/null || { echo "错误：测试买家泛子域健康响应非 storefront-worker" >&2; exit 1; }

buyer_admin_api="$(curl -sS -m 5 -o /dev/null -w '%{http_code}' -H 'Host: storefront.local' "$NGINX_ORIGIN/api/health")"
[[ "$buyer_admin_api" == 404 ]] || { echo "错误：测试买家域访问后台路径 /api/health 未被买家网关以 404 拒绝（实际：$buyer_admin_api）" >&2; exit 1; }

# 2. 从测试买家域 storefront.local 实际读回同版 HTML 页面并提取运行版本（绝不用入参 TARGET_SHA 替代运行版本）
page_code="$(curl -sS -m 5 -D "$PAGE_HDR" -o "$PAGE_BODY" -w '%{http_code}' -H 'Host: storefront.local' "$NGINX_ORIGIN/")"
[[ "$page_code" == 200 ]] || { echo "错误：测试买家域 storefront.local 首页未返回 200（实际：$page_code）" >&2; exit 1; }
if grep -iq '^set-cookie:' "$PAGE_HDR" || grep -iq '^www-authenticate:' "$PAGE_HDR"; then
  echo "错误：测试买家域首页响应泄漏了 Set-Cookie 或 WWW-Authenticate 头" >&2
  exit 1
fi
grep -iq '^content-type:[[:space:]]*text/html' "$PAGE_HDR" || { echo "错误：测试买家域首页 Content-Type 不是 text/html" >&2; exit 1; }
grep -iq '^x-content-type-options:[[:space:]]*nosniff' "$PAGE_HDR" || { echo "错误：测试买家域首页缺少 X-Content-Type-Options: nosniff" >&2; exit 1; }

read -r served_commit served_sha256 < <(
  node - "$PAGE_BODY" "$STATIC_ROOT" <<'NODE'
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const [pageFile, staticRoot] = process.argv.slice(2)
const htmlBuf = fs.readFileSync(pageFile)
const html = htmlBuf.toString('utf8')
const matches = [...html.matchAll(/commit:([0-9a-f]{40})\b/g)].map((m) => m[1])
const uniqueCommits = [...new Set(matches)]
if (uniqueCommits.length !== 1) {
  console.error('未能从测试买家域响应页面提取唯一的运行版本标记 commit:<40位SHA>')
  process.exit(1)
}
const actualCommit = uniqueCommits[0]
const actualSha256 = crypto.createHash('sha256').update(htmlBuf).digest('hex')

const routeRaw = fs.readFileSync(path.join(staticRoot, 'routes', 'storefront.local.json'), 'utf8')
const route = JSON.parse(routeRaw)
if (route.releaseId !== `boot-${actualCommit}`) {
  console.error(`静态路由指针版本（${route.releaseId}）与页面运行版本（boot-${actualCommit}）不一致`)
  process.exit(1)
}
const diskMetaFile = path.join(staticRoot, 'objects', ...String(route.storagePrefix).split('/').filter(Boolean), 'index.html.__meta__.json')
const diskMeta = JSON.parse(fs.readFileSync(diskMetaFile, 'utf8'))
if (diskMeta.sha256 !== actualSha256) {
  console.error(`经 nginx 读回的买家页摘要（${actualSha256}）与同版磁盘产物摘要（${diskMeta.sha256}）不一致`)
  process.exit(1)
}
process.stdout.write(`${actualCommit} ${actualSha256}\n`)
NODE
)

if [[ "$served_commit" != "$TARGET_SHA" ]]; then
  echo "错误：买家站实际运行版本（$served_commit）与本次部署目标提交（$TARGET_SHA）不一致" >&2
  exit 1
fi

# 3. 后台域匿名访问仍被 Basic Auth 401 拒绝
admin_ip_code="$(curl -sS -m 5 -o /dev/null -w '%{http_code}' "$NGINX_ORIGIN/")"
[[ "$admin_ip_code" == 401 ]] || { echo "错误：后台本机入口匿名访问未返回 401（实际：$admin_ip_code）" >&2; exit 1; }
admin_domain_code="$(curl -sS -m 5 -o /dev/null -w '%{http_code}' -H 'Host: admin.neutral-host.test' "$NGINX_ORIGIN/")"
[[ "$admin_domain_code" == 401 ]] || { echo "错误：后台域名 admin.neutral-host.test 匿名访问未返回 401（实际：$admin_domain_code）" >&2; exit 1; }

# 4. 未配置的未知域在 nginx 边缘直接拦截返回 421，不进入后台或买家应用
for unk_path in "/" "/_api/health" "/api/health"; do
  : > "$UNK_HDR"
  unk_code="$(curl -sS -m 5 -D "$UNK_HDR" -o /dev/null -w '%{http_code}' -H 'Host: unconfigured-host.invalid' "${NGINX_ORIGIN}${unk_path}")"
  [[ "$unk_code" == 421 ]] || { echo "错误：未知域访问 ${unk_path} 未在边缘以 421 拒绝（实际：$unk_code）" >&2; exit 1; }
  if grep -iq '^set-cookie:' "$UNK_HDR" || grep -iq '^www-authenticate:' "$UNK_HDR"; then
    echo "错误：未知域响应泄漏了 Set-Cookie 或 WWW-Authenticate 头" >&2
    exit 1
  fi
done

{
  echo '买家站服务健康：200 {"ok":true,"service":"storefront-worker","db":"ok"}'
  echo "买家站同版页面：200 sha256=$served_sha256"
  echo "买家站运行版本：$served_commit"
  echo "后台域匿名保护：$admin_domain_code"
  echo "未知域边缘拦截：421"
} >&3
