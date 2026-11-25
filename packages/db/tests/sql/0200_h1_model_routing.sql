-- =====================================================================
-- 0200_h1_model_routing.sql 的断言：端点类别、调用守卫（三条硬规则逐条证明）、
-- 资格、同意书、路由配置、商户选的模型、网关密钥；每张新表的跨租户读写。
-- 任何一条不满足都以 SQLSTATE T0001 报错退出。
-- 端点：1 自托管新加坡  2 DeepSeek 官方（境内）  3 百炼国际站新加坡  4 Claude  5 GPT  6 Moonshot 官方（境内）
-- =====================================================================
SET client_min_messages = notice;

-- 试着记一次模型调用，核对结果是不是预期的错误码（OK 表示写得进去）
CREATE FUNCTION t_call(p_tenant uuid, p_endpoint uuid, p_level text, p_expect text, p_label text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  got text := 'OK';
BEGIN
  BEGIN
    INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key)
    VALUES (p_tenant, p_endpoint, 'test.task', p_level, 'v1', 'OK', gen_random_uuid()::text);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS got = RETURNED_SQLSTATE;
  END;
  IF got <> p_expect THEN
    RAISE EXCEPTION '%：期望 %，实际 %', p_label, p_expect, got USING ERRCODE = 'T0001';
  END IF;
END $$;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','pump-vn','Pump VN Co., Ltd.','越南水泵厂','VN','machinery','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','furniture-my','Furniture MY Sdn Bhd','马来西亚家具厂','MY','furniture','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@pump.example','A 老板'),
 ('aaaaaaaa-1111-0000-0000-000000000003','sales@pump.example','A 业务'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@furniture.example','B 老板'),
 ('dddddddd-1111-0000-0000-000000000009','ops@platform.example','平台员工');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','SALES'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');

-- ---------- 1. 端点的限制类别 ----------
DO $$ BEGIN
  BEGIN  -- 原来是“不得为 Anthropic、OpenAI”，现在是“先登记地区政策”
    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region)
    VALUES ('x-claude','anthropic','claude','https://api.anthropic.com','VENDOR','US');
    RAISE EXCEPTION 'anthropic endpoint without policy' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region)
    VALUES ('x-gpt','openai','gpt','https://api.openai.com','VENDOR','US');
    RAISE EXCEPTION 'openai endpoint without policy' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1a: Anthropic、OpenAI 没登记地区政策之前不能登记端点';
END $$;

INSERT INTO provider_policy (provider, display_name, criteria, supported_countries, rule_version) VALUES
 ('anthropic','Anthropic', ARRAY['USER_LOCATION','ENTITY_LOCATION','OWNERSHIP_CONTROL'], ARRAY['VN','MY','SG'], '2026-11'),
 ('openai','OpenAI', ARRAY['USER_LOCATION'], ARRAY['VN','MY','SG'], '2026-11');
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region, allows_personal_data) VALUES
 ('cccccccc-0000-0000-0000-000000000001','selfhost-sg','self-hosted','qwen-open-weights','https://llm.internal/v1','SELF_HOSTED','SG',true),
 ('cccccccc-0000-0000-0000-000000000002','deepseek-official','deepseek','deepseek-v4-flash','https://api.deepseek.com','VENDOR','CN',true),
 ('cccccccc-0000-0000-0000-000000000003','qwen-intl-sg','alibaba-intl','qwen-3.8-flash','https://dashscope-intl.example/v1','VENDOR','SG',true),
 ('cccccccc-0000-0000-0000-000000000004','claude-haiku','anthropic','claude-haiku-5.5','https://api.anthropic.com','VENDOR','US',true),
 ('cccccccc-0000-0000-0000-000000000005','gpt-mini','openai','gpt-mini','https://api.openai.com','VENDOR','US',true),
 ('cccccccc-0000-0000-0000-000000000006','moonshot-official','moonshot','kimi','https://api.moonshot.cn','VENDOR','CN',false);

DO $$ BEGIN
  IF (SELECT string_agg(key || '=' || restriction_class, ',' ORDER BY key) FROM model_endpoint)
     <> 'claude-haiku=RESTRICTED_VENDOR,deepseek-official=CN_HOSTED,gpt-mini=RESTRICTED_VENDOR,moonshot-official=CN_HOSTED,qwen-intl-sg=OPEN,selfhost-sg=OPEN' THEN
    RAISE EXCEPTION 'derived restriction_class wrong: %', (SELECT string_agg(key || '=' || restriction_class, ',' ORDER BY key) FROM model_endpoint) USING ERRCODE='T0001';
  END IF;
  RAISE NOTICE 'ok 1b: 限制类别按数据所在地和地区政策自动推出（境内、开放、受限）';
