-- =====================================================================
-- FIX-FRZ-06-AMT-B 独立验收测试（由非实现方编写）：payment_event 库层金额约束（规格 C1–C5）。
-- 规格：docs/engineering/fix-frz-06-amt-b-spec.md §C；对应迁移 0975_payment_event_amount_guard.sql。
-- C1 PAYMENT_SUCCEEDED 必须带 amount_minor 与 currency（23514）
-- C2 PAYMENT_SUCCEEDED 挂收款请求时金额必须等于请求金额（23514）
-- C3 REFUND_SUCCEEDED 挂收款请求且带金额时不得超过请求金额（23514）
-- C4 保留原有连接一致、币种一致、received_at 由库盖；只增不改；RLS 与权限不变
-- C5 其他 kind 不受影响，可不带金额
-- 任何一条不满足都以 SQLSTATE T0001 报错；最后一条 NOTICE 是“全部测试通过”。
-- 种子数据沿用 0620_e3_payment_request.sql 的写法（收款请求 a1：USD 30000，Airwallex 直连 a1）。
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

-- B 租户也开一条 Airwallex 连接（跨租户用例）
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-0000000000e3';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-0000000000d1';
INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, connected_by)
VALUES ('bbbbbbbb-6000-0000-0000-0000000000b1','bbbbbbbb-0000-0000-0000-0000000000e3','AIRWALLEX','DIRECT', decode(repeat('b1', 32), 'hex'),
        'bbbbbbbb-1111-0000-0000-0000000000d1');
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-0000000000e3';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-0000000000c1';

INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
VALUES ('aaaaaaaa-8000-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-7000-0000-0000-0000000000a1','USD', 100000,
        '[{"seq": 1, "kind": "DEPOSIT", "label": "30% deposit", "percent_bps": 3000, "amount_minor": 30000},
          {"seq": 2, "kind": "BALANCE", "label": "Balance before shipment", "amount_minor": 70000}]','aaaaaaaa-1111-0000-0000-0000000000c1');
INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                             currency, amount_minor, expires_at, allowed_payment_methods, note, idempotency_key, created_by)
VALUES ('aaaaaaaa-8100-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-8000-0000-0000-0000000000a1',
        'aaaaaaaa-7000-0000-0000-0000000000a1', 1,'CUSTOM','x','PSP','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','USD', 30000,
        now() + interval '7 days', ARRAY['CARD'],'Deposit','idem-amtb-a1-deposit-0001','aaaaaaaa-1111-0000-0000-0000000000c1');
DO $$ BEGIN
  IF (SELECT amount_minor FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000a1') <> 30000 THEN
    RAISE EXCEPTION '种子：收款请求金额应为 30000' USING ERRCODE='T0001'; END IF;
END $$;
RESET ROLE;

SET ROLE app_platform;

-- ---------- C1：PAYMENT_SUCCEEDED 必须带金额与币种 ----------
DO $$ BEGIN
  -- 不挂收款请求、金额币种都缺
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c1_none_noreq','WEBHOOK',
            'payment_intent.succeeded','PAYMENT_SUCCEEDED', now());
    RAISE EXCEPTION 'C1：不带金额币种的 PAYMENT_SUCCEEDED（未挂请求）入库了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 挂收款请求、金额币种都缺
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c1_none_req','WEBHOOK',
            'payment_intent.succeeded','PAYMENT_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', now());
    RAISE EXCEPTION 'C1：不带金额币种的 PAYMENT_SUCCEEDED（挂请求）入库了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 来源为对账补来的同样要带
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c1_none_recon','RECONCILE',
            'payment_intent.succeeded','PAYMENT_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', now());
    RAISE EXCEPTION 'C1：对账补来的 PAYMENT_SUCCEEDED 不带金额币种也入库了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 只带金额不带币种 / 只带币种不带金额
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id, amount_minor, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c1_nocur','WEBHOOK',
            'payment_intent.succeeded','PAYMENT_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', 30000, now());
    RAISE EXCEPTION 'C1：缺币种的 PAYMENT_SUCCEEDED 入库了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id, currency, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c1_noamt','WEBHOOK',
            'payment_intent.succeeded','PAYMENT_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1','USD', now());
    RAISE EXCEPTION 'C1：缺金额的 PAYMENT_SUCCEEDED 入库了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT count(*) FROM payment_event WHERE provider_event_id LIKE 'evt_c1_%') <> 0 THEN
    RAISE EXCEPTION 'C1：被拒的事件留在了表里' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok C1: PAYMENT_SUCCEEDED 缺金额或币种一律 23514 拒收';
END $$;

