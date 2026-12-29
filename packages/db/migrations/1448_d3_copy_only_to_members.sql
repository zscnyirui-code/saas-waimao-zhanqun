-- D3-11 (security): with no reply-to setting, the copy of a buyer's mail went to whoever replied last, also after that
-- person had been removed from the workspace. Replaces d3_store_inbound_mail (1354); the only change is who gets a copy.
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;
CREATE OR REPLACE FUNCTION d3_store_inbound_mail(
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
  v_setting text;
  v_waiting outbound_message%ROWTYPE;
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

  -- the mailbox a copy goes to: the inquiry setting, else who last replied, else the assignee, else the owner. A person
  -- counts only while an active member of this workspace.
  v_setting := (SELECT lower(s.reply_to_email) FROM inquiry_setting s WHERE s.tenant_id = v_address.tenant_id);
  v_to := lower(coalesce(
    v_setting,
    (SELECT u.email FROM (SELECT o.approved_by FROM outbound_message o
                           WHERE o.tenant_id = v_address.tenant_id AND o.inquiry_id = v_address.inquiry_id AND o.kind = 'REPLY'
                           ORDER BY o.created_at DESC LIMIT 1) last
       JOIN membership m ON m.tenant_id = v_address.tenant_id AND m.user_id = last.approved_by AND m.status = 'ACTIVE'
       JOIN user_account u ON u.id = m.user_id),
    (SELECT u.email FROM inquiry i
       JOIN membership m ON m.tenant_id = i.tenant_id AND m.user_id = i.assignee_id AND m.status = 'ACTIVE'
       JOIN user_account u ON u.id = m.user_id
      WHERE i.tenant_id = v_address.tenant_id AND i.id = v_address.inquiry_id),
    (SELECT u.email FROM membership m JOIN user_account u ON u.id = m.user_id
      WHERE m.tenant_id = v_address.tenant_id AND m.role = 'OWNER' AND m.status = 'ACTIVE' ORDER BY m.created_at LIMIT 1)));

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

  -- a copy still waiting for someone who has since been removed is dropped, and the current mailbox gets its own
  SELECT o.* INTO v_waiting FROM inbound_message m JOIN outbound_message o ON o.tenant_id = m.tenant_id AND o.id = m.copy_message_id
   WHERE m.tenant_id = v_address.tenant_id AND m.inquiry_id = v_address.inquiry_id AND m.provider_email_id = p_email_id
     AND o.status = 'QUEUED' AND o.to_email IS DISTINCT FROM v_setting
     AND EXISTS (SELECT 1 FROM membership ms JOIN user_account u ON u.id = ms.user_id
                  WHERE ms.tenant_id = o.tenant_id AND lower(u.email) = o.to_email AND ms.status <> 'ACTIVE');
  IF FOUND THEN
    UPDATE outbound_message o SET status = 'SUPPRESSED', failure_reason = 'recipient_removed' WHERE o.id = v_waiting.id;
    IF v_to IS NOT NULL AND v_to <> v_from THEN
      INSERT INTO outbound_message (tenant_id, inquiry_id, kind, from_email, from_name, to_email, reply_to_email, subject, body_text, idempotency_key)
      VALUES (v_waiting.tenant_id, v_waiting.inquiry_id, 'FORWARD', v_waiting.from_email, v_waiting.from_name, v_to, v_waiting.reply_to_email,
              v_waiting.subject, v_waiting.body_text, 'forward:' || v_waiting.id)
      RETURNING id INTO v_copy;
      UPDATE outbound_message o SET provider = p_provider WHERE o.id = v_copy AND o.status = 'QUEUED' AND p_provider IS NOT NULL;
      UPDATE inbound_message m SET copy_message_id = v_copy WHERE m.tenant_id = v_address.tenant_id AND m.provider_email_id = p_email_id;
    END IF;
  END IF;

  RETURN QUERY
    SELECT 'stored', v_address.tenant_id, o.id, o.to_email, o.from_name, o.subject, o.body_text, o.reply_to_email
      FROM (SELECT 1) one
      LEFT JOIN inbound_message m ON m.provider_email_id = p_email_id AND m.tenant_id = v_address.tenant_id AND m.inquiry_id = v_address.inquiry_id
      LEFT JOIN outbound_message o ON o.tenant_id = m.tenant_id AND o.id = m.copy_message_id AND o.status = 'QUEUED';
END $$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
