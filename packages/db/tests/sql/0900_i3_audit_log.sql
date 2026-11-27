-- =====================================================================
-- 0900_i3_audit_log.sql 的断言：审计日志（取值、员工与理由、只增不改、时间、外键）与每日摘要
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出；满足时输出 ok N，最后一条是“全部测试通过”。
-- =====================================================================
SET client_min_messages = notice;

SET ROLE app_platform;
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000009';
SET app.access_reason = '初始化测试数据';
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-my','Lamp MY Sdn Bhd','甲：马来西亚灯饰厂','MY','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-sg','Kettle SG Pte Ltd','乙：新加坡小家电厂','SG','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','甲老板'),
 ('eeeeeeee-1111-0000-0000-000000000009','ops@platform.example','运营同事'),
 ('eeeeeeee-1111-0000-0000-000000000008','ops2@platform.example','另一位运营');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER');
INSERT INTO staff_account (user_id, role) VALUES
 ('eeeeeeee-1111-0000-0000-000000000009','PLATFORM_ADMIN'),
 ('eeeeeeee-1111-0000-0000-000000000008','SUPPORT');

-- =====================================================================
-- 1. 商户请求：照常写本租户的日志；新的操作者类型可用；伪造不了员工记录
-- =====================================================================
SET ROLE app_user;
RESET app.staff_id;
RESET app.access_reason;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, ip, metadata, request_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','USER','aaaaaaaa-1111-0000-0000-000000000001','fact.confirm','fact', gen_random_uuid(), '203.0.113.7',
  '{"changed": ["status"], "from": "DRAFT", "to": "CONFIRMED"}', 'req-01HZX9'),
 ('aaaaaaaa-0000-0000-0000-000000000001','BUYER', NULL,'quote.viewed','quote', gen_random_uuid(), NULL, NULL, NULL),
 ('aaaaaaaa-0000-0000-0000-000000000001','PROVIDER', NULL,'payment.callback','payment_request', gen_random_uuid(), NULL, '{"provider": "airwallex"}', NULL);
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM audit_log WHERE staff_id IS NOT NULL OR access_reason IS NOT NULL) THEN
    RAISE EXCEPTION 'merchant rows should carry no staff context' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1a: 商户请求照常写本租户的日志；BUYER、PROVIDER 两种操作者可用（与 ACTOR_TYPES 一致）';
  BEGIN
    INSERT INTO audit_log (tenant_id, actor_type, action, target_type) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','ROBOT','x.y','z');
    RAISE EXCEPTION 'unknown actor type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','STAFF','eeeeeeee-1111-0000-0000-000000000009','tenant.freeze','tenant');
    RAISE EXCEPTION 'merchant forged a staff row' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, staff_id, access_reason)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','STAFF','eeeeeeee-1111-0000-0000-000000000009','tenant.freeze','tenant',
            'eeeeeeee-1111-0000-0000-000000000009','看一眼');
    RAISE EXCEPTION 'merchant forged a staff id' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 1b: 取值受约束；商户请求伪造不了员工记录（没有员工会话就写不了员工编号）';
  END;
  BEGIN
    INSERT INTO audit_log (tenant_id, actor_type, action, target_type) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','USER','x.y','z');
    RAISE EXCEPTION 'merchant wrote another tenant log' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 1c: 写不进别的租户的日志';
  END;
  BEGIN
    INSERT INTO audit_log (tenant_id, actor_type, action, target_type, metadata)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','USER','inquiry.export','inquiry', jsonb_build_object('body', repeat('x', 9000)));
    RAISE EXCEPTION 'oversized metadata accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO audit_log (tenant_id, actor_type, action, target_type, metadata)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','USER','inquiry.export','inquiry', '["a","b"]');
    RAISE EXCEPTION 'non-object metadata accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO audit_log (tenant_id, actor_type, action, target_type, request_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','USER','inquiry.export','inquiry', 'req id with spaces');
    RAISE EXCEPTION 'bad request id accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 1d: 变更摘要只能是限长的对象，请求编号有固定写法（不记正文）';
  END;
  -- 时间由数据库盖：回填的时间被忽略
  INSERT INTO audit_log (tenant_id, actor_type, action, target_type, created_at)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','SYSTEM','backfill.try','test','2020-01-01 00:00+00');
  IF EXISTS (SELECT 1 FROM audit_log WHERE action = 'backfill.try' AND created_at <> now()) THEN
    RAISE EXCEPTION 'backdated audit row' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1e: 审计时间由数据库盖，回填不了';
END $$;

