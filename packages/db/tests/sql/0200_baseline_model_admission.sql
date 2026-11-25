-- 从基线断言里拆出来的第 9 项：模型准入。
-- 决策 4、29 已改为双路由：H 域的迁移去掉“供应商不得为 Anthropic、OpenAI”的约束、加上限制类别与资格核验时，同步改写本文件的断言。

-- =====================================================================
-- 租户隔离与关键约束的自动化测试
-- 运行：psql -v ON_ERROR_STOP=1 -f 0001_init.sql -f 0002_rls.sql -f tests/rls_and_constraints_test.sql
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
INSERT INTO source_file (id, tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key) VALUES
 ('aaaaaaaa-2222-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','PDF','catalog.pdf','application/pdf',1000, repeat('a',64),'t/a/catalog.pdf'),
 ('bbbbbbbb-2222-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','PDF','catalog.pdf','application/pdf',1000, repeat('b',64),'t/b/catalog.pdf');
INSERT INTO site (id, tenant_id) VALUES
 ('aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001'),
 ('bbbbbbbb-3333-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002');
INSERT INTO site_spec_version (id, tenant_id, site_id, version, schema_version, spec, author_type, status) VALUES
 ('aaaaaaaa-4444-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001',1,'1.0','{}','AI','DRAFT');
INSERT INTO inquiry (tenant_id, channel, message, buyer_email) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','Need 200 pumps','buyer1@example.com'),
 ('bbbbbbbb-0000-0000-0000-000000000002','WEB_FORM','Need 50 sofas','buyer2@example.com');
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region, allows_personal_data) VALUES
 ('cccccccc-0000-0000-0000-000000000001','selfhost-sg','self-hosted','qwen-open-weights','https://llm.internal/v1','SELF_HOSTED','SG',true),
 ('cccccccc-0000-0000-0000-000000000002','deepseek-official','deepseek','deepseek-v4-flash','https://api.deepseek.com','VENDOR','CN',false);
RESET ROLE;

-- ---------- 9. 模型准入：生产不接 Claude / GPT；个人信息不发往中国境内端点 ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region)
    VALUES ('x','anthropic','claude','https://api.anthropic.com','VENDOR','US');
    RAISE EXCEPTION 'anthropic endpoint allowed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 9a: 生产端点不能是 Anthropic / OpenAI';
  END;
  BEGIN
    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data)
    VALUES ('y','deepseek','deepseek-v4-flash','https://api.deepseek.com','VENDOR','CN',true);
    RAISE EXCEPTION 'CN endpoint marked PII-capable' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 9b: 中国境内端点不能标为可处理个人信息';
  END;
  BEGIN
    INSERT INTO model_policy (task_key, data_level, primary_endpoint_id, max_output_tokens, timeout_ms)
    VALUES ('inquiry.summarize','PERSONAL','cccccccc-0000-0000-0000-000000000002',800,30000);
    RAISE EXCEPTION 'PII task routed to non-PII endpoint' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 9c: 含个人信息的任务不能路由到不允许个人信息的端点';
  END;
END $$;
INSERT INTO model_policy (task_key, data_level, primary_endpoint_id, fallback_endpoint_id, max_output_tokens, timeout_ms)
VALUES ('inquiry.summarize','PERSONAL','cccccccc-0000-0000-0000-000000000001',NULL,800,30000),
       ('product.rewrite','PUBLIC','cccccccc-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000001',1500,60000);
DO $$ BEGIN RAISE NOTICE 'ok 9d: 合规的准入配置可以写入'; END $$;
RESET ROLE;


DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
