-- =====================================================================
-- 0946_platform_site.sql · 平台官网租户（I7，R-141）
--   官网租户是平台自己在站群里的那个租户；单例表，最多一行。
-- =====================================================================
CREATE TABLE platform_site (
  singleton   boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  tenant_id   uuid NOT NULL REFERENCES tenant(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
SELECT app_secure_platform_table('platform_site', true);
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('platform_site', 'PLATFORM', 'I7', false, false, 'R-141 平台官网租户：单例表，最多一行；平台写，商户只读');
COMMENT ON TABLE platform_site IS 'I7 平台官网自己的租户（R-141）：单例';
