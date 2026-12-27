-- D3-11: a buyer's reply comes back into the inquiry thread. Only used when an inbound mail domain is configured: the
-- reply-to of the confirmation and of a member's reply then becomes an unguessable per-inquiry address on that domain.
CREATE TABLE inquiry_reply_address (
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  inquiry_id uuid NOT NULL,
  token      text NOT NULL CONSTRAINT inquiry_reply_address_token_uq UNIQUE CHECK (token ~ '^[0-9a-f]{32}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, inquiry_id),
  FOREIGN KEY (tenant_id, inquiry_id) REFERENCES inquiry (tenant_id, id) ON DELETE CASCADE
);
COMMENT ON TABLE inquiry_reply_address IS 'D3-11 per-inquiry reply address; the token is the only thing that routes an inbound mail to a workspace';
SELECT app_secure_tenant_table('inquiry_reply_address', 'SELECT');

CREATE TABLE inbound_message (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  inquiry_id        uuid NOT NULL,
  provider_email_id text NOT NULL CONSTRAINT inbound_message_provider_uq UNIQUE CHECK (length(provider_email_id) BETWEEN 1 AND 200),
  from_email        text NOT NULL CHECK (length(from_email) BETWEEN 3 AND 320),
  subject           text NOT NULL CHECK (length(subject) <= 500),
  body_text         text NOT NULL CHECK (length(body_text) <= 50000),
  attachment_names  jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(attachment_names) = 'array' AND length(attachment_names::text) <= 10000),
  automatic         boolean NOT NULL DEFAULT false,
  sender_unverified boolean NOT NULL DEFAULT false,
  copy_message_id   uuid,
  received_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, inquiry_id) REFERENCES inquiry (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, copy_message_id) REFERENCES outbound_message (tenant_id, id) ON DELETE SET NULL (copy_message_id)
);
CREATE INDEX inbound_message_by_inquiry ON inbound_message (tenant_id, inquiry_id, received_at);
COMMENT ON TABLE inbound_message IS 'D3-11 mail a buyer sent to an inquiry''s reply address, stored as text. Deleted with the inquiry';
COMMENT ON COLUMN inbound_message.from_email IS 'PII';
COMMENT ON COLUMN inbound_message.subject IS 'PII';
COMMENT ON COLUMN inbound_message.body_text IS 'PII';
COMMENT ON COLUMN inbound_message.attachment_names IS 'PII: file names only, the files are not stored';
SELECT app_secure_tenant_table('inbound_message', 'SELECT');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('inquiry_reply_address', 'TENANT', 'D3', false, false, '每条询盘的专用回复地址随机串；买家端无任何权限'),
  ('inbound_message', 'TENANT', 'D3', false, false, '买家发到专用回复地址的来信（纯文本）；买家端无任何权限，只经定义者函数写入');

-- The sending transaction names the inbound domain in app.inbound_mail_domain; without it nothing changes.
CREATE FUNCTION trg_outbound_message_reply_address() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_domain text := lower(nullif(current_setting('app.inbound_mail_domain', true), ''));
  v_token text;
BEGIN
  IF v_domain IS NULL OR v_domain !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' THEN
    RETURN NEW;
  END IF;
  INSERT INTO inquiry_reply_address (tenant_id, inquiry_id, token)
  VALUES (NEW.tenant_id, NEW.inquiry_id, replace(gen_random_uuid()::text, '-', ''))
  ON CONFLICT (tenant_id, inquiry_id) DO NOTHING;
  SELECT token INTO v_token FROM inquiry_reply_address WHERE tenant_id = NEW.tenant_id AND inquiry_id = NEW.inquiry_id;
  NEW.reply_to_email := 'r-' || v_token || '@' || v_domain;
  RETURN NEW;
END $$;
CREATE TRIGGER outbound_message_reply_address BEFORE INSERT ON outbound_message
  FOR EACH ROW WHEN (NEW.kind IN ('RECEIPT', 'REPLY')) EXECUTE FUNCTION trg_outbound_message_reply_address();

-- The webhook runs as app_public with no workspace: the token alone decides it. Stores the message once, queues the copy
-- to the merchant's own mailbox and writes the in-app notice. A repeated event returns the copy that may still be unsent.
CREATE FUNCTION d3_store_inbound_mail(
  p_token text, p_email_id text, p_from text, p_subject text, p_body text, p_attachments jsonb,
  p_automatic boolean, p_unverified boolean, p_platform_from text, p_copy_subject text, p_copy_body text, p_provider text)
