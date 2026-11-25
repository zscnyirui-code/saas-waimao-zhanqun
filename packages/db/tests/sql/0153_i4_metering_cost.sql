-- =====================================================================
-- 0153_i4_metering_cost.sql 的断言：用量日计数、成本日汇总、供应商用量报告
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出；满足时输出 ok N，最后一条是“全部测试通过”。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-my','Lamp MY Sdn Bhd','甲：马来西亚灯饰厂','MY','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-sg','Kettle SG Pte Ltd','乙：新加坡小家电厂','SG','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','甲老板'),
 ('eeeeeeee-1111-0000-0000-000000000009','ops@platform.example','运营同事');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER');
INSERT INTO staff_account (user_id, role) VALUES ('eeeeeeee-1111-0000-0000-000000000009','PLATFORM_ADMIN');

-- =====================================================================
-- 1. usage_record：计量项补齐，商户只读
-- =====================================================================
INSERT INTO usage_record (tenant_id, meter, period_date, quantity) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','STORAGE_BYTES','2026-11-25', 123456789),
 ('aaaaaaaa-0000-0000-0000-000000000001','BANDWIDTH_BYTES','2026-11-25', 987654321),
 ('aaaaaaaa-0000-0000-0000-000000000001','OCR_PAGES','2026-11-25', 40),
 ('aaaaaaaa-0000-0000-0000-000000000001','CUSTOM_DOMAINS','2026-11-25', 1),
 ('aaaaaaaa-0000-0000-0000-000000000001','EMAILS','2026-11-25', 12),
 ('aaaaaaaa-0000-0000-0000-000000000001','SMS_MESSAGES','2026-11-25', 2),
 ('aaaaaaaa-0000-0000-0000-000000000001','X_POSTS','2026-11-25', 3),
 ('aaaaaaaa-0000-0000-0000-000000000001','AGGREGATOR_POSTS','2026-11-25', 9),
 ('aaaaaaaa-0000-0000-0000-000000000001','KYB_CHECKS','2026-11-25', 1),
 ('aaaaaaaa-0000-0000-0000-000000000001','WHATSAPP_MESSAGES','2026-11-25', 5),
 ('aaaaaaaa-0000-0000-0000-000000000001','AI_COST_MICROS','2026-11-25', 21000),
 ('aaaaaaaa-0000-0000-0000-000000000001','INQUIRIES','2026-11-25', 4),
 ('aaaaaaaa-0000-0000-0000-000000000001','PAGEVIEWS','2026-11-25', 310),
 ('aaaaaaaa-0000-0000-0000-000000000001','STAFF_MINUTES','2026-11-25', 0),
 ('bbbbbbbb-0000-0000-0000-000000000002','STORAGE_BYTES','2026-11-25', 55);
DO $$ BEGIN
  RAISE NOTICE 'ok 1a: 成本归集与第三方按次费用要用的计量项都能记，基线原有的取值照常可用';
  BEGIN
    INSERT INTO usage_record (tenant_id, meter, period_date, quantity) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','COFFEE_CUPS','2026-11-25', 1);
    RAISE EXCEPTION 'unknown meter accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO usage_record (tenant_id, meter, period_date, quantity) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','EMAILS','2026-11-26', -1);
    RAISE EXCEPTION 'negative usage accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO usage_record (tenant_id, meter, period_date, quantity) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','EMAILS','2026-11-25', 1);
    RAISE EXCEPTION 'two rows for one tenant, meter and day' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 1b: 计量项取值受约束，用量不为负，同一租户同一天同一项只有一行';
  END;
  -- 平台任务累加
  INSERT INTO usage_record (tenant_id, meter, period_date, quantity) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','EMAILS','2026-11-25', 3)
  ON CONFLICT (tenant_id, meter, period_date) DO UPDATE SET quantity = usage_record.quantity + EXCLUDED.quantity;
  IF (SELECT quantity <> 15 OR updated_at IS NULL FROM usage_record WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND meter = 'EMAILS') THEN
    RAISE EXCEPTION 'meter should accumulate' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1c: 平台任务按“租户、计量项、日期”累加';
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT module FROM table_registry WHERE table_name = 'usage_record') <> 'I4'
     OR obj_description('usage_record'::regclass, 'pg_class') NOT LIKE 'I4 %' THEN
    RAISE EXCEPTION 'usage_record should be registered under I4' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1d: usage_record 归到 I4 名下';
