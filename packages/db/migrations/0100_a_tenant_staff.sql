-- =====================================================================
-- 0100_a_tenant_staff.sql · 租户与平台员工
-- 方案 §6“修改 tenant：加信任等级、站点状态、所选行业包及版本、免费资源上限”；A4-01、C7-09、A5-15、A2-06、I1-08。
--
--   * tenant 加：信任等级、站点状态、五项免费资源上限、“业务只看分配给自己的询盘”开关。
--     基线里已有的 industry_pack、industry_pack_version 就是“所选行业包及版本”，保留不动。
--   * 商户角色对 tenant 的修改权从整表收窄到资料列：信任等级、站点状态、上限、租户状态、
--     所在国、子域名只有平台能改。否则商户的一条 UPDATE 就能把自己升到 T2。
--   * staff_account.role 改成 packages/core/src/authz.ts 里 STAFF_ROLES 的取值；旧值 CONSULTANT 并入 SUPPORT。
-- 被强制的行级安全连库所有者也挡，所以迁移里改数据要先切到 app_platform，改完切回来。
-- =====================================================================

-- ---------- tenant ----------
ALTER TABLE tenant
  ADD COLUMN trust_level text NOT NULL DEFAULT 'T0'
    CHECK (trust_level IN ('T0', 'T1', 'T2')),
  ADD COLUMN site_status text NOT NULL DEFAULT 'SUBDOMAIN_ONLY'
    CHECK (site_status IN ('NORMAL', 'SUBDOMAIN_ONLY', 'FROZEN', 'OFFLINE')),
  ADD COLUMN free_limit_sites              int    CHECK (free_limit_sites >= 0),
  ADD COLUMN free_limit_custom_domains     int    CHECK (free_limit_custom_domains >= 0),
  ADD COLUMN free_limit_storage_bytes      bigint CHECK (free_limit_storage_bytes >= 0),
  ADD COLUMN free_limit_members            int    CHECK (free_limit_members >= 0),
  ADD COLUMN free_limit_monthly_pageviews  bigint CHECK (free_limit_monthly_pageviews >= 0),
  ADD COLUMN sales_sees_own_inquiries_only boolean NOT NULL DEFAULT false;

-- T0 只能发布到平台子域名（A4-02）：T0 的站点状态不可能是“正常”
ALTER TABLE tenant ADD CONSTRAINT tenant_t0_site_not_normal
  CHECK (trust_level <> 'T0' OR site_status <> 'NORMAL');
-- T1 及以上的含义是“企业已验证”（A4-01）：必须留有核验时间
ALTER TABLE tenant ADD CONSTRAINT tenant_trust_requires_verification
  CHECK (trust_level = 'T0' OR kyc_verified_at IS NOT NULL);

COMMENT ON TABLE tenant IS 'A2 租户（一家商户）。信任等级、站点状态、免费资源上限、租户状态只有平台能改；商户只能改资料列';
COMMENT ON COLUMN tenant.trust_level IS 'A4-01 信任等级：T0 邮箱已验证；T1 企业已验证；T2 支付机构审核通过。取值与 packages/core 的 TRUST_LEVELS 一致。升级要有已通过的企业验证（见 0130 的触发器）';
COMMENT ON COLUMN tenant.site_status IS 'C7-09 站点状态：NORMAL 正常；SUBDOMAIN_ONLY 仅平台子域名（T0 的常态）；FROZEN 已冻结（违规，显示中性的停用页）；OFFLINE 已下线。发布时同步到边缘的“域名 → 租户、版本、状态”映射';
COMMENT ON COLUMN tenant.free_limit_sites IS 'A5-15 免费资源上限：站点数。五个 free_limit_* 列为空都表示用全平台的默认值（默认值是配置，不存在库里）；运营台“调整免费上限”（I1-03）就是填这一列';
COMMENT ON COLUMN tenant.free_limit_custom_domains IS 'A5-15 免费资源上限：自有域名数。为空用平台默认值';
COMMENT ON COLUMN tenant.free_limit_storage_bytes IS 'A5-15 免费资源上限：存储，单位字节。为空用平台默认值';
COMMENT ON COLUMN tenant.free_limit_members IS 'A5-15 免费资源上限：成员数（A2-03）。为空用平台默认值';
COMMENT ON COLUMN tenant.free_limit_monthly_pageviews IS 'A5-15 免费资源上限：月流量，按页面浏览次数计（与 usage_record 的 PAGEVIEWS 口径一致）。为空用平台默认值';
COMMENT ON COLUMN tenant.sales_sees_own_inquiries_only IS 'A2-06 开了以后，业务角色只看分配给自己的询盘（权限矩阵里的 own_only_if_configured）';
COMMENT ON COLUMN tenant.kyc_verified_at IS 'A4 企业验证通过的时刻；T1 及以上必填';
COMMENT ON COLUMN tenant.industry_pack IS 'A3-01 所选行业包的代码（方案 §6“所选行业包及版本”）';

