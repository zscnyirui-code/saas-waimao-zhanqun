-- =====================================================================
-- 0630_e4_ledger_refund_dispute.sql 的断言：退款（L0、两步验证、原路、总额上限）、争议与证据清单、
-- 流水（只增不改、防重放、待结算与已结算逐笔一致、没有佣金）、收款状态要有退款与争议记录支撑
-- 任何一条不满足都以 SQLSTATE T0001 报错；最后一条 NOTICE 是“全部测试通过”。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据 ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-0000000000e4','e4-lamp-vn','Lamp VN Co., Ltd.','越南灯具厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-0000000000e4','e4-fan-my','Fan MY Sdn Bhd','马来西亚风扇厂','MY','lighting','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-0000000000f1','owner@e4a.example','A 所有者'),
 ('aaaaaaaa-1111-0000-0000-0000000000f3','sales@e4a.example','A 业务'),
 ('bbbbbbbb-1111-0000-0000-0000000000f1','owner@e4b.example','B 所有者');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-1111-0000-0000-0000000000f1','OWNER'),
 ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-1111-0000-0000-0000000000f3','SALES'),
 ('bbbbbbbb-0000-0000-0000-0000000000e4','bbbbbbbb-1111-0000-0000-0000000000f1','OWNER');
INSERT INTO payment_link_domain (host, provider_label) VALUES ('buy.stripe.com','Stripe');
RESET ROLE;

-- 每个租户：一条 Airwallex 连接、一份已发出的形式发票、付款计划；A 另有一条付款链接
SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-0000000000e4';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-0000000000f1';
INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, connected_by)
VALUES ('bbbbbbbb-6000-0000-0000-0000000000e4','bbbbbbbb-0000-0000-0000-0000000000e4','AIRWALLEX','DIRECT', decode(repeat('b1', 32), 'hex'),
        'bbbbbbbb-1111-0000-0000-0000000000f1');
INSERT INTO quote (id, tenant_id, kind, currency) VALUES ('bbbbbbbb-7000-0000-0000-0000000000e4','bbbbbbbb-0000-0000-0000-0000000000e4','PROFORMA','USD');
INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
VALUES ('bbbbbbbb-0000-0000-0000-0000000000e4','bbbbbbbb-7000-0000-0000-0000000000e4','Fan', 10, 1000,'MANUAL');
UPDATE quote SET status = 'SENT', approved_by = 'bbbbbbbb-1111-0000-0000-0000000000f1', valid_until = now() + interval '30 days',
       public_token_hash = sha256(convert_to('tok-e4-b-proforma-bbbbbbbbbbbb', 'UTF8'))
WHERE id = 'bbbbbbbb-7000-0000-0000-0000000000e4';
INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('bbbbbbbb-0000-0000-0000-0000000000e4','bbbbbbbb-7000-0000-0000-0000000000e4','{"seller": "Fan MY"}');
INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones)
VALUES ('bbbbbbbb-8000-0000-0000-0000000000e4','bbbbbbbb-0000-0000-0000-0000000000e4','bbbbbbbb-7000-0000-0000-0000000000e4','USD', 10000,
        '[{"seq": 1, "kind": "CUSTOM", "label": "Full payment", "amount_minor": 10000}]');
SET CONSTRAINTS quote_issued_has_version IMMEDIATE;   -- 在 B 的上下文里先把提交时的核对跑掉（脚本是一个事务）
SET CONSTRAINTS quote_issued_has_version DEFERRED;

SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-0000000000e4';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-0000000000f1';
INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, connected_by)
VALUES ('aaaaaaaa-6000-0000-0000-0000000000e4','aaaaaaaa-0000-0000-0000-0000000000e4','AIRWALLEX','DIRECT', decode(repeat('a1', 32), 'hex'),
        'aaaaaaaa-1111-0000-0000-0000000000f1');
INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
VALUES ('aaaaaaaa-6200-0000-0000-0000000000e4','aaaaaaaa-0000-0000-0000-0000000000e4','URL','Stripe 链接','https://buy.stripe.com/e4',
        'aaaaaaaa-1111-0000-0000-0000000000f1');
INSERT INTO quote (id, tenant_id, kind, currency) VALUES ('aaaaaaaa-7000-0000-0000-0000000000e4','aaaaaaaa-0000-0000-0000-0000000000e4','PROFORMA','USD');
INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-7000-0000-0000-0000000000e4','LED panel', 100, 1000,'MANUAL');
UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000f1', valid_until = now() + interval '30 days',
       public_token_hash = sha256(convert_to('tok-e4-a-proforma-aaaaaaaaaaaa', 'UTF8'))
WHERE id = 'aaaaaaaa-7000-0000-0000-0000000000e4';
INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-7000-0000-0000-0000000000e4','{"seller": "Lamp VN"}');
INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones)
VALUES ('aaaaaaaa-8000-0000-0000-0000000000e4','aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-7000-0000-0000-0000000000e4','USD', 100000,
        '[{"seq": 1, "kind": "DEPOSIT", "label": "Deposit", "amount_minor": 30000},
          {"seq": 2, "kind": "BALANCE", "label": "Balance", "amount_minor": 60000},
          {"seq": 3, "kind": "CUSTOM", "label": "Mould fee", "amount_minor": 10000}]');
SET CONSTRAINTS quote_issued_has_version IMMEDIATE;   -- 同上：在 A 的上下文里把提交时的核对跑掉
SET CONSTRAINTS quote_issued_has_version DEFERRED;
RESET ROLE;
SET ROLE app_platform;
INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status) VALUES
 ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','PAYMENTS','ACTIVE'),
 ('bbbbbbbb-0000-0000-0000-0000000000e4','bbbbbbbb-6000-0000-0000-0000000000e4','PAYMENTS','ACTIVE');
RESET ROLE;
SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-0000000000e4';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-0000000000f1';
INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                             currency, amount_minor, expires_at, idempotency_key)
VALUES ('bbbbbbbb-8100-0000-0000-0000000000e4','bbbbbbbb-0000-0000-0000-0000000000e4','bbbbbbbb-8000-0000-0000-0000000000e4',
        'bbbbbbbb-7000-0000-0000-0000000000e4', 1,'CUSTOM','x','PSP','bbbbbbbb-6000-0000-0000-0000000000e4','AIRWALLEX','USD', 1,
        now() + interval '7 days','idem-e4-b-full-000000001');
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-0000000000e4';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-0000000000f1';
INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider,
                             currency, amount_minor, expires_at, idempotency_key) VALUES
 ('aaaaaaaa-8100-0000-0000-0000000000e1','aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8000-0000-0000-0000000000e4',
  'aaaaaaaa-7000-0000-0000-0000000000e4', 1,'DEPOSIT','x','PSP','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','USD', 1,
  now() + interval '7 days','idem-e4-a-deposit-0000001'),
 ('aaaaaaaa-8100-0000-0000-0000000000e2','aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8000-0000-0000-0000000000e4',
  'aaaaaaaa-7000-0000-0000-0000000000e4', 2,'BALANCE','x','PSP','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','USD', 1,
  now() + interval '7 days','idem-e4-a-balance-0000001');
INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id,
                             currency, amount_minor, expires_at, idempotency_key)
VALUES ('aaaaaaaa-8100-0000-0000-0000000000e3','aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8000-0000-0000-0000000000e4',
        'aaaaaaaa-7000-0000-0000-0000000000e4', 3,'CUSTOM','x','PAYMENT_LINK','aaaaaaaa-6200-0000-0000-0000000000e4','USD', 1,
        now() + interval '7 days','idem-e4-a-mould-000000001');
