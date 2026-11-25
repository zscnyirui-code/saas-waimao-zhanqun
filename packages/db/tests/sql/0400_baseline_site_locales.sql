-- =====================================================================
-- 基线断言第 8 项“站点语言数”的新规则（0400_c1_site.sql 之后）：
-- 方案 §6 决定“site 语言数上限放开”。取值改为 packages/core/src/locale.ts 的 SITE_LOCALES，
-- 至少一种、不重复、默认语言必须是已开的语言之一。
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
 ('aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001'),
 ('bbbbbbbb-3333-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002');
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';

-- ---------- 8a. 上限放开：R1 的三个版本，以及更多语言 ----------
UPDATE site SET locales = ARRAY['en','zh-CN','zh-TW'] WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
UPDATE site SET locales = ARRAY['en','zh-CN','zh-TW','es','de','fr','pt','ar','ru','ja','vi','id','ms','th','ko']
 WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT cardinality(locales) FROM site WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001') <> 15 THEN
    RAISE EXCEPTION 'site locales not stored' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 8a: 语言数不再限制为 2，SITE_LOCALES 全部 15 种都能开';
END $$;

-- ---------- 8b. 取值、重复、空、默认语言 ----------
DO $$ BEGIN
  BEGIN
    UPDATE site SET locales = ARRAY['en','xx'] WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown locale accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 大小写也要对：zh-cn 不是 SITE_LOCALES 里的写法
    UPDATE site SET locales = ARRAY['en','zh-cn'] WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
    RAISE EXCEPTION 'lower-case zh-cn accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE site SET locales = ARRAY['en','zh-CN','en'] WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
    RAISE EXCEPTION 'duplicate locale accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE site SET locales = ARRAY['en', NULL] WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
    RAISE EXCEPTION 'null locale accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE site SET locales = '{}' WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
    RAISE EXCEPTION 'empty locales accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 默认语言 en 不在清单里
    UPDATE site SET locales = ARRAY['zh-CN','zh-TW'] WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
    RAISE EXCEPTION 'default locale outside locales accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 8b: 不认识的语言、重复、空元素、空清单、默认语言不在清单里，都被拒绝';
END $$;

-- 默认语言改成简体中文、只开中文两个版本：合法
UPDATE site SET locales = ARRAY['zh-CN','zh-TW'], default_locale = 'zh-CN' WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
DO $$ BEGIN RAISE NOTICE 'ok 8c: 默认语言与清单一起改，可以不含英文'; END $$;

-- ---------- 8d. 只改得到本租户的站点 ----------
UPDATE site SET locales = ARRAY['en','vi'] WHERE id = 'bbbbbbbb-3333-0000-0000-000000000002';
RESET ROLE;
SET ROLE app_platform;
DO $$ BEGIN
  IF (SELECT locales FROM site WHERE id = 'bbbbbbbb-3333-0000-0000-000000000002') <> ARRAY['en']::text[] THEN
    RAISE EXCEPTION 'cross-tenant site update' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 8d: 改别的租户的站点语言不生效';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
