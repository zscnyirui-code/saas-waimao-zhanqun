-- =====================================================================
-- 0204_h6_autonomy.sql 的断言：常设授权（签署、不可改、到期与撤销、唯一）、自主度等级、
-- 停止开关（商户级、平台对单个租户、平台按功能/按行业/按全平台），以及跨租户读写。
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
 ('aaaaaaaa-1111-0000-0000-000000000003','admin@pump.example','A 管理员'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@furniture.example','B 老板'),
 ('dddddddd-1111-0000-0000-000000000009','ops@platform.example','平台员工');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','ADMIN'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
-- FRZ-04 裁定：签社媒常设授权要 T1（R-062）并已接受当前版本的社媒自动化授权书（R-066）；T1 之前要有已通过的企业验证（0130）。
-- 以平台程序（系统员工账号，固定编号）造数。
SELECT set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', false), set_config('app.access_reason', 'system:frz04.seed:autonomy-0204', false);
INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address,
                      submitted_at, decided_at, approved_at) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','APPROVED','VN','0312345678','Pump VN Co., Ltd.','Nguyen Van Bom','12 Nguyen Hue, Ho Chi Minh City', now(), now(), now()),
 ('bbbbbbbb-0000-0000-0000-000000000002','APPROVED','MY','202401234568','Furniture MY Sdn Bhd','Tan Sofa','8 Jalan Sultan, Kuala Lumpur', now(), now(), now());
UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now()
 WHERE id IN ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002');
INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance) VALUES
 ('SOCIAL_AUTOMATION', '2026-11', now() - interval '1 day', true);
INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','SOCIAL_AUTOMATION','2026-11','aaaaaaaa-1111-0000-0000-000000000001'),
 ('bbbbbbbb-0000-0000-0000-000000000002','SOCIAL_AUTOMATION','2026-11','bbbbbbbb-1111-0000-0000-000000000002');
SELECT set_config('app.staff_id', '', false), set_config('app.access_reason', '', false);
-- 租户 B 的一份授权；租户 A 一份已经过了有效期、还没被标成到期的授权
INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, valid_from, valid_until, signed_by, signed_at) VALUES
 ('b6000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','social.post','FACEBOOK', now(), now() + interval '90 days','bbbbbbbb-1111-0000-0000-000000000002', now()),
 ('a6000000-0000-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','social.post','LINKEDIN', now() - interval '100 days', now() - interval '10 days','aaaaaaaa-1111-0000-0000-000000000001', now() - interval '100 days');
INSERT INTO workflow_run (id, tenant_id, workflow_key, workflow_version, trigger_info, budget_micros, idempotency_key) VALUES
 ('a1000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','W12_SOCIAL_PUBLISH','1','{}',1000000,'social:post-1');
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';

-- ---------- 1. 常设授权：签署 ----------
INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, scope, limits, valid_until, signed_by) VALUES
 ('a6000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','social.post','FACEBOOK',
  '{"content_types":["PRODUCT","FACTORY"],"languages":["en"],"time_window":{"from":"09:00","to":"18:00"},"allow_ai_edited_images":false}',
  '{"per_week":5}', now() + interval '90 days','aaaaaaaa-1111-0000-0000-000000000001');
