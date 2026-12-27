-- =====================================================================
-- 1346_a1_email_code_limits.sql 的断言：a1_email_code_refused_until(bytea, timestamptz)
-- 参数是登录邮箱的 SHA-256。app_auth 只能问“这个邮箱最早什么时候能再要一个验证码”（现在就能要为 NULL），仍然读不到 login_event；
-- 有没有账号不影响答案；其他角色不能调用。任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

SET ROLE app_platform;
INSERT INTO user_account (id, email, display_name) VALUES ('aaaaaaaa-1346-0000-0000-000000000001','boss@lamp.example','A 老板');
-- boss（有账号）、nobody（没有账号）：10:00 起每三分钟错一次，10:42 是第 15 次。有账号的后十次已被账号暂停记为 locked_15m
INSERT INTO login_event (user_id, event, method, app, identifier_hash, failure_reason, created_at)
SELECT 'aaaaaaaa-1346-0000-0000-000000000001', 'LOGIN_FAILED', 'EMAIL_CODE', 'ADMIN', sha256('boss@lamp.example'),
       CASE WHEN n < 5 THEN 'wrong_code' ELSE 'locked_15m' END, timestamptz '2026-12-01 10:00:00Z' + n * interval '3 minutes'
  FROM generate_series(0, 14) n;
INSERT INTO login_event (event, method, app, identifier_hash, failure_reason, created_at)
SELECT 'LOGIN_FAILED', 'EMAIL_CODE', 'ADMIN', sha256('nobody@lamp.example'), 'wrong_code', timestamptz '2026-12-01 10:00:00Z' + n * interval '3 minutes'
  FROM generate_series(0, 14) n;
-- typos：错 14 次；ops：在运营台错 15 次；asker：10:30 起每分钟要一个码，共 5 个
INSERT INTO login_event (event, method, app, identifier_hash, failure_reason, created_at)
SELECT 'LOGIN_FAILED', 'EMAIL_CODE', 'ADMIN', sha256('typos@lamp.example'), 'wrong_code', timestamptz '2026-12-01 10:40:00Z' + n * interval '1 second'
  FROM generate_series(1, 14) n;
INSERT INTO login_event (event, method, app, identifier_hash, failure_reason, created_at)
SELECT 'LOGIN_FAILED', 'EMAIL_CODE', 'OPS', sha256('ops@lamp.example'), 'wrong_code', timestamptz '2026-12-01 10:40:00Z' + n * interval '1 second'
  FROM generate_series(1, 15) n;
INSERT INTO login_event (event, method, app, identifier_hash, created_at)
SELECT 'CODE_SENT', 'EMAIL_CODE', 'ADMIN', sha256('asker@lamp.example'), timestamptz '2026-12-01 10:30:00Z' + n * interval '1 minute'
  FROM generate_series(0, 4) n;
-- worker：同样要了 5 个，之后用验证码登录成功
INSERT INTO login_event (event, method, app, identifier_hash, created_at)
SELECT CASE WHEN n < 5 THEN 'CODE_SENT' ELSE 'LOGIN' END, 'EMAIL_CODE', 'ADMIN', sha256('worker@lamp.example'), timestamptz '2026-12-01 10:30:00Z' + n * interval '1 minute'
  FROM generate_series(0, 5) n;
RESET ROLE;

-- ---------- 1. 谁能调用 ----------
DO $$
DECLARE
  f oid := to_regprocedure('public.a1_email_code_refused_until(bytea, timestamptz)');
  r text;
BEGIN
  IF f IS NULL THEN RAISE EXCEPTION 'a1_email_code_refused_until(bytea, timestamptz) is missing' USING ERRCODE='T0001'; END IF;
  IF (SELECT prorettype <> 'timestamptz'::regtype OR proretset FROM pg_proc WHERE oid = f) THEN
    RAISE EXCEPTION 'must return one timestamptz and nothing else' USING ERRCODE='T0001'; END IF;
  -- 锁后再读必须是新快照：STABLE / IMMUTABLE 函数看不到刚提交的记录
  IF (SELECT provolatile FROM pg_proc WHERE oid = f) <> 'v' THEN RAISE EXCEPTION 'must be VOLATILE' USING ERRCODE='T0001'; END IF;
  IF NOT has_function_privilege('app_auth', f, 'EXECUTE') THEN RAISE EXCEPTION 'app_auth cannot execute' USING ERRCODE='T0001'; END IF;
  FOREACH r IN ARRAY ARRAY['app_user', 'app_public', 'app_retention'] LOOP
    IF has_function_privilege(r, f, 'EXECUTE') THEN RAISE EXCEPTION '% can execute', r USING ERRCODE='T0001'; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()) THEN
    RAISE EXCEPTION 'an advisory lock is already held before the first call' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1: 只返回一个时间；只有 app_auth 能调用';
END $$;

-- ---------- 2. 答案 ----------
SET ROLE app_auth;
DO $$
DECLARE
  who text;
BEGIN
  FOREACH who IN ARRAY ARRAY['boss@lamp.example', 'nobody@lamp.example'] LOOP
    IF a1_email_code_refused_until(sha256(who::bytea), '2026-12-01 10:42:01Z') IS DISTINCT FROM timestamptz '2026-12-01 10:57:00Z' THEN
      RAISE EXCEPTION '%: not paused until 10:57 right after the fifteenth wrong code', who USING ERRCODE='T0001'; END IF;
    IF a1_email_code_refused_until(sha256(who::bytea), '2026-12-01 10:56:59Z') IS DISTINCT FROM timestamptz '2026-12-01 10:57:00Z' THEN
      RAISE EXCEPTION '%: pause ended early', who USING ERRCODE='T0001'; END IF;
    IF a1_email_code_refused_until(sha256(who::bytea), '2026-12-01 10:57:01Z') IS NOT NULL THEN
      RAISE EXCEPTION '%: pause did not end', who USING ERRCODE='T0001'; END IF;
  END LOOP;
  FOREACH who IN ARRAY ARRAY['typos@lamp.example', 'ops@lamp.example', 'worker@lamp.example', 'fresh@lamp.example'] LOOP
    IF a1_email_code_refused_until(sha256(who::bytea), '2026-12-01 10:42:01Z') IS NOT NULL THEN
      RAISE EXCEPTION '% must not be paused', who USING ERRCODE='T0001'; END IF;
  END LOOP;
  IF a1_email_code_refused_until(sha256('asker@lamp.example'), '2026-12-01 10:34:01Z') IS DISTINCT FROM timestamptz '2026-12-01 10:45:00Z' THEN
    RAISE EXCEPTION 'a sixth code must wait until the first is 15 minutes old' USING ERRCODE='T0001'; END IF;
  IF a1_email_code_refused_until(sha256('asker@lamp.example'), '2026-12-01 10:45:01Z') IS NOT NULL THEN
    RAISE EXCEPTION 'four codes in the window must leave room for one more' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2: 两条限额都按邮箱算、按时结束，与有没有账号无关，运营台不算';
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND mode = 'ExclusiveLock' AND granted) THEN
    RAISE EXCEPTION 'no exclusive advisory lock is held after the call' USING ERRCODE='T0001'; END IF;
  BEGIN
    PERFORM 1 FROM login_event;
    RAISE EXCEPTION 'app_auth can read login_event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3: 同一邮箱的判断排队；app_auth 仍读不到 login_event';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
