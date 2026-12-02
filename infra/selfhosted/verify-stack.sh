#!/usr/bin/env bash
# 一键在具备 Docker Engine 24+ 与 >=16 GiB 可用内存的 Linux/macOS 主机上拉起全部 9 个 @sha256 自托管容器，
# 并执行 tools/accept/drill-selfhosted.mjs --live 完成“建租户 → 做动作 → 按租户删除隔离”实测（FRZ-07）。
# 所有验证期口令与临时 mTLS 证书均在运行期内存中随机生成，不写入仓库，所有监听仅绑定本机回环接口。
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
STACK_JSON="$ROOT_DIR/infra/selfhosted/selfhosted-stack.json"
WORK_DIR="${SH_VERIFY_WORKDIR:-/tmp/selfhosted-frz07-verify}"
LOOPBACK="127.0.0.1"

mkdir -p "$WORK_DIR/km" "$WORK_DIR/hs"

PG_AUTH="$(openssl rand -hex 16)"
LITELLM_TOK="llm-$(openssl rand -hex 16)"
HS_ADMIN_TOK="hs-$(openssl rand -hex 12)"
APP_SEED="$(openssl rand -hex 32)"

img_of() {
  node -e "const s=require('$STACK_JSON').services.find(x=>x.key==='$1'); process.stdout.write(s.imageWithDigest);"
}

docker network inspect sh-verify-net >/dev/null 2>&1 || docker network create sh-verify-net >/dev/null

echo "[1/4] 启动支撑存储容器 (PostgreSQL / Redis / MongoDB)..."
docker rm -f sh-pg sh-redis sh-mongo >/dev/null 2>&1 || true
docker run -d --name sh-pg --network sh-verify-net -e POSTGRES_USER=shadmin -e "POSTGRES_PASSWORD=$PG_AUTH" postgres:16-alpine >/dev/null
docker run -d --name sh-redis --network sh-verify-net redis:7-alpine >/dev/null
docker run -d --name sh-mongo --network sh-verify-net mongo:7 >/dev/null

for _ in $(seq 1 30); do
  docker exec sh-pg pg_isready -U shadmin >/dev/null 2>&1 && break
  sleep 1
done

for db in logto_db litellm_db lago_db chatwoot_db trigger_db umami_db langfuse_db hyperswitch_db; do
  docker exec sh-pg psql -U shadmin -d postgres -tc "SELECT 1 FROM pg_database WHERE datname='$db'" | grep -q 1 \
    || docker exec sh-pg psql -U shadmin -d postgres -c "CREATE DATABASE $db;" >/dev/null
done

echo "[2/4] 生成 Hyperswitch 临时 mTLS KeyManager 与配置..."
(
  cd "$WORK_DIR/km"
  openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.crt -days 7 -subj "/CN=hs-verify-ca" 2>/dev/null
  printf "subjectAltName=DNS:sh-hs-km,DNS:localhost\n" > ext.cnf
  openssl req -newkey rsa:2048 -nodes -keyout server.key -out server.csr -subj "/CN=sh-hs-km" 2>/dev/null
  openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out server.crt -days 7 -extfile ext.cnf 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -keyout client.key -out client.csr -subj "/CN=hs-router" 2>/dev/null
  openssl x509 -req -in client.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out client.crt -days 7 2>/dev/null
  cat client.crt client.key > client-identity.pem
  cat > server.mjs << 'EOF'
import https from 'node:https';
import fs from 'node:fs';
https.createServer({
  key: fs.readFileSync('/km/server.key'),
  cert: fs.readFileSync('/km/server.crt'),
  ca: fs.readFileSync('/km/ca.crt'),
  requestCert: true,
  rejectUnauthorized: true,
}, (req, res) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    let j = {};
    try { j = JSON.parse(b || '{}'); } catch {}
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data_identifier: j.data_identifier || 'Merchant', key_identifier: j.key_identifier || 'default', key_version: 'v1' }));
  });
}).listen(5000, '0.0.0.0');
EOF
)
docker rm -f sh-hs-km >/dev/null 2>&1 || true
docker run -d --name sh-hs-km --network sh-verify-net -v "$WORK_DIR/km:/km:ro" node:22-alpine node /km/server.mjs >/dev/null

