-- =====================================================================
-- 0960_identity_and_retention.sql 的断言（二）：到期清理通道与保留期口径
--   1. R-054 app_retention：表权限只有 SELECT、DELETE；有 DELETE 的表都有给它的下限策略；对 tenant 只能读 id、closed_at、purged_at；
--      长期保留的表（删除记录、演练记录、审计摘要、开户编排记录、外部映射）它删不了；清理函数属主是它、定义者执行、固定 search_path，
--      EXECUTE 只授 app_platform；
--   2. 法定下限写在策略里，清理写错也删不到未到期的行：audit_log 24 个月；event_outbox 只删投递完成且满 90 天的（PENDING、DEAD 不删）；
--      统计明细可删“所属租户下线已超过 90 天”的；app_retention 改不了、清空不了；别的角色照样删不了只增不改的表；
--   3. R-055 保留期类别补全、RECORD_CLOSED 锚点、SPAM_INQUIRY 按最后往来起算、有法定下限的类别只能调长；删除记录按 run_key 防重放；
--   4. R-056 询盘清理日期只由触发器与平台程序写：商户插入时给的值被忽略，改它报 42501，普通员工也改不了，系统账号可以；
--   5. R-057 商户对不再发送名单没有 UPDATE。
-- 期望值来自 .eng/runtime/review/frz04-rulings-draft.md「### R-053」至「### R-057」。任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子 ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('a0961000-0000-4000-8000-000000000001', 'frz04-ret-a', 'Retention A Co., Ltd.', '保留甲', 'VN', 'lighting', '1.0'),
 ('c0961000-0000-4000-8000-000000000003', 'frz04-ret-c', 'Retention C Pte Ltd', '保留丙', 'SG', 'lighting', '1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('a0961000-1111-4000-8000-000000000001', 'ret-owner-a@example.com', '甲老板'),
 ('e0961000-1111-4000-8000-000000000001', 'ret-staff@platform.example', '保留期员工');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('a0961000-0000-4000-8000-000000000001', 'a0961000-1111-4000-8000-000000000001', 'OWNER');
INSERT INTO staff_account (user_id, role) VALUES ('e0961000-1111-4000-8000-000000000001', 'OPERATIONS');
-- 系统员工账号的固定编号（接口约定）
SELECT set_config('frz04.sys', '00000000-0000-4000-8000-000000000000', false);
RESET ROLE;

-- 丙已下线 100 天（造数时临时关掉租户表的用户触发器，把下线时刻往前拨）
ALTER TABLE tenant DISABLE TRIGGER USER;
SET ROLE app_platform;
UPDATE tenant SET status = 'CLOSED', closed_at = now() - interval '100 days' WHERE id = 'c0961000-0000-4000-8000-000000000003';
RESET ROLE;
ALTER TABLE tenant ENABLE TRIGGER USER;

-- ---------- 1. app_retention 的权限、策略与清理函数（目录核对） ----------
DO $$
DECLARE
  bad text;
  t text;
  n int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_retention') THEN
    RAISE EXCEPTION '没有 app_retention 角色' USING ERRCODE = 'T0001';
  END IF;
  SELECT string_agg(DISTINCT table_name || ':' || privilege_type, ', ') INTO bad
    FROM information_schema.role_table_grants WHERE grantee = 'app_retention' AND privilege_type NOT IN ('SELECT', 'DELETE');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'app_retention 有 SELECT、DELETE 之外的表权限：%', bad USING ERRCODE = 'T0001';
  END IF;
  FOREACH t IN ARRAY ARRAY['audit_log', 'login_event', 'event_outbox', 'analytics_event'] LOOP
    IF NOT has_table_privilege('app_retention', t, 'DELETE') THEN
      RAISE EXCEPTION 'app_retention 应能清理 %（有法定下限的只增不改表）', t USING ERRCODE = 'T0001';
    END IF;
  END LOOP;
  SELECT string_agg(DISTINCT g.table_name, ', ') INTO bad
    FROM information_schema.role_table_grants g
   WHERE g.grantee = 'app_retention' AND g.privilege_type = 'DELETE'
     AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = g.table_name
                        AND 'app_retention' = ANY (p.roles) AND p.cmd IN ('DELETE', 'ALL'));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'app_retention 能删却没有写着下限的策略：%', bad USING ERRCODE = 'T0001';
  END IF;
  FOREACH t IN ARRAY ARRAY['deletion_record', 'drill_record', 'audit_digest', 'provision_run', 'ext_tenant_map'] LOOP
    IF has_table_privilege('app_retention', t, 'DELETE') THEN
      RAISE EXCEPTION '% 长期保留（删除证明与凭证），app_retention 不应能删', t USING ERRCODE = 'T0001';
    END IF;
  END LOOP;
  IF has_table_privilege('app_retention', 'tenant', 'SELECT') THEN
    RAISE EXCEPTION 'app_retention 对 tenant 不应有整表 SELECT' USING ERRCODE = 'T0001';
  END IF;
  IF NOT (has_column_privilege('app_retention', 'tenant', 'id', 'SELECT') AND has_column_privilege('app_retention', 'tenant', 'closed_at', 'SELECT')
          AND has_column_privilege('app_retention', 'tenant', 'purged_at', 'SELECT')) THEN
    RAISE EXCEPTION 'app_retention 要能读 tenant 的 id、closed_at、purged_at（判断下线满 90 天）' USING ERRCODE = 'T0001';
  END IF;
  IF has_column_privilege('app_retention', 'tenant', 'legal_name', 'SELECT') OR has_column_privilege('app_retention', 'tenant', 'display_name_zh', 'SELECT') THEN
    RAISE EXCEPTION 'app_retention 对 tenant 只能读 id、closed_at、purged_at' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 1a: app_retention 只有 SELECT、DELETE，能删的表都有下限策略，长期保留的表删不了，对 tenant 只读三列';

  SELECT count(*) INTO n FROM pg_proc WHERE proowner = 'app_retention'::regrole;
  IF n = 0 THEN
    RAISE EXCEPTION '没有属主为 app_retention 的清理函数（R-037、R-054）' USING ERRCODE = 'T0001';
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO bad FROM pg_proc p
   WHERE p.proowner = 'app_retention'::regrole
     AND (NOT p.prosecdef
          OR NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c WHERE c ~ '^search_path=')
          OR has_function_privilege('app_user', p.oid, 'EXECUTE') OR has_function_privilege('app_public', p.oid, 'EXECUTE')
          OR has_function_privilege('app_auth', p.oid, 'EXECUTE') OR NOT has_function_privilege('app_platform', p.oid, 'EXECUTE'));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '这些清理函数不是“定义者执行、固定 search_path、EXECUTE 只授 app_platform”：%', bad USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 1b: 清理函数属主 app_retention、SECURITY DEFINER、固定 search_path，EXECUTE 只给 app_platform';
