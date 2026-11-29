-- =====================================================================
-- 0600_e2_psp_connection.sql 的断言：支付机构连接、能力同步、收款账户、付款链接与白名单
-- 任何一条不满足都以 SQLSTATE T0001 报错；最后一条 NOTICE 是“全部测试通过”。
-- 整个脚本在同一个事务里跑，now() 不变：冷静期“到点”用所有者临时停掉守卫、把时间改到过去来模拟。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-0000000000e2','e2-lamp-vn','Lamp VN Co., Ltd.','越南灯具厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-0000000000e2','e2-fan-my','Fan MY Sdn Bhd','马来西亚风扇厂','MY','lighting','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-0000000000e1','owner@e2a.example','A 所有者'),
 ('aaaaaaaa-1111-0000-0000-0000000000e2','admin@e2a.example','A 管理员'),
 ('aaaaaaaa-1111-0000-0000-0000000000e3','sales@e2a.example','A 业务'),
 ('bbbbbbbb-1111-0000-0000-0000000000e1','owner@e2b.example','B 所有者');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-0000000000e2','aaaaaaaa-1111-0000-0000-0000000000e1','OWNER'),
 ('aaaaaaaa-0000-0000-0000-0000000000e2','aaaaaaaa-1111-0000-0000-0000000000e2','ADMIN'),
 ('aaaaaaaa-0000-0000-0000-0000000000e2','aaaaaaaa-1111-0000-0000-0000000000e3','SALES'),
 ('bbbbbbbb-0000-0000-0000-0000000000e2','bbbbbbbb-1111-0000-0000-0000000000e1','OWNER');
INSERT INTO payment_link_domain (host, provider_label) VALUES
 ('buy.stripe.com','Stripe'), ('old-pay.example.com','已停用的收款工具');
UPDATE payment_link_domain SET enabled = false WHERE host = 'old-pay.example.com';
RESET ROLE;

-- B 的所有者连好一条 Airwallex（供跨租户断言用）
SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-0000000000e2';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-0000000000e1';
INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, credential_last4, connected_by)
VALUES ('bbbbbbbb-6000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-0000000000e2','AIRWALLEX','DIRECT',
        decode(repeat('b1', 32), 'hex'),'B1X9','bbbbbbbb-1111-0000-0000-0000000000e1');
INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                            created_by, created_mfa_at, cooling_off_until)
VALUES ('bbbbbbbb-6100-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-0000000000e2','Fan MY Sdn Bhd','Maybank','MY','USD','7788',
        decode(repeat('b2', 40), 'hex'), sha256('b-acct'::bytea),'bbbbbbbb-1111-0000-0000-0000000000e1', now(), now());

-- 之后以 A 的所有者身份
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-0000000000e2';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-0000000000e1';

-- ---------- 1. 连接支付机构：所有者可以；跨租户读不到、改不了、写不进 ----------
INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, credential_last4, connected_by)
VALUES ('aaaaaaaa-6000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000e2','AIRWALLEX','DIRECT',
        decode(repeat('a1', 32), 'hex'),'A1X9','aaaaaaaa-1111-0000-0000-0000000000e1');
