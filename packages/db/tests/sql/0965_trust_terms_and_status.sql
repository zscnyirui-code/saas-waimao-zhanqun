-- =====================================================================
-- 0965_cross_segment_guards.sql 的断言（一）：信任等级、条款、企业验证、租户状态联动
--   1. R-094 行业包：租户新选或变更的版本必须是 PUBLISHED（DRAFT 不能选）；
--   2. R-062、R-061 自有域名：T0 不能绑；T1 以未解绑的域名计数，默认最多 2 个，解绑后可再绑；
--   3. R-062、R-066 社媒常设授权：T0 不能签；签之前必须已接受“当前版本”的 SOCIAL_AUTOMATION；
--   4. R-063 企业验证在首次充值（CREDITED 的 topup）之后才能提交；
--   5. R-044 第 2 款、R-108：平台冻结站点要挂已生效的 SITE_FREEZE；tenant.site_status 变化在同一事务同步到本租户全部边缘路由，
--      写路由时一律取租户上的值；
--   6. R-130：e_tenant_can_collect() 在租户暂停、下线、站点冻结时为假；
--   7. R-141：SIGNUP、ONBOARDING_COMPLETED、FIRST_TOPUP 只能写进官网租户（platform_site）；
--   8. R-043：数据主体请求挂的工单必须是 DATA_SUBJECT_REQUEST 类，账单争议队列条目挂的工单必须是 BILLING_DISPUTE 类。
-- 期望值来自 .eng/runtime/review/frz04-rulings-draft.md 各条「### R-0xx」与第三节 3.1。
-- 规格没写错误码的守卫，接受本库常用的三种拒绝（42501、23514、P0001），并核对拒绝之后数据没有变；每组都配了能通过的对照。
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子 ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('a0965000-0000-4000-8000-000000000001', 'frz04-g-a', 'Guard A Co., Ltd.', '守卫甲', 'VN', 'lighting', '1.0'),
 ('b0965000-0000-4000-8000-000000000002', 'frz04-g-b', 'Guard B Sdn Bhd', '守卫乙', 'MY', 'lighting', '1.0'),
 ('c0965000-0000-4000-8000-000000000003', 'frz04-g-c', 'Guard C Pte Ltd', '守卫丙', 'SG', 'lighting', '1.0'),
 ('d0965000-0000-4000-8000-000000000004', 'frz04-g-d', 'Guard D Co., Ltd.', '守卫丁', 'VN', 'lighting', '1.0'),
 ('e0965000-0000-4000-8000-000000000005', 'frz04-g-e', 'Guard E Co., Ltd.', '守卫戊', 'VN', 'lighting', '1.0'),
 ('f0965000-0000-4000-8000-000000000006', 'frz04-g-f', 'Guard F Co., Ltd.', '守卫己', 'VN', 'lighting', '1.0'),
 ('0f965000-0000-4000-8000-0000000000ff', 'frz04-official', 'Platform Official Site', '平台官网', 'SG', 'lighting', '1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('a0965000-1111-4000-8000-000000000001', 'g-owner-a@example.com', '甲老板'),
 ('b0965000-1111-4000-8000-000000000002', 'g-owner-b@example.com', '乙老板'),
 ('e0965000-1111-4000-8000-000000000001', 'g-staff-one@platform.example', '员工一'),
 ('e0965000-1111-4000-8000-000000000002', 'g-staff-two@platform.example', '员工二');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('a0965000-0000-4000-8000-000000000001', 'a0965000-1111-4000-8000-000000000001', 'OWNER'),
 ('b0965000-0000-4000-8000-000000000002', 'b0965000-1111-4000-8000-000000000002', 'OWNER');
INSERT INTO staff_account (user_id, role) VALUES
 ('e0965000-1111-4000-8000-000000000001', 'OPERATIONS'),
 ('e0965000-1111-4000-8000-000000000002', 'PLATFORM_ADMIN');
INSERT INTO site (id, tenant_id) VALUES
 ('a0965000-3333-4000-8000-000000000001', 'a0965000-0000-4000-8000-000000000001'),
 ('b0965000-3333-4000-8000-000000000002', 'b0965000-0000-4000-8000-000000000002'),
 ('c0965000-3333-4000-8000-000000000003', 'c0965000-0000-4000-8000-000000000003'),
 ('e0965000-3333-4000-8000-000000000005', 'e0965000-0000-4000-8000-000000000005');
-- 社媒自动化授权书两版：旧版 2026-10、当前版 2026-11（都要求重新接受）
INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance) VALUES
 ('SOCIAL_AUTOMATION', '2026-10', now() - interval '60 days', true),
 ('SOCIAL_AUTOMATION', '2026-11', now() - interval '1 day', true);
INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by) VALUES
 ('b0965000-0000-4000-8000-000000000002', 'SOCIAL_AUTOMATION', '2026-10', 'b0965000-1111-4000-8000-000000000002');
-- 行业包 lighting 的一个草稿版本
INSERT INTO pack_version (id, pack_id, version, changelog)
SELECT 'a0965000-9a00-4000-8000-000000000001', p.id, '9.9', '{"en":"draft for FRZ-04 acceptance"}' FROM industry_pack p WHERE p.code = 'lighting';
RESET ROLE;

-- 乙升到 T1、戊转为 ACTIVE、己已下线：正常路径要先过企业验证与员工操作，造数时临时关掉租户表的用户触发器
ALTER TABLE tenant DISABLE TRIGGER USER;
SET ROLE app_platform;
UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = 'b0965000-0000-4000-8000-000000000002';
UPDATE tenant SET status = 'ACTIVE' WHERE id IN ('e0965000-0000-4000-8000-000000000005', 'c0965000-0000-4000-8000-000000000003', 'd0965000-0000-4000-8000-000000000004');
UPDATE tenant SET status = 'CLOSED' WHERE id = 'f0965000-0000-4000-8000-000000000006';
RESET ROLE;
ALTER TABLE tenant ENABLE TRIGGER USER;

-- ---------- 1. R-094 行业包只能选 PUBLISHED 的版本 ----------
SET ROLE app_user;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id', 'b0965000-0000-4000-8000-000000000002', true),
          set_config('app.user_id', 'b0965000-1111-4000-8000-000000000002', true),
          set_config('app.initiator', 'MEMBER', true);
  BEGIN
    UPDATE tenant SET industry_pack_version = '9.9' WHERE id = 'b0965000-0000-4000-8000-000000000002';
    RAISE EXCEPTION '租户选了行业包的草稿版本 9.9' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege OR raise_exception THEN NULL;
  END;
  IF (SELECT industry_pack_version FROM tenant WHERE id = 'b0965000-0000-4000-8000-000000000002') <> '1.0' THEN
    RAISE EXCEPTION '被拒之后行业包版本却变了' USING ERRCODE = 'T0001';
  END IF;
  UPDATE tenant SET industry_pack_version = '1.0', display_name_zh = '守卫乙（改名）' WHERE id = 'b0965000-0000-4000-8000-000000000002';
  IF NOT FOUND THEN
    RAISE EXCEPTION '保持已发布版本、改资料列应当可以' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 1: 行业包版本只能选 PUBLISHED 的（R-094）；保持已发布版本照常改资料';
END $$;
RESET ROLE;

