-- =====================================================================
-- 1428 · I5-04: a stored data file can hold the workspace's own records (the owner's portability export). Such a file
--   is read only by its member while they are still the owner (the
--   owner-only capability tenant.delete_export); a file of the member's own records stays theirs.
--   Files stored before this migration hold the member's records only.
-- =====================================================================
ALTER TABLE dsar_export_file ADD COLUMN holds_workspace boolean NOT NULL DEFAULT false;

DROP POLICY own_live_file ON dsar_export_file;
CREATE POLICY own_live_file ON dsar_export_file AS RESTRICTIVE FOR SELECT TO app_user
  USING (user_id = app_user_id() AND expires_at > now() AND (NOT holds_workspace OR app_member_can(tenant_id, 'tenant.delete_export')));
