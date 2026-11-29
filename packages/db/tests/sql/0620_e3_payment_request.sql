-- =====================================================================
-- 0620_e3_payment_request.sql 的断言：付款计划、收款请求、支付事件防重放、银行转账核销与水单、复核、
-- 以及 E2 的“走通沙箱才能切正式”“断开即作废未付链接”
-- 任何一条不满足都以 SQLSTATE T0001 报错；最后一条 NOTICE 是“全部测试通过”。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据 ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-0000000000e3','e3-lamp-vn','Lamp VN Co., Ltd.','越南灯具厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-0000000000e3','e3-fan-my','Fan MY Sdn Bhd','马来西亚风扇厂','MY','lighting','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-0000000000c1','owner@e3a.example','A 所有者'),
 ('aaaaaaaa-1111-0000-0000-0000000000c3','sales@e3a.example','A 业务'),
 ('aaaaaaaa-1111-0000-0000-0000000000c4','viewer@e3a.example','A 只读'),
 ('bbbbbbbb-1111-0000-0000-0000000000d1','owner@e3b.example','B 所有者');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-1111-0000-0000-0000000000c1','OWNER'),
 ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-1111-0000-0000-0000000000c3','SALES'),
 ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-1111-0000-0000-0000000000c4','VIEWER'),
 ('bbbbbbbb-0000-0000-0000-0000000000e3','bbbbbbbb-1111-0000-0000-0000000000d1','OWNER');
INSERT INTO payment_link_domain (host, provider_label) VALUES ('buy.stripe.com','Stripe');
RESET ROLE;

-- B：一份已发出的形式发票、付款计划和一条付款链接收款（供跨租户断言）
SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-0000000000e3';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-0000000000d1';
INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
VALUES ('bbbbbbbb-6200-0000-0000-0000000000e3','bbbbbbbb-0000-0000-0000-0000000000e3','URL','B 的 Stripe 链接','https://buy.stripe.com/b1',
        'bbbbbbbb-1111-0000-0000-0000000000d1');
INSERT INTO quote (id, tenant_id, kind, currency) VALUES ('bbbbbbbb-7000-0000-0000-0000000000e3','bbbbbbbb-0000-0000-0000-0000000000e3','PROFORMA','MYR');
INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
VALUES ('bbbbbbbb-0000-0000-0000-0000000000e3','bbbbbbbb-7000-0000-0000-0000000000e3','Fan sample', 1, 9000,'MANUAL');
UPDATE quote SET status = 'SENT', approved_by = 'bbbbbbbb-1111-0000-0000-0000000000d1', valid_until = now() + interval '30 days',
       public_token_hash = sha256(convert_to('tok-e3-b-proforma-bbbbbbbbbbbb', 'UTF8'))
WHERE id = 'bbbbbbbb-7000-0000-0000-0000000000e3';
INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('bbbbbbbb-0000-0000-0000-0000000000e3','bbbbbbbb-7000-0000-0000-0000000000e3','{"seller": "Fan MY"}');
INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones)
VALUES ('bbbbbbbb-8000-0000-0000-0000000000e3','bbbbbbbb-0000-0000-0000-0000000000e3','bbbbbbbb-7000-0000-0000-0000000000e3','MYR', 9000,
        '[{"seq": 1, "kind": "SAMPLE_FEE", "label": "Sample fee", "amount_minor": 9000}]');
INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id, currency,
                             amount_minor, expires_at, idempotency_key)
VALUES ('bbbbbbbb-8100-0000-0000-0000000000e3','bbbbbbbb-0000-0000-0000-0000000000e3','bbbbbbbb-8000-0000-0000-0000000000e3',
        'bbbbbbbb-7000-0000-0000-0000000000e3', 1,'CUSTOM','x','PAYMENT_LINK','bbbbbbbb-6200-0000-0000-0000000000e3','MYR', 1,
        now() + interval '7 days','idem-b-sample-fee-0000001');
-- 提交时才做的核对在 B 的上下文里先跑掉（整个脚本是一个事务，后面换成 A 的上下文；线上一个事务只服务一个租户）
SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
SET CONSTRAINTS quote_issued_has_version DEFERRED;

-- A：两条连接（Airwallex 直连、经 Hyperswitch 的 PayPal），能力、收款账户、付款链接、两份已发出的形式发票、一份草稿
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-0000000000e3';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-0000000000c1';
INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, credential_last4, connected_by) VALUES
 ('aaaaaaaa-6000-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-0000000000e3','AIRWALLEX','DIRECT', decode(repeat('a1', 32), 'hex'),'AW01',
  'aaaaaaaa-1111-0000-0000-0000000000c1');
INSERT INTO psp_connection (id, tenant_id, provider, adapter, connector_ref, credential_last4, connected_by) VALUES
 ('aaaaaaaa-6000-0000-0000-0000000000a2','aaaaaaaa-0000-0000-0000-0000000000e3','PAYPAL','HYPERSWITCH','mca_pp_a','PP01',
  'aaaaaaaa-1111-0000-0000-0000000000c1');
INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                            created_by, created_mfa_at, cooling_off_until) VALUES
 ('aaaaaaaa-6100-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-0000000000e3','Lamp VN Co., Ltd.','Vietcombank','VN','USD','1234',
  decode(repeat('a5', 40), 'hex'), sha256('e3-acct-1'::bytea),'aaaaaaaa-1111-0000-0000-0000000000c1', now(), now()),
 ('aaaaaaaa-6100-0000-0000-0000000000a2','aaaaaaaa-0000-0000-0000-0000000000e3','Lamp VN Co., Ltd.','HSBC Vietnam','VN','USD','5678',
  decode(repeat('a6', 40), 'hex'), sha256('e3-acct-2'::bytea),'aaaaaaaa-1111-0000-0000-0000000000c1', now(), now());
INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
VALUES ('aaaaaaaa-6200-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-0000000000e3','URL','Stripe 链接','https://buy.stripe.com/a1',
        'aaaaaaaa-1111-0000-0000-0000000000c1');
RESET ROLE;
ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
SET ROLE app_user;
UPDATE payout_account SET status = 'ACTIVE', activated_at = cooling_off_until, activated_by = 'aaaaaaaa-1111-0000-0000-0000000000c1'
 WHERE id = 'aaaaaaaa-6100-0000-0000-0000000000a1';
RESET ROLE;
ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;
SET ROLE app_user;
INSERT INTO quote (id, tenant_id, kind, currency, payout_account_id) VALUES
 ('aaaaaaaa-7000-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-0000000000e3','PROFORMA','USD','aaaaaaaa-6100-0000-0000-0000000000a1'),
 ('aaaaaaaa-7000-0000-0000-0000000000a2','aaaaaaaa-0000-0000-0000-0000000000e3','PROFORMA','USD',NULL),
 ('aaaaaaaa-7000-0000-0000-0000000000a3','aaaaaaaa-0000-0000-0000-0000000000e3','PROFORMA','USD','aaaaaaaa-6100-0000-0000-0000000000a1');
INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES
 ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a1','LED panel 600x600', 100, 1000,'MANUAL'),
 ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a2','LED strip', 10, 500,'MANUAL'),
 ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a3','LED downlight', 50, 1000,'MANUAL');
UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000c1', valid_until = now() + interval '30 days',
       public_token_hash = sha256(convert_to('tok-e3-a-proforma-q1-xxxxxxxxxx', 'UTF8'))
WHERE id = 'aaaaaaaa-7000-0000-0000-0000000000a1';
UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000c1', valid_until = now() + interval '30 days',
       public_token_hash = sha256(convert_to('tok-e3-a-proforma-q3-yyyyyyyyyy', 'UTF8'))
WHERE id = 'aaaaaaaa-7000-0000-0000-0000000000a3';
INSERT INTO quote_version (tenant_id, quote_id, document) VALUES
 ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a1','{"seller": "Lamp VN"}'),
 ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a3','{"seller": "Lamp VN"}');
RESET ROLE;
-- 第一个收款账户的冷静期已过
ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
SET ROLE app_platform;
UPDATE payout_account SET created_at = now() - interval '25 hours', cooling_off_until = now() - interval '1 hour'
WHERE id = 'aaaaaaaa-6100-0000-0000-0000000000a1';
INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status) VALUES
 ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','PAYMENTS','ACTIVE'),
 ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','METHOD:CARD','ACTIVE'),
 ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','METHOD:ALIPAY','ACTIVE'),
 ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a2','PAYMENTS','ACTIVE'),
 ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a2','METHOD:PAYPAL','ACTIVE');
RESET ROLE;
ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;
SET ROLE app_user;
UPDATE payout_account SET status = 'ACTIVE' WHERE id = 'aaaaaaaa-6100-0000-0000-0000000000a1';

-- ---------- 1. 付款计划（E3-01）：由已发出的报价生成；里程碑之和等于总额；币种与总额钉在报价上 ----------
DO $$ BEGIN
  BEGIN
    INSERT INTO payment_plan (tenant_id, quote_id, currency, total_minor, milestones)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a2','USD', 5000,
            '[{"seq": 1, "kind": "CUSTOM", "label": "All", "amount_minor": 5000}]');
    RAISE EXCEPTION '草稿报价也生成了付款计划' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_plan (tenant_id, quote_id, currency, total_minor, milestones)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a1','USD', 100000,
            '[{"seq": 1, "kind": "DEPOSIT", "label": "Deposit", "amount_minor": 30000}, {"seq": 2, "kind": "BALANCE", "label": "Balance", "amount_minor": 60000}]');
    RAISE EXCEPTION '里程碑之和不等于总额' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_plan (tenant_id, quote_id, currency, total_minor, milestones)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a1','USD', 100000,
            '[{"seq": 2, "kind": "DEPOSIT", "label": "Deposit", "amount_minor": 30000}, {"seq": 1, "kind": "BALANCE", "label": "Balance", "amount_minor": 70000}]');
    RAISE EXCEPTION '里程碑编号乱序' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_plan (tenant_id, quote_id, currency, total_minor, milestones)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a1','USD', 100000,
            '[{"seq": 1, "kind": "COMMISSION", "label": "Platform fee", "amount_minor": 100000}]');
    RAISE EXCEPTION '里程碑类型取值不对' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_plan (tenant_id, quote_id, currency, total_minor, milestones)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a1','EUR', 100000,
            '[{"seq": 1, "kind": "CUSTOM", "label": "All", "amount_minor": 100000}]');
    RAISE EXCEPTION '付款计划的币种与报价不一致' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_plan (tenant_id, quote_id, currency, total_minor, milestones)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a1','USD', 90000,
            '[{"seq": 1, "kind": "CUSTOM", "label": "All", "amount_minor": 90000}]');
    RAISE EXCEPTION '付款计划的总额与报价不一致' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1a: 草稿不能生成计划；里程碑要连续编号、类型合规、和等于总额；币种与总额必须就是那一版报价的';
