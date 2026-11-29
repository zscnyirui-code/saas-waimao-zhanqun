
-- =====================================================================
-- 0960_identity_and_tombstone.sql · 系统员工账号与身份收口（R-035、R-053、R-058、R-044、R-048）
--   本文件先落地 R-035 的系统员工账号、app_is_system_staff() 与“系统账号不能建会话”；
--   R-058 注销匿名化、R-044 第二人复核排除系统账号、R-048 KYB 读取闸、R-053 租户墓碑的其余部分在同一迁移里补齐。
-- =====================================================================

-- ---------- 1. 系统员工账号（接口约定：编号固定 00000000-0000-4000-8000-000000000000） ----------
CREATE UNIQUE INDEX staff_account_single_system_uq ON staff_account (is_system) WHERE is_system;

SET LOCAL ROLE app_platform;
INSERT INTO user_account (id, email, display_name, email_verified_at)
VALUES ('00000000-0000-4000-8000-000000000000', 'system@platform.example', '系统账号（平台程序）', now())
ON CONFLICT (id) DO NOTHING;
INSERT INTO staff_account (user_id, role, is_system)
VALUES ('00000000-0000-4000-8000-000000000000', 'PLATFORM_ADMIN', true)
ON CONFLICT (user_id) DO UPDATE SET is_system = true, role = 'PLATFORM_ADMIN';
RESET ROLE;

-- ---------- 2. app_is_system_staff()：只认 app_platform + 系统账号 + 非运营台登录 ----------
CREATE OR REPLACE FUNCTION app_is_system_staff() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT current_user = 'app_platform'
     AND session_user <> 'app_login_ops'
     AND coalesce(app_staff_id() = '00000000-0000-4000-8000-000000000000'::uuid, false)
$$;
COMMENT ON FUNCTION app_is_system_staff() IS 'R-035 ④ 平台程序会话：app_platform + 系统员工账号 + 不是运营台登录身份';

-- ---------- 3. 系统员工账号不能建立会话（触发器拒绝，SQLSTATE 42501） ----------
CREATE OR REPLACE FUNCTION trg_session_forbid_system_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.user_id = '00000000-0000-4000-8000-000000000000'::uuid THEN
    RAISE EXCEPTION '系统员工账号不能建立会话' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS session_forbid_system_account ON session;
CREATE TRIGGER session_forbid_system_account BEFORE INSERT ON session
  FOR EACH ROW EXECUTE FUNCTION trg_session_forbid_system_account();

COMMENT ON TABLE staff_account IS 'I1 平台员工（运营台账号）。商户不可见；is_system 的系统账号是平台程序会话（0960）';


-- ---------- 4. 判定函数收口（R-035、R-038、R-059、R-082）：完整库上直接引用表，不再 to_regclass/to_jsonb 兼容 ----------
CREATE OR REPLACE FUNCTION app_member_role(tenant uuid, usr uuid) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT m.role FROM membership m
   WHERE m.tenant_id = tenant AND m.user_id = usr AND m.status = 'ACTIVE'
$$;

CREATE OR REPLACE FUNCTION app_member_can(tenant uuid, perm text, mode text DEFAULT 'write') RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
DECLARE
  uid uuid := app_user_id();
  r text;
  mark text;
BEGIN
  IF mode IS NULL OR mode NOT IN ('read', 'write') THEN
    RAISE EXCEPTION 'app_member_can: mode 只能是 read 或 write，收到 %', mode USING ERRCODE = '22023';
  END IF;
  r := app_member_role(tenant, uid);
  IF r IS NULL THEN RETURN false; END IF;
  mark := app_permission_marks(perm)->>r;
  IF mark = 'W' THEN RETURN true; END IF;
  IF mark = 'R' THEN RETURN mode = 'read'; END IF;
  IF mark = 'G' THEN
    RETURN EXISTS (
      SELECT 1 FROM role_grant g JOIN membership m ON m.id = g.membership_id
       WHERE g.tenant_id = tenant AND m.tenant_id = tenant AND m.user_id = uid
         AND g.permission = perm AND g.revoked_at IS NULL);
  END IF;
  RETURN false;
END $$;

