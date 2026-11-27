-- =====================================================================
-- 0420_c4_ai_edit.sql 的断言：改站请求的范围与状态规则、重试上限、发起人与采纳人不能冒名、
-- 商户不能删记录、事实类指令只建候选事实、采纳后生成的 AI 版本，以及跨租户读写。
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
 ('aaaaaaaa-1111-0000-0000-000000000003','admin@pump.example','A 管理员'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@furniture.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','ADMIN'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO site (id, tenant_id) VALUES
 ('aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001'),
 ('bbbbbbbb-3333-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002');
INSERT INTO page (id, tenant_id, site_id, route, page_type) VALUES
 ('aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/','HOME'),
 ('bbbbbbbb-5555-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-3333-0000-0000-000000000002','/','HOME');
INSERT INTO fact (id, tenant_id, subject_type, attribute_key, value, origin) VALUES
 ('aaaaaaaa-7777-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','COMPANY','rated_power','{"n":50}','OWNER_INPUT'),
 ('bbbbbbbb-7777-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','COMPANY','rated_power','{"n":60}','OWNER_INPUT');
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region) VALUES
 ('cccccccc-0000-0000-0000-000000000001','deepseek-flash','deepseek','deepseek-v4-flash','https://api.deepseek.example','VENDOR','SG');
INSERT INTO ai_edit_request (id, tenant_id, site_id, requested_by, instruction, scope) VALUES
 ('bbbbbbbb-8888-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-3333-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','改首页标题','SITE');
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';

-- ---------- 1. 发起与范围 ----------
INSERT INTO ai_edit_request (id, tenant_id, site_id, requested_by, instruction, scope, page_id) VALUES
 ('aaaaaaaa-8888-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','把首页标题改得更专业','PAGE','aaaaaaaa-5555-0000-0000-000000000001');
INSERT INTO ai_edit_request (id, tenant_id, site_id, requested_by, instruction, scope, page_id, block_ids) VALUES
 ('aaaaaaaa-8888-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','缩短这一段','BLOCK','aaaaaaaa-5555-0000-0000-000000000001', ARRAY['text-1']);
INSERT INTO ai_edit_request (id, tenant_id, site_id, requested_by, instruction, scope) VALUES
 ('aaaaaaaa-8888-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','给所有产品页加下载区块','SITE');
DO $$ BEGIN
  IF (SELECT status FROM ai_edit_request WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001') <> 'PENDING' THEN
    RAISE EXCEPTION 'new request is not PENDING' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 全站范围不指定页面
    INSERT INTO ai_edit_request (tenant_id, site_id, requested_by, instruction, scope, page_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','x','SITE','aaaaaaaa-5555-0000-0000-000000000001');
    RAISE EXCEPTION 'SITE scope with page accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 当前页范围要有页面
    INSERT INTO ai_edit_request (tenant_id, site_id, requested_by, instruction, scope)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','x','PAGE');
    RAISE EXCEPTION 'PAGE scope without page accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 选中区块要给出区块
    INSERT INTO ai_edit_request (tenant_id, site_id, requested_by, instruction, scope, page_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','x','BLOCK','aaaaaaaa-5555-0000-0000-000000000001');
    RAISE EXCEPTION 'BLOCK scope without blocks accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 当前页范围不带区块
    INSERT INTO ai_edit_request (tenant_id, site_id, requested_by, instruction, scope, page_id, block_ids)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','x','PAGE','aaaaaaaa-5555-0000-0000-000000000001', ARRAY['text-1']);
    RAISE EXCEPTION 'PAGE scope with blocks accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 空指令
    INSERT INTO ai_edit_request (tenant_id, site_id, requested_by, instruction, scope)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','','SITE');
    RAISE EXCEPTION 'empty instruction accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不能替别人发起
    INSERT INTO ai_edit_request (tenant_id, site_id, requested_by, instruction, scope)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','x','SITE');
    RAISE EXCEPTION 'request on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1: 发起改站请求：范围与页面、区块对得上；不能替别人发起';
END $$;

-- ---------- 2. 状态规则 ----------
DO $$ BEGIN
  BEGIN  -- 给出方案却没记模型与提示词版本
    UPDATE ai_edit_request SET status = 'PROPOSED' WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';
    RAISE EXCEPTION 'PROPOSED without model' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 失败要说明原因
    UPDATE ai_edit_request SET status = 'FAILED' WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';
    RAISE EXCEPTION 'FAILED without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 重试只有一次：最多两次尝试
    UPDATE ai_edit_request SET attempts = 3 WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';
    RAISE EXCEPTION 'third attempt accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE ai_edit_request SET status = 'ACCEPTED' WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown status accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE ai_edit_request SET intent = 'DELETE_SITE' WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown intent accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 补丁必须是数组（按页列出）
    UPDATE ai_edit_request SET patches = '{}' WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';
    RAISE EXCEPTION 'patches object accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2: 状态取值；给出方案要记模型与提示词版本；失败要有原因；最多两次尝试';
END $$;

-- 两次都没通过校验：失败并说明原因
UPDATE ai_edit_request SET attempts = 2, status = 'FAILED', failure_reason = '导航最多 8 项，做不到再加两项'
 WHERE id = 'aaaaaaaa-8888-0000-0000-000000000002';
-- 给出方案 → 采纳
UPDATE ai_edit_request SET status = 'PROPOSED', intent = 'EDIT_COPY', endpoint_id = 'cccccccc-0000-0000-0000-000000000001', prompt_version_id = 'eeeeeeee-0000-0000-0000-000000000003', attempts = 1,
       patches = '[{"pageId":"aaaaaaaa-5555-0000-0000-000000000001","baseVersion":0,"ops":[{"op":"replace","path":"/root/props/title","value":"Pumps"}]}]',
       summary = '首页标题改为 Pumps'
 WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN  -- 采纳要记下采纳人与时间
    UPDATE ai_edit_request SET status = 'APPLIED' WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';
    RAISE EXCEPTION 'APPLIED without applier' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不能替别人采纳
    UPDATE ai_edit_request SET status = 'APPLIED', applied_by = 'aaaaaaaa-1111-0000-0000-000000000003', applied_at = now()
     WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';
    RAISE EXCEPTION 'applied on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 发起人不能改
    UPDATE ai_edit_request SET requested_by = 'aaaaaaaa-1111-0000-0000-000000000003' WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';
    RAISE EXCEPTION 'requester changed' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3a: 采纳要有采纳人与时间，采纳人必须是当前用户，发起人不能改';
END $$;
UPDATE ai_edit_request SET status = 'APPLIED', applied_by = 'aaaaaaaa-1111-0000-0000-000000000001', applied_at = now()
 WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';
INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id, ai_edit_request_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001',1,'{"schemaVersion":1,"locales":{}}','AI',
  'aaaaaaaa-1111-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000001');
DO $$ BEGIN
  BEGIN  -- 只有 AI 版本能挂改站请求
    INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id, ai_edit_request_id) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001',2,'{"schemaVersion":1,"locales":{}}','USER',
      'aaaaaaaa-1111-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000001');
    RAISE EXCEPTION 'USER version linked to an AI request' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 撤回要记时间
    UPDATE ai_edit_request SET status = 'REVERTED' WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';
    RAISE EXCEPTION 'REVERTED without time' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3b: 采纳后生成的 AI 版本挂着请求编号；撤回要记时间';
