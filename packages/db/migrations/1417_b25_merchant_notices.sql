-- A6 / I5-04: what staff and buyers do reaches the merchant.
--  * a withdrawn platform notice leaves the members' inboxes (the ones withdrawn earlier too)
--  * a data request from a merchant's public site gets its 30 day deadline and is announced to owners and admins
--  * the buyer gets one acknowledgement through the outbound mail table
--  * the merchant ties the request to the existing export / erasure ticket

-- Migrations run as app_owner under FORCE RLS, which sees no tenant rows: changes to existing data run as app_platform.
SET LOCAL ROLE app_platform;
DELETE FROM notification n USING announcement a
 WHERE a.status = 'WITHDRAWN' AND n.event_type = 'announcement.published' AND n.dedupe_key = 'announcement:' || a.id;
RESET ROLE;

CREATE FUNCTION i5_buyer_request_due() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.due_at := coalesce(NEW.due_at, NEW.received_at + interval '30 days');
  RETURN NEW;
END $$;
CREATE TRIGGER data_subject_request_buyer_due BEFORE INSERT ON data_subject_request
  FOR EACH ROW WHEN (NEW.subject_kind = 'BUYER') EXECUTE FUNCTION i5_buyer_request_due();
SET LOCAL ROLE app_platform;
UPDATE data_subject_request SET due_at = received_at + interval '30 days'
 WHERE subject_kind = 'BUYER' AND due_at IS NULL AND status NOT IN ('COMPLETED', 'REJECTED');
RESET ROLE;

-- A bell per request; a mail only when the member got none about buyer requests in the last hour.
CREATE FUNCTION i5_announce_buyer_request(p_tenant uuid, p_request uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('i5_announce:' || p_tenant::text, 0));
  PERFORM a6_emit(p_tenant, 'privacy.request_received', 'privacy.request_received:' || p_request, '{}'::jsonb, ARRAY['member.manage']);
  DELETE FROM notification_delivery d USING notification n
   WHERE d.tenant_id = p_tenant AND d.channel = 'EMAIL' AND n.tenant_id = d.tenant_id AND n.id = d.notification_id
     AND n.dedupe_key = 'privacy.request_received:' || p_request
     AND EXISTS (SELECT 1 FROM notification o JOIN notification_delivery e ON e.tenant_id = o.tenant_id AND e.notification_id = o.id
                  WHERE o.tenant_id = p_tenant AND o.user_id = n.user_id AND o.id <> n.id AND o.event_type = 'privacy.request_received'
                    AND e.channel = 'EMAIL' AND e.created_at > now() - interval '1 hour');
END $$;

CREATE FUNCTION i5_on_buyer_request() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM i5_announce_buyer_request(NEW.tenant_id, NEW.id);
  RETURN NULL;
END $$;
CREATE TRIGGER data_subject_request_buyer_notify AFTER INSERT ON data_subject_request
  FOR EACH ROW WHEN (NEW.subject_kind = 'BUYER') EXECUTE FUNCTION i5_on_buyer_request();

-- the acknowledgement has no inquiry
ALTER TABLE outbound_message ALTER COLUMN inquiry_id DROP NOT NULL;
ALTER TABLE outbound_message DROP CONSTRAINT outbound_message_kind_check;
ALTER TABLE outbound_message ADD CONSTRAINT outbound_message_kind_check CHECK (kind IN ('RECEIPT', 'REPLY', 'FORWARD', 'DSAR_ACK'));
ALTER TABLE outbound_message ADD CONSTRAINT outbound_message_inquiry_shape CHECK ((inquiry_id IS NULL) = (kind = 'DSAR_ACK'));

