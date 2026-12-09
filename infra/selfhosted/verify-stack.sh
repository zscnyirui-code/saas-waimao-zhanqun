#!/usr/bin/env bash
# 一键在具备 Docker Engine 24+ 与 >=16 GiB 可用内存的 Linux/macOS 主机上拉起全部 9 个 @sha256 自托管容器，
# 并执行 tools/accept/drill-selfhosted.mjs --live 完成“建租户 → 做动作 → 跨租户拒绝 → 子资源清理 → 按租户删除隔离”实测（FRZ-07 / FIX-FRZ-07 / FIX-IMG-CVE）。
# 所有验证期口令与临时 mTLS 证书均在运行期内存中随机生成，脚本退出时自动清理临时私钥目录；所有监听仅绑定本机回环接口。
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
STACK_JSON="$ROOT_DIR/infra/selfhosted/selfhosted-stack.json"
HS_TMPL="$ROOT_DIR/infra/selfhosted/hyperswitch-verify.toml.tmpl"
WORK_DIR="${SH_VERIFY_WORKDIR:-/tmp/selfhosted-frz07-verify-$$}"
LOOPBACK="127.0.0.1"

# F11: 全部辅助镜像锁定 @sha256 摘要
PG_IMG="postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d"
PG_VEC_IMG="pgvector/pgvector:pg16@sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30"
REDIS_IMG="redis:7-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe"
MONGO_IMG="mongo:7@sha256:41e8195b2791692695e1dc9bd21cd51d0a3af05fff8ace9304a5c1acf94f1ae1"
NODE_IMG="node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a"
CH_IMG="clickhouse/clickhouse-server:26.3-alpine@sha256:b2bb44184efbe5ccdbbf829df6d10d0a1c2a82b437da1ead8d54a94faa751c06"

# F3: 全部 9 个应用容器统一启用权限丢弃与禁止提权
HARDEN_FLAGS=(--cap-drop ALL --security-opt no-new-privileges:true)

cleanup_workdir() {
  rm -rf "$WORK_DIR"
}
trap cleanup_workdir EXIT

mkdir -p "$WORK_DIR/km" "$WORK_DIR/hs"
chmod 700 "$WORK_DIR" "$WORK_DIR/km" "$WORK_DIR/hs"

PG_AUTH="$(openssl rand -hex 16)"
LITELLM_TOK="llm-$(openssl rand -hex 16)"
HS_ADMIN_TOK="hs-$(openssl rand -hex 12)"
HS_JWT_KEY="$(openssl rand -hex 32)"
HS_HASH_KEY="$(openssl rand -hex 32)"
HS_VAULT_KEY="$(openssl rand -hex 32)"
APP_SEED="$(openssl rand -hex 32)"
CH_AUTH="$(openssl rand -hex 16)"

img_of() {
  node -e "const s=require('$STACK_JSON').services.find(x=>x.key==='$1'); process.stdout.write(s.imageWithDigest);"
}

wait_http() {
  local name="$1"
  local url="$2"
  local max_sec="${3:-90}"
  for _ in $(seq 1 "$max_sec"); do
    if curl -fsS -o /dev/null --max-time 2 "$url" 2>/dev/null || curl -s -o /dev/null --max-time 2 -w '%{http_code}' "$url" 2>/dev/null | grep -qE '^[234]'; then
      return 0
    fi
    sleep 1
  done
  echo "WARNING: $name ($url) did not respond within ${max_sec}s" >&2
}

docker network inspect sh-verify-net >/dev/null 2>&1 || docker network create sh-verify-net >/dev/null

