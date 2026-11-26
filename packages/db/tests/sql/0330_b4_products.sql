-- =====================================================================
-- 0330_b4_products.sql 的断言：分类最多三级且不成环、变体的型号与规格组合唯一、各语言文案、
-- 价格的金额与“成本底价永不公开”、价格事实必须同一产品、产品关联、版本历史只能追加、
-- 主图只能用实拍且每个产品一张、跨租户隔离。任何一条不满足都以 SQLSTATE T0001 报错退出。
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
 ('bbbbbbbb-1111-0000-0000-000000000001','boss@kettle.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002','ADMIN'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000001','OWNER');
INSERT INTO product (id, tenant_id, name_zh, slug, model_no) VALUES
 ('a3300000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','面板灯','panel-light','PL-600'),
 ('a3300000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','筒灯','downlight','DL-100'),
 ('b3300000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','电水壶','kettle','KT-17');
INSERT INTO product_variant (id, tenant_id, product_id, model_no) VALUES
 ('b3300000-0000-0000-0000-000000000011','bbbbbbbb-0000-0000-0000-000000000002','b3300000-0000-0000-0000-000000000001','KT-17-UK');
INSERT INTO price_tier (tenant_id, product_id, kind, currency, price_minor) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','b3300000-0000-0000-0000-000000000001','FLOOR','USD',450);
INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, ai_model) VALUES
 ('a3300000-0000-0000-0000-0000000000a1','aaaaaaaa-0000-0000-0000-000000000001','IMAGE','UPLOADED','a/1.jpg','image/jpeg',100, repeat('1',64), NULL),
 ('a3300000-0000-0000-0000-0000000000a2','aaaaaaaa-0000-0000-0000-000000000001','IMAGE','AI_GENERATED','a/2.png','image/png',100, repeat('2',64), 'img-model'),
 ('a3300000-0000-0000-0000-0000000000a3','aaaaaaaa-0000-0000-0000-000000000001','IMAGE','LICENSED_STOCK','a/3.jpg','image/jpeg',100, repeat('3',64), NULL),
 ('a3300000-0000-0000-0000-0000000000a4','aaaaaaaa-0000-0000-0000-000000000001','VIDEO','UPLOADED','a/4.mp4','video/mp4',100, repeat('4',64), NULL),
 ('a3300000-0000-0000-0000-0000000000a5','aaaaaaaa-0000-0000-0000-000000000001','IMAGE','UPLOADED','a/5.jpg','image/jpeg',100, repeat('5',64), NULL),
 ('a3300000-0000-0000-0000-0000000000a6','aaaaaaaa-0000-0000-0000-000000000001','IMAGE','UPLOADED','a/6.jpg','image/jpeg',100, repeat('6',64), NULL);
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';

-- ---------- 1. 分类树 ----------
INSERT INTO product_category (id, tenant_id, parent_id, name_zh, slug, pack_category_code, names) VALUES
 ('a3300000-0000-0000-0000-0000000000c1','aaaaaaaa-0000-0000-0000-000000000001',NULL,'商业照明','commercial','commercial','{"en":"Commercial lighting"}');
INSERT INTO product_category (id, tenant_id, parent_id, name_zh, slug) VALUES
 ('a3300000-0000-0000-0000-0000000000c2','aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-0000000000c1','面板灯','panel'),
 ('a3300000-0000-0000-0000-0000000000c4','aaaaaaaa-0000-0000-0000-000000000001',NULL,'户外照明','outdoor');
INSERT INTO product_category (id, tenant_id, parent_id, name_zh, slug) VALUES
 ('a3300000-0000-0000-0000-0000000000c3','aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-0000000000c2','直下式','backlit'),
 ('a3300000-0000-0000-0000-0000000000c5','aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-0000000000c4','路灯','street');
