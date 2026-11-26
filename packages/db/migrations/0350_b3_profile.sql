-- =====================================================================
-- 0350_b3_profile.sql · B3 企业与品牌档案
-- 模块卡“数据”：company_profile、brand、brand_voice；数值类字段同步为事实。
--
--   * company_profile  加各语言的法定名称与简称、注册与工厂地址（B3-01）、贸易条款（B3-02）、
--                      联系方式与“每项是否公开”（B3-03）、公司故事与商户确认（B3-07）。
--                      成立年份、企业类型、员工规模、厂房面积、产线数、年产能、主要市场、常规交期、起订量这些
--                      要对外说的数和声明，是主体为 COMPANY 的事实（B2），不在这里重复存。
--   * brand            标志的浅色、深色版本与网站图标是标志素材的派生文件（asset_rendition 的 LOGO_LIGHT、LOGO_DARK、FAVICON，
--                      B3-04）；品牌色与字体在 design_tokens（B3-05）。tone 由 brand_voice.preset 取代，保留不删（方案 J4）。
--   * brand_voice      品牌语气（B3-06）：预设（专业、亲和、技术型……）加商户自己的禁用词、必用词（按语言）。
--                      R1 一个租户一个品牌（多品牌 B3-09 在 R3），所以一个租户一行。
-- 工厂与团队图库（B3-08）是素材的分组：asset.gallery_group（0320）。
-- =====================================================================

