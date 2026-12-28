-- B2-09: a certificate that ends after the publish. The storefront asks which certificates still hold a passed check, and
-- the owner is told once when a checked certificate reaches its expiry date (the 30 and 7 day notices come from a6_scan).
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE FUNCTION b2_public_certificates_in_force() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.id FROM certificate c
   WHERE c.tenant_id = app_tenant_id()
     AND (c.valid_until IS NULL OR c.valid_until > (now() AT TIME ZONE 'UTC')::date)
     AND EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = c.tenant_id AND e.certificate_id = c.id AND e.check_status = 'PASSED')
$$;

CREATE FUNCTION b2_certificate_expired_scan() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM a6_emit(c.tenant_id, 'certificate.expiring', 'certificate.expired:' || c.id || ':' || c.valid_until,
                  jsonb_build_object('kind', 'certificate_expired', 'certificate_id', c.id,
                    'name', replace(regexp_replace(c.scheme_code, '^((OWN|CERT|X)_)+', ''), '_', ' ') || ' ' || c.cert_number),
                  ARRAY['member.manage', 'fact.manage'])
     FROM certificate c
    WHERE c.valid_until <= (now() AT TIME ZONE 'UTC')::date
      AND c.valid_until > (now() AT TIME ZONE 'UTC')::date - 30
      AND EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = c.tenant_id AND e.certificate_id = c.id AND e.check_status = 'PASSED');
END $$;

REVOKE ALL ON FUNCTION b2_public_certificates_in_force(), b2_certificate_expired_scan() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION b2_public_certificates_in_force() TO app_public;
GRANT EXECUTE ON FUNCTION b2_certificate_expired_scan() TO app_platform;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
