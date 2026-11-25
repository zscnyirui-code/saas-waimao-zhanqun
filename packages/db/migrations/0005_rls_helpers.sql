-- =====================================================================
-- 0005_rls_helpers.sql · 建表时统一套用的保护函数
-- 新表不要手写 ENABLE ROW LEVEL SECURITY / CREATE POLICY / GRANT，统一调用下面三个函数，
-- 这样每张表的隔离方式完全一致，并且能被“全库不变量”测试逐表核对（tests/invariants.test.ts）。
--   SELECT app_secure_tenant_table('wallet');                       -- 租户表：商户角色可读写本租户的行
--   SELECT app_secure_tenant_table('usage_charge', 'SELECT');       -- 租户表：商户只读，由平台或系统写入
--   SELECT app_secure_platform_table('price_list', true);           -- 平台表：商户可读、只有运营角色能写
--   SELECT app_secure_platform_table('staff_action');               -- 平台表：商户不可见
--   SELECT app_make_append_only('wallet_ledger');                   -- 只增不改：任何应用角色都不能改、不能删
-- 这些函数只在迁移里调用（由库所有者执行），不授权给应用角色。
-- =====================================================================

CREATE FUNCTION app_secure_tenant_table(tbl text, user_privs text DEFAULT 'SELECT, INSERT, UPDATE, DELETE')
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = tbl AND column_name = 'tenant_id' AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION '表 % 没有非空的 tenant_id 列，不能按租户表保护', tbl;
  END IF;
  IF user_privs !~ '^(SELECT|INSERT|UPDATE|DELETE)(, (SELECT|INSERT|UPDATE|DELETE))*$' AND user_privs <> '' THEN
    RAISE EXCEPTION '权限列表写法不对：%', user_privs;
  END IF;
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tbl);
  EXECUTE format('CREATE POLICY tenant_isolation ON %I TO app_user USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', tbl);
  EXECUTE format('DROP POLICY IF EXISTS platform_all ON %I', tbl);
  EXECUTE format('CREATE POLICY platform_all ON %I TO app_platform USING (true) WITH CHECK (true)', tbl);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, app_user, app_public, app_platform', tbl);
  IF user_privs <> '' THEN
    EXECUTE format('GRANT %s ON %I TO app_user', user_privs, tbl);
  END IF;
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_platform', tbl);
END $$;

CREATE FUNCTION app_secure_platform_table(tbl text, tenant_can_read boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format('DROP POLICY IF EXISTS platform_all ON %I', tbl);
  EXECUTE format('CREATE POLICY platform_all ON %I TO app_platform USING (true) WITH CHECK (true)', tbl);
  EXECUTE format('DROP POLICY IF EXISTS read_all ON %I', tbl);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, app_user, app_public, app_platform', tbl);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_platform', tbl);
  IF tenant_can_read THEN
    EXECUTE format('CREATE POLICY read_all ON %I FOR SELECT TO app_user USING (true)', tbl);
    EXECUTE format('GRANT SELECT ON %I TO app_user', tbl);
  END IF;
END $$;

-- 语句级：TRUNCATE 不触发行级触发器，单独拦
CREATE FUNCTION forbid_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '表 % 只增不改，不允许 TRUNCATE', TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;

CREATE FUNCTION app_make_append_only(tbl text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %I FROM PUBLIC, app_user, app_public, app_platform', tbl);
  EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', tbl || '_append_only', tbl);
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_update_delete()', tbl || '_append_only', tbl);
  EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', tbl || '_no_truncate', tbl);
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate()', tbl || '_no_truncate', tbl);
END $$;

REVOKE ALL ON FUNCTION app_secure_tenant_table(text, text), app_secure_platform_table(text, boolean), app_make_append_only(text) FROM PUBLIC;

-- 登记簿：每张表属于哪一类、归哪个模块。不变量测试据此核对“没有漏网的表”。
CREATE TABLE table_registry (
  table_name  text PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('TENANT', 'PLATFORM', 'INTERNAL')),
  module      text NOT NULL,                 -- 方案里的模块编号，如 A5；基线表写 BASE
  append_only boolean NOT NULL DEFAULT false,
  public_read boolean NOT NULL DEFAULT false, -- 买家端角色 app_public 是否有任何权限
  note        text
);
COMMENT ON TABLE table_registry IS 'INTERNAL：迁移与登记用的内部表。每张业务表在建表的同一个迁移里登记一行。';
-- 内部表由迁移（表的所有者）写入，所以启用行级安全但不强制：所有者能写，应用角色里只有运营角色能读。
-- 业务表（TENANT、PLATFORM）一律强制，所有者自己也读不到。
ALTER TABLE table_registry ENABLE ROW LEVEL SECURITY;
CREATE POLICY platform_read ON table_registry FOR SELECT TO app_platform USING (true);
REVOKE ALL ON table_registry FROM PUBLIC, app_user, app_public, app_platform;
GRANT SELECT ON table_registry TO app_platform;

