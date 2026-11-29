-- =====================================================================
-- R-083/R-047/R-142 事件与审计收口（FRZ-04 整合）
-- =====================================================================

-- ---------- 1. 事件目录（来自 packages/core 的 EVENTS） ----------
CREATE OR REPLACE FUNCTION app_event_types() RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['tenant.created', 'tenant.status_changed', 'tenant.trust_level_changed', 'member.invited', 'member.joined', 'member.removed', 'member.role_changed', 'security.alert', 'kyb.submitted', 'kyb.decided', 'ai_eligibility.changed', 'cn_consent.signed', 'cn_consent.revoked', 'wallet.topped_up', 'wallet.low_balance', 'wallet.empty', 'wallet.restored', 'wallet.auto_topup_failed', 'budget.reached', 'usage.charged', 'refund_request.decided', 'source_file.uploaded', 'source_file.parsed', 'import.completed', 'fact.proposed', 'fact.confirmed', 'fact.rejected', 'fact.expired', 'certificate.expiring', 'product.changed', 'page.changed', 'site.qa_completed', 'site.published', 'site.publish_failed', 'site.rolled_back', 'site.suspended', 'domain.status_changed', 'inquiry.received', 'inquiry.unattended', 'inquiry.status_changed', 'inquiry.assigned', 'inquiry.reply_sent', 'quote.sent', 'quote.viewed', 'quote.accepted', 'quote.expired', 'payment_request.created', 'payment.succeeded', 'payment.failed', 'payment.refunded', 'payment.disputed', 'social.account_unhealthy', 'autopilot.granted', 'autopilot.revoked', 'autopilot.expired', 'automation.paused', 'automation.resumed', 'content_plan.upcoming', 'post.blocked', 'post.published', 'post.failed', 'post.cancelled', 'workflow.failed', 'ticket.replied', 'abuse.reported', 'support_access.requested']::text[]
$$;
REVOKE ALL ON FUNCTION app_event_types() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_event_types() TO app_user, app_platform, app_public;

-- ---------- 2. R-083 发送者核对 ----------
CREATE OR REPLACE FUNCTION trg_event_outbox_sender() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  platform_only text[] := ARRAY['kyb.decided', 'tenant.trust_level_changed', 'ai_eligibility.changed', 'tenant.created', 'tenant.status_changed', 'site.qa_completed', 'site.suspended'];
  buyer_only    text[] := ARRAY['quote.viewed'];
BEGIN
  IF NOT (NEW.type = ANY (app_event_types())) THEN
    RAISE EXCEPTION '事件 % 不在事件目录里（R-083）', NEW.type USING ERRCODE = '23514';
  END IF;
  IF current_user = 'app_user' THEN
    IF app_is_program_session() THEN
      IF NEW.type = ANY (platform_only) THEN
        RAISE EXCEPTION '平台判定类事件 % 只能由平台写（R-083）', NEW.type USING ERRCODE = '42501';
      END IF;
    ELSE
      IF NEW.type = ANY (platform_only) THEN
        RAISE EXCEPTION '平台判定类事件 % 只能由平台写（R-083）', NEW.type USING ERRCODE = '42501';
      END IF;
      IF NEW.type = ANY (buyer_only) THEN
        RAISE EXCEPTION '买家类事件 % 不能由商户角色写（R-083）', NEW.type USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS event_outbox_sender ON event_outbox;
CREATE TRIGGER event_outbox_sender BEFORE INSERT ON event_outbox
  FOR EACH ROW EXECUTE FUNCTION trg_event_outbox_sender();

-- ---------- 3. R-083 第 1 款：充值入账事件 ----------
CREATE OR REPLACE FUNCTION trg_topup_credit_events() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_restored boolean;
BEGIN
  IF NEW.status = 'CREDITED' AND OLD.status IS DISTINCT FROM 'CREDITED' THEN
    IF NOT EXISTS (SELECT 1 FROM event_outbox o WHERE o.tenant_id = NEW.tenant_id AND o.type = 'wallet.topped_up'
                    AND o.payload ->> 'topup_id' = NEW.id::text) THEN
      INSERT INTO event_outbox (tenant_id, type, occurred_at, actor_type, payload)
      VALUES (NEW.tenant_id, 'wallet.topped_up', now(), 'SYSTEM', jsonb_build_object('topup_id', NEW.id));
    END IF;
    v_restored := NOT EXISTS (SELECT 1 FROM wallet_ledger l WHERE l.tenant_id = NEW.tenant_id AND l.currency = NEW.currency AND l.topup_id IS DISTINCT FROM NEW.id)
                  AND NEW.amount_minor > 0;
    IF v_restored AND NOT EXISTS (SELECT 1 FROM event_outbox o WHERE o.tenant_id = NEW.tenant_id AND o.type = 'wallet.restored'
                                   AND o.payload ->> 'topup_id' = NEW.id::text) THEN
      INSERT INTO event_outbox (tenant_id, type, occurred_at, actor_type, payload)
      VALUES (NEW.tenant_id, 'wallet.restored', now(), 'SYSTEM', jsonb_build_object('topup_id', NEW.id));
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS topup_credit_events ON topup;
CREATE TRIGGER topup_credit_events AFTER UPDATE OF status ON topup
  FOR EACH ROW WHEN (NEW.status = 'CREDITED' AND OLD.status IS DISTINCT FROM 'CREDITED')
  EXECUTE FUNCTION trg_topup_credit_events();

