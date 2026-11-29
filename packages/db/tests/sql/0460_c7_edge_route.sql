-- =====================================================================
-- 0460_c7_edge_route.sql 的断言：
--   边缘路由：只能指向本站点的 LIVE 版本；自有域名必须属于本站点、生效过、没解绑，主机名一致；
--             首选域只能是本租户的另一条路由；被路由或站点指针指着的版本离开 LIVE 时，必须在同一个事务里把指针切走；
--             被指着的版本删不掉；域名、租户删除时路由随之删除。
--   买家端角色：没有租户上下文时按域名查路由（只读、按列）；有了租户上下文只读得到本租户 LIVE 版本的元数据列；
--               别的表一概没有权限。商户角色看不到路由。
-- 任何一条不满足都以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','pump-vn','Pump VN Co., Ltd.','越南水泵厂','VN','machinery','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','furniture-my','Furniture MY Sdn Bhd','马来西亚家具厂','MY','furniture','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@pump.example','A 老板'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@furniture.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO site (id, tenant_id) VALUES
 ('aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001'),
 ('bbbbbbbb-3333-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002');
-- 发布版本：A 的 R1（将上线）、R2（下一个）、R3（候选）；B 的 RB（将上线）
INSERT INTO site_release (id, tenant_id, site_id, settings_snapshot, change_summary, published_by) VALUES
 ('aaaaaaaa-9999-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','{"schemaVersion":1}','[]','aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-9999-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','{"schemaVersion":1}','[]','aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-9999-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','{"schemaVersion":1}','[]','aaaaaaaa-1111-0000-0000-000000000001'),
 ('bbbbbbbb-9999-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-3333-0000-0000-000000000002','{"schemaVersion":1}','[]','bbbbbbbb-1111-0000-0000-000000000002');
INSERT INTO qa_report (id, tenant_id, release_id, checker_version) VALUES
 ('aaaaaaaa-aaaa-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','qa@1'),
 ('aaaaaaaa-aaaa-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','qa@1'),
 ('bbbbbbbb-aaaa-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-9999-0000-0000-000000000001','qa@1');
UPDATE qa_report SET status = 'PASSED', finished_at = now();
UPDATE site_release SET qa_report_id = r.id, status = 'READY',
       storage_prefix = 'releases/' || site_release.tenant_id || '/' || site_release.id || '/', content_hash = repeat('a', 64)
  FROM qa_report r WHERE r.release_id = site_release.id;
UPDATE site_release SET status = 'LIVE', published_at = now()
 WHERE id IN ('aaaaaaaa-9999-0000-0000-000000000001','bbbbbbbb-9999-0000-0000-000000000001');
UPDATE site SET current_release_id = 'aaaaaaaa-9999-0000-0000-000000000001' WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
UPDATE site SET current_release_id = 'bbbbbbbb-9999-0000-0000-000000000001' WHERE id = 'bbbbbbbb-3333-0000-0000-000000000002';
-- 自有域名：A 的 www 与根域已生效；old 从没生效；gone 生效过但已解绑。B 的 www 已生效
-- R-062：T0 不能绑自有域名；夹具租户先升到 T1（造数时关掉租户触发器）
RESET ROLE;
ALTER TABLE tenant DISABLE TRIGGER USER;
SET ROLE app_platform;
UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now(), free_limit_custom_domains = 10, site_status = 'NORMAL'
 WHERE id IN ('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002');
RESET ROLE;
ALTER TABLE tenant ENABLE TRIGGER USER;
SET ROLE app_platform;
INSERT INTO site_domain (id, tenant_id, site_id, hostname, is_primary) VALUES
 ('aaaaaaaa-dddd-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','www.pump.example', true),
 ('aaaaaaaa-dddd-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','pump.example', false),
 ('aaaaaaaa-dddd-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','old.pump.example', false),
 ('aaaaaaaa-dddd-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','gone.pump.example', false),
 ('bbbbbbbb-dddd-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-3333-0000-0000-000000000002','www.sofa.example', true);
