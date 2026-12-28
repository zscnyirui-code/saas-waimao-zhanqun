-- B2-09: a certificate that changes after the publish. The storefront asks which certificates may still be shown: a passed
-- check in force is shown, a check that is waiting keeps what was published up to the date in the page, everything else is
-- hidden. The owner is told once when a checked certificate reaches its expiry date (30 and 7 days come from a6_scan).
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE FUNCTION b2_public_certificate_states() RETURNS TABLE (id uuid, passed boolean, own boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.id, bool_or(e.check_status = 'PASSED'), c.claim_scope = 'AS_HOLDER'
    FROM certificate c
    JOIN fact_evidence e ON e.tenant_id = c.tenant_id AND e.certificate_id = c.id
    JOIN fact f ON f.tenant_id = e.tenant_id AND f.id = e.fact_id AND f.status = 'CONFIRMED'
   WHERE c.tenant_id = app_tenant_id()
     AND (c.valid_until IS NULL OR c.valid_until > (now() AT TIME ZONE 'UTC')::date)
   GROUP BY c.id, c.claim_scope
  HAVING NOT bool_or(e.check_status = 'FAILED')
$$;

-- what reached its expiry date and has not been announced; the sweep looks at the live site before it words the notice
CREATE FUNCTION b2_certificate_expired_due() RETURNS TABLE (tenant_id uuid, certificate_id uuid, scheme_code text, cert_number text, name text, dedupe_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.tenant_id, c.id, c.scheme_code, c.cert_number,
         replace(regexp_replace(c.scheme_code, '^((OWN|CERT|X)_)+', ''), '_', ' ') || ' ' || c.cert_number,
         'certificate.expired:' || c.id || ':' || c.valid_until
    FROM certificate c
   WHERE c.valid_until <= (now() AT TIME ZONE 'UTC')::date
     AND c.valid_until > (now() AT TIME ZONE 'UTC')::date - 30
     AND EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = c.tenant_id AND e.certificate_id = c.id AND e.check_status = 'PASSED')
     AND NOT EXISTS (SELECT 1 FROM notification n WHERE n.tenant_id = c.tenant_id
                        AND n.dedupe_key = 'certificate.expired:' || c.id || ':' || c.valid_until)
$$;

REVOKE ALL ON FUNCTION b2_public_certificate_states(), b2_certificate_expired_due() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION b2_public_certificate_states() TO app_public;
GRANT EXECUTE ON FUNCTION b2_certificate_expired_due() TO app_platform;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
