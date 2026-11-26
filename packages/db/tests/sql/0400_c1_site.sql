-- =====================================================================
-- 0400_c1_site.sql 的断言：站点设置的结构与一致性、商户对 site 的列级写权限、
-- 主题与组件登记（平台表，商户只读）、废弃的 site_spec_version 仍可读写，以及跨租户读写。
-- （站点语言数的规则在 0400_baseline_site_locales.sql 里。）
-- 任何一条不满足都以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','pump-vn','Pump VN Co., Ltd.','越南水泵厂','VN','machinery','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','furniture-my','Furniture MY Sdn Bhd','马来西亚家具厂','MY','furniture','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@pump.example','A 老板'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@furniture.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO site (id, tenant_id) VALUES
 ('bbbbbbbb-3333-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002');
-- 平台维护的目录：一套主题、一个区块
INSERT INTO theme (key, version, industry, definition) VALUES
 ('lighting-studio', 1, 'lighting',
  '{"id":"lighting-studio","version":1,"industry":"lighting","name":{"zh-CN":"灯光工作室","en":"Studio"},"tokens":{},"layout":{"header":"classic","hero":"full-bleed","productCard":"image-top","footer":"columns"},"blockVariants":{}}');
INSERT INTO component_registry (block_type, version, block_group, label_zh, label_en, props_schema, defaults, slots, requires, inquiry_entry) VALUES
 ('InquiryForm', 1, 'conversion', '询价表单', 'Inquiry form', '{"type":"object"}', '{}', '{}', '{}', true);
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';

-- ---------- 1. 商户建站：只能写资料列 ----------
INSERT INTO site (id, tenant_id, default_locale, locales) VALUES
 ('aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','en', ARRAY['en','zh-CN','zh-TW']);
