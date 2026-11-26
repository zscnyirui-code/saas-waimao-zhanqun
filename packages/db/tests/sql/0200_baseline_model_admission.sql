-- 从基线断言里拆出来的第 9 项：模型准入。按方案 V4.4 的双路由（决策 4、29、63）重写。
-- 原来的四条断言是按 V2.4 写的（生产不接 Claude、GPT；个人信息不发往中国境内端点）。
-- 现在的规则（共用规范第 2 节、H1-10、H1-11）：
--   9a 原“生产端点不能是 Anthropic / OpenAI”
--      → 这两家可以登记，但必须先登记地区政策，登记后是受限类，只给资格为 ELIGIBLE 的商户
--   9b 原“中国境内端点不能标为可处理个人信息”
--      → 境内端点可以处理脱敏后的个人数据，前提是租户有覆盖它的有效同意书
--   9c “含个人信息的任务不能路由到不允许个人信息的端点”——保留
--   9d “合规的准入配置可以写入”——保留，按新规则配
-- 更细的逐条证明在 0200_h1_model_routing.sql。

-- =====================================================================
-- 租户隔离与关键约束的自动化测试
-- 任何一条失败都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','pump-vn','Pump VN Co., Ltd.','越南水泵厂','VN','machinery','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','furniture-my','Furniture MY Sdn Bhd','马来西亚家具厂','MY','furniture','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@pump.example','A 老板'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@furniture.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
-- 基线种子里的两个端点，写法和基线断言脚本一样（不填限制类别，由数据库推出）
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region, allows_personal_data) VALUES
 ('cccccccc-0000-0000-0000-000000000001','selfhost-sg','self-hosted','qwen-open-weights','https://llm.internal/v1','SELF_HOSTED','SG',true),
 ('cccccccc-0000-0000-0000-000000000002','deepseek-official','deepseek','deepseek-v4-flash','https://api.deepseek.com','VENDOR','CN',false);
RESET ROLE;

-- ---------- 9a. Anthropic / OpenAI：不再一刀切禁止，改成“受限类 + 资格核验” ----------
SET ROLE app_platform;
DO $$ BEGIN
  IF (SELECT restriction_class FROM model_endpoint WHERE key = 'selfhost-sg') <> 'OPEN'
     OR (SELECT restriction_class FROM model_endpoint WHERE key = 'deepseek-official') <> 'CN_HOSTED' THEN
    RAISE EXCEPTION 'baseline endpoints classified wrong' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region)
    VALUES ('x','anthropic','claude','https://api.anthropic.com','VENDOR','US');
    RAISE EXCEPTION 'anthropic endpoint allowed without provider policy' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 9a-1: 没登记地区政策之前，Anthropic / OpenAI 的端点登记不了';
END $$;

INSERT INTO provider_policy (provider, display_name, criteria, supported_countries, rule_version) VALUES
 ('anthropic','Anthropic', ARRAY['USER_LOCATION','ENTITY_LOCATION','OWNERSHIP_CONTROL'], ARRAY['VN','MY','SG'], '2026-11');
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region, allows_personal_data) VALUES
 ('cccccccc-0000-0000-0000-000000000004','claude-haiku','anthropic','claude-haiku-5.5','https://api.anthropic.com','VENDOR','US',true);
DO $$ BEGIN
  IF (SELECT restriction_class FROM model_endpoint WHERE key = 'claude-haiku') <> 'RESTRICTED_VENDOR' THEN
    RAISE EXCEPTION 'anthropic endpoint is not RESTRICTED_VENDOR' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 没核验的商户用不了
    INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000004','site.write','PUBLIC','v1','OK','9a-2#1');
    RAISE EXCEPTION 'unverified tenant reached Claude' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG003' THEN NULL;
  END;
  RAISE NOTICE 'ok 9a-2: 登记政策后端点自动归入受限类；没核验的商户，调用记不到它上面';
END $$;
INSERT INTO tenant_ai_eligibility (tenant_id, provider, status, basis, evidence, rule_version, decided_at, review_due_on) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','anthropic','ELIGIBLE','所有者与实际控制人常住越南，主体在越南注册',
  '[{"type":"KYB_CASE","id":"99999999-0000-0000-0000-000000000001"}]','2026-11',now(),current_date + 365);
INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000004','site.write','PUBLIC','v1','OK','9a-3#1');
DO $$ BEGIN
  BEGIN  -- 租户 A 合资格，不等于租户 B 合资格
    INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000004','site.write','PUBLIC','v1','OK','9a-3#2');
    RAISE EXCEPTION 'another tenant reached Claude' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG003' THEN NULL;
  END;
  RAISE NOTICE 'ok 9a-3: 核验合资格的商户可以用受限类端点，别的商户照样不行';
END $$;

-- ---------- 9b. 境内端点与个人数据：看同意书，不再看端点上的一个开关 ----------
DO $$ BEGIN
  BEGIN
    INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000002','inquiry.summarize','PERSONAL','v1','OK','9b-1#1');
    RAISE EXCEPTION 'personal data reached CN endpoint without consent' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG002' THEN NULL;
  END;
  BEGIN
    INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000002','kyb.ocr','RESTRICTED','v1','OK','9b-1#2');
    RAISE EXCEPTION 'restricted data reached a third-party endpoint' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE 'MG001' THEN NULL;
  END;
  RAISE NOTICE 'ok 9b-1: 没有同意书，个人数据记不到境内端点上；RESTRICTED 数据记不到任何第三方端点上';
END $$;
INSERT INTO cn_processing_consent (tenant_id, doc_version, data_levels, providers, signed_by) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','v1', ARRAY['INTERNAL','PERSONAL'], ARRAY['deepseek'], 'aaaaaaaa-1111-0000-0000-000000000001');
INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000002','inquiry.summarize','PERSONAL','v1','OK','9b-2#1');
-- 原来这一步会被 CHECK 拒绝：现在境内端点可以标为“条款允许处理个人数据”
UPDATE model_endpoint SET allows_personal_data = true WHERE key = 'deepseek-official';
DO $$ BEGIN RAISE NOTICE 'ok 9b-2: 签了同意书之后，脱敏后的个人数据可以交给境内端点处理'; END $$;

-- ---------- 9c. 含个人信息的任务不能路由到不允许个人信息的端点（基线规则，保留） ----------
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region, allows_personal_data) VALUES
 ('cccccccc-0000-0000-0000-000000000003','no-pii-sg','some-vendor','some-model','https://x.example/v1','VENDOR','SG',false);
DO $$ BEGIN
  BEGIN
    INSERT INTO model_policy (task_key, data_level, primary_endpoint_id, max_output_tokens, timeout_ms)
    VALUES ('inquiry.summarize','PERSONAL','cccccccc-0000-0000-0000-000000000003',800,30000);
    RAISE EXCEPTION 'PII task routed to non-PII endpoint' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 9c: 含个人信息的任务不能路由到不允许个人信息的端点';
  END;
END $$;

-- ---------- 9d. 合规的准入配置可以写入 ----------
INSERT INTO model_policy (task_key, data_level, primary_endpoint_id, fallback_endpoint_id, max_output_tokens, timeout_ms, requires_cn_consent, requires_eligibility)
VALUES ('inquiry.summarize','PERSONAL','cccccccc-0000-0000-0000-000000000001',NULL,800,30000,false,false),
       ('inquiry.summarize','PERSONAL','cccccccc-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000001',800,30000,true,false),
       ('inquiry.summarize','PERSONAL','cccccccc-0000-0000-0000-000000000004','cccccccc-0000-0000-0000-000000000001',800,30000,false,true),
       ('product.rewrite','PUBLIC','cccccccc-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000001',1500,60000,false,false),
       ('kyb.ocr','RESTRICTED','cccccccc-0000-0000-0000-000000000001',NULL,800,30000,false,false);
DO $$ BEGIN RAISE NOTICE 'ok 9d: 合规的准入配置可以写入（底线路由、有同意书的路由、合资格的路由、公开内容走境内、高敏走自托管）'; END $$;
RESET ROLE;


DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
