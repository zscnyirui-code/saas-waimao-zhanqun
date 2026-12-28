-- A5-06: staff can refuse a bank transfer that is waiting (wrong slip, money never arrived). The row goes PENDING → FAILED,
-- from which the 0151 guard allows no credit. The staff member's own reason stays in the platform audit log; this column is
-- the only thing about it the merchant reads. topup keeps its row level security and grants; the merchant cannot UPDATE it.
ALTER TABLE topup ADD COLUMN refusal_note text CHECK (length(btrim(refusal_note)) BETWEEN 1 AND 500);
ALTER TABLE topup ADD CONSTRAINT topup_refusal_note_only_when_failed CHECK (refusal_note IS NULL OR (status = 'FAILED' AND method = 'MANUAL'));
-- a merchant inserts a topup as PENDING, so the constraint above also keeps them from writing this note
COMMENT ON COLUMN topup.refusal_note IS '运营拒绝一笔待核对的银行转账时写给商户看的说明；员工的内部原因只记在平台审计里';

-- The event list of 0970 with the new type, as packages/core has it
CREATE OR REPLACE FUNCTION app_event_types() RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['tenant.created', 'tenant.status_changed', 'tenant.trust_level_changed', 'member.invited', 'member.joined', 'member.removed', 'member.role_changed', 'security.alert', 'kyb.submitted', 'kyb.decided', 'ai_eligibility.changed', 'cn_consent.signed', 'cn_consent.revoked', 'wallet.topped_up', 'wallet.topup_refused', 'wallet.low_balance', 'wallet.empty', 'wallet.restored', 'wallet.auto_topup_failed', 'budget.reached', 'usage.charged', 'refund_request.decided', 'source_file.uploaded', 'source_file.parsed', 'import.completed', 'fact.proposed', 'fact.confirmed', 'fact.rejected', 'fact.expired', 'certificate.expiring', 'product.changed', 'page.changed', 'site.qa_completed', 'site.published', 'site.publish_failed', 'site.rolled_back', 'site.suspended', 'domain.status_changed', 'inquiry.received', 'inquiry.unattended', 'inquiry.status_changed', 'inquiry.assigned', 'inquiry.reply_sent', 'quote.sent', 'quote.viewed', 'quote.accepted', 'quote.expired', 'payment_request.created', 'payment.succeeded', 'payment.failed', 'payment.refunded', 'payment.disputed', 'social.account_unhealthy', 'autopilot.granted', 'autopilot.revoked', 'autopilot.expired', 'automation.paused', 'automation.resumed', 'content_plan.upcoming', 'post.blocked', 'post.published', 'post.failed', 'post.cancelled', 'workflow.failed', 'ticket.replied', 'abuse.reported', 'support_access.requested']::text[]
$$;

-- A6-03: told once in the app to those who manage the wallet, as a credited top-up is; only the note written for them
CREATE FUNCTION a6_on_topup_refused() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM a6_emit(NEW.tenant_id, 'wallet.topup_refused', 'wallet.topup_refused:' || NEW.id,
                  jsonb_build_object('topup_id', NEW.id, 'currency', NEW.currency, 'amount_minor', NEW.amount_minor, 'note', NEW.refusal_note),
                  ARRAY['wallet.manage']);
  RETURN NULL;
END $$;
CREATE TRIGGER topup_notify_refused AFTER UPDATE OF status ON topup
  FOR EACH ROW WHEN (OLD.status = 'PENDING' AND NEW.status = 'FAILED' AND NEW.refusal_note IS NOT NULL) EXECUTE FUNCTION a6_on_topup_refused();
REVOKE ALL ON FUNCTION a6_on_topup_refused() FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a6_on_topup_refused() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
