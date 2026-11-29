-- =====================================================================
-- 0800_g1_analytics.sql 的断言：事件明细（按月分区）、分区维护、日汇总
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出；满足时输出 ok N，最后一条是“全部测试通过”。
-- 整个脚本在一个事务里跑：now() 不变，按月份算的分区名在脚本里是确定的。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-my','Lamp MY Sdn Bhd','甲：马来西亚灯饰厂','MY','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-sg','Kettle SG Pte Ltd','乙：新加坡小家电厂','SG','appliance','1.0'),
 ('cccccccc-0000-0000-0000-000000000003','platform-www','Platform Sdn Bhd','丙：平台官网（自己当第一个客户）','MY','lighting','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','甲老板'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','乙老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
-- FRZ-04 裁定（R-141）：SIGNUP、ONBOARDING_COMPLETED、FIRST_TOPUP 只能写进官网租户（platform_site）；丙就是平台官网
INSERT INTO platform_site (singleton, tenant_id) VALUES (true, 'cccccccc-0000-0000-0000-000000000003')
ON CONFLICT (singleton) DO UPDATE SET tenant_id = EXCLUDED.tenant_id;

-- =====================================================================
-- 1. 分区：当前 UTC 月和后两个月都在；维护函数可重复调用，只授权给平台
-- =====================================================================
DO $$
DECLARE
  v_first date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  v_name text;
  n int;
BEGIN
  -- 测试夹具的快照可能是更早的月份做的：先补一次（幂等），第二次必须什么都不建
  PERFORM analytics_event_ensure_partitions(2);
  n := analytics_event_ensure_partitions(2);
  IF n <> 0 THEN RAISE EXCEPTION 'ensure_partitions should be idempotent, created % again', n USING ERRCODE='T0001'; END IF;
  FOR i IN 0..2 LOOP
    v_name := 'analytics_event_' || to_char(v_first + make_interval(months => i), 'YYYY_MM');
    IF NOT EXISTS (SELECT 1 FROM pg_inherits h JOIN pg_class c ON c.oid = h.inhrelid
                   WHERE h.inhparent = 'analytics_event'::regclass AND c.relname = v_name) THEN
      RAISE EXCEPTION 'partition % missing', v_name USING ERRCODE='T0001';
    END IF;
  END LOOP;
  IF (SELECT relkind FROM pg_class WHERE oid = 'analytics_event'::regclass) <> 'p' THEN
    RAISE EXCEPTION 'analytics_event should be a partitioned table' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1a: analytics_event 是按月分区的父表，当前月和后两个月的分区都在，补建函数可重复调用';
  BEGIN
    PERFORM analytics_event_ensure_partitions(13);
    RAISE EXCEPTION 'months_ahead > 12 accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 1b: 提前建分区最多 12 个月';
  END;
END $$;

-- 分区按 UTC 月份切：UTC 月初零点那一刻落在当月分区，前一微秒落在上月（与会话时区无关）
SET TIME ZONE 'Asia/Kuala_Lumpur';
INSERT INTO analytics_event (tenant_id, occurred_at, event_type, event_key)
VALUES ('cccccccc-0000-0000-0000-000000000003', (date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC',
        'SIGNUP', 'signup:routing-probe-0001');
DO $$ BEGIN
  IF (SELECT tableoid::regclass::text FROM analytics_event WHERE event_key = 'signup:routing-probe-0001')
     <> 'analytics_event_' || to_char(date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month', 'YYYY_MM') THEN
    RAISE EXCEPTION 'partition bounds are not UTC month boundaries' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1c: 分区边界是 UTC 月初零点，与会话时区无关';
END $$;
RESET TIME ZONE;

-- =====================================================================
-- 2. 买家端：只能按列写入本租户的站点事件，读不到任何事件
-- =====================================================================
SET ROLE app_public;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, channel, referrer_host, utm, page_path, locale, country) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','PAGE_VIEW', repeat('a',64), 'SOCIAL', 'www.facebook.com',
  '{"source":"facebook","medium":"social","content":"post-1"}', '/products/led-panel', 'en', 'DE');
INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path, product_id, country) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','PRODUCT_VIEW', repeat('a',64), '/products/led-panel', 'aaaaaaaa-5555-0000-0000-000000000001', 'DE');
INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path, asset_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','FILE_DOWNLOAD', repeat('b',64), '/products/led-panel', 'aaaaaaaa-6666-0000-0000-000000000001');
INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path, locale) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','LOCALE_SWITCH', repeat('b',64), '/', 'zh-CN'),
 ('aaaaaaaa-0000-0000-0000-000000000001','FORM_START', repeat('a',64), '/contact', NULL),
 ('aaaaaaaa-0000-0000-0000-000000000001','FORM_SUBMIT', repeat('a',64), '/contact', NULL),
 ('aaaaaaaa-0000-0000-0000-000000000001','WHATSAPP_CLICK', repeat('c',64), '/', NULL);
