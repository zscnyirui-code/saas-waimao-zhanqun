-- =====================================================================
-- 租户隔离与关键约束的自动化测试
-- 运行：psql -v ON_ERROR_STOP=1 -f 0001_init.sql -f 0002_rls.sql -f tests/rls_and_constraints_test.sql
-- 任何一条失败都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
\set QUIET on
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

-- ---------- 1. 租户隔离：只看得见自己的数据 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM inquiry) <> 1 THEN RAISE EXCEPTION 'inquiry visible count wrong' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM tenant)  <> 1 THEN RAISE EXCEPTION 'tenant visible count wrong'  USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM inquiry WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 0 THEN
    RAISE EXCEPTION 'cross-tenant read' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM user_account) <> 1 THEN RAISE EXCEPTION 'user_account leak' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1: 只能读到本租户的询盘、租户、成员';
END $$;

-- ---------- 2. 不能写入别的租户 ----------
DO $$ BEGIN
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, message) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','WEB_FORM','x');
    RAISE EXCEPTION 'cross-tenant insert allowed' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2: 写入其他租户被行级安全拒绝';
  END;
END $$;

-- ---------- 3. 没设置租户时什么都看不到 ----------
RESET app.tenant_id;
DO $$ BEGIN
  IF (SELECT count(*) FROM inquiry) <> 0 THEN RAISE EXCEPTION 'visible without tenant' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3: 未设置租户时读不到任何数据';
END $$;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';

-- ---------- 4. 审计日志只增不改；商户不能改订阅 ----------
INSERT INTO audit_log (tenant_id, actor_type, action, target_type) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','USER','test.write','test');
DO $$ BEGIN
  BEGIN
    UPDATE audit_log SET action = 'tampered';
    RAISE EXCEPTION 'audit_log update allowed' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 4a: 审计日志不可修改';
  END;
  BEGIN
    INSERT INTO subscription (tenant_id, plan, status, billing_entity, currency, annual_fee_minor, period_start, period_end)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','pro','ACTIVE','MY','MYR',1,'2026-01-01','2027-01-01');
    RAISE EXCEPTION 'tenant wrote subscription' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 4b: 商户不能自己写订阅';
  END;
END $$;

-- ---------- 5. 事实账本规则 ----------
DO $$ BEGIN
  BEGIN  -- 抽取的事实必须有出处
    INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','founded_year','{"n":2008}','EXTRACTED');
    RAISE EXCEPTION 'extracted fact without source' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 5a: 没有出处的抽取事实被拒绝';
  END;
  BEGIN  -- 不能引用别的租户的源文件
    INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, source_file_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','founded_year','{"n":2008}','EXTRACTED',
            'bbbbbbbb-2222-0000-0000-000000000002');
    RAISE EXCEPTION 'cross-tenant source reference' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'ok 5b: 跨租户引用源文件被外键拒绝';
  END;
  BEGIN  -- 已确认必须有确认人
    INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','founded_year','{"n":2008}','OWNER_INPUT','CONFIRMED');
    RAISE EXCEPTION 'confirmed without confirmer' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 5c: 没有确认人的“已确认”被拒绝';
  END;
END $$;
INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, source_file_id, source_page, status, confirmed_by, confirmed_at)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','founded_year','{"n":2008}','EXTRACTED',
        'aaaaaaaa-2222-0000-0000-000000000001',2,'CONFIRMED','aaaaaaaa-1111-0000-0000-000000000001',now());
DO $$ BEGIN
  BEGIN  -- 同一属性只能有一个已确认值
    INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','founded_year','{"n":2010}','OWNER_INPUT','CONFIRMED',
            'aaaaaaaa-1111-0000-0000-000000000001',now());
    RAISE EXCEPTION 'two confirmed values' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 5d: 同一属性不能有两个已确认值';
  END;
END $$;

-- ---------- 6. 素材：AI 生成的不能充当实拍或证书 ----------
DO $$ BEGIN
  BEGIN
    INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, ai_model, is_factual_depiction)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','IMAGE','AI_GENERATED','k','image/png',1,repeat('c',64),'img-model',true);
    RAISE EXCEPTION 'AI image marked as factual' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 6: AI 生成图片不能标为实拍或证书';
  END;
END $$;

-- ---------- 7. 发布只能引用已批准的 SiteSpec ----------
DO $$ BEGIN
  BEGIN
    INSERT INTO site_release (tenant_id, site_id, spec_version_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-4444-0000-0000-000000000001');
    RAISE EXCEPTION 'release from draft spec' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 7: 草稿版本不能发布';
  END;
END $$;
UPDATE site_spec_version SET status = 'APPROVED' WHERE id = 'aaaaaaaa-4444-0000-0000-000000000001';
INSERT INTO site_release (tenant_id, site_id, spec_version_id)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-4444-0000-0000-000000000001');
DO $$ BEGIN RAISE NOTICE 'ok 7b: 已批准版本可以创建发布'; END $$;

-- ---------- 8. 站点语言、营销发信子域 ----------
DO $$ BEGIN
  BEGIN
    UPDATE site SET locales = ARRAY['en','vi','ms'] WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'three locales allowed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 8: 首期站点最多 2 种语言';
  END;
END $$;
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
