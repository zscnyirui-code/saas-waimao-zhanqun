-- =====================================================================
-- 0100_a_tenant_staff.sql 的断言：信任等级、站点状态、免费资源上限；商户只能改资料列；员工角色取值
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- （升到 T1 要有已通过的企业验证，那几条断言在 0130_a4_kyb.sql 里。）
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-vn','Lamp VN Co., Ltd.','越南灯具厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-my','Kettle MY Sdn Bhd','马来西亚电水壶厂','MY','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','A 老板'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','B 老板'),
 ('cccccccc-1111-0000-0000-000000000003','ops@platform.example','平台同事');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');

-- ---------- 1. 新租户的默认值 ----------
DO $$
DECLARE t tenant;
BEGIN
  SELECT * INTO t FROM tenant WHERE id = 'aaaaaaaa-0000-0000-0000-000000000001';
  IF t.trust_level <> 'T0' THEN RAISE EXCEPTION 'default trust_level is %', t.trust_level USING ERRCODE='T0001'; END IF;
  IF t.site_status <> 'SUBDOMAIN_ONLY' THEN RAISE EXCEPTION 'default site_status is %', t.site_status USING ERRCODE='T0001'; END IF;
  IF t.sales_sees_own_inquiries_only THEN RAISE EXCEPTION 'inquiry scope should default to off' USING ERRCODE='T0001'; END IF;
  IF num_nonnulls(t.free_limit_sites, t.free_limit_custom_domains, t.free_limit_storage_bytes, t.free_limit_members, t.free_limit_monthly_pageviews) <> 0 THEN
    RAISE EXCEPTION 'free limits should default to NULL (platform default)' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1: 新租户默认 T0、仅平台子域名、免费上限用平台默认值';
END $$;

-- ---------- 2. 取值约束（平台角色也越不过去） ----------
DO $$ BEGIN
  BEGIN
    UPDATE tenant SET trust_level = 'T3' WHERE id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'trust_level T3 allowed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2a: 信任等级只能是 T0、T1、T2';
  END;
  BEGIN
    UPDATE tenant SET site_status = 'ARCHIVED' WHERE id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'site_status ARCHIVED allowed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2b: 站点状态只有四种，没有“归档”';
  END;
  BEGIN
    UPDATE tenant SET site_status = 'NORMAL' WHERE id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'T0 tenant got NORMAL site' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2c: T0 的站点状态不能是“正常”';
  END;
  BEGIN
    UPDATE tenant SET free_limit_members = -1 WHERE id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'negative free limit allowed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2d: 免费上限不能为负';
  END;
END $$;
-- 平台可以冻结、下线，可以调整上限
UPDATE tenant SET site_status = 'FROZEN', free_limit_members = 10, free_limit_storage_bytes = 5368709120
 WHERE id = 'bbbbbbbb-0000-0000-0000-000000000002';
UPDATE tenant SET site_status = 'OFFLINE' WHERE id = 'bbbbbbbb-0000-0000-0000-000000000002';
UPDATE tenant SET site_status = 'SUBDOMAIN_ONLY' WHERE id = 'bbbbbbbb-0000-0000-0000-000000000002';
DO $$ BEGIN RAISE NOTICE 'ok 2e: 平台可以冻结、下线、恢复站点，可以调整免费上限'; END $$;

-- updated_at 由触发器维护：写什么都会被改成当前时间
UPDATE tenant SET updated_at = '2000-01-01T00:00:00Z' WHERE id = 'bbbbbbbb-0000-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT updated_at FROM tenant WHERE id = 'bbbbbbbb-0000-0000-0000-000000000002') < '2026-01-01T00:00:00Z' THEN
    RAISE EXCEPTION 'tenant.updated_at is not maintained by trigger' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2f: tenant.updated_at 由触发器维护';
END $$;
RESET ROLE;

-- ---------- 3. 商户只能改自己租户的资料列 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$
DECLARE
  stmt text;
  n int;
BEGIN
  FOREACH stmt IN ARRAY ARRAY[
    $q$UPDATE tenant SET trust_level = 'T2'$q$,
    $q$UPDATE tenant SET site_status = 'NORMAL'$q$,
    $q$UPDATE tenant SET status = 'ACTIVE'$q$,
    $q$UPDATE tenant SET kyc_verified_at = now()$q$,
    $q$UPDATE tenant SET free_limit_members = 9999$q$,
    $q$UPDATE tenant SET free_limit_storage_bytes = 1$q$,
    $q$UPDATE tenant SET free_limit_sites = 9, free_limit_custom_domains = 9, free_limit_monthly_pageviews = 9$q$,
    $q$UPDATE tenant SET slug = 'someone-else'$q$,
    $q$UPDATE tenant SET country = 'US'$q$,
    $q$UPDATE tenant SET data_region = 'VN'$q$,
    $q$UPDATE tenant SET updated_at = now()$q$,
    $q$UPDATE tenant SET display_name_zh = 'x', trust_level = 'T1'$q$,
    $q$DELETE FROM tenant$q$,
    $q$INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ('self-made','X','X','VN','lighting','1.0')$q$
  ] LOOP
    BEGIN
      EXECUTE stmt;
      RAISE EXCEPTION 'tenant role was allowed to run: %', stmt USING ERRCODE='T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 3a: 商户改不了信任等级、站点状态、租户状态、核验时间、免费上限、子域名、所在国';

  UPDATE tenant SET display_name_zh = '越南灯具厂（新）', legal_name = 'Lamp Vietnam Co., Ltd.', admin_locales = ARRAY['zh-CN','en','vi'],
                    industry_pack = 'lighting', industry_pack_version = '1.1', sales_sees_own_inquiries_only = true;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'profile update touched % rows', n USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3b: 商户可以改自己租户的资料列，而且只改到自己这一行';

  UPDATE tenant SET display_name_zh = 'hacked' WHERE id = 'bbbbbbbb-0000-0000-0000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'cross-tenant tenant update' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM tenant) <> 1 THEN RAISE EXCEPTION 'tenant leak' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3c: 改不到、也看不到别的租户';
END $$;

-- ---------- 4. 平台员工：商户不可见；角色取值与 STAFF_ROLES 一致 ----------
DO $$ BEGIN
  BEGIN
    PERFORM 1 FROM staff_account;
    RAISE EXCEPTION 'tenant role can read staff_account' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 4a: 商户读不到平台员工表';
  END;
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$
DECLARE r text;
BEGIN
  INSERT INTO staff_account (user_id, role) VALUES ('cccccccc-1111-0000-0000-000000000003', 'PLATFORM_ADMIN');
  FOREACH r IN ARRAY ARRAY['OPERATIONS', 'SUPPORT', 'FINANCE_OPS', 'REVIEWER', 'PLATFORM_ADMIN'] LOOP
    UPDATE staff_account SET role = r WHERE user_id = 'cccccccc-1111-0000-0000-000000000003';
  END LOOP;
  RAISE NOTICE 'ok 4b: 五个员工角色都能写入';
  FOREACH r IN ARRAY ARRAY['CONSULTANT', 'OWNER', 'ADMIN', 'support'] LOOP
    BEGIN
      UPDATE staff_account SET role = r WHERE user_id = 'cccccccc-1111-0000-0000-000000000003';
      RAISE EXCEPTION 'staff role % allowed', r USING ERRCODE='T0001';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 4c: 旧的 CONSULTANT 和别的取值被拒绝';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
