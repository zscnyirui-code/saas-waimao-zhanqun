-- =====================================================================
-- 0920_i1_ops_console.sql 的断言：五个队列、员工操作（原因、复核、延时生效、审计）、功能开关、站内公告
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出；满足时输出 ok N，最后一条是“全部测试通过”。
-- =====================================================================
SET client_min_messages = notice;

SET ROLE app_platform;
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000009';
SET app.access_reason = '运营台日常处理';
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-my','Lamp MY Sdn Bhd','甲：马来西亚灯饰厂','MY','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-sg','Kettle SG Pte Ltd','乙：新加坡小家电厂','SG','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','甲老板'),
 ('eeeeeeee-1111-0000-0000-000000000009','ops@platform.example','运营同事'),
 ('eeeeeeee-1111-0000-0000-000000000008','review@platform.example','复核同事');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER');
INSERT INTO staff_account (user_id, role) VALUES
 ('eeeeeeee-1111-0000-0000-000000000009','PLATFORM_ADMIN'),
 ('eeeeeeee-1111-0000-0000-000000000008','SUPPORT');
INSERT INTO abuse_report (id, tenant_id, source, category, target_url, description, dedupe_key) VALUES
 ('dddddddd-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','EMAIL','COUNTERFEIT',
  'https://lamp-my.example.com/products/x','仿牌灯具投诉','<m1@brand.example>');

-- =====================================================================
-- 1. 五个队列：每条指向它的对象；同一对象同一队列只有一个未结条目；结案要写结果
-- =====================================================================
INSERT INTO ops_queue_item (id, queue, tenant_id, abuse_report_id, title, priority) VALUES
 ('99999999-0000-0000-0000-000000000001','ABUSE_REPORT','aaaaaaaa-0000-0000-0000-000000000001','dddddddd-0000-0000-0000-000000000001','举报：仿牌灯具','HIGH');
