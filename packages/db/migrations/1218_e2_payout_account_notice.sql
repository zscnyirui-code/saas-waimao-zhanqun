-- =====================================================================
-- 1218_e2_payout_account_notice.sql
-- E2-08: when a receiving bank account is added (the 24 hour cooling period starts) and when it is turned on, every active
-- owner and admin is told, so that someone can act. One in-app notification and one queued e-mail per member, account and
-- event, written in the same transaction as the account: if the notice cannot be written, the account change fails.
-- Only the bank name, the currency and the last four characters leave the account row. A security notice: no quiet hours
-- and no preference switches it off.
-- =====================================================================
CREATE FUNCTION e2_notify_payout_account() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_event text := CASE TG_OP WHEN 'INSERT' THEN 'added' ELSE 'activated' END;
BEGIN
  WITH created AS (
    INSERT INTO notification (tenant_id, user_id, channel, template_key, payload, status, dedupe_key, event_type)
    SELECT m.tenant_id, m.user_id, 'IN_APP', 'security.alert',
           jsonb_build_object('kind', 'payout_account', 'event', v_event, 'bankName', NEW.bank_name,
                              'currency', NEW.currency, 'accountLast4', NEW.account_last4),
           'DELIVERED', 'payout_account.' || v_event || ':' || NEW.id, 'security.alert'
      FROM membership m
     WHERE m.tenant_id = NEW.tenant_id AND m.status = 'ACTIVE' AND m.role IN ('OWNER', 'ADMIN')
    ON CONFLICT (tenant_id, user_id, dedupe_key) DO NOTHING
    RETURNING id, tenant_id, user_id
  )
  INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key)
  SELECT c.tenant_id, c.id, 'EMAIL', c.id || ':EMAIL'
    FROM created c JOIN user_account u ON u.id = c.user_id AND u.email IS NOT NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER payout_account_notify_added AFTER INSERT ON payout_account
  FOR EACH ROW EXECUTE FUNCTION e2_notify_payout_account();
CREATE TRIGGER payout_account_notify_activated AFTER UPDATE OF status ON payout_account
  FOR EACH ROW WHEN (OLD.status <> 'ACTIVE' AND NEW.status = 'ACTIVE') EXECUTE FUNCTION e2_notify_payout_account();

-- A member's session may not write another member's delivery row. These two let the server hand the queued e-mails of one
-- account of its own workspace to the mail provider once, and store the answer (as 1211 does for inquiry mails).
CREATE FUNCTION e2_claim_payout_mails(p_account uuid, p_event text, p_provider text)
RETURNS TABLE (delivery_id uuid, to_email text, locale text)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH claimed AS (
    UPDATE notification_delivery d SET provider = p_provider, attempts = 1
      FROM notification n
      JOIN user_account u ON u.id = n.user_id
     WHERE n.tenant_id = app_tenant_id() AND n.dedupe_key = 'payout_account.' || p_event || ':' || p_account
       AND d.tenant_id = n.tenant_id AND d.notification_id = n.id AND d.channel = 'EMAIL' AND d.status = 'QUEUED' AND d.provider IS NULL
       AND NOT EXISTS (SELECT 1 FROM suppression_list s WHERE s.tenant_id = n.tenant_id AND s.email = lower(u.email))
    RETURNING d.id, n.user_id
  )
  SELECT c.id, u.email::text, u.preferred_locale FROM claimed c JOIN user_account u ON u.id = c.user_id
$$;

CREATE FUNCTION e2_record_payout_mail(p_id uuid, p_provider_message_id text, p_failure text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE notification_delivery d
     SET status = CASE WHEN p_failure IS NULL THEN 'SENT' ELSE 'FAILED' END,
         provider_message_id = p_provider_message_id,
         error_code = CASE WHEN p_failure IS NOT NULL THEN 'send_failed' END,
         error = left(p_failure, 500)
    FROM notification n
   WHERE d.tenant_id = app_tenant_id() AND d.id = p_id AND d.status = 'QUEUED' AND d.provider IS NOT NULL
     AND n.tenant_id = d.tenant_id AND n.id = d.notification_id AND n.dedupe_key LIKE 'payout\_account.%'
$$;

REVOKE ALL ON FUNCTION e2_notify_payout_account(), e2_claim_payout_mails(uuid, text, text), e2_record_payout_mail(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION e2_claim_payout_mails(uuid, text, text), e2_record_payout_mail(uuid, text, text) TO app_user;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION e2_notify_payout_account() OWNER TO app_platform;
ALTER FUNCTION e2_claim_payout_mails(uuid, text, text) OWNER TO app_platform;
ALTER FUNCTION e2_record_payout_mail(uuid, text, text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