DO $$ BEGIN
  BEGIN  -- 第四级
    INSERT INTO product_category (tenant_id, parent_id, name_zh, slug)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-0000000000c3','太深','too-deep');
    RAISE EXCEPTION 'fourth category level accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 成环：把根挂到自己的孙子下面
    UPDATE product_category SET parent_id = 'a3300000-0000-0000-0000-0000000000c3' WHERE id = 'a3300000-0000-0000-0000-0000000000c1';
    RAISE EXCEPTION 'category cycle accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 把两级的子树挂到第二级下面，会变成四级
    UPDATE product_category SET parent_id = 'a3300000-0000-0000-0000-0000000000c5' WHERE id = 'a3300000-0000-0000-0000-0000000000c2';
    RAISE EXCEPTION 'moving a subtree made it four levels deep' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 挂到第一级下面仍是三级，可以
  UPDATE product_category SET parent_id = 'a3300000-0000-0000-0000-0000000000c4' WHERE id = 'a3300000-0000-0000-0000-0000000000c2';
  BEGIN
    UPDATE product_category SET pack_category_code = 'Panel Lights' WHERE id = 'a3300000-0000-0000-0000-0000000000c1';
    RAISE EXCEPTION 'bad pack category code' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE product_category SET names = '{"en":""}' WHERE id = 'a3300000-0000-0000-0000-0000000000c1';
    RAISE EXCEPTION 'empty category name' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1: 产品分类最多三级（插入和移动子树都查）、不能成环；行业包品类代码与各语言名称受约束';
END $$;

-- ---------- 2. 产品与变体 ----------
INSERT INTO product_variant (id, tenant_id, product_id, model_no, sku, option_values) VALUES
 ('a3300000-0000-0000-0000-000000000011','aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','PL-600-3000K','SKU-1','{"cct_k":"3000","power_w":"36"}'),
 ('a3300000-0000-0000-0000-000000000012','aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','PL-600-4000K','SKU-2','{"cct_k":"4000","power_w":"36"}');
DO $$ BEGIN
  BEGIN
    UPDATE product SET price_display = 'HIDDEN' WHERE id = 'a3300000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown price display mode' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE product SET price_display = 'INQUIRY' WHERE id = 'a3300000-0000-0000-0000-000000000002';
  BEGIN  -- 同一产品里型号唯一
    INSERT INTO product_variant (tenant_id, product_id, model_no) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','PL-600-3000K');
    RAISE EXCEPTION 'duplicate variant model' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 同一种规格组合只有一个变体
    INSERT INTO product_variant (tenant_id, product_id, model_no, option_values)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','PL-600-X','{"power_w":"36","cct_k":"3000"}');
    RAISE EXCEPTION 'duplicate option combination' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO product_variant (tenant_id, product_id, model_no, sku) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000002','DL-100-A','SKU-1');
    RAISE EXCEPTION 'duplicate variant sku' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO product_variant (tenant_id, product_id, model_no, option_values)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000002','DL-100-B','{"Colour Temp":"3000"}');
    RAISE EXCEPTION 'option key is not an attribute key' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不能挂到别的租户的产品上
    INSERT INTO product_variant (tenant_id, product_id, model_no) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','b3300000-0000-0000-0000-000000000001','KT-17-EU');
    RAISE EXCEPTION 'variant on another tenant''s product' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2: 价格展示方式受约束；变体在产品内型号唯一、规格组合唯一、SKU 租户内唯一、组合的键是属性键；不能挂到别的租户的产品';
END $$;

-- ---------- 3. 各语言文案 ----------
INSERT INTO product_copy (id, tenant_id, product_id, locale, title, selling_points, author_type) VALUES
 ('a3300000-0000-0000-0000-000000000021','aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','en','600x600 LED Panel Light','{"Flicker-free driver"}','AI');