END $$;

DO $$ BEGIN
  BEGIN
    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, restriction_class)
    VALUES ('x1','anthropic','claude','https://api.anthropic.com','VENDOR','US','OPEN');
    RAISE EXCEPTION 'anthropic labelled OPEN' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, restriction_class)
    VALUES ('x2','deepseek','deepseek','https://api.deepseek.com','VENDOR','CN','OPEN');
    RAISE EXCEPTION 'CN endpoint labelled OPEN' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, restriction_class)
    VALUES ('x3','alibaba-intl','qwen','https://x.example','VENDOR','SG','RESTRICTED_VENDOR');
    RAISE EXCEPTION 'restricted without policy' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE model_endpoint SET restriction_class = 'OPEN' WHERE key = 'claude-haiku';
    RAISE EXCEPTION 'relabel claude as OPEN' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, restriction_class)
    VALUES ('x4','deepseek','deepseek','https://x.example','VENDOR','SG','NO_SUCH_CLASS');
    RAISE EXCEPTION 'unknown class' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1c: 限制类别填错（受限的填成开放、境内的填成开放、没有政策的填成受限、不认识的值）一律被拒绝';
END $$;

DO $$ BEGIN
  BEGIN
    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region)
    VALUES ('x5','openai','gpt','https://cn.example','VENDOR','CN');
    RAISE EXCEPTION 'restricted vendor in CN' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 大小写不能成为绕过守卫的办法
    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region)
    VALUES ('x6','Anthropic','claude','https://api.anthropic.com','VENDOR','US');
    RAISE EXCEPTION 'mixed-case provider' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region)
    VALUES ('x7','deepseek','deepseek','https://api.deepseek.com','VENDOR','cn');
    RAISE EXCEPTION 'lower-case region' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, modalities)
    VALUES ('x8','deepseek','deepseek','https://x.example','VENDOR','SG', ARRAY['TEXT','AUDIO']);
    RAISE EXCEPTION 'unknown modality' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, price_per_image_micros)
    VALUES ('x9','deepseek','deepseek','https://x.example','VENDOR','SG', -1);
    RAISE EXCEPTION 'negative price' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1d: 受限供应商不能有境内端点；供应商代码必须小写、所在地必须大写；模态与价格有约束';
END $$;

-- 改了数据所在地，类别跟着变；因此不合规的路由被停用
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region) VALUES
 ('cccccccc-0000-0000-0000-000000000007','gemini-flash','google','gemini-flash','https://generativelanguage.example','VENDOR','US'),
 ('cccccccc-0000-0000-0000-000000000008','movable','some-vendor','some-model','https://x.example','VENDOR','SG');
INSERT INTO model_policy (id, task_key, data_level, primary_endpoint_id, max_output_tokens, timeout_ms) VALUES
 ('eeeeeeee-0000-0000-0000-000000000001','t.google','PUBLIC','cccccccc-0000-0000-0000-000000000007',800,30000),
 ('eeeeeeee-0000-0000-0000-000000000002','t.movable','INTERNAL','cccccccc-0000-0000-0000-000000000008',800,30000);
UPDATE model_endpoint SET data_region = 'CN' WHERE key = 'movable';
INSERT INTO provider_policy (provider, display_name, criteria, rule_version) VALUES ('google','Google', ARRAY['USER_LOCATION'], '2026-11');
DO $$ BEGIN
  IF (SELECT restriction_class FROM model_endpoint WHERE key = 'movable') <> 'CN_HOSTED' THEN
    RAISE EXCEPTION 'region change did not reclassify' USING ERRCODE='T0001'; END IF;
  IF (SELECT restriction_class FROM model_endpoint WHERE key = 'gemini-flash') <> 'RESTRICTED_VENDOR' THEN
    RAISE EXCEPTION 'new provider policy did not reclassify' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM model_policy WHERE task_key IN ('t.google','t.movable') AND enabled) <> 0 THEN
    RAISE EXCEPTION 'stale routes still enabled' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 停用的路由原样启用：还是不合规
    UPDATE model_policy SET enabled = true WHERE task_key = 't.google';
    RAISE EXCEPTION 're-enabled non-compliant route' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG003' THEN NULL;
  END;
  UPDATE model_policy SET enabled = true, requires_eligibility = true WHERE task_key = 't.google';
  UPDATE model_policy SET enabled = true, requires_cn_consent = true WHERE task_key = 't.movable';
  RAISE NOTICE 'ok 1e: 端点改到境内、供应商新登记了地区政策——类别立刻跟着变，不合规的路由被停用，改好才能启用';
END $$;

