-- =====================================================================
-- 1172_track4_f6_f8_kb_publish_campaigns.sql · Track 4 (F6 内容中心 & F8 营销活动与落地页) 全链路升级
-- 1. F6-01: 扩展 content_hub_article.content_kind 支持五种规范体裁（应用指南/选型知识/认证解读/工厂动态/展会预告）并向后兼容旧体裁；
-- 2. F6-02: 新增 content_article_kb_citation 存储平台维护行业知识库引用与标准出处快照；
-- 3. F6-03 & F6-05: 新增 content_hub_policy（默认一键确认、每月上限默认 4 篇、常设授权；全自动须满前 4 篇人工确认预热）；
-- 4. F6-04: 新增 shingles / uniqueness_similarity 与受控跨站独特性比对函数 f6_cross_site_max_similarity（零跨租户数据泄露，R-037 合规）；
-- 5. F6-06: 新增 content_article_social_post 存储长文拆解的多平台社媒帖子草稿；
-- 6. F8-01 & F8-02: 扩展 marketing_campaign.campaign_type 支持新品/展会/促销，新增目标询盘数、落地页模板标识与协同社媒素材包。
-- =====================================================================

-- 1. F6-01 / F6-03 / F6-04 / F6-05: content_hub_article 扩展
DO $$
DECLARE
  con_name text;
BEGIN
  FOR con_name IN
    SELECT c.conname
      FROM pg_constraint c
     WHERE c.conrelid = 'content_hub_article'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%TECHNICAL_ARTICLE%'
  LOOP
    EXECUTE format('ALTER TABLE content_hub_article DROP CONSTRAINT %I', con_name);
  END LOOP;
END $$;

ALTER TABLE content_hub_article
  ADD CONSTRAINT content_hub_article_content_kind_v2_check
    CHECK (content_kind IN (
      'APPLICATION_GUIDE',
      'SELECTION_GUIDE',
      'CERTIFICATION_GUIDE',
      'FACTORY_NEWS',
      'TRADE_SHOW_PREVIEW',
      'TECHNICAL_ARTICLE',
      'APPLICATION_NOTE',
      'CASE_STUDY',
      'WHITEPAPER',
      'FAQ_CLUSTER'
    )),
  ADD COLUMN IF NOT EXISTS shingles                    text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS uniqueness_similarity       int CHECK (uniqueness_similarity IS NULL OR (uniqueness_similarity >= 0 AND uniqueness_similarity <= 100)),
  ADD COLUMN IF NOT EXISTS publish_trigger             text NOT NULL DEFAULT 'MANUAL_CONFIRM' CHECK (publish_trigger IN ('MANUAL_CONFIRM', 'FULL_AUTO')),
  ADD COLUMN IF NOT EXISTS auto_publish_blocked_reason text CHECK (auto_publish_blocked_reason IS NULL OR char_length(auto_publish_blocked_reason) <= 120);

COMMENT ON COLUMN content_hub_article.shingles IS 'F6-04 归一化词与 3-gram 特征集合，用于平台跨站独特性比对（防只换关键词批量页）';
COMMENT ON COLUMN content_hub_article.uniqueness_similarity IS 'F6-04 与平台内其他站点文章的最大 Jaccard 相似度（0..100）';
COMMENT ON COLUMN content_hub_article.publish_trigger IS 'F6-03/F6-05 发布触发方式：MANUAL_CONFIRM（人工确认）或 FULL_AUTO（满足前 4 篇确认与授权后自动发布）';
COMMENT ON COLUMN content_hub_article.auto_publish_blocked_reason IS 'F6-05 全自动模式下暂留草稿的原因码（如预热未满 4 篇、未开常设授权、独特性未过或达月上限）';

