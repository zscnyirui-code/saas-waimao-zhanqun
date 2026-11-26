-- =====================================================================
-- 0203_h4_knowledge.sql 的断言：检索片段的租户隔离（全文与向量）、来源外键与同步删除、
-- 平台知识库的约束与可见范围。任何一条不满足都以 SQLSTATE T0001 报错退出。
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
INSERT INTO fact (id, tenant_id, subject_type, attribute_key, value, origin) VALUES
 ('aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','COMPANY','founded_year','{"n":2008}','OWNER_INPUT');
-- 租户 B 自己的片段
INSERT INTO knowledge_chunk (id, tenant_id, source_type, source_id, locale, content, embedding, embedding_model, page_no) VALUES
 ('b4000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','SOURCE_FILE','bbbbbbbb-2222-0000-0000-000000000002','en',
  'solid wood sofa price list confidential', array_fill(0.02, ARRAY[1024])::vector, 'embed-v1', 3);
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';

-- ---------- 1. 片段的来源：由数据库推出并挂外键 ----------
INSERT INTO knowledge_chunk (id, tenant_id, source_type, source_id, locale, content, embedding, embedding_model, page_no) VALUES
 ('a4000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','SOURCE_FILE','aaaaaaaa-2222-0000-0000-000000000001','en',
  'centrifugal pump rated flow 1500 L/min', array_fill(0.01, ARRAY[1024])::vector, 'embed-v1', 2);
-- 写明数据级别的片段：一段公开的保修条款、一条公开的事实
INSERT INTO knowledge_chunk (id, tenant_id, source_type, source_id, locale, content, embedding, embedding_model, page_no, data_level) VALUES
 ('a4000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','SOURCE_FILE','aaaaaaaa-2222-0000-0000-000000000001','en',
  'warranty 24 months', array_fill(0.03, ARRAY[1024])::vector, 'embed-v1', 5, 'PUBLIC'),
 ('a4000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','FACT','aaaaaaaa-5555-0000-0000-000000000001','zh-CN',
  '成立 年份 2008', array_fill(0.05, ARRAY[1024])::vector, 'embed-v1', NULL, 'PUBLIC');
DO $$ BEGIN
  IF (SELECT source_file_id FROM knowledge_chunk WHERE id = 'a4000000-0000-0000-0000-000000000001') <> 'aaaaaaaa-2222-0000-0000-000000000001'
     OR (SELECT fact_id FROM knowledge_chunk WHERE id = 'a4000000-0000-0000-0000-000000000001') IS NOT NULL
     OR (SELECT fact_id FROM knowledge_chunk WHERE id = 'a4000000-0000-0000-0000-000000000003') <> 'aaaaaaaa-5555-0000-0000-000000000001'
     OR (SELECT source_file_id FROM knowledge_chunk WHERE id = 'a4000000-0000-0000-0000-000000000003') IS NOT NULL THEN
    RAISE EXCEPTION 'derived source columns wrong' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 片段的来源不能是别的租户的文件
    INSERT INTO knowledge_chunk (tenant_id, source_type, source_id, locale, content, embedding, embedding_model)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','SOURCE_FILE','bbbbbbbb-2222-0000-0000-000000000002','en','x', array_fill(0.01, ARRAY[1024])::vector, 'embed-v1');
    RAISE EXCEPTION 'chunk references another tenant''s file' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 也不能是不存在的事实
    INSERT INTO knowledge_chunk (tenant_id, source_type, source_id, locale, content, embedding, embedding_model)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','FACT','99999999-0000-0000-0000-000000000009','en','x', array_fill(0.01, ARRAY[1024])::vector, 'embed-v1');
    RAISE EXCEPTION 'chunk references a missing fact' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 来源列不能直接写
    UPDATE knowledge_chunk SET source_file_id = 'bbbbbbbb-2222-0000-0000-000000000002' WHERE id = 'a4000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'derived source column written directly' USING ERRCODE='T0001';
  EXCEPTION WHEN generated_always THEN NULL;
  END;
  BEGIN  -- 改 source_id 指到别的租户的文件：同样被外键拦下
    UPDATE knowledge_chunk SET source_id = 'bbbbbbbb-2222-0000-0000-000000000002' WHERE id = 'a4000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'chunk re-pointed to another tenant''s file' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    UPDATE knowledge_chunk SET page_no = 0 WHERE id = 'a4000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'page_no zero' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1: 片段的来源由数据库推出并挂外键：不能指向别的租户的文件、不存在的事实；来源列不能直接写；页码大于零';
END $$;

