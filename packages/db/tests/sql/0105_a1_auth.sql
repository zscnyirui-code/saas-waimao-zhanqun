-- =====================================================================
-- 0105_a1_auth.sql 的断言：认证角色 app_auth 的权限范围；会话、邀请码、验证因子、登录事件、法律文件接受记录
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-vn','Lamp VN Co., Ltd.','越南灯具厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-my','Kettle MY Sdn Bhd','马来西亚电水壶厂','MY','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','A 老板'),
 ('aaaaaaaa-1111-0000-0000-000000000003','sales@lamp.example','A 业务'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','B 老板'),
 ('cccccccc-1111-0000-0000-000000000009','ops@platform.example','平台同事');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','SALES'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO staff_account (user_id, role) VALUES ('cccccccc-1111-0000-0000-000000000009','SUPPORT');
INSERT INTO inquiry (tenant_id, channel, message) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','Need 200 lamps');
INSERT INTO invite_code (id, code_hash, code_hint, max_uses, expires_at, disabled_at) VALUES
 ('eeeeeeee-0000-0000-0000-000000000001', sha256('BETA-ONE'::bytea),     '-ONE', 1, NULL, NULL),
 ('eeeeeeee-0000-0000-0000-000000000002', sha256('BETA-EXPIRED'::bytea), 'IRED', 5, now() - interval '1 day', NULL),
 ('eeeeeeee-0000-0000-0000-000000000003', sha256('BETA-OFF'::bytea),     '-OFF', 5, NULL, now()),
 ('eeeeeeee-0000-0000-0000-000000000004', sha256('BETA-TWO'::bytea),     '-TWO', 2, now() + interval '30 days', NULL);
-- B 老板已有的会话和验证因子：后面用来证明认证流程动不了别人的
INSERT INTO session (id, user_id, token_hash, login_method, idle_expires_at, expires_at) VALUES
 ('bbbbbbbb-5555-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002', sha256('token-of-b'::bytea), 'EMAIL_CODE', now() + interval '336 hours', now() + interval '1440 hours');
INSERT INTO auth_factor (user_id, kind, secret_enc, verified_at) VALUES
 ('bbbbbbbb-1111-0000-0000-000000000002','TOTP','\x0102030405', now());
RESET ROLE;

-- ---------- 1. app_auth 是什么样的角色，能碰哪些表 ----------
DO $$
DECLARE
  r record;
  got text;
  want text := 'auth_factor:DELETE,auth_factor:INSERT,auth_factor:SELECT,invite_code:SELECT,login_event:INSERT,'
            || 'member_invite:SELECT,membership:SELECT,session:INSERT,session:SELECT,user_account:INSERT,user_account:SELECT';
  got_cols text;
  want_cols text := 'auth_factor(label,last_used_at,sign_count,used_at,verified_at),invite_code(used_count),'
                 || 'member_invite(accepted_by,status),session(idle_expires_at,last_seen_at,mfa_verified_at,reauth_at,revoked_at,revoked_reason),'
                 || 'user_account(email,email_verified_at,idp_subject,phone,phone_verified_at)';
BEGIN
  SELECT rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb INTO r FROM pg_roles WHERE rolname = 'app_auth';
  IF r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb THEN
    RAISE EXCEPTION 'app_auth must be a plain NOLOGIN role' USING ERRCODE='T0001'; END IF;
  -- 库所有者能切过去，但不继承
  IF NOT EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles o ON o.oid = m.member
                 WHERE g.rolname = 'app_auth' AND o.rolname = session_user AND m.set_option) THEN
    RAISE EXCEPTION 'owner cannot SET ROLE app_auth' USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid WHERE g.rolname = 'app_auth' AND m.inherit_option) THEN
    RAISE EXCEPTION 'someone inherits app_auth' USING ERRCODE='T0001'; END IF;
  -- app_auth 自己不是任何角色的成员
  IF EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles o ON o.oid = m.member WHERE o.rolname = 'app_auth') THEN
    RAISE EXCEPTION 'app_auth is a member of another role' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1a: app_auth 不能登录、不是超级用户、不能绕过行级安全；库所有者能切过去但不继承';

  -- 整表权限：一张不多、一张不少
  SELECT string_agg(table_name || ':' || privilege_type, ',' ORDER BY table_name, privilege_type) INTO got
  FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee = 'app_auth';
  IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'app_auth table grants: %', got USING ERRCODE='T0001'; END IF;
  -- 按列授予的修改权（整表权限带出来的列不算）
  SELECT string_agg(t || '(' || cols || ')', ',' ORDER BY t) INTO got_cols FROM (
    SELECT cp.table_name AS t, string_agg(cp.column_name, ',' ORDER BY cp.column_name) AS cols
    FROM information_schema.column_privileges cp
    WHERE cp.table_schema = 'public' AND cp.grantee = 'app_auth' AND cp.privilege_type = 'UPDATE'
    GROUP BY cp.table_name) s;
  IF got_cols IS DISTINCT FROM want_cols THEN RAISE EXCEPTION 'app_auth column grants: %', got_cols USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.column_privileges cp
             WHERE cp.table_schema = 'public' AND cp.grantee = 'app_auth' AND cp.privilege_type NOT IN ('SELECT', 'INSERT', 'UPDATE')) THEN
    RAISE EXCEPTION 'app_auth has REFERENCES or other column privileges' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1b: app_auth 的表权限与列权限恰好是身份相关的那几项';