UPDATE payment_request SET status = 'SUCCEEDED', reconciled_by = 'aaaaaaaa-1111-0000-0000-0000000000f1', reconcile_note = 'Stripe 收据已核对'
WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000e3';
-- 回调：三笔经支付机构的收款都成功了
RESET ROLE;
SET ROLE app_platform;
UPDATE payment_request SET status = 'SUCCEEDED'
WHERE id IN ('aaaaaaaa-8100-0000-0000-0000000000e1','aaaaaaaa-8100-0000-0000-0000000000e2','bbbbbbbb-8100-0000-0000-0000000000e4');
RESET ROLE;
SET ROLE app_user;

-- ---------- 1. 退款（E4-03）：所有者或财务本人、两步验证、原路、总额不超过收款 ----------
DO $$ BEGIN
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000f3';
  BEGIN
    INSERT INTO refund (tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8100-0000-0000-0000000000e1','AIRWALLEX','USD', 1000,'客户取消',
            'aaaaaaaa-1111-0000-0000-0000000000f3', now(),'idem-e4-refund-sales-0001');
    RAISE EXCEPTION '业务发起了退款' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000f1';
  BEGIN
    INSERT INTO refund (tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8100-0000-0000-0000000000e1','AIRWALLEX','USD', 1000,'客户取消',
            'aaaaaaaa-1111-0000-0000-0000000000f1', now() - interval '1 hour','idem-e4-refund-nomfa-0001');
    RAISE EXCEPTION '没过两步验证也能退款' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO refund (tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8100-0000-0000-0000000000e3','AIRWALLEX','USD', 1000,'客户取消',
            'aaaaaaaa-1111-0000-0000-0000000000f1', now(),'idem-e4-refund-link-00001');
    RAISE EXCEPTION '没经过支付机构的收款也能原路退款' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO refund (tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8100-0000-0000-0000000000e1','AIRWALLEX','EUR', 1000,'客户取消',
            'aaaaaaaa-1111-0000-0000-0000000000f1', now(),'idem-e4-refund-eur-000001');
    RAISE EXCEPTION '退款币种与收款不一致' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO refund (tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','bbbbbbbb-8100-0000-0000-0000000000e4','AIRWALLEX','USD', 1000,'跨租户',
            'aaaaaaaa-1111-0000-0000-0000000000f1', now(),'idem-e4-refund-cross-0001');
    RAISE EXCEPTION '退了别的租户的收款' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO refund (tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8100-0000-0000-0000000000e1','AIRWALLEX','USD', -1000,'负数',
            'aaaaaaaa-1111-0000-0000-0000000000f1', now(),'idem-e4-refund-neg-000001');
    RAISE EXCEPTION '退款金额是负数' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1a: 业务不能退款；要 15 分钟内的两步验证；只能原路退经支付机构的收款；币种一致；不能跨租户；金额为正';
END $$;
INSERT INTO refund (id, tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key)
VALUES ('aaaaaaaa-9000-0000-0000-0000000000e1','aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8100-0000-0000-0000000000e1','AIRWALLEX','USD',
        10000,'部分退款：少发 10 件','aaaaaaaa-1111-0000-0000-0000000000f1', now(),'idem-e4-refund-part-00001');
DO $$ BEGIN
  BEGIN
    INSERT INTO refund (tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8100-0000-0000-0000000000e1','AIRWALLEX','USD', 25000,'再退一些',
            'aaaaaaaa-1111-0000-0000-0000000000f1', now(),'idem-e4-refund-over-00001');
    RAISE EXCEPTION '退款总额超过了收款金额' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO refund (tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8100-0000-0000-0000000000e1','AIRWALLEX','USD', 1000,'重放',
            'aaaaaaaa-1111-0000-0000-0000000000f1', now(),'idem-e4-refund-part-00001');
    RAISE EXCEPTION '幂等键重复也建了退款' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE refund SET status = 'SUCCEEDED', provider_refund_id = 'rf_1' WHERE id = 'aaaaaaaa-9000-0000-0000-0000000000e1';
    RAISE EXCEPTION '商户自己把退款标成了成功' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1b: 没失败的退款之和不超过收款金额；幂等键唯一；结果商户写不了';
