-- =====================================================================
-- 0940_i6_drill_record.sql 的断言：恢复演练与泄露响应演练的记录
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出；满足时输出 ok N，最后一条是“全部测试通过”。
-- =====================================================================
SET client_min_messages = notice;

SET ROLE app_platform;
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000009';
SET app.access_reason = '季度演练';
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-my','Lamp MY Sdn Bhd','甲：马来西亚灯饰厂','MY','lighting','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','甲老板'),
 ('eeeeeeee-1111-0000-0000-000000000009','sre@platform.example','运维同事');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER');
INSERT INTO staff_account (user_id, role) VALUES ('eeeeeeee-1111-0000-0000-000000000009','PLATFORM_ADMIN');
INSERT INTO breach_incident (id, title, is_drill, discovered_at) VALUES
 ('b4b4b4b4-0000-0000-0000-000000000001','2026 下半年泄露响应演练', true, now() - interval '3 hours'),
 ('b4b4b4b4-0000-0000-0000-000000000002','真实事件：导出链接被转发', false, now() - interval '1 day');

-- =====================================================================
-- 1. 恢复演练：写恢复方式与恢复到的时刻；用时由数据库算；通过必须核对过数据
-- =====================================================================
INSERT INTO drill_record (id, kind, backup_type, recovery_point, started_at, finished_at, outcome, data_verified, findings, performed_by) VALUES
 ('d7d7d7d7-0000-0000-0000-000000000001','BACKUP_RESTORE','PITR', now() - interval '1 day', now() - interval '95 minutes', now() - interval '20 minutes',
  'PASSED', true, '恢复到昨天同一时刻，行数与校验和一致；脚本里有一步要手工确认，已记改进项', 'eeeeeeee-1111-0000-0000-000000000009');
DO $$ BEGIN
  IF (SELECT duration <> interval '75 minutes' FROM drill_record WHERE id = 'd7d7d7d7-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'duration should be computed by the database' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1a: 恢复演练记下恢复方式、恢复到的时刻与用时（数据库算出 75 分钟）';
  BEGIN
    INSERT INTO drill_record (kind, backup_type, recovery_point, started_at, finished_at, outcome)
    VALUES ('BACKUP_RESTORE','SNAPSHOT', now() - interval '1 day', now() - interval '1 hour', now(), 'PASSED');
    RAISE EXCEPTION 'passed restore without data verification' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO drill_record (kind, backup_type, started_at, finished_at, outcome, data_verified)
    VALUES ('BACKUP_RESTORE','SNAPSHOT', now() - interval '1 hour', now(), 'PASSED', true);
    RAISE EXCEPTION 'restore without recovery point' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO drill_record (kind, backup_type, recovery_point, started_at, finished_at, outcome)
    VALUES ('BACKUP_RESTORE','PITR', now() - interval '1 day', now() - interval '1 hour', now(), 'FAILED');
    RAISE EXCEPTION 'failed drill without findings' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO drill_record (kind, backup_type, recovery_point, started_at, finished_at, outcome, data_verified)
    VALUES ('BACKUP_RESTORE','PITR', now() - interval '1 day', now(), now() - interval '1 hour', 'PASSED', true);
    RAISE EXCEPTION 'finished before started' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO drill_record (kind, backup_type, recovery_point, started_at, finished_at, outcome, data_verified)
    VALUES ('BACKUP_RESTORE','PITR', now() - interval '1 day', now() - interval '1 hour', now() + interval '1 hour', 'PASSED', true);
    RAISE EXCEPTION 'finished in the future' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 1b: 通过的恢复演练必须核对过数据；必须写恢复到的时刻；失败要写问题；结束不早于开始、不晚于现在';
  END;
END $$;

-- =====================================================================
-- 2. 泄露响应演练：只能挂演练事件
-- =====================================================================
INSERT INTO drill_record (kind, breach_incident_id, started_at, finished_at, outcome, findings, performed_by) VALUES
 ('BREACH_RESPONSE','b4b4b4b4-0000-0000-0000-000000000001', now() - interval '3 hours', now() - interval '1 hour', 'PASSED',
  '72 小时内完成了马来西亚与越南的模拟报告', 'eeeeeeee-1111-0000-0000-000000000009');
DO $$ BEGIN
  RAISE NOTICE 'ok 2a: 泄露响应演练关联演练事件';
  BEGIN
    INSERT INTO drill_record (kind, breach_incident_id, started_at, finished_at, outcome)
    VALUES ('BREACH_RESPONSE','b4b4b4b4-0000-0000-0000-000000000002', now() - interval '3 hours', now(), 'PASSED');
    RAISE EXCEPTION 'drill attached to a real incident' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO drill_record (kind, backup_type, started_at, finished_at, outcome)
    VALUES ('BREACH_RESPONSE','PITR', now() - interval '3 hours', now(), 'PASSED');
    RAISE EXCEPTION 'breach drill with backup fields' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2b: 演练记录不能挂真实的泄露事件；泄露响应演练不写恢复方式';
  END;
  BEGIN
    UPDATE drill_record SET outcome = 'FAILED';
    RAISE EXCEPTION 'drill record edited' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM drill_record;
    RAISE EXCEPTION 'drill record deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2c: 演练记录只增不改';
  END;
END $$;
RESET ROLE;
DO $$ BEGIN
  BEGIN
    TRUNCATE drill_record;
    RAISE EXCEPTION 'owner truncated drill records' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 2d: 库所有者也清空不了演练记录';
  END;
END $$;

SET ROLE app_user;
RESET app.staff_id;
RESET app.access_reason;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    PERFORM count(*) FROM drill_record;
    RAISE EXCEPTION 'merchant read drill records' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 3: 商户读不到演练记录';
  END;
END $$;

RESET ROLE;
RESET app.tenant_id;
RESET app.user_id;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM table_registry WHERE table_name = 'drill_record' AND kind = 'PLATFORM' AND module = 'I6' AND append_only AND NOT public_read)
     OR obj_description('drill_record'::regclass, 'pg_class') NOT LIKE 'I6 %' THEN
    RAISE EXCEPTION 'registry or comment wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4: 登记在 I6 名下（只增不改），说明以模块编号开头';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