-- ---------- 2. R-062、R-061 自有域名 ----------
SET ROLE app_platform;
DO $$
BEGIN
  PERFORM set_config('app.staff_id', 'e0965000-1111-4000-8000-000000000001', true), set_config('app.access_reason', 'FRZ-04 验收：绑定域名', true);
  BEGIN
    INSERT INTO site_domain (tenant_id, site_id, hostname) VALUES
     ('a0965000-0000-4000-8000-000000000001', 'a0965000-3333-4000-8000-000000000001', 'www.frz04-guard-a.example');
    RAISE EXCEPTION 'T0 租户绑上了自有域名' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege OR raise_exception THEN NULL;
  END;
  INSERT INTO site_domain (id, tenant_id, site_id, hostname) VALUES
   ('b0965000-dddd-4000-8000-000000000001', 'b0965000-0000-4000-8000-000000000002', 'b0965000-3333-4000-8000-000000000002', 'www.frz04-guard-b.example'),
   ('b0965000-dddd-4000-8000-000000000002', 'b0965000-0000-4000-8000-000000000002', 'b0965000-3333-4000-8000-000000000002', 'frz04-guard-b.example');
  BEGIN
    INSERT INTO site_domain (tenant_id, site_id, hostname) VALUES
     ('b0965000-0000-4000-8000-000000000002', 'b0965000-3333-4000-8000-000000000002', 'shop.frz04-guard-b.example');
    RAISE EXCEPTION 'T1 租户绑了第 3 个自有域名（默认上限 2）' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege OR raise_exception THEN NULL;
  END;
  UPDATE site_domain SET status = 'REMOVED', removed_at = now() WHERE id = 'b0965000-dddd-4000-8000-000000000002';
  INSERT INTO site_domain (tenant_id, site_id, hostname) VALUES
   ('b0965000-0000-4000-8000-000000000002', 'b0965000-3333-4000-8000-000000000002', 'shop.frz04-guard-b.example');
  RAISE NOTICE 'ok 2: T0 不能绑自有域名；T1 按未解绑的计数，最多 2 个，解绑一个后可再绑（R-061、R-062）';
END $$;
RESET ROLE;

-- ---------- 3. R-062、R-066 社媒常设授权 ----------
SET ROLE app_user;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id', 'a0965000-0000-4000-8000-000000000001', true),
          set_config('app.user_id', 'a0965000-1111-4000-8000-000000000001', true),
          set_config('app.initiator', 'MEMBER', true);
  BEGIN
    INSERT INTO autopilot_grant (tenant_id, action, scope_key, valid_until, signed_by)
    VALUES ('a0965000-0000-4000-8000-000000000001', 'social.post', 'FACEBOOK', now() + interval '30 days', 'a0965000-1111-4000-8000-000000000001');
    RAISE EXCEPTION 'T0 租户签了社媒常设授权' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege OR raise_exception THEN NULL;
  END;
  PERFORM set_config('app.tenant_id', 'b0965000-0000-4000-8000-000000000002', true),
          set_config('app.user_id', 'b0965000-1111-4000-8000-000000000002', true);
  BEGIN
    INSERT INTO autopilot_grant (tenant_id, action, scope_key, valid_until, signed_by)
    VALUES ('b0965000-0000-4000-8000-000000000002', 'social.post', 'FACEBOOK', now() + interval '30 days', 'b0965000-1111-4000-8000-000000000002');
    RAISE EXCEPTION '只接受过旧版社媒自动化授权书就签了常设授权' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege OR raise_exception THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM autopilot_grant WHERE tenant_id = 'b0965000-0000-4000-8000-000000000002') THEN
    RAISE EXCEPTION '被拒的授权却留下了' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 3a: T0 不能签社媒常设授权；没接受当前版本的社媒自动化授权书也不能签';
END $$;
RESET ROLE;

SET ROLE app_platform;
INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by) VALUES
 ('b0965000-0000-4000-8000-000000000002', 'SOCIAL_AUTOMATION', '2026-11', 'b0965000-1111-4000-8000-000000000002');
RESET ROLE;
SET ROLE app_user;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id', 'b0965000-0000-4000-8000-000000000002', true),
          set_config('app.user_id', 'b0965000-1111-4000-8000-000000000002', true),
          set_config('app.initiator', 'MEMBER', true);
  INSERT INTO autopilot_grant (tenant_id, action, scope_key, valid_until, signed_by)
  VALUES ('b0965000-0000-4000-8000-000000000002', 'social.post', 'FACEBOOK', now() + interval '30 days', 'b0965000-1111-4000-8000-000000000002');
  RAISE NOTICE 'ok 3b: T1 且接受了当前版本，社媒常设授权可以签（对照）';
