-- =====================================================================
-- 0450_c8_domain.sql · C8 域名与证书：自有域名、域名检查记录；mail_dns_setup 降级
-- 依据：方案 §6“新增 domain_check”“降级 mail_dns_setup”；C8 卡片“数据：site_domain、domain_check；原 mail_dns_setup 降为 R3 可选”；
--       C8-02 至 C8-12。
--
--   * site_domain：
--       - 状态取值与 packages/core 的 domainMachine 相同（基线取值没变，约束不用换）。
--       - 主机名的唯一性只算没解绑的：解绑之后同一个域名可以重新绑定（基线是全局唯一，解绑过的域名永远绑不回来）。
--       - 加异常原因（C8-06）、所有权验证时间（C8-04）、生效时间（验收“中位数不超过 15 分钟”要用）、
--         解绑时间（C8-08、验收“24 小时内解绑”）、域名注册到期（C8-09，R2）、updated_at。
--       - ssl_status 原来没有取值约束（共用规范：所有状态字段都要有），补上。
--       - 防接管（C8-08）：商户角色只能做 domainMachine 里归人推动的两步——任意 → 已解绑、异常 → 重新验证；
--         不能自己把域名标成已生效，不能硬删（硬删会让平台丢掉清理自定义主机名所需的记录）；
--         生效之前必须验证过所有权；解绑是终态，主机名和站点绑定后不能改。
--   * domain_check：每次检查一行（TXT 所有权、CNAME、NS 识别域名商、证书、安全浏览名单、注册到期），
--     异常时说明原因。平台写入，商户只读；记录不可改，随域名、租户删除。
--   * mail_dns_setup：结构不变，只在注释和登记簿里标明降级（R3 可选，平台不托管邮箱，C8-12）。
-- domain_check.kind / result、site_domain.ssl_status / failure_reason 是本模块自己的取值，core 里没有对应的状态机。
-- =====================================================================

-- ---------- site_domain：主机名只在没解绑的域名里唯一 ----------
DO $$
DECLARE
  c text;
  n int := 0;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'site_domain'::regclass AND con.contype = 'u'
      AND con.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = 'site_domain'::regclass AND a.attname = 'hostname')]
  LOOP
    EXECUTE format('ALTER TABLE site_domain DROP CONSTRAINT %I', c);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN RAISE EXCEPTION 'site_domain.hostname 上应当恰好有一条唯一约束，实际找到 % 条', n; END IF;
END $$;
CREATE UNIQUE INDEX site_domain_hostname_active ON site_domain (hostname) WHERE status <> 'REMOVED';

-- ---------- site_domain：新列 ----------
ALTER TABLE site_domain
  ADD COLUMN failure_reason        text,
  ADD COLUMN ownership_verified_at timestamptz,
  ADD COLUMN activated_at          timestamptz,
  ADD COLUMN removed_at            timestamptz,
  ADD COLUMN domain_expires_at     timestamptz,
  ADD COLUMN updated_at            timestamptz NOT NULL DEFAULT now();

-- 先把已有数据映射到新规则，再加约束（被强制的行级安全连所有者也挡，切到平台角色改）
SET LOCAL ROLE app_platform;
UPDATE site_domain SET is_primary = false WHERE status = 'REMOVED' AND is_primary;
UPDATE site_domain SET failure_reason = 'OTHER' WHERE status = 'FAILED';
UPDATE site_domain SET ownership_verified_at = created_at, activated_at = created_at WHERE status = 'ACTIVE';
UPDATE site_domain SET removed_at = created_at WHERE status = 'REMOVED';
UPDATE site_domain SET ssl_status = upper(ssl_status)
 WHERE ssl_status IS NOT NULL AND upper(ssl_status) IN ('PENDING', 'ISSUING', 'ACTIVE', 'FAILED', 'EXPIRED');
UPDATE site_domain SET ssl_status = NULL
 WHERE ssl_status IS NOT NULL AND ssl_status NOT IN ('PENDING', 'ISSUING', 'ACTIVE', 'FAILED', 'EXPIRED');
RESET ROLE;

