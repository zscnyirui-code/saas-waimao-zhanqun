#!/usr/bin/env bash
# 测试服务器（Ubuntu 24.04 x86_64）一次性初始化：装 Node 22、nginx、rsync，建目录、systemd 服务和后台访问密码。
# 由 GitHub 的 deploy-init 流程经 SSH 以 sudo 运行：ssh deploy@主机 'sudo -n env DEPLOY_HOST=... bash -s' < infra/deploy/server-init.sh
# 可重复运行：已装的软件和已生成的后台密码不会重来。数据库不在这里装——部署流程以普通用户把 PostgreSQL 18 装在项目目录里。
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

APP_USER="${APP_USER:-deploy}"
BASE=/srv/waimao
APP="$BASE/app"
# 初始化内容的版本：改了本脚本里装的东西或 systemd 服务就加一。部署前会核对，对不上就提示重新运行 deploy-init
INIT_VERSION=7
say() { printf '\n== %s\n' "$*"; }

[ "$(id -u)" = 0 ] || { echo "错误：要用 sudo 运行" >&2; exit 1; }
id "$APP_USER" >/dev/null 2>&1 || { echo "错误：用户 $APP_USER 不存在" >&2; exit 1; }

say "端口检查"
busy() { ss -ltnH "sport = :$1" 2>/dev/null | grep -q .; }
if busy 80 && ! pgrep -x nginx >/dev/null; then echo "错误：80 端口已被别的程序占用，先确认它是什么再初始化" >&2; exit 1; fi
if [ ! -f /srv/waimao/.initialized ]; then
  for p in 3100 3200 3300 3400 4000 54329; do
    if busy "$p"; then echo "错误：端口 $p 已被别的程序占用（后台 3100、官网 3200、运营台 3300、买家站 3400、状态页 4000、数据库 54329 都要用）" >&2; exit 1; fi
  done
fi

say "系统软件包"
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg nginx openssl rsync libicu74 libxml2 libxslt1.1 zlib1g libreadline8 liblz4-1 libzstd1 >/dev/null

say "Node.js 22"
need_node=1
if command -v node >/dev/null 2>&1; then
  case "$(node -v)" in v22.*) need_node=0 ;; esac
fi
if [ "$need_node" = 1 ]; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  chmod a+r /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" >/etc/apt/sources.list.d/nodesource.list
  apt-get update -qq
  apt-get install -y -qq nodejs >/dev/null
fi
WANT_PNPM="11.21.0"
if [ -f "$APP/package.json" ]; then
  pkg_pnpm="$(node -p 'try{require(process.argv[1]).packageManager.split("@")[1]||""}catch{""}' "$APP/package.json")"
  case "$pkg_pnpm" in ''|*[!0-9.]*) ;; *) WANT_PNPM="$pkg_pnpm" ;; esac
fi
if [ "$(pnpm -v 2>/dev/null || true)" != "$WANT_PNPM" ]; then
  npm install -g "pnpm@$WANT_PNPM" >/dev/null
fi
echo "node $(node -v)"

say "目录"
install -d -o "$APP_USER" -g "$APP_USER" -m 0755 "$BASE" "$APP" "$BASE/storefront-static"

say "防止登录会话结束时清掉数据库的共享内存（PostgreSQL 文档的建议）"
install -d /etc/systemd/logind.conf.d
printf '[Login]\nRemoveIPC=no\n' >/etc/systemd/logind.conf.d/postgres.conf
loginctl enable-linger "$APP_USER" 2>/dev/null || true

say "systemd 服务（数据库与迁移 / 商户后台 / 平台官网 / 平台运营台 / 买家站边缘服务）"
cat >/etc/systemd/system/waimao-stack.service <<UNIT
[Unit]
Description=waimao 测试环境：PostgreSQL 18 与数据库迁移（只监听 127.0.0.1）
After=network.target

[Service]
User=$APP_USER
WorkingDirectory=$APP
Environment=LC_ALL=C.UTF-8 TZ=UTC
ExecStart=/usr/bin/env node tools/dev/stack.mjs --no-apps --port 4000
Restart=always
RestartSec=5
TimeoutStopSec=30