-- Nothing the buyer typed goes into the mail; '{{company}}' is the merchant's own name. One per address, request type and
-- day, so a repeated or replayed form sends nothing more, and at most 50 a day per merchant (the public form names any
-- address; kept apart from the merchant's own reply limit). Returns a row only when this call queued one that may be sent.
CREATE FUNCTION i5_queue_dsar_ack(p_request_key text, p_from_email text, p_subject text, p_body text, p_chinese boolean, p_provider text)
RETURNS SETOF outbound_message LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_request data_subject_request%ROWTYPE;
  v_name text;
  v_reply_to text;
BEGIN
  SELECT * INTO v_request FROM data_subject_request d
   WHERE d.tenant_id = app_tenant_id() AND d.idempotency_key = p_request_key AND d.subject_kind = 'BUYER';
  IF NOT FOUND OR EXISTS (SELECT 1 FROM inquiry_setting s WHERE s.tenant_id = v_request.tenant_id AND s.sending_paused_at IS NOT NULL) THEN
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('i5_dsar_ack:' || v_request.tenant_id::text, 0));
  IF (SELECT count(*) FROM outbound_message o
       WHERE o.tenant_id = v_request.tenant_id AND o.kind = 'DSAR_ACK' AND o.status NOT IN ('FAILED', 'SUPPRESSED')
         AND o.created_at >= date_trunc('day', now(), 'UTC')) >= 50 THEN
    RETURN;
  END IF;
  SELECT left(btrim(CASE WHEN p_chinese THEN coalesce(t.display_name_zh, t.legal_name) ELSE coalesce(t.legal_name, t.display_name_zh) END), 200)
    INTO v_name FROM tenant t WHERE t.id = v_request.tenant_id;
  SELECT lower(coalesce(
           (SELECT s.reply_to_email FROM inquiry_setting s WHERE s.tenant_id = v_request.tenant_id),
           (SELECT u.email FROM membership m JOIN user_account u ON u.id = m.user_id
             WHERE m.tenant_id = v_request.tenant_id AND m.role = 'OWNER' AND m.status = 'ACTIVE' ORDER BY m.created_at LIMIT 1)))
    INTO v_reply_to;
  RETURN QUERY
    WITH queued AS (
      INSERT INTO outbound_message (tenant_id, kind, from_email, from_name, to_email, reply_to_email, subject, body_text, idempotency_key, provider)
      VALUES (v_request.tenant_id, 'DSAR_ACK', p_from_email, v_name, lower(v_request.requester_email), v_reply_to,
              left(replace(p_subject, '{{company}}', v_name), 500), replace(p_body, '{{company}}', v_name),
              'dsar-ack:' || md5(lower(v_request.requester_email) || ':' || v_request.request_type || ':' || current_date), p_provider)
      ON CONFLICT DO NOTHING
      RETURNING *
    )
    SELECT * FROM queued WHERE queued.status = 'QUEUED';
END $$;

CREATE FUNCTION i5_record_dsar_ack(p_id uuid, p_provider_message_id text, p_failure text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbound_message
     SET status = CASE WHEN p_provider_message_id IS NULL THEN 'FAILED' ELSE 'SENT' END,
         provider_message_id = p_provider_message_id,
         failure_reason = CASE WHEN p_provider_message_id IS NULL THEN left(coalesce(p_failure, 'send_failed'), 500) END
   WHERE tenant_id = app_tenant_id() AND id = p_id AND kind = 'DSAR_ACK' AND status = 'QUEUED' AND provider IS NOT NULL
$$;

-- Whether this workspace holds data under the address: a contact, or records that have no contact (the same places the
-- erasure ticket clears).
CREATE FUNCTION i5_address_held(p_email text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM contact c WHERE c.tenant_id = app_tenant_id() AND lower(c.email) = lower(p_email))
      OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = app_tenant_id() AND lower(i.buyer_email) = lower(p_email))
      OR EXISTS (SELECT 1 FROM outreach_declared_contact o WHERE o.tenant_id = app_tenant_id() AND o.buyer_email_norm = lower(p_email))
      OR EXISTS (SELECT 1 FROM trade_show_lead l WHERE l.tenant_id = app_tenant_id() AND lower(l.buyer_email) = lower(p_email))
      OR EXISTS (SELECT 1 FROM content_gated_lead_capture g WHERE g.tenant_id = app_tenant_id() AND g.buyer_email_norm = lower(p_email))
      OR EXISTS (SELECT 1 FROM inbound_message m WHERE m.tenant_id = app_tenant_id() AND lower(m.from_email) = lower(p_email))
      OR EXISTS (SELECT 1 FROM outbound_message m WHERE m.tenant_id = app_tenant_id() AND m.kind IN ('RECEIPT', 'REPLY') AND lower(m.to_email) = lower(p_email))
$$;