CREATE OR REPLACE FUNCTION app_initiator() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.initiator', true), '')
$$;

CREATE OR REPLACE FUNCTION app_utc_date(ts timestamptz) RETURNS date LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT (ts AT TIME ZONE 'UTC')::date
$$;

CREATE OR REPLACE FUNCTION app_tenant_today(tenant uuid) RETURNS date LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT (now() AT TIME ZONE t.time_zone)::date FROM tenant t WHERE t.id = tenant),
    (now() AT TIME ZONE 'UTC')::date)
$$;

CREATE OR REPLACE FUNCTION app_task_key_ok(key text) RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$', false)
$$;

REVOKE ALL ON FUNCTION app_member_role(uuid, uuid), app_member_can(uuid, text, text), app_initiator(),
  app_utc_date(timestamptz), app_tenant_today(uuid), app_task_key_ok(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_member_role(uuid, uuid), app_member_can(uuid, text, text), app_initiator(),
  app_utc_date(timestamptz), app_tenant_today(uuid), app_task_key_ok(text)
  TO app_user, app_platform;


-- ---------- 5. R-038 第 3 款：通知只能发给本租户 ACTIVE 成员 ----------
CREATE OR REPLACE FUNCTION trg_notification_recipient_active() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.user_id IS NULL THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM membership m
                  WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.user_id AND m.status = 'ACTIVE') THEN
    IF NEW.tenant_id IS DISTINCT FROM app_tenant_id() THEN
      RAISE EXCEPTION '写不进别的租户的通知绑定' USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION '通知只能发给本租户在任成员' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS notification_recipient_active ON notification;
CREATE TRIGGER notification_recipient_active BEFORE INSERT ON notification
  FOR EACH ROW EXECUTE FUNCTION trg_notification_recipient_active();

-- ---------- 6. R-058 账号注销：原地匿名化 ----------
ALTER TABLE user_account ADD COLUMN erased_at timestamptz;
DO $$
DECLARE c text; n int := 0;
BEGIN
  FOR c IN SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'user_account'::regclass AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%email IS NOT NULL%' AND pg_get_constraintdef(con.oid) LIKE '%phone IS NOT NULL%'
      AND pg_get_constraintdef(con.oid) NOT LIKE '%email_verified_at%'
  LOOP EXECUTE format('ALTER TABLE user_account DROP CONSTRAINT %I', c); n := n + 1; END LOOP;
  IF n <> 1 THEN RAISE EXCEPTION 'user_account 上 email/phone 的 CHECK 数量异常：%', n; END IF;
END $$;
ALTER TABLE user_account ADD CONSTRAINT user_account_contact_or_erased
  CHECK (email IS NOT NULL OR phone IS NOT NULL OR erased_at IS NOT NULL);
CREATE OR REPLACE FUNCTION trg_user_account_erase_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.erased_at IS NOT NULL AND NEW.erased_at IS NULL THEN
    RAISE EXCEPTION '已注销账号的 erased_at 不能清除' USING ERRCODE = '23514';
  END IF;
  IF NEW.erased_at IS NOT NULL AND NEW.id = '00000000-0000-4000-8000-000000000000'::uuid THEN
    RAISE EXCEPTION '系统账号不能注销' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS user_account_erase_guard ON user_account;
CREATE TRIGGER user_account_erase_guard BEFORE UPDATE ON user_account
  FOR EACH ROW EXECUTE FUNCTION trg_user_account_erase_guard();

-- ---------- 7. R-044 第 4 款：第二人复核排除系统账号 ----------
CREATE OR REPLACE FUNCTION trg_staff_action_review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'EFFECTIVE' AND OLD.status IS DISTINCT FROM 'EFFECTIVE'
     AND NEW.reviewed_by = '00000000-0000-4000-8000-000000000000'::uuid THEN
    RAISE EXCEPTION '系统账号不能作为第二人复核' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS staff_action_review_guard ON staff_action;
CREATE TRIGGER staff_action_review_guard BEFORE UPDATE ON staff_action
  FOR EACH ROW EXECUTE FUNCTION trg_staff_action_review_guard();

