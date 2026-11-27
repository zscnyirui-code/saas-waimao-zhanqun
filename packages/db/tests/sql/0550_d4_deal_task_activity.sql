-- =====================================================================
-- 0550_d4_deal_task_activity.sql 的断言：商机、任务、客户时间线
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
INSERT INTO company (id, tenant_id, name, email_domain) VALUES
 ('aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','Acme Trading','acme.example');
INSERT INTO contact (id, tenant_id, company_id, name, email) VALUES
 ('aaaaaaaa-5555-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001','John','john@acme.example'),
 ('bbbbbbbb-5555-0000-0000-000000000003','bbbbbbbb-0000-0000-0000-000000000002',NULL,'Jane','jane@acme.example');
INSERT INTO inquiry (id, tenant_id, channel, message, buyer_email, contact_id) VALUES
 ('aaaaaaaa-6666-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','WEB_FORM','Need 500 ceiling lights','john@acme.example','aaaaaaaa-5555-0000-0000-000000000002'),
 ('bbbbbbbb-6666-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002','WEB_FORM','Need 50 kettles','jane@acme.example','bbbbbbbb-5555-0000-0000-000000000003');
INSERT INTO deal (id, tenant_id, title, contact_id) VALUES
 ('bbbbbbbb-dea1-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','50 个电水壶','bbbbbbbb-5555-0000-0000-000000000003');
INSERT INTO activity (tenant_id, kind, contact_id, inquiry_id, actor_type) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','INQUIRY','bbbbbbbb-5555-0000-0000-000000000003','bbbbbbbb-6666-0000-0000-000000000002','BUYER');
RESET ROLE;

