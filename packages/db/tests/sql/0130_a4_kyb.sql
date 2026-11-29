-- =====================================================================
-- 0130_a4_kyb.sql 的断言：企业验证的流转与权限、验证文件与受益人（RESTRICTED）、制裁筛查、信任等级升级
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-vn','Lamp VN Co., Ltd.','越南灯具厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-my','Kettle MY Sdn Bhd','马来西亚电水壶厂','MY','appliance','1.0'),
 ('cccccccc-0000-0000-0000-000000000003','empty-sg','Empty SG Pte Ltd','还没做验证的租户','SG','lighting','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','A 老板'),
 ('aaaaaaaa-1111-0000-0000-000000000003','sales@lamp.example','A 业务'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','B 老板'),
 ('cccccccc-1111-0000-0000-000000000009','reviewer@platform.example','平台审核员');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','SALES'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO staff_account (user_id, role) VALUES ('cccccccc-1111-0000-0000-000000000009','REVIEWER');
-- B 的企业验证：已经提交、在审核中（平台直接造好），带一位受益人和一份登记证明
INSERT INTO kyb_case (id, tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at)
VALUES ('bbbbbbbb-1313-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','IN_REVIEW','MY','202001012345','Kettle MY Sdn Bhd','Tan Ah Kow','Kuala Lumpur', now());
INSERT INTO beneficial_owner (id, tenant_id, case_id, full_name, is_ubo, is_controller, ownership_pct, nationality, residence_country)
VALUES ('bbbbbbbb-1414-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1313-0000-0000-000000000002','Tan Ah Kow', true, true, 80, 'MY', 'MY');
INSERT INTO kyb_document (id, tenant_id, case_id, doc_type, storage_key, file_name, mime_type, size_bytes, sha256)
VALUES ('bbbbbbbb-1515-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1313-0000-0000-000000000002','REGISTRATION_CERT',
        'restricted/b/ssm.pdf','ssm.pdf','application/pdf', 1000, repeat('b', 64));
RESET ROLE;

-- ---------- 1. 所有者建企业验证；一个租户一件；商户不能自带判定 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO kyb_case (id, tenant_id) VALUES ('aaaaaaaa-1313-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001');
DO $$ BEGIN
  IF (SELECT status FROM kyb_case WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001') <> 'NOT_SUBMITTED' THEN
    RAISE EXCEPTION 'kyb_case should start as NOT_SUBMITTED' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO kyb_case (tenant_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'two kyb cases for one tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1a: 一个租户一件企业验证，从“待提交”开始';
END $$;
RESET ROLE;
SET ROLE app_platform;
DELETE FROM kyb_case WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001';
RESET ROLE;
SET ROLE app_user;
DO $$ BEGIN
  BEGIN
    INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, decided_at, approved_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','APPROVED','VN','0312345678','Lamp VN Co., Ltd.','Nguyen Van A','HCMC', now(), now(), now());
    RAISE EXCEPTION 'tenant created an approved kyb case' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO kyb_case (tenant_id, risk_level) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','LOW');
    RAISE EXCEPTION 'tenant set its own risk level' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1b: 商户不能建一件“已通过”的验证，也不能自己填风险等级';
END $$;
INSERT INTO kyb_case (id, tenant_id) VALUES ('aaaaaaaa-1313-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001');

-- ---------- 2. 只有所有者看得到；别的角色、别的租户、没带用户身份的请求都看不到 ----------
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000003';   -- 同租户的业务员
DO $$ BEGIN
  IF (SELECT count(*) FROM kyb_case) <> 0 OR (SELECT count(*) FROM kyb_document) <> 0 OR (SELECT count(*) FROM beneficial_owner) <> 0 THEN
    RAISE EXCEPTION 'non-owner member can see KYB data' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO beneficial_owner (tenant_id, case_id, full_name, is_controller, nationality, residence_country)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1313-0000-0000-000000000001','Mole', true, 'VN', 'VN');
    RAISE EXCEPTION 'non-owner member wrote KYB data' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO kyb_case (tenant_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'non-owner member created a kyb case' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege OR unique_violation THEN NULL;
  END;
END $$;
RESET app.user_id;
DO $$ BEGIN
  IF (SELECT count(*) FROM kyb_case) <> 0 THEN RAISE EXCEPTION 'KYB visible without a user' USING ERRCODE='T0001'; END IF;
END $$;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM kyb_case) <> 1 OR (SELECT count(*) FROM kyb_case WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001') <> 0
     OR (SELECT count(*) FROM beneficial_owner) <> 1 OR (SELECT count(*) FROM kyb_document) <> 1 THEN
    RAISE EXCEPTION 'owner of B sees wrong KYB rows' USING ERRCODE='T0001'; END IF;
  BEGIN
    PERFORM 1 FROM sanction_screening;
    RAISE EXCEPTION 'tenant can read sanction screening' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2: 企业验证只有本租户的所有者看得到；业务员、别的租户、没带用户身份的请求都看不到；筛查结果商户完全读不到';
END $$;

-- ---------- 3. 商户填报、上传、提交 ----------
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
-- R-063：企业验证提交前要有一笔已入账充值；造数时临时关掉钱包与充值的用户触发器
RESET ROLE;
ALTER TABLE wallet DISABLE TRIGGER USER;
ALTER TABLE topup DISABLE TRIGGER USER;
SET ROLE app_platform;
INSERT INTO wallet (tenant_id, currency, remittance_code) VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'USD', 'FRZ13A1');
INSERT INTO topup (tenant_id, currency, method, status, amount_minor, credited_micros, bank_reference, credited_by, credited_at)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'USD', 'MANUAL', 'CREDITED', 1000,
        1000 * a5_micros_per_minor('USD'), 'FRZ13-BANK-0001', 'aaaaaaaa-1111-0000-0000-000000000001', now());
RESET ROLE;
ALTER TABLE topup ENABLE TRIGGER USER;
ALTER TABLE wallet ENABLE TRIGGER USER;
SET ROLE app_user;

DO $$
DECLARE k kyb_case;
BEGIN
  BEGIN  -- 什么都没传就提交
UPDATE kyb_case SET status = 'IN_REVIEW' WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001';
    RAISE EXCEPTION 'submitted without documents' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;

  INSERT INTO kyb_document (id, tenant_id, case_id, doc_type, storage_key, file_name, mime_type, size_bytes, sha256, doc_number_enc, uploaded_by)
  VALUES ('aaaaaaaa-1515-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1313-0000-0000-000000000001','REGISTRATION_CERT',
          'restricted/a/erc.pdf','erc.pdf','application/pdf', 2048, repeat('a', 64), '\x00112233', app_user_id());
  BEGIN
    INSERT INTO kyb_document (tenant_id, case_id, doc_type, storage_key, mime_type, size_bytes, sha256)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1313-0000-0000-000000000001','ADDRESS_PROOF','restricted/a/dup.pdf','application/pdf', 2048, repeat('a', 64));
    RAISE EXCEPTION 'same file stored twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 审核结论不是商户填的
    INSERT INTO kyb_document (tenant_id, case_id, doc_type, storage_key, mime_type, size_bytes, sha256, review_status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1313-0000-0000-000000000001','ADDRESS_PROOF','restricted/a/x.pdf','application/pdf', 1, repeat('c', 64), 'ACCEPTED');
    RAISE EXCEPTION 'tenant set document review status' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE kyb_document SET storage_key = 'restricted/a/swapped.pdf' WHERE id = 'aaaaaaaa-1515-0000-0000-000000000001';
    RAISE EXCEPTION 'tenant swapped an uploaded document' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO kyb_document (tenant_id, case_id, doc_type, storage_key, mime_type, size_bytes, sha256)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1313-0000-0000-000000000001','OWNER_ID','restricted/a/id.jpg','image/jpeg', 1, repeat('d', 64));
    RAISE EXCEPTION 'owner ID document without an owner' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO kyb_document (tenant_id, case_id, doc_type, storage_key, mime_type, size_bytes, sha256)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1313-0000-0000-000000000001','SELFIE','restricted/a/s.jpg','image/jpeg', 1, repeat('e', 64));
    RAISE EXCEPTION 'unknown document type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3a: 所有者能上传验证文件；同一份不重复入库；审核结论填不了，传上来的文件改不了；文件类型受约束';

  BEGIN  -- 只传了文件，还没填受益人
    UPDATE kyb_case SET status = 'IN_REVIEW' WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001';
    RAISE EXCEPTION 'submitted without beneficial owners' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO beneficial_owner (tenant_id, case_id, full_name, is_ubo, ownership_pct, nationality, residence_country)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1313-0000-0000-000000000001','Small Holder', true, 10, 'VN', 'VN');
    RAISE EXCEPTION 'UBO below 25 percent' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO beneficial_owner (tenant_id, case_id, full_name, nationality, residence_country)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1313-0000-0000-000000000001','Nobody', 'VN', 'VN');
    RAISE EXCEPTION 'person who is neither UBO nor controller' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO beneficial_owner (tenant_id, case_id, full_name, is_controller, nationality, residence_country, id_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1313-0000-0000-000000000001','No Number', true, 'VN', 'VN', 'PASSPORT');
    RAISE EXCEPTION 'id type without id number' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO beneficial_owner (tenant_id, case_id, full_name, is_controller, nationality, residence_country)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1313-0000-0000-000000000001','Bad Country', true, 'Vietnam', 'VN');
    RAISE EXCEPTION 'non-ISO nationality' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation OR string_data_right_truncation THEN NULL;
  END;
  INSERT INTO beneficial_owner (id, tenant_id, case_id, full_name, is_ubo, is_controller, ownership_pct, nationality, residence_country, id_type, id_number_enc)
  VALUES ('aaaaaaaa-1414-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1313-0000-0000-000000000001','Nguyen Van A', true, true, 60, 'VN', 'VN', 'NATIONAL_ID', '\xaabbcc');
  INSERT INTO kyb_document (id, tenant_id, case_id, beneficial_owner_id, doc_type, storage_key, file_name, mime_type, size_bytes, sha256)
  VALUES ('aaaaaaaa-1515-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1313-0000-0000-000000000001','aaaaaaaa-1414-0000-0000-000000000001',
          'OWNER_ID','restricted/a/id.jpg','cccd.jpg','image/jpeg', 512, repeat('f', 64));
  BEGIN  -- 受益人名下还有证件，不能直接删人
    DELETE FROM beneficial_owner WHERE id = 'aaaaaaaa-1414-0000-0000-000000000001';
    RAISE EXCEPTION 'owner deleted while documents remain' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3b: 受益人要么持股 25%% 以上、要么是实际控制人；证件类型和证件号成对出现；名下有证件的人不能直接删';

  BEGIN  -- 文件和受益人齐了，但必填项没填
    UPDATE kyb_case SET status = 'IN_REVIEW' WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001';
    RAISE EXCEPTION 'submitted without required company fields' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE kyb_case SET registration_country = 'VN', registration_no = '0312345678', legal_name = 'Lamp VN Co., Ltd.',
                      legal_representative = 'Nguyen Van A', registered_address = 'Ho Chi Minh City', operating_address = 'Binh Duong',
                      control_proof_method = 'DOMAIN', control_proof_target = 'lamp.example'
   WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001';
  UPDATE kyb_case SET status = 'IN_REVIEW', submitted_at = '2000-01-01T00:00:00Z', submitted_by = 'aaaaaaaa-1111-0000-0000-000000000003'
   WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001';
  SELECT * INTO k FROM kyb_case WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001';
  IF k.status <> 'IN_REVIEW' OR k.submitted_at < '2026-01-01T00:00:00Z' OR k.submitted_by IS DISTINCT FROM app_user_id() THEN
    RAISE EXCEPTION 'submission should be stamped by the database' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3c: 文件、受益人、必填项齐了才能提交；提交人和提交时间由数据库盖';
END $$;

-- ---------- 4. 审核中：资料锁定，结果商户定不了 ----------
DO $$
DECLARE stmt text;
BEGIN
  FOREACH stmt IN ARRAY ARRAY[
    $q$UPDATE kyb_case SET status = 'APPROVED' WHERE tenant_id = app_tenant_id()$q$,
    $q$UPDATE kyb_case SET status = 'NEEDS_INFO', decision_reason = 'x' WHERE tenant_id = app_tenant_id()$q$,
    $q$UPDATE kyb_case SET risk_level = 'LOW', risk_score = 1 WHERE tenant_id = app_tenant_id()$q$,
    $q$UPDATE kyb_case SET decided_at = now(), approved_at = now() WHERE tenant_id = app_tenant_id()$q$,
    $q$UPDATE kyb_case SET appeal_used = false, review_round = 9 WHERE tenant_id = app_tenant_id()$q$,
    $q$UPDATE kyb_case SET legal_name = 'Another Co' WHERE tenant_id = app_tenant_id()$q$,
    $q$UPDATE kyb_case SET control_verified_at = now() WHERE tenant_id = app_tenant_id()$q$,
    $q$DELETE FROM kyb_case WHERE tenant_id = app_tenant_id()$q$,
    $q$DELETE FROM kyb_document WHERE tenant_id = app_tenant_id()$q$,
    $q$UPDATE beneficial_owner SET ownership_pct = 99 WHERE tenant_id = app_tenant_id()$q$,
    $q$INSERT INTO beneficial_owner (tenant_id, case_id, full_name, is_controller, nationality, residence_country)
       VALUES (app_tenant_id(), 'aaaaaaaa-1313-0000-0000-000000000001', 'Late Entry', true, 'VN', 'VN')$q$,
    $q$INSERT INTO kyb_document (tenant_id, case_id, doc_type, storage_key, mime_type, size_bytes, sha256)
       VALUES (app_tenant_id(), 'aaaaaaaa-1313-0000-0000-000000000001', 'ADDRESS_PROOF', 'restricted/a/late.pdf', 'application/pdf', 1, repeat('9', 64))$q$
  ] LOOP
    BEGIN
      EXECUTE stmt;
      RAISE EXCEPTION 'tenant was allowed during review: %', stmt USING ERRCODE='T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 4: 审核中，商户定不了结果、填不了风险与判定信息，填报内容、文件、受益人都锁定';
END $$;
RESET ROLE;

-- ---------- 5. 平台判定：需补件 → 补件 → 未通过 → 申诉一次 → 未通过 → 不能再申诉 ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    UPDATE kyb_case SET status = 'NEEDS_INFO' WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001';
    RAISE EXCEPTION 'needs-info without a reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE kyb_case SET status = 'NOT_SUBMITTED' WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001';
    RAISE EXCEPTION 'case moved back to NOT_SUBMITTED' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE kyb_case SET status = 'NEEDS_INFO', decision_reason = '登记证明不清晰，请重新上传', risk_level = 'MEDIUM', risk_score = 55,
                      decided_by = 'cccccccc-1111-0000-0000-000000000009', rule_version = 'r1'
   WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001';
  UPDATE kyb_document SET review_status = 'REJECTED', review_note = '看不清注册号' WHERE id = 'aaaaaaaa-1515-0000-0000-000000000001';
  IF (SELECT decided_at FROM kyb_case WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001') IS NULL THEN
    RAISE EXCEPTION 'decided_at not stamped' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5a: 平台判“需补件”必须写原因，判定时间由数据库盖';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
-- 补件：需补件时资料解锁
INSERT INTO kyb_document (tenant_id, case_id, doc_type, storage_key, file_name, mime_type, size_bytes, sha256)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1313-0000-0000-000000000001','REGISTRATION_CERT','restricted/a/erc-2.pdf','erc-2.pdf','application/pdf', 4096, repeat('1', 64));
DELETE FROM kyb_document WHERE id = 'aaaaaaaa-1515-0000-0000-000000000001';
UPDATE kyb_case SET operating_address = 'Dong Nai', status = 'IN_REVIEW' WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001';
RESET ROLE;

SET ROLE app_platform;
UPDATE kyb_case SET status = 'REJECTED', decision_reason = '注册号在登记库里查不到' WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001';
RESET ROLE;

SET ROLE app_user;
UPDATE kyb_case SET status = 'IN_REVIEW' WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001';   -- 申诉
RESET ROLE;
SET ROLE app_platform;
DO $$ BEGIN
  IF NOT (SELECT appeal_used FROM kyb_case WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'appeal not recorded' USING ERRCODE='T0001'; END IF;
END $$;
UPDATE kyb_case SET status = 'REJECTED', decision_reason = '申诉材料仍不足' WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001';
RESET ROLE;
SET ROLE app_user;
DO $$ BEGIN
  BEGIN
    UPDATE kyb_case SET status = 'IN_REVIEW' WHERE id = 'aaaaaaaa-1313-0000-0000-000000000001';
    RAISE EXCEPTION 'second appeal accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 5b: 需补件时可以补件再提交；未通过可以申诉一次，再次未通过后不能再申诉';
END $$;
RESET ROLE;

-- ---------- 6. 制裁筛查：幂等、人工判定要留依据；筛查没做完不能通过 ----------
SET ROLE app_platform;
DO $$
DECLARE k kyb_case;
BEGIN
  BEGIN
    UPDATE kyb_case SET status = 'APPROVED' WHERE id = 'bbbbbbbb-1313-0000-0000-000000000002';
    RAISE EXCEPTION 'approved without any sanction screening' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;

  INSERT INTO sanction_screening (id, tenant_id, case_id, review_round, subject_type, screened_name, provider, scope_version, idempotency_key)
  VALUES ('bbbbbbbb-1616-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1313-0000-0000-000000000002', 1,
          'COMPANY','Kettle MY Sdn Bhd','sandbox','2026-11','kyb:b:1:company');
  BEGIN  -- 同一次筛查请求重放
    INSERT INTO sanction_screening (tenant_id, case_id, review_round, subject_type, screened_name, provider, scope_version, idempotency_key)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1313-0000-0000-000000000002', 1,'COMPANY','Kettle MY Sdn Bhd','sandbox','2026-11','kyb:b:1:company');
    RAISE EXCEPTION 'screening request replayed' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE sanction_screening SET status = 'CLEAR' WHERE id = 'bbbbbbbb-1616-0000-0000-000000000001';
    RAISE EXCEPTION 'result without completion time' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE sanction_screening SET status = 'CLEAR', completed_at = now(), provider_ref = 'sbx-001' WHERE id = 'bbbbbbbb-1616-0000-0000-000000000001';

  INSERT INTO sanction_screening (id, tenant_id, case_id, review_round, subject_type, beneficial_owner_id, screened_name, provider, scope_version, idempotency_key)
  VALUES ('bbbbbbbb-1616-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1313-0000-0000-000000000002', 1,
          'PERSON','bbbbbbbb-1414-0000-0000-000000000002','Tan Ah Kow','sandbox','2026-11','kyb:b:1:owner:1');
  BEGIN  -- 服务商的同一个结果（回调重放）
    UPDATE sanction_screening SET provider_ref = 'sbx-001' WHERE id = 'bbbbbbbb-1616-0000-0000-000000000002';
    RAISE EXCEPTION 'provider result attached twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO sanction_screening (tenant_id, case_id, review_round, subject_type, beneficial_owner_id, screened_name, provider, scope_version, idempotency_key)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1313-0000-0000-000000000002', 1,'COMPANY','bbbbbbbb-1414-0000-0000-000000000002','x','sandbox','2026-11','kyb:b:1:bad');
    RAISE EXCEPTION 'company screening tied to a person' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不能把筛查挂到别的租户的验证上
    INSERT INTO sanction_screening (tenant_id, case_id, review_round, subject_type, screened_name, provider, scope_version, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-1313-0000-0000-000000000002', 1,'COMPANY','x','sandbox','2026-11','kyb:x');
    RAISE EXCEPTION 'screening attached across tenants' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 6a: 筛查请求带幂等键，重放不会多筛一次；服务商的同一个结果只入库一次；跨租户挂不上';

  BEGIN  -- 受益人还在筛
    UPDATE kyb_case SET status = 'APPROVED' WHERE id = 'bbbbbbbb-1313-0000-0000-000000000002';
    RAISE EXCEPTION 'approved while an owner screening is pending' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE sanction_screening SET status = 'POTENTIAL_MATCH', completed_at = now(), hits = '[{"list":"OFAC-SDN","entry":"12345","score":0.82}]'
   WHERE id = 'bbbbbbbb-1616-0000-0000-000000000002';
  BEGIN  -- 疑似命中还没人判
    UPDATE kyb_case SET status = 'APPROVED' WHERE id = 'bbbbbbbb-1313-0000-0000-000000000002';
    RAISE EXCEPTION 'approved with an unresolved potential match' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE sanction_screening SET status = 'FALSE_POSITIVE' WHERE id = 'bbbbbbbb-1616-0000-0000-000000000002';
    RAISE EXCEPTION 'potential match dismissed without a reviewer' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE sanction_screening SET status = 'FALSE_POSITIVE', reviewed_by = 'cccccccc-1111-0000-0000-000000000009', reviewed_at = now()
     WHERE id = 'bbbbbbbb-1616-0000-0000-000000000002';
    RAISE EXCEPTION 'potential match dismissed without a note' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 先判成“确认命中”：这时不能通过
  UPDATE sanction_screening SET status = 'TRUE_MATCH', reviewed_by = 'cccccccc-1111-0000-0000-000000000009', reviewed_at = now(), review_note = '同名同国籍'
   WHERE id = 'bbbbbbbb-1616-0000-0000-000000000002';
  BEGIN
    UPDATE kyb_case SET status = 'APPROVED' WHERE id = 'bbbbbbbb-1313-0000-0000-000000000002';
    RAISE EXCEPTION 'approved with a confirmed sanctions match' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  -- 复核后改判为误报：可以通过
  UPDATE sanction_screening SET status = 'FALSE_POSITIVE', review_note = '出生年份不同，判为误报' WHERE id = 'bbbbbbbb-1616-0000-0000-000000000002';
  UPDATE kyb_case SET status = 'APPROVED', risk_level = 'LOW', decided_by = 'cccccccc-1111-0000-0000-000000000009', next_review_at = now() + interval '8760 hours'
   WHERE id = 'bbbbbbbb-1313-0000-0000-000000000002';
  SELECT * INTO k FROM kyb_case WHERE id = 'bbbbbbbb-1313-0000-0000-000000000002';
  IF k.status <> 'APPROVED' OR k.approved_at IS NULL OR k.decided_at IS NULL THEN
    RAISE EXCEPTION 'approval not stamped' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6b: 公司名称和每位受益人都筛完、没有未了结或确认命中的结果，才能通过；人工判定要有判定人和依据';
END $$;

-- ---------- 7. 信任等级：升到 T1 要有已通过的企业验证 ----------
DO $$ BEGIN
  BEGIN
    UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'tenant raised to T1 without approved KYB' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE tenant SET trust_level = 'T2', kyc_verified_at = now() WHERE id = 'cccccccc-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'tenant raised to T2 without any KYB' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, trust_level, kyc_verified_at)
    VALUES ('born-t1','X','X','VN','lighting','1.0','T1', now());
    RAISE EXCEPTION 'tenant born at T1' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 企业验证过了，但没留核验时间
    UPDATE tenant SET trust_level = 'T1' WHERE id = 'bbbbbbbb-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'T1 without kyc_verified_at' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now(), site_status = 'NORMAL' WHERE id = 'bbbbbbbb-0000-0000-0000-000000000002';
  RAISE NOTICE 'ok 7a: 没通过企业验证升不了级，新租户也不能一建就是 T1；通过后可以升到 T1 并解除“仅平台子域名”';
  BEGIN  -- 降回 T0 时站点状态不能还是“正常”
    UPDATE tenant SET trust_level = 'T0' WHERE id = 'bbbbbbbb-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'T0 tenant kept a NORMAL site' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 7b: 降级时站点状态要一并收回';
END $$;
RESET ROLE;

-- 已验证的租户：商户不能直接改法定名称（0100 的触发器），别的资料列照常能改；平台可以改
SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  BEGIN
    UPDATE tenant SET legal_name = 'Kettle Malaysia Holdings';
    RAISE EXCEPTION 'verified tenant renamed itself' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE tenant SET display_name_zh = '马来西亚电水壶厂（已验证）';
  BEGIN  -- 复核只能由平台发起
    UPDATE kyb_case SET status = 'IN_REVIEW' WHERE tenant_id = app_tenant_id();
    RAISE EXCEPTION 'tenant restarted its own review' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 7c: 已验证的租户，商户改不了法定名称，也不能自己发起复核';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$
DECLARE k kyb_case;
BEGIN
  UPDATE tenant SET legal_name = 'Kettle Malaysia Sdn Bhd' WHERE id = 'bbbbbbbb-0000-0000-0000-000000000002';
  -- 复核：轮次加一，申诉机会重置；新一轮要重新筛查
  UPDATE kyb_case SET status = 'IN_REVIEW' WHERE id = 'bbbbbbbb-1313-0000-0000-000000000002';
  SELECT * INTO k FROM kyb_case WHERE id = 'bbbbbbbb-1313-0000-0000-000000000002';
  IF k.review_round <> 2 OR k.appeal_used THEN RAISE EXCEPTION 'review round not advanced' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE kyb_case SET status = 'APPROVED' WHERE id = 'bbbbbbbb-1313-0000-0000-000000000002';
    RAISE EXCEPTION 're-approved on last round''s screening' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  IF (SELECT trust_level FROM tenant WHERE id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 'T1' THEN
    RAISE EXCEPTION 'trust level dropped during re-review' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 7d: 平台发起复核后轮次加一、申诉机会重置；上一轮的筛查不算数；复核期间等级不自动下降';
END $$;

-- ---------- 8. 取值、清理、删除 ----------
DO $$ BEGIN
  -- R-048 企业验证资料读取闸：这段用系统账号（平台程序）造数与校验，豁免读取闸
  PERFORM set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', true);
  PERFORM set_config('app.access_reason', 'system:frz04.seed:kyb-0130', true);
  BEGIN
    INSERT INTO kyb_case (tenant_id, status) VALUES ('cccccccc-0000-0000-0000-000000000003', 'PENDING');
    RAISE EXCEPTION 'unknown kyb status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE sanction_screening SET status = 'BLOCKED' WHERE id = 'bbbbbbbb-1616-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown screening status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE kyb_document SET review_status = 'MAYBE' WHERE id = 'bbbbbbbb-1515-0000-0000-000000000002';
    RAISE EXCEPTION 'unknown document review status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE kyb_case SET risk_score = 101 WHERE id = 'bbbbbbbb-1313-0000-0000-000000000002';
    RAISE EXCEPTION 'risk score above 100' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 8a: 状态、审核结论、风险评分的取值都受约束';

  BEGIN  -- 标了“已清理”却还留着对象键
    UPDATE kyb_document SET purged_at = now() WHERE id = 'bbbbbbbb-1515-0000-0000-000000000002';
    RAISE EXCEPTION 'purged document still points at a file' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE kyb_document SET doc_number_enc = '\x01' WHERE id = 'bbbbbbbb-1515-0000-0000-000000000002';
  BEGIN
    UPDATE kyb_document SET purged_at = now(), storage_key = NULL, file_name = NULL WHERE id = 'bbbbbbbb-1515-0000-0000-000000000002';
    RAISE EXCEPTION 'purged document still holds an ID number' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE kyb_document SET purged_at = now(), storage_key = NULL, file_name = NULL, doc_number_enc = NULL, ocr_fields_enc = NULL
   WHERE id = 'bbbbbbbb-1515-0000-0000-000000000002';
  RAISE NOTICE 'ok 8b: 到期清理后只留一行空壳：没有对象键、文件名和证件号';

  BEGIN  -- 验证资料不随租户级联删除
    DELETE FROM tenant WHERE id = 'bbbbbbbb-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'tenant deleted while KYB records remain' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 受益人不能挂到别的租户的验证上
    INSERT INTO beneficial_owner (tenant_id, case_id, full_name, is_controller, nationality, residence_country)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-1313-0000-0000-000000000002','Cross', true, 'VN', 'VN');
    RAISE EXCEPTION 'beneficial owner attached across tenants' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 文件不能挂到别的租户的受益人名下
    INSERT INTO kyb_document (tenant_id, case_id, beneficial_owner_id, doc_type, storage_key, mime_type, size_bytes, sha256)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1313-0000-0000-000000000001','bbbbbbbb-1414-0000-0000-000000000002','OWNER_ID','restricted/a/x.jpg','image/jpeg', 1, repeat('7', 64));
    RAISE EXCEPTION 'document attached to another tenant''s owner' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  -- 删掉一位受益人：他的筛查记录留着，只是不再指向这个人
  DELETE FROM beneficial_owner WHERE id = 'bbbbbbbb-1414-0000-0000-000000000002';
  IF (SELECT count(*) FROM sanction_screening WHERE id = 'bbbbbbbb-1616-0000-0000-000000000002' AND beneficial_owner_id IS NULL AND screened_name = 'Tan Ah Kow') <> 1 THEN
    RAISE EXCEPTION 'screening record lost with the owner' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 8c: 验证资料不随租户级联删除；跨租户挂不上；受益人删掉后筛查记录还在';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
