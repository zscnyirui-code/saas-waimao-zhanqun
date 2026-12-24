-- =====================================================================
-- 1170_track5_g5_g6_exports_openapi_webhooks.sql · Track 5 (G5 / G6)
-- 1. G5-01..03: search_query_metric.indexing_status 收录状态与异常诊断枚举；
-- 2. G6-03: tenant_webhook_delivery 事件订阅签名载荷出站队列表（RLS + table_registry）；
-- 3. G6-01..02: g6_export_open_api_dataset 扩展支持全部五类核心数据集（facts, products, inquiries, customers, ledger）及 quotes / trade-show-leads。
-- =====================================================================

-- 1. G5-01..03: search_query_metric 收录异常状态（默认 INDEXED）
ALTER TABLE search_query_metric
  ADD COLUMN IF NOT EXISTS indexing_status text NOT NULL DEFAULT 'INDEXED';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'search_query_metric'::regclass
       AND conname = 'search_query_metric_indexing_status_check'
  ) THEN
    ALTER TABLE search_query_metric
      ADD CONSTRAINT search_query_metric_indexing_status_check
      CHECK (indexing_status IN (
        'INDEXED',
        'CRAWLED_NOT_INDEXED',
        'DISCOVERED_NOT_INDEXED',
        'BLOCKED_NOINDEX',
        'CANONICAL_MISMATCH',
        'NOT_FOUND_404'
      ));
  END IF;
END $$;

COMMENT ON COLUMN search_query_metric.indexing_status IS
  'G5-01/G5-03: 搜索收录状态（INDEXED 正常收录；CRAWLED_NOT_INDEXED 已抓取未收录；DISCOVERED_NOT_INDEXED 已发现未收录；BLOCKED_NOINDEX 被 noindex 阻止；CANONICAL_MISMATCH 规范链接不一致；NOT_FOUND_404 404 未找到）';

