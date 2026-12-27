-- C7-09: the storefront asks the stored state on every request, so a freeze, suspension or takedown takes effect at once
-- (a release manifest only knows the state at publish time). app_public learns nothing but this one word about its own
-- tenant: a suspended tenant and an offline site read OFFLINE, a frozen site FROZEN, everything else SERVING.
CREATE FUNCTION c7_public_site_state() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN t.status = 'SUSPENDED' OR t.site_status = 'OFFLINE' THEN 'OFFLINE'
              WHEN t.site_status = 'FROZEN' THEN 'FROZEN'
              ELSE 'SERVING' END
    FROM tenant t WHERE t.id = app_tenant_id()
$$;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION c7_public_site_state() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
REVOKE ALL ON FUNCTION c7_public_site_state() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION c7_public_site_state() TO app_public;
