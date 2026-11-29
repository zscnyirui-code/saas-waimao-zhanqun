-- =====================================================================
-- 0610_e1_quote.sql 的断言：报价单据、行项目与合计、发送与连续编号、发出版本、买家链接、版本、过期、订单、条款模板
-- 任何一条不满足都以 SQLSTATE T0001 报错；最后一条 NOTICE 是“全部测试通过”。
-- 整个脚本在同一个事务里跑，now() 不变：“过了有效期”“冷静期已过”用所有者临时停掉守卫、把时间改到过去来模拟。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据 ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-0000000000e1','e1-lamp-vn','Lamp VN Co., Ltd.','越南灯具厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-0000000000e1','e1-fan-my','Fan MY Sdn Bhd','马来西亚风扇厂','MY','lighting','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-0000000000a1','owner@e1a.example','A 所有者'),
 ('aaaaaaaa-1111-0000-0000-0000000000a2','admin@e1a.example','A 管理员'),
 ('aaaaaaaa-1111-0000-0000-0000000000a3','sales@e1a.example','A 业务'),
 ('aaaaaaaa-1111-0000-0000-0000000000a4','viewer@e1a.example','A 只读'),
 ('bbbbbbbb-1111-0000-0000-0000000000b1','owner@e1b.example','B 所有者');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-1111-0000-0000-0000000000a1','OWNER'),
 ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-1111-0000-0000-0000000000a2','ADMIN'),
 ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-1111-0000-0000-0000000000a3','SALES'),
 ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-1111-0000-0000-0000000000a4','VIEWER'),
 ('bbbbbbbb-0000-0000-0000-0000000000e1','bbbbbbbb-1111-0000-0000-0000000000b1','OWNER');
INSERT INTO product (id, tenant_id, name_zh, slug) VALUES
 ('aaaaaaaa-5000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000e1','LED 吸顶灯','led-ceiling-light');
RESET ROLE;

-- B 有一份自己的报价草稿
SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-0000000000e1';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-0000000000b1';
INSERT INTO quote (id, tenant_id, kind, currency, created_by)
VALUES ('bbbbbbbb-7000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-0000000000e1','QUOTE','MYR','bbbbbbbb-1111-0000-0000-0000000000b1');

-- A 的两个收款账户：一个冷静期已过并启用，一个还在冷静期
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-0000000000e1';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-0000000000a1';
INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                            created_by, created_mfa_at, cooling_off_until) VALUES
 ('aaaaaaaa-6100-0000-0000-0000000000e1','aaaaaaaa-0000-0000-0000-0000000000e1','Lamp VN Co., Ltd.','Vietcombank','VN','USD','1234',
  decode(repeat('a5', 40), 'hex'), sha256('e1-acct-1'::bytea),'aaaaaaaa-1111-0000-0000-0000000000a1', now(), now()),
 ('aaaaaaaa-6100-0000-0000-0000000000e2','aaaaaaaa-0000-0000-0000-0000000000e1','Lamp VN Co., Ltd.','HSBC Vietnam','VN','USD','5678',
  decode(repeat('a6', 40), 'hex'), sha256('e1-acct-2'::bytea),'aaaaaaaa-1111-0000-0000-0000000000a1', now(), now());
RESET ROLE;
ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
SET ROLE app_platform;
UPDATE payout_account SET created_at = now() - interval '25 hours', cooling_off_until = now() - interval '1 hour'
WHERE id = 'aaaaaaaa-6100-0000-0000-0000000000e1';
RESET ROLE;
ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;
SET ROLE app_user;
UPDATE payout_account SET status = 'ACTIVE' WHERE id = 'aaaaaaaa-6100-0000-0000-0000000000e1';

-- 以 A 的业务身份起草
SET app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000a3';

-- ---------- 1. 草稿与行项目：合计由生成列精确复算，总额由数据库按行累计 ----------
INSERT INTO quote (id, tenant_id, kind, currency, incoterm, incoterm_place, payment_terms, lead_time, created_by)
VALUES ('aaaaaaaa-7000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000e1','PROFORMA','USD','FOB','Hai Phong',
        '30% T/T deposit, 70% before shipment','25-30 days after deposit','aaaaaaaa-1111-0000-0000-0000000000a3');
INSERT INTO quote_line (id, tenant_id, quote_id, position, kind, product_id, description, quantity, unit, unit_price_minor, price_source) VALUES
 ('aaaaaaaa-7100-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000001',0,'ITEM',
  'aaaaaaaa-5000-0000-0000-000000000001','LED ceiling light 24W', 2.5,'sets', 1999,'MANUAL'),
 ('aaaaaaaa-7100-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000001',1,'ITEM',
  NULL,'Custom logo printing', 100,'pcs', 350,'MANUAL'),
 ('aaaaaaaa-7100-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000001',2,'SHIPPING',
  NULL,'Sea freight to port', 1,NULL, 12000,'MANUAL');
