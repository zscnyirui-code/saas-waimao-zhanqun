-- =====================================================================
-- 0310_b6_industry_pack.sql 的断言：行业包与版本、发布后冻结、品类最多三级、属性字典的形状、
-- 认证矩阵与声明规则、术语种子、商户只读；租户自定义属性的隔离与“只有平台能标记收编”。
-- 任何一条不满足都以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据 ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-vn','Lamp VN Co., Ltd.','越南灯具厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-my','Kettle MY Sdn Bhd','马来西亚水壶厂','MY','small_appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','A 老板'),
 ('aaaaaaaa-1111-0000-0000-000000000002','admin@lamp.example','A 管理员'),
 ('bbbbbbbb-1111-0000-0000-000000000001','boss@kettle.example','B 老板'),
 ('dddddddd-1111-0000-0000-000000000001','ops@platform.example','平台员工');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002','ADMIN'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000001','OWNER');

-- ---------- 1. 行业包与版本 ----------
INSERT INTO industry_pack (id, code, names) VALUES
 ('e6000000-0000-0000-0000-000000000001','fixture_lighting','{"zh-CN":"灯饰","en":"Lighting"}'),
 ('e6000000-0000-0000-0000-000000000002','fixture_small_appliance','{"zh-CN":"小家电","en":"Small appliances"}');
INSERT INTO pack_version (id, pack_id, version) VALUES
 ('e6100000-0000-0000-0000-000000000001','e6000000-0000-0000-0000-000000000001','1.0'),
 ('e6100000-0000-0000-0000-000000000002','e6000000-0000-0000-0000-000000000002','1.0');
