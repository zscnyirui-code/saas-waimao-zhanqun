-- =====================================================================
-- 1100_r3_marketing_receipts.sql · Track 4 (F5 / F6 / F8) 真实状态与幂等留资门禁加固
-- 1. social_interaction: 区分 APPROVED（人工已批准待渠道投递，外发未开）与 REPLIED（具备真实投递回执）；
-- 2. content_hub_article: 初次保存强制默认 fact_verified=false / status='DRAFT' / published_at=NULL；
-- 3. content_gated_lead_capture: 门禁技术资料留资去重与站点发布版本（site_release）关联表；
-- 4. marketing_campaign: 持久化 campaign_type 与 objective，默认 status='DRAFT'。
-- =====================================================================

DO $$
DECLARE
  con_name text;
BEGIN
  FOR con_name IN
    SELECT c.conname
      FROM pg_constraint c
     WHERE c.conrelid = 'social_interaction'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%UNREAD%'
  LOOP
    EXECUTE format('ALTER TABLE social_interaction DROP CONSTRAINT %I', con_name);
  END LOOP;
END $$;

ALTER TABLE social_interaction
  ADD COLUMN IF NOT EXISTS approved_at          timestamptz,
  ADD COLUMN IF NOT EXISTS approved_by          uuid REFERENCES user_account(id),
  ADD COLUMN IF NOT EXISTS delivery_receipt_ref text,
  ADD COLUMN IF NOT EXISTS delivered_at         timestamptz;

ALTER TABLE social_interaction
  ADD CONSTRAINT social_interaction_status_v2_check
  CHECK (status IN ('UNREAD', 'DRAFTED', 'APPROVED', 'REPLIED', 'CONVERTED_INQUIRY', 'HIDDEN'));

ALTER TABLE content_hub_article
  ALTER COLUMN fact_verified SET DEFAULT false,
  ADD COLUMN IF NOT EXISTS fact_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS fact_verified_by uuid REFERENCES user_account(id);

CREATE TABLE IF NOT EXISTS content_gated_lead_capture (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  article_id       uuid NOT NULL,
  release_id       uuid,
  buyer_email_norm text NOT NULL CHECK (buyer_email_norm ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' AND char_length(buyer_email_norm) <= 320),
  inquiry_id       uuid NOT NULL,
  captured_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, article_id, buyer_email_norm),
  FOREIGN KEY (tenant_id, article_id) REFERENCES content_hub_article (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, inquiry_id) REFERENCES inquiry (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, release_id) REFERENCES site_release (tenant_id, id) ON DELETE SET NULL
);

SELECT app_secure_tenant_table('content_gated_lead_capture');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note)
VALUES ('content_gated_lead_capture', 'TENANT', 'F6', false, false, 'F6 门禁技术资料留资去重、买家询盘与站点发布版本关联记录')
ON CONFLICT (table_name) DO NOTHING;

ALTER TABLE marketing_campaign
  ALTER COLUMN status SET DEFAULT 'DRAFT',
  ADD COLUMN IF NOT EXISTS campaign_type text NOT NULL DEFAULT 'PAID_SEARCH'
    CHECK (campaign_type IN ('PAID_SEARCH', 'PAID_SOCIAL', 'TRADE_DIRECTORY', 'EMAIL_NURTURE', 'EVENT_PROMO')),
  ADD COLUMN IF NOT EXISTS objective     text NOT NULL DEFAULT 'RFQ_LEAD_GEN'
    CHECK (objective IN ('RFQ_LEAD_GEN', 'SAMPLE_REQUEST', 'WHITEPAPER_DOWNLOAD', 'CATALOG_INQUIRY'));