-- AI 预填的一行：没有价格依据，单价留空
INSERT INTO quote_line (id, tenant_id, quote_id, position, description, quantity, unit, source_refs) VALUES
 ('aaaaaaaa-7100-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000001',3,
  'Mounting bracket', 50,'pcs','{"quantity": {"from": "inquiry_item"}}');
DO $$ BEGIN
  IF (SELECT amount_minor FROM quote_line WHERE id = 'aaaaaaaa-7100-0000-0000-000000000001') <> 4998 THEN
    RAISE EXCEPTION '2.5 × 1999 应当四舍五入为 4998' USING ERRCODE='T0001'; END IF;
  IF (SELECT amount_minor FROM quote_line WHERE id = 'aaaaaaaa-7100-0000-0000-000000000004') IS NOT NULL THEN
    RAISE EXCEPTION '没有单价的行不应有合计' USING ERRCODE='T0001'; END IF;
  IF (SELECT total_minor FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001') <> 4998 + 35000 + 12000 THEN
    RAISE EXCEPTION '总额没有按行累计' USING ERRCODE='T0001'; END IF;
  UPDATE quote_line SET quantity = 3 WHERE id = 'aaaaaaaa-7100-0000-0000-000000000001';
  UPDATE quote SET total_minor = 1 WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
  IF (SELECT total_minor FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001') <> 5997 + 35000 + 12000 THEN
    RAISE EXCEPTION '改数量后总额没重算，或直接写总额生效了' USING ERRCODE='T0001'; END IF;
  IF (SELECT total_minor FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001')
     <> (SELECT sum(round(quantity * unit_price_minor)) FROM quote_line WHERE quote_id = 'aaaaaaaa-7000-0000-0000-000000000001') THEN
    RAISE EXCEPTION '总额与各行复算的结果不一致' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1a: 合计 = round(数量 × 单价)；总额由数据库按行累计，直接写无效，可精确复算';
END $$;
DO $$ BEGIN
  BEGIN
    INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000001','x', 1, 100,'PRICE_TIER');
    RAISE EXCEPTION '取自阶梯价却没记哪一档' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000001','x', 1, 100);
    RAISE EXCEPTION '有单价却没写依据' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000001','x', 1, -100,'MANUAL');
    RAISE EXCEPTION '单价是负数' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000001','x', 0, 100,'MANUAL');
    RAISE EXCEPTION '数量是零' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source, amount_minor)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000001','x', 1, 100,'MANUAL', 999);
    RAISE EXCEPTION '合计被直接写入' USING ERRCODE='T0001';
  EXCEPTION WHEN generated_always THEN NULL;
  END;
  BEGIN
    INSERT INTO quote_line (tenant_id, quote_id, kind, product_id, description, quantity, unit_price_minor, price_source)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000001','SHIPPING',
            'aaaaaaaa-5000-0000-0000-000000000001','x', 1, 100,'MANUAL');
    RAISE EXCEPTION '运费行挂了产品' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 创建人必须是本人
    INSERT INTO quote (tenant_id, kind, currency, created_by)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','QUOTE','USD','aaaaaaaa-1111-0000-0000-0000000000a1');
    RAISE EXCEPTION '冒用别人的名义建报价' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO quote (tenant_id, kind, currency, status) VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','QUOTE','USD','SENT');
    RAISE EXCEPTION '报价没从草稿开始' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000a4';   -- 只读成员没有 quote.create
  BEGIN
    INSERT INTO quote (tenant_id, kind, currency) VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','QUOTE','USD');
    RAISE EXCEPTION '只读成员建了报价' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000a3';
  RAISE NOTICE 'ok 1b: 阶梯价要记档位、单价要写依据、金额非负、数量为正、合计不能直接写、运费行不挂产品、草稿起步、创建人本人、只读成员建不了报价';
END $$;

-- ---------- 2. 跨租户：读不到、改不了、挂不进 ----------
DO $$
DECLARE n int;
BEGIN
  IF (SELECT count(*) FROM quote WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-0000000000e1') <> 0 THEN
    RAISE EXCEPTION '读到了别的租户的报价' USING ERRCODE='T0001'; END IF;
  UPDATE quote SET notes = 'x' WHERE id = 'bbbbbbbb-7000-0000-0000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION '改到了别的租户的报价' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO quote_line (tenant_id, quote_id, description, quantity)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','bbbbbbbb-7000-0000-0000-000000000001','x', 1);
    RAISE EXCEPTION '行项目挂到了别的租户的报价上' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO quote_line (tenant_id, quote_id, description, quantity)
    VALUES ('bbbbbbbb-0000-0000-0000-0000000000e1','bbbbbbbb-7000-0000-0000-000000000001','x', 1);
    RAISE EXCEPTION '写进了别的租户的行项目' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO quote (tenant_id, kind, currency, payout_account_id)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','PROFORMA','USD','bbbbbbbb-6100-0000-0000-000000000001');
    RAISE EXCEPTION '引用了别的租户的收款账户' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2: 别的租户的报价读不到、改不了；行项目与收款账户不能跨租户引用';
END $$;

-- R-038：quote.send 是可授权格（SALES 默认 G），业务 a3 由所有者单独授权后才能发报价
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-0000000000e1';
SET app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000a1';
INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by)
SELECT 'aaaaaaaa-0000-0000-0000-0000000000e1', m.id, 'quote.send', 'aaaaaaaa-1111-0000-0000-0000000000a1'::uuid
  FROM membership m WHERE m.tenant_id = 'aaaaaaaa-0000-0000-0000-0000000000e1' AND m.user_id = 'aaaaaaaa-1111-0000-0000-0000000000a3';
