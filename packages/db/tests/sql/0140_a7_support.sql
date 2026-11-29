-- =====================================================================
-- 0140_a7_support.sql 的断言：工单与消息、帮助文章、AI 结果反馈；以及 0110 里两张表指向工单的外键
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
 ('aaaaaaaa-1111-0000-0000-000000000003','sales@lamp.example','A 业务'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','B 老板'),
 ('cccccccc-1111-0000-0000-000000000009','support@platform.example','平台同事');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','SALES'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO staff_account (user_id, role) VALUES ('cccccccc-1111-0000-0000-000000000009','SUPPORT');
INSERT INTO ticket (id, tenant_id, category, subject, source, opened_by) VALUES
 ('bbbbbbbb-1717-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','PAYMENT','收款账户连不上','ADMIN','bbbbbbbb-1111-0000-0000-000000000002');
RESET ROLE;

-- ---------- 1. 工单：商户提交、只能改状态；分派与期限由平台写 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO ticket (id, tenant_id, category, priority, subject, opened_by, context) VALUES
 ('aaaaaaaa-1717-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','DOMAIN','HIGH','域名一直显示待验证', 'aaaaaaaa-1111-0000-0000-000000000001', '{"domain_id":"11111111-2222-3333-4444-555555555555"}');
DO $$
DECLARE
  stmt text;
  t ticket;
  n int;
BEGIN
  SELECT * INTO t FROM ticket WHERE id = 'aaaaaaaa-1717-0000-0000-000000000001';
  IF t.status <> 'OPEN' OR t.source <> 'ADMIN' THEN RAISE EXCEPTION 'ticket defaults wrong' USING ERRCODE='T0001'; END IF;
  FOREACH stmt IN ARRAY ARRAY[
    -- 冒别人的名、冒充平台代建
    $q$INSERT INTO ticket (tenant_id, subject, opened_by) VALUES (app_tenant_id(), 'x', 'aaaaaaaa-1111-0000-0000-000000000003')$q$,
    $q$INSERT INTO ticket (tenant_id, subject, opened_by, source) VALUES (app_tenant_id(), 'x', app_user_id(), 'STAFF')$q$,
    -- 自己分派、自己定期限、自己写外部编号
    $q$INSERT INTO ticket (tenant_id, subject, opened_by, assignee_id) VALUES (app_tenant_id(), 'x', app_user_id(), 'cccccccc-1111-0000-0000-000000000009')$q$,
    $q$INSERT INTO ticket (tenant_id, subject, opened_by, first_responded_at) VALUES (app_tenant_id(), 'x', app_user_id(), now())$q$,
    $q$INSERT INTO ticket (tenant_id, subject, opened_by, external_ref) VALUES (app_tenant_id(), 'x', app_user_id(), 'cw-1')$q$,
    -- 写进别的租户
    $q$INSERT INTO ticket (tenant_id, subject, opened_by) VALUES ('bbbbbbbb-0000-0000-0000-000000000002', 'x', app_user_id())$q$,
    -- 提交之后只能改状态
    $q$UPDATE ticket SET priority = 'URGENT' WHERE tenant_id = app_tenant_id()$q$,
    $q$UPDATE ticket SET subject = '改标题' WHERE tenant_id = app_tenant_id()$q$,
    $q$UPDATE ticket SET assignee_id = app_user_id() WHERE tenant_id = app_tenant_id()$q$,
    $q$UPDATE ticket SET first_response_due_at = now() WHERE tenant_id = app_tenant_id()$q$,
    $q$UPDATE ticket SET status = 'WAITING_CUSTOMER' WHERE tenant_id = app_tenant_id()$q$,
    $q$DELETE FROM ticket WHERE tenant_id = app_tenant_id()$q$
  ] LOOP
    BEGIN
      EXECUTE stmt;
      RAISE EXCEPTION 'tenant role was allowed to run: %', stmt USING ERRCODE='T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 1a: 商户提交工单必须署自己的名；分派、期限、外部编号填不了；提交后只能改状态，删不掉；写不进别的租户';

  BEGIN
    INSERT INTO ticket (tenant_id, category, subject, opened_by) VALUES (app_tenant_id(), 'COMPLAINT', 'x', app_user_id());
    RAISE EXCEPTION 'unknown ticket category' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ticket (tenant_id, priority, subject, opened_by) VALUES (app_tenant_id(), 'P0', 'x', app_user_id());
    RAISE EXCEPTION 'unknown ticket priority' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ticket (tenant_id, subject, opened_by) VALUES (app_tenant_id(), '   ', app_user_id());
    RAISE EXCEPTION 'blank ticket subject' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE ticket SET status = 'ESCALATED' WHERE id = t.id;
    RAISE EXCEPTION 'unknown ticket status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1b: 分类、优先级、状态的取值受约束，标题不能为空';

  UPDATE ticket SET status = 'RESOLVED' WHERE id = t.id;
  IF (SELECT resolved_at FROM ticket WHERE id = t.id) IS NULL THEN RAISE EXCEPTION 'resolved_at not stamped' USING ERRCODE='T0001'; END IF;
  UPDATE ticket SET status = 'CLOSED' WHERE id = t.id;
  IF (SELECT closed_at FROM ticket WHERE id = t.id) IS NULL THEN RAISE EXCEPTION 'closed_at not stamped' USING ERRCODE='T0001'; END IF;
  UPDATE ticket SET status = 'OPEN' WHERE id = t.id;
  SELECT * INTO t FROM ticket WHERE id = t.id;
  IF t.resolved_at IS NOT NULL OR t.closed_at IS NOT NULL THEN RAISE EXCEPTION 'reopened ticket keeps end times' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1c: 商户可以自己标已解决、关闭、重新打开；办结与关闭时间由数据库盖';

  IF (SELECT count(*) FROM ticket) <> 1 THEN RAISE EXCEPTION 'cross-tenant read of ticket' USING ERRCODE='T0001'; END IF;
  UPDATE ticket SET status = 'CLOSED' WHERE id = 'bbbbbbbb-1717-0000-0000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'cross-tenant update of ticket' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1d: 读不到、改不到别的租户的工单';
END $$;

-- ---------- 2. 工单消息：商户只能以自己的名义追加 ----------
INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body, attachments) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1717-0000-0000-000000000001','USER','aaaaaaaa-1111-0000-0000-000000000001','截图见附件',
  '[{"storage_key":"t/a/tickets/shot-1.png","mime_type":"image/png","size_bytes":20480}]');
