-- =====================================================================
-- 0510_d2_inbox.sql · D2 询盘收件箱
-- 模块卡“数据”：inquiry、inquiry_event、contact（contact 在 0520）。本文件补收件箱要用的列和两张设置表：
--   * inquiry.translations  D2-02 原文之外，译成商户所用语言的译文与 AI 摘要（按后台语言分开存）；
--                           基线的 summary_zh 只能放中文，按 J4 先加新结构、旧列本轮不删。
--   * inquiry.tags          D2-06 标签。备注与“提到同事”记在 inquiry_event（NOTE 的 payload）。
--   * inquiry_setting       每个租户一行：首次响应目标（D2-05，默认 2 小时）、分配方式（D2-04）、保留期（D2-11，默认 12 个月）、
--                           聊天记录保留天数（§5.5，默认 90 天，只能调短）、回复地址（D3-05、D1-08）；
--                           代发保护的上限与暂停（D3-10）由平台写，商户只读。
--   * inquiry_assignment_rule D2-04 按国家、品类自动分配的规则；不带条件的规则是轮流分配的人选池。
-- “业务只看分配给自己的询盘”（tenant.sales_sees_own_inquiries_only，A 域已加）由应用层按权限矩阵落实，
-- 数据库只做租户隔离，不把角色逻辑写进行级安全。
-- =====================================================================

-- ---------- 1. inquiry：译文与摘要、标签 ----------
ALTER TABLE inquiry
  ADD COLUMN translations jsonb  NOT NULL DEFAULT '{}',
  ADD COLUMN tags         text[] NOT NULL DEFAULT '{}';
ALTER TABLE inquiry
  -- 键是后台语言（packages/core 的 ADMIN_LOCALES），值是 {subject, message, summary}
  ADD CONSTRAINT inquiry_translations_shape CHECK (
    jsonb_typeof(translations) = 'object'
    AND (translations - ARRAY['zh-CN', 'en', 'vi']) = '{}'::jsonb
    AND NOT jsonb_path_exists(translations, '$.* ? (@.type() != "object")')
    AND NOT jsonb_path_exists(translations, '$.*.keyvalue() ? (@.key != "subject" && @.key != "message" && @.key != "summary")')
    AND length(translations::text) <= 100000),
  ADD CONSTRAINT inquiry_tags_shape CHECK (
    cardinality(tags) <= 20 AND NOT ('' = ANY (tags)) AND length(array_to_string(tags, ',')) <= 800);

-- 旧的中文摘要搬进新结构（旧列保留，直到下一轮删除）
SET LOCAL ROLE app_platform;
UPDATE inquiry SET translations = jsonb_build_object('zh-CN', jsonb_build_object('summary', summary_zh))
WHERE summary_zh IS NOT NULL AND NOT translations ? 'zh-CN';
RESET ROLE;

-- D2-01 按负责人筛选；开了“只看分配给自己的”时也走这个索引
CREATE INDEX inquiry_by_assignee ON inquiry (tenant_id, assignee_id, received_at DESC);

COMMENT ON COLUMN inquiry.translations IS 'PII：D2-02 译成后台语言的标题、正文与 AI 摘要，键为 zh-CN / en / vi；含买家写的内容';
COMMENT ON COLUMN inquiry.summary_zh IS '废弃：摘要改存 translations->''zh-CN''->>''summary''（可按后台语言分开）。按 J4 旧列本轮不删，新代码不再写';
COMMENT ON COLUMN inquiry.tags IS 'D2-06 内部标签，最多 20 个';