DO $$
DECLARE n int;
BEGIN
  IF (SELECT count(*) FROM psp_connection) <> 1 THEN RAISE EXCEPTION 'psp_connection 可见行数不对' USING ERRCODE='T0001'; END IF;
  IF (SELECT mode FROM psp_connection WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001') <> 'TEST' THEN
    RAISE EXCEPTION '新连接应当从测试模式开始' USING ERRCODE='T0001'; END IF;
  UPDATE psp_connection SET credential_last4 = 'ZZZZ' WHERE id = 'bbbbbbbb-6000-0000-0000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION '改到了别的租户的连接' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM payout_account) <> 0 THEN RAISE EXCEPTION '读到了别的租户的收款账户' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO psp_connection (tenant_id, provider, adapter, credentials_enc, connected_by)
    VALUES ('bbbbbbbb-0000-0000-0000-0000000000e2','PAYPAL','DIRECT', decode(repeat('a1', 32), 'hex'),'aaaaaaaa-1111-0000-0000-0000000000e1');
    RAISE EXCEPTION '写进了别的租户的连接' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1: 所有者能连接支付机构（从测试模式开始）；读不到、改不了、写不进别的租户的连接与收款账户';
END $$;

-- ---------- 2. 凭据对商户角色只写不读；适配器与凭据的形状 ----------
DO $$ BEGIN
  BEGIN
    PERFORM credentials_enc FROM psp_connection;
    RAISE EXCEPTION '商户角色读到了支付机构凭据的密文' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO psp_connection (tenant_id, provider, adapter, connector_ref, connected_by)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','AIRWALLEX','HYPERSWITCH','mca_1','aaaaaaaa-1111-0000-0000-0000000000e1');
    RAISE EXCEPTION 'Airwallex 走了 Hyperswitch' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO psp_connection (tenant_id, provider, adapter, connector_ref, credentials_enc, connected_by)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','PAYPAL','HYPERSWITCH','mca_1', decode(repeat('a1', 32), 'hex'),'aaaaaaaa-1111-0000-0000-0000000000e1');
    RAISE EXCEPTION '经 Hyperswitch 的连接在库里存了凭据' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO psp_connection (tenant_id, provider, adapter, connected_by)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','PAYPAL','DIRECT','aaaaaaaa-1111-0000-0000-0000000000e1');
    RAISE EXCEPTION '直连却没有凭据' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2: 凭据密文商户读不回；Airwallex 只能直连；经 Hyperswitch 的不在库里存凭据；直连必须有凭据';
END $$;
INSERT INTO psp_connection (id, tenant_id, provider, adapter, connector_ref, credential_last4, connected_by)
VALUES ('aaaaaaaa-6000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000e2','PAYPAL','HYPERSWITCH','mca_paypal_a','P4Y1',
        'aaaaaaaa-1111-0000-0000-0000000000e1');

-- ---------- 3. 谁能连接；必须从测试模式开始；一家支付机构只有一条在用的连接 ----------
DO $$ BEGIN
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000e2';  -- 管理员没有 psp.manage
  BEGIN
    INSERT INTO psp_connection (tenant_id, provider, adapter, credentials_enc, connected_by)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','AIRWALLEX','DIRECT', decode(repeat('a1', 32), 'hex'),'aaaaaaaa-1111-0000-0000-0000000000e2');
    RAISE EXCEPTION '管理员连上了支付机构' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000e1';
  BEGIN  -- 连接人必须是当前登录的成员本人
    INSERT INTO psp_connection (tenant_id, provider, adapter, credentials_enc, connected_by)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','AIRWALLEX','DIRECT', decode(repeat('a1', 32), 'hex'),'aaaaaaaa-1111-0000-0000-0000000000e3');
    RAISE EXCEPTION '冒用别人的名义连接' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO psp_connection (tenant_id, provider, adapter, mode, live_at, credentials_enc, connected_by)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','AIRWALLEX','DIRECT','LIVE', now(), decode(repeat('a1', 32), 'hex'),'aaaaaaaa-1111-0000-0000-0000000000e1');
    RAISE EXCEPTION '直接以正式模式建了连接' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO psp_connection (tenant_id, provider, adapter, credentials_enc, connected_by)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','AIRWALLEX','DIRECT', decode(repeat('a1', 32), 'hex'),'aaaaaaaa-1111-0000-0000-0000000000e1');
    RAISE EXCEPTION '同一家支付机构有了两条在用的连接' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3: 管理员不能连接、不能冒用别人名义；不能跳过测试模式；同一家支付机构只有一条在用的连接';
END $$;

-- ---------- 4. 换凭据：所有者可以，业务与平台不行 ----------
DO $$ BEGIN
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000e3';
  BEGIN
    UPDATE psp_connection SET credentials_enc = decode(repeat('c3', 32), 'hex') WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001';
    RAISE EXCEPTION '业务换了支付机构凭据' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000e1';
  UPDATE psp_connection SET credentials_enc = decode(repeat('c4', 32), 'hex'), credential_last4 = 'C4C4'
  WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001';
  IF (SELECT credential_last4 FROM psp_connection WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001') <> 'C4C4' THEN
    RAISE EXCEPTION '所有者没能换凭据' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4a: 所有者能换凭据，业务不能';
END $$;
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    UPDATE psp_connection SET credentials_enc = decode(repeat('d5', 32), 'hex') WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001';
    RAISE EXCEPTION '平台改了商户的凭据' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE psp_connection SET mode = 'LIVE' WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001';
    RAISE EXCEPTION '平台替商户切了正式模式' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4b: 平台改不了商户的凭据，也不能替商户切正式模式';
END $$;

-- ---------- 5. 暂停收款（E4-05）只由平台做，要写原因 ----------
DO $$ BEGIN
  BEGIN
    UPDATE psp_connection SET status = 'SUSPENDED' WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001';
    RAISE EXCEPTION '没写原因也暂停了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE psp_connection SET status = 'SUSPENDED', suspended_reason = '拒付率超过阈值，进入复核'
  WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001';
  IF (SELECT suspended_at FROM psp_connection WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001') IS NULL THEN
    RAISE EXCEPTION '暂停时间没有盖上' USING ERRCODE='T0001'; END IF;
  UPDATE psp_connection SET status = 'ACTIVE' WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001';
  IF (SELECT suspended_reason FROM psp_connection WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001') IS NOT NULL THEN
    RAISE EXCEPTION '解除暂停后原因没清掉' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5a: 平台暂停收款要写原因，解除后清掉';
END $$;
RESET ROLE;
SET ROLE app_user;
DO $$ BEGIN
  BEGIN
    UPDATE psp_connection SET status = 'SUSPENDED', suspended_reason = 'x' WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001';
    RAISE EXCEPTION '商户自己暂停了连接' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5b: 商户不能自己设暂停';
END $$;

-- ---------- 6. 断开（E2-09）：要两步验证；凭据抹掉；之后不能再改；可以重新连接 ----------
DO $$ BEGIN
  BEGIN
    UPDATE psp_connection SET status = 'DISCONNECTED', disconnected_by = 'aaaaaaaa-1111-0000-0000-0000000000e1',
           disconnect_mfa_at = now() - interval '2 hours'
    WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001';
    RAISE EXCEPTION '两步验证过期了也能断开' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000e2';
  BEGIN
    UPDATE psp_connection SET status = 'DISCONNECTED', disconnected_by = 'aaaaaaaa-1111-0000-0000-0000000000e2', disconnect_mfa_at = now()
    WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001';
    RAISE EXCEPTION '管理员断开了支付机构' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000e1';
  RAISE NOTICE 'ok 6a: 断开要所有者或财务本人、15 分钟内的两步验证';
END $$;
UPDATE psp_connection SET status = 'DISCONNECTED', disconnected_by = 'aaaaaaaa-1111-0000-0000-0000000000e1', disconnect_mfa_at = now()
WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001';
SET ROLE app_platform;
DO $$ BEGIN
  IF (SELECT credentials_enc FROM psp_connection WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001') IS NOT NULL
     OR (SELECT disconnected_at FROM psp_connection WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001') IS NULL THEN
    RAISE EXCEPTION '断开后凭据没抹掉或没盖断开时间' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE psp_connection SET status = 'ACTIVE' WHERE id = 'aaaaaaaa-6000-0000-0000-000000000001';
    RAISE EXCEPTION '已断开的连接又被改回在用' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 6b: 断开后凭据抹掉、时间由数据库盖；已断开是终态';
END $$;
RESET ROLE;
SET ROLE app_user;
INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, credential_last4, connected_by)
VALUES ('aaaaaaaa-6000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-0000000000e2','AIRWALLEX','DIRECT',
        decode(repeat('a3', 32), 'hex'),'A3X9','aaaaaaaa-1111-0000-0000-0000000000e1');
DO $$ BEGIN RAISE NOTICE 'ok 6c: 断开后可以重新连接（新的一行）'; END $$;

-- ---------- 7. 能力同步（E2-07）：商户只读，平台写；Hyperswitch 连接不开卡 ----------
DO $$ BEGIN
  BEGIN
    INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','aaaaaaaa-6000-0000-0000-000000000003','PAYMENTS','ACTIVE');
    RAISE EXCEPTION '商户自己写了能力状态' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 7a: 商户不能写能力状态';
END $$;
SET ROLE app_platform;
INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status, synced_at) VALUES
 ('aaaaaaaa-0000-0000-0000-0000000000e2','aaaaaaaa-6000-0000-0000-000000000003','PAYMENTS','ACTIVE', now() - interval '3 days'),
 ('aaaaaaaa-0000-0000-0000-0000000000e2','aaaaaaaa-6000-0000-0000-000000000003','METHOD:CARD','ACTIVE', now()),
 ('bbbbbbbb-0000-0000-0000-0000000000e2','bbbbbbbb-6000-0000-0000-000000000001','PAYMENTS','RESTRICTED', now());
DO $$ BEGIN
  IF (SELECT synced_at FROM psp_capability WHERE psp_connection_id = 'aaaaaaaa-6000-0000-0000-000000000003' AND capability = 'PAYMENTS') <> now() THEN
    RAISE EXCEPTION '同步时间不是数据库盖的' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','aaaaaaaa-6000-0000-0000-000000000002','METHOD:CARD','ACTIVE');
    RAISE EXCEPTION '经 Hyperswitch 的连接开了卡支付' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','aaaaaaaa-6000-0000-0000-000000000003','card','ACTIVE');
    RAISE EXCEPTION '能力名不合写法' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','aaaaaaaa-6000-0000-0000-000000000003','REFUNDS','PAUSED');
    RAISE EXCEPTION '能力状态取值不对' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 能力挂在别的租户的连接上：组合外键拒绝
    INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','bbbbbbbb-6000-0000-0000-000000000001','REFUNDS','ACTIVE');
    RAISE EXCEPTION '能力挂到了别的租户的连接上' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 7b: 同步时间由数据库盖；Hyperswitch 连接不开卡；能力名与状态受约束；不能跨租户挂连接';
END $$;
RESET ROLE;
SET ROLE app_user;
DO $$ BEGIN
  IF (SELECT count(*) FROM psp_capability) <> 2 THEN RAISE EXCEPTION '能力的可见行数不对（应只见本租户）' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 7c: 商户只看得见本租户的能力';
END $$;

-- ---------- 8. 收款账户（E2-08、E1-08）：两步验证、24 小时冷静期、只增不改地留痕 ----------
DO $$ BEGIN
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000e2';
  BEGIN
    INSERT INTO payout_account (tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                created_by, created_mfa_at, cooling_off_until)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','Lamp VN Co., Ltd.','Vietcombank','VN','USD','1234', decode(repeat('a5', 40), 'hex'),
            sha256('a-acct-1'::bytea),'aaaaaaaa-1111-0000-0000-0000000000e2', now(), now());
    RAISE EXCEPTION '管理员新增了收款账户' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000e1';
  BEGIN
    INSERT INTO payout_account (tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                created_by, created_mfa_at, cooling_off_until)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','Lamp VN Co., Ltd.','Vietcombank','VN','USD','1234', decode(repeat('a5', 40), 'hex'),
            sha256('a-acct-1'::bytea),'aaaaaaaa-1111-0000-0000-0000000000e1', now() - interval '1 hour', now());
    RAISE EXCEPTION '两步验证过期了也能新增收款账户' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 8a: 新增收款账户要所有者或财务、15 分钟内的两步验证';
END $$;
-- 应用想把冷静期写成“现在就到期”：数据库照样盖成 24 小时后
INSERT INTO payout_account (id, tenant_id, label, holder_name, bank_name, bank_country, swift_bic, currency, account_last4, details_enc,
                            fingerprint, created_by, created_mfa_at, cooling_off_until, status)
VALUES ('aaaaaaaa-6100-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000e2','美元主账户','Lamp VN Co., Ltd.','Vietcombank','VN',
        'BFTVVNVX','USD','1234', decode(repeat('a5', 40), 'hex'), sha256('a-acct-1'::bytea),
        'aaaaaaaa-1111-0000-0000-0000000000e1', now(), now() - interval '1 day', 'PENDING');
DO $$ BEGIN
  IF (SELECT cooling_off_until FROM payout_account WHERE id = 'aaaaaaaa-6100-0000-0000-000000000001') <> now() + interval '24 hours' THEN
    RAISE EXCEPTION '冷静期不是数据库盖的 24 小时' USING ERRCODE='T0001'; END IF;
  BEGIN
    PERFORM details_enc FROM payout_account;
    RAISE EXCEPTION '商户角色读到了收款账户的密文' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE payout_account SET status = 'ACTIVE' WHERE id = 'aaaaaaaa-6100-0000-0000-000000000001';
    RAISE EXCEPTION '冷静期没结束就启用了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE payout_account SET account_last4 = '9999' WHERE id = 'aaaaaaaa-6100-0000-0000-000000000001';
    RAISE EXCEPTION '收款账户的内容被改了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    DELETE FROM payout_account WHERE id = 'aaaaaaaa-6100-0000-0000-000000000001';
    RAISE EXCEPTION '商户删掉了收款账户' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 8b: 冷静期由数据库盖 24 小时、没到点启用不了；密文读不回；内容不可改；商户删不掉';
END $$;

-- 模拟冷静期已过：所有者临时停掉守卫，以平台角色把时间改到过去
RESET ROLE;
ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
SET ROLE app_platform;
UPDATE payout_account SET created_at = now() - interval '25 hours', cooling_off_until = now() - interval '1 hour'
WHERE id = 'aaaaaaaa-6100-0000-0000-000000000001';
RESET ROLE;
ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;
SET ROLE app_user;
UPDATE payout_account SET status = 'ACTIVE' WHERE id = 'aaaaaaaa-6100-0000-0000-000000000001';

-- 替换（改收款账户）：新建一条替换旧的；同一条旧账户同时只有一个进行中的替换；冷静期内可以取消
INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                            replaces_id, created_by, created_mfa_at, cooling_off_until)
VALUES ('aaaaaaaa-6100-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000e2','Lamp VN Co., Ltd.','HSBC Vietnam','VN','USD','5678',
        decode(repeat('a6', 40), 'hex'), sha256('a-acct-2'::bytea),'aaaaaaaa-6100-0000-0000-000000000001',
        'aaaaaaaa-1111-0000-0000-0000000000e1', now(), now());
DO $$ BEGIN
  IF (SELECT activated_at FROM payout_account WHERE id = 'aaaaaaaa-6100-0000-0000-000000000001') IS NULL THEN
    RAISE EXCEPTION '冷静期满后没能启用' USING ERRCODE='T0001'; END IF;
  IF (SELECT activated_by FROM payout_account WHERE id = 'aaaaaaaa-6100-0000-0000-000000000001') IS DISTINCT FROM 'aaaaaaaa-1111-0000-0000-0000000000e1' THEN
    RAISE EXCEPTION '启用人没记下' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO payout_account (tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                replaces_id, created_by, created_mfa_at, cooling_off_until)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','Lamp VN Co., Ltd.','ACB','VN','USD','4321', decode(repeat('a7', 40), 'hex'),
            sha256('a-acct-3'::bytea),'aaaaaaaa-6100-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-0000000000e1', now(), now());
    RAISE EXCEPTION '同一条旧账户有了两个进行中的替换' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000e1';  -- 所有者收到通知，取消可疑的替换（R-038：psp.manage 不给管理员）
  UPDATE payout_account SET status = 'CANCELLED' WHERE id = 'aaaaaaaa-6100-0000-0000-000000000002';
  IF (SELECT cancelled_by FROM payout_account WHERE id = 'aaaaaaaa-6100-0000-0000-000000000002') <> 'aaaaaaaa-1111-0000-0000-0000000000e1' THEN
    RAISE EXCEPTION '取消人没记下' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE payout_account SET status = 'PENDING' WHERE id = 'aaaaaaaa-6100-0000-0000-000000000002';
    RAISE EXCEPTION '取消的账户又恢复了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000e1';
  RAISE NOTICE 'ok 8c: 冷静期满可启用并记下启用人；同一账户只有一个进行中的替换；管理员能在冷静期内取消；取消是终态';
