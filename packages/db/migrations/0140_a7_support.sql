-- =====================================================================
-- 0140_a7_support.sql · A7 帮助与支持
-- 模块卡“数据”：ticket、ticket_message、help_article、feedback；方案 §6“新增 ticket、ticket_message、feedback”。
--
--   * ticket          工单：后台内提交，有分类与优先级（A7-02）。账单争议（A5-18）、所有者失联后的账号恢复（A1-08）、
--                     数据主体请求（I5-04）也走工单。同步到 Chatwoot 里平台自己的那个账户，external_ref 记对应会话的编号。
--   * ticket_message  工单里的往来。商户只能以自己的名义发言，冒充不了平台员工；从 Chatwoot 同步回来的消息按外部编号去重。
--   * help_article    帮助中心的文章（A7-01），也装更新日志（A7-06）。平台表：商户只读已发布的。
--   * feedback        AI 生成结果旁的“不满意”与原因（A7-07），进入评估数据（H3）。同一个人对同一次模型调用只记一次。
-- 另外补上 0110 里两张表指向工单的外键。
-- =====================================================================

-- ---------- ticket ----------
CREATE TABLE ticket (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  category              text NOT NULL DEFAULT 'GENERAL'
                        CHECK (category IN ('GENERAL', 'SITE', 'DOMAIN', 'SOCIAL', 'PAYMENT', 'KYB',
                                            'BILLING_DISPUTE', 'ACCOUNT_RECOVERY', 'DATA_SUBJECT_REQUEST')),
  priority              text NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
  status                text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED')),
  subject               text NOT NULL CHECK (length(btrim(subject)) > 0),
  source                text NOT NULL DEFAULT 'ADMIN' CHECK (source IN ('ADMIN', 'WIZARD', 'ASSISTANT', 'STAFF')),
  opened_by             uuid REFERENCES user_account(id),          -- 提交的商户成员；平台代建的（账号恢复等）为空
  assignee_id           uuid REFERENCES user_account(id),          -- 接手的平台员工
  context               jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(context) = 'object'),  -- 相关对象的编号（争议的那笔消耗、出问题的域名等）
  external_ref          text,                                      -- Chatwoot 里对应会话的编号
  first_response_due_at timestamptz,                               -- 首次响应的期限（目标：1 个工作日，由应用按工作日历算）
  first_responded_at    timestamptz,                               -- 平台员工第一次回复的时刻，由触发器盖
  resolution_due_at     timestamptz,                               -- 办结期限：数据主体请求要计时（I5-04）
  resolved_at           timestamptz,
  closed_at             timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT ticket_resolved_shape CHECK (status <> 'RESOLVED' OR resolved_at IS NOT NULL),
  CONSTRAINT ticket_closed_shape CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL)),
  CONSTRAINT ticket_staff_source CHECK (opened_by IS NOT NULL OR source = 'STAFF')
);
-- 一条 Chatwoot 会话只对应一张工单：同步重放不会建出第二张
CREATE UNIQUE INDEX ticket_external_ref_uq ON ticket (external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX ticket_by_tenant ON ticket (tenant_id, created_at DESC);
CREATE INDEX ticket_queue ON ticket (category, priority, created_at) WHERE status IN ('OPEN', 'WAITING_CUSTOMER');

COMMENT ON TABLE ticket IS 'A7-02 工单：商户在后台内提交，平台同事处理（同步到 Chatwoot 里平台自己的账户）。账单争议、账号恢复、数据主体请求也走工单。清理依据：closed_at';
COMMENT ON COLUMN ticket.subject IS 'PII：标题可能含个人数据';
COMMENT ON COLUMN ticket.category IS 'GENERAL 一般问题；SITE 网站；DOMAIN 域名；SOCIAL 社媒；PAYMENT 收款；KYB 企业验证；BILLING_DISPUTE 账单争议（A5-18）；ACCOUNT_RECOVERY 所有者失联后的账号恢复（A1-08）；DATA_SUBJECT_REQUEST 数据主体请求（I5-04）';
COMMENT ON COLUMN ticket.source IS 'ADMIN 后台提交；WIZARD 向导里求助（A3-13）；ASSISTANT AI 助手答不了代建（A7-04）；STAFF 平台代建';

CREATE FUNCTION trg_ticket_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.tenant_id, NEW.opened_by, NEW.source, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.opened_by, OLD.source, OLD.created_at) THEN
    RAISE EXCEPTION '工单的归属、提交人和来源不可改';
  END IF;
  IF OLD.first_responded_at IS NOT NULL AND NEW.first_responded_at IS DISTINCT FROM OLD.first_responded_at THEN
    RAISE EXCEPTION '首次响应时间记下之后不可改';
  END IF;
  -- 办结与关闭的时间由数据库盖；重新打开时清掉
  IF NEW.status <> OLD.status THEN
    IF NEW.status = 'WAITING_CUSTOMER' AND current_user <> 'app_platform' THEN
      RAISE EXCEPTION '“等商户回复”只能由平台同事标' USING ERRCODE = '42501';
    END IF;
    IF NEW.status = 'RESOLVED' THEN
      NEW.resolved_at := now();
      NEW.closed_at := NULL;
    ELSIF NEW.status = 'CLOSED' THEN
      NEW.closed_at := now();
      NEW.resolved_at := OLD.resolved_at;
    ELSE
      NEW.resolved_at := NULL;
      NEW.closed_at := NULL;
    END IF;
  ELSE
    NEW.resolved_at := OLD.resolved_at;
    NEW.closed_at := OLD.closed_at;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER ticket_guard BEFORE UPDATE ON ticket
  FOR EACH ROW EXECUTE FUNCTION trg_ticket_guard();

