-- 1408 · D1-03 The bytes of a buyer's inquiry attachment. inquiry_attachment (0500) already holds the file's facts; the content
-- is kept in the database next to it (private: the buyer role only inserts, members read their own workspace with the right
-- to see inquiries) and goes with the inquiry. The download screens the bytes with the virus scanner first.
CREATE TABLE inquiry_attachment_file (
  attachment_id uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  content       bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 5242880),
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, attachment_id) REFERENCES inquiry_attachment (tenant_id, id) ON DELETE CASCADE
);
COMMENT ON TABLE inquiry_attachment_file IS 'D1-03 询盘附件内容。PII：买家的文件；随 inquiry_attachment 与询盘删除';

SELECT app_secure_tenant_table('inquiry_attachment_file', 'SELECT');
CREATE POLICY inquiry_readers ON inquiry_attachment_file AS RESTRICTIVE FOR SELECT TO app_user
  USING (app_member_can(app_tenant_id(), 'inquiry.view', 'read'));
GRANT INSERT (attachment_id, tenant_id, content) ON inquiry_attachment_file TO app_public;
CREATE POLICY public_submit ON inquiry_attachment_file FOR INSERT TO app_public
  WITH CHECK (tenant_id = app_tenant_id());

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('inquiry_attachment_file', 'TENANT', 'D1', false, true, 'D1-03 询盘附件内容：买家端只能 INSERT，读不到；有询盘查看权限的成员可读；随附件记录删除');