DO $$ BEGIN
  BEGIN  -- 第三个行业只加数据，但代码要合格式
    INSERT INTO industry_pack (code, names) VALUES ('Furniture!','{"zh-CN":"家具","en":"Furniture"}');
    RAISE EXCEPTION 'bad pack code accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO industry_pack (code, names) VALUES ('fixture_furniture','{"zh-CN":"家具","en":"Furniture"}');
  BEGIN  -- 名称至少要有简体中文与英文
    INSERT INTO industry_pack (code, names) VALUES ('textile','{"zh-CN":"纺织"}');
    RAISE EXCEPTION 'pack without english name' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO pack_version (pack_id, version) VALUES ('e6000000-0000-0000-0000-000000000001','v2');
    RAISE EXCEPTION 'bad version format' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO pack_version (pack_id, version) VALUES ('e6000000-0000-0000-0000-000000000001','1.0');
    RAISE EXCEPTION 'duplicate pack version' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 基于别的行业包的版本
    INSERT INTO pack_version (pack_id, version, based_on_version_id)
    VALUES ('e6000000-0000-0000-0000-000000000001','1.1','e6100000-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'based on another pack''s version' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1: 行业代码只约束格式（加行业只加数据）；名称要有中英文；版本号格式与唯一；只能基于同一行业包的版本';
END $$;

-- ---------- 2. 品类树：层级由父品类推出，最多三级 ----------
INSERT INTO pack_category (id, pack_version_id, code, parent_id, names) VALUES
 ('e6200000-0000-0000-0000-000000000001','e6100000-0000-0000-0000-000000000001','commercial',NULL,'{"zh-CN":"商业照明","en":"Commercial lighting"}');
INSERT INTO pack_category (id, pack_version_id, code, parent_id, names) VALUES
 ('e6200000-0000-0000-0000-000000000002','e6100000-0000-0000-0000-000000000001','panel','e6200000-0000-0000-0000-000000000001','{"zh-CN":"面板灯","en":"Panel lights"}');
INSERT INTO pack_category (id, pack_version_id, code, parent_id, names, level) VALUES
 ('e6200000-0000-0000-0000-000000000003','e6100000-0000-0000-0000-000000000001','panel_backlit','e6200000-0000-0000-0000-000000000002','{"zh-CN":"直下式面板灯","en":"Back-lit panels"}', 1);
INSERT INTO pack_category (id, pack_version_id, code, parent_id, names, risk_flags) VALUES
 ('e6200000-0000-0000-0000-000000000011','e6100000-0000-0000-0000-000000000002','kitchen',NULL,'{"zh-CN":"厨房电器","en":"Kitchen"}','{FOOD_CONTACT,HEATING}');
DO $$ BEGIN
  IF (SELECT string_agg(code || ':' || level, ',' ORDER BY level) FROM pack_category
      WHERE pack_version_id = 'e6100000-0000-0000-0000-000000000001') <> 'commercial:1,panel:2,panel_backlit:3' THEN
    RAISE EXCEPTION 'category levels not derived from parents' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 第四级
    INSERT INTO pack_category (pack_version_id, code, parent_id, names)
    VALUES ('e6100000-0000-0000-0000-000000000001','too_deep','e6200000-0000-0000-0000-000000000003','{"zh-CN":"四级","en":"Level 4"}');
    RAISE EXCEPTION 'fourth level accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 父品类不在同一个版本里
    INSERT INTO pack_category (pack_version_id, code, parent_id, names)
    VALUES ('e6100000-0000-0000-0000-000000000002','stray','e6200000-0000-0000-0000-000000000001','{"zh-CN":"串版本","en":"Stray"}');
    RAISE EXCEPTION 'parent from another version' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation OR foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 有子品类的不能移动
    UPDATE pack_category SET parent_id = NULL WHERE id = 'e6200000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'moved a category with children' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE pack_category SET risk_flags = '{RADIOACTIVE}' WHERE id = 'e6200000-0000-0000-0000-000000000011';
    RAISE EXCEPTION 'unknown risk flag' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2: 品类层级由父品类推出（手填的不算）、最多三级；父品类必须在同一版本；有子品类的不能移动；高风险品类标记受约束';
END $$;

-- ---------- 3. 属性字典 ----------
INSERT INTO attribute_def (pack_version_id, key, layer, subject_types, value_type, unit, unit_conversions, required, risk_level, names) VALUES
 ('e6100000-0000-0000-0000-000000000001','power_w','COMMON','{PRODUCT,VARIANT}','number','W','{"kW":1000}',true,'MEDIUM','{"zh-CN":"功率","en":"Power"}'),
 ('e6100000-0000-0000-0000-000000000001','founded_year','COMMON','{COMPANY}','number',NULL,'{}',false,'HIGH','{"zh-CN":"成立年份","en":"Year founded"}');
INSERT INTO attribute_def (pack_version_id, key, layer, pack_category_id, subject_types, value_type, enum_options, risk_level, names) VALUES
 ('e6100000-0000-0000-0000-000000000001','panel_size','SUBCATEGORY','e6200000-0000-0000-0000-000000000002','{PRODUCT,VARIANT}','enum',
  '[{"code":"600x600","names":{"zh-CN":"600×600","en":"600×600"}}]','LOW','{"zh-CN":"面板尺寸","en":"Panel size"}');
DO $$ BEGIN
  BEGIN  -- 通用属性不挂品类
    INSERT INTO attribute_def (pack_version_id, key, layer, pack_category_id, subject_types, value_type, risk_level, names)
    VALUES ('e6100000-0000-0000-0000-000000000001','color','COMMON','e6200000-0000-0000-0000-000000000001','{PRODUCT}','text','LOW','{"zh-CN":"颜色","en":"Color"}');
    RAISE EXCEPTION 'common attribute with category' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 细分品类的属性必须挂品类
    INSERT INTO attribute_def (pack_version_id, key, layer, subject_types, value_type, risk_level, names)
    VALUES ('e6100000-0000-0000-0000-000000000001','ugr','SUBCATEGORY','{PRODUCT}','number','MEDIUM','{"zh-CN":"眩光值","en":"UGR"}');
    RAISE EXCEPTION 'subcategory attribute without category' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 枚举没有可选值
    INSERT INTO attribute_def (pack_version_id, key, layer, subject_types, value_type, risk_level, names)
    VALUES ('e6100000-0000-0000-0000-000000000001','dimming','COMMON','{PRODUCT}','enum','LOW','{"zh-CN":"调光","en":"Dimming"}');
    RAISE EXCEPTION 'enum without options' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 文本属性不带单位
    INSERT INTO attribute_def (pack_version_id, key, layer, subject_types, value_type, unit, risk_level, names)
    VALUES ('e6100000-0000-0000-0000-000000000001','material','COMMON','{PRODUCT}','text','kg','MEDIUM','{"zh-CN":"材质","en":"Material"}');
    RAISE EXCEPTION 'text attribute with unit' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- x_ 前缀留给租户自定义
    INSERT INTO attribute_def (pack_version_id, key, layer, subject_types, value_type, risk_level, names)
    VALUES ('e6100000-0000-0000-0000-000000000001','x_beam','COMMON','{PRODUCT}','text','LOW','{"zh-CN":"光束","en":"Beam"}');
    RAISE EXCEPTION 'pack attribute in custom namespace' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO attribute_def (pack_version_id, key, layer, subject_types, value_type, risk_level, names)
    VALUES ('e6100000-0000-0000-0000-000000000001','power_w','COMMON','{PRODUCT}','number','MEDIUM','{"zh-CN":"功率","en":"Power"}');
    RAISE EXCEPTION 'duplicate attribute key' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO attribute_def (pack_version_id, key, layer, subject_types, value_type, risk_level, names)
    VALUES ('e6100000-0000-0000-0000-000000000001','weight','COMMON','{PRODUCT}','money','LOW','{"zh-CN":"重量","en":"Weight"}');
    RAISE EXCEPTION 'unknown value type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO attribute_def (pack_version_id, key, layer, subject_types, value_type, risk_level, names)
    VALUES ('e6100000-0000-0000-0000-000000000001','weight','COMMON','{SHIP}','number','LOW','{"zh-CN":"重量","en":"Weight"}');
    RAISE EXCEPTION 'unknown subject type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO attribute_def (pack_version_id, key, layer, subject_types, value_type, risk_level, names)
    VALUES ('e6100000-0000-0000-0000-000000000001','weight','COMMON','{PRODUCT}','number','CRITICAL','{"zh-CN":"重量","en":"Weight"}');
    RAISE EXCEPTION 'unknown risk level' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3: 属性字典：层级与品类对应、枚举要有可选值、单位只属于数值、x_ 前缀留给租户、键唯一、类型与主体与风险等级受约束';
END $$;

-- ---------- 4. 认证矩阵、声明规则、术语种子 ----------
INSERT INTO cert_matrix (pack_version_id, market, pack_category_id, cert_code) VALUES
 ('e6100000-0000-0000-0000-000000000001','EU',NULL,'CE'),
 ('e6100000-0000-0000-0000-000000000001','EU',NULL,'ROHS'),
 ('e6100000-0000-0000-0000-000000000001','US','e6200000-0000-0000-0000-000000000002','DLC');
INSERT INTO claim_rule (pack_version_id, rule_key, kind, pattern, message) VALUES
 ('e6100000-0000-0000-0000-000000000001','ce.not_issued','FORBIDDEN_WORDING','(?i)CE certificate issued by','{"zh-CN":"CE 是加贴标志，不写成由某机构颁发","en":"CE is a self-declared mark"}');
INSERT INTO claim_rule (pack_version_id, rule_key, kind, cert_code, message) VALUES
 ('e6100000-0000-0000-0000-000000000001','dlc.listed','DIRECTORY_LISTING','DLC','{"zh-CN":"DLC 必须在公开名录内","en":"Must be listed in the DLC directory"}');
INSERT INTO claim_rule (pack_version_id, rule_key, kind, pack_category_id, attribute_key, message) VALUES
 ('e6100000-0000-0000-0000-000000000002','kitchen.food_contact','RISK_ESCALATION','e6200000-0000-0000-0000-000000000011','contact_material','{"zh-CN":"接触食品的材质按高风险","en":"Food-contact material is high risk"}');
INSERT INTO pack_term (pack_version_id, source_locale, source_term, locale, target, do_not_translate) VALUES
 ('e6100000-0000-0000-0000-000000000001','zh-CN','面板灯','en','panel light',false),
 ('e6100000-0000-0000-0000-000000000001','en','IP65','es','IP65',true);
DO $$ BEGIN
  BEGIN  -- 同一市场、同一品类范围、同一认证只一条（“全部品类”的空值也算相同）
    INSERT INTO cert_matrix (pack_version_id, market, cert_code) VALUES ('e6100000-0000-0000-0000-000000000001','EU','CE');
    RAISE EXCEPTION 'duplicate cert matrix row' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO cert_matrix (pack_version_id, market, cert_code) VALUES ('e6100000-0000-0000-0000-000000000001','Europe','CE');
    RAISE EXCEPTION 'bad market code' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO claim_rule (pack_version_id, rule_key, kind, message)
    VALUES ('e6100000-0000-0000-0000-000000000001','fda.no','FORBIDDEN_WORDING','{"zh-CN":"x","en":"x"}');
    RAISE EXCEPTION 'wording rule without pattern' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO claim_rule (pack_version_id, rule_key, kind, message)
    VALUES ('e6100000-0000-0000-0000-000000000001','estar.listed','DIRECTORY_LISTING','{"zh-CN":"x","en":"x"}');
    RAISE EXCEPTION 'listing rule without cert' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO claim_rule (pack_version_id, rule_key, kind, message)
    VALUES ('e6100000-0000-0000-0000-000000000001','efficacy.report','REQUIRED_EVIDENCE','{"zh-CN":"x","en":"x"}');
    RAISE EXCEPTION 'evidence rule without evidence kinds' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO claim_rule (pack_version_id, rule_key, kind, required_evidence, message)
    VALUES ('e6100000-0000-0000-0000-000000000001','efficacy.report','REQUIRED_EVIDENCE','{HEARSAY}','{"zh-CN":"x","en":"x"}');
    RAISE EXCEPTION 'unknown evidence kind' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO claim_rule (pack_version_id, rule_key, kind, message)
    VALUES ('e6100000-0000-0000-0000-000000000001','scope.none','RISK_ESCALATION','{"zh-CN":"x","en":"x"}');
    RAISE EXCEPTION 'escalation without scope' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 禁译词的译法就是原词
    INSERT INTO pack_term (pack_version_id, source_locale, source_term, locale, target, do_not_translate)
    VALUES ('e6100000-0000-0000-0000-000000000001','en','DLC','de','DLK',true);
    RAISE EXCEPTION 'do-not-translate term translated' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO pack_term (pack_version_id, source_locale, source_term, locale, target)
    VALUES ('e6100000-0000-0000-0000-000000000001','zh-CN','面板灯','en','flat lamp');
    RAISE EXCEPTION 'duplicate pack term' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 4: 认证矩阵按“市场 × 品类 × 认证”唯一；声明规则按类别要求措辞、证据、名录或范围；禁译词保持原样；术语种子唯一';
END $$;

-- ---------- 5. 发布与冻结 ----------
DO $$ BEGIN
  BEGIN  -- 发布要有差异说明
    UPDATE pack_version SET status = 'PUBLISHED', published_at = now() WHERE id = 'e6100000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'published without changelog' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
UPDATE pack_version SET status = 'PUBLISHED', published_at = now(), published_by = 'dddddddd-1111-0000-0000-000000000001',
       changelog = '{"zh-CN":"首版","en":"Initial release"}'
WHERE id IN ('e6100000-0000-0000-0000-000000000001','e6100000-0000-0000-0000-000000000002');
DO $$ BEGIN
  BEGIN
    INSERT INTO attribute_def (pack_version_id, key, layer, subject_types, value_type, risk_level, names)
    VALUES ('e6100000-0000-0000-0000-000000000001','cri','COMMON','{PRODUCT}','number','MEDIUM','{"zh-CN":"显色指数","en":"CRI"}');
    RAISE EXCEPTION 'attribute added to published version' USING ERRCODE='T0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    UPDATE attribute_def SET risk_level = 'LOW' WHERE key = 'founded_year';
    RAISE EXCEPTION 'published attribute changed' USING ERRCODE='T0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    DELETE FROM cert_matrix WHERE cert_code = 'ROHS';
    RAISE EXCEPTION 'published cert matrix row deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    UPDATE pack_category SET evaluated = true WHERE code = 'panel';
    RAISE EXCEPTION 'published category changed' USING ERRCODE='T0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    DELETE FROM claim_rule WHERE rule_key = 'dlc.listed';
    RAISE EXCEPTION 'published claim rule deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    UPDATE pack_term SET target = 'flat panel' WHERE source_term = '面板灯';
    RAISE EXCEPTION 'published pack term changed' USING ERRCODE='T0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    UPDATE pack_version SET changelog = '{"zh-CN":"改写历史","en":"rewrite"}' WHERE id = 'e6100000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'published version content changed' USING ERRCODE='T0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    DELETE FROM pack_version WHERE id = 'e6100000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'published version deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN  -- 删行业包会连带删它发布过的版本：同样拦下
    DELETE FROM industry_pack WHERE id = 'e6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'pack with published version deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    UPDATE pack_version SET status = 'DRAFT', published_at = NULL WHERE id = 'e6100000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'published version reverted to draft' USING ERRCODE='T0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  RAISE NOTICE 'ok 5a: 发布要有差异说明；发布后属性、品类、认证矩阵、声明规则、术语种子与版本本身都冻结，不能删、不能退回草稿';
END $$;
-- 新版本在草稿里改；草稿版本可以整个删掉（连带它的内容）
INSERT INTO pack_version (id, pack_id, version, based_on_version_id) VALUES
 ('e6100000-0000-0000-0000-000000000003','e6000000-0000-0000-0000-000000000001','1.1','e6100000-0000-0000-0000-000000000001');
INSERT INTO pack_category (id, pack_version_id, code, names) VALUES
 ('e6200000-0000-0000-0000-000000000021','e6100000-0000-0000-0000-000000000003','outdoor','{"zh-CN":"户外与工矿","en":"Outdoor & industrial"}');
INSERT INTO attribute_def (pack_version_id, key, layer, pack_category_id, subject_types, value_type, risk_level, names) VALUES
 ('e6100000-0000-0000-0000-000000000003','ik_rating','FAMILY','e6200000-0000-0000-0000-000000000021','{PRODUCT}','text','MEDIUM','{"zh-CN":"防撞等级","en":"IK rating"}');
UPDATE attribute_def SET risk_level = 'HIGH' WHERE key = 'ik_rating';
UPDATE pack_version SET status = 'RETIRED' WHERE id = 'e6100000-0000-0000-0000-000000000001';
DELETE FROM pack_version WHERE id = 'e6100000-0000-0000-0000-000000000003';
DO $$ BEGIN
  IF (SELECT count(*) FROM attribute_def WHERE key = 'ik_rating') <> 0 OR (SELECT count(*) FROM pack_category WHERE code = 'outdoor') <> 0 THEN
    RAISE EXCEPTION 'draft version content survived its version' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE pack_version SET status = 'PUBLISHED' WHERE id = 'e6100000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'retired version republished' USING ERRCODE='T0001';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  RAISE NOTICE 'ok 5b: 草稿版本里的内容可以改、可以随版本整个删掉；已发布的只能退役，退役后不能复活';
END $$;
RESET ROLE;

-- ---------- 6. 商户只读行业包 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM industry_pack) < 2 OR (SELECT count(*) FROM pack_version) < 2 OR (SELECT count(*) FROM attribute_def) <> 3
     OR (SELECT count(*) FROM pack_category) <> 4 OR (SELECT count(*) FROM cert_matrix) <> 3 OR (SELECT count(*) FROM claim_rule) <> 3
     OR (SELECT count(*) FROM pack_term) <> 2 THEN
    RAISE EXCEPTION 'tenant cannot read industry packs' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO industry_pack (code, names) VALUES ('planted','{"zh-CN":"x","en":"x"}');
    RAISE EXCEPTION 'tenant inserted industry pack' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE attribute_def SET risk_level = 'LOW';
    RAISE EXCEPTION 'tenant updated attribute_def' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM claim_rule;
    RAISE EXCEPTION 'tenant deleted claim rules' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO pack_term (pack_version_id, source_locale, source_term, locale, target)
    VALUES ('e6100000-0000-0000-0000-000000000001','zh-CN','筒灯','en','downlight');
    RAISE EXCEPTION 'tenant inserted pack term' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 6: 行业包对商户只读';