END $$;
INSERT INTO refund (id, tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key)
VALUES ('aaaaaaaa-9000-0000-0000-0000000000e2','aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8100-0000-0000-0000000000e1','AIRWALLEX','USD',
        20000,'剩余全部退还','aaaaaaaa-1111-0000-0000-0000000000f1', now(),'idem-e4-refund-rest-00001');
RESET ROLE;
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    UPDATE refund SET status = 'SUCCEEDED' WHERE id = 'aaaaaaaa-9000-0000-0000-0000000000e1';
    RAISE EXCEPTION '没有支付机构的退款编号也标成功了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE refund SET status = 'SUCCEEDED', provider_refund_id = 'rf_aw_0001' WHERE id = 'aaaaaaaa-9000-0000-0000-0000000000e1';
  BEGIN
    UPDATE refund SET status = 'FAILED' WHERE id = 'aaaaaaaa-9000-0000-0000-0000000000e2';
    RAISE EXCEPTION '退款失败却没写原因' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE refund SET status = 'FAILED', failure_reason = '支付机构拒绝：超过退款期限' WHERE id = 'aaaaaaaa-9000-0000-0000-0000000000e2';
  BEGIN
    UPDATE refund SET status = 'SUCCEEDED', provider_refund_id = 'rf_aw_0002' WHERE id = 'aaaaaaaa-9000-0000-0000-0000000000e2';
    RAISE EXCEPTION '失败的退款又改成了成功' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  IF (SELECT succeeded_at FROM refund WHERE id = 'aaaaaaaa-9000-0000-0000-0000000000e1') IS NULL THEN
    RAISE EXCEPTION '退款成功时间没盖上' USING ERRCODE='T0001'; END IF;
  -- 只退了 10000（成功）：收款请求不能标为已退款
  BEGIN
    UPDATE payment_request SET status = 'REFUNDED' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000e1';
    RAISE EXCEPTION '没退完就标了已退款' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1c: 成功要有支付机构的退款编号、失败要写原因；有结果后不能再改；没退完不能标已退款';
END $$;
RESET ROLE;
SET ROLE app_user;
-- 失败的那笔不占额度：剩下的 20000 可以再退
INSERT INTO refund (id, tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key)
VALUES ('aaaaaaaa-9000-0000-0000-0000000000e3','aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8100-0000-0000-0000000000e1','AIRWALLEX','USD',
        20000,'剩余全部退还（重试）','aaaaaaaa-1111-0000-0000-0000000000f1', now(),'idem-e4-refund-rest-00002');
