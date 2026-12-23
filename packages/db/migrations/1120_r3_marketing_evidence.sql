-- =====================================================================
-- 1120_r3_marketing_evidence.sql · Track 4 (F5 / F6 / F8) 发布、留资、激活都以已确认事实和线上版本为依据
-- 1. social_interaction: 记下命中的分流规则（每日上限按它计数）；修正询盘删除时的外键动作；
-- 2. content_hub_article / content_article_fact: 审核时引用的事实快照、内容哈希、站点页面与发布版本；
-- 3. marketing_campaign: 类型与目标不再有默认值；落地页与激活时的线上版本；
-- 4. 清掉历史行里没有依据的“已核验 / 已发布 / 已回复 / 投放中”。
-- =====================================================================

-- 1. F5
ALTER TABLE social_interaction
  ADD COLUMN matched_rule_id uuid,
  ADD CONSTRAINT social_interaction_matched_rule_fk
    FOREIGN KEY (tenant_id, matched_rule_id) REFERENCES social_interaction_rule (tenant_id, id) ON DELETE SET NULL (matched_rule_id),
  -- 原外键的 SET NULL 会连 tenant_id 一起置空，删除被转成询盘的记录必然失败
  DROP CONSTRAINT social_interaction_tenant_id_converted_inquiry_id_fkey,
  ADD CONSTRAINT social_interaction_converted_inquiry_fk
    FOREIGN KEY (tenant_id, converted_inquiry_id) REFERENCES inquiry (tenant_id, id) ON DELETE SET NULL (converted_inquiry_id);
CREATE INDEX social_interaction_by_matched_rule ON social_interaction (tenant_id, matched_rule_id, received_at) WHERE matched_rule_id IS NOT NULL;
COMMENT ON COLUMN social_interaction.matched_rule_id IS 'F5-04 入库时生效的分流规则；daily_cap 按它在 UTC 当天的条数计算';