-- ---------- C2：挂收款请求时金额必须相等 ----------
DO $$
DECLARE n int;
BEGIN
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id,
                               amount_minor, currency, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c2_under','WEBHOOK',
            'payment_intent.succeeded','PAYMENT_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', 29999,'USD', now());
    RAISE EXCEPTION 'C2：少付的 PAYMENT_SUCCEEDED 入库了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id,
                               amount_minor, currency, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c2_over','WEBHOOK',
            'payment_intent.succeeded','PAYMENT_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', 30001,'USD', now());
    RAISE EXCEPTION 'C2：多付的 PAYMENT_SUCCEEDED 入库了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id,
                               amount_minor, currency, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c2_zero','WEBHOOK',
            'payment_intent.succeeded','PAYMENT_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', 0,'USD', now());
    RAISE EXCEPTION 'C2：金额 0 的 PAYMENT_SUCCEEDED 入库了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 原有触发器：币种不一致仍拒（C4 保留）
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id,
                               amount_minor, currency, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c2_eur','WEBHOOK',
            'payment_intent.succeeded','PAYMENT_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', 30000,'EUR', now());
    RAISE EXCEPTION 'C4：币种不一致的 PAYMENT_SUCCEEDED 入库了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 正例：金额币种相等，入库；received_at 由库盖（C4）
  INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id,
                             amount_minor, currency, occurred_at, received_at)
  VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c2_ok','WEBHOOK',
          'payment_intent.succeeded','PAYMENT_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', 30000,'USD', now() - interval '5 minutes',
          '2000-01-01T00:00:00Z');
  IF (SELECT received_at FROM payment_event WHERE provider_event_id = 'evt_c2_ok') IS DISTINCT FROM now() THEN
    RAISE EXCEPTION 'C4：received_at 不是由库盖的' USING ERRCODE='T0001'; END IF;
  -- 正例重放 10 次：只入库一次
  FOR i IN 1..10 LOOP
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id,
                               amount_minor, currency, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c2_ok','WEBHOOK',
            'payment_intent.succeeded','PAYMENT_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', 30000,'USD', now())
    ON CONFLICT DO NOTHING;
  END LOOP;
  SELECT count(*) INTO n FROM payment_event WHERE provider_event_id = 'evt_c2_ok';
  IF n <> 1 THEN RAISE EXCEPTION 'C2：相等金额的事件应入库且只入库一次，实际 % 条', n USING ERRCODE='T0001'; END IF;
  -- 不挂收款请求、带金额币种的 PAYMENT_SUCCEEDED 不受 C2 约束
  INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, amount_minor, currency, occurred_at)
  VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c2_noreq','WEBHOOK',
          'payment_intent.succeeded','PAYMENT_SUCCEEDED', 123,'USD', now());
  IF (SELECT count(*) FROM payment_event WHERE provider_event_id IN ('evt_c2_under','evt_c2_over','evt_c2_zero','evt_c2_eur')) <> 0 THEN
    RAISE EXCEPTION 'C2：被拒的事件留在了表里' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok C2: 挂收款请求的 PAYMENT_SUCCEEDED 金额不等即 23514 拒收，相等入库且防重放；币种不一致仍拒；received_at 由库盖';
END $$;

-- ---------- C3：REFUND_SUCCEEDED 不得超过收款请求金额 ----------
DO $$ BEGIN
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id,
                               amount_minor, currency, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c3_over','WEBHOOK',
            'refund.succeeded','REFUND_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', 30001,'USD', now());
    RAISE EXCEPTION 'C3：超过收款金额的 REFUND_SUCCEEDED 入库了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id,
                               amount_minor, currency, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c3_huge','RECONCILE',
            'refund.succeeded','REFUND_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', 9000000,'USD', now());
    RAISE EXCEPTION 'C3：远超收款金额的 REFUND_SUCCEEDED 入库了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 等于、小于收款金额：通过
  INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id,
                             amount_minor, currency, occurred_at)
  VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c3_full','WEBHOOK',
          'refund.succeeded','REFUND_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', 30000,'USD', now());
  INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id,
                             amount_minor, currency, occurred_at)
  VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c3_part','WEBHOOK',
          'refund.succeeded','REFUND_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', 100,'USD', now());
  -- 挂请求但不带金额：不受 C3 约束
  INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id, occurred_at)
  VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c3_noamt','WEBHOOK',
          'refund.succeeded','REFUND_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', now());
  IF (SELECT count(*) FROM payment_event WHERE provider_event_id IN ('evt_c3_full','evt_c3_part','evt_c3_noamt')) <> 3 THEN
    RAISE EXCEPTION 'C3：合规的退款事件没有全部入库' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM payment_event WHERE provider_event_id IN ('evt_c3_over','evt_c3_huge')) <> 0 THEN
    RAISE EXCEPTION 'C3：被拒的退款事件留在了表里' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok C3: 挂收款请求的 REFUND_SUCCEEDED 金额超过请求金额即 23514 拒收，不超过或不带金额通过';
END $$;

