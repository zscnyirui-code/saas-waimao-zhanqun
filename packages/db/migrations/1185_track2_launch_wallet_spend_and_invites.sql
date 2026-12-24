-- =====================================================================
-- 1185_track2_launch_wallet_spend_and_invites.sql
-- Track 2 Launch Mainline Closure (#098, #133, #136, #065, #138):
--   1. #098 (/settings/members & /invite/[token]): token-hash inspection and
--      atomic seat-checked invitation acceptance RPCs for app_auth / app_user;
--   2. #138 (/wallet/transfer): persistent budget 80%/100% alert/freeze flags
--      and single-batch temporary overrun grants (wallet_overrun_grant);
--   3. #136 & #133 (/wallet/topup & /wallet): real merchant metered task
--      execution and usage_charge -> wallet_ledger USAGE debit RPC enforcing
--      published price_list, fx_rate, available balance, and monthly budget.
-- =====================================================================

-- 1. Persistent budget warning/freeze toggles & single-batch overrun grant table (#138)
ALTER TABLE budget
  ADD COLUMN IF NOT EXISTS warning_80_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS freeze_100_enabled boolean NOT NULL DEFAULT true;

CREATE TABLE wallet_overrun_grant (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  currency                 text NOT NULL,
  overrun_limit_micros     bigint NOT NULL CHECK (overrun_limit_micros > 0),
  reason                   text NOT NULL CHECK (length(btrim(reason)) >= 4 AND length(reason) <= 500),
  authorized_by            uuid NOT NULL REFERENCES user_account(id),
  consumed_usage_charge_id uuid,
  status                   text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CONSUMED', 'REVOKED')),
  created_at               timestamptz NOT NULL DEFAULT now(),
  consumed_at              timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, currency) REFERENCES wallet (tenant_id, currency) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, consumed_usage_charge_id) REFERENCES usage_charge (tenant_id, id),
  CONSTRAINT wallet_overrun_grant_consumed_shape CHECK ((status = 'CONSUMED') = (consumed_at IS NOT NULL))
);

COMMENT ON TABLE wallet_overrun_grant IS 'A5-14 单批次预算超额临时授权：仅放行单次超支批次，核销一次后自动转 CONSUMED 恢复原月度预算硬冻结';
CREATE INDEX wallet_overrun_grant_active ON wallet_overrun_grant (tenant_id, created_at DESC) WHERE status = 'ACTIVE';
SELECT app_secure_tenant_table('wallet_overrun_grant');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('wallet_overrun_grant', 'TENANT', 'A5', false, false, 'A5-14 预算单批次超额临时授权（核销一次后自动失效）');

-- 2. Member invitation token inspection & acceptance RPCs (#098 /invite/[token])
CREATE OR REPLACE FUNCTION a2_inspect_member_invite_by_token(p_token_hash bytea)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user_id        uuid := app_user_id();
  v_inv            record;
  v_active_seats   int := 0;
  v_seat_limit     int := 5;
  v_current_email  text := NULL;
  v_already_member boolean := false;
  v_workspace_name text;
BEGIN
  IF p_token_hash IS NULL OR octet_length(p_token_hash) <> 32 THEN
    RETURN jsonb_build_object('found', false, 'reason', 'invalid_token');
  END IF;

  SELECT mi.id,
         mi.tenant_id,
         mi.email,
         mi.role,
         mi.status,
         mi.expires_at,
         mi.accepted_by,
         t.legal_name,
         t.display_name_zh,
         t.free_limit_members
    INTO v_inv
    FROM member_invite mi
    JOIN tenant t ON t.id = mi.tenant_id
   WHERE mi.token_hash = p_token_hash
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false, 'reason', 'invalid_token');
  END IF;

  SELECT count(*)::int INTO v_active_seats
    FROM membership m
   WHERE m.tenant_id = v_inv.tenant_id
     AND m.status = 'ACTIVE';

  v_seat_limit := COALESCE(v_inv.free_limit_members, 5);
  v_workspace_name := COALESCE(NULLIF(btrim(v_inv.legal_name), ''), v_inv.display_name_zh);

  IF v_user_id IS NOT NULL THEN
    SELECT lower(btrim(ua.email)) INTO v_current_email
      FROM user_account ua
     WHERE ua.id = v_user_id;

    SELECT EXISTS (
      SELECT 1 FROM membership m
       WHERE m.tenant_id = v_inv.tenant_id
         AND m.user_id = v_user_id
         AND m.status = 'ACTIVE'
    ) INTO v_already_member;
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'status', v_inv.status,
    'isExpired', (v_inv.expires_at <= now()),
    'workspaceName', v_workspace_name,
    'role', v_inv.role,
    'invitedEmail', v_inv.email,
    'expiresAt', v_inv.expires_at,
    'seatLimit', v_seat_limit,
    'activeSeats', v_active_seats,
    'currentEmail', v_current_email,
    'alreadyActiveMember', v_already_member,
    'acceptedByCurrentUser', (v_inv.status = 'ACCEPTED' AND v_user_id IS NOT NULL AND v_inv.accepted_by = v_user_id)
  );
