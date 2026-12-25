-- =====================================================================
-- 1286_a5_airwallex_topup.sql  (placeholder number)
-- A5-06: online credit top-up paid through Airwallex. The signed provider webhook has no member session, so everything goes
-- through narrow definer functions that only the sign-in role (app_auth) may run: a member session cannot credit itself.
-- The workspace always comes from the stored top-up row, never from the webhook.
--   airwallex          real keys
--   airwallex_sandbox  sandbox keys: only the test workspace qa-synthetic-a, spendable only by the sandbox test charge,
--                      and not counted as the first top-up of business verification
-- Each provider event is recorded once: ids, amounts and the outcome only, no payload. Refunds, disputes, mismatches and
-- money for a closed order are what Ops has to look at.
-- =====================================================================
CREATE TABLE payment_webhook_event (
  tenant_id    uuid NOT NULL REFERENCES tenant(id),
  provider     text NOT NULL CHECK (provider IN ('airwallex', 'airwallex_sandbox')),
  event_id     text NOT NULL CHECK (length(event_id) BETWEEN 1 AND 200),
  topup_id     uuid NOT NULL,
  outcome      text NOT NULL CHECK (outcome IN ('CREDITED', 'CANCELLED', 'EXPIRED', 'IGNORED', 'MISMATCH', 'LATE_PAYMENT', 'REFUND', 'DISPUTE')),
  event_name   text CHECK (length(event_name) <= 100),
  object_id    text CHECK (length(object_id) <= 200),
  amount_minor bigint CHECK (amount_minor >= 0),
  currency     text CHECK (length(currency) <= 3),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, event_id),
  FOREIGN KEY (tenant_id, topup_id) REFERENCES topup (tenant_id, id)
);
COMMENT ON TABLE payment_webhook_event IS 'A5/E2 支付机构回调事件：每个事件只处理一次，只存编号、金额与处理结果，不存内容。只有平台能读写';
SELECT app_secure_tenant_table('payment_webhook_event', '');
SELECT app_make_append_only('payment_webhook_event');
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('payment_webhook_event', 'TENANT', 'A5', true, false, '支付机构回调事件去重与异常记录：商户与买家端无任何权限');