END $$;
INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                            replaces_id, created_by, created_mfa_at, cooling_off_until)
VALUES ('aaaaaaaa-6100-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-0000000000e2','Lamp VN Co., Ltd.','ACB','VN','USD','4321',
        decode(repeat('a7', 40), 'hex'), sha256('a-acct-3'::bytea),'aaaaaaaa-6100-0000-0000-000000000001',
        'aaaaaaaa-1111-0000-0000-0000000000e1', now(), now());
-- 同一个账户（指纹相同）另起一条、不是替换：冷静期满启用时与在用的那条冲突
INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                            created_by, created_mfa_at, cooling_off_until)
VALUES ('aaaaaaaa-6100-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-0000000000e2','Lamp VN Co., Ltd.','Vietcombank','VN','USD','1234',
        decode(repeat('a8', 40), 'hex'), sha256('a-acct-1'::bytea),'aaaaaaaa-1111-0000-0000-0000000000e1', now(), now());
RESET ROLE;
ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
SET ROLE app_platform;
UPDATE payout_account SET created_at = now() - interval '25 hours', cooling_off_until = now() - interval '1 hour'
WHERE id IN ('aaaaaaaa-6100-0000-0000-000000000003','aaaaaaaa-6100-0000-0000-000000000004');
RESET ROLE;
ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;
SET ROLE app_user;
DO $$ BEGIN
  BEGIN
    UPDATE payout_account SET status = 'ACTIVE' WHERE id = 'aaaaaaaa-6100-0000-0000-000000000004';
    RAISE EXCEPTION '同一个账户有了两条在用的' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  UPDATE payout_account SET status = 'ACTIVE' WHERE id = 'aaaaaaaa-6100-0000-0000-000000000003';
  IF (SELECT status FROM payout_account WHERE id = 'aaaaaaaa-6100-0000-0000-000000000001') <> 'RETIRED'
     OR (SELECT retired_by FROM payout_account WHERE id = 'aaaaaaaa-6100-0000-0000-000000000001') <> 'aaaaaaaa-1111-0000-0000-0000000000e1' THEN
    RAISE EXCEPTION '替换启用时旧账户没有同时停用' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM payout_account WHERE status = 'ACTIVE') <> 1 THEN
    RAISE EXCEPTION '替换之后在用的收款账户不止一条' USING ERRCODE='T0001'; END IF;
  -- 被停用的旧账户保留原来的启用人；新账户记下这次的启用人
  IF (SELECT activated_by FROM payout_account WHERE id = 'aaaaaaaa-6100-0000-0000-000000000001') IS DISTINCT FROM 'aaaaaaaa-1111-0000-0000-0000000000e1'
     OR (SELECT activated_by FROM payout_account WHERE id = 'aaaaaaaa-6100-0000-0000-000000000003') IS DISTINCT FROM 'aaaaaaaa-1111-0000-0000-0000000000e1' THEN
    RAISE EXCEPTION '替换前后的启用人不对' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM payout_account) <> 4 THEN
    RAISE EXCEPTION '每一版收款账户都应当留着' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 8d: 替换启用时旧账户同时停用、记下停用人；指纹相同的账户不能同时在用；每一版都留痕';