ALTER TABLE site_domain
  ADD CONSTRAINT site_domain_ssl_status_check CHECK (ssl_status IN ('PENDING', 'ISSUING', 'ACTIVE', 'FAILED', 'EXPIRED')),
  ADD CONSTRAINT site_domain_failure_reason_check CHECK (failure_reason IN ('DNS_RECORD_MISMATCH', 'CAA_RESTRICTED', 'HOSTNAME_IN_USE',
                                                                            'CERTIFICATE_FAILED', 'SAFE_BROWSING_FLAGGED', 'OTHER')),
  -- C8-06 异常时说明原因；不异常时不留原因
  ADD CONSTRAINT site_domain_failed_has_reason CHECK ((status = 'FAILED') = (failure_reason IS NOT NULL)),
  -- C8-04 先验证所有权，通过后才切流量
  ADD CONSTRAINT site_domain_active_verified CHECK (status <> 'ACTIVE' OR (ownership_verified_at IS NOT NULL AND activated_at IS NOT NULL)),
  ADD CONSTRAINT site_domain_removed_at CHECK ((status = 'REMOVED') = (removed_at IS NOT NULL)),
  -- 已解绑的域名不能是首选域（C8-07）
  ADD CONSTRAINT site_domain_removed_not_primary CHECK (NOT (is_primary AND status = 'REMOVED'));

CREATE FUNCTION trg_site_domain_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.hostname IS DISTINCT FROM OLD.hostname OR NEW.site_id IS DISTINCT FROM OLD.site_id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
      RAISE EXCEPTION '域名绑定后主机名与站点不能改；要换就解绑后重新绑定' USING ERRCODE = '23514';
    END IF;
    -- domainMachine 的终态
    IF OLD.status = 'REMOVED' AND NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION '已解绑的域名不能恢复；要用就重新绑定' USING ERRCODE = '23514';
    END IF;
    -- 商户角色只能做归人推动的两步：任意 → 已解绑；异常 → 重新验证（改好记录后）
    IF current_user = 'app_user' AND NEW.status IS DISTINCT FROM OLD.status
       AND NOT (NEW.status = 'REMOVED' OR (OLD.status = 'FAILED' AND NEW.status = 'VERIFYING')) THEN
      RAISE EXCEPTION '域名状态 % → % 只能由系统推动', OLD.status, NEW.status USING ERRCODE = '42501';
    END IF;
  END IF;
  -- 随状态流转维护的列（只在流转的那一刻做，之后再乱改由约束拦下）：
  -- 解绑时记时间并取消首选；离开异常时清掉原因；第一次生效时记时间
  IF NEW.status = 'REMOVED' AND (TG_OP = 'INSERT' OR OLD.status <> 'REMOVED') THEN
    NEW.removed_at := coalesce(NEW.removed_at, now());
    NEW.is_primary := false;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'FAILED' AND NEW.status <> 'FAILED' THEN
    NEW.failure_reason := NULL;
  END IF;
  IF NEW.status = 'ACTIVE' THEN
    NEW.activated_at := coalesce(NEW.activated_at, now());
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER site_domain_guard BEFORE INSERT OR UPDATE ON site_domain
  FOR EACH ROW EXECUTE FUNCTION trg_site_domain_guard();
CREATE TRIGGER site_domain_touch_updated_at BEFORE UPDATE ON site_domain
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 商户：绑定时只填主机名与是否首选；之后只能改首选和（受触发器限制的）状态；不能硬删
REVOKE INSERT, UPDATE, DELETE ON site_domain FROM app_user;
GRANT INSERT (id, tenant_id, site_id, hostname, is_primary) ON site_domain TO app_user;
GRANT UPDATE (is_primary, status) ON site_domain TO app_user;

COMMENT ON TABLE site_domain IS 'C8 自有域名：经 Cloudflare for SaaS 接入。状态由系统轮询推动，商户只能解绑或在异常后重新验证；解绑是软删除，平台据此清理自定义主机名（C8-08）';
COMMENT ON COLUMN site_domain.hostname IS '主机名，小写；只在没解绑的域名里唯一，解绑后可以重新绑定；绑定后不能改';
COMMENT ON COLUMN site_domain.status IS 'domainMachine：PENDING_DNS 待验证 → VERIFYING 签发中 → ACTIVE 已生效 → FAILED 异常；任意 → REMOVED 已解绑（终态）';
COMMENT ON COLUMN site_domain.is_primary IS 'C8-07 首选域：其余域名与平台子域名 301 到它；每个站点最多一个，解绑时自动取消';
COMMENT ON COLUMN site_domain.ssl_status IS '证书状态 PENDING、ISSUING、ACTIVE、FAILED、EXPIRED（C8-02 自动签发）';
COMMENT ON COLUMN site_domain.failure_reason IS 'C8-06 异常原因：记录写错、CAA 限制、被别的平台占用、证书签发失败、被安全浏览名单标记、其他。只在异常时有值';
COMMENT ON COLUMN site_domain.ownership_verified_at IS 'C8-04 TXT 所有权验证通过的时刻；生效之前必须有';
COMMENT ON COLUMN site_domain.activated_at IS '第一次生效的时刻；“加记录到证书生效”的时长由它与 created_at 算出';
COMMENT ON COLUMN site_domain.removed_at IS 'C8-08 解绑的时刻；解绑时自动记下';
COMMENT ON COLUMN site_domain.domain_expires_at IS 'C8-09 域名注册到期时间（R2 健康监控用，提前通知商户）';
COMMENT ON COLUMN site_domain.verification IS 'C8-03、C8-04 需要商户添加的 TXT / CNAME 记录（由系统生成）';

