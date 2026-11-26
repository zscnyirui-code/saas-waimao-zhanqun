-- =====================================================================
-- 0540_d3_reply_mail.sql · D3 回复助手与邮件通道
-- 模块卡“数据”：reply_draft、outbound_message、suppression_list（共用规范 §4）。另加 reply_template（D3-07 模板）。
--   * reply_draft        起草的回复：买家语言的正文 + 商户语言的对照（D3-01），三种语气（D3-03），
--                        事实里没有的价格、交期、认证写成待填项（D3-02）——有待填项就不能发出（数据库拦）。
--                        发出后（平台代发、复制、用自己的邮件客户端打开，D3-04、D3-05）草稿就定稿了，谁都不能再改。
--   * outbound_message   平台代发的每一封邮件：给买家的回执（D1-08，自动）、商户确认后的回复（D3-05、D3-06）、
--                        回复回流时把买家回信转给商户邮箱（D3-11）。带幂等键；回复必须来自一份草稿、由当前登录的成员点发送
--                        （D3-06：“所有正式回复都要人点发送”）；内容写定不改；投递状态只能往前走。
--   * suppression_list   不再发送名单（D3-10），按租户、按邮箱唯一：发信前按 (tenant_id, email) 查。
--                        回执、转发撞上名单记为 SUPPRESSED；商户点发送撞上名单直接报错。退订、退信、投诉由平台记，商户只能加删“手工”的。
--   * D3-10 代发暂停（inquiry_setting.sending_paused_at）期间，回执与回复写不进来；转给商户自己邮箱的转发照常。
--     每日上限由发信工作流按 inquiry_setting.daily_send_limit 检查（按 (tenant_id, created_at) 计数）。
-- 回执、转发与投递状态由平台角色（发信工作流、投递回调）写；商户角色只能插入“回复”，写不了状态。
-- =====================================================================

-- ---------- 1. reply_template：模板（D3-07） ----------
CREATE TABLE reply_template (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  purpose    text NOT NULL CHECK (purpose IN ('FIRST_REPLY', 'QUOTE_FOLLOW_UP', 'SAMPLE_CONFIRMATION', 'PAYMENT_REMINDER', 'OTHER')),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  language   text NOT NULL CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),   -- 模板正文的语言（写给买家看的）
  subject    text CHECK (length(subject) <= 500),
  body       text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 20000),     -- 可带变量，例如 {{buyer_name}}；变量表由应用校验
  created_by uuid REFERENCES user_account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT reply_template_name_uq UNIQUE (tenant_id, language, name)
);
CREATE TRIGGER reply_template_touch_updated_at BEFORE UPDATE ON reply_template
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
COMMENT ON TABLE reply_template IS 'D3 回复模板（D3-07）：首次回复、报价跟进、样品确认、催付及其他，可带变量。平台自带的默认模板在代码里，这里是商户自己的';
SELECT app_secure_tenant_table('reply_template');

-- ---------- 2. reply_draft：回复草稿 ----------
CREATE TABLE reply_draft (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  inquiry_id         uuid NOT NULL,
  template_id        uuid,
  author_type        text NOT NULL CHECK (author_type IN ('AI', 'USER')),
  tone               text CHECK (tone IN ('SHORT', 'DETAILED', 'FOLLOW_UP')),          -- D3-03 简短、详细、跟进（D3-09 的跟进草稿也是 FOLLOW_UP）
  language           text NOT NULL CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),  -- D3-01 买家的语言
  subject            text CHECK (length(subject) <= 500),
  body               text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 20000),
  translation        text CHECK (length(translation) <= 40000),                        -- D3-01 商户所用语言的对照
  translation_locale text CHECK (translation_locale IN ('zh-CN', 'en', 'vi')),
  pending_fields     jsonb NOT NULL DEFAULT '[]',                                       -- D3-02 待填项：[{key, kind: PRICE|LEAD_TIME|CERTIFICATION|OTHER, label}]
  attachments        jsonb NOT NULL DEFAULT '[]',                                       -- D3-08 附上的规格书、报价单：[{type: ASSET|QUOTE, id, file_name}]
  status             text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SENT', 'DISCARDED')),
  sent_via           text CHECK (sent_via IN ('PLATFORM', 'COPY', 'MAILTO')),           -- D3-05 平台代发 / D3-04 复制、用自己的邮件客户端打开
  sent_by            uuid REFERENCES user_account(id),
  sent_at            timestamptz,
  idempotency_key    text CHECK (idempotency_key ~ '^[A-Za-z0-9_.:-]{16,128}$'),         -- 工作流起草时带（重试不重复起草、不重复花钱）
  created_by         uuid REFERENCES user_account(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT reply_draft_idempotency_uq UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, inquiry_id) REFERENCES inquiry (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, template_id) REFERENCES reply_template (tenant_id, id) ON DELETE SET NULL (template_id),
  CONSTRAINT reply_draft_ai_has_tone CHECK (author_type <> 'AI' OR tone IS NOT NULL),
  CONSTRAINT reply_draft_translation_pair CHECK ((translation IS NULL) = (translation_locale IS NULL)),
  CONSTRAINT reply_draft_pending_shape CHECK (jsonb_typeof(pending_fields) = 'array' AND length(pending_fields::text) <= 10000),
  CONSTRAINT reply_draft_attachments_shape CHECK (jsonb_typeof(attachments) = 'array' AND length(attachments::text) <= 10000),
  CONSTRAINT reply_draft_sent_shape CHECK ((status = 'SENT') = (sent_via IS NOT NULL AND sent_at IS NOT NULL AND sent_by IS NOT NULL)),
  -- D3-02 不替商户承诺：还有待填项（价格、交期、认证）就不能发出
  CONSTRAINT reply_draft_no_pending_when_sent CHECK (status <> 'SENT' OR pending_fields = '[]'::jsonb)
);
CREATE INDEX reply_draft_by_inquiry ON reply_draft (tenant_id, inquiry_id, created_at DESC);