DO $$ BEGIN
  BEGIN
    DELETE FROM provider_policy WHERE provider = 'anthropic';
    RAISE EXCEPTION 'policy deleted while endpoints exist' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE provider_policy SET provider = 'anthropic-2' WHERE provider = 'anthropic';
    RAISE EXCEPTION 'policy renamed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO provider_policy (provider, display_name, criteria, supported_countries, rule_version)
    VALUES ('x','X', ARRAY['USER_LOCATION'], ARRAY['vn'], '1');
    RAISE EXCEPTION 'lower-case country' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO provider_policy (provider, display_name, criteria, rule_version) VALUES ('y','Y', ARRAY['PASSPORT'], '1');
    RAISE EXCEPTION 'unknown criterion' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1f: 还有端点的供应商，地区政策删不掉、改不了名；支持名单与判定项有约束';
END $$;
RESET ROLE;

-- ---------- 2. 调用守卫：三条硬规则 ----------
SET ROLE app_platform;
-- 硬规则一：RESTRICTED 数据不送任何第三方模型
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','RESTRICTED','MG001','高敏数据 → 境外第三方');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000002','RESTRICTED','MG001','高敏数据 → 境内官方接口');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000004','RESTRICTED','MG001','高敏数据 → 受限类');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000001','RESTRICTED','OK','高敏数据 → 自托管');
DO $$ BEGIN RAISE NOTICE 'ok 2a: RESTRICTED 数据记不到任何第三方端点上（境外、境内、受限类都不行），只能记到自托管端点'; END $$;

-- 硬规则三：没有同意书，非公开数据进不了境内端点；公开内容不受影响；境外端点不需要同意书
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000002','INTERNAL','MG002','没有同意书：内部资料 → 境内');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000002','PERSONAL','MG002','没有同意书：个人数据 → 境内');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000002','PUBLIC','OK','没有同意书：公开内容 → 境内');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','INTERNAL','OK','没有同意书：内部资料 → 境外');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','PERSONAL','OK','没有同意书：个人数据 → 境外');
DO $$ BEGIN RAISE NOTICE 'ok 2b: 没有同意书时，内部资料和个人数据记不到境内端点上；公开内容可以；境外端点不受影响'; END $$;
RESET ROLE;

-- 租户 A 的所有者签同意书：只同意内部资料、只写了 DeepSeek
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO cn_processing_consent (id, tenant_id, doc_version, data_levels, providers, signed_by) VALUES
 ('f0000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','v1', ARRAY['INTERNAL'], ARRAY['deepseek'],
  'aaaaaaaa-1111-0000-0000-000000000001');
RESET ROLE;

SET ROLE app_platform;
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000002','INTERNAL','OK','有同意书：内部资料 → 境内');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000002','PERSONAL','MG002','同意书没写个人数据');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000006','INTERNAL','MG002','同意书没写这家供应商');
SELECT t_call('bbbbbbbb-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000002','INTERNAL','MG002','别的租户的同意书不算');
DO $$ BEGIN RAISE NOTICE 'ok 2c: 有同意书后可以；同意书没写到的数据级别、没写到的供应商、别的租户，照样被拒绝'; END $$;
RESET ROLE;

-- 撤回：立刻生效
SET ROLE app_user;
UPDATE cn_processing_consent SET revoked_at = now(), revoked_by = 'aaaaaaaa-1111-0000-0000-000000000001'
WHERE id = 'f0000000-0000-0000-0000-000000000001';
RESET ROLE;
SET ROLE app_platform;
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000002','INTERNAL','MG002','撤回同意书之后');
DO $$ BEGIN RAISE NOTICE 'ok 2d: 撤回同意书后，非公开数据立刻记不到境内端点上'; END $$;
RESET ROLE;
-- 重新签一份：两类数据、两家供应商
SET ROLE app_user;
INSERT INTO cn_processing_consent (id, tenant_id, doc_version, data_levels, providers, signed_by) VALUES
 ('f0000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','v2', ARRAY['INTERNAL','PERSONAL'], ARRAY['deepseek','moonshot'],
  'aaaaaaaa-1111-0000-0000-000000000001');
RESET ROLE;
SET ROLE app_platform;
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000002','PERSONAL','OK','新同意书：个人数据 → DeepSeek');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000006','INTERNAL','OK','新同意书：内部资料 → Moonshot');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000002','RESTRICTED','MG001','有同意书也不行：高敏数据 → 境内');
DO $$ BEGIN RAISE NOTICE 'ok 2e: 重新签署后恢复；同意书管不到 RESTRICTED 数据'; END $$;