-- ---------- 1. 商机 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000003';
DO $$
DECLARE r record;
BEGIN
  IF EXISTS (SELECT 1 FROM deal) OR EXISTS (SELECT 1 FROM activity) THEN
    RAISE EXCEPTION 'tenant A sees tenant B deals or timeline' USING ERRCODE='T0001'; END IF;
  INSERT INTO deal (id, tenant_id, title, amount_minor, currency, next_follow_up_on, contact_id, company_id, inquiry_id, owner_membership_id, created_by)
  VALUES ('aaaaaaaa-dea1-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','500 个吸顶灯',160000,'USD','2026-12-01',
          'aaaaaaaa-5555-0000-0000-000000000002','aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001',
          'aaaaaaaa-2222-0000-0000-000000000003','aaaaaaaa-1111-0000-0000-000000000003');
  SELECT * INTO r FROM deal WHERE id = 'aaaaaaaa-dea1-0000-0000-000000000001';
  IF r.stage <> 'NEW' OR r.closed_at IS NOT NULL THEN RAISE EXCEPTION 'deal defaults wrong' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO deal (tenant_id, title, amount_minor) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x',100);
    RAISE EXCEPTION 'amount without currency' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO deal (tenant_id, title, amount_minor, currency) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x',-1,'USD');
    RAISE EXCEPTION 'negative amount' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO deal (tenant_id, title, amount_minor, currency) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x',1,'usd');
    RAISE EXCEPTION 'lower-case currency' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO deal (tenant_id, title, stage) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x','CLOSED');
    RAISE EXCEPTION 'unknown deal stage' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE deal SET close_reason = '价格太高' WHERE id = 'aaaaaaaa-dea1-0000-0000-000000000001';
    RAISE EXCEPTION 'close reason on an open deal' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1a: 商机金额是非负的最小货币单位、必须带三位大写币种；阶段取值受约束；没结束的商机不能写结束原因';

  UPDATE deal SET stage = 'LOST', close_reason = '价格太高', closed_at = '2000-01-01' WHERE id = 'aaaaaaaa-dea1-0000-0000-000000000001';
  SELECT * INTO r FROM deal WHERE id = 'aaaaaaaa-dea1-0000-0000-000000000001';
  IF r.closed_at < now() - interval '1 minute' THEN RAISE EXCEPTION 'closed_at not stamped by db' USING ERRCODE='T0001'; END IF;
  UPDATE deal SET stage = 'NEGOTIATING' WHERE id = 'aaaaaaaa-dea1-0000-0000-000000000001';
  SELECT * INTO r FROM deal WHERE id = 'aaaaaaaa-dea1-0000-0000-000000000001';
  IF r.closed_at IS NOT NULL OR r.close_reason IS NOT NULL THEN RAISE EXCEPTION 'reopened deal keeps close info' USING ERRCODE='T0001'; END IF;
  UPDATE deal SET stage = 'WON', close_reason = '样品通过' WHERE id = 'aaaaaaaa-dea1-0000-0000-000000000001';
  RAISE NOTICE 'ok 1b: 成交、流失的时间由数据库盖；重新打开时清掉结束时间与原因';

  BEGIN
    INSERT INTO deal (tenant_id, title, contact_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x','bbbbbbbb-5555-0000-0000-000000000003');
    RAISE EXCEPTION 'deal linked to another tenant contact' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO deal (tenant_id, title, owner_membership_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x','bbbbbbbb-2222-0000-0000-000000000002');
    RAISE EXCEPTION 'deal owned by another tenant member' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO deal (tenant_id, title, inquiry_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x','bbbbbbbb-6666-0000-0000-000000000002');
    RAISE EXCEPTION 'deal from another tenant inquiry' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO deal (tenant_id, title) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','x');
    RAISE EXCEPTION 'tenant wrote another tenant deal' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1c: 商机的联系人、负责人、来源询盘都必须是本租户的；写不了别的租户';
END $$;
RESET ROLE;

-- ---------- 2. 任务 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000003';
DO $$
DECLARE r record;
BEGIN
  INSERT INTO task (id, tenant_id, title, due_at, assignee_membership_id, contact_id, deal_id, created_by)
  VALUES ('aaaaaaaa-7a5c-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','寄样品给 John', now() + interval '2 days',
          'aaaaaaaa-2222-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000002','aaaaaaaa-dea1-0000-0000-000000000001',
          'aaaaaaaa-1111-0000-0000-000000000003');
  -- D3-09：系统按幂等键建跟进任务，只建一次
  INSERT INTO task (id, tenant_id, kind, title, due_at, inquiry_id, idempotency_key)
  VALUES ('aaaaaaaa-7a5c-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','FOLLOW_UP','3 天没有回音：跟进 John',
          now() + interval '3 days','aaaaaaaa-6666-0000-0000-000000000001','followup:out-0001:3d');
  BEGIN
    INSERT INTO task (tenant_id, kind, title, inquiry_id, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','FOLLOW_UP','重复','aaaaaaaa-6666-0000-0000-000000000001','followup:out-0001:3d');
    RAISE EXCEPTION 'follow-up task created twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO task (tenant_id, kind, title) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','FOLLOW_UP','没有询盘的跟进');
    RAISE EXCEPTION 'follow-up without inquiry' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO task (tenant_id, title, assignee_membership_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x','bbbbbbbb-2222-0000-0000-000000000002');
    RAISE EXCEPTION 'task assigned to another tenant member' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO task (tenant_id, title, status) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','x','WAITING');
    RAISE EXCEPTION 'unknown task status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE task SET status = 'DONE', completed_at = '2000-01-01' WHERE id = 'aaaaaaaa-7a5c-0000-0000-000000000001';
  SELECT * INTO r FROM task WHERE id = 'aaaaaaaa-7a5c-0000-0000-000000000001';
  IF r.completed_at < now() - interval '1 minute' THEN RAISE EXCEPTION 'completed_at not stamped by db' USING ERRCODE='T0001'; END IF;
  UPDATE task SET status = 'OPEN' WHERE id = 'aaaaaaaa-7a5c-0000-0000-000000000001';
  IF (SELECT completed_at FROM task WHERE id = 'aaaaaaaa-7a5c-0000-0000-000000000001') IS NOT NULL THEN
    RAISE EXCEPTION 'reopened task keeps completed_at' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE task SET idempotency_key = 'followup:out-0001:7d' WHERE id = 'aaaaaaaa-7a5c-0000-0000-000000000002';
    RAISE EXCEPTION 'task idempotency key changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 2: 任务可以给自己或本租户同事；跟进任务必须挂询盘、按幂等键只建一次；完成时间由数据库盖、重开时清掉；幂等键写定不改';
END $$;
RESET ROLE;

-- ---------- 3. 时间线 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000003';
DO $$ BEGIN
  INSERT INTO activity (tenant_id, kind, contact_id, company_id, inquiry_id, actor_type, source_event_id)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','INQUIRY','aaaaaaaa-5555-0000-0000-000000000002','aaaaaaaa-5555-0000-0000-000000000001',
          'aaaaaaaa-6666-0000-0000-000000000001','BUYER','e0000000-0000-0000-0000-000000000001');
  INSERT INTO activity (tenant_id, kind, contact_id, deal_id, note, actor_type, actor_id)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','NOTE','aaaaaaaa-5555-0000-0000-000000000002','aaaaaaaa-dea1-0000-0000-000000000001',
          '买家说下周看样','USER','aaaaaaaa-1111-0000-0000-000000000003');
  -- 报价、收款指向 E 域的表（外键集成时加）：这里只要求编号在
  INSERT INTO activity (tenant_id, kind, contact_id, quote_id, actor_type)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','QUOTE','aaaaaaaa-5555-0000-0000-000000000002','a0000000-0000-0000-0000-00000000000f','SYSTEM');
  BEGIN  -- 事件重复投递只记一次
    INSERT INTO activity (tenant_id, kind, contact_id, inquiry_id, actor_type, source_event_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','INQUIRY','aaaaaaaa-5555-0000-0000-000000000002','aaaaaaaa-6666-0000-0000-000000000001',
            'BUYER','e0000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'event projected twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO activity (tenant_id, kind, contact_id, actor_type) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','NOTE','aaaaaaaa-5555-0000-0000-000000000002','SYSTEM');
    RAISE EXCEPTION 'note without text' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO activity (tenant_id, kind, contact_id, actor_type) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PAYMENT','aaaaaaaa-5555-0000-0000-000000000002','PROVIDER');
    RAISE EXCEPTION 'payment activity without payment request' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO activity (tenant_id, kind, inquiry_id, actor_type) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','INQUIRY','aaaaaaaa-6666-0000-0000-000000000001','BUYER');
    RAISE EXCEPTION 'activity without owner' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO activity (tenant_id, kind, contact_id, note, actor_type) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','NOTE','aaaaaaaa-5555-0000-0000-000000000002','x','USER');
    RAISE EXCEPTION 'user activity without actor' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO activity (tenant_id, kind, contact_id, inquiry_id, actor_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','INQUIRY','aaaaaaaa-5555-0000-0000-000000000002','bbbbbbbb-6666-0000-0000-000000000002','BUYER');
    RAISE EXCEPTION 'activity points to another tenant inquiry' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO activity (tenant_id, kind, contact_id, note, actor_type) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','NOTE','bbbbbbbb-5555-0000-0000-000000000003','x','SYSTEM');
    RAISE EXCEPTION 'tenant wrote another tenant timeline' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE activity SET note = '改过';
    RAISE EXCEPTION 'tenant edited timeline' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM activity;
    RAISE EXCEPTION 'tenant deleted timeline' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3: 时间线每类记录必须指着它说的事、挂在联系人/公司/商机名下；事件重复投递只记一次；不能指向别的租户；商户不能改、不能删';
END $$;
RESET ROLE;

-- ---------- 4. 平台与删除联动 ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    UPDATE activity SET note = 'edited by platform' WHERE kind = 'NOTE';
    RAISE EXCEPTION 'platform edited timeline' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  -- 成员被移除：商机负责人、任务执行人置空
  DELETE FROM membership WHERE id = 'aaaaaaaa-2222-0000-0000-000000000003';
  IF (SELECT owner_membership_id FROM deal WHERE id = 'aaaaaaaa-dea1-0000-0000-000000000001') IS NOT NULL THEN
    RAISE EXCEPTION 'deal still owned by removed member' USING ERRCODE='T0001'; END IF;
  DELETE FROM membership WHERE id = 'aaaaaaaa-2222-0000-0000-000000000001';
  IF (SELECT assignee_membership_id FROM task WHERE id = 'aaaaaaaa-7a5c-0000-0000-000000000001') IS NOT NULL THEN
    RAISE EXCEPTION 'task still assigned to removed member' USING ERRCODE='T0001'; END IF;
  -- 删询盘：挂在它上面的跟进任务、时间线跟着删；商机留下、来源置空
  DELETE FROM inquiry WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
  IF EXISTS (SELECT 1 FROM task WHERE id = 'aaaaaaaa-7a5c-0000-0000-000000000002')
     OR EXISTS (SELECT 1 FROM activity WHERE inquiry_id = 'aaaaaaaa-6666-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'inquiry deletion left follow-up task or timeline rows' USING ERRCODE='T0001'; END IF;
  IF (SELECT inquiry_id FROM deal WHERE id = 'aaaaaaaa-dea1-0000-0000-000000000001') IS NOT NULL THEN
    RAISE EXCEPTION 'deal still points to deleted inquiry' USING ERRCODE='T0001'; END IF;
  -- D4-08 按买家删除：删联系人，时间线、任务跟着删，商机留下、联系人置空
  DELETE FROM contact WHERE id = 'aaaaaaaa-5555-0000-0000-000000000002';
  IF EXISTS (SELECT 1 FROM activity WHERE contact_id = 'aaaaaaaa-5555-0000-0000-000000000002')
     OR EXISTS (SELECT 1 FROM task WHERE contact_id = 'aaaaaaaa-5555-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'contact deletion left timeline or tasks' USING ERRCODE='T0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM deal WHERE id = 'aaaaaaaa-dea1-0000-0000-000000000001' AND contact_id IS NULL AND stage = 'WON') THEN
    RAISE EXCEPTION 'deal lost or still linked after contact deletion' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4: 时间线连平台也改不了；成员移除时负责人、执行人置空；删询盘、删联系人时任务与时间线跟着删，商机留下';
END $$;
RESET ROLE;

-- ---------- 5. 买家端碰不到 ----------
SET ROLE app_public;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['deal','task','activity'] LOOP
    BEGIN
      EXECUTE format('SELECT 1 FROM %I LIMIT 1', t);
      RAISE EXCEPTION 'app_public can read %', t USING ERRCODE='T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 5: 买家端碰不到商机、任务、时间线';
END $$;
RESET ROLE;

-- ---------- 6. 登记 ----------
DO $$ BEGIN
  IF (SELECT count(*) FROM table_registry WHERE table_name IN ('deal','task','activity') AND kind = 'TENANT' AND module = 'D4' AND NOT public_read AND NOT append_only) <> 3 THEN
    RAISE EXCEPTION 'registry rows wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6: 商机、任务、时间线已登记为租户表，不对买家端开放';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