END $$;
RESET ROLE;

-- ---------- 4. R-063 企业验证要先充值 ----------
SET ROLE app_platform;
SELECT set_config('app.staff_id', 'e0965000-1111-4000-8000-000000000001', false), set_config('app.access_reason', 'FRZ-04 验收：企业验证资料', false);
INSERT INTO kyb_case (id, tenant_id, registration_country, registration_no, legal_name, legal_representative, registered_address) VALUES
 ('b0965000-4400-4000-8000-000000000001', 'b0965000-0000-4000-8000-000000000002', 'MY', '202401234567', 'Guard B Sdn Bhd', 'Tan Ah Kow', '1 Jalan Ampang, Kuala Lumpur');
INSERT INTO beneficial_owner (tenant_id, case_id, full_name, is_ubo, ownership_pct, nationality, residence_country) VALUES
 ('b0965000-0000-4000-8000-000000000002', 'b0965000-4400-4000-8000-000000000001', 'Tan Ah Kow', true, 100, 'MY', 'MY');
INSERT INTO kyb_document (tenant_id, case_id, doc_type, storage_key, mime_type, size_bytes, sha256) VALUES
 ('b0965000-0000-4000-8000-000000000002', 'b0965000-4400-4000-8000-000000000001', 'REGISTRATION_CERT', 'kyb/b/ssm.pdf', 'application/pdf', 4096, repeat('c', 64));
SELECT set_config('app.staff_id', '', false), set_config('app.access_reason', '', false);
RESET ROLE;

SET ROLE app_user;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id', 'b0965000-0000-4000-8000-000000000002', true),
          set_config('app.user_id', 'b0965000-1111-4000-8000-000000000002', true),
          set_config('app.initiator', 'MEMBER', true);
  BEGIN
    UPDATE kyb_case SET status = 'IN_REVIEW' WHERE id = 'b0965000-4400-4000-8000-000000000001';
    RAISE EXCEPTION '没有首次充值就提交了企业验证' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege OR raise_exception THEN NULL;
  END;
  IF (SELECT status FROM kyb_case WHERE id = 'b0965000-4400-4000-8000-000000000001') <> 'NOT_SUBMITTED' THEN
    RAISE EXCEPTION '被拒之后企业验证状态却变了' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 4a: 没有 CREDITED 的充值，企业验证提交不了（R-063）';
END $$;
RESET ROLE;

-- 首笔充值入账（钱包与入账的正常路径另有测试；这里只要一条已入账的充值，造数时临时关掉两张表的用户触发器）
ALTER TABLE wallet DISABLE TRIGGER USER;
ALTER TABLE topup DISABLE TRIGGER USER;
SET ROLE app_platform;
INSERT INTO wallet (tenant_id, currency, remittance_code) VALUES ('b0965000-0000-4000-8000-000000000002', 'USD', 'FRZ04GB01');
INSERT INTO topup (tenant_id, currency, method, status, amount_minor, credited_micros, bank_reference, credited_by, credited_at)
VALUES ('b0965000-0000-4000-8000-000000000002', 'USD', 'MANUAL', 'CREDITED', 1000, 1000 * a5_micros_per_minor('USD'), 'FRZ04-BANK-0001',
        'e0965000-1111-4000-8000-000000000001', now());
RESET ROLE;
ALTER TABLE topup ENABLE TRIGGER USER;
ALTER TABLE wallet ENABLE TRIGGER USER;