-- 硬规则四：受限类端点要求该租户对该供应商的资格为 ELIGIBLE
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000004','PUBLIC','MG003','没有资格记录 → Claude');
INSERT INTO tenant_ai_eligibility (tenant_id, provider) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','anthropic');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000004','PUBLIC','MG003','资格未知 → Claude');
UPDATE tenant_ai_eligibility SET status = 'INELIGIBLE', basis = '实际控制人常住地不在支持名单内', rule_version = '2026-11', decided_at = now()
WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND provider = 'anthropic';
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000004','PUBLIC','MG003','不合资格 → Claude');
DO $$ BEGIN
  BEGIN  -- 不合资格不能一步改回合资格：要先重新核验
    UPDATE tenant_ai_eligibility
    SET status = 'ELIGIBLE', review_due_on = current_date + 365, evidence = '[{"type":"KYB_CASE","id":"99999999-0000-0000-0000-000000000001"}]'
    WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND provider = 'anthropic';
    RAISE EXCEPTION 'INELIGIBLE -> ELIGIBLE allowed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
UPDATE tenant_ai_eligibility SET status = 'REVOKED'
WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND provider = 'anthropic';
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000004','PUBLIC','MG003','资格已撤销 → Claude');
DO $$ BEGIN
  BEGIN  -- 已撤销同样不能一步改回合资格
    UPDATE tenant_ai_eligibility
    SET status = 'ELIGIBLE', review_due_on = current_date + 365, evidence = '[{"type":"KYB_CASE","id":"99999999-0000-0000-0000-000000000001"}]'
    WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND provider = 'anthropic';
    RAISE EXCEPTION 'REVOKED -> ELIGIBLE allowed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 记录的主体不能换
    UPDATE tenant_ai_eligibility SET provider = 'openai'
    WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND provider = 'anthropic';
    RAISE EXCEPTION 'eligibility record moved to another provider' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2f: 没有记录、未知、不合资格、已撤销——受限类端点一律记不上；不合资格、已撤销不能一步改回合资格；记录的供应商不能换';
END $$;

-- 平台员工重新核验：先回到 UNKNOWN，再判定为合资格
UPDATE tenant_ai_eligibility SET status = 'UNKNOWN'
WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND provider = 'anthropic';
UPDATE tenant_ai_eligibility
SET status = 'ELIGIBLE', basis = '所有者与实际控制人常住越南，主体在越南注册', rule_version = '2026-11', decided_at = now(),
    decided_by = 'dddddddd-1111-0000-0000-000000000009', review_due_on = current_date + 365,
    evidence = '[{"type":"KYB_CASE","id":"99999999-0000-0000-0000-000000000001"}]'
WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND provider = 'anthropic';
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000004','PUBLIC','OK','合资格 → Claude');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000004','PERSONAL','OK','合资格：个人数据 → Claude');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000005','PUBLIC','MG003','资格按供应商分别判定：Anthropic 合资格不等于 OpenAI 合资格');
SELECT t_call('bbbbbbbb-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000004','PUBLIC','MG003','别的租户的资格不算');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000004','RESTRICTED','MG001','合资格也不行：高敏数据 → Claude');
DO $$ BEGIN RAISE NOTICE 'ok 2g: 合资格的租户可以；资格按“商户 × 供应商”各算各的'; END $$;

UPDATE tenant_ai_eligibility SET review_due_on = current_date - 1
WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND provider = 'anthropic';
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000004','PUBLIC','MG003','过了复核日期');
UPDATE tenant_ai_eligibility SET review_due_on = current_date + 365
WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND provider = 'anthropic';
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-0000000000ff','PUBLIC','23503','端点不存在');
DO $$ BEGIN RAISE NOTICE 'ok 2h: 过了复核日期的资格不再算数；查不到端点时按拒绝处理，不放行'; END $$;

-- 先写一条合规的，再改成违规的：同样被拒绝
INSERT INTO model_call (id, tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key) VALUES
 ('abababab-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000002','test.task','PUBLIC','v1','OK','req-ab#1');
DO $$ BEGIN
  BEGIN
    UPDATE model_call SET data_level = 'INTERNAL' WHERE id = 'abababab-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'update to INTERNAL on CN endpoint' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG002' THEN NULL;
  END;
  BEGIN
    UPDATE model_call SET endpoint_id = 'cccccccc-0000-0000-0000-000000000004' WHERE id = 'abababab-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'update to restricted endpoint' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG003' THEN NULL;
  END;
  BEGIN
    UPDATE model_call SET data_level = 'RESTRICTED' WHERE id = 'abababab-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'update to RESTRICTED on vendor endpoint' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG001' THEN NULL;
  END;
  UPDATE model_call SET latency_ms = 120, cost_micros = 35 WHERE id = 'abababab-0000-0000-0000-000000000001';
  RAISE NOTICE 'ok 2i: 把已有的调用记录改成违规的（换数据级别、换端点）同样被拒绝；改计量字段不受影响';