DO $$ BEGIN
  RAISE NOTICE 'ok 2a: 买家端能写入本租户的站点事件（浏览、看产品、下载、切语言、填表、点 WhatsApp）';
  BEGIN
    PERFORM count(*) FROM analytics_event;
    RAISE EXCEPTION 'public read events' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2b: 买家端读不到任何事件';
  END;
  BEGIN
    INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','PAGE_VIEW', repeat('a',64), '/');
    RAISE EXCEPTION 'public wrote another tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2c: 买家端写不进别的租户（行级安全）';
  END;
  BEGIN
    INSERT INTO analytics_event (tenant_id, occurred_at, event_type, visitor_hash, page_path)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', now() - interval '40 days', 'PAGE_VIEW', repeat('a',64), '/');
    RAISE EXCEPTION 'public set occurred_at' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO analytics_event (tenant_id, event_type, event_key, visitor_hash, page_path)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PAGE_VIEW','evt-123456789', repeat('a',64), '/');
    RAISE EXCEPTION 'public set event_key' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO analytics_event (id, tenant_id, event_type, visitor_hash, page_path)
    VALUES (gen_random_uuid(), 'aaaaaaaa-0000-0000-0000-000000000001','PAGE_VIEW', repeat('a',64), '/');
    RAISE EXCEPTION 'public set id' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2d: 买家端填不了发生时刻、幂等键和编号（列级授权），写不进别的月份';
  END;
  BEGIN
    INSERT INTO analytics_event (tenant_id, event_type) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','SIGNUP');
    RAISE EXCEPTION 'public wrote a server-side funnel event' USING ERRCODE='T0001';
  -- R-141 的 BEFORE 触发器（只许写进官网租户）可能先于约束拦下，报 P0001 也算
  EXCEPTION WHEN insufficient_privilege OR check_violation OR raise_exception THEN RAISE NOTICE 'ok 2e: 买家端写不了注册漏斗这类服务端事件';
  END;
  BEGIN
    INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PAGE_VIEW', repeat('a',64), '/contact?email=buyer@example.com');
    RAISE EXCEPTION 'query string stored' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path, referrer_host)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PAGE_VIEW', repeat('a',64), '/', 'https://mail.example.com/inbox?u=1');
    RAISE EXCEPTION 'full referrer url stored' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PAGE_VIEW', '203.0.113.7', '/');
    RAISE EXCEPTION 'raw ip stored as visitor hash' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path, utm)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PAGE_VIEW', repeat('a',64), '/', '{"source":"x","email":"buyer@example.com"}');
    RAISE EXCEPTION 'unknown utm key stored' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2f: 页面不带查询串、来源只存域名、访客标识只能是哈希、推广参数只认五个键';
  END;
  BEGIN
    INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PRODUCT_VIEW', repeat('a',64), '/products/x');
    RAISE EXCEPTION 'product view without product' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO analytics_event (tenant_id, event_type, page_path)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PAGE_VIEW', '/');
    RAISE EXCEPTION 'site event without visitor hash' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path, locale)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','LOCALE_SWITCH', repeat('a',64), '/', 'xx');
    RAISE EXCEPTION 'unknown locale' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2g: 事件取值与各类事件必带的字段受约束';
  END;
END $$;
RESET app.tenant_id;
DO $$ BEGIN
  BEGIN
    INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PAGE_VIEW', repeat('a',64), '/');
    RAISE EXCEPTION 'public wrote without tenant context' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2h: 没有租户上下文时买家端什么也写不进';
  END;
  BEGIN
    PERFORM analytics_event_ensure_partitions(2);
    RAISE EXCEPTION 'public called partition maintenance' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2i: 买家端不能调分区维护函数';
  END;
END $$;

