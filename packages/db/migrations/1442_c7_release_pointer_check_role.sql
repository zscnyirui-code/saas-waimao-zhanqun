-- Up to PostgreSQL 17 a deferred trigger runs as the role active at COMMIT, from 18 on as the role active when it was
-- queued. c6_member_publish_release (owner app_platform) supersedes the live release and returns to the member session,
-- which commits: on 16 the pointer check of 0460 then ran as app_user, who may not read edge_route, and every publish
-- after the first one failed. The check now carries its own role. The body is unchanged, and app_platform sees every row of
-- site_release, edge_route and site, so it refuses what it refused before. As a trigger it needs no EXECUTE grant.
ALTER FUNCTION trg_site_release_pointer_check() SECURITY DEFINER SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION trg_site_release_pointer_check() FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION trg_site_release_pointer_check() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
