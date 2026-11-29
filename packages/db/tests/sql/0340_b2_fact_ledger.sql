-- =====================================================================
-- 0340_b2_fact_ledger.sql 的断言：事实值必须带类型标签、来源与主体的取值、主体外键、风险等级下限、
-- 只有人能确认（模型与工作流不能）、高风险要有通过一致性检查的证据、已确认的冻结与状态流转、
-- 证书与证书类事实（持证人与授权书、有效期截断与同步提前）、原文件删除联动、使用追踪、跨租户隔离。
-- 任何一条不满足都以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-vn','Lamp VN Co., Ltd.','越南灯具厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-my','Kettle MY Sdn Bhd','马来西亚水壶厂','MY','small_appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','A 老板'),
 ('aaaaaaaa-1111-0000-0000-000000000002','sales@lamp.example','A 业务'),
 ('aaaaaaaa-1111-0000-0000-000000000003','admin@lamp.example','A 管理员'),
 ('bbbbbbbb-1111-0000-0000-000000000001','boss@kettle.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002','SALES'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','ADMIN'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000001','OWNER');
-- 行业包：租户 A 锁定在 lighting 1.0
INSERT INTO industry_pack (id, code, names) VALUES ('e3400000-0000-0000-0000-000000000001','fixture_lighting','{"zh-CN":"灯饰","en":"Lighting"}');
INSERT INTO pack_version (id, pack_id, version) VALUES ('e3410000-0000-0000-0000-000000000001','e3400000-0000-0000-0000-000000000001','1.0');
INSERT INTO pack_category (id, pack_version_id, code, names, risk_flags) VALUES
 ('e3420000-0000-0000-0000-000000000001','e3410000-0000-0000-0000-000000000001','solar','{"zh-CN":"太阳能","en":"Solar"}','{LITHIUM_BATTERY}');
INSERT INTO attribute_def (pack_version_id, key, layer, subject_types, value_type, unit, risk_level, names) VALUES
 ('e3410000-0000-0000-0000-000000000001','founded_year','COMMON','{COMPANY}','number',NULL,'HIGH','{"zh-CN":"成立年份","en":"Year founded"}'),
 ('e3410000-0000-0000-0000-000000000001','power_w','COMMON','{PRODUCT,VARIANT}','number','W','MEDIUM','{"zh-CN":"功率","en":"Power"}'),
 ('e3410000-0000-0000-0000-000000000001','color','COMMON','{PRODUCT,VARIANT}','text',NULL,'LOW','{"zh-CN":"颜色","en":"Color"}');
INSERT INTO claim_rule (pack_version_id, rule_key, kind, pack_category_id, attribute_key, message) VALUES
 ('e3410000-0000-0000-0000-000000000001','solar.battery','RISK_ESCALATION','e3420000-0000-0000-0000-000000000001','battery_capacity',
  '{"zh-CN":"带锂电池的产品，电池参数按高风险","en":"Battery claims are high risk"}');
UPDATE pack_version SET status = 'PUBLISHED', published_at = now(), changelog = '{"zh-CN":"首版","en":"Initial"}'
WHERE id = 'e3410000-0000-0000-0000-000000000001';
UPDATE tenant SET industry_pack = 'fixture_lighting', industry_pack_version = '1.0' WHERE id = 'aaaaaaaa-0000-0000-0000-000000000001';
INSERT INTO custom_attribute_def (tenant_id, key, names, value_type, risk_level) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','x_lumen_maintenance','{"zh-CN":"光通维持率"}','number','HIGH');
-- 产品：A 的太阳能灯在“太阳能”品类下
INSERT INTO product_category (id, tenant_id, name_zh, slug, pack_category_code) VALUES
 ('a34c0000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','太阳能灯','solar','solar'),
 ('a34c0000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','面板灯','panel',NULL);
INSERT INTO product (id, tenant_id, category_id, name_zh, slug, model_no) VALUES
 ('a34d0000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a34c0000-0000-0000-0000-000000000001','太阳能路灯','solar-street','SL-100'),
 ('a34d0000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','a34c0000-0000-0000-0000-000000000002','面板灯','panel','PL-600'),
 ('b34d0000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002',NULL,'电水壶','kettle','KT-17');
INSERT INTO product_variant (id, tenant_id, product_id, model_no) VALUES
 ('a34e0000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a34d0000-0000-0000-0000-000000000001','SL-100-60W');
INSERT INTO source_file (id, tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key) VALUES
 ('a34f0000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','PDF','catalog.pdf','application/pdf',1000, repeat('1',64),'a/catalog.pdf'),
 ('a34f0000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','PDF','registration.pdf','application/pdf',1000, repeat('2',64),'a/reg.pdf'),
 ('a34f0000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','PDF','ce.pdf','application/pdf',1000, repeat('3',64),'a/ce.pdf'),
 ('a34f0000-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','PDF','authorization.pdf','application/pdf',1000, repeat('4',64),'a/auth.pdf'),
 ('a34f0000-0000-0000-0000-000000000005','aaaaaaaa-0000-0000-0000-000000000001','PDF','report.pdf','application/pdf',1000, repeat('5',64),'a/report.pdf'),
 ('b34f0000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','PDF','b.pdf','application/pdf',1000, repeat('6',64),'b/b.pdf');
INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, ai_model) VALUES
 ('a34a0000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','IMAGE','UPLOADED','a/ce.jpg','image/jpeg',100, repeat('7',64), NULL),
 ('a34a0000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','IMAGE','AI_GENERATED','a/fake.png','image/png',100, repeat('8',64), 'img-model');
-- 租户 B：一张证书、一条事实、一份证据
INSERT INTO certificate (id, tenant_id, scheme_code, cert_number, holder_name, holder_is_self, valid_until) VALUES
 ('b3500000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','CB','CB-B-1','Kettle MY Sdn Bhd',true, current_date + 300);
INSERT INTO fact (id, tenant_id, subject_type, subject_id, attribute_key, value, origin) VALUES
 ('b3600000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','PRODUCT','b34d0000-0000-0000-0000-000000000001','capacity_l','{"t":"number","n":1.7,"unit":"L"}','OWNER_INPUT');
INSERT INTO fact_evidence (id, tenant_id, fact_id, kind, source_file_id) VALUES
 ('b3700000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','b3600000-0000-0000-0000-000000000001','TEST_REPORT','b34f0000-0000-0000-0000-000000000001');
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';

-- ---------- 1. 事实值必须带类型标签，形状与 core 一致 ----------
INSERT INTO fact (id, tenant_id, subject_type, subject_id, attribute_key, value, origin) VALUES
 ('a3600000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a34d0000-0000-0000-0000-000000000002','power_w','{"t":"number","n":36,"unit":"W"}','OWNER_INPUT');
-- 基线的无标签写法：写入时补上标签
INSERT INTO fact (id, tenant_id, subject_type, attribute_key, value, origin) VALUES
 ('a3600000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','COMPANY','main_markets','{"list":["EU","US"]}','OWNER_INPUT'),
 ('a3600000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','COMPANY','employees','{"n":120}','OWNER_INPUT');
DO $$
DECLARE
  bad jsonb;
BEGIN
  IF (SELECT value FROM fact WHERE id = 'a3600000-0000-0000-0000-000000000002') <> '{"t":"list","items":["EU","US"]}'::jsonb
     OR (SELECT value FROM fact WHERE id = 'a3600000-0000-0000-0000-000000000003') <> '{"t":"number","n":120}'::jsonb THEN
    RAISE EXCEPTION 'legacy values not upgraded' USING ERRCODE='T0001'; END IF;
  FOREACH bad IN ARRAY ARRAY[
    '{"t":"number","n":"36"}', '{"t":"color","v":1}', '{"t":"text","text":"x","extra":1}', '{"t":"text","text":""}',
    '{"t":"range"}', '{"t":"range","min":5,"max":1}', '{"t":"date","date":"2026-02-30"}', '{"t":"date","date":"26-1-1"}',
    '{"foo":1}', '[]', '"36W"', '{"t":"list","items":[]}', '{"t":"list","items":[{"a":1}]}', '{"t":"enum","code":"Warm White"}',
    '{"t":"boolean","b":"yes"}', '{"t":"number","n":1,"unit":""}', '{"t":1,"n":1}',
    -- 只有类型标签、缺了值本身
    '{"t":"text"}', '{"t":"number"}', '{"t":"enum"}', '{"t":"date"}', '{"t":"boolean"}', '{"t":"list"}', '{"t":"number","unit":"W"}']::jsonb[]
  LOOP
    BEGIN
      INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin)
      VALUES ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','probe', bad,'OWNER_INPUT');
      RAISE EXCEPTION 'bad fact value accepted: %', bad USING ERRCODE='T0001';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  -- 合格的各类值
  INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin) VALUES
   ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','probe_text','{"t":"text","text":"Since 2008","lang":"en"}','OWNER_INPUT'),
   ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','probe_range','{"t":"range","min":3,"unit":"days"}','OWNER_INPUT'),
   ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','probe_enum','{"t":"enum","code":"oem"}','OWNER_INPUT'),
   ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','probe_date','{"t":"date","date":"2024-02-29"}','OWNER_INPUT'),
   ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','probe_bool','{"t":"boolean","b":true}','OWNER_INPUT'),
   ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','probe_list','{"t":"list","items":["CE",2]}','OWNER_INPUT');
  RAISE NOTICE 'ok 1: 事实值必须带类型标签且形状与 core 的 factValueSchema 一致（多余的键、空文本、颠倒的范围、不存在的日期都被拒）；基线的无标签写法写入时补上标签';
END $$;