UPDATE site_domain SET status = 'ACTIVE', ownership_verified_at = now()
 WHERE id IN ('aaaaaaaa-dddd-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000002','aaaaaaaa-dddd-0000-0000-000000000004','bbbbbbbb-dddd-0000-0000-000000000001');
UPDATE site_domain SET status = 'REMOVED' WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000004';

-- ---------- 1. 发布与域名流程写路由 ----------
INSERT INTO edge_route (hostname, tenant_id, site_id, domain_id, release_id, site_status, canonical_hostname) VALUES
 ('www.pump.example','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','NORMAL', NULL),
 ('pump.example','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000002','aaaaaaaa-9999-0000-0000-000000000001','NORMAL','www.pump.example'),
 ('pump-vn.sites.test','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001', NULL,'aaaaaaaa-9999-0000-0000-000000000001','NORMAL','www.pump.example'),
 ('www.sofa.example','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-3333-0000-0000-000000000002','bbbbbbbb-dddd-0000-0000-000000000001','bbbbbbbb-9999-0000-0000-000000000001','NORMAL', NULL);
DO $$ BEGIN
  BEGIN  -- 只能指向 LIVE 版本
    INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
    VALUES ('preview.sites.test','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000003','NORMAL');
    RAISE EXCEPTION 'route to a BUILDING release' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不能指向别的租户的版本
    INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
    VALUES ('x.sites.test','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','bbbbbbbb-9999-0000-0000-000000000001','NORMAL');
    RAISE EXCEPTION 'route to another tenant release' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 从没生效过的域名
    INSERT INTO edge_route (hostname, tenant_id, site_id, domain_id, site_status)
    VALUES ('old.pump.example','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000003','NORMAL');
    RAISE EXCEPTION 'route for never-active domain' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 已解绑的域名（防接管）
    INSERT INTO edge_route (hostname, tenant_id, site_id, domain_id, site_status)
    VALUES ('gone.pump.example','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000004','NORMAL');
    RAISE EXCEPTION 'route for removed domain' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 主机名必须和域名记录一致
    INSERT INTO edge_route (hostname, tenant_id, site_id, domain_id, site_status)
    VALUES ('shop.pump.example','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-dddd-0000-0000-000000000001','NORMAL');
    RAISE EXCEPTION 'route hostname differs from domain' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 不能挂别的租户的域名
    INSERT INTO edge_route (hostname, tenant_id, site_id, domain_id, site_status)
    VALUES ('www.sofa.example','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','bbbbbbbb-dddd-0000-0000-000000000001','NORMAL');
    RAISE EXCEPTION 'route for another tenant domain' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation OR unique_violation THEN NULL;
  END;
  BEGIN  -- 首选域不能跳到别的商户的站点
    UPDATE edge_route SET canonical_hostname = 'www.sofa.example' WHERE hostname = 'pump.example';
    RAISE EXCEPTION 'canonical to another tenant host' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 首选域也不能是没有路由的主机名
    UPDATE edge_route SET canonical_hostname = 'nowhere.pump.example' WHERE hostname = 'pump.example';
    RAISE EXCEPTION 'canonical to unrouted host' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    UPDATE edge_route SET canonical_hostname = hostname WHERE hostname = 'pump.example';
    RAISE EXCEPTION 'canonical to itself' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO edge_route (hostname, tenant_id, site_id, site_status)
    VALUES ('WWW.Pump.example','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','NORMAL');
    RAISE EXCEPTION 'upper-case hostname' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE edge_route SET site_status = 'ARCHIVED' WHERE hostname = 'pump.example';
    RAISE EXCEPTION 'unknown site status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- “仅平台子域名”的站点不经自有域名出内容
    UPDATE edge_route SET site_status = 'SUBDOMAIN_ONLY' WHERE hostname = 'www.pump.example';
    RAISE EXCEPTION 'custom domain route in SUBDOMAIN_ONLY state' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE edge_route SET site_status = 'SUBDOMAIN_ONLY' WHERE hostname = 'pump-vn.sites.test';
  UPDATE edge_route SET site_status = 'NORMAL' WHERE hostname = 'pump-vn.sites.test';
  BEGIN  -- 站点的当前版本指针同样只能指向 LIVE 版本
    UPDATE site SET current_release_id = 'aaaaaaaa-9999-0000-0000-000000000003' WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
    RAISE EXCEPTION 'site pointer to a BUILDING release' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1: 路由与站点指针只指向本站点的 LIVE 版本；路由只挂生效过且没解绑的本站点域名；首选域只能是本租户的另一条路由';
