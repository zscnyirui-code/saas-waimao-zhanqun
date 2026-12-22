-- =====================================================================
-- 1060_r4_partner_commission_deferred.sql · R4 代理商与开放连接（I8）、平台佣金总开关（E5，默认关闭）及 11 项扩展配置
-- 依据：总控决定 94（E5 平台佣金代码支持但默认关闭 enabled = false，零抽佣承诺不变）。
-- =====================================================================

-- 1. I8 代理商代运营授权、多品牌与开放连接器（I8-01..04, B3-09）
CREATE TABLE partner_agency_link (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  agency_name         text NOT NULL,
  agency_contact_email text NOT NULL,
  access_scope        text NOT NULL DEFAULT 'OPERATE_NO_PAYOUT' CHECK (access_scope IN ('CONTENT_ONLY', 'OPERATE_NO_PAYOUT', 'FULL_DELEGATED')),
  white_label_domain  text,
  revenue_share_bps   int NOT NULL DEFAULT 1500 CHECK (revenue_share_bps BETWEEN 0 AND 5000),
  status              text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PENDING', 'ACTIVE', 'REVOKED')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
SELECT app_secure_tenant_table('partner_agency_link');

CREATE TABLE tenant_brand_profile (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  brand_code          text NOT NULL CHECK (brand_code ~ '^[a-z0-9-]+$'),
  brand_name          text NOT NULL,
  tone                text NOT NULL DEFAULT 'TECHNICAL' CHECK (tone IN ('INDUSTRIAL', 'PREMIUM', 'FRIENDLY', 'TECHNICAL')),
  target_Locale       text NOT NULL DEFAULT 'en',
  is_primary          boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, brand_code)
);
SELECT app_secure_tenant_table('tenant_brand_profile');

-- 2. 11 项模块卡 R3/R4 扩展能力租户配置台账（A6-12 Zalo, C4-10 语音输入, C5-07 机器预译, D3-12 邮件实时会话, E2-15 本地收款, F1-09 社媒扩展, F4-08 AI 视频口播, I5-11 吹哨人通道）
CREATE TABLE tenant_extension_capability (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  capability_code     text NOT NULL CHECK (capability_code IN (
                        'A6_12_ZALO_NOTIFY',
                        'B3_09_MULTI_BRAND',
                        'C4_10_VOICE_EDIT',
                        'C5_07_MT_PREFILL',
                        'C9_08_GSC_SYNC',
                        'D3_12_MAIL_LIVE_THREAD',
                        'D4_07_CARD_OCR',
                        'E2_15_LOCAL_PSP',
                        'F1_09_REGIONAL_SOCIAL',
                        'F4_08_AVATAR_VIDEO',
                        'I5_11_WHISTLEBLOWER_PORTAL'
                      )),
  enabled             boolean NOT NULL DEFAULT false,
  config_json         jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, capability_code)
);
SELECT app_secure_tenant_table('tenant_extension_capability');

-- 3. E5 平台佣金全局开关与阶梯规则表（PLATFORM 表：默认 enabled = false，决定 94 零抽佣默认关闭！）
CREATE TABLE platform_commission_config (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  singleton                boolean NOT NULL DEFAULT true UNIQUE CHECK (singleton = true),
  commission_enabled       boolean NOT NULL DEFAULT false,
  default_rate_bps         int NOT NULL DEFAULT 0 CHECK (default_rate_bps BETWEEN 0 AND 1000),
  collection_mode          text NOT NULL DEFAULT 'DISABLED' CHECK (collection_mode IN ('DISABLED', 'PSP_SPLIT', 'MONTHLY_POSTPAID_BILL')),
  advance_notice_days      int NOT NULL DEFAULT 30 CHECK (advance_notice_days >= 30),
  updated_reason           text NOT NULL DEFAULT '决定 94：首期承诺零货款抽佣（0%），平台佣金模块代码就绪但默认严格关闭',
  updated_at               timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform_commission_config (singleton, commission_enabled, default_rate_bps, collection_mode)
VALUES (true, false, 0, 'DISABLED')
ON CONFLICT (singleton) DO NOTHING;

SELECT app_secure_platform_table('platform_commission_config', true);

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('partner_agency_link', 'TENANT', 'I8', false, false, 'I8 代理商代运营授权、白标域名与返佣比例绑定'),
  ('tenant_brand_profile', 'TENANT', 'B3', false, false, 'B3-09 单租户多品牌档案与独立语调配置'),
  ('tenant_extension_capability', 'TENANT', 'I8', false, false, '模块卡 11 项 R3/R4 扩展能力开关与参数配置'),
  ('platform_commission_config', 'PLATFORM', 'E5', false, false, 'E5 平台佣金全局开关（决定 94 默认关闭 commission_enabled=false）');