-- ---------- 2. 来源、主体与主体外键 ----------
DO $$ BEGIN
  BEGIN  -- 旧来源已并入 OWNER_INPUT
    INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','x1','{"t":"number","n":1}','CONSULTANT_INPUT');
    RAISE EXCEPTION 'consultant origin accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 导入的事实必须关联原文件
    INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','x1','{"t":"number","n":1}','IMPORTED');
    RAISE EXCEPTION 'imported fact without source' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 换算来的要写依据
    INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a34d0000-0000-0000-0000-000000000002','efficacy_lm_w','{"t":"number","n":110}','DERIVED');
    RAISE EXCEPTION 'derived fact without derivation' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, derivation)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a34d0000-0000-0000-0000-000000000002','efficacy_lm_w','{"t":"number","n":110,"unit":"lm/W"}','DERIVED',
          '{"from":["a3600000-0000-0000-0000-000000000001"],"rule":"luminous_flux / power"}');
  INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, source_file_id, source_page)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','VARIANT','a34e0000-0000-0000-0000-000000000001','power_w','{"t":"number","n":60,"unit":"W"}','IMPORTED','a34f0000-0000-0000-0000-000000000001',3);
  INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','BRAND','aaaaaaaa-0000-0000-0000-000000000001','brand_story','{"t":"text","text":"Lighting since 2008"}','OWNER_INPUT');
  BEGIN
    INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','SUPPLIER','a34d0000-0000-0000-0000-000000000002','x1','{"t":"number","n":1}','OWNER_INPUT');
    RAISE EXCEPTION 'unknown subject type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 主体是别的租户的产品
    INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','b34d0000-0000-0000-0000-000000000001','power_w','{"t":"number","n":1}','OWNER_INPUT');
    RAISE EXCEPTION 'fact about another tenant''s product' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 主体不存在
    INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','VARIANT','a34e0000-0000-0000-0000-0000000000ff','power_w','{"t":"number","n":1}','OWNER_INPUT');
    RAISE EXCEPTION 'fact about a missing variant' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 由主体推出的外键列不能直接写
    UPDATE fact SET product_id = 'a34d0000-0000-0000-0000-000000000001' WHERE id = 'a3600000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'generated subject column written' USING ERRCODE='T0001';
  EXCEPTION WHEN generated_always THEN NULL;
  END;
  RAISE NOTICE 'ok 2: 来源取 core 的四种（旧的顾问来源不再收）；导入要原文件、换算要依据；主体加了品牌与变体；产品、变体、证书主体挂外键（不跨租户、必须存在）';
END $$;

-- ---------- 3. 风险等级的下限 ----------
INSERT INTO fact (id, tenant_id, subject_type, subject_id, attribute_key, value, origin, risk_level) VALUES
 ('a3600000-0000-0000-0000-000000000010','aaaaaaaa-0000-0000-0000-000000000001','COMPANY',NULL,'founded_year','{"t":"number","n":2008}','OWNER_INPUT','LOW'),
 ('a3600000-0000-0000-0000-000000000011','aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a34d0000-0000-0000-0000-000000000002','color','{"t":"text","text":"white"}','OWNER_INPUT','LOW'),
 ('a3600000-0000-0000-0000-000000000012','aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a34d0000-0000-0000-0000-000000000001','power_w','{"t":"number","n":100,"unit":"W"}','OWNER_INPUT','LOW'),
 ('a3600000-0000-0000-0000-000000000013','aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a34d0000-0000-0000-0000-000000000002','x_lumen_maintenance','{"t":"number","n":95,"unit":"%"}','OWNER_INPUT','LOW'),
 ('a3600000-0000-0000-0000-000000000014','aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a34d0000-0000-0000-0000-000000000001','battery_capacity','{"t":"number","n":20,"unit":"Ah"}','OWNER_INPUT','LOW'),
 ('a3600000-0000-0000-0000-000000000015','aaaaaaaa-0000-0000-0000-000000000001','VARIANT','a34e0000-0000-0000-0000-000000000001','battery_capacity','{"t":"number","n":30,"unit":"Ah"}','OWNER_INPUT','LOW'),
 ('a3600000-0000-0000-0000-000000000016','aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a34d0000-0000-0000-0000-000000000002','battery_capacity','{"t":"number","n":2,"unit":"Ah"}','OWNER_INPUT','LOW'),
 ('a3600000-0000-0000-0000-000000000017','aaaaaaaa-0000-0000-0000-000000000001','CASE','a34d0000-0000-0000-0000-0000000000ca','client_name','{"t":"text","text":"Metro Hotel"}','OWNER_INPUT','LOW');
DO $$ BEGIN
  IF (SELECT string_agg(right(id::text, 2) || ':' || risk_level, ',' ORDER BY id) FROM fact
      WHERE id BETWEEN 'a3600000-0000-0000-0000-000000000010' AND 'a3600000-0000-0000-0000-000000000017')
     <> '10:HIGH,11:LOW,12:MEDIUM,13:HIGH,14:HIGH,15:HIGH,16:LOW,17:HIGH' THEN
    RAISE EXCEPTION 'risk floor wrong: %', (SELECT string_agg(right(id::text, 2) || ':' || risk_level, ',' ORDER BY id) FROM fact
      WHERE id BETWEEN 'a3600000-0000-0000-0000-000000000010' AND 'a3600000-0000-0000-0000-000000000017') USING ERRCODE='T0001'; END IF;
  -- 候选事实改了属性键，下限跟着重算
  UPDATE fact SET attribute_key = 'founded_year', subject_type = 'COMPANY', subject_id = NULL WHERE id = 'a3600000-0000-0000-0000-000000000011';
  IF (SELECT risk_level FROM fact WHERE id = 'a3600000-0000-0000-0000-000000000011') <> 'HIGH' THEN
    RAISE EXCEPTION 'risk floor not reapplied on draft update' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE fact SET risk_level = 'CRITICAL' WHERE id = 'a3600000-0000-0000-0000-000000000012';
    RAISE EXCEPTION 'unknown risk level accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  DELETE FROM fact WHERE id = 'a3600000-0000-0000-0000-000000000011';
  RAISE NOTICE 'ok 3: 风险等级取行业包属性（成立年份高、功率中）、自定义属性、品类升级规则（太阳能品类的电池参数，变体随产品）为下限，证书与客户案例一律高；写低了会被抬上来';
END $$;

