-- =====================================================================
-- 0500_d1_inquiry_intake.sql 的断言：询盘入口（inquiry、inquiry_item、inquiry_attachment、inquiry_event）
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-vn','Lamp VN Co., Ltd.','越南灯具厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-my','Kettle MY Sdn Bhd','马来西亚电水壶厂','MY','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','A 老板'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO site (id, tenant_id) VALUES
 ('aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001'),
 ('bbbbbbbb-3333-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002');
INSERT INTO product (id, tenant_id, name_zh, slug) VALUES
 ('aaaaaaaa-7777-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','LED 吸顶灯','led-ceiling-light'),
 ('bbbbbbbb-7777-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','电水壶','electric-kettle');
INSERT INTO inquiry (id, tenant_id, site_id, channel, message, buyer_email, idempotency_key, external_ref) VALUES
 ('aaaaaaaa-6666-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','WEB_FORM','Need 500 ceiling lights','buyer1@example.com','seed-a-0000000000000001',NULL),
 ('aaaaaaaa-6666-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001',NULL,'WHATSAPP','Price for 1000 pcs?',NULL,NULL,'wamid.A1'),
 ('bbbbbbbb-6666-0000-0000-000000000003','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-3333-0000-0000-000000000002','WEB_FORM','Need 50 kettles','buyer2@example.com','seed-b-0000000000000001',NULL);
INSERT INTO inquiry_item (tenant_id, inquiry_id, product_id, product_name, quantity, unit) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-6666-0000-0000-000000000003','bbbbbbbb-7777-0000-0000-000000000002','Electric kettle',50,'pcs');
INSERT INTO inquiry_attachment (id, tenant_id, inquiry_id, file_name, mime_type, size_bytes, sha256, storage_key) VALUES
 ('bbbbbbbb-8888-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-6666-0000-0000-000000000003','drawing.pdf','application/pdf',1000,repeat('b',64),'q/b/drawing.pdf');
INSERT INTO inquiry_event (tenant_id, inquiry_id, type, actor_type, payload) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-6666-0000-0000-000000000003','NOTE','SYSTEM','{"text":"B 的备注"}');
RESET ROLE;

-- ---------- 1. 取值与形状 ----------
SET ROLE app_platform;
DO $$
DECLARE s text;
BEGIN
  -- 状态取值与 packages/core 的 inquiryMachine.states 逐字一致
  FOREACH s IN ARRAY ARRAY['NEW','IN_PROGRESS','QUOTED','NEGOTIATING','WON','LOST','SPAM'] LOOP
    INSERT INTO inquiry (tenant_id, channel, message, status) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','MANUAL','状态 '||s, s);
  END LOOP;
  FOREACH s IN ARRAY ARRAY['TRIAGED','REPLIED','FOLLOW_UP','CLOSED'] LOOP
    BEGIN
      INSERT INTO inquiry (tenant_id, channel, message, status) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','MANUAL','旧状态', s);
      RAISE EXCEPTION 'old status % accepted', s USING ERRCODE='T0001';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 1a: 状态只能取 inquiryMachine 的七个值，旧值 TRIAGED、REPLIED、FOLLOW_UP 不再接受';

  INSERT INTO inquiry (tenant_id, channel, message) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_CHAT','聊天留资');
  INSERT INTO inquiry (tenant_id, channel, message) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','TELEGRAM','Telegram 进来的');
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, message) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','SMS','x');
    RAISE EXCEPTION 'unknown channel accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, message, quality_tier) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','MANUAL','x','HIGH');
    RAISE EXCEPTION 'unknown quality tier accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 评分必须带理由
    INSERT INTO inquiry (tenant_id, channel, message, quality_tier) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','MANUAL','x','HIGH_INTENT');
    RAISE EXCEPTION 'quality tier without reasons' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO inquiry (tenant_id, channel, message, quality_tier, quality_reasons)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','MANUAL','x','HIGH_INTENT','["has_quantity","business_email"]');
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, message, utm) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','MANUAL','x','{"source":"fb","gclid":"123"}');
    RAISE EXCEPTION 'utm with unknown key' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, message, buyer_country) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','MANUAL','x','vn');
    RAISE EXCEPTION 'lower-case country' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- D1-09 补全出的网站、时区
  INSERT INTO inquiry (tenant_id, channel, message, buyer_website, buyer_time_zone)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','MANUAL','x','https://acme.example','America/New_York');
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, message, buyer_website) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','MANUAL','x','acme.example');
    RAISE EXCEPTION 'website without scheme' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, message) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','MANUAL','   ');
    RAISE EXCEPTION 'blank message' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, message) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','MANUAL', repeat('x', 20001));
    RAISE EXCEPTION 'oversized message' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, message, idempotency_key) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','x','short');
    RAISE EXCEPTION 'short idempotency key' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1b: 渠道、质量评分、推广参数、国家代码、正文、幂等键的取值与形状受约束；评分必须带理由';