END $$;
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM usage_record) <> 14 OR (SELECT count(*) FROM usage_record WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') <> 0 THEN
    RAISE EXCEPTION 'merchant should read exactly its own usage' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO usage_record (tenant_id, meter, period_date, quantity) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','EMAILS','2026-11-27', 0);
    RAISE EXCEPTION 'merchant wrote usage' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE usage_record SET quantity = 0;
    RAISE EXCEPTION 'merchant reset its usage' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM usage_record;
    RAISE EXCEPTION 'merchant deleted its usage' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 1e: 商户只读得到自己的用量，不能写、不能改、不能删';
  END;
END $$;
RESET ROLE;

-- =====================================================================
-- 2. cost_daily：逐项归集；平台承担的另列；商户不可见
-- =====================================================================
SET ROLE app_platform;
INSERT INTO cost_daily (day, tenant_id, cost_item, task_key, model_code, quantity, cost_micros, revenue_micros) VALUES
 ('2026-11-25','aaaaaaaa-0000-0000-0000-000000000001','MODEL','inquiry.summarize','deepseek-v4-flash-cn', 150000, 21000, 27300),
 ('2026-11-25','aaaaaaaa-0000-0000-0000-000000000001','MODEL','site.build','deepseek-v4-flash-cn', 900000, 140000, 182000),
 ('2026-11-25','aaaaaaaa-0000-0000-0000-000000000001','AGGREGATOR','','', 9, 36000, 46800),
 ('2026-11-25','aaaaaaaa-0000-0000-0000-000000000001','X_POST','','', 3, 30000, 39000),
 ('2026-11-25','aaaaaaaa-0000-0000-0000-000000000001','STORAGE','','', 123456789, 90, 0),
 ('2026-11-25','bbbbbbbb-0000-0000-0000-000000000002','STORAGE','','', 55, 1, 0);
INSERT INTO cost_daily (day, cost_item, task_key, model_code, platform_reason, quantity, cost_micros) VALUES
 ('2026-11-25','MODEL','eval.site_build','deepseek-v4-flash-cn','EVAL', 2000000, 300000),
 ('2026-11-25','MODEL','ops.monitor','deepseek-v4-flash-cn','MONITORING', 10000, 1500),
 ('2026-11-25','AGGREGATOR','','','AGGREGATOR_SHORTFALL', 0, 250000),
 ('2026-11-25','SMS','','','SIGNUP_SMS', 4, 120000);
DO $$ BEGIN
  BEGIN  -- 没有租户，也不说为什么由平台承担
    INSERT INTO cost_daily (day, cost_item, quantity, cost_micros) VALUES ('2026-11-25','STORAGE', 1, 1);
    RAISE EXCEPTION 'platform-borne cost without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 归到了商户头上，却又写成平台承担
    INSERT INTO cost_daily (day, tenant_id, cost_item, task_key, model_code, platform_reason, cost_micros)
    VALUES ('2026-11-26','aaaaaaaa-0000-0000-0000-000000000001','MODEL','eval.x','m','EVAL', 1);
    RAISE EXCEPTION 'tenant cost flagged as platform-borne' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 平台承担的模型调用只有评估与监控两种
    INSERT INTO cost_daily (day, cost_item, task_key, model_code, platform_reason, cost_micros) VALUES ('2026-11-26','MODEL','x.y','m','SIGNUP_SMS', 1);
    RAISE EXCEPTION 'platform-borne model cost with a non-model reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 存储成本不能记成“平台承担”：它是按租户归集的
    INSERT INTO cost_daily (day, cost_item, platform_reason, cost_micros) VALUES ('2026-11-26','STORAGE','EVAL', 1);
    RAISE EXCEPTION 'storage cost as platform-borne eval' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO cost_daily (day, cost_item, platform_reason, cost_micros, revenue_micros) VALUES ('2026-11-26','AGGREGATOR','AGGREGATOR_SHORTFALL', 1, 1);
    RAISE EXCEPTION 'platform-borne cost with revenue' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2a: 平台承担的成本必须写明原因，原因只有评估、监控、聚合商月费差额、注册短信四种，而且没有收入';
  END;
  BEGIN
    INSERT INTO cost_daily (day, tenant_id, cost_item, cost_micros) VALUES ('2026-11-26','aaaaaaaa-0000-0000-0000-000000000001','ELECTRICITY', 1);
    RAISE EXCEPTION 'unknown cost item' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO cost_daily (day, tenant_id, cost_item, cost_micros) VALUES ('2026-11-26','aaaaaaaa-0000-0000-0000-000000000001','STORAGE', -1);
    RAISE EXCEPTION 'negative cost' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO cost_daily (day, tenant_id, cost_item, task_key, cost_micros) VALUES ('2026-11-26','aaaaaaaa-0000-0000-0000-000000000001','STORAGE','site.build', 1);
    RAISE EXCEPTION 'non-model cost broken down by feature' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2b: 成本项取值受约束，金额不为负，只有模型成本按功能与模型细分';
  END;
  BEGIN
    INSERT INTO cost_daily (day, tenant_id, cost_item, cost_micros) VALUES ('2026-11-25','aaaaaaaa-0000-0000-0000-000000000001','STORAGE', 1);
    RAISE EXCEPTION 'duplicate tenant cost row' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO cost_daily (day, cost_item, platform_reason, cost_micros) VALUES ('2026-11-25','SMS','SIGNUP_SMS', 1);
    RAISE EXCEPTION 'duplicate platform cost row' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 2c: 同一天、同一租户（或同一平台原因）、同一项只有一行';
  END;
  -- 汇总任务重跑：按键覆盖
  INSERT INTO cost_daily (day, tenant_id, cost_item, task_key, model_code, quantity, cost_micros, revenue_micros)
  VALUES ('2026-11-25','aaaaaaaa-0000-0000-0000-000000000001','STORAGE','','', 123456789, 95, 0)
  ON CONFLICT (day, COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), cost_item, task_key, model_code, COALESCE(platform_reason, ''))
  DO UPDATE SET quantity = EXCLUDED.quantity, cost_micros = EXCLUDED.cost_micros, revenue_micros = EXCLUDED.revenue_micros;
  INSERT INTO cost_daily (day, cost_item, platform_reason, quantity, cost_micros)
  VALUES ('2026-11-25','SMS','SIGNUP_SMS', 5, 150000)
  ON CONFLICT (day, COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), cost_item, task_key, model_code, COALESCE(platform_reason, ''))
  DO UPDATE SET quantity = EXCLUDED.quantity, cost_micros = EXCLUDED.cost_micros;
  IF (SELECT cost_micros FROM cost_daily WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND cost_item = 'STORAGE') <> 95
     OR (SELECT cost_micros FROM cost_daily WHERE platform_reason = 'SIGNUP_SMS') <> 150000 OR (SELECT count(*) FROM cost_daily) <> 10 THEN
    RAISE EXCEPTION 'upsert by key failed' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2d: 汇总任务重跑时按键覆盖，不产生重复行';
  -- I4-02 按租户看模型用量的收入与成本；I4-08 第三方按次费用另列，看垫付与收回；I4-06 平台承担的单独归集
  IF (SELECT (sum(cost_micros), sum(revenue_micros)) IS DISTINCT FROM (161000::numeric, 209300::numeric)
        FROM cost_daily WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND cost_item = 'MODEL') THEN
    RAISE EXCEPTION 'model margin by tenant wrong' USING ERRCODE='T0001'; END IF;
  IF (SELECT (sum(cost_micros), sum(revenue_micros)) IS DISTINCT FROM (316000::numeric, 85800::numeric)
        FROM cost_daily WHERE cost_item IN ('AGGREGATOR', 'X_POST')) THEN
    RAISE EXCEPTION 'third-party advanced vs recovered wrong' USING ERRCODE='T0001'; END IF;
  IF (SELECT sum(cost_micros) FROM cost_daily WHERE tenant_id IS NULL AND platform_reason IN ('EVAL', 'MONITORING')) <> 301500 THEN
    RAISE EXCEPTION 'platform-borne model cost wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2e: 能按租户算模型的收入与成本、看第三方费用垫付与收回、单列平台承担的调用';
