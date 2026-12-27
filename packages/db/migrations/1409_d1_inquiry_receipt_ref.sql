-- 1409 · D1 The reference a website buyer is shown (INQ- and 16 hex characters) is kept on the inquiry, so the merchant can
-- search it and read it in the export. Same formula as computeDurableInquiryReceiptRef in the storefront worker. Set by the
-- database on insert and never changed afterwards; existing website inquiries are filled in here.
ALTER TABLE inquiry ADD COLUMN receipt_ref text CONSTRAINT inquiry_receipt_ref_shape CHECK (receipt_ref ~ '^INQ-[0-9A-F]{16}$');

CREATE FUNCTION d1_inquiry_receipt_ref(p_tenant uuid, p_site uuid, p_key text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT 'INQ-' || upper(left(encode(sha256(convert_to(
    'waimao:inquiry-receipt:v1:' || p_tenant::text || ':' || coalesce(p_site::text, '') || ':' || p_key, 'UTF8')), 'hex'), 16))
$$;

SET LOCAL ROLE app_platform;
UPDATE inquiry SET receipt_ref = d1_inquiry_receipt_ref(tenant_id, site_id, idempotency_key)
 WHERE channel = 'WEB_FORM' AND idempotency_key IS NOT NULL;
RESET ROLE;

CREATE FUNCTION trg_inquiry_receipt_ref() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.receipt_ref := OLD.receipt_ref;
  ELSIF NEW.channel = 'WEB_FORM' AND NEW.idempotency_key IS NOT NULL THEN
    NEW.receipt_ref := d1_inquiry_receipt_ref(NEW.tenant_id, NEW.site_id, NEW.idempotency_key);
  ELSE
    NEW.receipt_ref := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inquiry_receipt_ref BEFORE INSERT OR UPDATE ON inquiry FOR EACH ROW EXECUTE FUNCTION trg_inquiry_receipt_ref();
CREATE INDEX inquiry_by_receipt_ref ON inquiry (tenant_id, receipt_ref) WHERE receipt_ref IS NOT NULL;

COMMENT ON COLUMN inquiry.receipt_ref IS 'D1-04 买家回执编号（INQ-16 位十六进制），插入时由库按租户、站点、幂等键算出，之后不变';