-- 0950 的 ops_queue_item -> ticket 组合外键与 R-043 类别一致性：先造工单
INSERT INTO ticket (id, tenant_id, category, subject, source) VALUES
 ('aaaaaaaa-7171-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'BILLING_DISPUTE', '账单争议', 'STAFF'),
 ('aaaaaaaa-7171-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'SITE', '工单：域名验证不过', 'STAFF');
INSERT INTO ops_queue_item (queue, tenant_id, ticket_id, title) VALUES
 ('BILLING_DISPUTE','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-7171-0000-0000-000000000001','账单争议：11 月 20 日的一笔改站消耗'),
 ('TICKET','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-7171-0000-0000-000000000002','工单：域名验证不过');
INSERT INTO kyb_case (id, tenant_id) VALUES
 ('bbbbbbbb-4b4b-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002');
INSERT INTO ops_queue_item (queue, tenant_id, kyb_case_id, title) VALUES
 ('KYB_EXCEPTION','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-4b4b-0000-0000-000000000001','企业验证例外：受益人信息不一致');
INSERT INTO ops_queue_item (queue, tenant_id, title, context) VALUES
 ('PAYMENT_RISK','bbbbbbbb-0000-0000-0000-000000000002','支付风控复核：拒付率超过阈值','{"chargeback_rate": "0.012", "window_days": 30}');
DO $$ BEGIN
  RAISE NOTICE 'ok 1a: 五个队列各能入队：举报、账单争议、工单、企业验证例外、支付风控';
  BEGIN
    INSERT INTO ops_queue_item (queue, tenant_id, abuse_report_id, title)
    VALUES ('ABUSE_REPORT','aaaaaaaa-0000-0000-0000-000000000001','dddddddd-0000-0000-0000-000000000001','重复入队');
    RAISE EXCEPTION 'duplicate open abuse item' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ops_queue_item (queue, tenant_id, title) VALUES ('PAYMENT_RISK','bbbbbbbb-0000-0000-0000-000000000002','又命中一次');
    RAISE EXCEPTION 'duplicate open payment-risk item' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 1b: 同一对象在同一队列里只有一个未结条目（重复入队被唯一索引挡下）';
  END;
  BEGIN
    INSERT INTO ops_queue_item (queue, tenant_id, title) VALUES ('TICKET','aaaaaaaa-0000-0000-0000-000000000001','没有工单编号');
    RAISE EXCEPTION 'ticket item without ticket' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ops_queue_item (queue, kyb_case_id, title) VALUES ('KYB_EXCEPTION','bbbbbbbb-4b4b-0000-0000-000000000002','没有租户');
    RAISE EXCEPTION 'kyb item without tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ops_queue_item (queue, tenant_id, abuse_report_id, ticket_id, title)
    VALUES ('ABUSE_REPORT','aaaaaaaa-0000-0000-0000-000000000001','dddddddd-0000-0000-0000-000000000001','aaaaaaaa-7171-0000-0000-000000000009','两个对象');
    RAISE EXCEPTION 'item with two subjects' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ops_queue_item (queue, tenant_id, title) VALUES ('REFUND','aaaaaaaa-0000-0000-0000-000000000001','未知队列');
    RAISE EXCEPTION 'unknown queue' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ops_queue_item (queue, tenant_id, ticket_id, title, status, resolution)
    VALUES ('TICKET','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-7171-0000-0000-000000000003','直接结案','RESOLVED','x');
    RAISE EXCEPTION 'item created already resolved' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception OR check_violation THEN RAISE NOTICE 'ok 1c: 队列取值受约束；每个队列必须指向自己的那类对象且只指向一个；条目只能从“待处理”开始';
  END;
  UPDATE ops_queue_item SET status = 'IN_PROGRESS', assignee_id = 'eeeeeeee-1111-0000-0000-000000000009' WHERE id = '99999999-0000-0000-0000-000000000001';
  BEGIN
    UPDATE ops_queue_item SET status = 'RESOLVED' WHERE id = '99999999-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'resolved without resolution' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE ops_queue_item SET status = 'RESOLVED', resolution = '已下线涉事页面并警告商户' WHERE id = '99999999-0000-0000-0000-000000000001';
  IF (SELECT resolved_at <> now() OR resolved_by IS DISTINCT FROM 'eeeeeeee-1111-0000-0000-000000000009' FROM ops_queue_item WHERE id = '99999999-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'resolution should be stamped' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE ops_queue_item SET status = 'IN_PROGRESS' WHERE id = '99999999-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'resolved item reopened' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE ops_queue_item SET queue = 'TICKET' WHERE id = '99999999-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'queue changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception OR check_violation THEN NULL;
  END;
  -- 结案之后同一对象可以重新入队
  INSERT INTO ops_queue_item (queue, tenant_id, abuse_report_id, title)
  VALUES ('ABUSE_REPORT','aaaaaaaa-0000-0000-0000-000000000001','dddddddd-0000-0000-0000-000000000001','商户整改后复查');
  RAISE NOTICE 'ok 1d: 结案要写处理结果，时刻与处理人由数据库盖；结案不能重开、不能换队列；结案后同一对象可以重新入队';
END $$;

-- =====================================================================
-- 2. 员工操作：必填原因；高危要复核或延时生效；不能冒用、不能自己批自己；每一步写审计日志
-- =====================================================================
INSERT INTO staff_action (id, staff_id, tenant_id, action_type, target_type, target_ref, params, reason, idempotency_key) VALUES
 ('5a5a5a5a-0000-0000-0000-000000000001','eeeeeeee-1111-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001',
  'FREE_LIMIT_ADJUST','tenant','aaaaaaaa-0000-0000-0000-000000000001','{"free_limit_custom_domains": 2}','商户申请多开一个自有域名，已核实','idem-free-limit-000000001');
DO $$ BEGIN
  IF (SELECT status <> 'EFFECTIVE' OR effective_at <> now() FROM staff_action WHERE id = '5a5a5a5a-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'non-reviewed action should take effect immediately' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM audit_log WHERE target_id = '5a5a5a5a-0000-0000-0000-000000000001' AND action = 'staff_action.execute'
        AND actor_type = 'STAFF' AND actor_id = 'eeeeeeee-1111-0000-0000-000000000009' AND staff_id = 'eeeeeeee-1111-0000-0000-000000000009'
        AND access_reason = '商户申请多开一个自有域名，已核实' AND tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001') <> 1 THEN
    RAISE EXCEPTION 'staff action not audited with operator and reason' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2a: 普通动作提交即生效；审计日志里查得到操作人与原因（I1 验收）';
  BEGIN
    INSERT INTO staff_action (staff_id, tenant_id, action_type, reason, idempotency_key)
    VALUES ('eeeeeeee-1111-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','FREE_LIMIT_ADJUST','表单重复提交了一次','idem-free-limit-000000001');
    RAISE EXCEPTION 'double submit accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 2b: 表单重复提交被幂等键挡下';
  END;
  BEGIN
    INSERT INTO staff_action (staff_id, tenant_id, action_type, reason, idempotency_key)
    VALUES ('eeeeeeee-1111-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','CREDIT_GRANT','补','idem-credit-0000000000001');
    RAISE EXCEPTION 'action without a real reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO staff_action (staff_id, tenant_id, action_type, reason, idempotency_key)
    VALUES ('eeeeeeee-1111-0000-0000-000000000009', NULL, 'CREDIT_GRANT','发放补偿额度','idem-credit-0000000000002');
    RAISE EXCEPTION 'tenant action without tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2c: 每个动作必须填原因（至少 4 个字）；针对租户的动作必须写明租户';
  END;
  BEGIN
    INSERT INTO staff_action (staff_id, tenant_id, action_type, reason, idempotency_key)
    VALUES ('eeeeeeee-1111-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','SITE_FREEZE','仿牌证据确凿','idem-freeze-0000000000001');
    RAISE EXCEPTION 'freeze not marked high risk' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO staff_action (staff_id, tenant_id, action_type, risk_level, reason, idempotency_key)
    VALUES ('eeeeeeee-1111-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','KYB_DOCUMENT_VIEW','HIGH','核对营业执照','idem-kybdoc-0000000000001');
    RAISE EXCEPTION 'high-risk action without review' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2d: 冻结、看验证文件等高危动作必须标高危，并且必须复核或延时生效';
  END;
  BEGIN
    INSERT INTO staff_action (staff_id, tenant_id, action_type, reason, idempotency_key)
    VALUES ('eeeeeeee-1111-0000-0000-000000000008','aaaaaaaa-0000-0000-0000-000000000001','CREDIT_GRANT','以同事的名义发补偿','idem-credit-0000000000003');
    RAISE EXCEPTION 'impersonated another staff member' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2e: 只能以当前会话的员工发起，不能冒用同事';
  END;
END $$;

-- 第二个人复核：发起人自己批不了，另一位员工批了才生效
INSERT INTO staff_action (id, staff_id, tenant_id, action_type, target_type, target_ref, risk_level, review_mode, reason, idempotency_key, ops_queue_item_id) VALUES
 ('5a5a5a5a-0000-0000-0000-000000000002','eeeeeeee-1111-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001',
  'SITE_FREEZE','site','aaaaaaaa-3333-0000-0000-000000000001','HIGH','SECOND_PERSON','仿牌证据确凿：三家品牌方投诉','idem-freeze-0000000000002',
  '99999999-0000-0000-0000-000000000001');
DO $$ BEGIN
  IF (SELECT status <> 'PENDING_REVIEW' OR effective_at IS NOT NULL FROM staff_action WHERE id = '5a5a5a5a-0000-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'second-person action should wait for review' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = 'eeeeeeee-1111-0000-0000-000000000009' WHERE id = '5a5a5a5a-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'requester approved own high-risk action' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2f: 需要第二个人复核的动作提交后是“待复核”，发起人自己批不了';
  END;
END $$;
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000008';
UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = 'eeeeeeee-1111-0000-0000-000000000008', review_note = '核对了三份投诉材料'
 WHERE id = '5a5a5a5a-0000-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT status <> 'EFFECTIVE' OR reviewed_at <> now() OR effective_at <> now() FROM staff_action WHERE id = '5a5a5a5a-0000-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'reviewed action should be effective now' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM audit_log WHERE target_id = '5a5a5a5a-0000-0000-0000-000000000002') <> 2
     OR NOT EXISTS (SELECT 1 FROM audit_log WHERE target_id = '5a5a5a5a-0000-0000-0000-000000000002' AND action = 'staff_action.effective'
                    AND actor_id = 'eeeeeeee-1111-0000-0000-000000000008' AND metadata ->> 'review_note' = '核对了三份投诉材料') THEN
    RAISE EXCEPTION 'review not audited' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2g: 另一位员工复核后生效；提交与复核各有一条审计日志，复核那条的操作人是复核人';
  BEGIN
    UPDATE staff_action SET reason = '改个说法' WHERE id = '5a5a5a5a-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'reason edited after submit' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE staff_action SET status = 'PENDING_REVIEW' WHERE id = '5a5a5a5a-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'effective action sent back' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE staff_action SET ops_queue_item_id = NULL WHERE id = '5a5a5a5a-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'queue link changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 2h: 提交后内容、理由与来由不可改，已生效的不能退回待复核';
  END;
END $$;

-- 复核驳回：待复核 → 已撤销；撤销后不能再改
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000009';
INSERT INTO staff_action (id, staff_id, tenant_id, action_type, target_type, target_ref, risk_level, review_mode, reason, idempotency_key) VALUES
 ('5a5a5a5a-0000-0000-0000-000000000003','eeeeeeee-1111-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001',
  'PAGE_TAKEDOWN','page','aaaaaaaa-4545-0000-0000-000000000001','HIGH','SECOND_PERSON','页面疑似使用他人商标','idem-takedown-00000000001');
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000008';
UPDATE staff_action SET status = 'REVOKED', revoked_by = 'eeeeeeee-1111-0000-0000-000000000008', revoke_reason = '商户已提供商标授权书，驳回'
 WHERE id = '5a5a5a5a-0000-0000-0000-000000000003';
DO $$ BEGIN
  IF (SELECT status <> 'REVOKED' OR revoked_at <> now() OR effective_at IS NOT NULL FROM staff_action WHERE id = '5a5a5a5a-0000-0000-0000-000000000003') THEN
    RAISE EXCEPTION 'rejected action should be revoked and never effective' USING ERRCODE='T0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_log WHERE target_id = '5a5a5a5a-0000-0000-0000-000000000003' AND action = 'staff_action.revoke'
                 AND access_reason = '商户已提供商标授权书，驳回') THEN
    RAISE EXCEPTION 'revocation not audited with its reason' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = 'eeeeeeee-1111-0000-0000-000000000008' WHERE id = '5a5a5a5a-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'revoked action revived' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE staff_action SET status = 'REVOKED', revoked_by = 'eeeeeeee-1111-0000-0000-000000000008' WHERE id = '5a5a5a5a-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'revoked without a reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2i: 复核驳回即撤销，撤销理由进审计日志；撤销后不能复活；撤销必须写理由';
  END;
END $$;

-- 延时生效（单人运营）：没到时刻不能生效；到点后生效，再补一次事后复查；事后复查发现问题可以撤销
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000009';
INSERT INTO staff_action (id, staff_id, tenant_id, action_type, target_type, target_ref, risk_level, review_mode, effective_at, reason, idempotency_key) VALUES
 ('5a5a5a5a-0000-0000-0000-000000000004','eeeeeeee-1111-0000-0000-000000000009','bbbbbbbb-0000-0000-0000-000000000002',
  'TENANT_FREEZE','tenant','bbbbbbbb-0000-0000-0000-000000000002','HIGH','DELAYED', clock_timestamp() + interval '1 second',
  '连续三次充值后申请退款，疑似洗钱','idem-tfreeze-000000000001');
DO $$ BEGIN
  BEGIN
    UPDATE staff_action SET status = 'EFFECTIVE' WHERE id = '5a5a5a5a-0000-0000-0000-000000000004';
    RAISE EXCEPTION 'delayed action took effect early' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 2j: 延时生效的动作没到预定时刻不能生效';
  END;
  BEGIN
    INSERT INTO staff_action (staff_id, tenant_id, action_type, risk_level, review_mode, effective_at, reason, idempotency_key)
    VALUES ('eeeeeeee-1111-0000-0000-000000000009','bbbbbbbb-0000-0000-0000-000000000002','SITE_TAKEDOWN','HIGH','DELAYED', now() - interval '1 minute',
            '预定时刻在过去','idem-takedown-00000000002');
    RAISE EXCEPTION 'delayed action scheduled in the past' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception OR check_violation THEN RAISE NOTICE 'ok 2k: 延时生效必须给出将来的时刻';
  END;
END $$;
SELECT pg_sleep(1.2);
UPDATE staff_action SET status = 'EFFECTIVE' WHERE id = '5a5a5a5a-0000-0000-0000-000000000004';
UPDATE staff_action SET reviewed_by = 'eeeeeeee-1111-0000-0000-000000000009', review_note = '事后复查：证据充分，维持'
 WHERE id = '5a5a5a5a-0000-0000-0000-000000000004';
DO $$ BEGIN
  IF (SELECT status <> 'EFFECTIVE' OR reviewed_at <> now() OR effective_at <= requested_at FROM staff_action WHERE id = '5a5a5a5a-0000-0000-0000-000000000004') THEN
    RAISE EXCEPTION 'delayed action should be effective and post-reviewed' USING ERRCODE='T0001'; END IF;
  IF (SELECT array_agg(action ORDER BY action) FROM audit_log WHERE target_id = '5a5a5a5a-0000-0000-0000-000000000004')
     <> ARRAY['staff_action.effective', 'staff_action.post_review', 'staff_action.request'] THEN
    RAISE EXCEPTION 'delayed flow not fully audited' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2l: 到点后生效，再补一次事后复查；提交、生效、复查各有一条审计日志';
  BEGIN
    UPDATE staff_action SET reviewed_by = 'eeeeeeee-1111-0000-0000-000000000008', review_note = '再复查一次'
     WHERE id = '5a5a5a5a-0000-0000-0000-000000000004';
    RAISE EXCEPTION 'post review done twice' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 2m: 事后复查只做一次';
  END;
  UPDATE staff_action SET status = 'REVOKED', revoked_by = 'eeeeeeee-1111-0000-0000-000000000009', revoke_reason = '商户补交了资金来源证明，解冻'
   WHERE id = '5a5a5a5a-0000-0000-0000-000000000004';
  IF (SELECT status <> 'REVOKED' OR effective_at IS NULL FROM staff_action WHERE id = '5a5a5a5a-0000-0000-0000-000000000004') THEN
    RAISE EXCEPTION 'effective action should be revocable afterwards' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2n: 已生效的动作可以事后撤销（保留生效时刻）';
END $$;

-- 保密动作：审计行不挂租户，商户看不到
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000009';
INSERT INTO staff_action (id, staff_id, tenant_id, action_type, risk_level, review_mode, confidential, reason, idempotency_key) VALUES
 ('5a5a5a5a-0000-0000-0000-000000000005','eeeeeeee-1111-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001',
  'AUTHORITY_DISCLOSURE','HIGH','SECOND_PERSON', true, '按警方保全令提供询盘元数据（保密）','idem-disclose-00000000001');
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM audit_log WHERE target_id = '5a5a5a5a-0000-0000-0000-000000000005' AND tenant_id IS NOT NULL)
     OR NOT EXISTS (SELECT 1 FROM audit_log WHERE target_id = '5a5a5a5a-0000-0000-0000-000000000005' AND metadata ->> 'tenant_id' = 'aaaaaaaa-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'confidential action should be audited without tenant' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO staff_action (staff_id, tenant_id, action_type, confidential, reason, idempotency_key)
    VALUES ('eeeeeeee-1111-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','CREDIT_GRANT', true, '悄悄发补偿','idem-credit-0000000000004');
    RAISE EXCEPTION 'confidential credit grant accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2o: 保密动作的审计行不挂租户（租户编号只在摘要里）；只有官方披露与查看商户数据能标保密';
  END;
  INSERT INTO staff_action (staff_id, action_type, target_type, target_ref, reason, idempotency_key)
  VALUES ('eeeeeeee-1111-0000-0000-000000000009','MODEL_ENDPOINT_TOGGLE','model_endpoint','deepseek-official','供应商故障，临时停用','idem-endpoint-00000000001');
  RAISE NOTICE 'ok 2p: 平台级动作（停用模型端点）不挂租户';
END $$;

-- 不是员工、没有员工会话：都提交不了
SET app.staff_id = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    INSERT INTO staff_action (staff_id, tenant_id, action_type, reason, idempotency_key)
    VALUES ('aaaaaaaa-1111-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','CREDIT_GRANT','商户冒充员工','idem-credit-0000000000005');
    RAISE EXCEPTION 'non-staff session submitted an action' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET app.staff_id;
DO $$ BEGIN
  BEGIN
    INSERT INTO staff_action (staff_id, tenant_id, action_type, reason, idempotency_key)
    VALUES ('eeeeeeee-1111-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','CREDIT_GRANT','没有会话','idem-credit-0000000000006');
    RAISE EXCEPTION 'action without staff session' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2q: 不是平台员工、没有员工会话都提交不了员工操作';
  END;
END $$;
SET app.staff_id = 'eeeeeeee-1111-0000-0000-000000000009';

-- =====================================================================
-- 3. 功能开关：总开关、按比例、按行业、按租户
-- =====================================================================
INSERT INTO feature_flag (key, description, enabled, rollout_percent, industries, updated_by) VALUES
 ('editor.ai_assist', 'AI 改站助手', true, 100, '{lighting}', 'eeeeeeee-1111-0000-0000-000000000009'),
 ('wallet.auto_topup', '自动充值', true, 0, '{}', 'eeeeeeee-1111-0000-0000-000000000009'),
 ('site.video_hero', '首页视频', false, 100, '{}', 'eeeeeeee-1111-0000-0000-000000000009'),
 ('inbox.smart_sort', '询盘智能排序', true, 100, '{}', 'eeeeeeee-1111-0000-0000-000000000009'),
 ('quote.ai_prefill', '报价预填', true, 50, '{}', 'eeeeeeee-1111-0000-0000-000000000009');
INSERT INTO feature_flag_tenant (tenant_id, flag_key, enabled, reason, set_by) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','wallet.auto_topup', true, '内测商户，主动申请', 'eeeeeeee-1111-0000-0000-000000000009'),
 ('aaaaaaaa-0000-0000-0000-000000000001','site.video_hero', true, '给销售演示用', 'eeeeeeee-1111-0000-0000-000000000009'),
 ('aaaaaaaa-0000-0000-0000-000000000001','inbox.smart_sort', false, '商户反馈排序不准，先关掉', 'eeeeeeee-1111-0000-0000-000000000009');
DO $$
DECLARE
  a uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  b uuid := 'bbbbbbbb-0000-0000-0000-000000000002';
BEGIN
  IF NOT feature_enabled('editor.ai_assist', a) OR feature_enabled('editor.ai_assist', b) THEN
    RAISE EXCEPTION 'industry targeting wrong' USING ERRCODE='T0001'; END IF;
  IF feature_enabled('wallet.auto_topup', a) OR NOT feature_enabled('wallet.auto_topup', b) THEN
    RAISE EXCEPTION 'per-tenant enable wrong' USING ERRCODE='T0001'; END IF;
  IF feature_enabled('site.video_hero', a) OR feature_enabled('site.video_hero', b) THEN
    RAISE EXCEPTION 'master switch should override everything' USING ERRCODE='T0001'; END IF;
  IF feature_enabled('inbox.smart_sort', a) OR NOT feature_enabled('inbox.smart_sort', b) THEN
    RAISE EXCEPTION 'per-tenant disable wrong' USING ERRCODE='T0001'; END IF;
  IF feature_enabled('quote.ai_prefill', a) <> (feature_flag_bucket('quote.ai_prefill', a) < 50)
     OR feature_flag_bucket('quote.ai_prefill', a) <> feature_flag_bucket('quote.ai_prefill', a)
     OR feature_flag_bucket('quote.ai_prefill', a) NOT BETWEEN 0 AND 99 THEN
    RAISE EXCEPTION 'percentage rollout wrong' USING ERRCODE='T0001'; END IF;
  IF feature_enabled('no.such_flag', a) THEN RAISE EXCEPTION 'unknown flag enabled' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3a: 按行业、按比例（稳定分桶）、按租户强制开或关都生效；总开关关着谁都不开；不认识的开关为 false';
  BEGIN
    INSERT INTO feature_flag (key, description, rollout_percent) VALUES ('x.y', '比例超过 100', 101);
    RAISE EXCEPTION 'rollout over 100' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO feature_flag (key, description, industries) VALUES ('x.z', '行业代码写法不对', '{Lighting}');
    RAISE EXCEPTION 'bad industry code' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO feature_flag_tenant (tenant_id, flag_key, enabled, reason, set_by)
    VALUES (a, 'editor.ai_assist', false, '同一租户同一开关两条', 'eeeeeeee-1111-0000-0000-000000000009'),
           (a, 'editor.ai_assist', true, '同一租户同一开关两条', 'eeeeeeee-1111-0000-0000-000000000009');
    RAISE EXCEPTION 'two overrides for one flag' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO feature_flag_tenant (tenant_id, flag_key, enabled, reason, set_by)
    VALUES (a, 'no.such_flag', true, '开关不存在', 'eeeeeeee-1111-0000-0000-000000000009');
    RAISE EXCEPTION 'override of unknown flag' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'ok 3b: 比例在 0–100；行业代码有固定写法；每个租户每个开关只有一条设置，开关必须存在';
  END;
END $$;

-- =====================================================================
-- 4. 站内公告：草稿 → 发布 → 撤回；发布后内容不可改
-- =====================================================================
INSERT INTO announcement (id, title, body, audience, target_industries, created_by) VALUES
 ('a0a0a0a0-0000-0000-0000-000000000001', '{"zh-CN": "灯饰行业包更新", "en": "Lighting pack updated"}',
  '{"zh-CN": "新增 120 个属性，产品页可以展示更多参数。"}', 'SEGMENT', '{lighting}', 'eeeeeeee-1111-0000-0000-000000000009');
DO $$ BEGIN
  BEGIN
    INSERT INTO announcement (title, body, audience, target_countries, created_by)
    VALUES ('{"zh-CN": "x"}', '{"zh-CN": "y"}', 'ALL', '{MY}', 'eeeeeeee-1111-0000-0000-000000000009');
    RAISE EXCEPTION 'ALL with targets' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO announcement (title, body, audience, created_by)
    VALUES ('{"zh-CN": "x"}', '{"zh-CN": "y"}', 'TENANTS', 'eeeeeeee-1111-0000-0000-000000000009');
    RAISE EXCEPTION 'TENANTS without tenants' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO announcement (title, body, audience, created_by)
    VALUES ('{"fr": "x"}', '{"zh-CN": "y"}', 'ALL', 'eeeeeeee-1111-0000-0000-000000000009');
    RAISE EXCEPTION 'title in a non-admin locale' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO announcement (title, body, audience, target_countries, created_by)
    VALUES ('{"zh-CN": "x"}', '{"zh-CN": "y"}', 'SEGMENT', '{Malaysia}', 'eeeeeeee-1111-0000-0000-000000000009');
    RAISE EXCEPTION 'bad country code' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO announcement (title, body, audience, status, created_by)
    VALUES ('{"zh-CN": "x"}', '{"zh-CN": "y"}', 'ALL', 'PUBLISHED', 'eeeeeeee-1111-0000-0000-000000000009');
    RAISE EXCEPTION 'announcement created already published' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception OR check_violation THEN RAISE NOTICE 'ok 4a: 受众与圈定条件一致、文字只用后台语言、国家用两位代码；公告只能从草稿开始';
  END;
  UPDATE announcement SET status = 'PUBLISHED' WHERE id = 'a0a0a0a0-0000-0000-0000-000000000001';
  IF (SELECT published_at <> now() OR published_by IS DISTINCT FROM 'eeeeeeee-1111-0000-0000-000000000009' FROM announcement WHERE id = 'a0a0a0a0-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'publication should be stamped' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE announcement SET title = '{"zh-CN": "改标题"}' WHERE id = 'a0a0a0a0-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'published announcement edited' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE announcement SET status = 'WITHDRAWN' WHERE id = 'a0a0a0a0-0000-0000-0000-000000000001';
  BEGIN
    UPDATE announcement SET status = 'PUBLISHED' WHERE id = 'a0a0a0a0-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'withdrawn announcement republished' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 4b: 发布时刻与发布人由数据库盖；发布后内容不可改，只能撤回，撤回后不能再发';
  END;
END $$;

-- =====================================================================
-- 5. 商户：看不到队列、员工操作和公告；能读开关与自己的按租户设置；审计日志里看得到对自己的非保密操作
-- =====================================================================
SET ROLE app_user;
RESET app.staff_id;
RESET app.access_reason;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    PERFORM count(*) FROM staff_action;
    RAISE EXCEPTION 'merchant read staff actions' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM count(*) FROM ops_queue_item;
    RAISE EXCEPTION 'merchant read ops queue' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM count(*) FROM announcement;
    RAISE EXCEPTION 'merchant read announcements table' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 5a: 商户看不到队列、员工操作和公告表';
  END;
  IF (SELECT count(*) FROM feature_flag) <> 5 THEN RAISE EXCEPTION 'merchant should read all flag definitions' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM feature_flag_tenant) <> 2 OR EXISTS (SELECT 1 FROM feature_flag_tenant WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'merchant should read only its own overrides' USING ERRCODE='T0001'; END IF;
  IF NOT feature_enabled('editor.ai_assist') OR feature_enabled('inbox.smart_sort') THEN
    RAISE EXCEPTION 'merchant-side evaluation wrong' USING ERRCODE='T0001'; END IF;
  IF feature_enabled('wallet.auto_topup', 'bbbbbbbb-0000-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'merchant evaluated another tenant' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5b: 商户能读开关定义和自己的按租户设置，后台判定本租户正确；判定不了别的租户（一律 false）';
  BEGIN
    UPDATE feature_flag SET enabled = true;
    RAISE EXCEPTION 'merchant flipped a flag' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO feature_flag_tenant (tenant_id, flag_key, enabled, reason, set_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','wallet.auto_topup', true, '自己给自己开','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'merchant forced a flag on' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 5c: 商户改不了开关，也不能给自己强制开';
  END;
  -- 审计日志：对甲的非保密操作（提额 1 条、冻结站点 2 条、下线页面 2 条）都看得到，保密的那条看不到
  IF (SELECT count(*) FROM audit_log WHERE target_type = 'staff_action') <> 5
     OR EXISTS (SELECT 1 FROM audit_log WHERE target_id = '5a5a5a5a-0000-0000-0000-000000000005') THEN
    RAISE EXCEPTION 'merchant audit view of staff actions wrong: %', (SELECT count(*) FROM audit_log WHERE target_type = 'staff_action') USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5d: 商户在自己的审计日志里看得到运营台对本租户的操作（I1-09 留痕），看不到保密动作';
END $$;
SET ROLE app_public;
DO $$ BEGIN
  BEGIN
    PERFORM count(*) FROM feature_flag;
    RAISE EXCEPTION 'public read flags' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 5e: 买家端读不到功能开关';
  END;
END $$;

-- =====================================================================
-- 6. 登记与说明
-- =====================================================================
RESET ROLE;
RESET app.tenant_id;
RESET app.user_id;
DO $$ BEGIN
  IF (SELECT count(*) FROM table_registry WHERE module = 'I1' AND NOT public_read AND NOT append_only
        AND ((table_name IN ('ops_queue_item', 'staff_action', 'feature_flag', 'announcement') AND kind = 'PLATFORM')
             OR (table_name = 'feature_flag_tenant' AND kind = 'TENANT'))) <> 5 THEN
    RAISE EXCEPTION 'registry rows wrong' USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['ops_queue_item', 'staff_action', 'feature_flag', 'feature_flag_tenant', 'announcement']) AS t
             WHERE obj_description(t::regclass, 'pg_class') NOT LIKE 'I1 %') THEN
    RAISE EXCEPTION 'table comments should start with the module code' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6: 五张表登记在 I1 名下，说明以模块编号开头';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
