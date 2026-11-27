-- =====================================================================
-- 0700_f1_social_account.sql 的断言：社媒连接与账号（F1）。
-- 跨租户读写被拒；商户读不到令牌列；经聚合商接入时不存令牌；一个租户一个团队、一个团队一个租户；
-- 同一个平台账号同一时间只属于一个租户；状态流转与形状；商户只能选 TikTok 方式、断开、解除暂停；
-- 断开抹掉令牌、是终态；连接断开时账号随之断开。
-- 任何一条不满足都以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-vn','Lamp VN Co., Ltd.','越南灯饰厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','fan-my','Fan MY Sdn Bhd','马来西亚风扇厂','MY','appliance','1.0'),
 ('cccccccc-0000-0000-0000-000000000003','kettle-sg','Kettle SG Pte Ltd','新加坡水壶厂','SG','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','A 老板'),
 ('aaaaaaaa-1111-0000-0000-000000000002','editor@lamp.example','A 编辑'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@fan.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002','VIEWER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO social_connection (id, tenant_id, provider, external_team_id) VALUES
 ('a1100000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','BUNDLE_SOCIAL','team-a'),
 ('b1100000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','BUNDLE_SOCIAL','team-b');
INSERT INTO social_account (id, tenant_id, connection_id, provider, platform, external_account_id, display_name, scopes, connected_by) VALUES
 ('a1200000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','FACEBOOK','fb-page-a','Lamp VN',ARRAY['pages_manage_posts'],'aaaaaaaa-1111-0000-0000-000000000001'),
 ('b1200000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','b1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','FACEBOOK','fb-page-b','Fan MY','{}','bbbbbbbb-1111-0000-0000-000000000002');
INSERT INTO social_account (id, tenant_id, connection_id, provider, platform, external_account_id, tiktok_post_mode) VALUES
 ('a1200000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','TIKTOK','tt-a','CONSENT_PREVIEW');
RESET ROLE;

-- ---------- 1. 账号的形状与状态流转（平台角色） ----------
SET ROLE app_platform;
DO $$ BEGIN
  -- F1-04 连接后先验证能否发帖：只能从“待验证”建起
  BEGIN
    INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','LINKEDIN','li-a','ACTIVE');
    RAISE EXCEPTION 'account created as ACTIVE' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 不认识的平台
    INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','MYSPACE','ms-a');
    RAISE EXCEPTION 'unknown platform accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不认识的状态
    UPDATE social_account SET status = 'BANNED', last_error = 'x_banned' WHERE id = 'a1200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown account status accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- TikTok 账号必须选定发布方式（F3-09）
    INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','TIKTOK','tt-a2');
    RAISE EXCEPTION 'tiktok account without post mode' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 别的平台没有 TikTok 发布方式
    INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id, tiktok_post_mode)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','PINTEREST','pin-a','DRAFT_INBOX');
    RAISE EXCEPTION 'non-tiktok account with tiktok mode' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- F1-03 经聚合商接入时平台不保存令牌
    INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id, access_token_enc)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','X','x-a','\x0102'::bytea);
    RAISE EXCEPTION 'aggregator account stored a token' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 账号的接入方必须与所属连接一致
    INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id, access_token_enc)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','DIRECT','X','x-a','\x0102'::bytea);
    RAISE EXCEPTION 'account provider differs from its connection' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 不能挂到别的租户的连接上
    INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','b1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','X','x-a');
    RAISE EXCEPTION 'account attached to another tenant''s connection' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 没验证过不能直接可用
    UPDATE social_account SET status = 'ACTIVE', verified_at = NULL WHERE id = 'a1200000-0000-0000-0000-000000000001';
    -- 触发器会补上验证时间：这里取回来核对
    IF (SELECT verified_at FROM social_account WHERE id = 'a1200000-0000-0000-0000-000000000001') IS NULL THEN
      RAISE EXCEPTION 'ACTIVE without verified_at' USING ERRCODE='T0001'; END IF;
  END;
  BEGIN  -- 被限制、被撤销要写原因
    UPDATE social_account SET status = 'RESTRICTED' WHERE id = 'a1200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'RESTRICTED without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE social_account SET status = 'EXPIRING', auth_expires_at = now() + interval '3 days' WHERE id = 'a1200000-0000-0000-0000-000000000001';
  UPDATE social_account SET status = 'ACTIVE' WHERE id = 'a1200000-0000-0000-0000-000000000001';
  BEGIN  -- 不能退回“待验证”
    UPDATE social_account SET status = 'PENDING' WHERE id = 'a1200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'account went back to PENDING' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 平台、外部编号不可改
    UPDATE social_account SET platform = 'THREADS' WHERE id = 'a1200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'account platform changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 暂停要成对写原因
    UPDATE social_account SET paused_at = now() WHERE id = 'a1200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'pause without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 自建直连（F1-09）的账号才可能有令牌密文
  INSERT INTO social_connection (id, tenant_id, provider) VALUES
   ('a1100000-0000-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','DIRECT');
  INSERT INTO social_account (id, tenant_id, connection_id, provider, platform, external_account_id, access_token_enc, refresh_token_enc)
  VALUES ('a1200000-0000-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000009','DIRECT','LINKEDIN','li-direct','\x0a0b'::bytea,'\x0c0d'::bytea);
  RAISE NOTICE 'ok 1: 账号只能从待验证建起、可用必须验证过、被限制要写原因、不能退回待验证；平台与 TikTok 方式受约束；经聚合商不存令牌；接入方与租户由组合外键锁定';