SET ROLE app_user;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id', 'b0965000-0000-4000-8000-000000000002', true),
          set_config('app.user_id', 'b0965000-1111-4000-8000-000000000002', true),
          set_config('app.initiator', 'MEMBER', true);
  UPDATE kyb_case SET status = 'IN_REVIEW' WHERE id = 'b0965000-4400-4000-8000-000000000001';
  IF (SELECT status FROM kyb_case WHERE id = 'b0965000-4400-4000-8000-000000000001') <> 'IN_REVIEW' THEN
    RAISE EXCEPTION '有了首笔充值之后企业验证应能提交' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 4b: 首笔充值入账后企业验证可以提交（对照）';
END $$;
RESET ROLE;

-- ---------- 5. R-044 第 2 款与 R-108：站点冻结挂员工操作、同步边缘路由 ----------
SET ROLE app_platform;
SELECT set_config('app.staff_id', 'e0965000-1111-4000-8000-000000000001', false), set_config('app.access_reason', 'FRZ-04 验收：站点状态', false);
INSERT INTO edge_route (hostname, tenant_id, site_id, site_status) VALUES
 ('frz04-guard-c.sites.example', 'c0965000-0000-4000-8000-000000000003', 'c0965000-3333-4000-8000-000000000003', 'SUBDOMAIN_ONLY'),
 ('frz04-guard-e.sites.example', 'e0965000-0000-4000-8000-000000000005', 'e0965000-3333-4000-8000-000000000005', 'SUBDOMAIN_ONLY');
DO $$
BEGIN
  BEGIN
    UPDATE tenant SET site_status = 'FROZEN' WHERE id = 'c0965000-0000-4000-8000-000000000003';
    RAISE EXCEPTION '没挂 SITE_FREEZE 员工操作就把站点冻结了' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege OR check_violation OR raise_exception THEN NULL;
  END;
  IF (SELECT site_status FROM tenant WHERE id = 'c0965000-0000-4000-8000-000000000003') <> 'SUBDOMAIN_ONLY' THEN
    RAISE EXCEPTION '被拒之后站点状态却变了' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 5a: 平台冻结站点必须挂已生效的 SITE_FREEZE（R-044 第 2 款）';
END $$;
INSERT INTO staff_action (id, staff_id, tenant_id, action_type, target_type, target_ref, reason, risk_level, review_mode, idempotency_key) VALUES
 ('c0965000-5a00-4000-8000-000000000001', 'e0965000-1111-4000-8000-000000000001', 'c0965000-0000-4000-8000-000000000003',
  'SITE_FREEZE', 'site', 'c0965000-3333-4000-8000-000000000003', '验收：站点冻结', 'HIGH', 'SECOND_PERSON', 'frz04-0965-site-freeze-0001'),
 ('d0965000-5a00-4000-8000-000000000001', 'e0965000-1111-4000-8000-000000000001', 'd0965000-0000-4000-8000-000000000004',
  'TENANT_FREEZE', 'tenant', 'd0965000-0000-4000-8000-000000000004', '验收：租户冻结', 'HIGH', 'SECOND_PERSON', 'frz04-0965-tenant-freeze-0001');
SELECT set_config('app.staff_id', 'e0965000-1111-4000-8000-000000000002', false), set_config('app.access_reason', 'FRZ-04 验收：复核冻结', false);
UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = 'e0965000-1111-4000-8000-000000000002'
 WHERE id IN ('c0965000-5a00-4000-8000-000000000001', 'd0965000-5a00-4000-8000-000000000001');
SELECT set_config('app.staff_id', 'e0965000-1111-4000-8000-000000000001', false),
       set_config('app.access_reason', 'FRZ-04 验收：执行冻结', false),
       set_config('app.staff_action_id', 'c0965000-5a00-4000-8000-000000000001', false);
UPDATE tenant SET site_status = 'FROZEN' WHERE id = 'c0965000-0000-4000-8000-000000000003';
SELECT set_config('app.staff_action_id', 'd0965000-5a00-4000-8000-000000000001', false);
UPDATE tenant SET status = 'SUSPENDED' WHERE id = 'd0965000-0000-4000-8000-000000000004';
SELECT set_config('app.staff_action_id', '', false);
DO $$
DECLARE
  v text;