-- 2. G6-03: tenant_webhook_delivery 商户事件订阅签名载荷与队列状态
CREATE TABLE tenant_webhook_delivery (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  webhook_id       uuid NOT NULL,
  event_type       text NOT NULL CHECK (event_type IN ('inquiry.created', 'payment.received', 'site.published', 'quote.sent')),
  payload          jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  signature_header text NOT NULL,
  delivery_status  text NOT NULL DEFAULT 'SIGNED_OUTBOX_QUEUED'
                   CHECK (delivery_status IN ('SIGNED_OUTBOX_QUEUED', 'DELIVERED', 'FAILED')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT tenant_webhook_delivery_webhook_fk
    FOREIGN KEY (tenant_id, webhook_id) REFERENCES tenant_webhook_endpoint (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX tenant_webhook_delivery_by_tenant ON tenant_webhook_delivery (tenant_id, created_at DESC);
SELECT app_secure_tenant_table('tenant_webhook_delivery');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('tenant_webhook_delivery', 'TENANT', 'G6', false, false, 'G6 租户 Webhook 事件订阅（新询盘、收款、发布、报价）签名载荷与投递队列台账');

-- 3. G6-01 & G6-02: 只读开放接口数据集导出 RPC（1130 已将属主设为 app_platform，切到 app_platform 原地替换）
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE OR REPLACE FUNCTION g6_export_open_api_dataset(p_key_sha256 text, p_dataset text)
RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_hash   text := lower(btrim(coalesce(p_key_sha256, '')));
  v_tenant uuid;
BEGIN
  IF v_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;

  SELECT k.tenant_id INTO v_tenant
    FROM tenant_open_api_key k
   WHERE k.key_sha256 = v_hash
     AND k.revoked_at IS NULL
     AND replace(p_dataset, '-', '_') || ':read' = ANY (k.scopes);
  IF v_tenant IS NULL THEN
    RETURN;
  END IF;

  IF p_dataset = 'facts' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT f.id::text AS id,
             f.subject_type,
             COALESCE(f.subject_id::text, '') AS subject_id,
             f.attribute_key,
             f.value::text AS value_json,
             f.status,
             f.risk_level,
             f.origin,
             COALESCE(f.valid_until::text, '') AS valid_until,
             f.created_at
        FROM fact f
       WHERE f.tenant_id = v_tenant
       ORDER BY f.created_at DESC, f.id DESC
       LIMIT 1000) r;
  ELSIF p_dataset = 'products' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT p.sku, p.model_no, p.name_zh, p.slug, p.status
        FROM product p
       WHERE p.tenant_id = v_tenant
       ORDER BY p.created_at DESC
       LIMIT 1000) r;
  ELSIF p_dataset = 'inquiries' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT i.id::text AS id, i.channel, i.buyer_name, i.buyer_company, i.buyer_country, i.subject, i.created_at
        FROM inquiry i
       WHERE i.tenant_id = v_tenant
       ORDER BY i.created_at DESC
       LIMIT 1000) r;
  ELSIF p_dataset = 'customers' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT c.id::text AS id,
             COALESCE(c.name, '') AS name,
             COALESCE(c.email, '') AS email,
             COALESCE(c.phone, '') AS phone,
             COALESCE(co.name, '') AS company_name,
             COALESCE(btrim(c.country), btrim(co.country), '') AS country,
             c.source,
             COALESCE(c.data_source, '') AS data_source,
             array_to_string(c.tags, ';') AS tags,
             c.created_at
        FROM contact c
        LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
       WHERE c.tenant_id = v_tenant
       ORDER BY c.created_at DESC, c.id DESC
       LIMIT 1000) r;
  ELSIF p_dataset = 'ledger' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT entry_id, ledger_source, kind, currency, amount_micros, balance_after_micros,
             gross_minor, net_minor, settlement_status, reference, created_at
        FROM (
          SELECT wl.id::text AS entry_id,
                 'WALLET_LEDGER'::text AS ledger_source,
                 wl.kind,
                 wl.currency,
                 wl.amount_micros::text AS amount_micros,
                 wl.balance_after_micros::text AS balance_after_micros,
                 ''::text AS gross_minor,
                 ''::text AS net_minor,
                 'POSTED'::text AS settlement_status,
                 COALESCE(wl.reason, wl.idempotency_key, '') AS reference,
                 wl.created_at
            FROM wallet_ledger wl
           WHERE wl.tenant_id = v_tenant
          UNION ALL
          SELECT le.id::text AS entry_id,
                 'PAYMENT_LEDGER'::text AS ledger_source,
                 le.entry_type AS kind,
                 le.currency,
                 ''::text AS amount_micros,
                 ''::text AS balance_after_micros,
                 le.gross_minor::text AS gross_minor,
                 COALESCE(le.net_minor::text, '') AS net_minor,
                 le.settlement_status,
                 le.provider || ':' || le.provider_txn_id AS reference,
                 le.occurred_at AS created_at
            FROM ledger_entry le
           WHERE le.tenant_id = v_tenant
        ) combined
       ORDER BY created_at DESC, entry_id DESC
       LIMIT 1000) r;
  ELSIF p_dataset = 'quotes' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT q.number, q.kind, q.status, q.currency, q.total_minor::text AS total_minor, q.incoterm, q.created_at
        FROM quote q
       WHERE q.tenant_id = v_tenant
       ORDER BY q.created_at DESC
       LIMIT 1000) r;
  ELSIF p_dataset = 'trade-show-leads' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT l.buyer_name, l.buyer_company, l.buyer_email, l.buyer_country, l.country_verified, l.source_method, l.created_at
        FROM trade_show_lead l
       WHERE l.tenant_id = v_tenant
       ORDER BY l.created_at DESC
       LIMIT 1000) r;
  END IF;
END $$;

COMMENT ON FUNCTION g6_export_open_api_dataset(text, text) IS
  'G6-01/G6-02: Read-only tenant dataset rows (facts, products, inquiries, customers, ledger, quotes, trade-show-leads) authorised by active scoped SHA-256 API key';

REVOKE ALL ON FUNCTION g6_export_open_api_dataset(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION g6_export_open_api_dataset(text, text) TO app_auth;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