RESET ROLE;
SET ROLE app_platform;
UPDATE refund SET status = 'SUCCEEDED', provider_refund_id = 'rf_aw_0003' WHERE id = 'aaaaaaaa-9000-0000-0000-0000000000e3';
UPDATE payment_request SET status = 'REFUNDED' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000e1';
DO $$ BEGIN
  IF (SELECT status FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000e1') <> 'REFUNDED' THEN
    RAISE EXCEPTION '全额退完后没能标为已退款' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1d: 失败的退款不占额度；全额退款成功后收款请求才能标为已退款';
END $$;

-- ---------- 2. 争议（E4-04）：回调即建、证据清单与截止时间、商户整理提交、结果以回调为准 ----------
INSERT INTO dispute (id, tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, reason_code, evidence_due_at, opened_at)
VALUES ('aaaaaaaa-9100-0000-0000-0000000000e1','aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8100-0000-0000-0000000000e2','AIRWALLEX',
        'dsp_aw_0001','USD', 60000,'product_not_received', now() + interval '7 days', now() - interval '1 hour');
DO $$ BEGIN
  IF jsonb_array_length((SELECT evidence_checklist FROM dispute WHERE id = 'aaaaaaaa-9100-0000-0000-0000000000e1')) <> 3 THEN
    RAISE EXCEPTION '争议没有带上标准的证据清单' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO dispute (tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, opened_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8100-0000-0000-0000000000e2','AIRWALLEX','dsp_aw_0001','USD', 60000, now());
    RAISE EXCEPTION '同一争议的回调重放建了两条' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO dispute (tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, opened_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8100-0000-0000-0000000000e2','AIRWALLEX','dsp_aw_0002','USD', 60001, now());
    RAISE EXCEPTION '争议金额超过了收款' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 有了进行中的争议，收款请求才能标为争议中；胜诉之前回不到成功
  UPDATE payment_request SET status = 'DISPUTED' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000e2';
  BEGIN
    UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000e2';
    RAISE EXCEPTION '争议还没结果就回到了成功' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE payment_request SET status = 'DISPUTED' WHERE id = 'bbbbbbbb-8100-0000-0000-0000000000e4';
    RAISE EXCEPTION '没有争议记录也标了争议中' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2a: 回调建争议带标准证据清单；同一争议只建一条；金额不超过收款；争议中、回到成功都要有争议记录支撑';
END $$;
RESET ROLE;
SET ROLE app_user;
DO $$ BEGIN
  BEGIN
    INSERT INTO dispute (tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, opened_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8100-0000-0000-0000000000e2','AIRWALLEX','dsp_fake','USD', 100, now());
    RAISE EXCEPTION '商户自己建了争议' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO refund (tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-8100-0000-0000-0000000000e2','AIRWALLEX','USD', 1000,'争议中退款',
            'aaaaaaaa-1111-0000-0000-0000000000f1', now(),'idem-e4-refund-dispute-01');
    RAISE EXCEPTION '争议中的收款还能退款' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000f3';
  BEGIN
    UPDATE dispute SET evidence_checklist = '[{"item": "PROFORMA_INVOICE", "status": "READY"}]' WHERE id = 'aaaaaaaa-9100-0000-0000-0000000000e1';
    RAISE EXCEPTION '业务整理了争议证据' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000f1';
  BEGIN
    UPDATE dispute SET evidence_checklist = '[{"item": "INVOICE_PHOTO", "status": "READY"}]' WHERE id = 'aaaaaaaa-9100-0000-0000-0000000000e1';
    RAISE EXCEPTION '证据清单的形状不对' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE dispute SET evidence_checklist = '[{"item": "PROFORMA_INVOICE", "status": "READY", "ref": "quote_version:aaaaaaaa"},
                                            {"item": "COMMUNICATION", "status": "READY", "ref": "inquiry:aaaaaaaa"},
                                            {"item": "DELIVERY_PROOF", "status": "READY", "ref": "order_lite:MAEU123456789"}]'
  WHERE id = 'aaaaaaaa-9100-0000-0000-0000000000e1';
  BEGIN
    UPDATE dispute SET status = 'WON' WHERE id = 'aaaaaaaa-9100-0000-0000-0000000000e1';
    RAISE EXCEPTION '商户自己判了胜诉' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE dispute SET evidence_due_at = now() + interval '30 days' WHERE id = 'aaaaaaaa-9100-0000-0000-0000000000e1';
    RAISE EXCEPTION '商户自己延了截止时间' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE dispute SET status = 'SUBMITTED', submitted_by = 'aaaaaaaa-1111-0000-0000-0000000000f1' WHERE id = 'aaaaaaaa-9100-0000-0000-0000000000e1';
  IF (SELECT evidence_submitted_at FROM dispute WHERE id = 'aaaaaaaa-9100-0000-0000-0000000000e1') IS NULL THEN
    RAISE EXCEPTION '提交时间没盖上' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE dispute SET evidence_checklist = '[]' WHERE id = 'aaaaaaaa-9100-0000-0000-0000000000e1';
    RAISE EXCEPTION '提交之后清单还能改' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 2b: 商户建不了争议、争议中不能退款；证据由所有者或财务整理、形状受约束；结果与截止时间商户改不了；提交后清单冻结';
END $$;
RESET ROLE;
SET ROLE app_platform;
UPDATE dispute SET status = 'WON' WHERE id = 'aaaaaaaa-9100-0000-0000-0000000000e1';
UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000e2';
DO $$ BEGIN
  IF (SELECT closed_at FROM dispute WHERE id = 'aaaaaaaa-9100-0000-0000-0000000000e1') IS NULL
     OR (SELECT status FROM payment_request WHERE id = 'aaaaaaaa-8100-0000-0000-0000000000e2') <> 'SUCCEEDED' THEN
    RAISE EXCEPTION '胜诉后没能回到成功' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE dispute SET status = 'LOST' WHERE id = 'aaaaaaaa-9100-0000-0000-0000000000e1';
    RAISE EXCEPTION '已胜诉的争议又改成了败诉' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 2c: 胜诉（平台按回调写）后收款回到成功；争议的结果是终态';
END $$;

-- ---------- 3. 流水（E4-01）：只增不改；防重放；待结算与已结算逐笔一致；没有佣金 ----------
DO $$
DECLARE
  i int;
  n int;
  applied int := 0;
BEGIN
  -- 同一笔收款的回调重放 10 次：流水只记一次
  FOR i IN 1..10 LOOP
    INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id,
                              currency, gross_minor, source, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','CHARGE','PENDING','txn_aw_dep_1',
            'aaaaaaaa-8100-0000-0000-0000000000e1','USD', 30000,'WEBHOOK', now() - interval '2 days')
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    applied := applied + n;
  END LOOP;
  IF applied <> 1 OR (SELECT count(*) FROM ledger_entry WHERE provider_txn_id = 'txn_aw_dep_1') <> 1 THEN
    RAISE EXCEPTION '同一笔交易重放 10 次，流水记了 % 次', applied USING ERRCODE='T0001'; END IF;
  -- 结算报告到了：再记一行已结算（手续费、结算批次、结算日）；重放同样只记一次
  FOR i IN 1..3 LOOP
    INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id,
                              currency, gross_minor, fee_minor, settlement_batch_id, settled_on, source, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','CHARGE','SETTLED','txn_aw_dep_1',
            'aaaaaaaa-8100-0000-0000-0000000000e1','USD', 30000, 1050,'stl_20261125', current_date,'SETTLEMENT_REPORT', now() - interval '2 days')
    ON CONFLICT DO NOTHING;
  END LOOP;
  IF (SELECT count(*) FROM ledger_entry WHERE provider_txn_id = 'txn_aw_dep_1') <> 2
     OR (SELECT net_minor FROM ledger_entry WHERE provider_txn_id = 'txn_aw_dep_1' AND settlement_status = 'SETTLED') <> 28950 THEN
    RAISE EXCEPTION '已结算的那一行不对：净额应为 30000 − 1050' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3a: 回调重放 10 次流水只记一次；结算报告补一行已结算，净额 = 总额 − 手续费';
END $$;
INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id,
                          currency, gross_minor, source, occurred_at)
VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','CHARGE','PENDING','txn_aw_bal_1',
        'aaaaaaaa-8100-0000-0000-0000000000e2','USD', 60000,'WEBHOOK', now() - interval '1 day');
INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id, refund_id,
                          currency, gross_minor, fee_minor, source, occurred_at)
VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','REFUND','PENDING','rf_aw_0001',
        'aaaaaaaa-8100-0000-0000-0000000000e1','aaaaaaaa-9000-0000-0000-0000000000e1','USD', -10000, 0,'WEBHOOK', now());
INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id, dispute_id,
                          currency, gross_minor, fee_minor, source, occurred_at) VALUES
 ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','DISPUTE','PENDING','dsp_aw_0001_debit',
  'aaaaaaaa-8100-0000-0000-0000000000e2','aaaaaaaa-9100-0000-0000-0000000000e1','USD', -60000, 1500,'WEBHOOK', now()),
 ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','DISPUTE_REVERSAL','PENDING','dsp_aw_0001_credit',
  'aaaaaaaa-8100-0000-0000-0000000000e2','aaaaaaaa-9100-0000-0000-0000000000e1','USD', 60000, 0,'WEBHOOK', now());
DO $$ BEGIN
  BEGIN
    INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id,
                              currency, gross_minor, fee_minor, settlement_batch_id, settled_on, source, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','CHARGE','SETTLED','txn_aw_bal_1',
            'aaaaaaaa-8100-0000-0000-0000000000e2','USD', 59000, 2000,'stl_20261126', current_date,'SETTLEMENT_REPORT', now());
    RAISE EXCEPTION '结算报告与待结算记录总额对不上也入账了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id,
                              currency, gross_minor, source, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','CHARGE','PENDING','txn_aw_wrong',
            'aaaaaaaa-8100-0000-0000-0000000000e2','USD', 12345,'WEBHOOK', now());
    RAISE EXCEPTION '收款流水的总额与收款请求不一致也入账了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id, refund_id,
                              currency, gross_minor, source, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','REFUND','PENDING','rf_aw_0003',
            'aaaaaaaa-8100-0000-0000-0000000000e1','aaaaaaaa-9000-0000-0000-0000000000e3','USD', 20000,'WEBHOOK', now());
    RAISE EXCEPTION '退款流水记成了正数' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id, refund_id,
                              currency, gross_minor, source, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','REFUND','PENDING','rf_aw_0003',
            'aaaaaaaa-8100-0000-0000-0000000000e1','aaaaaaaa-9000-0000-0000-0000000000e3','USD', -19999,'WEBHOOK', now());
    RAISE EXCEPTION '退款流水与退款记录金额对不上也入账了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id,
                              currency, gross_minor, fee_minor, source, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','CHARGE','SETTLED','txn_aw_nobatch',
            'aaaaaaaa-8100-0000-0000-0000000000e1','USD', 30000, 100,'SETTLEMENT_REPORT', now());
    RAISE EXCEPTION '已结算却没有结算批次' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, currency, gross_minor, source, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','COMMISSION','PENDING','fee_platform_1','USD', -500,'WEBHOOK', now());
    RAISE EXCEPTION '流水里出现了佣金' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 别的租户的连接：组合外键 (tenant_id, psp_connection_id, provider) 拒绝（调整类流水不挂收款，只剩这条外键在把关）
    INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id,
                              currency, gross_minor, source, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','bbbbbbbb-6000-0000-0000-0000000000e4','AIRWALLEX','ADJUSTMENT','PENDING','txn_cross',
            'USD', -100,'WEBHOOK', now());
    RAISE EXCEPTION '流水挂到了别的租户的连接上' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 收款流水的连接必须就是那笔收款请求的连接（守卫在外键之前拦下）
    INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id,
                              currency, gross_minor, source, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','bbbbbbbb-6000-0000-0000-0000000000e4','AIRWALLEX','CHARGE','PENDING','txn_cross_2',
            'aaaaaaaa-8100-0000-0000-0000000000e1','USD', 30000,'WEBHOOK', now());
    RAISE EXCEPTION '流水的连接与收款请求的连接不一致也入账了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation OR foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id,
                              currency, gross_minor, net_minor, source, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','CHARGE','PENDING','txn_net',
            'aaaaaaaa-8100-0000-0000-0000000000e1','USD', 30000, 30000,'WEBHOOK', now());
    RAISE EXCEPTION '净额被直接写入' USING ERRCODE='T0001';
  EXCEPTION WHEN generated_always THEN NULL;
  END;
  BEGIN
    UPDATE ledger_entry SET fee_minor = 0 WHERE provider_txn_id = 'txn_aw_dep_1';
    RAISE EXCEPTION '流水被改了' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege OR raise_exception THEN NULL;
  END;
  BEGIN
    DELETE FROM ledger_entry WHERE provider_txn_id = 'txn_aw_dep_1';
    RAISE EXCEPTION '流水被删了' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege OR raise_exception THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name IN ('ledger_entry', 'payment_request', 'refund', 'payment_plan')
               AND column_name ~* '(commission|platform_?fee|application_?fee|take_?rate)') THEN
    RAISE EXCEPTION '收款与流水的表里出现了佣金一类的列' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3b: 已结算与待结算对不上、与收款或退款金额对不上、符号不对、缺结算批次、跨租户的流水都入不了账；没有佣金；净额不能直接写；流水改不了删不掉';