END $$;

-- ---------- 2. 一个租户一个团队；一个团队、一个平台账号同一时间只属于一个租户 ----------
DO $$ BEGIN
  BEGIN
    INSERT INTO social_connection (tenant_id, provider, external_team_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','BUNDLE_SOCIAL','team-a2');
    RAISE EXCEPTION 'two active aggregator connections for one tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 租户 C 还没有连接，但 team-a 已经挂在租户 A 名下
    INSERT INTO social_connection (tenant_id, provider, external_team_id) VALUES ('cccccccc-0000-0000-0000-000000000003','BUNDLE_SOCIAL','team-a');
    RAISE EXCEPTION 'one aggregator team mapped to two tenants' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- 直连没有团队编号：不受团队唯一的约束
  INSERT INTO social_connection (tenant_id, provider) VALUES ('cccccccc-0000-0000-0000-000000000003','DIRECT');
  BEGIN  -- 经聚合商的连接必须写团队编号
    INSERT INTO social_connection (tenant_id, provider) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','BUNDLE_SOCIAL');
    RAISE EXCEPTION 'aggregator connection without team' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 租户 A 的主页不能同时连在租户 B 名下
    INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','b1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','FACEBOOK','fb-page-a');
    RAISE EXCEPTION 'one platform account live in two tenants' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 连接不能以“已断开”建起
    INSERT INTO social_connection (tenant_id, provider, status) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','DIRECT','DISCONNECTED');
    RAISE EXCEPTION 'connection created as DISCONNECTED' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE social_connection SET external_team_id = 'team-z' WHERE id = 'a1100000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'connection team changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 2: 一个租户在一个接入方那里只有一条在用的连接；一个团队、一个平台账号同一时间只属于一个租户；团队编号必填且不可改';
END $$;
RESET ROLE;

-- ---------- 3. 商户：读得到自己的、读不到令牌、写不进连接与账号 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM social_connection) <> 2 THEN RAISE EXCEPTION 'tenant A connection count wrong' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM social_account WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 0 THEN
    RAISE EXCEPTION 'cross-tenant account read' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(id) FROM social_account) <> 3 THEN RAISE EXCEPTION 'tenant A account count wrong' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 令牌那一列，商户连密文都读不到
    PERFORM access_token_enc FROM social_account;
    RAISE EXCEPTION 'tenant read token ciphertext' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM * FROM social_account;
    RAISE EXCEPTION 'tenant read all account columns' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO social_connection (tenant_id, provider, external_team_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','DIRECT',NULL);
    RAISE EXCEPTION 'tenant inserted a connection' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','X','x-a');
    RAISE EXCEPTION 'tenant inserted an account' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE social_connection SET status = 'DISCONNECTED';
    RAISE EXCEPTION 'tenant disconnected the aggregator team' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM social_account WHERE id = 'a1200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'tenant deleted an account' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3: 商户只读到本租户的连接和账号，读不到令牌密文；不能新建、删除账号，不能动连接';
END $$;

-- ---------- 4. 商户能做的三件事：选 TikTok 方式、解除暂停、断开 ----------
UPDATE social_account SET tiktok_post_mode = 'DRAFT_INBOX' WHERE id = 'a1200000-0000-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT tiktok_post_mode FROM social_account WHERE id = 'a1200000-0000-0000-0000-000000000002') <> 'DRAFT_INBOX' THEN
    RAISE EXCEPTION 'tenant could not choose tiktok mode' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 健康状态只由平台巡检写
    UPDATE social_account SET status = 'ACTIVE' WHERE id = 'a1200000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'tenant set account health' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 验证时间、原因代码这些列，商户没有写权限
    UPDATE social_account SET verified_at = now() WHERE id = 'a1200000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'tenant wrote verified_at' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 商户不能设置暂停原因（暂停由程序设，商户只能解除）
    UPDATE social_account SET paused_at = now(), pause_reason = 'PLATFORM_WARNING' WHERE id = 'a1200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'tenant set a pause reason' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4a: 商户能选 TikTok 发布方式；改不了健康状态、验证时间，也不能设置暂停';
END $$;
RESET ROLE;

SET ROLE app_platform;
UPDATE social_account SET paused_at = now(), pause_reason = 'CONSECUTIVE_FAILURES' WHERE id = 'a1200000-0000-0000-0000-000000000001';
RESET ROLE;

SET ROLE app_user;
UPDATE social_account SET paused_at = NULL, pause_reason = NULL WHERE id = 'a1200000-0000-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT paused_at FROM social_account WHERE id = 'a1200000-0000-0000-0000-000000000001') IS NOT NULL THEN
    RAISE EXCEPTION 'tenant could not lift the pause' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4b: 程序设的自动暂停，商户可以解除';
END $$;

-- 租户 B 动不了租户 A 的账号
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  UPDATE social_account SET status = 'DISCONNECTED' WHERE id = 'a1200000-0000-0000-0000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant disconnect' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM social_connection) <> 1 OR (SELECT count(id) FROM social_account) <> 1 THEN
    RAISE EXCEPTION 'tenant B visibility wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4c: 租户 B 读不到也断不开租户 A 的账号';