CREATE FUNCTION trg_reply_draft_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION '回复草稿只能从“草稿”建起';
    END IF;
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.inquiry_id, NEW.author_type, NEW.idempotency_key, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.inquiry_id, OLD.author_type, OLD.idempotency_key, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '回复草稿的询盘、作者、幂等键写定后不可改';
  END IF;
  IF OLD.status <> 'DRAFT' THEN
    -- 定稿之后只允许一种变化：引用的模板被删除时置空（外键动作）
    IF ROW(NEW.template_id IS NULL OR NEW.template_id = OLD.template_id, NEW.tone, NEW.language, NEW.subject, NEW.body, NEW.translation,
           NEW.translation_locale, NEW.pending_fields, NEW.attachments, NEW.status, NEW.sent_via, NEW.sent_by, NEW.sent_at)
       IS DISTINCT FROM ROW(true, OLD.tone, OLD.language, OLD.subject, OLD.body, OLD.translation,
           OLD.translation_locale, OLD.pending_fields, OLD.attachments, OLD.status, OLD.sent_via, OLD.sent_by, OLD.sent_at) THEN
      RAISE EXCEPTION '已发出或已放弃的回复草稿不能再改';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status = 'SENT' THEN
    NEW.sent_at := now();
    -- 平台代发只能由插入代发邮件时的触发器标记：必须真有一封代发邮件指向这份草稿
    IF NEW.sent_via = 'PLATFORM' AND NOT EXISTS (
         SELECT 1 FROM outbound_message o WHERE o.tenant_id = NEW.tenant_id AND o.reply_draft_id = NEW.id) THEN
      RAISE EXCEPTION '标成平台代发的草稿必须有对应的代发邮件';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reply_draft_guard BEFORE INSERT OR UPDATE ON reply_draft
  FOR EACH ROW EXECUTE FUNCTION trg_reply_draft_guard();
CREATE TRIGGER reply_draft_touch_updated_at BEFORE UPDATE ON reply_draft
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE reply_draft IS 'D3 回复草稿（D3-01 至 D3-03、D3-07 至 D3-09）：AI 或成员起草，买家语言正文加商户语言对照；有待填项不能发出；发出或放弃后定稿不改。随询盘删除';
COMMENT ON COLUMN reply_draft.subject IS 'PII：可能含买家姓名等';
COMMENT ON COLUMN reply_draft.body IS 'PII：回复正文，含买家姓名等个人信息';
COMMENT ON COLUMN reply_draft.translation IS 'PII：正文的商户语言对照';
COMMENT ON COLUMN reply_draft.pending_fields IS 'D3-02 事实里没有的价格、交期、认证，写成待填项并标出；不为空就不能发出';

SELECT app_secure_tenant_table('reply_draft');

