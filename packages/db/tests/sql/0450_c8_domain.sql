-- =====================================================================
-- 0450_c8_domain.sql 的断言：
--   自有域名：商户只能绑定（待验证）、改首选、解绑或在异常后重新验证，不能自己标成已生效、不能硬删、不能改系统列；
--             异常要有原因、生效前要验证过所有权、解绑是终态并自动取消首选；解绑后同一个域名可以重新绑定，
--             没解绑的域名全平台唯一；主机名绑定后不能改；证书状态与异常原因的取值。
--   检查记录：平台写、商户只读、不可改；没通过要有原因；域名商只在 NS 识别里出现。
--   以及跨租户读写。任何一条不满足都以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','pump-vn','Pump VN Co., Ltd.','越南水泵厂','VN','machinery','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','furniture-my','Furniture MY Sdn Bhd','马来西亚家具厂','MY','furniture','1.0');
-- FRZ-04 裁定：绑定自有域名要 T1（R-062），T1 之前要有已通过的企业验证（0130）；商户操作以本租户在任所有者的成员会话进行（R-035、R-038）。
-- 甲的自有域名上限由平台调到 5（R-061 默认 2 个）：本脚本要验证“没解绑的域名全平台唯一”等规则，不让数量上限先拦下。
-- 以平台程序（系统员工账号，固定编号）造数。
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@pump.example','甲老板'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@sofa.example','乙老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
SELECT set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', false), set_config('app.access_reason', 'system:frz04.seed:domain-0450', false);
INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address,
                      submitted_at, decided_at, approved_at) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','APPROVED','VN','0312345678','Pump VN Co., Ltd.','Nguyen Van Bom','12 Nguyen Hue, Ho Chi Minh City', now(), now(), now()),
 ('bbbbbbbb-0000-0000-0000-000000000002','APPROVED','MY','202401234568','Furniture MY Sdn Bhd','Tan Sofa','8 Jalan Sultan, Kuala Lumpur', now(), now(), now());
UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now()
 WHERE id IN ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002');
UPDATE tenant SET free_limit_custom_domains = 5 WHERE id = 'aaaaaaaa-0000-0000-0000-000000000001';
SELECT set_config('app.staff_id', '', false), set_config('app.access_reason', '', false);
INSERT INTO site (id, tenant_id) VALUES
 ('aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001'),
 ('bbbbbbbb-3333-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002');
INSERT INTO site_domain (id, tenant_id, site_id, hostname) VALUES
 ('bbbbbbbb-dddd-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-3333-0000-0000-000000000002','www.sofa.example');
RESET ROLE;

-- ---------- 1. 商户绑定域名 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
SET app.initiator = 'MEMBER';
INSERT INTO site_domain (id, tenant_id, site_id, hostname, is_primary) VALUES
 ('aaaaaaaa-dddd-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','www.pump.example', true),
 ('aaaaaaaa-dddd-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','pump.example', false);
