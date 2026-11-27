-- =====================================================================
-- 0820_g4_weekly_report.sql 的断言：经营周报与另加的收件人
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出；满足时输出 ok N，最后一条是“全部测试通过”。
-- =====================================================================
SET client_min_messages = notice;

SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-my','Lamp MY Sdn Bhd','甲：马来西亚灯饰厂','MY','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-sg','Kettle SG Pte Ltd','乙：新加坡小家电厂','SG','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','甲老板'),
 ('aaaaaaaa-1111-0000-0000-000000000002','sales@lamp.example','甲业务'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','乙老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002','SALES'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');

-- =====================================================================
-- 1. 周报：每租户每周一份；建议最多三条、每条带依据、文字按后台语言
-- =====================================================================
INSERT INTO weekly_report (id, tenant_id, week_start, status, metrics, todos, suggestions, generated_at) VALUES
 ('aaaaaaaa-8888-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','2026-11-16','READY',
  '{"visitors": 320, "inquiries": 6, "median_first_response_minutes": 95, "top_product_ids": ["aaaaaaaa-5555-0000-0000-000000000001"]}',
  '[{"kind": "UNREPLIED_INQUIRY", "count": 2}, {"kind": "CERT_EXPIRING", "ids": ["aaaaaaaa-9999-0000-0000-000000000001"]}]',
  '[{"basis": {"metric": "FORM_STARTS", "value": 40, "compare": "FORM_SUBMITS", "compare_value": 6},
     "text": {"zh-CN": "开始填表 40 次只提交 6 次，考虑精简表单字段", "en": "40 form starts but only 6 submissions; consider fewer fields"}},
    {"basis": {"metric": "MEDIAN_FIRST_RESPONSE_MINUTES", "value": 95}, "text": {"zh-CN": "首次回复中位数 95 分钟，争取 1 小时内"}}]', now()),
 ('bbbbbbbb-8888-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','2026-11-16','GENERATING','{}','[]','[]', NULL);