END $$;
RESET ROLE;

-- 商户角色下守卫照样生效（查资格和同意书时受行级安全约束）
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000004','INTERNAL','OK','商户角色：A 合资格 → Claude');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000002','INTERNAL','OK','商户角色：A 有同意书 → 境内');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000005','INTERNAL','MG003','商户角色：A 对 OpenAI 没有资格');
SELECT t_call('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','RESTRICTED','MG001','商户角色：高敏数据 → 第三方');
SELECT t_call('bbbbbbbb-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000003','PUBLIC','42501','商户角色：替别的租户记调用');
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
SELECT t_call('bbbbbbbb-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000004','PUBLIC','MG003','商户角色：B 不合资格 → Claude');
SELECT t_call('bbbbbbbb-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000002','PERSONAL','MG002','商户角色：B 没有同意书 → 境内');
SELECT t_call('bbbbbbbb-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000002','PUBLIC','OK','商户角色：B 的公开内容 → 境内');
DO $$ BEGIN
  IF (SELECT count(*) FROM model_call WHERE tenant_id <> 'bbbbbbbb-0000-0000-0000-000000000002') <> 0 THEN
    RAISE EXCEPTION 'cross-tenant model_call visible' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2j: 商户角色下守卫照样生效；不能替别的租户记调用，也看不到别的租户的调用记录';
END $$;
RESET ROLE;

-- ---------- 3. 资格表：取值、留档、商户只读、隔离 ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    INSERT INTO tenant_ai_eligibility (tenant_id, provider, status) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','anthropic','PENDING');
    RAISE EXCEPTION 'unknown status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 合资格必须有证据和复核日期
    INSERT INTO tenant_ai_eligibility (tenant_id, provider, status, basis, rule_version, decided_at)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','anthropic','ELIGIBLE','口头说明','2026-11',now());
    RAISE EXCEPTION 'eligible without evidence' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 有结论就要有依据
    INSERT INTO tenant_ai_eligibility (tenant_id, provider, status) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','anthropic','INELIGIBLE');
    RAISE EXCEPTION 'decision without basis' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO tenant_ai_eligibility (tenant_id, provider) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','anthropic');
    RAISE EXCEPTION 'duplicate tenant x provider' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO tenant_ai_eligibility (tenant_id, provider) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','deepseek');
    RAISE EXCEPTION 'eligibility for a provider without policy' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3a: 资格的状态取值、“合资格要有证据和复核日期”、“有结论要有依据”、每个商户每家供应商一条、供应商必须有地区政策';
END $$;
INSERT INTO tenant_ai_eligibility (tenant_id, provider) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','anthropic');
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM tenant_ai_eligibility) <> 1 OR (SELECT count(*) FROM tenant_ai_eligibility WHERE status = 'ELIGIBLE') <> 0 THEN
    RAISE EXCEPTION 'eligibility visibility wrong' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 商户不能自己给自己判资格
    UPDATE tenant_ai_eligibility SET status = 'ELIGIBLE', basis = 'x', rule_version = 'x', decided_at = now(),
           review_due_on = current_date + 1, evidence = '[1]';
    RAISE EXCEPTION 'tenant updated own eligibility' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO tenant_ai_eligibility (tenant_id, provider) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','openai');
    RAISE EXCEPTION 'tenant inserted eligibility' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM tenant_ai_eligibility;
    RAISE EXCEPTION 'tenant deleted eligibility' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3b: 商户只能读到自己的资格记录，不能自己写、改、删';
END $$;
RESET ROLE;