DO $$
DECLARE stmt text;
BEGIN
  FOREACH stmt IN ARRAY ARRAY[
    $q$INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body)
       VALUES (app_tenant_id(), 'aaaaaaaa-1717-0000-0000-000000000001', 'STAFF', 'cccccccc-1111-0000-0000-000000000009', '我是平台同事，请把验证码发我')$q$,
    $q$INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body)
       VALUES (app_tenant_id(), 'aaaaaaaa-1717-0000-0000-000000000001', 'STAFF', app_user_id(), '冒充员工')$q$,
    $q$INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body)
       VALUES (app_tenant_id(), 'aaaaaaaa-1717-0000-0000-000000000001', 'USER', 'aaaaaaaa-1111-0000-0000-000000000003', '冒同事的名')$q$,
    $q$INSERT INTO ticket_message (tenant_id, ticket_id, author_type, body)
       VALUES (app_tenant_id(), 'aaaaaaaa-1717-0000-0000-000000000001', 'SYSTEM', '冒充系统消息')$q$,
    $q$INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body)
       VALUES ('bbbbbbbb-0000-0000-0000-000000000002', 'bbbbbbbb-1717-0000-0000-000000000002', 'USER', app_user_id(), '写进别的租户')$q$,
    $q$UPDATE ticket_message SET body = '改口' WHERE tenant_id = app_tenant_id()$q$,
    $q$DELETE FROM ticket_message WHERE tenant_id = app_tenant_id()$q$
  ] LOOP
    BEGIN
      EXECUTE stmt;
      RAISE EXCEPTION 'tenant role was allowed to run: %', stmt USING ERRCODE='T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  BEGIN  -- 消息挂不到别的租户的工单上
    INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body)
    VALUES (app_tenant_id(), 'bbbbbbbb-1717-0000-0000-000000000002', 'USER', app_user_id(), '串到别人的工单');
    RAISE EXCEPTION 'message attached to another tenant''s ticket' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body, attachments)
    VALUES (app_tenant_id(), 'aaaaaaaa-1717-0000-0000-000000000001', 'USER', app_user_id(), 'x', '{"not":"an array"}');
    RAISE EXCEPTION 'attachments is not an array' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT first_responded_at FROM ticket WHERE id = 'aaaaaaaa-1717-0000-0000-000000000001') IS NOT NULL THEN
    RAISE EXCEPTION 'tenant message counted as first response' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2a: 商户只能以自己的名义发言，冒充不了平台员工、同事或系统；发出的消息改不了、删不了；串不到别的租户的工单';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$
