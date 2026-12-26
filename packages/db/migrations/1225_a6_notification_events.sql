-- A6-03 / A6-04: the other catalogue events whose cause exists, and one place that applies each member's choices:
-- channel (in-app is always written), quiet hours (the e-mail waits) and daily digest (the e-mail waits for 08:00 local).
-- E-mails nobody has handed to the provider yet are sent by the hourly job (apps/admin/src/server/notification-sweep.ts)
-- once due; it records the outcome.
-- The moment this migration ran. The hourly job only looks at what happened after it, so switching it on does not
-- announce old inquiries or decisions, nor mail notifications that were written before.
DO $$ BEGIN
  EXECUTE format('CREATE FUNCTION a6_activated_at() RETURNS timestamptz LANGUAGE sql IMMUTABLE AS %L',
                 format('SELECT %L::timestamptz', now()));
END $$;

ALTER TABLE notification_delivery ADD COLUMN digest boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN notification_delivery.digest IS 'A6-04/09 held for the member''s daily digest: sent together with the others, not on its own';

-- The e-mail delivery of one stored notification, according to its owner's preferences. Safe to repeat.
CREATE FUNCTION a6_queue_mail(p_notification uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, digest, not_before)
  SELECT n.tenant_id, n.id, 'EMAIL', n.id || ':EMAIL', p.digest,
         -- the digest goes at the next 08:00; anything falling inside quiet hours waits until they end
         (SELECT CASE WHEN q.s IS NULL OR NOT (CASE WHEN q.s < q.e THEN m.minute >= q.s AND m.minute < q.e ELSE m.minute >= q.s OR m.minute < q.e END)
                      THEN t.at
                      ELSE ((m.local::date + CASE WHEN m.minute >= q.e THEN 1 ELSE 0 END) + make_interval(mins => q.e)) AT TIME ZONE z.zone END
            FROM (SELECT CASE WHEN NOT p.digest THEN now()
                              ELSE (((now() AT TIME ZONE z.zone) - interval '8 hours')::date + 1 + time '08:00') AT TIME ZONE z.zone END AS at) t
           CROSS JOIN LATERAL (SELECT t.at AT TIME ZONE z.zone AS local,
                  (extract(hour FROM t.at AT TIME ZONE z.zone) * 60 + extract(minute FROM t.at AT TIME ZONE z.zone))::int AS minute) m)
    FROM notification n
    JOIN user_account u ON u.id = n.user_id AND u.email IS NOT NULL
    CROSS JOIN LATERAL (SELECT coalesce(u.time_zone, 'UTC') AS zone) z
    LEFT JOIN notification_pref pe ON pe.tenant_id = n.tenant_id AND pe.user_id = n.user_id AND pe.event_type = n.event_type
    LEFT JOIN notification_pref pd ON pd.tenant_id = n.tenant_id AND pd.user_id = n.user_id AND pd.event_type = '*'
    LEFT JOIN notification_pref te ON te.tenant_id = n.tenant_id AND te.user_id IS NULL AND te.event_type = n.event_type
    LEFT JOIN notification_pref td ON td.tenant_id = n.tenant_id AND td.user_id IS NULL AND td.event_type = '*'
   CROSS JOIN LATERAL (SELECT coalesce(pd.quiet_start_minute, td.quiet_start_minute) AS s,
                              coalesce(pd.quiet_end_minute, td.quiet_end_minute) AS e) q
   CROSS JOIN LATERAL (SELECT coalesce(pe.digest, pd.digest, te.digest, td.digest, false) AS digest) p
   WHERE n.id = p_notification
     AND 'EMAIL' = ANY (coalesce(pe.channels, pd.channels, te.channels, td.channels, ARRAY['EMAIL']))
  ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
$$;