-- ---------- 3. outbound_message：平台代发的邮件 ----------
CREATE TABLE outbound_message (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  inquiry_id          uuid NOT NULL,
  conversation_id     uuid,                                         -- 回复回流的会话（D3-11）；会话删除时置空
  reply_draft_id      uuid,                                         -- 回复来自哪份草稿
  kind                text NOT NULL CHECK (kind IN ('RECEIPT', 'REPLY', 'FORWARD')),
  from_email          text NOT NULL CHECK (from_email = lower(from_email) AND length(from_email) <= 320
                                           AND from_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),  -- 平台询盘子域上的地址（D3-05）
  from_name           text CHECK (length(btrim(from_name)) BETWEEN 1 AND 200),                                  -- 发件人显示商户名称
  to_email            text NOT NULL CHECK (to_email = lower(to_email) AND length(to_email) <= 320
                                           AND to_email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  reply_to_email      text CHECK (reply_to_email = lower(reply_to_email) AND length(reply_to_email) <= 320
                                  AND reply_to_email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),                       -- 商户邮箱，或会话的专用回复地址
  subject             text NOT NULL CHECK (btrim(subject) <> '' AND length(subject) <= 500),
  body_text           text NOT NULL CHECK (btrim(body_text) <> '' AND length(body_text) <= 50000),
  body_html           text CHECK (length(body_html) <= 200000),
  attachments         jsonb NOT NULL DEFAULT '[]',
  idempotency_key     text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_.:-]{16,128}$'),
  status              text NOT NULL DEFAULT 'QUEUED'
                      CHECK (status IN ('QUEUED', 'SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED', 'FAILED', 'SUPPRESSED')),
  provider            text CHECK (provider ~ '^[a-z][a-z0-9_-]{1,30}$'),                                          -- 发信适配器，例如 ses
  provider_message_id text CHECK (length(provider_message_id) BETWEEN 1 AND 200),
  failure_reason      text CHECK (length(failure_reason) <= 500),
  approved_by         uuid REFERENCES user_account(id),                                                           -- D3-06 点发送的成员
  approved_at         timestamptz,
  sent_at             timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT outbound_message_idempotency_uq UNIQUE (tenant_id, idempotency_key),
  -- 投递回调只带发信方的消息编号：全局唯一，凭它找到这一行
  CONSTRAINT outbound_message_provider_uq UNIQUE (provider, provider_message_id),
  -- 一份草稿只发一次
  CONSTRAINT outbound_message_one_per_draft UNIQUE (tenant_id, reply_draft_id),
  FOREIGN KEY (tenant_id, inquiry_id) REFERENCES inquiry (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversation (tenant_id, id) ON DELETE SET NULL (conversation_id),
  FOREIGN KEY (tenant_id, reply_draft_id) REFERENCES reply_draft (tenant_id, id),
  -- D3-06：回复必须来自草稿、有人点了发送；回执与转发是自动的，不挂草稿、没有确认人
  CONSTRAINT outbound_message_reply_approved CHECK (kind <> 'REPLY' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL AND reply_draft_id IS NOT NULL)),
  CONSTRAINT outbound_message_auto_unapproved CHECK (kind = 'REPLY' OR (approved_by IS NULL AND approved_at IS NULL AND reply_draft_id IS NULL)),
  CONSTRAINT outbound_message_sent_shape CHECK (status NOT IN ('SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED')
                                                OR (sent_at IS NOT NULL AND provider IS NOT NULL AND provider_message_id IS NOT NULL)),
  CONSTRAINT outbound_message_failure_has_reason CHECK (status NOT IN ('BOUNCED', 'COMPLAINED', 'FAILED', 'SUPPRESSED') OR failure_reason IS NOT NULL),
  CONSTRAINT outbound_message_attachments_shape CHECK (jsonb_typeof(attachments) = 'array' AND length(attachments::text) <= 10000)
);
-- 每条询盘只自动发一次回执（D1-08）
CREATE UNIQUE INDEX outbound_message_one_receipt ON outbound_message (tenant_id, inquiry_id) WHERE kind = 'RECEIPT';
CREATE INDEX outbound_message_by_inquiry ON outbound_message (tenant_id, inquiry_id, created_at);
-- D3-10 每日上限按 created_at 计数，退信率、投诉率按 sent_at 统计
CREATE INDEX outbound_message_daily ON outbound_message (tenant_id, created_at);
CREATE INDEX outbound_message_sent ON outbound_message (tenant_id, sent_at) WHERE sent_at IS NOT NULL;