-- ---------- domain_check：检查记录 ----------
CREATE TABLE domain_check (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  domain_id      uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('OWNERSHIP_TXT', 'CNAME', 'NS_LOOKUP', 'CERTIFICATE', 'SAFE_BROWSING', 'REGISTRATION')),
  result         text NOT NULL CHECK (result IN ('PASS', 'FAIL', 'ERROR')),
  failure_reason text CHECK (failure_reason IN ('DNS_RECORD_MISMATCH', 'CAA_RESTRICTED', 'HOSTNAME_IN_USE',
                                                'CERTIFICATE_FAILED', 'SAFE_BROWSING_FLAGGED', 'OTHER')),
  dns_provider   text CHECK (char_length(dns_provider) BETWEEN 1 AND 100),
  observed       jsonb CHECK (jsonb_typeof(observed) = 'object'),
  checked_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, domain_id) REFERENCES site_domain (tenant_id, id) ON DELETE CASCADE,
  -- 没通过就要说明原因；通过或查不了（ERROR）不带原因
  CHECK ((result = 'FAIL') = (failure_reason IS NOT NULL)),
  -- 域名商只在 NS 识别里出现
  CHECK (dns_provider IS NULL OR kind = 'NS_LOOKUP')
);
CREATE INDEX domain_check_latest ON domain_check (tenant_id, domain_id, kind, checked_at DESC);
-- 平台写入、商户只读；记录不可改（平台保留删除权做保留期清理）
SELECT app_secure_tenant_table('domain_check', 'SELECT');
REVOKE UPDATE ON domain_check FROM app_platform;
CREATE TRIGGER domain_check_immutable BEFORE UPDATE ON domain_check
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();

COMMENT ON TABLE domain_check IS 'C8 域名检查记录：每次检查一行，异常时说明原因。平台写入，商户只读；不可修改，随域名与租户删除';
COMMENT ON COLUMN domain_check.kind IS 'OWNERSHIP_TXT 所有权（C8-04）；CNAME 接入记录（C8-03）；NS_LOOKUP 识别域名商（C8-05）；CERTIFICATE 证书（C8-06）；SAFE_BROWSING 安全浏览名单（C8-10）；REGISTRATION 注册到期（C8-09，R2）';
COMMENT ON COLUMN domain_check.result IS 'PASS 通过；FAIL 没通过（必须给原因）；ERROR 没查成（超时等）';
COMMENT ON COLUMN domain_check.dns_provider IS 'C8-05 由 NS 记录识别出的域名商，据此给出对应的图文步骤';
COMMENT ON COLUMN domain_check.observed IS '查到的记录与原始返回';

-- ---------- mail_dns_setup：降级 ----------
COMMENT ON TABLE mail_dns_setup IS 'C8 已降级（方案 §6；C8 卡片：R3 可选）：企业邮箱 DNS 指引的核对记录。平台不托管邮箱、不动商户的 MX 记录（C8-12、C8-13）；结构保留不动';

-- ---------- 登记 ----------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('domain_check', 'TENANT', 'C8', false, false, '检查记录：平台写、商户只读、不可改（触发器拦 UPDATE），随域名与租户级联删除');
UPDATE table_registry SET note = '商户只能绑定、改首选、解绑或重新验证，不能硬删；主机名只在没解绑的域名里唯一（0450）' WHERE table_name = 'site_domain';
UPDATE table_registry SET note = '已降级（0450）：R3 可选，结构保留' WHERE table_name = 'mail_dns_setup';