echo "[1/4] 启动支撑存储容器 (PostgreSQL / PGVector / Redis / MongoDB / ClickHouse)..."
docker rm -f sh-pg sh-pg-cw sh-redis sh-mongo sh-clickhouse >/dev/null 2>&1 || true
docker run -d --name sh-pg --network sh-verify-net -e POSTGRES_USER=shadmin -e "POSTGRES_PASSWORD=$PG_AUTH" "$PG_IMG" >/dev/null
docker run -d --name sh-pg-cw --network sh-verify-net -e POSTGRES_USER=shadmin -e "POSTGRES_PASSWORD=$PG_AUTH" -e POSTGRES_DB=chatwoot_db "$PG_VEC_IMG" >/dev/null
docker run -d --name sh-redis --network sh-verify-net "$REDIS_IMG" >/dev/null
docker run -d --name sh-mongo --network sh-verify-net "$MONGO_IMG" >/dev/null
docker run -d --name sh-clickhouse --network sh-verify-net \
  -e CLICKHOUSE_USER=default -e "CLICKHOUSE_PASSWORD=$CH_AUTH" -e CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT=1 \
  "$CH_IMG" >/dev/null

for _ in $(seq 1 30); do
  docker exec sh-pg pg_isready -U shadmin >/dev/null 2>&1 && docker exec sh-pg-cw pg_isready -U shadmin >/dev/null 2>&1 && break
  sleep 1
done

# 为 Lago v1.57+ 安装纯 SQL pg_partman 扩展控制与脚本（不触碰任何核心 .so）
docker exec sh-pg sh -c 'apk add --no-cache postgresql-pg_partman >/dev/null && cp -f /usr/share/postgresql*/extension/pg_partman* /usr/local/share/postgresql/extension/'

for db in logto_db litellm_db lago_db trigger_db umami_db langfuse_db hyperswitch_db; do
  docker exec sh-pg psql -U shadmin -d postgres -tc "SELECT 1 FROM pg_database WHERE datname='$db'" | grep -q 1 \
    || docker exec sh-pg psql -U shadmin -d postgres -c "CREATE DATABASE $db;" >/dev/null
done

echo "[2/4] 自动生成 Hyperswitch 临时 mTLS KeyManager 与 verify.toml 配置 (F2)..."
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

# F2: 自动渲染 $WORK_DIR/hs/verify.toml（不再依赖手工预置文件）
PG_AUTH="$PG_AUTH" HS_ADMIN_TOK="$HS_ADMIN_TOK" HS_JWT_KEY="$HS_JWT_KEY" \
HS_HASH_KEY="$HS_HASH_KEY" HS_VAULT_KEY="$HS_VAULT_KEY" \
WORK_DIR="$WORK_DIR" HS_TMPL="$HS_TMPL" \
node -e '
const fs = require("fs");
let t = fs.readFileSync(process.env.HS_TMPL, "utf8");
const ca = fs.readFileSync(process.env.WORK_DIR + "/km/ca.crt", "utf8").trim();
const pem = fs.readFileSync(process.env.WORK_DIR + "/km/client-identity.pem", "utf8").trim();
t = t.replace(/password = ""/g, `password = "${process.env.PG_AUTH}"`);
t = t.replace(/primary_password = ""/g, `primary_password = "${process.env.PG_AUTH}"`);
t = t.replace(/admin_api_key = ""/g, `admin_api_key = "${process.env.HS_ADMIN_TOK}"`);
t = t.replace(/recon_admin_api_key = ""/g, `recon_admin_api_key = "${process.env.HS_ADMIN_TOK}"`);
t = t.replace(/primary_internal_api_key = ""/g, `primary_internal_api_key = "${process.env.HS_ADMIN_TOK}"`);
t = t.replace(/jwt_secret = ""/g, `jwt_secret = "${process.env.HS_JWT_KEY}"`);
t = t.replace(/hash_key = ""/g, `hash_key = "${process.env.HS_HASH_KEY}"`);
t = t.replace(/vault_encryption_key = ""/g, `vault_encryption_key = "${process.env.HS_VAULT_KEY}"`);
t = t.replace(/rust_locker_encryption_key = ""/g, `rust_locker_encryption_key = "${process.env.HS_VAULT_KEY}"`);
t = t.replace(/master_enc_key = ""/g, `master_enc_key = "${process.env.HS_VAULT_KEY}"`);
t = t.replace(/encryption_key = ""/g, `encryption_key = "${process.env.HS_VAULT_KEY}"`);
t = t.replace(/pm_auth_key = ""/g, `pm_auth_key = "${process.env.HS_VAULT_KEY}"`);
t = t.replace(/^token = ""/gm, `token = "${process.env.HS_ADMIN_TOK}"`);
t = t.replace(/ca = """"""/g, `ca = """\n${ca}\n"""`);
t = t.replace(/cert = """"""/g, `cert = """\n${pem}\n"""`);
process.stdout.write(t);
' > "$WORK_DIR/hs/verify.toml"

