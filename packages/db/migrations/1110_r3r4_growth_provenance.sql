-- =====================================================================
-- 1110_r3r4_growth_provenance.sql · Track 5 (D6 / F7 / G5 / G6) 数据溯源、许可门禁与最小权限凭证认证
-- 1. trade_show_lead: 移除 buyer_country 默认 'DE' 与非空假设，增加 country_verified / outreach_consent；
-- 2. outreach_sequence: 默认 DRAFT，增加首封人工审批字段与真实合格联系人计数；
-- 3. search_query_metric: avg_position_tenths 改为可空无默认，增加 telemetry_provenance 与同租户 page 复合外键，将历史无来源行标为 LEGACY_UNSOURCED；
-- 4. tenant_open_api_key / tenant_webhook_endpoint: 增加 app_auth 最小权限 SHA-256 密钥核验 RPC 与 Webhook 诚实未投递/本地签名干跑字段。
-- =====================================================================

-- 1. D6 trade_show_lead: 场地/来源不等于买家真实国家或外联授权
ALTER TABLE trade_show_lead
  ALTER COLUMN buyer_country DROP NOT NULL,
  ALTER COLUMN buyer_country DROP DEFAULT,
  ADD COLUMN IF NOT EXISTS country_verified    boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS outreach_consent    boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS consent_recorded_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'trade_show_lead'::regclass
       AND conname = 'trade_show_lead_country_iso_check'
  ) THEN
    ALTER TABLE trade_show_lead
      ADD CONSTRAINT trade_show_lead_country_iso_check
      CHECK (buyer_country IS NULL OR btrim(buyer_country) ~ '^[A-Z]{2}$');
  END IF;
END $$;

-- 2. F7 outreach_sequence: 初次保存默认 DRAFT，强制首封审批回执与合格受众核验
ALTER TABLE outreach_sequence
  ALTER COLUMN status SET DEFAULT 'DRAFT',
  ADD COLUMN IF NOT EXISTS first_message_draft       text,
  ADD COLUMN IF NOT EXISTS first_message_approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS first_message_approved_by uuid REFERENCES user_account(id),
  ADD COLUMN IF NOT EXISTS eligible_contacts_count   int NOT NULL DEFAULT 0 CHECK (eligible_contacts_count >= 0),
  ADD COLUMN IF NOT EXISTS queued_dispatch_count     int NOT NULL DEFAULT 0 CHECK (queued_dispatch_count >= 0);

-- 3. G5 search_query_metric: 移除默认 100 与 NOT NULL，补充遥测来源与真实租户页面绑定
DO $$
DECLARE
  con_name text;
BEGIN
  FOR con_name IN
    SELECT c.conname
      FROM pg_constraint c
     WHERE c.conrelid = 'search_query_metric'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%avg_position_tenths%'
  LOOP
    EXECUTE format('ALTER TABLE search_query_metric DROP CONSTRAINT %I', con_name);
  END LOOP;
END $$;

ALTER TABLE search_query_metric
  ALTER COLUMN avg_position_tenths DROP NOT NULL,
  ALTER COLUMN avg_position_tenths DROP DEFAULT,
  ADD COLUMN IF NOT EXISTS telemetry_provenance text NOT NULL DEFAULT 'MANUAL_UNVERIFIED'
    CHECK (telemetry_provenance IN ('MANUAL_UNVERIFIED', 'MANUAL_IMPORT_CSV', 'GSC_VERIFIED', 'BING_VERIFIED', 'LEGACY_UNSOURCED')),
  ADD COLUMN IF NOT EXISTS bound_page_id uuid;

ALTER TABLE search_query_metric
  ADD CONSTRAINT search_query_metric_avg_pos_v2_check
    CHECK (avg_position_tenths IS NULL OR avg_position_tenths >= 10),
  ADD CONSTRAINT search_query_metric_bound_page_fk
    FOREIGN KEY (tenant_id, bound_page_id) REFERENCES page (tenant_id, id) ON DELETE SET NULL;

-- 4. G6 tenant_open_api_key & tenant_webhook_endpoint
ALTER TABLE tenant_open_api_key
  ADD COLUMN IF NOT EXISTS last_used_at timestamptz;

ALTER TABLE tenant_webhook_endpoint
  ADD COLUMN IF NOT EXISTS delivery_verified       boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_dry_run_at         timestamptz,
  ADD COLUMN IF NOT EXISTS last_dry_run_signature  text;

-- 5. 历史无来源遗留行一次性前向升级（切换至 app_platform 以通过 FORCE RLS）
SET LOCAL ROLE app_platform;
UPDATE trade_show_lead
   SET buyer_country = NULL,
       followup_sent = false
 WHERE country_verified = false;

UPDATE outreach_sequence
   SET status = 'PAUSED',
       enrolled_count = 0,
       eligible_contacts_count = 0,
       queued_dispatch_count = 0
 WHERE status = 'ACTIVE'
   AND first_message_approved_at IS NULL;

UPDATE search_query_metric
   SET telemetry_provenance = 'LEGACY_UNSOURCED',
       avg_position_tenths = NULL;
RESET ROLE;

-- 6. G6-02 最小权限开放密钥 SHA-256 校验 RPC（属主 app_platform，仅授予 app_auth 执行）
CREATE OR REPLACE FUNCTION g6_authenticate_open_api_key(p_key_sha256 text)
RETURNS TABLE (
  key_id    uuid,
  tenant_id uuid,
  scopes    text[]
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_hash text := lower(btrim(coalesce(p_key_sha256, '')));
BEGIN
  IF v_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE tenant_open_api_key k
     SET last_used_at = now()
   WHERE k.key_sha256 = v_hash
     AND k.revoked_at IS NULL
  RETURNING k.id, k.tenant_id, k.scopes;
END $$;

COMMENT ON FUNCTION g6_authenticate_open_api_key(text) IS
  'G6-02: app_auth 最小权限开放接口密钥 SHA-256 校验，仅命中未吊销密钥时返回对应 tenant_id 与授权 scopes';

REVOKE ALL ON FUNCTION g6_authenticate_open_api_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION g6_authenticate_open_api_key(text) TO app_auth;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION g6_authenticate_open_api_key(text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