-- 商户能看本租户的工单；提交时只能填自己该填的列；之后只能改状态（自己关掉、重新打开）。
-- 分派、期限、外部编号由平台写。
SELECT app_secure_tenant_table('ticket', 'SELECT');
GRANT INSERT (id, tenant_id, category, priority, subject, source, opened_by, context) ON ticket TO app_user;
GRANT UPDATE (status) ON ticket TO app_user;
-- 商户提交的工单必须署自己的名，来源不能写成“平台代建”
CREATE POLICY own_submission ON ticket AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (opened_by = app_user_id() AND source <> 'STAFF');

-- ---------- ticket_message ----------
CREATE TABLE ticket_message (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  ticket_id    uuid NOT NULL,
  author_type  text NOT NULL CHECK (author_type IN ('USER', 'STAFF', 'SYSTEM')),
  author_id    uuid REFERENCES user_account(id),                   -- 商户成员或平台员工；系统消息为空
  body         text NOT NULL CHECK (length(body) > 0),
  attachments  jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(attachments) = 'array'),  -- 截图等：对象键、类型、大小
  external_ref text,                                               -- Chatwoot 里这条消息的编号
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, external_ref),                                -- 从 Chatwoot 同步回来的同一条消息只入库一次
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT ticket_message_author_shape CHECK ((author_type = 'SYSTEM') = (author_id IS NULL))
);
CREATE INDEX ticket_message_thread ON ticket_message (tenant_id, ticket_id, created_at);

COMMENT ON TABLE ticket_message IS 'A7-02 工单里的往来消息，可带截图。发出后商户不能改、不能删。清理依据：随工单';
COMMENT ON COLUMN ticket_message.body IS 'PII：正文可能含个人数据';
COMMENT ON COLUMN ticket_message.attachments IS 'PII：截图里可能有个人数据';

-- 平台员工第一次回复时，记下首次响应时间（验收指标：1 个工作日内响应）
CREATE FUNCTION trg_ticket_message_first_response() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE ticket SET first_responded_at = NEW.created_at
   WHERE tenant_id = NEW.tenant_id AND id = NEW.ticket_id AND first_responded_at IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER ticket_message_first_response AFTER INSERT ON ticket_message
  FOR EACH ROW WHEN (NEW.author_type = 'STAFF') EXECUTE FUNCTION trg_ticket_message_first_response();

SELECT app_secure_tenant_table('ticket_message', 'SELECT, INSERT');
-- 商户只能以自己的名义发言：冒充不了平台员工，也发不了系统消息
CREATE POLICY own_message ON ticket_message AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (author_type = 'USER' AND author_id = app_user_id());

-- ---------- 0110 的两张表指向工单的外键 ----------
ALTER TABLE support_access_grant ADD CONSTRAINT support_access_grant_ticket_fkey
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id);
ALTER TABLE ownership_transfer ADD CONSTRAINT ownership_transfer_ticket_fkey
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id);

