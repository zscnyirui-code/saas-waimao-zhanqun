-- 1433 · A5-04 低余额提醒带上剩余金额：站内通知和邮件要说出还剩多少。只改载荷，触发条件与收件人同 1396。
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE OR REPLACE FUNCTION a6_on_wallet_spend() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_before bigint := NEW.balance_after_micros - NEW.amount_micros;
  v_low bigint;
BEGIN
  SELECT low_balance_threshold_micros INTO v_low FROM wallet WHERE tenant_id = NEW.tenant_id AND currency = NEW.currency;
  IF v_before > 0 AND NEW.balance_after_micros <= 0 THEN
    PERFORM a6_emit(NEW.tenant_id, 'wallet.empty', 'wallet.empty:' || NEW.id, jsonb_build_object('currency', NEW.currency), ARRAY['wallet.manage']);
  ELSIF v_low > 0 AND v_before > v_low AND NEW.balance_after_micros <= v_low THEN
    PERFORM a6_emit(NEW.tenant_id, 'wallet.low_balance', 'wallet.low:' || NEW.id,
                    jsonb_build_object('currency', NEW.currency, 'available_micros', NEW.balance_after_micros), ARRAY['wallet.manage']);
  END IF;
  RETURN NULL;
END $$;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