DO $$ BEGIN
  IF (SELECT status FROM autopilot_grant WHERE id = 'a6000000-0000-0000-0000-000000000001') <> 'ACTIVE' THEN
    RAISE EXCEPTION 'new grant is not ACTIVE' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 不能替别人签
    INSERT INTO autopilot_grant (tenant_id, action, scope_key, valid_until, signed_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','social.post','INSTAGRAM', now() + interval '90 days','aaaaaaaa-1111-0000-0000-000000000003');
    RAISE EXCEPTION 'grant signed on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 同一个动作、同一个对象，同时只有一份生效的授权
    INSERT INTO autopilot_grant (tenant_id, action, scope_key, valid_until, signed_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','social.post','FACEBOOK', now() + interval '90 days','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'two active grants for one action and scope' USING ERRCODE='T0001';
  -- R-090 把“一个 ACTIVE”的唯一索引换成区间不重叠触发器：拒绝可能是 23505、23P01、23514 或 P0001；核对确实只留一份
  EXCEPTION WHEN unique_violation OR exclusion_violation OR check_violation OR raise_exception THEN NULL;
  END;
  IF (SELECT count(*) FROM autopilot_grant WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND action = 'social.post'
        AND scope_key = 'FACEBOOK' AND status = 'ACTIVE') <> 1 THEN
    RAISE EXCEPTION 'more than one active grant for one action and scope' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO autopilot_grant (tenant_id, action, scope_key, valid_until, signed_by, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','social.post','X', now() + interval '90 days','aaaaaaaa-1111-0000-0000-000000000001','PAUSED');
    RAISE EXCEPTION 'unknown grant status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 签署时只能是生效
    INSERT INTO autopilot_grant (tenant_id, action, scope_key, valid_until, signed_by, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','social.post','X', now() + interval '90 days','aaaaaaaa-1111-0000-0000-000000000001','EXPIRED');
    RAISE EXCEPTION 'grant created as EXPIRED' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO autopilot_grant (tenant_id, action, scope_key, valid_from, valid_until, signed_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','social.post','X', now(), now() - interval '1 day','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'grant with empty validity' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO autopilot_grant (tenant_id, action, scope_key, valid_until, signed_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','Social Post','X', now() + interval '90 days','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'malformed action' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 必须有有效期
    INSERT INTO autopilot_grant (tenant_id, action, scope_key, signed_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','social.post','X','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'grant without valid_until' USING ERRCODE='T0001';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  -- 另一个平台是另一份授权
  INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, valid_until, signed_by)
  VALUES ('a6000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','social.post','INSTAGRAM', now() + interval '90 days','aaaaaaaa-1111-0000-0000-000000000001');
  RAISE NOTICE 'ok 1a: 授权由当前登录的成员签署、签署时只能是生效、必须有有效期；同一动作同一对象同时只有一份生效；状态与动作格式受约束';
END $$;

-- ---------- 常设授权：签了以后不能改，只能到期或撤销 ----------
DO $$ BEGIN
  BEGIN  -- 悄悄把每周上限调大
    UPDATE autopilot_grant SET limits = '{"per_week":50}' WHERE id = 'a6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'grant limits widened in place' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE autopilot_grant SET scope = scope || '{"allow_ai_edited_images":true}' WHERE id = 'a6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'grant scope widened in place' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE autopilot_grant SET valid_until = valid_until + interval '1 year' WHERE id = 'a6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'grant validity extended in place' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE autopilot_grant SET signed_by = 'aaaaaaaa-1111-0000-0000-000000000003' WHERE id = 'a6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'grant signer changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 没到期不能标成到期
    UPDATE autopilot_grant SET status = 'EXPIRED' WHERE id = 'a6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'grant expired early' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 撤销要留下撤销时间和撤销人
    UPDATE autopilot_grant SET status = 'REVOKED' WHERE id = 'a6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'grant revoked without revoker' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 撤销人只能是当前登录的成员
    UPDATE autopilot_grant SET status = 'REVOKED', revoked_at = now(), revoked_by = 'aaaaaaaa-1111-0000-0000-000000000003'
    WHERE id = 'a6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'grant revoked on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM autopilot_grant WHERE id = 'a6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'tenant deleted a grant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1b: 授权签署后范围、限额、有效期、签署人都改不了；没到期标不成到期；撤销必须留下撤销人且是当前成员；商户删不掉';
END $$;

-- 撤销；终态不可再变；撤销后可以重新签
UPDATE autopilot_grant SET status = 'REVOKED', revoked_at = now(), revoked_by = 'aaaaaaaa-1111-0000-0000-000000000001', revoke_reason = '改成每条都确认'
WHERE id = 'a6000000-0000-0000-0000-000000000001';
-- 已过期的那一份：标成到期
UPDATE autopilot_grant SET status = 'EXPIRED' WHERE id = 'a6000000-0000-0000-0000-000000000009';
DO $$ BEGIN
  BEGIN
    UPDATE autopilot_grant SET status = 'ACTIVE', revoked_at = NULL, revoked_by = NULL WHERE id = 'a6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'revoked grant reactivated' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE autopilot_grant SET status = 'ACTIVE' WHERE id = 'a6000000-0000-0000-0000-000000000009';
    RAISE EXCEPTION 'expired grant reactivated' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE autopilot_grant SET revoke_reason = '改口' WHERE id = 'a6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'revoked grant edited' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, limits, valid_until, signed_by)
  VALUES ('a6000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','social.post','FACEBOOK','{"per_week":3}', now() + interval '90 days','aaaaaaaa-1111-0000-0000-000000000001');
  RAISE NOTICE 'ok 1c: 已撤销、已到期是终态，不能恢复也不能再改；旧授权失效后可以重新签一份';
END $$;

-- 自动动作记下所依据的授权
INSERT INTO workflow_step (id, tenant_id, run_id, step_key, kind, autopilot_grant_id) VALUES
 ('a2000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000001','publish:facebook','PROGRAM','a6000000-0000-0000-0000-000000000003');
DO $$ BEGIN
  BEGIN  -- 不能记成别的租户的授权
    INSERT INTO workflow_step (tenant_id, run_id, step_key, kind, autopilot_grant_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000001','publish:x','PROGRAM','b6000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'step references another tenant''s grant' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1d: 自动动作的那一步记下所依据的授权编号；记不成别的租户的授权';
END $$;

-- ---------- 2. 自主度等级 ----------
INSERT INTO autonomy_setting (tenant_id, action, level, updated_by) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','social.post','L1','aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-0000-0000-0000-000000000001','inquiry.auto_receipt','L0','aaaaaaaa-1111-0000-0000-000000000001');
DO $$ BEGIN
  BEGIN  -- L3 完全自主：本方案不提供
    INSERT INTO autonomy_setting (tenant_id, action, level) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','article.publish','L3');
    RAISE EXCEPTION 'L3 accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO autonomy_setting (tenant_id, action, level) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','social.post','L2');
    RAISE EXCEPTION 'two settings for one action' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO autonomy_setting (tenant_id, action, level) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','social.post','L2');
    RAISE EXCEPTION 'cross-tenant autonomy_setting insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE autonomy_setting SET level = 'L2' WHERE action = 'social.post';
  RAISE NOTICE 'ok 2: 自主度等级只有 L0、L1、L2（没有 L3）；每个动作一行；写不进别的租户';
END $$;

-- ---------- 3. 停止开关：落在一个租户头上的暂停 ----------
DO $$ BEGIN
  IF app_automation_paused_by('aaaaaaaa-0000-0000-0000-000000000001','social.post') IS NOT NULL THEN
    RAISE EXCEPTION 'paused before any switch' USING ERRCODE='T0001'; END IF;
END $$;
-- 商户只停自动发帖
INSERT INTO automation_switch (id, tenant_id, scope, paused_by_type, paused_by) VALUES
 ('a7000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','social.post','TENANT','aaaaaaaa-1111-0000-0000-000000000001');
DO $$ BEGIN
  IF app_automation_paused_by('aaaaaaaa-0000-0000-0000-000000000001','social.post') IS DISTINCT FROM 'TENANT'
     OR app_automation_paused_by('aaaaaaaa-0000-0000-0000-000000000001','site.publish_fact_sync') IS NOT NULL THEN
    RAISE EXCEPTION 'feature-scoped tenant pause wrong' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 重复点“暂停”不会多出一行
    INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','social.post','TENANT','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'two active pauses for one scope' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','Everything','TENANT','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'malformed pause scope' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','ALL','SYSTEM','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'unknown paused_by_type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 商户不能冒充平台登记暂停
    INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by, reason) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','ALL','PLATFORM','aaaaaaaa-1111-0000-0000-000000000001','x');
    RAISE EXCEPTION 'tenant inserted a PLATFORM pause' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 也不能把暂停记在别的成员名下
    INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','article.publish','TENANT','aaaaaaaa-1111-0000-0000-000000000003');
    RAISE EXCEPTION 'pause recorded under another member' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','ALL','TENANT','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'cross-tenant pause insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3a: 商户可以只停某个动作；同一范围同时只有一次未恢复的暂停；商户不能冒充平台登记暂停、不能记在别人名下，也停不了别的租户';
END $$;
-- 商户再按“暂停全部自动化”
INSERT INTO automation_switch (id, tenant_id, scope, paused_by_type, paused_by) VALUES
 ('a7000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','ALL','TENANT','aaaaaaaa-1111-0000-0000-000000000001');
DO $$ BEGIN
  IF app_automation_paused_by('aaaaaaaa-0000-0000-0000-000000000001','site.publish_fact_sync') IS DISTINCT FROM 'TENANT' THEN
    RAISE EXCEPTION 'tenant-wide pause not effective' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3b: 商户级“暂停全部自动化”对所有动作生效';
END $$;
RESET ROLE;

-- 平台对租户 A 按下暂停
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN  -- 平台的处置动作必须填原因
    INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','ALL','PLATFORM','dddddddd-1111-0000-0000-000000000009');
    RAISE EXCEPTION 'PLATFORM pause without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
INSERT INTO automation_switch (id, tenant_id, scope, paused_by_type, paused_by, reason) VALUES
 ('a7000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','ALL','PLATFORM','dddddddd-1111-0000-0000-000000000009','帖子被大量举报，暂停核查');
RESET ROLE;

SET ROLE app_user;
DO $$ BEGIN
  IF app_automation_paused_by('aaaaaaaa-0000-0000-0000-000000000001','social.post') IS DISTINCT FROM 'PLATFORM' THEN
    RAISE EXCEPTION 'platform pause does not take precedence' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 恢复也要记在当前成员名下
    UPDATE automation_switch SET resumed_at = now(), resumed_by = 'aaaaaaaa-1111-0000-0000-000000000003' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'resume recorded under another member' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 商户恢复自己按的两次暂停
  UPDATE automation_switch SET resumed_at = now(), resumed_by = 'aaaaaaaa-1111-0000-0000-000000000001' WHERE paused_by_type = 'TENANT';
  IF app_automation_paused_by('aaaaaaaa-0000-0000-0000-000000000001','social.post') IS DISTINCT FROM 'PLATFORM' THEN
    RAISE EXCEPTION 'platform pause lifted by tenant resume' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 平台按的，商户恢复不了
    UPDATE automation_switch SET resumed_at = now(), resumed_by = 'aaaaaaaa-1111-0000-0000-000000000001'
    WHERE id = 'a7000000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'tenant resumed a PLATFORM pause' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 也不能把它改成“自己按的”
    UPDATE automation_switch SET paused_by_type = 'TENANT' WHERE id = 'a7000000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'tenant re-labelled a PLATFORM pause' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM automation_switch;
    RAISE EXCEPTION 'tenant deleted pause records' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 已恢复的记录不能再改
    UPDATE automation_switch SET resumed_at = NULL, resumed_by = NULL WHERE id = 'a7000000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'resumed pause re-opened' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3c: 平台对这个租户按的暂停优先，商户恢复不了、改不了、删不掉；恢复只能记在当前成员名下；已恢复的记录不能再改';
END $$;
-- 暂停记录登记后只能填恢复
INSERT INTO automation_switch (id, tenant_id, scope, paused_by_type, paused_by, reason) VALUES
 ('a7000000-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','article.publish','TENANT','aaaaaaaa-1111-0000-0000-000000000001','先停一下');
DO $$ BEGIN
  BEGIN
    UPDATE automation_switch SET scope = 'ALL' WHERE id = 'a7000000-0000-0000-0000-000000000004';
    RAISE EXCEPTION 'pause scope changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE automation_switch SET paused_at = now() - interval '1 year' WHERE id = 'a7000000-0000-0000-0000-000000000004';
    RAISE EXCEPTION 'pause time changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3d: 暂停记录登记后只能填恢复时间和恢复人';
END $$;

-- 租户 B 看不到租户 A 的授权、等级、暂停
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM autopilot_grant) <> 1 OR (SELECT count(*) FROM autonomy_setting) <> 0 OR (SELECT count(*) FROM automation_switch) <> 0 THEN
    RAISE EXCEPTION 'tenant B visibility wrong' USING ERRCODE='T0001'; END IF;
  UPDATE autopilot_grant SET status = 'REVOKED', revoked_at = now(), revoked_by = 'bbbbbbbb-1111-0000-0000-000000000002'
  WHERE id = 'a6000000-0000-0000-0000-000000000003';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant grant revoke' USING ERRCODE='T0001'; END IF;
  UPDATE autonomy_setting SET level = 'L0';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant autonomy_setting update' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO autopilot_grant (tenant_id, action, scope_key, valid_until, signed_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','social.post','TIKTOK', now() + interval '90 days','bbbbbbbb-1111-0000-0000-000000000002');
    RAISE EXCEPTION 'cross-tenant grant insert' USING ERRCODE='T0001';
  -- 0965 的信任等级、条款核对是 BEFORE 触发器，可能先于行级安全拦下（看不到甲的租户行）；都算被拒，再核对没有写进去
  EXCEPTION WHEN insufficient_privilege OR check_violation OR raise_exception THEN NULL;
  END;
  IF app_automation_paused_by('bbbbbbbb-0000-0000-0000-000000000002','social.post') IS NOT NULL THEN
    RAISE EXCEPTION 'tenant A pause leaked to tenant B' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3e: 租户 B 读不到、改不了租户 A 的授权、等级和暂停，也签不进租户 A；租户 A 的暂停不影响租户 B';
END $$;
RESET ROLE;
SET ROLE app_platform;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM autopilot_grant WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND scope_key = 'TIKTOK'
               AND signed_by = 'bbbbbbbb-1111-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'rejected cross-tenant grant was written anyway' USING ERRCODE='T0001'; END IF;
END $$;
RESET ROLE;

-- ---------- 4. 停止开关：平台按功能、按行业、按全平台 ----------
SET ROLE app_platform;
UPDATE automation_switch SET resumed_at = now(), resumed_by = 'dddddddd-1111-0000-0000-000000000009' WHERE id = 'a7000000-0000-0000-0000-000000000003';
UPDATE automation_switch SET resumed_at = now() WHERE id = 'a7000000-0000-0000-0000-000000000004';
INSERT INTO platform_automation_switch (id, scope_type, scope_key, reason, paused_by) VALUES
 ('d7000000-0000-0000-0000-000000000001','FEATURE','social.post','某社媒平台接口异常','dddddddd-1111-0000-0000-000000000009');
DO $$ BEGIN
  BEGIN
    INSERT INTO platform_automation_switch (scope_type, scope_key, reason) VALUES ('FEATURE','social.post','重复');
    RAISE EXCEPTION 'two active platform pauses for one scope' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO platform_automation_switch (scope_type, scope_key, reason) VALUES ('ALL','social.post','x');
    RAISE EXCEPTION 'ALL with a scope key' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO platform_automation_switch (scope_type, scope_key, reason) VALUES ('FEATURE','*','x');
    RAISE EXCEPTION 'FEATURE without a key' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO platform_automation_switch (scope_type, scope_key, reason) VALUES ('REGION','VN','x');
    RAISE EXCEPTION 'unknown scope_type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 必须填原因
    INSERT INTO platform_automation_switch (scope_type, scope_key) VALUES ('INDUSTRY','furniture');
    RAISE EXCEPTION 'platform pause without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  BEGIN
    UPDATE platform_automation_switch SET scope_key = 'article.publish' WHERE id = 'd7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'platform pause scope changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 4a: 平台级暂停按“全平台 / 功能 / 行业”登记，同一范围同时只有一次未恢复的；必须填原因；登记后只能恢复';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  -- 按功能：两个租户的这个动作都停，别的动作不受影响
  IF app_automation_paused_by('aaaaaaaa-0000-0000-0000-000000000001','social.post') IS DISTINCT FROM 'PLATFORM'
     OR app_automation_paused_by('aaaaaaaa-0000-0000-0000-000000000001','site.publish_fact_sync') IS NOT NULL THEN
    RAISE EXCEPTION 'platform FEATURE pause wrong for tenant A' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 商户读得到，但动不了
    UPDATE platform_automation_switch SET resumed_at = now();
    RAISE EXCEPTION 'tenant resumed a platform-wide pause' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO platform_automation_switch (scope_type, scope_key, reason) VALUES ('ALL','*','x');
    RAISE EXCEPTION 'tenant inserted a platform-wide pause' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF (SELECT count(*) FROM platform_automation_switch) <> 1 THEN
    RAISE EXCEPTION 'tenant cannot read platform pauses' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4b: 平台按功能暂停：所有租户的这个动作都停，别的动作照常；商户读得到、动不了';
END $$;
RESET ROLE;

SET ROLE app_platform;
UPDATE platform_automation_switch SET resumed_at = now(), resumed_by = 'dddddddd-1111-0000-0000-000000000009' WHERE id = 'd7000000-0000-0000-0000-000000000001';
INSERT INTO platform_automation_switch (id, scope_type, scope_key, reason) VALUES
 ('d7000000-0000-0000-0000-000000000002','INDUSTRY','furniture','家具行业的认证规则正在更新');
DO $$ BEGIN
  -- 按行业：只停这个行业的租户
  IF app_automation_paused_by('bbbbbbbb-0000-0000-0000-000000000002','social.post') IS DISTINCT FROM 'PLATFORM'
     OR app_automation_paused_by('bbbbbbbb-0000-0000-0000-000000000002','site.publish_fact_sync') IS DISTINCT FROM 'PLATFORM'
     OR app_automation_paused_by('aaaaaaaa-0000-0000-0000-000000000001','social.post') IS NOT NULL THEN
    RAISE EXCEPTION 'platform INDUSTRY pause wrong' USING ERRCODE='T0001'; END IF;
  UPDATE platform_automation_switch SET resumed_at = now() WHERE id = 'd7000000-0000-0000-0000-000000000002';
  IF app_automation_paused_by('bbbbbbbb-0000-0000-0000-000000000002','social.post') IS NOT NULL THEN
    RAISE EXCEPTION 'resumed INDUSTRY pause still effective' USING ERRCODE='T0001'; END IF;
  -- 全平台
  INSERT INTO platform_automation_switch (scope_type, reason) VALUES ('ALL','重大公共事件，全平台暂停自动发布');
  IF app_automation_paused_by('aaaaaaaa-0000-0000-0000-000000000001','social.post') IS DISTINCT FROM 'PLATFORM'
     OR app_automation_paused_by('bbbbbbbb-0000-0000-0000-000000000002','inquiry.auto_receipt') IS DISTINCT FROM 'PLATFORM' THEN
    RAISE EXCEPTION 'platform ALL pause not effective' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4c: 平台按行业暂停只停这个行业的租户；恢复后解除；按全平台暂停对所有租户的所有动作生效';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