-- ---------- help_article ----------
CREATE TABLE help_article (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug         text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  locale       text NOT NULL CHECK (locale IN ('zh-CN', 'en', 'vi')),            -- 后台语言，取值与 packages/core 的 ADMIN_LOCALES 一致
  kind         text NOT NULL DEFAULT 'GUIDE' CHECK (kind IN ('GUIDE', 'CHANGELOG')),  -- 帮助文章；更新日志（A7-06）
  title        text NOT NULL CHECK (length(btrim(title)) > 0),
  body_md      text NOT NULL,                                                    -- Markdown 正文；截图以素材地址嵌在里面
  context_keys text[] NOT NULL DEFAULT '{}',                                     -- 这篇讲的是哪些任务、向导步骤、阻断项，界面按它找文章
  status       text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  published_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (slug, locale),                                                         -- 同一篇文章每种语言一份
  CONSTRAINT help_article_published_shape CHECK (status <> 'PUBLISHED' OR published_at IS NOT NULL)
);
CREATE INDEX help_article_by_context ON help_article USING gin (context_keys);
CREATE TRIGGER help_article_touch_updated_at BEFORE UPDATE ON help_article
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE help_article IS 'A7-01 帮助中心的文章：先做中文和英文，越南文随越南上线；按任务组织，要覆盖向导每一步和每一种阻断项。也装更新日志（A7-06）。平台维护，商户只读已发布的';
COMMENT ON COLUMN help_article.context_keys IS '例如 task:bind_domain、wizard:FACTS、blocker:missing_privacy_page；验收“覆盖向导每一步和每一种阻断项”按它核对';

SELECT app_secure_platform_table('help_article');
-- 商户只读已发布的；草稿和已归档的看不到
CREATE POLICY read_published ON help_article FOR SELECT TO app_user USING (status = 'PUBLISHED');
GRANT SELECT ON help_article TO app_user;

-- ---------- feedback ----------
CREATE TABLE feedback (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES user_account(id),                      -- 点“不满意”的成员
  task_key      text NOT NULL CHECK (task_key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),  -- 模型任务键，例如 site.patch；评估按它归类
  model_call_id uuid,                                                           -- 被评价的那次模型调用（model_call）；外键留给集成时加
  subject_type  text CHECK (subject_type ~ '^[A-Z][A-Z0-9_]*$'),                -- 被评价的结果是哪类业务对象，例如 PAGE_VERSION、REPLY
  subject_id    uuid,                                                           -- 那个对象的编号（应用层核对存在性）
  reason        text NOT NULL CHECK (reason IN ('INACCURATE', 'OFF_BRAND', 'POOR_LANGUAGE', 'IRRELEVANT', 'INCOMPLETE', 'OTHER')),
  comment       text,                                                           -- 补充说明
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT feedback_subject_pair CHECK ((subject_type IS NULL) = (subject_id IS NULL)),
  CONSTRAINT feedback_other_needs_comment CHECK (reason <> 'OTHER' OR length(btrim(coalesce(comment, ''))) > 0)
);
-- 同一个人对同一次模型调用只记一次：连点、重放不会灌水评估数据
CREATE UNIQUE INDEX feedback_once_per_call ON feedback (tenant_id, user_id, model_call_id) WHERE model_call_id IS NOT NULL;
CREATE INDEX feedback_by_task ON feedback (task_key, created_at);
CREATE INDEX feedback_by_tenant ON feedback (tenant_id, created_at DESC);

COMMENT ON TABLE feedback IS 'A7-07 对 AI 生成结果的“不满意”反馈与原因，进入评估数据（H3）。商户提交后不能改、不能删。清理依据：created_at';
COMMENT ON COLUMN feedback.comment IS 'PII：补充说明里可能有个人数据；进评估集之前要脱敏';
COMMENT ON COLUMN feedback.reason IS 'INACCURATE 与事实不符；OFF_BRAND 不像我们的口吻；POOR_LANGUAGE 语言或翻译不好；IRRELEVANT 答非所问；INCOMPLETE 不完整；OTHER 其他（要写说明）';

SELECT app_secure_tenant_table('feedback', 'SELECT, INSERT');
-- 反馈只能以自己的名义提交
CREATE POLICY own_feedback ON feedback AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (user_id = app_user_id());

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('ticket', 'TENANT', 'A7', false, false, '工单；商户提交后只能改状态，分派与期限由平台写'),
  ('ticket_message', 'TENANT', 'A7', false, false, '工单消息；商户只能以自己的名义追加，不能改、不能删'),
  ('help_article', 'PLATFORM', 'A7', false, false, '帮助文章与更新日志；商户只读已发布的'),
  ('feedback', 'TENANT', 'A7', false, false, '对 AI 结果的反馈；商户只能追加');
