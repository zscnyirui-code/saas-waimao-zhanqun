-- =====================================================================
-- 0110_a2_members.sql 的断言：成员角色、单独授权、成员邀请、平台员工代入、所有权转让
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
 ('aaaaaaaa-1111-0000-0000-000000000002','editor@lamp.example','A 编辑'),
 ('aaaaaaaa-1111-0000-0000-000000000003','sales@lamp.example','A 业务'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','B 老板'),
 ('dddddddd-1111-0000-0000-000000000005','both@agency.example','两边都在的人'),
 ('eeeeeeee-1111-0000-0000-000000000006','newcomer@lamp.example','被邀请的新人'),
 ('cccccccc-1111-0000-0000-000000000009','ops@platform.example','平台同事');
INSERT INTO membership (id, tenant_id, user_id, role) VALUES
 ('aaaaaaaa-6666-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-6666-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002','EDITOR'),
 ('aaaaaaaa-6666-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','SALES'),
 ('aaaaaaaa-6666-0000-0000-000000000005','aaaaaaaa-0000-0000-0000-000000000001','dddddddd-1111-0000-0000-000000000005','VIEWER'),
 ('bbbbbbbb-6666-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER'),
 ('bbbbbbbb-6666-0000-0000-000000000005','bbbbbbbb-0000-0000-0000-000000000002','dddddddd-1111-0000-0000-000000000005','ADMIN');
INSERT INTO staff_account (user_id, role) VALUES ('cccccccc-1111-0000-0000-000000000009','SUPPORT');

-- ---------- 1. 成员：六个角色、一个所有者、停用 ----------
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'] LOOP
    UPDATE membership SET role = r WHERE id = 'aaaaaaaa-6666-0000-0000-000000000005';
  END LOOP;
  FOREACH r IN ARRAY ARRAY['CONSULTANT', 'SUPPORT', 'owner', 'MEMBER'] LOOP
    BEGIN
      UPDATE membership SET role = r WHERE id = 'aaaaaaaa-6666-0000-0000-000000000005';
      RAISE EXCEPTION 'membership role % allowed', r USING ERRCODE='T0001';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 1a: 成员角色是 ROLES 里的六个，别的取值被拒绝';
  BEGIN
    UPDATE membership SET role = 'OWNER' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000002';
    RAISE EXCEPTION 'two owners in one tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
    RAISE EXCEPTION 'owner suspended' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE membership SET status = 'SUSPENDED' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000003';
    RAISE EXCEPTION 'suspended without time' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE membership SET status = 'REMOVED' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000003';
    RAISE EXCEPTION 'unknown membership status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1b: 一个租户只有一个所有者；所有者不能被停用；停用要有时间；状态取值受约束';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$
DECLARE n int;
BEGIN
  IF (SELECT count(*) FROM membership) <> 4 THEN RAISE EXCEPTION 'tenant A sees % memberships', (SELECT count(*) FROM membership) USING ERRCODE='T0001'; END IF;
  UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'cross-tenant membership update' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO membership (tenant_id, user_id, role) VALUES ('bbbbbbbb-0000-0000-0000-000000000002', 'aaaaaaaa-1111-0000-0000-000000000001', 'ADMIN');
    RAISE EXCEPTION 'joined another tenant by insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1c: 商户只看得见、改得到本租户的成员，也不能把自己塞进别的租户';
END $$;
RESET ROLE;

-- 认证流程：只能读当前用户自己的成员关系
SET ROLE app_auth;
RESET app.tenant_id;
RESET app.user_id;
DO $$ BEGIN
  IF (SELECT count(*) FROM membership) <> 0 THEN RAISE EXCEPTION 'app_auth sees memberships without a current user' USING ERRCODE='T0001'; END IF;
END $$;
SET app.user_id = 'dddddddd-1111-0000-0000-000000000005';
DO $$ BEGIN
  IF (SELECT count(*) FROM membership) <> 2 OR EXISTS (SELECT 1 FROM membership WHERE user_id <> 'dddddddd-1111-0000-0000-000000000005') THEN
    RAISE EXCEPTION 'app_auth membership scope wrong' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE membership SET role = 'OWNER' WHERE user_id = 'dddddddd-1111-0000-0000-000000000005';
    RAISE EXCEPTION 'app_auth changed a role' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO membership (tenant_id, user_id, role) VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'eeeeeeee-1111-0000-0000-000000000006', 'ADMIN');
    RAISE EXCEPTION 'app_auth created a membership' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1d: 认证流程只读得到当前用户自己在各租户的成员关系（一人多租户），不能改、不能建';