RETURNS TABLE (outcome text, tenant_id uuid, copy_id uuid, to_email text, from_name text, subject text, body_text text, reply_to_email text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_address inquiry_reply_address%ROWTYPE;
  v_id uuid;
  v_copy uuid;
  v_to text;
  v_from text := lower(p_from);
BEGIN
  SELECT * INTO v_address FROM inquiry_reply_address a WHERE a.token = p_token;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unknown', NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  PERFORM set_config('app.tenant_id', v_address.tenant_id::text, true);
  -- one reply address is processed one event at a time, so a redelivery cannot race the first delivery
  PERFORM pg_advisory_xact_lock(hashtextextended('d3_inbound:' || p_token, 0));

  IF NOT EXISTS (SELECT 1 FROM inbound_message m WHERE m.provider_email_id = p_email_id) THEN
    -- a flood or a mail loop stops here
    IF (SELECT count(*) FROM inbound_message m WHERE m.tenant_id = v_address.tenant_id AND m.inquiry_id = v_address.inquiry_id
          AND m.received_at > now() - interval '1 day') >= 50 THEN
      RETURN QUERY SELECT 'dropped', v_address.tenant_id, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text;
      RETURN;
    END IF;
    INSERT INTO inbound_message (tenant_id, inquiry_id, provider_email_id, from_email, subject, body_text, attachment_names, automatic, sender_unverified)
    VALUES (v_address.tenant_id, v_address.inquiry_id, p_email_id, v_from, left(p_subject, 500), left(p_body, 50000), p_attachments,
            p_automatic, p_unverified)
    RETURNING id INTO v_id;

    -- the same mailbox that was the reply-to before: the inquiry setting, else who last replied, else the owner
    v_to := lower(coalesce(
      (SELECT s.reply_to_email FROM inquiry_setting s WHERE s.tenant_id = v_address.tenant_id),
      (SELECT u.email FROM outbound_message o JOIN user_account u ON u.id = o.approved_by
        WHERE o.tenant_id = v_address.tenant_id AND o.inquiry_id = v_address.inquiry_id AND o.kind = 'REPLY' ORDER BY o.created_at DESC LIMIT 1),
      (SELECT u.email FROM membership m JOIN user_account u ON u.id = m.user_id
        WHERE m.tenant_id = v_address.tenant_id AND m.role = 'OWNER' AND m.status = 'ACTIVE' ORDER BY m.created_at LIMIT 1)));
    -- the merchant writing in from that mailbox gets no copy of their own mail
    IF v_to IS NOT NULL AND v_to <> v_from THEN
      INSERT INTO outbound_message (tenant_id, inquiry_id, kind, from_email, from_name, to_email, reply_to_email, subject, body_text, idempotency_key)
      VALUES (v_address.tenant_id, v_address.inquiry_id, 'FORWARD', lower(p_platform_from), left(v_from, 200), v_to,
              CASE WHEN v_from ~ '^[^@[:space:]]+@[^@[:space:]]+$' THEN v_from END,
              left(p_copy_subject, 500), left(p_copy_body, 50000), 'forward:' || v_id)
      RETURNING id INTO v_copy;
      UPDATE outbound_message o SET provider = p_provider WHERE o.id = v_copy AND o.status = 'QUEUED' AND p_provider IS NOT NULL;
      UPDATE inbound_message m SET copy_message_id = v_copy WHERE m.id = v_id;
    END IF;

    IF NOT p_automatic THEN
      INSERT INTO notification (tenant_id, user_id, template_key, payload, status, dedupe_key, event_type)
      SELECT m.tenant_id, m.user_id, 'inquiry.buyer_replied', jsonb_strip_nulls(jsonb_build_object('inquiryId', i.id, 'country', i.buyer_country)),
             'DELIVERED', 'inquiry.buyer_replied:' || v_id, 'inquiry.buyer_replied'
        FROM inquiry i
        JOIN membership m ON m.tenant_id = i.tenant_id AND m.status = 'ACTIVE' AND m.role IN ('OWNER', 'ADMIN', 'SALES')
        JOIN tenant t ON t.id = m.tenant_id
       WHERE i.tenant_id = v_address.tenant_id AND i.id = v_address.inquiry_id
         AND (m.role <> 'SALES' OR NOT t.sales_sees_own_inquiries_only OR m.user_id IS NOT DISTINCT FROM i.assignee_id)
      ON CONFLICT (tenant_id, user_id, dedupe_key) DO NOTHING;
    END IF;
  END IF;

  RETURN QUERY
    SELECT 'stored', v_address.tenant_id, o.id, o.to_email, o.from_name, o.subject, o.body_text, o.reply_to_email
      FROM (SELECT 1) one
      LEFT JOIN inbound_message m ON m.provider_email_id = p_email_id AND m.tenant_id = v_address.tenant_id AND m.inquiry_id = v_address.inquiry_id
      LEFT JOIN outbound_message o ON o.tenant_id = m.tenant_id AND o.id = m.copy_message_id AND o.status = 'QUEUED';
END $$;

CREATE FUNCTION d3_inbound_address_known(p_token text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM inquiry_reply_address WHERE token = p_token)
$$;

CREATE FUNCTION d3_record_inbound_copy(p_id uuid, p_provider_message_id text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbound_message SET status = 'SENT', provider_message_id = p_provider_message_id
   WHERE tenant_id = app_tenant_id() AND id = p_id AND kind = 'FORWARD' AND status = 'QUEUED' AND provider IS NOT NULL
$$;

REVOKE ALL ON FUNCTION trg_outbound_message_reply_address(), d3_inbound_address_known(text), d3_record_inbound_copy(uuid, text),
  d3_store_inbound_mail(text, text, text, text, text, jsonb, boolean, boolean, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION d3_inbound_address_known(text), d3_record_inbound_copy(uuid, text),
  d3_store_inbound_mail(text, text, text, text, text, jsonb, boolean, boolean, text, text, text, text) TO app_public;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION trg_outbound_message_reply_address() OWNER TO app_platform;
ALTER FUNCTION d3_inbound_address_known(text) OWNER TO app_platform;
ALTER FUNCTION d3_record_inbound_copy(uuid, text) OWNER TO app_platform;
ALTER FUNCTION d3_store_inbound_mail(text, text, text, text, text, jsonb, boolean, boolean, text, text, text, text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