END $$;

-- ---------- 9. 付款链接（E2-13）：域名白名单、不许伪装、写定不可改 ----------
DO $$ BEGIN
  BEGIN
    INSERT INTO payment_link (tenant_id, kind, label, url, created_by)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','URL','钓鱼','https://pay.evil.example.com/x','aaaaaaaa-1111-0000-0000-0000000000e1');
    RAISE EXCEPTION '不在白名单的域名也能贴' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_link (tenant_id, kind, label, url, created_by)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','URL','伪装','https://buy.stripe.com@pay.evil.example.com/x','aaaaaaaa-1111-0000-0000-0000000000e1');
    RAISE EXCEPTION '带用户名的伪装链接也能贴' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_link (tenant_id, kind, label, url, created_by)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','URL','明文','http://buy.stripe.com/x','aaaaaaaa-1111-0000-0000-0000000000e1');
    RAISE EXCEPTION '不是 https 的链接也能贴' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation OR not_null_violation THEN NULL;  -- 推不出主机名，非空约束先拦下
  END;
  BEGIN
    INSERT INTO payment_link (tenant_id, kind, label, url, created_by)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','URL','旧工具','https://old-pay.example.com/x','aaaaaaaa-1111-0000-0000-0000000000e1');
    RAISE EXCEPTION '已停用的域名也能用于新链接' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_link (tenant_id, kind, label, url, created_by)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','QR_CODE','收款码','https://buy.stripe.com/qr','aaaaaaaa-1111-0000-0000-0000000000e1');
    RAISE EXCEPTION '收款码没有图片' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_link (tenant_id, kind, label, url, created_by)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e2','URL','冒名','https://buy.stripe.com/x','aaaaaaaa-1111-0000-0000-0000000000e3');
    RAISE EXCEPTION '冒用别人的名义贴链接' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 9a: 白名单外、伪装、非 https、已停用域名、没图的收款码、冒名，一律拒绝';
