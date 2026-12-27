-- I1-03 / I2-03: the site status after a restore, a lifted freeze or an unfreeze follows what is still in force.
-- An emergency takedown and a site freeze share tenant.site_status, so the takedown needs its own record.
ALTER TABLE tenant ADD COLUMN site_takedown_at timestamptz;
COMMENT ON COLUMN tenant.site_takedown_at IS 'An emergency takedown is in force since this moment; cleared only by Restore site online';

ALTER TABLE tenant ADD COLUMN site_freeze_cleared_at timestamptz;
COMMENT ON COLUMN tenant.site_freeze_cleared_at IS 'Set once by 1416: tenant-page freezes approved up to here had been undone before it ran';

-- History from before these columns. Only a site that is not live now can carry a takedown or a freeze that is still in force.
SET LOCAL ROLE app_platform;

-- A takedown (the emergency switch records a staff action, an abuse report only an audit row) that no restore or
-- tenant-page unfreeze has followed
UPDATE tenant t SET site_takedown_at = now()
 WHERE (t.site_status = 'OFFLINE' AND t.status <> 'SUSPENDED')
    OR ((t.site_status IN ('OFFLINE', 'FROZEN') OR t.status = 'SUSPENDED') AND EXISTS (
         SELECT 1 FROM (
           SELECT a.requested_at AS at FROM staff_action a
            WHERE a.tenant_id = t.id AND a.action_type = 'SITE_TAKEDOWN' AND a.status <> 'REVOKED'
           UNION ALL
           SELECT l.created_at FROM audit_log l
            WHERE l.tenant_id = t.id AND l.action = 'abuse_report.resolve' AND l.metadata ->> 'emergencyOfflineApplied' = 'true'
         ) down
          WHERE NOT EXISTS (SELECT 1 FROM staff_action r
                             WHERE r.tenant_id = t.id AND r.requested_at >= down.at
                               AND (r.action_type = 'SITE_RESTORE' OR (r.action_type = 'TENANT_UNFREEZE' AND r.params ? 'nextSiteStatus')))));

-- A live site has no freeze left; otherwise a restore or unfreeze used to lift every freeze before it
UPDATE tenant t SET site_freeze_cleared_at =
       CASE WHEN t.site_status IN ('OFFLINE', 'FROZEN') OR t.status = 'SUSPENDED'
            THEN (SELECT max(r.requested_at) FROM staff_action r
                   WHERE r.tenant_id = t.id AND r.action_type IN ('SITE_RESTORE', 'TENANT_UNFREEZE'))
            ELSE now() END
 WHERE EXISTS (SELECT 1 FROM staff_action a WHERE a.tenant_id = t.id AND a.action_type = 'SITE_FREEZE');
RESET ROLE;

-- A freeze approved from the tenant page that has no enforcement record: it lasts until that page unfreezes
CREATE FUNCTION i2_unrecorded_site_freeze(p_tenant uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT a.id FROM staff_action a JOIN tenant t ON t.id = a.tenant_id
   WHERE a.tenant_id = p_tenant AND a.action_type = 'SITE_FREEZE' AND a.status = 'EFFECTIVE'
     AND a.effective_at > coalesce(t.site_freeze_cleared_at, '-infinity')
     AND NOT EXISTS (SELECT 1 FROM enforcement_action e WHERE e.tenant_id = p_tenant AND e.staff_action_id = a.id)
     AND NOT EXISTS (SELECT 1 FROM staff_action u
                      WHERE u.tenant_id = p_tenant AND u.action_type = 'TENANT_UNFREEZE'
                        AND u.params ? 'nextSiteStatus' AND u.requested_at >= a.effective_at)
   ORDER BY a.effective_at DESC LIMIT 1
$$;

-- The staff action behind the site freeze in force, or null. A recorded freeze lasts while its enforcement record is ACTIVE;
-- an unrecorded one until the tenant page unfreezes (p_unfreezing: it is doing so now).
CREATE FUNCTION i2_active_site_freeze(p_tenant uuid, p_unfreezing boolean DEFAULT false) RETURNS uuid
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(
    (SELECT e.staff_action_id FROM enforcement_action e
      WHERE e.tenant_id = p_tenant AND e.kind = 'SITE_FREEZE' AND e.status = 'ACTIVE' ORDER BY e.decided_at DESC LIMIT 1),
    CASE WHEN NOT p_unfreezing THEN i2_unrecorded_site_freeze(p_tenant) END)
$$;

CREATE FUNCTION i2_demanded_site_status(p_tenant uuid, p_unfreezing boolean DEFAULT false) RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN i2_active_site_freeze(t.id, p_unfreezing) IS NOT NULL THEN 'FROZEN'
              WHEN t.site_takedown_at IS NOT NULL THEN 'OFFLINE'
              WHEN t.trust_level = 'T0' THEN 'SUBDOMAIN_ONLY'
              ELSE 'NORMAL' END
    FROM tenant t WHERE t.id = p_tenant
$$;

REVOKE ALL ON FUNCTION i2_unrecorded_site_freeze(uuid), i2_active_site_freeze(uuid, boolean), i2_demanded_site_status(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION i2_unrecorded_site_freeze(uuid), i2_active_site_freeze(uuid, boolean), i2_demanded_site_status(uuid, boolean)
  TO app_platform;