END $$;

-- ---------- 2. app_auth 读不到任何业务数据 ----------
SET ROLE app_auth;
RESET app.tenant_id;
RESET app.user_id;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant', 'inquiry', 'fact', 'source_file', 'product', 'site', 'audit_log', 'staff_account',
                           'legal_acceptance', 'notification', 'workflow_run', 'model_call', 'table_registry'] LOOP
    BEGIN
      EXECUTE format('SELECT 1 FROM %I LIMIT 1', t);
      RAISE EXCEPTION 'app_auth can read %', t USING ERRCODE='T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, message) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','x');
    RAISE EXCEPTION 'app_auth can write inquiry' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2: app_auth 读不到租户、询盘、事实、审计日志等业务表，也写不进去';
END $$;

-- ---------- 3. 邀请码：查验、核销、限次数、限有效期、防重放 ----------
DO $$
DECLARE v_code uuid;
BEGIN
  PERFORM set_config('app.lookup_hash', encode(sha256('BETA-ONE'::bytea), 'hex'), true);
  -- 没设当前用户，也能按哈希查到邀请码（注册发生在有账号之前）
  SELECT id INTO v_code FROM invite_code
   WHERE code_hash = sha256('BETA-ONE'::bytea) AND disabled_at IS NULL AND (expires_at IS NULL OR expires_at > now()) AND used_count < max_uses;
  IF v_code IS NULL THEN RAISE EXCEPTION 'invite code lookup failed' USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM user_account WHERE lower(email) = 'new@merchant.example') THEN
    RAISE EXCEPTION 'unexpected account' USING ERRCODE='T0001'; END IF;

  INSERT INTO user_account (id, email, display_name, email_verified_at, invite_code_id)
  VALUES ('dddddddd-1111-0000-0000-000000000004', 'new@merchant.example', '新商户', now(), v_code);
  IF (SELECT used_count FROM invite_code WHERE id = v_code) <> 1 THEN
    RAISE EXCEPTION 'invite code not redeemed on signup' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3a: 认证流程能查验邀请码、新建账号；带码建账号即核销一次';

  BEGIN  -- 只限一次的码，第二个人用不了，账号也建不出来
    INSERT INTO user_account (email, display_name, invite_code_id) VALUES ('second@merchant.example', '第二个', v_code);
    RAISE EXCEPTION 'single-use invite code used twice' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 重放同一次注册：先撞上邮箱唯一键，不会多扣
    INSERT INTO user_account (email, display_name, invite_code_id)
    VALUES ('NEW@merchant.example', '新商户', 'eeeeeeee-0000-0000-0000-000000000004');
    RAISE EXCEPTION 'replayed signup created a second account' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM user_account WHERE email = 'second@merchant.example')
     OR (SELECT used_count FROM invite_code WHERE id = v_code) <> 1
     OR (SELECT used_count FROM invite_code WHERE id = 'eeeeeeee-0000-0000-0000-000000000004') <> 0 THEN
    RAISE EXCEPTION 'failed signup left traces' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3b: 超过次数的码用不了；重放的注册不会多扣次数';

  BEGIN
    INSERT INTO user_account (email, display_name, invite_code_id) VALUES ('late@merchant.example', '来晚了', 'eeeeeeee-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'expired invite code accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO user_account (email, display_name, invite_code_id) VALUES ('off@merchant.example', '被作废', 'eeeeeeee-0000-0000-0000-000000000003');
    RAISE EXCEPTION 'disabled invite code accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3c: 过期的、被作废的邀请码用不了';

  BEGIN
    UPDATE invite_code SET max_uses = 1000 WHERE id = v_code;
    RAISE EXCEPTION 'app_auth raised max_uses' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO invite_code (code_hash) VALUES (sha256('SELF-MADE'::bytea));
    RAISE EXCEPTION 'app_auth minted an invite code' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE invite_code SET used_count = used_count - 1 WHERE id = v_code;
    RAISE EXCEPTION 'used_count decreased' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  PERFORM set_config('app.lookup_hash', encode(sha256('BETA-TWO'::bytea), 'hex'), true);
  BEGIN
    UPDATE invite_code SET used_count = used_count + 2 WHERE id = 'eeeeeeee-0000-0000-0000-000000000004';
    RAISE EXCEPTION 'used_count jumped by two' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3d: 认证流程不能自己造码、改次数上限；已用次数只能一次加一';
END $$;

-- ---------- 4. 会话：只能给当前用户建、改当前用户的；令牌只存哈希 ----------
SET app.user_id = 'dddddddd-1111-0000-0000-000000000004';
DO $$
DECLARE n int;
BEGIN
  INSERT INTO session (id, user_id, token_hash, login_method, country, idle_expires_at, expires_at)
  VALUES ('dddddddd-5555-0000-0000-000000000004', 'dddddddd-1111-0000-0000-000000000004', sha256('token-of-d'::bytea), 'EMAIL_CODE', 'VN',
          now() + interval '336 hours', now() + interval '1440 hours');
  BEGIN
    INSERT INTO session (user_id, token_hash, login_method, idle_expires_at, expires_at)
    VALUES ('bbbbbbbb-1111-0000-0000-000000000002', sha256('forged'::bytea), 'EMAIL_CODE', now() + interval '1 day', now() + interval '2 days');
    RAISE EXCEPTION 'session created for another user' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4a: 只能给当前用户建会话';

  UPDATE session SET last_seen_at = now(), idle_expires_at = now() + interval '336 hours', reauth_at = now()
   WHERE id = 'dddddddd-5555-0000-0000-000000000004';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'cannot touch own session' USING ERRCODE='T0001'; END IF;
  UPDATE session SET revoked_at = now(), revoked_reason = 'KICKED' WHERE id = 'bbbbbbbb-5555-0000-0000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'revoked another user''s session' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4b: 能续自己的会话，踢不掉别人的';

  BEGIN
    UPDATE session SET expires_at = expires_at + interval '1 day' WHERE id = 'dddddddd-5555-0000-0000-000000000004';
    RAISE EXCEPTION 'session lifetime extended' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE session SET idle_expires_at = now() + interval '15 days' WHERE id = 'dddddddd-5555-0000-0000-000000000004';
    RAISE EXCEPTION 'idle window longer than 14 days' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM session WHERE id = 'dddddddd-5555-0000-0000-000000000004';
    RAISE EXCEPTION 'app_auth deleted a session' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4c: 最长有效期改不了，空闲期不能超过 14 天，会话记录删不掉';

  UPDATE session SET revoked_at = now(), revoked_reason = 'LOGOUT' WHERE id = 'dddddddd-5555-0000-0000-000000000004';
  BEGIN
    UPDATE session SET revoked_at = NULL, revoked_reason = NULL WHERE id = 'dddddddd-5555-0000-0000-000000000004';
    RAISE EXCEPTION 'revoked session restored' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 4d: 吊销是终局，不能恢复';
END $$;
-- 认出用户之前：按令牌哈希能查到会话
RESET app.user_id;
SELECT set_config('app.lookup_hash', encode(sha256('token-of-b'::bytea), 'hex'), true);
DO $$ BEGIN
  IF (SELECT user_id FROM session WHERE token_hash = sha256('token-of-b'::bytea)) IS DISTINCT FROM 'bbbbbbbb-1111-0000-0000-000000000002'::uuid THEN
    RAISE EXCEPTION 'session lookup by token hash failed' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4e: 没设当前用户时，按令牌哈希能查到会话';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    INSERT INTO session (user_id, token_hash, login_method, idle_expires_at, expires_at)
    VALUES ('aaaaaaaa-1111-0000-0000-000000000001', sha256('t1'::bytea), 'GOOGLE', now() + interval '336 hours', now() + interval '61 days');
    RAISE EXCEPTION 'session longer than 60 days' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO session (user_id, token_hash, login_method, idle_expires_at, expires_at)
    VALUES ('aaaaaaaa-1111-0000-0000-000000000001', sha256('token-of-b'::bytea), 'GOOGLE', now() + interval '1 day', now() + interval '2 days');
    RAISE EXCEPTION 'duplicate token hash' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO session (user_id, token_hash, login_method, idle_expires_at, expires_at)
    VALUES ('aaaaaaaa-1111-0000-0000-000000000001', 'plain-token'::bytea, 'GOOGLE', now() + interval '1 day', now() + interval '2 days');
    RAISE EXCEPTION 'non-hash token stored' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO session (user_id, token_hash, login_method, idle_expires_at, expires_at)
    VALUES ('aaaaaaaa-1111-0000-0000-000000000001', sha256('t2'::bytea), 'PASSWORD', now() + interval '1 day', now() + interval '2 days');
    RAISE EXCEPTION 'unknown login method' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 运营台的会话必须过了两步验证
    INSERT INTO session (user_id, app, token_hash, login_method, idle_expires_at, expires_at)
    VALUES ('cccccccc-1111-0000-0000-000000000009', 'OPS', sha256('ops-1'::bytea), 'EMAIL_CODE', now() + interval '1 day', now() + interval '2 days');
    RAISE EXCEPTION 'ops session without MFA' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO session (user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
  VALUES ('cccccccc-1111-0000-0000-000000000009', 'OPS', sha256('ops-2'::bytea), 'EMAIL_CODE', now(), now() + interval '1 day', now() + interval '2 days');
  BEGIN  -- 平台也改不了会话的归属
    UPDATE session SET user_id = 'aaaaaaaa-1111-0000-0000-000000000001' WHERE token_hash = sha256('ops-2'::bytea);
    RAISE EXCEPTION 'session moved to another user' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 4f: 最长 60 天、令牌哈希唯一且必须是哈希、登录方式取值、运营台会话必须两步验证、归属不可改';
END $$;
RESET ROLE;

-- 商户角色碰不到会话、验证因子、邀请码
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['session', 'auth_factor', 'invite_code'] LOOP
    BEGIN
      EXECUTE format('SELECT 1 FROM %I LIMIT 1', t);
      RAISE EXCEPTION 'tenant role can read %', t USING ERRCODE='T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 4g: 商户角色读不到会话、验证因子、邀请码';
END $$;
RESET ROLE;

-- ---------- 5. 验证因子：只能读写当前用户的；恢复码只能用一次 ----------
SET ROLE app_auth;
RESET app.tenant_id;
SET app.user_id = 'dddddddd-1111-0000-0000-000000000004';
DO $$
DECLARE v_code uuid;
BEGIN
  INSERT INTO auth_factor (user_id, kind, secret_enc) VALUES ('dddddddd-1111-0000-0000-000000000004', 'TOTP', '\xdeadbeef');
  INSERT INTO auth_factor (user_id, kind, credential_id, public_key, label)
  VALUES ('dddddddd-1111-0000-0000-000000000004', 'PASSKEY', '\x0a0b', '\x0c0d', '我的手机');
  INSERT INTO auth_factor (user_id, kind, code_hash) VALUES ('dddddddd-1111-0000-0000-000000000004', 'RECOVERY_CODE', sha256('r-1'::bytea))
  RETURNING id INTO v_code;
  IF (SELECT count(*) FROM auth_factor) <> 3 THEN RAISE EXCEPTION 'auth_factor leak across users' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO auth_factor (user_id, kind, code_hash) VALUES ('bbbbbbbb-1111-0000-0000-000000000002', 'RECOVERY_CODE', sha256('r-b'::bytea));
    RAISE EXCEPTION 'factor added to another user' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5a: 认证流程只看得见、只写得进当前用户的验证因子';

  BEGIN
    INSERT INTO auth_factor (user_id, kind, secret_enc) VALUES ('dddddddd-1111-0000-0000-000000000004', 'TOTP', '\xbeef');
    RAISE EXCEPTION 'two TOTP factors' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO auth_factor (user_id, kind) VALUES ('dddddddd-1111-0000-0000-000000000004', 'PASSKEY');
    RAISE EXCEPTION 'passkey without credential' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO auth_factor (user_id, kind, secret_enc) VALUES ('dddddddd-1111-0000-0000-000000000004', 'SMS', '\x01');
    RAISE EXCEPTION 'unknown factor kind' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE auth_factor SET secret_enc = '\x00' WHERE kind = 'TOTP';
    RAISE EXCEPTION 'secret overwritten in place' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5b: 一人一个验证器、因子的形状与种类受约束、密钥不能原地改';

  UPDATE auth_factor SET used_at = now() WHERE id = v_code AND used_at IS NULL;
  BEGIN
    UPDATE auth_factor SET used_at = NULL WHERE id = v_code;
    RAISE EXCEPTION 'recovery code reset' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE auth_factor SET used_at = now() WHERE kind = 'TOTP';
    RAISE EXCEPTION 'used_at set on a TOTP factor' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 5c: 恢复码只能用一次';
END $$;

-- ---------- 6. 账号：认证流程改本人的验证状态；商户请求只能改资料列 ----------
DO $$
DECLARE n int;
BEGIN
  UPDATE user_account SET phone = '+84901234567', phone_verified_at = now() WHERE id = 'dddddddd-1111-0000-0000-000000000004';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'cannot mark own phone verified' USING ERRCODE='T0001'; END IF;
  UPDATE user_account SET email_verified_at = now() WHERE id = 'bbbbbbbb-1111-0000-0000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'verified another user''s email' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE user_account SET display_name = 'x' WHERE id = 'dddddddd-1111-0000-0000-000000000004';
    RAISE EXCEPTION 'app_auth changed profile column' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM user_account WHERE id = 'dddddddd-1111-0000-0000-000000000004';
    RAISE EXCEPTION 'app_auth deleted an account' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 6a: 认证流程只能改当前用户的邮箱、手机号与验证时间';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$
DECLARE
  stmt text;
  n int;
BEGIN
  UPDATE user_account SET display_name = 'A 老板（改）', preferred_locale = 'en', time_zone = 'Asia/Ho_Chi_Minh';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'profile update touched % rows', n USING ERRCODE='T0001'; END IF;
  FOREACH stmt IN ARRAY ARRAY[
    $q$UPDATE user_account SET email = 'boss@kettle.example' WHERE id = app_user_id()$q$,
    $q$UPDATE user_account SET phone = '+60123456789' WHERE id = app_user_id()$q$,
    $q$UPDATE user_account SET email_verified_at = now() WHERE id = app_user_id()$q$,
    $q$UPDATE user_account SET phone_verified_at = now() WHERE id = app_user_id()$q$,
    $q$UPDATE user_account SET idp_subject = 'someone-else' WHERE id = app_user_id()$q$,
    $q$UPDATE user_account SET invite_code_id = NULL WHERE id = app_user_id()$q$,
    $q$INSERT INTO user_account (email, display_name) VALUES ('x@example.com', 'x')$q$
  ] LOOP
    BEGIN
      EXECUTE stmt;
      RAISE EXCEPTION 'tenant role was allowed to run: %', stmt USING ERRCODE='T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  BEGIN
    UPDATE user_account SET time_zone = 'not a zone!' WHERE id = app_user_id();
    RAISE EXCEPTION 'bad time zone accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 6b: 商户请求里只能改本人的称呼、语言、时区；邮箱、手机号、验证状态改不了';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    UPDATE user_account SET phone_verified_at = now() WHERE id = 'aaaaaaaa-1111-0000-0000-000000000001';
    RAISE EXCEPTION 'phone verified without a phone' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE user_account SET idp_subject = 'logto|u-001' WHERE id = 'aaaaaaaa-1111-0000-0000-000000000001';
  BEGIN
    UPDATE user_account SET idp_subject = 'logto|u-001' WHERE id = 'bbbbbbbb-1111-0000-0000-000000000002';
    RAISE EXCEPTION 'two accounts mirror the same identity' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE user_account SET invite_code_id = 'eeeeeeee-0000-0000-0000-000000000004' WHERE id = 'dddddddd-1111-0000-0000-000000000004';
    RAISE EXCEPTION 'invite code swapped after signup' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 6c: 没有手机号不能标“已验证”；身份服务的编号唯一；注册用的邀请码不可改';
END $$;
RESET ROLE;

-- ---------- 7. 登录事件：只增不改；认证流程只能追加；商户只看本人和本租户成员的 ----------
SET ROLE app_auth;
RESET app.tenant_id;
RESET app.user_id;
INSERT INTO login_event (user_id, session_id, event, method, country, accept_language, time_zone, ip, device_hash) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001', NULL, 'LOGIN', 'EMAIL_CODE', 'VN', 'vi-VN,vi;q=0.9', 'Asia/Ho_Chi_Minh', '203.0.113.7', sha256('device-a'::bytea)),
 ('aaaaaaaa-1111-0000-0000-000000000003', NULL, 'LOGIN', 'GOOGLE', 'CN', 'zh-CN', 'Asia/Shanghai', '198.51.100.9', NULL),
 ('bbbbbbbb-1111-0000-0000-000000000002', NULL, 'LOGIN', 'PHONE_CODE', 'MY', 'ms-MY', 'Asia/Kuala_Lumpur', '192.0.2.44', NULL),
 ('dddddddd-1111-0000-0000-000000000004', NULL, 'SIGNUP', 'EMAIL_CODE', 'VN', 'vi-VN', 'Asia/Ho_Chi_Minh', '203.0.113.8', sha256('device-d'::bytea));
INSERT INTO login_event (user_id, event, method, identifier_hash, failure_reason, ip) VALUES
 (NULL, 'LOGIN_FAILED', 'EMAIL_CODE', sha256('nobody@example.com'::bytea), 'unknown_account', '203.0.113.99'),
 (NULL, 'CODE_SENT', 'PHONE_CODE', sha256('+84900000000'::bytea), NULL, '203.0.113.99');
INSERT INTO login_event (user_id, event, method, app, country) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000003', 'LOGIN', 'EMAIL_CODE', 'OPS', 'MY');
DO $$ BEGIN
  BEGIN
    PERFORM 1 FROM login_event;
    RAISE EXCEPTION 'app_auth can read login_event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO login_event (event, method) VALUES ('LOGIN_FAILED', 'EMAIL_CODE');
    RAISE EXCEPTION 'failure without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO login_event (event) VALUES ('PASSWORD_CHANGED');
    RAISE EXCEPTION 'unknown login event' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE login_event SET country = 'US';
    RAISE EXCEPTION 'app_auth updated login_event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 7a: 认证流程只能追加登录事件，读不了、改不了；失败事件必须带原因';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM login_event) <> 2 THEN
    RAISE EXCEPTION 'owner of A sees % login events, expected own + teammate', (SELECT count(*) FROM login_event) USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM login_event WHERE user_id IS NULL OR user_id = 'bbbbbbbb-1111-0000-0000-000000000002' OR app = 'OPS') THEN
    RAISE EXCEPTION 'login_event leak' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO login_event (user_id, event, method) VALUES (app_user_id(), 'LOGIN', 'EMAIL_CODE');
    RAISE EXCEPTION 'tenant role forged a login event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 7b: 所有者能看到本人和本租户成员在商户后台的登录；看不到别的租户、认不出账号的尝试、运营台的登录';