DO $$ BEGIN
  RAISE NOTICE 'ok 1a: 周报存了内容、待办和两条带依据的建议（数据不够时可以少于三条）';
  BEGIN
    INSERT INTO weekly_report (tenant_id, week_start) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-11-16');
    RAISE EXCEPTION 'second report for the same week' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 1b: 同一租户同一周只有一份（工作流重跑不重复）';
  END;
  BEGIN
    INSERT INTO weekly_report (tenant_id, week_start) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-11-18');
    RAISE EXCEPTION 'week_start not a Monday' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO weekly_report (tenant_id, week_start, suggestions) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-11-09',
      '[{"basis":{"metric":"A"},"text":{"en":"1"}},{"basis":{"metric":"B"},"text":{"en":"2"}},{"basis":{"metric":"C"},"text":{"en":"3"}},{"basis":{"metric":"D"},"text":{"en":"4"}}]');
    RAISE EXCEPTION 'four suggestions accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO weekly_report (tenant_id, week_start, suggestions) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-11-09',
      '[{"text":{"zh-CN":"多发帖"}}]');
    RAISE EXCEPTION 'suggestion without basis accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO weekly_report (tenant_id, week_start, suggestions) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-11-09',
      '[{"basis":{"metric":"  "},"text":{"zh-CN":"多发帖"}}]');
    RAISE EXCEPTION 'blank basis accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO weekly_report (tenant_id, week_start, suggestions) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-11-09',
      '[{"basis":{"metric":"VISITORS"},"text":{"fr":"Publiez plus"}}]');
    RAISE EXCEPTION 'suggestion in a non-admin locale accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO weekly_report (tenant_id, week_start, suggestions) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-11-09',
      '["多发帖"]');
    RAISE EXCEPTION 'plain-text suggestion accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 1c: 周一起算；建议最多三条，每条必须写明依据，文字只用后台语言';
  END;
  BEGIN
    INSERT INTO weekly_report (tenant_id, week_start, status, generated_at) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-11-09','SENT', now());
    RAISE EXCEPTION 'sent without sent_at' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO weekly_report (tenant_id, week_start, status) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-11-09','READY');
    RAISE EXCEPTION 'ready without generated_at' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO weekly_report (tenant_id, week_start, status) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-11-09','PUBLISHED');
    RAISE EXCEPTION 'unknown status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO weekly_report (tenant_id, week_start, status) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-11-09','FAILED');
    RAISE EXCEPTION 'failed without error' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 1d: 状态取值受约束；已生成要有生成时刻，已发出要有发出时刻，失败要写原因';
  END;
  BEGIN
    INSERT INTO weekly_report (tenant_id, week_start, workflow_run_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-11-09', gen_random_uuid());
    RAISE EXCEPTION 'dangling workflow run accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'ok 1e: 关联的工作流必须是本租户里存在的那一次（组合外键）';
  END;
  UPDATE weekly_report SET status = 'SENT', sent_at = now() WHERE id = 'aaaaaaaa-8888-0000-0000-000000000001';
  RAISE NOTICE 'ok 1f: 通知中心发出后记下发出时刻';
END $$;

-- =====================================================================
-- 2. 商户只读本租户的周报
-- =====================================================================
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM weekly_report) <> 1 OR (SELECT count(*) FROM weekly_report WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') <> 0 THEN
    RAISE EXCEPTION 'merchant should read exactly its own reports' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2a: 商户只读得到本租户的周报';
  BEGIN
    UPDATE weekly_report SET suggestions = '[]';
    RAISE EXCEPTION 'merchant edited the report' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO weekly_report (tenant_id, week_start) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-11-23');
    RAISE EXCEPTION 'merchant wrote a report' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2b: 商户不能写、不能改周报';
  END;
END $$;

-- =====================================================================
-- 3. 另加的收件人：只能是本租户成员，加的时候署自己的名；成员移除时一起删除
-- =====================================================================
INSERT INTO weekly_report_recipient (tenant_id, user_id, added_by) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002','aaaaaaaa-1111-0000-0000-000000000001');
DO $$ BEGIN
  RAISE NOTICE 'ok 3a: 所有者把本租户的业务加为周报收件人';
  BEGIN
    INSERT INTO weekly_report_recipient (tenant_id, user_id, added_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'duplicate recipient' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO weekly_report_recipient (tenant_id, user_id, added_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-1111-0000-0000-000000000002','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'non-member recipient accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO weekly_report_recipient (tenant_id, user_id, added_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002');
    RAISE EXCEPTION 'added on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO weekly_report_recipient (tenant_id, user_id, added_by)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'wrote into another tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 3b: 收件人不重复、必须是本租户成员、只能以自己的名义加、写不进别的租户';
  END;
END $$;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM weekly_report_recipient) <> 0 OR (SELECT count(*) FROM weekly_report) <> 1 THEN
    RAISE EXCEPTION 'tenant B sees wrong rows' USING ERRCODE='T0001'; END IF;
  DELETE FROM weekly_report_recipient;   -- 删不到甲的行
  RAISE NOTICE 'ok 3c: 乙看不到甲的收件人，也删不到';
END $$;
SET ROLE app_platform;
DELETE FROM membership WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND user_id = 'aaaaaaaa-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM weekly_report_recipient) THEN
    RAISE EXCEPTION 'recipient should go with the membership' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3d: 成员被移除时，他的收件人资格一起删除';
END $$;

RESET ROLE;
RESET app.tenant_id;
RESET app.user_id;
DO $$ BEGIN
  IF (SELECT count(*) FROM table_registry WHERE table_name IN ('weekly_report', 'weekly_report_recipient') AND kind = 'TENANT' AND module = 'G4' AND NOT public_read) <> 2
     OR obj_description('weekly_report'::regclass, 'pg_class') NOT LIKE 'G4 %'
     OR obj_description('weekly_report_recipient'::regclass, 'pg_class') NOT LIKE 'G4 %' THEN
    RAISE EXCEPTION 'registry or comment wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4: 两张表登记在 G4 名下，说明以模块编号开头';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