END $$;

-- ---------- 2. 法定下限写在策略里 ----------
-- 2a. audit_log：只能删 24 个月以前的（审计日志的时间由触发器盖，造数时临时关掉用户触发器往前拨）
ALTER TABLE audit_log DISABLE TRIGGER USER;
SET ROLE app_platform;
SELECT set_config('app.staff_id', 'e0961000-1111-4000-8000-000000000001', false), set_config('app.access_reason', 'FRZ-04 验收：保留期下限', false);
INSERT INTO audit_log (tenant_id, actor_type, action, target_type, created_at) VALUES
 ('a0961000-0000-4000-8000-000000000001', 'SYSTEM', 'frz04.retention_probe', 'tenant', now() - interval '25 months'),
 ('a0961000-0000-4000-8000-000000000001', 'SYSTEM', 'frz04.retention_probe', 'tenant', now() - interval '23 months'),
 ('a0961000-0000-4000-8000-000000000001', 'SYSTEM', 'frz04.retention_probe', 'tenant', now());
SELECT set_config('app.staff_id', '', false), set_config('app.access_reason', '', false);
RESET ROLE;
ALTER TABLE audit_log ENABLE TRIGGER USER;

SET ROLE app_platform;
DO $$
BEGIN
  PERFORM set_config('app.staff_id', 'e0961000-1111-4000-8000-000000000001', true), set_config('app.access_reason', 'FRZ-04 验收：平台删审计', true);
  BEGIN
    DELETE FROM audit_log WHERE action = 'frz04.retention_probe';
    RAISE EXCEPTION '运营角色删掉了审计日志' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2a: 运营角色照样删不了只增不改的审计日志';
END $$;
RESET ROLE;

SET ROLE app_retention;
DO $$
DECLARE
  n int;
BEGIN
  BEGIN
    UPDATE audit_log SET action = 'frz04.tampered' WHERE action = 'frz04.retention_probe';
    RAISE EXCEPTION 'app_retention 改了审计日志' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    TRUNCATE audit_log;
    RAISE EXCEPTION 'app_retention 清空了审计日志' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  DELETE FROM audit_log WHERE action = 'frz04.retention_probe';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN
    RAISE EXCEPTION 'app_retention 应只删掉 24 个月以前的那 1 条审计日志，实际删了 %', n USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 2b: app_retention 改不了、清空不了审计日志；DELETE 不带条件也只删到 24 个月以前的行';