DO $$ BEGIN
  BEGIN
    INSERT INTO product_copy (tenant_id, product_id, locale, title, author_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','en','again','AI');
    RAISE EXCEPTION 'two copies in one locale' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO product_copy (tenant_id, product_id, locale, title, author_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','xx','t','AI');
    RAISE EXCEPTION 'unknown locale' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 商户改过的要记下是谁
    UPDATE product_copy SET title = '600×600 LED Panel', author_type = 'USER' WHERE id = 'a3300000-0000-0000-0000-000000000021';
    RAISE EXCEPTION 'user edit without editor' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE product_copy SET title = '600×600 LED Panel', author_type = 'USER', edited_by = 'aaaaaaaa-1111-0000-0000-000000000002'
    WHERE id = 'a3300000-0000-0000-0000-000000000021';
    RAISE EXCEPTION 'edit attributed to someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE product_copy SET title = '600×600 LED Panel', author_type = 'USER', edited_by = 'aaaaaaaa-1111-0000-0000-000000000001'
  WHERE id = 'a3300000-0000-0000-0000-000000000021';
  RAISE NOTICE 'ok 3: 每个产品每种语言一份文案；语言受约束；商户改过的记下本人';
END $$;

-- ---------- 4. 价格 ----------
INSERT INTO fact (id, tenant_id, subject_type, subject_id, attribute_key, value, origin) VALUES
 ('a3300000-0000-0000-0000-0000000000f1','aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a3300000-0000-0000-0000-000000000001','price_tiers',
  '{"t":"list","items":["≥100 pcs: USD 12.00","≥500 pcs: USD 11.00"]}','OWNER_INPUT'),
 ('a3300000-0000-0000-0000-0000000000f2','aaaaaaaa-0000-0000-0000-000000000001','PRODUCT','a3300000-0000-0000-0000-000000000002','price_tiers',
  '{"t":"list","items":["≥100 pcs: USD 5.00"]}','OWNER_INPUT');
INSERT INTO price_tier (tenant_id, product_id, kind, currency, min_qty, price_minor, fact_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','TIER','USD',100,1200,'a3300000-0000-0000-0000-0000000000f1'),
 ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','TIER','USD',500,1100,'a3300000-0000-0000-0000-0000000000f1');
INSERT INTO price_tier (tenant_id, product_id, kind, currency, price_minor, price_max_minor) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000002','RANGE','USD',400,650);
INSERT INTO price_tier (tenant_id, product_id, variant_id, kind, currency, price_minor) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000011','COST','USD',800);
DO $$ BEGIN
  BEGIN
    INSERT INTO price_tier (tenant_id, product_id, kind, currency, min_qty, price_minor)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','TIER','USD',1000,-1);
    RAISE EXCEPTION 'negative price' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO price_tier (tenant_id, product_id, kind, currency, price_minor)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','TIER','USD',1000);
    RAISE EXCEPTION 'tier without quantity' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO price_tier (tenant_id, product_id, kind, currency, price_minor, price_max_minor)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','RANGE','USD',900,800);
    RAISE EXCEPTION 'range upper below lower' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO price_tier (tenant_id, product_id, kind, currency, min_qty, price_minor)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','TIER','usd',2000,900);
    RAISE EXCEPTION 'bad currency code' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 成本价永不公开：挂不上事实
    INSERT INTO price_tier (tenant_id, product_id, kind, currency, price_minor, fact_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','FLOOR','USD',700,'a3300000-0000-0000-0000-0000000000f1');
    RAISE EXCEPTION 'floor price published' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 同一档重复
    INSERT INTO price_tier (tenant_id, product_id, kind, currency, min_qty, price_minor)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','TIER','USD',100,1150);
    RAISE EXCEPTION 'duplicate tier' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 变体必须属于这个产品
    INSERT INTO price_tier (tenant_id, product_id, variant_id, kind, currency, price_minor)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000002','a3300000-0000-0000-0000-000000000011','COST','USD',300);
    RAISE EXCEPTION 'variant of another product' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 价格事实必须是同一个产品的
    UPDATE price_tier SET fact_id = 'a3300000-0000-0000-0000-0000000000f1'
    WHERE product_id = 'a3300000-0000-0000-0000-000000000002' AND kind = 'RANGE';
    RAISE EXCEPTION 'price backed by another product''s fact' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE price_tier SET fact_id = 'a3300000-0000-0000-0000-0000000000f2'
  WHERE product_id = 'a3300000-0000-0000-0000-000000000002' AND kind = 'RANGE';
  RAISE NOTICE 'ok 4: 价格是非负的最小货币单位整数加币种；阶梯要起订量、区间上限不低于下限；成本与底价挂不上事实；同档不重复；变体与事实都必须属于同一产品';
END $$;
-- 价格事实被删掉：价格不再公开（显示询价），价格本身保留
DELETE FROM fact WHERE id = 'a3300000-0000-0000-0000-0000000000f1';
DO $$ BEGIN
  IF (SELECT count(*) FROM price_tier WHERE product_id = 'a3300000-0000-0000-0000-000000000001' AND kind = 'TIER') <> 2
     OR (SELECT count(*) FROM price_tier WHERE fact_id IS NOT NULL AND product_id = 'a3300000-0000-0000-0000-000000000001') <> 0 THEN
    RAISE EXCEPTION 'tiers not unpublished when their fact was deleted' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4b: 价格所依据的事实删除后，价格保留但不再公开';
END $$;

-- ---------- 5. 关联与版本历史 ----------
INSERT INTO product_relation (tenant_id, product_id, related_product_id, kind) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000002','ALTERNATIVE');
INSERT INTO product_revision (id, tenant_id, product_id, revision, snapshot, author_type, author_id) VALUES
 ('a3300000-0000-0000-0000-000000000031','aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001',1,'{"name_zh":"面板灯"}','USER','aaaaaaaa-1111-0000-0000-000000000001');
DO $$ BEGIN
  BEGIN
    INSERT INTO product_relation (tenant_id, product_id, related_product_id, kind)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','RELATED');
    RAISE EXCEPTION 'product related to itself' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO product_relation (tenant_id, product_id, related_product_id, kind)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000002','ALTERNATIVE');
    RAISE EXCEPTION 'duplicate relation' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO product_relation (tenant_id, product_id, related_product_id, kind)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','b3300000-0000-0000-0000-000000000001','ACCESSORY');
    RAISE EXCEPTION 'relation to another tenant''s product' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO product_revision (tenant_id, product_id, revision, snapshot, author_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001',1,'{}','AI');
    RAISE EXCEPTION 'duplicate revision number' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 恢复只能恢复到更早的版本
    INSERT INTO product_revision (tenant_id, product_id, revision, snapshot, author_type, restored_from_revision)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001',2,'{}','SYSTEM',3);
    RAISE EXCEPTION 'restored from a later revision' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO product_revision (tenant_id, product_id, revision, snapshot, author_type, restored_from_revision)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001',2,'{"name_zh":"面板灯"}','SYSTEM',1);
  BEGIN
    UPDATE product_revision SET snapshot = '{"name_zh":"改写历史"}' WHERE id = 'a3300000-0000-0000-0000-000000000031';
    RAISE EXCEPTION 'revision rewritten' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM product_revision WHERE id = 'a3300000-0000-0000-0000-000000000031';
    RAISE EXCEPTION 'revision deleted by tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO product_revision (tenant_id, product_id, revision, snapshot, author_type, author_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001',3,'{}','USER','aaaaaaaa-1111-0000-0000-000000000002');
    RAISE EXCEPTION 'revision attributed to someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5: 关联不能指向自己、不重复、不跨租户；版本号唯一、恢复只指向更早的版本；版本历史商户只能追加、不能改删、作者只能是本人';
END $$;

-- ---------- 6. 产品媒体：主图只能实拍、每个产品一张 ----------
INSERT INTO product_asset (tenant_id, product_id, asset_id, role, match_method, match_confidence) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','a3300000-0000-0000-0000-0000000000a1','MAIN','FILENAME',0.930);
DO $$ BEGIN
  BEGIN  -- AI 生成的图不能当主图
    INSERT INTO product_asset (tenant_id, product_id, asset_id, role)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000002','a3300000-0000-0000-0000-0000000000a2','MAIN');
    RAISE EXCEPTION 'AI image as main image' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 图库图也不能
    INSERT INTO product_asset (tenant_id, product_id, asset_id, role)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000002','a3300000-0000-0000-0000-0000000000a3','MAIN');
    RAISE EXCEPTION 'stock image as main image' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- AI 图也不能当证书图
    INSERT INTO product_asset (tenant_id, product_id, asset_id, role)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000002','a3300000-0000-0000-0000-0000000000a2','CERTIFICATE');
    RAISE EXCEPTION 'AI image as certificate' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 把已挂上的 AI 图集改成主图也不行
    INSERT INTO product_asset (tenant_id, product_id, asset_id, role)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000002','a3300000-0000-0000-0000-0000000000a2','GALLERY');
    UPDATE product_asset SET role = 'MAIN' WHERE asset_id = 'a3300000-0000-0000-0000-0000000000a2';
    RAISE EXCEPTION 'AI gallery image promoted to main' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 视频角色要视频素材
    INSERT INTO product_asset (tenant_id, product_id, asset_id, role)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000002','a3300000-0000-0000-0000-0000000000a5','VIDEO');
    RAISE EXCEPTION 'image used as video' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 每个产品一张主图
    INSERT INTO product_asset (tenant_id, product_id, asset_id, role)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','a3300000-0000-0000-0000-0000000000a5','MAIN');
    RAISE EXCEPTION 'second main image' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- 变体可以有自己的主图
  INSERT INTO product_asset (tenant_id, product_id, asset_id, role, variant_id)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','a3300000-0000-0000-0000-0000000000a5','MAIN','a3300000-0000-0000-0000-000000000011');
  INSERT INTO product_asset (tenant_id, product_id, asset_id, role)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','a3300000-0000-0000-0000-0000000000a4','VIDEO');
  INSERT INTO product_asset (tenant_id, product_id, asset_id, role)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000001','a3300000-0000-0000-0000-0000000000a6','PHOTOMETRIC');
  BEGIN  -- 变体必须属于这个产品
    INSERT INTO product_asset (tenant_id, product_id, asset_id, role, variant_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3300000-0000-0000-0000-000000000002','a3300000-0000-0000-0000-0000000000a6','GALLERY','a3300000-0000-0000-0000-000000000011');
    RAISE EXCEPTION 'asset on a variant of another product' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    UPDATE product_asset SET role = 'BANNER' WHERE asset_id = 'a3300000-0000-0000-0000-0000000000a6';
    RAISE EXCEPTION 'unknown role' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 图片归属只能由本人确认
    UPDATE product_asset SET confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000002', confirmed_at = now()
    WHERE asset_id = 'a3300000-0000-0000-0000-0000000000a1';
    RAISE EXCEPTION 'attribution confirmed on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE product_asset SET confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001', confirmed_at = now()
  WHERE asset_id = 'a3300000-0000-0000-0000-0000000000a1';
  RAISE NOTICE 'ok 6: 主图与证书图只能用实拍（AI、图库都不行，事后改角色也不行）；视频角色要视频；每个产品、每个变体各一张主图；归属由本人确认';
END $$;

-- ---------- 7. 跨租户；删产品的联动 ----------
DO $$ BEGIN
  IF (SELECT count(*) FROM product_variant WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 0
     OR (SELECT count(*) FROM price_tier WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 0 THEN
    RAISE EXCEPTION 'cross-tenant read' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO price_tier (tenant_id, product_id, kind, currency, price_minor)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','b3300000-0000-0000-0000-000000000001','COST','USD',1);
    RAISE EXCEPTION 'cross-tenant price insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO product_copy (tenant_id, product_id, locale, title, author_type)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','b3300000-0000-0000-0000-000000000001','en','planted','AI');
    RAISE EXCEPTION 'cross-tenant copy insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE product_variant SET model_no = 'X' WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant variant update' USING ERRCODE='T0001'; END IF;
  DELETE FROM price_tier WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant price delete' USING ERRCODE='T0001'; END IF;
END $$;
DELETE FROM product WHERE id = 'a3300000-0000-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM product_variant WHERE product_id = 'a3300000-0000-0000-0000-000000000001') <> 0
     OR (SELECT count(*) FROM price_tier WHERE product_id = 'a3300000-0000-0000-0000-000000000001') <> 0
     OR (SELECT count(*) FROM product_copy WHERE product_id = 'a3300000-0000-0000-0000-000000000001') <> 0
     OR (SELECT count(*) FROM product_revision WHERE product_id = 'a3300000-0000-0000-0000-000000000001') <> 0
     OR (SELECT count(*) FROM product_relation) <> 0
     OR (SELECT count(*) FROM product_asset WHERE product_id = 'a3300000-0000-0000-0000-000000000001') <> 0 THEN
    RAISE EXCEPTION 'product children survived product deletion' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 7: 租户 A 读不到、写不进、改删不了租户 B 的变体、价格、文案；删产品连带删除变体、价格、文案、版本、关联与媒体关系';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$ BEGIN
  IF (SELECT count(*) FROM product_variant WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 1
     OR (SELECT count(*) FROM price_tier WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 1 THEN
    RAISE EXCEPTION 'tenant B data affected' USING ERRCODE='T0001'; END IF;
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
