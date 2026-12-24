-- =====================================================================
-- 1175_track5_d6_f7_shows_and_outreach.sql · Track 5 (D6-01..04 & F7-01..04)
-- 1. D6-01/D6-02: trade_show_event 增加专属展位落地页绑定 booth_page_id、站点同步时间戳 synced_to_site_at 与展期顺序约束；
-- 2. D6-04: 新增 trade_show_followup_task 按展会生成会后跟进清单、截止日期与优先级提醒；
-- 3. F7-01: 新增 outreach_declared_contact 商户自有名单导入与来源声明表（禁止抓取与买卖名单）；
-- 4. F7-03: outreach_sequence 增加发信域预热阶段、样本数、退信/投诉/退订计数与自动熔断暂停原因，并提供租户级退订/退信/投诉抑制写入 RPC。
-- =====================================================================

-- 1. D6-01 / D6-02: 展会记录绑定专属落地页与站点区块同步状态
ALTER TABLE trade_show_event
  ADD COLUMN IF NOT EXISTS booth_page_id     uuid,
  ADD COLUMN IF NOT EXISTS synced_to_site_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'trade_show_event'::regclass
       AND conname = 'trade_show_event_dates_order_check'
  ) THEN
    ALTER TABLE trade_show_event
      ADD CONSTRAINT trade_show_event_dates_order_check
      CHECK (ends_on >= starts_on);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'trade_show_event'::regclass
       AND conname = 'trade_show_event_booth_page_fk'
  ) THEN
    ALTER TABLE trade_show_event
      ADD CONSTRAINT trade_show_event_booth_page_fk
      FOREIGN KEY (tenant_id, booth_page_id) REFERENCES page (tenant_id, id) ON DELETE SET NULL (booth_page_id);
  END IF;
END $$;

-- 2. D6-04: 会后跟进清单与提醒任务表
CREATE TABLE trade_show_followup_task (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  show_id       uuid NOT NULL,
  lead_id       uuid NOT NULL,
  due_on        date NOT NULL,
  priority      text NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('HIGH', 'NORMAL')),
  reminder_note text NOT NULL CHECK (btrim(reminder_note) <> '' AND length(reminder_note) <= 1000),
  status        text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'COMPLETED')),
  completed_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, lead_id),
  FOREIGN KEY (tenant_id, show_id) REFERENCES trade_show_event (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, lead_id) REFERENCES trade_show_lead (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX trade_show_followup_by_show ON trade_show_followup_task (tenant_id, show_id, status, due_on);
SELECT app_secure_tenant_table('trade_show_followup_task');

-- 3. F7-01: 商户声明来源的自有联系人名单（只支持商户自有来源声明，拒绝抓取/购买第三方名单）
CREATE TABLE outreach_declared_contact (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  buyer_email_norm text NOT NULL CHECK (
    buyer_email_norm = lower(btrim(buyer_email_norm))
    AND length(buyer_email_norm) <= 320
    AND buyer_email_norm ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
  ),
  buyer_name       text NOT NULL CHECK (btrim(buyer_name) <> '' AND length(buyer_name) <= 200),
  buyer_company    text CHECK (buyer_company IS NULL OR length(buyer_company) <= 300),
  buyer_country    char(2) NOT NULL CHECK (buyer_country ~ '^[A-Z]{2}$'),
  country_verified boolean NOT NULL DEFAULT true,
  explicit_opt_in  boolean NOT NULL DEFAULT false,
  declared_source  text NOT NULL CHECK (declared_source IN ('OWN_TRADE_SHOW_LIST', 'OWN_PAST_CUSTOMERS', 'OWN_WEBSITE_SUBSCRIBERS')),
  source_statement text NOT NULL CHECK (length(btrim(source_statement)) >= 5 AND length(source_statement) <= 1000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, buyer_email_norm)
);
CREATE INDEX outreach_declared_contact_by_source ON outreach_declared_contact (tenant_id, declared_source);
SELECT app_secure_tenant_table('outreach_declared_contact');

-- 4. F7-03: 发信域预热限速、退订、退信与投诉保护字段
ALTER TABLE outreach_sequence
  ADD COLUMN IF NOT EXISTS warmup_stage             int NOT NULL DEFAULT 1 CHECK (warmup_stage BETWEEN 1 AND 4),
  ADD COLUMN IF NOT EXISTS sent_sample_count        int NOT NULL DEFAULT 0 CHECK (sent_sample_count >= 0),
  ADD COLUMN IF NOT EXISTS bounce_count             int NOT NULL DEFAULT 0 CHECK (bounce_count >= 0),
  ADD COLUMN IF NOT EXISTS complaint_count          int NOT NULL DEFAULT 0 CHECK (complaint_count >= 0),
  ADD COLUMN IF NOT EXISTS unsubscribed_count       int NOT NULL DEFAULT 0 CHECK (unsubscribed_count >= 0),
  ADD COLUMN IF NOT EXISTS protection_paused_reason text;

-- 5. F7-03: 租户级退订 / 硬退信 / 投诉抑制名单安全写入函数（严格限定当前会话租户与非 VIEWER 活跃成员）
CREATE OR REPLACE FUNCTION f7_record_suppression_signal(
  p_email  text,
  p_reason text,
  p_note   text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_user   uuid := app_user_id();
  v_email  text := lower(btrim(coalesce(p_email, '')));
  v_note   text := NULLIF(left(btrim(coalesce(p_note, '')), 500), '');
  v_added  boolean := false;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'f7_record_suppression_signal requires an authenticated tenant member session' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM membership m
     WHERE m.tenant_id = v_tenant
       AND m.user_id = v_user
       AND m.status = 'ACTIVE'
       AND m.role <> 'VIEWER'
  ) THEN
    RAISE EXCEPTION 'active non-viewer membership required to record suppression signal' USING ERRCODE = '42501';
  END IF;

  IF p_reason IS NULL OR p_reason NOT IN ('UNSUBSCRIBE', 'HARD_BOUNCE', 'COMPLAINT') THEN
    RAISE EXCEPTION 'invalid suppression reason: %', coalesce(p_reason, '<null>') USING ERRCODE = '22023';
  END IF;

  IF length(v_email) > 320 OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+$' THEN
    RAISE EXCEPTION 'invalid suppression email: %', v_email USING ERRCODE = '22023';
  END IF;

  INSERT INTO suppression_list (tenant_id, email, reason, note, created_by)
  VALUES (v_tenant, v_email, p_reason, v_note, v_user)
  ON CONFLICT (tenant_id, email) DO NOTHING
  RETURNING true INTO v_added;

  RETURN coalesce(v_added, false);
END $$;

COMMENT ON FUNCTION f7_record_suppression_signal(text, text, text) IS
  'F7-03: 在当前活跃非只读成员会话内记录退订（UNSUBSCRIBE）、硬退信（HARD_BOUNCE）或投诉（COMPLAINT）进 suppression_list';

REVOKE ALL ON FUNCTION f7_record_suppression_signal(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION f7_record_suppression_signal(text, text, text) TO app_user;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION f7_record_suppression_signal(text, text, text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;

-- 6. 登记新表至 table_registry
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('trade_show_followup_task', 'TENANT', 'D6', false, false, 'D6-04 展会会后按展会生成的跟进清单、截止日与提醒任务'),
  ('outreach_declared_contact', 'TENANT', 'F7', false, false, 'F7-01 商户声明合法来源的自有名单联系人（禁抓取/禁买名单）');