-- ---------- 2. inquiry_setting：每个租户一行 ----------
CREATE TABLE inquiry_setting (
  tenant_id                     uuid PRIMARY KEY REFERENCES tenant(id) ON DELETE CASCADE,
  first_response_target_minutes int  NOT NULL DEFAULT 120 CHECK (first_response_target_minutes BETWEEN 5 AND 10080),  -- D2-05
  assignment_mode               text NOT NULL DEFAULT 'MANUAL' CHECK (assignment_mode IN ('MANUAL', 'RULES', 'ROUND_ROBIN')),  -- D2-04
  retention_months              int  NOT NULL DEFAULT 12 CHECK (retention_months BETWEEN 1 AND 60),                 -- D2-11、决策 60
  chat_retention_days           int  NOT NULL DEFAULT 90 CHECK (chat_retention_days BETWEEN 1 AND 90),              -- §5.5 只能调短
  reply_to_email                text CHECK (reply_to_email = lower(reply_to_email) AND length(reply_to_email) <= 320
                                            AND reply_to_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),  -- D3-05 买家回信进商户自己的邮箱
  -- 以下三列只由平台写（D3-10）：每日代发上限（空 = 用平台默认值）、退信率或投诉率超标后的自动暂停
  daily_send_limit              int  CHECK (daily_send_limit >= 0),
  sending_paused_at             timestamptz,
  sending_pause_reason          text CHECK (sending_pause_reason IN ('BOUNCE_RATE', 'COMPLAINT_RATE', 'PLATFORM')),
  created_at                    timestamptz NOT NULL DEFAULT now(),
  updated_at                    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inquiry_setting_pause_shape CHECK ((sending_paused_at IS NULL) = (sending_pause_reason IS NULL))
);
CREATE TRIGGER inquiry_setting_touch_updated_at BEFORE UPDATE ON inquiry_setting
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE inquiry_setting IS 'D2 询盘设置，每个租户一行：首次响应目标（D2-05）、分配方式（D2-04）、询盘保留期（D2-11）、聊天记录保留天数（§5.5）、回复地址（D3-05）；代发上限与自动暂停（D3-10）只由平台写。没有这一行时一律用默认值';
COMMENT ON COLUMN inquiry_setting.reply_to_email IS 'PII：商户收回信的邮箱（个体经营的商户可能是个人邮箱）。代发与回执的回复地址、回复回流的转发目标';
COMMENT ON COLUMN inquiry_setting.daily_send_limit IS 'D3-10 每日代发上限，平台写；为空时用平台默认值';
COMMENT ON COLUMN inquiry_setting.sending_paused_at IS 'D3-10 退信率或投诉率超标时平台自动暂停代发的时刻；暂停期间只能复制或用自己的邮件客户端发（D3-04）';

-- 商户：读本租户的设置；能建、能改自己能管的那几列；代发保护的三列只有平台能写
SELECT app_secure_tenant_table('inquiry_setting', 'SELECT');
GRANT INSERT (tenant_id, first_response_target_minutes, assignment_mode, retention_months, chat_retention_days, reply_to_email),
      UPDATE (first_response_target_minutes, assignment_mode, retention_months, chat_retention_days, reply_to_email)
  ON inquiry_setting TO app_user;

-- ---------- 3. inquiry_assignment_rule：自动分配 ----------
CREATE TABLE inquiry_assignment_rule (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  position          int  NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 999),   -- 按规则模式时从小到大匹配，第一条命中的生效
  match_country     char(2) CHECK (match_country ~ '^[A-Z]{2}$'),                 -- 买家国家
  match_category_id uuid,                                                          -- 询盘涉及的产品品类
  membership_id     uuid NOT NULL,                                                 -- 分给谁：本租户的成员；成员被移除时规则跟着删
  enabled           boolean NOT NULL DEFAULT true,
  last_assigned_at  timestamptz,                                                   -- 轮流分配：每次挑最久没分到的那一个
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, match_category_id) REFERENCES product_category (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, membership_id) REFERENCES membership (tenant_id, id) ON DELETE CASCADE,
  -- 同一组条件不重复分给同一个人（条件为空也算相同）
  CONSTRAINT inquiry_assignment_rule_no_dup UNIQUE NULLS NOT DISTINCT (tenant_id, match_country, match_category_id, membership_id)
);
CREATE INDEX inquiry_assignment_rule_by_position ON inquiry_assignment_rule (tenant_id, position);
CREATE TRIGGER inquiry_assignment_rule_touch_updated_at BEFORE UPDATE ON inquiry_assignment_rule
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE inquiry_assignment_rule IS 'D2 自动分配规则（D2-04）：按国家、品类的规则（RULES 模式下按 position 第一条命中的生效，不带条件的兜底），或轮流（ROUND_ROBIN 模式下在不带条件的规则里轮，挑 last_assigned_at 最早的）。分给的人必须是本租户成员';

SELECT app_secure_tenant_table('inquiry_assignment_rule');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('inquiry_setting', 'TENANT', 'D2', false, false, '每个租户一行的询盘设置；商户按列可写，代发上限与暂停只有平台能写'),
  ('inquiry_assignment_rule', 'TENANT', 'D2', false, false, '自动分配规则与轮流的人选池；指向本租户成员，成员移除时级联删除');