SELECT set_config('app.user_id', 'aaaaaaaa-1111-0000-0000-0000000000a3', false);
-- ---------- 3. 发送（E1-04、E1-05、E1-08）：本人批准、行项目都有价、有效期、链接、锁定的收款账户、连续编号 ----------
DO $$ BEGIN
  BEGIN
    UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000a3', valid_until = now() + interval '30 days',
           public_token_hash = sha256(convert_to('tok-e1-a-proforma-0001-xxxxxxxx', 'UTF8'))
    WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '有行没单价也发出去了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3a: 有没定价的行（AI 预填留空的）时发不出去';
END $$;
UPDATE quote_line SET unit_price_minor = 200, price_source = 'MANUAL' WHERE id = 'aaaaaaaa-7100-0000-0000-000000000004';
DO $$ BEGIN
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000a4';
  BEGIN
    UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000a4', valid_until = now() + interval '30 days',
           public_token_hash = sha256(convert_to('tok-e1-a-proforma-0001-xxxxxxxx', 'UTF8'))
    WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '只读成员发出了报价' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SET LOCAL app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000a3';
  BEGIN
    UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000a1', valid_until = now() + interval '30 days',
           public_token_hash = sha256(convert_to('tok-e1-a-proforma-0001-xxxxxxxx', 'UTF8'))
    WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '批准人不是本人也发出去了' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000a3',
           public_token_hash = sha256(convert_to('tok-e1-a-proforma-0001-xxxxxxxx', 'UTF8'))
    WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '没有有效期也发出去了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000a3', valid_until = now() + interval '30 days'
    WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '没有买家链接也发出去了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000a3', valid_until = now() + interval '30 days',
           public_token_hash = sha256(convert_to('tok-e1-a-proforma-0001-xxxxxxxx', 'UTF8')),
           payout_account_id = 'aaaaaaaa-6100-0000-0000-0000000000e2'
    WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '形式发票选了还在冷静期的收款账户' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3b: 只读成员不能发；批准人必须是本人；要有效期、买家链接；收款账户只能选已锁定的';
END $$;
RESET ROLE;
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000a3', valid_until = now() + interval '30 days',
           public_token_hash = sha256(convert_to('tok-e1-a-proforma-0001-xxxxxxxx', 'UTF8'))
    WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '平台替商户发出了报价' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3c: 平台（以及任何自动化）发不了报价';
END $$;
RESET ROLE;
SET ROLE app_user;
UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000a3', valid_until = now() + interval '30 days',
       public_token_hash = sha256(convert_to('tok-e1-a-proforma-0001-xxxxxxxx', 'UTF8')),
       payout_account_id = 'aaaaaaaa-6100-0000-0000-0000000000e1', number_seq = NULL
WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
-- 发出版本：应用传错的编号、总额都不算，由数据库从报价拷贝；内容哈希由数据库算
INSERT INTO quote_version (tenant_id, quote_id, kind, number, revision, currency, total_minor, approved_by, document, content_sha256, pdf_files)
VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000001','QUOTE','FAKE-1', 9,'EUR', 1,
        'aaaaaaaa-1111-0000-0000-0000000000a1','{"seller": "Lamp VN Co., Ltd.", "lines": 4, "payout": {"bank": "Vietcombank", "last4": "1234"}}',
        decode(repeat('00', 32), 'hex'),'{"en": {"storage_key": "q/a/pi-1-en.pdf"}}');