-- ---------- 4. 只有人能确认：模型与工作流不能，别人替你也不能 ----------
-- 没有登录用户的流程（工作流、模型）
RESET app.user_id;
DO $$ BEGIN
  BEGIN
    INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, confirmed_by, confirmed_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a34d0000-0000-0000-0000-000000000002','color','{"t":"text","text":"black"}','OWNER_INPUT',
            'CONFIRMED','aaaaaaaa-1111-0000-0000-000000000001',now());
    RAISE EXCEPTION 'model inserted a confirmed fact' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE fact SET status = 'CONFIRMED', confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001', confirmed_at = now()
    WHERE id = 'a3600000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'model confirmed a fact' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE fact SET status = 'REJECTED' WHERE id = 'a3600000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'model rejected a fact' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- 模型照样可以写候选事实
  INSERT INTO fact (id, tenant_id, subject_type, subject_id, attribute_key, value, origin, source_file_id, confidence)
  VALUES ('a3600000-0000-0000-0000-000000000020','aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a34d0000-0000-0000-0000-000000000002','beam_angle',
          '{"t":"number","n":120,"unit":"°"}','EXTRACTED','a34f0000-0000-0000-0000-000000000001',0.912);
  RAISE NOTICE 'ok 4a: 没有登录用户的流程（模型、工作流）写不进已确认事实、确认不了也拒绝不了候选事实，只能写候选';
END $$;
-- 业务角色没有事实确认权限
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000002';
DO $$ BEGIN
  BEGIN
    UPDATE fact SET status = 'CONFIRMED', confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000002', confirmed_at = now()
    WHERE id = 'a3600000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'sales member confirmed a fact' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN  -- 替别人确认
    UPDATE fact SET status = 'CONFIRMED', confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000003', confirmed_at = now()
    WHERE id = 'a3600000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'confirmed on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 基线约束保留：已确认必须有确认时间
    UPDATE fact SET status = 'CONFIRMED', confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001'
    WHERE id = 'a3600000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'confirmed without time' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 新事实只能是候选或当场确认
    INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','x2','{"t":"number","n":1}','OWNER_INPUT','SUPERSEDED');
    RAISE EXCEPTION 'fact born superseded' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE fact SET status = 'CONFIRMED', confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001', confirmed_at = now()
  WHERE id = 'a3600000-0000-0000-0000-000000000001';
  UPDATE fact SET status = 'REJECTED' WHERE id = 'a3600000-0000-0000-0000-000000000020';
  RAISE NOTICE 'ok 4b: 确认人必须是登录的本人、并有事实确认权限（业务不行）；已确认要有确认时间；新事实不能直接是终态';
END $$;

-- ---------- 5. 高风险事实要有通过一致性检查的证据 ----------
DO $$ BEGIN
  BEGIN  -- 没有证据
    UPDATE fact SET status = 'CONFIRMED', confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001', confirmed_at = now()
    WHERE id = 'a3600000-0000-0000-0000-000000000010';
    RAISE EXCEPTION 'high-risk fact confirmed without evidence' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 高风险事实不能当场确认（证据只能挂在已有的事实上）
    INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','x_lumen_maintenance','{"t":"number","n":90}','OWNER_INPUT',
            'CONFIRMED','aaaaaaaa-1111-0000-0000-000000000001',now());
    RAISE EXCEPTION 'high-risk fact born confirmed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 证据要指向文件或证书
    INSERT INTO fact_evidence (tenant_id, fact_id, kind) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000010','REGISTRATION');
    RAISE EXCEPTION 'evidence without file' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 证书类证据要指向登记过的证书
    INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000010','CERTIFICATE','a34f0000-0000-0000-0000-000000000003');
    RAISE EXCEPTION 'certificate evidence without certificate' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000010','REGISTRATION','b34f0000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'evidence from another tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 商户自己不能写检查结论
    INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id, check_status, checked_at, check_result)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000010','REGISTRATION','a34f0000-0000-0000-0000-000000000002','PASSED',now(),'{}');
    RAISE EXCEPTION 'tenant inserted a passed check' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  INSERT INTO fact_evidence (id, tenant_id, fact_id, kind, source_file_id, created_by)
  VALUES ('a3700000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000010','REGISTRATION',
          'a34f0000-0000-0000-0000-000000000002','aaaaaaaa-1111-0000-0000-000000000001');
  BEGIN
    UPDATE fact_evidence SET check_status = 'PASSED', checked_at = now(), check_result = '{}' WHERE id = 'a3700000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'tenant marked its evidence as passed' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE fact_evidence SET note = '营业执照第 1 页' WHERE id = 'a3700000-0000-0000-0000-000000000001';
  BEGIN  -- 证据还没通过检查
    UPDATE fact SET status = 'CONFIRMED', confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001', confirmed_at = now()
    WHERE id = 'a3600000-0000-0000-0000-000000000010';
    RAISE EXCEPTION 'high-risk fact confirmed with pending evidence' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 两条备用：一条证据检查不通过，一条证据文件随后会被删除
  INSERT INTO fact_evidence (id, tenant_id, fact_id, kind, source_file_id) VALUES
   ('a3700000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000013','TEST_REPORT','a34f0000-0000-0000-0000-000000000005'),
   ('a3700000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000014','TEST_REPORT','a34f0000-0000-0000-0000-000000000005');
END $$;
RESET ROLE;
-- 一致性检查程序以平台角色写结论
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN  -- 有结论就要有检查时刻与明细
    UPDATE fact_evidence SET check_status = 'PASSED' WHERE id = 'a3700000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'passed without checked_at' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
