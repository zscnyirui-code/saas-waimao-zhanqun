-- =====================================================================
-- 0925_i2_enforcement.sql 的断言：处置必须对应已生效的员工操作；商户申诉一次；另一人复核
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出；满足时输出 ok N，最后一条是“全部测试通过”。
-- =====================================================================
SET client_min_messages = notice;

SET ROLE app_platform;
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000009';
SET app.access_reason = '处理举报与处置';
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-my','Lamp MY Sdn Bhd','甲：马来西亚灯饰厂','MY','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-sg','Kettle SG Pte Ltd','乙：新加坡小家电厂','SG','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','甲老板'),
 ('aaaaaaaa-1111-0000-0000-000000000002','sales@lamp.example','甲业务'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','乙老板'),
 ('eeeeeeee-1111-0000-0000-000000000009','ops@platform.example','运营同事'),
 ('eeeeeeee-1111-0000-0000-000000000008','review@platform.example','复核同事');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO staff_account (user_id, role) VALUES
 ('eeeeeeee-1111-0000-0000-000000000009','PLATFORM_ADMIN'),
 ('eeeeeeee-1111-0000-0000-000000000008','SUPPORT');
INSERT INTO abuse_report (id, tenant_id, source, category, target_url, description, dedupe_key) VALUES
 ('dddddddd-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','EMAIL','COUNTERFEIT','https://lamp-my.example.com/p/x','仿牌灯具','<a1@brand.example>'),
 ('dddddddd-0000-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','EMAIL','FRAUD','https://kettle-sg.example.com/','虚假发货','<b1@buyer.example>');
-- 员工操作：冻结站点（第二个人复核后生效）、下线页面（还在待复核）、两条警告（提交即生效，甲、乙各一）
INSERT INTO staff_action (id, staff_id, tenant_id, action_type, risk_level, review_mode, reason, idempotency_key) VALUES
 ('5a5a5a5a-0000-0000-0000-000000000001','eeeeeeee-1111-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','SITE_FREEZE','HIGH','SECOND_PERSON','三家品牌方投诉仿牌','idem-enf-0000000000000001'),
 ('5a5a5a5a-0000-0000-0000-000000000002','eeeeeeee-1111-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','PAGE_TAKEDOWN','HIGH','SECOND_PERSON','页面使用他人商标','idem-enf-0000000000000002');
INSERT INTO staff_action (id, staff_id, tenant_id, action_type, reason, idempotency_key) VALUES
 ('5a5a5a5a-0000-0000-0000-000000000003','eeeeeeee-1111-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','ENFORCEMENT_WARNING','产品描述夸大认证','idem-enf-0000000000000003'),
 ('5a5a5a5a-0000-0000-0000-000000000004','eeeeeeee-1111-0000-0000-000000000009','bbbbbbbb-0000-0000-0000-000000000002','ENFORCEMENT_WARNING','买家投诉虚假发货','idem-enf-0000000000000004');
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000008';
UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = 'eeeeeeee-1111-0000-0000-000000000008' WHERE id = '5a5a5a5a-0000-0000-0000-000000000001';
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000009';

-- =====================================================================
-- 1. 登记处置：员工操作必须已生效、类别对得上、同一租户
-- =====================================================================
INSERT INTO enforcement_action (id, tenant_id, kind, policy_code, abuse_report_id, staff_action_id, merchant_notice, decided_by) VALUES
 ('e0e0e0e0-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','SITE_FREEZE','COUNTERFEIT','dddddddd-0000-0000-0000-000000000001',
  '5a5a5a5a-0000-0000-0000-000000000001','站点因销售仿冒品牌灯具被冻结。请删除涉事产品并提交品牌授权后申请解除。','eeeeeeee-1111-0000-0000-000000000009'),
 ('e0e0e0e0-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','WARNING','OTHER', NULL,
  '5a5a5a5a-0000-0000-0000-000000000003','产品描述里写了没有证书支撑的 CE 认证，请在 7 天内改正。','eeeeeeee-1111-0000-0000-000000000009'),
 ('e0e0e0e0-0000-0000-0000-000000000003','bbbbbbbb-0000-0000-0000-000000000002','WARNING','FRAUD','dddddddd-0000-0000-0000-000000000002',
  '5a5a5a5a-0000-0000-0000-000000000004','收到买家关于虚假发货的投诉，请在 3 天内提供物流凭证。','eeeeeeee-1111-0000-0000-000000000009');
DO $$ BEGIN
  RAISE NOTICE 'ok 1a: 冻结站点（已复核生效）与警告能登记为处置';
  BEGIN
    INSERT INTO enforcement_action (tenant_id, kind, policy_code, staff_action_id, page_id, merchant_notice, decided_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PAGE_TAKEDOWN','TRADEMARK','5a5a5a5a-0000-0000-0000-000000000002',
            'aaaaaaaa-4545-0000-0000-000000000001','页面因使用他人商标被下线。','eeeeeeee-1111-0000-0000-000000000009');
    RAISE EXCEPTION 'takedown recorded before review' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 1b: 员工操作还在待复核时登记不了处置（高危处置绕不过复核）';
  END;
  BEGIN
    INSERT INTO enforcement_action (tenant_id, kind, policy_code, staff_action_id, merchant_notice, decided_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','SERVICE_TERMINATION','FRAUD','5a5a5a5a-0000-0000-0000-000000000003',
            '用一条警告的操作去登记终止服务。','eeeeeeee-1111-0000-0000-000000000009');
    RAISE EXCEPTION 'kind mismatch accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO staff_action (id, staff_id, tenant_id, action_type, reason, idempotency_key)
    VALUES ('5a5a5a5a-0000-0000-0000-000000000007','eeeeeeee-1111-0000-0000-000000000009','bbbbbbbb-0000-0000-0000-000000000002','ENFORCEMENT_WARNING','乙的另一条警告','idem-enf-0000000000000007');
    INSERT INTO enforcement_action (tenant_id, kind, policy_code, staff_action_id, merchant_notice, decided_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WARNING','FRAUD','5a5a5a5a-0000-0000-0000-000000000007',
            '拿乙租户的员工操作登记甲的处置。','eeeeeeee-1111-0000-0000-000000000009');
    RAISE EXCEPTION 'cross-tenant staff action accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO staff_action (id, staff_id, tenant_id, action_type, reason, idempotency_key)
    VALUES ('5a5a5a5a-0000-0000-0000-000000000005','eeeeeeee-1111-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','ENFORCEMENT_WARNING','又一条警告','idem-enf-0000000000000005');
    INSERT INTO enforcement_action (tenant_id, kind, policy_code, abuse_report_id, staff_action_id, merchant_notice, decided_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WARNING','FRAUD','dddddddd-0000-0000-0000-000000000002','5a5a5a5a-0000-0000-0000-000000000005',
            '引用了乙租户的举报。','eeeeeeee-1111-0000-0000-000000000009');
    RAISE EXCEPTION 'cross-tenant abuse report accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO enforcement_action (tenant_id, kind, policy_code, staff_action_id, merchant_notice, decided_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WARNING','OTHER','5a5a5a5a-0000-0000-0000-000000000003',
            '同一条员工操作登记两次处置。','eeeeeeee-1111-0000-0000-000000000009');
    RAISE EXCEPTION 'one staff action, two enforcements' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO staff_action (id, staff_id, tenant_id, action_type, reason, idempotency_key)
    VALUES ('5a5a5a5a-0000-0000-0000-000000000006','eeeeeeee-1111-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','ENFORCEMENT_WARNING','冒名登记','idem-enf-0000000000000006');
    INSERT INTO enforcement_action (tenant_id, kind, policy_code, staff_action_id, merchant_notice, decided_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WARNING','OTHER','5a5a5a5a-0000-0000-0000-000000000006',
            '处置人写成了复核同事。','eeeeeeee-1111-0000-0000-000000000008');
    RAISE EXCEPTION 'decided_by differs from the action requester' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 1c: 类别要对得上、同一租户（组合外键）、一条操作只对应一次处置、处置人就是操作的发起人';
  END;