DO $$
DECLARE r record;
BEGIN
  SELECT q.number, q.number_seq, q.sent_at, q.total_minor, v.number AS vnum, v.revision AS vrev, v.total_minor AS vtotal, v.currency AS vcur,
         v.approved_by AS vappr, v.content_sha256, v.document, v.payout_fingerprint
    INTO r FROM quote q JOIN quote_version v ON v.quote_id = q.id WHERE q.id = 'aaaaaaaa-7000-0000-0000-000000000001';
  IF r.number <> 'PI-' || extract(year FROM now() AT TIME ZONE 'UTC')::int || '-0001' THEN
    RAISE EXCEPTION '编号不对：%', r.number USING ERRCODE='T0001'; END IF;
  IF r.sent_at <> now() THEN RAISE EXCEPTION '发送时间不是数据库盖的' USING ERRCODE='T0001'; END IF;
  IF r.vnum <> r.number OR r.vrev <> 1 OR r.vtotal <> r.total_minor OR r.vtotal <> 5997 + 35000 + 12000 + 10000 OR r.vcur <> 'USD'
     OR r.vappr <> 'aaaaaaaa-1111-0000-0000-0000000000a3' THEN
    RAISE EXCEPTION '发出版本的编号、版本、总额、币种、批准人不是从报价拷贝的' USING ERRCODE='T0001'; END IF;
  IF r.content_sha256 <> sha256(convert_to(r.document::text, 'UTF8')) THEN
    RAISE EXCEPTION '内容哈希不是数据库算的' USING ERRCODE='T0001'; END IF;
  IF r.payout_fingerprint <> sha256('e1-acct-1'::bytea) THEN
    RAISE EXCEPTION '发出版本没记下收款账户的指纹' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3d: 首次发送分配连续编号、盖发送时间；发出版本的关键列由数据库拷贝、内容哈希由数据库算、记下收款账户指纹';
END $$;

-- 第二份形式发票、第一份报价单：编号各自连续
INSERT INTO quote (id, tenant_id, kind, currency) VALUES
 ('aaaaaaaa-7000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-0000000000e1','PROFORMA','USD'),
 ('aaaaaaaa-7000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-0000000000e1','QUOTE','USD'),
 ('aaaaaaaa-7000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-0000000000e1','QUOTE','USD');
INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES
 ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000002','Sample LED panel', 2, 3000,'MANUAL'),
 ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000003','LED tube 18W', 1000, 150,'MANUAL'),
 ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000004','LED bulb 9W', 500, 80,'MANUAL');
UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000a3', valid_until = now() + interval '30 days',
       public_token_hash = sha256(convert_to('tok-e1-a-proforma-0002-yyyyyyyy', 'UTF8'))
WHERE id = 'aaaaaaaa-7000-0000-0000-000000000002';
INSERT INTO quote_version (tenant_id, quote_id, document)
VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000002','{"seller": "Lamp VN Co., Ltd.", "rev": 1}');
UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000a3', valid_until = now() + interval '1 day',
       public_token_hash = sha256(convert_to('tok-e1-a-quote-0001-zzzzzzzzzz', 'UTF8'))
WHERE id = 'aaaaaaaa-7000-0000-0000-000000000003';
INSERT INTO quote_version (tenant_id, quote_id, document)
VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000003','{"seller": "Lamp VN Co., Ltd."}');

