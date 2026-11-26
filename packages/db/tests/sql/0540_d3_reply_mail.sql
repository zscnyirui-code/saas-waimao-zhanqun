-- =====================================================================
-- 0540_d3_reply_mail.sql 的断言：回复模板、回复草稿、平台代发的邮件、不再发送名单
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
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','SALES'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO inquiry (id, tenant_id, channel, message, buyer_email) VALUES
 ('aaaaaaaa-6666-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','Need 500 ceiling lights','john@buyer.example'),
 ('aaaaaaaa-6666-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','Need 100 wall lamps','mary@buyer.example'),
 ('bbbbbbbb-6666-0000-0000-000000000003','bbbbbbbb-0000-0000-0000-000000000002','WEB_FORM','Need 50 kettles','john@buyer.example');
INSERT INTO conversation (id, tenant_id, channel, reply_token) VALUES
 ('aaaaaaaa-9999-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','r7k2m9q4x8w1z5t3v6y0p2n4');
INSERT INTO inquiry_setting (tenant_id, reply_to_email) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','sales@lamp.example');
INSERT INTO reply_template (id, tenant_id, purpose, name, language, body) VALUES
 ('bbbbbbbb-7777-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','FIRST_REPLY','首次回复','en','Dear {{buyer_name}}, thank you.');
-- B 租户把 john 列入了名单：只影响 B，不影响 A
INSERT INTO suppression_list (tenant_id, email, reason) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','john@buyer.example','UNSUBSCRIBE'),
 ('aaaaaaaa-0000-0000-0000-000000000001','bounced@buyer.example','HARD_BOUNCE');
INSERT INTO inquiry (id, tenant_id, channel, message, buyer_email) VALUES
 ('aaaaaaaa-6666-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','Hello','bounced@buyer.example');
RESET ROLE;

-- ---------- 1. 模板与草稿 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000003';
DO $$
DECLARE r record;
BEGIN
  IF EXISTS (SELECT 1 FROM reply_template) THEN RAISE EXCEPTION 'tenant A sees tenant B templates' USING ERRCODE='T0001'; END IF;
  INSERT INTO reply_template (id, tenant_id, purpose, name, language, subject, body, created_by)
  VALUES ('aaaaaaaa-7777-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','FIRST_REPLY','首次回复','en',
          'Re: {{subject}}','Dear {{buyer_name}}, thank you for your inquiry.','aaaaaaaa-1111-0000-0000-000000000003');
  BEGIN
    INSERT INTO reply_template (tenant_id, purpose, name, language, body) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','FIRST_REPLY','首次回复','en','dup');
    RAISE EXCEPTION 'duplicate template name' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO reply_template (tenant_id, purpose, name, language, body) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','DISCOUNT','x','en','x');
    RAISE EXCEPTION 'unknown template purpose' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1a: 商户能建模板（用途受约束、同语言同名不重复），看不到别的租户的模板';

  -- AI 起草：三种语气之一，带商户语言对照与待填项
  INSERT INTO reply_draft (id, tenant_id, inquiry_id, template_id, author_type, tone, language, subject, body, translation, translation_locale,
                           pending_fields, idempotency_key, created_by)
  VALUES ('aaaaaaaa-dddd-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001',
          'aaaaaaaa-7777-0000-0000-000000000001','AI','DETAILED','en','Re: ceiling lights',
          'Dear John, the unit price is [PRICE] and lead time [LEAD_TIME].','亲爱的 John，单价是【价格】，交期【交期】。','zh-CN',
          '[{"key":"price","kind":"PRICE"},{"key":"lead_time","kind":"LEAD_TIME"}]','draft-inq1-detailed-00001','aaaaaaaa-1111-0000-0000-000000000003');
  BEGIN
    INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, language, body)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001','AI','en','x');
    RAISE EXCEPTION 'AI draft without tone' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, tone, language, body, translation)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001','AI','SHORT','en','x','对照');
    RAISE EXCEPTION 'translation without locale' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, tone, language, body, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001','AI','SHORT','en','again','draft-inq1-detailed-00001');
    RAISE EXCEPTION 'draft generated twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, language, body, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001','USER','en','x','SENT');
    RAISE EXCEPTION 'draft inserted as sent' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO reply_draft (tenant_id, inquiry_id, template_id, author_type, language, body)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001','bbbbbbbb-7777-0000-0000-000000000001','USER','en','x');
    RAISE EXCEPTION 'draft from another tenant template' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO reply_draft (tenant_id, inquiry_id, author_type, language, body)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-6666-0000-0000-000000000003','USER','en','x');
    RAISE EXCEPTION 'draft for another tenant inquiry' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1b: AI 草稿必须选语气；对照文字要标语言；起草按幂等键只做一次；只能从“草稿”建起；模板、询盘必须是本租户的';

  -- D3-02：还有待填项就不能发出（哪种方式都不行）
  BEGIN
    UPDATE reply_draft SET status = 'SENT', sent_via = 'COPY', sent_by = 'aaaaaaaa-1111-0000-0000-000000000003'
    WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'draft with pending fields marked sent' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 标成平台代发，却没有代发邮件
    UPDATE reply_draft SET pending_fields = '[]', status = 'SENT', sent_via = 'PLATFORM', sent_by = 'aaaaaaaa-1111-0000-0000-000000000003'
    WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'draft marked platform-sent without an outbound message' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE reply_draft SET body = 'Dear John, the unit price is USD 3.20 and lead time is 25 days.', pending_fields = '[]'
  WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
  RAISE NOTICE 'ok 1c: 有待填项的草稿不能发出；标成平台代发必须真有一封代发邮件';

  -- 复制发送（D3-04）：定稿之后谁都不能再改
  INSERT INTO reply_draft (id, tenant_id, inquiry_id, author_type, language, body, created_by)
  VALUES ('aaaaaaaa-dddd-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002',
          'USER','en','Dear Mary, thanks.','aaaaaaaa-1111-0000-0000-000000000003');
  UPDATE reply_draft SET status = 'SENT', sent_via = 'COPY', sent_by = 'aaaaaaaa-1111-0000-0000-000000000003', sent_at = '2000-01-01'
  WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000002';
  SELECT * INTO r FROM reply_draft WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000002';
  IF r.sent_at < now() - interval '1 minute' THEN RAISE EXCEPTION 'draft sent_at not stamped by db' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE reply_draft SET body = 'changed after sending' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000002';
    RAISE EXCEPTION 'sent draft edited' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE reply_draft SET status = 'DRAFT', sent_via = NULL, sent_by = NULL, sent_at = NULL WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000002';
    RAISE EXCEPTION 'sent draft reopened' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE reply_draft SET status = 'SENT' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'draft sent without how and by whom' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1d: 复制发送后草稿定稿：发出时间由数据库盖，内容不能改、不能退回草稿；发出必须写明方式与发送人';
