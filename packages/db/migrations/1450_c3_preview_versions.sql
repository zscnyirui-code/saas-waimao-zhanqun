-- C3: pressing Preview stores the page first and shows that stored version. Such a version is marked, so that it can be
-- cleared again and previews do not pile up: for each page the newest five stay, for at most seven days. A version that is
-- the page's draft, that a release was made from (in any state) or that a translation was made from stays, and so does every version saved in the
-- ordinary way.
ALTER TABLE page_version ADD COLUMN for_preview boolean NOT NULL DEFAULT false;
CREATE INDEX page_version_for_preview ON page_version (tenant_id, page_id, version DESC) WHERE for_preview;
COMMENT ON COLUMN page_version.for_preview IS 'C3 saved because Preview was pressed. c3_clear_preview_versions keeps the newest five of a page, for seven days';

GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

-- Members may not delete versions (0410), so the rule itself does it, for the workspace in the session and nothing else.
CREATE FUNCTION c3_clear_preview_versions() RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_count  int;
BEGIN
  IF v_tenant IS NULL OR app_member_can(v_tenant, 'page.edit', 'write') IS NOT TRUE THEN
    RAISE EXCEPTION 'page edit access required' USING ERRCODE = '42501';
  END IF;
  WITH ranked AS (
    SELECT v.id, v.page_id, v.version, v.created_at,
           row_number() OVER (PARTITION BY v.page_id ORDER BY v.version DESC) AS newest
      FROM page_version v
     WHERE v.tenant_id = v_tenant AND v.for_preview
  ), gone AS (
    DELETE FROM page_version v
     USING ranked r, page p
     WHERE v.tenant_id = v_tenant AND v.id = r.id
       AND p.tenant_id = v_tenant AND p.id = r.page_id
       AND (r.newest > 5 OR r.created_at < now() - interval '7 days')
       AND r.version <> p.draft_version
       AND NOT EXISTS (SELECT 1 FROM release_page rp WHERE rp.tenant_id = v_tenant AND rp.page_version_id = r.id)
       -- a release keeps its own copy of the pages; the version it was made from stays in the page's history too, whatever
       -- became of the release: the one that was the draft while the release was made
       AND NOT EXISTS (
         SELECT 1 FROM site_release rel
          WHERE rel.tenant_id = v_tenant AND rel.site_id = p.site_id
            AND rel.created_at >= r.created_at
            AND rel.created_at < coalesce((SELECT n.created_at FROM page_version n
                                            WHERE n.tenant_id = v_tenant AND n.page_id = r.page_id AND n.version > r.version
                                            ORDER BY n.version LIMIT 1), 'infinity'))
       AND NOT EXISTS (SELECT 1 FROM translation_status ts WHERE ts.tenant_id = v_tenant AND ts.source_version_id = r.id)
    RETURNING v.id
  ), used AS (
    DELETE FROM fact_usage u USING gone g WHERE u.tenant_id = v_tenant AND u.consumer_type = 'PAGE_VERSION' AND u.consumer_id = g.id
  )
  SELECT count(*)::int INTO v_count FROM gone;
  RETURN v_count;
END $$;
REVOKE ALL ON FUNCTION c3_clear_preview_versions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION c3_clear_preview_versions() TO app_user;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