[Install]
WantedBy=multi-user.target
UNIT
cat >/etc/systemd/system/waimao-admin.service <<UNIT
[Unit]
Description=waimao 测试环境：商户后台（next start，只监听 127.0.0.1:3100）
After=waimao-stack.service
Wants=waimao-stack.service waimao-www.service waimao-ops.service waimao-storefront.service

[Service]
User=$APP_USER
WorkingDirectory=$APP
Environment=LC_ALL=C.UTF-8 TZ=UTC
Environment=APP_PROFILE=local
Environment=STOREFRONT_STATIC_ROOT=$BASE/storefront-static
ExecStart=/usr/bin/env node infra/deploy/run-admin.mjs
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
cat >/etc/systemd/system/waimao-www.service <<UNIT
[Unit]
Description=waimao 测试环境：平台官网（next start，只监听 127.0.0.1:3200）
After=waimao-stack.service
Wants=waimao-stack.service
PartOf=waimao-admin.service

[Service]
User=$APP_USER
WorkingDirectory=$APP
Environment=LC_ALL=C.UTF-8 TZ=UTC
Environment=APP_PROFILE=local
ExecStart=/usr/bin/env node infra/deploy/run-www.mjs
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
cat >/etc/systemd/system/waimao-ops.service <<UNIT
[Unit]
Description=waimao 测试环境：平台运营台（next start，只监听 127.0.0.1:3300）
After=waimao-stack.service
Wants=waimao-stack.service
PartOf=waimao-admin.service

[Service]
User=$APP_USER
WorkingDirectory=$APP
Environment=LC_ALL=C.UTF-8 TZ=UTC
Environment=APP_PROFILE=local
ExecStart=/usr/bin/env node infra/deploy/run-ops.mjs
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
cat >/etc/systemd/system/waimao-storefront.service <<UNIT
[Unit]
Description=waimao 测试环境：买家站边缘服务（storefront-worker，只监听 127.0.0.1:3400）
After=waimao-stack.service waimao-admin.service
Wants=waimao-stack.service
PartOf=waimao-admin.service

[Service]
User=$APP_USER
WorkingDirectory=$APP
Environment=LC_ALL=C.UTF-8 TZ=UTC
Environment=APP_PROFILE=local
Environment=STOREFRONT_STATIC_ROOT=$BASE/storefront-static
ExecStart=/usr/bin/env node infra/deploy/run-storefront.mjs
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target waimao-admin.service
UNIT
# 周一经营周报：每小时跑一次，weekly_report 记录保证每个工作区每周只发一次；没配发信密钥时什么也不记、正常退出
cat >/etc/systemd/system/waimao-weekly-report.service <<UNIT
[Unit]
Description=waimao 测试环境：发送周一经营周报
After=waimao-stack.service
Wants=waimao-stack.service
ConditionPathExists=$APP/apps/admin/scripts/send-weekly-reports.ts
ConditionPathExists=$APP/.data/secrets.json

[Service]
Type=oneshot
User=$APP_USER
WorkingDirectory=$APP
Environment=LC_ALL=C.UTF-8 TZ=UTC
Environment=APP_PROFILE=local
ExecStart=/usr/bin/env node apps/admin/scripts/send-weekly-reports.ts
TimeoutStartSec=600
UNIT
cat >/etc/systemd/system/waimao-weekly-report.timer <<UNIT
[Unit]
Description=waimao 测试环境：每小时检查有没有到点的经营周报

[Timer]
OnCalendar=hourly
Persistent=true

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable waimao-stack.service waimao-admin.service waimao-www.service waimao-ops.service waimao-storefront.service >/dev/null 2>&1
systemctl enable --now waimao-weekly-report.timer >/dev/null 2>&1

say "后台访问密码（共用账号 team；只在第一次生成）"
if [ ! -s /etc/nginx/waimao.htpasswd ]; then
  PW="$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)"
  printf 'team:%s\n' "$(printf '%s' "$PW" | openssl passwd -apr1 -stdin)" >/etc/nginx/waimao.htpasswd
  chown root:www-data /etc/nginx/waimao.htpasswd
  chmod 0640 /etc/nginx/waimao.htpasswd
  (umask 077; printf '账号：team\n密码：%s\n' "$PW" >"$BASE/site-password.txt")
  chown "$APP_USER:$APP_USER" "$BASE/site-password.txt"
  unset PW
  echo "已生成，存放在 $BASE/site-password.txt"
