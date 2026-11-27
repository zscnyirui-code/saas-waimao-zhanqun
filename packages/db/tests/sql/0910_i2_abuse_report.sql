-- =====================================================================
-- 0910_i2_abuse_report.sql 的断言：举报与侵权通知、官方来函
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出；满足时输出 ok N，最后一条是“全部测试通过”。
-- =====================================================================
SET client_min_messages = notice;

SET ROLE app_platform;
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000009';
SET app.access_reason = '处理举报队列';
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-my','Lamp MY Sdn Bhd','甲：马来西亚灯饰厂','MY','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-sg','Kettle SG Pte Ltd','乙：新加坡小家电厂','SG','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','甲老板'),
 ('eeeeeeee-1111-0000-0000-000000000009','ops@platform.example','运营同事');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER');
INSERT INTO staff_account (user_id, role) VALUES ('eeeeeeee-1111-0000-0000-000000000009','PLATFORM_ADMIN');

-- =====================================================================
-- 1. 买家端：只能按列写入本站点的页脚举报，带幂等键；读不到任何举报
-- =====================================================================
SET ROLE app_public;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
INSERT INTO abuse_report (tenant_id, source, category, target_url, description, reporter_name, reporter_email, dedupe_key) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','SITE_FOOTER','COUNTERFEIT','https://lamp-my.example.com/products/x',
  '页面上卖的是仿冒某品牌的灯具', 'Brand Legal', 'legal@brand.example', 'footer-req-0000000001');