END $$;
INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
VALUES ('aaaaaaaa-8000-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a1','USD', 100000,
        '[{"seq": 1, "kind": "DEPOSIT", "label": "30% deposit", "percent_bps": 3000, "amount_minor": 30000},
          {"seq": 2, "kind": "BALANCE", "label": "Balance before shipment", "amount_minor": 70000}]','aaaaaaaa-1111-0000-0000-0000000000c1');
INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones)
VALUES ('aaaaaaaa-8000-0000-0000-0000000000a3','aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a3','USD', 50000,
        '[{"seq": 1, "kind": "SAMPLE_FEE", "label": "Sample fee", "amount_minor": 20000},
          {"seq": 2, "kind": "DEPOSIT", "label": "Deposit", "amount_minor": 10000},
          {"seq": 3, "kind": "BALANCE", "label": "Balance", "amount_minor": 20000}]');
DO $$ BEGIN
  BEGIN
    INSERT INTO payment_plan (tenant_id, quote_id, currency, total_minor, milestones)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a1','USD', 100000,
            '[{"seq": 1, "kind": "CUSTOM", "label": "All", "amount_minor": 100000}]');
    RAISE EXCEPTION '同一版报价有了两个在用的付款计划' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE payment_plan SET milestones = '[{"seq": 1, "kind": "CUSTOM", "label": "All", "amount_minor": 100000}]'
    WHERE id = 'aaaaaaaa-8000-0000-0000-0000000000a1';
    RAISE EXCEPTION '付款计划被改了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 1b: 一版报价只有一个在用的计划；计划写定后不可改';
END $$;

-- ---------- 2. 收款请求（E3-02、E3-03）：金额等以计划为准；通道、支付方式、到期时间、幂等键 ----------
INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                             currency, amount_minor, expires_at, allowed_payment_methods, note, idempotency_key, created_by)
VALUES ('aaaaaaaa-8100-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a1',
        'aaaaaaaa-7000-0000-0000-0000000000a1', 1,'CUSTOM','随便写的','PSP','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','USD', 999,
        now() + interval '7 days', ARRAY['CARD','ALIPAY'],'Deposit for PI','idem-a-pi1-deposit-000001','aaaaaaaa-1111-0000-0000-0000000000c1');