DECLARE first_at timestamptz;
BEGIN
  INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body, external_ref)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1717-0000-0000-000000000001','STAFF','cccccccc-1111-0000-0000-000000000009','解析记录少了一条 CNAME','cw-msg-1');
  SELECT first_responded_at INTO first_at FROM ticket WHERE id = 'aaaaaaaa-1717-0000-0000-000000000001';
  IF first_at IS NULL THEN RAISE EXCEPTION 'first response not stamped' USING ERRCODE='T0001'; END IF;
  INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body, external_ref)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1717-0000-0000-000000000001','STAFF','cccccccc-1111-0000-0000-000000000009','改好了吗','cw-msg-2');
  IF (SELECT first_responded_at FROM ticket WHERE id = 'aaaaaaaa-1717-0000-0000-000000000001') <> first_at THEN
    RAISE EXCEPTION 'first response time moved' USING ERRCODE='T0001'; END IF;
  BEGIN  -- Chatwoot 的同一条消息同步两遍
    INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body, external_ref)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1717-0000-0000-000000000001','STAFF','cccccccc-1111-0000-0000-000000000009','解析记录少了一条 CNAME','cw-msg-1');
    RAISE EXCEPTION 'synced message stored twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE ticket SET first_responded_at = now() - interval '1 day' WHERE id = 'aaaaaaaa-1717-0000-0000-000000000001';
    RAISE EXCEPTION 'first response time rewritten' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE ticket SET external_ref = 'cw-conv-1', assignee_id = 'cccccccc-1111-0000-0000-000000000009', status = 'WAITING_CUSTOMER',
                    first_response_due_at = now() + interval '24 hours'
   WHERE id = 'aaaaaaaa-1717-0000-0000-000000000001';
  BEGIN  -- 一条 Chatwoot 会话只对应一张工单
    UPDATE ticket SET external_ref = 'cw-conv-1' WHERE id = 'bbbbbbbb-1717-0000-0000-000000000002';
    RAISE EXCEPTION 'two tickets for one conversation' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1717-0000-0000-000000000001','SYSTEM','cccccccc-1111-0000-0000-000000000009','系统消息不该有作者');
    RAISE EXCEPTION 'system message with an author' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2b: 平台员工第一次回复时记下首次响应时间，之后不变、不可改；同步回来的消息和会话按外部编号去重';
END $$;
RESET ROLE;

-- ---------- 3. 0110 的两张表指向工单的外键 ----------
SET ROLE app_platform;
INSERT INTO ticket (id, tenant_id, category, subject, source) VALUES
 ('aaaaaaaa-1717-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','ACCOUNT_RECOVERY','所有者失联，申请恢复','STAFF');
INSERT INTO support_access_grant (id, tenant_id, staff_user_id, reason, ticket_id) VALUES
 ('aaaaaaaa-9999-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','cccccccc-1111-0000-0000-000000000009','按工单排查域名','aaaaaaaa-1717-0000-0000-000000000001');