END $$;

-- =====================================================================
-- 3. provider_usage_daily：与平台自己记的 token 核对（I4-03）
-- =====================================================================
-- 平台这边记的：甲当天两次调用，共输入 99,500、输出 50,000 token（走钱包的消耗明细）
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region) VALUES
 ('eeeeeeee-0000-0000-0000-000000000001','deepseek-v4-flash-cn','deepseek','deepseek-v4-flash','https://api.deepseek.com','VENDOR','CN');
INSERT INTO price_list (id, version, effective_from) VALUES ('d0000000-0000-0000-0000-000000000001', 1, now());
INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
                        input_cost_per_mtok_micros, output_cost_per_mtok_micros, input_price_per_mtok_micros, output_price_per_mtok_micros)
VALUES ('d1000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000001', 3000, 'MODEL', 'deepseek-v4-flash-cn', 'TOKEN',
        'eeeeeeee-0000-0000-0000-000000000001', 'deepseek', 'deepseek-v4-flash', 'CN', 140000, 280000, 182000, 364000);
UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = 'eeeeeeee-1111-0000-0000-000000000009' WHERE version = 1;
INSERT INTO wallet (tenant_id, currency) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','USD');
INSERT INTO topup (id, tenant_id, currency, method, amount_minor) VALUES ('a0000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','USD','MANUAL', 1000);
UPDATE topup SET status = 'CREDITED', bank_reference = 'REF-A-1', credited_by = 'eeeeeeee-1111-0000-0000-000000000009' WHERE id = 'a0000000-0000-0000-0000-000000000001';
INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, price_list_id, price_item_id,
                          input_tokens, output_tokens, cost_micros, markup_bps, price_micros, amount_micros) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','USD','call-1','MODEL','inquiry.summarize','d0000000-0000-0000-0000-000000000001','d1000000-0000-0000-0000-000000000001', 49500, 25000, 13930, 3000, 18109, 18109),
 ('aaaaaaaa-0000-0000-0000-000000000001','USD','call-2','MODEL','site.build','d0000000-0000-0000-0000-000000000001','d1000000-0000-0000-0000-000000000001', 50000, 25000, 14000, 3000, 18200, 18200);
