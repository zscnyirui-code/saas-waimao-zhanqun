-- =====================================================================
-- 0930_i5_compliance.sql 的断言：保留期限、删除记录、数据主体请求、子处理方、泄露事件与通知期限
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出；满足时输出 ok N，最后一条是“全部测试通过”。
-- =====================================================================
SET client_min_messages = notice;

SET ROLE app_platform;
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000009';
SET app.access_reason = '合规运营';
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-my','Lamp MY Sdn Bhd','甲：马来西亚灯饰厂','MY','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-sg','Kettle SG Pte Ltd','乙：新加坡小家电厂','SG','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','甲老板'),
 ('aaaaaaaa-1111-0000-0000-000000000002','sales@lamp.example','甲业务'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','乙老板'),
 ('eeeeeeee-1111-0000-0000-000000000009','dpo@platform.example','数据保护官');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002','SALES'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO staff_account (user_id, role) VALUES ('eeeeeeee-1111-0000-0000-000000000009','PLATFORM_ADMIN');

-- =====================================================================
-- 1. 保留期限：按共用规范 5.5 预置；企业验证文件按国家另配
-- =====================================================================
INSERT INTO retention_policy (data_category, country, retention, anchor, is_minimum, note)
VALUES ('KYB_DOCUMENT', 'VN', interval '5 years', 'RELATIONSHIP_END', true, '越南：线下确定的期限');
DO $$ BEGIN
  IF (SELECT count(*) FROM retention_policy WHERE country IS NULL) <> 23 THEN
    RAISE EXCEPTION 'default retention rows missing' USING ERRCODE='T0001'; END IF;
  IF (SELECT retention FROM retention_policy WHERE data_category = 'SPAM_INQUIRY') <> interval '30 days'
     OR (SELECT retention FROM retention_policy WHERE data_category = 'AUDIT_LOG' AND is_minimum) <> interval '24 months'
     OR (SELECT retention FROM retention_policy WHERE data_category = 'ANALYTICS_EVENT') <> interval '13 months'
     OR (SELECT retention FROM retention_policy WHERE data_category = 'PAYMENT_RECORD' AND is_minimum) <> interval '7 years'
     OR (SELECT retention FROM retention_policy WHERE data_category = 'TERMINATED_TENANT' AND anchor = 'TENANT_OFFBOARDED') <> interval '90 days'
     OR (SELECT merchant_adjustable FROM retention_policy WHERE data_category = 'CHAT_MESSAGE') <> 'SHORTEN_ONLY'
     OR (SELECT retention IS NOT NULL FROM retention_policy WHERE data_category = 'KYB_DOCUMENT' AND country IS NULL) THEN
    RAISE EXCEPTION 'seeded retention values do not match 5.5' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1a: 保留期限按共用规范 5.5 预置（垃圾询盘 30 天、审计不少于 24 个月、统计明细 13 个月、财务不少于 7 年、终止租户 90 天……）；企业验证文件可以按国家另配';
  BEGIN
    INSERT INTO retention_policy (data_category, retention, anchor) VALUES ('SPAM_INQUIRY', interval '60 days', 'CREATED_AT');
    RAISE EXCEPTION 'second default for one category' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO retention_policy (data_category, country, retention, anchor) VALUES ('AUDIT_LOG', 'VN', interval '12 months', 'CREATED_AT');
    RAISE EXCEPTION 'per-country row for a non-KYB category' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO retention_policy (data_category, country, retention, anchor) VALUES ('KYB_DOCUMENT', 'MY', interval '-1 day', 'RELATIONSHIP_END');
    RAISE EXCEPTION 'negative retention' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE retention_policy SET retention = NULL WHERE data_category = 'AUDIT_LOG';
    RAISE EXCEPTION 'fixed category without period' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE retention_policy SET retention = interval '1 year' WHERE data_category = 'INQUIRY_ATTACHMENT';
    RAISE EXCEPTION 'period on a parent-bound category' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 1b: 每类数据只有一条默认值；只有企业验证文件能按国家配；期限为正；“随上级”“存续期间”不配期限，其余必须配';
  END;
END $$;

-- =====================================================================
-- 2. 删除记录：只增不改；幂等；按依据要求必填项；租户是软引用
-- =====================================================================
INSERT INTO deletion_record (run_key, basis, data_category, cutoff, retention, rows_deleted, objects_deleted, outcome, started_at, finished_at) VALUES
 ('retention:SPAM_INQUIRY:2026-11-25', 'RETENTION_EXPIRED', 'SPAM_INQUIRY', now() - interval '30 days', interval '30 days', 42, 3, 'SUCCEEDED', now() - interval '2 minutes', now());
INSERT INTO deletion_record (run_key, basis, data_category, tenant_id, rows_deleted, outcome, started_at, finished_at) VALUES
 ('tenant-terminated:cccccccc-dead:all', 'TENANT_TERMINATED', 'TERMINATED_TENANT', 'cccccccc-dead-0000-0000-000000000000', 18234, 'SUCCEEDED', now() - interval '1 hour', now());
DO $$ BEGIN
  RAISE NOTICE 'ok 2a: 按保留期删除与租户终止删除各记一行；已经不存在的租户也能记（软引用，删除证明比租户活得长）';
  BEGIN
    INSERT INTO deletion_record (run_key, basis, data_category, cutoff, retention, rows_deleted, outcome, started_at, finished_at)
    VALUES ('retention:SPAM_INQUIRY:2026-11-25', 'RETENTION_EXPIRED', 'SPAM_INQUIRY', now(), interval '30 days', 0, 'SUCCEEDED', now(), now());
    RAISE EXCEPTION 'replayed deletion run' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO deletion_record (run_key, basis, data_category, rows_deleted, outcome, started_at, finished_at)
    VALUES ('retention:MODEL_CALL:2026-11-25', 'RETENTION_EXPIRED', 'MODEL_CALL', 10, 'SUCCEEDED', now(), now());
    RAISE EXCEPTION 'retention run without cutoff' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO deletion_record (run_key, basis, data_category, tenant_id, rows_deleted, outcome, started_at, finished_at)
    VALUES ('dsr:missing-request-id', 'DATA_SUBJECT_REQUEST', 'INQUIRY_AND_CONTACT', 'aaaaaaaa-0000-0000-0000-000000000001', 3, 'SUCCEEDED', now(), now());
    RAISE EXCEPTION 'dsr deletion without request' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO deletion_record (run_key, basis, data_category, rows_deleted, outcome, started_at, finished_at)
    VALUES ('tenant-terminated:no-tenant', 'TENANT_TERMINATED', 'TERMINATED_TENANT', 1, 'SUCCEEDED', now(), now());
    RAISE EXCEPTION 'tenant deletion without tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO deletion_record (run_key, basis, data_category, cutoff, retention, rows_deleted, outcome, started_at, finished_at)
    VALUES ('retention:CHAT_MESSAGE:2026-11-25', 'RETENTION_EXPIRED', 'CHAT_MESSAGE', now(), interval '90 days', 0, 'FAILED', now(), now());
    RAISE EXCEPTION 'failure without error' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO deletion_record (run_key, basis, data_category, cutoff, retention, rows_deleted, outcome, started_at, finished_at)
    VALUES ('retention:AUDIT_LOG:2026-11-25', 'RETENTION_EXPIRED', 'AUDIT_LOG', now(), interval '24 months', -1, 'SUCCEEDED', now(), now());
    RAISE EXCEPTION 'negative row count' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2b: 同一次删除重跑只记一次；按依据必填截止时刻、请求编号、租户；失败要写原因；条数不为负';
  END;
  BEGIN
    UPDATE deletion_record SET rows_deleted = 0;
    RAISE EXCEPTION 'deletion record edited' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM deletion_record;
    RAISE EXCEPTION 'deletion record deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2c: 删除记录只增不改，平台角色也改不了、删不了';
  END;
END $$;
RESET ROLE;
DO $$ BEGIN
  BEGIN
    TRUNCATE deletion_record;
    RAISE EXCEPTION 'owner truncated deletion records' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 2d: 库所有者也清空不了删除记录';
  END;
END $$;

-- =====================================================================
-- 3. 数据主体请求：买家端只能提交买家请求；平台计时与办结；商户看买家请求、同事个人请求只有本人看得到
-- =====================================================================
SET ROLE app_public;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
INSERT INTO data_subject_request (tenant_id, request_type, subject_kind, jurisdiction, requester_name, requester_email, details, idempotency_key) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','ERASURE','BUYER','DE','Hans Buyer','hans@buyer.example','请删除我在贵站提交的询盘与联系方式','dsr-form-000000000000001');
DO $$ BEGIN
  RAISE NOTICE 'ok 3a: 买家能在站点上提交数据主体请求（C10-06）';
  BEGIN
    INSERT INTO data_subject_request (tenant_id, request_type, subject_kind, requester_email, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','ERASURE','BUYER','hans@buyer.example','dsr-form-000000000000001');
    RAISE EXCEPTION 'replayed buyer request' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO data_subject_request (tenant_id, request_type, subject_kind, requester_email, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','ACCESS','MERCHANT_USER','x@buyer.example','dsr-form-000000000000002');
    RAISE EXCEPTION 'public filed a merchant-user request' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO data_subject_request (tenant_id, request_type, subject_kind, requester_email, idempotency_key)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','ACCESS','BUYER','x@buyer.example','dsr-form-000000000000003');
    RAISE EXCEPTION 'public filed into another tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO data_subject_request (tenant_id, request_type, subject_kind, requester_email)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','ACCESS','BUYER','x@buyer.example');
    RAISE EXCEPTION 'public request without idempotency key' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO data_subject_request (tenant_id, request_type, subject_kind, requester_email, idempotency_key, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','ACCESS','BUYER','x@buyer.example','dsr-form-000000000000004','COMPLETED');
    RAISE EXCEPTION 'public set status' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM count(*) FROM data_subject_request;
    RAISE EXCEPTION 'public read requests' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 3b: 买家端重复提交被幂等键挡下；只能提交本站点的买家请求、必须带幂等键、填不了状态、读不到任何请求';
  END;
END $$;
RESET app.tenant_id;

SET ROLE app_platform;
INSERT INTO ticket (id, tenant_id, category, subject, source) VALUES
 ('aaaaaaaa-7171-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'DATA_SUBJECT_REQUEST', '买家要求查阅数据', 'STAFF');
INSERT INTO data_subject_request (id, tenant_id, ticket_id, request_type, subject_kind, jurisdiction, requester_email, subject_user_id) VALUES
 ('d5d5d5d5-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-7171-0000-0000-000000000001','PORTABILITY','MERCHANT_USER','MY',
  'sales@lamp.example','aaaaaaaa-1111-0000-0000-000000000002');
DO $$
DECLARE v_buyer uuid := (SELECT id FROM data_subject_request WHERE subject_kind = 'BUYER');
BEGIN
  IF (SELECT controller FROM data_subject_request WHERE id = v_buyer) <> 'MERCHANT'
     OR (SELECT controller FROM data_subject_request WHERE id = 'd5d5d5d5-0000-0000-0000-000000000002') <> 'PLATFORM' THEN
    RAISE EXCEPTION 'controller role wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3c: 角色界定由数据库算出：买家数据的控制者是商户，商户账号数据的控制者是平台（I5-01）';
  BEGIN
    UPDATE data_subject_request SET status = 'IN_PROGRESS' WHERE id = 'd5d5d5d5-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'in progress without a deadline' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE data_subject_request SET status = 'FORWARDED', due_at = now() + interval '21 days' WHERE id = 'd5d5d5d5-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'merchant-user request forwarded to merchant' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 3d: 开始处理必须先定办结期限（计时）；商户成员个人的请求不能转给商户';
  END;
  UPDATE data_subject_request SET status = 'FORWARDED', due_at = now() + interval '30 days' WHERE id = v_buyer;
  UPDATE data_subject_request SET status = 'IN_PROGRESS', due_at = now() + interval '21 days' WHERE id = 'd5d5d5d5-0000-0000-0000-000000000002';
  BEGIN
    UPDATE data_subject_request SET status = 'COMPLETED', outcome_note = '已导出并发送', handled_by = 'eeeeeeee-1111-0000-0000-000000000009'
     WHERE id = 'd5d5d5d5-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'completed without identity verification' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE data_subject_request SET identity_verified_at = now() WHERE id = 'd5d5d5d5-0000-0000-0000-000000000002';
  UPDATE data_subject_request SET status = 'COMPLETED', outcome_note = '已导出 JSON 并通过安全链接发送', handled_by = 'eeeeeeee-1111-0000-0000-000000000009'
   WHERE id = 'd5d5d5d5-0000-0000-0000-000000000002';
  IF (SELECT completed_at <> now() FROM data_subject_request WHERE id = 'd5d5d5d5-0000-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'completion time should be stamped' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE data_subject_request SET outcome_note = '改结论' WHERE id = 'd5d5d5d5-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'completed request edited' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE data_subject_request SET status = 'IN_PROGRESS' WHERE id = 'd5d5d5d5-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'completed request reopened' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE data_subject_request SET request_type = 'ACCESS' WHERE id = v_buyer;
    RAISE EXCEPTION 'request type changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 3e: 办结前要核实身份、写结论和负责人，时刻由数据库盖；办结后不可改、不能重开；请求类型不可改';
  END;
  INSERT INTO deletion_record (run_key, basis, data_category, tenant_id, data_subject_request_id, rows_deleted, outcome, started_at, finished_at)
  VALUES ('dsr:' || v_buyer::text, 'DATA_SUBJECT_REQUEST', 'INQUIRY_AND_CONTACT', 'aaaaaaaa-0000-0000-0000-000000000001', v_buyer, 4, 'SUCCEEDED', now(), now());
  RAISE NOTICE 'ok 3f: 因数据主体请求删除的数据记下删除记录，关联到那个请求';
END $$;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM data_subject_request) <> 1 OR (SELECT subject_kind FROM data_subject_request) <> 'BUYER' THEN
    RAISE EXCEPTION 'owner should see only the buyer request' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE data_subject_request SET status = 'COMPLETED';
    RAISE EXCEPTION 'merchant updated a request' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 3g: 老板看得到买家的请求（他是控制者），看不到业务以个人身份提的请求；商户不能改请求';
  END;
END $$;
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM data_subject_request) <> 2 THEN
    RAISE EXCEPTION 'requester should see own request' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3h: 业务本人看得到自己的请求';
END $$;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM data_subject_request) <> 0 THEN RAISE EXCEPTION 'cross-tenant request visible' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3i: 乙看不到甲的数据主体请求';
END $$;

-- =====================================================================
-- 4. 子处理方：先公告后生效；同一服务商同时只有一个未结束的版本；已公告的版本不可改
-- =====================================================================
SET ROLE app_platform;
RESET app.tenant_id;
RESET app.user_id;
INSERT INTO subprocessor (id, code, version, name, purpose, data_levels, locations, announced_at, effective_from) VALUES
 ('5b5b5b5b-0000-0000-0000-000000000001','cloudflare', 1, 'Cloudflare', '域名、证书、分发、边缘存储、人机验证', '{PUBLIC}', '{US}', now(), now()),
 ('5b5b5b5b-0000-0000-0000-000000000002','aws', 1, '云厂商（AWS 新加坡）', '应用、数据库、自托管的开源系统、邮件', '{PUBLIC,INTERNAL,PERSONAL,RESTRICTED}', '{SG}', now(), now());
DO $$ BEGIN
  RAISE NOTICE 'ok 4a: 上线时的初版清单可以公告即生效';
  BEGIN
    INSERT INTO subprocessor (code, version, name, purpose, data_levels, locations, effective_from)
    VALUES ('cloudflare', 2, 'Cloudflare', '新增：日志分析', '{PUBLIC,PERSONAL}', '{US}', now() + interval '30 days');
    RAISE EXCEPTION 'two open versions for one subprocessor' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  UPDATE subprocessor SET effective_until = now() + interval '30 days' WHERE id = '5b5b5b5b-0000-0000-0000-000000000001';
  INSERT INTO subprocessor (code, version, name, purpose, data_levels, locations, effective_from)
  VALUES ('cloudflare', 2, 'Cloudflare', '域名、证书、分发、边缘存储、人机验证；新增日志分析', '{PUBLIC,PERSONAL}', '{US}', now() + interval '30 days');
  RAISE NOTICE 'ok 4b: 变更要公告一个新版本：旧版本先定好停用时刻，新版本 30 天后生效；同一服务商同时只有一个未结束的版本';
  BEGIN
    INSERT INTO subprocessor (code, version, name, purpose, data_levels, announced_at, effective_from)
    VALUES ('bundle-social', 1, 'bundle.social', '社媒授权与发布', '{PUBLIC}', now(), now() - interval '1 day');
    RAISE EXCEPTION 'effective before announced' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO subprocessor (code, version, name, purpose, data_levels, effective_from)
    VALUES ('bundle-social', 1, 'bundle.social', '社媒授权与发布', '{SECRET}', now() + interval '30 days');
    RAISE EXCEPTION 'unknown data level' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE subprocessor SET purpose = '悄悄改了用途' WHERE id = '5b5b5b5b-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'announced version edited' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE subprocessor SET effective_until = now() + interval '60 days' WHERE id = '5b5b5b5b-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'end date changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE subprocessor SET effective_until = now() - interval '1 day' WHERE id = '5b5b5b5b-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'retroactive end accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception OR check_violation THEN RAISE NOTICE 'ok 4c: 生效不早于公告；数据级别取 DATA_LEVELS；已公告的版本不可改；停用时刻定下后不可改、不能追溯';
  END;
END $$;

-- =====================================================================
-- 5. 泄露事件：发现 → 定级 → 通知 → 结案；法定期限由数据库守住
-- =====================================================================
INSERT INTO breach_incident (id, title, description, discovered_at, reported_by, affected_countries, affected_data_levels) VALUES
 ('b4b4b4b4-0000-0000-0000-000000000001','询盘导出链接被转发','一个已过期的导出链接被重新激活，涉及部分买家邮箱', now() - interval '10 hours',
  'eeeeeeee-1111-0000-0000-000000000009', '{MY,SG,VN}', '{PERSONAL}');
INSERT INTO breach_notification (incident_id, recipient, jurisdiction, due_at) VALUES
 ('b4b4b4b4-0000-0000-0000-000000000001','REGULATOR','MY', now() - interval '10 hours' + interval '72 hours'),
 ('b4b4b4b4-0000-0000-0000-000000000001','REGULATOR','VN', now() + interval '24 hours');
INSERT INTO breach_notification (incident_id, recipient, tenant_id, due_at) VALUES
 ('b4b4b4b4-0000-0000-0000-000000000001','MERCHANT','aaaaaaaa-0000-0000-0000-000000000001', now() + interval '12 hours');
DO $$ BEGIN
  RAISE NOTICE 'ok 5a: 发现后登记事件与各项通知义务（监管机构按国家、商户按租户）';
  BEGIN
    INSERT INTO breach_notification (incident_id, recipient, jurisdiction, due_at)
    VALUES ('b4b4b4b4-0000-0000-0000-000000000001','REGULATOR','SG', now() - interval '10 hours' + interval '4 days');
    RAISE EXCEPTION 'SG deadline later than 3 days' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE breach_notification SET due_at = due_at + interval '1 day' WHERE jurisdiction = 'MY';
    RAISE EXCEPTION 'MY deadline pushed beyond 72 hours' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 5b: 马来西亚、越南的监管通知不晚于发现后 72 小时，新加坡不晚于定级后 3 个日历日，期限往后推不了';
  END;
  BEGIN
    INSERT INTO breach_notification (incident_id, recipient, jurisdiction, due_at)
    VALUES ('b4b4b4b4-0000-0000-0000-000000000001','REGULATOR','MY', now() + interval '1 hour');
    RAISE EXCEPTION 'duplicate obligation' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO breach_notification (incident_id, recipient, due_at) VALUES ('b4b4b4b4-0000-0000-0000-000000000001','MERCHANT', now() + interval '1 hour');
    RAISE EXCEPTION 'merchant notice without tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 5c: 同一事件对同一对象只有一项通知义务；通知商户必须写明哪一家';
  END;
  BEGIN
    UPDATE breach_incident SET status = 'NOTIFYING' WHERE id = 'b4b4b4b4-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'skipped assessment' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE breach_incident SET status = 'ASSESSED' WHERE id = 'b4b4b4b4-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'assessed without severity' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE breach_incident SET discovered_at = now() WHERE id = 'b4b4b4b4-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'discovery time moved' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 5d: 不能跳过定级；定级要写级别与门槛结论；发现时刻不可改（期限从它起算）';
  END;
  UPDATE breach_incident SET status = 'ASSESSED', severity = 'HIGH', notifiable = true, assessed_by = 'eeeeeeee-1111-0000-0000-000000000009'
   WHERE id = 'b4b4b4b4-0000-0000-0000-000000000001';
  -- 新加坡：定级后 3 个日历日
  INSERT INTO breach_notification (incident_id, recipient, jurisdiction, due_at)
  VALUES ('b4b4b4b4-0000-0000-0000-000000000001','REGULATOR','SG', now() + interval '3 days');
  UPDATE breach_incident SET status = 'NOTIFYING' WHERE id = 'b4b4b4b4-0000-0000-0000-000000000001';
  BEGIN
    UPDATE breach_incident SET status = 'CLOSED' WHERE id = 'b4b4b4b4-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'closed with unsent notices' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 5e: 定级后按新加坡规则补上通知义务；还有没发出的通知不能结案';
  END;
  UPDATE breach_notification SET sent_at = now(), reference = 'PDP-2026-1125-01' WHERE incident_id = 'b4b4b4b4-0000-0000-0000-000000000001';
  BEGIN
    UPDATE breach_notification SET sent_at = now() - interval '1 hour' WHERE jurisdiction = 'MY';
    RAISE EXCEPTION 'sent time rewritten' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE breach_incident SET status = 'CLOSED', contained_at = now() WHERE id = 'b4b4b4b4-0000-0000-0000-000000000001';
  IF (SELECT closed_at <> now() FROM breach_incident WHERE id = 'b4b4b4b4-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'close time should be stamped' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE breach_incident SET description = '结案后改说明' WHERE id = 'b4b4b4b4-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'closed incident edited' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO breach_notification (incident_id, recipient, jurisdiction, due_at)
    VALUES ('b4b4b4b4-0000-0000-0000-000000000001','DATA_SUBJECTS','MY', now() + interval '7 days');
    RAISE EXCEPTION 'obligation added to a closed incident' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 5f: 通知全部发出后结案，时刻由数据库盖；发出时刻不可改；结案后不能再改、不能再加通知';
  END;
  -- 演练（每半年一次）也走同一流程
  INSERT INTO breach_incident (title, is_drill, discovered_at) VALUES ('2026 下半年泄露响应演练', true, now());
  RAISE NOTICE 'ok 5g: 演练记为 is_drill 的事件';
END $$;

-- =====================================================================
-- 6. 商户与买家端的可见范围
-- =====================================================================
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM retention_policy) <> 24 OR (SELECT count(*) FROM subprocessor) <> 3 THEN
    RAISE EXCEPTION 'merchant should read retention policies and subprocessors: r=%, s=%', (SELECT count(*) FROM retention_policy), (SELECT count(*) FROM subprocessor) USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE retention_policy SET retention = interval '1 day';
    RAISE EXCEPTION 'merchant changed retention' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM count(*) FROM deletion_record;
    RAISE EXCEPTION 'merchant read deletion records' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM count(*) FROM breach_incident;
    RAISE EXCEPTION 'merchant read breach incidents' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM count(*) FROM breach_notification;
    RAISE EXCEPTION 'merchant read breach notifications' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 6: 商户能读保留期限与子处理方清单，改不了；读不到删除记录与泄露事件';
  END;
END $$;

RESET ROLE;
RESET app.tenant_id;
RESET app.user_id;
RESET app.staff_id;
RESET app.access_reason;
DO $$ BEGIN
  IF (SELECT count(*) FROM table_registry WHERE module = 'I5' AND table_name IN
        ('retention_policy', 'deletion_record', 'data_subject_request', 'subprocessor', 'breach_incident', 'breach_notification')) <> 6
     OR NOT (SELECT append_only FROM table_registry WHERE table_name = 'deletion_record')
     OR NOT (SELECT public_read AND kind = 'TENANT' FROM table_registry WHERE table_name = 'data_subject_request') THEN
    RAISE EXCEPTION 'registry rows wrong' USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['retention_policy', 'deletion_record', 'data_subject_request', 'subprocessor', 'breach_incident', 'breach_notification']) AS t
             WHERE obj_description(t::regclass, 'pg_class') NOT LIKE 'I5 %') THEN
    RAISE EXCEPTION 'table comments should start with the module code' USING ERRCODE='T0001'; END IF;
  IF col_description('data_subject_request'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'data_subject_request'::regclass AND attname = 'requester_email')) NOT LIKE 'PII%' THEN
    RAISE EXCEPTION 'requester_email should be marked PII' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 7: 六张表登记在 I5 名下；说明以模块编号开头；请求人邮箱标了 PII';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
