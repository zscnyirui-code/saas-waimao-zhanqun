-- =====================================================================
-- 0955_auth_and_retention.sql 的断言：
--   1. R-036：app_auth 收紧查找策略（不设 app.lookup_* 查不到任何行；按 email/hash 只放出匹配那一行；系统账号禁建会话）；
--   2. R-054 & R-037：app_retention 到期清理专用通道（NOLOGIN、无登录成员、禁 UPDATE、DELETE 受法定下限保护、
--      app_purge_expired_login_events() 仅授权 app_platform 执行且拒 app_user）。
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据 ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001', 'auth-ret-a', 'Auth Ret A', '甲公司', 'MY', 'lighting', '1.0');
INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001', 'u1@example.com', '用户一', now()),
 ('aaaaaaaa-1111-0000-0000-000000000002', 'u2@example.com', '用户二', now());
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-1111-0000-0000-000000000001', 'OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-1111-0000-0000-000000000002', 'ADMIN');
INSERT INTO session (id, user_id, token_hash, login_method, idle_expires_at, expires_at) VALUES
 ('aaaaaaaa-5555-0000-0000-000000000001', 'aaaaaaaa-1111-0000-0000-000000000001', sha256('tok-u1'::bytea), 'EMAIL_CODE', now() + interval '1 day', now() + interval '7 days'),
 ('aaaaaaaa-5555-0000-0000-000000000002', 'aaaaaaaa-1111-0000-0000-000000000002', sha256('tok-u2'::bytea), 'EMAIL_CODE', now() + interval '1 day', now() + interval '7 days');
INSERT INTO invite_code (id, code_hash, code_hint, max_uses) VALUES
 ('eeeeeeee-0000-0000-0000-000000000001', sha256('CODE-U1'::bytea), 'C-U1', 1),
 ('eeeeeeee-0000-0000-0000-000000000002', sha256('CODE-U2'::bytea), 'C-U2', 1);
INSERT INTO member_invite (id, tenant_id, email, role, token_hash, invited_by) VALUES
 ('aaaaaaaa-8888-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'inv1@example.com', 'VIEWER', sha256('inv-tok-1'::bytea), 'aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-8888-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'inv2@example.com', 'SALES',  sha256('inv-tok-2'::bytea), 'aaaaaaaa-1111-0000-0000-000000000001');
RESET ROLE;

-- ---------- 1. R-036：app_auth 收紧查找策略 ----------
SET ROLE app_auth;
RESET app.user_id;
DO $$
DECLARE
  n_users int;
  n_sess int;
  n_codes int;
  n_minv int;
BEGIN
  SELECT count(*) INTO n_users FROM user_account;
  SELECT count(*) INTO n_sess  FROM session;
  SELECT count(*) INTO n_codes FROM invite_code;
  SELECT count(*) INTO n_minv  FROM member_invite;
  IF n_users <> 0 OR n_sess <> 0 OR n_codes <> 0 OR n_minv <> 0 THEN
    RAISE EXCEPTION 'app_auth saw rows without lookup key: users=% sess=% codes=% minv=%',
      n_users, n_sess, n_codes, n_minv USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 1a: app_auth 未设 app.user_id 与 app.lookup_* 时四张身份表全返回 0 行（杜绝整表导出）';

  PERFORM set_config('app.lookup_email', 'u1@example.com', true);
  SELECT count(*) INTO n_users FROM user_account;
  IF n_users <> 1 OR (SELECT email FROM user_account) IS DISTINCT FROM 'u1@example.com' THEN
    RAISE EXCEPTION 'lookup_email expected exactly 1 row (u1@example.com), got %', n_users USING ERRCODE = 'T0001';
  END IF;
  PERFORM set_config('app.lookup_email', '', true);

  PERFORM set_config('app.lookup_hash', encode(sha256('tok-u1'::bytea), 'hex'), true);
  SELECT count(*) INTO n_sess FROM session;
  IF n_sess <> 1 OR (SELECT user_id FROM session) IS DISTINCT FROM 'aaaaaaaa-1111-0000-0000-000000000001'::uuid THEN
    RAISE EXCEPTION 'lookup_hash expected exactly 1 session row for u1, got %', n_sess USING ERRCODE = 'T0001';
  END IF;
  PERFORM set_config('app.lookup_hash', '', true);
  RAISE NOTICE 'ok 1b: app.lookup_email 与 app.lookup_hash 分别精确放出匹配的那 1 行';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM staff_account WHERE user_id = '00000000-0000-4000-8000-000000000000' AND is_system = true
  ) THEN
    RAISE EXCEPTION 'system staff account (00000000-0000-4000-8000-000000000000, is_system=true) missing' USING ERRCODE = 'T0001';
  END IF;

  BEGIN
    INSERT INTO session (user_id, token_hash, login_method, idle_expires_at, expires_at)
    VALUES ('00000000-0000-4000-8000-000000000000', sha256('forged-sys-session'::bytea), 'EMAIL_CODE',
            now() + interval '1 hour', now() + interval '2 hours');
    RAISE EXCEPTION 'session created for system staff account' USING ERRCODE = 'T0001';
  -- 裁定（FRZ-04 负责人）：按本库惯例接受 42501，原有的 P0001 也认
  EXCEPTION WHEN raise_exception OR insufficient_privilege THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM session WHERE user_id = '00000000-0000-4000-8000-000000000000') THEN
    RAISE EXCEPTION 'a session row exists for the system staff account' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 1c: 系统员工账号存在且不可为其建立会话（触发器拒绝）';