-- ---------- C5：其他 kind 照常，可不带金额 ----------
DO $$
DECLARE k text;
BEGIN
  FOREACH k IN ARRAY ARRAY['PAYMENT_PROCESSING','PAYMENT_FAILED','PAYMENT_CANCELLED','REFUND_FAILED','DISPUTE_OPENED','DISPUTE_UPDATED',
                           'DISPUTE_WON','DISPUTE_LOST','OTHER'] LOOP
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c5_' || lower(k),'WEBHOOK',
            'x', k,'aaaaaaaa-8100-0000-0000-0000000000a1', now());
  END LOOP;
  -- 失败事件带着与请求不同的金额也不受 C2 约束（只约束 PAYMENT_SUCCEEDED）
  INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id,
                             amount_minor, currency, occurred_at)
  VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c5_failed_amt','WEBHOOK',
          'payment_intent.payment_failed','PAYMENT_FAILED','aaaaaaaa-8100-0000-0000-0000000000a1', 1,'USD', now());
  INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, occurred_at)
  VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c5_cap','WEBHOOK',
          'account.capability.updated','CAPABILITY_UPDATED', now());
  IF (SELECT count(*) FROM payment_event WHERE provider_event_id LIKE 'evt_c5_%') <> 11 THEN
    RAISE EXCEPTION 'C5：其他种类的事件没有全部入库' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok C5: 失败、取消、争议、能力变更、OTHER 等事件不受金额约束';
END $$;

-- ---------- C4：原有约束保留、只增不改、跨租户 ----------
DO $$ BEGIN
  -- 连接不一致仍拒
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id,
                               amount_minor, currency, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a2','PAYPAL','evt_c4_conn','WEBHOOK','x',
            'PAYMENT_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', 30000,'USD', now());
    RAISE EXCEPTION 'C4：别的连接的成功事件挂到了这笔收款上' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 跨租户：B 的事件挂 A 的收款请求，组合外键拒绝
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id,
                               amount_minor, currency, occurred_at)
    VALUES ('bbbbbbbb-0000-0000-0000-0000000000e3','bbbbbbbb-6000-0000-0000-0000000000b1','AIRWALLEX','evt_c4_cross','WEBHOOK','x',
            'PAYMENT_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', 30000,'USD', now());
    RAISE EXCEPTION 'C4：B 的成功事件挂到了 A 的收款请求上' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation OR check_violation THEN NULL;
  END;
  -- B 自己的、不挂请求的成功事件：必须带金额币种（C1 对每个租户都生效）
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, occurred_at)
    VALUES ('bbbbbbbb-0000-0000-0000-0000000000e3','bbbbbbbb-6000-0000-0000-0000000000b1','AIRWALLEX','evt_c4_b_none','WEBHOOK','x',
            'PAYMENT_SUCCEEDED', now());
    RAISE EXCEPTION 'C1：B 租户不带金额币种的 PAYMENT_SUCCEEDED 入库了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 只增不改：平台角色也改不了、删不掉
  BEGIN
    UPDATE payment_event SET amount_minor = 1 WHERE provider_event_id = 'evt_c2_ok';
    RAISE EXCEPTION 'C4：支付事件被改了' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege OR raise_exception THEN NULL;
  END;
  BEGIN
    DELETE FROM payment_event WHERE provider_event_id = 'evt_c2_ok';
    RAISE EXCEPTION 'C4：支付事件被删了' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege OR raise_exception THEN NULL;
  END;
  IF (SELECT amount_minor FROM payment_event WHERE provider_event_id = 'evt_c2_ok') <> 30000 THEN
    RAISE EXCEPTION 'C4：支付事件金额被改动' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok C4a: 连接一致、跨租户外键保留；表仍只增不改';
END $$;
RESET ROLE;

-- 商户（app_user）：写不了支付事件、改删不了，只读本租户
SET ROLE app_user;
DO $$
DECLARE n int;
BEGIN
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id,
                               amount_minor, currency, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e3','aaaaaaaa-6000-0000-0000-0000000000a1','AIRWALLEX','evt_c4_fake','WEBHOOK','x',
            'PAYMENT_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000a1', 30000,'USD', now());
    RAISE EXCEPTION 'C4：商户伪造了支付事件' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE payment_event SET amount_minor = 1 WHERE provider_event_id = 'evt_c2_ok';
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> 0 THEN RAISE EXCEPTION 'C4：商户改了支付事件' USING ERRCODE='T0001'; END IF;
    RAISE EXCEPTION 'C4：商户 UPDATE 支付事件没有被拒' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege OR raise_exception THEN NULL;
  END;
  BEGIN
    DELETE FROM payment_event WHERE provider_event_id = 'evt_c2_ok';
    RAISE EXCEPTION 'C4：商户 DELETE 支付事件没有被拒' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege OR raise_exception THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM payment_event WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-0000000000e3') THEN
    RAISE EXCEPTION 'C4：商户读到了别的租户的支付事件' USING ERRCODE='T0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM payment_event WHERE provider_event_id = 'evt_c2_ok') THEN
    RAISE EXCEPTION 'C4：商户读不到本租户的支付事件' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok C4b: 商户写、改、删不了支付事件，只读本租户的';
END $$;

-- B 的上下文：读不到 A 的事件
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-0000000000e3';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-0000000000d1';
DO $$ BEGIN
  IF (SELECT count(*) FROM payment_event) <> 0 THEN
    RAISE EXCEPTION 'C4：B 租户读到了 A 的支付事件' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok C4c: B 租户读不到 A 的支付事件';
END $$;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-0000000000e3';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-0000000000c1';

RESET ROLE;
DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