UPDATE fact_evidence SET check_status = 'PASSED', checked_at = now(), check_result = '{"registration_no":"match","founded":"match"}'
WHERE id IN ('a3700000-0000-0000-0000-000000000001','a3700000-0000-0000-0000-000000000003');
UPDATE fact_evidence SET check_status = 'FAILED', checked_at = now(), check_result = '{"model":"mismatch"}'
WHERE id = 'a3700000-0000-0000-0000-000000000002';
RESET ROLE;
SET ROLE app_user;
DO $$ BEGIN
  UPDATE fact SET status = 'CONFIRMED', confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001', confirmed_at = now()
  WHERE id = 'a3600000-0000-0000-0000-000000000010';
  BEGIN  -- 检查没通过的证据不算
    UPDATE fact SET status = 'CONFIRMED', confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001', confirmed_at = now()
    WHERE id = 'a3600000-0000-0000-0000-000000000013';
    RAISE EXCEPTION 'confirmed with failed evidence' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
-- 证据文件被删：证据记录保留但不再算数
DELETE FROM source_file WHERE id = 'a34f0000-0000-0000-0000-000000000005';
DO $$ BEGIN
  IF (SELECT source_file_id FROM fact_evidence WHERE id = 'a3700000-0000-0000-0000-000000000003') IS NOT NULL
     OR (SELECT check_status FROM fact_evidence WHERE id = 'a3700000-0000-0000-0000-000000000003') <> 'PASSED' THEN
    RAISE EXCEPTION 'evidence record not kept as detached' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE fact SET status = 'CONFIRMED', confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001', confirmed_at = now()
    WHERE id = 'a3600000-0000-0000-0000-000000000014';
    RAISE EXCEPTION 'confirmed with evidence whose file is gone' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 5: 高风险事实确认前必须有 PASSED 且文件还在的证据；检查结论只有平台能写；未检查、不通过、文件已删的证据都不算；证据不能跨租户';
END $$;

-- ---------- 6. 已确认的冻结；状态只按 factMachine 流转；同一属性只一条已确认 ----------
DO $$ BEGIN
  BEGIN
    UPDATE fact SET value = '{"t":"number","n":40,"unit":"W"}' WHERE id = 'a3600000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'confirmed value changed in place' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE fact SET attribute_key = 'power_max_w' WHERE id = 'a3600000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'confirmed attribute changed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE fact SET risk_level = 'HIGH' WHERE id = 'a3600000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'confirmed risk changed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE fact SET confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000003' WHERE id = 'a3600000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'confirmer rewritten' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE fact SET status = 'DRAFT' WHERE id = 'a3600000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'confirmed fact back to draft' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE fact SET status = 'REJECTED' WHERE id = 'a3600000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'confirmed fact rejected' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 有效期只能提前
  UPDATE fact SET valid_until = current_date + 100 WHERE id = 'a3600000-0000-0000-0000-000000000001';
  UPDATE fact SET valid_until = current_date + 50 WHERE id = 'a3600000-0000-0000-0000-000000000001';
  BEGIN
    UPDATE fact SET valid_until = current_date + 80 WHERE id = 'a3600000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'confirmed validity extended' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE fact SET valid_until = NULL WHERE id = 'a3600000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'confirmed validity removed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 同一主体同一属性只一条已确认（唯一索引保留）
    INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, confirmed_by, confirmed_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a34d0000-0000-0000-0000-000000000002','power_w','{"t":"number","n":40,"unit":"W"}','OWNER_INPUT',
            'CONFIRMED','aaaaaaaa-1111-0000-0000-000000000001',now());
    RAISE EXCEPTION 'two confirmed values' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- 改值：新建候选，先把旧的替代，再确认新的
  INSERT INTO fact (id, tenant_id, subject_type, subject_id, attribute_key, value, origin, supersedes_id)
  VALUES ('a3600000-0000-0000-0000-000000000030','aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a34d0000-0000-0000-0000-000000000002','power_w',
          '{"t":"number","n":40,"unit":"W"}','OWNER_INPUT','a3600000-0000-0000-0000-000000000001');
  UPDATE fact SET status = 'SUPERSEDED' WHERE id = 'a3600000-0000-0000-0000-000000000001';
  UPDATE fact SET status = 'CONFIRMED', confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001', confirmed_at = now()
  WHERE id = 'a3600000-0000-0000-0000-000000000030';
  BEGIN  -- 终态不再流转、不再改
    UPDATE fact SET status = 'CONFIRMED' WHERE id = 'a3600000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'superseded fact revived' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE fact SET source_quote = 'edited' WHERE id = 'a3600000-0000-0000-0000-000000000020';
    RAISE EXCEPTION 'rejected fact edited' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 已经过期的不能确认
    INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, valid_until, status, confirmed_by, confirmed_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a34d0000-0000-0000-0000-000000000002','price_tiers','{"t":"list","items":["USD 5"]}','OWNER_INPUT',
            current_date,'CONFIRMED','aaaaaaaa-1111-0000-0000-000000000001',now());
    RAISE EXCEPTION 'expired fact confirmed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 候选事实可以自由修改
  UPDATE fact SET value = '{"t":"number","n":32,"unit":"W"}', source_quote = '32W' WHERE id = 'a3600000-0000-0000-0000-000000000012';
  RAISE NOTICE 'ok 6: 已确认与已结束的事实内容冻结（值、属性、风险、确认人都不能改）、有效期只能提前；状态只按 factMachine 流转；同一属性只一条已确认，改值走“新建候选 → 替代 → 确认”；过期的不能确认';