DO $$ BEGIN
  RAISE NOTICE 'ok 1a: 买家端能在本站点提交页脚举报';
  BEGIN
    INSERT INTO abuse_report (tenant_id, source, category, target_url, description, dedupe_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','SITE_FOOTER','COUNTERFEIT','https://lamp-my.example.com/products/x','重复提交','footer-req-0000000001');
    RAISE EXCEPTION 'replayed footer report accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 1b: 同一次提交重放被幂等键挡下';
  END;
  BEGIN
    PERFORM count(*) FROM abuse_report;
    RAISE EXCEPTION 'public read reports' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO abuse_report (tenant_id, source, category, target_url, description, dedupe_key)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','SITE_FOOTER','FRAUD','https://kettle-sg.example.com/','x','footer-req-0000000002');
    RAISE EXCEPTION 'public reported into another tenant context' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO abuse_report (tenant_id, source, category, target_url, description, dedupe_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','EMAIL','FRAUD','https://lamp-my.example.com/','x','<abc@mail.example>');
    RAISE EXCEPTION 'public wrote a non-footer report' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO abuse_report (tenant_id, source, category, target_url, description)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','SITE_FOOTER','FRAUD','https://lamp-my.example.com/','x');
    RAISE EXCEPTION 'footer report without idempotency key' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO abuse_report (tenant_id, source, category, target_url, description, dedupe_key, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','SITE_FOOTER','FRAUD','https://lamp-my.example.com/','x','footer-req-0000000003','DISMISSED');
    RAISE EXCEPTION 'public set status' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 1c: 买家端读不到举报；写不进别的租户、写不了别的来路、不带幂等键写不进、填不了状态';
  END;
  BEGIN
    INSERT INTO abuse_report (tenant_id, source, category, target_url, description, dedupe_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','SITE_FOOTER','SPAM','https://lamp-my.example.com/','x','footer-req-0000000004');
    RAISE EXCEPTION 'unknown category' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO abuse_report (tenant_id, source, category, target_url, description, dedupe_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','SITE_FOOTER','FRAUD','javascript:alert(1)','x','footer-req-0000000005');
    RAISE EXCEPTION 'non-http target accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 1d: 类别取 I2-01 的清单；被举报的必须是网址';
  END;
END $$;
RESET app.tenant_id;

-- =====================================================================
-- 2. 平台：邮件举报分拣、发布前检测、处理流程、反通知
-- =====================================================================
SET ROLE app_platform;
INSERT INTO abuse_report (id, tenant_id, source, category, target_url, description, reporter_email, dedupe_key) VALUES
 ('dddddddd-0000-0000-0000-000000000001', NULL, 'EMAIL', 'TRADEMARK', 'https://kettle-sg.example.com/brand-x',
  '商标侵权投诉，附注册证', 'ip@owner.example', '<20261125.1234@mail.owner.example>');
INSERT INTO abuse_report (id, tenant_id, source, category, target_url, description, evidence, dedupe_key) VALUES
 ('dddddddd-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'PRE_PUBLISH_SCAN', 'IMPERSONATION',
  'https://lamp-my.example.com/login', '发布前检测：仿冒登录页特征', '[{"signal": "login_form_brand_logo", "score": 0.97}]',
  'scan:release-0001:phishing_login');
DO $$ BEGIN
  BEGIN
    INSERT INTO abuse_report (tenant_id, source, category, target_url, description, dedupe_key)
    VALUES (NULL, 'EMAIL', 'TRADEMARK', 'https://kettle-sg.example.com/brand-x', '同一封邮件又拉了一次', '<20261125.1234@mail.owner.example>');
    RAISE EXCEPTION 'same email ingested twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO abuse_report (tenant_id, source, category, target_url, description)
    VALUES (NULL, 'EMAIL', 'FRAUD', 'https://x.example.com/', '没有 Message-ID');
    RAISE EXCEPTION 'email report without dedupe key' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO abuse_report (tenant_id, source, category, target_url, description, dedupe_key, status)
    VALUES (NULL, 'STAFF', 'FRAUD', 'https://x.example.com/', '直接结案', NULL, 'ACTIONED');
    RAISE EXCEPTION 'report created already actioned' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception OR check_violation THEN RAISE NOTICE 'ok 2a: 邮件按 Message-ID、检测按“版本:规则”去重；举报只能从“新进”开始';
  END;
  -- 分拣：填上被举报的租户；之后不能改成别的租户
  UPDATE abuse_report SET tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002', status = 'IN_REVIEW',
         assignee_id = 'eeeeeeee-1111-0000-0000-000000000009' WHERE id = 'dddddddd-0000-0000-0000-000000000001';
  BEGIN
    UPDATE abuse_report SET tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' WHERE id = 'dddddddd-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'report moved to another tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE abuse_report SET description = '改写举报内容' WHERE id = 'dddddddd-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'report content edited' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 2b: 分拣时填上被举报的租户，之后不能改成别的租户；举报内容不可改';
  END;
  BEGIN
    UPDATE abuse_report SET status = 'ACTIONED' WHERE id = 'dddddddd-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'actioned without a note' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE abuse_report SET status = 'ACTIONED', resolution_note = '核实属实，已下线涉事页面' WHERE id = 'dddddddd-0000-0000-0000-000000000001';
  IF (SELECT resolved_at <> now() OR resolved_by IS DISTINCT FROM 'eeeeeeee-1111-0000-0000-000000000009' FROM abuse_report WHERE id = 'dddddddd-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'resolution should be stamped with time and staff' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2c: 结案必须写处理说明，结案时刻与处理人由数据库盖';
  BEGIN
    UPDATE abuse_report SET status = 'IN_REVIEW' WHERE id = 'dddddddd-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'closed report reopened' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE abuse_report SET resolution_note = '改结论' WHERE id = 'dddddddd-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'resolution rewritten' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 2d: 结案之后不能重开，处理结果不能改';
  END;
  -- I2-04 反通知：只对版权、商标投诉，且已处置
  UPDATE abuse_report SET counter_notice_at = now() WHERE id = 'dddddddd-0000-0000-0000-000000000001';
  BEGIN
    UPDATE abuse_report SET counter_notice_at = now() WHERE id = 'dddddddd-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'counter notice on a phishing scan' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2e: 反通知只记在已处置的版权、商标投诉上';
  END;
  UPDATE abuse_report SET status = 'DISMISSED', resolution_note = '误报：商户自己的品牌登录页' WHERE id = 'dddddddd-0000-0000-0000-000000000002';
END $$;

-- =====================================================================
-- 3. 商户看不到任何举报（保护举报人）
-- =====================================================================
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    PERFORM count(*) FROM abuse_report;
    RAISE EXCEPTION 'merchant read abuse reports' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM count(*) FROM official_request;
    RAISE EXCEPTION 'merchant read official requests' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 3: 商户读不到举报（包括针对自己的），也读不到官方来函';
  END;
END $$;

-- =====================================================================
-- 4. 官方来函：受理、答复要写要点和负责人；保密令下不能告知商户；留档只能追加
-- =====================================================================
SET ROLE app_platform;
RESET app.tenant_id;
RESET app.user_id;
INSERT INTO official_request (id, tenant_id, authority, jurisdiction, request_type, reference_no, received_via, due_at, summary, document_keys, notification_prohibited) VALUES
 ('ffffffff-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','Royal Malaysia Police','MY','DATA_PRESERVATION','RMP/2026/889','EMAIL',
  now() + interval '7 days','要求保全某站点近 30 天的询盘记录', ARRAY['official/2026/rmp-889.pdf'], true);
DO $$ BEGIN
  BEGIN
    UPDATE official_request SET merchant_notified_at = now() WHERE id = 'ffffffff-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'merchant notified despite gag order' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 4a: 来函要求保密时不能记“已告知商户”';
  END;
  BEGIN
    UPDATE official_request SET status = 'RESPONDED' WHERE id = 'ffffffff-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'responded without summary' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE official_request SET status = 'RESPONDED', response_summary = '已按要求保全并回函确认', handled_by = 'eeeeeeee-1111-0000-0000-000000000009',
         document_keys = document_keys || 'official/2026/rmp-889-reply.pdf'::text WHERE id = 'ffffffff-0000-0000-0000-000000000001';
  IF (SELECT responded_at <> now() FROM official_request WHERE id = 'ffffffff-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'responded_at should be stamped' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4b: 答复必须写要点和负责人，答复时刻由数据库盖';
  BEGIN
    UPDATE official_request SET document_keys = ARRAY['official/2026/rmp-889-reply.pdf'] WHERE id = 'ffffffff-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'archived document removed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE official_request SET response_summary = '改口' WHERE id = 'ffffffff-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'response rewritten' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE official_request SET status = 'IN_REVIEW' WHERE id = 'ffffffff-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'responded request reopened' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 4c: 留档只能追加，答复不能改，答复后不能回到复核';
  END;
  BEGIN
    INSERT INTO official_request (authority, jurisdiction, request_type, received_via, received_at, due_at, summary)
    VALUES ('PDPC', 'SG', 'DATA_DISCLOSURE', 'PORTAL', now(), now() - interval '1 day', '期限早于收到时间');
    RAISE EXCEPTION 'due before receipt' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO official_request (authority, jurisdiction, request_type, received_via, summary)
    VALUES ('PDPC', 'Singapore', 'DATA_DISCLOSURE', 'PORTAL', '国家写法不对');
    RAISE EXCEPTION 'bad jurisdiction' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation OR string_data_right_truncation THEN RAISE NOTICE 'ok 4d: 期限不能早于收到时间；国家用两位代码';
  END;
END $$;

RESET ROLE;
RESET app.staff_id;
RESET app.access_reason;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM table_registry WHERE table_name = 'abuse_report' AND kind = 'PLATFORM' AND module = 'I2' AND public_read AND NOT append_only)
     OR NOT EXISTS (SELECT 1 FROM table_registry WHERE table_name = 'official_request' AND kind = 'PLATFORM' AND module = 'I2' AND NOT public_read) THEN
    RAISE EXCEPTION 'registry rows wrong' USING ERRCODE='T0001'; END IF;
  IF obj_description('abuse_report'::regclass, 'pg_class') NOT LIKE 'I2 %' OR obj_description('official_request'::regclass, 'pg_class') NOT LIKE 'I2 %' THEN
    RAISE EXCEPTION 'table comments should start with the module code' USING ERRCODE='T0001'; END IF;
  IF has_table_privilege('app_public', 'abuse_report', 'SELECT') OR has_column_privilege('app_public', 'abuse_report', 'status', 'INSERT')
     OR has_table_privilege('app_user', 'abuse_report', 'SELECT') OR has_table_privilege('app_public', 'official_request', 'INSERT') THEN
    RAISE EXCEPTION 'privileges wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5: 两张表登记在 I2 名下；买家端只有页脚举报的按列 INSERT，商户没有任何权限';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