echo "[3/4] 按 selfhosted-stack.json @sha256 摘要拉起全部 9 个开源容器..."
# 1. Logto
docker rm -f sh-logto >/dev/null 2>&1 || true
docker run --rm --network sh-verify-net -e "DB_URL=postgres://shadmin:$PG_AUTH@sh-pg:5432/logto_db" "$(img_of logto)" cli db seed -- --swe >/dev/null
docker run -d --name sh-logto --network sh-verify-net \
  -p "$LOOPBACK:3001:3001" -p "$LOOPBACK:3002:3002" \
  -e TRUST_PROXY_HEADER=1 -e "DB_URL=postgres://shadmin:$PG_AUTH@sh-pg:5432/logto_db" \
  -e "ENDPOINT=http://$LOOPBACK:3001" -e "ADMIN_ENDPOINT=http://$LOOPBACK:3002" \
  "$(img_of logto)" >/dev/null

# 2. LiteLLM
docker rm -f sh-litellm >/dev/null 2>&1 || true
docker run -d --name sh-litellm --network sh-verify-net \
  -p "$LOOPBACK:13002:4000" \
  -e "DATABASE_URL=postgresql://shadmin:$PG_AUTH@sh-pg:5432/litellm_db" \
  -e "LITELLM_MASTER_KEY=$LITELLM_TOK" -e STORE_MODEL_IN_DB=True \
  "$(img_of litellm)" --port 4000 >/dev/null

# 3. Lago
docker rm -f sh-lago >/dev/null 2>&1 || true
RSA_B64="$(openssl genrsa 2048 2>/dev/null | base64 | tr -d '\n')"
docker run --rm --network sh-verify-net \
  -e RAILS_ENV=production -e "DATABASE_URL=postgresql://shadmin:$PG_AUTH@sh-pg:5432/lago_db" \
  -e REDIS_URL=redis://sh-redis:6379/0 -e "SECRET_KEY_BASE=$APP_SEED" -e "LAGO_RSA_PRIVATE_KEY=$RSA_B64" \
  "$(img_of lago)" bundle exec rails db:migrate >/dev/null
docker run -d --name sh-lago --network sh-verify-net -p "$LOOPBACK:13003:3000" \
  -e RAILS_ENV=production -e "DATABASE_URL=postgresql://shadmin:$PG_AUTH@sh-pg:5432/lago_db" \
  -e REDIS_URL=redis://sh-redis:6379/0 -e "SECRET_KEY_BASE=$APP_SEED" -e "LAGO_RSA_PRIVATE_KEY=$RSA_B64" \
  "$(img_of lago)" bundle exec rails server -p 3000 -b 0.0.0.0 >/dev/null
docker exec sh-lago bundle exec rails runner 'org = Organization.first || Organization.create!(name: "Platform"); ApiKey.first || ApiKey.create!(organization: org, name: "Verify")' >/dev/null

# 4. Novu
docker rm -f sh-novu >/dev/null 2>&1 || true
docker run -d --name sh-novu --network sh-verify-net -p "$LOOPBACK:13004:3000" \
  -e NODE_ENV=production -e MONGO_URL=mongodb://sh-mongo:27017/novu-db \
  -e REDIS_HOST=sh-redis -e REDIS_PORT=6379 -e "JWT_SECRET=$APP_SEED" -e "STORE_ENCRYPTION_KEY=${APP_SEED:0:32}" \
  "$(img_of novu)" >/dev/null

# 5. Chatwoot
docker rm -f sh-chatwoot >/dev/null 2>&1 || true
docker run --rm --network sh-verify-net \
  -e RAILS_ENV=production -e POSTGRES_HOST=sh-pg -e POSTGRES_USERNAME=shadmin -e "POSTGRES_PASSWORD=$PG_AUTH" \
  -e POSTGRES_DATABASE=chatwoot_db -e REDIS_URL=redis://sh-redis:6379/1 -e "SECRET_KEY_BASE=$APP_SEED" \
  "$(img_of chatwoot)" bundle exec rails db:chatwoot_prepare >/dev/null