BEGIN
  IF EXISTS (SELECT 1 FROM edge_route WHERE tenant_id = 'c0965000-0000-4000-8000-000000000003' AND site_status <> 'FROZEN') THEN
    RAISE EXCEPTION '站点冻结后边缘路由没有在同一事务同步成 FROZEN' USING ERRCODE = 'T0001';
  END IF;
  IF (SELECT site_status FROM edge_route WHERE hostname = 'frz04-guard-e.sites.example') <> 'SUBDOMAIN_ONLY' THEN
    RAISE EXCEPTION '别的租户的边缘路由被改了' USING ERRCODE = 'T0001';
  END IF;
  BEGIN
    INSERT INTO edge_route (hostname, tenant_id, site_id, site_status) VALUES
     ('www2.frz04-guard-e.sites.example', 'e0965000-0000-4000-8000-000000000005', 'e0965000-3333-4000-8000-000000000005', 'OFFLINE');
    SELECT site_status INTO v FROM edge_route WHERE hostname = 'www2.frz04-guard-e.sites.example';
    IF v IS DISTINCT FROM 'SUBDOMAIN_ONLY' THEN
      RAISE EXCEPTION '写路由时站点状态应取租户上的值（SUBDOMAIN_ONLY），实际存了 %', v USING ERRCODE = 'T0001';
    END IF;
  EXCEPTION WHEN check_violation OR raise_exception THEN NULL;   -- 直接拒绝调用方给的不一致的值也可以
  END;
  RAISE NOTICE 'ok 5b: tenant.site_status 变化同步到本租户全部边缘路由，写路由时一律取租户上的值（R-108）';
END $$;
SELECT set_config('app.staff_id', '', false), set_config('app.access_reason', '', false);
RESET ROLE;

-- ---------- 6. R-130 租户可收款判断 ----------
SET ROLE app_public;
SELECT set_config('app.tenant_id', 'e0965000-0000-4000-8000-000000000005', false);
DO $$
BEGIN
  IF NOT coalesce(e_tenant_can_collect('e0965000-0000-4000-8000-000000000005'), false) THEN
    RAISE EXCEPTION '正常经营的租户应能收款（对照）' USING ERRCODE = 'T0001';
  END IF;
  IF coalesce(e_tenant_can_collect('d0965000-0000-4000-8000-000000000004'), true) THEN
    RAISE EXCEPTION '被暂停（SUSPENDED）的租户还能收款' USING ERRCODE = 'T0001';
  END IF;
  IF coalesce(e_tenant_can_collect('c0965000-0000-4000-8000-000000000003'), true) THEN
    RAISE EXCEPTION '站点被冻结（FROZEN）的租户还能收款' USING ERRCODE = 'T0001';
  END IF;
  IF coalesce(e_tenant_can_collect('f0965000-0000-4000-8000-000000000006'), true) THEN
    RAISE EXCEPTION '已下线（CLOSED）的租户还能收款' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 6: e_tenant_can_collect 在暂停、下线、站点冻结时为假，买家端也调用得到（R-130）';
END $$;
SELECT set_config('app.tenant_id', '', false);
RESET ROLE;

-- ---------- 7. R-141 注册漏斗事件只能进官网租户 ----------
SET ROLE app_platform;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM platform_site) THEN
    UPDATE platform_site SET tenant_id = '0f965000-0000-4000-8000-0000000000ff';
  ELSE
    INSERT INTO platform_site (singleton, tenant_id) VALUES (true, '0f965000-0000-4000-8000-0000000000ff');
  END IF;