-- ---------- 8. R-048 企业验证资料的平台读取闸 ----------
CREATE OR REPLACE FUNCTION app_kyb_read_allowed(p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT app_is_system_staff() OR EXISTS (
    SELECT 1 FROM staff_action a
     WHERE a.id = nullif(current_setting('app.staff_action_id', true), '')::uuid
       AND a.status = 'EFFECTIVE'
       AND a.action_type = 'KYB_DOCUMENT_VIEW'
       AND a.tenant_id = p_tenant)
$$;
DROP POLICY IF EXISTS kyb_read_gate ON kyb_document;
CREATE POLICY kyb_read_gate ON kyb_document AS RESTRICTIVE FOR SELECT TO app_platform
  USING (app_kyb_read_allowed(tenant_id));
DROP POLICY IF EXISTS kyb_read_gate ON beneficial_owner;
CREATE POLICY kyb_read_gate ON beneficial_owner AS RESTRICTIVE FOR SELECT TO app_platform
  USING (app_kyb_read_allowed(tenant_id));

-- ---------- 9. R-053 租户下线留墓碑 ----------
CREATE OR REPLACE FUNCTION trg_tenant_tombstone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'CLOSED' AND OLD.status IS DISTINCT FROM 'CLOSED' AND NEW.closed_at IS NULL THEN
    NEW.closed_at := now();
  END IF;
  IF NEW.purged_at IS NOT NULL AND OLD.purged_at IS NULL THEN
    IF NEW.status IS DISTINCT FROM 'CLOSED' OR NEW.closed_at IS NULL OR NEW.closed_at > now() - interval '90 days' THEN
      RAISE EXCEPTION '只有下线满 90 天的租户才能记 purged_at' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF OLD.purged_at IS NOT NULL THEN
    IF NEW.status IS DISTINCT FROM 'CLOSED' THEN
      RAISE EXCEPTION '已清理的租户不能重新启用' USING ERRCODE = '23514';
    END IF;
    IF NEW.slug IS DISTINCT FROM OLD.slug OR NEW.legal_name IS DISTINCT FROM OLD.legal_name THEN
      RAISE EXCEPTION '已清理租户的 slug 与法定名称保留不改' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS tenant_tombstone ON tenant;
CREATE TRIGGER tenant_tombstone BEFORE UPDATE ON tenant
  FOR EACH ROW EXECUTE FUNCTION trg_tenant_tombstone();

-- ---------- 10. R-054 保留期清理通道（audit_log / event_outbox / analytics_event） ----------
-- 只增不改仍然成立：只放行 app_retention 的 DELETE（带下限策略），UPDATE 一律拒绝
DROP TRIGGER IF EXISTS audit_log_append_only ON audit_log;
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete_retention();
DROP TRIGGER IF EXISTS event_outbox_append_only ON event_outbox;
CREATE TRIGGER event_outbox_append_only BEFORE UPDATE OR DELETE ON event_outbox
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete_retention();
DROP TRIGGER IF EXISTS analytics_event_append_only ON analytics_event;
CREATE TRIGGER analytics_event_append_only BEFORE UPDATE OR DELETE ON analytics_event
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete_retention();
GRANT SELECT, DELETE ON audit_log, event_outbox, analytics_event TO app_retention;
GRANT SELECT, DELETE ON event_delivery TO app_retention;
GRANT SELECT (id, closed_at, purged_at) ON tenant TO app_retention;
-- event_outbox：投递状态反规范化到 delivered_at（保留期策略只查本表，避免策略间递归）
ALTER TABLE event_outbox ADD COLUMN delivered_at timestamptz;
-- delivered_at 列保留但不再维护（发件箱只增不改；保留期按 event_delivery 状态判断）
DROP POLICY IF EXISTS retention_outbox_select ON event_outbox;
CREATE POLICY retention_outbox_select ON event_outbox FOR SELECT TO app_retention
  USING (occurred_at < now() - interval '90 days'
         AND EXISTS (SELECT 1 FROM event_delivery d WHERE d.event_id = event_outbox.id AND d.status = 'DELIVERED'));
DROP POLICY IF EXISTS retention_outbox_delete ON event_outbox;
CREATE POLICY retention_outbox_delete ON event_outbox FOR DELETE TO app_retention
  USING (occurred_at < now() - interval '90 days'
         AND EXISTS (SELECT 1 FROM event_delivery d WHERE d.event_id = event_outbox.id AND d.status = 'DELIVERED'));
DROP POLICY IF EXISTS retention_tenant_read ON tenant;
CREATE POLICY retention_tenant_read ON tenant FOR SELECT TO app_retention USING (true);
DROP POLICY IF EXISTS retention_audit_select ON audit_log;
CREATE POLICY retention_audit_select ON audit_log FOR SELECT TO app_retention
  USING (created_at < now() - interval '24 months');
DROP POLICY IF EXISTS retention_audit_delete ON audit_log;
CREATE POLICY retention_audit_delete ON audit_log FOR DELETE TO app_retention
  USING (created_at < now() - interval '24 months');
DROP POLICY IF EXISTS retention_analytics_select ON analytics_event;
CREATE POLICY retention_analytics_select ON analytics_event FOR SELECT TO app_retention
  USING (EXISTS (SELECT 1 FROM tenant t WHERE t.id = analytics_event.tenant_id AND t.closed_at < now() - interval '90 days'));
DROP POLICY IF EXISTS retention_analytics_delete ON analytics_event;
CREATE POLICY retention_analytics_delete ON analytics_event FOR DELETE TO app_retention
  USING (EXISTS (SELECT 1 FROM tenant t WHERE t.id = analytics_event.tenant_id AND t.closed_at < now() - interval '90 days'));

DROP POLICY IF EXISTS retention_delivery_select ON event_delivery;
CREATE POLICY retention_delivery_select ON event_delivery FOR SELECT TO app_retention
  USING (delivered_at IS NOT NULL);
DROP POLICY IF EXISTS retention_delivery_delete ON event_delivery;
CREATE POLICY retention_delivery_delete ON event_delivery FOR DELETE TO app_retention
  USING (delivered_at IS NOT NULL);

-- ---------- 11. R-055 保留期类别与下限 ----------
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT con.conname, con.conrelid::regclass AS tbl FROM pg_constraint con
    WHERE con.conrelid IN ('retention_policy'::regclass, 'deletion_record'::regclass) AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%SPAM_INQUIRY%'
  LOOP EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname); END LOOP;
