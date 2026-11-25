-- =====================================================================
-- 0152_a5_budget_invoice_outbox.sql 的断言：预算、发票引用、计费系统对应、用量事件发件箱；订阅表的标注
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出；满足时输出 ok N，最后一条是“全部测试通过”。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-my','Lamp MY Sdn Bhd','甲：马来西亚灯饰厂','MY','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-sg','Kettle SG Pte Ltd','乙：新加坡小家电厂','SG','appliance','1.0'),
 ('dddddddd-0000-0000-0000-000000000004','bulb-my','Bulb MY Sdn Bhd','丁：还没开钱包','MY','lighting','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','甲老板'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','乙老板'),
 ('eeeeeeee-1111-0000-0000-000000000009','ops@platform.example','运营同事');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO staff_account (user_id, role) VALUES ('eeeeeeee-1111-0000-0000-000000000009','PLATFORM_ADMIN');
INSERT INTO price_list (id, version, effective_from) VALUES ('d0000000-0000-0000-0000-000000000001', 1, now());
INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
VALUES ('d1000000-0000-0000-0000-000000000002','d0000000-0000-0000-0000-000000000001', 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 4000, 5200);
UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = 'eeeeeeee-1111-0000-0000-000000000009' WHERE version = 1;
INSERT INTO wallet (tenant_id, currency) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','USD'),
 ('bbbbbbbb-0000-0000-0000-000000000002','USD');
INSERT INTO topup (id, tenant_id, currency, method, amount_minor) VALUES
 ('a0000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','USD','MANUAL', 1000),
 ('b0000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','USD','MANUAL', 1000);
UPDATE topup SET status = 'CREDITED', bank_reference = 'REF-A-1', credited_by = 'eeeeeeee-1111-0000-0000-000000000009' WHERE id = 'a0000000-0000-0000-0000-000000000001';
UPDATE topup SET status = 'CREDITED', bank_reference = 'REF-B-1', credited_by = 'eeeeeeee-1111-0000-0000-000000000009' WHERE id = 'b0000000-0000-0000-0000-000000000001';
INSERT INTO usage_charge (id, tenant_id, currency, idempotency_key, charge_kind, task_key, budget_scope, price_list_id, price_item_id,
                          quantity, cost_micros, markup_bps, price_micros, amount_micros) VALUES
 ('a5000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','USD','post-a-1','THIRD_PARTY','social.publish','SOCIAL',
  'd0000000-0000-0000-0000-000000000001','d1000000-0000-0000-0000-000000000002', 1, 4000, 3000, 5200, 5200),
 ('b5000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','USD','post-b-1','THIRD_PARTY','social.publish','SOCIAL',
  'd0000000-0000-0000-0000-000000000001','d1000000-0000-0000-0000-000000000002', 1, 4000, 3000, 5200, 5200);
-- 乙的预算、发票、对应、发件箱各一行，下面验证甲看不到
INSERT INTO budget (tenant_id, currency, scope, period, limit_micros) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','USD','TOTAL','MONTHLY', 50000000);
INSERT INTO invoice_ref (tenant_id, doc_type, source, external_id, number, currency, total_minor, issued_at, topup_id)
VALUES ('bbbbbbbb-0000-0000-0000-000000000002','RECEIPT','BUILTIN','rcpt-b-1','R-2026-0002','USD', 1000, now(), 'b0000000-0000-0000-0000-000000000001');
INSERT INTO billing_customer_map (tenant_id, currency, external_customer_id, provider_customer_id, provider_wallet_id)
VALUES ('bbbbbbbb-0000-0000-0000-000000000002','USD','bbbbbbbb-0000-0000-0000-000000000002','lago_cus_b','lago_wal_b');
INSERT INTO usage_event_outbox (tenant_id, transaction_id, event_code, occurred_at, payload, usage_charge_id)
VALUES ('bbbbbbbb-0000-0000-0000-000000000002','post-b-1','third_party_fee', now(), '{"code":"aggregator_post","count":1}', 'b5000000-0000-0000-0000-000000000001');
RESET ROLE;

-- =====================================================================
-- 1. 预算
-- =====================================================================
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO budget (tenant_id, currency, scope, period, limit_micros, updated_by) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','USD','TOTAL','MONTHLY', 20000000, 'aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-0000-0000-0000-000000000001','USD','SOCIAL','MONTHLY', 5000000, 'aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-0000-0000-0000-000000000001','USD','INQUIRY','DAILY', 300000, 'aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-0000-0000-0000-000000000001','USD','SITE_CHAT','DAILY', 300000, 'aaaaaaaa-1111-0000-0000-000000000001');
DO $$ BEGIN
  IF (SELECT count(*) FROM budget) <> 4 THEN RAISE EXCEPTION 'merchant should see its own 4 budgets only' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1a: 商户能设总预算、各项自动化的月预算、买家触发两项的每日上限；看不到别家的';
  BEGIN
    INSERT INTO budget (tenant_id, currency, scope, period, limit_micros) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','USD','SOCIAL','MONTHLY', 1);
    RAISE EXCEPTION 'duplicate budget' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 1b: 同一项、同一周期只有一条预算';
  END;
  BEGIN
    INSERT INTO budget (tenant_id, currency, scope, period, limit_micros) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','USD','SOCIAL','DAILY', 1);
    RAISE EXCEPTION 'daily cap on a scope that is not buyer-triggered' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO budget (tenant_id, currency, scope, period, limit_micros) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','USD','WEEKLY_REPORT','MONTHLY', -1);
    RAISE EXCEPTION 'negative budget' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO budget (tenant_id, currency, scope, period, limit_micros) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','USD','EVERYTHING','MONTHLY', 1);
    RAISE EXCEPTION 'unknown budget scope' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO budget (tenant_id, currency, scope, period, limit_micros) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','USD','WEEKLY_REPORT','YEARLY', 1);
    RAISE EXCEPTION 'unknown budget period' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 1c: 每日上限只给询盘处理与站点客服；金额不为负；范围与周期取值受约束';
  END;
  BEGIN
    INSERT INTO budget (tenant_id, currency, scope, period, limit_micros) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','MYR','WEEKLY_REPORT','MONTHLY', 1);
    RAISE EXCEPTION 'budget in a currency other than the wallet''s' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'ok 1d: 预算的币种必须是钱包币种';
  END;
  BEGIN
    INSERT INTO budget (tenant_id, currency, scope, period, limit_micros) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','USD','SOCIAL','MONTHLY', 1);
    RAISE EXCEPTION 'cross-tenant budget' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE budget SET limit_micros = 0 WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
  DELETE FROM budget WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
  -- 预算用掉多少：按消耗明细汇总。甲这个月社媒花了 5200 micros
  IF (SELECT sum(amount_micros) FROM usage_charge WHERE budget_scope = 'SOCIAL' AND occurred_at >= date_trunc('month', now())) <> 5200 THEN
    RAISE EXCEPTION 'budget consumption should be derivable from usage_charge' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1e: 写不进别家的预算；预算用量可以从消耗明细按范围与时间汇总出来';
END $$;
UPDATE budget SET limit_micros = 8000000 WHERE scope = 'SOCIAL';
DELETE FROM budget WHERE scope = 'SITE_CHAT';
DO $$ BEGIN
  IF (SELECT limit_micros <> 8000000 OR updated_at < created_at FROM budget WHERE scope = 'SOCIAL') OR (SELECT count(*) FROM budget) <> 3 THEN
    RAISE EXCEPTION 'merchant should be able to change and remove its budgets' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1f: 商户可以改、可以撤掉自己的预算';
END $$;
SET app.tenant_id = 'dddddddd-0000-0000-0000-000000000004';
DO $$ BEGIN
  BEGIN
    INSERT INTO budget (tenant_id, currency, scope, period, limit_micros) VALUES ('dddddddd-0000-0000-0000-000000000004','USD','TOTAL','MONTHLY', 1);
    RAISE EXCEPTION 'budget without wallet' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'ok 1g: 没开钱包（没选币种）的租户设不了预算';
  END;
END $$;
RESET ROLE;

-- =====================================================================
-- 2. 发票引用、计费系统对应：平台写，商户只读自己的
-- =====================================================================
SET ROLE app_platform;
INSERT INTO invoice_ref (tenant_id, doc_type, source, external_id, number, currency, total_minor, tax_minor, issued_at, topup_id)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','RECEIPT','LAGO','lago-inv-1','R-2026-0001','USD', 1000, 0, now(), 'a0000000-0000-0000-0000-000000000001');
INSERT INTO invoice_ref (tenant_id, doc_type, source, external_id, number, currency, total_minor, tax_minor, issued_at, period_start, period_end)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','INVOICE','LAGO','lago-inv-2','INV-2026-0001','USD', 1060, 60, now(), '2026-11-01', '2026-11-30');
INSERT INTO billing_customer_map (tenant_id, currency, external_customer_id, provider_customer_id, provider_wallet_id)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','USD','aaaaaaaa-0000-0000-0000-000000000001','lago_cus_a','lago_wal_a');
DO $$ BEGIN
  BEGIN
    INSERT INTO invoice_ref (tenant_id, doc_type, source, external_id, number, currency, total_minor, issued_at, topup_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','RECEIPT','LAGO','lago-inv-1','R-2026-0009','USD', 1000, now(), 'a0000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'same billing document registered twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO invoice_ref (tenant_id, doc_type, source, external_id, number, currency, total_minor, issued_at, period_start, period_end)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','INVOICE','LAGO','lago-inv-3','INV-2026-0001','USD', 1, now(), '2026-11-01', '2026-11-30');
    RAISE EXCEPTION 'duplicate invoice number' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 2a: 同一份票据不重复登记，票号不重复';
  END;
  BEGIN
    INSERT INTO invoice_ref (tenant_id, doc_type, source, external_id, number, currency, total_minor, issued_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','RECEIPT','LAGO','lago-inv-4','R-2026-0004','USD', 1000, now());
    RAISE EXCEPTION 'receipt without top-up' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO invoice_ref (tenant_id, doc_type, source, external_id, number, currency, total_minor, tax_minor, issued_at, period_start, period_end)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','INVOICE','LAGO','lago-inv-5','INV-2026-0005','USD', 100, 200, now(), '2026-11-01', '2026-11-30');
    RAISE EXCEPTION 'tax above total' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO invoice_ref (tenant_id, doc_type, source, external_id, number, currency, total_minor, issued_at, period_start, period_end)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','CREDIT_NOTE','LAGO','lago-inv-6','CN-2026-0001','USD', 100, now(), '2026-11-01', '2026-11-30');
    RAISE EXCEPTION 'unknown document type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2b: 收据必须对应一笔充值；税额不超过总额；票据类型受约束';
  END;
  BEGIN  -- 甲的收据引用乙的充值
    INSERT INTO invoice_ref (tenant_id, doc_type, source, external_id, number, currency, total_minor, issued_at, topup_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','RECEIPT','LAGO','lago-inv-7','R-2026-0007','USD', 1000, now(), 'b0000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'receipt referencing another tenant''s top-up' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'ok 2c: 票据不能引用别的租户的充值';
  END;
  BEGIN
    INSERT INTO billing_customer_map (tenant_id, currency, external_customer_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','USD','another');
    RAISE EXCEPTION 'two billing customers for one tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO billing_customer_map (tenant_id, currency, external_customer_id) VALUES ('dddddddd-0000-0000-0000-000000000004','USD','aaaaaaaa-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'one billing customer mapped to two tenants' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 2d: 租户与计费系统的客户一一对应';
  END;
  BEGIN  -- 丁还没开钱包（没选币种）
    INSERT INTO billing_customer_map (tenant_id, currency, external_customer_id) VALUES ('dddddddd-0000-0000-0000-000000000004','USD','dddddddd-0000-0000-0000-000000000004');
    RAISE EXCEPTION 'billing customer before the wallet' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 甲的钱包是美元：计费系统里的客户只能是美元，之后也改不了
    UPDATE billing_customer_map SET currency = 'MYR' WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'billing customer currency changed' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'ok 2d2: 先开钱包才能建计费客户；客户币种就是钱包币种，建好后改不了（A5-25）';
  END;
  BEGIN
    UPDATE billing_customer_map SET reconciled_at = now() WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'reconciliation time without result' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE billing_customer_map SET reconciled_at = now(), reconcile_diff_micros = 0 WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  UPDATE invoice_ref SET voided_at = now() WHERE external_id = 'lago-inv-2';
  RAISE NOTICE 'ok 2e: 平台可以记下每日对平的结果、把票据标成作废';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM invoice_ref) <> 2 OR (SELECT count(*) FROM invoice_ref WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') <> 0
     OR (SELECT count(*) FROM billing_customer_map) <> 1 OR (SELECT provider_customer_id FROM billing_customer_map) <> 'lago_cus_a' THEN
    RAISE EXCEPTION 'merchant should read exactly its own invoices and mapping' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2f: 商户读得到自己的票据与对应，读不到别家的';
  BEGIN
    INSERT INTO invoice_ref (tenant_id, doc_type, source, external_id, number, currency, total_minor, issued_at, period_start, period_end)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','INVOICE','BUILTIN','self-1','INV-SELF-1','USD', 1, now(), '2026-11-01', '2026-11-30');
    RAISE EXCEPTION 'merchant wrote an invoice' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE invoice_ref SET total_minor = 0;
    RAISE EXCEPTION 'merchant updated an invoice' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE billing_customer_map SET reconcile_diff_micros = 0;
    RAISE EXCEPTION 'merchant updated the billing mapping' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM billing_customer_map;
    RAISE EXCEPTION 'merchant deleted the billing mapping' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2g: 商户不能写票据与计费系统对应';
  END;
END $$;

-- =====================================================================
-- 3. 用量事件发件箱：商户侧只能写入待发的；按幂等键去重
-- =====================================================================
INSERT INTO usage_event_outbox (tenant_id, transaction_id, event_code, occurred_at, payload, usage_charge_id)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','post-a-1','third_party_fee', now(), '{"code":"aggregator_post","count":1}', 'a5000000-0000-0000-0000-000000000001');
DO $$
DECLARE i int;
BEGIN
  FOR i IN 1..10 LOOP
    INSERT INTO usage_event_outbox (tenant_id, transaction_id, event_code, occurred_at, payload, usage_charge_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','post-a-1','third_party_fee', now(), '{"code":"aggregator_post","count":1}', 'a5000000-0000-0000-0000-000000000001')
    ON CONFLICT (tenant_id, transaction_id) DO NOTHING;
  END LOOP;
  IF (SELECT count(*) FROM usage_event_outbox) <> 1 THEN RAISE EXCEPTION 'replayed usage event queued more than once' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3a: 同一条用量事件重放 10 次只排一条；看不到别家的';
  BEGIN
    INSERT INTO usage_event_outbox (tenant_id, transaction_id, event_code, occurred_at, payload)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','post-a-1','third_party_fee', now(), '{}');
    RAISE EXCEPTION 'duplicate transaction id' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO usage_event_outbox (tenant_id, transaction_id, event_code, occurred_at, payload, usage_charge_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','post-a-1-again','third_party_fee', now(), '{}', 'a5000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'two events for one usage line' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 3b: 幂等键唯一；一条消耗明细最多一条用量事件';
  END;
  BEGIN
    INSERT INTO usage_event_outbox (tenant_id, transaction_id, event_code, occurred_at, payload, status, sent_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','fake-sent','third_party_fee', now(), '{}', 'SENT', now());
    RAISE EXCEPTION 'merchant queued an already-sent event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE usage_event_outbox SET status = 'SENT', sent_at = now();
    RAISE EXCEPTION 'merchant marked an event sent' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM usage_event_outbox;
    RAISE EXCEPTION 'merchant deleted a queued event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 3c: 商户侧只能写入待发的事件，不能标成已发，也不能删';
  END;
  BEGIN
    INSERT INTO usage_event_outbox (tenant_id, transaction_id, event_code, occurred_at, payload)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','x-tenant','third_party_fee', now(), '{}');
    RAISE EXCEPTION 'cross-tenant usage event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 引用乙的消耗明细
    INSERT INTO usage_event_outbox (tenant_id, transaction_id, event_code, occurred_at, payload, usage_charge_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x-tenant-ref','third_party_fee', now(), '{}', 'b5000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'usage event referencing another tenant''s charge' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'ok 3d: 写不进别的租户；引用别家的消耗明细被组合外键拒绝';
  END;
  BEGIN
    INSERT INTO usage_event_outbox (tenant_id, transaction_id, event_code, occurred_at, payload)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bad-payload','third_party_fee', now(), '[1,2]');
    RAISE EXCEPTION 'non-object payload' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
RESET app.tenant_id;
DO $$ BEGIN
  IF (SELECT count(*) FROM budget) <> 0 OR (SELECT count(*) FROM invoice_ref) <> 0 OR (SELECT count(*) FROM billing_customer_map) <> 0
     OR (SELECT count(*) FROM usage_event_outbox) <> 0 THEN
    RAISE EXCEPTION 'visible without tenant' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3e: 没设置租户时什么也读不到';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$ BEGIN
  IF (SELECT limit_micros FROM budget WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 50000000 THEN
    RAISE EXCEPTION 'cross-tenant budget update took effect' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE usage_event_outbox SET status = 'SENT' WHERE transaction_id = 'post-a-1';
    RAISE EXCEPTION 'event marked sent without a time' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE usage_event_outbox SET attempts = attempts + 1, last_error = 'timeout', next_attempt_at = now() + interval '1 minute' WHERE transaction_id = 'post-a-1';
  UPDATE usage_event_outbox SET status = 'SENT', sent_at = now(), attempts = attempts + 1 WHERE transaction_id = 'post-a-1';
  IF (SELECT count(*) FROM usage_event_outbox WHERE status = 'PENDING') <> 1 THEN
    RAISE EXCEPTION 'dispatcher should see the remaining pending event across tenants' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3f: 投递任务以平台角色跨租户取待发事件、记重试、标成已发；甲对乙的预算发出的修改没有生效';
END $$;
RESET ROLE;

-- =====================================================================
-- 4. 订阅表：废弃不删，只标注；买家端角色碰不到这几张表
-- =====================================================================
DO $$ BEGIN
  IF obj_description('subscription'::regclass, 'pg_class') NOT LIKE 'A5 废弃%' THEN
    RAISE EXCEPTION 'subscription should be annotated as deprecated' USING ERRCODE='T0001'; END IF;
  IF (SELECT note NOT LIKE '废弃%' OR module <> 'A5' FROM table_registry WHERE table_name = 'subscription') THEN
    RAISE EXCEPTION 'registry should mark subscription as deprecated' USING ERRCODE='T0001'; END IF;
  IF to_regclass('public.subscription') IS NULL THEN RAISE EXCEPTION 'subscription must not be dropped' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4a: subscription 还在，注释与登记簿都标了“废弃”';
END $$;
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    INSERT INTO subscription (tenant_id, plan, status, billing_entity, currency, annual_fee_minor, period_start, period_end)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','pro','ACTIVE','MY','MYR',1,'2026-01-01','2027-01-01');
    RAISE EXCEPTION 'tenant wrote subscription' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 4b: 商户照旧不能写订阅';
  END;
END $$;
RESET ROLE;
SET ROLE app_public;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['budget','invoice_ref','billing_customer_map','usage_event_outbox'] LOOP
    BEGIN
      EXECUTE format('SELECT count(*) FROM %I', t);
      RAISE EXCEPTION 'app_public can read %', t USING ERRCODE='T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 4c: 买家端角色读不到这几张表';
END $$;
RESET app.tenant_id;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