-- =====================================================================
-- 3. 平台：服务端事件带幂等键，重放被唯一键挡下；只增不改
-- =====================================================================
SET ROLE app_platform;
INSERT INTO analytics_event (tenant_id, occurred_at, event_type, event_key, channel, utm) VALUES
 ('cccccccc-0000-0000-0000-000000000003', now() - interval '1 hour', 'SIGNUP', 'signup:aaaaaaaa-0000-0000-0000-000000000001', 'PAID', '{"source":"google","medium":"cpc"}'),
 ('cccccccc-0000-0000-0000-000000000003', now() - interval '30 minutes', 'ONBOARDING_COMPLETED', 'onboarding:aaaaaaaa-0000-0000-0000-000000000001', 'PAID', '{"source":"google","medium":"cpc"}'),
 ('cccccccc-0000-0000-0000-000000000003', now(), 'FIRST_TOPUP', 'first_topup:aaaaaaaa-0000-0000-0000-000000000001', 'PAID', '{"source":"google","medium":"cpc"}');
DO $$ BEGIN
  RAISE NOTICE 'ok 3a: 注册漏斗的三步（注册、完成向导、首次充值）以服务端事件记在官网租户名下';
  BEGIN
    INSERT INTO analytics_event (tenant_id, occurred_at, event_type, event_key)
    VALUES ('cccccccc-0000-0000-0000-000000000003', now() - interval '1 hour', 'SIGNUP', 'signup:aaaaaaaa-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'replayed server event accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 3b: 同一事件重放（同一幂等键、同一发生时刻）被唯一键挡下';
  END;
  BEGIN
    INSERT INTO analytics_event (tenant_id, event_type) VALUES ('cccccccc-0000-0000-0000-000000000003', 'ONBOARDING_COMPLETED');
    RAISE EXCEPTION 'server event without key' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 3c: 服务端事件必须带幂等键';
  END;
  BEGIN
    INSERT INTO analytics_event (tenant_id, occurred_at, event_type, event_key)
    VALUES ('cccccccc-0000-0000-0000-000000000003', '2099-01-15 00:00+00', 'SIGNUP', 'signup:far-future-000001');
    RAISE EXCEPTION 'row without partition accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 3d: 没有对应分区的时刻写不进（不会静默落到别处）';
  END;
  BEGIN
    UPDATE analytics_event SET channel = 'DIRECT';
    RAISE EXCEPTION 'platform updated events' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM analytics_event;
    RAISE EXCEPTION 'platform deleted events' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 3e: 只增不改：平台角色也不能改、不能删事件';
  END;
  BEGIN
    EXECUTE format('SELECT count(*) FROM %I', 'analytics_event_' || to_char(date_trunc('month', now() AT TIME ZONE 'UTC'), 'YYYY_MM'));
    RAISE EXCEPTION 'direct partition read allowed' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 3f: 子分区不单独授权，应用角色只能经父表访问';
  END;
  IF (SELECT count(*) FROM analytics_event WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001') <> 7 THEN
    RAISE EXCEPTION 'platform should see the 7 public events of tenant A' USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM analytics_event WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND occurred_at <> now()) THEN
    RAISE EXCEPTION 'public events should be stamped with the insert time' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3g: 买家端写入的事件一律盖入库时刻';
END $$;

-- 只增不改对库所有者也成立：TRUNCATE 父表或直接 TRUNCATE 分区都被触发器拦下
RESET ROLE;
DO $$ BEGIN
  BEGIN
    TRUNCATE analytics_event;
    RAISE EXCEPTION 'owner truncated analytics_event' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    EXECUTE format('TRUNCATE %I', 'analytics_event_' || to_char(date_trunc('month', now() AT TIME ZONE 'UTC'), 'YYYY_MM'));
    RAISE EXCEPTION 'owner truncated a partition' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 3h: 库所有者也清空不了父表和分区';
  END;
END $$;

-- =====================================================================
-- 4. 商户：只读本租户的事件
-- =====================================================================
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM analytics_event) <> 7 OR (SELECT count(*) FROM analytics_event WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') <> 0 THEN
    RAISE EXCEPTION 'merchant should read exactly its own events' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4a: 商户只读得到本租户的事件，读不到别的租户和官网租户的';
  BEGIN
    INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','PAGE_VIEW', repeat('a',64), '/');
    RAISE EXCEPTION 'merchant wrote events' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM analytics_event;
    RAISE EXCEPTION 'merchant deleted events' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM analytics_event_drop_expired_partitions(13);
    RAISE EXCEPTION 'merchant called partition maintenance' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 4b: 商户不能写、不能删事件，也不能调分区维护函数';
  END;
END $$;
RESET app.user_id;

-- =====================================================================
-- 5. 保留期：整月过期的分区被删掉，第 13 个月的还在；不许少于 13 个月
-- =====================================================================
RESET ROLE;
SELECT analytics_event_create_partition((date_trunc('month', now() AT TIME ZONE 'UTC') - interval '14 months')::date);
SELECT analytics_event_create_partition((date_trunc('month', now() AT TIME ZONE 'UTC') - interval '13 months')::date);
SET ROLE app_platform;
INSERT INTO analytics_event (tenant_id, occurred_at, event_type, event_key)
VALUES ('cccccccc-0000-0000-0000-000000000003',
        ((date_trunc('month', now() AT TIME ZONE 'UTC') - interval '14 months') + interval '3 days') AT TIME ZONE 'UTC',
        'SIGNUP', 'signup:old-tenant-000001');
DO $$
DECLARE
  v_old  text := 'analytics_event_' || to_char(date_trunc('month', now() AT TIME ZONE 'UTC') - interval '14 months', 'YYYY_MM');
  v_keep text := 'analytics_event_' || to_char(date_trunc('month', now() AT TIME ZONE 'UTC') - interval '13 months', 'YYYY_MM');
  v_dropped text[];
BEGIN
  BEGIN
    PERFORM analytics_event_drop_expired_partitions(12);
    RAISE EXCEPTION 'kept fewer than 13 months' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  v_dropped := analytics_event_drop_expired_partitions(13);
  IF v_dropped <> ARRAY[v_old] THEN RAISE EXCEPTION 'dropped % instead of %', v_dropped, v_old USING ERRCODE='T0001'; END IF;
  IF to_regclass(v_old) IS NOT NULL OR to_regclass(v_keep) IS NULL THEN
    RAISE EXCEPTION 'wrong partitions after retention run' USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM analytics_event WHERE event_key = 'signup:old-tenant-000001') THEN
    RAISE EXCEPTION 'expired event still readable' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM analytics_event WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001') <> 7 THEN
    RAISE EXCEPTION 'current events lost' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5: 保留期任务整月删掉超过 13 个月的分区，第 13 个月和当月的明细都在；要求少于 13 个月被拒绝';
