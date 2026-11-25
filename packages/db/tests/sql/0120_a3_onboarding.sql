-- =====================================================================
-- 0120_a3_onboarding.sql 的断言：向导进度、向导事件（只增不改、提醒各一次）、三张旧表标为废弃
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-vn','Lamp VN Co., Ltd.','越南灯具厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-my','Kettle MY Sdn Bhd','马来西亚电水壶厂','MY','appliance','1.0'),
 ('cccccccc-0000-0000-0000-000000000003','empty-sg','Empty SG Pte Ltd','没开始向导的租户','SG','lighting','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','A 老板'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO onboarding_session (id, tenant_id, started_by) VALUES
 ('bbbbbbbb-1212-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002');
RESET ROLE;

-- ---------- 1. 向导进度：商户自己建、自己推进，可以回退 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO onboarding_session (id, tenant_id, started_by) VALUES
 ('aaaaaaaa-1212-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001');
DO $$
DECLARE
  s onboarding_session;
  n int;
BEGIN
  SELECT * INTO s FROM onboarding_session WHERE id = 'aaaaaaaa-1212-0000-0000-000000000001';
  IF s.status <> 'IN_PROGRESS' OR s.current_step <> 'INDUSTRY' OR cardinality(s.completed_steps) <> 0 THEN
    RAISE EXCEPTION 'new onboarding session should start at INDUSTRY' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO onboarding_session (tenant_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'two onboarding sessions for one tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1a: 一个租户一份向导进度，从“选行业”开始';

  -- 往前走：选了行业、市场和语言
  UPDATE onboarding_session
     SET current_step = 'MATERIALS', completed_steps = ARRAY['INDUSTRY', 'MARKETS'],
         industry_pack = 'lighting', industry_pack_version = '1.0',
         target_markets = ARRAY['DE', 'US', 'VN'], site_locales = ARRAY['en', 'zh-TW'],
         step_data = '{"MATERIALS": {"uploaded": 2}}', last_activity_at = now()
   WHERE id = s.id;
  -- 回退一步重选
  UPDATE onboarding_session SET current_step = 'MARKETS' WHERE id = s.id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'cannot step back' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1b: 每一步的状态存在服务端，可以前进也可以回退';

  BEGIN
    UPDATE onboarding_session SET current_step = 'PAYMENT' WHERE id = s.id;
    RAISE EXCEPTION 'unknown step accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE onboarding_session SET completed_steps = ARRAY['INDUSTRY', 'CONSULTANT_QA'] WHERE id = s.id;
    RAISE EXCEPTION 'unknown completed step accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE onboarding_session SET status = 'ABANDONED' WHERE id = s.id;
    RAISE EXCEPTION 'unknown session status accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE onboarding_session SET status = 'COMPLETED' WHERE id = s.id;
    RAISE EXCEPTION 'completed without completed_at' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE onboarding_session SET site_locales = ARRAY['en', 'xx'] WHERE id = s.id;
    RAISE EXCEPTION 'unknown site locale accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE onboarding_session SET target_markets = ARRAY['Germany'] WHERE id = s.id;
    RAISE EXCEPTION 'non-ISO market accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE onboarding_session SET industry_pack_version = NULL WHERE id = s.id;
    RAISE EXCEPTION 'industry pack without version' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE onboarding_session SET step_data = '[]' WHERE id = s.id;
    RAISE EXCEPTION 'step_data is not an object' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1c: 步骤、状态、站点语言、目标市场的取值都受约束';

  IF (SELECT count(*) FROM onboarding_session) <> 1 THEN RAISE EXCEPTION 'cross-tenant read of onboarding_session' USING ERRCODE='T0001'; END IF;
  UPDATE onboarding_session SET current_step = 'PUBLISH' WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'cross-tenant update of onboarding_session' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO onboarding_session (tenant_id) VALUES ('cccccccc-0000-0000-0000-000000000003');
    RAISE EXCEPTION 'cross-tenant insert of onboarding_session' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM onboarding_session WHERE id = s.id;
    RAISE EXCEPTION 'tenant deleted its onboarding session' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1d: 读不到、改不到、写不进别的租户的向导进度；商户不能删进度';
END $$;

-- ---------- 2. 向导事件：只增不改；首次预览、首次发布、两次提醒各只记一次 ----------
INSERT INTO onboarding_event (tenant_id, session_id, event, step, actor_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1212-0000-0000-000000000001','STEP_ENTERED','INDUSTRY','aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1212-0000-0000-000000000001','STEP_COMPLETED','INDUSTRY','aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1212-0000-0000-000000000001','STEP_ENTERED','MARKETS','aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1212-0000-0000-000000000001','STEP_ENTERED','MARKETS','aaaaaaaa-1111-0000-0000-000000000001');
INSERT INTO onboarding_event (tenant_id, session_id, event) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1212-0000-0000-000000000001','FIRST_PREVIEW'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1212-0000-0000-000000000001','REMINDER_24H'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1212-0000-0000-000000000001','REMINDER_72H');
DO $$
DECLARE e text;
BEGIN
  FOREACH e IN ARRAY ARRAY['FIRST_PREVIEW', 'REMINDER_24H', 'REMINDER_72H'] LOOP
    BEGIN
      INSERT INTO onboarding_event (tenant_id, session_id, event)
      VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1212-0000-0000-000000000001', e);
      RAISE EXCEPTION 'event % recorded twice', e USING ERRCODE='T0001';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 2a: 同一步可以多次进入；首次预览只记一次；24 小时、72 小时的提醒各只能记一次（重放无效）';

  BEGIN
    INSERT INTO onboarding_event (tenant_id, session_id, event) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1212-0000-0000-000000000001','STEP_ENTERED');
    RAISE EXCEPTION 'step event without step' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO onboarding_event (tenant_id, session_id, event) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1212-0000-0000-000000000001','REMINDER_7D');
    RAISE EXCEPTION 'third reminder kind accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO onboarding_event (tenant_id, session_id, event, step) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1212-0000-0000-000000000001','STEP_ENTERED','CHECKLIST');
    RAISE EXCEPTION 'unknown step in event' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2b: 事件种类与步骤取值受约束；没有第三次提醒';

  BEGIN  -- 事件不能挂到别的租户的向导上
    INSERT INTO onboarding_event (tenant_id, session_id, event) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-1212-0000-0000-000000000002','FIRST_PUBLISH');
    RAISE EXCEPTION 'event attached to another tenant''s session' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO onboarding_event (tenant_id, session_id, event) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1212-0000-0000-000000000002','FIRST_PUBLISH');
    RAISE EXCEPTION 'cross-tenant onboarding event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE onboarding_event SET created_at = now() - interval '1 day';
    RAISE EXCEPTION 'onboarding event edited' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM onboarding_event;
    RAISE EXCEPTION 'onboarding event deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2c: 事件挂不到、写不进别的租户；商户改不了、删不了';
END $$;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM onboarding_event) <> 0 THEN RAISE EXCEPTION 'cross-tenant read of onboarding_event' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2d: 别的租户读不到向导事件';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$ BEGIN
  -- 平台跨租户算漏斗：进入“选市场”两次、完成“选行业”一次
  IF (SELECT count(*) FROM onboarding_event WHERE event = 'STEP_ENTERED' AND step = 'MARKETS') <> 2
     OR (SELECT count(*) FROM onboarding_event WHERE event = 'STEP_COMPLETED' AND step = 'INDUSTRY') <> 1 THEN
    RAISE EXCEPTION 'funnel counts wrong' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE onboarding_event SET event = 'FIRST_PUBLISH' WHERE event = 'FIRST_PREVIEW';
    RAISE EXCEPTION 'platform edited onboarding event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM onboarding_event;
    RAISE EXCEPTION 'platform deleted onboarding event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 只增不改的表不随租户级联删除：事件还在，租户删不掉
    DELETE FROM tenant WHERE id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'tenant deleted while onboarding events remain' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  -- 没有事件的租户照常能删，向导进度随之删除
  INSERT INTO onboarding_session (tenant_id) VALUES ('cccccccc-0000-0000-0000-000000000003');
  DELETE FROM tenant WHERE id = 'cccccccc-0000-0000-0000-000000000003';
  IF EXISTS (SELECT 1 FROM onboarding_session WHERE tenant_id = 'cccccccc-0000-0000-0000-000000000003') THEN
    RAISE EXCEPTION 'onboarding session survived tenant deletion' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2e: 平台能跨租户算漏斗，但也改不了、删不了事件；事件不随租户级联删除，向导进度随租户删除';
END $$;
RESET ROLE;
-- 就算有人误把权限授回去，触发器照样拦
GRANT UPDATE, DELETE ON onboarding_event TO app_platform;
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    UPDATE onboarding_event SET payload = '{"x":1}';
    RAISE EXCEPTION 'onboarding_event updated' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    DELETE FROM onboarding_event;
    RAISE EXCEPTION 'onboarding_event deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
END $$;
RESET ROLE;
REVOKE UPDATE, DELETE ON onboarding_event FROM app_platform;
DO $$ BEGIN
  BEGIN
    TRUNCATE onboarding_event;
    RAISE EXCEPTION 'onboarding_event truncated' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 2f: 触发器兜底：改、删、清空向导事件一律被拒';
END $$;

-- ---------- 3. 废弃的三张表：还在，注释和登记簿里标明 ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['onboarding_project', 'checklist_item', 'time_entry'] LOOP
    IF to_regclass(t) IS NULL THEN RAISE EXCEPTION 'deprecated table % was dropped', t USING ERRCODE='T0001'; END IF;
    IF coalesce(obj_description(to_regclass(t), 'pg_class'), '') NOT LIKE '%废弃%' THEN
      RAISE EXCEPTION 'table % is not commented as deprecated', t USING ERRCODE='T0001'; END IF;
    IF NOT EXISTS (SELECT 1 FROM table_registry r WHERE r.table_name = t AND r.note LIKE '%废弃%') THEN
      RAISE EXCEPTION 'table % is not marked deprecated in table_registry', t USING ERRCODE='T0001'; END IF;
  END LOOP;
  RAISE NOTICE 'ok 3: onboarding_project、checklist_item、time_entry 没有删，注释和登记簿都标了“废弃”';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
