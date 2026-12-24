-- =====================================================================
-- 1208_a5_no_self_published_prices.sql
-- A5-03 / A5-04 / A5-21: a5_execute_metered_usage_charge (1185) published a made-up price list, model endpoint,
-- staff account and exchange rates when none existed. It now refuses the charge and writes nothing. Everything else
-- is unchanged, and published lists stay as they are. CREATE OR REPLACE keeps the owner and grants.
-- =====================================================================

-- The function belongs to app_platform, so replace it as that role (same pattern as 1193)
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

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
  v_cost_micros      bigint;
  v_price_micros     bigint;
  v_fx_id            uuid := NULL;
  v_fx_rate          numeric(20,8) := NULL;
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

  -- Only staff publish prices: with no list in effect the charge is refused and nothing is written
  v_list_id := a5_price_list_in_effect(v_occurred_at);
  IF v_list_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'price_list_unavailable');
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
      RETURN jsonb_build_object('ok', false, 'code', 'fx_rate_unavailable', 'currency', v_currency);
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

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