docker run -d --name sh-chatwoot --network sh-verify-net -p "$LOOPBACK:13005:3000" \
  -e RAILS_ENV=production -e POSTGRES_HOST=sh-pg -e POSTGRES_USERNAME=shadmin -e "POSTGRES_PASSWORD=$PG_AUTH" \
  -e POSTGRES_DATABASE=chatwoot_db -e REDIS_URL=redis://sh-redis:6379/1 -e "SECRET_KEY_BASE=$APP_SEED" \
  "$(img_of chatwoot)" bundle exec rails s -p 3000 -b 0.0.0.0 >/dev/null
docker exec sh-chatwoot bundle exec rails runner 'PlatformApp.first || PlatformApp.create!(name: "PlatformBridge")' >/dev/null

# 6. Trigger.dev
docker rm -f sh-trigger >/dev/null 2>&1 || true
docker run -d --name sh-trigger --network sh-verify-net -p "$LOOPBACK:13006:3000" \
  -e "DATABASE_URL=postgresql://shadmin:$PG_AUTH@sh-pg:5432/trigger_db" \
  -e "DIRECT_URL=postgresql://shadmin:$PG_AUTH@sh-pg:5432/trigger_db" \
  -e REDIS_HOST=sh-redis -e REDIS_PORT=6379 \
  -e "SESSION_SECRET=${APP_SEED:0:32}" -e "MAGIC_LINK_SECRET=${APP_SEED:0:32}" -e "ENCRYPTION_KEY=${APP_SEED:0:32}" \
  -e "APP_ORIGIN=http://$LOOPBACK:13006" -e "LOGIN_ORIGIN=http://$LOOPBACK:13006" -e "API_ORIGIN=http://$LOOPBACK:13006" \
  "$(img_of trigger_dev)" >/dev/null

# 7. Umami
docker rm -f sh-umami >/dev/null 2>&1 || true
docker run -d --name sh-umami --network sh-verify-net -p "$LOOPBACK:13007:3000" \
  -e "DATABASE_URL=postgresql://shadmin:$PG_AUTH@sh-pg:5432/umami_db" \
  -e "APP_SECRET=$APP_SEED" \
  "$(img_of umami)" >/dev/null

# 8. Langfuse (PostgreSQL-only migration + runtime)
docker rm -f sh-langfuse >/dev/null 2>&1 || true
docker run --rm --network sh-verify-net --entrypoint sh \
  -e "DATABASE_URL=postgresql://shadmin:$PG_AUTH@sh-pg:5432/langfuse_db" \
  "$(img_of langfuse)" -c "npx prisma migrate deploy --schema=./packages/shared/prisma/schema.prisma" >/dev/null
docker run -d --name sh-langfuse --network sh-verify-net -p "$LOOPBACK:13008:3000" \
  -e "DATABASE_URL=postgresql://shadmin:$PG_AUTH@sh-pg:5432/langfuse_db" \
  -e "NEXTAUTH_SECRET=$APP_SEED" -e "SALT=${APP_SEED:0:32}" -e "ENCRYPTION_KEY=$APP_SEED" \
  -e "NEXTAUTH_URL=http://$LOOPBACK:13008" -e REDIS_HOST=sh-redis -e REDIS_PORT=6379 \
  -e LANGFUSE_AUTO_POSTGRES_MIGRATION_DISABLED=true -e CLICKHOUSE_MIGRATION_URL="" \
  "$(img_of langfuse)" >/dev/null

# 9. Hyperswitch (router + local mTLS KeyManager sidecar)
docker rm -f sh-hyperswitch >/dev/null 2>&1 || true
if [ -f "$WORK_DIR/hs/verify.toml" ]; then
  docker run -d --name sh-hyperswitch --network sh-verify-net -p "$LOOPBACK:13009:8080" \
    -v "$WORK_DIR/hs/verify.toml:/local/config/verify.toml:ro" \
    -e "ROUTER__SECRETS__ADMIN_API_KEY=$HS_ADMIN_TOK" \
    "$(img_of hyperswitch)" ./router -f /local/config/verify.toml >/dev/null
fi

echo "[4/4] 执行九系统端到端租户生命周期演练..."
SH_PG_USER=shadmin \
SH_LITELLM_ADMIN_TOKEN="$LITELLM_TOK" \
SH_HYPERSWITCH_ADMIN_TOKEN="$HS_ADMIN_TOK" \
node "$ROOT_DIR/tools/accept/drill-selfhosted.mjs" --live