else
  echo "已存在，沿用"
fi

say "nginx：80 端口三段式域名分流（后台保留 Basic Auth 401，买家域免后台登录直达 3400，未知域边缘拦截 421）及 residential-agent.com 多端反代"
reserved_domain_hosts="residential-agent.com www.residential-agent.com admin.residential-agent.com ops.residential-agent.com storefront.residential-agent.com www.storefront.residential-agent.com"
admin_hosts="127.0.0.1 localhost admin.neutral-host.test admin.local"
if [[ "${DEPLOY_HOST:-}" =~ ^[A-Za-z0-9.-]+$ ]]; then
  case " $admin_hosts $reserved_domain_hosts " in
    *" $DEPLOY_HOST "*) ;;
    *) admin_hosts="$admin_hosts $DEPLOY_HOST" ;;
  esac
fi
for ip_cand in $(hostname -I 2>/dev/null || true); do
  if [[ "$ip_cand" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    case " $admin_hosts " in *" $ip_cand "*) ;; *) admin_hosts="$admin_hosts $ip_cand" ;; esac
  fi
done
storefront_hosts="*.sites.neutral-host.test *.site.local *.preview.local storefront.local storefront.residential-agent.com www.storefront.residential-agent.com *.sites.residential-agent.com *.residential-agent.com"

NGINX_TMP="$(mktemp)"
cat >"$NGINX_TMP" <<'NGINX'
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
    server_tokens off;
    auth_basic off;
    default_type text/plain;
    add_header Cache-Control "no-store" always;
    add_header X-Content-Type-Options "nosniff" always;

    return 421 "Unconfigured host\n";
}

server {
    listen 80;
    listen [::]:80;
    server_name __ADMIN_SERVER_NAMES__;
    server_tokens off;
    client_max_body_size 25m;

    auth_basic "waimao test";
    auth_basic_user_file /etc/nginx/waimao.htpasswd;

    location / {
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Authorization "";
        proxy_read_timeout 120s;
    }
}

server {
    listen 80;
    listen [::]:80;
    server_name __STOREFRONT_SERVER_NAMES__;
    server_tokens off;
    client_max_body_size 10m;
    auth_basic off;

    location / {
        proxy_pass http://127.0.0.1:3400;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Authorization "";
        proxy_read_timeout 60s;
    }
}
NGINX
sed -e "s/__ADMIN_SERVER_NAMES__/$admin_hosts/" -e "s/__STOREFRONT_SERVER_NAMES__/$storefront_hosts/" "$NGINX_TMP" >/etc/nginx/sites-available/waimao
rm -f "$NGINX_TMP"

CERT_FULLCHAIN="/etc/letsencrypt/live/residential-agent.com/fullchain.pem"
CERT_PRIVKEY="/etc/letsencrypt/live/residential-agent.com/privkey.pem"
if [ -s "$CERT_FULLCHAIN" ] && [ -s "$CERT_PRIVKEY" ]; then
  cat >/etc/nginx/sites-available/residential-agent.com <<'NGINX_DOMAIN_TLS'