cat > "$WORK_DIR/hs/superposition_seed.toml" << 'EOF'
overrides = []

[default-configs]

[dimensions]
EOF

docker rm -f sh-hs-km >/dev/null 2>&1 || true
docker run -d --name sh-hs-km --network sh-verify-net "${HARDEN_FLAGS[@]}" \
  -v "$WORK_DIR/km:/km:ro" "$NODE_IMG" node /km/server.mjs >/dev/null

echo "[3/4] 按 selfhosted-stack.json @sha256 摘要及加固参数拉起全部 9 个开源容器 (F3)..."
# 1. Logto
docker rm -f sh-logto >/dev/null 2>&1 || true
docker run --rm --network sh-verify-net -e "DB_URL=postgres://shadmin:$PG_AUTH@sh-pg:5432/logto_db" "$(img_of logto)" cli db seed -- --swe >/dev/null
docker run -d --name sh-logto --network sh-verify-net "${HARDEN_FLAGS[@]}" \
  -p "$LOOPBACK:3001:3001" -p "$LOOPBACK:3002:3002" \
  -e TRUST_PROXY_HEADER=1 -e "DB_URL=postgres://shadmin:$PG_AUTH@sh-pg:5432/logto_db" \
  -e "ENDPOINT=http://$LOOPBACK:3001" -e "ADMIN_ENDPOINT=http://$LOOPBACK:3002" \
  "$(img_of logto)" >/dev/null

# 2. LiteLLM
docker rm -f sh-litellm >/dev/null 2>&1 || true
docker run -d --name sh-litellm --network sh-verify-net "${HARDEN_FLAGS[@]}" \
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
docker run -d --name sh-lago --network sh-verify-net "${HARDEN_FLAGS[@]}" -p "$LOOPBACK:13003:3000" \
  -e RAILS_ENV=production -e "DATABASE_URL=postgresql://shadmin:$PG_AUTH@sh-pg:5432/lago_db" \
  -e REDIS_URL=redis://sh-redis:6379/0 -e "SECRET_KEY_BASE=$APP_SEED" -e "LAGO_RSA_PRIVATE_KEY=$RSA_B64" \
  "$(img_of lago)" bundle exec rails server -p 3000 -b 0.0.0.0 >/dev/null
docker exec sh-lago bundle exec rails runner 'org = Organization.first || Organization.create!(name: "Platform"); be = org.billing_entities.first || BillingEntity.create!(organization: org, code: "default", name: "Platform", default_currency: "USD", document_numbering: "per_customer", document_number_prefix: "PLT", timezone: "UTC", email: "ops@verify.local", country: "US"); org.update!(default_billing_entity_id: be.id) if org.respond_to?(:default_billing_entity_id=); ApiKey.first || ApiKey.create!(organization: org, name: "Verify")' >/dev/null

# 4. Novu
docker rm -f sh-novu >/dev/null 2>&1 || true
docker run -d --name sh-novu --network sh-verify-net "${HARDEN_FLAGS[@]}" -p "$LOOPBACK:13004:3000" \
  -e NODE_ENV=production -e NEW_RELIC_ENABLED=false -e MONGO_URL=mongodb://sh-mongo:27017/novu-db \
  -e REDIS_HOST=sh-redis -e REDIS_PORT=6379 -e "JWT_SECRET=$APP_SEED" -e "STORE_ENCRYPTION_KEY=${APP_SEED:0:32}" \
  -e "NOVU_SECRET_KEY=$APP_SEED" \
  "$(img_of novu)" >/dev/null