END $$;
RESET ROLE;

-- ---------- 2. 幂等：同一渠道同一外部编号、同一幂等键只入库一次 ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, message, external_ref) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WHATSAPP','重放','wamid.A1');
    RAISE EXCEPTION 'same external message stored twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, message, idempotency_key) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','重复提交','seed-a-0000000000000001');
    RAISE EXCEPTION 'same idempotency key stored twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- 幂等键只在租户内唯一
  INSERT INTO inquiry (tenant_id, channel, message, idempotency_key) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','WEB_FORM','另一个租户','seed-a-0000000000000001');
  RAISE NOTICE 'ok 2: 同一渠道同一外部消息编号、同一幂等键在租户内只能入库一次';
END $$;
RESET ROLE;

-- ---------- 3. 触发器：清理日期、写定不改、updated_at ----------
SET ROLE app_platform;
DO $$
DECLARE r record; v_id uuid;
BEGIN
  SELECT * INTO r FROM inquiry WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
  IF r.pii_purge_after <> ((r.received_at AT TIME ZONE 'UTC') + interval '12 months')::date THEN
    RAISE EXCEPTION 'normal inquiry purge date wrong: %', r.pii_purge_after USING ERRCODE='T0001'; END IF;
  INSERT INTO inquiry (tenant_id, channel, message, is_test) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','每日自测', true) RETURNING id INTO v_id;
  IF (SELECT pii_purge_after FROM inquiry WHERE id = v_id) <> (now() AT TIME ZONE 'UTC')::date + 30 THEN
    RAISE EXCEPTION 'test inquiry purge date wrong' USING ERRCODE='T0001'; END IF;
  INSERT INTO inquiry (tenant_id, channel, message, pii_purge_after) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','MANUAL','商户自定保留期','2027-06-30') RETURNING id INTO v_id;
  IF (SELECT pii_purge_after FROM inquiry WHERE id = v_id) <> '2027-06-30' THEN
    RAISE EXCEPTION 'explicit purge date overwritten' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3a: 没给清理日期时，正常询盘补 12 个月、测试询盘补 30 天；给了就按给的';

  UPDATE inquiry SET status = 'SPAM' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
  SELECT * INTO r FROM inquiry WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
  IF r.pii_purge_after <> (now() AT TIME ZONE 'UTC')::date + 30 THEN RAISE EXCEPTION 'spam purge date wrong' USING ERRCODE='T0001'; END IF;
  UPDATE inquiry SET status = 'NEW' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
  SELECT * INTO r FROM inquiry WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
  IF r.pii_purge_after <> ((r.received_at AT TIME ZONE 'UTC') + interval '12 months')::date THEN
    RAISE EXCEPTION 'rescued purge date wrong: %', r.pii_purge_after USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3b: 改成垃圾时清理日期改为 30 天后；人工捞回后回到 12 个月';

  BEGIN
    UPDATE inquiry SET channel = 'EMAIL' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
    RAISE EXCEPTION 'channel changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE inquiry SET idempotency_key = 'other-key-000000000000' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
    RAISE EXCEPTION 'idempotency key changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE inquiry SET external_ref = 'wamid.other' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000002';
    RAISE EXCEPTION 'external ref changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE inquiry SET is_test = true WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
    RAISE EXCEPTION 'test flag changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE inquiry SET tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002', site_id = NULL WHERE id = 'aaaaaaaa-6666-0000-0000-000000000002';
    RAISE EXCEPTION 'inquiry moved to another tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE inquiry SET updated_at = '2000-01-01', summary_zh = '买家要 500 个吸顶灯' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
  IF (SELECT updated_at FROM inquiry WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001') < now() - interval '1 minute' THEN
    RAISE EXCEPTION 'updated_at not touched' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3c: 租户、渠道、测试标记、外部编号、幂等键写定后不可改；updated_at 由触发器维护';
END $$;
RESET ROLE;

-- ---------- 4. 买家端：只能按列写入网站表单询盘，读不到 ----------
SET ROLE app_public;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
DO $$ BEGIN
  INSERT INTO inquiry (id, tenant_id, site_id, channel, idempotency_key, buyer_name, buyer_email, buyer_country, language,
                       message, consent, intake_signals, referrer_url, landing_url, utm, viewed_product_ids)
  VALUES ('aaaaaaaa-6666-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','WEB_FORM',
          'form-a-0000000000000009','John','john@buyer.example','US','en','Need 2000 LED panels, 4000K',
          '{"text_version":"v1","at":"2026-11-25T08:00:00Z"}','{"turnstile":"pass","honeypot":false}',
          'https://www.google.com/','https://lamp.example/products/led-ceiling-light','{"source":"google","medium":"organic"}',
          ARRAY['aaaaaaaa-7777-0000-0000-000000000001']::uuid[]);
  -- 重复提交：同一幂等键再来一次，ON CONFLICT DO NOTHING 不报错、不多一条
  -- （不写冲突列：写了列名要对那几列有 SELECT 权限，买家端只有 INSERT）
  INSERT INTO inquiry (tenant_id, site_id, channel, idempotency_key, buyer_email, message, consent)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','WEB_FORM',
          'form-a-0000000000000009','john@buyer.example','Need 2000 LED panels, 4000K','{"text_version":"v1"}')
  ON CONFLICT DO NOTHING;
  BEGIN  -- 指名冲突列要读权限：买家端没有
    INSERT INTO inquiry (tenant_id, channel, idempotency_key, message, consent)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','form-a-0000000000000009','again','{"text_version":"v1"}')
    ON CONFLICT (tenant_id, idempotency_key) DO NOTHING;
    RAISE EXCEPTION 'public has select privilege on conflict columns' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, idempotency_key, message, consent)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','form-a-0000000000000009','again','{"text_version":"v1"}');
    RAISE EXCEPTION 'public duplicate submission stored' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 4a: 买家端能提交网站表单询盘；同一幂等键重复提交只算一条';

  BEGIN
    INSERT INTO inquiry (tenant_id, channel, idempotency_key, message, consent, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','form-a-0000000000000010','x','{}','WON');
    RAISE EXCEPTION 'public wrote status' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, idempotency_key, message, consent, assignee_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','form-a-0000000000000011','x','{}','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'public wrote assignee' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, idempotency_key, message, consent, spam_score)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','form-a-0000000000000012','x','{}',0);
    RAISE EXCEPTION 'public wrote spam score' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, idempotency_key, message, consent, quality_tier, quality_reasons)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','form-a-0000000000000013','x','{}','HIGH_INTENT','[]');
    RAISE EXCEPTION 'public wrote quality tier' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, idempotency_key, message, consent, pii_purge_after)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','form-a-0000000000000014','x','{}','2099-01-01');
    RAISE EXCEPTION 'public wrote purge date' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, idempotency_key, message, consent, spam_reasons)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','form-a-0000000000000015','x','{}','[]');
    RAISE EXCEPTION 'public wrote spam reasons' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4b: 买家端写不了状态、负责人、垃圾评分与理由、质量评分、清理日期';

  BEGIN  -- 写别的租户
    INSERT INTO inquiry (tenant_id, channel, idempotency_key, message, consent)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','WEB_FORM','form-a-0000000000000016','x','{}');
    RAISE EXCEPTION 'public wrote another tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 只能是网站表单
    INSERT INTO inquiry (tenant_id, channel, idempotency_key, message, consent)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','EMAIL','form-a-0000000000000017','x','{}');
    RAISE EXCEPTION 'public wrote a non-form channel' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 必须带幂等键
    INSERT INTO inquiry (tenant_id, channel, message, consent) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','x','{}');
    RAISE EXCEPTION 'public submission without idempotency key' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 必须带同意记录
    INSERT INTO inquiry (tenant_id, channel, idempotency_key, message) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','form-a-0000000000000018','x');
    RAISE EXCEPTION 'public submission without consent' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 站点必须是本租户的
    INSERT INTO inquiry (tenant_id, site_id, channel, idempotency_key, message, consent)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-3333-0000-0000-000000000002','WEB_FORM','form-a-0000000000000019','x','{}');
    RAISE EXCEPTION 'public referenced another tenant site' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 4c: 买家端只能写当前租户、只能是网站表单、必须带幂等键与同意记录，站点必须是本租户的';

  BEGIN
    PERFORM 1 FROM inquiry LIMIT 1;
    RAISE EXCEPTION 'public reads inquiry' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE inquiry SET message = 'x';
    RAISE EXCEPTION 'public updates inquiry' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM inquiry;
    RAISE EXCEPTION 'public deletes inquiry' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry_event (tenant_id, inquiry_id, type, actor_type) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000009','NOTE','BUYER');
    RAISE EXCEPTION 'public writes inquiry_event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM inquiry_event LIMIT 1;
    RAISE EXCEPTION 'public reads inquiry_event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4d: 买家端读不到、改不了、删不了询盘，碰不到时间线';

  -- 条目与附件
  INSERT INTO inquiry_item (tenant_id, inquiry_id, product_id, product_name, quantity, unit, attributes, position)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000009','aaaaaaaa-7777-0000-0000-000000000001',
          'LED ceiling light',2000,'pcs','{"color_temperature":"4000K"}',0);
  INSERT INTO inquiry_attachment (tenant_id, inquiry_id, file_name, mime_type, size_bytes, sha256, storage_key)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000009','layout.png','image/png',204800,repeat('a',64),'q/a/layout.png');
  BEGIN
    INSERT INTO inquiry_item (tenant_id, inquiry_id, product_name) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-6666-0000-0000-000000000003','x');
    RAISE EXCEPTION 'public wrote item into another tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 本租户的行挂到别的租户的询盘上：组合外键拦下
    INSERT INTO inquiry_item (tenant_id, inquiry_id, product_name) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-6666-0000-0000-000000000003','x');
    RAISE EXCEPTION 'public item attached to another tenant inquiry' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry_attachment (tenant_id, inquiry_id, file_name, mime_type, size_bytes, sha256, storage_key, scan_status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000009','v.exe','application/octet-stream',10,repeat('c',64),'q/a/v.exe','CLEAN');
    RAISE EXCEPTION 'public wrote scan result' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry_attachment (tenant_id, inquiry_id, file_name, mime_type, size_bytes, sha256, storage_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000009','big.pdf','application/pdf',20971521,repeat('d',64),'q/a/big.pdf');
    RAISE EXCEPTION 'attachment over 20 MB' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM inquiry_item LIMIT 1;
    RAISE EXCEPTION 'public reads inquiry_item' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM inquiry_attachment LIMIT 1;
    RAISE EXCEPTION 'public reads inquiry_attachment' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4e: 买家端能写本租户询盘的条目与附件（附件不超过 20 MB、扫描结果只能是待扫描），读不到';
END $$;
RESET app.tenant_id;
DO $$ BEGIN
  BEGIN  -- 没有租户上下文时什么也写不进
    INSERT INTO inquiry (tenant_id, channel, idempotency_key, message, consent)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','form-a-0000000000000020','x','{}');
    RAISE EXCEPTION 'public wrote without tenant context' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4f: 买家端没有租户上下文时写不进';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$
DECLARE r record;
BEGIN
  IF (SELECT count(*) FROM inquiry WHERE idempotency_key = 'form-a-0000000000000009') <> 1 THEN
    RAISE EXCEPTION 'duplicate public submission stored' USING ERRCODE='T0001'; END IF;
  SELECT * INTO r FROM inquiry WHERE id = 'aaaaaaaa-6666-0000-0000-000000000009';
  IF r.status <> 'NEW' OR r.assignee_id IS NOT NULL OR r.is_test OR r.spam_score IS NOT NULL
     OR r.pii_purge_after <> ((r.received_at AT TIME ZONE 'UTC') + interval '12 months')::date THEN
    RAISE EXCEPTION 'public submission internal fields wrong' USING ERRCODE='T0001'; END IF;
  IF (SELECT scan_status FROM inquiry_attachment WHERE storage_key = 'q/a/layout.png') <> 'PENDING' THEN
    RAISE EXCEPTION 'public attachment not pending' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4g: 买家端提交的询盘只有一条，内部字段都是默认值（新、无负责人、12 个月清理），附件待扫描';
END $$;
RESET ROLE;

-- ---------- 5. 商户：租户隔离、时间线只增不改、附件扫描结果写不了 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM inquiry WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'cross-tenant inquiry read' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM inquiry_item) <> 1 OR (SELECT count(*) FROM inquiry_attachment) <> 1 THEN
    RAISE EXCEPTION 'tenant A sees wrong items or attachments' USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM inquiry_event WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'cross-tenant event read' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO inquiry_item (tenant_id, inquiry_id, product_id, product_name)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000009','bbbbbbbb-7777-0000-0000-000000000002','偷来的产品');
    RAISE EXCEPTION 'item referenced another tenant product' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry_item (tenant_id, inquiry_id, product_name) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-6666-0000-0000-000000000003','x');
    RAISE EXCEPTION 'tenant wrote item into another tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry_attachment (tenant_id, inquiry_id, file_name, mime_type, size_bytes, sha256, storage_key)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-6666-0000-0000-000000000003','x.pdf','application/pdf',1,repeat('e',64),'q/b/x.pdf');
    RAISE EXCEPTION 'tenant wrote attachment into another tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5a: 商户只看得到本租户的询盘、条目、附件、时间线；不能写别的租户，也不能引用别的租户的产品';

  INSERT INTO inquiry_attachment (tenant_id, inquiry_id, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','spec.xlsx',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',5000,repeat('f',64),'q/a/spec.xlsx','aaaaaaaa-1111-0000-0000-000000000001');
  BEGIN
    INSERT INTO inquiry_attachment (tenant_id, inquiry_id, file_name, mime_type, size_bytes, sha256, storage_key, scan_status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','y.pdf','application/pdf',1,repeat('0',64),'q/a/y.pdf','CLEAN');
    RAISE EXCEPTION 'tenant inserted a clean attachment' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE inquiry_attachment SET scan_status = 'CLEAN';
    RAISE EXCEPTION 'tenant marked attachment clean' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5b: 商户能补传附件，但写不了扫描结果';

  INSERT INTO inquiry_event (tenant_id, inquiry_id, type, actor_type, actor_id, payload)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000009','NOTE','USER','aaaaaaaa-1111-0000-0000-000000000001','{"text":"已电话联系"}');
  INSERT INTO inquiry_event (tenant_id, inquiry_id, type, actor_type, payload)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000009','MERGED','SYSTEM','{"into_conversation":"x"}');
  BEGIN
    INSERT INTO inquiry_event (tenant_id, inquiry_id, type, actor_type) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000009','DELETED','SYSTEM');
    RAISE EXCEPTION 'unknown event type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry_event (tenant_id, inquiry_id, type, actor_type) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000009','NOTE','USER');
    RAISE EXCEPTION 'user event without actor' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE inquiry_event SET payload = '{"text":"改过"}';
    RAISE EXCEPTION 'tenant updated timeline' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM inquiry_event;
    RAISE EXCEPTION 'tenant deleted timeline' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5c: 商户能往时间线加记录（类型与推动者受约束），不能改、不能删';