-- 供应商那边的报告：输入 100,000、输出 50,200（日期取那两次调用发生的那一天）
INSERT INTO provider_usage_daily (day, provider, model, input_tokens, output_tokens, cost_micros, report_ref)
SELECT max(occurred_at)::date, 'deepseek', 'deepseek-v4-flash', 100000, 50200, 28056, 'usage-api:batch-1' FROM usage_charge;
DO $$
DECLARE v_day date; v_ours bigint; v_theirs bigint;
BEGIN
  SELECT day, input_tokens + output_tokens + cached_tokens INTO v_day, v_theirs
    FROM provider_usage_daily WHERE provider = 'deepseek' AND model = 'deepseek-v4-flash';
  SELECT sum(u.input_tokens + u.output_tokens + u.cached_tokens) INTO v_ours
    FROM usage_charge u JOIN price_item i ON i.id = u.price_item_id
   WHERE i.provider = 'deepseek' AND i.model = 'deepseek-v4-flash' AND u.occurred_at::date = v_day;
  IF v_ours <> 149500 OR v_theirs <> 150200 OR abs(v_ours - v_theirs) * 100 > v_theirs THEN
    RAISE EXCEPTION 'reconciliation should be within 1%% (ours %, theirs %)', v_ours, v_theirs USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3a: 平台记的 token（149,500）与供应商报告（150,200）按供应商与模型对得上，差异不到 1%%';
  BEGIN
    INSERT INTO provider_usage_daily (day, provider, model, input_tokens) VALUES (v_day, 'deepseek', 'deepseek-v4-flash', 1);
    RAISE EXCEPTION 'two reports for one day, provider and model' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO provider_usage_daily (day, provider, model, input_tokens) VALUES (v_day, 'deepseek', 'other-model', -1);
    RAISE EXCEPTION 'negative reported tokens' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 3b: 同一天同一供应商同一模型只有一份报告，用量不为负';
  END;
  -- 供应商更正报告
  UPDATE provider_usage_daily SET input_tokens = 99800 WHERE day = v_day AND provider = 'deepseek' AND model = 'deepseek-v4-flash';
END $$;
RESET ROLE;

-- 商户、买家端都看不见平台的成本账
SET ROLE app_user;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cost_daily','provider_usage_daily'] LOOP
    BEGIN
      EXECUTE format('SELECT count(*) FROM %I', t);
      RAISE EXCEPTION 'merchant can read %', t USING ERRCODE='T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      EXECUTE format('DELETE FROM %I', t);
      RAISE EXCEPTION 'merchant can delete from %', t USING ERRCODE='T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  BEGIN
    INSERT INTO cost_daily (day, tenant_id, cost_item, cost_micros, revenue_micros) VALUES ('2026-11-27','aaaaaaaa-0000-0000-0000-000000000001','STORAGE', 0, 0);
    RAISE EXCEPTION 'merchant wrote cost_daily' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3c: 商户读不到、写不进平台的成本汇总与供应商报告（成本与毛利是平台自己的账）';
END $$;
RESET app.tenant_id;
RESET ROLE;
SET ROLE app_public;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['usage_record','cost_daily','provider_usage_daily'] LOOP
    BEGIN
      EXECUTE format('SELECT count(*) FROM %I', t);
      RAISE EXCEPTION 'app_public can read %', t USING ERRCODE='T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 3d: 买家端角色读不到这几张表';
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT count(*) FROM cost_daily) <> 0 OR (SELECT count(*) FROM provider_usage_daily) <> 0 OR (SELECT count(*) FROM usage_record) <> 0 THEN
    RAISE EXCEPTION 'owner sees rows without switching role' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3e: 库所有者不切角色一行也读不到';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
