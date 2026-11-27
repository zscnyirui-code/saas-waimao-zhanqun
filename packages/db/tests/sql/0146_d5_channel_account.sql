-- =====================================================================
-- 0146_d5_channel_account.sql 的断言：租户与渠道账户的对应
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
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO channel_account (id, tenant_id, channel, label, address, provider_account_id, credentials_enc, connected_by) VALUES
 ('aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','WHATSAPP','越南主号','+84901234567','wa-phone-111','\x0102'::bytea,'aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-5555-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','WEB_CHAT','官网聊天窗',NULL,NULL,NULL,'aaaaaaaa-1111-0000-0000-000000000001'),
 ('bbbbbbbb-5555-0000-0000-000000000003','bbbbbbbb-0000-0000-0000-000000000002','TELEGRAM','客服机器人','kettle_support_bot','tg-333','\x0304'::bytea,'bbbbbbbb-1111-0000-0000-000000000002');
RESET ROLE;

-- ---------- 1. 取值、形状与流转 ----------
SET ROLE app_platform;
DO $$
DECLARE r record;
BEGIN
  BEGIN  -- 只能从“待连通”建起
    INSERT INTO channel_account (tenant_id, channel, label, hub_inbox_id, status, connected_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_CHAT','第二个聊天窗','inbox-x','ACTIVE', now());
    RAISE EXCEPTION 'channel inserted as active' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO channel_account (tenant_id, channel, label, address) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_CHAT','聊天窗','+84900000000');
    RAISE EXCEPTION 'web chat with address' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO channel_account (tenant_id, channel, label, address) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WHATSAPP','号码','0901234567');
    RAISE EXCEPTION 'whatsapp number not E.164' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO channel_account (tenant_id, channel, label, address) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','TELEGRAM','机器人','1bad');
    RAISE EXCEPTION 'telegram username malformed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO channel_account (tenant_id, channel, label, address) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','EMAIL','回流邮箱','Sales@Lamp.example');
    RAISE EXCEPTION 'email not lower case' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO channel_account (tenant_id, channel, label) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','ZALO','Zalo');
    RAISE EXCEPTION 'unknown channel' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE channel_account SET status = 'SUSPENDED' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000002';
    RAISE EXCEPTION 'unknown status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1a: 只能从“待连通”建起；渠道、状态的取值受约束；号码、机器人用户名、邮箱的形状按渠道约束，聊天窗没有地址';

  BEGIN  -- 连通了就要知道是哪个收件箱
    UPDATE channel_account SET status = 'ACTIVE' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
    RAISE EXCEPTION 'active without inbox' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE channel_account SET status = 'ACTIVE', hub_inbox_id = 'inbox-1', connected_at = '2000-01-01' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
  UPDATE channel_account SET status = 'ACTIVE', hub_inbox_id = 'inbox-2' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000002';
  UPDATE channel_account SET status = 'ACTIVE', hub_inbox_id = 'inbox-3' WHERE id = 'bbbbbbbb-5555-0000-0000-000000000003';
  SELECT * INTO r FROM channel_account WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
  IF r.connected_at < now() - interval '1 minute' THEN RAISE EXCEPTION 'connected_at not stamped by db' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1b: 连通要有收件箱编号；连通时间由数据库盖';

  BEGIN  -- 同一个号码同一时间只属于一个租户
    INSERT INTO channel_account (tenant_id, channel, label, address) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','WHATSAPP','抢号','+84901234567');
    RAISE EXCEPTION 'same number under two tenants' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO channel_account (tenant_id, channel, label, address, provider_account_id) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','WHATSAPP','抢号','+84909999999','wa-phone-111');
    RAISE EXCEPTION 'same provider account under two tenants' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO channel_account (tenant_id, channel, label, hub_inbox_id) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','WEB_CHAT','抢收件箱','inbox-1');
    RAISE EXCEPTION 'same hub inbox under two tenants' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1c: 同一个号码、渠道编号、中枢收件箱，同一时间只能连在一个租户名下';

  BEGIN
    UPDATE channel_account SET address = '+84907777777' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
    RAISE EXCEPTION 'number changed in place' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE channel_account SET hub_inbox_id = 'inbox-9' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
    RAISE EXCEPTION 'inbox changed in place' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE channel_account SET tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
    RAISE EXCEPTION 'channel moved to another tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE channel_account SET channel = 'TELEGRAM' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000002';
    RAISE EXCEPTION 'channel kind changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 1d: 号码、收件箱编号写定后不可改；渠道账户不能换租户、换渠道';

  BEGIN
    UPDATE channel_account SET status = 'ERROR' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
    RAISE EXCEPTION 'error without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE channel_account SET status = 'ERROR', last_error = 'token_expired' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
  UPDATE channel_account SET status = 'ACTIVE', credentials_enc = '\x0506'::bytea WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
  SELECT * INTO r FROM channel_account WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
  IF r.last_error IS NOT NULL OR r.connected_at < now() - interval '1 minute' THEN RAISE EXCEPTION 'recovered shape wrong' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE channel_account SET status = 'PENDING' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
    RAISE EXCEPTION 'back to pending' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 1e: 出错要写原因；修好后回到已连通并清掉错误；不能退回“待连通”';

  UPDATE channel_account SET status = 'DISCONNECTED', disconnected_at = '2000-01-01' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
  SELECT * INTO r FROM channel_account WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
  IF r.credentials_enc IS NOT NULL OR r.disconnected_at < now() - interval '1 minute' THEN RAISE EXCEPTION 'disconnect did not wipe token' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE channel_account SET status = 'ACTIVE' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
    RAISE EXCEPTION 'disconnected channel revived' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE channel_account SET credentials_enc = '\x07'::bytea WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
    RAISE EXCEPTION 'token written after disconnect' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  -- 号码断开之后，可以连到别的租户名下（比如号码转给了关联公司）
  INSERT INTO channel_account (tenant_id, channel, label, address, provider_account_id) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','WHATSAPP','接手的号码','+84901234567','wa-phone-111');
  RAISE NOTICE 'ok 1f: 断开即抹掉令牌、时间由数据库盖；断开是终态；断开后号码可以连到别的租户';