CREATE FUNCTION trg_outbound_message_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_reason text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'QUEUED' THEN
      RAISE EXCEPTION '代发邮件只能从“排队”建起';
    END IF;
    NEW.sent_at := NULL;
    -- D3-10 代发暂停期间不再给买家发信（转给商户自己邮箱的转发照常）
    IF NEW.kind IN ('RECEIPT', 'REPLY') AND EXISTS (
         SELECT 1 FROM inquiry_setting s WHERE s.tenant_id = NEW.tenant_id AND s.sending_paused_at IS NOT NULL) THEN
      RAISE EXCEPTION '本租户的平台代发已暂停（退信率或投诉率超标），请复制或用自己的邮件客户端发送';
    END IF;
    -- D3-10 不再发送名单：成员点发送时直接报错；自动的回执、转发记为 SUPPRESSED，不发
    SELECT s.reason INTO v_reason FROM suppression_list s WHERE s.tenant_id = NEW.tenant_id AND s.email = NEW.to_email;
    IF v_reason IS NOT NULL THEN
      IF NEW.kind = 'REPLY' THEN
        RAISE EXCEPTION '收件人在不再发送名单里（%），不能经平台代发', v_reason;
      END IF;
      NEW.status := 'SUPPRESSED';
      NEW.failure_reason := 'suppressed:' || lower(v_reason);
    END IF;
    RETURN NEW;
  END IF;

  -- 内容写定不改：点发送时看到的就是发出去的
  IF ROW(NEW.tenant_id, NEW.inquiry_id, NEW.reply_draft_id, NEW.kind, NEW.from_email, NEW.from_name, NEW.to_email, NEW.reply_to_email,
         NEW.subject, NEW.body_text, NEW.body_html, NEW.attachments, NEW.idempotency_key, NEW.approved_by, NEW.approved_at, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.inquiry_id, OLD.reply_draft_id, OLD.kind, OLD.from_email, OLD.from_name, OLD.to_email, OLD.reply_to_email,
         OLD.subject, OLD.body_text, OLD.body_html, OLD.attachments, OLD.idempotency_key, OLD.approved_by, OLD.approved_at, OLD.created_at)
     OR (NEW.conversation_id IS DISTINCT FROM OLD.conversation_id AND NEW.conversation_id IS NOT NULL) THEN
    RAISE EXCEPTION '代发邮件的内容与收发人写定后不可改';
  END IF;
  IF (OLD.provider IS NOT NULL AND NEW.provider IS DISTINCT FROM OLD.provider)
     OR (OLD.provider_message_id IS NOT NULL AND NEW.provider_message_id IS DISTINCT FROM OLD.provider_message_id)
     OR (OLD.sent_at IS NOT NULL AND NEW.sent_at IS DISTINCT FROM OLD.sent_at) THEN
    RAISE EXCEPTION '发信方、发信方的消息编号、发出时间写定后不可改';
  END IF;

  -- 投递状态只能往前走；同一状态重复到达（回调重放）不算变化
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT (
         (OLD.status = 'QUEUED'    AND NEW.status IN ('SENT', 'FAILED', 'SUPPRESSED'))
      OR (OLD.status = 'SENT'      AND NEW.status IN ('DELIVERED', 'BOUNCED', 'COMPLAINED', 'FAILED'))
      OR (OLD.status = 'DELIVERED' AND NEW.status IN ('BOUNCED', 'COMPLAINED'))) THEN
      RAISE EXCEPTION '代发邮件的状态不能从 % 变成 %', OLD.status, NEW.status;
    END IF;
    IF NEW.status = 'SENT' THEN
      NEW.sent_at := now();
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER outbound_message_guard BEFORE INSERT OR UPDATE ON outbound_message
  FOR EACH ROW EXECUTE FUNCTION trg_outbound_message_guard();
CREATE TRIGGER outbound_message_touch_updated_at BEFORE UPDATE ON outbound_message
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 回复一经插入，对应草稿即标为“已由平台代发”；草稿不属于这条询盘、已经发过或放弃、还有待填项，整条插入作废
CREATE FUNCTION trg_outbound_message_mark_draft() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE reply_draft SET status = 'SENT', sent_via = 'PLATFORM', sent_by = NEW.approved_by
  WHERE tenant_id = NEW.tenant_id AND id = NEW.reply_draft_id AND inquiry_id = NEW.inquiry_id AND status = 'DRAFT';
  IF NOT FOUND THEN
    RAISE EXCEPTION '只能发出本询盘下还在草稿状态的回复草稿';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER outbound_message_mark_draft AFTER INSERT ON outbound_message
  FOR EACH ROW WHEN (NEW.kind = 'REPLY') EXECUTE FUNCTION trg_outbound_message_mark_draft();