END $$;

-- 租户 A 的所有者断开主页（F1-06）
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
UPDATE social_account SET status = 'DISCONNECTED' WHERE id = 'a1200000-0000-0000-0000-000000000001';
DO $$
DECLARE r record;
BEGIN
  SELECT status, disconnected_at, disconnected_by INTO r FROM social_account WHERE id = 'a1200000-0000-0000-0000-000000000001';
  IF r.status <> 'DISCONNECTED' OR r.disconnected_at IS NULL OR r.disconnected_by IS DISTINCT FROM 'aaaaaaaa-1111-0000-0000-000000000001' THEN
    RAISE EXCEPTION 'disconnect not recorded' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 已断开是终态
    UPDATE social_account SET tiktok_post_mode = NULL WHERE id = 'a1200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'disconnected account edited' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 4d: 商户断开账号，记下断开时间和断开人；断开后不能再动';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$ BEGIN
  BEGIN  -- 断开的账号平台也恢复不了：重新连接另建一行
    UPDATE social_account SET status = 'ACTIVE' WHERE id = 'a1200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'disconnected account reactivated' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  -- 断开之后同一个主页可以重新连接（另建一行），也可以连到别的租户
  INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id)
  VALUES ('bbbbbbbb-0000-0000-0000-000000000002','b1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','FACEBOOK','fb-page-a');
  -- 直连账号断开：令牌立即抹掉
  UPDATE social_account SET status = 'DISCONNECTED' WHERE id = 'a1200000-0000-0000-0000-000000000009';
  IF (SELECT access_token_enc IS NOT NULL OR refresh_token_enc IS NOT NULL FROM social_account WHERE id = 'a1200000-0000-0000-0000-000000000009') THEN
    RAISE EXCEPTION 'tokens kept after disconnect' USING ERRCODE='T0001'; END IF;
  -- 连接整体断开：其下账号随之断开
  UPDATE social_connection SET status = 'DISCONNECTED', disconnect_reason = '租户停用社媒' WHERE id = 'a1100000-0000-0000-0000-000000000001';
  IF EXISTS (SELECT 1 FROM social_account WHERE connection_id = 'a1100000-0000-0000-0000-000000000001' AND status <> 'DISCONNECTED') THEN
    RAISE EXCEPTION 'accounts left live after connection disconnect' USING ERRCODE='T0001'; END IF;
  IF (SELECT disconnected_at FROM social_connection WHERE id = 'a1100000-0000-0000-0000-000000000001') IS NULL THEN
    RAISE EXCEPTION 'connection disconnected_at missing' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 断开的连接上不能再挂账号
    INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','X','x-a');
    RAISE EXCEPTION 'account attached to a disconnected connection' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE social_connection SET status = 'ACTIVE' WHERE id = 'a1100000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'disconnected connection reactivated' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  -- 断开之后可以重新开通（同一团队重新挂回来）
  INSERT INTO social_connection (tenant_id, provider, external_team_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','BUNDLE_SOCIAL','team-a');
  RAISE NOTICE 'ok 5: 断开是终态、令牌即抹掉；同一个主页断开后可另建一行重新连接；连接断开时其下账号全部断开，断开的连接不能再挂账号、不能恢复';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
