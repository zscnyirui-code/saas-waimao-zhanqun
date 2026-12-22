-- =====================================================================
-- 1040_r3_marketing_f5_f6_f8.sql · R3 社媒互动管理（F5）、B2B 内容中心（F6）、营销活动与投放落地页（F8）
-- 严格遵守 invariants.test.ts：table_registry 登记、强制行级安全、复合租户外键、整数金额与 timestamptz。
-- =====================================================================

-- 1. F5 社媒评论与私信互动收件箱（F5-01..04）
CREATE TABLE social_interaction (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  platform            text NOT NULL CHECK (platform IN ('LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'YOUTUBE', 'TIKTOK', 'X')),
  interaction_kind    text NOT NULL CHECK (interaction_kind IN ('COMMENT', 'DIRECT_MESSAGE', 'MENTION')),
  sender_handle       text NOT NULL,
  sender_display_name text NOT NULL,
  body_text           text NOT NULL,
  intent_tier         text NOT NULL DEFAULT 'GENERAL' CHECK (intent_tier IN ('HIGH_INTENT', 'QUESTION', 'GENERAL', 'SPAM')),
  status              text NOT NULL DEFAULT 'UNREAD' CHECK (status IN ('UNREAD', 'DRAFTED', 'REPLIED', 'CONVERTED_INQUIRY', 'HIDDEN')),
  ai_reply_draft      text,
  converted_inquiry_id uuid,
  received_at         timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, converted_inquiry_id) REFERENCES inquiry (tenant_id, id) ON DELETE SET NULL
);
CREATE INDEX social_interaction_by_tenant_status ON social_interaction (tenant_id, status, received_at DESC);
SELECT app_secure_tenant_table('social_interaction');

-- 2. F5 互动自动触发规则（F5-05）
CREATE TABLE social_interaction_rule (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  rule_name       text NOT NULL,
  keyword_pattern text NOT NULL,
  action_kind     text NOT NULL CHECK (action_kind IN ('DRAFT_REPLY', 'FLAG_HIGH_INTENT', 'HIDE_SPAM')),
  reply_template  text,
  daily_cap       int NOT NULL DEFAULT 30 CHECK (daily_cap BETWEEN 1 AND 500),
  enabled         boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
SELECT app_secure_tenant_table('social_interaction_rule');

-- 3. F6 B2B 内容中心与白皮书留资门禁（F6-01..06）
CREATE TABLE content_hub_article (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  content_kind       text NOT NULL CHECK (content_kind IN ('TECHNICAL_ARTICLE', 'APPLICATION_NOTE', 'CASE_STUDY', 'WHITEPAPER', 'FAQ_CLUSTER')),
  slug               text NOT NULL CHECK (slug ~ '^[a-z0-9-]+$'),
  locale             text NOT NULL DEFAULT 'en',
  title              text NOT NULL,
  summary            text NOT NULL,
  body_markdown      text NOT NULL,
  gated_download     boolean NOT NULL DEFAULT false,
  download_asset_url text,
  fact_verified      boolean NOT NULL DEFAULT true,
  lead_capture_count int NOT NULL DEFAULT 0 CHECK (lead_capture_count >= 0),
  status             text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  published_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, locale, slug)
);
SELECT app_secure_tenant_table('content_hub_article');

-- 4. F8 营销活动、投放落地页与 UTM 转化归因（F8-01..03）
CREATE TABLE marketing_campaign (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  campaign_name       text NOT NULL,
  channel             text NOT NULL CHECK (channel IN ('GOOGLE_ADS', 'LINKEDIN_ADS', 'META_ADS', 'EMAIL_CAMPAIGN', 'TRADE_MEDIA')),
  landing_slug        text NOT NULL CHECK (landing_slug ~ '^[a-z0-9-]+$'),
  headline            text NOT NULL,
  offer_cta           text NOT NULL,
  utm_source          text NOT NULL,
  utm_medium          text NOT NULL DEFAULT 'cpc',
  utm_campaign        text NOT NULL,
  budget_minor        bigint NOT NULL DEFAULT 0 CHECK (budget_minor >= 0),
  spend_minor         bigint NOT NULL DEFAULT 0 CHECK (spend_minor >= 0),
  currency            char(3) NOT NULL DEFAULT 'USD',
  visits_count        int NOT NULL DEFAULT 0 CHECK (visits_count >= 0),
  inquiries_count     int NOT NULL DEFAULT 0 CHECK (inquiries_count >= 0),
  quoted_value_minor  bigint NOT NULL DEFAULT 0 CHECK (quoted_value_minor >= 0),
  status              text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('DRAFT', 'ACTIVE', 'PAUSED', 'COMPLETED')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, landing_slug)
);
SELECT app_secure_tenant_table('marketing_campaign');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('social_interaction', 'TENANT', 'F5', false, false, 'F5 社媒评论与私信互动统一收件箱'),
  ('social_interaction_rule', 'TENANT', 'F5', false, false, 'F5 社媒互动关键词分流与自动草稿规则'),
  ('content_hub_article', 'TENANT', 'F6', false, false, 'F6 技术文章、案例与留资白皮书内容中心'),
  ('marketing_campaign', 'TENANT', 'F8', false, false, 'F8 营销投放活动、专属落地页与 UTM 转化归因');