END $$;
RESET ROLE;
SET ROLE app_user;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id', '0f965000-0000-4000-8000-0000000000ff', true), set_config('app.user_id', '', true), set_config('app.initiator', 'SYSTEM', true);
  INSERT INTO analytics_event (tenant_id, event_type, event_key)
  VALUES ('0f965000-0000-4000-8000-0000000000ff', 'SIGNUP', 'signup:a0965000-0000-4000-8000-000000000001');
  PERFORM set_config('app.tenant_id', 'a0965000-0000-4000-8000-000000000001', true);
  BEGIN
    INSERT INTO analytics_event (tenant_id, event_type, event_key)
    VALUES ('a0965000-0000-4000-8000-000000000001', 'SIGNUP', 'signup:b0965000-0000-4000-8000-000000000002');
    RAISE EXCEPTION '注册漏斗事件写进了官网以外的租户' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege OR raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO analytics_event (tenant_id, event_type, event_key)
    VALUES ('a0965000-0000-4000-8000-000000000001', 'FIRST_TOPUP', 'first_topup:b0965000-0000-4000-8000-000000000002');
    RAISE EXCEPTION '首充漏斗事件写进了官网以外的租户' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege OR raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 7: SIGNUP、FIRST_TOPUP 只能写进 platform_site 指定的官网租户（R-141）';
END $$;
RESET ROLE;

-- ---------- 8. R-043 工单类别与挂接对象一致 ----------
SET ROLE app_platform;
SELECT set_config('app.staff_id', 'e0965000-1111-4000-8000-000000000001', false), set_config('app.access_reason', 'FRZ-04 验收：工单类别', false);
INSERT INTO ticket (id, tenant_id, category, subject, source) VALUES
 ('a0965000-1717-4000-8000-000000000001', 'a0965000-0000-4000-8000-000000000001', 'GENERAL', '普通咨询', 'STAFF'),
 ('a0965000-1717-4000-8000-000000000002', 'a0965000-0000-4000-8000-000000000001', 'DATA_SUBJECT_REQUEST', '买家要求查阅数据', 'STAFF'),
 ('a0965000-1717-4000-8000-000000000003', 'a0965000-0000-4000-8000-000000000001', 'BILLING_DISPUTE', '对账单有异议', 'STAFF');
DO $$
BEGIN
  BEGIN
    INSERT INTO data_subject_request (tenant_id, ticket_id, request_type, subject_kind, requester_email, idempotency_key)
    VALUES ('a0965000-0000-4000-8000-000000000001', 'a0965000-1717-4000-8000-000000000001', 'ACCESS', 'BUYER', 'buyer-dsr@example.com', 'frz04-dsr-general-0001');
    RAISE EXCEPTION '数据主体请求挂到了普通工单上' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege OR raise_exception OR foreign_key_violation THEN NULL;
  END;
  INSERT INTO data_subject_request (tenant_id, ticket_id, request_type, subject_kind, requester_email, idempotency_key)
  VALUES ('a0965000-0000-4000-8000-000000000001', 'a0965000-1717-4000-8000-000000000002', 'ACCESS', 'BUYER', 'buyer-dsr@example.com', 'frz04-dsr-proper-00001');
  BEGIN
    INSERT INTO ops_queue_item (queue, tenant_id, ticket_id, title)
    VALUES ('BILLING_DISPUTE', 'a0965000-0000-4000-8000-000000000001', 'a0965000-1717-4000-8000-000000000001', '账单争议挂普通工单');
    RAISE EXCEPTION '账单争议队列条目挂到了普通工单上' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege OR raise_exception OR foreign_key_violation THEN NULL;
  END;
  INSERT INTO ops_queue_item (queue, tenant_id, ticket_id, title)
  VALUES ('BILLING_DISPUTE', 'a0965000-0000-4000-8000-000000000001', 'a0965000-1717-4000-8000-000000000003', '账单争议');
  RAISE NOTICE 'ok 8: 数据主体请求只挂 DATA_SUBJECT_REQUEST 工单，账单争议队列只挂 BILLING_DISPUTE 工单（R-043）';
END $$;
SELECT set_config('app.staff_id', '', false), set_config('app.access_reason', '', false);
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