END $$;
RESET ROLE;

-- ---------- 2. 买家端：按域名查路由，再读已上线版本的元数据 ----------
SET ROLE app_public;
RESET app.tenant_id;
DO $$
DECLARE
  r record;
  n int;
BEGIN
  SELECT tenant_id, site_id, release_id, site_status, canonical_hostname INTO r FROM edge_route WHERE hostname = 'pump.example';
  IF r.canonical_hostname IS DISTINCT FROM 'www.pump.example' OR r.release_id IS DISTINCT FROM 'aaaaaaaa-9999-0000-0000-000000000001' THEN
    RAISE EXCEPTION 'buyer cannot resolve route' USING ERRCODE='T0001'; END IF;
  -- 没有租户上下文时读不到任何版本
  SELECT count(*) INTO n FROM site_release;
  IF n <> 0 THEN RAISE EXCEPTION 'buyer saw releases without tenant context' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 只授了路由要用的列
    SELECT domain_id INTO r FROM edge_route WHERE hostname = 'pump.example';
    RAISE EXCEPTION 'buyer read edge_route.domain_id' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO edge_route (hostname, tenant_id, site_id, site_status)
    VALUES ('evil.example','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','NORMAL');
    RAISE EXCEPTION 'buyer inserted a route' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE edge_route SET site_status = 'OFFLINE';
    RAISE EXCEPTION 'buyer updated a route' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM edge_route;
    RAISE EXCEPTION 'buyer deleted a route' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2a: 买家端没有租户上下文时能按域名查路由（只读、按列），读不到任何发布版本';
END $$;

-- 路由给出了租户：买家端带上它再读版本
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
DO $$
DECLARE
  r record;
  n int;
BEGIN
  SELECT storage_prefix, content_hash, published_at INTO r FROM site_release WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  IF r.storage_prefix IS DISTINCT FROM 'releases/aaaaaaaa-0000-0000-0000-000000000001/aaaaaaaa-9999-0000-0000-000000000001/' THEN
    RAISE EXCEPTION 'buyer cannot read live release metadata' USING ERRCODE='T0001'; END IF;
  SELECT count(*) INTO n FROM site_release WHERE id IN ('aaaaaaaa-9999-0000-0000-000000000002','aaaaaaaa-9999-0000-0000-000000000003');
  IF n <> 0 THEN RAISE EXCEPTION 'buyer read a release that is not LIVE' USING ERRCODE='T0001'; END IF;
  SELECT count(*) INTO n FROM site_release WHERE id = 'bbbbbbbb-9999-0000-0000-000000000001';
  IF n <> 0 THEN RAISE EXCEPTION 'buyer read another tenant release' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 只授了必要的元数据列
    SELECT settings_snapshot INTO r FROM site_release WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'buyer read settings_snapshot' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE site_release SET content_hash = repeat('b', 64) WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'buyer updated a release' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 别的表一概没有权限
    SELECT count(*) INTO n FROM site;
    RAISE EXCEPTION 'buyer read site' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    SELECT count(*) INTO n FROM site_domain;
    RAISE EXCEPTION 'buyer read site_domain' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    SELECT count(*) INTO n FROM page;
    RAISE EXCEPTION 'buyer read page' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2b: 买家端带上租户只读得到本租户 LIVE 版本的元数据列；读不到候选、别的租户的版本和别的表';
END $$;
RESET ROLE;

