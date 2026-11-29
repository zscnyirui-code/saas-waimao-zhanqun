-- =====================================================================
-- 0960_identity_and_retention.sql 的断言（一）：身份与墓碑
--   1. R-035 系统员工账号：恰好一个 is_system 的员工，编号固定为 00000000-0000-4000-8000-000000000000（接口约定）；
--      app_is_system_staff() 只认 app_platform + 系统账号 + 非运营台登录；
--   2. R-058 账号注销按原地匿名化：清空联系方式必须同时记 erased_at，erased_at 写入后不能清除，系统账号不能注销；
--   3. R-044 第 4 款：第二人复核排除系统账号；
--   4. R-048 企业验证资料（kyb_document、beneficial_owner）的平台读取闸：要本事务 app.staff_action_id 指向同租户、
--      已生效的 KYB_DOCUMENT_VIEW；系统账号豁免；kyb_case 本身不在闸内；
--   5. R-053 租户下线留墓碑：变 CLOSED 时盖 closed_at；purged_at 只能记在已下线的租户上；已清理的租户不能重新启用、slug 不能改、不释放。
-- 期望值来自 .eng/runtime/review/frz04-rulings-draft.md 各条「### R-0xx」；错误码按本库惯例：谁能做 42501，业务规则 23514。
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子 ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('a0960000-0000-4000-8000-000000000001', 'frz04-id-a', 'Identity A Co., Ltd.', '身份甲', 'VN', 'lighting', '1.0'),
 ('b0960000-0000-4000-8000-000000000002', 'frz04-id-b', 'Identity B Sdn Bhd', '身份乙', 'MY', 'appliance', '1.0'),
 ('c0960000-0000-4000-8000-000000000003', 'frz04-id-c', 'Identity C Pte Ltd', '身份丙', 'SG', 'lighting', '1.0'),
 ('d0960000-0000-4000-8000-000000000004', 'frz04-id-d', 'Identity D Co., Ltd.', '身份丁', 'VN', 'lighting', '1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('a0960000-1111-4000-8000-000000000001', 'id-owner-a@example.com', '甲老板'),
 ('b0960000-1111-4000-8000-000000000002', 'id-owner-b@example.com', '乙老板'),
 ('e0960000-1111-4000-8000-000000000001', 'staff-one@platform.example', '员工一'),
 ('e0960000-1111-4000-8000-000000000002', 'staff-two@platform.example', '员工二'),
 ('f0960000-1111-4000-8000-000000000001', 'erase-me@example.com', '要注销的人');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('a0960000-0000-4000-8000-000000000001', 'a0960000-1111-4000-8000-000000000001', 'OWNER'),
 ('b0960000-0000-4000-8000-000000000002', 'b0960000-1111-4000-8000-000000000002', 'OWNER');
INSERT INTO staff_account (user_id, role) VALUES
 ('e0960000-1111-4000-8000-000000000001', 'OPERATIONS'),
 ('e0960000-1111-4000-8000-000000000002', 'PLATFORM_ADMIN');
-- 系统员工账号的固定编号是接口约定（FRZ-04 负责人裁定，写入 DATABASE.md，所有测试统一用）
SELECT set_config('frz04.sys', '00000000-0000-4000-8000-000000000000', false);
RESET ROLE;

-- ---------- 1. R-035 系统员工账号与 app_is_system_staff() ----------
SET ROLE app_platform;
DO $$
DECLARE
  n int;
  sys uuid;
BEGIN
  SELECT count(*) INTO n FROM staff_account WHERE is_system;
  IF n <> 1 THEN
    RAISE EXCEPTION '应当恰好有一个系统员工账号（staff_account.is_system），实际 % 个', n USING ERRCODE = 'T0001';
  END IF;
  sys := nullif(current_setting('frz04.sys'), '')::uuid;
  IF NOT EXISTS (SELECT 1 FROM staff_account WHERE is_system AND user_id = sys) THEN
    RAISE EXCEPTION '系统员工账号应使用固定编号 %（接口约定）', sys USING ERRCODE = 'T0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM user_account WHERE id = sys) THEN
    RAISE EXCEPTION '系统员工账号没有对应的 user_account' USING ERRCODE = 'T0001';
  END IF;

  PERFORM set_config('app.staff_id', sys::text, true), set_config('app.access_reason', 'system:frz04.acceptance:run-0001', true);
  IF NOT coalesce(app_is_system_staff(), false) THEN
    RAISE EXCEPTION 'app_platform + 系统账号 + 非运营台登录，app_is_system_staff() 应为真' USING ERRCODE = 'T0001';
  END IF;
  PERFORM set_config('app.staff_id', 'e0960000-1111-4000-8000-000000000001', true);
  IF coalesce(app_is_system_staff(), false) THEN
    RAISE EXCEPTION '普通员工被当成了系统账号' USING ERRCODE = 'T0001';
  END IF;
  PERFORM set_config('app.staff_id', '', true);
  IF coalesce(app_is_system_staff(), false) THEN
    RAISE EXCEPTION '没有员工会话时 app_is_system_staff() 应为假' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 1a: 恰好一个系统员工账号；app_is_system_staff() 只认 app_platform 下的系统账号';
END $$;
RESET ROLE;

SET ROLE app_user;
DO $$
DECLARE
  v boolean;
BEGIN
  PERFORM set_config('app.tenant_id', 'a0960000-0000-4000-8000-000000000001', true),
          set_config('app.staff_id', current_setting('frz04.sys'), true),
          set_config('app.initiator', 'SYSTEM', true);
  BEGIN
    v := app_is_system_staff();
  EXCEPTION WHEN insufficient_privilege THEN
    v := false;   -- EXECUTE 只授给 app_platform 也算对
  END;
  IF coalesce(v, false) THEN
    RAISE EXCEPTION '商户角色带上系统账号编号也不能被当成平台程序' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 1b: 商户角色冒充不了系统账号';
END $$;
RESET ROLE;

-- ---------- 2. R-058 账号注销按原地匿名化 ----------
SET ROLE app_platform;
DO $$
BEGIN
  PERFORM set_config('app.staff_id', 'e0960000-1111-4000-8000-000000000001', true), set_config('app.access_reason', 'FRZ-04 验收：账号注销', true);
  BEGIN
    UPDATE user_account SET email = NULL, phone = NULL WHERE id = 'f0960000-1111-4000-8000-000000000001';
    RAISE EXCEPTION '没记 erased_at 就清空了邮箱和手机' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE user_account SET email = NULL, phone = NULL, erased_at = now() WHERE id = 'f0960000-1111-4000-8000-000000000001';
  IF NOT FOUND THEN
    RAISE EXCEPTION '注销（清空联系方式并记 erased_at）没有生效' USING ERRCODE = 'T0001';
  END IF;
  BEGIN
    UPDATE user_account SET erased_at = NULL, email = 'back-again@example.com' WHERE id = 'f0960000-1111-4000-8000-000000000001';
    RAISE EXCEPTION 'erased_at 写入后被清除了' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE user_account SET email = NULL, phone = NULL, erased_at = now() WHERE id = nullif(current_setting('frz04.sys'), '')::uuid;
    IF FOUND THEN
      RAISE EXCEPTION '系统账号被注销了' USING ERRCODE = 'T0001';
    END IF;
  EXCEPTION WHEN check_violation OR insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2: 注销须同时记 erased_at、写入后不可清除；系统账号不能注销';
END $$;
RESET ROLE;

-- ---------- 3. R-044 第 4 款：第二人复核排除系统账号 ----------
SET ROLE app_platform;
SELECT set_config('app.staff_id', 'e0960000-1111-4000-8000-000000000001', false),
       set_config('app.access_reason', 'FRZ-04 验收：冻结要第二人复核', false);
INSERT INTO staff_action (id, staff_id, tenant_id, action_type, reason, risk_level, review_mode, idempotency_key) VALUES
 ('e0960000-5a00-4000-8000-000000000001', 'e0960000-1111-4000-8000-000000000001', 'd0960000-0000-4000-8000-000000000004',
  'TENANT_FREEZE', '验收：第二人复核不能是系统账号', 'HIGH', 'SECOND_PERSON', 'frz04-0960-freeze-review-0001');
DO $$
BEGIN
  PERFORM set_config('app.staff_id', current_setting('frz04.sys'), true), set_config('app.access_reason', 'system:frz04.acceptance:run-0002', true);
  BEGIN
    UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = nullif(current_setting('frz04.sys'), '')::uuid
     WHERE id = 'e0960000-5a00-4000-8000-000000000001';
    RAISE EXCEPTION '系统账号当了高危操作的第二人复核' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3: 系统账号不能做第二人复核';
END $$;
SELECT set_config('app.staff_id', '', false), set_config('app.access_reason', '', false);
RESET ROLE;

-- ---------- 4. R-048 企业验证资料的平台读取闸 ----------
-- 造数用系统账号（豁免）：闸只管员工“看”，不管平台程序建行
SET ROLE app_platform;
SELECT set_config('app.staff_id', current_setting('frz04.sys'), false),
       set_config('app.access_reason', 'system:frz04.seed:kyb-0001', false);
INSERT INTO kyb_case (id, tenant_id) VALUES
 ('a0960000-4400-4000-8000-000000000001', 'a0960000-0000-4000-8000-000000000001'),
 ('b0960000-4400-4000-8000-000000000002', 'b0960000-0000-4000-8000-000000000002');
INSERT INTO beneficial_owner (id, tenant_id, case_id, full_name, is_ubo, ownership_pct, nationality, residence_country) VALUES
 ('a0960000-4b00-4000-8000-000000000001', 'a0960000-0000-4000-8000-000000000001', 'a0960000-4400-4000-8000-000000000001', 'Nguyen Van A', true, 60, 'VN', 'VN'),
 ('b0960000-4b00-4000-8000-000000000002', 'b0960000-0000-4000-8000-000000000002', 'b0960000-4400-4000-8000-000000000002', 'Tan Bee Lian', true, 80, 'MY', 'MY');
INSERT INTO kyb_document (tenant_id, case_id, doc_type, storage_key, mime_type, size_bytes, sha256) VALUES
 ('a0960000-0000-4000-8000-000000000001', 'a0960000-4400-4000-8000-000000000001', 'REGISTRATION_CERT', 'kyb/a/reg.pdf', 'application/pdf', 1024, repeat('a', 64)),
 ('b0960000-0000-4000-8000-000000000002', 'b0960000-4400-4000-8000-000000000002', 'REGISTRATION_CERT', 'kyb/b/reg.pdf', 'application/pdf', 2048, repeat('b', 64));
-- 员工一申请看甲的验证文件（高危，第二人复核）；另建一条不对口的 TENANT_DATA_ACCESS
SELECT set_config('app.staff_id', 'e0960000-1111-4000-8000-000000000001', false),
       set_config('app.access_reason', 'FRZ-04 验收：核对甲的登记证明', false);
INSERT INTO staff_action (id, staff_id, tenant_id, action_type, target_type, target_ref, reason, risk_level, review_mode, idempotency_key) VALUES
 ('e0960000-5b00-4000-8000-000000000001', 'e0960000-1111-4000-8000-000000000001', 'a0960000-0000-4000-8000-000000000001',
  'KYB_DOCUMENT_VIEW', 'kyb_case', 'a0960000-4400-4000-8000-000000000001', '验收：查看甲的验证文件', 'HIGH', 'SECOND_PERSON', 'frz04-0960-kyb-view-0001'),
 ('e0960000-5b00-4000-8000-000000000002', 'e0960000-1111-4000-8000-000000000001', 'a0960000-0000-4000-8000-000000000001',
  'TENANT_DATA_ACCESS', NULL, NULL, '验收：查看甲的商户数据', 'NORMAL', 'NONE', 'frz04-0960-tenant-data-0001');
RESET ROLE;

SET ROLE app_platform;
DO $$
DECLARE
  n_doc int;
  n_bo int;
  n_case int;
BEGIN
  PERFORM set_config('app.staff_id', 'e0960000-1111-4000-8000-000000000001', true),
          set_config('app.access_reason', 'FRZ-04 验收：核对甲的登记证明', true),
          set_config('app.staff_action_id', '', true);
  SELECT count(*) INTO n_doc FROM kyb_document;
  SELECT count(*) INTO n_bo FROM beneficial_owner;
  SELECT count(*) INTO n_case FROM kyb_case;
  IF n_doc <> 0 OR n_bo <> 0 THEN
    RAISE EXCEPTION '没带员工操作就看到了验证文件 % 份、受益人 % 位', n_doc, n_bo USING ERRCODE = 'T0001';
  END IF;
  IF n_case <> 2 THEN
    RAISE EXCEPTION 'kyb_case 本身不在闸内，运营台应看得到 2 件，实际 %', n_case USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 4a: 不带 app.staff_action_id 的普通员工看不到验证文件与受益人（案件本身照常可见）';

  PERFORM set_config('app.staff_action_id', 'e0960000-5b00-4000-8000-000000000001', true);
  SELECT count(*) INTO n_doc FROM kyb_document;
  IF n_doc <> 0 THEN
    RAISE EXCEPTION '还没经第二人复核生效的 KYB_DOCUMENT_VIEW 就放行了 % 份文件', n_doc USING ERRCODE = 'T0001';
  END IF;
  PERFORM set_config('app.staff_action_id', 'e0960000-5b00-4000-8000-000000000002', true);
  SELECT count(*) INTO n_doc FROM kyb_document;
  IF n_doc <> 0 THEN
    RAISE EXCEPTION '类别不对口的员工操作（TENANT_DATA_ACCESS）放行了 % 份验证文件', n_doc USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 4b: 待复核的、类别不对口的员工操作都不放行';
END $$;
RESET ROLE;

-- 员工二复核通过
SET ROLE app_platform;
SELECT set_config('app.staff_id', 'e0960000-1111-4000-8000-000000000002', false),
       set_config('app.access_reason', 'FRZ-04 验收：复核查看验证文件', false);
UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = 'e0960000-1111-4000-8000-000000000002'
 WHERE id = 'e0960000-5b00-4000-8000-000000000001';
DO $$
DECLARE
  n_a int;
  n_b int;
  n_bo int;
BEGIN
  PERFORM set_config('app.staff_id', 'e0960000-1111-4000-8000-000000000001', true),
          set_config('app.access_reason', 'FRZ-04 验收：核对甲的登记证明', true),
          set_config('app.staff_action_id', 'e0960000-5b00-4000-8000-000000000001', true);
  SELECT count(*) FILTER (WHERE tenant_id = 'a0960000-0000-4000-8000-000000000001'),
         count(*) FILTER (WHERE tenant_id = 'b0960000-0000-4000-8000-000000000002') INTO n_a, n_b FROM kyb_document;
  SELECT count(*) INTO n_bo FROM beneficial_owner;
  IF n_a <> 1 OR n_b <> 0 OR n_bo <> 1 THEN
    RAISE EXCEPTION '生效的 KYB_DOCUMENT_VIEW（甲）应只放行甲的 1 份文件与 1 位受益人，实际 甲 % 份、乙 % 份、受益人 % 位', n_a, n_b, n_bo USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 4c: 生效的 KYB_DOCUMENT_VIEW 只放行同一租户的验证资料';

  PERFORM set_config('app.staff_id', current_setting('frz04.sys'), true),
          set_config('app.access_reason', 'system:frz04.acceptance:run-0003', true),
          set_config('app.staff_action_id', '', true);
  SELECT count(*) INTO n_a FROM kyb_document;
  IF n_a <> 2 THEN
    RAISE EXCEPTION '系统账号（平台程序）应豁免读取闸，看得到 2 份，实际 %', n_a USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 4d: 系统账号豁免读取闸';
END $$;
SELECT set_config('app.staff_id', '', false), set_config('app.access_reason', '', false), set_config('app.staff_action_id', '', false);
RESET ROLE;

-- ---------- 5. R-053 租户下线留墓碑 ----------
SET ROLE app_platform;
DO $$
DECLARE
  v timestamptz;
BEGIN
  PERFORM set_config('app.staff_id', current_setting('frz04.sys'), true), set_config('app.access_reason', 'system:frz04.tenant_close:run-0001', true);
  UPDATE tenant SET status = 'CLOSED' WHERE id = 'd0960000-0000-4000-8000-000000000004';
  SELECT closed_at INTO v FROM tenant WHERE id = 'd0960000-0000-4000-8000-000000000004';
  IF v IS NULL THEN
    RAISE EXCEPTION '租户变 CLOSED 时没有盖 closed_at' USING ERRCODE = 'T0001';
  END IF;
  BEGIN
    UPDATE tenant SET purged_at = now() WHERE id = 'a0960000-0000-4000-8000-000000000001';
    RAISE EXCEPTION '没下线的租户记上了 purged_at' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5a: 变 CLOSED 时盖 closed_at；purged_at 只能记在已下线的租户上';
END $$;
RESET ROLE;

-- 丙下线满 90 天、已清理：造数时临时关掉租户表的用户触发器，把下线时刻往前拨
ALTER TABLE tenant DISABLE TRIGGER USER;
SET ROLE app_platform;
UPDATE tenant SET status = 'CLOSED', closed_at = now() - interval '100 days' WHERE id = 'c0960000-0000-4000-8000-000000000003';
RESET ROLE;
ALTER TABLE tenant ENABLE TRIGGER USER;

SET ROLE app_platform;
DO $$
BEGIN
  PERFORM set_config('app.staff_id', current_setting('frz04.sys'), true), set_config('app.access_reason', 'system:frz04.tenant_purge:run-0001', true);
  UPDATE tenant SET purged_at = now() WHERE id = 'c0960000-0000-4000-8000-000000000003';
  IF NOT FOUND THEN
    RAISE EXCEPTION '下线满 90 天的租户记不上 purged_at' USING ERRCODE = 'T0001';
  END IF;
  BEGIN
    UPDATE tenant SET status = 'ACTIVE' WHERE id = 'c0960000-0000-4000-8000-000000000003';
    RAISE EXCEPTION '已清理的租户被重新启用了' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE tenant SET slug = 'frz04-id-c-renamed' WHERE id = 'c0960000-0000-4000-8000-000000000003';
    RAISE EXCEPTION '已清理租户的 slug 被改了' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
    VALUES ('frz04-id-c', 'Squatter Co', '抢注', 'SG', 'lighting', '1.0');
    RAISE EXCEPTION '墓碑租户的 slug 被别人拿走了' USING ERRCODE = 'T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  IF NOT EXISTS (SELECT 1 FROM tenant WHERE id = 'c0960000-0000-4000-8000-000000000003' AND slug = 'frz04-id-c' AND legal_name = 'Identity C Pte Ltd') THEN
    RAISE EXCEPTION '墓碑应保留 id、slug、legal_name' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 5b: 已清理的租户留作墓碑：不能重新启用、slug 不能改也不释放，法定名称保留';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