END $$;
RESET ROLE;

-- 2b. event_outbox：只删投递完成（DELIVERED）且创建满 90 天的；PENDING 永不按期限删，DEAD 不自动删
ALTER TABLE event_outbox DISABLE TRIGGER USER;
ALTER TABLE event_delivery DISABLE TRIGGER USER;
SET ROLE app_platform;
INSERT INTO event_outbox (id, tenant_id, type, occurred_at, actor_type, payload, created_at) VALUES
 ('a0961000-e000-4000-8000-000000000001', 'a0961000-0000-4000-8000-000000000001', 'kyb.decided', now() - interval '100 days', 'SYSTEM', '{}', now() - interval '100 days'),
 ('a0961000-e000-4000-8000-000000000002', 'a0961000-0000-4000-8000-000000000001', 'kyb.decided', now() - interval '100 days', 'SYSTEM', '{}', now() - interval '100 days'),
 ('a0961000-e000-4000-8000-000000000003', 'a0961000-0000-4000-8000-000000000001', 'kyb.decided', now() - interval '100 days', 'SYSTEM', '{}', now() - interval '100 days'),
 ('a0961000-e000-4000-8000-000000000004', 'a0961000-0000-4000-8000-000000000001', 'kyb.decided', now() - interval '10 days', 'SYSTEM', '{}', now() - interval '10 days');
INSERT INTO event_delivery (tenant_id, event_id, seq, status, delivered_at)
SELECT o.tenant_id, o.id, o.seq,
       CASE o.id WHEN 'a0961000-e000-4000-8000-000000000002' THEN 'PENDING' WHEN 'a0961000-e000-4000-8000-000000000003' THEN 'DEAD' ELSE 'DELIVERED' END,
       CASE WHEN o.id IN ('a0961000-e000-4000-8000-000000000001', 'a0961000-e000-4000-8000-000000000004') THEN now() END
  FROM event_outbox o WHERE o.id::text LIKE 'a0961000-e000-%';
RESET ROLE;
ALTER TABLE event_delivery ENABLE TRIGGER USER;
ALTER TABLE event_outbox ENABLE TRIGGER USER;

SET ROLE app_retention;
DO $$
DECLARE
  n int;
BEGIN
  DELETE FROM event_outbox WHERE id::text LIKE 'a0961000-e000-%';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN
    RAISE EXCEPTION 'app_retention 应只删掉投递完成且满 90 天的 1 条事件，实际删了 %', n USING ERRCODE = 'T0001';
  END IF;
END $$;
RESET ROLE;
SET ROLE app_platform;
DO $$
DECLARE
  left_ids text;
BEGIN
  SELECT string_agg(right(id::text, 1), ',' ORDER BY id) INTO left_ids FROM event_outbox WHERE id::text LIKE 'a0961000-e000-%';
  IF left_ids IS DISTINCT FROM '2,3,4' THEN
    RAISE EXCEPTION '剩下的事件应是待投递、放弃、10 天前已投递的三条，实际 %', left_ids USING ERRCODE = 'T0001';
  END IF;
  IF EXISTS (SELECT 1 FROM event_delivery WHERE event_id = 'a0961000-e000-4000-8000-000000000001') THEN
    RAISE EXCEPTION '删掉的事件的投递状态行没有随外键级联删除' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 2c: 领域事件只删投递完成且满 90 天的，待投递与放弃的保留（R-055 DOMAIN_EVENT）';
END $$;
RESET ROLE;

-- 2c. 统计明细：所属租户下线已超过 90 天的可以删，正常租户的删不到
SET ROLE app_platform;
INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path, country) VALUES
 ('a0961000-0000-4000-8000-000000000001', 'PAGE_VIEW', repeat('a', 64), '/', 'DE'),
 ('c0961000-0000-4000-8000-000000000003', 'PAGE_VIEW', repeat('c', 64), '/', 'DE');
RESET ROLE;
SET ROLE app_retention;
DO $$
DECLARE
  n int;
BEGIN
  BEGIN
    PERFORM legal_name FROM tenant LIMIT 1;
    RAISE EXCEPTION 'app_retention 读到了 tenant.legal_name' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  DELETE FROM analytics_event WHERE tenant_id IN ('a0961000-0000-4000-8000-000000000001', 'c0961000-0000-4000-8000-000000000003');
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN
    RAISE EXCEPTION '应只删掉下线已超过 90 天的租户丙的那 1 条统计明细，实际删了 %', n USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 2d: 统计明细只能删下线超过 90 天的租户的（R-053、R-054）；app_retention 读不到租户资料列';
