-- =====================================================================
-- 0530_d5_conversation.sql · D5 站点 AI 客服 / D2-12 多渠道汇入：会话与消息
-- 模块卡 D5 的“数据”写的是 chat_session、chat_message，方案 §6 与共用规范 §4 写的是 conversation、message（多渠道会话，
-- 与 Chatwoot 同步）。只建一套，用 conversation / message：
--   * 一个会话 = 会话中枢（Chatwoot）里的一个会话。channel 是会话从哪里来的：
--       WEB_FORM  网站询盘表单（D2-12：R1 起每条询盘在中枢里是一个会话；D2-07 同一买家短时间内的多次提交合并到同一个会话，
--                 即多条 inquiry 指向同一个 conversation_id）
--       WEB_CHAT  站点聊天窗（D5-01）  WHATSAPP（D5-07）  TELEGRAM（D5-08）
--     聊天窗、WhatsApp、Telegram 的会话属于某个渠道账户（A 域 channel_account，外键集成时加）；网站表单的会话不属于任何渠道账户。
--   * 一条消息可以走和会话不同的渠道：网站询盘产生的会话里，买家的邮件回信（D3-11 回复回流）以 EMAIL 消息进来。
--     回复回流要的“每个会话一个专用回复地址”就是 reply_token。商户经平台代发的邮件记在 outbound_message（0540），不在这里重复。
--   * D5-01 开场就说明是 AI：AI 在一个会话里说话之前，会话里必须已有一条 AI 身份说明（触发器拦）。
--   * D5-06 人工接管：handled_by 改成 HUMAN 之后，AI 不能再往这个会话里发消息（触发器拦）。
--   * 幂等：消息按中枢编号、渠道原生编号（WhatsApp 的 wamid、邮件的 Message-ID）、我们自己发出时的幂等键去重，每条至少有一个。
--   * 保留期（§5.5）：聊天记录默认 90 天（商户可在 inquiry_setting 调短，中枢里的副本同步删除）；网站表单的会话随询盘 12 个月。
-- =====================================================================