-- ---------- 3. 商户看不到路由 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
DO $$
DECLARE n int;
BEGIN
  BEGIN
    SELECT count(*) INTO n FROM edge_route;
    RAISE EXCEPTION 'merchant read edge_route' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO edge_route (hostname, tenant_id, site_id, site_status)
    VALUES ('mine.pump.example','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','NORMAL');
    RAISE EXCEPTION 'merchant inserted a route' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3: 商户角色读不到、写不了边缘路由';
END $$;
RESET ROLE;

-- ---------- 4. 发布切换：路由指着的版本离开 LIVE，要在同一个事务里切走 ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN  -- 只替代旧版本、不切路由：提交时被拦（这里用 SET CONSTRAINTS 当场核对）
    UPDATE site_release SET status = 'SUPERSEDED' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    SET CONSTRAINTS site_release_pointer_check IMMEDIATE;
    RAISE EXCEPTION 'release left LIVE while routes still point to it' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 路由切走了、站点指针没切：同样被拦
    UPDATE site_release SET status = 'SUPERSEDED' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = 'aaaaaaaa-9999-0000-0000-000000000002';
    UPDATE edge_route SET release_id = 'aaaaaaaa-9999-0000-0000-000000000002' WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    SET CONSTRAINTS site_release_pointer_check IMMEDIATE;
    RAISE EXCEPTION 'release left LIVE while site pointer still points to it' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT status FROM site_release WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001') <> 'LIVE' THEN
    RAISE EXCEPTION 'failed swap was not rolled back' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 被路由指着的版本删不掉
    DELETE FROM site_release WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'routed release deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 4a: 被路由或站点指针指着的版本不能单独离开 LIVE，也删不掉';
END $$;
-- 正确的切换：旧版本替代 → 新版本上线 → 路由与站点指针切过去，提交时核对通过
UPDATE site_release SET status = 'SUPERSEDED' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = 'aaaaaaaa-9999-0000-0000-000000000002';
UPDATE edge_route SET release_id = 'aaaaaaaa-9999-0000-0000-000000000002' WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
UPDATE site SET current_release_id = 'aaaaaaaa-9999-0000-0000-000000000002' WHERE id = 'aaaaaaaa-3333-0000-0000-000000000001';
SET CONSTRAINTS site_release_pointer_check IMMEDIATE;
SET CONSTRAINTS site_release_pointer_check DEFERRED;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM edge_route WHERE release_id = 'aaaaaaaa-9999-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'routes not switched' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 不能再指回已被替代的版本
    UPDATE edge_route SET release_id = 'aaaaaaaa-9999-0000-0000-000000000001' WHERE hostname = 'www.pump.example';
    RAISE EXCEPTION 'route switched back to a SUPERSEDED release' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 冻结站点：只改站点状态，不重新核对版本与域名
  UPDATE edge_route SET site_status = 'FROZEN' WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  RAISE NOTICE 'ok 4b: 同一个事务里替代旧版本、上线新版本、切路由与站点指针，提交时核对通过；不能指回旧版本；冻结只改状态';
END $$;

-- ---------- 5. 删除联动 ----------
-- 首选域那条路由删掉：别的路由的首选域置空
DELETE FROM edge_route WHERE hostname = 'www.pump.example';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM edge_route WHERE canonical_hostname IS NOT NULL AND tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'canonical not cleared' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5a: 首选域的路由删掉时，别的路由回到直接出内容';
END $$;
-- 域名记录删掉：它的路由随之删除
DELETE FROM site_domain WHERE id = 'aaaaaaaa-dddd-0000-0000-000000000002';
-- 租户删除：路由随之删除（C8 验收：租户删除后域名从平台解绑）
DELETE FROM tenant WHERE id = 'bbbbbbbb-0000-0000-0000-000000000002';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM edge_route WHERE hostname IN ('pump.example','www.sofa.example')) THEN
    RAISE EXCEPTION 'routes survived domain or tenant deletion' USING ERRCODE='T0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM edge_route WHERE hostname = 'pump-vn.sites.test') THEN
    RAISE EXCEPTION 'platform subdomain route lost' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5b: 域名记录、租户删除时，路由随之删除';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