END $$;

-- ---------- 7. 租户自定义属性 ----------
INSERT INTO custom_attribute_def (id, tenant_id, key, names, value_type, unit, created_by) VALUES
 ('a3100000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','x_beam_shape','{"zh-CN":"光型"}','text',NULL,'aaaaaaaa-1111-0000-0000-000000000001');
DO $$ BEGIN
  IF (SELECT risk_level FROM custom_attribute_def WHERE id = 'a3100000-0000-0000-0000-000000000001') <> 'MEDIUM' THEN
    RAISE EXCEPTION 'custom attribute default risk is not MEDIUM' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 自定义属性的键必须在 x_ 命名空间
    INSERT INTO custom_attribute_def (tenant_id, key, names, value_type) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','beam_shape','{"zh-CN":"光型"}','text');
    RAISE EXCEPTION 'custom key outside x_ namespace' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO custom_attribute_def (tenant_id, key, names, value_type) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x_beam_shape','{"zh-CN":"光型"}','text');
    RAISE EXCEPTION 'duplicate custom key' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO custom_attribute_def (tenant_id, key, names, value_type) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x_noname','{}','text');
    RAISE EXCEPTION 'custom attribute without a name' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 建属性的人只能是登录的本人
    INSERT INTO custom_attribute_def (tenant_id, key, names, value_type, created_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x_other','{"zh-CN":"其他"}','text','aaaaaaaa-1111-0000-0000-000000000002');
    RAISE EXCEPTION 'created_by forged' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 只有平台能标记“已收进行业包”
    UPDATE custom_attribute_def SET adopted_key = 'beam_shape', adopted_at = now() WHERE id = 'a3100000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'tenant marked its attribute as adopted' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO custom_attribute_def (tenant_id, key, names, value_type, adopted_key, adopted_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x_sneaky','{"zh-CN":"偷渡"}','text','sneaky',now());
    RAISE EXCEPTION 'tenant inserted an adopted attribute' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 写到别的租户名下
    INSERT INTO custom_attribute_def (tenant_id, key, names, value_type)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','x_planted','{"zh-CN":"x"}','text');
    RAISE EXCEPTION 'cross-tenant custom attribute insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE custom_attribute_def SET risk_level = 'HIGH', unit = NULL WHERE id = 'a3100000-0000-0000-0000-000000000001';
  RAISE NOTICE 'ok 7a: 自定义属性默认中风险、键在 x_ 命名空间且租户内唯一、要有名称；建的人只能是本人；收编标记只有平台能写；写不进别的租户';