DO $$ BEGIN
  IF (SELECT status FROM site WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001') <> 'DRAFT' THEN
    RAISE EXCEPTION 'new site is not DRAFT' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 站点状态不归商户写
    INSERT INTO site (tenant_id, status) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','LIVE');
    RAISE EXCEPTION 'merchant inserted site status' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- SUSPENDED 是平台的处置，商户不能自己解除或设置
    UPDATE site SET status = 'SUSPENDED' WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
    RAISE EXCEPTION 'merchant updated site status' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 当前版本指针只由发布流程切换
    UPDATE site SET current_release_id = NULL WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
    RAISE EXCEPTION 'merchant updated current_release_id' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1: 商户能建站、改语言；站点状态和版本指针不能写';
END $$;

-- ---------- 2. 站点设置的结构与一致性 ----------
UPDATE site SET settings = '{"schemaVersion":1,"theme":{"id":"lighting-studio"},"defaultLocale":"en","locales":["en","zh-CN","zh-TW"]}'
 WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT settings ->> 'defaultLocale' FROM site WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001') <> 'en' THEN
    RAISE EXCEPTION 'settings not stored' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 结构版本不对
    UPDATE site SET settings = jsonb_set(settings, '{schemaVersion}', '2') WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
    RAISE EXCEPTION 'wrong schemaVersion accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 没选主题
    UPDATE site SET settings = settings - 'theme' WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
    RAISE EXCEPTION 'settings without theme accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 主题写成了数组
    UPDATE site SET settings = jsonb_set(settings, '{theme}', '["lighting-studio"]') WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
    RAISE EXCEPTION 'theme as array accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 设置里的语言和 site.locales 不一致
    UPDATE site SET settings = jsonb_set(settings, '{locales}', '["en","zh-CN"]') WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
    RAISE EXCEPTION 'settings locales differ from site.locales' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 设置里的默认语言和 site.default_locale 不一致
    UPDATE site SET settings = jsonb_set(settings, '{defaultLocale}', '"zh-CN"') WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
    RAISE EXCEPTION 'settings defaultLocale differs' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不是对象
    UPDATE site SET settings = '[]' WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
    RAISE EXCEPTION 'settings array accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 语言列与设置一起改：合法
  UPDATE site SET locales = ARRAY['en','zh-CN'], settings = jsonb_set(settings, '{locales}', '["en","zh-CN"]')
   WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
  IF (SELECT settings -> 'locales' FROM site WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001') <> '["en","zh-CN"]'::jsonb THEN
    RAISE EXCEPTION 'locales and settings not updated together' USING ERRCODE='T0001'; END IF;
  -- 整个脚本在一个事务里，now() 不变，只能核对触发器挂上了
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'site'::regclass AND tgname = 'site_touch_updated_at' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'site.updated_at trigger missing' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2: 站点设置要有结构版本、主题，语言与 site 两列逐项一致；updated_at 有触发器维护';
END $$;

-- ---------- 3. 跨租户读写 ----------
DO $$
DECLARE n int;
BEGIN
  IF (SELECT count(*) FROM site) <> 1 THEN RAISE EXCEPTION 'site visible count wrong' USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM site WHERE id = 'bbbbbbbb-3333-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'cross-tenant site read' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO site (tenant_id) VALUES ('bbbbbbbb-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'cross-tenant site insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE site SET locales = ARRAY['en','vi'] WHERE id = 'bbbbbbbb-3333-0000-0000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'cross-tenant site update' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3: 别的租户的站点读不到、写不进';
END $$;

-- ---------- 4. 主题与组件登记：商户只读 ----------
DO $$ BEGIN
  IF (SELECT count(*) FROM theme) <> 1 OR (SELECT count(*) FROM component_registry) <> 1 THEN
    RAISE EXCEPTION 'merchant cannot read catalogs' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO theme (key, version, industry, definition) VALUES
     ('my-theme', 1, 'lighting', '{"id":"my-theme","version":1,"industry":"lighting","tokens":{},"layout":{}}');
    RAISE EXCEPTION 'merchant inserted theme' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE component_registry SET inquiry_entry = false;
    RAISE EXCEPTION 'merchant updated component_registry' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4: 主题与组件登记商户只读';
END $$;
RESET ROLE;

-- ---------- 5. 主题与组件登记的约束（平台写入） ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN  -- 同一主题同一版本只有一份
    INSERT INTO theme (key, version, industry, definition) VALUES
     ('lighting-studio', 1, 'lighting', '{"id":"lighting-studio","version":1,"industry":"lighting","tokens":{},"layout":{}}');
    RAISE EXCEPTION 'duplicate theme version' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 定义里的编号与本行不一致
    INSERT INTO theme (key, version, industry, definition) VALUES
     ('lighting-studio', 2, 'lighting', '{"id":"other","version":2,"industry":"lighting","tokens":{},"layout":{}}');
    RAISE EXCEPTION 'theme definition id mismatch' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 定义里的版本与本行不一致
    INSERT INTO theme (key, version, industry, definition) VALUES
     ('lighting-studio', 2, 'lighting', '{"id":"lighting-studio","version":3,"industry":"lighting","tokens":{},"layout":{}}');
    RAISE EXCEPTION 'theme definition version mismatch' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不认识的行业（取值与 INDUSTRIES 一致，小写）
    INSERT INTO theme (key, version, industry, definition) VALUES
     ('furniture-a', 1, 'FURNITURE', '{"id":"furniture-a","version":1,"industry":"FURNITURE","tokens":{},"layout":{}}');
    RAISE EXCEPTION 'unknown industry accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 缺版式
    INSERT INTO theme (key, version, industry, definition) VALUES
     ('lighting-plain', 1, 'lighting', '{"id":"lighting-plain","version":1,"industry":"lighting","tokens":{}}');
    RAISE EXCEPTION 'theme without layout accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO component_registry (block_type, version, block_group, label_zh, label_en, props_schema, defaults)
    VALUES ('InquiryForm', 1, 'conversion', '询价表单', 'Inquiry form', '{}', '{}');
    RAISE EXCEPTION 'duplicate block version' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 不认识的分组
    INSERT INTO component_registry (block_type, version, block_group, label_zh, label_en, props_schema, defaults)
    VALUES ('Hero', 1, 'HERO', '主视觉', 'Hero', '{}', '{}');
    RAISE EXCEPTION 'unknown block group accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 类型名不是大驼峰
    INSERT INTO component_registry (block_type, version, block_group, label_zh, label_en, props_schema, defaults)
    VALUES ('hero_banner', 1, 'hero', '主视觉', 'Hero', '{}', '{}');
    RAISE EXCEPTION 'non PascalCase block type accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不认识的前置条件
    INSERT INTO component_registry (block_type, version, block_group, label_zh, label_en, props_schema, defaults, requires)
    VALUES ('Testimonials', 1, 'trust', '客户评价', 'Testimonials', '{}', '{}', ARRAY['reviews']);
    RAISE EXCEPTION 'unknown requirement accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 5: 主题与组件登记的取值、唯一、定义一致性';
END $$;
-- 新版本的主题可以加
INSERT INTO theme (key, version, industry, definition) VALUES
 ('lighting-studio', 2, 'lighting', '{"id":"lighting-studio","version":2,"industry":"lighting","tokens":{},"layout":{}}');
DO $$ BEGIN RAISE NOTICE 'ok 5b: 同一主题可以加新版本'; END $$;
RESET ROLE;

-- ---------- 6. 废弃的 site_spec_version 仍可用（旧数据与旧发布记录） ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
INSERT INTO site_spec_version (tenant_id, site_id, version, schema_version, spec, author_type)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001',1,'1.0','{}','AI');
DO $$ BEGIN
  IF (SELECT count(*) FROM site_spec_version) <> 1 THEN RAISE EXCEPTION 'legacy spec not readable' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6: 废弃的 site_spec_version 保留可用';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