COMMENT ON TABLE outbound_message IS 'D3 平台代发的邮件：回执（D1-08，自动）、回复（D3-05，成员点发送，D3-06）、回复回流的转发（D3-11）。带幂等键；回复必须来自草稿、确认人是当前登录的成员；内容写定不改；投递状态只往前走。撞上不再发送名单：回复报错、回执与转发记 SUPPRESSED；代发暂停时回执与回复写不进来。随询盘删除';
COMMENT ON COLUMN outbound_message.to_email IS 'PII：收件人邮箱（小写）';
COMMENT ON COLUMN outbound_message.reply_to_email IS 'PII：回复地址——商户收信的邮箱（个体经营的商户可能是个人邮箱）或会话的专用回复地址';
COMMENT ON COLUMN outbound_message.subject IS 'PII：可能含买家姓名等';
COMMENT ON COLUMN outbound_message.body_text IS 'PII：发出的正文（纯文本），含买家个人信息';
COMMENT ON COLUMN outbound_message.body_html IS 'PII：发出的正文（带商户品牌的 HTML）';
COMMENT ON COLUMN outbound_message.status IS 'QUEUED 排队 → SENT 已交给发信方 → DELIVERED 已送达 → BOUNCED 退信 / COMPLAINED 被投诉；QUEUED → FAILED 失败 / SUPPRESSED 在不再发送名单里。只往前走';
COMMENT ON COLUMN outbound_message.idempotency_key IS '对外副作用的幂等键：同一租户内唯一，发信工作流重试不重复发';

-- 商户：读本租户的代发记录；只能插入“回复”，而且确认人必须是自己；状态、发信方编号写不了，也不能改、删
SELECT app_secure_tenant_table('outbound_message', 'SELECT');
GRANT INSERT (id, tenant_id, inquiry_id, conversation_id, reply_draft_id, kind, from_email, from_name, to_email, reply_to_email,
              subject, body_text, body_html, attachments, idempotency_key, approved_by, approved_at)
  ON outbound_message TO app_user;
CREATE POLICY merchant_reply_by_self ON outbound_message AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_tenant_id() AND kind = 'REPLY' AND approved_by = app_user_id());

-- ---------- 4. suppression_list：不再发送名单 ----------
CREATE TABLE suppression_list (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  email              text NOT NULL CHECK (email = lower(email) AND length(email) <= 320 AND email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  reason             text NOT NULL CHECK (reason IN ('UNSUBSCRIBE', 'HARD_BOUNCE', 'COMPLAINT', 'MANUAL')),
  source_outbound_id uuid,                                          -- 退信、投诉、退订来自哪封代发邮件
  note               text CHECK (length(note) <= 500),
  created_by         uuid REFERENCES user_account(id),              -- 手工加入的成员
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- 发信前按 (tenant_id, email) 查名单；退信、投诉回调重放时 ON CONFLICT DO NOTHING
  CONSTRAINT suppression_list_email_uq UNIQUE (tenant_id, email),
  FOREIGN KEY (tenant_id, source_outbound_id) REFERENCES outbound_message (tenant_id, id) ON DELETE SET NULL (source_outbound_id),
  CONSTRAINT suppression_list_manual_by_whom CHECK (reason <> 'MANUAL' OR created_by IS NOT NULL)
);
COMMENT ON TABLE suppression_list IS 'D3 不再发送名单（D3-10，按租户）：退订、硬退信、投诉由平台记，商户可手工加删“手工”一类。代发前按 (tenant_id, email) 查（outbound_message 的触发器也查）。清理依据：租户存续期间保留——为了继续不发，按买家删除数据时也保留这一行';
COMMENT ON COLUMN suppression_list.email IS 'PII：不再发送的邮箱（小写）';

-- 商户：读本租户的名单；只能加、删“手工”一类，加的时候记自己是谁
SELECT app_secure_tenant_table('suppression_list', 'SELECT, INSERT, DELETE');
CREATE POLICY merchant_manual_insert ON suppression_list AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_tenant_id() AND reason = 'MANUAL' AND created_by = app_user_id());
CREATE POLICY merchant_manual_delete ON suppression_list AS RESTRICTIVE FOR DELETE TO app_user
  USING (tenant_id = app_tenant_id() AND reason = 'MANUAL');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('reply_template', 'TENANT', 'D3', false, false, '商户自己的回复模板（D3-07）'),
  ('reply_draft', 'TENANT', 'D3', false, false, '回复草稿：有待填项不能发出；发出或放弃后定稿不改；随询盘删除'),
  ('outbound_message', 'TENANT', 'D3', false, false, '平台代发的邮件：商户只能按列插入回复（确认人是自己），状态由平台写；内容写定不改；带幂等键'),
  ('suppression_list', 'TENANT', 'D3', false, false, '不再发送名单：按 (tenant_id, email) 唯一；商户只能加删手工一类');