server {
    listen 80;
    listen [::]:80;
    server_name residential-agent.com www.residential-agent.com admin.residential-agent.com ops.residential-agent.com;
    server_tokens off;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name residential-agent.com www.residential-agent.com;
    server_tokens off;
    client_max_body_size 10m;

    ssl_certificate /etc/letsencrypt/live/residential-agent.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/residential-agent.com/privkey.pem;

    # 官网（营销页）对公众开放：不套测试服访问密码；后台 admin.* 与运营台 ops.* 仍要求密码
    auth_basic off;

    location / {
        proxy_pass http://127.0.0.1:3200;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Authorization "";
        proxy_read_timeout 120s;
    }
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name admin.residential-agent.com;
    server_tokens off;
    client_max_body_size 25m;

    ssl_certificate /etc/letsencrypt/live/residential-agent.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/residential-agent.com/privkey.pem;

    # 访问密码改由应用内网页把关（DEPLOY-ACCESS-GATE-PAGE），不再弹浏览器 Basic Auth 框
    auth_basic off;

    location / {
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Authorization "";
        proxy_read_timeout 120s;
    }
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name ops.residential-agent.com;
    server_tokens off;
    client_max_body_size 25m;

    ssl_certificate /etc/letsencrypt/live/residential-agent.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/residential-agent.com/privkey.pem;

    # 访问密码改由应用内网页把关（DEPLOY-ACCESS-GATE-PAGE），不再弹浏览器 Basic Auth 框
    auth_basic off;

    location / {
        proxy_pass http://127.0.0.1:3300;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Authorization "";
        proxy_read_timeout 120s;
    }
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    # Tenant sites are <slug>.residential-agent.com; the exact names above (www, admin, ops) win over the wildcard
    server_name storefront.residential-agent.com www.storefront.residential-agent.com *.sites.residential-agent.com *.residential-agent.com;
    server_tokens off;
    client_max_body_size 10m;

    ssl_certificate /etc/letsencrypt/live/residential-agent.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/residential-agent.com/privkey.pem;

    # Public buyer sites. Without this block nginx answers their HTTPS requests with the first 443 server (the marketing site)
    auth_basic off;

    location / {
        proxy_pass http://127.0.0.1:3400;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Authorization "";
        proxy_read_timeout 60s;
    }
}
NGINX_DOMAIN_TLS
elif [ ! -f /etc/nginx/sites-available/residential-agent.com ]; then
  cat >/etc/nginx/sites-available/residential-agent.com <<'NGINX_DOMAIN'
server {
    listen 80;
    listen [::]:80;
    server_name residential-agent.com www.residential-agent.com;
    server_tokens off;
    client_max_body_size 10m;

    # 官网（营销页）对公众开放：不套测试服访问密码；后台 admin.* 与运营台 ops.* 仍要求密码
    auth_basic off;

    location / {
        proxy_pass http://127.0.0.1:3200;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Authorization "";
        proxy_read_timeout 120s;
    }
}

server {
    listen 80;
    listen [::]:80;
    server_name admin.residential-agent.com;
    server_tokens off;
    client_max_body_size 25m;

    # 访问密码改由应用内网页把关（DEPLOY-ACCESS-GATE-PAGE），不再弹浏览器 Basic Auth 框
    auth_basic off;

    location / {
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Authorization "";
        proxy_read_timeout 120s;
    }
}

server {
    listen 80;
    listen [::]:80;
    server_name ops.residential-agent.com;
    server_tokens off;
    client_max_body_size 25m;

    # 访问密码改由应用内网页把关（DEPLOY-ACCESS-GATE-PAGE），不再弹浏览器 Basic Auth 框
    auth_basic off;

    location / {
        proxy_pass http://127.0.0.1:3300;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Authorization "";
        proxy_read_timeout 120s;
    }
}
NGINX_DOMAIN
fi
ln -sfn /etc/nginx/sites-available/waimao /etc/nginx/sites-enabled/waimao
ln -sfn /etc/nginx/sites-available/residential-agent.com /etc/nginx/sites-enabled/residential-agent.com
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable nginx >/dev/null 2>&1
systemctl reload nginx || systemctl restart nginx

say "最小权限 sudoers：日常部署用户 $APP_USER 仅允许重启 waimao-* 服务与查看对应日志，严禁免密提权"
SUDOERS_TMP="$(mktemp)"
cat >"$SUDOERS_TMP" <<SUDOERS
# 由 infra/deploy/server-init.sh 生成（FIX-ENG-16 最小权限）
$APP_USER ALL=(root) NOPASSWD: /usr/bin/systemctl restart waimao-*, /usr/bin/journalctl -u waimao-* *
SUDOERS
visudo -cf "$SUDOERS_TMP" >/dev/null
install -o root -g root -m 0440 "$SUDOERS_TMP" /etc/sudoers.d/waimao-deploy
rm -f "$SUDOERS_TMP"

command -v node >/dev/null && command -v npm >/dev/null || { echo "错误：PATH 里找不到 node 或 npm" >&2; exit 1; }
systemctl reset-failed waimao-stack.service waimao-admin.service waimao-www.service waimao-ops.service waimao-storefront.service 2>/dev/null || true
printf '%s\n' "$INIT_VERSION" >"$BASE/.initialized"
chown "$APP_USER:$APP_USER" "$BASE/.initialized"
say "初始化完成。下一次合并到 main（或手动运行 deploy 流程）就会部署。"