-- The member who filed the export / erasure ticket ties the buyer's request to it: only an open request of this workspace,
-- and only a ticket of theirs about this request's address (a contact, or the request itself when there is none).
-- false = nothing was tied.
CREATE FUNCTION i5_link_buyer_request(p_request uuid, p_ticket uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE data_subject_request d
     SET ticket_id = p_ticket,
         status = CASE WHEN d.status = 'RECEIVED' THEN 'IN_PROGRESS' ELSE d.status END,
         due_at = coalesce(d.due_at, d.received_at + interval '30 days')
   WHERE d.tenant_id = app_tenant_id() AND d.id = p_request AND d.subject_kind = 'BUYER' AND d.ticket_id IS NULL
     AND d.status IN ('RECEIVED', 'FORWARDED') AND app_member_can(d.tenant_id, 'inquiry.view', 'read')
     AND EXISTS (
       SELECT 1 FROM ticket k
        WHERE k.tenant_id = d.tenant_id AND k.id = p_ticket AND k.category = 'DATA_SUBJECT_REQUEST' AND k.opened_by = app_user_id()
          AND (k.context ->> 'privacyRequestId' = d.id::text
               OR EXISTS (SELECT 1 FROM contact c WHERE c.tenant_id = k.tenant_id AND c.id::text = k.context ->> 'privacyContactId'
                            AND (lower(c.email) = lower(d.requester_email)
                                 OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = c.tenant_id AND i.contact_id = c.id
                                               AND lower(i.buyer_email) = lower(d.requester_email))))));
  RETURN FOUND;
END $$;

-- A request that needs no ticket (a correction, a question answered by mail, no record of the address) is finished by the
-- merchant, who confirms having answered the buyer. Never while a ticket is filed, and never an erasure for an address the
-- workspace holds data under: that one goes through the erasure ticket. false = nothing was changed.
CREATE FUNCTION i5_answer_buyer_request(p_request uuid, p_note text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE data_subject_request d
     SET status = 'COMPLETED', outcome_note = btrim(p_note), handled_by = app_user_id(),
         identity_verified_at = coalesce(d.identity_verified_at, now()),
         due_at = coalesce(d.due_at, d.received_at + interval '30 days')
   WHERE d.tenant_id = app_tenant_id() AND d.id = p_request AND d.subject_kind = 'BUYER' AND d.ticket_id IS NULL
     AND d.status NOT IN ('COMPLETED', 'REJECTED') AND app_member_can(d.tenant_id, 'inquiry.view', 'read')
     AND EXISTS (SELECT 1 FROM membership m WHERE m.tenant_id = d.tenant_id AND m.user_id = app_user_id()
                    AND m.status = 'ACTIVE' AND m.role <> 'VIEWER')
     AND (d.request_type <> 'ERASURE' OR NOT i5_address_held(d.requester_email));
  RETURN FOUND;
END $$;

REVOKE ALL ON FUNCTION i5_announce_buyer_request(uuid, uuid), i5_address_held(text), i5_answer_buyer_request(uuid, text), i5_buyer_request_due(), i5_on_buyer_request(), i5_queue_dsar_ack(text, text, text, text, boolean, text),
  i5_record_dsar_ack(uuid, text, text), i5_link_buyer_request(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION i5_queue_dsar_ack(text, text, text, text, boolean, text), i5_record_dsar_ack(uuid, text, text) TO app_public;
GRANT EXECUTE ON FUNCTION i5_link_buyer_request(uuid, uuid), i5_answer_buyer_request(uuid, text), i5_address_held(text) TO app_user;
GRANT EXECUTE ON FUNCTION i5_announce_buyer_request(uuid, uuid) TO app_platform;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION i5_on_buyer_request() OWNER TO app_platform;
ALTER FUNCTION i5_announce_buyer_request(uuid, uuid) OWNER TO app_platform;
ALTER FUNCTION i5_address_held(text) OWNER TO app_platform;
ALTER FUNCTION i5_queue_dsar_ack(text, text, text, text, boolean, text) OWNER TO app_platform;
ALTER FUNCTION i5_record_dsar_ack(uuid, text, text) OWNER TO app_platform;
ALTER FUNCTION i5_link_buyer_request(uuid, uuid) OWNER TO app_platform;
ALTER FUNCTION i5_answer_buyer_request(uuid, text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;

-- requests that are still open and were never announced; suspended and closed workspaces are not mailed about old ones
SET LOCAL ROLE app_platform;
SELECT i5_announce_buyer_request(d.tenant_id, d.id)
  FROM data_subject_request d JOIN tenant t ON t.id = d.tenant_id
 WHERE d.subject_kind = 'BUYER' AND d.ticket_id IS NULL AND d.status IN ('RECEIVED', 'FORWARDED') AND t.status IN ('ONBOARDING', 'ACTIVE');
RESET ROLE;
