-- =====================================================================
-- 0320_b5_assets.sql 的断言：素材的四种来源与“只有实拍才能当真实呈现”、来源只能从实拍改走、
-- 权利确认只能是登录本人、替代文本与焦点的形状、派生文件的幂等与字幕确认、权利记录、跨租户隔离。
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
 ('bbbbbbbb-1111-0000-0000-000000000001','boss@kettle.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002','ADMIN'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000001','OWNER');
INSERT INTO source_file (id, tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key) VALUES
 ('a3200000-0000-0000-0000-0000000000f1','aaaaaaaa-0000-0000-0000-000000000001','PDF','license.pdf','application/pdf',1000, repeat('a',64),'t/a/license.pdf'),
 ('b3200000-0000-0000-0000-0000000000f1','bbbbbbbb-0000-0000-0000-000000000002','PDF','license.pdf','application/pdf',1000, repeat('b',64),'t/b/license.pdf');
INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256) VALUES
 ('a3200000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','IMAGE','UPLOADED','a/1.jpg','image/jpeg',100, repeat('1',64)),
 ('b3200000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','IMAGE','UPLOADED','b/1.jpg','image/jpeg',100, repeat('2',64));
INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, width, height, storage_key, mime_type, size_bytes) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','b3200000-0000-0000-0000-000000000001','RESPONSIVE','WEBP',800,600,'b/1-800.webp','image/webp',50);
INSERT INTO asset_rights (tenant_id, asset_id, kind, confirmed_by) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','b3200000-0000-0000-0000-000000000001','PORTRAIT_CONSENT','bbbbbbbb-1111-0000-0000-000000000001');
INSERT INTO product (id, tenant_id, name_zh, slug) VALUES
 ('a3200000-0000-0000-0000-0000000000c1','aaaaaaaa-0000-0000-0000-000000000001','面板灯','panel-light');
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';

-- ---------- 1. 四种来源；只有实拍才能当真实呈现 ----------
DO $$ BEGIN
  -- 授权图库不需要模型
  INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256)
  VALUES ('a3200000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','IMAGE','LICENSED_STOCK','a/2.jpg','image/jpeg',100, repeat('3',64));
  BEGIN
    INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','IMAGE','AI_GENERATED','k','image/png',1, repeat('4',64));
    RAISE EXCEPTION 'AI asset without model' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','IMAGE','SCRAPED','k','image/png',1, repeat('4',64));
    RAISE EXCEPTION 'unknown origin accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 图库图不能当实拍
    UPDATE asset SET is_factual_depiction = true WHERE id = 'a3200000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'stock image marked as factual' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 基线约束保留：AI 编辑的不能当实拍或证书
    INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, ai_model, is_factual_depiction)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','IMAGE','AI_EDITED','k','image/png',1, repeat('5',64),'img-model',true);
    RAISE EXCEPTION 'AI-edited image marked as factual' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE asset SET is_factual_depiction = true WHERE id = 'a3200000-0000-0000-0000-000000000001';
  RAISE NOTICE 'ok 1: 来源四种（含授权图库）；AI 来源要记模型；只有实拍上传的才能标为真实呈现';
END $$;

-- ---------- 2. 来源只能从实拍改走；当主图在用的不能改成非实拍 ----------
INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, ai_model) VALUES
 ('a3200000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','IMAGE','AI_GENERATED','a/3.png','image/png',100, repeat('6',64),'img-model'),
 ('a3200000-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','IMAGE','UPLOADED','a/4.jpg','image/jpeg',100, repeat('7',64),NULL);
