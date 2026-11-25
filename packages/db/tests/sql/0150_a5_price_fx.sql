-- =====================================================================
-- 0150_a5_price_fx.sql 的断言：价目表与参考汇率
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出；满足时输出 ok N，最后一条是“全部测试通过”。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-my','Lamp MY Sdn Bhd','马来西亚灯饰厂','MY','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-sg','Kettle SG Pte Ltd','新加坡小家电厂','SG','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','A 老板'),
 ('eeeeeeee-1111-0000-0000-000000000009','ops@platform.example','运营同事');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER');
INSERT INTO staff_account (user_id, role) VALUES ('eeeeeeee-1111-0000-0000-000000000009','PLATFORM_ADMIN');
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region) VALUES
 ('cccccccc-0000-0000-0000-000000000001','deepseek-v4-flash-cn','deepseek','deepseek-v4-flash','https://api.deepseek.com','VENDOR','CN');

-- ---------- 1. 价目：商户价由加价率算出来，写错了进不去 ----------
INSERT INTO price_list (id, version, effective_from) VALUES ('d0000000-0000-0000-0000-000000000001', 1, now());
-- 文本模型：每百万 token 原价 0.14 / 0.28 / 0.014 美元，加 30% 是 0.182 / 0.364 / 0.0182
INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
                        input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
                        input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros)
VALUES ('d1000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000001', 3000, 'MODEL', 'deepseek-v4-flash-cn', 'TOKEN',
        'cccccccc-0000-0000-0000-000000000001', 'deepseek', 'deepseek-v4-flash', 'CN',
        140000, 280000, 14000, 182000, 364000, 18200);
-- 聚合费：原价每条 0.004 美元，加 30% 后是 0.0052 美元（A5-24，决策 108）
INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
VALUES ('d1000000-0000-0000-0000-000000000002','d0000000-0000-0000-0000-000000000001', 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 4000, 5200);
DO $$ BEGIN
  BEGIN
    INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
    VALUES ('d0000000-0000-0000-0000-000000000001', 3000, 'THIRD_PARTY', 'x_post', 'COUNT', 'X_POST', 10000, 12000);
    RAISE EXCEPTION 'price not matching markup accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 1a: 商户价不等于“原价加三成”的价目被拒绝';
  END;
  BEGIN  -- 1 micro 的原价加三成是 1.3，向上取整到 2，不是 1
    INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
    VALUES ('d0000000-0000-0000-0000-000000000001', 3000, 'THIRD_PARTY', 'sms:my', 'COUNT', 'SMS', 1, 1);
    RAISE EXCEPTION 'markup rounded down' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
  VALUES ('d0000000-0000-0000-0000-000000000001', 3000, 'THIRD_PARTY', 'sms:my', 'COUNT', 'SMS', 1, 2);
  RAISE NOTICE 'ok 1b: 加价向上取整到 1 micro';
  BEGIN  -- 价目自带的加价率必须和所在价目表一致
    INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
    VALUES ('d0000000-0000-0000-0000-000000000001', 2000, 'THIRD_PARTY', 'x_post', 'COUNT', 'X_POST', 10000, 12000);
    RAISE EXCEPTION 'item markup differs from list' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'ok 1c: 单条价目不能用和价目表不同的加价率（全平台统一）';
  END;
  BEGIN
    INSERT INTO price_list (version, markup_bps, effective_from) VALUES (90, 1999, now());
    RAISE EXCEPTION 'markup below 20%% accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO price_list (version, markup_bps, effective_from) VALUES (91, 5001, now());
    RAISE EXCEPTION 'markup above 50%% accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 1d: 加价率只能在两成到五成之间';
  END;
  BEGIN  -- 模型类必须写明供应商与数据所在地
    INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, model,
                            input_cost_per_mtok_micros, output_cost_per_mtok_micros, input_price_per_mtok_micros, output_price_per_mtok_micros)
    VALUES ('d0000000-0000-0000-0000-000000000001', 3000, 'MODEL', 'no-provider', 'TOKEN', 'cccccccc-0000-0000-0000-000000000001', 'm', 10, 10, 13, 13);
    RAISE EXCEPTION 'model item without provider and region' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 第三方费用只能按次
    INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, input_cost_per_mtok_micros, output_cost_per_mtok_micros, input_price_per_mtok_micros, output_price_per_mtok_micros)
    VALUES ('d0000000-0000-0000-0000-000000000001', 3000, 'THIRD_PARTY', 'x_post', 'TOKEN', 'X_POST', 10, 10, 13, 13);
    RAISE EXCEPTION 'third-party fee priced per token' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 1e: 模型类缺供应商或数据所在地、第三方费用不按次，都被拒绝';
  END;
  BEGIN
    INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
    VALUES ('d0000000-0000-0000-0000-000000000001', 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 4000, 5200);
    RAISE EXCEPTION 'duplicate code in one list' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 1f: 同一版价目表里一个代码只有一行';
  END;
END $$;

