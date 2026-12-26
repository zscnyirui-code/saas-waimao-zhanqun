-- A4-12: what a decision tells the merchant. NEEDS_INFO: the chosen items and the note written for the merchant;
-- REJECTED: the reason written for the merchant (note). Kept apart from decision_reason, which is the reviewers'
-- internal basis and is never shown to the merchant. Cleared when the status changes without a new message.
ALTER TABLE kyb_case ADD COLUMN merchant_request jsonb
  CONSTRAINT kyb_case_merchant_request_shape CHECK (merchant_request IS NULL OR jsonb_typeof(merchant_request) = 'object');

COMMENT ON COLUMN kyb_case.merchant_request IS 'A4-12 要求补件或拒绝时给商户看的内容：{items: 材料代码[], note: 给商户的说明}；只由平台填写，状态改变且没有新内容时清空';

CREATE FUNCTION trg_kyb_case_merchant_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- a message belongs to the decision that wrote it: it never carries over to a later status
  IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status AND NEW.merchant_request IS NOT DISTINCT FROM OLD.merchant_request THEN
    NEW.merchant_request := NULL;
    RETURN NEW;
  END IF;
  IF current_user <> 'app_platform'
     AND (CASE WHEN TG_OP = 'INSERT' THEN NEW.merchant_request IS NOT NULL ELSE NEW.merchant_request IS DISTINCT FROM OLD.merchant_request END) THEN
    RAISE EXCEPTION '给商户的审核说明只能由平台填写' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER kyb_case_merchant_request_guard BEFORE INSERT OR UPDATE ON kyb_case
  FOR EACH ROW EXECUTE FUNCTION trg_kyb_case_merchant_request_guard();

-- A4-11: retention counts from the end of the relationship, so a workspace that leaves CLOSED loses its closing date
CREATE FUNCTION trg_tenant_reopened() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.closed_at := NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER tenant_tombstone_reopened BEFORE UPDATE ON tenant
  FOR EACH ROW WHEN (OLD.status = 'CLOSED' AND NEW.status IS DISTINCT FROM 'CLOSED') EXECUTE FUNCTION trg_tenant_reopened();
