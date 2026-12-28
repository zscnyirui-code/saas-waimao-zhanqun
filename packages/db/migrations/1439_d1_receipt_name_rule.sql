-- 1439_d1_receipt_name_rule.sql
-- The buyer's inquiry confirmation names the merchant by the same rule as every other buyer mail. Same function as 1421
-- except for that name; signature, rights and search_path are unchanged, and no role gets new table access.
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
  -- the same rule as apps/admin/src/server/buyer-seller-name.ts (`name`): a saved name in the buyer's language. A Chinese
  -- buyer: the Chinese brand, else the Chinese legal name. Anyone else: a name without Chinese characters if one is saved,
  -- legal names before display names. A private company name leaves only the workspace's own names.
  WITH saved AS (
    SELECT t.legal_name, t.display_name_zh,
           CASE WHEN p.field_visibility->>'companyName' = 'private' THEN '{}'::jsonb ELSE coalesce(p.legal_names, '{}') END AS legal_names,
           CASE WHEN p.field_visibility->>'companyName' = 'private' THEN '{}'::jsonb ELSE coalesce(p.short_names, '{}') END AS short_names
      FROM tenant t LEFT JOIN company_profile p ON p.tenant_id = t.id WHERE t.id = v_inquiry.tenant_id
  ), candidate AS (
    -- source 1: legal names, then the workspace's legal name; source 2: display names, then the workspace's display name
    SELECT n.source, n.key,
           row_number() OVER (ORDER BY n.source, array_position(ARRAY['en', 'zh-CN', 'vi'], n.key) NULLS LAST, n.workspace, n.key COLLATE "C") AS position,
           regexp_replace(translate(n.name, E'<>\r\n\t', '     '), '^\s+|\s+$', '', 'g') AS name
      FROM saved s CROSS JOIN LATERAL (
        SELECT 1 AS source, 0 AS workspace, e.key, e.value AS name FROM jsonb_each_text(s.legal_names) e
        UNION ALL SELECT 1, 1, NULL, s.legal_name
        UNION ALL SELECT 2, 0, e.key, e.value FROM jsonb_each_text(s.short_names) e
        UNION ALL SELECT 2, 1, NULL, s.display_name_zh
      ) n
  ), marked AS (
    SELECT c.*, c.name ~ '[\u2E80-\u2FDF\u3005\u3007\u3021-\u3029\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\U00020000-\U000323AF]' AS han
      FROM candidate c WHERE c.name <> ''
  )
  SELECT left(m.name, 200) INTO v_name FROM marked m
   ORDER BY CASE
              WHEN NOT p_chinese THEN m.han::int
              WHEN m.han AND m.source = 2 AND m.key = 'zh-CN' THEN 0
              WHEN m.han THEN m.source
              ELSE 3
            END, m.position
   LIMIT 1;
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