-- =====================================================================
-- 2. 平台角色：员工与理由由会话上下文带上；冒用别的员工、没有员工会话都写不进
-- =====================================================================
SET ROLE app_platform;
RESET app.tenant_id;
RESET app.user_id;
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000009';
SET app.access_reason = '工单 #1024：核对商户的发布记录';
INSERT INTO audit_log (tenant_id, actor_type, action, target_type, target_id)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','STAFF','staff.access','site_release', gen_random_uuid());
INSERT INTO audit_log (tenant_id, actor_type, action, target_type)
VALUES (NULL,'SYSTEM','model_endpoint.disable','model_endpoint');
DO $$ BEGIN
  IF (SELECT count(*) FROM audit_log WHERE action = 'staff.access' AND actor_id = 'eeeeeeee-1111-0000-0000-000000000009'
        AND staff_id = 'eeeeeeee-1111-0000-0000-000000000009' AND access_reason = '工单 #1024：核对商户的发布记录') <> 1 THEN
    RAISE EXCEPTION 'staff row should carry staff, actor and reason from the session' USING ERRCODE='T0001'; END IF;
  IF (SELECT staff_id IS DISTINCT FROM 'eeeeeeee-1111-0000-0000-000000000009' OR access_reason IS NULL
        FROM audit_log WHERE action = 'model_endpoint.disable') THEN
    RAISE EXCEPTION 'platform-level row should carry the staff context' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2a: 运营台的写入自动带上 app_staff_id() 与 app_access_reason()；员工记录的操作者就是这位员工';
  INSERT INTO audit_log (tenant_id, actor_type, action, target_type, access_reason)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','STAFF','tenant.free_limit_adjust','tenant','商户申请多开一个自有域名，已核实');
  IF NOT EXISTS (SELECT 1 FROM audit_log WHERE action = 'tenant.free_limit_adjust' AND access_reason = '商户申请多开一个自有域名，已核实') THEN
    RAISE EXCEPTION 'explicit per-action reason should win' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2b: 具体动作可以写更细的理由';
  BEGIN
    INSERT INTO audit_log (tenant_id, actor_type, action, target_type, staff_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','STAFF','tenant.freeze','tenant','eeeeeeee-1111-0000-0000-000000000008');
    RAISE EXCEPTION 'impersonated another staff member' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','STAFF','eeeeeeee-1111-0000-0000-000000000008','tenant.freeze','tenant');
    RAISE EXCEPTION 'staff actor differs from session staff' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO audit_log (tenant_id, actor_type, action, target_type, access_reason)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','STAFF','tenant.freeze','tenant','看');
    RAISE EXCEPTION 'too-short reason accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2c: 不能冒用别的员工；员工记录的操作者必须是会话里的员工；理由至少 4 个字';
  END;
END $$;
RESET app.staff_id;
DO $$ BEGIN
  BEGIN
    INSERT INTO audit_log (tenant_id, actor_type, action, target_type) VALUES (NULL,'SYSTEM','x.y','z');
    RAISE EXCEPTION 'platform wrote without staff context' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2d: 平台角色没有员工会话时写不了审计日志';
  END;
END $$;
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000009';
RESET app.access_reason;
DO $$ BEGIN
  BEGIN
    INSERT INTO audit_log (tenant_id, actor_type, action, target_type) VALUES (NULL,'SYSTEM','x.y','z');
    RAISE EXCEPTION 'platform wrote without a reason' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2e: 平台角色没有理由时写不了审计日志';
  END;
END $$;
SET app.access_reason = '工单 #1024：核对商户的发布记录';

-- =====================================================================
-- 3. 只增不改：应用角色改不了、删不了；库所有者也清空不了；有日志的租户删不掉
-- =====================================================================
DO $$ BEGIN
  BEGIN
    UPDATE audit_log SET action = 'tampered';
    RAISE EXCEPTION 'platform updated audit log' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM audit_log;
    RAISE EXCEPTION 'platform deleted audit log' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 3a: 平台角色也改不了、删不了审计日志';
  END;
  BEGIN
    DELETE FROM tenant WHERE id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'tenant with audit rows deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'ok 3b: 有审计记录的租户删不掉（限制删除，日志不会被置空或级联删掉）';
  END;
END $$;
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    UPDATE audit_log SET action = 'tampered';
    RAISE EXCEPTION 'merchant updated audit log' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM audit_log;
    RAISE EXCEPTION 'merchant deleted audit log' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 3c: 商户改不了、删不了审计日志（I3 验收）';
  END;
  -- I3-05 商户能看本租户的：自己写的 4 条加运营台对本租户的 2 条；看不到平台级和别的租户的
  IF (SELECT count(*) FROM audit_log) <> 6 OR EXISTS (SELECT 1 FROM audit_log WHERE tenant_id IS DISTINCT FROM 'aaaaaaaa-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'merchant sees wrong audit rows: %', (SELECT count(*) FROM audit_log) USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3d: 商户能看本租户的全部日志（含运营台对本租户的操作），看不到平台级与别的租户的';
END $$;
RESET ROLE;
DO $$ BEGIN
  BEGIN
    TRUNCATE audit_log;
    RAISE EXCEPTION 'owner truncated audit log' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 3e: 库所有者也清空不了审计日志';
  END;
END $$;

-- =====================================================================
-- 4. 每日摘要：与会话时区无关；多一行摘要就变；每天只登记一次，只增不改
-- =====================================================================
SET ROLE app_platform;
DO $$
DECLARE
  v_day date := (now() AT TIME ZONE 'UTC')::date;
  d1 record;
  d2 record;
  d3 record;
BEGIN
  SET LOCAL TIME ZONE 'UTC';
  SELECT * INTO d1 FROM audit_log_day_digest(v_day);
  SET LOCAL TIME ZONE 'Asia/Ho_Chi_Minh';
  SELECT * INTO d2 FROM audit_log_day_digest(v_day);
  IF d1.digest <> d2.digest OR d1.row_count <> d2.row_count THEN
    RAISE EXCEPTION 'digest depends on session time zone' USING ERRCODE='T0001'; END IF;
  IF d1.row_count <> (SELECT count(*) FROM audit_log) OR d1.digest !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'digest row count wrong' USING ERRCODE='T0001'; END IF;
  INSERT INTO audit_log (tenant_id, actor_type, action, target_type) VALUES (NULL, 'SYSTEM', 'audit.digest', 'audit_digest');
  SELECT * INTO d3 FROM audit_log_day_digest(v_day);
  IF d3.digest = d1.digest OR d3.row_count <> d1.row_count + 1 THEN
    RAISE EXCEPTION 'digest should change when a row is added' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4a: 每日摘要与会话时区无关，多一行审计记录摘要就变';
  INSERT INTO audit_digest (day, row_count, digest, storage_key) VALUES (v_day, d3.row_count, d3.digest, 'audit-digest/' || v_day || '.json');
  BEGIN
    INSERT INTO audit_digest (day, row_count, digest, storage_key) VALUES (v_day, d3.row_count, d3.digest, 'audit-digest/dup.json');
    RAISE EXCEPTION 'two digests for one day' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE audit_digest SET digest = repeat('0', 64);
    RAISE EXCEPTION 'digest updated' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO audit_digest (day, row_count, digest, storage_key) VALUES (v_day - 1, 0, 'not-a-hash', 'k');
    RAISE EXCEPTION 'malformed digest' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 4b: 每天只登记一次摘要，登记后改不了，摘要必须是 SHA-256';
  END;
END $$;
SET ROLE app_user;
DO $$ BEGIN
  BEGIN
    PERFORM count(*) FROM audit_digest;
    RAISE EXCEPTION 'merchant read audit digests' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM * FROM audit_log_day_digest(current_date);
    RAISE EXCEPTION 'merchant computed a digest' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 4c: 商户看不到摘要登记，也不能调摘要函数';
  END;
END $$;

-- =====================================================================
-- 5. 登记与说明
-- =====================================================================
RESET ROLE;
RESET app.tenant_id;
RESET app.user_id;
RESET app.staff_id;
RESET app.access_reason;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM table_registry WHERE table_name = 'audit_log' AND kind = 'TENANT' AND module = 'I3' AND append_only AND NOT public_read)
     OR NOT EXISTS (SELECT 1 FROM table_registry WHERE table_name = 'audit_digest' AND kind = 'PLATFORM' AND module = 'I3' AND append_only) THEN
    RAISE EXCEPTION 'registry rows wrong' USING ERRCODE='T0001'; END IF;
  IF obj_description('audit_log'::regclass, 'pg_class') NOT LIKE 'I3 %' OR obj_description('audit_digest'::regclass, 'pg_class') NOT LIKE 'I3 %' THEN
    RAISE EXCEPTION 'table comments should start with the module code' USING ERRCODE='T0001'; END IF;
  IF col_description('audit_log'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'audit_log'::regclass AND attname = 'ip')) NOT LIKE 'PII%' THEN
    RAISE EXCEPTION 'audit_log.ip should be marked PII' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'audit_log'::regclass AND tgname IN ('audit_log_append_only', 'audit_log_no_truncate', 'audit_log_context')) <> 3 THEN
    RAISE EXCEPTION 'audit_log triggers missing' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5: 登记在 I3 名下；说明以模块编号开头；来源地址标了 PII；改删、清空、上下文三个触发器都在';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