END $$;
RESET ROLE;

-- ---------- 2. 商户点发送：平台代发的回复 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000003';
DO $$
DECLARE r record;
BEGIN
  INSERT INTO outbound_message (id, tenant_id, inquiry_id, conversation_id, reply_draft_id, kind, from_email, from_name, to_email, reply_to_email,
                                subject, body_text, idempotency_key, approved_by, approved_at)
  VALUES ('aaaaaaaa-eeee-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001',
          'aaaaaaaa-9999-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000001','REPLY','lamp-vn@inquiry.platform.example',
          'Lamp VN Co., Ltd.','john@buyer.example','r+r7k2m9q4x8w1z5t3v6y0p2n4@reply.platform.example',
          'Re: ceiling lights','Dear John, the unit price is USD 3.20 and lead time is 25 days.','send-draft-0000000000001',
          'aaaaaaaa-1111-0000-0000-000000000003', now());
  SELECT * INTO r FROM reply_draft WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
  IF r.status <> 'SENT' OR r.sent_via <> 'PLATFORM' OR r.sent_by <> 'aaaaaaaa-1111-0000-0000-000000000003' THEN
    RAISE EXCEPTION 'draft not marked as platform-sent' USING ERRCODE='T0001'; END IF;
  IF (SELECT status FROM outbound_message WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000001') <> 'QUEUED' THEN
    RAISE EXCEPTION 'reply not queued' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2a: 成员点发送：代发邮件进入排队，对应草稿同时标为“已由平台代发”';

  BEGIN  -- 一份草稿只发一次
    INSERT INTO outbound_message (tenant_id, inquiry_id, reply_draft_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000001','REPLY',
            'lamp-vn@inquiry.platform.example','john@buyer.example','Re','again','send-draft-0000000000002','aaaaaaaa-1111-0000-0000-000000000003', now());
    RAISE EXCEPTION 'draft sent twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  INSERT INTO reply_draft (id, tenant_id, inquiry_id, author_type, language, body)
  VALUES ('aaaaaaaa-dddd-0000-0000-000000000007','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','USER','en','Hi Mary 7');
  BEGIN  -- 同一幂等键重放（换一份草稿也不行）
    INSERT INTO outbound_message (tenant_id, inquiry_id, reply_draft_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','aaaaaaaa-dddd-0000-0000-000000000007','REPLY',
            'lamp-vn@inquiry.platform.example','mary@buyer.example','Re','Hi Mary 7','send-draft-0000000000001','aaaaaaaa-1111-0000-0000-000000000003', now());
    RAISE EXCEPTION 'idempotency key reused' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  IF (SELECT status FROM reply_draft WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000007') <> 'DRAFT' THEN
    RAISE EXCEPTION 'replayed send marked the draft' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 确认人不是自己
    INSERT INTO reply_draft (id, tenant_id, inquiry_id, author_type, language, body)
    VALUES ('aaaaaaaa-dddd-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','USER','en','Hi Mary');
    INSERT INTO outbound_message (tenant_id, inquiry_id, reply_draft_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','aaaaaaaa-dddd-0000-0000-000000000003','REPLY',
            'lamp-vn@inquiry.platform.example','mary@buyer.example','Re','Hi Mary','send-draft-0000000000003','aaaaaaaa-1111-0000-0000-000000000001', now());
    RAISE EXCEPTION 'reply approved on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 回复必须来自草稿
    INSERT INTO outbound_message (tenant_id, inquiry_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','REPLY',
            'lamp-vn@inquiry.platform.example','mary@buyer.example','Re','no draft','send-nodraft-00000000001','aaaaaaaa-1111-0000-0000-000000000003', now());
    RAISE EXCEPTION 'reply without draft' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 草稿不属于这条询盘
    INSERT INTO reply_draft (id, tenant_id, inquiry_id, author_type, language, body)
    VALUES ('aaaaaaaa-dddd-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','USER','en','Hi Mary 2');
    INSERT INTO outbound_message (tenant_id, inquiry_id, reply_draft_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000004','REPLY',
            'lamp-vn@inquiry.platform.example','john@buyer.example','Re','wrong draft','send-draft-0000000000004','aaaaaaaa-1111-0000-0000-000000000003', now());
    RAISE EXCEPTION 'draft of another inquiry sent' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 复制发过的草稿不能再代发
    INSERT INTO outbound_message (tenant_id, inquiry_id, reply_draft_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','aaaaaaaa-dddd-0000-0000-000000000002','REPLY',
            'lamp-vn@inquiry.platform.example','mary@buyer.example','Re','again','send-draft-0000000000005','aaaaaaaa-1111-0000-0000-000000000003', now());
    RAISE EXCEPTION 'copied draft sent again' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 有待填项的草稿不能代发
    INSERT INTO reply_draft (id, tenant_id, inquiry_id, author_type, tone, language, body, pending_fields)
    VALUES ('aaaaaaaa-dddd-0000-0000-000000000005','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','AI','SHORT','en',
            'Price is [PRICE]','[{"key":"price","kind":"PRICE"}]');
    INSERT INTO outbound_message (tenant_id, inquiry_id, reply_draft_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','aaaaaaaa-dddd-0000-0000-000000000005','REPLY',
            'lamp-vn@inquiry.platform.example','mary@buyer.example','Re','Price is [PRICE]','send-draft-0000000000006','aaaaaaaa-1111-0000-0000-000000000003', now());
    RAISE EXCEPTION 'draft with pending fields sent by platform' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2b: 一份草稿只发一次、幂等键不能重用；确认人必须是当前成员；回复必须来自本询盘下的草稿，复制发过的、有待填项的都不能代发';

  BEGIN  -- 回执、转发是自动的，商户写不了
    INSERT INTO outbound_message (tenant_id, inquiry_id, kind, from_email, to_email, subject, body_text, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','RECEIPT',
            'lamp-vn@inquiry.platform.example','mary@buyer.example','Thanks','We got it','receipt-inq2-00000000001');
    RAISE EXCEPTION 'tenant inserted a receipt' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO outbound_message (tenant_id, inquiry_id, reply_draft_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','aaaaaaaa-dddd-0000-0000-000000000003','REPLY',
            'lamp-vn@inquiry.platform.example','mary@buyer.example','Re','Hi Mary','send-draft-0000000000007','aaaaaaaa-1111-0000-0000-000000000003', now(), 'DELIVERED');
    RAISE EXCEPTION 'tenant wrote delivery status' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE outbound_message SET status = 'DELIVERED';
    RAISE EXCEPTION 'tenant updated outbound message' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM outbound_message;
    RAISE EXCEPTION 'tenant deleted outbound message' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 已代发的草稿不能删（代发记录指着它）
    DELETE FROM reply_draft WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'sent draft deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 名单里的收件人：点发送直接报错
    INSERT INTO reply_draft (id, tenant_id, inquiry_id, author_type, language, body)
    VALUES ('aaaaaaaa-dddd-0000-0000-000000000006','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000004','USER','en','Hello');
    INSERT INTO outbound_message (tenant_id, inquiry_id, reply_draft_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000004','aaaaaaaa-dddd-0000-0000-000000000006','REPLY',
            'lamp-vn@inquiry.platform.example','bounced@buyer.example','Re','Hello','send-draft-0000000000008','aaaaaaaa-1111-0000-0000-000000000003', now());
    RAISE EXCEPTION 'reply to suppressed address' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  IF (SELECT status FROM reply_draft WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000006') <> 'DRAFT' THEN
    RAISE EXCEPTION 'blocked reply left draft marked sent' USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM outbound_message WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'cross-tenant outbound read' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2c: 商户写不了回执、写不了投递状态，不能改、删代发记录，也删不了已代发的草稿；收件人在名单里时点发送报错、草稿保持原样';
END $$;
RESET ROLE;

-- ---------- 3. 平台：回执、名单、投递状态、写定不改、代发暂停 ----------
SET ROLE app_platform;
DO $$
DECLARE r record;
BEGIN
  -- B 的名单不影响 A：A 照样能给 john 发回执
  INSERT INTO outbound_message (id, tenant_id, inquiry_id, kind, from_email, to_email, reply_to_email, subject, body_text, idempotency_key)
  VALUES ('aaaaaaaa-eeee-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001','RECEIPT',
          'lamp-vn@inquiry.platform.example','john@buyer.example','sales@lamp.example','We received your inquiry','Thank you, John.','receipt-inq1-00000000001');
  IF (SELECT status FROM outbound_message WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000002') <> 'QUEUED' THEN
    RAISE EXCEPTION 'another tenant suppression leaked' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 每条询盘只发一次回执
    INSERT INTO outbound_message (tenant_id, inquiry_id, kind, from_email, to_email, subject, body_text, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001','RECEIPT',
            'lamp-vn@inquiry.platform.example','john@buyer.example','Again','Again','receipt-inq1-00000000002');
    RAISE EXCEPTION 'second receipt for the same inquiry' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- 名单里的收件人：回执记为 SUPPRESSED，不发
  INSERT INTO outbound_message (id, tenant_id, inquiry_id, kind, from_email, to_email, subject, body_text, idempotency_key)
  VALUES ('aaaaaaaa-eeee-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000004','RECEIPT',
          'lamp-vn@inquiry.platform.example','bounced@buyer.example','Thanks','Thanks','receipt-inq4-00000000001');
  SELECT * INTO r FROM outbound_message WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000004';
  IF r.status <> 'SUPPRESSED' OR r.failure_reason <> 'suppressed:hard_bounce' THEN
    RAISE EXCEPTION 'receipt to suppressed address not suppressed: % %', r.status, r.failure_reason USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO outbound_message (tenant_id, inquiry_id, kind, from_email, to_email, subject, body_text, idempotency_key, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','RECEIPT',
            'lamp-vn@inquiry.platform.example','mary@buyer.example','Thanks','Thanks','receipt-inq2-00000000002','SENT');
    RAISE EXCEPTION 'outbound inserted past queued' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 自动邮件不挂确认人
    INSERT INTO outbound_message (tenant_id, inquiry_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','RECEIPT',
            'lamp-vn@inquiry.platform.example','mary@buyer.example','Thanks','Thanks','receipt-inq2-00000000003','aaaaaaaa-1111-0000-0000-000000000001', now());
    RAISE EXCEPTION 'receipt with approver' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3a: 回执每条询盘一次；名单只管本租户；名单里的收件人回执记为 SUPPRESSED；只能从“排队”建起；自动邮件没有确认人';

  -- 投递状态只往前走
  BEGIN
    UPDATE outbound_message SET status = 'SENT' WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000001';
    RAISE EXCEPTION 'sent without provider ids' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE outbound_message SET status = 'SENT', provider = 'ses', provider_message_id = 'ses-0001', sent_at = '2000-01-01'
  WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000001';
  SELECT * INTO r FROM outbound_message WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000001';
  IF r.sent_at < now() - interval '1 minute' THEN RAISE EXCEPTION 'sent_at not stamped by db' USING ERRCODE='T0001'; END IF;
  UPDATE outbound_message SET status = 'DELIVERED' WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000001';
  UPDATE outbound_message SET status = 'DELIVERED' WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000001';  -- 回调重放
  BEGIN
    UPDATE outbound_message SET status = 'SENT' WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000001';
    RAISE EXCEPTION 'delivery status went backwards' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE outbound_message SET status = 'COMPLAINED' WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000001';
    RAISE EXCEPTION 'complaint without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE outbound_message SET status = 'COMPLAINED', failure_reason = 'complaint:abuse' WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000001';
  BEGIN
    UPDATE outbound_message SET status = 'DELIVERED' WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000001';
    RAISE EXCEPTION 'complained message revived' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE outbound_message SET status = 'SENT', provider = 'ses', provider_message_id = 'ses-0002' WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000004';
    RAISE EXCEPTION 'suppressed message sent' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE outbound_message SET provider_message_id = 'ses-9999' WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000001';
    RAISE EXCEPTION 'provider message id rewritten' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE outbound_message SET body_text = 'tampered' WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000002';
    RAISE EXCEPTION 'outbound content changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 发信方的消息编号全局唯一：回调凭它找行
    UPDATE outbound_message SET status = 'SENT', provider = 'ses', provider_message_id = 'ses-0001' WHERE id = 'aaaaaaaa-eeee-0000-0000-000000000002';
    RAISE EXCEPTION 'provider message id reused' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3b: 投递状态只往前走（重放同一状态不报错），发出时间由数据库盖；退信与投诉要写原因；内容与发信方编号写定不改；发信方编号全局唯一';

  -- 投诉进名单；回调重放不重复
  INSERT INTO suppression_list (tenant_id, email, reason, source_outbound_id)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','john@buyer.example','COMPLAINT','aaaaaaaa-eeee-0000-0000-000000000001')
  ON CONFLICT (tenant_id, email) DO NOTHING;
  INSERT INTO suppression_list (tenant_id, email, reason, source_outbound_id)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','john@buyer.example','COMPLAINT','aaaaaaaa-eeee-0000-0000-000000000001')
  ON CONFLICT (tenant_id, email) DO NOTHING;
  IF (SELECT count(*) FROM suppression_list WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND email = 'john@buyer.example') <> 1 THEN
    RAISE EXCEPTION 'suppression duplicated' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3c: 投诉、退信进名单按 (租户, 邮箱) 去重，回调重放不重复';

  -- 代发暂停：回执、回复写不进来，转发照常
  UPDATE inquiry_setting SET sending_paused_at = now(), sending_pause_reason = 'COMPLAINT_RATE' WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  BEGIN
    INSERT INTO outbound_message (tenant_id, inquiry_id, kind, from_email, to_email, subject, body_text, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','RECEIPT',
            'lamp-vn@inquiry.platform.example','mary@buyer.example','Thanks','Thanks','receipt-inq2-00000000004');
    RAISE EXCEPTION 'receipt while sending paused' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  INSERT INTO outbound_message (tenant_id, inquiry_id, conversation_id, kind, from_email, to_email, subject, body_text, idempotency_key)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','FORWARD',
          'lamp-vn@inquiry.platform.example','sales@lamp.example','Fwd: Re: ceiling lights','John replied: please send the catalog.','forward-msg-000000000001');
  RAISE NOTICE 'ok 3d: 代发暂停期间回执写不进来，转给商户自己邮箱的转发照常';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000003';
DO $$ BEGIN
  BEGIN  -- 暂停期间成员点发送也写不进来
    INSERT INTO outbound_message (tenant_id, inquiry_id, reply_draft_id, kind, from_email, to_email, subject, body_text, idempotency_key, approved_by, approved_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','aaaaaaaa-dddd-0000-0000-000000000003','REPLY',
            'lamp-vn@inquiry.platform.example','mary@buyer.example','Re','Hi Mary','send-draft-0000000000009','aaaaaaaa-1111-0000-0000-000000000003', now());
    RAISE EXCEPTION 'reply while sending paused' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3e: 代发暂停期间成员点发送被拦下（可以改用复制或自己的邮件客户端）';
END $$;
RESET ROLE;

-- ---------- 4. 不再发送名单：商户只能加删手工一类 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000003';
DO $$
DECLARE n int;
BEGIN
  IF EXISTS (SELECT 1 FROM suppression_list WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'cross-tenant suppression read' USING ERRCODE='T0001'; END IF;
  INSERT INTO suppression_list (tenant_id, email, reason, note, created_by)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','mary@buyer.example','MANUAL','买家电话里说不要再发邮件','aaaaaaaa-1111-0000-0000-000000000003');
  BEGIN
    INSERT INTO suppression_list (tenant_id, email, reason, created_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x@buyer.example','UNSUBSCRIBE','aaaaaaaa-1111-0000-0000-000000000003');
    RAISE EXCEPTION 'tenant recorded an unsubscribe' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO suppression_list (tenant_id, email, reason, created_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','y@buyer.example','MANUAL','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'manual entry recorded on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO suppression_list (tenant_id, email, reason, created_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','Upper@Buyer.example','MANUAL','aaaaaaaa-1111-0000-0000-000000000003');
    RAISE EXCEPTION 'upper-case suppression email' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO suppression_list (tenant_id, email, reason, created_by)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','z@buyer.example','MANUAL','aaaaaaaa-1111-0000-0000-000000000003');
    RAISE EXCEPTION 'tenant wrote another tenant suppression' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- 退信、投诉的条目删不掉（删除不报错，但一行也删不到）
  DELETE FROM suppression_list WHERE email IN ('bounced@buyer.example', 'john@buyer.example');
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 OR (SELECT count(*) FROM suppression_list WHERE email IN ('bounced@buyer.example', 'john@buyer.example')) <> 2 THEN
    RAISE EXCEPTION 'tenant lifted a bounce or complaint' USING ERRCODE='T0001'; END IF;
  DELETE FROM suppression_list WHERE email = 'mary@buyer.example';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'tenant could not lift own manual entry' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4: 商户只能以自己的名义加“手工”条目、只能删“手工”条目；退订、退信、投诉删不掉；看不到、写不了别的租户的名单';
END $$;
RESET ROLE;

-- ---------- 5. 删除联动 ----------
SET ROLE app_platform;
DO $$ BEGIN
  -- 删模板：已定稿（已代发）的草稿上的模板引用置空，不被“定稿不改”挡住
  DELETE FROM reply_template WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
  IF (SELECT template_id FROM reply_draft WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001') IS NOT NULL
     OR (SELECT status FROM reply_draft WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001') <> 'SENT' THEN
    RAISE EXCEPTION 'template deletion did not clear reference on sent draft' USING ERRCODE='T0001'; END IF;
  DELETE FROM inquiry WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
  IF EXISTS (SELECT 1 FROM reply_draft WHERE inquiry_id = 'aaaaaaaa-6666-0000-0000-000000000001')
     OR EXISTS (SELECT 1 FROM outbound_message WHERE inquiry_id = 'aaaaaaaa-6666-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'inquiry deletion left drafts or outbound messages' USING ERRCODE='T0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM suppression_list WHERE email = 'john@buyer.example' AND tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND source_outbound_id IS NULL) THEN
    RAISE EXCEPTION 'suppression entry lost with inquiry' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5: 删模板时已定稿草稿的模板引用置空；删询盘连带删除草稿与代发记录；名单条目留下（来源置空）';
END $$;
RESET ROLE;

-- ---------- 6. 买家端碰不到 ----------
SET ROLE app_public;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reply_template','reply_draft','outbound_message','suppression_list'] LOOP
    BEGIN
      EXECUTE format('SELECT 1 FROM %I LIMIT 1', t);
      RAISE EXCEPTION 'app_public can read %', t USING ERRCODE='T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 6: 买家端碰不到模板、草稿、代发记录、名单';
END $$;
RESET ROLE;

-- ---------- 7. 登记 ----------
DO $$ BEGIN
  IF (SELECT count(*) FROM table_registry WHERE table_name IN ('reply_template','reply_draft','outbound_message','suppression_list')
      AND kind = 'TENANT' AND module = 'D3' AND NOT public_read) <> 4 THEN
    RAISE EXCEPTION 'registry rows wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 7: 四张表已登记为租户表，不对买家端开放';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