-- ---------- 4. R-142：审计 request_id 取自会话 ----------
CREATE OR REPLACE FUNCTION trg_audit_log_request_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.request_id IS NULL THEN
    NEW.request_id := nullif(current_setting('app.request_id', true), '');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS audit_log_request_id ON audit_log;
CREATE TRIGGER audit_log_request_id BEFORE INSERT ON audit_log
  FOR EACH ROW EXECUTE FUNCTION trg_audit_log_request_id();

-- ---------- 5. R-047：运营台写入由库写审计 ----------
CREATE OR REPLACE FUNCTION trg_ops_write_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_action text;
  v_target uuid;
  v_tenant uuid;
  v_meta jsonb;
  v_cols text[];
BEGIN
  IF current_user <> 'app_platform' THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'feature_flag' THEN
    v_target := NULL; v_tenant := NULL;
    v_meta := jsonb_build_object('key', NEW.key);
  ELSIF TG_TABLE_NAME = 'abuse_report' THEN
    v_target := NEW.id; v_tenant := NULL;
    v_meta := jsonb_build_object('tenant_id', NEW.tenant_id);
  ELSE
    v_target := NEW.id; v_tenant := NEW.tenant_id;
    v_meta := '{}'::jsonb;
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_action := TG_TABLE_NAME || '.insert';
    IF TG_TABLE_NAME = 'ops_queue_item' THEN
      v_meta := v_meta || jsonb_build_object('status', to_jsonb(NEW) ->> 'status');
    END IF;
  ELSE
    IF TG_TABLE_NAME = 'ops_queue_item' AND (to_jsonb(NEW) ->> 'status') IS DISTINCT FROM (to_jsonb(OLD) ->> 'status') THEN
      v_action := TG_TABLE_NAME || '.status';
      v_meta := v_meta || jsonb_build_object('from', to_jsonb(OLD) ->> 'status', 'to', to_jsonb(NEW) ->> 'status');
    ELSE
      v_action := TG_TABLE_NAME || '.update';
      SELECT array_agg(a.attname ORDER BY a.attnum) INTO v_cols
        FROM pg_attribute a
       WHERE a.attrelid = TG_RELID AND a.attnum > 0 AND NOT a.attisdropped
         AND to_jsonb(NEW) ->> a.attname IS DISTINCT FROM to_jsonb(OLD) ->> a.attname;
      v_meta := v_meta || jsonb_build_object('changed', to_jsonb(coalesce(v_cols, ARRAY[]::text[])));
    END IF;
  END IF;
  INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata)
  VALUES (v_tenant, 'STAFF', app_staff_id(), v_action, TG_TABLE_NAME, v_target, app_access_reason(), v_meta);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS feature_flag_audit ON feature_flag;
CREATE TRIGGER feature_flag_audit AFTER INSERT OR UPDATE ON feature_flag
  FOR EACH ROW EXECUTE FUNCTION trg_ops_write_audit();
DROP TRIGGER IF EXISTS ops_queue_item_audit ON ops_queue_item;
CREATE TRIGGER ops_queue_item_audit AFTER INSERT OR UPDATE ON ops_queue_item
  FOR EACH ROW EXECUTE FUNCTION trg_ops_write_audit();
DROP TRIGGER IF EXISTS abuse_report_audit ON abuse_report;
CREATE TRIGGER abuse_report_audit AFTER INSERT OR UPDATE ON abuse_report
  FOR EACH ROW EXECUTE FUNCTION trg_ops_write_audit();

-- ---------- 6. R-142 第 1 款：员工操作理由 4–500 字 ----------
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT con.conname FROM pg_constraint con JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = ANY (con.conkey)
    WHERE con.conrelid = 'staff_action'::regclass AND con.contype = 'c' AND a.attname IN ('reason', 'revoke_reason')
      AND pg_get_constraintdef(con.oid) LIKE '%2000%'
  LOOP EXECUTE format('ALTER TABLE staff_action DROP CONSTRAINT %I', r.conname); END LOOP;
END $$;
ALTER TABLE staff_action
  ADD CONSTRAINT staff_action_reason_length CHECK (length(btrim(reason)) BETWEEN 4 AND 500),
  ADD CONSTRAINT staff_action_revoke_reason_length CHECK (revoke_reason IS NULL OR length(btrim(revoke_reason)) BETWEEN 4 AND 500);