-- 贸易条款：键限定；常用贸易术语取 Incoterms 2020 的十一个
CREATE FUNCTION b_trade_terms_ok(m jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF m IS NULL THEN
    RETURN true;
  END IF;
  IF jsonb_typeof(m) <> 'object' THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(m) AS k
             WHERE k NOT IN ('incoterms', 'ports', 'payment_methods', 'sample_policy', 'warranty', 'after_sales')) THEN
    RETURN false;
  END IF;
  IF m ? 'incoterms' THEN
    IF jsonb_typeof(m -> 'incoterms') <> 'array' THEN RETURN false; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(m -> 'incoterms') AS e
               WHERE jsonb_typeof(e) <> 'string'
                  OR (e #>> '{}') NOT IN ('EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS', 'FOB', 'CFR', 'CIF')) THEN
      RETURN false;
    END IF;
  END IF;
  IF m ? 'ports' AND jsonb_typeof(m -> 'ports') <> 'array' THEN RETURN false; END IF;
  IF m ? 'payment_methods' AND jsonb_typeof(m -> 'payment_methods') <> 'array' THEN RETURN false; END IF;
  RETURN true;
END $$;

-- 联系方式：{"email":{"value":"…","public":true}, "phone":…, "whatsapp":…, "wechat":…, "address":…}
CREATE FUNCTION b_contacts_ok(m jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  e record;
  v text;
BEGIN
  IF m IS NULL THEN
    RETURN true;
  END IF;
  IF jsonb_typeof(m) <> 'object' THEN
    RETURN false;
  END IF;
  FOR e IN SELECT key, value FROM jsonb_each(m) LOOP
    IF e.key NOT IN ('email', 'phone', 'whatsapp', 'wechat', 'address') THEN RETURN false; END IF;
    -- 缺了键时 jsonb_typeof 是空值，用 IS DISTINCT FROM 才判得出“不合格”
    IF jsonb_typeof(e.value) IS DISTINCT FROM 'object' OR jsonb_typeof(e.value -> 'value') IS DISTINCT FROM 'string'
       OR jsonb_typeof(e.value -> 'public') IS DISTINCT FROM 'boolean' THEN
      RETURN false;
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(e.value) AS k WHERE k NOT IN ('value', 'public')) THEN RETURN false; END IF;
    v := e.value ->> 'value';
    IF btrim(v) = '' THEN RETURN false; END IF;
    IF e.key IN ('phone', 'whatsapp') AND v !~ '^\+[0-9]{6,15}$' THEN RETURN false; END IF;
    IF e.key = 'email' AND (v <> lower(v) OR v !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$') THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END $$;

-- 按语言的词表：{"en": ["cheap", …], "vi": […]}
CREATE FUNCTION b_term_lists_ok(m jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  e record;
BEGIN
  IF m IS NULL THEN
    RETURN true;
  END IF;
  IF jsonb_typeof(m) <> 'object' THEN
    RETURN false;
  END IF;
  FOR e IN SELECT key, value FROM jsonb_each(m) LOOP
    IF NOT (e.key = ANY (ARRAY['en','zh-CN','zh-TW','es','de','fr','pt','ar','ru','ja','vi','id','ms','th','ko'])) THEN RETURN false; END IF;
    IF jsonb_typeof(e.value) <> 'array' OR jsonb_array_length(e.value) > 500 THEN RETURN false; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(e.value) AS t
               WHERE jsonb_typeof(t) <> 'string' OR btrim(t #>> '{}') = '' OR length(t #>> '{}') > 100) THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END $$;

-- ---------------------------------------------------------------------
-- 1. company_profile
-- ---------------------------------------------------------------------
ALTER TABLE company_profile
  ADD COLUMN legal_names        jsonb NOT NULL DEFAULT '{}'
    CHECK (b_locale_map_ok(legal_names, ARRAY['en','zh-CN','zh-TW','es','de','fr','pt','ar','ru','ja','vi','id','ms','th','ko'])),
  ADD COLUMN short_names        jsonb NOT NULL DEFAULT '{}'
    CHECK (b_locale_map_ok(short_names, ARRAY['en','zh-CN','zh-TW','es','de','fr','pt','ar','ru','ja','vi','id','ms','th','ko'])),
  ADD COLUMN registered_address text,
  ADD COLUMN factory_address    text,
  ADD COLUMN trade_terms        jsonb NOT NULL DEFAULT '{}' CHECK (b_trade_terms_ok(trade_terms)),
  ADD COLUMN contacts           jsonb NOT NULL DEFAULT '{}' CHECK (b_contacts_ok(contacts)),
  ADD COLUMN story              jsonb NOT NULL DEFAULT '{}'
    CHECK (b_locale_map_ok(story, ARRAY['en','zh-CN','zh-TW','es','de','fr','pt','ar','ru','ja','vi','id','ms','th','ko'])),
  ADD COLUMN story_confirmed_by uuid REFERENCES user_account(id),
  ADD COLUMN story_confirmed_at timestamptz;
ALTER TABLE company_profile
  ADD CONSTRAINT company_profile_story_confirmed_pair CHECK ((story_confirmed_by IS NULL) = (story_confirmed_at IS NULL)),
  ADD CONSTRAINT company_profile_story_confirmed_needs_story CHECK (story_confirmed_at IS NULL OR story <> '{}'::jsonb);

COMMENT ON TABLE company_profile IS 'B3 公司档案：各语言名称、地址、贸易条款、联系方式（每项可选是否公开）、公司故事。成立年份、企业类型、员工规模、厂房面积、产线数、年产能、主要市场、常规交期、起订量等对外的数与声明是主体为 COMPANY 的事实（B2），档案改了同步成新的候选事实；引用它们的页面据 fact_usage 进入“待同步”清单（B3 验收）';
COMMENT ON COLUMN company_profile.legal_names IS 'B3-01 各语言的法定名称：{"en":"…","vi":"…"}。tenant.legal_name 是注册地的法定名称';
COMMENT ON COLUMN company_profile.short_names IS 'B3-01 各语言的简称';
COMMENT ON COLUMN company_profile.registered_address IS 'B3-01 注册地址';
COMMENT ON COLUMN company_profile.factory_address IS 'B3-01 工厂地址';
COMMENT ON COLUMN company_profile.trade_terms IS 'B3-02 贸易条款：incoterms 常用贸易术语（Incoterms 2020）、ports 港口、payment_methods 付款方式、sample_policy 样品政策、warranty 质保、after_sales 售后。常规交期与起订量是事实';
COMMENT ON COLUMN company_profile.contacts IS 'PII：B3-03 联系方式，每项 {"value":…,"public":true|false}，项目限 email、phone、whatsapp（E.164）、wechat、address；只有 public 为真的才能用于公开内容。清理依据：随租户删除（共用规范 5.5“已终止租户的全部数据：下线后 90 天”），商户随时可改可删';
COMMENT ON COLUMN company_profile.story IS 'B3-07 公司故事，各语言：只用已确认的事实起草，商户修改后确认';
COMMENT ON COLUMN company_profile.story_confirmed_by IS 'B3-07 确认公司故事的商户成员；商户角色下只能是当前登录用户本人。故事改了要重新确认';

-- 公司故事确认后被改动，要在同一次更新里重新确认（或把确认清空）
CREATE FUNCTION trg_company_profile_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.story_confirmed_at IS NOT NULL AND NEW.story IS DISTINCT FROM OLD.story
     AND NEW.story_confirmed_at IS NOT DISTINCT FROM OLD.story_confirmed_at THEN
    RAISE EXCEPTION '公司故事已经确认过，改动后要重新确认' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER company_profile_guard BEFORE UPDATE ON company_profile
  FOR EACH ROW EXECUTE FUNCTION trg_company_profile_guard();
CREATE TRIGGER company_profile_session_user BEFORE INSERT OR UPDATE ON company_profile
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('story_confirmed_by');
CREATE TRIGGER company_profile_touch BEFORE UPDATE ON company_profile
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 2. brand
-- ---------------------------------------------------------------------
COMMENT ON TABLE brand IS 'B3 品牌：标志（浅色、深色版本与网站图标是它的派生文件，B3-04）、品牌色与字体（design_tokens，B3-05；字体只能从自托管的开源字体里选，对比度由程序检查）。R1 一个租户一个品牌';
COMMENT ON COLUMN brand.tone IS '已由 brand_voice.preset 取代，保留不删（方案 J4：先加新结构、迁数据，最后删旧结构）';
COMMENT ON COLUMN brand.design_tokens IS 'B3-05 品牌色与字体，结构同 packages/sitespec 的 themeOverridesSchema';
CREATE TRIGGER brand_touch BEFORE UPDATE ON brand
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 3. brand_voice
-- ---------------------------------------------------------------------
CREATE TABLE brand_voice (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL UNIQUE REFERENCES tenant(id) ON DELETE CASCADE,
  preset         text NOT NULL DEFAULT 'PROFESSIONAL' CHECK (preset IN ('PROFESSIONAL', 'FRIENDLY', 'TECHNICAL', 'PREMIUM', 'INDUSTRIAL')),
  banned_terms   jsonb NOT NULL DEFAULT '{}' CHECK (b_term_lists_ok(banned_terms)),
  required_terms jsonb NOT NULL DEFAULT '{}' CHECK (b_term_lists_ok(required_terms)),
  guidance       text,
  updated_by     uuid REFERENCES user_account(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
COMMENT ON TABLE brand_voice IS 'B3 品牌语气（B3-06）：预设加商户自己的禁用词、必用词。文案生成（B4-07、C2）与社媒（F2）按它写，程序检查禁用词与必用词。R1 一个租户一行（多品牌 B3-09 在 R3）';
COMMENT ON COLUMN brand_voice.preset IS 'B3-06 预设：PROFESSIONAL 专业、FRIENDLY 亲和、TECHNICAL 技术型；PREMIUM 高端、INDUSTRIAL 工业风沿用基线 brand.tone 的两个取值';
COMMENT ON COLUMN brand_voice.banned_terms IS 'B3-06 禁用词，按语言：{"en":["cheapest"],"vi":[…]}';
COMMENT ON COLUMN brand_voice.required_terms IS 'B3-06 必用词，按语言';
COMMENT ON COLUMN brand_voice.updated_by IS '最后修改的商户成员；商户角色下只能是当前登录用户本人';
SELECT app_secure_tenant_table('brand_voice');
CREATE TRIGGER brand_voice_session_user BEFORE INSERT OR UPDATE ON brand_voice
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('updated_by');
CREATE TRIGGER brand_voice_touch BEFORE UPDATE ON brand_voice
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('brand_voice', 'TENANT', 'B3', false, false, '品牌语气；一个租户一行');
UPDATE table_registry SET note = 'B3 公司档案；联系方式含个人数据（0350）' WHERE table_name = 'company_profile';
UPDATE table_registry SET note = 'B3 品牌；tone 由 brand_voice 取代（0350）' WHERE table_name = 'brand';
