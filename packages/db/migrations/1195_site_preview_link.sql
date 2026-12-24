-- ----------------------------------------------------------------------------
-- 1195_site_preview_link.sql · 限时预览链接（#124 /site/share-preview）
-- 库里只存令牌的 SHA-256；公开访问经 SECURITY DEFINER 函数按哈希定位租户，请求里不带租户编号。
-- ----------------------------------------------------------------------------
CREATE TABLE site_preview_link (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  site_id      uuid NOT NULL,
  token_hash   bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  target_scope text NOT NULL CHECK (target_scope IN ('draft', 'published')),
  note         text CHECK (char_length(note) <= 200),
  created_by   uuid NOT NULL REFERENCES user_account(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL CHECK (expires_at > created_at AND expires_at <= created_at + interval '14 days'),
  revoked_at   timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES site (tenant_id, id) ON DELETE CASCADE
);
SELECT app_secure_tenant_table('site_preview_link', 'SELECT, INSERT, UPDATE');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('site_preview_link', 'TENANT', 'C4', false, false, '限时预览链接：只存令牌哈希，撤销与过期即失效');

GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE OR REPLACE FUNCTION site_preview_resolve(p_token_hash bytea)
RETURNS TABLE (link_id uuid, tenant_id uuid, site_id uuid, target_scope text, created_by uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT l.id, l.tenant_id, l.site_id, l.target_scope, l.created_by
    FROM site_preview_link l
   WHERE l.token_hash = p_token_hash AND l.revoked_at IS NULL AND l.expires_at > now();
$$;
REVOKE ALL ON FUNCTION site_preview_resolve(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_preview_resolve(bytea) TO app_auth;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
