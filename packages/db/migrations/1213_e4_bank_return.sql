-- =====================================================================
-- 1213_e4_bank_return.sql · E4-03 银行转账收款的退款记录
-- 银行转账进来的钱由商户自己在银行退回，平台不动钱。这里只记商户的所有者或财务经两步验证写下的
-- 金额、日期、银行流水号、原因；退款总额不超过这笔收款实收金额。只增不改。
-- =====================================================================

CREATE TABLE bank_return (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),          -- 不级联：财务记录比租户留得久
  payment_request_id uuid NOT NULL,
  currency           text NOT NULL,
  amount_minor       bigint NOT NULL CHECK (amount_minor > 0),
  returned_on        date NOT NULL,
  bank_reference     text NOT NULL CHECK (bank_reference ~ '^[A-Z0-9][A-Z0-9_/-]{3,63}$'),
  reason             text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  recorded_by        uuid NOT NULL REFERENCES user_account(id),
  recorded_mfa_at    timestamptz NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, bank_reference),                              -- 一笔汇出流水只记一次
  FOREIGN KEY (tenant_id, payment_request_id, currency) REFERENCES payment_request (tenant_id, id, currency)
);
CREATE INDEX bank_return_by_request ON bank_return (tenant_id, payment_request_id);

COMMENT ON TABLE bank_return IS 'E4-03 银行转账收款的退款记录：商户自己在银行退回后，由所有者或财务经两步验证登记；平台不动钱。清理依据：财务记录，随租户保留';
COMMENT ON COLUMN bank_return.reason IS 'PII：商户填写的退款原因';

CREATE FUNCTION trg_bank_return_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
  v_received bigint;
  v_returned bigint;
BEGIN
  PERFORM e_require_member(NEW.tenant_id, NEW.recorded_by, ARRAY['refund.create'], '登记银行退款');
  PERFORM e_require_recent_mfa(NEW.recorded_mfa_at, '登记银行退款');
  -- 锁住这笔收款，并发的两条记录排队核对总额
  SELECT pr.method, pr.status, pr.amount_minor INTO r FROM payment_request pr
  WHERE pr.tenant_id = NEW.tenant_id AND pr.id = NEW.payment_request_id FOR UPDATE;
  IF NOT FOUND OR r.method <> 'BANK_TRANSFER' OR r.status <> 'SUCCEEDED' THEN
    RAISE EXCEPTION '只能登记已收到的银行转账收款的退款';
  END IF;
  SELECT greatest(r.amount_minor, coalesce(sum(c.amount_minor), 0)) INTO v_received FROM bank_transfer_claim c
  WHERE c.tenant_id = NEW.tenant_id AND c.payment_request_id = NEW.payment_request_id AND c.status = 'ACCEPTED';
  SELECT coalesce(sum(b.amount_minor), 0) INTO v_returned FROM bank_return b
  WHERE b.tenant_id = NEW.tenant_id AND b.payment_request_id = NEW.payment_request_id;
  IF v_returned + NEW.amount_minor > v_received THEN
    RAISE EXCEPTION '退款总额（已记 %，本次 %）超过实收金额 %', v_returned, NEW.amount_minor, v_received USING ERRCODE = '23514';
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER bank_return_guard BEFORE INSERT ON bank_return
  FOR EACH ROW EXECUTE FUNCTION trg_bank_return_guard();

SELECT app_secure_tenant_table('bank_return', 'SELECT, INSERT');
SELECT app_make_append_only('bank_return');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('bank_return', 'TENANT', 'E4', true, false, '银行转账收款的退款记录：商户自己退款后登记，平台不动钱；买家端无任何权限');
