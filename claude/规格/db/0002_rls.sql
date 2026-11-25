-- =====================================================================
-- 0002_rls.sql · 租户隔离（行级安全）
-- 两个应用角色：
--   app_user     商户后台与工作流 Worker 使用；只能看见 app.tenant_id 指定的租户
--   app_platform 平台运营后台使用（顾问、平台管理员）；可跨租户，所有操作必须写 audit_log
-- 迁移由表的所有者执行。FORCE RLS 之后，所有者本身也看不到数据，做数据修复请用 app_platform。
-- 应用在每个事务开头执行：
--   SET LOCAL app.tenant_id = '<tenant uuid>';  SET LOCAL app.user_id = '<user uuid>';
-- =====================================================================
BEGIN;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user')     THEN CREATE ROLE app_user NOLOGIN;     END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_platform') THEN CREATE ROLE app_platform NOLOGIN; END IF;
END $$;

GRANT USAGE ON SCHEMA public TO app_user, app_platform;
GRANT EXECUTE ON FUNCTION app_tenant_id(), app_user_id() TO app_user, app_platform;

-- ---------- 普通租户表：读写都限定在当前租户 ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'membership','legal_acceptance','company_profile','source_file','asset','brand',
    'product_category','product','product_asset','fact','site','site_spec_version','site_release',
    'fact_usage','site_domain','mail_dns_setup','glossary_term','inquiry','inquiry_event',
    'notification_binding','notification','onboarding_project','checklist_item','time_entry',
    'workflow_run','workflow_step','approval_request','model_call','usage_record','subscription'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I TO app_user
                     USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())$p$, t);
    EXECUTE format('CREATE POLICY platform_all ON %I TO app_platform USING (true) WITH CHECK (true)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user, app_platform', t);
  END LOOP;
END $$;

-- 商户不能自己改订阅、计量和交付工时；这些由平台写入
REVOKE INSERT, UPDATE, DELETE ON subscription, usage_record, time_entry, onboarding_project, checklist_item FROM app_user;

-- ---------- tenant：只看得见自己 ----------
ALTER TABLE tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenant TO app_user USING (id = app_tenant_id()) WITH CHECK (id = app_tenant_id());
CREATE POLICY platform_all ON tenant TO app_platform USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE ON tenant TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON tenant TO app_platform;

-- ---------- user_account：只看得见自己和同租户成员 ----------
ALTER TABLE user_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_account FORCE ROW LEVEL SECURITY;
CREATE POLICY user_visible ON user_account FOR SELECT TO app_user
  USING (id = app_user_id()
         OR EXISTS (SELECT 1 FROM membership m WHERE m.user_id = user_account.id AND m.tenant_id = app_tenant_id()));
CREATE POLICY user_self_update ON user_account FOR UPDATE TO app_user
  USING (id = app_user_id()) WITH CHECK (id = app_user_id());
CREATE POLICY platform_all ON user_account TO app_platform USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE ON user_account TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON user_account TO app_platform;

-- ---------- staff_account：仅平台 ----------
GRANT SELECT, INSERT, UPDATE, DELETE ON staff_account TO app_platform;

-- ---------- audit_log：只增不改 ----------
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON audit_log FOR SELECT TO app_user USING (tenant_id = app_tenant_id());
CREATE POLICY tenant_append ON audit_log FOR INSERT TO app_user WITH CHECK (tenant_id = app_tenant_id());
CREATE POLICY platform_read ON audit_log FOR SELECT TO app_platform USING (true);
CREATE POLICY platform_append ON audit_log FOR INSERT TO app_platform WITH CHECK (true);
GRANT SELECT, INSERT ON audit_log TO app_user, app_platform;

-- ---------- 模型配置：应用只读，平台可写 ----------
GRANT SELECT ON model_endpoint, model_policy TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON model_endpoint, model_policy TO app_platform;

COMMIT;
