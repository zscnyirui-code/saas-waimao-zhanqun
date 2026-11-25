-- =====================================================================
-- 0205_h7_assistant.sql 的断言：助手对话的约束（角色、路由结果、采纳、保留期）、
-- 跨租户读写、清除与级联。任何一条不满足都以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','pump-vn','Pump VN Co., Ltd.','越南水泵厂','VN','machinery','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','furniture-my','Furniture MY Sdn Bhd','马来西亚家具厂','MY','furniture','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@pump.example','A 老板'),
 ('aaaaaaaa-1111-0000-0000-000000000003','sales@pump.example','A 业务'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@furniture.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','SALES'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region) VALUES
 ('cccccccc-0000-0000-0000-000000000001','selfhost-sg','self-hosted','qwen-open-weights','https://llm.internal/v1','SELF_HOSTED','SG');
INSERT INTO workflow_run (id, tenant_id, workflow_key, workflow_version, trigger_info, budget_micros, idempotency_key) VALUES
 ('a1000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','W3_SITE_EDIT','1','{}',1000000,'assistant:a9-2'),
 ('b1000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','W3_SITE_EDIT','1','{}',1000000,'assistant:b9-1');
INSERT INTO approval_request (id, tenant_id, run_id, subject_type, subject_id, requested_from, channel, summary_zh, expires_at) VALUES
 ('a3000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000001','ASSISTANT_ACTION',
  '99999999-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','IN_APP','把首页标题改成……', now() + interval '1 day');
INSERT INTO model_call (id, tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key) VALUES
 ('a5000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000001','assistant.route','INTERNAL','assistant.route@1','OK','assistant:a9-2#1');
-- 租户 B 的一段对话
INSERT INTO assistant_thread (id, tenant_id, user_id) VALUES
 ('b8000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002');
INSERT INTO assistant_message (tenant_id, thread_id, role, content) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','b8000000-0000-0000-0000-000000000001','USER','上周来了几条询盘');
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';

-- ---------- 1. 一问一答：指令、路由结果、待确认卡片 ----------
INSERT INTO assistant_thread (id, tenant_id, user_id, title) VALUES
 ('a8000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','改首页标题'),
 ('a8000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003', NULL);
INSERT INTO assistant_message (id, tenant_id, thread_id, role, content, route_outcome, route_target, route_params, run_id, approval_request_id, model_call_id, knowledge_chunk_ids) VALUES
 ('a9000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a8000000-0000-0000-0000-000000000001','USER','把首页标题改成“工业水泵专家”',NULL,NULL,NULL,NULL,NULL,NULL,'{}'),
 ('a9000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','a8000000-0000-0000-0000-000000000001','ASSISTANT','已生成修改方案，请确认','ROUTED','W3_SITE_EDIT',
  '{"page":"home","field":"title"}','a1000000-0000-0000-0000-000000000001','a3000000-0000-0000-0000-000000000001','a5000000-0000-0000-0000-000000000001',
  ARRAY['99999999-0000-0000-0000-00000000000a']::uuid[]),
 ('a9000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','a8000000-0000-0000-0000-000000000001','USER','帮我给竞争对手的网站刷差评',NULL,NULL,NULL,NULL,NULL,NULL,'{}'),
 ('a9000000-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','a8000000-0000-0000-0000-000000000001','ASSISTANT','这件事我做不到','UNROUTABLE',NULL,NULL,NULL,NULL,NULL,'{}');
DO $$ BEGIN
  -- 同一个事务里写入的消息也有确定的先后
  IF (SELECT string_agg(right(id::text, 1), '' ORDER BY seq) FROM assistant_message WHERE thread_id = 'a8000000-0000-0000-0000-000000000001') <> '1234' THEN
    RAISE EXCEPTION 'message order is not stable' USING ERRCODE='T0001'; END IF;
  IF (SELECT purge_after FROM assistant_message WHERE id = 'a9000000-0000-0000-0000-000000000001') <> (now() AT TIME ZONE 'UTC')::date + 30 THEN
    RAISE EXCEPTION 'default retention is not 30 days' USING ERRCODE='T0001'; END IF;
  -- 成员采纳了方案
  UPDATE assistant_message SET adopted = true, adopted_at = now() WHERE id = 'a9000000-0000-0000-0000-000000000002';
  RAISE NOTICE 'ok 1: 指令与回复按先后保存；助手的回复带路由结果、参数、启动的工作流、待确认卡片、模型调用与检索片段；默认保留 30 天；采纳与否可以补记';
END $$;

-- ---------- 2. 约束 ----------
DO $$ BEGIN
  BEGIN
    INSERT INTO assistant_message (tenant_id, thread_id, role, content) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','a8000000-0000-0000-0000-000000000001','SYSTEM','x');
    RAISE EXCEPTION 'unknown message role' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO assistant_message (tenant_id, thread_id, role, content, route_outcome) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','a8000000-0000-0000-0000-000000000001','ASSISTANT','x','GUESSED');
    RAISE EXCEPTION 'unknown route outcome' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 成员的指令上不带路由结果
    INSERT INTO assistant_message (tenant_id, thread_id, role, content, route_outcome, route_target) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','a8000000-0000-0000-0000-000000000001','USER','x','ROUTED','W3_SITE_EDIT');
    RAISE EXCEPTION 'route result on a USER message' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 归到了就要写明归到哪
    INSERT INTO assistant_message (tenant_id, thread_id, role, content, route_outcome) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','a8000000-0000-0000-0000-000000000001','ASSISTANT','x','ROUTED');
    RAISE EXCEPTION 'ROUTED without target' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 没归到的不能有目标
    INSERT INTO assistant_message (tenant_id, thread_id, role, content, route_target) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','a8000000-0000-0000-0000-000000000001','ASSISTANT','x','W3_SITE_EDIT');
    RAISE EXCEPTION 'target without ROUTED' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 没权限的指令不产生任何动作：不能挂工作流
    INSERT INTO assistant_message (tenant_id, thread_id, role, content, route_outcome, run_id) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','a8000000-0000-0000-0000-000000000001','ASSISTANT','你没有发布权限','FORBIDDEN','a1000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'FORBIDDEN instruction started a workflow' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 也不能有待确认卡片
    INSERT INTO assistant_message (tenant_id, thread_id, role, content, route_outcome, approval_request_id) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','a8000000-0000-0000-0000-000000000001','ASSISTANT','做不到','UNROUTABLE','a3000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'UNROUTABLE instruction produced a card' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE assistant_message SET adopted = true, adopted_at = now() WHERE id = 'a9000000-0000-0000-0000-000000000004';
    RAISE EXCEPTION 'UNROUTABLE reply adopted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE assistant_message SET adopted = false, adopted_at = NULL WHERE id = 'a9000000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'adopted without adopted_at' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 保留期只能更短，不能超过 30 天
    INSERT INTO assistant_message (tenant_id, thread_id, role, content, purge_after) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','a8000000-0000-0000-0000-000000000001','USER','x', (now() AT TIME ZONE 'UTC')::date + 31);
    RAISE EXCEPTION 'retention longer than 30 days' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE assistant_message SET purge_after = purge_after + 365 WHERE id = 'a9000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'retention extended' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE assistant_message SET purge_after = purge_after - 20 WHERE id = 'a9000000-0000-0000-0000-000000000001';
  -- 没权限的指令：只留下“被拒”这个结果
  INSERT INTO assistant_message (tenant_id, thread_id, role, content, route_outcome) VALUES
   ('aaaaaaaa-0000-0000-0000-000000000001','a8000000-0000-0000-0000-000000000001','ASSISTANT','你没有发布权限','FORBIDDEN');
  RAISE NOTICE 'ok 2: 角色与路由结果取值受约束；路由结果只在助手的回复上；归到了要写明归到哪；归不到、没权限的不产生工作流和卡片、谈不上采纳；保留期不能超过 30 天';
END $$;

-- ---------- 3. 跨租户：引用不了、读不到、写不进 ----------
DO $$ BEGIN
  BEGIN
    INSERT INTO assistant_message (tenant_id, thread_id, role, content) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','b8000000-0000-0000-0000-000000000001','USER','x');
    RAISE EXCEPTION 'message in another tenant''s thread' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO assistant_message (tenant_id, thread_id, role, content, route_outcome, route_target, run_id) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','a8000000-0000-0000-0000-000000000001','ASSISTANT','x','ROUTED','W3_SITE_EDIT','b1000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'message linked to another tenant''s run' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  IF (SELECT count(*) FROM assistant_thread WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') <> 0
     OR (SELECT count(*) FROM assistant_message WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') <> 0 THEN
    RAISE EXCEPTION 'tenant A sees tenant B''s conversation' USING ERRCODE='T0001'; END IF;
END $$;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM assistant_thread) <> 1 OR (SELECT count(*) FROM assistant_message) <> 1 THEN
    RAISE EXCEPTION 'tenant B visibility wrong' USING ERRCODE='T0001'; END IF;
  UPDATE assistant_message SET content = 'tampered' WHERE thread_id = 'a8000000-0000-0000-0000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant message update' USING ERRCODE='T0001'; END IF;
  DELETE FROM assistant_thread WHERE id = 'a8000000-0000-0000-0000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant thread delete' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO assistant_thread (tenant_id, user_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-1111-0000-0000-000000000002');
    RAISE EXCEPTION 'cross-tenant thread insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO assistant_message (tenant_id, thread_id, role, content) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','a8000000-0000-0000-0000-000000000001','USER','planted');
    RAISE EXCEPTION 'cross-tenant message insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3: 消息挂不到别的租户的对话和工作流上；租户 B 读不到、改不了、删不掉租户 A 的对话，也写不进去';
END $$;

-- ---------- 4. 清除与级联 ----------
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
-- 关联的工作流被删时，消息留着，只是不再指向它
DELETE FROM approval_request WHERE id = 'a3000000-0000-0000-0000-000000000001';
DELETE FROM workflow_run WHERE id = 'a1000000-0000-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM assistant_message WHERE id = 'a9000000-0000-0000-0000-000000000002'
        AND run_id IS NULL AND approval_request_id IS NULL AND tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND route_target = 'W3_SITE_EDIT') <> 1 THEN
    RAISE EXCEPTION 'message did not survive deletion of its run' USING ERRCODE='T0001'; END IF;
  -- 成员清除对话：消息一起删除
  DELETE FROM assistant_thread WHERE id = 'a8000000-0000-0000-0000-000000000001';
  IF (SELECT count(*) FROM assistant_message) <> 0 THEN
    RAISE EXCEPTION 'messages survived their thread' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4a: 关联的工作流、卡片被删时消息留着；成员清除对话时消息一起删除';
END $$;
RESET ROLE;
SET ROLE app_platform;
DELETE FROM user_account WHERE id = 'aaaaaaaa-1111-0000-0000-000000000003';
DO $$ BEGIN
  IF (SELECT count(*) FROM assistant_thread WHERE id = 'a8000000-0000-0000-0000-000000000002') <> 0 THEN
    RAISE EXCEPTION 'thread survived its user' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM assistant_thread) <> 1 THEN
    RAISE EXCEPTION 'other tenant''s thread affected' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4b: 账号删除时，这个人的对话一起删除，别人的不受影响';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