END $$;

-- =====================================================================
-- 2. 商户：读本租户的处置；申诉一次；改不了别的
-- =====================================================================
SET ROLE app_user;
RESET app.staff_id;
RESET app.access_reason;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$
DECLARE n int;
BEGIN
  IF (SELECT count(*) FROM enforcement_action) <> 2 OR EXISTS (SELECT 1 FROM enforcement_action WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'merchant should read exactly its own enforcements' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2a: 商户只看得到本租户的处置';
  UPDATE enforcement_action SET appeal_text = '涉事产品是我们自有品牌，已附商标注册证与授权链', appeal_submitted_by = 'aaaaaaaa-1111-0000-0000-000000000001'
   WHERE id = 'e0e0e0e0-0000-0000-0000-000000000001';
  IF (SELECT appeal_submitted_at <> now() FROM enforcement_action WHERE id = 'e0e0e0e0-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'appeal time should be stamped' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2b: 商户成员以自己的名义提交申诉，申诉时刻由数据库盖';
  BEGIN
    UPDATE enforcement_action SET appeal_text = '再补充一点说明，换一种说法再申诉一次', appeal_submitted_by = 'aaaaaaaa-1111-0000-0000-000000000001'
     WHERE id = 'e0e0e0e0-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'second appeal accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 2c: 每个处置只能申诉一次';
  END;
  BEGIN
    UPDATE enforcement_action SET appeal_text = '替老板申诉，内容写得足够长了', appeal_submitted_by = 'aaaaaaaa-1111-0000-0000-000000000002'
     WHERE id = 'e0e0e0e0-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'appeal on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE enforcement_action SET merchant_notice = '商户自己改了处置说明' WHERE id = 'e0e0e0e0-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'merchant edited the notice' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE enforcement_action SET status = 'LIFTED' WHERE id = 'e0e0e0e0-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'merchant lifted its own sanction' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO enforcement_action (tenant_id, kind, policy_code, staff_action_id, merchant_notice, decided_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','WARNING','OTHER','5a5a5a5a-0000-0000-0000-000000000003','商户自己给自己登记处置','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'merchant inserted an enforcement' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2d: 商户不能替别人申诉，改不了处置说明与状态，也不能登记处置';
  END;
  -- 别的租户的处置：行级安全下一行也碰不到
  UPDATE enforcement_action SET appeal_text = '想申诉乙的处置，内容写得足够长了', appeal_submitted_by = 'aaaaaaaa-1111-0000-0000-000000000001'
   WHERE id = 'e0e0e0e0-0000-0000-0000-000000000003';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'merchant touched another tenant enforcement' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2e: 商户碰不到别的租户的处置';
END $$;
DO $$ BEGIN
  BEGIN
    PERFORM count(*) FROM abuse_report;
    RAISE EXCEPTION 'merchant read abuse reports' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2f: 商户看得到处置，但看不到举报本身（保护举报人）';
  END;
END $$;

-- =====================================================================
-- 3. 申诉复核：另一位员工；成立则撤销处置；结论只给一次
-- =====================================================================
SET ROLE app_platform;
RESET app.tenant_id;
RESET app.user_id;
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000009';
SET app.access_reason = '复核申诉';
DO $$ BEGIN
  BEGIN
    UPDATE enforcement_action SET appeal_reviewed_by = 'eeeeeeee-1111-0000-0000-000000000009', appeal_outcome = 'UPHELD', appeal_decision_note = '维持原处置'
     WHERE id = 'e0e0e0e0-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'decider reviewed own appeal' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN RAISE NOTICE 'ok 3a: 做出处置的人不能复核针对自己的申诉';
  END;
  BEGIN
    UPDATE enforcement_action SET appeal_reviewed_by = 'eeeeeeee-1111-0000-0000-000000000008', appeal_outcome = 'UPHELD', appeal_decision_note = '冒名复核'
     WHERE id = 'e0e0e0e0-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'reviewer impersonated' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE enforcement_action SET appeal_reviewed_by = 'eeeeeeee-1111-0000-0000-000000000008', appeal_outcome = 'UPHELD', appeal_decision_note = '没人申诉'
     WHERE id = 'e0e0e0e0-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'decision without appeal' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 3b: 复核人必须是当前会话的员工；没有申诉无从复核';
  END;
END $$;
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000008';
UPDATE enforcement_action SET appeal_reviewed_by = 'eeeeeeee-1111-0000-0000-000000000008', appeal_outcome = 'OVERTURNED',
       appeal_decision_note = '商标注册证与授权链核实无误，撤销冻结'
 WHERE id = 'e0e0e0e0-0000-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT status <> 'OVERTURNED' OR lifted_at <> now() OR appeal_decided_at <> now() FROM enforcement_action WHERE id = 'e0e0e0e0-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'overturned appeal should revoke the sanction' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3c: 另一位员工复核，申诉成立则处置撤销（时刻由数据库盖）';
  BEGIN
    UPDATE enforcement_action SET appeal_outcome = 'UPHELD' WHERE id = 'e0e0e0e0-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'appeal decision changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 3d: 撤销后的处置不能再改，申诉结论只有一次';
  END;
  BEGIN
    UPDATE enforcement_action SET status = 'LIFTED' WHERE id = 'e0e0e0e0-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'lifted without a reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE enforcement_action SET status = 'OVERTURNED' WHERE id = 'e0e0e0e0-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'overturned without appeal' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE enforcement_action SET status = 'LIFTED', lift_reason = '商户已删除未经证实的认证描述' WHERE id = 'e0e0e0e0-0000-0000-0000-000000000002';
  IF (SELECT lifted_at <> now() FROM enforcement_action WHERE id = 'e0e0e0e0-0000-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'lift time should be stamped' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3e: 员工解除要写理由；没有申诉不能记“撤销”';
END $$;

-- 解除之后商户不能再申诉
SET ROLE app_user;
RESET app.staff_id;
RESET app.access_reason;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    UPDATE enforcement_action SET appeal_text = '已经解除了还想申诉一下，内容足够长', appeal_submitted_by = 'aaaaaaaa-1111-0000-0000-000000000001'
     WHERE id = 'e0e0e0e0-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'appeal after lift accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 3f: 已解除的处置不能再申诉';
  END;
END $$;

RESET ROLE;
RESET app.tenant_id;
RESET app.user_id;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM table_registry WHERE table_name = 'enforcement_action' AND kind = 'TENANT' AND module = 'I2' AND NOT public_read)
     OR obj_description('enforcement_action'::regclass, 'pg_class') NOT LIKE 'I2 %' THEN
    RAISE EXCEPTION 'registry or comment wrong' USING ERRCODE='T0001'; END IF;
  IF has_column_privilege('app_user', 'enforcement_action', 'status', 'UPDATE') OR NOT has_column_privilege('app_user', 'enforcement_action', 'appeal_text', 'UPDATE')
     OR has_table_privilege('app_user', 'enforcement_action', 'INSERT') OR has_table_privilege('app_public', 'enforcement_action', 'SELECT') THEN
    RAISE EXCEPTION 'privileges wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4: 登记在 I2 名下；商户只有读与申诉两列的修改权，买家端没有任何权限';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