END $$;

-- ---------- 7. 证书与证书类事实 ----------
INSERT INTO certificate (id, tenant_id, scheme_code, cert_number, standard, issuer, applicable_models, holder_name, holder_is_self,
                         claim_scope, valid_from, valid_until, source_file_id, created_by) VALUES
 ('a3500000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','CE','CE-2024-001','EN 60598-1',NULL,'{SL-100,SL-100-60W}',
  'Lamp VN Co., Ltd.',true,'AS_HOLDER',current_date - 300,current_date + 200,'a34f0000-0000-0000-0000-000000000003','aaaaaaaa-1111-0000-0000-000000000001');
DO $$ BEGIN
  BEGIN  -- 持证人不是本公司、又没有授权书：不能以本公司名义宣称
    INSERT INTO certificate (tenant_id, scheme_code, cert_number, holder_name, holder_is_self, claim_scope)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','UL','E123456','Shenzhen Driver Factory',false,'AS_HOLDER');
    RAISE EXCEPTION 'third-party certificate claimed as own' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 有授权书就可以
  INSERT INTO certificate (id, tenant_id, scheme_code, cert_number, holder_name, holder_is_self, claim_scope, authorization_file_id, valid_until)
  VALUES ('a3500000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','UL','E123456','Shenzhen Driver Factory',false,'AS_HOLDER',
          'a34f0000-0000-0000-0000-000000000004',current_date + 400);
  BEGIN
    INSERT INTO certificate (tenant_id, scheme_code, cert_number, holder_name)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','CE','CE-2024-001','Lamp VN Co., Ltd.');
    RAISE EXCEPTION 'certificate registered twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO certificate (tenant_id, scheme_code, cert_number, holder_name, valid_from, valid_until)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','FCC','FCC-1','Lamp VN Co., Ltd.','2026-01-01','2025-01-01');
    RAISE EXCEPTION 'validity ends before it starts' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 证书墙的图只能是实拍
    UPDATE certificate SET display_asset_id = 'a34a0000-0000-0000-0000-000000000002' WHERE id = 'a3500000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'AI image as certificate picture' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE certificate SET display_asset_id = 'a34a0000-0000-0000-0000-000000000001' WHERE id = 'a3500000-0000-0000-0000-000000000001';
  BEGIN  -- 在证书墙上用着的实拍图不能改成 AI
    UPDATE asset SET origin = 'AI_EDITED', ai_model = 'img-model' WHERE id = 'a34a0000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'certificate picture relabelled as AI' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO certificate (tenant_id, scheme_code, cert_number, holder_name, created_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PSE','PSE-1','Lamp VN Co., Ltd.','aaaaaaaa-1111-0000-0000-000000000003');
    RAISE EXCEPTION 'certificate created_by forged' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
-- 证书类事实（一律高风险）与产品的认证声明（引用证书作证据）
INSERT INTO fact (id, tenant_id, subject_type, subject_id, attribute_key, value, origin, risk_level) VALUES
 ('a3600000-0000-0000-0000-000000000040','aaaaaaaa-0000-0000-0000-000000000001','CERTIFICATE','a3500000-0000-0000-0000-000000000001','certificate',
  '{"t":"text","text":"CE (EN 60598-1)"}','OWNER_INPUT','LOW'),
 ('a3600000-0000-0000-0000-000000000041','aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a34d0000-0000-0000-0000-000000000001','certifications',
  '{"t":"list","items":["CE"]}','OWNER_INPUT','HIGH');
UPDATE fact SET valid_until = current_date + 999 WHERE id = 'a3600000-0000-0000-0000-000000000041';
INSERT INTO fact_evidence (id, tenant_id, fact_id, kind, certificate_id) VALUES
 ('a3700000-0000-0000-0000-000000000040','aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000040','CERTIFICATE','a3500000-0000-0000-0000-000000000001'),
 ('a3700000-0000-0000-0000-000000000041','aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000041','CERTIFICATE','a3500000-0000-0000-0000-000000000001');
RESET ROLE;
SET ROLE app_platform;
UPDATE fact_evidence SET check_status = 'PASSED', checked_at = now(), check_result = '{"cert_no":"match","holder":"match","models":"match","validity":"match"}'
WHERE id IN ('a3700000-0000-0000-0000-000000000040','a3700000-0000-0000-0000-000000000041');
RESET ROLE;
SET ROLE app_user;
UPDATE fact SET status = 'CONFIRMED', confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001', confirmed_at = now()
WHERE id IN ('a3600000-0000-0000-0000-000000000040','a3600000-0000-0000-0000-000000000041');
DO $$ BEGIN
  IF (SELECT risk_level FROM fact WHERE id = 'a3600000-0000-0000-0000-000000000040') <> 'HIGH' THEN
    RAISE EXCEPTION 'certificate fact not high risk' USING ERRCODE='T0001'; END IF;
  -- 确认时有效期截到证书的到期日：一条原来没有有效期，一条原来更晚
  IF (SELECT valid_until FROM fact WHERE id = 'a3600000-0000-0000-0000-000000000040') <> current_date + 200
     OR (SELECT valid_until FROM fact WHERE id = 'a3600000-0000-0000-0000-000000000041') <> current_date + 200 THEN
    RAISE EXCEPTION 'validity not capped by certificate expiry' USING ERRCODE='T0001'; END IF;