-- Returns: unknown | mismatch | credited | late_payment | ignored | duplicate
CREATE FUNCTION a5_credit_airwallex_topup(p_provider text, p_payment_id text, p_order_ref text, p_amount_minor bigint, p_currency text, p_event_id text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  t       record;
  outcome text;
BEGIN
  SELECT x.id, x.tenant_id, x.amount_minor, x.currency, x.status INTO t
    FROM topup x JOIN tenant w ON w.id = x.tenant_id
   WHERE x.provider = p_provider AND p_provider IN ('airwallex', 'airwallex_sandbox') AND x.method = 'ONLINE'
     AND x.provider_payment_id = p_payment_id
     AND (p_provider = 'airwallex' OR w.slug = 'qa-synthetic-a')
     FOR UPDATE OF x;
  IF NOT FOUND THEN
    RETURN 'unknown';
  END IF;
  outcome := CASE
    WHEN p_order_ref IS DISTINCT FROM t.id::text OR p_amount_minor IS DISTINCT FROM t.amount_minor
      OR p_currency IS DISTINCT FROM t.currency THEN 'MISMATCH'
    WHEN t.status = 'PENDING' THEN 'CREDITED'
    WHEN t.status IN ('CANCELLED', 'EXPIRED', 'FAILED') THEN 'LATE_PAYMENT'
    ELSE 'IGNORED' END;
  INSERT INTO payment_webhook_event (tenant_id, provider, event_id, topup_id, outcome, amount_minor, currency)
  VALUES (t.tenant_id, p_provider, p_event_id, t.id, outcome, p_amount_minor, p_currency)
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

-- An order that can no longer be paid: cancelled at the provider, or expired unpaid
CREATE FUNCTION a5_close_airwallex_topup(p_provider text, p_payment_id text, p_status text, p_event_id text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  t       record;
  outcome text;
BEGIN
  IF p_status NOT IN ('CANCELLED', 'EXPIRED') THEN
    RAISE EXCEPTION 'status must be CANCELLED or EXPIRED';
  END IF;
  SELECT id, tenant_id, status INTO t FROM topup
   WHERE provider = p_provider AND p_provider IN ('airwallex', 'airwallex_sandbox') AND method = 'ONLINE'
     AND provider_payment_id = p_payment_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'unknown';
  END IF;
  outcome := CASE WHEN t.status = 'PENDING' THEN p_status ELSE 'IGNORED' END;
  INSERT INTO payment_webhook_event (tenant_id, provider, event_id, topup_id, outcome)
  VALUES (t.tenant_id, p_provider, p_event_id, t.id, outcome)
  ON CONFLICT (provider, event_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'duplicate';
  END IF;
  IF outcome <> 'IGNORED' THEN
    UPDATE topup SET status = p_status WHERE tenant_id = t.tenant_id AND id = t.id;
  END IF;
  RETURN lower(outcome);
END $$;

-- A refund or dispute on a top-up payment: recorded for Ops. No money moves here.
CREATE FUNCTION a5_record_airwallex_reversal(p_provider text, p_payment_id text, p_kind text, p_event_name text,
  p_object_id text, p_amount_minor bigint, p_currency text, p_event_id text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  t record;
BEGIN
  IF p_kind NOT IN ('REFUND', 'DISPUTE') THEN
    RAISE EXCEPTION 'kind must be REFUND or DISPUTE';
  END IF;
  SELECT id, tenant_id INTO t FROM topup
   WHERE provider = p_provider AND p_provider IN ('airwallex', 'airwallex_sandbox') AND method = 'ONLINE'
     AND provider_payment_id = p_payment_id;
  IF NOT FOUND THEN
    RETURN 'unknown';
  END IF;
  INSERT INTO payment_webhook_event (tenant_id, provider, event_id, topup_id, outcome, event_name, object_id, amount_minor, currency)
  VALUES (t.tenant_id, p_provider, p_event_id, t.id, p_kind, left(p_event_name, 100), left(p_object_id, 200), p_amount_minor, p_currency)
  ON CONFLICT (provider, event_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'duplicate';
  END IF;
  RETURN lower(p_kind);
END $$;

-- For the server's own re-read: every unpaid order, oldest first. A mismatched order waits for Ops and is left out.
CREATE FUNCTION a5_pending_airwallex_topups(p_provider text)
RETURNS TABLE (topup_id uuid, payment_id text, amount_minor bigint, currency text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id, t.provider_payment_id, t.amount_minor, t.currency, t.created_at FROM topup t
   WHERE t.provider = p_provider AND p_provider IN ('airwallex', 'airwallex_sandbox') AND t.method = 'ONLINE' AND t.status = 'PENDING'
     AND NOT EXISTS (SELECT 1 FROM payment_webhook_event e
                      WHERE e.tenant_id = t.tenant_id AND e.topup_id = t.id AND e.outcome = 'MISMATCH')
   ORDER BY t.created_at
   LIMIT 200
$$;

-- 0965 as it was, except that a sandbox payment is not the first top-up
CREATE OR REPLACE FUNCTION trg_kyb_submit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'app_user' AND NEW.status IN ('IN_REVIEW', 'SUBMITTED') AND OLD.status NOT IN ('IN_REVIEW', 'SUBMITTED') THEN
    IF NOT EXISTS (SELECT 1 FROM topup t WHERE t.tenant_id = NEW.tenant_id AND t.status = 'CREDITED'
                    AND t.provider IS DISTINCT FROM 'airwallex_sandbox') THEN
      RAISE EXCEPTION '企业验证要先有一笔已入账的充值（R-063）' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION a5_credit_airwallex_topup(text, text, text, bigint, text, text),
  a5_close_airwallex_topup(text, text, text, text),
  a5_record_airwallex_reversal(text, text, text, text, text, bigint, text, text),
  a5_pending_airwallex_topups(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a5_credit_airwallex_topup(text, text, text, bigint, text, text),
  a5_close_airwallex_topup(text, text, text, text),
  a5_record_airwallex_reversal(text, text, text, text, text, bigint, text, text),
  a5_pending_airwallex_topups(text) TO app_auth;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a5_credit_airwallex_topup(text, text, text, bigint, text, text) OWNER TO app_platform;
ALTER FUNCTION a5_close_airwallex_topup(text, text, text, text) OWNER TO app_platform;
ALTER FUNCTION a5_record_airwallex_reversal(text, text, text, text, text, bigint, text, text) OWNER TO app_platform;
ALTER FUNCTION a5_pending_airwallex_topups(text) OWNER TO app_platform;

-- 1178 as it was, plus airwallex_sandbox: that money too can only be spent by a sandbox test charge
SET LOCAL ROLE app_platform;
CREATE OR REPLACE FUNCTION a5_sandbox_credit_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_sandbox   bigint;
  v_available bigint;
BEGIN
  SELECT COALESCE(sum(l.amount_micros), 0) INTO v_sandbox
    FROM wallet_ledger l
    LEFT JOIN topup t ON t.tenant_id = l.tenant_id AND t.id = l.topup_id
    LEFT JOIN usage_charge u ON u.tenant_id = l.tenant_id AND u.id = l.usage_charge_id
   WHERE l.tenant_id = NEW.tenant_id AND (t.provider IN ('sandbox', 'airwallex_sandbox') OR u.task_key = 'sandbox.test_charge')
     AND NOT EXISTS (SELECT 1 FROM wallet_ledger r WHERE r.tenant_id = l.tenant_id AND r.reverses_entry_id = l.id);
  SELECT b.balance_micros - b.held_micros INTO v_available FROM balance_gate b WHERE b.tenant_id = NEW.tenant_id;
  IF v_sandbox < 0 OR (v_sandbox > 0 AND v_available < v_sandbox) THEN
    RAISE EXCEPTION 'sandbox credit can only be spent by a sandbox test charge' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
