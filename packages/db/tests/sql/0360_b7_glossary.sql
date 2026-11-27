-- =====================================================================
-- 0360_b7_glossary.sql 的断言：术语库的源语言、禁译词、来源与新唯一键；翻译记忆只收本人确认的句段、
-- 同一句段一条、译文改了要重新确认；跨租户隔离。任何一条不满足都以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据 ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-vn','Lamp VN Co., Ltd.','越南灯具厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-my','Kettle MY Sdn Bhd','马来西亚水壶厂','MY','small_appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','A 老板'),
 ('aaaaaaaa-1111-0000-0000-000000000002','admin@lamp.example','A 管理员'),
 ('bbbbbbbb-1111-0000-0000-000000000001','boss@kettle.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002','ADMIN'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000001','OWNER');
INSERT INTO glossary_term (tenant_id, source_term, locale, target) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','电水壶','en','electric kettle');
INSERT INTO translation_memory (tenant_id, source_locale, source_text, target_locale, target_text, confirmed_by) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','zh-CN','防干烧保护','en','Boil-dry protection','bbbbbbbb-1111-0000-0000-000000000001');
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';

-- ---------- 1. 术语库 ----------
INSERT INTO glossary_term (tenant_id, source_term, locale, target, origin) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','面板灯','en','panel light','PACK_SEED');
INSERT INTO glossary_term (tenant_id, source_locale, source_term, locale, target, do_not_translate, origin) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','en','LampVN','vi','LampVN',true,'FACT'),
 ('aaaaaaaa-0000-0000-0000-000000000001','en','panel light','vi','đèn panel',false,'MERCHANT');
DO $$ BEGIN
  IF (SELECT source_locale FROM glossary_term WHERE source_term = '面板灯') <> 'zh-CN' THEN
    RAISE EXCEPTION 'default source locale is not zh-CN' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 同一源语言、同一原词、同一目标语言只一条
    INSERT INTO glossary_term (tenant_id, source_term, locale, target) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','面板灯','en','flat lamp');
    RAISE EXCEPTION 'duplicate glossary term' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO glossary_term (tenant_id, source_term, locale, target) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','筒灯','klingon','x');
    RAISE EXCEPTION 'unknown target locale' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO glossary_term (tenant_id, source_term, locale, target) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','筒灯','zh-CN','筒灯');
    RAISE EXCEPTION 'same source and target language' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 禁译词不能译
    INSERT INTO glossary_term (tenant_id, source_locale, source_term, locale, target, do_not_translate)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','en','PL-600','es','PL seiscientos',true);
    RAISE EXCEPTION 'do-not-translate term translated' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO glossary_term (tenant_id, source_term, locale, target, origin) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','筒灯','en','downlight','GUESS');
    RAISE EXCEPTION 'unknown glossary origin' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO glossary_term (tenant_id, source_term, locale, target) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','筒灯','en','  ');
    RAISE EXCEPTION 'blank target' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1: 术语库：源语言默认中文、目标语言受约束且不同于源语言；同一语言对同一原词只一条；禁译词保持原样；来源受约束；不能为空';
END $$;

-- ---------- 2. 翻译记忆 ----------
INSERT INTO translation_memory (id, tenant_id, source_locale, source_text, target_locale, target_text, confirmed_by) VALUES
 ('a3600000-0000-0000-0000-0000000000e1','aaaaaaaa-0000-0000-0000-000000000001','zh-CN','无频闪驱动','en','Flicker-free driver','aaaaaaaa-1111-0000-0000-000000000001');
DO $$ BEGIN
  BEGIN  -- 没人确认的译文进不来
    INSERT INTO translation_memory (tenant_id, source_locale, source_text, target_locale, target_text)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','zh-CN','高光效','en','High efficacy');
    RAISE EXCEPTION 'unconfirmed segment stored' USING ERRCODE='T0001';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  BEGIN  -- 替别人确认
    INSERT INTO translation_memory (tenant_id, source_locale, source_text, target_locale, target_text, confirmed_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','zh-CN','高光效','en','High efficacy','aaaaaaaa-1111-0000-0000-000000000002');
    RAISE EXCEPTION 'segment confirmed on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 同一句、同一语言对只一条
    INSERT INTO translation_memory (tenant_id, source_locale, source_text, target_locale, target_text, confirmed_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','zh-CN','无频闪驱动','en','No-flicker driver','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'duplicate segment' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- 同一句译成别的语言，可以
  INSERT INTO translation_memory (tenant_id, source_locale, source_text, target_locale, target_text, confirmed_by)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','zh-CN','无频闪驱动','vi','Driver không nhấp nháy','aaaaaaaa-1111-0000-0000-000000000001');
  BEGIN
    INSERT INTO translation_memory (tenant_id, source_locale, source_text, target_locale, target_text, confirmed_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','en','Driver','en','Driver','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'same language pair' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 改了译文不重新确认
    UPDATE translation_memory SET target_text = 'Anti-flicker driver' WHERE id = 'a3600000-0000-0000-0000-0000000000e1';
    RAISE EXCEPTION 'segment changed without reconfirmation' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE translation_memory SET target_text = 'Anti-flicker driver', confirmed_at = now() + interval '1 second'
  WHERE id = 'a3600000-0000-0000-0000-0000000000e1';
  RAISE NOTICE 'ok 2: 翻译记忆只收本人确认的句段；同一句段、同一语言对只一条；语言对不能相同；改了要重新确认';
END $$;
-- 模型的译文没人确认：工作流冒用本人编号也进不来
RESET app.user_id;
DO $$ BEGIN
  BEGIN
    INSERT INTO translation_memory (tenant_id, source_locale, source_text, target_locale, target_text, confirmed_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','zh-CN','IP65 防水','en','IP65 waterproof','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'model stored a confirmed segment' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2b: 没有登录用户的流程写不进翻译记忆';
END $$;
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000001';

-- ---------- 3. 跨租户 ----------
DO $$ BEGIN
  IF (SELECT count(*) FROM glossary_term WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 0
     OR (SELECT count(*) FROM translation_memory WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 0 THEN
    RAISE EXCEPTION 'cross-tenant read' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO glossary_term (tenant_id, source_term, locale, target) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','水壶','en','pot');
    RAISE EXCEPTION 'cross-tenant glossary insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO translation_memory (tenant_id, source_locale, source_text, target_locale, target_text, confirmed_by)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','zh-CN','x','en','x','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'cross-tenant memory insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE glossary_term SET target = 'hijacked' WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant glossary update' USING ERRCODE='T0001'; END IF;
  DELETE FROM translation_memory WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant memory delete' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3: 租户 A 读不到、写不进、改删不了租户 B 的术语与翻译记忆';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$ BEGIN
  IF (SELECT target FROM glossary_term WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 'electric kettle'
     OR (SELECT count(*) FROM translation_memory WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 1 THEN
    RAISE EXCEPTION 'tenant B data affected' USING ERRCODE='T0001'; END IF;
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
