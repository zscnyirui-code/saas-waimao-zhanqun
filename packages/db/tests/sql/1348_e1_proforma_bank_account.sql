-- =====================================================================
-- 1348_e1_proforma_bank_account.sql 的断言：形式发票只能读到本工作区、这张单锁定的、仍 ACTIVE 的收款账户
-- 任何一条不满足都以 SQLSTATE T0001 报错；最后一条 NOTICE 是“全部测试通过”。
-- =====================================================================
SET client_min_messages = notice;

SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000001348','e1-pi-a','PI A Co., Ltd.','甲','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000001348','e1-pi-b','PI B Sdn Bhd','乙','MY','lighting','1.0');
INSERT INTO user_account (id, email, display_name)
SELECT ('00000000-1111-0000-0000-0000000013' || n)::uuid, 'u' || n || '@e1pi.example', 'u' || n FROM unnest(ARRAY['01','02','03','04','05','06','07']) n;
INSERT INTO membership (tenant_id, user_id, role)
SELECT CASE n WHEN '07' THEN 'bbbbbbbb-0000-0000-0000-000000001348' ELSE 'aaaaaaaa-0000-0000-0000-000000001348' END::uuid,
       ('00000000-1111-0000-0000-0000000013' || n)::uuid, r
  FROM (VALUES ('01','OWNER'), ('02','ADMIN'), ('03','SALES'), ('04','FINANCE'), ('05','EDITOR'), ('06','VIEWER'), ('07','OWNER')) v(n, r);
RESET ROLE;

ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
SET ROLE app_platform;
INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                            created_by, created_mfa_at, cooling_off_until, status, activated_at) VALUES
 ('aaaaaaaa-6100-0000-0000-000000001348','aaaaaaaa-0000-0000-0000-000000001348','PI A','Bank A','VN','USD','1234',
  decode(repeat('a5', 40), 'hex'), sha256('e1pi-a'::bytea),'00000000-1111-0000-0000-000000001301', now(), now(), 'ACTIVE', now()),
 ('bbbbbbbb-6100-0000-0000-000000001348','bbbbbbbb-0000-0000-0000-000000001348','PI B','Bank B','MY','USD','5678',
  decode(repeat('b5', 40), 'hex'), sha256('e1pi-b'::bytea),'00000000-1111-0000-0000-000000001307', now(), now(), 'ACTIVE', now());
RESET ROLE;
ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;

-- B 发出一张；A 发出一张、另有一张草稿
SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000001348';
SET app.user_id   = '00000000-1111-0000-0000-000000001307';
INSERT INTO quote (id, tenant_id, kind, currency, payout_account_id) VALUES
 ('bbbbbbbb-7000-0000-0000-000000001348','bbbbbbbb-0000-0000-0000-000000001348','PROFORMA','USD','bbbbbbbb-6100-0000-0000-000000001348');
INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
VALUES ('bbbbbbbb-0000-0000-0000-000000001348','bbbbbbbb-7000-0000-0000-000000001348','Lamp', 1, 100,'MANUAL');
UPDATE quote SET status = 'SENT', approved_by = '00000000-1111-0000-0000-000000001307', valid_until = now() + interval '30 days',
       public_token_hash = sha256(convert_to('tok-e1pi-b-bbbbbbbbbbbbbbbbbbbb', 'UTF8'))
WHERE id = 'bbbbbbbb-7000-0000-0000-000000001348';
INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('bbbbbbbb-0000-0000-0000-000000001348','bbbbbbbb-7000-0000-0000-000000001348','{"seller": "B"}');
SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
SET CONSTRAINTS quote_issued_has_version DEFERRED;

SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000001348';
SET app.user_id   = '00000000-1111-0000-0000-000000001301';
INSERT INTO quote (id, tenant_id, kind, currency, payout_account_id) VALUES
 ('aaaaaaaa-7000-0000-0000-000000001348','aaaaaaaa-0000-0000-0000-000000001348','PROFORMA','USD','aaaaaaaa-6100-0000-0000-000000001348'),
 ('aaaaaaaa-7001-0000-0000-000000001348','aaaaaaaa-0000-0000-0000-000000001348','PROFORMA','USD','aaaaaaaa-6100-0000-0000-000000001348');
INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
VALUES ('aaaaaaaa-0000-0000-0000-000000001348','aaaaaaaa-7000-0000-0000-000000001348','Lamp', 1, 100,'MANUAL');
UPDATE quote SET status = 'SENT', approved_by = '00000000-1111-0000-0000-000000001301', valid_until = now() + interval '30 days',
       public_token_hash = sha256(convert_to('tok-e1pi-a-aaaaaaaaaaaaaaaaaaaa', 'UTF8'))
WHERE id = 'aaaaaaaa-7000-0000-0000-000000001348';
INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('aaaaaaaa-0000-0000-0000-000000001348','aaaaaaaa-7000-0000-0000-000000001348','{"seller": "A"}');

DO $$
DECLARE u text; n int;
BEGIN
  FOREACH u IN ARRAY ARRAY['01','02','03','04','05','06'] LOOP
    PERFORM set_config('app.user_id', '00000000-1111-0000-0000-0000000013' || u, false);
    SELECT count(*) INTO n FROM e1_quote_document_bank_account('aaaaaaaa-7000-0000-0000-000000001348');
    IF n <> (CASE WHEN u IN ('05','06') THEN 0 ELSE 1 END) THEN
      RAISE EXCEPTION '成员 % 读到 % 行', u, n USING ERRCODE = 'T0001';
    END IF;
  END LOOP;
  RAISE NOTICE 'ok 1: 能读报价的角色读得到，EDITOR、VIEWER 读不到';

  PERFORM set_config('app.user_id', '00000000-1111-0000-0000-000000001301', false);
  IF EXISTS (SELECT 1 FROM e1_quote_document_bank_account('bbbbbbbb-7000-0000-0000-000000001348')) THEN
    RAISE EXCEPTION '读到了别的工作区的单' USING ERRCODE = 'T0001';
  END IF;
  PERFORM set_config('app.tenant_id', 'bbbbbbbb-0000-0000-0000-000000001348', false);
  IF EXISTS (SELECT 1 FROM e1_quote_document_bank_account('bbbbbbbb-7000-0000-0000-000000001348')) THEN
    RAISE EXCEPTION '不是成员也读到了' USING ERRCODE = 'T0001';
  END IF;
  PERFORM set_config('app.tenant_id', 'aaaaaaaa-0000-0000-0000-000000001348', false);
  RAISE NOTICE 'ok 2: 别的工作区的单、别的工作区的身份都读不到';

  IF EXISTS (SELECT 1 FROM e1_quote_document_bank_account('aaaaaaaa-7001-0000-0000-000000001348')) THEN
    RAISE EXCEPTION '草稿读到了账户' USING ERRCODE = 'T0001';
  END IF;
  BEGIN
    PERFORM details_enc FROM payout_account;
    RAISE EXCEPTION '成员角色读到了密文列' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF has_function_privilege('app_public', 'e1_quote_document_bank_account(uuid)', 'EXECUTE')
     OR has_function_privilege('app_auth', 'e1_quote_document_bank_account(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '执行权给多了' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 3: 草稿没有账户，密文列不开放，只有成员角色可执行';
END $$;

RESET ROLE;
SET ROLE app_platform;
UPDATE payout_account SET status = 'RETIRED' WHERE id = 'aaaaaaaa-6100-0000-0000-000000001348';
RESET ROLE;
SET ROLE app_user;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM e1_quote_document_bank_account('aaaaaaaa-7000-0000-0000-000000001348')) THEN
    RAISE EXCEPTION '停用的账户还读得到' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 4: 账户停用后读不到';
  RAISE NOTICE '全部测试通过';
END $$;
RESET ROLE;