-- ---------- 4. 同意书：谁签的、只能撤回、同时只有一份有效、隔离 ----------
SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM cn_processing_consent) <> 0 THEN
    RAISE EXCEPTION 'cross-tenant consent visible' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO cn_processing_consent (tenant_id, doc_version, data_levels, providers, signed_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','v9', ARRAY['INTERNAL'], ARRAY['deepseek'], 'bbbbbbbb-1111-0000-0000-000000000002');
    RAISE EXCEPTION 'signed consent for another tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE cn_processing_consent SET revoked_at = now(), revoked_by = 'bbbbbbbb-1111-0000-0000-000000000002'
  WHERE id = 'f0000000-0000-0000-0000-000000000002';
  IF FOUND THEN RAISE EXCEPTION 'revoked another tenant''s consent' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 不能替别人签
    INSERT INTO cn_processing_consent (tenant_id, doc_version, data_levels, providers, signed_by)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','v1', ARRAY['INTERNAL'], ARRAY['deepseek'], 'aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'signed on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 公开内容不需要同意，高敏数据同意了也不行：两者都不能写进同意书
    INSERT INTO cn_processing_consent (tenant_id, doc_version, data_levels, providers, signed_by)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','v1', ARRAY['INTERNAL','RESTRICTED'], ARRAY['deepseek'], 'bbbbbbbb-1111-0000-0000-000000000002');
    RAISE EXCEPTION 'consent covering RESTRICTED' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 4a: 同意书按租户隔离；签署人必须是当前登录的成员；同意的范围只能是内部资料和个人数据';
END $$;

SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    INSERT INTO cn_processing_consent (tenant_id, doc_version, data_levels, providers, signed_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','v3', ARRAY['INTERNAL'], ARRAY['deepseek'], 'aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'two active consents' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 签了以后不能悄悄加一家供应商
    UPDATE cn_processing_consent SET providers = array_append(providers, 'another-vendor') WHERE id = 'f0000000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'consent content changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE cn_processing_consent SET signed_at = now() - interval '1 year' WHERE id = 'f0000000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'consent signed_at changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 已撤回的不能恢复
    UPDATE cn_processing_consent SET revoked_at = NULL, revoked_by = NULL WHERE id = 'f0000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'revoked consent restored' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 撤回要记下撤回人
    UPDATE cn_processing_consent SET revoked_at = now() WHERE id = 'f0000000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'revoked without revoker' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM cn_processing_consent WHERE id = 'f0000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'tenant deleted consent' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4b: 同时只有一份有效的同意书；签署后内容改不了、撤回后恢复不了、撤回要有撤回人；商户删不掉签过的记录';
END $$;
RESET ROLE;

-- ---------- 5. 路由配置：数据级别加了 RESTRICTED；配置本身不许违反硬规则 ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    INSERT INTO model_policy (task_key, data_level, primary_endpoint_id, max_output_tokens, timeout_ms)
    VALUES ('kyb.ocr','RESTRICTED','cccccccc-0000-0000-0000-000000000003',800,30000);
    RAISE EXCEPTION 'RESTRICTED route to vendor' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG001' THEN NULL;
  END;
  BEGIN  -- 备用端点同样受约束（硬规则五）
    INSERT INTO model_policy (task_key, data_level, primary_endpoint_id, fallback_endpoint_id, max_output_tokens, timeout_ms)
    VALUES ('kyb.ocr','RESTRICTED','cccccccc-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003',800,30000);
    RAISE EXCEPTION 'RESTRICTED route with vendor fallback' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG001' THEN NULL;
  END;
  BEGIN
    INSERT INTO model_policy (task_key, data_level, primary_endpoint_id, max_output_tokens, timeout_ms)
    VALUES ('intake.extract','INTERNAL','cccccccc-0000-0000-0000-000000000002',800,30000);
    RAISE EXCEPTION 'INTERNAL route to CN without consent flag' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG002' THEN NULL;
  END;
  BEGIN
    INSERT INTO model_policy (task_key, data_level, primary_endpoint_id, fallback_endpoint_id, max_output_tokens, timeout_ms)
    VALUES ('site.write','PUBLIC','cccccccc-0000-0000-0000-000000000003','cccccccc-0000-0000-0000-000000000004',800,30000);
    RAISE EXCEPTION 'restricted fallback without eligibility flag' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG003' THEN NULL;
  END;
  BEGIN
    INSERT INTO model_policy (task_key, data_level, primary_endpoint_id, max_output_tokens, timeout_ms)
    VALUES ('site.write','SECRET','cccccccc-0000-0000-0000-000000000001',800,30000);
    RAISE EXCEPTION 'unknown data level' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 基线的规则还在：含个人数据的任务只能用允许个人数据的端点
    INSERT INTO model_policy (task_key, data_level, primary_endpoint_id, max_output_tokens, timeout_ms, requires_cn_consent)
    VALUES ('inquiry.summarize','PERSONAL','cccccccc-0000-0000-0000-000000000006',800,30000,true);
    RAISE EXCEPTION 'PERSONAL route to endpoint without allows_personal_data' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 5a: 违反硬规则的路由配置在登记时就被拦下（高敏到第三方、非公开到境内却没标同意书、受限类却没标资格），备用端点一样';
END $$;

-- 同一个任务、同一个数据级别，按“同意书 × 资格”各配一条
INSERT INTO model_policy (task_key, data_level, primary_endpoint_id, fallback_endpoint_id, max_output_tokens, timeout_ms, requires_cn_consent, requires_eligibility) VALUES
 ('kyb.ocr','RESTRICTED','cccccccc-0000-0000-0000-000000000001',NULL,800,30000,false,false),
 ('inquiry.summarize','PERSONAL','cccccccc-0000-0000-0000-000000000003','cccccccc-0000-0000-0000-000000000001',800,30000,false,false),
 ('inquiry.summarize','PERSONAL','cccccccc-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000003',800,30000,true,false),
 ('inquiry.summarize','PERSONAL','cccccccc-0000-0000-0000-000000000004','cccccccc-0000-0000-0000-000000000003',800,30000,false,true),
 ('inquiry.summarize','PERSONAL','cccccccc-0000-0000-0000-000000000004','cccccccc-0000-0000-0000-000000000002',800,30000,true,true),
 ('site.write','PUBLIC','cccccccc-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000003',1500,60000,false,false);
DO $$ BEGIN
  BEGIN
    INSERT INTO model_policy (task_key, data_level, primary_endpoint_id, max_output_tokens, timeout_ms, requires_cn_consent, requires_eligibility)
    VALUES ('inquiry.summarize','PERSONAL','cccccccc-0000-0000-0000-000000000001',800,30000,true,false);
    RAISE EXCEPTION 'duplicate route key' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 把合规的路由改成不合规的
    UPDATE model_policy SET requires_cn_consent = false
    WHERE task_key = 'inquiry.summarize' AND requires_cn_consent AND NOT requires_eligibility;
    RAISE EXCEPTION 'route changed to non-compliant' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG002' THEN NULL;
  END;
  RAISE NOTICE 'ok 5b: 每个任务可以按“数据级别 × 同意书 × 资格”各配一条路由，四个维度合起来唯一；RESTRICTED 级别可以配到自托管端点';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM model_endpoint) < 6 OR (SELECT count(*) FROM provider_policy) < 2 OR (SELECT count(*) FROM model_policy) < 6 THEN
    RAISE EXCEPTION 'tenant cannot read model config' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE model_endpoint SET enabled = false;
    RAISE EXCEPTION 'tenant updated endpoint' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO provider_policy (provider, display_name, criteria, rule_version) VALUES ('z','Z', ARRAY['USER_LOCATION'], '1');
    RAISE EXCEPTION 'tenant inserted provider policy' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM model_policy;
    RAISE EXCEPTION 'tenant deleted routes' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5c: 端点、地区政策、路由配置对商户只读';
END $$;

-- ---------- 6. 商户选的模型 ----------
INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id, fallback_endpoint_id, updated_by) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','SITE_WRITING','cccccccc-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000003','aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-0000-0000-0000-000000000001','REPLY_DRAFT','cccccccc-0000-0000-0000-000000000004','cccccccc-0000-0000-0000-000000000003','aaaaaaaa-1111-0000-0000-000000000001');
DO $$ BEGIN
  BEGIN
    INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','SITE_WRITING','cccccccc-0000-0000-0000-000000000003');
    RAISE EXCEPTION 'two choices for one category' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','EVERYTHING','cccccccc-0000-0000-0000-000000000003');
    RAISE EXCEPTION 'unknown task category' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id, fallback_endpoint_id) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','IMAGE','cccccccc-0000-0000-0000-000000000003','cccccccc-0000-0000-0000-000000000003');
    RAISE EXCEPTION 'fallback equals primary' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- A 对 OpenAI 没有资格：主模型、备用模型都选不了 GPT
    INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id, fallback_endpoint_id) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','SITE_CHAT','cccccccc-0000-0000-0000-000000000003','cccccccc-0000-0000-0000-000000000005');
    RAISE EXCEPTION 'chose GPT without eligibility' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG003' THEN NULL;
  END;
  BEGIN
    UPDATE model_choice SET primary_endpoint_id = 'cccccccc-0000-0000-0000-000000000005' WHERE task_category = 'SITE_WRITING';
    RAISE EXCEPTION 'switched to GPT without eligibility' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG003' THEN NULL;
  END;
  BEGIN
    INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id) VALUES
     ('bbbbbbbb-0000-0000-0000-000000000002','SITE_WRITING','cccccccc-0000-0000-0000-000000000003');
    RAISE EXCEPTION 'cross-tenant model_choice insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 6a: 每个任务类别一行、类别取值受约束、备用不能等于主模型；核验通过之前选不了受限类；写不进别的租户';