-- 基线里有三张平台表只做了授权、没有启用行级安全：补齐，使“每张业务表都强制行级安全”没有例外
SELECT app_secure_platform_table('staff_account');
SELECT app_secure_platform_table('model_endpoint', true);
SELECT app_secure_platform_table('model_policy', true);

CREATE TABLE IF NOT EXISTS schema_migration (
  name       text PRIMARY KEY,
  sha256     text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE schema_migration ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON schema_migration FROM PUBLIC, app_user, app_public, app_platform;

INSERT INTO table_registry (table_name, kind, module, append_only, note) VALUES
  ('table_registry', 'INTERNAL', 'BASE', false, '表的登记簿'),
  ('schema_migration', 'INTERNAL', 'BASE', false, '迁移登记，由迁移器维护'),
  ('tenant', 'TENANT', 'BASE', false, '租户自身：策略是 id = app_tenant_id()'),
  ('user_account', 'PLATFORM', 'BASE', false, '全局身份：只对本人和同租户成员可见'),
  ('staff_account', 'PLATFORM', 'BASE', false, '平台员工，商户不可见'),
  ('membership', 'TENANT', 'BASE', false, NULL),
  ('legal_acceptance', 'TENANT', 'BASE', false, NULL),
  ('company_profile', 'TENANT', 'BASE', false, NULL),
  ('source_file', 'TENANT', 'BASE', false, NULL),
  ('asset', 'TENANT', 'BASE', false, NULL),
  ('brand', 'TENANT', 'BASE', false, NULL),
  ('product_category', 'TENANT', 'BASE', false, NULL),
  ('product', 'TENANT', 'BASE', false, NULL),
  ('product_asset', 'TENANT', 'BASE', false, NULL),
  ('fact', 'TENANT', 'BASE', false, NULL),
  ('site', 'TENANT', 'BASE', false, NULL),
  ('site_spec_version', 'TENANT', 'BASE', false, '方案 §6：将拆成 page 与 page_version'),
  ('site_release', 'TENANT', 'BASE', false, NULL),
  ('fact_usage', 'TENANT', 'BASE', false, NULL),
  ('site_domain', 'TENANT', 'BASE', false, NULL),
  ('mail_dns_setup', 'TENANT', 'BASE', false, '方案 §6：降级，R2 做回复回流时启用'),
  ('glossary_term', 'TENANT', 'BASE', false, NULL),
  ('inquiry', 'TENANT', 'BASE', false, NULL),
  ('inquiry_event', 'TENANT', 'BASE', false, NULL),
  ('notification_binding', 'TENANT', 'BASE', false, NULL),
  ('notification', 'TENANT', 'BASE', false, NULL),
  ('onboarding_project', 'TENANT', 'BASE', false, '方案 §6：废弃，改为 onboarding_session'),
  ('checklist_item', 'TENANT', 'BASE', false, '方案 §6：废弃'),
  ('time_entry', 'TENANT', 'BASE', false, '方案 §6：废弃'),
  ('workflow_run', 'TENANT', 'BASE', false, NULL),
  ('workflow_step', 'TENANT', 'BASE', false, NULL),
  ('approval_request', 'TENANT', 'BASE', false, NULL),
  ('model_endpoint', 'PLATFORM', 'BASE', false, NULL),
  ('model_policy', 'PLATFORM', 'BASE', false, NULL),
  ('model_call', 'TENANT', 'BASE', false, NULL),
  ('usage_record', 'TENANT', 'BASE', false, NULL),
  ('subscription', 'TENANT', 'BASE', false, '方案 §6：废弃，由钱包取代'),
  ('audit_log', 'TENANT', 'BASE', true, '只增不改；平台级操作的 tenant_id 可为空'),
  ('knowledge_chunk', 'TENANT', 'BASE', false, NULL);
