-- A5-06: staff can refuse a bank transfer that is waiting (wrong slip, money never arrived). The row goes PENDING → FAILED,
-- from which the 0151 guard allows no credit. The staff member's own reason stays in the platform audit log; this column is
-- the only thing about it the merchant reads. topup keeps its row level security and grants; the merchant cannot UPDATE it.
ALTER TABLE topup ADD COLUMN refusal_note text CHECK (length(btrim(refusal_note)) BETWEEN 1 AND 500);
ALTER TABLE topup ADD CONSTRAINT topup_refusal_note_only_when_failed CHECK (refusal_note IS NULL OR (status = 'FAILED' AND method = 'MANUAL'));
-- a merchant inserts a topup as PENDING, so the constraint above also keeps them from writing this note
COMMENT ON COLUMN topup.refusal_note IS '运营拒绝一笔待核对的银行转账时写给商户看的说明；员工的内部原因只记在平台审计里';