INSERT INTO product_asset (tenant_id, product_id, asset_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a3200000-0000-0000-0000-0000000000c1','a3200000-0000-0000-0000-000000000001','MAIN');
DO $$ BEGIN
  BEGIN
    UPDATE asset SET origin = 'UPLOADED', ai_model = NULL WHERE id = 'a3200000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'AI image relabelled as real' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE asset SET origin = 'UPLOADED' WHERE id = 'a3200000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'stock image relabelled as real' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 主图在用
    UPDATE asset SET origin = 'AI_EDITED', ai_model = 'img-model', is_factual_depiction = false WHERE id = 'a3200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'main image relabelled as AI' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 没在当主图的实拍图，事后识别出 AI 标记：可以改成 AI 编辑
  UPDATE asset SET origin = 'AI_EDITED', ai_model = 'img-model' WHERE id = 'a3200000-0000-0000-0000-000000000004';
  RAISE NOTICE 'ok 2: 来源不能改成实拍；正被用作产品主图的实拍图不能改成非实拍；别的实拍图可以改成 AI 编辑';
END $$;

-- ---------- 3. 权利确认、替代文本、焦点、派生、合成比对 ----------
DO $$ BEGIN
  BEGIN
    UPDATE asset SET rights_issues = '{TRADEMARK}' WHERE id = 'a3200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown rights issue' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE asset SET rights_issues = '{THIRD_PARTY_LOGO,FACE}' WHERE id = 'a3200000-0000-0000-0000-000000000001';
  BEGIN  -- 替别人确认
    UPDATE asset SET rights_confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000002', rights_confirmed_at = now()
    WHERE id = 'a3200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'rights confirmed on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE asset SET rights_confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001' WHERE id = 'a3200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'rights confirmer without time' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE asset SET rights_confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001', rights_confirmed_at = now()
  WHERE id = 'a3200000-0000-0000-0000-000000000001';
  BEGIN
    UPDATE asset SET alt_text = '{"klingon":"x"}' WHERE id = 'a3200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'alt text in unknown locale' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE asset SET alt_text = '{"en":""}' WHERE id = 'a3200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'empty alt text' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE asset SET alt_text = '{"en":"600x600 LED panel light","vi":"Đèn panel LED 600x600"}' WHERE id = 'a3200000-0000-0000-0000-000000000001';
  BEGIN
    UPDATE asset SET focal_x = 0.5 WHERE id = 'a3200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'focal x without y' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE asset SET focal_x = 1.5, focal_y = 0.5 WHERE id = 'a3200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'focal point outside the image' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE asset SET focal_x = 0.5, focal_y = 0.4 WHERE id = 'a3200000-0000-0000-0000-000000000001';
  BEGIN  -- 不能派生自别的租户的素材
    INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, ai_model, derived_from_asset_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','IMAGE','AI_EDITED','k','image/png',1, repeat('8',64),'img-model','b3200000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'derived from another tenant''s asset' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 产品区域比对只对 AI 编辑
    UPDATE asset SET product_integrity_check = 'PASSED' WHERE id = 'a3200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'integrity check on a real photo' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 场景合成：派生自实拍图、标为 AI 编辑、带比对结果
  INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, ai_model, derived_from_asset_id, product_integrity_check)
  VALUES ('a3200000-0000-0000-0000-000000000005','aaaaaaaa-0000-0000-0000-000000000001','IMAGE','AI_EDITED','a/5.png','image/png',100, repeat('9',64),
          'scene-model','a3200000-0000-0000-0000-000000000001','PASSED');
  BEGIN
    UPDATE asset SET gallery_group = 'CANTEEN' WHERE id = 'a3200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown gallery group' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE asset SET gallery_group = 'WORKSHOP', quality_score = 0.875, phash = -1234567890123 WHERE id = 'a3200000-0000-0000-0000-000000000001';
  RAISE NOTICE 'ok 3: 权利问题取值受约束、确认人只能是本人且与时刻成对；替代文本限定语言与非空；焦点成对且在图内；不能派生自别的租户；比对结果只属于 AI 编辑';
END $$;

-- ---------- 4. 派生文件 ----------
INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, width, height, storage_key, mime_type, size_bytes) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a3200000-0000-0000-0000-000000000001','RESPONSIVE','AVIF',800,600,'a/1-800.avif','image/avif',40);
INSERT INTO asset_rendition (id, tenant_id, asset_id, purpose, format, locale, storage_key, mime_type, size_bytes) VALUES
 ('a3200000-0000-0000-0000-0000000000d1','aaaaaaaa-0000-0000-0000-000000000001','a3200000-0000-0000-0000-000000000001','SUBTITLE','VTT','en','a/1.en.vtt','text/vtt',3);
DO $$ BEGIN
  BEGIN  -- 重跑生成任务：同一规格不重复
    INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, width, height, storage_key, mime_type, size_bytes)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3200000-0000-0000-0000-000000000001','RESPONSIVE','AVIF',800,600,'again','image/avif',40);
    RAISE EXCEPTION 'duplicate rendition' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, storage_key, mime_type, size_bytes)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3200000-0000-0000-0000-000000000001','SUBTITLE','VTT','k','text/vtt',3);
    RAISE EXCEPTION 'subtitle without locale' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, width, height, locale, storage_key, mime_type, size_bytes)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3200000-0000-0000-0000-000000000001','RESPONSIVE','WEBP',400,300,'en','k','image/webp',3);
    RAISE EXCEPTION 'image rendition with locale' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, storage_key, mime_type, size_bytes)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3200000-0000-0000-0000-000000000001','TRANSCODE','WEBP','k','image/webp',3);
    RAISE EXCEPTION 'transcode to an image format' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 只有字幕需要确认
    INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, width, height, storage_key, mime_type, size_bytes, confirmed_by, confirmed_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3200000-0000-0000-0000-000000000001','FAVICON','ICO',32,32,'k','image/x-icon',3,'aaaaaaaa-1111-0000-0000-000000000001',now());
    RAISE EXCEPTION 'confirmation on a non-subtitle' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE asset_rendition SET confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000002', confirmed_at = now() WHERE id = 'a3200000-0000-0000-0000-0000000000d1';
    RAISE EXCEPTION 'subtitle confirmed on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE asset_rendition SET confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001', confirmed_at = now() WHERE id = 'a3200000-0000-0000-0000-0000000000d1';
  BEGIN  -- 不能给别的租户的素材做派生
    INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, width, height, storage_key, mime_type, size_bytes)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','b3200000-0000-0000-0000-000000000001','RESPONSIVE','JPEG',100,100,'k','image/jpeg',3);
    RAISE EXCEPTION 'rendition of another tenant''s asset' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 4: 派生文件同一规格只一份；用途与格式对得上；字幕要语言、只有字幕要确认且只能本人确认；不能挂到别的租户的素材上';
