-- =====================================================================
-- 0207_h1_presets_caps.sql 的断言：模型预设（“标准”不能用受限类、端点改成受限类时“标准”要先换掉、
-- 一键套用照样过资格守卫）、保护性上限（取值、唯一、商户只看得到默认值和自己的）、密钥的每日预算。
-- 任何一条不满足都以 SQLSTATE T0001 报错退出。
-- 端点：1 DeepSeek 官方（境内）  2 百炼国际站新加坡（开放）  3 Claude（受限）  4 Gemini（先是开放，后登记政策）
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','pump-vn','Pump VN Co., Ltd.','越南水泵厂','VN','machinery','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','furniture-my','Furniture MY Sdn Bhd','马来西亚家具厂','MY','furniture','1.0'),
 ('cccccccc-0000-0000-0000-000000000003','lamp-sg','Lamp SG Pte Ltd','新加坡灯饰厂','SG','lighting','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@pump.example','A 老板'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@furniture.example','B 老板'),
 ('dddddddd-1111-0000-0000-000000000009','ops@platform.example','平台员工');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO provider_policy (provider, display_name, criteria, supported_countries, rule_version) VALUES
 ('anthropic','Anthropic', ARRAY['USER_LOCATION','ENTITY_LOCATION','OWNERSHIP_CONTROL'], ARRAY['VN','MY','SG'], '2026-11');
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region, allows_personal_data) VALUES
 ('e0000000-0000-0000-0000-000000000001','deepseek-official','deepseek','deepseek-v4-pro','https://api.deepseek.com','VENDOR','CN',true),
 ('e0000000-0000-0000-0000-000000000002','qwen-intl-sg','alibaba-intl','qwen-3.8-flash','https://dashscope-intl.example/v1','VENDOR','SG',true),
 ('e0000000-0000-0000-0000-000000000003','claude-sonnet','anthropic','claude-sonnet-5.5','https://api.anthropic.com','VENDOR','US',true),
 ('e0000000-0000-0000-0000-000000000004','gemini-flash','google','gemini-flash','https://generativelanguage.example','VENDOR','US',true);

-- ---------- 1. 预设：登记与约束 ----------
INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id, fallback_endpoint_id, updated_by) VALUES
 ('STANDARD','SITE_WRITING','e0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000002','dddddddd-1111-0000-0000-000000000009'),
 ('STANDARD','CHECK_CLAIM_SCAN','e0000000-0000-0000-0000-000000000004','e0000000-0000-0000-0000-000000000002','dddddddd-1111-0000-0000-000000000009'),
 ('HIGH_QUALITY','SITE_WRITING','e0000000-0000-0000-0000-000000000003','e0000000-0000-0000-0000-000000000002','dddddddd-1111-0000-0000-000000000009');
