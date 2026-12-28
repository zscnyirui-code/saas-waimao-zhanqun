-- E3-08: a payment request is mailed to the buyer, with a link to the public quote page.
--
-- The quote stores only the hash of its buyer token, so the link already given out cannot be written into a later mail,
-- and replacing it would break the one the buyer holds. The mail carries a second token instead: quote_link_alias ties its
-- hash to the link it was made for, and e_buyer_token_hash() answers with that link's hash. Every buyer policy and function
-- reads through that one function, so the alias opens exactly what the link opens, and dies with it: a withdrawn or
-- replaced link no longer matches for_hash.
CREATE TABLE quote_link_alias (
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  quote_id   uuid NOT NULL,
  token_hash bytea NOT NULL CHECK (octet_length(token_hash) = 32),
  for_hash   bytea NOT NULL CHECK (octet_length(for_hash) = 32),
  body_sha   bytea NOT NULL CHECK (octet_length(body_sha) = 32),  -- which mail text carries this token
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, quote_id) REFERENCES quote (tenant_id, id) ON DELETE CASCADE
);
SELECT app_secure_tenant_table('quote_link_alias', 'SELECT');
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('quote_link_alias', 'TENANT', 'E3', false, false, '付款邮件里的第二个买家令牌（只存哈希）：随原链接一起失效；只由邮件排队函数写入');

GRANT CREATE ON SCHEMA public TO app_platform;
CREATE OR REPLACE FUNCTION e_buyer_token_hash() RETURNS bytea LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce((SELECT a.for_hash FROM quote_link_alias a
                    WHERE a.tenant_id = app_tenant_id() AND a.token_hash = p.hash
                      AND EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = a.tenant_id AND q.public_token_hash = a.for_hash)),
                  p.hash)
    FROM (SELECT CASE WHEN length(current_setting('app.buyer_token', true)) >= 20
                      THEN sha256(convert_to(current_setting('app.buyer_token', true), 'UTF8')) END AS hash) p
$$;
ALTER FUNCTION e_buyer_token_hash() OWNER TO app_platform;

-- The mail goes out through outbound_message. It belongs to no inquiry: a quote may have none, and it must not count as an
-- answer to one. Erasing a buyer's data removes it by address.
ALTER TABLE outbound_message DROP CONSTRAINT outbound_message_kind_check;
ALTER TABLE outbound_message ADD CONSTRAINT outbound_message_kind_check CHECK (kind IN ('RECEIPT', 'REPLY', 'FORWARD', 'DSAR_ACK', 'PAYMENT_REQUEST'));
ALTER TABLE outbound_message DROP CONSTRAINT outbound_message_inquiry_shape;
ALTER TABLE outbound_message ADD CONSTRAINT outbound_message_inquiry_shape CHECK ((inquiry_id IS NULL) = (kind IN ('DSAR_ACK', 'PAYMENT_REQUEST')));

