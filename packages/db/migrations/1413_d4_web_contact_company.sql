-- D4-01: the customer created automatically from a website inquiry keeps the company the buyer typed. As in 1206, existing
-- contacts are not changed and earlier inquiries are not backfilled. A company of the same name is reused.
-- The body is that of 1371: the loop and FOR KEY SHARE stay, so a customer merge running at the same moment cannot roll
-- the buyer's inquiry back.
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;
CREATE OR REPLACE FUNCTION d4_contact_on_web_inquiry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  found_id uuid;
  added_id uuid;
  v_company uuid;
  v_name text := nullif(btrim(NEW.buyer_company), '');
BEGIN
  LOOP
    INSERT INTO contact (tenant_id, name, email, country, source)
    VALUES (NEW.tenant_id, nullif(btrim(NEW.buyer_name), ''), lower(NEW.buyer_email), NEW.buyer_country, 'INQUIRY')
    ON CONFLICT (tenant_id, email) DO NOTHING
    RETURNING id INTO added_id;
    SELECT c.id INTO found_id FROM contact c WHERE c.tenant_id = NEW.tenant_id AND c.email = lower(NEW.buyer_email) FOR KEY SHARE;
    EXIT WHEN found_id IS NOT NULL;
  END LOOP;
  IF found_id = added_id AND v_name IS NOT NULL THEN
    SELECT c.id INTO v_company FROM company c
     WHERE c.tenant_id = NEW.tenant_id AND lower(btrim(c.name)) = lower(v_name) ORDER BY c.created_at, c.id LIMIT 1;
    IF v_company IS NULL THEN
      INSERT INTO company (tenant_id, name, country, source) VALUES (NEW.tenant_id, v_name, NEW.buyer_country, 'INQUIRY')
      RETURNING id INTO v_company;
    END IF;
    UPDATE contact SET company_id = v_company WHERE tenant_id = NEW.tenant_id AND id = found_id;
  END IF;
  UPDATE inquiry SET contact_id = found_id WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
  RETURN NULL;
END $$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