END $$;
RESET ROLE;

-- ---------- 2. 单独授权 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO role_grant (id, tenant_id, membership_id, permission, granted_by) VALUES
 ('aaaaaaaa-7777-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','site.publish','aaaaaaaa-1111-0000-0000-000000000001');
DO $$ BEGIN
  BEGIN
    INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','site.destroy','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'unknown permission granted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','site.publish','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'same permission granted twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 不能把授权挂到别的租户的成员上
    INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-6666-0000-0000-000000000005','quote.send','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'grant attached to another tenant''s member' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-6666-0000-0000-000000000005','quote.send','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'cross-tenant grant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2a: 授权的权限取值受约束；同一项不重复授；跨租户挂不上、写不进';

  BEGIN
    UPDATE role_grant SET permission = 'refund.create' WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
    RAISE EXCEPTION 'grant content edited' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    DELETE FROM role_grant WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
    RAISE EXCEPTION 'grant deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE role_grant SET revoked_at = now() WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
    RAISE EXCEPTION 'revoked without revoker' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE role_grant SET revoked_at = now(), revoked_by = 'aaaaaaaa-1111-0000-0000-000000000001' WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
  BEGIN
    UPDATE role_grant SET revoked_at = NULL, revoked_by = NULL WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
    RAISE EXCEPTION 'revoked grant restored' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  -- 撤销之后可以重新授
  INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','site.publish','aaaaaaaa-1111-0000-0000-000000000001');
  RAISE NOTICE 'ok 2b: 授权只能撤销，不能改、不能删、不能恢复；撤销后可以重新授';
END $$;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM role_grant) <> 0 THEN RAISE EXCEPTION 'cross-tenant read of role_grant' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2c: 别的租户读不到授权记录';
END $$;
RESET ROLE;

-- ---------- 3. 成员邀请 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO member_invite (id, tenant_id, email, role, token_hash, invited_by) VALUES
 ('aaaaaaaa-8888-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','newcomer@lamp.example','FINANCE', sha256('invite-token-1'::bytea),'aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-8888-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','other@lamp.example','VIEWER', sha256('invite-token-2'::bytea),'aaaaaaaa-1111-0000-0000-000000000001');
DO $$ BEGIN
  IF (SELECT expires_at - created_at FROM member_invite WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001') <> interval '168 hours' THEN
    RAISE EXCEPTION 'invite default validity is not 7 days' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','newcomer@lamp.example','VIEWER', sha256('invite-token-3'::bytea),'aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'two pending invites for one email' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','heir@lamp.example','OWNER', sha256('invite-token-4'::bytea),'aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'invited as OWNER' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by, expires_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','long@lamp.example','VIEWER', sha256('invite-token-5'::bytea),'aaaaaaaa-1111-0000-0000-000000000001', now() + interval '30 days');
    RAISE EXCEPTION 'invite valid for 30 days' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','Mixed@Lamp.example','VIEWER', sha256('invite-token-6'::bytea),'aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'non-normalized email' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by, status, accepted_by, accepted_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','pre@lamp.example','ADMIN', sha256('invite-token-7'::bytea),'aaaaaaaa-1111-0000-0000-000000000001',
            'ACCEPTED', 'aaaaaaaa-1111-0000-0000-000000000003', now());
    RAISE EXCEPTION 'invite born accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','dup@lamp.example','VIEWER', sha256('invite-token-1'::bytea),'aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'duplicate invite token' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE member_invite SET status = 'EXPIRED' WHERE id = 'aaaaaaaa-8888-0000-0000-000000000002';
    RAISE EXCEPTION 'live invite marked expired' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE member_invite SET role = 'ADMIN' WHERE id = 'aaaaaaaa-8888-0000-0000-000000000002';
    RAISE EXCEPTION 'invite role edited' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3a: 邀请默认 7 天有效且不能更长；同一邮箱只有一份待接受；不能邀请成所有者；内容不可改';
