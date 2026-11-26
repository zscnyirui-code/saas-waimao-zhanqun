-- =====================================================================
-- 0430_c5_translation.sql 的断言：翻译状态的取值、一页一种语言一行、源语言与译文语言不同、
-- 依据的源文版本必须是同一页面的版本，以及跨租户读写。
-- 任何一条不满足都以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','pump-vn','Pump VN Co., Ltd.','越南水泵厂','VN','machinery','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','furniture-my','Furniture MY Sdn Bhd','马来西亚家具厂','MY','furniture','1.0');
INSERT INTO site (id, tenant_id, locales) VALUES
 ('aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001', ARRAY['en','zh-CN','zh-TW']),
 ('bbbbbbbb-3333-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002', ARRAY['en','zh-CN']);
INSERT INTO page (id, tenant_id, site_id, route, page_type) VALUES
 ('aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/','HOME'),
 ('aaaaaaaa-5555-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/about','ABOUT'),
 ('bbbbbbbb-5555-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-3333-0000-0000-000000000002','/','HOME');
INSERT INTO page_version (id, tenant_id, page_id, version, data, author_type) VALUES
 ('aaaaaaaa-6666-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001',1,'{"schemaVersion":1,"locales":{}}','SYSTEM'),
 ('aaaaaaaa-6666-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000002',1,'{"schemaVersion":1,"locales":{}}','SYSTEM'),
 ('bbbbbbbb-6666-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-5555-0000-0000-000000000001',1,'{"schemaVersion":1,"locales":{}}','SYSTEM');
INSERT INTO translation_status (tenant_id, page_id, locale, source_locale, status, source_version_id) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-5555-0000-0000-000000000001','zh-CN','en','UP_TO_DATE','bbbbbbbb-6666-0000-0000-000000000001');
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';

-- ---------- 1. R1 的三个版本：简体从英文翻译，繁体由简体按地区转换 ----------
INSERT INTO translation_status (tenant_id, page_id, locale, source_locale, status, source_version_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001','zh-CN','en','UP_TO_DATE','aaaaaaaa-6666-0000-0000-000000000001'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001','zh-TW','zh-CN','MANUAL_LOCKED','aaaaaaaa-6666-0000-0000-000000000001');
-- 源文改了：标过期
UPDATE translation_status SET status = 'STALE' WHERE page_id = 'aaaaaaaa-5555-0000-0000-000000000001' AND locale = 'zh-CN';
DO $$ BEGIN
  IF (SELECT status FROM translation_status WHERE page_id = 'aaaaaaaa-5555-0000-0000-000000000001' AND locale = 'zh-CN') <> 'STALE' THEN
    RAISE EXCEPTION 'translation not marked stale' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 一页一种语言一行
    INSERT INTO translation_status (tenant_id, page_id, locale, source_locale, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001','zh-CN','en','UP_TO_DATE');
    RAISE EXCEPTION 'duplicate page locale' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 源语言与译文语言不能相同
    INSERT INTO translation_status (tenant_id, page_id, locale, source_locale, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000002','en','en','UP_TO_DATE');
    RAISE EXCEPTION 'same source and target locale' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不认识的语言（大小写要对）
    INSERT INTO translation_status (tenant_id, page_id, locale, source_locale, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000002','zh-tw','en','UP_TO_DATE');
    RAISE EXCEPTION 'unknown locale accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不认识的状态
    INSERT INTO translation_status (tenant_id, page_id, locale, source_locale, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000002','zh-CN','en','OUTDATED');
    RAISE EXCEPTION 'unknown status accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 依据的源文版本必须是同一页面的版本
    INSERT INTO translation_status (tenant_id, page_id, locale, source_locale, status, source_version_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000002','zh-CN','en','UP_TO_DATE','aaaaaaaa-6666-0000-0000-000000000001');
    RAISE EXCEPTION 'source version of another page accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1: 翻译状态：最新、过期、人工锁定；一页一种语言一行；源语言与译文语言不同；源文版本属于同一页面';
END $$;

-- ---------- 2. 跨租户读写 ----------
DO $$
DECLARE n int;
BEGIN
  IF (SELECT count(*) FROM translation_status) <> 2 THEN RAISE EXCEPTION 'translation visible count wrong' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO translation_status (tenant_id, page_id, locale, source_locale, status)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-5555-0000-0000-000000000001','zh-TW','en','UP_TO_DATE');
    RAISE EXCEPTION 'cross-tenant translation insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 本租户的行挂到别的租户的页面、版本
    INSERT INTO translation_status (tenant_id, page_id, locale, source_locale, status, source_version_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-5555-0000-0000-000000000001','zh-TW','en','UP_TO_DATE','bbbbbbbb-6666-0000-0000-000000000001');
    RAISE EXCEPTION 'translation attached to another tenant page' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  UPDATE translation_status SET status = 'STALE' WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'cross-tenant translation update' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2: 别的租户的翻译状态读不到、改不了，不能挂到别的租户的页面';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