-- 发出却不写发出版本：提交时被拦（这里用 SET CONSTRAINTS 提前核对）；被拦下的那次没有占掉编号
DO $$ BEGIN
  BEGIN
    UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000a3', valid_until = now() + interval '30 days',
           public_token_hash = sha256(convert_to('tok-e1-a-quote-0002-wwwwwwwwww', 'UTF8'))
    WHERE id = 'aaaaaaaa-7000-0000-0000-000000000004';
    SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
    RAISE EXCEPTION '发出的报价没有发出版本也能提交' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT status FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000004') <> 'DRAFT' THEN
    RAISE EXCEPTION '被拦下的发送没有回滚' USING ERRCODE='T0001'; END IF;
  IF (SELECT number FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000002') <> 'PI-' || extract(year FROM now() AT TIME ZONE 'UTC')::int || '-0002'
     OR (SELECT number FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000003') <> 'QT-' || extract(year FROM now() AT TIME ZONE 'UTC')::int || '-0001' THEN
    RAISE EXCEPTION '编号没有按类型各自连续' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3e: 编号按类型各自连续；发出却不写发出版本会在提交时被拦';
END $$;
SET CONSTRAINTS quote_issued_has_version DEFERRED;
UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000a3', valid_until = now() + interval '30 days',
       public_token_hash = sha256(convert_to('tok-e1-a-quote-0002-wwwwwwwwww', 'UTF8'))
WHERE id = 'aaaaaaaa-7000-0000-0000-000000000004';
INSERT INTO quote_version (tenant_id, quote_id, document)
VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000004','{"seller": "Lamp VN Co., Ltd."}');
DO $$ BEGIN
  IF (SELECT number FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000004') <> 'QT-' || extract(year FROM now() AT TIME ZONE 'UTC')::int || '-0002' THEN
    RAISE EXCEPTION '被拦下的发送占掉了编号' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3f: 号码不跳：被拦下的那次没有占号';
END $$;

-- ---------- 4. 发出后内容冻结；商户删不掉；发出版本不可改 ----------
DO $$ BEGIN
  BEGIN
    UPDATE quote SET notes = '偷偷改一下' WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '已发出的报价内容被改了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE quote_line SET unit_price_minor = 1 WHERE id = 'aaaaaaaa-7100-0000-0000-000000000001';
    RAISE EXCEPTION '已发出的报价的行项目被改了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000001','extra', 1, 1,'MANUAL');
    RAISE EXCEPTION '已发出的报价加了行' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    DELETE FROM quote_line WHERE id = 'aaaaaaaa-7100-0000-0000-000000000002';
    RAISE EXCEPTION '已发出的报价删了行' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    DELETE FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '商户删掉了已发出的报价' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 商户角色根本没有改的权限；平台角色有权限也被触发器拦下（见 8）
    UPDATE quote_version SET document = '{"seller": "Fake"}' WHERE quote_id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '发出版本被改了' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM quote_version WHERE quote_id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '商户删掉了发出版本' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO quote_version (tenant_id, quote_id, document)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000001','{"seller": "again"}');
    RAISE EXCEPTION '一个报价有了两份发出版本' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 买家的痕迹商户写不了，查看与接受也只能由买家推动
    UPDATE quote SET status = 'ACCEPTED' WHERE id = 'aaaaaaaa-7000-0000-0000-000000000002';
    RAISE EXCEPTION '商户替买家接受了报价' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE quote_comment SET body = '伪造的买家留言' WHERE quote_id = 'aaaaaaaa-7000-0000-0000-000000000002';
    RAISE EXCEPTION '商户改了买家留言' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- 换掉买家链接（作废旧链接）是允许的
  UPDATE quote SET public_token_hash = sha256(convert_to('tok-e1-a-quote-0002-rotated-000', 'UTF8')) WHERE id = 'aaaaaaaa-7000-0000-0000-000000000004';
  RAISE NOTICE 'ok 4: 发出后内容与行项目冻结、商户删不掉；发出版本不可改不可删、只有一份；查看接受留言只能买家写；可以换链接';
END $$;

-- ---------- 5. 买家端（E1-06）：凭令牌读、只能标已查看与已接受、留言 ----------
RESET ROLE;
SET ROLE app_public;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-0000000000e1';
RESET app.user_id;
DO $$ BEGIN
  IF (SELECT count(*) FROM quote) <> 0 OR (SELECT count(*) FROM quote_version) <> 0 THEN
    RAISE EXCEPTION '没有令牌也读到了报价' USING ERRCODE='T0001'; END IF;
  PERFORM set_config('app.buyer_token', 'tok-e1-a-wrong-token-0000000', true);
  IF (SELECT count(*) FROM quote) <> 0 THEN RAISE EXCEPTION '令牌不对也读到了报价' USING ERRCODE='T0001'; END IF;
  PERFORM set_config('app.buyer_token', '', true);
  IF (SELECT count(*) FROM quote) <> 0 THEN RAISE EXCEPTION '空令牌也读到了报价' USING ERRCODE='T0001'; END IF;
  -- 旧链接被换掉以后作废
  PERFORM set_config('app.buyer_token', 'tok-e1-a-quote-0002-wwwwwwwwww', true);
  IF (SELECT count(*) FROM quote) <> 0 THEN RAISE EXCEPTION '换掉的旧链接还能打开' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5a: 没有令牌、令牌不对、空令牌、已作废的旧令牌都读不到任何报价（也列举不了）';
END $$;
SET app.buyer_token = 'tok-e1-a-proforma-0001-xxxxxxxx';
DO $$ BEGIN
  IF (SELECT count(*) FROM quote) <> 1 OR (SELECT number FROM quote) NOT LIKE 'PI-%-0001' THEN
    RAISE EXCEPTION '凭令牌没读到对应的那一份' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM quote_version) <> 1 OR (SELECT pdf_files ? 'en' FROM quote_version) IS NOT TRUE THEN
    RAISE EXCEPTION '买家读不到发出版本或 PDF' USING ERRCODE='T0001'; END IF;
  BEGIN
    PERFORM notes FROM quote;
    RAISE EXCEPTION '买家读到了没授权的列' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM quote_line;
    RAISE EXCEPTION '买家读到了行项目表' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE quote SET total_minor = 1 WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '买家改了总额' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE quote SET status = 'EXPIRED' WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '买家把报价改成了已过期' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE quote SET status = 'DRAFT' WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '买家把报价改回了草稿' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO quote (tenant_id, kind, currency) VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','QUOTE','USD');
    RAISE EXCEPTION '买家建了报价' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '买家删了报价' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM terms_template;
    RAISE EXCEPTION '买家读到了条款模板表' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- 留言：已发送的报价随之变成已查看，记下首次查看与留言时间
  UPDATE quote SET status = 'VIEWED' WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
  INSERT INTO quote_comment (tenant_id, quote_id, body)
  VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1', 'aaaaaaaa-7000-0000-0000-000000000001', 'Please confirm the lead time.');
  IF (SELECT status FROM quote) <> 'VIEWED' OR (SELECT first_viewed_at FROM quote) IS NULL THEN
    RAISE EXCEPTION '买家留言后没变成已查看' USING ERRCODE='T0001'; END IF;
  UPDATE quote SET status = 'ACCEPTED' WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
  IF (SELECT accepted_at FROM quote) IS NULL THEN RAISE EXCEPTION '接受时间没盖上' USING ERRCODE='T0001'; END IF;
  -- 已接受的报价买家一直看得到（要去付款）；还能留言；改不回去
  INSERT INTO quote_comment (tenant_id, quote_id, body) VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1', 'aaaaaaaa-7000-0000-0000-000000000001', 'Deposit will be paid tomorrow.');
  BEGIN
    UPDATE quote SET status = 'VIEWED' WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '已接受被改回了已查看' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5b: 买家凭令牌只读到对应单据与发出版本的授权列；留言即已查看；能接受；改不了别的、改不回去';
END $$;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-0000000000e1';
DO $$ BEGIN
  IF (SELECT count(*) FROM quote) <> 0 THEN RAISE EXCEPTION '换了租户上下文还读得到' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5c: 同一个令牌放在别的租户的站点上读不到';
END $$;

-- ---------- 6. 版本（E1-07）：同号出新版、旧版作废、链接指向最新版 ----------
RESET ROLE;
RESET app.buyer_token;
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-0000000000e1';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-0000000000a3';
DO $$ BEGIN
  BEGIN
    UPDATE quote SET status = 'REVISED' WHERE id = 'aaaaaaaa-7000-0000-0000-000000000002';
    RAISE EXCEPTION '没有新版本就标了已修订' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO quote (tenant_id, kind, currency, revises_quote_id)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','PROFORMA','USD','aaaaaaaa-7000-0000-0000-000000000001');
    RAISE EXCEPTION '已接受的报价还能出新版本' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 6a: 没有新版本不能标已修订；已接受的报价不能再出新版本';
END $$;
INSERT INTO quote (id, tenant_id, kind, currency, revises_quote_id, revision)
VALUES ('aaaaaaaa-7000-0000-0000-000000000022','aaaaaaaa-0000-0000-0000-0000000000e1','PROFORMA','USD','aaaaaaaa-7000-0000-0000-000000000002', 7);
INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000022','Sample LED panel (new color)', 3, 3000,'MANUAL');
DO $$ BEGIN
  IF (SELECT revision FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000022') <> 2
     OR (SELECT number FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000022') <> (SELECT number FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000002')
     OR (SELECT public_token_hash FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000022')
        <> (SELECT public_token_hash FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000002') THEN
    RAISE EXCEPTION '新版本没有沿用编号与链接，或版本号不是上一版加一' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO quote (tenant_id, kind, currency, revises_quote_id)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','PROFORMA','USD','aaaaaaaa-7000-0000-0000-000000000002');
    RAISE EXCEPTION '同一版被修订了两次' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000a3', valid_until = now() + interval '30 days'
    WHERE id = 'aaaaaaaa-7000-0000-0000-000000000022';
    RAISE EXCEPTION '旧版还在、新版就发出去了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 6b: 新版本同号、版本号由数据库加一、沿用链接；一版只能修订一次；旧版标已修订之前新版发不出';
END $$;
-- 新版还是草稿时，买家照样看旧版
RESET ROLE;
SET ROLE app_public;
SET app.buyer_token = 'tok-e1-a-proforma-0002-yyyyyyyy';
DO $$ BEGIN
  IF (SELECT count(*) FROM quote) <> 1 OR (SELECT revision FROM quote) <> 1 THEN
    RAISE EXCEPTION '新版还是草稿时买家应当看到旧版' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6c: 新版是草稿时买家看到的还是旧版（草稿对买家不可见）';
END $$;
RESET ROLE;
SET ROLE app_user;
UPDATE quote SET status = 'REVISED' WHERE id = 'aaaaaaaa-7000-0000-0000-000000000002';
UPDATE quote SET status = 'SENT', approved_by = 'aaaaaaaa-1111-0000-0000-0000000000a3', valid_until = now() + interval '30 days'
WHERE id = 'aaaaaaaa-7000-0000-0000-000000000022';
INSERT INTO quote_version (tenant_id, quote_id, document)
VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000022','{"seller": "Lamp VN Co., Ltd.", "rev": 2}');
DO $$ BEGIN
  IF (SELECT revised_at FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000002') IS NULL THEN
    RAISE EXCEPTION '旧版的作废时间没盖上' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE quote SET status = 'SENT' WHERE id = 'aaaaaaaa-7000-0000-0000-000000000002';
    RAISE EXCEPTION '已修订的旧版又被改回已发送' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 6d: 旧版标已修订（终态）后新版发出';
END $$;
RESET ROLE;
SET ROLE app_public;
DO $$ BEGIN
  IF (SELECT count(*) FROM quote) <> 1 OR (SELECT revision FROM quote) <> 2 THEN
    RAISE EXCEPTION '同一个链接没有指向最新版' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM quote_version) <> 1 OR (SELECT revision FROM quote_version) <> 2 THEN
    RAISE EXCEPTION '买家读到了作废版本的发出版本' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6e: 同一个链接打开的是最新版；作废的旧版买家看不到';
END $$;

-- ---------- 7. 有效期（链接过期）：过了有效期买家看不到、接受不了；系统到点才能标已过期 ----------
RESET ROLE;
RESET app.buyer_token;
SET ROLE app_user;
DO $$ BEGIN
  BEGIN
    UPDATE quote SET status = 'EXPIRED' WHERE id = 'aaaaaaaa-7000-0000-0000-000000000003';
    RAISE EXCEPTION '没到有效期就标了已过期' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 7a: 没到有效期不能标已过期';
END $$;
RESET ROLE;
SET CONSTRAINTS quote_issued_has_version IMMEDIATE;   -- 先把挂起的提交时核对跑掉（都应通过），表上有挂起事件时改不了触发器
ALTER TABLE quote DISABLE TRIGGER quote_guard;
SET ROLE app_platform;
UPDATE quote SET valid_until = now() - interval '1 minute' WHERE id = 'aaaaaaaa-7000-0000-0000-000000000003';
RESET ROLE;
ALTER TABLE quote ENABLE TRIGGER quote_guard;
SET CONSTRAINTS quote_issued_has_version DEFERRED;
SET ROLE app_public;
SET app.buyer_token = 'tok-e1-a-quote-0001-zzzzzzzzzz';
DO $$
DECLARE n int;
BEGIN
  IF (SELECT count(*) FROM quote) <> 0 THEN RAISE EXCEPTION '过了有效期买家还看得到' USING ERRCODE='T0001'; END IF;
  UPDATE quote SET status = 'ACCEPTED' WHERE id = 'aaaaaaaa-7000-0000-0000-000000000003';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION '过了有效期买家还能接受' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 7b: 过了有效期，链接打不开、接受不了';
END $$;
RESET ROLE;
RESET app.buyer_token;
SET ROLE app_user;
RESET app.user_id;   -- 系统的定时任务：没有登录用户
UPDATE quote SET status = 'EXPIRED' WHERE id = 'aaaaaaaa-7000-0000-0000-000000000003';
SET app.user_id = 'aaaaaaaa-1111-0000-0000-0000000000a3';
INSERT INTO quote (id, tenant_id, kind, currency, revises_quote_id)
VALUES ('aaaaaaaa-7000-0000-0000-000000000033','aaaaaaaa-0000-0000-0000-0000000000e1','QUOTE','USD','aaaaaaaa-7000-0000-0000-000000000003');
DO $$ BEGIN
  IF (SELECT expired_at FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000003') IS NULL THEN
    RAISE EXCEPTION '过期时间没盖上' USING ERRCODE='T0001'; END IF;
  IF (SELECT revision FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000033') <> 2 THEN
    RAISE EXCEPTION '已过期的报价没能出新版本' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 7c: 到点后系统标已过期；已过期的报价可以出新版本';
END $$;

-- ---------- 8. 买家留言按保留期由平台置空；商户写不了 ----------
RESET ROLE;
SET ROLE app_platform;
DELETE FROM quote_comment WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-0000000000e1' AND quote_id = 'aaaaaaaa-7000-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM quote_comment WHERE quote_id = 'aaaaaaaa-7000-0000-0000-000000000001') <> 0
     OR (SELECT status FROM quote WHERE id = 'aaaaaaaa-7000-0000-0000-000000000001') <> 'ACCEPTED' THEN
    RAISE EXCEPTION '平台没能按保留期抹掉买家留言' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE quote_comment SET body = '平台写的留言' WHERE quote_id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '平台改写了买家留言' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE quote_version SET document = '{"seller": "Fake"}' WHERE quote_id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '平台改了发出版本的内容' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE quote_version SET pdf_files = '{"en": {"storage_key": "q/a/other.pdf"}}' WHERE quote_id = 'aaaaaaaa-7000-0000-0000-000000000001';
    RAISE EXCEPTION '已登记的 PDF 被换掉了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  -- PDF 要印发送时才分配的编号：渲染流程生成后补登一次
  UPDATE quote_version SET pdf_files = '{"en": {"storage_key": "q/a/qt-1-en.pdf"}}' WHERE quote_id = 'aaaaaaaa-7000-0000-0000-000000000003';
  BEGIN
    UPDATE quote_version SET pdf_files = '{"en": {"storage_key": "q/a/qt-1-en-v2.pdf"}}' WHERE quote_id = 'aaaaaaaa-7000-0000-0000-000000000003';
    RAISE EXCEPTION 'PDF 补登了两次' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE quote_version SET updated_at = now() - interval '1 day' WHERE quote_id = 'aaaaaaaa-7000-0000-0000-000000000003';
    RAISE EXCEPTION '发出版本的时间被人为改了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 8: 平台只能把买家留言置空（保留期），不能代写；发出版本的内容平台也改不了，PDF 只能补登一次';
END $$;
RESET ROLE;

-- ---------- 9. 转为订单（E1-09、R-004）与订单跟踪（E3-10） ----------
SET ROLE app_user;
DO $$ BEGIN
  BEGIN
    INSERT INTO order_lite (tenant_id, quote_id) VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000022');
    RAISE EXCEPTION '没接受的报价转成了订单' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  INSERT INTO order_lite (id, tenant_id, quote_id, created_by)
  VALUES ('aaaaaaaa-7200-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000001',
          'aaaaaaaa-1111-0000-0000-0000000000a3');
  BEGIN
    INSERT INTO order_lite (tenant_id, quote_id) VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','aaaaaaaa-7000-0000-0000-000000000001');
    RAISE EXCEPTION '一份报价转了两次订单' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE order_lite SET status = 'SHIPPED' WHERE id = 'aaaaaaaa-7200-0000-0000-000000000001';
    RAISE EXCEPTION '没填运单号就发货了' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE order_lite SET status = 'SHIPPED', carrier = 'Maersk', tracking_number = 'MAEU123456789' WHERE id = 'aaaaaaaa-7200-0000-0000-000000000001';
  UPDATE order_lite SET status = 'COMPLETED' WHERE id = 'aaaaaaaa-7200-0000-0000-000000000001';
  IF (SELECT shipped_at IS NULL OR completed_at IS NULL FROM order_lite WHERE id = 'aaaaaaaa-7200-0000-0000-000000000001') THEN
    RAISE EXCEPTION '发货、完成时间没盖上' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE order_lite SET status = 'CANCELLED', cancel_reason = 'x' WHERE id = 'aaaaaaaa-7200-0000-0000-000000000001';
    RAISE EXCEPTION '已完成的订单被取消了' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 9: 只有已接受的报价能转订单、只转一次；发货必须填运单号；已完成是终态';
END $$;

-- ---------- 10. 条款模板（E1-10）；产品删除时已发出的行项目保留文字与价格 ----------
INSERT INTO terms_template (tenant_id, kind, locale, title, body, is_default)
VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','WARRANTY','en','Warranty','2-year warranty from shipment date.', true);
DO $$ BEGIN
  BEGIN
    INSERT INTO terms_template (tenant_id, kind, locale, title, body, is_default)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','WARRANTY','en','Warranty B','3-year warranty.', true);
    RAISE EXCEPTION '同一种条款同一种语言有了两个默认版本' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO terms_template (tenant_id, kind, locale, title, body)
    VALUES ('aaaaaaaa-0000-0000-0000-0000000000e1','TAX','en','Tax','x');
    RAISE EXCEPTION '条款类型取值不对' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  DELETE FROM product WHERE id = 'aaaaaaaa-5000-0000-0000-000000000001';
  IF (SELECT product_id FROM quote_line WHERE id = 'aaaaaaaa-7100-0000-0000-000000000001') IS NOT NULL
     OR (SELECT description FROM quote_line WHERE id = 'aaaaaaaa-7100-0000-0000-000000000001') <> 'LED ceiling light 24W'
     OR (SELECT amount_minor FROM quote_line WHERE id = 'aaaaaaaa-7100-0000-0000-000000000001') <> 5997 THEN
    RAISE EXCEPTION '产品删除后已发出的行项目应当只是引用置空' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 10: 条款模板同类同语言只有一个默认；产品删除时已发出报价的行项目引用置空、文字与价格不变';
END $$;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-0000000000e1';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-0000000000b1';
DO $$ BEGIN
  IF (SELECT count(*) FROM terms_template) <> 0 OR (SELECT count(*) FROM order_lite) <> 0 OR (SELECT count(*) FROM quote_version) <> 0
     OR (SELECT count(*) FROM quote_line) <> 0 OR (SELECT count(*) FROM quote) <> 1 THEN
    RAISE EXCEPTION 'B 读到了 A 的条款、订单、发出版本或行项目' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 11: 条款模板、订单、发出版本、行项目都按租户隔离';
END $$;

RESET ROLE;
DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