END $$;
RESET ROLE;

-- ---------- 3. R-055 保留期类别与下限；删除记录防重放 ----------
SET ROLE app_platform;
DO $$
DECLARE
  r record;
  want record;
BEGIN
  PERFORM set_config('app.staff_id', 'e0961000-1111-4000-8000-000000000001', true), set_config('app.access_reason', 'FRZ-04 验收：保留期口径', true);
  FOR want IN
    SELECT * FROM (VALUES
      ('DOMAIN_EVENT', interval '90 days', NULL::text),
      ('NOTIFICATION', interval '13 months', NULL),
      ('ASSISTANT_MESSAGE', interval '30 days', NULL),
      ('SOCIAL_PUBLISH_EVIDENCE', interval '24 months', NULL),
      ('ABUSE_REPORT_PII', interval '24 months', 'RECORD_CLOSED'),
      ('OFFICIAL_REQUEST', interval '7 years', 'RECORD_CLOSED'),
      ('DATA_SUBJECT_REQUEST', interval '24 months', 'RECORD_CLOSED'),
      ('SOCIAL_ACCOUNT_PII', interval '90 days', NULL),
      ('AI_EDIT_REQUEST', interval '13 months', NULL)
    ) AS v(category, retention, anchor)
  LOOP
    SELECT * INTO r FROM retention_policy WHERE data_category = want.category AND country IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'retention_policy 缺类别 %', want.category USING ERRCODE = 'T0001';
    END IF;
    IF r.retention IS DISTINCT FROM want.retention THEN
      RAISE EXCEPTION '% 的保留期应为 %，实际 %', want.category, want.retention, r.retention USING ERRCODE = 'T0001';
    END IF;
    IF want.anchor IS NOT NULL AND r.anchor IS DISTINCT FROM want.anchor THEN
      RAISE EXCEPTION '% 应从 % 起算，实际 %', want.category, want.anchor, r.anchor USING ERRCODE = 'T0001';
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM retention_policy WHERE data_category = 'PAGE_VERSION' AND country IS NULL) THEN
    RAISE EXCEPTION 'retention_policy 缺类别 PAGE_VERSION' USING ERRCODE = 'T0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM retention_policy WHERE data_category = 'SUPPRESSION_LIST' AND country IS NULL AND anchor = 'TENANT_LIFETIME' AND retention IS NULL) THEN
    RAISE EXCEPTION 'SUPPRESSION_LIST 应保留到租户存续期结束（TENANT_LIFETIME）' USING ERRCODE = 'T0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM retention_policy WHERE data_category = 'DOMAIN_EVENT' AND country IS NULL AND merchant_adjustable = 'NO') THEN
    RAISE EXCEPTION 'DOMAIN_EVENT 商户不可调' USING ERRCODE = 'T0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM retention_policy WHERE data_category IN ('SOCIAL_PUBLISH_EVIDENCE') AND country IS NULL AND is_minimum)
     OR NOT EXISTS (SELECT 1 FROM retention_policy WHERE data_category IN ('OFFICIAL_REQUEST') AND country IS NULL AND is_minimum) THEN
    RAISE EXCEPTION 'SOCIAL_PUBLISH_EVIDENCE、OFFICIAL_REQUEST 是“不少于”的期限（is_minimum）' USING ERRCODE = 'T0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM retention_policy WHERE data_category = 'SPAM_INQUIRY' AND country IS NULL AND anchor = 'LAST_ACTIVITY' AND retention = interval '30 days') THEN
    RAISE EXCEPTION 'SPAM_INQUIRY 应按最后一次往来起算 30 天' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 3a: R-055 新增的保留期类别与默认期限、RECORD_CLOSED 锚点、SPAM_INQUIRY 按最后往来起算';

  FOR want IN
    SELECT * FROM (VALUES
      ('AUDIT_LOG', interval '23 months', interval '36 months'),
      ('PAYMENT_RECORD', interval '6 years', interval '8 years'),
      ('WALLET_RECORD', interval '6 years', interval '8 years'),
      ('SOCIAL_PUBLISH_EVIDENCE', interval '23 months', interval '30 months'),
      ('OFFICIAL_REQUEST', interval '6 years', interval '8 years')
    ) AS v(category, too_short, longer)
  LOOP
    BEGIN
      UPDATE retention_policy SET retention = want.too_short WHERE data_category = want.category AND country IS NULL;
      RAISE EXCEPTION '% 被调到低于法定下限（%）', want.category, want.too_short USING ERRCODE = 'T0001';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    UPDATE retention_policy SET retention = want.longer WHERE data_category = want.category AND country IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION '% 调长到 % 没有生效', want.category, want.longer USING ERRCODE = 'T0001';
    END IF;
  END LOOP;
  RAISE NOTICE 'ok 3b: 有法定下限的类别只能调长（CHECK 拒绝低于下限）';

  INSERT INTO deletion_record (run_key, basis, data_category, cutoff, retention, rows_deleted, outcome, started_at, finished_at)
  VALUES ('frz04:retention:domain-event:0001', 'RETENTION_EXPIRED', 'DOMAIN_EVENT', now() - interval '90 days', interval '90 days', 1, 'SUCCEEDED', now(), now());
  BEGIN
    INSERT INTO deletion_record (run_key, basis, data_category, cutoff, retention, rows_deleted, outcome, started_at, finished_at)
    VALUES ('frz04:retention:domain-event:0001', 'RETENTION_EXPIRED', 'DOMAIN_EVENT', now() - interval '90 days', interval '90 days', 1, 'SUCCEEDED', now(), now());
    RAISE EXCEPTION '同一次清理（run_key 相同）重放后记了两条删除记录' USING ERRCODE = 'T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3c: 删除记录接受新类别，同一 run_key 重放只记一次';