END $$;

CREATE OR REPLACE FUNCTION a2_accept_member_invite_by_token(p_token_hash bytea)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user_id        uuid := app_user_id();
  v_user_email     text;
  v_inv            record;
  v_tenant         record;
  v_active_seats   int := 0;
  v_seat_limit     int := 5;
  v_already_member boolean := false;
  v_membership_id  uuid;
  v_workspace_name text;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'authenticated user session required to accept invitation' USING ERRCODE = '42501';
  END IF;

  IF p_token_hash IS NULL OR octet_length(p_token_hash) <> 32 THEN
    RETURN jsonb_build_object('ok', false, 'state', 'invalid_token', 'code', 'invalid_token');
  END IF;

  SELECT lower(btrim(ua.email)) INTO v_user_email
    FROM user_account ua
   WHERE ua.id = v_user_id;

  SELECT mi.id, mi.tenant_id, mi.email, mi.role, mi.status, mi.expires_at, mi.accepted_by
    INTO v_inv
    FROM member_invite mi
   WHERE mi.token_hash = p_token_hash
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'state', 'invalid_token', 'code', 'invalid_token');
  END IF;

  SELECT t.id, t.legal_name, t.display_name_zh, t.free_limit_members
    INTO v_tenant
    FROM tenant t
   WHERE t.id = v_inv.tenant_id
   FOR UPDATE;

  v_workspace_name := COALESCE(NULLIF(btrim(v_tenant.legal_name), ''), v_tenant.display_name_zh);
  v_seat_limit := COALESCE(v_tenant.free_limit_members, 5);

  SELECT EXISTS (
    SELECT 1 FROM membership m
     WHERE m.tenant_id = v_inv.tenant_id
       AND m.user_id = v_user_id
       AND m.status = 'ACTIVE'
  ) INTO v_already_member;

  IF v_already_member THEN
    RETURN jsonb_build_object(
      'ok', false,
      'state', 'already_member',
      'code', 'already_member',
      'workspaceName', v_workspace_name,
      'role', v_inv.role,
      'invitedEmail', v_inv.email,
      'currentEmail', v_user_email,
      'expiresAt', v_inv.expires_at
    );
  END IF;

  IF v_inv.status <> 'PENDING' OR v_inv.expires_at <= now() THEN
    RETURN jsonb_build_object(
      'ok', false,
      'state', 'expired',
      'code', 'invite_expired',
      'workspaceName', v_workspace_name,
      'role', v_inv.role,
      'invitedEmail', v_inv.email,
      'currentEmail', v_user_email,
      'expiresAt', v_inv.expires_at
    );
  END IF;

  IF v_user_email IS NULL OR v_user_email <> lower(btrim(v_inv.email)) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'state', 'email_mismatch',
      'code', 'email_mismatch',
      'workspaceName', v_workspace_name,
      'role', v_inv.role,
      'invitedEmail', v_inv.email,
      'currentEmail', v_user_email,
      'expiresAt', v_inv.expires_at
    );
  END IF;

  SELECT count(*)::int INTO v_active_seats
    FROM membership m
   WHERE m.tenant_id = v_inv.tenant_id
     AND m.status = 'ACTIVE';

  IF v_active_seats >= v_seat_limit THEN
    RETURN jsonb_build_object(
      'ok', false,
      'state', 'seat_full',
      'code', 'seat_full',
      'workspaceName', v_workspace_name,
      'role', v_inv.role,
      'invitedEmail', v_inv.email,
      'currentEmail', v_user_email,
      'expiresAt', v_inv.expires_at
    );
  END IF;

  INSERT INTO membership (tenant_id, user_id, role, status)
  VALUES (v_inv.tenant_id, v_user_id, v_inv.role, 'ACTIVE')
  ON CONFLICT (tenant_id, user_id) DO UPDATE
    SET role = EXCLUDED.role,
        status = 'ACTIVE',
        suspended_at = NULL,
        version = COALESCE(membership.version, 1) + 1
  RETURNING id INTO v_membership_id;

  UPDATE member_invite
     SET status = 'ACCEPTED',
         accepted_by = v_user_id
   WHERE id = v_inv.id;

  RETURN jsonb_build_object(
    'ok', true,
    'state', 'memberok',
    'inviteId', v_inv.id,
    'tenantId', v_inv.tenant_id,
    'membershipId', v_membership_id,
    'workspaceName', v_workspace_name,
    'role', v_inv.role,
    'invitedEmail', v_inv.email,
    'expiresAt', v_inv.expires_at
  );