END $$;

-- ---------- 5. 权利记录 ----------
DO $$ BEGIN
  BEGIN  -- 图库授权要写明图库与授权编号
    INSERT INTO asset_rights (tenant_id, asset_id, kind, confirmed_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3200000-0000-0000-0000-000000000002','STOCK_LICENSE','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'stock license without licensor' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO asset_rights (tenant_id, asset_id, kind, licensor, license_ref)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3200000-0000-0000-0000-000000000002','STOCK_LICENSE','StockCo','L-1');
    RAISE EXCEPTION 'rights record without confirmer' USING ERRCODE='T0001';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO asset_rights (tenant_id, asset_id, kind, licensor, license_ref, confirmed_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3200000-0000-0000-0000-000000000002','STOCK_LICENSE','StockCo','L-1','aaaaaaaa-1111-0000-0000-000000000002');
    RAISE EXCEPTION 'rights confirmed on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO asset_rights (tenant_id, asset_id, kind, licensor, license_ref, confirmed_by, evidence_source_file_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3200000-0000-0000-0000-000000000002','STOCK_LICENSE','StockCo','L-1',
            'aaaaaaaa-1111-0000-0000-000000000001','b3200000-0000-0000-0000-0000000000f1');
    RAISE EXCEPTION 'evidence from another tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  INSERT INTO asset_rights (tenant_id, asset_id, kind, licensor, license_ref, valid_until, confirmed_by, evidence_source_file_id)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a3200000-0000-0000-0000-000000000002','STOCK_LICENSE','StockCo','L-1','2027-12-31',
          'aaaaaaaa-1111-0000-0000-000000000001','a3200000-0000-0000-0000-0000000000f1');
  RAISE NOTICE 'ok 5: 权利记录：图库授权要写明来源与编号；必须有确认人且只能是本人；授权书不能引用别的租户的文件';
END $$;
-- 删授权书原件：权利记录保留、不再指向原件
DELETE FROM source_file WHERE id = 'a3200000-0000-0000-0000-0000000000f1';
-- 删合成所依据的实拍图：合成图保留、不再指向原图（先解除主图关系）
DELETE FROM product_asset WHERE asset_id = 'a3200000-0000-0000-0000-000000000001';
DELETE FROM asset WHERE id = 'a3200000-0000-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT evidence_source_file_id FROM asset_rights WHERE asset_id = 'a3200000-0000-0000-0000-000000000002') IS NOT NULL THEN
    RAISE EXCEPTION 'rights evidence pointer not cleared' USING ERRCODE='T0001'; END IF;
  IF (SELECT derived_from_asset_id FROM asset WHERE id = 'a3200000-0000-0000-0000-000000000005') IS NOT NULL THEN
    RAISE EXCEPTION 'derived pointer not cleared' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM asset_rendition) <> 0 THEN
    RAISE EXCEPTION 'renditions survived their asset' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6: 删原件、删原图时依附它的记录保留但不再指向它；派生文件随素材删除';
END $$;

-- ---------- 7. 跨租户 ----------
DO $$ BEGIN
  IF (SELECT count(*) FROM asset WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 0
     OR (SELECT count(*) FROM asset_rendition WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 0
     OR (SELECT count(*) FROM asset_rights WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 0 THEN
    RAISE EXCEPTION 'cross-tenant read' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, width, height, storage_key, mime_type, size_bytes)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','b3200000-0000-0000-0000-000000000001','RESPONSIVE','JPEG',10,10,'k','image/jpeg',3);
    RAISE EXCEPTION 'cross-tenant rendition insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO asset_rights (tenant_id, asset_id, kind, confirmed_by)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','b3200000-0000-0000-0000-000000000001','LOGO_PERMISSION','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'cross-tenant rights insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE asset SET alt_text = '{"en":"hijacked"}' WHERE id = 'b3200000-0000-0000-0000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant asset update' USING ERRCODE='T0001'; END IF;
  DELETE FROM asset_rights WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant rights delete' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 7: 租户 A 读不到、写不进、改删不了租户 B 的素材、派生文件与权利记录';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