-- Why a request cannot be mailed now, or 'ok': the link in the mail must show the quote and the request.
CREATE FUNCTION e3_payment_mail_blocker(p_request uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce((
    SELECT CASE WHEN r.status <> 'PENDING' THEN 'not_pending'
                WHEN r.expires_at <= now() THEN 'request_expired'
                WHEN NOT coalesce(q.status = 'ACCEPTED' OR (q.status IN ('SENT', 'VIEWED') AND q.valid_until > now()), false) THEN 'quote_not_open'
                WHEN q.public_token_hash IS NULL THEN 'link_withdrawn'
                ELSE 'ok' END
      FROM payment_request r JOIN quote q ON q.tenant_id = r.tenant_id AND q.id = r.quote_id
     WHERE r.tenant_id = app_tenant_id() AND r.id = p_request), 'not_pending')
$$;

-- Whether the link written into this mail text still opens the quote
CREATE FUNCTION e3_payment_mail_link_current(p_body text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM quote_link_alias a JOIN quote q ON q.tenant_id = a.tenant_id AND q.id = a.quote_id AND q.public_token_hash = a.for_hash
                  WHERE a.tenant_id = app_tenant_id() AND a.body_sha = sha256(convert_to(p_body, 'UTF8')))
$$;

-- An unsubscribe stops a waiting payment mail for good, and the merchant reads that
CREATE FUNCTION trg_suppression_stops_payment_mail() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE outbound_message SET status = 'SUPPRESSED', failure_reason = 'suppressed:' || lower(NEW.reason)
   WHERE tenant_id = NEW.tenant_id AND to_email = NEW.email AND kind = 'PAYMENT_REQUEST' AND status = 'QUEUED';
  RETURN NEW;
END $$;
CREATE TRIGGER suppression_stops_payment_mail AFTER INSERT ON suppression_list
  FOR EACH ROW EXECUTE FUNCTION trg_suppression_stops_payment_mail();

-- One row per attempt, keyed 'payreq:<request>:<attempt>', so a doubled click queues one. For a member who may request
-- payment; the address is the quote's own buyer. An address on the do-not-send list is recorded as SUPPRESSED (0540 guard).
CREATE FUNCTION e3_queue_payment_mail(p_request uuid, p_attempt int, p_from_email text, p_from_name text, p_subject text, p_body text,
                                      p_token_hash bytea)
RETURNS SETOF outbound_message LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_quote uuid;
  v_link bytea;
  v_to text;
BEGIN
  IF NOT app_member_can(app_tenant_id(), 'payment_request.create', 'write')
     OR e3_payment_mail_blocker(p_request) <> 'ok'
     OR EXISTS (SELECT 1 FROM inquiry_setting s WHERE s.tenant_id = app_tenant_id() AND s.sending_paused_at IS NOT NULL) THEN
    RETURN;
  END IF;
  SELECT q.id, q.public_token_hash, lower(coalesce(i.buyer_email, c.email)) INTO v_quote, v_link, v_to
    FROM payment_request r
    JOIN quote q ON q.tenant_id = r.tenant_id AND q.id = r.quote_id
    LEFT JOIN inquiry i ON i.tenant_id = q.tenant_id AND i.id = q.inquiry_id
    LEFT JOIN contact c ON c.tenant_id = q.tenant_id AND c.id = q.contact_id
   WHERE r.tenant_id = app_tenant_id() AND r.id = p_request;
  IF v_to IS NULL OR v_to !~ '^[^@[:space:]]+@[^@[:space:]]+$' THEN
    RETURN;
  END IF;
  UPDATE outbound_message o SET status = 'FAILED', failure_reason = 'link_replaced'
   WHERE o.tenant_id = app_tenant_id() AND o.kind = 'PAYMENT_REQUEST' AND starts_with(o.idempotency_key, 'payreq:' || p_request || ':')
     AND o.status = 'QUEUED' AND NOT e3_payment_mail_link_current(o.body_text);
  -- At most 3 mails for one request in 24 hours. The same words go under the same provider key, so they count once; a mail
  -- the provider clearly refused, a suppressed one and the retired ones never left. A timeout or 5xx may have (as
  -- MAYBE_ACCEPTED in reply-dispatch.ts).
  IF (SELECT count(DISTINCT o.body_text) FROM outbound_message o
       WHERE o.tenant_id = app_tenant_id() AND o.kind = 'PAYMENT_REQUEST' AND starts_with(o.idempotency_key, 'payreq:' || p_request || ':')
         AND o.created_at > now() - interval '24 hours' AND o.body_text <> p_body AND o.status <> 'SUPPRESSED'
         AND (o.status <> 'FAILED' OR o.failure_reason ~ '^(provider_unreachable|provider_rejected:5)')) >= 3 THEN
    RETURN;
  END IF;
  -- no token: the words of an earlier attempt are sent again, and already have theirs
  IF p_token_hash IS NOT NULL THEN
    INSERT INTO quote_link_alias (tenant_id, quote_id, token_hash, for_hash, body_sha)
    VALUES (app_tenant_id(), v_quote, p_token_hash, v_link, sha256(convert_to(p_body, 'UTF8')))
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN QUERY
    INSERT INTO outbound_message (tenant_id, kind, from_email, from_name, to_email, reply_to_email, subject, body_text, idempotency_key)
    VALUES (app_tenant_id(), 'PAYMENT_REQUEST', p_from_email, left(p_from_name, 200), v_to,
            lower(coalesce((SELECT s.reply_to_email FROM inquiry_setting s WHERE s.tenant_id = app_tenant_id()),
                           (SELECT u.email FROM user_account u WHERE u.id = app_user_id()))),
            left(p_subject, 500), p_body, 'payreq:' || p_request || ':' || p_attempt)
    ON CONFLICT DO NOTHING
    RETURNING *;
END $$;

-- As d3_claim_outbound_reply: a claim lasts 2 minutes, and a pause or a later unsubscribe stops a waiting mail.
CREATE FUNCTION e3_claim_payment_mail(p_id uuid, p_provider text) RETURNS SETOF outbound_message
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbound_message o SET provider = p_provider
   WHERE o.tenant_id = app_tenant_id() AND o.id = p_id AND o.kind = 'PAYMENT_REQUEST' AND o.status = 'QUEUED'
     AND (o.provider IS NULL OR (o.provider = p_provider AND o.updated_at < now() - interval '2 minutes'))
     AND app_member_can(app_tenant_id(), 'payment_request.create', 'write')
     AND e3_payment_mail_blocker(split_part(o.idempotency_key, ':', 2)::uuid) = 'ok'
     AND e3_payment_mail_link_current(o.body_text)
     AND NOT EXISTS (SELECT 1 FROM suppression_list s WHERE s.tenant_id = o.tenant_id AND s.email = o.to_email)
     AND NOT EXISTS (SELECT 1 FROM inquiry_setting s WHERE s.tenant_id = o.tenant_id AND s.sending_paused_at IS NOT NULL)
  RETURNING *
$$;

CREATE FUNCTION e3_record_payment_mail(p_id uuid, p_provider_message_id text, p_failure text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbound_message
     SET status = CASE WHEN p_provider_message_id IS NULL THEN 'FAILED' ELSE 'SENT' END,
         provider_message_id = p_provider_message_id,
         failure_reason = CASE WHEN p_provider_message_id IS NULL THEN left(coalesce(p_failure, 'send_failed'), 500) END
   WHERE tenant_id = app_tenant_id() AND id = p_id AND kind = 'PAYMENT_REQUEST' AND status = 'QUEUED' AND provider IS NOT NULL
     AND app_member_can(app_tenant_id(), 'payment_request.create', 'write')
$$;

REVOKE ALL ON FUNCTION e3_queue_payment_mail(uuid, int, text, text, text, text, bytea), e3_claim_payment_mail(uuid, text),
  e3_record_payment_mail(uuid, text, text), e3_payment_mail_blocker(uuid), e3_payment_mail_link_current(text),
  trg_suppression_stops_payment_mail() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION e3_queue_payment_mail(uuid, int, text, text, text, text, bytea), e3_claim_payment_mail(uuid, text),
  e3_record_payment_mail(uuid, text, text), e3_payment_mail_blocker(uuid), e3_payment_mail_link_current(text) TO app_user;
ALTER FUNCTION e3_queue_payment_mail(uuid, int, text, text, text, text, bytea) OWNER TO app_platform;
ALTER FUNCTION e3_claim_payment_mail(uuid, text) OWNER TO app_platform;
ALTER FUNCTION e3_record_payment_mail(uuid, text, text) OWNER TO app_platform;
ALTER FUNCTION e3_payment_mail_blocker(uuid) OWNER TO app_platform;
ALTER FUNCTION e3_payment_mail_link_current(text) OWNER TO app_platform;
ALTER FUNCTION trg_suppression_stops_payment_mail() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;

-- The reminder mail has its own limit: 3 per request in 24 hours. A row is written before the provider is called and marked
-- only if the provider clearly refused it, so a send that may have left (or a process that died) still counts.
CREATE TABLE payment_reminder (
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  payment_request_id uuid NOT NULL,
  refused            boolean NOT NULL DEFAULT false,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_request_id) REFERENCES payment_request (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX payment_reminder_recent ON payment_reminder (tenant_id, payment_request_id, created_at);
SELECT app_secure_tenant_table('payment_reminder', 'SELECT');
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('payment_reminder', 'TENANT', 'E3', false, false, '收款催付邮件的发送次数（每笔 24 小时最多 3 封）；只由函数写入');

GRANT CREATE ON SCHEMA public TO app_platform;
-- NULL: the limit is reached, or the request is not this member's to remind about
CREATE FUNCTION e3_reserve_reminder(p_request uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  IF NOT app_member_can(app_tenant_id(), 'payment_request.create', 'write')
     OR NOT EXISTS (SELECT 1 FROM payment_request r WHERE r.tenant_id = app_tenant_id() AND r.id = p_request) THEN
    RETURN NULL;
  END IF;
  -- two presses at once: the second counts after the first has written its row
  PERFORM pg_advisory_xact_lock(hashtext('payment-reminder:' || p_request));
  IF (SELECT count(*) FROM payment_reminder m
       WHERE m.tenant_id = app_tenant_id() AND m.payment_request_id = p_request AND NOT m.refused AND m.created_at > now() - interval '24 hours') >= 3 THEN
    RETURN NULL;
  END IF;
  INSERT INTO payment_reminder (tenant_id, payment_request_id) VALUES (app_tenant_id(), p_request) RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE FUNCTION e3_reminder_refused(p_id uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE payment_reminder SET refused = true
   WHERE tenant_id = app_tenant_id() AND id = p_id AND app_member_can(app_tenant_id(), 'payment_request.create', 'write')
$$;

REVOKE ALL ON FUNCTION e3_reserve_reminder(uuid), e3_reminder_refused(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION e3_reserve_reminder(uuid), e3_reminder_refused(uuid) TO app_user;
ALTER FUNCTION e3_reserve_reminder(uuid) OWNER TO app_platform;
ALTER FUNCTION e3_reminder_refused(uuid) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