DO $$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a1';
  IF r.amount_minor <> 30000 OR r.milestone_kind <> 'DEPOSIT' OR r.label <> '30% deposit' OR r.livemode IS DISTINCT FROM false THEN
    RAISE EXCEPTION '收款请求的金额、类型、名称没有以计划为准，或沙箱标记不对' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                                 currency, amount_minor, expires_at, allowed_payment_methods, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a1','aaaaaaaa-7000-0000-0000-0000000000a1', 2,'BALANCE','x',
            'PSP','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','USD', 1, now() + interval '7 days', ARRAY['WECHAT_PAY'],'idem-a-pi1-balance-000001');
    RAISE EXCEPTION '用了商户账户没开通的支付方式' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                                 currency, amount_minor, expires_at, allowed_payment_methods, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a1','aaaaaaaa-7000-0000-0000-0000000000a1', 2,'BALANCE','x',
            'PSP','aaaaaaaa-6000-0000-0000-0000000000a2','PAYPAL','USD', 1, now() + interval '7 days', ARRAY['CARD'],'idem-a-pi1-balance-000002');
    RAISE EXCEPTION 'PayPal 通道开了卡支付' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                                 currency, amount_minor, expires_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a1','aaaaaaaa-7000-0000-0000-0000000000a1', 1,'DEPOSIT','x',
            'PSP','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','USD', 1, now() + interval '7 days','idem-a-pi1-deposit-000002');
    RAISE EXCEPTION '同一个里程碑有了两条有效的收款请求' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                                 currency, amount_minor, expires_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a1','aaaaaaaa-7000-0000-0000-0000000000a1', 2,'BALANCE','x',
            'PSP','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','USD', 1, now() + interval '7 days','idem-a-pi1-deposit-000001');
    RAISE EXCEPTION '幂等键重复也建了收款请求' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                                 currency, amount_minor, expires_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a1','aaaaaaaa-7000-0000-0000-0000000000a1', 2,'BALANCE','x',
            'PSP','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','USD', 1, now() - interval '1 minute','idem-a-pi1-balance-000003');
    RAISE EXCEPTION '到期时间早于现在也建了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                                 currency, amount_minor, expires_at, idempotency_key, review_status)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a1','aaaaaaaa-7000-0000-0000-0000000000a1', 2,'BALANCE','x',
            'PSP','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','USD', 1, now() + interval '7 days','idem-a-pi1-balance-000004','APPROVED');
    RAISE EXCEPTION '商户自己给了复核结论' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference,
                                 currency, amount_minor, expires_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a1','aaaaaaaa-7000-0000-0000-0000000000a1', 2,'BALANCE','x',
            'BANK_TRANSFER','aaaaaaaa-6100-0000-0000-0000000000a2','PI1-BAL-0001','USD', 1, now() + interval '7 days','idem-a-pi1-balance-000005');
    RAISE EXCEPTION '银行转账收到了还在冷静期的账户' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 别的租户的付款计划：组合外键拒绝
    INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id,
                                 currency, amount_minor, expires_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','bbbbbbbb-8000-0000-0000-0000000000e3','bbbbbbbb-7000-0000-0000-0000000000e3', 1,'CUSTOM','x',
            'PAYMENT_LINK','aaaaaaaa-6200-0000-0000-0000000000a1','MYR', 1, now() + interval '7 days','idem-a-cross-tenant-00001');
    RAISE EXCEPTION '对别的租户的付款计划发起了收款' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000c4';   -- 只读成员没有 payment_request.create
  BEGIN
    INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                                 currency, amount_minor, expires_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a1','aaaaaaaa-7000-0000-0000-0000000000a1', 2,'BALANCE','x',
            'PSP','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','USD', 1, now() + interval '7 days','idem-a-pi1-balance-viewer1');
    RAISE EXCEPTION '只读成员发起了收款' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_plan (tenant_id, quote_id, currency, total_minor, milestones)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a3','USD', 50000,
            '[{"seq": 1, "kind": "CUSTOM", "label": "All", "amount_minor": 50000}]');
    RAISE EXCEPTION '只读成员生成了付款计划' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000c1';
  RAISE NOTICE 'ok 2a: 金额、类型、名称以计划为准；支付方式要已开通、PayPal 不开卡；一个里程碑一条有效请求；幂等键唯一；到期要在将来；复核结论不能自给；银行转账只收到已锁定账户；不能跨租户；只读成员发起不了收款';
END $$;
DO $$ BEGIN
  -- 商户（工作流）补写支付机构的编号与结账页：只能写一次
  UPDATE payment_request SET provider_payment_id = 'int_aw_0001', checkout_url = 'https://checkout.airwallex.com/pay/int_aw_0001'
  WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a1';
  BEGIN
    UPDATE payment_request SET checkout_url = 'https://evil.example.com/pay' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a1';
    RAISE EXCEPTION '结账页地址被换掉了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE payment_request SET amount_minor = 1 WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a1';
    RAISE EXCEPTION '收款请求的金额被改了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a1';
    RAISE EXCEPTION '商户把经支付机构的收款标成了成功' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a1';
    RAISE EXCEPTION '商户删掉了收款请求' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2b: 支付机构编号与结账页只能补写一次；请求写定不可改、商户删不掉；经支付机构的成功只能由回调推动';
END $$;

-- ---------- 3. 回调防重放（E3 验收）：同一回调重放 10 次，账目只变一次；乱序不倒退 ----------
RESET ROLE;
SET ROLE app_platform;
DO $$
DECLARE
  i int;
  n int;
  applied int := 0;
  changed int := 0;
  t timestamptz;