END $$;
-- 报表口径（E4-02）：每笔交易取最新的一行（已结算优先），逐笔对得上
DO $$
DECLARE
  v_gross numeric;
  v_rows int;
BEGIN
  SELECT count(*), sum(gross_minor) INTO v_rows, v_gross FROM (
    SELECT DISTINCT ON (provider, provider_txn_id) gross_minor
    FROM ledger_entry WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-0000000000e4'
    ORDER BY provider, provider_txn_id, (settlement_status = 'SETTLED') DESC) cur;
  -- 收款 30000 + 60000，退款 −10000，拒付 −60000 再退回 +60000
  IF v_rows <> 5 OR v_gross <> 80000 THEN
    RAISE EXCEPTION '按交易取最新一行的汇总不对：% 行，总额 %', v_rows, v_gross USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3c: 每笔交易取最新的一行汇总，与交易逐笔对应';
END $$;
RESET ROLE;
SET ROLE app_user;
DO $$ BEGIN
  BEGIN
    INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id,
                              currency, gross_minor, source, occurred_at)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','CHARGE','PENDING','txn_fake',
            'aaaaaaaa-8100-0000-0000-0000000000e1','USD', 30000,'WEBHOOK', now());
    RAISE EXCEPTION '商户自己记了流水' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF (SELECT count(*) FROM ledger_entry) <> 6 THEN RAISE EXCEPTION '商户应当读到本租户的 6 行流水' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3d: 商户写不了流水，只读本租户的';