END $$;
-- 证书的到期日提前：依赖它的已确认事实同步提前
UPDATE certificate SET valid_until = current_date + 30 WHERE id = 'a3500000-0000-0000-0000-000000000001';
-- 授权书被删：退回“由持证工厂生产”的表述
DELETE FROM source_file WHERE id = 'a34f0000-0000-0000-0000-000000000004';
DO $$ BEGIN
  IF (SELECT valid_until FROM fact WHERE id = 'a3600000-0000-0000-0000-000000000040') <> current_date + 30
     OR (SELECT valid_until FROM fact WHERE id = 'a3600000-0000-0000-0000-000000000041') <> current_date + 30 THEN
    RAISE EXCEPTION 'certificate expiry not propagated' USING ERRCODE='T0001'; END IF;
  IF (SELECT claim_scope FROM certificate WHERE id = 'a3500000-0000-0000-0000-000000000002') <> 'MADE_BY_HOLDER'
     OR (SELECT authorization_file_id FROM certificate WHERE id = 'a3500000-0000-0000-0000-000000000002') IS NOT NULL THEN
    RAISE EXCEPTION 'claim scope not reverted when authorization deleted' USING ERRCODE='T0001'; END IF;
END $$;
-- 删证书：证书类事实随之删除；产品声明的证据保留但不再指向证书
DELETE FROM certificate WHERE id = 'a3500000-0000-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM fact WHERE id = 'a3600000-0000-0000-0000-000000000040') <> 0 THEN
    RAISE EXCEPTION 'certificate fact survived its certificate' USING ERRCODE='T0001'; END IF;
  IF (SELECT certificate_id FROM fact_evidence WHERE id = 'a3700000-0000-0000-0000-000000000041') IS NOT NULL THEN
    RAISE EXCEPTION 'evidence still points to deleted certificate' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 7: 证书：持证人非本公司要么有授权书要么只说“由持证工厂生产”（授权书删了自动退回）；同一证书只登记一次；证书图只能实拍；证书类事实一律高风险，依赖证书的事实有效期截到证书到期日、到期日提前时同步提前；删证书连带删除证书类事实';
END $$;

-- ---------- 8. 原文件删除联动（B1-13） ----------
INSERT INTO fact (id, tenant_id, subject_type, subject_id, attribute_key, value, origin, source_file_id, source_page, status, confirmed_by, confirmed_at) VALUES
 ('a3600000-0000-0000-0000-000000000050','aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a34d0000-0000-0000-0000-000000000002','color',
  '{"t":"text","text":"white"}','EXTRACTED','a34f0000-0000-0000-0000-000000000001',2,'CONFIRMED','aaaaaaaa-1111-0000-0000-000000000001',now());
DO $$ BEGIN
  BEGIN  -- 有出处的事实不能伪造“出处已删除”
    UPDATE fact SET source_deleted_at = now() WHERE id = 'a3600000-0000-0000-0000-000000000050';
    RAISE EXCEPTION 'source deletion forged' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, source_deleted_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','COMPANY','x3','{"t":"number","n":1}','EXTRACTED',now());
    RAISE EXCEPTION 'extracted fact born with deleted source' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 已确认的事实不能换出处
    UPDATE fact SET source_file_id = 'a34f0000-0000-0000-0000-000000000002' WHERE id = 'a3600000-0000-0000-0000-000000000050';
    RAISE EXCEPTION 'confirmed fact re-sourced' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
DELETE FROM source_file WHERE id = 'a34f0000-0000-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM fact WHERE id = 'a3600000-0000-0000-0000-000000000050' AND status = 'CONFIRMED'
        AND source_file_id IS NULL AND source_deleted_at IS NOT NULL) <> 1 THEN
    RAISE EXCEPTION 'fact not marked when its source file was deleted' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 8: 删原文件不删事实，只记下“出处已删除”；这个标记不能伪造；已确认的事实不能换出处';
END $$;

-- ---------- 9. 使用追踪 ----------
INSERT INTO fact_usage (tenant_id, fact_id, consumer_type, consumer_id, json_pointer) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000030','PAGE_VERSION','a3800000-0000-0000-0000-000000000001','/content/2/props/specs/0'),
 ('aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000030','SOCIAL_POST','a3800000-0000-0000-0000-000000000002','/caption'),
 ('aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000030','QUOTE','a3800000-0000-0000-0000-000000000003','/lines/0/specs'),
 ('aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000010','REPLY','a3800000-0000-0000-0000-000000000004','');
