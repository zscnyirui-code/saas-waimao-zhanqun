-- =====================================================================
-- 0820_g4_weekly_report.sql · G4 经营周报
-- 模块卡没有列“数据”一栏；G4-04“邮件和后台各一份”要求周报在库里留一份，“可加收件人”要求存收件人。
--
--   * weekly_report            每个租户每周一份（UNIQUE (tenant_id, week_start)：周报工作流重跑不会生成第二份）。
--                              内容（G4-01）与待办（G4-02）只存编号与数字，不存买家联系方式和正文，界面按编号去读；
--                              三条建议（G4-03）最多三条，每条必须写明依据的是哪项数据（basis.metric），数据不够时可以少于三条；
--                              建议的文字按后台语言各存一份（G4-05：按收件人的后台语言发，取值同 ADMIN_LOCALES）。
--                              邮件由通知中心（A6-09）发，这里记发出时刻；商户只读。
--   * weekly_report_recipient  所有者之外另加的收件人（G4-04）。只能是本租户的成员（组合外键指向 membership），
--                              成员被移除时一起删除。所有者恒为收件人，不在这里存。
-- 取值来源（逐字一致）：建议文字的语言键 ← packages/core/src/locale.ts 的 ADMIN_LOCALES。
-- =====================================================================

-- 建议的结构：最多三条；每条是对象，带 basis.metric（依据的数据项）和 text（按后台语言的文字，至少一种）
CREATE FUNCTION g4_suggestions_valid(s jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  e jsonb;
  k text;
BEGIN
  IF jsonb_typeof(s) IS DISTINCT FROM 'array' OR jsonb_array_length(s) > 3 THEN RETURN false; END IF;
  FOR e IN SELECT value FROM jsonb_array_elements(s) LOOP
    IF jsonb_typeof(e) <> 'object' THEN RETURN false; END IF;
    IF jsonb_typeof(e -> 'basis') IS DISTINCT FROM 'object'
       OR jsonb_typeof(e -> 'basis' -> 'metric') IS DISTINCT FROM 'string'
       OR btrim(e -> 'basis' ->> 'metric') = '' THEN
      RETURN false;
    END IF;
    IF jsonb_typeof(e -> 'text') IS DISTINCT FROM 'object' OR NOT (e -> 'text' ?| ARRAY['zh-CN', 'en', 'vi']) THEN RETURN false; END IF;
    FOR k IN SELECT jsonb_object_keys(e -> 'text') LOOP
      IF k NOT IN ('zh-CN', 'en', 'vi') OR jsonb_typeof(e -> 'text' -> k) <> 'string' OR btrim(e -> 'text' ->> k) = '' THEN
        RETURN false;
      END IF;
    END LOOP;
  END LOOP;
  RETURN true;
END $$;
COMMENT ON FUNCTION g4_suggestions_valid(jsonb) IS 'G4 约束用：周报建议最多三条，每条写明依据（basis.metric），文字按后台语言（zh-CN、en、vi）至少一种';

-- ---------------------------------------------------------------------
-- 1. weekly_report
-- ---------------------------------------------------------------------
CREATE TABLE weekly_report (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  week_start      date NOT NULL CHECK (extract(isodow FROM week_start) = 1),  -- 本期覆盖的那一周的周一（商户时区的日期）
  status          text NOT NULL DEFAULT 'GENERATING' CHECK (status IN ('GENERATING', 'READY', 'SENT', 'FAILED')),
  metrics         jsonb NOT NULL DEFAULT '{}',                       -- G4-01 访问、询盘、响应时效、热门产品、社媒表现：只有数字与编号
  todos           jsonb NOT NULL DEFAULT '[]',                       -- G4-02 未回复的询盘、将到期的证书、域名问题、待确认的事实、余额不足：只有类别、编号与数量
  suggestions     jsonb NOT NULL DEFAULT '[]',                       -- G4-03 最多三条建议，每条带依据
  workflow_run_id uuid,                                              -- 生成它的那次周报工作流
  generated_at    timestamptz,
  sent_at         timestamptz,                                       -- 通知中心发出邮件的时刻（A6-09）
  error           text CHECK (length(error) <= 2000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, week_start),                                    -- 幂等：工作流重跑不会生成第二份
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workflow_run_id) REFERENCES workflow_run (tenant_id, id) ON DELETE SET NULL (workflow_run_id),
  CONSTRAINT weekly_report_metrics_shape CHECK (jsonb_typeof(metrics) = 'object' AND length(metrics::text) <= 20000),
  CONSTRAINT weekly_report_todos_shape CHECK (jsonb_typeof(todos) = 'array' AND length(todos::text) <= 20000),
  CONSTRAINT weekly_report_suggestions_shape CHECK (g4_suggestions_valid(suggestions)),
  CONSTRAINT weekly_report_generated_shape CHECK (status NOT IN ('READY', 'SENT') OR generated_at IS NOT NULL),
  CONSTRAINT weekly_report_sent_shape CHECK ((status = 'SENT') = (sent_at IS NOT NULL)),
  CONSTRAINT weekly_report_failed_shape CHECK (status <> 'FAILED' OR error IS NOT NULL)
);
CREATE INDEX weekly_report_by_tenant ON weekly_report (tenant_id, week_start DESC);
CREATE TRIGGER weekly_report_touch BEFORE UPDATE ON weekly_report FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE weekly_report IS 'G4 经营周报：每个租户每周一份，后台留一份、邮件由通知中心发一份（G4-04）。内容与待办只存数字和编号，不存买家联系方式与正文；建议最多三条且每条写明依据（G4-03），文字按后台语言各一份（G4-05）。商户只读，周报工作流写入';
COMMENT ON COLUMN weekly_report.week_start IS '这份周报覆盖的那一周的周一（按商户时区算的日期）；每周一按商户时区生成并发送上一周的周报';
COMMENT ON COLUMN weekly_report.suggestions IS '数组，最多三条：{"basis": {"metric": "INQUIRIES", ...依据的数值与时间段}, "text": {"zh-CN": "...", "en": "..."}}。数据不够时少给或不给，不硬凑';
COMMENT ON COLUMN weekly_report.status IS 'GENERATING 生成中；READY 已生成、后台可看；SENT 邮件已发出；FAILED 生成失败（error 写原因）';

SELECT app_secure_tenant_table('weekly_report', 'SELECT');

-- ---------------------------------------------------------------------
-- 2. weekly_report_recipient
-- ---------------------------------------------------------------------
CREATE TABLE weekly_report_recipient (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL,                                          -- 另加的收件人：本租户的成员
  added_by   uuid NOT NULL REFERENCES user_account(id),              -- 谁加的
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id) ON DELETE CASCADE
);
COMMENT ON TABLE weekly_report_recipient IS 'G4 周报的另加收件人（G4-04）：只能是本租户的成员，成员被移除时一起删除；所有者恒为收件人，不在这里存。周报按每位收件人自己的后台语言发（G4-05）';

-- 商户可以看、可以加、可以删；加的时候必须署自己的名
SELECT app_secure_tenant_table('weekly_report_recipient', 'SELECT, INSERT, DELETE');
CREATE POLICY own_addition ON weekly_report_recipient AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (added_by = app_user_id());

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('weekly_report', 'TENANT', 'G4', false, false, '经营周报，每租户每周一份；商户只读，周报工作流写入'),
  ('weekly_report_recipient', 'TENANT', 'G4', false, false, '周报另加的收件人，只能是本租户成员；商户可加可删');