-- 2. F6
ALTER TABLE content_hub_article
  ADD COLUMN content_sha256          text CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN reviewed_content_sha256 text CHECK (reviewed_content_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN site_page_id            uuid,
  ADD COLUMN published_release_id    uuid,
  ADD CONSTRAINT content_hub_article_site_page_fk
    FOREIGN KEY (tenant_id, site_page_id) REFERENCES page (tenant_id, id) ON DELETE SET NULL (site_page_id),
  ADD CONSTRAINT content_hub_article_release_fk
    FOREIGN KEY (tenant_id, published_release_id) REFERENCES site_release (tenant_id, id);
CREATE UNIQUE INDEX content_hub_article_same_content_uq ON content_hub_article (tenant_id, content_sha256) WHERE content_sha256 IS NOT NULL;
COMMENT ON COLUMN content_hub_article.content_sha256 IS 'F6-04 体裁、语言、标题、摘要、正文与门禁开关的哈希；同一内容重复保存只留一行';
COMMENT ON COLUMN content_hub_article.reviewed_content_sha256 IS 'F6-02 事实审核时的内容哈希';
COMMENT ON COLUMN content_hub_article.site_page_id IS 'F6-03 审核通过后生成的站点页面（/resources/<slug>）；随整站发布上线';
COMMENT ON COLUMN content_hub_article.published_release_id IS 'F6-03 标为已发布时包含这篇内容的线上版本';

CREATE TABLE content_article_fact (
  tenant_id         uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  article_id        uuid NOT NULL,
  fact_id           uuid NOT NULL,
  attribute_key     text NOT NULL,
  value_snapshot    jsonb NOT NULL,
  unit              text,
  fact_confirmed_at timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, article_id, fact_id),
  FOREIGN KEY (tenant_id, article_id) REFERENCES content_hub_article (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, fact_id) REFERENCES fact (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX content_article_fact_by_fact ON content_article_fact (tenant_id, fact_id);
SELECT app_secure_tenant_table('content_article_fact');
COMMENT ON TABLE content_article_fact IS 'F6-02 文章审核时引用的已确认事实及当时的值';
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('content_article_fact', 'TENANT', 'F6', false, false, 'F6 文章审核引用的已确认事实快照');

ALTER TABLE content_gated_lead_capture
  DROP CONSTRAINT content_gated_lead_capture_tenant_id_release_id_fkey,
  ADD CONSTRAINT content_gated_lead_capture_release_fk
    FOREIGN KEY (tenant_id, release_id) REFERENCES site_release (tenant_id, id) ON DELETE SET NULL (release_id);

-- 3. F8
ALTER TABLE marketing_campaign
  ALTER COLUMN campaign_type DROP DEFAULT,
  ALTER COLUMN campaign_type DROP NOT NULL,
  ALTER COLUMN objective DROP DEFAULT,
  ALTER COLUMN objective DROP NOT NULL,
  ADD COLUMN landing_page_id      uuid,
  ADD COLUMN activated_release_id uuid,
  ADD CONSTRAINT marketing_campaign_landing_page_fk
    FOREIGN KEY (tenant_id, landing_page_id) REFERENCES page (tenant_id, id) ON DELETE SET NULL (landing_page_id),
  ADD CONSTRAINT marketing_campaign_release_fk
    FOREIGN KEY (tenant_id, activated_release_id) REFERENCES site_release (tenant_id, id);
COMMENT ON COLUMN marketing_campaign.landing_page_id IS 'F8-02 活动的站点落地页（/lp/<landing_slug>）；随整站发布上线';
COMMENT ON COLUMN marketing_campaign.activated_release_id IS 'F8-02 激活时包含落地页的线上版本';

-- 4. 历史行（切换至 app_platform 以通过 FORCE RLS）
-- schema_migration 只有属主能读，先取出 1100 的执行时间再切换角色
CREATE TEMP TABLE m1100_applied ON COMMIT DROP AS
  SELECT applied_at FROM schema_migration WHERE name = '1100_r3_marketing_receipts.sql';
GRANT SELECT ON m1100_applied TO app_platform;
SET LOCAL ROLE app_platform;
UPDATE social_interaction SET status = 'DRAFTED' WHERE status = 'REPLIED' AND delivery_receipt_ref IS NULL;
UPDATE social_interaction
   SET ai_reply_draft = 'Thank you for reaching out! Could you share your target quantity, required specifications and destination port so our team can prepare a reply?'
 WHERE status IN ('UNREAD', 'DRAFTED')
   AND ai_reply_draft LIKE '%All photometric specs are verified in our Fact Ledger%';
UPDATE content_hub_article
   SET status = CASE WHEN status = 'PUBLISHED' THEN 'DRAFT' ELSE status END,
       fact_verified = false, fact_verified_at = NULL, fact_verified_by = NULL, published_at = NULL
 WHERE fact_verified OR status = 'PUBLISHED';
UPDATE marketing_campaign SET status = 'DRAFT' WHERE status = 'ACTIVE';
-- 1100 给当时已有的行统一填了 PAID_SEARCH / RFQ_LEAD_GEN，商户从没选过
UPDATE marketing_campaign SET campaign_type = NULL, objective = NULL
 WHERE created_at < (SELECT applied_at FROM m1100_applied);
RESET ROLE;

ALTER TABLE content_hub_article
  ADD CONSTRAINT content_hub_article_verified_has_evidence
    CHECK (NOT fact_verified OR (reviewed_content_sha256 IS NOT NULL AND fact_verified_at IS NOT NULL AND fact_verified_by IS NOT NULL)),
  ADD CONSTRAINT content_hub_article_published_has_release
    CHECK (status <> 'PUBLISHED' OR (fact_verified AND published_release_id IS NOT NULL AND published_at IS NOT NULL));
ALTER TABLE marketing_campaign
  ADD CONSTRAINT marketing_campaign_active_is_complete
    CHECK (status <> 'ACTIVE' OR (campaign_type IS NOT NULL AND objective IS NOT NULL AND start_date IS NOT NULL
                                  AND end_date IS NOT NULL AND activated_release_id IS NOT NULL));