BEGIN
  FOR i IN 1..10 LOOP
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, provider_object_id,
                               payment_request_id, amount_minor, currency, provider_status, occurred_at, payload)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_aw_0001','WEBHOOK',
            'payment_intent.succeeded','PAYMENT_SUCCEEDED','int_aw_0001','aaaaaaaa-8100-0000-0000-0000000000a1', 30000,'USD','SUCCEEDED',
            now() - interval '5 minutes','{"payment_intent_id": "int_aw_0001", "card": {"brand": "visa", "last4": "4242"}}')
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    applied := applied + n;
    IF n = 1 THEN   -- 只有真正插进去的那一次才推动收款状态
      UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a1' AND status IN ('PENDING', 'PROCESSING');
      GET DIAGNOSTICS n = ROW_COUNT;
      changed := changed + n;
    END IF;
  END LOOP;
  IF applied <> 1 OR changed <> 1 THEN RAISE EXCEPTION '重放 10 次，事件入库 % 次、状态变了 % 次', applied, changed USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM payment_event WHERE provider_event_id = 'evt_aw_0001') <> 1 THEN
    RAISE EXCEPTION '同一事件入库了不止一次' USING ERRCODE='T0001'; END IF;
  SELECT paid_at INTO t FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a1';
  IF t IS DISTINCT FROM now() THEN RAISE EXCEPTION '到账时间没盖上' USING ERRCODE='T0001'; END IF;
  -- 乱序：晚到的“处理中”事件不会把成功改回去
  INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id, occurred_at)
  VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_aw_0000','WEBHOOK',
          'payment_intent.requires_capture','PAYMENT_PROCESSING','aaaaaaaa-8100-0000-0000-0000000000a1', now() - interval '6 minutes');
  UPDATE payment_request SET status = 'PROCESSING' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a1' AND status = 'PENDING';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION '乱序的事件把状态改回去了' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE payment_request SET status = 'PROCESSING' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a1';
    RAISE EXCEPTION '成功被改回了处理中' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  IF (SELECT paid_at FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a1') <> t THEN
    RAISE EXCEPTION '到账时间被改了' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3a: 同一回调重放 10 次只入库一次、状态只变一次；乱序晚到的事件不会让状态倒退';
END $$;
DO $$ BEGIN
  BEGIN
    UPDATE payment_event SET amount_minor = 1 WHERE provider_event_id = 'evt_aw_0001';
    RAISE EXCEPTION '支付事件被改了' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege OR raise_exception THEN NULL;
  END;
  BEGIN
    DELETE FROM payment_event WHERE provider_event_id = 'evt_aw_0001';
    RAISE EXCEPTION '支付事件被删了' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege OR raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, occurred_at, payload)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_aw_card','WEBHOOK','x','OTHER', now(),
            '{"payment_method": {"card": {"number": "4111111111111111", "expiry_month": "12"}}}');
    RAISE EXCEPTION '载荷里带卡号也入库了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, occurred_at, payload)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_aw_cvc','WEBHOOK','x','OTHER', now(),
            '{"cvc": "123"}');
    RAISE EXCEPTION '载荷里带安全码也入库了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, occurred_at, payload)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a2','PAYPAL','evt_pp_payer','WEBHOOK','x','OTHER', now(),
            '{"resource": {"payer": {"email_address": "buyer@example.com"}}}');
    RAISE EXCEPTION '载荷里带买家个人信息也入库了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a2','PAYPAL','evt_pp_wrong','WEBHOOK','x','OTHER',
            'aaaaaaaa-8100-0000-0000-0000000000a1', now());
    RAISE EXCEPTION '别的连接的事件挂到了这笔收款上' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','PAYPAL','evt_mismatch','WEBHOOK','x','OTHER', now());
    RAISE EXCEPTION '事件的支付机构与连接不一致' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3b: 支付事件改不了、删不掉（平台也不行）；载荷拒收卡号、有效期、安全码与个人信息；事件与收款、连接必须对得上';
END $$;
RESET ROLE;
SET ROLE app_user;
DO $$ BEGIN
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_fake','WEBHOOK','x','PAYMENT_SUCCEEDED', now());
    RAISE EXCEPTION '商户伪造了支付事件' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF (SELECT count(*) FROM payment_event) <> 2 THEN RAISE EXCEPTION '商户应当只读到本租户的两条事件' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3c: 商户写不了支付事件，只读本租户的';
END $$;

-- ---------- 4. 切正式模式（E2-10）：沙箱里收成功过才行 ----------
DO $$ BEGIN
  BEGIN
    UPDATE psp_connection SET mode = 'LIVE' WHERE id = 'aaaaaaaa-6000-0000-0000-0000000000a2';
    RAISE EXCEPTION '沙箱里一笔没收成功就切了正式' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE psp_connection SET mode = 'LIVE', credentials_enc = decode(repeat('d1', 32), 'hex'), credential_last4 = 'LIV1'
  WHERE id = 'aaaaaaaa-6000-0000-0000-0000000000a1';
  IF (SELECT live_at FROM psp_connection WHERE id = 'aaaaaaaa-6000-0000-0000-0000000000a1') IS DISTINCT FROM now() THEN
    RAISE EXCEPTION '切正式的时间没盖上' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE psp_connection SET mode = 'TEST' WHERE id = 'aaaaaaaa-6000-0000-0000-0000000000a1';
    RAISE EXCEPTION '正式模式切回了测试' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 4: 沙箱里收成功过一笔才能切正式；只能单向切换';
END $$;

-- ---------- 5. 断开即作废未付的链接（E2-09）；能力受限、平台暂停时不能新建（E2-07、E4-05） ----------
INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                             currency, amount_minor, expires_at, allowed_payment_methods, idempotency_key)
VALUES ('aaaaaaaa-8100-0000-0000-0000000000a2','aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a1',
        'aaaaaaaa-7000-0000-0000-0000000000a1', 2,'BALANCE','x','PSP','aaaaaaaa-6000-0000-0000-0000000000a2','PAYPAL','USD', 1,
        now() + interval '7 days', ARRAY['PAYPAL'],'idem-a-pi1-balance-pp-0001');
UPDATE psp_connection SET status = 'DISCONNECTED', disconnected_by = 'aaaaaaaa-1111-0000-0000-0000000000c1', disconnect_mfa_at = now()
WHERE id = 'aaaaaaaa-6000-0000-0000-0000000000a2';
DO $$ BEGIN
  IF (SELECT status FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a2') <> 'EXPIRED' THEN
    RAISE EXCEPTION '断开后未付的链接没有作废' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                                 currency, amount_minor, expires_at, allowed_payment_methods, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a1','aaaaaaaa-7000-0000-0000-0000000000a1', 2,'BALANCE','x',
            'PSP','aaaaaaaa-6000-0000-0000-0000000000a2','PAYPAL','USD', 1, now() + interval '7 days', ARRAY['PAYPAL'],'idem-a-pi1-balance-pp-0002');
    RAISE EXCEPTION '断开的连接还能发起收款' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 5a: 断开连接时未付的链接立即作废；断开后不能再发起收款';