DO $$ BEGIN
  IF (SELECT status FROM site_domain WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001') <> 'PENDING_DNS' THEN
    RAISE EXCEPTION 'new domain is not PENDING_DNS' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 绑定时不能自己写状态
    INSERT INTO site_domain (tenant_id, site_id, hostname, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','shop.pump.example','ACTIVE');
    RAISE EXCEPTION 'merchant inserted an ACTIVE domain' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 也不能写系统列
    INSERT INTO site_domain (tenant_id, site_id, hostname, ownership_verified_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','shop.pump.example', now());
    RAISE EXCEPTION 'merchant inserted ownership_verified_at' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 不能自己标成已生效
    UPDATE site_domain SET status = 'ACTIVE' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'merchant activated a domain' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 待验证 → 签发中 也是系统推动
    UPDATE site_domain SET status = 'VERIFYING' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'merchant moved domain to VERIFYING' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 系统列改不了
    UPDATE site_domain SET ssl_status = 'ACTIVE' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'merchant changed ssl_status' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 主机名改不了
    UPDATE site_domain SET hostname = 'www.other.example' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'merchant changed hostname' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 不能硬删（解绑走状态，平台据此清理）
    DELETE FROM site_domain WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000002';
    RAISE EXCEPTION 'merchant hard-deleted a domain' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 每个站点一个首选域
    UPDATE site_domain SET is_primary = true WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000002';
    RAISE EXCEPTION 'two primary domains' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 别的租户正在用的域名绑不了（全平台唯一）
    INSERT INTO site_domain (tenant_id, site_id, hostname)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','www.sofa.example');
    RAISE EXCEPTION 'hostname of another tenant bound' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1: 商户只能绑定为待验证；不能自己生效、不能改系统列与主机名、不能硬删；首选域一个；没解绑的域名全平台唯一';
END $$;
RESET ROLE;

-- ---------- 2. 系统推动（平台角色） ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN  -- 异常要说明原因
    UPDATE site_domain SET status = 'FAILED' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'FAILED without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 生效之前必须验证过所有权
    UPDATE site_domain SET status = 'ACTIVE' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'ACTIVE without ownership verification' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE site_domain SET status = 'FAILED', failure_reason = 'TYPO' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown failure reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE site_domain SET ssl_status = 'pending_validation' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown ssl status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 主机名绑定后平台也不能改
    UPDATE site_domain SET hostname = 'www.other.example' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'platform changed hostname' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2a: 异常要有原因、取值受约束；生效前必须验证过所有权；主机名不能改';
END $$;
-- 记录写错：异常
UPDATE site_domain SET status = 'FAILED', failure_reason = 'DNS_RECORD_MISMATCH' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
-- 根域：验证通过、签发、生效
UPDATE site_domain SET status = 'VERIFYING', ownership_verified_at = now(), ssl_status = 'ISSUING' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000002';
UPDATE site_domain SET status = 'ACTIVE', ssl_status = 'ACTIVE' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT activated_at FROM site_domain WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000002') IS NULL THEN
    RAISE EXCEPTION 'activated_at not recorded' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2b: 生效时自动记下生效时间';
END $$;
RESET ROLE;

-- ---------- 3. 商户：异常后重新验证、解绑 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
SET app.initiator = 'MEMBER';
UPDATE site_domain SET status = 'VERIFYING' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT failure_reason FROM site_domain WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001') IS NOT NULL THEN
    RAISE EXCEPTION 'failure reason kept after leaving FAILED' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3a: 商户改好记录后可以重新验证，异常原因随之清掉';
END $$;
UPDATE site_domain SET status = 'REMOVED' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT (removed_at IS NOT NULL AND NOT is_primary) FROM site_domain WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001') IS NOT TRUE THEN
    RAISE EXCEPTION 'removal did not record time or clear primary' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 解绑是终态
    UPDATE site_domain SET status = 'VERIFYING' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'removed domain revived by merchant' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 解绑的域名不能再当首选
    UPDATE site_domain SET is_primary = true WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'removed domain set as primary' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3b: 解绑自动记时间、取消首选；解绑是终态，不能再当首选';
END $$;
-- 解绑之后，同一个域名可以重新绑定
INSERT INTO site_domain (id, tenant_id, site_id, hostname, is_primary) VALUES
 ('aaaaaaaa-dddd-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','www.pump.example', true);
DO $$ BEGIN
  IF (SELECT count(*) FROM site_domain WHERE hostname = 'www.pump.example') <> 2 THEN
    RAISE EXCEPTION 'removed hostname could not be rebound' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3c: 解绑之后同一个域名可以重新绑定';
END $$;
RESET ROLE;
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN  -- 平台也不能把解绑的域名恢复
    UPDATE site_domain SET status = 'ACTIVE' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000001';
    RAISE EXCEPTION 'removed domain revived by platform' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3d: 平台角色同样不能恢复已解绑的域名';
END $$;

-- ---------- 4. 检查记录（平台写入） ----------
INSERT INTO domain_check (tenant_id, domain_id, kind, result, failure_reason, dns_provider, observed) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000002','NS_LOOKUP','PASS', NULL, 'cloudflare', '{"ns":["a.ns.example"]}'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000002','OWNERSHIP_TXT','FAIL','DNS_RECORD_MISMATCH', NULL, '{"txt":[]}'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000002','SAFE_BROWSING','ERROR', NULL, NULL, NULL);
DO $$ BEGIN
  BEGIN  -- 没通过要说明原因
    INSERT INTO domain_check (tenant_id, domain_id, kind, result)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000002','CNAME','FAIL');
    RAISE EXCEPTION 'FAIL without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 通过不带原因
    INSERT INTO domain_check (tenant_id, domain_id, kind, result, failure_reason)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000002','CNAME','PASS','OTHER');
    RAISE EXCEPTION 'PASS with reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 域名商只在 NS 识别里出现
    INSERT INTO domain_check (tenant_id, domain_id, kind, result, dns_provider)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000002','CNAME','PASS','godaddy');
    RAISE EXCEPTION 'dns provider on CNAME check' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO domain_check (tenant_id, domain_id, kind, result)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000002','WHOIS','PASS');
    RAISE EXCEPTION 'unknown check kind' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 记录不可改：平台没有改的权限
    UPDATE domain_check SET result = 'PASS', failure_reason = NULL WHERE kind = 'OWNERSHIP_TXT';
    RAISE EXCEPTION 'platform updated a domain check' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 不能挂到别的租户的域名
    INSERT INTO domain_check (tenant_id, domain_id, kind, result)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-dddd-0000-0000-000000000001','CNAME','PASS');
    RAISE EXCEPTION 'check on another tenant domain' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'domain_check'::regclass AND tgname = 'domain_check_immutable' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'domain_check immutability trigger missing' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4: 检查记录：没通过要有原因、域名商只在 NS 识别里、不可改、不能挂到别的租户的域名';
END $$;
RESET ROLE;

-- ---------- 5. 商户只读检查记录；跨租户 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
SET app.initiator = 'MEMBER';
DO $$
DECLARE n int;
BEGIN
  IF (SELECT count(*) FROM domain_check) <> 3 THEN RAISE EXCEPTION 'merchant cannot read checks' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO domain_check (tenant_id, domain_id, kind, result)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000002','CNAME','PASS');
    RAISE EXCEPTION 'merchant inserted a domain check' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM site_domain WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'cross-tenant domain read' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 往别的租户名下绑域名
    INSERT INTO site_domain (tenant_id, site_id, hostname)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-3333-0000-0000-000000000002','shop.sofa.example');
    RAISE EXCEPTION 'cross-tenant domain insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 本租户的域名挂到别的租户的站点
    INSERT INTO site_domain (tenant_id, site_id, hostname)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-3333-0000-0000-000000000002','shop.sofa.example');
    RAISE EXCEPTION 'domain attached to another tenant site' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  UPDATE site_domain SET status = 'REMOVED' WHERE id = 'bbbbbbbb-dddd-0000-0000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'cross-tenant domain removal' USING ERRCODE='T0001'; END IF;
  -- 降级的 mail_dns_setup 结构不变，照常可用
  INSERT INTO mail_dns_setup (tenant_id, domain_id, provider, purpose, expected_records)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000002','GOOGLE_WORKSPACE','STAFF_MAILBOX','{"mx":[]}');
  RAISE NOTICE 'ok 5: 商户只读检查记录；别的租户的域名读不到、改不了，不能往别的租户名下或站点绑域名';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