END $$;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM login_event) <> 1 OR (SELECT min(country) FROM login_event) <> 'MY' THEN
    RAISE EXCEPTION 'tenant B sees wrong login events' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 7c: 另一个租户只看到自己的';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    UPDATE login_event SET country = 'US';
    RAISE EXCEPTION 'platform updated login_event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM login_event;
    RAISE EXCEPTION 'platform deleted login_event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 7d: 平台角色也没有改、删登录事件的权限';
END $$;
RESET ROLE;
-- 就算有人误把权限授回去，触发器照样拦
GRANT UPDATE, DELETE ON login_event TO app_platform;
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    UPDATE login_event SET country = 'US';
    RAISE EXCEPTION 'login_event updated' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    DELETE FROM login_event;
    RAISE EXCEPTION 'login_event deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
END $$;
RESET ROLE;
REVOKE UPDATE, DELETE ON login_event FROM app_platform;
DO $$ BEGIN
  BEGIN
    TRUNCATE login_event;
    RAISE EXCEPTION 'login_event truncated' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 7e: 触发器兜底：改、删、清空登录事件一律被拒（库所有者也不行）';
END $$;

-- ---------- 8. 法律文件接受记录：五类文件，不可改，商户不可删，跨租户写不进 ----------
SET ROLE app_user;
-- R-066：法务文档版本先登记，再记接受
RESET ROLE;
SET ROLE app_platform;
INSERT INTO legal_document_version (doc_type, version, effective_at) SELECT d, v, now() FROM unnest(ARRAY['TERMS', 'PRIVACY', 'DPA', 'AI_NOTICE', 'AUP']) AS d, unnest(ARRAY['2026-11', '2027-01']) AS v ON CONFLICT (doc_type, version) DO NOTHING;
RESET ROLE;
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by, ip)
SELECT 'aaaaaaaa-0000-0000-0000-000000000001', d, '2026-11', 'aaaaaaaa-1111-0000-0000-000000000001', '203.0.113.7'
FROM unnest(ARRAY['TERMS', 'PRIVACY', 'DPA', 'AI_NOTICE', 'AUP']) AS d;
DO $$ BEGIN
  BEGIN
    INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'AI_TERMS', '2026-11', 'aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'old doc_type AI_TERMS accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 8a: 五类法律文件都能记录接受；旧的 AI_NOTICE 取值已不存在';
  BEGIN
    INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'TERMS', '2026-11', 'aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'same version accepted twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- 文件更新后要重新接受：新版本是一条新记录
  INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'TERMS', '2027-01', 'aaaaaaaa-1111-0000-0000-000000000001');
  RAISE NOTICE 'ok 8b: 同一版本只记一次（重放无效），新版本另记一条';
  BEGIN
    UPDATE legal_acceptance SET accepted_at = now() - interval '1 year';
    RAISE EXCEPTION 'acceptance record edited' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM legal_acceptance;
    RAISE EXCEPTION 'acceptance record deleted by tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002', 'TERMS', '2026-11', 'aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'cross-tenant acceptance' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 8c: 接受记录商户改不了、删不了，也写不进别的租户';
END $$;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM legal_acceptance) <> 0 THEN RAISE EXCEPTION 'cross-tenant read of legal_acceptance' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 8d: 别的租户读不到';
END $$;
RESET ROLE;
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    UPDATE legal_acceptance SET doc_version = 'x';
    RAISE EXCEPTION 'platform edited acceptance record' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 8e: 平台也改不了接受记录';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
