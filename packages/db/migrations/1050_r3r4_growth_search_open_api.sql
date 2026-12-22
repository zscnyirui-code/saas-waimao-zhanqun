-- =====================================================================
-- 1050_r3r4_growth_search_open_api.sql · D6 展会获客、F7 合规主动开发、G5 搜索表现、G6 批量导出与开放接口
-- =====================================================================

-- 1. D6 展会活动与展位签到名片线索（D6-01..04, D4-07）
CREATE TABLE trade_show_event (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  show_name          text NOT NULL,
  city_country       text NOT NULL,
  booth_no           text NOT NULL,
  checkin_slug       text NOT NULL CHECK (checkin_slug ~ '^[a-z0-9-]+$'),
  booth_cost_minor   bigint NOT NULL DEFAULT 0 CHECK (booth_cost_minor >= 0),
  currency           char(3) NOT NULL DEFAULT 'USD',
  leads_count        int NOT NULL DEFAULT 0 CHECK (leads_count >= 0),
  Pipeline_minor     bigint NOT NULL DEFAULT 0 CHECK (Pipeline_minor >= 0),
  starts_on          date NOT NULL DEFAULT current_date,
  ends_on            date NOT NULL DEFAULT current_date,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, checkin_slug)
);
SELECT app_secure_tenant_table('trade_show_event');

CREATE TABLE trade_show_lead (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  show_id            uuid NOT NULL,
  buyer_name         text NOT NULL,
  buyer_company      text NOT NULL,
  buyer_email        text NOT NULL,
  buyer_country      char(2) NOT NULL DEFAULT 'DE',
  source_method      text NOT NULL DEFAULT 'BOOTH_QR' CHECK (source_method IN ('BOOTH_QR', 'CARD_OCR', 'MANUAL_IMPORT')),
  interest_note      text,
  followup_sent      boolean NOT NULL DEFAULT false,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, show_id) REFERENCES trade_show_event (tenant_id, id) ON DELETE CASCADE
);
SELECT app_secure_tenant_table('trade_show_lead');

-- 2. F7 合规的主动开发序列（仅限已许可/展会/老客户，强制退订与日限额守卫，F7-01..04）
CREATE TABLE outreach_sequence (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  sequence_name      text NOT NULL,
  audience_source    text NOT NULL CHECK (audience_source IN ('EXISTING_BUYERS', 'TRADE_SHOW_OPTIN', 'GATED_WHITEPAPER_LEADS')),
  steps_count        int NOT NULL DEFAULT 3 CHECK (steps_count BETWEEN 1 AND 6),
  daily_send_cap     int NOT NULL DEFAULT 40 CHECK (daily_send_cap BETWEEN 1 AND 200),
  unsubscribe_guard  boolean NOT NULL DEFAULT true CHECK (unsubscribe_guard = true),
  enrolled_count     int NOT NULL DEFAULT 0 CHECK (enrolled_count >= 0),
  replied_count      int NOT NULL DEFAULT 0 CHECK (replied_count >= 0),
  status             text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('DRAFT', 'ACTIVE', 'PAUSED')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
SELECT app_secure_tenant_table('outreach_sequence');

-- 3. G5 搜索表现与自然搜索词诊断（G5-01..03, C9-08）
CREATE TABLE search_query_metric (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  search_engine      text NOT NULL DEFAULT 'GOOGLE' CHECK (search_engine IN ('GOOGLE', 'BING')),
  query_text         text NOT NULL,
  page_path          text NOT NULL,
  impressions        int NOT NULL DEFAULT 0 CHECK (impressions >= 0),
  clicks             int NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  avg_position_tenths int NOT NULL DEFAULT 100 CHECK (avg_position_tenths >= 10),
  optimization_hint  text,
  recorded_on        date NOT NULL DEFAULT current_date,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
SELECT app_secure_tenant_table('search_query_metric');

-- 4. G6 开放 API 密钥、Webhook 订阅与批量导出任务（G6-01..03）
CREATE TABLE tenant_open_api_key (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  key_label          text NOT NULL,
  key_prefix         text NOT NULL,
  key_sha256         char(64) NOT NULL,
  scopes             text[] NOT NULL DEFAULT ARRAY['inquiries:read', 'products:read'],
  revoked_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (key_sha256)
);
SELECT app_secure_tenant_table('tenant_open_api_key');

CREATE TABLE tenant_webhook_endpoint (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  target_url         text NOT NULL CHECK (target_url ~ '^https://'),
  subscribed_events  text[] NOT NULL DEFAULT ARRAY['inquiry.created', 'quote.sent'],
  signing_secret_ref text NOT NULL,
  active             boolean NOT NULL DEFAULT true,
  last_status_code   int,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
SELECT app_secure_tenant_table('tenant_webhook_endpoint');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('trade_show_event', 'TENANT', 'D6', false, false, 'D6 展会活动、签到链接与展位成本 ROI 台账'),
  ('trade_show_lead', 'TENANT', 'D6', false, false, 'D6 展会扫码签到与名片 OCR 线索记录'),
  ('outreach_sequence', 'TENANT', 'F7', false, false, 'F7 合规主动开发跟进序列（强制许可来源与退订守卫）'),
  ('search_query_metric', 'TENANT', 'G5', false, false, 'G5 Google/Bing 搜索词曝光、点击率与标题优化建议'),
  ('tenant_open_api_key', 'TENANT', 'G6', false, false, 'G6 租户开放接口 SHA-256 密钥与最小权限作用域'),
  ('tenant_webhook_endpoint', 'TENANT', 'G6', false, false, 'G6 租户 HTTPS Webhook 事件订阅与签名配置');
