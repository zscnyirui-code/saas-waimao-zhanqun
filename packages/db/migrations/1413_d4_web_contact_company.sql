-- D4-01: the customer created automatically from a website inquiry keeps the company the buyer typed. As in 1206, existing
-- contacts are not changed and earlier inquiries are not backfilled. A company of the same name is reused.
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;
CREATE OR REPLACE FUNCTION d4_contact_on_web_inquiry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_contact uuid;
  v_company uuid;
  v_name text := nullif(btrim(NEW.buyer_company), '');
BEGIN
  INSERT INTO contact (tenant_id, name, email, country, source)
  VALUES (NEW.tenant_id, nullif(btrim(NEW.buyer_name), ''), lower(NEW.buyer_email), NEW.buyer_country, 'INQUIRY')
  ON CONFLICT (tenant_id, email) DO NOTHING
  RETURNING id INTO v_contact;
  IF v_contact IS NOT NULL AND v_name IS NOT NULL THEN
    SELECT c.id INTO v_company FROM company c
     WHERE c.tenant_id = NEW.tenant_id AND lower(btrim(c.name)) = lower(v_name) ORDER BY c.created_at, c.id LIMIT 1;
    IF v_company IS NULL THEN
      INSERT INTO company (tenant_id, name, country, source) VALUES (NEW.tenant_id, v_name, NEW.buyer_country, 'INQUIRY')
      RETURNING id INTO v_company;
    END IF;
    UPDATE contact SET company_id = v_company WHERE tenant_id = NEW.tenant_id AND id = v_contact;
  END IF;
  UPDATE inquiry i SET contact_id = c.id
    FROM contact c
   WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.id AND c.tenant_id = i.tenant_id AND c.email = lower(NEW.buyer_email);
  RETURN NULL;
END $$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
