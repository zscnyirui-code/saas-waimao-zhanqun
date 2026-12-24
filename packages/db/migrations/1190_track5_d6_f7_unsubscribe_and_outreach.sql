-- =====================================================================
-- 1190_track5_d6_f7_unsubscribe_and_outreach.sql · Track 5 (F7-02..04)
-- 1. outreach_declared_contact: 增加 unsubscribed_at 时间戳记录公开退订时刻；
-- 2. outreach_sequence: 增加 sent_count 与 last_dispatched_at 记录经人工确认后的真实外发投递回执计数；
-- 3. f7_public_unsubscribe_contact: 无会话公开一键退订受控 RPC（由 HMAC 签名退订路由调用，属主 app_platform）。
-- =====================================================================

ALTER TABLE outreach_declared_contact
  ADD COLUMN IF NOT EXISTS unsubscribed_at timestamptz;

ALTER TABLE outreach_sequence
  ADD COLUMN IF NOT EXISTS sent_count         int NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
  ADD COLUMN IF NOT EXISTS last_dispatched_at timestamptz;

CREATE OR REPLACE FUNCTION f7_public_unsubscribe_contact(
  p_tenant_id   uuid,
  p_sequence_id uuid,
  p_email       text
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_added boolean := false;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'f7_public_unsubscribe_contact requires p_tenant_id' USING ERRCODE = '22023';
  END IF;

  IF length(v_email) > 320 OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+$' THEN
    RAISE EXCEPTION 'invalid unsubscribe email: %', v_email USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM tenant t WHERE t.id = p_tenant_id) THEN
    RETURN false;
  END IF;

  UPDATE outreach_declared_contact
     SET explicit_opt_in = false,
         unsubscribed_at = COALESCE(unsubscribed_at, now())
   WHERE tenant_id = p_tenant_id
     AND buyer_email_norm = v_email;

  UPDATE trade_show_lead
     SET outreach_consent = false
   WHERE tenant_id = p_tenant_id
     AND lower(btrim(buyer_email)) = v_email;

  INSERT INTO suppression_list (tenant_id, email, reason, note, created_by)
  VALUES (p_tenant_id, v_email, 'UNSUBSCRIBE', 'Public 1-click unsubscribe link', NULL)
  ON CONFLICT (tenant_id, email) DO NOTHING
  RETURNING true INTO v_added;

  IF coalesce(v_added, false) THEN
    IF p_sequence_id IS NOT NULL THEN
      UPDATE outreach_sequence
         SET unsubscribed_count = unsubscribed_count + 1
       WHERE tenant_id = p_tenant_id
         AND id = p_sequence_id;
    END IF;

    UPDATE outreach_sequence
       SET eligible_contacts_count = GREATEST(0, eligible_contacts_count - 1),
           enrolled_count = CASE
             WHEN status = 'ACTIVE' THEN GREATEST(0, enrolled_count - 1)
             ELSE 0
           END,
           status = CASE
             WHEN status = 'ACTIVE' AND GREATEST(0, enrolled_count - 1) = 0 THEN 'PAUSED'
             ELSE status
           END
     WHERE tenant_id = p_tenant_id;
  END IF;

  RETURN coalesce(v_added, false);
END $$;

COMMENT ON FUNCTION f7_public_unsubscribe_contact(uuid, uuid, text) IS
  'F7-03: 经服务端 HMAC 签名令牌核验后执行的公开一键退订函数，将收件人写入租户 suppression_list 并标记自有名单退订';

REVOKE ALL ON FUNCTION f7_public_unsubscribe_contact(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION f7_public_unsubscribe_contact(uuid, uuid, text) TO app_auth, app_user;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION f7_public_unsubscribe_contact(uuid, uuid, text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