DO $$ BEGIN
  -- 按种类推出的引用列（集成时在上面挂外键）
  IF (SELECT count(*) FROM fact_usage WHERE page_version_id = 'a3800000-0000-0000-0000-000000000001' AND social_post_id IS NULL AND quote_id IS NULL AND reply_draft_id IS NULL) <> 1
     OR (SELECT count(*) FROM fact_usage WHERE social_post_id = 'a3800000-0000-0000-0000-000000000002') <> 1
     OR (SELECT count(*) FROM fact_usage WHERE quote_id = 'a3800000-0000-0000-0000-000000000003') <> 1
     OR (SELECT count(*) FROM fact_usage WHERE reply_draft_id = 'a3800000-0000-0000-0000-000000000004' AND page_version_id IS NULL) <> 1 THEN
    RAISE EXCEPTION 'derived consumer columns wrong' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE fact_usage SET page_version_id = 'a3800000-0000-0000-0000-000000000009' WHERE consumer_type = 'QUOTE';
    RAISE EXCEPTION 'derived consumer column written directly' USING ERRCODE='T0001';
  EXCEPTION WHEN generated_always THEN NULL;
  END;
  BEGIN
    INSERT INTO fact_usage (tenant_id, fact_id, consumer_type, consumer_id, json_pointer)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000030','NEWSLETTER','a3800000-0000-0000-0000-000000000005','/x');
    RAISE EXCEPTION 'unknown consumer type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO fact_usage (tenant_id, fact_id, consumer_type, json_pointer)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000030','PAGE_VERSION','/x');
    RAISE EXCEPTION 'consumer type without id' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO fact_usage (tenant_id, fact_id, json_pointer)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000030','/x');
    RAISE EXCEPTION 'usage without consumer' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 同一份内容的同一位置只记一条
    INSERT INTO fact_usage (tenant_id, fact_id, consumer_type, consumer_id, json_pointer)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000010','PAGE_VERSION','a3800000-0000-0000-0000-000000000001','/content/2/props/specs/0');
    RAISE EXCEPTION 'two facts at one location' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO fact_usage (tenant_id, fact_id, consumer_type, consumer_id, json_pointer)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000030','PAGE_VERSION','a3800000-0000-0000-0000-000000000001','content/9');
    RAISE EXCEPTION 'pointer without leading slash' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不能引用别的租户的事实
    INSERT INTO fact_usage (tenant_id, fact_id, consumer_type, consumer_id, json_pointer)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','b3600000-0000-0000-0000-000000000001','PAGE_VERSION','a3800000-0000-0000-0000-000000000001','/content/9');
    RAISE EXCEPTION 'usage of another tenant''s fact' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  -- 事实改了：列出所有受影响的内容
  IF (SELECT string_agg(consumer_type, ',' ORDER BY consumer_type) FROM fact_usage WHERE fact_id = 'a3600000-0000-0000-0000-000000000030')
     <> 'PAGE_VERSION,QUOTE,SOCIAL_POST' THEN
    RAISE EXCEPTION 'affected content list wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 9: 使用追踪记录页面版本、帖子、报价、回复的引用（种类受约束、种类与编号成对、位置是 JSON Pointer、同一位置一条、不跨租户），据此列出受影响的内容';
END $$;
RESET ROLE;
-- 旧写法（指向 site_spec_version）照样能写
SET ROLE app_platform;
INSERT INTO site (id, tenant_id) VALUES ('a3900000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001');
INSERT INTO site_spec_version (id, tenant_id, site_id, version, schema_version, spec, author_type) VALUES
 ('a3900000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','a3900000-0000-0000-0000-000000000001',1,'1.0','{}','AI');
INSERT INTO fact_usage (tenant_id, fact_id, spec_version_id, json_pointer) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a3600000-0000-0000-0000-000000000030','a3900000-0000-0000-0000-000000000002','/pages/0');
RESET ROLE;

-- ---------- 10. 删产品：它的事实与引用记录随之删除（发布前校验据此发现失效的区块，B4 验收） ----------
SET ROLE app_user;
DELETE FROM product WHERE id = 'a34d0000-0000-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM fact WHERE subject_id = 'a34d0000-0000-0000-0000-000000000002') <> 0
     OR (SELECT count(*) FROM fact_usage WHERE fact_id = 'a3600000-0000-0000-0000-000000000030') <> 0 THEN
    RAISE EXCEPTION 'product facts or usages survived product deletion' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 10: 删产品连带删除它的事实与引用记录';
END $$;

-- ---------- 11. 跨租户 ----------
DO $$ BEGIN
  IF (SELECT count(*) FROM fact WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 0
     OR (SELECT count(*) FROM fact_evidence WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 0
     OR (SELECT count(*) FROM certificate WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 0 THEN
    RAISE EXCEPTION 'cross-tenant read' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','COMPANY','planted','{"t":"number","n":1}','OWNER_INPUT');
    RAISE EXCEPTION 'cross-tenant fact insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','b3600000-0000-0000-0000-000000000001','TEST_REPORT','a34f0000-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'evidence attached to another tenant''s fact' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO certificate (tenant_id, scheme_code, cert_number, holder_name)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','CE','planted','x');
    RAISE EXCEPTION 'cross-tenant certificate insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE fact SET value = '{"t":"number","n":99}' WHERE id = 'b3600000-0000-0000-0000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant fact update' USING ERRCODE='T0001'; END IF;
  DELETE FROM fact_evidence WHERE id = 'b3700000-0000-0000-0000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant evidence delete' USING ERRCODE='T0001'; END IF;
  UPDATE certificate SET valid_until = current_date + 1 WHERE id = 'b3500000-0000-0000-0000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant certificate update' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 11: 租户 A 读不到、写不进、改删不了租户 B 的事实、证据与证书，也不能把证据挂到 B 的事实上';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$ BEGIN
  IF (SELECT count(*) FROM fact WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 1
     OR (SELECT count(*) FROM fact_evidence WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 1
     OR (SELECT valid_until FROM certificate WHERE id = 'b3500000-0000-0000-0000-000000000001') <> current_date + 300 THEN
    RAISE EXCEPTION 'tenant B data affected' USING ERRCODE='T0001'; END IF;
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