END $$;
ALTER TABLE retention_policy ADD CONSTRAINT retention_policy_category_check CHECK (data_category IN (
  'SPAM_INQUIRY', 'INQUIRY_AND_CONTACT', 'INQUIRY_ATTACHMENT', 'SOURCE_FILE', 'KYB_DOCUMENT',
  'PAYMENT_RECORD', 'WALLET_RECORD', 'AUDIT_LOG', 'ANALYTICS_EVENT', 'MODEL_CALL', 'CHAT_MESSAGE', 'TERMINATED_TENANT',
  'DOMAIN_EVENT', 'NOTIFICATION', 'ASSISTANT_MESSAGE', 'SOCIAL_PUBLISH_EVIDENCE', 'ABUSE_REPORT_PII',
  'OFFICIAL_REQUEST', 'DATA_SUBJECT_REQUEST', 'SOCIAL_ACCOUNT_PII', 'AI_EDIT_REQUEST', 'PAGE_VERSION', 'SUPPRESSION_LIST'));
ALTER TABLE deletion_record ADD CONSTRAINT deletion_record_category_check CHECK (data_category IN (
  'SPAM_INQUIRY', 'INQUIRY_AND_CONTACT', 'INQUIRY_ATTACHMENT', 'SOURCE_FILE', 'KYB_DOCUMENT',
  'PAYMENT_RECORD', 'WALLET_RECORD', 'AUDIT_LOG', 'ANALYTICS_EVENT', 'MODEL_CALL', 'CHAT_MESSAGE', 'TERMINATED_TENANT',
  'DOMAIN_EVENT', 'NOTIFICATION', 'ASSISTANT_MESSAGE', 'SOCIAL_PUBLISH_EVIDENCE', 'ABUSE_REPORT_PII',
  'OFFICIAL_REQUEST', 'DATA_SUBJECT_REQUEST', 'SOCIAL_ACCOUNT_PII', 'AI_EDIT_REQUEST', 'PAGE_VERSION', 'SUPPRESSION_LIST'));
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'retention_policy'::regclass AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%CREATED_AT%' AND pg_get_constraintdef(con.oid) LIKE '%TENANT_LIFETIME%'
  LOOP EXECUTE format('ALTER TABLE retention_policy DROP CONSTRAINT %I', c); END LOOP;
