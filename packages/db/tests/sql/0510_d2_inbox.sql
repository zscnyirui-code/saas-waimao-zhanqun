-- =====================================================================
-- 0510_d2_inbox.sql 的断言：收件箱的译文与标签、询盘设置、自动分配规则
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-vn','Lamp VN Co., Ltd.','越南灯具厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-my','Kettle MY Sdn Bhd','马来西亚电水壶厂','MY','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','A 老板'),
 ('aaaaaaaa-1111-0000-0000-000000000003','sales@lamp.example','A 业务'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','B 老板');
INSERT INTO membership (id, tenant_id, user_id, role) VALUES
 ('aaaaaaaa-2222-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-2222-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','SALES'),
 ('bbbbbbbb-2222-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO product_category (id, tenant_id, name_zh, slug) VALUES
 ('aaaaaaaa-4444-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','吸顶灯','ceiling-lights'),
 ('bbbbbbbb-4444-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','电水壶','kettles');
INSERT INTO inquiry (id, tenant_id, channel, message) VALUES
 ('aaaaaaaa-6666-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','Need 500 ceiling lights'),
 ('bbbbbbbb-6666-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','WEB_FORM','Need 50 kettles');
INSERT INTO inquiry_setting (tenant_id, reply_to_email) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','sales@kettle.example');
INSERT INTO inquiry_assignment_rule (tenant_id, match_country, membership_id) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','MY','bbbbbbbb-2222-0000-0000-000000000002');
RESET ROLE;

-- ---------- 1. 译文与标签 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  UPDATE inquiry SET translations = '{"zh-CN":{"subject":"询价","message":"需要 500 个吸顶灯","summary":"500 个吸顶灯"},"vi":{"summary":"500 đèn"}}',
                     tags = ARRAY['大客户','美国']
  WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
  BEGIN
    UPDATE inquiry SET translations = '{"fr":{"summary":"x"}}' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
    RAISE EXCEPTION 'translation into a non-admin locale' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE inquiry SET translations = '{"en":"just text"}' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
    RAISE EXCEPTION 'translation value not an object' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE inquiry SET translations = '{"en":{"price":"100"}}' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
    RAISE EXCEPTION 'translation with unknown field' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE inquiry SET tags = ARRAY['ok',''] WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
    RAISE EXCEPTION 'empty tag accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE inquiry SET tags = (SELECT array_agg('t'||g) FROM generate_series(1,21) g) WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
    RAISE EXCEPTION 'too many tags accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1: 译文按后台语言存（只认 zh-CN、en、vi，字段只有标题、正文、摘要）；标签非空、最多 20 个';
END $$;
RESET ROLE;

-- ---------- 2. 询盘设置：默认值、商户能改的列、平台才能写的列 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$
DECLARE r record;
BEGIN
  IF EXISTS (SELECT 1 FROM inquiry_setting) THEN RAISE EXCEPTION 'tenant A sees tenant B settings' USING ERRCODE='T0001'; END IF;
  INSERT INTO inquiry_setting (tenant_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001');
  SELECT * INTO r FROM inquiry_setting;
  IF r.first_response_target_minutes <> 120 OR r.assignment_mode <> 'MANUAL' OR r.retention_months <> 12 OR r.chat_retention_days <> 90
     OR r.daily_send_limit IS NOT NULL OR r.sending_paused_at IS NOT NULL THEN
    RAISE EXCEPTION 'setting defaults wrong' USING ERRCODE='T0001'; END IF;
  UPDATE inquiry_setting SET first_response_target_minutes = 60, assignment_mode = 'ROUND_ROBIN', retention_months = 6,
                             chat_retention_days = 30, reply_to_email = 'sales@lamp.example';
  BEGIN
    UPDATE inquiry_setting SET chat_retention_days = 120;
    RAISE EXCEPTION 'chat retention lengthened beyond 90 days' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE inquiry_setting SET retention_months = 0;
    RAISE EXCEPTION 'retention of zero months' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE inquiry_setting SET assignment_mode = 'RANDOM';
    RAISE EXCEPTION 'unknown assignment mode' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE inquiry_setting SET reply_to_email = 'Sales@Lamp.example';
    RAISE EXCEPTION 'upper-case reply-to accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2a: 设置的默认值是 2 小时、手动分配、12 个月、聊天 90 天；商户能改自己能管的列，取值受约束（聊天记录只能调短）';

  BEGIN
    UPDATE inquiry_setting SET daily_send_limit = 100000;
    RAISE EXCEPTION 'tenant raised own send limit' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE inquiry_setting SET sending_paused_at = NULL, sending_pause_reason = NULL;
    RAISE EXCEPTION 'tenant unpaused own sending' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM inquiry_setting;
    RAISE EXCEPTION 'tenant deleted settings' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry_setting (tenant_id) VALUES ('bbbbbbbb-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'tenant wrote another tenant settings' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2b: 代发上限与暂停商户写不了；设置删不了；写不了别的租户';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    UPDATE inquiry_setting SET sending_paused_at = now() WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'pause without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE inquiry_setting SET sending_paused_at = now(), sending_pause_reason = 'BOUNCE_RATE', daily_send_limit = 200, updated_at = '2000-01-01'
  WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  IF (SELECT updated_at FROM inquiry_setting WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001') < now() - interval '1 minute' THEN
    RAISE EXCEPTION 'updated_at not touched' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2c: 平台能暂停代发（必须写原因）、调上限；updated_at 由触发器维护';
END $$;
RESET ROLE;

-- ---------- 3. 自动分配规则 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM inquiry_assignment_rule) THEN RAISE EXCEPTION 'tenant A sees tenant B rules' USING ERRCODE='T0001'; END IF;
  INSERT INTO inquiry_assignment_rule (tenant_id, position, match_country, match_category_id, membership_id) VALUES
   ('aaaaaaaa-0000-0000-0000-000000000001', 10, 'US', 'aaaaaaaa-4444-0000-0000-000000000001', 'aaaaaaaa-2222-0000-0000-000000000003'),
   ('aaaaaaaa-0000-0000-0000-000000000001', 20, NULL, NULL, 'aaaaaaaa-2222-0000-0000-000000000003'),
   ('aaaaaaaa-0000-0000-0000-000000000001', 30, NULL, NULL, 'aaaaaaaa-2222-0000-0000-000000000001');
  BEGIN  -- 同一组条件不重复分给同一个人（条件为空也算相同）
    INSERT INTO inquiry_assignment_rule (tenant_id, membership_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-2222-0000-0000-000000000003');
    RAISE EXCEPTION 'duplicate pool rule' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 分给别的租户的成员
    INSERT INTO inquiry_assignment_rule (tenant_id, match_country, membership_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','DE','bbbbbbbb-2222-0000-0000-000000000002');
    RAISE EXCEPTION 'rule assigns to another tenant member' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 用别的租户的品类
    INSERT INTO inquiry_assignment_rule (tenant_id, match_category_id, membership_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-4444-0000-0000-000000000002','aaaaaaaa-2222-0000-0000-000000000003');
    RAISE EXCEPTION 'rule uses another tenant category' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry_assignment_rule (tenant_id, membership_id) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-2222-0000-0000-000000000002');
    RAISE EXCEPTION 'tenant wrote another tenant rule' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO inquiry_assignment_rule (tenant_id, match_country, membership_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','us','aaaaaaaa-2222-0000-0000-000000000001');
    RAISE EXCEPTION 'lower-case country rule' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE inquiry_assignment_rule SET last_assigned_at = now() WHERE position = 20;
  RAISE NOTICE 'ok 3a: 商户能建分配规则；只能分给本租户成员、用本租户品类；同一组条件不重复';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$ BEGIN
  -- 成员被移除：他的规则跟着删
  DELETE FROM membership WHERE id = 'aaaaaaaa-2222-0000-0000-000000000003';
  IF EXISTS (SELECT 1 FROM inquiry_assignment_rule WHERE membership_id = 'aaaaaaaa-2222-0000-0000-000000000003') THEN
    RAISE EXCEPTION 'rules of removed member survived' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM inquiry_assignment_rule WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001') <> 1 THEN
    RAISE EXCEPTION 'other rules lost' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3b: 成员被移除时，他名下的分配规则跟着删除';
END $$;
RESET ROLE;

-- ---------- 4. 登记 ----------
DO $$ BEGIN
  IF (SELECT count(*) FROM table_registry WHERE table_name IN ('inquiry_setting','inquiry_assignment_rule') AND kind = 'TENANT' AND module = 'D2'
      AND NOT public_read AND NOT append_only) <> 2 THEN
    RAISE EXCEPTION 'registry rows wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4: 两张设置表已登记为租户表，不对买家端开放';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