END $$;

-- =====================================================================
-- 6. analytics_daily：平台按唯一键 upsert，商户只读
-- =====================================================================
INSERT INTO analytics_daily (tenant_id, day, metric, dimension, dimension_value, value) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-24', 'PAGEVIEWS', 'TOTAL', '', 120),
 ('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-24', 'VISITORS', 'TOTAL', '', 45),
 ('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-24', 'VISITORS', 'COUNTRY', 'DE', 12),
 ('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-24', 'PRODUCT_VIEWS', 'PRODUCT', 'aaaaaaaa-5555-0000-0000-000000000001', 30),
 ('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-24', 'INQUIRIES', 'LANDING_PAGE', '/products/led-panel', 2),
 ('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-24', 'VALID_INQUIRIES', 'CHANNEL', 'SOCIAL', 1),
 ('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-24', 'PAGEVIEWS', 'UTM_CAMPAIGN', 'canton-fair', 9),
 ('bbbbbbbb-0000-0000-0000-000000000002', '2026-11-24', 'PAGEVIEWS', 'TOTAL', '', 70),
 ('cccccccc-0000-0000-0000-000000000003', '2026-11-24', 'SIGNUPS', 'UTM_SOURCE', 'google', 3);
-- 汇总任务重跑：按唯一键覆盖，不会多出一行
INSERT INTO analytics_daily (tenant_id, day, metric, dimension, dimension_value, value)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-24', 'PAGEVIEWS', 'TOTAL', '', 125)
ON CONFLICT (tenant_id, day, metric, dimension, dimension_value) DO UPDATE SET value = EXCLUDED.value;
DO $$ BEGIN
  IF (SELECT count(*) FROM analytics_daily WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND metric = 'PAGEVIEWS' AND dimension = 'TOTAL') <> 1
     OR (SELECT value FROM analytics_daily WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND metric = 'PAGEVIEWS' AND dimension = 'TOTAL') <> 125 THEN
    RAISE EXCEPTION 'rollup rerun should overwrite in place' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6a: 汇总任务按（租户、日期、指标、维度、取值）upsert，重跑不重复';
  BEGIN
    INSERT INTO analytics_daily (tenant_id, day, metric, dimension, dimension_value, value)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-24', 'VISITORS', 'TOTAL', '', 1);
    RAISE EXCEPTION 'duplicate daily row' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO analytics_daily (tenant_id, day, metric, value) VALUES ('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-25', 'PAGEVIEWS', -1);
    RAISE EXCEPTION 'negative value' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO analytics_daily (tenant_id, day, metric, dimension, dimension_value, value)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-25', 'PAGEVIEWS', 'TOTAL', 'x', 1);
    RAISE EXCEPTION 'TOTAL with a value' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO analytics_daily (tenant_id, day, metric, dimension, dimension_value, value)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-25', 'VISITORS', 'COUNTRY', 'Germany', 1);
    RAISE EXCEPTION 'country not in ISO form' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO analytics_daily (tenant_id, day, metric, dimension, dimension_value, value)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-25', 'INQUIRIES', 'LANDING_PAGE', '/contact?email=a@b.c', 1);
    RAISE EXCEPTION 'landing page with query string' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO analytics_daily (tenant_id, day, metric, value) VALUES ('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-25', 'REVENUE', 1);
    RAISE EXCEPTION 'unknown metric' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 6b: 同一格只能一行；数不为负；指标、维度取值和各维度取值的写法受约束';
  END;
