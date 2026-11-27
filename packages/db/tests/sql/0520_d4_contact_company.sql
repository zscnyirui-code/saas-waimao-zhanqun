-- =====================================================================
-- 0520_d4_contact_company.sql 的断言：联系人与公司、询盘关联联系人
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
INSERT INTO company (id, tenant_id, name, email_domain, website, country, source) VALUES
 ('bbbbbbbb-5555-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','Acme Trading','acme.example','https://acme.example','US','INQUIRY');
INSERT INTO contact (id, tenant_id, company_id, name, email, source) VALUES
 ('bbbbbbbb-5555-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-5555-0000-0000-000000000001','Jane','jane@acme.example','INQUIRY');
INSERT INTO inquiry (id, tenant_id, channel, message, buyer_email, contact_id) VALUES
 ('aaaaaaaa-6666-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','Need 500 ceiling lights','john@acme.example',NULL),
 ('bbbbbbbb-6666-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','WEB_FORM','Need 50 kettles','jane@acme.example','bbbbbbbb-5555-0000-0000-000000000002');
RESET ROLE;

-- ---------- 1. 商户：建公司与联系人，去重与形状 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$
DECLARE r record;
BEGIN
  IF EXISTS (SELECT 1 FROM company) OR EXISTS (SELECT 1 FROM contact) THEN
    RAISE EXCEPTION 'tenant A sees tenant B customers' USING ERRCODE='T0001'; END IF;
  -- 同一个邮箱域名、同一个邮箱，别的租户已经有了，本租户照样能建
  INSERT INTO company (id, tenant_id, name, email_domain, country, source)
  VALUES ('aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','Acme Trading','acme.example','US','INQUIRY');
  INSERT INTO contact (id, tenant_id, company_id, name, email, phone, country, language, time_zone, source)
  VALUES ('aaaaaaaa-5555-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001',
          'John','john@acme.example','+12025550123','US','en','America/New_York','INQUIRY');
  SELECT * INTO r FROM contact WHERE id = 'aaaaaaaa-5555-0000-0000-000000000002';
  IF r.pii_purge_after <> ((now() AT TIME ZONE 'UTC') + interval '12 months')::date THEN
    RAISE EXCEPTION 'contact purge default wrong: %', r.pii_purge_after USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1a: 商户能建公司与联系人；邮箱域名、邮箱只在租户内去重；联系人默认 12 个月后清理';

  BEGIN
    INSERT INTO contact (tenant_id, name, email) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','John 2','john@acme.example');
    RAISE EXCEPTION 'duplicate contact email' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO company (tenant_id, name, email_domain) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','Acme 2','acme.example');
    RAISE EXCEPTION 'duplicate company domain' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO contact (tenant_id, name, email) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','Upper','John@Acme.example');
    RAISE EXCEPTION 'upper-case email accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO contact (tenant_id, country) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','US');
    RAISE EXCEPTION 'contact without name, email or phone' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO contact (tenant_id, name, phone) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','Bad phone','0901 234 567');
    RAISE EXCEPTION 'non E.164 phone accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO contact (tenant_id, name, source) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','Imported','IMPORT');
    RAISE EXCEPTION 'import without data source' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO contact (tenant_id, name, source, data_source) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','Imported','IMPORT','2026 广交会名单');
  BEGIN
    INSERT INTO company (tenant_id, name, email_domain) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','Bad','ACME.example');
    RAISE EXCEPTION 'upper-case domain accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO company (tenant_id, name, source) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','Imported Co','IMPORT');
    RAISE EXCEPTION 'company import without data source' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE contact SET tags = ARRAY['A 级',''] WHERE id = 'aaaaaaaa-5555-0000-0000-000000000002';
    RAISE EXCEPTION 'empty tag accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE contact SET tags = ARRAY['A 级','灯具'] WHERE id = 'aaaaaaaa-5555-0000-0000-000000000002';
  RAISE NOTICE 'ok 1b: 同租户同邮箱、同域名不能重复；邮箱与域名小写；联系人至少有姓名、邮箱、电话之一；电话是 E.164；导入要写数据来源；标签非空';

  BEGIN
    INSERT INTO contact (tenant_id, name, company_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','Cross','bbbbbbbb-5555-0000-0000-000000000001');
    RAISE EXCEPTION 'contact linked to another tenant company' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO contact (tenant_id, name) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','Intruder');
    RAISE EXCEPTION 'tenant wrote another tenant contact' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO company (tenant_id, name) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','Intruder Co');
    RAISE EXCEPTION 'tenant wrote another tenant company' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE contact SET name = 'Hacked' WHERE id = 'bbbbbbbb-5555-0000-0000-000000000002';
  RAISE NOTICE 'ok 1c: 联系人不能挂到别的租户的公司；写不了、改不到别的租户的客户';

  -- 询盘关联联系人
  UPDATE inquiry SET contact_id = 'aaaaaaaa-5555-0000-0000-000000000002' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
  BEGIN
    UPDATE inquiry SET contact_id = 'bbbbbbbb-5555-0000-0000-000000000002' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
    RAISE EXCEPTION 'inquiry linked to another tenant contact' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1d: 询盘只能关联本租户的联系人';
END $$;
RESET ROLE;

-- ---------- 2. 删除联动 ----------
SET ROLE app_platform;
DO $$ BEGIN
  IF (SELECT name FROM contact WHERE id = 'bbbbbbbb-5555-0000-0000-000000000002') <> 'Jane' THEN
    RAISE EXCEPTION 'cross-tenant update went through' USING ERRCODE='T0001'; END IF;
  DELETE FROM company WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
  IF (SELECT company_id FROM contact WHERE id = 'aaaaaaaa-5555-0000-0000-000000000002') IS NOT NULL THEN
    RAISE EXCEPTION 'contact still points to deleted company' USING ERRCODE='T0001'; END IF;
  DELETE FROM contact WHERE id = 'aaaaaaaa-5555-0000-0000-000000000002';
  IF NOT EXISTS (SELECT 1 FROM inquiry WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001' AND contact_id IS NULL AND tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'inquiry lost or still linked after contact deletion' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2: 删公司时联系人的公司置空；删联系人时询盘的联系人置空（询盘由删除流程另行处理），租户不受影响';
END $$;
RESET ROLE;

-- ---------- 3. 买家端碰不到客户数据，也写不了询盘的联系人 ----------
SET ROLE app_public;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    PERFORM 1 FROM contact LIMIT 1;
    RAISE EXCEPTION 'public reads contact' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM company LIMIT 1;
    RAISE EXCEPTION 'public reads company' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry (tenant_id, channel, idempotency_key, message, consent, contact_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','form-a-0000000000000001','x','{}','bbbbbbbb-5555-0000-0000-000000000002');
    RAISE EXCEPTION 'public wrote inquiry contact' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3: 买家端读不到联系人与公司，提交询盘时写不了联系人';
END $$;
RESET ROLE;

-- ---------- 4. 登记 ----------
DO $$ BEGIN
  IF (SELECT count(*) FROM table_registry WHERE table_name IN ('company','contact') AND kind = 'TENANT' AND module = 'D4' AND NOT public_read AND NOT append_only) <> 2 THEN
    RAISE EXCEPTION 'registry rows wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4: 公司与联系人已登记为租户表，不对买家端开放';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