END $$;
ALTER TABLE retention_policy ADD CONSTRAINT retention_policy_anchor_check CHECK (anchor IN (
  'CREATED_AT', 'LAST_ACTIVITY', 'PARENT_RECORD', 'TENANT_LIFETIME', 'RELATIONSHIP_END', 'TENANT_OFFBOARDED', 'RECORD_CLOSED'));
SET LOCAL ROLE app_platform;
UPDATE retention_policy SET anchor = 'LAST_ACTIVITY' WHERE data_category = 'SPAM_INQUIRY' AND country IS NULL AND anchor = 'CREATED_AT';
INSERT INTO retention_policy (data_category, retention, anchor, is_minimum, merchant_adjustable)
SELECT v.category, v.retention, v.anchor, v.is_minimum, v.adjustable
  FROM (VALUES
    ('DOMAIN_EVENT', interval '90 days', 'CREATED_AT', false, 'NO'),
    ('NOTIFICATION', interval '13 months', 'CREATED_AT', false, 'NO'),
    ('ASSISTANT_MESSAGE', interval '30 days', 'CREATED_AT', false, 'NO'),
    ('SOCIAL_PUBLISH_EVIDENCE', interval '24 months', 'CREATED_AT', true, 'NO'),
    ('ABUSE_REPORT_PII', interval '24 months', 'RECORD_CLOSED', false, 'NO'),
    ('OFFICIAL_REQUEST', interval '7 years', 'RECORD_CLOSED', true, 'NO'),
    ('DATA_SUBJECT_REQUEST', interval '24 months', 'RECORD_CLOSED', false, 'NO'),
    ('SOCIAL_ACCOUNT_PII', interval '90 days', 'CREATED_AT', false, 'NO'),
    ('AI_EDIT_REQUEST', interval '13 months', 'CREATED_AT', false, 'NO'),
    ('PAGE_VERSION', NULL, 'PARENT_RECORD', false, 'NO'),
    ('SUPPRESSION_LIST', NULL, 'TENANT_LIFETIME', false, 'NO')
  ) AS v(category, retention, anchor, is_minimum, adjustable)
 WHERE NOT EXISTS (SELECT 1 FROM retention_policy p WHERE p.data_category = v.category AND p.country IS NULL);
RESET ROLE;
ALTER TABLE retention_policy ADD CONSTRAINT retention_policy_minimums CHECK (CASE
  WHEN retention IS NULL THEN true
  WHEN data_category IN ('AUDIT_LOG') THEN retention >= interval '24 months'
  WHEN data_category IN ('PAYMENT_RECORD', 'WALLET_RECORD', 'OFFICIAL_REQUEST') THEN retention >= interval '7 years'
  WHEN data_category IN ('SOCIAL_PUBLISH_EVIDENCE') THEN retention >= interval '24 months'
  ELSE true END);

-- ---------- 12. R-056 询盘清理日期只由触发器与平台程序写 ----------
CREATE OR REPLACE FUNCTION trg_inquiry_purge_date() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user <> 'app_platform' THEN
      NEW.pii_purge_after := current_date + 365;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.pii_purge_after IS DISTINCT FROM OLD.pii_purge_after AND NOT app_is_system_staff()
     AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION '询盘的清理日期只能由平台程序重算' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS inquiry_purge_date ON inquiry;
CREATE TRIGGER inquiry_purge_date BEFORE INSERT OR UPDATE ON inquiry
  FOR EACH ROW EXECUTE FUNCTION trg_inquiry_purge_date();

-- ---------- 13. R-057 商户对不再发送名单没有 UPDATE ----------
REVOKE UPDATE ON suppression_list FROM app_user;

GRANT EXECUTE ON FUNCTION app_site_locales() TO app_platform, app_retention;