END $$;
RESET ROLE;

-- ---------- 6. 平台：扫描结果的推进；时间线谁都改不了；删询盘连带删除 ----------
SET ROLE app_platform;
DO $$
DECLARE r record;
BEGIN
  UPDATE inquiry_attachment SET scan_status = 'CLEAN', scanned_at = '2000-01-01' WHERE storage_key = 'q/a/layout.png';
  SELECT * INTO r FROM inquiry_attachment WHERE storage_key = 'q/a/layout.png';
  IF r.scanned_at < now() - interval '1 minute' THEN RAISE EXCEPTION 'scanned_at not stamped by db' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE inquiry_attachment SET scan_status = 'INFECTED' WHERE storage_key = 'q/a/spec.xlsx';
    RAISE EXCEPTION 'infected without detail' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE inquiry_attachment SET scan_status = 'INFECTED', scan_detail = 'Eicar-Test-Signature' WHERE storage_key = 'q/a/spec.xlsx';
  BEGIN
    UPDATE inquiry_attachment SET scan_status = 'CLEAN', scan_detail = NULL WHERE storage_key = 'q/a/spec.xlsx';
    RAISE EXCEPTION 'infected attachment whitewashed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE inquiry_attachment SET storage_key = 'q/a/other.png' WHERE storage_key = 'q/a/layout.png';
    RAISE EXCEPTION 'attachment file swapped' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 6a: 扫描结果由平台推进，扫描时间由数据库盖；带毒必须写明病毒名且是终态；文件信息写定不改';

  BEGIN
    UPDATE inquiry_event SET payload = '{}' WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'platform updated timeline' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  DELETE FROM inquiry WHERE id = 'bbbbbbbb-6666-0000-0000-000000000003';
  IF EXISTS (SELECT 1 FROM inquiry_item WHERE inquiry_id = 'bbbbbbbb-6666-0000-0000-000000000003')
     OR EXISTS (SELECT 1 FROM inquiry_attachment WHERE inquiry_id = 'bbbbbbbb-6666-0000-0000-000000000003')
     OR EXISTS (SELECT 1 FROM inquiry_event WHERE inquiry_id = 'bbbbbbbb-6666-0000-0000-000000000003') THEN
    RAISE EXCEPTION 'inquiry deletion left children behind' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6b: 时间线连平台也改不了；删除询盘（保留期到、买家要求删除）连带删除条目、附件、时间线';
END $$;
RESET ROLE;

-- ---------- 7. 登记 ----------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM table_registry WHERE table_name = 'inquiry' AND kind = 'TENANT' AND public_read AND NOT append_only) THEN
    RAISE EXCEPTION 'inquiry registry row wrong' USING ERRCODE='T0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM table_registry WHERE table_name = 'inquiry_event' AND kind = 'TENANT' AND NOT public_read) THEN
    RAISE EXCEPTION 'inquiry_event registry row wrong' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM table_registry WHERE table_name IN ('inquiry_item','inquiry_attachment') AND kind = 'TENANT' AND module = 'D1' AND public_read) <> 2 THEN
    RAISE EXCEPTION 'item/attachment registry rows wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 7: 登记簿：询盘、条目、附件登记为买家端可写的租户表，时间线不对买家端开放';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