-- ---------- 1. conversation ----------
CREATE TABLE conversation (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  channel                text NOT NULL CHECK (channel IN ('WEB_FORM', 'WEB_CHAT', 'WHATSAPP', 'TELEGRAM')),
  channel_account_id     uuid,                                     -- A 域 channel_account (tenant_id, id)，外键集成时加
  site_id                uuid,                                     -- 聊天窗、表单所在的站点
  contact_id             uuid,                                     -- 匿名访客留资之前为空
  hub_conversation_id    text CHECK (length(hub_conversation_id) BETWEEN 1 AND 100),  -- 会话中枢里的编号
  reply_token            text CHECK (reply_token ~ '^[a-z0-9]{24,64}$'),              -- D3-11 专用回复地址里的随机串
  status                 text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED')),
  handled_by             text NOT NULL DEFAULT 'HUMAN' CHECK (handled_by IN ('AI', 'HUMAN')),  -- D5-06 机器人答还是人接手
  assignee_membership_id uuid,                                     -- 接手的商户成员
  language               text CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  last_message_at        timestamptz,
  resolved_at            timestamptz,
  pii_purge_after        date NOT NULL,                            -- 没给时由触发器按渠道补上
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT conversation_hub_uq UNIQUE (tenant_id, hub_conversation_id),
  -- 回信到达时只凭地址找会话，还不知道租户：全局唯一
  CONSTRAINT conversation_reply_token_uq UNIQUE (reply_token),
  FOREIGN KEY (tenant_id, site_id) REFERENCES site (tenant_id, id) ON DELETE SET NULL (site_id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contact (tenant_id, id) ON DELETE SET NULL (contact_id),
  FOREIGN KEY (tenant_id, assignee_membership_id) REFERENCES membership (tenant_id, id) ON DELETE SET NULL (assignee_membership_id),
  CONSTRAINT conversation_channel_account_shape CHECK ((channel = 'WEB_FORM') = (channel_account_id IS NULL)),
  CONSTRAINT conversation_form_is_human CHECK (channel <> 'WEB_FORM' OR handled_by = 'HUMAN'),
  CONSTRAINT conversation_resolved_shape CHECK ((status = 'RESOLVED') = (resolved_at IS NOT NULL))
);
CREATE INDEX conversation_by_contact ON conversation (tenant_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX conversation_recent ON conversation (tenant_id, status, last_message_at DESC);
CREATE INDEX conversation_purge_due ON conversation (pii_purge_after);

CREATE FUNCTION trg_conversation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.pii_purge_after IS NULL THEN
      NEW.pii_purge_after := CASE WHEN NEW.channel = 'WEB_FORM' THEN (today + interval '12 months')::date ELSE today + 90 END;
    END IF;
    NEW.resolved_at := CASE WHEN NEW.status = 'RESOLVED' THEN coalesce(NEW.resolved_at, now()) END;
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.channel, NEW.created_at) IS DISTINCT FROM ROW(OLD.tenant_id, OLD.channel, OLD.created_at) THEN
    RAISE EXCEPTION '会话的租户与渠道写定后不可改';
  END IF;
  IF (OLD.channel_account_id IS NOT NULL AND NEW.channel_account_id IS DISTINCT FROM OLD.channel_account_id)
     OR (OLD.hub_conversation_id IS NOT NULL AND NEW.hub_conversation_id IS DISTINCT FROM OLD.hub_conversation_id)
     OR (OLD.reply_token IS NOT NULL AND NEW.reply_token IS DISTINCT FROM OLD.reply_token) THEN
    RAISE EXCEPTION '会话的渠道账户、中枢编号、专用回复地址写定后不可改';
  END IF;
  -- 结束时间只由状态变化来盖
  NEW.resolved_at := CASE
    WHEN NEW.status IS NOT DISTINCT FROM OLD.status THEN OLD.resolved_at
    WHEN NEW.status = 'RESOLVED' THEN now()
  END;
  RETURN NEW;
END $$;
CREATE TRIGGER conversation_guard BEFORE INSERT OR UPDATE ON conversation
  FOR EACH ROW EXECUTE FUNCTION trg_conversation_guard();
CREATE TRIGGER conversation_touch_updated_at BEFORE UPDATE ON conversation
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE conversation IS 'D5 会话（同时服务站点聊天窗与多渠道会话，D5-01、D5-07、D5-08、D2-12）：与会话中枢 Chatwoot 的一个会话一一对应。网站询盘表单的会话由询盘指过来（D2-07 合并），聊天窗、WhatsApp、Telegram 的会话属于一个渠道账户。清理依据：pii_purge_after（聊天默认 90 天、表单随询盘 12 个月，§5.5）';
COMMENT ON COLUMN conversation.channel_account_id IS '指向 A 域 channel_account (tenant_id, id)；网站表单的会话为空。外键由集成迁移加';
COMMENT ON COLUMN conversation.reply_token IS 'D3-11 每个会话一个专用回复地址里的随机串（至少 24 位，不可猜）；全局唯一，入站邮件凭它找到会话，还要再过发件人验证';
COMMENT ON COLUMN conversation.handled_by IS 'D5-06 AI 机器人在答，还是人已接手；人接手后 AI 不能再发消息（message 的触发器拦）';
COMMENT ON COLUMN conversation.pii_purge_after IS '清理依据：到期由平台的保留期任务删除会话及其消息（中枢里的副本同步删除）。聊天渠道默认 90 天（商户可调短），网站表单默认 12 个月';

SELECT app_secure_tenant_table('conversation');

-- ---------- 2. message ----------
CREATE TABLE message (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  conversation_id     uuid NOT NULL,
  sender_type         text NOT NULL CHECK (sender_type IN ('BUYER', 'AI', 'USER', 'SYSTEM')),
  sender_user_id      uuid REFERENCES user_account(id),            -- 人工回复的商户成员（中枢里的坐席对得上时）
  channel             text NOT NULL CHECK (channel IN ('WEB_CHAT', 'WHATSAPP', 'TELEGRAM', 'EMAIL')),
  body                text CHECK (length(body) <= 20000),
  attachments         jsonb NOT NULL DEFAULT '[]',                 -- 中枢里存放的文件的元数据；邮件回信的附件要扫描，记在 inquiry_attachment
  is_ai_disclosure    boolean NOT NULL DEFAULT false,              -- D5-01 “我是 AI 助手”的开场说明
  hub_message_id      text CHECK (length(hub_message_id) BETWEEN 1 AND 100),
  external_message_id text CHECK (length(external_message_id) BETWEEN 1 AND 998),  -- WhatsApp 的 wamid、邮件的 Message-ID
  idempotency_key     text CHECK (idempotency_key ~ '^[A-Za-z0-9_.:-]{16,128}$'),  -- 我们自己发出的消息（AI 应答）带的幂等键
  sent_at             timestamptz NOT NULL DEFAULT now(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversation (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT message_hub_uq UNIQUE (tenant_id, hub_message_id),
  CONSTRAINT message_external_uq UNIQUE (tenant_id, channel, external_message_id),
  CONSTRAINT message_idempotency_uq UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT message_has_dedupe_key CHECK (num_nonnulls(hub_message_id, external_message_id, idempotency_key) > 0),
  CONSTRAINT message_ai_has_idempotency CHECK (sender_type <> 'AI' OR idempotency_key IS NOT NULL),
  CONSTRAINT message_user_shape CHECK (sender_type = 'USER' OR sender_user_id IS NULL),
  CONSTRAINT message_disclosure_by_ai CHECK (NOT is_ai_disclosure OR sender_type IN ('AI', 'SYSTEM')),
  CONSTRAINT message_attachments_shape CHECK (jsonb_typeof(attachments) = 'array' AND length(attachments::text) <= 20000),
  CONSTRAINT message_not_empty CHECK (body IS NOT NULL OR (jsonb_typeof(attachments) = 'array' AND attachments <> '[]'::jsonb))
);
CREATE INDEX message_by_conversation ON message (tenant_id, conversation_id, sent_at);
CREATE INDEX message_purge_scan ON message (sent_at);

CREATE FUNCTION trg_message_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_handled_by text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.sender_type = 'AI' THEN
      SELECT c.handled_by INTO v_handled_by FROM conversation c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.conversation_id;
      IF v_handled_by IS DISTINCT FROM 'AI' THEN
        RAISE EXCEPTION '这个会话已由人接手（或不由 AI 应答），AI 不能再发消息（D5-06）';
      END IF;
      IF NOT NEW.is_ai_disclosure AND NOT EXISTS (
           SELECT 1 FROM message m WHERE m.tenant_id = NEW.tenant_id AND m.conversation_id = NEW.conversation_id AND m.is_ai_disclosure) THEN
        RAISE EXCEPTION 'AI 在会话里说话之前，必须先有一条说明自己是 AI 的消息（D5-01）';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- 消息写定后不可改；只允许在发到中枢之后补写一次中枢编号
  IF ROW(NEW.tenant_id, NEW.conversation_id, NEW.sender_type, NEW.sender_user_id, NEW.channel, NEW.body, NEW.attachments,
         NEW.is_ai_disclosure, NEW.external_message_id, NEW.idempotency_key, NEW.sent_at, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.conversation_id, OLD.sender_type, OLD.sender_user_id, OLD.channel, OLD.body, OLD.attachments,
         OLD.is_ai_disclosure, OLD.external_message_id, OLD.idempotency_key, OLD.sent_at, OLD.created_at)
     OR (OLD.hub_message_id IS NOT NULL AND NEW.hub_message_id IS DISTINCT FROM OLD.hub_message_id) THEN
    RAISE EXCEPTION '消息写定后不可改，只能补写一次中枢编号';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER message_guard BEFORE INSERT OR UPDATE ON message
  FOR EACH ROW EXECUTE FUNCTION trg_message_guard();

COMMENT ON TABLE message IS 'D5 会话消息：买家、AI、商户成员、系统的每一条发言，与会话中枢同步；按中枢编号、渠道原生编号、幂等键去重。商户只能加、删，不能改（只能补写一次中枢编号）。随会话删除；聊天渠道的消息超过保留天数由平台的保留期任务删除（§5.5）';
COMMENT ON COLUMN message.body IS 'PII：发言内容，可能含个人信息；送模型前脱敏（D5-04）';
COMMENT ON COLUMN message.attachments IS 'PII：文件元数据（名称、类型、大小、中枢里的地址），文件可能含个人信息';
COMMENT ON COLUMN message.is_ai_disclosure IS 'D5-01 AI 身份说明；AI 在会话里第一次说话之前必须有一条';

SELECT app_secure_tenant_table('message', 'SELECT, INSERT, DELETE');
GRANT UPDATE (hub_message_id) ON message TO app_user;

-- ---------- 3. inquiry → conversation；邮件回信的附件 → message ----------
ALTER TABLE inquiry ADD COLUMN conversation_id uuid;
ALTER TABLE inquiry ADD CONSTRAINT inquiry_conversation_fk
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversation (tenant_id, id) ON DELETE SET NULL (conversation_id);
CREATE INDEX inquiry_by_conversation ON inquiry (tenant_id, conversation_id) WHERE conversation_id IS NOT NULL;
COMMENT ON COLUMN inquiry.conversation_id IS 'D2-12 询盘在会话中枢里的会话；D2-07 同一买家短时间内的多次提交指向同一个会话；D5-02 聊天留资生成的询盘指向那次聊天。买家端写不了';

ALTER TABLE inquiry_attachment ADD COLUMN message_id uuid;
ALTER TABLE inquiry_attachment ADD CONSTRAINT inquiry_attachment_message_fk
  FOREIGN KEY (tenant_id, message_id) REFERENCES message (tenant_id, id) ON DELETE CASCADE;
COMMENT ON COLUMN inquiry_attachment.message_id IS 'D3-11 买家邮件回信里带的附件：指向那条回信消息（同样先隔离扫描）；表单附件为空。由平台写';

-- 附件的守卫把新加的来源列也算进“写定后不可改”
CREATE OR REPLACE FUNCTION trg_inquiry_attachment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.tenant_id, NEW.inquiry_id, NEW.message_id, NEW.file_name, NEW.mime_type, NEW.size_bytes, NEW.sha256, NEW.storage_key, NEW.uploaded_by, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.inquiry_id, OLD.message_id, OLD.file_name, OLD.mime_type, OLD.size_bytes, OLD.sha256, OLD.storage_key, OLD.uploaded_by, OLD.created_at) THEN
    RAISE EXCEPTION '附件的文件信息写定后不可改';
  END IF;
  IF OLD.scan_status = 'INFECTED' AND NEW.scan_status <> 'INFECTED' THEN
    RAISE EXCEPTION '已判为带毒的附件不能改成别的结果';
  END IF;
  IF NEW.scan_status IS DISTINCT FROM OLD.scan_status THEN
    NEW.scanned_at := CASE WHEN NEW.scan_status = 'PENDING' THEN NULL ELSE now() END;
  END IF;
  RETURN NEW;
END $$;

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('conversation', 'TENANT', 'D5', false, false, '会话（模块卡的 chat_session）：站点聊天窗、WhatsApp、Telegram、网站询盘在会话中枢里的会话；渠道账户外键集成时加'),
  ('message', 'TENANT', 'D5', false, false, '会话消息（模块卡的 chat_message）：商户只能加、删，不能改；按中枢编号、渠道编号、幂等键去重');
