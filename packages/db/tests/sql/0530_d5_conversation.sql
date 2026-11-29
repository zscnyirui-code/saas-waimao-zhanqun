-- =====================================================================
-- 0530_d5_conversation.sql 的断言：会话与消息（站点聊天窗、多渠道会话、网站询盘的会话与回复回流）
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
INSERT INTO membership (id, tenant_id, user_id, role) VALUES
 ('aaaaaaaa-2222-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-2222-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO site (id, tenant_id) VALUES
 ('aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001'),
 ('bbbbbbbb-3333-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002');
INSERT INTO channel_account (id, tenant_id, channel, label) VALUES
 ('bbbbbbbb-5555-0000-0000-00000000000a','bbbbbbbb-0000-0000-0000-000000000002','WHATSAPP','B WhatsApp'),
 ('aaaaaaaa-5555-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-000000000001','WEB_CHAT','A chat');
INSERT INTO conversation (id, tenant_id, channel, channel_account_id, site_id, hub_conversation_id, handled_by) VALUES
 ('bbbbbbbb-9999-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','WHATSAPP','bbbbbbbb-5555-0000-0000-00000000000a',NULL,'hub-b-1','AI');
INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, external_message_id) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-9999-0000-0000-000000000001','BUYER','WHATSAPP','Hi, kettle price?','wamid.B1');
INSERT INTO inquiry (id, tenant_id, channel, message, buyer_email) VALUES
 ('aaaaaaaa-6666-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','Need 500 ceiling lights','john@buyer.example'),
 ('aaaaaaaa-6666-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','Also 200 wall lamps','john@buyer.example');
RESET ROLE;

