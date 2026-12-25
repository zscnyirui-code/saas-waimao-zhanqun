-- =====================================================================
-- 1221_a5_airwallex_topup.sql
-- A5-06: crediting an online top-up paid through Airwallex. The signed provider webhook has no member session, so it goes
-- through two narrow definer functions that only the sign-in role (app_auth) may run: a member session cannot credit
-- itself. The workspace always comes from the stored top-up row, never from the webhook. Sandbox top-ups are out of reach.
-- Each provider event is recorded once: ids and the outcome only, no payload.
-- =====================================================================
CREATE TABLE payment_webhook_event (
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  provider    text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{1,39}$'),
  event_id    text NOT NULL CHECK (length(event_id) BETWEEN 1 AND 200),
  topup_id    uuid NOT NULL,
  outcome     text NOT NULL CHECK (outcome IN ('CREDITED', 'CANCELLED', 'MISMATCH', 'IGNORED')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, event_id),
  FOREIGN KEY (tenant_id, topup_id) REFERENCES topup (tenant_id, id)
);
COMMENT ON TABLE payment_webhook_event IS 'A5/E2 支付机构回调事件：每个事件只处理一次，只存编号与处理结果，不存内容。只有平台能读写';
SELECT app_secure_tenant_table('payment_webhook_event', '');
SELECT app_make_append_only('payment_webhook_event');
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('payment_webhook_event', 'TENANT', 'A5', true, false, '支付机构回调事件去重：只存编号与结果；商户与买家端无任何权限');

CREATE FUNCTION a5_credit_airwallex_topup(p_payment_id text, p_amount_minor bigint, p_currency text, p_event_id text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  t       record;
  outcome text;
BEGIN
  SELECT id, tenant_id, amount_minor, currency, status INTO t FROM topup
   WHERE provider = 'airwallex' AND method = 'ONLINE' AND provider_payment_id = p_payment_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'unknown';
  END IF;
  outcome := CASE
    WHEN t.amount_minor IS DISTINCT FROM p_amount_minor OR t.currency IS DISTINCT FROM p_currency THEN 'MISMATCH'
    WHEN t.status = 'PENDING' THEN 'CREDITED'
    ELSE 'IGNORED' END;
  INSERT INTO payment_webhook_event (tenant_id, provider, event_id, topup_id, outcome)
  VALUES (t.tenant_id, 'airwallex', p_event_id, t.id, outcome)
  ON CONFLICT (provider, event_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'duplicate';
  END IF;
  IF outcome = 'CREDITED' THEN
    -- 0151: the status change records the TOPUP ledger entry, once per top-up
    UPDATE topup SET status = 'CREDITED' WHERE tenant_id = t.tenant_id AND id = t.id;
  END IF;
  RETURN lower(outcome);
END $$;

CREATE FUNCTION a5_cancel_airwallex_topup(p_payment_id text, p_event_id text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  t       record;
  outcome text;
BEGIN
  SELECT id, tenant_id, status INTO t FROM topup
   WHERE provider = 'airwallex' AND method = 'ONLINE' AND provider_payment_id = p_payment_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'unknown';
  END IF;
  outcome := CASE WHEN t.status = 'PENDING' THEN 'CANCELLED' ELSE 'IGNORED' END;
  INSERT INTO payment_webhook_event (tenant_id, provider, event_id, topup_id, outcome)
  VALUES (t.tenant_id, 'airwallex', p_event_id, t.id, outcome)
  ON CONFLICT (provider, event_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'duplicate';
  END IF;
  IF outcome = 'CANCELLED' THEN
    UPDATE topup SET status = 'CANCELLED' WHERE tenant_id = t.tenant_id AND id = t.id;
  END IF;
  RETURN lower(outcome);
END $$;

-- For the server timer: unpaid orders of the last 7 days, so a webhook that never arrived does not lose a payment.
-- Ids and amounts only.
CREATE FUNCTION a5_pending_airwallex_topups()
RETURNS TABLE (topup_id uuid, payment_id text, amount_minor bigint, currency text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT id, provider_payment_id, amount_minor, currency FROM topup
   WHERE provider = 'airwallex' AND method = 'ONLINE' AND status = 'PENDING' AND created_at > now() - interval '7 days'
   ORDER BY created_at
   LIMIT 200
$$;

REVOKE ALL ON FUNCTION a5_credit_airwallex_topup(text, bigint, text, text), a5_cancel_airwallex_topup(text, text),
  a5_pending_airwallex_topups() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a5_credit_airwallex_topup(text, bigint, text, text), a5_cancel_airwallex_topup(text, text),
  a5_pending_airwallex_topups() TO app_auth;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a5_credit_airwallex_topup(text, bigint, text, text) OWNER TO app_platform;
ALTER FUNCTION a5_cancel_airwallex_topup(text, text) OWNER TO app_platform;
ALTER FUNCTION a5_pending_airwallex_topups() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
