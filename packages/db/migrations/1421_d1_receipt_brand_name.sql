-- 1421_d1_receipt_brand_name.sql
-- The buyer's inquiry confirmation names the merchant by its brand name in the mail's language. Same function as 1207
-- except for that name; signature, owner and grants are unchanged, and no role gets new table access.
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;
CREATE OR REPLACE FUNCTION d1_queue_inquiry_receipt(p_idempotency_key text, p_from_email text, p_subject text, p_body text, p_chinese boolean, p_provider text)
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
  -- the saved brand name in the mail's language (the rule of apps/admin/src/server/company-names.ts), else the name used before
  SELECT left(btrim(translate(coalesce(
           CASE
             WHEN p.field_visibility->>'companyName' = 'private' THEN NULL
             WHEN p_chinese THEN coalesce(nullif(btrim(p.short_names->>'zh-CN'), ''), nullif(btrim(p.short_names->>'en'), ''))
             ELSE (SELECT c.name
                     FROM unnest(ARRAY[p.short_names->>'en', p.short_names->>'zh-CN', p.short_names->>'vi',
                                       p.legal_names->>'en', p.legal_names->>'zh-CN', p.legal_names->>'vi']) WITH ORDINALITY AS c(name, position)
                    WHERE btrim(c.name) <> '' AND (c.name ~ '[A-Za-z]' OR c.name !~ '[㐀-鿿豈-﫿]')
                    ORDER BY c.position LIMIT 1)
           END,
           CASE WHEN p_chinese THEN coalesce(t.display_name_zh, t.legal_name) ELSE coalesce(t.legal_name, t.display_name_zh) END), E'<>\r\n\t', '     ')), 200)
    INTO v_name FROM tenant t LEFT JOIN company_profile p ON p.tenant_id = t.id WHERE t.id = v_inquiry.tenant_id;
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
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