END $$;
RESET ROLE;
SET ROLE app_platform;
UPDATE psp_capability SET status = 'RESTRICTED', detail = '需补充资料'
WHERE psp_connection_id = 'aaaaaaaa-6000-0000-0000-0000000000a1' AND capability = 'PAYMENTS';
RESET ROLE;
SET ROLE app_user;
DO $$ BEGIN
  BEGIN
    INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                                 currency, amount_minor, expires_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a3','aaaaaaaa-7000-0000-0000-0000000000a3', 3,'BALANCE','x',
            'PSP','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','USD', 1, now() + interval '7 days','idem-a-pi3-balance-000001');
    RAISE EXCEPTION '支付机构受限时还能发起收款' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 5b: 支付机构把收款能力设为受限时不能新建收款请求';
END $$;
RESET ROLE;
SET ROLE app_platform;
UPDATE psp_capability SET status = 'ACTIVE', detail = NULL
WHERE psp_connection_id = 'aaaaaaaa-6000-0000-0000-0000000000a1' AND capability = 'PAYMENTS';
UPDATE psp_connection SET status = 'SUSPENDED', suspended_reason = '拒付率超过阈值（E4-05）' WHERE id = 'aaaaaaaa-6000-0000-0000-0000000000a1';
RESET ROLE;
SET ROLE app_user;
DO $$ BEGIN
  BEGIN
    INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                                 currency, amount_minor, expires_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a3','aaaaaaaa-7000-0000-0000-0000000000a3', 3,'BALANCE','x',
            'PSP','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','USD', 1, now() + interval '7 days','idem-a-pi3-balance-000002');
    RAISE EXCEPTION '平台暂停收款后还能发起收款' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 5c: 平台暂停收款（拒付率超限）后不能新建收款请求';
END $$;
RESET ROLE;
SET ROLE app_platform;
UPDATE psp_connection SET status = 'ACTIVE' WHERE id = 'aaaaaaaa-6000-0000-0000-0000000000a1';
RESET ROLE;
SET ROLE app_user;

-- ---------- 6. 银行转账与付款链接：核销要所有者或财务并填备注；自动匹配只由平台；水单不推动状态 ----------
INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id, transfer_reference,
                             currency, amount_minor, expires_at, idempotency_key) VALUES
 ('aaaaaaaa-8100-0000-0000-0000000000a4','aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a1',
  'aaaaaaaa-7000-0000-0000-0000000000a1', 2,'BALANCE','x','BANK_TRANSFER','aaaaaaaa-6100-0000-0000-0000000000a1','PI1-BAL-0001','USD', 1,
  now() + interval '7 days','idem-a-pi1-balance-bt-0001'),
 ('aaaaaaaa-8100-0000-0000-0000000000a6','aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a3',
  'aaaaaaaa-7000-0000-0000-0000000000a3', 1,'SAMPLE_FEE','x','BANK_TRANSFER','aaaaaaaa-6100-0000-0000-0000000000a1','PI3-SMP-0001','USD', 1,
  now() + interval '7 days','idem-a-pi3-sample-bt-00001');
INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id,
                             currency, amount_minor, expires_at, idempotency_key)
VALUES ('aaaaaaaa-8100-0000-0000-0000000000a7','aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a3',
        'aaaaaaaa-7000-0000-0000-0000000000a3', 2,'DEPOSIT','x','PAYMENT_LINK','aaaaaaaa-6200-0000-0000-0000000000a1','USD', 1,
        now() + interval '7 days','idem-a-pi3-deposit-pl-0001');
-- 复核中的一条（E3-05）：必须写理由
DO $$ BEGIN
  BEGIN
    INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                                 currency, amount_minor, expires_at, idempotency_key, review_status)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a3','aaaaaaaa-7000-0000-0000-0000000000a3', 3,'BALANCE','x',
            'PSP','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','USD', 1, now() + interval '7 days','idem-a-pi3-balance-000003','PENDING');
    RAISE EXCEPTION '进入复核却没写理由' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 6a: 进入人工复核必须写理由';
END $$;
INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                             currency, amount_minor, expires_at, idempotency_key, review_status, review_reasons)
VALUES ('aaaaaaaa-8100-0000-0000-0000000000a8','aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a3',
        'aaaaaaaa-7000-0000-0000-0000000000a3', 3,'BALANCE','x','PSP','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','USD', 1,
        now() + interval '7 days','idem-a-pi3-balance-000004','PENDING','["金额远超历史"]');

