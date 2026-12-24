-- D4-01: every website inquiry gets a contact, deduplicated by email inside the tenant. The public intake runs as app_public
-- and cannot read or write contacts; this trigger does, in the same transaction (other writers link contacts themselves).
-- Existing contacts are not changed. Earlier inquiries are not backfilled.
CREATE FUNCTION d4_contact_on_web_inquiry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO contact (tenant_id, name, email, country, source)
  VALUES (NEW.tenant_id, nullif(btrim(NEW.buyer_name), ''), lower(NEW.buyer_email), NEW.buyer_country, 'INQUIRY')
  ON CONFLICT (tenant_id, email) DO NOTHING;
  UPDATE inquiry i SET contact_id = c.id
    FROM contact c
   WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.id AND c.tenant_id = i.tenant_id AND c.email = lower(NEW.buyer_email);
  RETURN NULL;
END $$;

CREATE TRIGGER inquiry_contact_on_web_intake AFTER INSERT ON inquiry
  FOR EACH ROW WHEN (current_user = 'app_public' AND NEW.channel = 'WEB_FORM' AND NEW.status <> 'SPAM' AND NEW.contact_id IS NULL
    AND NOT NEW.is_test AND NEW.buyer_email ~ '^[^@[:space:]]+@[^@[:space:]]+$')
  EXECUTE FUNCTION d4_contact_on_web_inquiry();

REVOKE ALL ON FUNCTION d4_contact_on_web_inquiry() FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION d4_contact_on_web_inquiry() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