END $$;
RESET ROLE;

SET ROLE app_platform;
INSERT INTO custom_attribute_def (id, tenant_id, key, names, value_type) VALUES
 ('b3100000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','x_capacity_cups','{"zh-CN":"杯数"}','number');
-- 平台审核后收编
UPDATE custom_attribute_def SET adopted_key = 'beam_shape', adopted_at = now() WHERE id = 'a3100000-0000-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    UPDATE custom_attribute_def SET adopted_key = 'capacity_cups' WHERE id = 'b3100000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'adopted_key without adopted_at' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM custom_attribute_def) <> 1
     OR (SELECT count(*) FROM custom_attribute_def WHERE id = 'a3100000-0000-0000-0000-000000000001') <> 0 THEN
    RAISE EXCEPTION 'cross-tenant custom attribute read' USING ERRCODE='T0001'; END IF;
  UPDATE custom_attribute_def SET names = '{"zh-CN":"篡改"}' WHERE id = 'a3100000-0000-0000-0000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant custom attribute update' USING ERRCODE='T0001'; END IF;
  DELETE FROM custom_attribute_def WHERE id = 'a3100000-0000-0000-0000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant custom attribute delete' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 7b: 租户 B 读不到、改不了、删不掉租户 A 的自定义属性；平台可以标记收编';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