END $$;

-- ---------- 4. 支付事件挂退款、争议：外键带租户 ----------
RESET ROLE;
SET ROLE app_platform;
INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, payment_request_id, refund_id,
                           amount_minor, currency, occurred_at)
VALUES ('aaaaaaaa-0000-0000-0000-0000000000e4','aaaaaaaa-6000-0000-0000-0000000000e4','AIRWALLEX','evt_rf_0001','WEBHOOK','refund.succeeded',
        'REFUND_SUCCEEDED','aaaaaaaa-8100-0000-0000-0000000000e1','aaaaaaaa-9000-0000-0000-0000000000e1', 10000,'USD', now());
DO $$ BEGIN
  BEGIN
    INSERT INTO payment_event (tenant_id, psp_connection_id, provider, provider_event_id, source, event_type, kind, dispute_id, occurred_at)
    VALUES ('bbbbbbbb-0000-0000-0000-0000000000e4','bbbbbbbb-6000-0000-0000-0000000000e4','AIRWALLEX','evt_cross_dsp','WEBHOOK','x',
            'DISPUTE_OPENED','aaaaaaaa-9100-0000-0000-0000000000e1', now());
    RAISE EXCEPTION 'B 的事件挂到了 A 的争议上' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 4: 支付事件能挂本租户的退款与争议，挂不到别的租户的';
END $$;
RESET ROLE;

-- ---------- 5. 跨租户 ----------
SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-0000000000e4';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-0000000000f1';
DO $$
DECLARE n int;
BEGIN
  IF (SELECT count(*) FROM refund) <> 0 OR (SELECT count(*) FROM dispute) <> 0 OR (SELECT count(*) FROM ledger_entry) <> 0 THEN
    RAISE EXCEPTION 'B 读到了 A 的退款、争议或流水' USING ERRCODE='T0001'; END IF;
  UPDATE dispute SET evidence_checklist = '[]' WHERE id = 'aaaaaaaa-9100-0000-0000-0000000000e1';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'B 改到了 A 的争议' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5: 退款、争议、流水按租户隔离';
END $$;

RESET ROLE;
DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
