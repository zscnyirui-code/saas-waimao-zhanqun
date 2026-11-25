-- =====================================================================
-- 0206_h2_event_outbox.sql 的断言：事件发件箱只增不改、事件编号防重放、投递状态随事件生成、
-- 投递器按序取、跨租户读写、平台级事件对商户不可见。任何一条不满足都以 SQLSTATE T0001 报错退出。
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
RESET ROLE;

-- ---------- 1. 写事件：与业务变更同一事务，投递状态随之生成 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO event_outbox (id, tenant_id, type, occurred_at, actor_type, actor_id, payload) VALUES
 ('e0000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-000000000001','fact.confirmed', now(),'USER','aaaaaaaa-1111-0000-0000-000000000001',
  '{"fact_id":"99999999-0000-0000-0000-000000000001","superseded_fact_id":null}'),
 ('e0000000-0000-0000-0000-00000000000b','aaaaaaaa-0000-0000-0000-000000000001','wallet.empty', now(),'SYSTEM',NULL,'{"currency":"USD"}');
DO $$ BEGIN
  IF (SELECT count(*) FROM event_delivery d JOIN event_outbox o ON o.id = d.event_id AND o.seq = d.seq
      WHERE d.status = 'PENDING' AND d.attempts = 0 AND d.delivered_at IS NULL) <> 2 THEN
    RAISE EXCEPTION 'delivery rows not created with the events' USING ERRCODE='T0001'; END IF;
  IF (SELECT o1.seq < o2.seq FROM event_outbox o1, event_outbox o2
      WHERE o1.id = 'e0000000-0000-0000-0000-00000000000a' AND o2.id = 'e0000000-0000-0000-0000-00000000000b') IS NOT TRUE THEN
    RAISE EXCEPTION 'seq does not follow insert order' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1: 商户事务里写入事件，待投递的状态行随之生成，seq 按写入先后递增';
END $$;

-- ---------- 2. 事件编号防重放；信封的约束 ----------
DO $$ BEGIN
  BEGIN  -- 同一个事件编号写两次
    INSERT INTO event_outbox (id, tenant_id, type, occurred_at, actor_type, payload) VALUES
     ('e0000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-000000000001','fact.confirmed', now(),'SYSTEM','{}');
    RAISE EXCEPTION 'event replayed' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO event_outbox (tenant_id, type, occurred_at, actor_type, payload) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','FactConfirmed', now(),'SYSTEM','{}');
    RAISE EXCEPTION 'malformed event type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO event_outbox (tenant_id, type, occurred_at, actor_type, payload) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','fact.confirmed', now(),'ROBOT','{}');
    RAISE EXCEPTION 'unknown actor type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO event_outbox (tenant_id, type, occurred_at, actor_type, actor_id, payload) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','fact.confirmed', now(),'AI','','{}');
    RAISE EXCEPTION 'empty actor id' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO event_outbox (tenant_id, type, occurred_at, actor_type, payload) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','fact.confirmed', now(),'SYSTEM','[1,2]');
    RAISE EXCEPTION 'payload is not an object' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO event_outbox (tenant_id, type, actor_type, payload) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','fact.confirmed','SYSTEM','{}');
    RAISE EXCEPTION 'event without occurred_at' USING ERRCODE='T0001';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  IF (SELECT count(*) FROM event_outbox) <> 2 OR (SELECT count(*) FROM event_delivery) <> 2 THEN
    RAISE EXCEPTION 'rejected events left rows behind' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2: 同一个事件编号不能写两次（防重放）；事件类型格式、操作者类型、载荷必须是对象等信封约束生效';
END $$;