END $$;
INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
VALUES ('aaaaaaaa-6200-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000e2','URL','Stripe 样品费链接',
        'https://BUY.stripe.com/test_abc?x=a@b','aaaaaaaa-1111-0000-0000-0000000000e1');
DO $$ BEGIN
  IF (SELECT url_host FROM payment_link WHERE id = 'aaaaaaaa-6200-0000-0000-000000000001') <> 'buy.stripe.com' THEN
    RAISE EXCEPTION '主机名推得不对' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE payment_link SET url = 'https://buy.stripe.com/other' WHERE id = 'aaaaaaaa-6200-0000-0000-000000000001';
    RAISE EXCEPTION '付款链接被悄悄换掉了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE payment_link SET status = 'ARCHIVED' WHERE id = 'aaaaaaaa-6200-0000-0000-000000000001';
  IF (SELECT archived_at FROM payment_link WHERE id = 'aaaaaaaa-6200-0000-0000-000000000001') IS NULL THEN
    RAISE EXCEPTION '停用时间没盖上' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE payment_link SET label = '改名' WHERE id = 'aaaaaaaa-6200-0000-0000-000000000001';
    RAISE EXCEPTION '已停用的链接还能改' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  IF (SELECT count(*) FROM payment_link_domain) <> 2 THEN RAISE EXCEPTION '商户读不到白名单' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO payment_link_domain (host, provider_label) VALUES ('pay.evil.example.com','自己加的');
    RAISE EXCEPTION '商户自己往白名单里加了域名' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 9b: 主机名由链接推出并过白名单；链接写定不可改、停用是终态；白名单商户只读';
END $$;

-- ---------- 10. 平台不碰卡号：全库没有名字像卡号、有效期、安全码的列；E 域没有开户证件的列 ----------
RESET ROLE;
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(table_name || '.' || column_name, '、') INTO bad
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND column_name ~* '(card_?(number|num|no|expiry|expiration|exp)(_|$))|((^|_)(pan|cvv2?|cvc2?|cvn)(_|$))|(security_?code)|(exp(iry|iration)?_?(month|year)(_|$))|(track_?(1|2|data))|magstripe';
  IF bad IS NOT NULL THEN RAISE EXCEPTION '库里有像卡号、有效期、安全码的列：%', bad USING ERRCODE='T0001'; END IF;
  SELECT string_agg(c.table_name || '.' || c.column_name, '、') INTO bad
  FROM information_schema.columns c JOIN table_registry r ON r.table_name = c.table_name
  WHERE c.table_schema = 'public' AND r.module IN ('E1', 'E2', 'E3', 'E4')
    AND c.column_name ~* '(passport|id_?card|id_?number|national_?id|identity|kyc|license_?no)';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'E 域的表里有开户证件一类的列：%', bad USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 10: 全库没有卡号、有效期、安全码一类的列；E 域没有开户证件一类的列';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