END $$;
RESET ROLE;

-- ---------- 2. R-054 & R-037：app_retention 到期清理专用通道 ----------
DO $$
DECLARE
  r record;
  login_members int;
BEGIN
  SELECT rolcanlogin, rolsuper, rolbypassrls INTO r FROM pg_roles WHERE rolname = 'app_retention';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'role app_retention missing' USING ERRCODE = 'T0001';
  END IF;
  IF r.rolcanlogin OR r.rolsuper OR r.rolbypassrls THEN
    RAISE EXCEPTION 'app_retention must be NOLOGIN, non-superuser, non-bypassrls' USING ERRCODE = 'T0001';
  END IF;
  SELECT count(*) INTO login_members
  FROM pg_roles lr
  WHERE lr.rolname LIKE 'app!_login%' ESCAPE '!'
    AND pg_has_role(lr.rolname, 'app_retention', 'MEMBER');
  IF login_members <> 0 THEN
    RAISE EXCEPTION 'app_login* role has membership in app_retention' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 2a: app_retention 为 NOLOGIN/非超管/非 bypassrls，且任何登录角色均无其成员资格';
END $$;

SET ROLE app_platform;
INSERT INTO login_event (id, user_id, event, method, app, country, created_at) VALUES
 ('aaaaaaaa-9001-0000-0000-000000000001', 'aaaaaaaa-1111-0000-0000-000000000001', 'LOGIN', 'EMAIL_CODE', 'ADMIN', 'MY', now() - interval '25 months'),
 ('aaaaaaaa-9001-0000-0000-000000000002', 'aaaaaaaa-1111-0000-0000-000000000001', 'LOGIN', 'EMAIL_CODE', 'ADMIN', 'MY', now());
RESET ROLE;

SET ROLE app_retention;
DO $$
DECLARE
  deleted_n int;
BEGIN
  BEGIN
    UPDATE login_event SET country = 'SG' WHERE id = 'aaaaaaaa-9001-0000-0000-000000000001';
    RAISE EXCEPTION 'app_retention updated login_event' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  DELETE FROM login_event;
  GET DIAGNOSTICS deleted_n = ROW_COUNT;
  IF deleted_n <> 1 THEN
    RAISE EXCEPTION 'app_retention expected to delete 1 expired login_event (25 months old), deleted %', deleted_n USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 2b: app_retention 不能 UPDATE login_event，直接 DELETE 仅删 25 个月前过期行，当天行受 RLS 下限保护';
END $$;
RESET ROLE;

SET ROLE app_platform;
INSERT INTO login_event (id, user_id, event, method, app, country, created_at) VALUES
 ('aaaaaaaa-9001-0000-0000-000000000003', 'aaaaaaaa-1111-0000-0000-000000000001', 'LOGIN', 'EMAIL_CODE', 'ADMIN', 'MY', now() - interval '25 months');
DO $$
DECLARE
  purged int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM login_event WHERE id = 'aaaaaaaa-9001-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'today login_event should have survived retention DELETE' USING ERRCODE = 'T0001';
  END IF;

  SELECT app_purge_expired_login_events() INTO purged;
  IF purged <> 1 THEN
    RAISE EXCEPTION 'app_purge_expired_login_events() expected 1 purged row, got %', purged USING ERRCODE = 'T0001';
  END IF;
  IF EXISTS (SELECT 1 FROM login_event WHERE id = 'aaaaaaaa-9001-0000-0000-000000000003')
     OR NOT EXISTS (SELECT 1 FROM login_event WHERE id = 'aaaaaaaa-9001-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'app_purge_expired_login_events() deleted wrong rows' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 2c: app_platform 调用 app_purge_expired_login_events() 仅清理到期行并保留法定下限内的行';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$
BEGIN
  BEGIN
    PERFORM app_purge_expired_login_events();
    RAISE EXCEPTION 'app_user called app_purge_expired_login_events()' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2d: app_user 无权调用 app_purge_expired_login_events()';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