DO $$ BEGIN
  BEGIN  -- “标准”是所有商户的默认：主模型不能是受限类
    INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id) VALUES
     ('STANDARD','REPLY_DRAFT','e0000000-0000-0000-0000-000000000003');
    RAISE EXCEPTION 'STANDARD preset uses a restricted endpoint' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG003' THEN NULL;
  END;
  BEGIN  -- 备用模型也不能是
    INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id, fallback_endpoint_id) VALUES
     ('STANDARD','REPLY_DRAFT','e0000000-0000-0000-0000-000000000002','e0000000-0000-0000-0000-000000000003');
    RAISE EXCEPTION 'STANDARD preset falls back to a restricted endpoint' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG003' THEN NULL;
  END;
  BEGIN  -- 改成受限类同样不行
    UPDATE model_preset SET primary_endpoint_id = 'e0000000-0000-0000-0000-000000000003'
    WHERE preset_key = 'STANDARD' AND task_category = 'SITE_WRITING';
    RAISE EXCEPTION 'STANDARD preset switched to a restricted endpoint' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG003' THEN NULL;
  END;
  BEGIN
    INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id) VALUES
     ('STANDARD','SITE_WRITING','e0000000-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'two entries for one preset and category' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id) VALUES
     ('CHEAPEST','SITE_WRITING','e0000000-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'unknown preset' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id) VALUES
     ('STANDARD','EVERYTHING','e0000000-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'unknown task category' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id, fallback_endpoint_id) VALUES
     ('STANDARD','IMAGE','e0000000-0000-0000-0000-000000000002','e0000000-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'fallback equals primary' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id) VALUES
     ('STANDARD','IMAGE','e0000000-0000-0000-0000-0000000000ff');
    RAISE EXCEPTION 'preset references a missing endpoint' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1a: “标准”预设的主备端点都不能是受限类（新登记、改动都拦）；“高质量”可以；预设与类别合起来唯一，取值受约束，备用不能等于主模型';
END $$;

-- 端点因为供应商新登记了地区政策而变成受限类：“标准”还在用它，这次登记不成立
DO $$ BEGIN
  BEGIN
    INSERT INTO provider_policy (provider, display_name, criteria, rule_version) VALUES ('google','Google', ARRAY['USER_LOCATION'], '2026-11');
    RAISE EXCEPTION 'endpoint in STANDARD preset became restricted' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG003' THEN NULL;
  END;
  IF (SELECT restriction_class FROM model_endpoint WHERE key = 'gemini-flash') <> 'OPEN'
     OR EXISTS (SELECT 1 FROM provider_policy WHERE provider = 'google') THEN
    RAISE EXCEPTION 'failed policy registration left changes behind' USING ERRCODE='T0001'; END IF;
END $$;
-- 先把它从“标准”里换掉，再登记就可以了
UPDATE model_preset SET primary_endpoint_id = 'e0000000-0000-0000-0000-000000000001'
WHERE preset_key = 'STANDARD' AND task_category = 'CHECK_CLAIM_SCAN';
INSERT INTO provider_policy (provider, display_name, criteria, rule_version) VALUES ('google','Google', ARRAY['USER_LOCATION'], '2026-11');
DO $$ BEGIN
  IF (SELECT restriction_class FROM model_endpoint WHERE key = 'gemini-flash') <> 'RESTRICTED_VENDOR' THEN
    RAISE EXCEPTION 'gemini not reclassified' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1b: 端点要变成受限类时，“标准”预设还在用它就不成立（整笔回滚）；先换掉预设里的端点再登记政策';
END $$;
RESET ROLE;

-- ---------- 2. 预设对商户只读；一键套用照样过资格守卫 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM model_preset) <> 3 THEN
    RAISE EXCEPTION 'tenant cannot read presets' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE model_preset SET fallback_endpoint_id = NULL;
    RAISE EXCEPTION 'tenant updated a preset' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id) VALUES ('STANDARD','VIDEO','e0000000-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'tenant inserted a preset' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM model_preset;
    RAISE EXCEPTION 'tenant deleted presets' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- 套用“标准”：所有商户都可以
  INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id, fallback_endpoint_id, updated_by)
  SELECT 'aaaaaaaa-0000-0000-0000-000000000001', task_category, primary_endpoint_id, fallback_endpoint_id, 'aaaaaaaa-1111-0000-0000-000000000001'
  FROM model_preset WHERE preset_key = 'STANDARD';
  IF (SELECT count(*) FROM model_choice) <> 2 THEN
    RAISE EXCEPTION 'STANDARD preset not applied' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 套用“高质量”：A 还没核验，选不了里面的 Claude
    UPDATE model_choice c SET primary_endpoint_id = p.primary_endpoint_id, fallback_endpoint_id = p.fallback_endpoint_id
    FROM model_preset p WHERE p.preset_key = 'HIGH_QUALITY' AND p.task_category = c.task_category;
    RAISE EXCEPTION 'unverified tenant applied HIGH_QUALITY' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG003' THEN NULL;
  END;
  RAISE NOTICE 'ok 2a: 预设对商户只读；套用“标准”谁都可以，套用含受限类的“高质量”要先合资格';
END $$;
RESET ROLE;

SET ROLE app_platform;
INSERT INTO tenant_ai_eligibility (tenant_id, provider, status, basis, evidence, rule_version, decided_at, decided_by, review_due_on) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','anthropic','ELIGIBLE','所有者与实际控制人常住越南，主体在越南注册',
  '[{"type":"KYB_CASE","id":"99999999-0000-0000-0000-000000000001"}]','2026-11',now(),'dddddddd-1111-0000-0000-000000000009',current_date + 365);
RESET ROLE;
SET ROLE app_user;
UPDATE model_choice c SET primary_endpoint_id = p.primary_endpoint_id, fallback_endpoint_id = p.fallback_endpoint_id
FROM model_preset p WHERE p.preset_key = 'HIGH_QUALITY' AND p.task_category = c.task_category;
DO $$ BEGIN
  IF (SELECT primary_endpoint_id FROM model_choice WHERE task_category = 'SITE_WRITING') <> 'e0000000-0000-0000-0000-000000000003' THEN
    RAISE EXCEPTION 'HIGH_QUALITY preset not applied after verification' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2b: 核验合资格之后可以套用“高质量”';
END $$;
RESET ROLE;

-- ---------- 3. 保护性上限：登记与约束 ----------
SET ROLE app_platform;
INSERT INTO model_spend_cap (id, scope, tenant_id, task_key, daily_limit_micros, reason, updated_by) VALUES
 ('f0000000-0000-0000-0000-000000000001','PER_TENANT',NULL,'*',          5000000,'每个租户每天的模型成本默认不超过 5 美元','dddddddd-1111-0000-0000-000000000009'),
 ('f0000000-0000-0000-0000-000000000002','PER_TENANT',NULL,'site.write', 2000000,'建站写作每天默认不超过 2 美元','dddddddd-1111-0000-0000-000000000009'),
 ('f0000000-0000-0000-0000-000000000003','PER_TENANT','bbbbbbbb-0000-0000-0000-000000000002','*', 20000000,'大批量导入期间临时放宽','dddddddd-1111-0000-0000-000000000009'),
 ('f0000000-0000-0000-0000-000000000004','PLATFORM_TOTAL',NULL,'*',      500000000,'全平台每天不超过 500 美元','dddddddd-1111-0000-0000-000000000009'),
 ('f0000000-0000-0000-0000-000000000005','PER_TENANT','cccccccc-0000-0000-0000-000000000003','*', 0,'滥用核查期间关闸',NULL);
DO $$ BEGIN
  BEGIN  -- 默认值每个任务键只有一条
    INSERT INTO model_spend_cap (scope, task_key, daily_limit_micros, reason) VALUES ('PER_TENANT','*',1,'重复');
    RAISE EXCEPTION 'duplicate default cap' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 同一个租户同一个任务键的单独上限也只有一条
    INSERT INTO model_spend_cap (scope, tenant_id, task_key, daily_limit_micros, reason)
    VALUES ('PER_TENANT','bbbbbbbb-0000-0000-0000-000000000002','*',1,'重复');
    RAISE EXCEPTION 'duplicate tenant cap' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_spend_cap (scope, task_key, daily_limit_micros, reason) VALUES ('PLATFORM_TOTAL','*',1,'重复');
    RAISE EXCEPTION 'duplicate platform total' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 全平台总闸不属于某个租户
    INSERT INTO model_spend_cap (scope, tenant_id, task_key, daily_limit_micros, reason)
    VALUES ('PLATFORM_TOTAL','aaaaaaaa-0000-0000-0000-000000000001','site.write',1,'x');
    RAISE EXCEPTION 'platform total bound to a tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_spend_cap (scope, task_key, daily_limit_micros, reason) VALUES ('PER_TENANT','inquiry.summarize',-1,'x');
    RAISE EXCEPTION 'negative cap' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_spend_cap (scope, task_key, daily_limit_micros, reason) VALUES ('PER_TENANT','Inquiry Summarize',1,'x');
    RAISE EXCEPTION 'malformed task key' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 平台的处置动作必须填原因
    INSERT INTO model_spend_cap (scope, task_key, daily_limit_micros, reason) VALUES ('PER_TENANT','inquiry.summarize',1,'  ');
    RAISE EXCEPTION 'cap without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_spend_cap (scope, task_key, daily_limit_micros, reason) VALUES ('PER_REQUEST','*',1,'x');
    RAISE EXCEPTION 'unknown cap scope' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3a: 保护性上限按“范围 × 租户（或默认）× 任务键”唯一；总闸不属于某个租户；上限不能为负（0 即关闸）、任务键格式受约束、必须填原因';
END $$;

-- 租户删除时，对它的单独上限一起删除
DELETE FROM tenant WHERE id = 'cccccccc-0000-0000-0000-000000000003';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM model_spend_cap WHERE id = 'f0000000-0000-0000-0000-000000000005') THEN
    RAISE EXCEPTION 'cap of a deleted tenant survived' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM model_spend_cap) <> 4 THEN
    RAISE EXCEPTION 'other caps affected by tenant deletion' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3b: 租户删除时，对它的单独上限一起删除，默认值与总闸不受影响';
