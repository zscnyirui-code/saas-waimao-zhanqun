-- I1-03 / I2-03: the site status after a restore, a lifted freeze or an unfreeze follows what is still in force.
-- An emergency takedown and a site freeze share tenant.site_status, so the takedown needs its own record.
ALTER TABLE tenant ADD COLUMN site_takedown_at timestamptz;
COMMENT ON COLUMN tenant.site_takedown_at IS 'An emergency takedown is in force since this moment; cleared only by Restore site online';

-- takedowns already in force
SET LOCAL ROLE app_platform;
UPDATE tenant t SET site_takedown_at = now()
 WHERE (t.site_status = 'OFFLINE' AND t.status <> 'SUSPENDED')
    OR EXISTS (SELECT 1 FROM staff_action a
                WHERE a.tenant_id = t.id AND a.action_type = 'SITE_TAKEDOWN' AND a.status <> 'REVOKED'
                  AND NOT EXISTS (SELECT 1 FROM staff_action r
                                   WHERE r.tenant_id = t.id AND r.action_type = 'SITE_RESTORE' AND r.requested_at >= a.requested_at));
RESET ROLE;

-- The staff action behind the site freeze in force, or null. A freeze from the enforcement page lasts while its record is
-- ACTIVE; one approved from the tenant page lasts until that page unfreezes (p_unfreezing: it is doing so now).
CREATE FUNCTION i2_active_site_freeze(p_tenant uuid, p_unfreezing boolean DEFAULT false) RETURNS uuid
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT a.id FROM staff_action a
   WHERE a.tenant_id = p_tenant AND a.action_type = 'SITE_FREEZE' AND a.status = 'EFFECTIVE'
     AND (EXISTS (SELECT 1 FROM enforcement_action e
                   WHERE e.tenant_id = p_tenant AND e.staff_action_id = a.id AND e.status = 'ACTIVE')
          OR (NOT p_unfreezing
              AND NOT EXISTS (SELECT 1 FROM enforcement_action e WHERE e.tenant_id = p_tenant AND e.staff_action_id = a.id)
              AND NOT EXISTS (SELECT 1 FROM staff_action u
                               WHERE u.tenant_id = p_tenant AND u.action_type = 'TENANT_UNFREEZE'
                                 AND u.params ? 'nextSiteStatus' AND u.requested_at >= a.effective_at)))
   ORDER BY a.effective_at DESC LIMIT 1
$$;

CREATE FUNCTION i2_demanded_site_status(p_tenant uuid, p_unfreezing boolean DEFAULT false) RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN i2_active_site_freeze(t.id, p_unfreezing) IS NOT NULL THEN 'FROZEN'
              WHEN t.site_takedown_at IS NOT NULL THEN 'OFFLINE'
              WHEN t.trust_level = 'T0' THEN 'SUBDOMAIN_ONLY'
              ELSE 'NORMAL' END
    FROM tenant t WHERE t.id = p_tenant
$$;

REVOKE ALL ON FUNCTION i2_active_site_freeze(uuid, boolean), i2_demanded_site_status(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION i2_active_site_freeze(uuid, boolean), i2_demanded_site_status(uuid, boolean) TO app_platform;