-- ---------- 1. 会话：渠道、渠道账户、清理日期、中枢编号与回复地址 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$
DECLARE r record;
BEGIN
  IF EXISTS (SELECT 1 FROM conversation) OR EXISTS (SELECT 1 FROM message) THEN
    RAISE EXCEPTION 'tenant A sees tenant B conversations' USING ERRCODE='T0001'; END IF;
  -- 网站询盘的会话：不属于渠道账户、由人处理、带专用回复地址，随询盘 12 个月
  INSERT INTO conversation (id, tenant_id, channel, site_id, hub_conversation_id, reply_token)
  VALUES ('aaaaaaaa-9999-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','aaaaaaaa-3333-0000-0000-000000000001',
          'hub-a-1','r7k2m9q4x8w1z5t3v6y0p2n4');
  -- 聊天窗的会话：属于一个渠道账户，由 AI 应答，默认 90 天
  INSERT INTO conversation (id, tenant_id, channel, channel_account_id, site_id, hub_conversation_id, handled_by)
  VALUES ('aaaaaaaa-9999-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','WEB_CHAT','aaaaaaaa-5555-0000-0000-00000000000a',
          'aaaaaaaa-3333-0000-0000-000000000001','hub-a-2','AI');
  IF (SELECT pii_purge_after FROM conversation WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001') <> (((now() AT TIME ZONE 'UTC')::date) + interval '12 months')::date
     OR (SELECT pii_purge_after FROM conversation WHERE id = 'aaaaaaaa-9999-0000-0000-000000000002') <> (now() AT TIME ZONE 'UTC')::date + 90 THEN
    RAISE EXCEPTION 'conversation purge defaults wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1a: 网站询盘的会话随询盘 12 个月清理、聊天会话默认 90 天';

  BEGIN
    INSERT INTO conversation (tenant_id, channel, channel_account_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','aaaaaaaa-5555-0000-0000-00000000000a');
    RAISE EXCEPTION 'form conversation with channel account' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO conversation (tenant_id, channel) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WHATSAPP');
    RAISE EXCEPTION 'whatsapp conversation without channel account' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO conversation (tenant_id, channel, handled_by) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','AI');
    RAISE EXCEPTION 'form conversation answered by AI' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO conversation (tenant_id, channel, channel_account_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','ZALO','aaaaaaaa-5555-0000-0000-00000000000a');
    RAISE EXCEPTION 'unknown conversation channel' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO conversation (tenant_id, channel, hub_conversation_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','hub-a-1');
    RAISE EXCEPTION 'same hub conversation synced twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO conversation (tenant_id, channel, reply_token) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','short');
    RAISE EXCEPTION 'guessable reply token' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO conversation (tenant_id, channel, contact_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','bbbbbbbb-5555-0000-0000-000000000002');
    RAISE EXCEPTION 'conversation linked to unknown contact' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO conversation (tenant_id, channel, site_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','bbbbbbbb-3333-0000-0000-000000000002');
    RAISE EXCEPTION 'conversation on another tenant site' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO conversation (tenant_id, channel, assignee_membership_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','bbbbbbbb-2222-0000-0000-000000000002');
    RAISE EXCEPTION 'conversation assigned to another tenant member' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO conversation (tenant_id, channel) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','WEB_FORM');
    RAISE EXCEPTION 'tenant wrote another tenant conversation' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1b: 表单会话不属于渠道账户且由人处理；聊天渠道必须有渠道账户；中枢编号去重；回复地址不可猜；站点、联系人、接手人必须是本租户的；写不了别的租户';

  BEGIN
    UPDATE conversation SET channel = 'WEB_CHAT' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'conversation channel changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    -- 换成另一个合法格式的值（明显的测试值，不会被密钥扫描当成真令牌）
    UPDATE conversation SET reply_token = 'testreplytoken000000000000000000' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'reply token changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE conversation SET hub_conversation_id = 'hub-a-9' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000002';
    RAISE EXCEPTION 'hub id changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE conversation SET status = 'RESOLVED', resolved_at = '2000-01-01' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  SELECT * INTO r FROM conversation WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  IF r.resolved_at < now() - interval '1 minute' THEN RAISE EXCEPTION 'resolved_at not stamped by db' USING ERRCODE='T0001'; END IF;
  UPDATE conversation SET status = 'OPEN' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  IF (SELECT resolved_at FROM conversation WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001') IS NOT NULL THEN
    RAISE EXCEPTION 'reopened conversation keeps resolved_at' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1c: 会话的渠道、专用回复地址、中枢编号写定后不可改；结束时间由数据库盖、重开时清掉';
END $$;
RESET ROLE;

-- ---------- 2. 询盘指向会话：同一买家的多次提交合并到一个会话 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  UPDATE inquiry SET conversation_id = 'aaaaaaaa-9999-0000-0000-000000000001'
  WHERE id IN ('aaaaaaaa-6666-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002');
  IF (SELECT count(*) FROM inquiry WHERE conversation_id = 'aaaaaaaa-9999-0000-0000-000000000001') <> 2 THEN
    RAISE EXCEPTION 'merge into one conversation failed' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE inquiry SET conversation_id = 'bbbbbbbb-9999-0000-0000-000000000001' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
    RAISE EXCEPTION 'inquiry linked to another tenant conversation' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2: 多条询盘可以指向同一个会话（D2-07 合并）；不能指向别的租户的会话';
END $$;
RESET ROLE;

-- ---------- 3. 消息：去重、AI 身份说明、人工接管、写定不改 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, hub_message_id)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','BUYER','WEB_CHAT','Do you have CE?','hub-m-1');
  BEGIN
    INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, hub_message_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','BUYER','WEB_CHAT','Do you have CE?','hub-m-1');
    RAISE EXCEPTION 'hub message synced twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','BUYER','WEB_CHAT','no key');
    RAISE EXCEPTION 'message without any dedupe key' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO message (tenant_id, conversation_id, sender_type, channel, hub_message_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','BUYER','WEB_CHAT','hub-m-empty');
    RAISE EXCEPTION 'empty message' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 还没说明自己是 AI
    INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','AI','WEB_CHAT','Yes we have CE.','ai-reply-000000000000001');
    RAISE EXCEPTION 'AI spoke before disclosure' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, is_ai_disclosure, idempotency_key)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','AI','WEB_CHAT',
          'Hi, I am an AI assistant for Lamp VN.', true,'ai-disclosure-0000000001');
  BEGIN  -- AI 应答必须带幂等键
    INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, hub_message_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','AI','WEB_CHAT','Yes we have CE.','hub-m-2');
    RAISE EXCEPTION 'AI message without idempotency key' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, idempotency_key)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','AI','WEB_CHAT',
          'Our confirmed certificates are listed on the product page.','ai-reply-000000000000001');
  BEGIN
    INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','AI','WEB_CHAT','dup','ai-reply-000000000000001');
    RAISE EXCEPTION 'AI reply sent twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, is_ai_disclosure, hub_message_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','BUYER','WEB_CHAT','I am AI',true,'hub-m-3');
    RAISE EXCEPTION 'buyer message flagged as AI disclosure' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3a: 消息按中枢编号、幂等键去重，至少有一个去重键、不能为空；AI 应答带幂等键，且必须先有 AI 身份说明';

  -- 人接手之后 AI 不能再说话
  UPDATE conversation SET handled_by = 'HUMAN', assignee_membership_id = 'aaaaaaaa-2222-0000-0000-000000000001'
  WHERE id = 'aaaaaaaa-9999-0000-0000-000000000002';
  BEGIN
    INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','AI','WEB_CHAT','late AI answer','ai-reply-000000000000002');
    RAISE EXCEPTION 'AI spoke after human takeover' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  INSERT INTO message (tenant_id, conversation_id, sender_type, sender_user_id, channel, body, hub_message_id)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','USER','aaaaaaaa-1111-0000-0000-000000000001',
          'WEB_CHAT','Hi, this is Anna from Lamp VN.','hub-m-4');
  BEGIN  -- 网站表单的会话里 AI 不能说话
    INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, is_ai_disclosure, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','AI','EMAIL','I am AI',true,'ai-disclosure-0000000002');
    RAISE EXCEPTION 'AI spoke in a form conversation' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3b: 人接手（或网站表单的会话）之后 AI 不能再发消息，人工回复照常';

  -- 回复回流：买家的邮件回信进网站询盘的会话，按邮件的 Message-ID 去重
  INSERT INTO message (id, tenant_id, conversation_id, sender_type, channel, body, external_message_id)
  VALUES ('aaaaaaaa-9999-0000-0000-0000000000e1','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001',
          'BUYER','EMAIL','Thanks, please send the catalog.','<CAF=abc123@mail.buyer.example>');
  BEGIN
    INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, external_message_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','BUYER','EMAIL','again','<CAF=abc123@mail.buyer.example>');
    RAISE EXCEPTION 'same inbound email stored twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3c: 买家的邮件回信以 EMAIL 消息进入网站询盘的会话，同一封邮件只入库一次';

  -- 写定不改：商户只能补写一次中枢编号
  UPDATE message SET hub_message_id = 'hub-m-5' WHERE idempotency_key = 'ai-reply-000000000000001';
  BEGIN
    UPDATE message SET hub_message_id = 'hub-m-6' WHERE idempotency_key = 'ai-reply-000000000000001';
    RAISE EXCEPTION 'hub message id rewritten' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE message SET body = 'edited' WHERE hub_message_id = 'hub-m-1';
    RAISE EXCEPTION 'tenant edited a message' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, hub_message_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-9999-0000-0000-000000000001','BUYER','WHATSAPP','x','hub-m-x');
    RAISE EXCEPTION 'message into another tenant conversation' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, hub_message_id)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-9999-0000-0000-000000000001','BUYER','WHATSAPP','x','hub-m-y');
    RAISE EXCEPTION 'tenant wrote another tenant message' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3d: 消息写定后不可改（只能补写一次中枢编号）；写不进别的租户的会话';