END $$;
RESET ROLE;

-- ---------- 4. 商户只读得到默认值和自己的单独上限 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT string_agg(right(id::text, 1), '' ORDER BY id) FROM model_spend_cap) <> '12' THEN
    RAISE EXCEPTION 'tenant A cap visibility wrong: %', (SELECT string_agg(right(id::text, 1), '' ORDER BY id) FROM model_spend_cap) USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE model_spend_cap SET daily_limit_micros = 999999999;
    RAISE EXCEPTION 'tenant raised its own cap' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO model_spend_cap (scope, tenant_id, task_key, daily_limit_micros, reason)
    VALUES ('PER_TENANT','aaaaaaaa-0000-0000-0000-000000000001','*',999999999,'自己放宽');
    RAISE EXCEPTION 'tenant inserted a cap' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM model_spend_cap;
    RAISE EXCEPTION 'tenant deleted caps' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4a: 租户 A 只看得到两条默认值，看不到租户 B 的单独上限和全平台总闸；商户不能写、改、删上限';
END $$;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$
DECLARE
  all_tasks bigint;
  site_write bigint;
BEGIN
  IF (SELECT string_agg(right(id::text, 1), '' ORDER BY id) FROM model_spend_cap) <> '123' THEN
    RAISE EXCEPTION 'tenant B cap visibility wrong' USING ERRCODE='T0001'; END IF;
  -- 网关取生效的上限：同一个任务键，单独上限取代默认值
  SELECT daily_limit_micros INTO all_tasks FROM (
    SELECT DISTINCT ON (task_key) task_key, daily_limit_micros FROM model_spend_cap
    ORDER BY task_key, tenant_id NULLS LAST) eff WHERE task_key = '*';
  SELECT daily_limit_micros INTO site_write FROM (
    SELECT DISTINCT ON (task_key) task_key, daily_limit_micros FROM model_spend_cap
    ORDER BY task_key, tenant_id NULLS LAST) eff WHERE task_key = 'site.write';
  IF all_tasks <> 20000000 OR site_write <> 2000000 THEN
    RAISE EXCEPTION 'effective caps for tenant B wrong: % / %', all_tasks, site_write USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4b: 租户 B 看得到默认值和对自己的单独上限；同一任务键上单独上限取代默认值，别的任务键仍按默认值';
END $$;
RESET ROLE;

-- ---------- 5. 网关密钥的每日预算 ----------
SET ROLE app_platform;
INSERT INTO gateway_key (tenant_id, scope, external_key_id, key_enc, daily_budget_micros) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','CN','key-a-cn','\x01'::bytea, 5000000);
DO $$ BEGIN
  BEGIN
    INSERT INTO gateway_key (tenant_id, scope, external_key_id, key_enc, daily_budget_micros) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','OVERSEAS','key-a-os','\x02'::bytea, -1);
    RAISE EXCEPTION 'negative key budget' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 5: 网关密钥记下每日预算，不能为负';
END $$;
RESET ROLE;
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN  -- 商户不能自己调高密钥预算
    UPDATE gateway_key SET daily_budget_micros = 999999999;
    RAISE EXCEPTION 'tenant raised its key budget' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5b: 商户不能自己调高密钥预算';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