END $$;
UPDATE ai_edit_request SET status = 'REVERTED', reverted_at = now() WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';

-- ---------- 4. 事实类指令：只建候选事实，不改页面 ----------
UPDATE ai_edit_request SET status = 'PROPOSED', endpoint_id = 'cccccccc-0000-0000-0000-000000000001', prompt_version_id = 'eeeeeeee-0000-0000-0000-000000000003',
       proposed_fact_id = 'aaaaaaaa-7777-0000-0000-000000000001', summary = '功率是事实，已建候选事实请去确认'
 WHERE id = 'aaaaaaaa-8888-0000-0000-000000000003';
DO $$ BEGIN
  IF (SELECT patches FROM ai_edit_request WHERE id = 'aaaaaaaa-8888-0000-0000-000000000003') <> '[]'::jsonb THEN
    RAISE EXCEPTION 'fact instruction produced a patch' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 不能指向别的租户的事实
    UPDATE ai_edit_request SET proposed_fact_id = 'bbbbbbbb-7777-0000-0000-000000000001' WHERE id = 'aaaaaaaa-8888-0000-0000-000000000003';
    RAISE EXCEPTION 'cross-tenant fact referenced' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 4: 事实类指令只挂候选事实，不能引用别的租户的事实';
END $$;

-- ---------- 5. 商户不能删记录；跨租户读写 ----------
DO $$
DECLARE n int;
BEGIN
  BEGIN
    DELETE FROM ai_edit_request WHERE id = 'aaaaaaaa-8888-0000-0000-000000000002';
    RAISE EXCEPTION 'merchant deleted an edit request' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF (SELECT count(*) FROM ai_edit_request) <> 3 THEN RAISE EXCEPTION 'edit request visible count wrong' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 给别的租户发起
    INSERT INTO ai_edit_request (tenant_id, site_id, requested_by, instruction, scope)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-3333-0000-0000-000000000002','aaaaaaaa-1111-0000-0000-000000000001','x','SITE');
    RAISE EXCEPTION 'cross-tenant request insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 本租户的请求指向别的租户的页面
    INSERT INTO ai_edit_request (tenant_id, site_id, requested_by, instruction, scope, page_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','x','PAGE','bbbbbbbb-5555-0000-0000-000000000001');
    RAISE EXCEPTION 'request on another tenant page' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  UPDATE ai_edit_request SET status = 'DISCARDED' WHERE id = 'bbbbbbbb-8888-0000-0000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'cross-tenant request update' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5: 商户删不了改站记录；别的租户的请求读不到、改不了，不能挂到别的租户的站点或页面';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