END $$;
RESET ROLE;

-- ---------- 2. 商户角色：只读本租户的，读不到令牌 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM (SELECT id, channel, label, address, status, last_error, last_checked_at FROM channel_account) x) <> 2 THEN
    RAISE EXCEPTION 'tenant A sees wrong number of channels' USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM (SELECT tenant_id FROM channel_account) x WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'cross-tenant channel read' USING ERRCODE='T0001'; END IF;
  BEGIN
    PERFORM credentials_enc FROM channel_account;
    RAISE EXCEPTION 'tenant reads channel tokens' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM * FROM channel_account;
    RAISE EXCEPTION 'tenant selects all columns' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO channel_account (tenant_id, channel, label) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_CHAT','自己加的');
    RAISE EXCEPTION 'tenant inserts channel' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE channel_account SET label = '改名';
    RAISE EXCEPTION 'tenant updates channel' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM channel_account;
    RAISE EXCEPTION 'tenant deletes channel' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2a: 商户只读得到本租户的渠道账户，读不到令牌列，不能增删改';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM (SELECT id FROM channel_account) x) <> 2 THEN RAISE EXCEPTION 'tenant B sees wrong number of channels' USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM (SELECT id FROM channel_account) x WHERE id = 'aaaaaaaa-5555-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'tenant B sees tenant A web chat' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2b: 另一个租户只看到自己的';
END $$;
RESET ROLE;

-- ---------- 3. 登记与删除联动 ----------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM table_registry WHERE table_name = 'channel_account' AND kind = 'TENANT' AND module = 'D5' AND NOT public_read AND NOT append_only) THEN
    RAISE EXCEPTION 'channel_account registry row wrong' USING ERRCODE='T0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'channel_account'::regclass AND confrelid = 'tenant'::regclass AND contype = 'f' AND confdeltype = 'c') THEN
    RAISE EXCEPTION 'channel_account does not follow tenant deletion' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3: 已登记；渠道账户随租户删除（令牌不留）';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
