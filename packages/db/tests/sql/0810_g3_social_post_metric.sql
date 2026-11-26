-- =====================================================================
-- 0810_g3_social_post_metric.sql 的断言：帖子数据的每日快照
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出；满足时输出 ok N，最后一条是“全部测试通过”。
-- =====================================================================
SET client_min_messages = notice;

SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-my','Lamp MY Sdn Bhd','甲：马来西亚灯饰厂','MY','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-sg','Kettle SG Pte Ltd','乙：新加坡小家电厂','SG','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','甲老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER');

-- =====================================================================
-- 1. 平台任务每日拉取：同一帖子同一天一行；平台不提供的指标存 NULL
-- =====================================================================
INSERT INTO social_post_metric (tenant_id, social_post_id, as_of_date, reach, engagements, clicks, source_ref) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-7777-0000-0000-000000000001','2026-11-24', 1200, 85, 14, 'batch-20261125-01'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-7777-0000-0000-000000000002','2026-11-24', NULL, 40, NULL, 'batch-20261125-01'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-7777-0000-0000-000000000001','2026-11-24', 300, 10, 2, 'batch-20261125-01');
-- 重拉同一天：覆盖，不多出一行
INSERT INTO social_post_metric (tenant_id, social_post_id, as_of_date, reach, engagements, clicks, source_ref)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-7777-0000-0000-000000000001','2026-11-24', 1250, 90, 15, 'batch-20261125-02')
ON CONFLICT (tenant_id, social_post_id, as_of_date) DO UPDATE
  SET reach = EXCLUDED.reach, engagements = EXCLUDED.engagements, clicks = EXCLUDED.clicks, source_ref = EXCLUDED.source_ref, fetched_at = now();
DO $$ BEGIN
  IF (SELECT count(*) FROM social_post_metric WHERE social_post_id = 'aaaaaaaa-7777-0000-0000-000000000001') <> 1
     OR (SELECT reach FROM social_post_metric WHERE social_post_id = 'aaaaaaaa-7777-0000-0000-000000000001') <> 1250 THEN
    RAISE EXCEPTION 'refetch should overwrite in place' USING ERRCODE='T0001'; END IF;
  IF (SELECT reach IS NOT NULL OR clicks IS NOT NULL FROM social_post_metric WHERE social_post_id = 'aaaaaaaa-7777-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'metrics the platform does not provide should stay NULL' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1a: 重拉同一天按唯一键覆盖；平台不提供的指标存 NULL（不存 0、不估算）';
  BEGIN
    INSERT INTO social_post_metric (tenant_id, social_post_id, as_of_date, reach)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-7777-0000-0000-000000000001','2026-11-24', 1);
    RAISE EXCEPTION 'two rows for one post and day' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO social_post_metric (tenant_id, social_post_id, as_of_date, clicks)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-7777-0000-0000-000000000003','2026-11-24', -5);
    RAISE EXCEPTION 'negative clicks' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO social_post_metric (tenant_id, social_post_id, as_of_date, reach, source_ref)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-7777-0000-0000-000000000003','2026-11-24', 1, '   ');
    RAISE EXCEPTION 'blank source_ref' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 1b: 同一帖子同一天只有一行；数不为负；批次编号不能是空白';
  END;
END $$;

-- =====================================================================
-- 2. 商户只读本租户
-- =====================================================================
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM social_post_metric) <> 2 OR (SELECT count(*) FROM social_post_metric WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') <> 0 THEN
    RAISE EXCEPTION 'merchant should read exactly its own post metrics' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2a: 商户只读得到本租户帖子的数据';
  BEGIN
    INSERT INTO social_post_metric (tenant_id, social_post_id, as_of_date, reach)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-7777-0000-0000-000000000009','2026-11-25', 999999);
    RAISE EXCEPTION 'merchant wrote metrics' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE social_post_metric SET reach = 999999;
    RAISE EXCEPTION 'merchant inflated metrics' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM social_post_metric;
    RAISE EXCEPTION 'merchant deleted metrics' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2b: 商户不能写、改、删帖子数据';
  END;
END $$;
SET ROLE app_public;
DO $$ BEGIN
  BEGIN
    PERFORM count(*) FROM social_post_metric;
    RAISE EXCEPTION 'public read post metrics' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2c: 买家端读不到帖子数据';
  END;
END $$;

RESET ROLE;
RESET app.tenant_id;
RESET app.user_id;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM table_registry WHERE table_name = 'social_post_metric' AND kind = 'TENANT' AND module = 'G3' AND NOT append_only AND NOT public_read)
     OR obj_description('social_post_metric'::regclass, 'pg_class') NOT LIKE 'G3 %' THEN
    RAISE EXCEPTION 'registry or comment wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3: 登记在 G3 名下，说明以模块编号开头';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