-- ---------- 3. 只增不改 ----------
DO $$ BEGIN
  BEGIN
    UPDATE event_outbox SET payload = '{"tampered":true}';
    RAISE EXCEPTION 'tenant updated an event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM event_outbox;
    RAISE EXCEPTION 'tenant deleted an event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 商户不能把自己的事件标成“已投递”来压住它
    UPDATE event_delivery SET status = 'DELIVERED', delivered_at = now();
    RAISE EXCEPTION 'tenant updated delivery state' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM event_delivery;
    RAISE EXCEPTION 'tenant deleted delivery state' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 每个事件只有一行投递状态
    INSERT INTO event_delivery (tenant_id, event_id, seq) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','e0000000-0000-0000-0000-00000000000a', 1);
    RAISE EXCEPTION 'second delivery row for one event' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3a: 商户角色对事件只能写入和读取，不能改、不能删；投递状态也改不了、删不掉、造不出第二行';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    UPDATE event_outbox SET payload = '{"tampered":true}';
    RAISE EXCEPTION 'platform updated an event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM event_outbox;
    RAISE EXCEPTION 'platform deleted an event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 只增不改的表不随租户级联删除：还有事件的租户删不掉
    DELETE FROM tenant WHERE id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'tenant with events deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3b: 运营角色同样不能改、不能删事件；还有事件的租户不会被级联删除';
END $$;
RESET ROLE;
-- 表的所有者也不行：清空被触发器拦下
DO $$ BEGIN
  BEGIN
    TRUNCATE event_outbox CASCADE;
    RAISE EXCEPTION 'owner truncated the outbox' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    TRUNCATE platform_event_outbox CASCADE;
    RAISE EXCEPTION 'owner truncated the platform outbox' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3c: 表的所有者清空发件箱同样被拒绝';
END $$;

-- ---------- 4. 跨租户：读不到、写不进 ----------
SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
INSERT INTO event_outbox (id, tenant_id, type, occurred_at, actor_type, payload) VALUES
 ('e0000000-0000-0000-0000-00000000000c','bbbbbbbb-0000-0000-0000-000000000002','inquiry.received', now(),'BUYER',
  '{"inquiry_id":"99999999-0000-0000-0000-000000000002","channel":"WEB_FORM","spam":false}');
DO $$ BEGIN
  IF (SELECT count(*) FROM event_outbox) <> 1 OR (SELECT count(*) FROM event_delivery) <> 1
     OR (SELECT count(*) FROM event_outbox WHERE tenant_id <> 'bbbbbbbb-0000-0000-0000-000000000002') <> 0 THEN
    RAISE EXCEPTION 'tenant B sees other tenants'' events' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO event_outbox (tenant_id, type, occurred_at, actor_type, payload) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','payment.succeeded', now(),'PROVIDER','{}');
    RAISE EXCEPTION 'cross-tenant event insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 不能给别的租户的事件造投递状态
    INSERT INTO event_delivery (tenant_id, event_id, seq) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','e0000000-0000-0000-0000-00000000000b', 1);
    RAISE EXCEPTION 'delivery row for another tenant''s event' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 4: 租户 B 读不到租户 A 的事件和投递状态，也写不进租户 A';
END $$;
RESET ROLE;

-- ---------- 5. 投递器（运营角色）：跨租户按序取、改状态 ----------
SET ROLE app_platform;
DO $$
DECLARE
  ids text;