-- 2. F6-02: 平台行业知识库引用与标准出处快照表
CREATE TABLE content_article_kb_citation (
  tenant_id      uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  article_id     uuid NOT NULL,
  kb_entry_id    text NOT NULL CHECK (char_length(kb_entry_id) BETWEEN 2 AND 120),
  standard_code  text NOT NULL CHECK (char_length(standard_code) BETWEEN 2 AND 120),
  source_org     text NOT NULL CHECK (char_length(source_org) BETWEEN 2 AND 200),
  source_title   text NOT NULL CHECK (char_length(source_title) BETWEEN 2 AND 300),
  claim_snapshot text NOT NULL CHECK (char_length(claim_snapshot) BETWEEN 2 AND 2000),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, article_id, kb_entry_id),
  FOREIGN KEY (tenant_id, article_id) REFERENCES content_hub_article (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX content_article_kb_citation_by_article ON content_article_kb_citation (tenant_id, article_id);
SELECT app_secure_tenant_table('content_article_kb_citation');
COMMENT ON TABLE content_article_kb_citation IS 'F6-02 文章引用的平台维护行业知识库条目及权威标准出处快照';

-- 3. F6-03 & F6-05: 内容中心发布策略（一键确认默认预选、每月上限默认 4 篇、全自动常设授权）
CREATE TABLE content_hub_policy (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL UNIQUE REFERENCES tenant(id) ON DELETE CASCADE,
  publish_mode          text NOT NULL DEFAULT 'ONE_CLICK_CONFIRM' CHECK (publish_mode IN ('ONE_CLICK_CONFIRM', 'FULL_AUTO')),
  monthly_cap           int NOT NULL DEFAULT 4 CHECK (monthly_cap BETWEEN 1 AND 20),
  standing_grant_active boolean NOT NULL DEFAULT false,
  updated_by            uuid REFERENCES user_account(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
SELECT app_secure_tenant_table('content_hub_policy');
COMMENT ON TABLE content_hub_policy IS 'F6-03/F6-05 商户内容中心发布方式（默认 ONE_CLICK_CONFIRM 一键确认，可选 FULL_AUTO 全自动）、每月发布上限（默认 4 篇）与常设授权';

-- 4. F6-04: 跨站独特性最大相似度受控计算函数（只返回 0..100 整数，绝不返回其他租户任何字段）
CREATE OR REPLACE FUNCTION f6_cross_site_max_similarity(
  p_tenant_id uuid,
  p_shingles  text[]
)
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_mine   text[];
  v_max    int := 0;
BEGIN
  IF v_tenant IS NULL OR p_tenant_id IS NULL OR p_tenant_id IS DISTINCT FROM v_tenant THEN
    RAISE EXCEPTION 'tenant context mismatch for cross-site uniqueness check' USING ERRCODE = '42501';
  END IF;

  IF p_shingles IS NULL OR cardinality(p_shingles) = 0 THEN
    RETURN 0;
  END IF;

  SELECT COALESCE(array_agg(DISTINCT s), '{}'::text[])
    INTO v_mine
    FROM unnest(p_shingles) AS s
   WHERE s IS NOT NULL AND btrim(s) <> '';

  IF cardinality(v_mine) = 0 THEN
    RETURN 0;
  END IF;

  SELECT COALESCE(MAX(
    LEAST(100, GREATEST(0, round(
      (
        (SELECT count(*) FROM (SELECT unnest(v_mine) INTERSECT SELECT unnest(a.shingles)) AS inter)::numeric
        * 100.0
      ) / GREATEST(
        (SELECT count(*) FROM (SELECT unnest(v_mine) UNION SELECT unnest(a.shingles)) AS uni),
        1
      )
    )::int))
  ), 0)
    INTO v_max
    FROM content_hub_article a
   WHERE a.tenant_id <> v_tenant
     AND (a.status = 'PUBLISHED' OR a.fact_verified = true)
     AND cardinality(a.shingles) > 0;

  RETURN v_max;
END;
$$;

COMMENT ON FUNCTION f6_cross_site_max_similarity(uuid, text[]) IS
  'F6-04 跨站文章独特性比对：计算当前租户候选文章特征与平台其他站点已核验/已发布文章的最大 Jaccard 相似度（0..100），不泄露任何跨租户内容（R-037 合规）';

REVOKE ALL ON FUNCTION f6_cross_site_max_similarity(uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION f6_cross_site_max_similarity(uuid, text[]) TO app_user;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION f6_cross_site_max_similarity(uuid, text[]) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;

-- 5. F6-06: 文章拆解为多平台社媒帖子草稿表
CREATE TABLE content_article_social_post (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  article_id uuid NOT NULL,
  platform   text NOT NULL CHECK (platform IN ('LINKEDIN', 'FACEBOOK', 'X', 'INSTAGRAM')),
  post_copy  text NOT NULL CHECK (btrim(post_copy) <> '' AND char_length(post_copy) <= 5000),
  status     text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'QUEUED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, article_id, platform),
  FOREIGN KEY (tenant_id, article_id) REFERENCES content_hub_article (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX content_article_social_post_by_article ON content_article_social_post (tenant_id, article_id, created_at);
SELECT app_secure_tenant_table('content_article_social_post');
COMMENT ON TABLE content_article_social_post IS 'F6-06 长文复用拆解出的各社媒平台帖子草稿（LinkedIn / Facebook / X 等）';

-- 6. F8-01 & F8-02: marketing_campaign 扩展（新品/展会/促销类型、目标询盘、落地页模板与社媒素材包）
DO $$
DECLARE
  con_name text;
BEGIN
  FOR con_name IN
    SELECT c.conname
      FROM pg_constraint c
     WHERE c.conrelid = 'marketing_campaign'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%PAID_SEARCH%'
  LOOP
    EXECUTE format('ALTER TABLE marketing_campaign DROP CONSTRAINT %I', con_name);
  END LOOP;
END $$;

ALTER TABLE marketing_campaign
  ADD CONSTRAINT marketing_campaign_campaign_type_v2_check
    CHECK (campaign_type IN (
      'NEW_PRODUCT',
      'TRADE_SHOW',
      'PROMOTION',
      'PAID_SEARCH',
      'PAID_SOCIAL',
      'TRADE_DIRECTORY',
      'EMAIL_NURTURE',
      'EVENT_PROMO'
    )),
  ADD COLUMN IF NOT EXISTS target_inquiries int NOT NULL DEFAULT 10 CHECK (target_inquiries >= 0),
  ADD COLUMN IF NOT EXISTS template_key     text NOT NULL DEFAULT 'PRODUCT_LAUNCH'
    CHECK (template_key IN ('PRODUCT_LAUNCH', 'TRADE_SHOW_BOOTH', 'SEASONAL_PROMO')),
  ADD COLUMN IF NOT EXISTS social_bundle    jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(social_bundle) = 'array');

COMMENT ON COLUMN marketing_campaign.target_inquiries IS 'F8-01 活动设定的目标询盘数量';
COMMENT ON COLUMN marketing_campaign.template_key IS 'F8-02 活动素材包选用的专属落地页模板（PRODUCT_LAUNCH / TRADE_SHOW_BOOTH / SEASONAL_PROMO）';
COMMENT ON COLUMN marketing_campaign.social_bundle IS 'F8-02 活动素材包生成的协同社媒帖子组（含统一 UTM 追踪链接）';

-- 7. table_registry 登记新表
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('content_article_kb_citation', 'TENANT', 'F6', false, false, 'F6 文章引用的平台行业知识库条目与权威出处快照'),
  ('content_hub_policy', 'TENANT', 'F6', false, false, 'F6 内容中心发布方式（一键确认/全自动）、每月上限与常设授权配置'),
  ('content_article_social_post', 'TENANT', 'F6', false, false, 'F6 长文复用拆解的多平台社媒帖子草稿')
ON CONFLICT (table_name) DO NOTHING;
