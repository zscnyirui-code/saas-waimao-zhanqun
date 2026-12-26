-- A4-12: what "request more information" asks of the merchant: the chosen items and the note written for the merchant.
-- Kept apart from decision_reason, which is the reviewers' internal basis and is not shown to the merchant.
ALTER TABLE kyb_case ADD COLUMN merchant_request jsonb
  CONSTRAINT kyb_case_merchant_request_shape CHECK (merchant_request IS NULL OR jsonb_typeof(merchant_request) = 'object');

COMMENT ON COLUMN kyb_case.merchant_request IS 'A4-12 要求补件时给商户看的内容：{items: 材料代码[], note: 给商户的说明}；只由平台填写';

CREATE FUNCTION trg_kyb_case_merchant_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'app_platform'
     AND (CASE WHEN TG_OP = 'INSERT' THEN NEW.merchant_request IS NOT NULL ELSE NEW.merchant_request IS DISTINCT FROM OLD.merchant_request END) THEN
    RAISE EXCEPTION '补件要求只能由平台填写' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER kyb_case_merchant_request_guard BEFORE INSERT OR UPDATE ON kyb_case
  FOR EACH ROW EXECUTE FUNCTION trg_kyb_case_merchant_request_guard();
