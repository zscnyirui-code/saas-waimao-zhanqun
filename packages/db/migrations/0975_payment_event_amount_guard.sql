-- FIX-FRZ-06-AMT-B：payment_event 金额约束（所有者 2026-12-03 裁定：收款成功必须带金额币种，不符拒收）
-- 只替换触发器函数体，保留原有连接一致、币种一致、received_at 由库盖的逻辑；表、RLS、权限不变。
CREATE OR REPLACE FUNCTION trg_payment_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  IF NEW.kind = 'PAYMENT_SUCCEEDED' AND (NEW.amount_minor IS NULL OR NEW.currency IS NULL) THEN
    RAISE EXCEPTION '收款成功事件必须带金额和币种' USING ERRCODE = '23514';
  END IF;
  IF NEW.payment_request_id IS NOT NULL THEN
    SELECT pr.psp_connection_id, pr.currency, pr.amount_minor INTO r FROM payment_request pr WHERE pr.tenant_id = NEW.tenant_id AND pr.id = NEW.payment_request_id;
    IF FOUND AND r.psp_connection_id IS DISTINCT FROM NEW.psp_connection_id THEN
      RAISE EXCEPTION '事件所属的连接与收款请求的连接不一致' USING ERRCODE = '23514';
    END IF;
    IF FOUND AND NEW.currency IS NOT NULL AND NEW.currency <> r.currency THEN
      RAISE EXCEPTION '事件的币种与收款请求不一致' USING ERRCODE = '23514';
    END IF;
    IF FOUND AND NEW.kind = 'PAYMENT_SUCCEEDED' AND NEW.amount_minor IS DISTINCT FROM r.amount_minor THEN
      RAISE EXCEPTION '收款成功事件的金额与收款请求不一致' USING ERRCODE = '23514';
    END IF;
    IF FOUND AND NEW.kind = 'REFUND_SUCCEEDED' AND NEW.amount_minor IS NOT NULL AND NEW.amount_minor > r.amount_minor THEN
      RAISE EXCEPTION '退款事件的金额超过收款请求金额' USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.received_at := now();
  RETURN NEW;
END $$;