END $$;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM analytics_daily) <> 7 OR (SELECT count(*) FROM analytics_daily WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') <> 0 THEN
    RAISE EXCEPTION 'merchant should read exactly its own daily rows' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO analytics_daily (tenant_id, day, metric, value) VALUES ('aaaaaaaa-0000-0000-0000-000000000001', '2026-11-26', 'PAGEVIEWS', 1);
    RAISE EXCEPTION 'merchant wrote daily rows' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE analytics_daily SET value = 9999;
    RAISE EXCEPTION 'merchant inflated its numbers' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 6c: 商户只读本租户的日汇总，改不了数';
  END;
END $$;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM analytics_daily) <> 1 OR (SELECT count(*) FROM analytics_event) <> 0 THEN
    RAISE EXCEPTION 'tenant B sees wrong rows' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6d: 乙商户只看到自己的一行汇总，看不到甲的事件';
END $$;
SET ROLE app_public;
DO $$ BEGIN
  BEGIN
    PERFORM count(*) FROM analytics_daily;
    RAISE EXCEPTION 'public read daily' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 6e: 买家端读不到日汇总';
  END;
END $$;

-- =====================================================================
-- 7. 登记与说明
-- =====================================================================
RESET ROLE;
RESET app.tenant_id;
RESET app.user_id;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM table_registry WHERE table_name = 'analytics_event' AND kind = 'TENANT' AND module = 'G1' AND append_only AND public_read)
     OR NOT EXISTS (SELECT 1 FROM table_registry WHERE table_name = 'analytics_daily' AND kind = 'TENANT' AND module = 'G1' AND NOT append_only AND NOT public_read) THEN
    RAISE EXCEPTION 'registry rows wrong' USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM table_registry WHERE table_name LIKE 'analytics\_event\_%') THEN
    RAISE EXCEPTION 'partitions must not be registered' USING ERRCODE='T0001'; END IF;
  IF obj_description('analytics_event'::regclass, 'pg_class') NOT LIKE 'G1 %' OR obj_description('analytics_daily'::regclass, 'pg_class') NOT LIKE 'G1 %' THEN
    RAISE EXCEPTION 'table comments should start with the module code' USING ERRCODE='T0001'; END IF;
  IF (SELECT array_agg(policyname::text ORDER BY policyname) FROM pg_policies WHERE tablename = 'analytics_event' AND 'app_public' = ANY (roles))
     <> ARRAY['public_track'] THEN
    RAISE EXCEPTION 'unexpected public policies on analytics_event' USING ERRCODE='T0001'; END IF;
  IF has_table_privilege('app_public', 'analytics_event', 'SELECT') OR has_table_privilege('app_public', 'analytics_event', 'UPDATE')
     OR has_column_privilege('app_public', 'analytics_event', 'occurred_at', 'INSERT') OR NOT has_column_privilege('app_public', 'analytics_event', 'page_path', 'INSERT') THEN
    RAISE EXCEPTION 'public privileges on analytics_event wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 7: 两张表登记在 G1 名下（子分区不登记），说明以模块编号开头；买家端只有按列的 INSERT';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
