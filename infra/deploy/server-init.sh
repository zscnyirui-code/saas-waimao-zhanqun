#!/usr/bin/env bash
# 测试服务器的一次性初始化（可重复执行，已做过的步骤会跳过）。
# 由 GitHub 的 deploy-init 流程经 SSH 以 sudo 运行：ssh deploy@主机 'sudo bash -s' < infra/deploy/server-init.sh
# 只做系统级的事：装 Node 22、nginx、rsync，建目录、systemd 服务、访问密码。
# PostgreSQL 不走系统安装：由部署脚本按仓库现成的 tools/dev/setup.sh --with-pg 装进项目目录。
# 不输出任何口令：后台访问密码写在 /srv/waimao/site-password.txt（只有 deploy 可读）。
set -euo pipefail

APP_USER="${APP_USER:-deploy}"
BASE=/srv/waimao
APP="$BASE/app"
# 初始化内容的版本：改了本脚本里装的东西或 systemd 服务就加一。部署前会核对，对不上就提示重新运行 deploy-init
INIT_VERSION=5
say() { printf '\n== %s\n' "$*"; }

[ "$(id -u)" = 0 ] || { echo "错误：要用 sudo 运行" >&2; exit 1; }
id "$APP_USER" >/dev/null 2>&1 || { echo "错误：没有用户 $APP_USER" >&2; exit 1; }

say "端口检查"
busy() { ss -ltnH "sport = :$1" 2>/dev/null | grep -q .; }
if busy 80 && ! pgrep -x nginx >/dev/null; then echo "错误：80 端口已被别的程序占用，先确认它是什么再初始化" >&2; exit 1; fi
if [ ! -f /srv/waimao/.initialized ]; then
  for p in 3100 3200 3300 4000 54329; do
    if busy "$p"; then echo "错误：端口 $p 已被别的程序占用（后台 3100、官网 3200、运营台 3300、状态页 4000、数据库 54329 都要用）" >&2; exit 1; fi
  done
fi

say "系统软件包：nginx、rsync、curl、openssl"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends nginx rsync curl ca-certificates openssl xz-utils bzip2 >/dev/null

say "Node.js 22（官方二进制包，核对校验和后装到 /usr/local）"
need_node=1
if command -v node >/dev/null; then
  node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a===22&&b>=12?0:1)' && need_node=0
fi
if [ "$need_node" = 1 ]; then
  case "$(uname -m)" in
    x86_64) ARCH=x64 ;;
    aarch64) ARCH=arm64 ;;
    *) echo "错误：不支持的架构 $(uname -m)" >&2; exit 1 ;;
  esac
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  curl -fsSL -o "$TMP/SHASUMS256.txt" https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt
  FILE="$(awk -v a="linux-$ARCH.tar.xz" '$2 ~ a"$" {print $2; exit}' "$TMP/SHASUMS256.txt")"
  [ -n "$FILE" ] || { echo "错误：官方清单里找不到 linux-$ARCH 的包" >&2; exit 1; }
  curl -fsSL -o "$TMP/$FILE" "https://nodejs.org/dist/latest-v22.x/$FILE"
  (cd "$TMP" && grep " $FILE\$" SHASUMS256.txt | sha256sum -c - >/dev/null) || { echo "错误：Node 安装包校验和不一致，已停止" >&2; exit 1; }
  tar -xJf "$TMP/$FILE" -C /usr/local --strip-components=1 --no-same-owner \
    --exclude='*/CHANGELOG.md' --exclude='*/README.md' --exclude='*/LICENSE'
fi
echo "node $(node -v)"

say "目录"
install -d -o "$APP_USER" -g "$APP_USER" -m 0755 "$BASE" "$APP"

say "防止登录会话结束时清掉数据库的共享内存（PostgreSQL 文档的建议）"
install -d /etc/systemd/logind.conf.d
if [ ! -f /etc/systemd/logind.conf.d/10-waimao-keep-ipc.conf ]; then
  printf '[Login]\nRemoveIPC=no\n' >/etc/systemd/logind.conf.d/10-waimao-keep-ipc.conf
  systemctl restart systemd-logind
fi

# node 可能是本脚本装的（/usr/local/bin），也可能是服务器上原有的（/usr/bin），所以服务经 PATH 找它
say "systemd 服务：waimao-stack（数据库与迁移）、waimao-admin（商户后台）"
cat >/etc/systemd/system/waimao-stack.service <<UNIT
[Unit]
Description=waimao 测试环境：PostgreSQL 与数据库迁移（tools/dev/stack.mjs，只管数据库）
After=network.target

[Service]
User=$APP_USER
WorkingDirectory=$APP
# STACK_ONLY 给一个不存在的应用名：服务栈只起数据库、跑迁移，应用由 waimao-admin 以生产构建方式运行
Environment=STACK_ONLY=__database_only__ PORT=4000 LC_ALL=C.UTF-8 TZ=UTC
ExecStart=/usr/bin/env node tools/dev/stack.mjs
Restart=always
RestartSec=5
KillMode=mixed
TimeoutStopSec=40

[Install]
WantedBy=multi-user.target
UNIT
cat >/etc/systemd/system/waimao-admin.service <<UNIT
[Unit]
Description=waimao 测试环境：商户后台（next start，只监听 127.0.0.1:3100）
After=waimao-stack.service
Wants=waimao-stack.service

[Service]
User=$APP_USER
WorkingDirectory=$APP
Environment=LC_ALL=C.UTF-8 TZ=UTC
Environment=APP_PROFILE=local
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
systemctl daemon-reload
systemctl enable waimao-stack.service waimao-admin.service waimao-www.service waimao-ops.service >/dev/null 2>&1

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

say "nginx：保留 80 default_server 给 127.0.0.1 401 检查，并配置 residential-agent.com 三端反代"
cat >/etc/nginx/sites-available/waimao <<'NGINX'
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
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
NGINX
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

    auth_basic "waimao test";
    auth_basic_user_file /etc/nginx/waimao.htpasswd;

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
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name ops.residential-agent.com;
    server_tokens off;
    client_max_body_size 25m;

    ssl_certificate /etc/letsencrypt/live/residential-agent.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/residential-agent.com/privkey.pem;

    auth_basic "waimao test";
    auth_basic_user_file /etc/nginx/waimao.htpasswd;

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
NGINX_DOMAIN_TLS
elif [ ! -f /etc/nginx/sites-available/residential-agent.com ]; then
  cat >/etc/nginx/sites-available/residential-agent.com <<'NGINX_DOMAIN'
server {
    listen 80;
    listen [::]:80;
    server_name residential-agent.com www.residential-agent.com;
    server_tokens off;
    client_max_body_size 10m;

    auth_basic "waimao test";
    auth_basic_user_file /etc/nginx/waimao.htpasswd;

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
    server_name ops.residential-agent.com;
    server_tokens off;
    client_max_body_size 25m;

    auth_basic "waimao test";
    auth_basic_user_file /etc/nginx/waimao.htpasswd;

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
systemctl reset-failed waimao-stack.service waimao-admin.service 2>/dev/null || true
printf '%s\n' "$INIT_VERSION" >"$BASE/.initialized"
chown "$APP_USER:$APP_USER" "$BASE/.initialized"
say "初始化完成。下一次合并到 main（或手动运行 deploy 流程）就会部署。"