# 5. Chatwoot (Web + Sidekiq Worker 处理 Platform API 异步 DeleteObjectJob)
docker rm -f sh-chatwoot sh-chatwoot-worker >/dev/null 2>&1 || true
docker run --rm --network sh-verify-net \
  -e RAILS_ENV=production -e POSTGRES_HOST=sh-pg-cw -e POSTGRES_USERNAME=shadmin -e "POSTGRES_PASSWORD=$PG_AUTH" \
  -e POSTGRES_DATABASE=chatwoot_db -e REDIS_URL=redis://sh-redis:6379/1 -e "SECRET_KEY_BASE=$APP_SEED" \
  "$(img_of chatwoot)" bundle exec rails db:chatwoot_prepare >/dev/null
docker run -d --name sh-chatwoot --network sh-verify-net "${HARDEN_FLAGS[@]}" -p "$LOOPBACK:13005:3000" \
  -e RAILS_ENV=production -e POSTGRES_HOST=sh-pg-cw -e POSTGRES_USERNAME=shadmin -e "POSTGRES_PASSWORD=$PG_AUTH" \
  -e POSTGRES_DATABASE=chatwoot_db -e REDIS_URL=redis://sh-redis:6379/1 -e "SECRET_KEY_BASE=$APP_SEED" \
  "$(img_of chatwoot)" bundle exec rails s -p 3000 -b 0.0.0.0 >/dev/null
docker run -d --name sh-chatwoot-worker --network sh-verify-net "${HARDEN_FLAGS[@]}" \
  -e RAILS_ENV=production -e POSTGRES_HOST=sh-pg-cw -e POSTGRES_USERNAME=shadmin -e "POSTGRES_PASSWORD=$PG_AUTH" \
  -e POSTGRES_DATABASE=chatwoot_db -e REDIS_URL=redis://sh-redis:6379/1 -e "SECRET_KEY_BASE=$APP_SEED" \
  "$(img_of chatwoot)" bundle exec sidekiq -C config/sidekiq.yml >/dev/null
docker exec sh-chatwoot bundle exec rails runner 'PlatformApp.first || PlatformApp.create!(name: "PlatformBridge")' >/dev/null

# 6. Trigger.dev
docker rm -f sh-trigger >/dev/null 2>&1 || true
docker run -d --name sh-trigger --network sh-verify-net "${HARDEN_FLAGS[@]}" -p "$LOOPBACK:13006:3000" \
  -e "DATABASE_URL=postgresql://shadmin:$PG_AUTH@sh-pg:5432/trigger_db" \
  -e "DIRECT_URL=postgresql://shadmin:$PG_AUTH@sh-pg:5432/trigger_db" \
  -e REDIS_HOST=sh-redis -e REDIS_PORT=6379 -e REDIS_TLS_DISABLED=true \
  -e "CLICKHOUSE_URL=http://default:$CH_AUTH@sh-clickhouse:8123?secure=false" \
  -e "DEPLOY_REGISTRY_HOST=localhost:5000" -e "V4_DEPLOY_REGISTRY_HOST=localhost:5000" \
  -e "MANAGED_WORKER_SECRET=${APP_SEED:0:32}" \
  -e "SESSION_SECRET=${APP_SEED:0:32}" -e "MAGIC_LINK_SECRET=${APP_SEED:0:32}" -e "ENCRYPTION_KEY=${APP_SEED:0:32}" \
  -e "APP_ORIGIN=http://$LOOPBACK:13006" -e "LOGIN_ORIGIN=http://$LOOPBACK:13006" -e "API_ORIGIN=http://$LOOPBACK:13006" \
  "$(img_of trigger_dev)" >/dev/null

# 7. Umami
docker rm -f sh-umami >/dev/null 2>&1 || true
docker run -d --name sh-umami --network sh-verify-net "${HARDEN_FLAGS[@]}" -p "$LOOPBACK:13007:3000" \
  -e "DATABASE_URL=postgresql://shadmin:$PG_AUTH@sh-pg:5432/umami_db" \
  -e "APP_SECRET=$APP_SEED" \
  "$(img_of umami)" >/dev/null