-- ---------- 2. 发布：要有员工、要有价目；发布之后不许改 ----------
INSERT INTO price_list (id, version, effective_from) VALUES ('d0000000-0000-0000-0000-000000000009', 9, now());  -- 空的草稿
DO $$ BEGIN
  BEGIN
    INSERT INTO price_list (version, status, effective_from, published_at, published_by)
    VALUES (92, 'PUBLISHED', now(), now(), 'eeeeeeee-1111-0000-0000-000000000009');
    RAISE EXCEPTION 'list created as published' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 2a: 价目表只能以草稿建立';
  END;
  BEGIN
    UPDATE price_list SET status = 'PUBLISHED', effective_from = now() WHERE version = 1;
    RAISE EXCEPTION 'published without staff' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- A 老板不是平台员工
    UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = 'aaaaaaaa-1111-0000-0000-000000000001' WHERE version = 1;
    RAISE EXCEPTION 'published by non-staff' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 2b: 发布价目表必须记下员工，而且得真是平台员工';
  END;
  BEGIN
    UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = 'eeeeeeee-1111-0000-0000-000000000009' WHERE version = 9;
    RAISE EXCEPTION 'empty list published' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 2c: 没有价目的价目表不能发布';
  END;
END $$;
UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = 'eeeeeeee-1111-0000-0000-000000000009' WHERE version = 1;
DO $$ BEGIN
  IF (SELECT published_at IS NULL OR contains_increase FROM price_list WHERE version = 1) THEN
    RAISE EXCEPTION 'first publish: published_at missing or flagged as increase' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2d: 首版发布，发布时间由数据库记下';
  BEGIN
    UPDATE price_list SET markup_bps = 2000 WHERE version = 1;
    RAISE EXCEPTION 'published list updated' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    DELETE FROM price_list WHERE version = 1;
    RAISE EXCEPTION 'published list deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE price_item SET unit_cost_micros = 1000, unit_price_micros = 1300 WHERE id = 'd1000000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'published item updated' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    DELETE FROM price_item WHERE id = 'd1000000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'published item deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
    VALUES ('d0000000-0000-0000-0000-000000000001', 3000, 'THIRD_PARTY', 'kyb_check', 'COUNT', 'KYB_CHECK', 1000000, 1300000);
    RAISE EXCEPTION 'item added to published list' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 2e: 发布之后价目表和价目都不许改、不许删、不许加';
  END;
END $$;

-- ---------- 3. 涨价提前 30 天通知，降价立即生效 ----------
-- 版本 2：聚合费从 0.004 涨到 0.005 美元
INSERT INTO price_list (id, version, effective_from) VALUES ('d0000000-0000-0000-0000-000000000002', 2, now());
INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
VALUES ('d0000000-0000-0000-0000-000000000002', 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 5000, 6500);
DO $$ BEGIN
  BEGIN
    UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = 'eeeeeeee-1111-0000-0000-000000000009' WHERE version = 2;
    RAISE EXCEPTION 'price increase took effect immediately' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE price_list SET status = 'PUBLISHED', effective_from = now() + interval '29 days', published_by = 'eeeeeeee-1111-0000-0000-000000000009' WHERE version = 2;
    RAISE EXCEPTION 'price increase with 29 days notice' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 3a: 涨价的版本不能立即生效，29 天也不够';
  END;
  BEGIN  -- 不能倒填生效时间
    UPDATE price_list SET status = 'PUBLISHED', effective_from = now() - interval '1 day', published_by = 'eeeeeeee-1111-0000-0000-000000000009' WHERE version = 2;
    RAISE EXCEPTION 'retroactive price list' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 3b: 价目表不能追溯到发布之前生效';
  END;
END $$;
UPDATE price_list SET status = 'PUBLISHED', effective_from = now() + interval '31 days', published_by = 'eeeeeeee-1111-0000-0000-000000000009' WHERE version = 2;
-- 版本 3：聚合费降到 0.003 美元，立即生效
INSERT INTO price_list (id, version, effective_from) VALUES ('d0000000-0000-0000-0000-000000000003', 3, now());
INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
VALUES ('d0000000-0000-0000-0000-000000000003', 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 3000, 3900);
UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = 'eeeeeeee-1111-0000-0000-000000000009' WHERE version = 3;
DO $$ BEGIN
  IF NOT (SELECT contains_increase FROM price_list WHERE version = 2) THEN RAISE EXCEPTION 'increase not detected' USING ERRCODE='T0001'; END IF;
  IF (SELECT contains_increase FROM price_list WHERE version = 3) THEN RAISE EXCEPTION 'decrease flagged as increase' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3c: 提前 31 天公布的涨价可以发布；降价立即生效；有没有涨价由数据库比出来';
  IF a5_price_list_in_effect(now() + interval '1 second') <> 'd0000000-0000-0000-0000-000000000003' THEN
    RAISE EXCEPTION 'list in effect now should be v3' USING ERRCODE='T0001'; END IF;
  IF a5_price_list_in_effect(now() + interval '40 days') <> 'd0000000-0000-0000-0000-000000000002' THEN
    RAISE EXCEPTION 'list in effect in 40 days should be v2' USING ERRCODE='T0001'; END IF;
  IF a5_price_list_in_effect(now() - interval '1 year') IS NOT NULL THEN
    RAISE EXCEPTION 'no list should be in effect a year ago' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3d: 现在按版本 3 计价，40 天后按版本 2，一年前没有价目';