-- 买家：凭报价的令牌读收款请求的必要列；为待付的银行转账、付款链接上传水单
RESET ROLE;
SET ROLE app_public;
RESET app.user_id;
DO $$ BEGIN
  IF (SELECT count(*) FROM payment_request) <> 0 THEN RAISE EXCEPTION '没有令牌也读到了收款请求' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO bank_transfer_claim (tenant_id, payment_request_id, currency, amount_minor, slip_storage_key, slip_sha256, slip_mime_type, slip_size_bytes)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8100-0000-0000-0000000000a4','USD', 70000,'slips/a/nobody.jpg', repeat('0', 64),'image/jpeg', 1000);
    RAISE EXCEPTION '没有令牌也上传了水单' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 6b: 没有令牌既读不到收款请求，也传不了水单';
END $$;
SET app.buyer_token = 'tok-e3-a-proforma-q1-xxxxxxxxxx';
DO $$ BEGIN
  -- 第一份形式发票：定金已成功、PayPal 那条已作废（看不到）、尾款银行转账待付
  IF (SELECT count(*) FROM payment_request) <> 2
     OR NOT EXISTS (SELECT 1 FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a1' AND status = 'SUCCEEDED')
     OR NOT EXISTS (SELECT 1 FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a4' AND transfer_reference = 'PI1-BAL-0001') THEN
    RAISE EXCEPTION '买家读到的收款请求不对' USING ERRCODE='T0001'; END IF;
  BEGIN
    PERFORM idempotency_key FROM payment_request;
    RAISE EXCEPTION '买家读到了内部列' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  INSERT INTO bank_transfer_claim (tenant_id, payment_request_id, currency, amount_minor, payer_reference, paid_on,
                                   slip_storage_key, slip_sha256, slip_mime_type, slip_size_bytes)
  VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8100-0000-0000-0000000000a4','USD', 70000,'PI1-BAL-0001', current_date,
          'slips/a/pi1-balance.jpg', repeat('a', 64),'image/jpeg', 120000);
  BEGIN
    INSERT INTO bank_transfer_claim (tenant_id, payment_request_id, currency, amount_minor, slip_storage_key, slip_sha256, slip_mime_type, slip_size_bytes)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8100-0000-0000-0000000000a1','USD', 30000,'slips/a/psp.jpg', repeat('b', 64),'image/jpeg', 1000);
    RAISE EXCEPTION '为经支付机构的收款上传了水单' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception OR insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM bank_transfer_claim;
    RAISE EXCEPTION '买家读到了水单表' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a4';
    RAISE EXCEPTION '买家改了收款状态' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM payout_account;
    RAISE EXCEPTION '买家读到了收款账户表' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM psp_connection;
    RAISE EXCEPTION '买家读到了支付机构连接表' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM payment_event;
    RAISE EXCEPTION '买家读到了支付事件表' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM payment_plan;
    RAISE EXCEPTION '买家读到了付款计划表' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 6c: 买家凭令牌只读到这份单据的、可见的收款请求的必要列；能为待付的银行转账传水单，读不回来；改不了收款状态；收款账户、连接、事件、计划一概碰不到';
END $$;
SET app.buyer_token = 'tok-e3-a-proforma-q3-yyyyyyyyyy';
DO $$ BEGIN
  -- 第三份形式发票：样品费银行转账、定金付款链接可见；复核中的尾款看不到
  IF (SELECT count(*) FROM payment_request) <> 2 OR EXISTS (SELECT 1 FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a8') THEN
    RAISE EXCEPTION '复核中的收款请求被买家看到了' USING ERRCODE='T0001'; END IF;
  INSERT INTO bank_transfer_claim (tenant_id, payment_request_id, currency, amount_minor, slip_storage_key, slip_sha256, slip_mime_type, slip_size_bytes)
  VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8100-0000-0000-0000000000a7','USD', 10000,'slips/a/pi3-deposit.png', repeat('c', 64),'image/png', 5000);
  RAISE NOTICE 'ok 6d: 复核中的收款请求买家看不到；付款链接也能传凭证';
END $$;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-0000000000e3';
DO $$ BEGIN
  IF (SELECT count(*) FROM payment_request) <> 0 THEN RAISE EXCEPTION '令牌放到别的租户的站点上还读得到' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6e: 令牌换了租户上下文读不到';
END $$;
RESET app.buyer_token;

-- 商户核销
RESET ROLE;
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-0000000000e3';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-0000000000c3';
DO $$ BEGIN
  IF (SELECT status FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a4') <> 'PENDING' THEN
    RAISE EXCEPTION '上传水单推动了收款状态' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE payment_request SET status = 'SUCCEEDED', reconciled_by = 'aaaaaaaa-1111-0000-0000-0000000000c3', reconcile_note = '看到水单'
    WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a4';
    RAISE EXCEPTION '业务核销了收款' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE bank_transfer_claim SET status = 'ACCEPTED', reviewed_by = 'aaaaaaaa-1111-0000-0000-0000000000c3'
    WHERE payment_request_id = 'aaaaaaaa-8100-0000-0000-0000000000a4';
    RAISE EXCEPTION '业务审核了水单' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000c1';
  BEGIN
    UPDATE payment_request SET status = 'SUCCEEDED', reconciled_by = 'aaaaaaaa-1111-0000-0000-0000000000c1'
    WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a4';
    RAISE EXCEPTION '核销没填备注' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a4';
    RAISE EXCEPTION '没人核销也成功了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE payment_request SET status = 'SUCCEEDED', bank_txn_ref = 'AWX-TXN-1' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a6';
    RAISE EXCEPTION '商户冒充对账任务自动匹配' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE payment_request SET status = 'FAILED' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a4';
    RAISE EXCEPTION '银行转账被标为失败' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE payment_request SET status = 'SUCCEEDED', reconciled_by = 'aaaaaaaa-1111-0000-0000-0000000000c1', reconcile_note = '已核对 Vietcombank 入账'
  WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a4';
  UPDATE bank_transfer_claim SET status = 'ACCEPTED', reviewed_by = 'aaaaaaaa-1111-0000-0000-0000000000c1'
  WHERE payment_request_id = 'aaaaaaaa-8100-0000-0000-0000000000a4';
  UPDATE payment_request SET status = 'SUCCEEDED', reconciled_by = 'aaaaaaaa-1111-0000-0000-0000000000c1', reconcile_note = '买家的 Stripe 收据已核对'
  WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a7';
  BEGIN
    UPDATE bank_transfer_claim SET status = 'REJECTED', reviewed_by = 'aaaaaaaa-1111-0000-0000-0000000000c1'
    WHERE payment_request_id = 'aaaaaaaa-8100-0000-0000-0000000000a7';
    RAISE EXCEPTION '驳回水单没写原因' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT paid_at FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a4') IS NULL
     OR (SELECT reviewed_at FROM bank_transfer_claim WHERE payment_request_id = 'aaaaaaaa-8100-0000-0000-0000000000a4') IS NULL THEN
    RAISE EXCEPTION '核销或审核的时间没盖上' USING ERRCODE='T0001'; END IF;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000c3';
  RAISE NOTICE 'ok 6f: 水单不推动状态；核销要所有者或财务本人并填备注；自动匹配商户冒充不了；银行转账没有“失败”；驳回要写原因';
END $$;
RESET ROLE;
SET ROLE app_platform;
DO $$ BEGIN
  -- 对账任务按金额与附言匹配到 Airwallex 的入账流水（E3-09）
  UPDATE payment_request SET status = 'SUCCEEDED', bank_txn_ref = 'AWX-TXN-20261125-0001' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a6';
  -- 人工复核：平台放行
  UPDATE payment_request SET review_status = 'APPROVED' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a8';
  IF (SELECT reviewed_at FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a8') IS NULL
     OR (SELECT paid_at FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a6') IS NULL THEN
    RAISE EXCEPTION '自动匹配或复核的时间没盖上' USING ERRCODE='T0001'; END IF;
  IF (SELECT livemode FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a8') IS NOT TRUE THEN
    RAISE EXCEPTION '正式模式下建的收款请求没标为正式' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6g: 平台的对账任务能按流水自动匹配；复核结论由平台给出；正式模式下的请求标为正式';
END $$;
RESET ROLE;
SET ROLE app_user;
DO $$ BEGIN
  BEGIN
    UPDATE payment_request SET review_status = 'REJECTED' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a8';
    RAISE EXCEPTION '商户改了复核结论' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 6h: 商户改不了复核结论';
END $$;

-- ---------- 7. 取消付款计划：要先作废进行中的收款请求；取消后不能再发起 ----------
DO $$ BEGIN
  BEGIN
    UPDATE payment_plan SET status = 'CANCELLED' WHERE id = 'aaaaaaaa-8000-0000-0000-0000000000a3';
    RAISE EXCEPTION '还有进行中的收款就取消了计划' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE payment_request SET status = 'EXPIRED' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a8';
  UPDATE payment_plan SET status = 'CANCELLED' WHERE id = 'aaaaaaaa-8000-0000-0000-0000000000a3';
  IF (SELECT cancelled_by FROM payment_plan WHERE id = 'aaaaaaaa-8000-0000-0000-0000000000a3') <> 'aaaaaaaa-1111-0000-0000-0000000000c3' THEN
    RAISE EXCEPTION '取消人没记下' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                                 currency, amount_minor, expires_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a3','aaaaaaaa-7000-0000-0000-0000000000a3', 3,'BALANCE','x',
            'PSP','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','USD', 1, now() + interval '7 days','idem-a-pi3-balance-000005');
    RAISE EXCEPTION '取消的计划还能发起收款' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE payment_request SET status = 'PENDING' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a8';
    RAISE EXCEPTION '过期的收款请求又复活了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 7: 计划取消前要先作废进行中的请求；取消后不能再发起；过期是终态';
END $$;

-- ---------- 8. 跨租户 ----------
DO $$ BEGIN
  IF (SELECT count(*) FROM payment_plan WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-0000000000e3') <> 0
     OR (SELECT count(*) FROM payment_request WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-0000000000e3') <> 0
     OR (SELECT count(*) FROM bank_transfer_claim) <> 2 THEN
    RAISE EXCEPTION '读到了别的租户的付款计划或收款请求，或水单行数不对' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 8: 付款计划、收款请求、水单按租户隔离';
END $$;

RESET ROLE;
DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