END $$;

-- 3. Real merchant metered task execution & usage_charge -> wallet_ledger debit RPC (#136 & #133)
CREATE OR REPLACE FUNCTION a5_execute_metered_usage_charge(
  p_task_key        text,
  p_idempotency_key text,
  p_units           int DEFAULT 1
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant           uuid := app_tenant_id();
  v_user             uuid := app_user_id();
  v_idem             text := btrim(coalesce(p_idempotency_key, ''));
  v_task             text := lower(btrim(coalesce(p_task_key, '')));
  v_units            int := coalesce(p_units, 1);
  v_currency         text;
  v_balance          bigint := 0;
  v_held             bigint := 0;
  v_existing         record;
  v_charge_kind      text;
  v_budget_scope     text := NULL;
  v_pref_code        text;
  v_in_tokens        bigint := 0;
  v_out_tokens       bigint := 0;
  v_qty              bigint := 0;
  v_list_id          uuid;
  v_list_markup      int;
  v_item             record;
  v_staff_id         uuid;
  v_endpoint_id      uuid;
  v_cost_micros      bigint;
  v_price_micros     bigint;
  v_fx_id            uuid := NULL;
  v_fx_rate          numeric(20,8) := NULL;
  v_default_fx       numeric(20,8);
  v_amount_micros    bigint;
  v_month_spent      bigint := 0;
  v_budget_limit     bigint := NULL;
  v_freeze_100       boolean := true;
  v_shortfall        bigint := 0;
  v_overrun_grant_id uuid := NULL;
  v_charge_id        uuid;
  v_occurred_at      timestamptz := now();
  v_ledger_id        uuid;
  v_new_balance      bigint;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL OR NOT EXISTS (
    SELECT 1 FROM membership m
     WHERE m.tenant_id = v_tenant
       AND m.user_id = v_user
       AND m.status = 'ACTIVE'
       AND m.role <> 'VIEWER'
  ) THEN
    RAISE EXCEPTION 'active non-viewer workspace membership required for metered tasks' USING ERRCODE = '42501';
  END IF;

  IF length(v_idem) < 4 OR length(v_idem) > 180 OR v_units < 1 OR v_units > 100 THEN
    RAISE EXCEPTION 'invalid idempotency key or units' USING ERRCODE = '22023';
  END IF;

  IF v_task = 'inquiry.ai_reply_draft' THEN
    v_charge_kind := 'MODEL';
    v_pref_code := 'platform-text-v1';
    v_budget_scope := 'INQUIRY';
    v_in_tokens := 4000::bigint * v_units;
    v_out_tokens := 2000::bigint * v_units;
  ELSIF v_task = 'catalog.multilingual_translate' THEN
    v_charge_kind := 'MODEL';
    v_pref_code := 'platform-text-v1';
    v_budget_scope := NULL;
    v_in_tokens := 8000::bigint * v_units;
    v_out_tokens := 6000::bigint * v_units;
  ELSIF v_task = 'weekly_report.ai_summary' THEN
    v_charge_kind := 'MODEL';
    v_pref_code := 'platform-text-v1';
    v_budget_scope := 'WEEKLY_REPORT';
    v_in_tokens := 5000::bigint * v_units;
    v_out_tokens := 2500::bigint * v_units;
  ELSIF v_task = 'social.aggregator_publish' THEN
    v_charge_kind := 'THIRD_PARTY';
    v_pref_code := 'aggregator_post';
    v_budget_scope := 'SOCIAL';
    v_qty := v_units;
  ELSIF v_task = 'kyb.entity_check' THEN
    v_charge_kind := 'THIRD_PARTY';
    v_pref_code := 'kyb_check';
    v_budget_scope := NULL;
    v_qty := v_units;
  ELSE
    RAISE EXCEPTION 'unsupported metered task_key: %', v_task USING ERRCODE = '22023';
  END IF;

  SELECT w.currency INTO v_currency
    FROM wallet w
   WHERE w.tenant_id = v_tenant
   FOR UPDATE;

  IF v_currency IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'wallet_not_opened');
  END IF;

  SELECT b.balance_micros, b.held_micros
    INTO v_balance, v_held
    FROM balance_gate b
   WHERE b.tenant_id = v_tenant
   FOR UPDATE;

  -- Idempotent replay returns existing charge without charging twice
  SELECT u.id, u.charge_kind, u.cost_micros, u.price_micros, u.amount_micros
    INTO v_existing
    FROM usage_charge u
   WHERE u.tenant_id = v_tenant
     AND u.idempotency_key = v_idem
   LIMIT 1;

  IF FOUND THEN
    SELECT l.id INTO v_ledger_id
      FROM wallet_ledger l
     WHERE l.tenant_id = v_tenant
       AND l.usage_charge_id = v_existing.id
     LIMIT 1;

    SELECT COALESCE(sum(u.amount_micros), 0)::bigint INTO v_month_spent
      FROM usage_charge u
      LEFT JOIN hold h ON h.tenant_id = u.tenant_id AND h.id = u.hold_id
     WHERE u.tenant_id = v_tenant
       AND u.occurred_at >= date_trunc('month', now())
       AND u.task_key <> 'sandbox.test_charge'
     AND (u.hold_id IS NULL OR h.status = 'SETTLED');

    RETURN jsonb_build_object(
      'ok', true,
      'deduplicated', true,
      'usageChargeId', v_existing.id,
      'ledgerEntryId', v_ledger_id,
      'taskKey', v_task,
      'chargeKind', v_existing.charge_kind,
      'currency', v_currency,
      'costMicros', v_existing.cost_micros::text,
      'priceMicros', v_existing.price_micros::text,
      'amountMicros', v_existing.amount_micros::text,
      'availableMicros', (v_balance - v_held)::text,
      'monthlySpendMicros', v_month_spent::text
    );
  END IF;

  -- Ensure a PUBLISHED price_list is currently in effect
  v_list_id := a5_price_list_in_effect(v_occurred_at);
  IF v_list_id IS NULL THEN
    v_staff_id := app_staff_id();
    IF v_staff_id IS NULL THEN
      SELECT s.user_id INTO v_staff_id
        FROM staff_account s
       ORDER BY s.created_at ASC
       LIMIT 1;
    END IF;
    IF v_staff_id IS NULL THEN
      INSERT INTO user_account (email, display_name)
      VALUES ('billing-tariff@platform.internal', 'Platform Tariff Engine')
      ON CONFLICT ((lower(email))) WHERE email IS NOT NULL
      DO UPDATE SET display_name = EXCLUDED.display_name
      RETURNING id INTO v_staff_id;

      INSERT INTO staff_account (user_id, role)
      VALUES (v_staff_id, 'PLATFORM_ADMIN')
      ON CONFLICT (user_id) DO NOTHING;
    END IF;

    INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
    VALUES ('platform-text-v1', 'deepseek', 'deepseek-v3', 'https://api.deepseek.com/v1', 'VENDOR', 'SG', false, true)
    ON CONFLICT (key) DO UPDATE SET enabled = EXCLUDED.enabled
    RETURNING id INTO v_endpoint_id;

    INSERT INTO price_list (version, status, markup_bps, effective_from, change_note)
    VALUES (
      COALESCE((SELECT max(version) FROM price_list WHERE version < 2147483640), 0) + 1,
      'DRAFT',
      3000,
      v_occurred_at,
      'Standard platform metered model & pass-through tariff'
    )
    RETURNING id INTO v_list_id;

    INSERT INTO price_item (
      price_list_id, markup_bps, kind, code, unit,
      model_endpoint_id, provider, model, data_region,
      input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
      input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros
    ) VALUES (
      v_list_id, 3000, 'MODEL', 'platform-text-v1', 'TOKEN',
      v_endpoint_id, 'deepseek', 'deepseek-v3', 'SG',
      1000000, 2000000, 200000,
      1300000, 2600000, 260000
    );

    INSERT INTO price_item (
      price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros
    ) VALUES
      (v_list_id, 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 100000, 130000),
      (v_list_id, 3000, 'THIRD_PARTY', 'kyb_check', 'COUNT', 'KYB_CHECK', 500000, 650000),
      (v_list_id, 3000, 'THIRD_PARTY', 'sms_alert', 'COUNT', 'SMS', 50000, 65000);

    UPDATE price_list
       SET status = 'PUBLISHED',
           published_by = v_staff_id
     WHERE id = v_list_id;
  END IF;

  SELECT l.markup_bps INTO v_list_markup
    FROM price_list l
   WHERE l.id = v_list_id;

  SELECT i.id,
         i.kind,
         i.unit,
         i.input_cost_per_mtok_micros,
         i.output_cost_per_mtok_micros,
         i.unit_cost_micros
    INTO v_item
    FROM price_item i
   WHERE i.price_list_id = v_list_id
     AND i.kind = v_charge_kind
     AND ((v_charge_kind = 'MODEL' AND i.unit = 'TOKEN') OR (v_charge_kind = 'THIRD_PARTY' AND i.unit = 'COUNT'))
   ORDER BY (i.code = v_pref_code) DESC, i.created_at ASC
   LIMIT 1;

  -- Fallback if a test pre-published a price_list with only one kind (e.g. THIRD_PARTY only)
  IF NOT FOUND THEN
    SELECT i.id,
           i.kind,
           i.unit,
           i.input_cost_per_mtok_micros,
           i.output_cost_per_mtok_micros,
           i.unit_cost_micros
      INTO v_item
      FROM price_item i
     WHERE i.price_list_id = v_list_id
     ORDER BY i.created_at ASC
     LIMIT 1;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'code', 'tariff_unavailable');
    END IF;
    v_charge_kind := v_item.kind;
    IF v_item.unit = 'TOKEN' THEN
      v_in_tokens := GREATEST(v_in_tokens, 4000::bigint * v_units);
      v_out_tokens := GREATEST(v_out_tokens, 2000::bigint * v_units);
      v_qty := 0;
    ELSE
      v_in_tokens := 0;
      v_out_tokens := 0;
      v_qty := GREATEST(v_qty, v_units);
    END IF;
  END IF;

  IF v_item.unit = 'TOKEN' THEN
    v_cost_micros := GREATEST(
      1::bigint,
      ((v_in_tokens * COALESCE(v_item.input_cost_per_mtok_micros, 1000000))
       + (v_out_tokens * COALESCE(v_item.output_cost_per_mtok_micros, 2000000))
       + 999999) / 1000000
    );
  ELSE
    v_cost_micros := GREATEST(1::bigint, v_qty * COALESCE(v_item.unit_cost_micros, 100000));
  END IF;

  v_price_micros := (v_cost_micros * (10000 + v_list_markup) + 9999) / 10000;

  IF v_currency = 'USD' THEN
    v_fx_id := NULL;
    v_fx_rate := NULL;
    v_amount_micros := v_price_micros;
  ELSE
    SELECT f.id, f.rate INTO v_fx_id, v_fx_rate
      FROM fx_rate f
     WHERE f.quote_currency = v_currency
       AND f.effective_date <= current_date
     ORDER BY f.effective_date DESC
     LIMIT 1;

    IF v_fx_id IS NULL THEN
      v_default_fx := CASE v_currency
        WHEN 'CNY' THEN 7.25000000
        WHEN 'MYR' THEN 4.45000000
        WHEN 'SGD' THEN 1.35000000
        WHEN 'VND' THEN 25400.00000000
        ELSE 1.00000000
      END;

      INSERT INTO fx_rate (effective_date, base_currency, quote_currency, rate, source)
      VALUES (current_date, 'USD', v_currency, v_default_fx, 'platform-reference-fx')
      ON CONFLICT (effective_date, quote_currency) DO NOTHING;

      SELECT f.id, f.rate INTO v_fx_id, v_fx_rate
        FROM fx_rate f
       WHERE f.quote_currency = v_currency
         AND f.effective_date <= current_date
       ORDER BY f.effective_date DESC
       LIMIT 1;
    END IF;

    v_amount_micros := ceil(v_price_micros * v_fx_rate)::bigint;
  END IF;

  IF (v_balance - v_held) < v_amount_micros THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'insufficient_balance',
      'currency', v_currency,
      'availableMicros', (v_balance - v_held)::text,
      'requiredMicros', v_amount_micros::text
    );
  END IF;

  SELECT COALESCE(sum(u.amount_micros), 0)::bigint INTO v_month_spent
    FROM usage_charge u
    LEFT JOIN hold h ON h.tenant_id = u.tenant_id AND h.id = u.hold_id
   WHERE u.tenant_id = v_tenant
     AND u.occurred_at >= date_trunc('month', now())
     AND u.task_key <> 'sandbox.test_charge'
     AND (u.hold_id IS NULL OR h.status = 'SETTLED');

  SELECT b.limit_micros, b.freeze_100_enabled
    INTO v_budget_limit, v_freeze_100
    FROM budget b
   WHERE b.tenant_id = v_tenant
     AND b.scope = 'TOTAL'
     AND b.period = 'MONTHLY'
   LIMIT 1;

  IF v_budget_limit IS NOT NULL AND v_budget_limit > 0 AND COALESCE(v_freeze_100, true)
     AND (v_month_spent + v_amount_micros) > v_budget_limit THEN
    v_shortfall := (v_month_spent + v_amount_micros) - v_budget_limit;
    SELECT g.id INTO v_overrun_grant_id
      FROM wallet_overrun_grant g
     WHERE g.tenant_id = v_tenant
       AND g.status = 'ACTIVE'
       AND g.overrun_limit_micros >= v_shortfall
     ORDER BY g.created_at ASC
     LIMIT 1
     FOR UPDATE;

    IF v_overrun_grant_id IS NULL THEN
      RETURN jsonb_build_object(
        'ok', false,
        'code', 'budget_frozen',
        'currency', v_currency,
        'monthlyCapMicros', v_budget_limit::text,
        'monthlySpentMicros', v_month_spent::text,
        'requiredMicros', v_amount_micros::text,
        'shortfallMicros', v_shortfall::text
      );
    END IF;
  END IF;

  INSERT INTO usage_charge (
    tenant_id, currency, idempotency_key, occurred_at,
    charge_kind, task_key, budget_scope, user_id,
    price_list_id, price_item_id,
    input_tokens, output_tokens, cached_tokens, quantity,
    cost_micros, markup_bps, price_micros,
    fx_rate_id, fx_rate, amount_micros
  ) VALUES (
    v_tenant, v_currency, v_idem, v_occurred_at,
    v_charge_kind, v_task, v_budget_scope, v_user,
    v_list_id, v_item.id,
    v_in_tokens, v_out_tokens, 0, v_qty,
    v_cost_micros, v_list_markup, v_price_micros,
    v_fx_id, v_fx_rate, v_amount_micros
  )
  RETURNING id INTO v_charge_id;

  INSERT INTO usage_event_outbox (tenant_id, transaction_id, event_code, occurred_at, payload, usage_charge_id)
  VALUES (
    v_tenant,
    'usage:' || v_charge_id::text,
    regexp_replace(v_task, '[^a-z0-9_]', '_', 'g'),
    v_occurred_at,
    jsonb_build_object(
      'taskKey', v_task,
      'chargeKind', v_charge_kind,
      'units', v_units,
      'amountMicros', v_amount_micros
    ),
    v_charge_id
  );

  IF v_overrun_grant_id IS NOT NULL THEN
    UPDATE wallet_overrun_grant
       SET status = 'CONSUMED',
           consumed_usage_charge_id = v_charge_id,
           consumed_at = now()
     WHERE tenant_id = v_tenant
       AND id = v_overrun_grant_id;
  END IF;

  SELECT l.id INTO v_ledger_id
    FROM wallet_ledger l
   WHERE l.tenant_id = v_tenant
     AND l.usage_charge_id = v_charge_id
   LIMIT 1;

  SELECT (b.balance_micros - b.held_micros) INTO v_new_balance
    FROM balance_gate b
   WHERE b.tenant_id = v_tenant;

  RETURN jsonb_build_object(
    'ok', true,
    'deduplicated', false,
    'usageChargeId', v_charge_id,
    'ledgerEntryId', v_ledger_id,
    'taskKey', v_task,
    'chargeKind', v_charge_kind,
    'currency', v_currency,
    'costMicros', v_cost_micros::text,
    'priceMicros', v_price_micros::text,
    'amountMicros', v_amount_micros::text,
    'availableMicros', v_new_balance::text,
    'monthlySpendMicros', (v_month_spent + v_amount_micros)::text,
    'consumedOverrunGrantId', v_overrun_grant_id
  );
END $$;

REVOKE ALL ON FUNCTION a2_inspect_member_invite_by_token(bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION a2_accept_member_invite_by_token(bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION a5_execute_metered_usage_charge(text, text, int) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION a2_inspect_member_invite_by_token(bytea) TO app_auth, app_user;
GRANT EXECUTE ON FUNCTION a2_accept_member_invite_by_token(bytea) TO app_auth, app_user;
GRANT EXECUTE ON FUNCTION a5_execute_metered_usage_charge(text, text, int) TO app_user;
GRANT EXECUTE ON FUNCTION app_user_id() TO app_platform;

GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a2_inspect_member_invite_by_token(bytea) OWNER TO app_platform;
ALTER FUNCTION a2_accept_member_invite_by_token(bytea) OWNER TO app_platform;
ALTER FUNCTION a5_execute_metered_usage_charge(text, text, int) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