END $$;

-- ---------- 4. 汇率：每日一版，只增不改 ----------
INSERT INTO fx_rate (id, effective_date, quote_currency, rate, source) VALUES
 ('f0000000-0000-0000-0000-000000000001','2026-11-25','MYR', 4.45000000, 'test'),
 ('f0000000-0000-0000-0000-000000000002','2026-11-25','VND', 25400.00000000, 'test');
DO $$ BEGIN
  BEGIN
    INSERT INTO fx_rate (effective_date, quote_currency, rate, source) VALUES ('2026-11-25','MYR', 4.46, 'test');
    RAISE EXCEPTION 'two rates for one day' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 4a: 同一天同一币种只有一版汇率';
  END;
  BEGIN
    INSERT INTO fx_rate (effective_date, quote_currency, rate, source) VALUES ('2026-11-26','MYR', 0, 'test');
    RAISE EXCEPTION 'zero rate accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO fx_rate (effective_date, quote_currency, rate, source) VALUES ('2026-11-26','USD', 1, 'test');
    RAISE EXCEPTION 'USD/USD rate accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO fx_rate (effective_date, base_currency, quote_currency, rate, source) VALUES ('2026-11-26','EUR','MYR', 4.8, 'test');
    RAISE EXCEPTION 'non-USD base accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 4b: 汇率必须为正，基准币种固定是美元';
  END;
  BEGIN
    UPDATE fx_rate SET rate = 1 WHERE quote_currency = 'MYR';
    RAISE EXCEPTION 'fx_rate updated' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM fx_rate WHERE quote_currency = 'MYR';
    RAISE EXCEPTION 'fx_rate deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 4c: 汇率只增不改，运营角色也不能改、不能删';
  END;
END $$;
INSERT INTO price_list (id, version, effective_from) VALUES ('d0000000-0000-0000-0000-000000000004', 4, now());  -- 留一份草稿，下面验证商户看不见
INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
VALUES ('d0000000-0000-0000-0000-000000000004', 3000, 'THIRD_PARTY', 'x_post', 'COUNT', 'X_POST', 10000, 13000);
RESET ROLE;

DO $$ BEGIN
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'fx_rate'::regclass AND tgname IN ('fx_rate_append_only', 'fx_rate_no_truncate')) <> 2 THEN
    RAISE EXCEPTION 'fx_rate append-only triggers missing' USING ERRCODE='T0001'; END IF;
  -- 库所有者不切角色时，被强制的行级安全挡住
  IF (SELECT count(*) FROM price_list) <> 0 OR (SELECT count(*) FROM price_item) <> 0 OR (SELECT count(*) FROM fx_rate) <> 0 THEN
    RAISE EXCEPTION 'owner sees rows without switching role' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4d: 改删还有触发器兜底；库所有者不切角色一行也读不到';
END $$;

-- ---------- 5. 商户：只读，而且只看得见已发布的 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM price_list) <> 3 THEN RAISE EXCEPTION 'merchant should see exactly the 3 published lists' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM price_list WHERE status = 'DRAFT') <> 0 THEN RAISE EXCEPTION 'merchant sees draft list' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM price_item WHERE code = 'x_post') <> 0 THEN RAISE EXCEPTION 'merchant sees draft item' USING ERRCODE='T0001'; END IF;
  IF (SELECT unit_price_micros FROM price_item WHERE price_list_id = a5_price_list_in_effect(now() + interval '1 second') AND code = 'aggregator_post') <> 3900 THEN
    RAISE EXCEPTION 'merchant cannot read current price' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM fx_rate) <> 2 THEN RAISE EXCEPTION 'merchant cannot read fx rates' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5a: 商户读得到已发布的价目与汇率，读不到草稿';
  BEGIN
    INSERT INTO price_list (version, effective_from) VALUES (50, now());
    RAISE EXCEPTION 'merchant created price list' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE price_item SET unit_price_micros = 1;
    RAISE EXCEPTION 'merchant updated price item' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO fx_rate (effective_date, quote_currency, rate, source) VALUES ('2026-11-27','MYR', 0.01, 'merchant');
    RAISE EXCEPTION 'merchant wrote fx rate' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 5b: 商户不能写价目表、价目、汇率';
  END;
END $$;
RESET ROLE;

-- ---------- 6. 买家端角色：什么也碰不到 ----------
SET ROLE app_public;
DO $$ BEGIN
  BEGIN
    PERFORM count(*) FROM price_list;
    RAISE EXCEPTION 'app_public read price_list' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM count(*) FROM fx_rate;
    RAISE EXCEPTION 'app_public read fx_rate' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 6: 买家端角色读不到价目与汇率';
  END;
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