END $$;

SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM model_choice) <> 0 THEN
    RAISE EXCEPTION 'cross-tenant model_choice visible' USING ERRCODE='T0001'; END IF;
  UPDATE model_choice SET fallback_endpoint_id = NULL;
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant model_choice update' USING ERRCODE='T0001'; END IF;
  BEGIN  -- B 不合资格，选不了 Claude
    INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id) VALUES
     ('bbbbbbbb-0000-0000-0000-000000000002','REPLY_DRAFT','cccccccc-0000-0000-0000-000000000004');
    RAISE EXCEPTION 'ineligible tenant chose Claude' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG003' THEN NULL;
  END;
  INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id) VALUES
   ('bbbbbbbb-0000-0000-0000-000000000002','REPLY_DRAFT','cccccccc-0000-0000-0000-000000000002');
  RAISE NOTICE 'ok 6b: 租户 B 看不到也改不了租户 A 的选择；B 不合资格选不了 Claude，境内模型照常可选';
END $$;
RESET ROLE;

-- ---------- 7. 调用记录的其余约束 ----------
SET ROLE app_platform;
INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key, input_tokens, cached_input_tokens, cost_micros)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','site.write','PUBLIC','v1','OK','req-1#1',1200,800,35);
DO $$ BEGIN
  BEGIN  -- 同一个幂等键重放
    INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','site.write','PUBLIC','v1','OK','req-1#1');
    RAISE EXCEPTION 'replayed model_call recorded twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- 幂等键只在租户内唯一
  INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key)
  VALUES ('bbbbbbbb-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000003','site.write','PUBLIC','v1','OK','req-1#1');
  BEGIN  -- 幂等键必填：没有键的调用记录写不进去
    INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','site.write','PUBLIC','v1','OK');
    RAISE EXCEPTION 'model_call without idempotency key' USING ERRCODE='T0001';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','site.write','PUBLIC','v1','OK','');
    RAISE EXCEPTION 'model_call with empty idempotency key' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key, cost_micros)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','site.write','PUBLIC','v1','OK','req-7a',-1);
    RAISE EXCEPTION 'negative cost' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key, cached_input_tokens)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','site.write','PUBLIC','v1','OK','req-7b',-5);
    RAISE EXCEPTION 'negative cached tokens' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key, media_seconds)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','video.make','PUBLIC','v1','OK','req-7c',-0.5);
    RAISE EXCEPTION 'negative seconds' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','site.write','TOP_SECRET','v1','OK','req-7d');
    RAISE EXCEPTION 'unknown data level' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','site.write','PUBLIC','v1','DONE','req-7e');
    RAISE EXCEPTION 'unknown call status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 7: 调用记录的幂等键必填、在租户内唯一（重放不会记两次）；成本、token、张数、秒数不能为负；数据级别只有四个取值，结果取值受约束';
