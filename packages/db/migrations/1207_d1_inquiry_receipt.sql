-- D1-08: one automatic confirmation to the buyer of a website inquiry. The public intake runs as app_public and may not read
-- the inquiry or write mail, so these two functions queue that one row and store what the mail provider answered.
-- Nothing the buyer typed goes into the mail; '{{company}}' is the merchant's own name.
CREATE FUNCTION d1_queue_inquiry_receipt(p_idempotency_key text, p_from_email text, p_subject text, p_body text, p_chinese boolean, p_provider text)
RETURNS SETOF outbound_message LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_inquiry inquiry%ROWTYPE;
  v_name text;
  v_reply_to text;
BEGIN
  SELECT * INTO v_inquiry FROM inquiry i
   WHERE i.tenant_id = app_tenant_id() AND i.channel = 'WEB_FORM' AND i.idempotency_key = p_idempotency_key
     AND NOT i.is_test AND i.status <> 'SPAM' AND lower(i.buyer_email) ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$';
  IF NOT FOUND OR EXISTS (SELECT 1 FROM inquiry_setting s WHERE s.tenant_id = v_inquiry.tenant_id AND s.sending_paused_at IS NOT NULL) THEN
    RETURN;
  END IF;
  SELECT left(btrim(CASE WHEN p_chinese THEN coalesce(t.display_name_zh, t.legal_name) ELSE coalesce(t.legal_name, t.display_name_zh) END), 200)
    INTO v_name FROM tenant t WHERE t.id = v_inquiry.tenant_id;
  SELECT lower(coalesce(
           (SELECT s.reply_to_email FROM inquiry_setting s WHERE s.tenant_id = v_inquiry.tenant_id),
           (SELECT u.email FROM membership m JOIN user_account u ON u.id = m.user_id
             WHERE m.tenant_id = v_inquiry.tenant_id AND m.role = 'OWNER' AND m.status = 'ACTIVE' ORDER BY m.created_at LIMIT 1)))
    INTO v_reply_to;
  RETURN QUERY
    WITH queued AS (
      INSERT INTO outbound_message (tenant_id, inquiry_id, kind, from_email, from_name, to_email, reply_to_email, subject, body_text, idempotency_key)
      VALUES (v_inquiry.tenant_id, v_inquiry.id, 'RECEIPT', p_from_email, v_name, lower(v_inquiry.buyer_email), v_reply_to,
              left(replace(p_subject, '{{company}}', v_name), 500), replace(p_body, '{{company}}', v_name), 'receipt:' || v_inquiry.id)
      ON CONFLICT DO NOTHING
      RETURNING *
    )
    SELECT * FROM queued;
  IF p_provider IS NOT NULL THEN
    UPDATE outbound_message SET provider = p_provider
     WHERE tenant_id = v_inquiry.tenant_id AND inquiry_id = v_inquiry.id AND kind = 'RECEIPT' AND status = 'QUEUED' AND provider IS NULL;
  END IF;
END $$;

CREATE FUNCTION d1_record_inquiry_receipt(p_id uuid, p_provider_message_id text, p_failure text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbound_message
     SET status = CASE WHEN p_provider_message_id IS NULL THEN 'FAILED' ELSE 'SENT' END,
         provider_message_id = p_provider_message_id,
         failure_reason = CASE WHEN p_provider_message_id IS NULL THEN left(coalesce(p_failure, 'send_failed'), 500) END
   WHERE tenant_id = app_tenant_id() AND id = p_id AND kind = 'RECEIPT' AND status = 'QUEUED' AND provider IS NOT NULL
$$;

REVOKE ALL ON FUNCTION d1_queue_inquiry_receipt(text, text, text, text, boolean, text), d1_record_inquiry_receipt(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION d1_queue_inquiry_receipt(text, text, text, text, boolean, text), d1_record_inquiry_receipt(uuid, text, text) TO app_public;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION d1_queue_inquiry_receipt(text, text, text, text, boolean, text) OWNER TO app_platform;
ALTER FUNCTION d1_record_inquiry_receipt(uuid, text, text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