-- One event for the given members (or, without ids, the active members holding one of the roles): one notification each,
-- once per dedupe key. A failure here never fails the action that caused the event.
CREATE FUNCTION a6_emit(p_tenant uuid, p_event text, p_dedupe text, p_payload jsonb, p_roles text[], p_also uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  FOR v_id IN
    INSERT INTO notification (tenant_id, user_id, template_key, payload, status, dedupe_key, event_type)
    SELECT m.tenant_id, m.user_id, p_event, p_payload, 'DELIVERED', p_dedupe, p_event
      FROM membership m
     WHERE m.tenant_id = p_tenant AND m.status = 'ACTIVE' AND (m.role = ANY (p_roles) OR m.user_id = p_also)
    ON CONFLICT (tenant_id, user_id, dedupe_key) DO NOTHING
    RETURNING id
  LOOP
    PERFORM a6_queue_mail(v_id);
  END LOOP;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notification % failed: %', p_event, SQLERRM;
END $$;

-- payment recorded or failed (test-mode money is not announced)
CREATE FUNCTION a6_on_payment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM a6_emit(NEW.tenant_id, CASE NEW.status WHEN 'SUCCEEDED' THEN 'payment.succeeded' ELSE 'payment.failed' END,
                  lower(NEW.status) || ':' || NEW.id, jsonb_build_object('payment_request_id', NEW.id), ARRAY['OWNER', 'FINANCE']);
  RETURN NULL;
END $$;
CREATE TRIGGER payment_request_notify AFTER UPDATE OF status ON payment_request
  FOR EACH ROW WHEN (OLD.status IN ('PENDING', 'PROCESSING') AND NEW.status IN ('SUCCEEDED', 'FAILED') AND NEW.livemode IS DISTINCT FROM false)
  EXECUTE FUNCTION a6_on_payment();

CREATE FUNCTION a6_on_quote_accepted() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM a6_emit(NEW.tenant_id, 'quote.accepted', 'quote.accepted:' || NEW.id, jsonb_build_object('quote_id', NEW.id),
                  ARRAY['OWNER', 'ADMIN'], NEW.created_by);
  RETURN NULL;
END $$;
CREATE TRIGGER quote_notify_accepted AFTER UPDATE OF status ON quote
  FOR EACH ROW WHEN (OLD.status <> 'ACCEPTED' AND NEW.status = 'ACCEPTED') EXECUTE FUNCTION a6_on_quote_accepted();

CREATE FUNCTION a6_on_site_live() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM a6_emit(NEW.tenant_id, 'site.published', 'site.published:' || NEW.id || ':' || extract(epoch FROM now())::bigint,
                  jsonb_build_object('release_id', NEW.id), ARRAY['OWNER', 'ADMIN']);
  RETURN NULL;
END $$;
CREATE TRIGGER site_release_notify_live AFTER UPDATE OF status ON site_release
  FOR EACH ROW WHEN (OLD.status <> 'LIVE' AND NEW.status = 'LIVE') EXECUTE FUNCTION a6_on_site_live();

CREATE FUNCTION a6_on_domain_fault() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM a6_emit(NEW.tenant_id, 'domain.status_changed', 'domain.fault:' || NEW.id || ':' || current_date,
                  jsonb_build_object('domain_id', NEW.id), ARRAY['OWNER', 'ADMIN']);
  RETURN NULL;
END $$;
CREATE TRIGGER site_domain_notify_fault AFTER UPDATE OF status, ssl_status ON site_domain
  FOR EACH ROW WHEN ((NEW.status = 'FAILED' AND OLD.status IS DISTINCT FROM 'FAILED')
    OR (NEW.ssl_status IN ('FAILED', 'EXPIRED') AND OLD.ssl_status IS DISTINCT FROM NEW.ssl_status))
  EXECUTE FUNCTION a6_on_domain_fault();

-- credits running low or used up: announced when a ledger entry takes the balance across the line
CREATE FUNCTION a6_on_wallet_spend() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_before bigint := NEW.balance_after_micros - NEW.amount_micros;
  v_low bigint;
BEGIN
  SELECT low_balance_threshold_micros INTO v_low FROM wallet WHERE tenant_id = NEW.tenant_id AND currency = NEW.currency;
  IF v_before > 0 AND NEW.balance_after_micros <= 0 THEN
    PERFORM a6_emit(NEW.tenant_id, 'wallet.empty', 'wallet.empty:' || NEW.id, jsonb_build_object('currency', NEW.currency), ARRAY['OWNER', 'FINANCE']);
  ELSIF v_low > 0 AND v_before > v_low AND NEW.balance_after_micros <= v_low THEN
    PERFORM a6_emit(NEW.tenant_id, 'wallet.low_balance', 'wallet.low:' || NEW.id, jsonb_build_object('currency', NEW.currency), ARRAY['OWNER', 'FINANCE']);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER wallet_ledger_notify AFTER INSERT ON wallet_ledger
  FOR EACH ROW WHEN (NEW.amount_micros < 0) EXECUTE FUNCTION a6_on_wallet_spend();

-- a social post that could not be published
CREATE FUNCTION a6_on_post_failed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM a6_emit(NEW.tenant_id, 'post.failed', 'post.failed:' || NEW.id || ':' || NEW.content_revision,
                  jsonb_build_object('post_id', NEW.id, 'platform', NEW.platform), ARRAY['OWNER', 'ADMIN', 'EDITOR']);
  RETURN NULL;
END $$;
CREATE TRIGGER social_post_notify_failed AFTER UPDATE OF status ON social_post
  FOR EACH ROW WHEN (OLD.status <> 'FAILED' AND NEW.status = 'FAILED') EXECUTE FUNCTION a6_on_post_failed();

-- an automatic top-up that did not go through
CREATE FUNCTION a6_on_auto_topup_failed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM a6_emit(NEW.tenant_id, 'wallet.auto_topup_failed', 'wallet.auto_topup_failed:' || NEW.id,
                  jsonb_build_object('topup_id', NEW.id), ARRAY['OWNER', 'FINANCE']);
  RETURN NULL;
END $$;
CREATE TRIGGER topup_notify_auto_failed AFTER UPDATE OF status ON topup
  FOR EACH ROW WHEN (NEW.is_auto AND OLD.status <> 'FAILED' AND NEW.status = 'FAILED') EXECUTE FUNCTION a6_on_auto_topup_failed();

-- security: ownership transfer steps go to owner and admins; a changed sign-in method goes to that member only
CREATE FUNCTION a6_on_ownership_transfer() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM a6_emit(NEW.tenant_id, 'security.alert', 'ownership_transfer:' || NEW.id || ':' || NEW.status,
                  jsonb_build_object('kind', 'ownership_transfer', 'event', NEW.status), ARRAY['OWNER', 'ADMIN'], NEW.to_user_id);
  RETURN NULL;
END $$;
CREATE TRIGGER ownership_transfer_notify AFTER INSERT OR UPDATE OF status ON ownership_transfer
  FOR EACH ROW EXECUTE FUNCTION a6_on_ownership_transfer();

CREATE FUNCTION a6_on_sign_in_method() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_row auth_factor := CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
  v_event text := CASE TG_OP WHEN 'DELETE' THEN 'removed' ELSE 'added' END;
BEGIN
  IF v_row.kind NOT IN ('TOTP', 'PASSKEY') OR v_row.verified_at IS NULL
     OR (TG_OP = 'UPDATE' AND OLD.verified_at IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  PERFORM a6_emit(m.tenant_id, 'security.alert', 'sign_in_method.' || v_event || ':' || v_row.id,
                  jsonb_build_object('kind', 'sign_in_method', 'event', v_event), ARRAY[]::text[], m.user_id)
     FROM membership m WHERE m.user_id = v_row.user_id AND m.status = 'ACTIVE';
  RETURN NULL;
END $$;
CREATE TRIGGER auth_factor_notify AFTER INSERT OR DELETE OR UPDATE OF verified_at ON auth_factor
  FOR EACH ROW EXECUTE FUNCTION a6_on_sign_in_method();

-- Events that only time or a stored state reveals, run by the hourly job. Every insert is once per dedupe key.
CREATE FUNCTION a6_scan() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- inquiry still NEW after the workspace's escalation time (default 30 minutes): tell the admins
  PERFORM a6_emit(i.tenant_id, 'inquiry.unattended', 'inquiry.unattended:' || i.id, jsonb_build_object('inquiryId', i.id), ARRAY['OWNER', 'ADMIN'])
     FROM inquiry i
     LEFT JOIN notification_pref p ON p.tenant_id = i.tenant_id AND p.user_id IS NULL AND p.event_type = '*'
    WHERE i.status = 'NEW' AND NOT i.is_test AND i.intake_signals ->> 'entryKind' IS DISTINCT FROM 'SUBSCRIBE'
      AND i.received_at <= now() - make_interval(mins => coalesce(p.inquiry_escalate_minutes, 30))
      AND i.received_at > greatest(now() - interval '2 days', a6_activated_at());
  PERFORM a6_emit(k.tenant_id, 'kyb.decided', 'kyb.decided:' || k.id || ':' || k.review_round || ':' || k.status,
                  jsonb_build_object('case_id', k.id, 'result', k.status), ARRAY['OWNER', 'ADMIN'])
     FROM kyb_case k
    WHERE k.status IN ('APPROVED', 'NEEDS_INFO', 'REJECTED') AND k.decided_at > greatest(now() - interval '2 days', a6_activated_at());
  -- certificate expiry: once at 30 days and once at 7
  PERFORM a6_emit(c.tenant_id, 'certificate.expiring',
                  'certificate.expiring:' || c.id || ':' || CASE WHEN c.valid_until - current_date <= 7 THEN 7 ELSE 30 END,
                  jsonb_build_object('certificate_id', c.id, 'days_left', c.valid_until - current_date), ARRAY['OWNER', 'ADMIN'])
     FROM certificate c
    WHERE c.valid_until BETWEEN current_date AND current_date + 30;
  -- this week's posts that are still waiting to go out: announced once a week
  PERFORM a6_emit(s.tenant_id, 'content_plan.upcoming', 'content_plan.upcoming:' || to_char(now(), 'IYYY-IW'),
                  jsonb_build_object('posts', count(*)), ARRAY['OWNER', 'ADMIN', 'EDITOR'])
     FROM social_post s
    WHERE s.status = 'SCHEDULED' AND s.publish_at >= now() AND s.publish_at < date_trunc('week', now()) + interval '7 days'
    GROUP BY s.tenant_id;
  -- monthly total budget used up, counted the way the charge function counts it
  PERFORM a6_emit(b.tenant_id, 'budget.reached', 'budget.reached:TOTAL:' || to_char(now(), 'YYYY-MM'),
                  jsonb_build_object('scope', b.scope), ARRAY['OWNER', 'FINANCE'])
     FROM budget b
    WHERE b.scope = 'TOTAL' AND b.period = 'MONTHLY' AND b.limit_micros > 0 AND b.limit_micros <= (
          SELECT coalesce(sum(u.amount_micros), 0) FROM usage_charge u
            LEFT JOIN hold h ON h.tenant_id = u.tenant_id AND h.id = u.hold_id
           WHERE u.tenant_id = b.tenant_id AND u.occurred_at >= date_trunc('month', now()) AND u.task_key <> 'sandbox.test_charge'
             AND (u.hold_id IS NULL OR h.status = 'SETTLED'));
  -- the unpaid-balance reminder of order tracking and the account-recovery alert are written in-app only; give them the
  -- e-mail the member chose
  PERFORM a6_queue_mail(n.id) FROM notification n
    WHERE n.event_type IN ('payment.balance_due', 'security.alert') AND n.created_at > greatest(now() - interval '2 days', a6_activated_at());
END $$;

REVOKE ALL ON FUNCTION a6_queue_mail(uuid), a6_emit(uuid, text, text, jsonb, text[], uuid), a6_on_payment(), a6_on_quote_accepted(),
  a6_on_site_live(), a6_on_domain_fault(), a6_on_wallet_spend(), a6_on_post_failed(), a6_on_auto_topup_failed(),
  a6_on_ownership_transfer(), a6_on_sign_in_method(), a6_scan(), a6_activated_at() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a6_scan(), a6_activated_at() TO app_platform;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a6_queue_mail(uuid) OWNER TO app_platform;
ALTER FUNCTION a6_emit(uuid, text, text, jsonb, text[], uuid) OWNER TO app_platform;
ALTER FUNCTION a6_on_payment() OWNER TO app_platform;
ALTER FUNCTION a6_on_quote_accepted() OWNER TO app_platform;
ALTER FUNCTION a6_on_site_live() OWNER TO app_platform;
ALTER FUNCTION a6_on_domain_fault() OWNER TO app_platform;
ALTER FUNCTION a6_on_wallet_spend() OWNER TO app_platform;
ALTER FUNCTION a6_on_post_failed() OWNER TO app_platform;
ALTER FUNCTION a6_on_auto_topup_failed() OWNER TO app_platform;
ALTER FUNCTION a6_on_ownership_transfer() OWNER TO app_platform;
ALTER FUNCTION a6_on_sign_in_method() OWNER TO app_platform;
ALTER FUNCTION a6_scan() OWNER TO app_platform;
-- the two functions of the previous migration belong to app_platform, so it replaces them itself
SET LOCAL ROLE app_platform;
-- new inquiry (replaces the body of the previous migration so it follows the same rules)
CREATE OR REPLACE FUNCTION a6_notify_web_inquiry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_payload jsonb;
  v_assignee uuid;
  v_own_only boolean;
BEGIN
  BEGIN
    SELECT jsonb_strip_nulls(jsonb_build_object(
             'inquiryId', i.id, 'country', i.buyer_country,
             'product', (SELECT left(p.name_zh, 120) FROM product p WHERE p.tenant_id = i.tenant_id AND p.id = i.viewed_product_ids[1]),
             'quantity', CASE WHEN jsonb_typeof(i.intake_signals -> 'requestedQuantity') = 'number' THEN i.intake_signals -> 'requestedQuantity' END)),
           i.assignee_id, t.sales_sees_own_inquiries_only
      INTO v_payload, v_assignee, v_own_only
      FROM inquiry i JOIN tenant t ON t.id = i.tenant_id WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.id;
    PERFORM a6_emit(NEW.tenant_id, 'inquiry.received', 'inquiry.received:' || NEW.id, v_payload,
                    CASE WHEN v_own_only THEN ARRAY['OWNER', 'ADMIN'] ELSE ARRAY['OWNER', 'ADMIN', 'SALES'] END, v_assignee);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'new-inquiry notification failed for inquiry %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END $$;

-- as in 1211 (a held e-mail is handed to the provider with its later send time), except that an e-mail collected for the
-- daily digest is left for the hourly job
CREATE OR REPLACE FUNCTION a6_claim_inquiry_mails(p_idempotency_key text, p_provider text)
RETURNS TABLE (delivery_id uuid, to_email text, locale text, payload jsonb, send_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH claimed AS (
    UPDATE notification_delivery d SET provider = p_provider, attempts = 1
      FROM inquiry i
      JOIN notification n ON n.tenant_id = i.tenant_id AND n.dedupe_key = 'inquiry.received:' || i.id
     WHERE i.tenant_id = app_tenant_id() AND i.channel = 'WEB_FORM' AND i.idempotency_key = p_idempotency_key
       AND d.tenant_id = n.tenant_id AND d.notification_id = n.id AND d.channel = 'EMAIL' AND d.status = 'QUEUED' AND d.provider IS NULL
       AND NOT d.digest
    RETURNING d.id, n.user_id, n.payload, d.not_before
  )
  SELECT c.id, u.email::text, u.preferred_locale, c.payload, CASE WHEN c.not_before > now() THEN c.not_before END
    FROM claimed c JOIN user_account u ON u.id = c.user_id
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
