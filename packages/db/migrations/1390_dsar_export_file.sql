-- =====================================================================
-- 1390 · I5-04：办结时给成员本人的数据文件
--   平台员工把查阅、带走类请求办结为“已完成”时写一行；只有提出请求的本人读得到，
--   只在有效期内读得到，过期的行由 app_purge_dsar_export_files() 删掉。
-- =====================================================================
CREATE TABLE dsar_export_file (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  ticket_id  uuid NOT NULL,
  user_id    uuid NOT NULL REFERENCES user_account(id),
  content    text NOT NULL CHECK (length(content) BETWEEN 2 AND 80000000),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, ticket_id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE CASCADE
);
COMMENT ON TABLE dsar_export_file IS 'I5-04 成员本人的数据文件：限时可下载，过期删除。清理依据：expires_at';
COMMENT ON COLUMN dsar_export_file.content IS 'PII：账号、登录记录等本人数据';

SELECT app_secure_tenant_table('dsar_export_file', 'SELECT');
CREATE POLICY own_live_file ON dsar_export_file AS RESTRICTIVE FOR SELECT TO app_user
  USING (user_id = app_user_id() AND expires_at > now());

-- 清理函数只给平台角色（0960 基线断言）；每小时的任务和运营台调用它，商户看过期行本来就读不到。强制行级安全下函数属主要有自己的策略才删得到（同 R-054 的做法）
GRANT SELECT, DELETE ON dsar_export_file TO app_retention;
CREATE POLICY expired_select ON dsar_export_file FOR SELECT TO app_retention USING (expires_at <= now());
CREATE POLICY expired_delete ON dsar_export_file FOR DELETE TO app_retention USING (expires_at <= now());

CREATE FUNCTION app_purge_dsar_export_files() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DELETE FROM dsar_export_file WHERE expires_at <= now();
$$;
GRANT CREATE ON SCHEMA public TO app_retention;
ALTER FUNCTION app_purge_dsar_export_files() OWNER TO app_retention;
REVOKE CREATE ON SCHEMA public FROM app_retention;
SET LOCAL ROLE app_retention;
REVOKE ALL ON FUNCTION app_purge_dsar_export_files() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_purge_dsar_export_files() TO app_platform;
RESET ROLE;

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('dsar_export_file', 'TENANT', 'I5', false, false, 'I5-04 成员本人的数据文件：平台员工办结时写，本人限时下载，过期删除');
