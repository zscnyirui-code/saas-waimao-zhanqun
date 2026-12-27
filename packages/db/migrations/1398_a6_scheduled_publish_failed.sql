-- A6-03 "site.publish_failed": a booked publish that did not go out (blocked, failed or missed) is announced once per
-- booking, through the same path as the other events (1225), so each member's channels, quiet hours and digest apply.
-- Told: the owners, and whoever booked it while still allowed to publish.
CREATE FUNCTION a6_on_scheduled_publish_failed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM a6_emit(NEW.tenant_id, 'site.publish_failed', 'scheduled_publish:' || NEW.id,
                  jsonb_build_object('kind', 'scheduled_publish', 'scheduleId', NEW.id, 'reason', NEW.reason_code),
                  ARRAY['tenant.delete_export'], -- held by owners only
                  (SELECT m.user_id FROM membership m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.requested_by
                      AND app_permission_marks('site.publish') ->> m.role = 'W'));
  RETURN NULL;
END $$;
CREATE TRIGGER scheduled_publish_notify_failed AFTER UPDATE OF status ON scheduled_publish
  FOR EACH ROW WHEN (OLD.status = 'RUNNING' AND NEW.status IN ('BLOCKED', 'FAILED', 'MISSED'))
  EXECUTE FUNCTION a6_on_scheduled_publish_failed();

REVOKE ALL ON FUNCTION a6_on_scheduled_publish_failed() FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a6_on_scheduled_publish_failed() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