END $$;
RESET ROLE;

-- 一份已经过期的邀请（平台造数据：8 天前发的）
SET ROLE app_platform;
INSERT INTO member_invite (id, tenant_id, email, role, token_hash, invited_by, created_at, expires_at) VALUES
 ('aaaaaaaa-8888-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','late@lamp.example','VIEWER', sha256('invite-token-old'::bytea),
  'aaaaaaaa-1111-0000-0000-000000000001', now() - interval '192 hours', now() - interval '24 hours');
RESET ROLE;

-- 被邀请的人点开链接：没有租户上下文，走认证流程
SET ROLE app_auth;
RESET app.tenant_id;
SET app.user_id = 'eeeeeeee-1111-0000-0000-000000000006';
DO $$
DECLARE
  v record;
  n int;
BEGIN
  PERFORM set_config('app.lookup_hash', encode(sha256('invite-token-1'::bytea), 'hex'), true);
  SELECT id, tenant_id, role, status INTO v FROM member_invite WHERE token_hash = sha256('invite-token-1'::bytea);
  IF v.tenant_id IS DISTINCT FROM 'aaaaaaaa-0000-0000-0000-000000000001'::uuid OR v.role <> 'FINANCE' THEN
    RAISE EXCEPTION 'invite lookup by token hash failed' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 不能替别人接受
    UPDATE member_invite SET status = 'ACCEPTED', accepted_by = 'aaaaaaaa-1111-0000-0000-000000000003' WHERE id = v.id;
    RAISE EXCEPTION 'invite accepted on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 认证流程不能撤销邀请
    UPDATE member_invite SET status = 'REVOKED' WHERE id = v.id;
    RAISE EXCEPTION 'app_auth revoked an invite' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM set_config('app.lookup_hash', encode(sha256('invite-token-old'::bytea), 'hex'), true);
    UPDATE member_invite SET status = 'ACCEPTED', accepted_by = app_user_id() WHERE id = 'aaaaaaaa-8888-0000-0000-000000000009';
    RAISE EXCEPTION 'expired invite accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  PERFORM set_config('app.lookup_hash', encode(sha256('invite-token-1'::bytea), 'hex'), true);
  UPDATE member_invite SET status = 'ACCEPTED', accepted_by = app_user_id() WHERE id = v.id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'invite not accepted' USING ERRCODE='T0001'; END IF;
  IF (SELECT accepted_at FROM member_invite WHERE id = v.id) IS NULL THEN RAISE EXCEPTION 'accepted_at not stamped' USING ERRCODE='T0001'; END IF;
  -- 再接受一次：已经不是待接受，一行也动不了
  UPDATE member_invite SET status = 'ACCEPTED', accepted_by = app_user_id() WHERE id = v.id;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'invite accepted twice' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','self@lamp.example','ADMIN', sha256('self-invite'::bytea), app_user_id());
    RAISE EXCEPTION 'app_auth created an invite' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3b: 认证流程能按令牌哈希查验邀请，只能以当前用户的身份接受；过期的接受不了；接受只有一次；不能撤销、不能自己发';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$ BEGIN
  BEGIN  -- 平台也不能把已接受的邀请再用一遍
    UPDATE member_invite SET status = 'PENDING', accepted_by = NULL, accepted_at = NULL WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';
    RAISE EXCEPTION 'accepted invite reopened' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE member_invite SET status = 'EXPIRED' WHERE id = 'aaaaaaaa-8888-0000-0000-000000000009';
  RAISE NOTICE 'ok 3c: 已结束的邀请不能重开；到期的可以标为过期';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM member_invite) <> 0 THEN RAISE EXCEPTION 'cross-tenant read of member_invite' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO member_invite (tenant_id, email, role, token_hash, invited_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','mole@kettle.example','ADMIN', sha256('mole'::bytea),'bbbbbbbb-1111-0000-0000-000000000002');
    RAISE EXCEPTION 'cross-tenant invite' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3d: 别的租户读不到邀请，也不能往别的租户发邀请';
END $$;
RESET ROLE;

-- ---------- 4. 平台员工代入：平台申请，商户同意，默认只读，最长 2 小时 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    INSERT INTO support_access_grant (tenant_id, staff_user_id, reason)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-1111-0000-0000-000000000009','商户自己发起');
    RAISE EXCEPTION 'tenant created a support access grant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

SET ROLE app_platform;
INSERT INTO support_access_grant (id, tenant_id, staff_user_id, reason) VALUES
 ('aaaaaaaa-9999-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','cccccccc-1111-0000-0000-000000000009','排查域名验证失败'),
 ('aaaaaaaa-9999-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','cccccccc-1111-0000-0000-000000000009','排查表单投递'),
 ('aaaaaaaa-9999-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','cccccccc-1111-0000-0000-000000000009','排查发布失败');
DO $$ BEGIN
  IF (SELECT access_mode FROM support_access_grant WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001') <> 'READ_ONLY' THEN
    RAISE EXCEPTION 'support access is not read-only by default' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO support_access_grant (tenant_id, staff_user_id, reason)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','不是员工');
    RAISE EXCEPTION 'non-staff got a support access request' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO support_access_grant (tenant_id, staff_user_id, reason) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-1111-0000-0000-000000000009','  x ');
    RAISE EXCEPTION 'support access without a reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO support_access_grant (tenant_id, staff_user_id, reason, status, consent_via, decided_by, decided_at, expires_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-1111-0000-0000-000000000009','自带同意','APPROVED','ADMIN_CONSOLE',
            'aaaaaaaa-1111-0000-0000-000000000001', now(), now() + interval '1 hour');
    RAISE EXCEPTION 'support access born approved' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 平台不能替商户同意
    UPDATE support_access_grant SET status = 'APPROVED', consent_via = 'ADMIN_CONSOLE', decided_by = 'aaaaaaaa-1111-0000-0000-000000000001'
     WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'platform approved its own access request' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4a: 代入由平台申请，默认只读，必须写理由，申请人必须是员工；平台不能自带同意，也不能替商户同意';
END $$;
RESET ROLE;

-- 别的租户看不到、也同意不了
SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$
DECLARE n int;
BEGIN
  IF (SELECT count(*) FROM support_access_grant) <> 0 THEN RAISE EXCEPTION 'cross-tenant read of support_access_grant' USING ERRCODE='T0001'; END IF;
  UPDATE support_access_grant SET status = 'APPROVED', consent_via = 'ADMIN_CONSOLE', decided_by = app_user_id() WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'another tenant approved the access request' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4b: 别的租户看不到、也同意不了';
END $$;

SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$
DECLARE g support_access_grant;
BEGIN
  BEGIN  -- 同意人必须是当前登录的成员本人
    UPDATE support_access_grant SET status = 'APPROVED', consent_via = 'ADMIN_CONSOLE', decided_by = 'aaaaaaaa-1111-0000-0000-000000000003'
     WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'approval recorded under another member''s name' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE support_access_grant SET status = 'APPROVED', consent_via = 'ADMIN_CONSOLE', decided_by = app_user_id(), expires_at = now() + interval '3 hours'
     WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'support access longer than 2 hours' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE support_access_grant SET status = 'APPROVED', consent_via = 'TICKET', decided_by = app_user_id()
     WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'ticket consent without a ticket' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE support_access_grant SET status = 'APPROVED', decided_by = app_user_id() WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'approval without consent channel' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;

  UPDATE support_access_grant SET status = 'APPROVED', consent_via = 'ADMIN_CONSOLE', decided_by = app_user_id()
   WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  SELECT * INTO g FROM support_access_grant WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  IF g.status <> 'APPROVED' OR g.decided_at IS NULL OR g.expires_at - g.decided_at <> interval '2 hours' THEN
    RAISE EXCEPTION 'approved grant should last exactly 2 hours by default' USING ERRCODE='T0001'; END IF;
  -- 也可以给得更短
  UPDATE support_access_grant SET status = 'APPROVED', consent_via = 'ADMIN_CONSOLE', decided_by = app_user_id(), expires_at = now() + interval '30 minutes'
   WHERE id = 'aaaaaaaa-9999-0000-0000-000000000002';
  RAISE NOTICE 'ok 4c: 只有商户成员本人能同意；同意后默认 2 小时、可以更短、不能更长；经工单授权要有工单';

  BEGIN
    UPDATE support_access_grant SET expires_at = expires_at + interval '1 hour' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'approved window extended' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE support_access_grant SET access_mode = 'READ_WRITE' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'access mode widened after approval' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE support_access_grant SET status = 'EXPIRED' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'grant expired early' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    DELETE FROM support_access_grant WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'tenant deleted the grant record' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- 商户可以随时撤销；撤销后不能再同意
  UPDATE support_access_grant SET status = 'REVOKED', ended_by = app_user_id() WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  IF (SELECT ended_at FROM support_access_grant WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001') IS NULL THEN
    RAISE EXCEPTION 'ended_at not stamped' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE support_access_grant SET status = 'APPROVED', consent_via = 'ADMIN_CONSOLE', decided_by = app_user_id()
     WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'revoked grant approved again' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  -- 也可以直接拒绝
  UPDATE support_access_grant SET status = 'DENIED', decided_by = app_user_id() WHERE id = 'aaaaaaaa-9999-0000-0000-000000000003';
  RAISE NOTICE 'ok 4d: 同意之后范围和时限不能再放宽；商户可以拒绝、可以随时撤销，撤销后不能恢复；记录删不掉';
END $$;
RESET ROLE;

-- ---------- 5. 所有权转让：双方确认，冷静期 24 小时 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000003';   -- 业务员
DO $$ BEGIN
  BEGIN
    INSERT INTO ownership_transfer (tenant_id, kind, from_user_id, to_user_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','TRANSFER','aaaaaaaa-1111-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003');
    RAISE EXCEPTION 'non-owner started an ownership transfer' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO ownership_transfer (tenant_id, kind, from_user_id, to_user_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','TRANSFER','aaaaaaaa-1111-0000-0000-000000000003','aaaaaaaa-1111-0000-0000-000000000002');
    RAISE EXCEPTION 'transfer from someone who is not the owner' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO ownership_transfer (tenant_id, kind, from_user_id, to_user_id, ticket_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','RECOVERY','aaaaaaaa-1111-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003', gen_random_uuid());
    RAISE EXCEPTION 'tenant started an owner recovery' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5a: 转让只能由现任所有者本人发起；失联恢复只能由平台发起';
END $$;

SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000001';     -- 所有者
DO $$
DECLARE t ownership_transfer;
BEGIN
  BEGIN
    INSERT INTO ownership_transfer (tenant_id, kind, from_user_id, to_user_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','TRANSFER','aaaaaaaa-1111-0000-0000-000000000001','bbbbbbbb-1111-0000-0000-000000000002');
    RAISE EXCEPTION 'ownership handed to an outsider' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  INSERT INTO ownership_transfer (id, tenant_id, kind, from_user_id, to_user_id)
  VALUES ('aaaaaaaa-abab-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','TRANSFER','aaaaaaaa-1111-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002');
  SELECT * INTO t FROM ownership_transfer WHERE id = 'aaaaaaaa-abab-0000-0000-000000000001';
  IF t.status <> 'PENDING' OR t.from_confirmed_at IS NULL OR t.to_confirmed_at IS NOT NULL THEN
    RAISE EXCEPTION 'new transfer should carry only the owner''s confirmation' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO ownership_transfer (tenant_id, kind, from_user_id, to_user_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','TRANSFER','aaaaaaaa-1111-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003');
    RAISE EXCEPTION 'two open transfers' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 对方还没确认
    UPDATE ownership_transfer SET status = 'COOLING_OFF' WHERE id = t.id;
    RAISE EXCEPTION 'cooling-off started before both confirmed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 所有者不能替对方确认
    UPDATE ownership_transfer SET to_confirmed_at = now() WHERE id = t.id;
    RAISE EXCEPTION 'owner confirmed on behalf of the recipient' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5b: 接手的人必须是本租户成员；同时只有一件转让；发起即转出方确认；不能替对方确认，对方没确认进不了冷静期';
END $$;

SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000002';     -- 接手的人
DO $$
DECLARE t ownership_transfer;
BEGIN
  UPDATE ownership_transfer SET to_confirmed_at = '2000-01-01T00:00:00Z' WHERE id = 'aaaaaaaa-abab-0000-0000-000000000001';
  UPDATE ownership_transfer SET status = 'COOLING_OFF', cooling_off_until = now() WHERE id = 'aaaaaaaa-abab-0000-0000-000000000001';
  SELECT * INTO t FROM ownership_transfer WHERE id = 'aaaaaaaa-abab-0000-0000-000000000001';
  IF t.to_confirmed_at < '2026-01-01T00:00:00Z' THEN RAISE EXCEPTION 'confirmation time taken from the application' USING ERRCODE='T0001'; END IF;
  IF t.cooling_off_until - t.cooling_off_started_at <> interval '24 hours' THEN
    RAISE EXCEPTION 'transfer cooling-off is not 24 hours' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE ownership_transfer SET status = 'COMPLETED', completed_at = now() + interval '25 hours' WHERE id = t.id;
    RAISE EXCEPTION 'transfer completed during cooling-off' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  -- 想把冷静期改短：不报错，但也不生效
  UPDATE ownership_transfer SET cooling_off_until = now() - interval '1 minute', cooling_off_started_at = now() - interval '25 hours' WHERE id = t.id;
  IF (SELECT cooling_off_until FROM ownership_transfer WHERE id = t.id) <> t.cooling_off_until THEN
    RAISE EXCEPTION 'cooling-off shortened by the application' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE ownership_transfer SET status = 'COMPLETED' WHERE id = t.id;
    RAISE EXCEPTION 'transfer completed during cooling-off (2)' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE ownership_transfer SET to_user_id = 'aaaaaaaa-1111-0000-0000-000000000003' WHERE id = t.id;
    RAISE EXCEPTION 'recipient swapped mid-transfer' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 5c: 双方确认后冷静期正好 24 小时，由数据库计时；应用改不短，没到点完成不了';

  UPDATE ownership_transfer SET status = 'CANCELLED', cancelled_by = app_user_id() WHERE id = t.id;
  BEGIN
    UPDATE ownership_transfer SET status = 'COOLING_OFF' WHERE id = t.id;
    RAISE EXCEPTION 'cancelled transfer revived' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    DELETE FROM ownership_transfer WHERE id = t.id;
    RAISE EXCEPTION 'transfer record deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5d: 冷静期内可以取消；结束的转让不能再动，记录删不掉';
END $$;

SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM ownership_transfer) <> 0 THEN RAISE EXCEPTION 'cross-tenant read of ownership_transfer' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO ownership_transfer (tenant_id, kind, from_user_id, to_user_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','TRANSFER','aaaaaaaa-1111-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002');
    RAISE EXCEPTION 'cross-tenant ownership transfer' USING ERRCODE='T0001';
  -- 触发器先于行级安全的写入检查：别的租户的所有者它根本看不见，所以先被“转出方不是所有者”拦下
  EXCEPTION WHEN insufficient_privilege OR raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 5e: 别的租户读不到，也发起不了';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    INSERT INTO ownership_transfer (tenant_id, kind, from_user_id, to_user_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','RECOVERY','aaaaaaaa-1111-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003');
    RAISE EXCEPTION 'recovery without a ticket' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 5f: 失联恢复必须挂在工单上（72 小时冷静期的断言在 0140_a7_support.sql 里）';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