END $$;
RESET ROLE;

-- ---------- 4. R-056 询盘的清理日期只由触发器与平台程序写 ----------
SET ROLE app_user;
DO $$
DECLARE
  d date;
BEGIN
  PERFORM set_config('app.tenant_id', 'a0961000-0000-4000-8000-000000000001', true),
          set_config('app.user_id', 'a0961000-1111-4000-8000-000000000001', true),
          set_config('app.initiator', 'MEMBER', true);
  INSERT INTO inquiry (id, tenant_id, channel, message, buyer_email, pii_purge_after)
  VALUES ('a0961000-d100-4000-8000-000000000001', 'a0961000-0000-4000-8000-000000000001', 'WEB_FORM', 'Need 500 pcs', 'buyer@example.com', DATE '2099-01-01');
  SELECT pii_purge_after INTO d FROM inquiry WHERE id = 'a0961000-d100-4000-8000-000000000001';
  IF d IS NULL OR d = DATE '2099-01-01' THEN
    RAISE EXCEPTION '商户插入询盘时给的清理日期应被忽略、由触发器算，实际 %', d USING ERRCODE = 'T0001';
  END IF;
  BEGIN
    UPDATE inquiry SET pii_purge_after = DATE '2099-01-01' WHERE id = 'a0961000-d100-4000-8000-000000000001';
    RAISE EXCEPTION '商户改了询盘的清理日期' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('app.user_id', '', true), set_config('app.initiator', 'SYSTEM', true);
  BEGIN
    UPDATE inquiry SET pii_purge_after = DATE '2099-01-01' WHERE id = 'a0961000-d100-4000-8000-000000000001';
    RAISE EXCEPTION '租户内程序会话改了询盘的清理日期（只许平台程序）' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4a: 商户（成员会话与程序会话）插入时给的清理日期被忽略，改它报 42501';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$
BEGIN
  PERFORM set_config('app.staff_id', 'e0961000-1111-4000-8000-000000000001', true), set_config('app.access_reason', 'FRZ-04 验收：员工改清理日期', true);
  BEGIN
    UPDATE inquiry SET pii_purge_after = DATE '2099-01-01' WHERE id = 'a0961000-d100-4000-8000-000000000001';
    RAISE EXCEPTION '普通员工改了询盘的清理日期（只许平台程序）' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('app.staff_id', current_setting('frz04.sys'), true), set_config('app.access_reason', 'system:retention.recompute:run-0001', true);
  UPDATE inquiry SET pii_purge_after = current_date + 400 WHERE id = 'a0961000-d100-4000-8000-000000000001';
  IF NOT FOUND OR (SELECT pii_purge_after FROM inquiry WHERE id = 'a0961000-d100-4000-8000-000000000001') <> current_date + 400 THEN
    RAISE EXCEPTION '平台程序（系统账号）按租户设置重算清理日期没有生效' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 4b: 普通员工改不了清理日期，平台程序可以重算';
END $$;
RESET ROLE;

-- ---------- 5. R-057 商户对不再发送名单没有 UPDATE ----------
DO $$
BEGIN
  IF has_table_privilege('app_user', 'suppression_list', 'UPDATE') THEN
    RAISE EXCEPTION '商户角色不应有 suppression_list 的 UPDATE（按买家删除时只由平台程序抹掉备注）' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 5: 商户对不再发送名单没有 UPDATE';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
