-- A6-03/04/06 for one event, "new inquiry": every member who handles inquiries gets one in-app notification in the same
-- transaction that stores a website inquiry; members who did not turn the e-mail off also get one e-mail delivery row, held
-- until their quiet hours end. A failure here never fails the buyer's submit. Earlier inquiries are not backfilled.
CREATE FUNCTION a6_notify_web_inquiry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- the sub-transaction keeps the inquiry stored when anything below fails
  BEGIN
    WITH facts AS (
      SELECT jsonb_strip_nulls(jsonb_build_object(
               'inquiryId', i.id, 'country', i.buyer_country,
               'product', (SELECT left(p.name_zh, 120) FROM product p WHERE p.tenant_id = i.tenant_id AND p.id = i.viewed_product_ids[1]),
               'quantity', CASE WHEN jsonb_typeof(i.intake_signals -> 'requestedQuantity') = 'number' THEN i.intake_signals -> 'requestedQuantity' END)) AS payload,
             i.assignee_id
        FROM inquiry i WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.id
    ), created AS (
      INSERT INTO notification (tenant_id, user_id, template_key, payload, status, dedupe_key, event_type)
      SELECT m.tenant_id, m.user_id, 'inquiry.received', f.payload, 'DELIVERED', 'inquiry.received:' || NEW.id, 'inquiry.received'
        FROM facts f
        JOIN membership m ON m.tenant_id = NEW.tenant_id AND m.status = 'ACTIVE' AND m.role IN ('OWNER', 'ADMIN', 'SALES')
        JOIN tenant t ON t.id = m.tenant_id
       WHERE m.role <> 'SALES' OR NOT t.sales_sees_own_inquiries_only OR m.user_id IS NOT DISTINCT FROM f.assignee_id
      ON CONFLICT (tenant_id, user_id, dedupe_key) DO NOTHING
      RETURNING id, tenant_id, user_id
    )
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, not_before)
    SELECT c.tenant_id, c.id, 'EMAIL', c.id || ':EMAIL',
           CASE WHEN q.s IS NULL OR NOT (CASE WHEN q.s < q.e THEN w.minute >= q.s AND w.minute < q.e ELSE w.minute >= q.s OR w.minute < q.e END)
                THEN now()
                ELSE ((w.local::date + CASE WHEN w.minute >= q.e THEN 1 ELSE 0 END) + make_interval(mins => q.e)) AT TIME ZONE w.zone END
      FROM created c
      JOIN user_account u ON u.id = c.user_id AND u.email IS NOT NULL
      LEFT JOIN notification_pref pe ON pe.tenant_id = c.tenant_id AND pe.user_id = c.user_id AND pe.event_type = 'inquiry.received'
      LEFT JOIN notification_pref pd ON pd.tenant_id = c.tenant_id AND pd.user_id = c.user_id AND pd.event_type = '*'
      LEFT JOIN notification_pref te ON te.tenant_id = c.tenant_id AND te.user_id IS NULL AND te.event_type = 'inquiry.received'
      LEFT JOIN notification_pref td ON td.tenant_id = c.tenant_id AND td.user_id IS NULL AND td.event_type = '*'
     CROSS JOIN LATERAL (SELECT coalesce(pd.quiet_start_minute, td.quiet_start_minute) AS s,
                                coalesce(pd.quiet_end_minute, td.quiet_end_minute) AS e) q
     CROSS JOIN LATERAL (SELECT z.zone, now() AT TIME ZONE z.zone AS local,
                                (extract(hour FROM now() AT TIME ZONE z.zone) * 60 + extract(minute FROM now() AT TIME ZONE z.zone))::int AS minute
                           FROM (SELECT coalesce(u.time_zone, 'UTC') AS zone) z) w
     WHERE 'EMAIL' = ANY (coalesce(pe.channels, pd.channels, te.channels, td.channels, ARRAY['EMAIL']));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'new-inquiry notification failed for inquiry %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END $$;

-- fires after inquiry_assign_on_web_intake (triggers run in name order), so an assigned sales member is already set
CREATE TRIGGER inquiry_notify_on_web_intake AFTER INSERT ON inquiry
  FOR EACH ROW WHEN (current_user = 'app_public' AND NEW.channel = 'WEB_FORM' AND NEW.status = 'NEW' AND NOT NEW.is_test
    AND NEW.intake_signals ->> 'entryKind' IS DISTINCT FROM 'SUBSCRIBE')
  EXECUTE FUNCTION a6_notify_web_inquiry();

-- The public intake runs as app_public and may not read notifications. It claims the not-yet-handled e-mails of the inquiry it
-- has just stored (once), hands them to the mail provider and stores the answer. A held e-mail stays QUEUED: the provider
-- was only asked to send it at not_before.
CREATE FUNCTION a6_claim_inquiry_mails(p_idempotency_key text, p_provider text)
RETURNS TABLE (delivery_id uuid, to_email text, locale text, payload jsonb, send_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH claimed AS (
    UPDATE notification_delivery d SET provider = p_provider, attempts = 1
      FROM inquiry i
      JOIN notification n ON n.tenant_id = i.tenant_id AND n.dedupe_key = 'inquiry.received:' || i.id
     WHERE i.tenant_id = app_tenant_id() AND i.channel = 'WEB_FORM' AND i.idempotency_key = p_idempotency_key
       AND d.tenant_id = n.tenant_id AND d.notification_id = n.id AND d.channel = 'EMAIL' AND d.status = 'QUEUED' AND d.provider IS NULL
    RETURNING d.id, n.user_id, n.payload, d.not_before
  )
  SELECT c.id, u.email::text, u.preferred_locale, c.payload, CASE WHEN c.not_before > now() THEN c.not_before END
    FROM claimed c JOIN user_account u ON u.id = c.user_id
$$;

CREATE FUNCTION a6_record_inquiry_mail(p_id uuid, p_provider_message_id text, p_failure text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE notification_delivery
     SET status = CASE WHEN p_provider_message_id IS NULL THEN 'FAILED' WHEN not_before > now() THEN 'QUEUED' ELSE 'SENT' END,
         provider_message_id = p_provider_message_id,
         error_code = CASE WHEN p_provider_message_id IS NULL THEN 'send_failed' END,
         error = CASE WHEN p_provider_message_id IS NULL THEN left(p_failure, 500) END
   WHERE tenant_id = app_tenant_id() AND id = p_id AND channel = 'EMAIL' AND status = 'QUEUED' AND provider IS NOT NULL
     AND provider_message_id IS NULL
$$;

REVOKE ALL ON FUNCTION a6_notify_web_inquiry(), a6_claim_inquiry_mails(text, text), a6_record_inquiry_mail(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a6_claim_inquiry_mails(text, text), a6_record_inquiry_mail(uuid, text, text) TO app_public;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a6_notify_web_inquiry() OWNER TO app_platform;
ALTER FUNCTION a6_claim_inquiry_mails(text, text) OWNER TO app_platform;
ALTER FUNCTION a6_record_inquiry_mail(uuid, text, text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