# 8. Langfuse (PostgreSQL + ClickHouse)
docker rm -f sh-langfuse >/dev/null 2>&1 || true
docker run -d --name sh-langfuse --network sh-verify-net "${HARDEN_FLAGS[@]}" -p "$LOOPBACK:13008:3000" \
  -e "DATABASE_URL=postgresql://shadmin:$PG_AUTH@sh-pg:5432/langfuse_db" \
  -e "NEXTAUTH_SECRET=$APP_SEED" -e "SALT=${APP_SEED:0:32}" -e "ENCRYPTION_KEY=$APP_SEED" \
  -e "NEXTAUTH_URL=http://$LOOPBACK:13008" -e REDIS_HOST=sh-redis -e REDIS_PORT=6379 \
  -e CLICKHOUSE_URL=http://sh-clickhouse:8123 -e CLICKHOUSE_MIGRATION_URL=clickhouse://sh-clickhouse:9000 \
  -e CLICKHOUSE_USER=default -e "CLICKHOUSE_PASSWORD=$CH_AUTH" -e CLICKHOUSE_CLUSTER_ENABLED=false \
  -e LANGFUSE_S3_EVENT_UPLOAD_BUCKET=langfuse -e LANGFUSE_S3_EVENT_UPLOAD_REGION=us-east-1 \
  -e LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID=verify -e "LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY=$APP_SEED" \
  "$(img_of langfuse)" >/dev/null

# 9. Hyperswitch (router + local mTLS KeyManager sidecar, 无条件拉起；先执行 v1.129.0 官方 SQL 迁移)
if [ "$(docker exec sh-pg psql -U shadmin -d hyperswitch_db -At -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public';")" = "0" ]; then
  git clone --depth 1 --filter=blob:none --sparse --branch v1.129.0 https://github.com/juspay/hyperswitch.git "$WORK_DIR/hs-mig" >/dev/null 2>&1
  (cd "$WORK_DIR/hs-mig" && git sparse-checkout set migrations >/dev/null 2>&1)
  for f in $(ls -1 "$WORK_DIR/hs-mig"/migrations/*/up.sql | sort); do
    docker exec -i sh-pg psql -U shadmin -d hyperswitch_db -v ON_ERROR_STOP=1 >/dev/null < "$f"
  done
fi
docker rm -f sh-hyperswitch >/dev/null 2>&1 || true
docker run -d --name sh-hyperswitch --network sh-verify-net "${HARDEN_FLAGS[@]}" -p "$LOOPBACK:13009:8080" \
  -v "$WORK_DIR/hs/verify.toml:/local/config/verify.toml:ro" \
  -v "$WORK_DIR/hs/superposition_seed.toml:/local/config/superposition_seed.toml:ro" \
  -e "ROUTER__SECRETS__ADMIN_API_KEY=$HS_ADMIN_TOK" \
  "$(img_of hyperswitch)" ./router -f /local/config/verify.toml >/dev/null

echo "[4/4] 等待 9 个容器就绪并执行端到端租户生命周期与跨租户隔离演练..."
wait_http logto "http://$LOOPBACK:3001/api/status" 90
wait_http litellm "http://$LOOPBACK:13002/health/liveliness" 90
wait_http lago "http://$LOOPBACK:13003/health" 90
wait_http novu "http://$LOOPBACK:13004/v1/health-check" 90
wait_http chatwoot "http://$LOOPBACK:13005/api" 90
wait_http trigger_dev "http://$LOOPBACK:13006/healthcheck" 120
wait_http umami "http://$LOOPBACK:13007/api/heartbeat" 90
wait_http langfuse "http://$LOOPBACK:13008/api/public/health" 120
wait_http hyperswitch "http://$LOOPBACK:13009/health" 90

SH_PG_USER=shadmin \
SH_LITELLM_ADMIN_TOKEN="$LITELLM_TOK" \
SH_HYPERSWITCH_ADMIN_TOKEN="$HS_ADMIN_TOK" \
node "$ROOT_DIR/tools/accept/drill-selfhosted.mjs" --live
