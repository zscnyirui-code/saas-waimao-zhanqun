-- 1178_a5_sandbox_topup_confirm.sql
-- 沙盒支付确认：把本租户一笔 provider = 'sandbox' 的待支付充值标为已入账。
-- 应用角色对 topup 只有读和新建（0151），入账是平台的事，所以走这个只认沙盒单据的函数；真实通道的单据它碰不到。
-- 只有 PENDING 能变成 CREDITED，余额由 0151 的触发器记一条 TOPUP 流水：重复确认、并发确认都只入账一次。
CREATE FUNCTION a5_confirm_sandbox_topup(p_payment_id text)
RETURNS TABLE (topup_id uuid, status text, credited_at timestamptz, newly_credited boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := app_tenant_id();
  v_new    boolean;
BEGIN
  IF v_tenant IS NULL OR NOT EXISTS (
    SELECT 1 FROM membership m
     WHERE m.tenant_id = v_tenant AND m.user_id = app_user_id() AND m.status = 'ACTIVE' AND m.role IN ('OWNER', 'ADMIN', 'FINANCE')
  ) THEN
    RAISE EXCEPTION 'finance role in this workspace required' USING ERRCODE = '42501';
  END IF;

  UPDATE topup t SET status = 'CREDITED'
   WHERE t.tenant_id = v_tenant AND t.method = 'ONLINE' AND t.provider = 'sandbox'
     AND t.provider_payment_id = p_payment_id AND t.status = 'PENDING';
  v_new := FOUND;

  RETURN QUERY
    SELECT t.id, t.status, t.credited_at, v_new FROM topup t
     WHERE t.tenant_id = v_tenant AND t.method = 'ONLINE' AND t.provider = 'sandbox' AND t.provider_payment_id = p_payment_id;
END $$;

REVOKE ALL ON FUNCTION a5_confirm_sandbox_topup(text) FROM PUBLIC;

-- 沙盒测试扣费的专用价目：永远是草稿，不公布、不生效，正式计价碰不到它；只有 task_key = 'sandbox.test_charge' 的消耗能用它。
SET LOCAL ROLE app_platform;
INSERT INTO price_list (id, version, effective_from, change_note)
VALUES ('5a4d0000-0000-4000-8000-000000000001', 2147483647, now(), 'SANDBOX test price, no real money');
INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
VALUES ('5a4d0000-0000-4000-8000-000000000002', '5a4d0000-0000-4000-8000-000000000001', 3000, 'THIRD_PARTY', 'sandbox:test-charge', 'COUNT',
        'AGGREGATOR_POST', 1000000, 1300000);
RESET ROLE;
ALTER TABLE price_list ADD CONSTRAINT price_list_sandbox_private
  CHECK (id <> '5a4d0000-0000-4000-8000-000000000001' OR status = 'DRAFT');

-- 与 0151 相同，只多一条：沙盒测试扣费必须用上面的专用价目，其他消耗照旧必须用当时生效的价目表
CREATE OR REPLACE FUNCTION a5_usage_charge_apply() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
BEGIN
  IF NEW.price_list_id IS DISTINCT FROM (CASE WHEN NEW.task_key = 'sandbox.test_charge'
       THEN '5a4d0000-0000-4000-8000-000000000001'::uuid ELSE a5_price_list_in_effect(NEW.occurred_at) END) THEN
    RAISE EXCEPTION '这笔消耗没有按发生时生效的价目版本计价（A5-04：已发生的用量按当时的价目结算）';
  END IF;
  PERFORM 1 FROM balance_gate b WHERE b.tenant_id = NEW.tenant_id FOR UPDATE;
  IF NEW.hold_id IS NOT NULL THEN
    SELECT h.status INTO v_status FROM hold h WHERE h.tenant_id = NEW.tenant_id AND h.id = NEW.hold_id;
    IF v_status IS DISTINCT FROM 'ACTIVE' THEN
      RAISE EXCEPTION '冻结已经结束，不能再往它名下记消耗';
    END IF;
  ELSE
    INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, usage_charge_id, idempotency_key)
    VALUES (NEW.tenant_id, NEW.currency, 'USAGE', -NEW.amount_micros, NEW.id, 'usage_charge:' || NEW.id);
  END IF;
  RETURN NULL;
END $$;

-- 沙盒余额只能由沙盒测试扣费花掉：提交时，可用余额不得低于还没花掉的沙盒余额，沙盒余额也不得为负。
-- 没有沙盒充值的租户，沙盒余额恒为 0，规则等同于原来的“可用余额不为负”。
CREATE FUNCTION a5_sandbox_credit_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_sandbox   bigint;
  v_available bigint;
BEGIN
  SELECT COALESCE(sum(l.amount_micros), 0) INTO v_sandbox
    FROM wallet_ledger l
    LEFT JOIN topup t ON t.tenant_id = l.tenant_id AND t.id = l.topup_id
    LEFT JOIN usage_charge u ON u.tenant_id = l.tenant_id AND u.id = l.usage_charge_id
   WHERE l.tenant_id = NEW.tenant_id AND (t.provider = 'sandbox' OR u.task_key = 'sandbox.test_charge')
     AND NOT EXISTS (SELECT 1 FROM wallet_ledger r WHERE r.tenant_id = l.tenant_id AND r.reverses_entry_id = l.id);
  SELECT b.balance_micros - b.held_micros INTO v_available FROM balance_gate b WHERE b.tenant_id = NEW.tenant_id;
  IF v_sandbox < 0 OR (v_sandbox > 0 AND v_available < v_sandbox) THEN
    RAISE EXCEPTION 'sandbox credit can only be spent by a sandbox test charge' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION a5_sandbox_credit_guard() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER sandbox_credit_guard AFTER UPDATE ON balance_gate
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION a5_sandbox_credit_guard();

GRANT EXECUTE ON FUNCTION a5_confirm_sandbox_topup(text) TO app_user;
GRANT EXECUTE ON FUNCTION app_user_id() TO app_platform;

-- 换属主要求新属主在 schema 上有 CREATE，只在本事务里临时给
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a5_confirm_sandbox_topup(text) OWNER TO app_platform;
ALTER FUNCTION a5_sandbox_credit_guard() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