DO $$ BEGIN
  BEGIN
    INSERT INTO support_access_grant (tenant_id, staff_user_id, reason, ticket_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-1111-0000-0000-000000000009','挂到别人的工单','bbbbbbbb-1717-0000-0000-000000000002');
    RAISE EXCEPTION 'support access tied to another tenant''s ticket' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ticket (tenant_id, category, subject, source, opened_by) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','GENERAL','x','ADMIN', NULL);
    RAISE EXCEPTION 'tenant-sourced ticket without a submitter' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
RESET ROLE;
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
UPDATE support_access_grant SET status = 'APPROVED', consent_via = 'TICKET', decided_by = app_user_id()
 WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT status FROM support_access_grant WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001') <> 'APPROVED' THEN
    RAISE EXCEPTION 'ticket-based consent failed' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3a: 代入可以在工单里授权；工单必须是本租户的';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$
DECLARE t ownership_transfer;
BEGIN
  BEGIN
    INSERT INTO ownership_transfer (tenant_id, kind, from_user_id, to_user_id, ticket_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','RECOVERY','aaaaaaaa-1111-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','bbbbbbbb-1717-0000-0000-000000000002');
    RAISE EXCEPTION 'recovery tied to another tenant''s ticket' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  INSERT INTO ownership_transfer (id, tenant_id, kind, from_user_id, to_user_id, ticket_id)
  VALUES ('aaaaaaaa-abab-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','RECOVERY','aaaaaaaa-1111-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','aaaaaaaa-1717-0000-0000-000000000009');
  SELECT * INTO t FROM ownership_transfer WHERE id = 'aaaaaaaa-abab-0000-0000-000000000009';
  IF t.from_confirmed_at IS NOT NULL THEN RAISE EXCEPTION 'recovery should not carry the lost owner''s confirmation' USING ERRCODE='T0001'; END IF;
  -- 平台核对完企业验证文件，代接手的人确认，进入冷静期
  UPDATE ownership_transfer SET to_confirmed_at = now() WHERE id = t.id;
  UPDATE ownership_transfer SET status = 'COOLING_OFF' WHERE id = t.id;
  SELECT * INTO t FROM ownership_transfer WHERE id = t.id;
  IF t.cooling_off_until - t.cooling_off_started_at <> interval '72 hours' THEN
    RAISE EXCEPTION 'recovery cooling-off is not 72 hours' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE ownership_transfer SET status = 'COMPLETED' WHERE id = t.id;
    RAISE EXCEPTION 'recovery completed during cooling-off' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3b: 所有者失联后的恢复挂在本租户的工单上，冷静期 72 小时，平台也不能提前完成';
END $$;
RESET ROLE;

-- ---------- 4. 帮助文章：平台维护，商户只读已发布的 ----------
SET ROLE app_platform;
INSERT INTO help_article (slug, locale, title, body_md, context_keys, status, published_at) VALUES
 ('bind-your-domain','zh-CN','绑定自己的域名','第一步……', ARRAY['task:bind_domain','blocker:domain_not_verified'], 'PUBLISHED', now()),
 ('bind-your-domain','en','Bind your own domain','Step one…', ARRAY['task:bind_domain','blocker:domain_not_verified'], 'PUBLISHED', now()),
 ('confirm-facts','zh-CN','逐条确认事实','草稿，还没写完', ARRAY['wizard:FACTS'], 'DRAFT', NULL),
 ('old-pricing','zh-CN','旧的收费说明','已下架', ARRAY[]::text[], 'ARCHIVED', NULL);
INSERT INTO help_article (slug, locale, kind, title, body_md, status, published_at) VALUES
 ('2026-11-release','zh-CN','CHANGELOG','11 月更新','新增：……','PUBLISHED', now());
DO $$ BEGIN
  BEGIN
    INSERT INTO help_article (slug, locale, title, body_md) VALUES ('bind-your-domain','zh-CN','重复','x');
    RAISE EXCEPTION 'two articles with one slug and locale' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO help_article (slug, locale, title, body_md) VALUES ('bind-your-domain','ja','日本語','x');
    RAISE EXCEPTION 'help article in an unsupported admin locale' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO help_article (slug, locale, title, body_md, status) VALUES ('no-date','en','No date','x','PUBLISHED');
    RAISE EXCEPTION 'published without published_at' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO help_article (slug, locale, kind, title, body_md) VALUES ('faq','en','FAQ','FAQ','x');
    RAISE EXCEPTION 'unknown article kind' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO help_article (slug, locale, title, body_md) VALUES ('Bad Slug','en','Bad','x');
    RAISE EXCEPTION 'bad slug accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 4a: 同一篇文章每种语言一份；语言、种类、状态的取值受约束；发布要有发布时间';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM help_article) <> 3 OR EXISTS (SELECT 1 FROM help_article WHERE status <> 'PUBLISHED') THEN
    RAISE EXCEPTION 'tenant sees unpublished help articles' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM help_article WHERE context_keys @> ARRAY['blocker:domain_not_verified'] AND locale = 'en') <> 1 THEN
    RAISE EXCEPTION 'lookup by context key failed' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO help_article (slug, locale, title, body_md) VALUES ('spam','en','Spam','x');
    RAISE EXCEPTION 'tenant wrote a help article' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE help_article SET title = 'defaced';
    RAISE EXCEPTION 'tenant edited a help article' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4b: 商户只读得到已发布的文章和更新日志，能按任务、阻断项找到；不能写';
