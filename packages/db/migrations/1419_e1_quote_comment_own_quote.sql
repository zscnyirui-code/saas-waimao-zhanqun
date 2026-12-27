-- E1-06: a buyer writes and reads messages only on the quote its own link shows. The 0610 policies checked the
-- workspace only, so one link reached every quote's messages of that merchant. The subquery runs under the buyer_read
-- policy of quote (token hash, status, validity), the same way quote_version is limited.
ALTER POLICY buyer_insert ON quote_comment
  WITH CHECK (tenant_id = app_tenant_id()
              AND EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = quote_comment.tenant_id AND q.id = quote_comment.quote_id));
ALTER POLICY buyer_read ON quote_comment
  USING (tenant_id = app_tenant_id()
         AND EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = quote_comment.tenant_id AND q.id = quote_comment.quote_id));

-- E4-03: money the merchant sent back left the buyer's quote page saying "paid". app_public may not read bank_return
-- or refund; this function returns only the returned total (same currency; succeeded provider refunds) per payment
-- request the current buyer token sees. As in e3_buyer_slip_outcomes() (1407), the owner bypasses the buyer row
-- policies, so the conditions of payment_request.buyer_read (0620) and quote.buyer_read (0610) are written out.
CREATE FUNCTION e3_buyer_sent_back()
RETURNS TABLE (payment_request_id uuid, returned_minor bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.id,
         (coalesce((SELECT sum(b.amount_minor) FROM bank_return b
                     WHERE b.tenant_id = r.tenant_id AND b.payment_request_id = r.id AND b.currency = r.currency), 0)
          + coalesce((SELECT sum(f.amount_minor) FROM refund f
                       WHERE f.tenant_id = r.tenant_id AND f.payment_request_id = r.id AND f.currency = r.currency
                         AND f.status = 'SUCCEEDED'), 0))::bigint
    FROM quote q
    JOIN payment_request r ON r.tenant_id = q.tenant_id AND r.quote_id = q.id
   WHERE q.tenant_id = app_tenant_id()
     AND q.public_token_hash = e_buyer_token_hash()
     AND (q.status = 'ACCEPTED' OR (q.status IN ('SENT', 'VIEWED') AND q.valid_until > now()))
     AND r.status IN ('PENDING', 'PROCESSING', 'SUCCEEDED', 'REFUNDED', 'DISPUTED')
     AND r.review_status IN ('NOT_REQUIRED', 'APPROVED')
     AND (r.status <> 'PENDING' OR r.expires_at > now())
$$;
REVOKE ALL ON FUNCTION e3_buyer_sent_back() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION e3_buyer_sent_back() TO app_public;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION e3_buyer_sent_back() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;

-- E1-06: a buyer message tells the members an acceptance would (holders of member.manage and the
-- author), once per quote and hour. No message text or buyer detail is stored in the notification. The acceptance note,
-- written in the accepting transaction, is not a message.
CREATE FUNCTION a6_on_quote_comment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM a6_emit(q.tenant_id, 'quote.buyer_message', 'quote.buyer_message:' || q.id || ':' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDDHH24'),
                  jsonb_build_object('kind', 'quote_message', 'quoteId', q.id), ARRAY['member.manage'], q.created_by)
     FROM quote q
    WHERE q.tenant_id = NEW.tenant_id AND q.id = NEW.quote_id AND q.accepted_at IS DISTINCT FROM NEW.created_at;
  RETURN NULL;
END $$;
CREATE TRIGGER quote_comment_notify AFTER INSERT ON quote_comment FOR EACH ROW EXECUTE FUNCTION a6_on_quote_comment();
REVOKE ALL ON FUNCTION a6_on_quote_comment() FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a6_on_quote_comment() OWNER TO app_platform;
-- as in 1396, except that a buyer message follows the member's choice for quote acceptances
SET LOCAL ROLE app_platform;
CREATE OR REPLACE FUNCTION a6_queue_mail(p_notification uuid) RETURNS void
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
    LEFT JOIN notification_pref pe ON pe.tenant_id = n.tenant_id AND pe.user_id = n.user_id AND pe.event_type = CASE n.event_type WHEN 'quote.buyer_message' THEN 'quote.accepted' ELSE n.event_type END
    LEFT JOIN notification_pref pd ON pd.tenant_id = n.tenant_id AND pd.user_id = n.user_id AND pd.event_type = '*'
    LEFT JOIN notification_pref te ON te.tenant_id = n.tenant_id AND te.user_id IS NULL AND te.event_type = CASE n.event_type WHEN 'quote.buyer_message' THEN 'quote.accepted' ELSE n.event_type END
    LEFT JOIN notification_pref td ON td.tenant_id = n.tenant_id AND td.user_id IS NULL AND td.event_type = '*'
   CROSS JOIN LATERAL (SELECT coalesce(pd.quiet_start_minute, td.quiet_start_minute) AS s,
                              coalesce(pd.quiet_end_minute, td.quiet_end_minute) AS e) q
   CROSS JOIN LATERAL (SELECT coalesce(pe.digest, pd.digest, te.digest, td.digest, false) AS digest) p
   WHERE n.id = p_notification
     AND 'EMAIL' = ANY (coalesce(pe.channels, pd.channels, te.channels, td.channels, ARRAY['EMAIL']))
  ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