BEGIN
  -- 取待投递的，按 seq
  SELECT string_agg(right(o.id::text, 1), '' ORDER BY d.seq) INTO ids
  FROM event_delivery d JOIN event_outbox o ON o.id = d.event_id
  WHERE d.status = 'PENDING' AND d.next_attempt_at <= now();
  IF ids <> 'abc' THEN RAISE EXCEPTION 'dispatcher order wrong: %', ids USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE event_delivery SET status = 'DELIVERED' WHERE event_id = 'e0000000-0000-0000-0000-00000000000a';
    RAISE EXCEPTION 'DELIVERED without delivered_at' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE event_delivery SET status = 'SENT' WHERE event_id = 'e0000000-0000-0000-0000-00000000000a';
    RAISE EXCEPTION 'unknown delivery status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE event_delivery SET attempts = -1 WHERE event_id = 'e0000000-0000-0000-0000-00000000000a';
    RAISE EXCEPTION 'negative attempts' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE event_delivery SET status = 'DELIVERED', delivered_at = now(), attempts = 1 WHERE event_id = 'e0000000-0000-0000-0000-00000000000a';
  UPDATE event_delivery SET attempts = 1, last_error = 'subscriber timeout', next_attempt_at = now() + interval '1 minute'
  WHERE event_id = 'e0000000-0000-0000-0000-00000000000b';
  UPDATE event_delivery SET status = 'DEAD', attempts = 8, last_error = 'gave up' WHERE event_id = 'e0000000-0000-0000-0000-00000000000c';
  IF (SELECT count(*) FROM event_delivery WHERE status = 'PENDING' AND next_attempt_at <= now()) <> 0 THEN
    RAISE EXCEPTION 'delivered / backed-off / dead events still due' USING ERRCODE='T0001'; END IF;
  -- 投完的状态行可以清理；状态行只能以初始状态生成，seq 以事件表为准
  DELETE FROM event_delivery WHERE event_id = 'e0000000-0000-0000-0000-00000000000a';
  BEGIN
    INSERT INTO event_delivery (tenant_id, event_id, seq, status, delivered_at) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','e0000000-0000-0000-0000-00000000000a', 1, 'DELIVERED', now());
    RAISE EXCEPTION 'delivery row created as DELIVERED' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  INSERT INTO event_delivery (tenant_id, event_id, seq) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','e0000000-0000-0000-0000-00000000000a', 999999);
  IF (SELECT d.seq = o.seq FROM event_delivery d JOIN event_outbox o ON o.id = d.event_id WHERE o.id = 'e0000000-0000-0000-0000-00000000000a') IS NOT TRUE THEN
    RAISE EXCEPTION 'delivery seq not taken from the event' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5: 投递器跨租户按 seq 取待投递的事件；已投递要有时间、状态与次数受约束；退避中和已放弃的不再被取到；状态行只能以初始状态生成';
END $$;

-- ---------- 6. 平台级事件：没有租户，商户不可见 ----------
INSERT INTO platform_event_outbox (id, type, occurred_at, actor_type, actor_id, payload) VALUES
 ('e1000000-0000-0000-0000-00000000000a','automation.paused', now(),'STAFF','dddddddd-1111-0000-0000-000000000009','{"scope":"ALL","by":"PLATFORM"}');
DO $$ BEGIN
  IF (SELECT count(*) FROM platform_event_delivery d JOIN platform_event_outbox o ON o.id = d.event_id AND o.seq = d.seq WHERE d.status = 'PENDING') <> 1 THEN
    RAISE EXCEPTION 'platform delivery row not created' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO platform_event_outbox (id, type, occurred_at, actor_type, payload) VALUES
     ('e1000000-0000-0000-0000-00000000000a','automation.paused', now(),'SYSTEM','{}');
    RAISE EXCEPTION 'platform event replayed' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE platform_event_outbox SET payload = '{}';
    RAISE EXCEPTION 'platform event updated' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM platform_event_outbox;
    RAISE EXCEPTION 'platform event deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE platform_event_delivery SET status = 'DELIVERED', delivered_at = now(), attempts = 1;
  RAISE NOTICE 'ok 6a: 平台级事件同样防重放、只增不改，投递状态随事件生成';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    PERFORM count(*) FROM platform_event_outbox;
    RAISE EXCEPTION 'tenant can read platform events' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO platform_event_outbox (type, occurred_at, actor_type, payload) VALUES ('automation.resumed', now(),'SYSTEM','{"scope":"ALL","by":"PLATFORM"}');
    RAISE EXCEPTION 'tenant wrote a platform event' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM count(*) FROM platform_event_delivery;
    RAISE EXCEPTION 'tenant can read platform delivery state' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 6b: 平台级事件和它的投递状态对商户不可见、不可写';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