END $$;
RESET ROLE;

-- ---------- 4. 平台：消息谁都改不了；邮件回信的附件；删除联动 ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    UPDATE message SET body = 'edited by platform' WHERE hub_message_id = 'hub-m-1';
    RAISE EXCEPTION 'platform edited a message' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  INSERT INTO inquiry_attachment (id, tenant_id, inquiry_id, message_id, file_name, mime_type, size_bytes, sha256, storage_key)
  VALUES ('aaaaaaaa-8888-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001',
          'aaaaaaaa-9999-0000-0000-0000000000e1','po.pdf','application/pdf',3000,repeat('a',64),'q/a/po.pdf');
  BEGIN
    INSERT INTO inquiry_attachment (tenant_id, inquiry_id, message_id, file_name, mime_type, size_bytes, sha256, storage_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001',
            (SELECT id FROM message WHERE external_message_id = 'wamid.B1'),'x.pdf','application/pdf',1,repeat('b',64),'q/a/x.pdf');
    RAISE EXCEPTION 'attachment linked to another tenant message' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    UPDATE inquiry_attachment SET message_id = NULL WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';
    RAISE EXCEPTION 'attachment source changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 4a: 消息连平台也改不了；邮件回信的附件记在询盘附件里并指向那封回信，来源写定不改，不能指向别的租户的消息';

  DELETE FROM conversation WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  IF EXISTS (SELECT 1 FROM message WHERE conversation_id = 'aaaaaaaa-9999-0000-0000-000000000001')
     OR EXISTS (SELECT 1 FROM inquiry_attachment WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'conversation deletion left messages or their attachments' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM inquiry WHERE id IN ('aaaaaaaa-6666-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002') AND conversation_id IS NULL) <> 2 THEN
    RAISE EXCEPTION 'inquiries lost or still linked after conversation deletion' USING ERRCODE='T0001'; END IF;
  DELETE FROM membership WHERE id = 'aaaaaaaa-2222-0000-0000-000000000001';
  IF (SELECT assignee_membership_id FROM conversation WHERE id = 'aaaaaaaa-9999-0000-0000-000000000002') IS NOT NULL THEN
    RAISE EXCEPTION 'conversation still assigned to removed member' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4b: 删会话连带删除消息和回信附件，询盘留下、会话置空；接手的成员被移除时会话变为无人接手';
END $$;
RESET ROLE;

-- ---------- 5. 买家端碰不到会话与消息 ----------
SET ROLE app_public;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    PERFORM 1 FROM conversation LIMIT 1;
    RAISE EXCEPTION 'public reads conversation' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, hub_message_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','BUYER','WEB_CHAT','x','hub-m-p');
    RAISE EXCEPTION 'public writes message' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5: 买家端读不到、写不了会话与消息（聊天经会话中枢进来，由工作流同步）';
END $$;
RESET ROLE;

-- ---------- 6. 登记 ----------
DO $$ BEGIN
  IF (SELECT count(*) FROM table_registry WHERE table_name IN ('conversation','message') AND kind = 'TENANT' AND module = 'D5' AND NOT public_read) <> 2 THEN
    RAISE EXCEPTION 'registry rows wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6: 会话与消息已登记为租户表，不对买家端开放';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