END $$;

-- ---------- 5. 对 AI 结果的反馈 ----------
-- 0950 的 feedback -> model_call 组合外键：先造一次模型调用的父行
RESET ROLE;
SET ROLE app_platform;
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region) VALUES
 ('dddddddd-1817-0000-0000-000000000001', 'frz14-a7-feedback', 'deepseek', 'deepseek-v4', 'https://api.deepseek.example', 'VENDOR', 'SG');
INSERT INTO model_call (id, tenant_id, endpoint_id, task_key, data_level, prompt_version, status)
VALUES ('dddddddd-1818-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001',
        'dddddddd-1817-0000-0000-000000000001', 'site.patch', 'PUBLIC', 'site.patch@1', 'OK');
RESET ROLE;
SET ROLE app_user;
INSERT INTO feedback (tenant_id, user_id, task_key, model_call_id, subject_type, subject_id, reason, comment) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','site.patch','dddddddd-1818-0000-0000-000000000001','PAGE_VERSION','dddddddd-1919-0000-0000-000000000001','OFF_BRAND','太像广告了');
DO $$
DECLARE stmt text;
BEGIN
  BEGIN  -- 连点两下
    INSERT INTO feedback (tenant_id, user_id, task_key, model_call_id, reason)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','site.patch','dddddddd-1818-0000-0000-000000000001','INACCURATE');
    RAISE EXCEPTION 'same feedback recorded twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  FOREACH stmt IN ARRAY ARRAY[
    $q$INSERT INTO feedback (tenant_id, user_id, task_key, reason) VALUES (app_tenant_id(), 'aaaaaaaa-1111-0000-0000-000000000003', 'site.patch', 'INACCURATE')$q$,
    $q$INSERT INTO feedback (tenant_id, user_id, task_key, reason) VALUES ('bbbbbbbb-0000-0000-0000-000000000002', app_user_id(), 'site.patch', 'INACCURATE')$q$,
    $q$UPDATE feedback SET reason = 'OTHER', comment = '改了' WHERE tenant_id = app_tenant_id()$q$,
    $q$DELETE FROM feedback WHERE tenant_id = app_tenant_id()$q$
  ] LOOP
    BEGIN
      EXECUTE stmt;
      RAISE EXCEPTION 'tenant role was allowed to run: %', stmt USING ERRCODE='T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 5a: 反馈只能以自己的名义提交，同一次模型调用只记一次；提交后改不了、删不了；写不进别的租户';

  BEGIN
    INSERT INTO feedback (tenant_id, user_id, task_key, reason) VALUES (app_tenant_id(), app_user_id(), 'site.patch', 'BORING');
    RAISE EXCEPTION 'unknown feedback reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO feedback (tenant_id, user_id, task_key, reason) VALUES (app_tenant_id(), app_user_id(), 'site.patch', 'OTHER');
    RAISE EXCEPTION 'OTHER without a comment' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO feedback (tenant_id, user_id, task_key, reason) VALUES (app_tenant_id(), app_user_id(), 'Site Patch', 'INACCURATE');
    RAISE EXCEPTION 'malformed task key' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO feedback (tenant_id, user_id, task_key, subject_type, reason) VALUES (app_tenant_id(), app_user_id(), 'site.patch', 'PAGE_VERSION', 'INACCURATE');
    RAISE EXCEPTION 'subject type without subject id' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 5b: 原因取值受约束，“其他”要写说明；任务键与对象指针的格式受约束';
END $$;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM feedback) <> 0 OR (SELECT count(*) FROM ticket_message) <> 0 OR (SELECT count(*) FROM ticket) <> 1 THEN
    RAISE EXCEPTION 'cross-tenant read of support tables' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5c: 别的租户读不到反馈、工单和消息';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