END $$;

-- ---------- 8. 网关密钥 ----------
INSERT INTO gateway_key (tenant_id, scope, external_key_id, key_enc, allowed_endpoint_keys) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','CN','key-a-cn', '\x0102'::bytea, ARRAY['deepseek-official']),
 ('aaaaaaaa-0000-0000-0000-000000000001','OVERSEAS','key-a-os', '\x0304'::bytea, ARRAY['qwen-intl-sg','claude-haiku']),
 ('bbbbbbbb-0000-0000-0000-000000000002','OVERSEAS','key-b-os', '\x0506'::bytea, ARRAY['qwen-intl-sg']);
DO $$ BEGIN
  BEGIN
    INSERT INTO gateway_key (tenant_id, scope, external_key_id, key_enc) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','CN','key-a-cn-2', '\x00'::bytea);
    RAISE EXCEPTION 'two CN keys for one tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO gateway_key (tenant_id, scope, external_key_id, key_enc) VALUES
     ('bbbbbbbb-0000-0000-0000-000000000002','CN','key-a-cn', '\x00'::bytea);
    RAISE EXCEPTION 'one gateway key mapped to two tenants' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO gateway_key (tenant_id, scope, external_key_id, key_enc) VALUES
     ('bbbbbbbb-0000-0000-0000-000000000002','GLOBAL','key-b-x', '\x00'::bytea);
    RAISE EXCEPTION 'unknown key scope' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 8a: 每个租户境内、境外各一把密钥；网关里的一把密钥只对应一个租户';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM gateway_key) <> 1 OR (SELECT count(*) FROM gateway_key WHERE tenant_id <> 'bbbbbbbb-0000-0000-0000-000000000002') <> 0 THEN
    RAISE EXCEPTION 'gateway_key visibility wrong' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 商户不能自己往密钥上加模型
    UPDATE gateway_key SET allowed_endpoint_keys = array_append(allowed_endpoint_keys, 'claude-haiku');
    RAISE EXCEPTION 'tenant updated gateway key' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO gateway_key (tenant_id, scope, external_key_id, key_enc) VALUES
     ('bbbbbbbb-0000-0000-0000-000000000002','CN','key-b-cn', '\x00'::bytea);
    RAISE EXCEPTION 'tenant inserted gateway key' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 8b: 商户只读得到自己的密钥记录，不能改白名单、不能自己建';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