-- ---------- 1b. 片段的数据级别 ----------
DO $$ BEGIN
  IF (SELECT data_level FROM knowledge_chunk WHERE id = 'a4000000-0000-0000-0000-000000000001') <> 'INTERNAL' THEN
    RAISE EXCEPTION 'default data_level is not INTERNAL' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO knowledge_chunk (tenant_id, source_type, source_id, locale, content, embedding, embedding_model, data_level)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','SOURCE_FILE','aaaaaaaa-2222-0000-0000-000000000001','en','x', array_fill(0.01, ARRAY[1024])::vector, 'embed-v1','SECRET');
    RAISE EXCEPTION 'unknown chunk data_level' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE knowledge_chunk SET data_level = NULL WHERE id = 'a4000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'chunk data_level set to NULL' USING ERRCODE='T0001';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  -- 买家可触发的调用只取公开片段：内部资料（价格表那一段）不在其中
  IF (SELECT string_agg(right(id::text, 1), '' ORDER BY id) FROM knowledge_chunk WHERE data_level = 'PUBLIC') <> '23' THEN
    RAISE EXCEPTION 'public-only retrieval returned non-public chunks' USING ERRCODE='T0001'; END IF;
  -- 一次检索混了公开与内部的片段时，按最高级别（INTERNAL）路由
  IF (SELECT (array['PUBLIC','INTERNAL','PERSONAL','RESTRICTED'])[max(array_position(array['PUBLIC','INTERNAL','PERSONAL','RESTRICTED'], data_level))]
      FROM knowledge_chunk WHERE id IN ('a4000000-0000-0000-0000-000000000001','a4000000-0000-0000-0000-000000000002')) <> 'INTERNAL' THEN
    RAISE EXCEPTION 'max data level of mixed chunks wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1b: 片段带数据级别，默认 INTERNAL、取值受约束、不能为空；按级别筛得出只含公开内容的上下文';
END $$;

-- ---------- 2. 检索：全文与向量都只看得到本租户 ----------
DO $$
DECLARE
  n int;
BEGIN
  -- 全文：本租户的词查得到，别的租户的词查不到
  IF (SELECT count(*) FROM knowledge_chunk WHERE tsv @@ to_tsquery('simple', 'pump')) <> 1 THEN
    RAISE EXCEPTION 'full-text search missed own chunk' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM knowledge_chunk WHERE tsv @@ to_tsquery('simple', 'sofa | confidential')) <> 0 THEN
    RAISE EXCEPTION 'full-text search leaked another tenant''s chunk' USING ERRCODE='T0001'; END IF;
  -- 向量：拿一个和租户 B 的片段一模一样的向量去找最近邻，结果里也只有本租户的片段
  SELECT count(*) INTO n FROM (
    SELECT tenant_id FROM knowledge_chunk ORDER BY embedding <=> array_fill(0.02, ARRAY[1024])::vector LIMIT 10
  ) hits WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001';
  IF n <> 0 THEN RAISE EXCEPTION 'vector search leaked another tenant''s chunk' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM (SELECT id FROM knowledge_chunk ORDER BY embedding <=> array_fill(0.02, ARRAY[1024])::vector LIMIT 10) hits) <> 3 THEN
    RAISE EXCEPTION 'vector search did not return own chunks' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM knowledge_chunk WHERE id = 'b4000000-0000-0000-0000-000000000001') <> 0 THEN
    RAISE EXCEPTION 'cross-tenant chunk readable by id' USING ERRCODE='T0001'; END IF;
  -- 返回的片段带文件名与页码
  IF (SELECT s.file_name || '#' || k.page_no FROM knowledge_chunk k JOIN source_file s ON s.tenant_id = k.tenant_id AND s.id = k.source_file_id
      WHERE k.id = 'a4000000-0000-0000-0000-000000000001') <> 'catalog.pdf#2' THEN
    RAISE EXCEPTION 'file name and page not available' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2: 用租户 A 的会话，全文检索和向量检索都查不到租户 B 的任何片段；片段带得出文件名与页码';
END $$;

-- ---------- 3. 跨租户写不进；来源删除时片段同步删除 ----------
DO $$ BEGIN
  BEGIN
    INSERT INTO knowledge_chunk (tenant_id, source_type, source_id, locale, content, embedding, embedding_model)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','SOURCE_FILE','bbbbbbbb-2222-0000-0000-000000000002','en','planted', array_fill(0.01, ARRAY[1024])::vector, 'embed-v1');
    RAISE EXCEPTION 'cross-tenant chunk insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE knowledge_chunk SET content = 'tampered' WHERE id = 'b4000000-0000-0000-0000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant chunk update' USING ERRCODE='T0001'; END IF;
  DELETE FROM knowledge_chunk WHERE id = 'b4000000-0000-0000-0000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant chunk delete' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3a: 租户 A 写不进、改不了、删不掉租户 B 的片段';
END $$;
DELETE FROM source_file WHERE id = 'aaaaaaaa-2222-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM knowledge_chunk WHERE source_type = 'SOURCE_FILE') <> 0 OR (SELECT count(*) FROM knowledge_chunk) <> 1 THEN
    RAISE EXCEPTION 'chunks survived their source file' USING ERRCODE='T0001'; END IF;
