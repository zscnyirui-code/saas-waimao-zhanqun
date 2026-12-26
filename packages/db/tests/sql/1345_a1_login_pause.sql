-- =====================================================================
-- 1345_a1_login_pause.sql 的断言：a1_login_paused_until(uuid, timestamptz)
-- app_auth 只能问“这个人的登录暂停到什么时候”（没暂停为 NULL），仍然读不到 login_event；其他角色不能调用。
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

SET ROLE app_platform;
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','A 老板'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','B 老板'),
 ('cccccccc-1111-0000-0000-000000000003','ops@platform.example','平台同事');
-- A：10:00 到 10:12 每三分钟错一次，第五次触发暂停；暂停期间又来 40 次，全部记为 locked_15m
INSERT INTO login_event (user_id, event, method, app, failure_reason, created_at)
SELECT 'aaaaaaaa-1111-0000-0000-000000000001', 'MFA_FAILED', 'TOTP', 'ADMIN', 'wrong_totp_code', timestamptz '2026-12-01 10:00:00Z' + n * interval '3 minutes'
  FROM generate_series(0, 4) n;
INSERT INTO login_event (user_id, event, method, app, failure_reason, created_at)
SELECT 'aaaaaaaa-1111-0000-0000-000000000001', 'MFA_FAILED', 'TOTP', 'ADMIN', 'locked_15m', timestamptz '2026-12-01 10:12:00Z' + n * interval '10 seconds'
  FROM generate_series(1, 40) n;
-- B：错四次
INSERT INTO login_event (user_id, event, method, app, failure_reason, created_at)
SELECT 'bbbbbbbb-1111-0000-0000-000000000002', 'LOGIN_FAILED', 'EMAIL_CODE', 'ADMIN', 'wrong_code', timestamptz '2026-12-01 10:11:00Z' + n * interval '1 second'
  FROM generate_series(1, 4) n;
-- 平台同事：在运营台错五次，与商户后台无关
INSERT INTO login_event (user_id, event, method, app, failure_reason, created_at)
SELECT 'cccccccc-1111-0000-0000-000000000003', 'MFA_FAILED', 'TOTP', 'OPS', 'wrong_totp_code', timestamptz '2026-12-01 10:11:00Z' + n * interval '1 second'
  FROM generate_series(1, 5) n;
RESET ROLE;

-- ---------- 1. 谁能调用 ----------
DO $$
DECLARE
  f oid := to_regprocedure('public.a1_login_paused_until(uuid, timestamptz)');
  r text;
BEGIN
  IF f IS NULL THEN RAISE EXCEPTION 'a1_login_paused_until(uuid, timestamptz) is missing' USING ERRCODE='T0001'; END IF;
  IF (SELECT prorettype FROM pg_proc WHERE oid = f) <> 'timestamptz'::regtype OR (SELECT proretset FROM pg_proc WHERE oid = f) THEN
    RAISE EXCEPTION 'must return one timestamptz and nothing else' USING ERRCODE='T0001'; END IF;
  IF NOT has_function_privilege('app_auth', f, 'EXECUTE') THEN RAISE EXCEPTION 'app_auth cannot execute' USING ERRCODE='T0001'; END IF;
  FOREACH r IN ARRAY ARRAY['app_user', 'app_public', 'app_retention'] LOOP
    IF has_function_privilege(r, f, 'EXECUTE') THEN RAISE EXCEPTION '% can execute', r USING ERRCODE='T0001'; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()) THEN
    RAISE EXCEPTION 'an advisory lock is already held before the first call' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1: 只返回一个时间；app_auth 能调用，app_user、app_public、app_retention 不能';
END $$;

-- ---------- 2. app_auth 得到的答案 ----------
SET ROLE app_auth;
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$
DECLARE
  a uuid := 'aaaaaaaa-1111-0000-0000-000000000001';
  until timestamptz := '2026-12-01 10:27:00Z';
BEGIN
  IF a1_login_paused_until(a, '2026-12-01 10:12:01Z') IS DISTINCT FROM until THEN RAISE EXCEPTION 'not paused right after the fifth failure' USING ERRCODE='T0001'; END IF;
  IF a1_login_paused_until(a, '2026-12-01 10:26:59Z') IS DISTINCT FROM until THEN RAISE EXCEPTION 'pause ended early or was prolonged' USING ERRCODE='T0001'; END IF;
  IF a1_login_paused_until(a, '2026-12-01 10:27:01Z') IS NOT NULL THEN RAISE EXCEPTION 'pause did not end' USING ERRCODE='T0001'; END IF;
  -- 时钟稍慢的那台服务器也要看到刚记下的失败
  IF a1_login_paused_until(a, '2026-12-01 10:11:59Z') IS DISTINCT FROM until THEN RAISE EXCEPTION 'failures stamped slightly later are ignored' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2: 暂停从第五次失败起满 15 分钟，期间的 40 次尝试既冲不掉也不延长';
END $$;

-- 同一个人的判断要排队：函数自己拿咨询锁（调用前没有，见第 1 段）。整个脚本是一个事务，这里验证不了锁何时释放
DO $$ BEGIN
  PERFORM a1_login_paused_until('aaaaaaaa-1111-0000-0000-000000000001', '2026-12-01 10:30:00Z');
  IF NOT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND mode = 'ExclusiveLock' AND granted) THEN
    RAISE EXCEPTION 'no exclusive advisory lock is held after the call' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3a: 调用后持有排他咨询锁';
END $$;
DO $$ BEGIN
  -- 锁后再读必须是新快照：STABLE / IMMUTABLE 函数沿用调用时的旧快照，看不到刚提交的失败
  IF (SELECT provolatile FROM pg_proc WHERE oid = to_regprocedure('public.a1_login_paused_until(uuid, timestamptz)')) <> 'v' THEN
    RAISE EXCEPTION 'must be VOLATILE' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3b: 函数是 VOLATILE';
END $$;

-- ---------- 3. 只答当前这个人；app_auth 仍读不到表 ----------
DO $$ BEGIN
  BEGIN
    PERFORM a1_login_paused_until('bbbbbbbb-1111-0000-0000-000000000002', '2026-12-01 10:12:00Z');
    RAISE EXCEPTION 'answered about somebody else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM login_event;
    RAISE EXCEPTION 'app_auth can read login_event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4: 问别人的暂停状态报权限错误；app_auth 仍读不到 login_event';
END $$;
SET app.user_id = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF a1_login_paused_until('bbbbbbbb-1111-0000-0000-000000000002', '2026-12-01 10:12:00Z') IS NOT NULL THEN
    RAISE EXCEPTION 'four failures, or another person''s failures, paused B' USING ERRCODE='T0001'; END IF;
END $$;
SET app.user_id = 'cccccccc-1111-0000-0000-000000000003';
DO $$ BEGIN
  IF a1_login_paused_until('cccccccc-1111-0000-0000-000000000003', '2026-12-01 10:12:00Z') IS NOT NULL THEN
    RAISE EXCEPTION 'ops console failures paused the merchant sign-in' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5: 错四次不暂停，A 的失败不影响 B，运营台的失败不影响商户后台';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    PERFORM a1_login_paused_until('aaaaaaaa-1111-0000-0000-000000000001', '2026-12-01 10:12:01Z');
    RAISE EXCEPTION 'app_user called the function' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 6: app_user 实际调用被拒';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