-- 商户只能改资料列。整表的 UPDATE 权限收回，按列重新授予。
REVOKE UPDATE ON tenant FROM app_user;
GRANT UPDATE (legal_name, display_name_zh, admin_locales, industry_pack, industry_pack_version, sales_sees_own_inquiries_only)
  ON tenant TO app_user;

-- 已通过企业验证之后，法定名称不能由商户直接改：公司信息变更要走复核（A4-10），由平台写回
CREATE FUNCTION trg_tenant_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'app_platform' AND OLD.trust_level <> 'T0' AND NEW.legal_name IS DISTINCT FROM OLD.legal_name THEN
    RAISE EXCEPTION '租户已通过企业验证，法定名称只能经复核由平台修改' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tenant_guard BEFORE UPDATE ON tenant
  FOR EACH ROW EXECUTE FUNCTION trg_tenant_guard();

-- 基线给了 updated_at 却没挂触发器；按列授权之后商户也写不了这一列，交给触发器维护
CREATE TRIGGER tenant_touch_updated_at BEFORE UPDATE ON tenant
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------- staff_account ----------
-- 先把旧值映射成新值（旧约束允许 SUPPORT），再换约束。约束名从系统表里查，不靠猜。
SET LOCAL ROLE app_platform;
UPDATE staff_account SET role = 'SUPPORT' WHERE role = 'CONSULTANT';
RESET ROLE;

DO $$
DECLARE
  c text;
  n int := 0;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'staff_account'::regclass AND con.contype = 'c'
      AND con.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = con.conrelid AND a.attname = 'role')]
  LOOP
    EXECUTE format('ALTER TABLE staff_account DROP CONSTRAINT %I', c);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN RAISE EXCEPTION 'staff_account.role 上应当恰好有一条 CHECK 约束，实际找到 % 条', n; END IF;
END $$;
ALTER TABLE staff_account ADD CONSTRAINT staff_account_role_check
  CHECK (role IN ('PLATFORM_ADMIN', 'OPERATIONS', 'SUPPORT', 'FINANCE_OPS', 'REVIEWER'));

COMMENT ON TABLE staff_account IS 'I1 平台员工（运营台账号）。商户不可见；role 的取值与 packages/core 的 STAFF_ROLES 一致';
COMMENT ON COLUMN staff_account.role IS 'I1-08 员工角色：PLATFORM_ADMIN、OPERATIONS、SUPPORT、FINANCE_OPS、REVIEWER。基线里的 CONSULTANT 已并入 SUPPORT';

UPDATE table_registry SET note = '租户自身：策略是 id = app_tenant_id()。商户只有资料列的修改权（0100）' WHERE table_name = 'tenant';
UPDATE table_registry SET note = '平台员工，商户不可见。role 取 STAFF_ROLES（0100）；is_system 是 0960 的系统员工' WHERE table_name = 'staff_account';

-- ---------- FRZ-04 前置（R-035、R-053、R-059、R-061、R-094） ----------
-- 集成清单 2.1：0950/0960 依赖的列与唯一约束先在 0100 里补齐。
ALTER TABLE staff_account ADD COLUMN is_system boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN staff_account.is_system IS 'R-035 系统员工账号标识：仅一个，编号固定 00000000-0000-4000-8000-000000000000（0960）';

ALTER TABLE tenant
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN purged_at timestamptz,
  ADD COLUMN time_zone text NOT NULL DEFAULT 'Asia/Kuala_Lumpur'
    CHECK (time_zone ~ '^[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+){0,2}$');
ALTER TABLE tenant ALTER COLUMN industry_pack DROP NOT NULL;
ALTER TABLE tenant ALTER COLUMN industry_pack_version DROP NOT NULL;
ALTER TABLE tenant ADD CONSTRAINT tenant_industry_pack_pair
  CHECK ((industry_pack IS NULL) = (industry_pack_version IS NULL));
ALTER TABLE tenant ADD CONSTRAINT tenant_industry_pack_required
  CHECK (status = 'ONBOARDING' OR industry_pack IS NOT NULL);
ALTER TABLE tenant ADD CONSTRAINT tenant_free_limit_sites_single_site
  CHECK (free_limit_sites IS NULL OR free_limit_sites <= 1);
GRANT UPDATE (time_zone) ON tenant TO app_user;

COMMENT ON COLUMN tenant.closed_at IS 'R-053 租户下线的时刻（墓碑）：slug 不释放、不能重新启用；purged_at 只能记在已下线的租户上';
COMMENT ON COLUMN tenant.purged_at IS 'R-053 租户数据清理完成的时刻；清理后不能重新启用、slug 不能改';
COMMENT ON COLUMN tenant.time_zone IS 'R-059 租户时区（做站点的“今天”用）：所有者与管理员可改，见 app_tenant_today()';