END $$;
DELETE FROM fact WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM knowledge_chunk) <> 0 THEN
    RAISE EXCEPTION 'chunks survived their fact' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3b: 删除文件、删除事实时，它们的片段同步删除';
END $$;
RESET ROLE;
SET ROLE app_platform;
DO $$ BEGIN
  IF (SELECT count(*) FROM knowledge_chunk WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 1 THEN
    RAISE EXCEPTION 'tenant B chunk affected by tenant A deletes' USING ERRCODE='T0001'; END IF;
END $$;

-- ---------- 4. 平台知识库 ----------
INSERT INTO platform_knowledge (id, kind, entry_key, locale, title, content, source_ref, source_updated_on, review_due_on) VALUES
 ('d4000000-0000-0000-0000-000000000001','CERT_RULE','ce/lvd','zh-CN','CE 低电压指令','适用范围……','https://eur-lex.example/lvd','2026-06-01','2027-06-01'),
 ('d4000000-0000-0000-0000-000000000002','CERT_RULE','ce/lvd','en','CE Low Voltage Directive','scope ...','https://eur-lex.example/lvd','2026-06-01','2027-06-01'),
 ('d4000000-0000-0000-0000-000000000003','SOCIAL_POLICY','tiktok/branded-content','en','TikTok branded content policy','disclosure required ...','https://tiktok.example/policy','2025-01-01','2025-07-01'),
 ('d4000000-0000-0000-0000-000000000004','HELP_DOC','wallet/topup','zh-CN','怎么充值','进入 钱包 页面……','docs/help/wallet.md','2026-11-01','2027-11-01');
DO $$ BEGIN
  BEGIN
    INSERT INTO platform_knowledge (kind, entry_key, locale, title, content, source_ref, source_updated_on, review_due_on)
    VALUES ('CERT_RULE','ce/lvd','en','dup','dup','x','2026-06-01','2027-06-01');
    RAISE EXCEPTION 'duplicate knowledge entry' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO platform_knowledge (kind, entry_key, locale, title, content, source_ref, source_updated_on, review_due_on)
    VALUES ('RUMOUR','x','en','t','c','x','2026-06-01','2027-06-01');
    RAISE EXCEPTION 'unknown knowledge kind' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO platform_knowledge (kind, entry_key, locale, title, content, source_ref, source_updated_on, review_due_on)
    VALUES ('HELP_DOC','x','fr','t','c','x','2026-06-01','2027-06-01');
    RAISE EXCEPTION 'unknown admin locale' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 条目必须带出处
    INSERT INTO platform_knowledge (kind, entry_key, locale, title, content, source_updated_on, review_due_on)
    VALUES ('HELP_DOC','x','en','t','c','2026-06-01','2027-06-01');
    RAISE EXCEPTION 'knowledge entry without source' USING ERRCODE='T0001';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO platform_knowledge (kind, entry_key, locale, title, content, source_ref, source_updated_on, review_due_on)
    VALUES ('HELP_DOC','x','en','t','c','x','2026-06-01','2026-01-01');
    RAISE EXCEPTION 'review date before source date' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 向量与模型版本要么都有，要么都没有
    UPDATE platform_knowledge SET embedding = array_fill(0.01, ARRAY[1024])::vector WHERE id = 'd4000000-0000-0000-0000-000000000004';
    RAISE EXCEPTION 'embedding without model' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE platform_knowledge SET embedding = array_fill(0.01, ARRAY[1024])::vector, embedding_model = 'embed-v1'
  WHERE id = 'd4000000-0000-0000-0000-000000000004';
  -- 过期条目查得出来（告警用）
  IF (SELECT string_agg(entry_key, ',') FROM platform_knowledge WHERE enabled AND review_due_on < current_date) <> 'tiktok/branded-content' THEN
    RAISE EXCEPTION 'stale entries not found' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4a: 平台知识条目按“类别 + 键 + 语言”唯一；类别、语言受约束；必须带出处与日期；向量与模型版本成对；过期条目查得出来';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM platform_knowledge) <> 4 THEN
    RAISE EXCEPTION 'tenant cannot read platform knowledge' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM platform_knowledge WHERE tsv @@ to_tsquery('simple', 'disclosure')) <> 1 THEN
    RAISE EXCEPTION 'platform knowledge full-text search failed' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE platform_knowledge SET content = 'tampered';
    RAISE EXCEPTION 'tenant updated platform knowledge' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO platform_knowledge (kind, entry_key, locale, title, content, source_ref, source_updated_on, review_due_on)
    VALUES ('HELP_DOC','planted','en','t','c','x','2026-06-01','2027-06-01');
    RAISE EXCEPTION 'tenant inserted platform knowledge' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM platform_knowledge;
    RAISE EXCEPTION 'tenant deleted platform knowledge' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4b: 平台知识库对商户只读';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
