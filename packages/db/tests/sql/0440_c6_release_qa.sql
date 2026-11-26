-- =====================================================================
-- 0440_c6_release_qa.sql 的断言：
--   发布版本：商户只能新建候选、不能冒名、不能发起自动同步；新结构的必填项；快照目录限定在本租户；
--             没有本版本已通过的质检报告进不了 READY；状态流转与 releaseMachine 一致；同一站点只有一个 LIVE；
--             质检通过后冻结输入、上线后内容不可改、终态不可改。
--   质检报告：平台写、商户只读；新建只能是进行中；出结果时按条目重算数目，有阻断项不可能通过；出了结果不可改。
--   发布清单与产物：只取本页面的版本、候选之后冻结、上线之后产物冻结、对象键限定在本租户。
--   以及跨租户读写。任何一条不满足都以 SQLSTATE T0001 报错退出。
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
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@furniture.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','ADMIN'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO site (id, tenant_id) VALUES
 ('aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001'),
 ('bbbbbbbb-3333-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002');
INSERT INTO page (id, tenant_id, site_id, route, page_type) VALUES
 ('aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/','HOME'),
 ('aaaaaaaa-5555-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/about','ABOUT'),
 ('aaaaaaaa-5555-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/team','CUSTOM'),
 ('bbbbbbbb-5555-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-3333-0000-0000-000000000002','/','HOME');
INSERT INTO page_version (id, tenant_id, page_id, version, data, author_type) VALUES
 ('aaaaaaaa-6666-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001',1,'{"schemaVersion":1,"locales":{}}','SYSTEM'),
 ('aaaaaaaa-6666-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000002',1,'{"schemaVersion":1,"locales":{}}','SYSTEM'),
 ('aaaaaaaa-6666-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000003',1,'{"schemaVersion":1,"locales":{}}','SYSTEM'),
 ('bbbbbbbb-6666-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-5555-0000-0000-000000000001',1,'{"schemaVersion":1,"locales":{}}','SYSTEM');
INSERT INTO fact (id, tenant_id, subject_type, attribute_key, value, origin) VALUES
 ('aaaaaaaa-7777-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','COMPANY','founded_year','{"n":2008}','OWNER_INPUT');
INSERT INTO site_release (id, tenant_id, site_id, settings_snapshot, change_summary, published_by) VALUES
 ('bbbbbbbb-9999-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-3333-0000-0000-000000000002','{"schemaVersion":1}','[]','bbbbbbbb-1111-0000-0000-000000000002');
INSERT INTO qa_report (id, tenant_id, release_id, checker_version) VALUES
 ('bbbbbbbb-aaaa-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-9999-0000-0000-000000000001','qa@1');
RESET ROLE;

-- ---------- 1. 商户点“发布”：只能新建候选 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO site_release (id, tenant_id, site_id, settings_snapshot, change_summary, published_by) VALUES
 ('aaaaaaaa-9999-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001',
  '{"schemaVersion":1,"theme":{"id":"lighting-studio"}}','{"pages":{"added":["/","/about"]}}','aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-9999-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001',
  '{"schemaVersion":1}','[]','aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-9999-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001',
  '{"schemaVersion":1}','[]','aaaaaaaa-1111-0000-0000-000000000001');
-- 定时发布（R2）：要有时间
INSERT INTO site_release (id, tenant_id, site_id, settings_snapshot, change_summary, published_by, publish_mode, scheduled_at) VALUES
 ('aaaaaaaa-9999-0000-0000-000000000005','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001',
  '{"schemaVersion":1}','[]','aaaaaaaa-1111-0000-0000-000000000001','SCHEDULED', now() + interval '1 day');
DO $$ BEGIN
  IF (SELECT status FROM site_release WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001') <> 'BUILDING' THEN
    RAISE EXCEPTION 'new release is not BUILDING' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 新建只能是候选
    INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary, published_by, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','{"schemaVersion":1}','[]','aaaaaaaa-1111-0000-0000-000000000001','LIVE');
    RAISE EXCEPTION 'release inserted as LIVE' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不能替别人发布
    INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary, published_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','{"schemaVersion":1}','[]','aaaaaaaa-1111-0000-0000-000000000003');
    RAISE EXCEPTION 'release published on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 自动同步类发布只由平台发起
    INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary, publish_mode, autopilot_grant_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','{"schemaVersion":1}','[]','AUTO_SYNC', gen_random_uuid());
    RAISE EXCEPTION 'merchant created an AUTO_SYNC release' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 新结构必须冻结站点设置
    INSERT INTO site_release (tenant_id, site_id, change_summary, published_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','[]','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'release without settings snapshot' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 新结构必须有变更摘要
    INSERT INTO site_release (tenant_id, site_id, settings_snapshot, published_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','{"schemaVersion":1}','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'release without change summary' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 人工发布必须记下发布人
    INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','{"schemaVersion":1}','[]');
    RAISE EXCEPTION 'manual release without publisher' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 新结构不再用“顾问质检人”
    INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary, published_by, qa_passed_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','{"schemaVersion":1}','[]',
            'aaaaaaaa-1111-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003');
    RAISE EXCEPTION 'deprecated qa_passed_by accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 定时发布没给时间
    INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary, published_by, publish_mode)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','{"schemaVersion":1}','[]','aaaaaaaa-1111-0000-0000-000000000001','SCHEDULED');
    RAISE EXCEPTION 'scheduled release without time' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 快照目录必须在本租户之下
    INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary, published_by, storage_prefix)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','{"schemaVersion":1}','[]','aaaaaaaa-1111-0000-0000-000000000001',
            'releases/bbbbbbbb-0000-0000-0000-000000000002/v1/');
    RAISE EXCEPTION 'storage prefix of another tenant accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 设置快照不是对象
    INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary, published_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','[]','[]','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'settings snapshot array accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1a: 商户只能新建候选；不能冒名、不能发起自动同步；新结构要冻结设置、有变更摘要和发布人；快照目录限定在本租户';
END $$;

DO $$ BEGIN
  BEGIN  -- 状态推进不归商户
    UPDATE site_release SET status = 'FAILED' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000003';
    RAISE EXCEPTION 'merchant updated a release' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM site_release WHERE id = 'aaaaaaaa-9999-0000-0000-000000000003';
    RAISE EXCEPTION 'merchant deleted a release' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 不能自己造一份质检报告
    INSERT INTO qa_report (tenant_id, release_id, checker_version)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','fake');
    RAISE EXCEPTION 'merchant inserted a qa report' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO release_page (tenant_id, release_id, page_id, page_version_id, route, page_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001','/','HOME');
    RAISE EXCEPTION 'merchant inserted a release page' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO release_artifact (tenant_id, release_id, path, storage_key, sha256, size_bytes, content_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','/index.html',
            'releases/aaaaaaaa-0000-0000-0000-000000000001/x/index.html', repeat('a',64), 1, 'text/html');
    RAISE EXCEPTION 'merchant inserted a release artifact' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1b: 商户改不了、删不了发布版本，写不了质检报告、发布清单、产物';
END $$;
RESET ROLE;

-- ---------- 2. 发布流程（平台角色）：清单、质检 ----------
SET ROLE app_platform;
INSERT INTO release_page (id, tenant_id, release_id, page_id, page_version_id, route, page_type) VALUES
 ('aaaaaaaa-bbbb-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001','/','HOME'),
 ('aaaaaaaa-bbbb-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000002','aaaaaaaa-6666-0000-0000-000000000002','/about','ABOUT'),
 ('aaaaaaaa-bbbb-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001','/','HOME');
DO $$ BEGIN
  BEGIN  -- 取的必须是这个页面自己的版本
    INSERT INTO release_page (tenant_id, release_id, page_id, page_version_id, route, page_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000003','aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000002','/','HOME');
    RAISE EXCEPTION 'release page with version of another page' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 不能取别的租户的页面版本
    INSERT INTO release_page (tenant_id, release_id, page_id, page_version_id, route, page_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000003','bbbbbbbb-5555-0000-0000-000000000001','bbbbbbbb-6666-0000-0000-000000000001','/','HOME');
    RAISE EXCEPTION 'release page from another tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation OR check_violation THEN NULL;
  END;
  BEGIN  -- 同一版本里一个页面只出现一次
    INSERT INTO release_page (tenant_id, release_id, page_id, page_version_id, route, page_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-6666-0000-0000-000000000001','/home','CUSTOM');
    RAISE EXCEPTION 'page twice in a release' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 没有质检报告进不了 READY
    UPDATE site_release SET status = 'READY' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'READY without qa report' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 候选不能直接上线
    UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'BUILDING went LIVE directly' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 质检报告新建只能是进行中
    INSERT INTO qa_report (tenant_id, release_id, checker_version, status, finished_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','qa@1','PASSED', now());
    RAISE EXCEPTION 'qa report inserted as PASSED' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2a: 清单只取本页面的版本；没有质检报告进不了 READY；候选不能直接上线；报告新建只能是进行中';
END $$;

-- 第一次质检：一个阻断项、一个警告项
INSERT INTO qa_report (id, tenant_id, release_id, checker_version) VALUES
 ('aaaaaaaa-aaaa-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','qa@1');
INSERT INTO qa_finding (tenant_id, report_id, severity, code, page_id, locale, pointer, message, fix_url, fact_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-aaaa-0000-0000-000000000001','BLOCKER','unconfirmed_fact','aaaaaaaa-5555-0000-0000-000000000002','en',
  '/content/2/props/value','引用了未确认的事实：成立年份','/facts/aaaaaaaa-7777-0000-0000-000000000001','aaaaaaaa-7777-0000-0000-000000000001'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-aaaa-0000-0000-000000000001','WARNING','missing_alt_text','aaaaaaaa-5555-0000-0000-000000000001','en',
  '/content/0/props/image','图片缺替代文本','/site/pages/aaaaaaaa-5555-0000-0000-000000000001', NULL);
DO $$ BEGIN
  BEGIN  -- 有阻断项不可能通过
    UPDATE qa_report SET status = 'PASSED', finished_at = now() WHERE id = 'aaaaaaaa-aaaa-0000-0000-000000000001';
    RAISE EXCEPTION 'report with blocker passed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 条目的写法
    INSERT INTO qa_finding (tenant_id, report_id, severity, code, message)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-aaaa-0000-0000-000000000001','ERROR','x_y','m');
    RAISE EXCEPTION 'unknown severity accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO qa_finding (tenant_id, report_id, severity, code, message)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-aaaa-0000-0000-000000000001','WARNING','Broken Link','m');
    RAISE EXCEPTION 'malformed finding code accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 修复入口只能是站内路径
    INSERT INTO qa_finding (tenant_id, report_id, severity, code, message, fix_url)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-aaaa-0000-0000-000000000001','WARNING','broken_link','m','https://evil.example/');
    RAISE EXCEPTION 'external fix url accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 条目不能指向别的租户的页面
    INSERT INTO qa_finding (tenant_id, report_id, severity, code, message, page_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-aaaa-0000-0000-000000000001','WARNING','broken_link','m','bbbbbbbb-5555-0000-0000-000000000001');
    RAISE EXCEPTION 'finding on another tenant page' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2b: 有阻断项的报告不可能通过；条目的严重程度、代码、修复入口、页面引用受约束';
END $$;
-- 出结果：未通过；数目由触发器按条目重算（故意写错的数目会被纠正）
UPDATE qa_report SET status = 'FAILED', finished_at = now(), blocking_count = 0, warning_count = 0 WHERE id = 'aaaaaaaa-aaaa-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT (blocking_count, warning_count) FROM qa_report WHERE id = 'aaaaaaaa-aaaa-0000-0000-000000000001') IS DISTINCT FROM (1, 1) THEN
    RAISE EXCEPTION 'report counts not recomputed' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 出了结果不能再改
    UPDATE qa_report SET checker_version = 'qa@2' WHERE id = 'aaaaaaaa-aaaa-0000-0000-000000000001';
    RAISE EXCEPTION 'finished report modified' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 也不能再加条目
    INSERT INTO qa_finding (tenant_id, report_id, severity, code, message)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-aaaa-0000-0000-000000000001','WARNING','late_item','m');
    RAISE EXCEPTION 'finding added to finished report' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 条目不能再改
    UPDATE qa_finding SET severity = 'WARNING' WHERE report_id = 'aaaaaaaa-aaaa-0000-0000-000000000001' AND severity = 'BLOCKER';
    RAISE EXCEPTION 'finished finding modified' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 挂着未通过的报告进不了 READY
    UPDATE site_release SET qa_report_id = 'aaaaaaaa-aaaa-0000-0000-000000000001', status = 'READY' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'READY with failed report' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2c: 报告出结果时数目按条目重算；出了结果的报告与条目不可改；未通过的报告挡住 READY';
END $$;

-- 第二个候选版本的报告通过了；第一个版本不能借用别人的报告
INSERT INTO qa_report (id, tenant_id, release_id, checker_version) VALUES
 ('aaaaaaaa-aaaa-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000002','qa@1');
UPDATE qa_report SET status = 'PASSED', finished_at = now() WHERE id = 'aaaaaaaa-aaaa-0000-0000-000000000003';
DO $$ BEGIN
  BEGIN
    UPDATE site_release SET qa_report_id = 'aaaaaaaa-aaaa-0000-0000-000000000003' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'release borrowed another release''s report' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2d: 发布版本只能挂本版本自己的质检报告';
END $$;

-- 第一个版本重跑质检：只有警告项，通过
INSERT INTO qa_report (id, tenant_id, release_id, checker_version) VALUES
 ('aaaaaaaa-aaaa-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','qa@1');
INSERT INTO qa_finding (tenant_id, report_id, severity, code, page_id, message, fact_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-aaaa-0000-0000-000000000002','WARNING','translation_stale','aaaaaaaa-5555-0000-0000-000000000001','繁体译文过期','aaaaaaaa-7777-0000-0000-000000000001');
UPDATE qa_report SET status = 'PASSED', finished_at = now() WHERE id = 'aaaaaaaa-aaaa-0000-0000-000000000002';
UPDATE site_release SET qa_report_id = 'aaaaaaaa-aaaa-0000-0000-000000000002', status = 'READY' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT (blocking_count, warning_count) FROM qa_report WHERE id = 'aaaaaaaa-aaaa-0000-0000-000000000002') IS DISTINCT FROM (0, 1) THEN
    RAISE EXCEPTION 'passed report counts wrong' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 质检通过之后清单冻结
    INSERT INTO release_page (tenant_id, release_id, page_id, page_version_id, route, page_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000003','aaaaaaaa-6666-0000-0000-000000000003','/team','CUSTOM');
    RAISE EXCEPTION 'release page added after READY' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE release_page SET route = '/company' WHERE id = 'aaaaaaaa-bbbb-0000-0000-000000000002';
    RAISE EXCEPTION 'release page changed after READY' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 冻结的输入不能再改
    UPDATE site_release SET settings_snapshot = '{"schemaVersion":1,"changed":true}' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'settings snapshot changed after READY' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 不能退回候选
    UPDATE site_release SET status = 'BUILDING' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'READY went back to BUILDING' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2e: 重跑质检通过后进入 READY；清单与冻结的输入不能再改；不能退回候选';
END $$;

-- ---------- 3. 渲染、上传（READY 阶段）与上线 ----------
INSERT INTO release_artifact (tenant_id, release_id, path, storage_key, sha256, size_bytes, content_type, release_page_id, locale) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','/index.html',
  'releases/aaaaaaaa-0000-0000-0000-000000000001/aaaaaaaa-9999-0000-0000-000000000001/index.html', repeat('a',64), 2048, 'text/html; charset=utf-8',
  'aaaaaaaa-bbbb-0000-0000-000000000001','en'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','/_assets/app.3f2a9c.css',
  'releases/aaaaaaaa-0000-0000-0000-000000000001/aaaaaaaa-9999-0000-0000-000000000001/_assets/app.3f2a9c.css', repeat('b',64), 512, 'text/css', NULL, NULL);
DO $$ BEGIN
  BEGIN  -- 对象键必须在本租户之下
    INSERT INTO release_artifact (tenant_id, release_id, path, storage_key, sha256, size_bytes, content_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','/x.html',
            'releases/bbbbbbbb-0000-0000-0000-000000000002/v1/x.html', repeat('c',64), 1, 'text/html');
    RAISE EXCEPTION 'artifact under another tenant prefix' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不许用 .. 跳出本租户的目录
    INSERT INTO release_artifact (tenant_id, release_id, path, storage_key, sha256, size_bytes, content_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','/y.html',
            'releases/aaaaaaaa-0000-0000-0000-000000000001/../bbbbbbbb-0000-0000-0000-000000000002/y.html', repeat('c',64), 1, 'text/html');
    RAISE EXCEPTION 'artifact path traversal accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 站内路径的写法
    INSERT INTO release_artifact (tenant_id, release_id, path, storage_key, sha256, size_bytes, content_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','//evil.example/x',
            'releases/aaaaaaaa-0000-0000-0000-000000000001/z.html', repeat('c',64), 1, 'text/html');
    RAISE EXCEPTION 'artifact path malformed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 同一版本内路径不重复
    INSERT INTO release_artifact (tenant_id, release_id, path, storage_key, sha256, size_bytes, content_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','/index.html',
            'releases/aaaaaaaa-0000-0000-0000-000000000001/dup.html', repeat('c',64), 1, 'text/html');
    RAISE EXCEPTION 'duplicate artifact path' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 只能挂同一个版本的清单页面
    INSERT INTO release_artifact (tenant_id, release_id, path, storage_key, sha256, size_bytes, content_type, release_page_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','/other.html',
            'releases/aaaaaaaa-0000-0000-0000-000000000001/other.html', repeat('c',64), 1, 'text/html','aaaaaaaa-bbbb-0000-0000-000000000003');
    RAISE EXCEPTION 'artifact linked to another release page' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 内容哈希的写法
    INSERT INTO release_artifact (tenant_id, release_id, path, storage_key, sha256, size_bytes, content_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','/h.html',
            'releases/aaaaaaaa-0000-0000-0000-000000000001/h.html', repeat('G',64), 1, 'text/html');
    RAISE EXCEPTION 'malformed sha256 accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3a: 产物的对象键限定在本租户、不许跳出目录；站内路径与哈希受约束；只能挂同一版本的清单页面';
END $$;

UPDATE site_release SET storage_prefix = 'releases/aaaaaaaa-0000-0000-0000-000000000001/aaaaaaaa-9999-0000-0000-000000000001/',
       content_hash = repeat('d', 64)
 WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN  -- 上线要记发布时间
    UPDATE site_release SET status = 'LIVE' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'LIVE without published_at' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3b: 上线要有发布时间';
END $$;
UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN  -- 上线后内容不可改
    UPDATE site_release SET storage_prefix = 'releases/aaaaaaaa-0000-0000-0000-000000000001/other/' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'live release content changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE site_release SET content_hash = repeat('e', 64) WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'live release hash changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE site_release SET change_summary = '[]' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'live release summary changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 上线后不能退回
    UPDATE site_release SET status = 'READY' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'LIVE went back to READY' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 上线后产物不能再增改
    INSERT INTO release_artifact (tenant_id, release_id, path, storage_key, sha256, size_bytes, content_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-9999-0000-0000-000000000001','/late.html',
            'releases/aaaaaaaa-0000-0000-0000-000000000001/aaaaaaaa-9999-0000-0000-000000000001/late.html', repeat('c',64), 1, 'text/html');
    RAISE EXCEPTION 'artifact added to live release' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE release_artifact SET size_bytes = 1 WHERE release_id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'artifact of live release changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 被上线清单引用的页面版本不能删
    DELETE FROM page_version WHERE id = 'aaaaaaaa-6666-0000-0000-000000000002';
    RAISE EXCEPTION 'page version used by a release deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3c: 上线后内容列不可改、不能退回、产物不能增改，清单引用的页面版本删不掉';
END $$;

-- 第二个版本上线：同一站点同时只有一个 LIVE；先把旧版本标成已被替代
UPDATE site_release SET status = 'READY', qa_report_id = 'aaaaaaaa-aaaa-0000-0000-000000000003' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000002';
UPDATE site_release SET storage_prefix = 'releases/aaaaaaaa-0000-0000-0000-000000000001/aaaaaaaa-9999-0000-0000-000000000002/', content_hash = repeat('f', 64)
 WHERE id = 'aaaaaaaa-9999-0000-0000-000000000002';
DO $$ BEGIN
  BEGIN
    UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = 'aaaaaaaa-9999-0000-0000-000000000002';
    RAISE EXCEPTION 'two LIVE releases in one site' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 4a: 同一站点同时只有一个 LIVE';
END $$;
UPDATE site_release SET status = 'SUPERSEDED' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = 'aaaaaaaa-9999-0000-0000-000000000002';
-- 第三个版本质检前就失败了
UPDATE site_release SET status = 'FAILED' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000003';
DO $$ BEGIN
  BEGIN  -- 终态什么都不能改
    UPDATE site_release SET status = 'LIVE' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'SUPERSEDED went LIVE again' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE site_release SET scheduled_at = NULL, published_at = now() - interval '1 day' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'SUPERSEDED release modified' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE site_release SET status = 'BUILDING' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000003';
    RAISE EXCEPTION 'FAILED release revived' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE site_release SET settings_snapshot = '{"schemaVersion":1,"x":1}' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000003';
    RAISE EXCEPTION 'FAILED release modified' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 4b: 旧版本被替代、新版本上线；已被替代、失败的版本是终态，什么都不能改';
END $$;

-- ---------- 5. 自动同步类发布（R2）：必须有常设授权 ----------
DO $$ BEGIN
  BEGIN
    INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary, publish_mode)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','{"schemaVersion":1}','[]','AUTO_SYNC');
    RAISE EXCEPTION 'AUTO_SYNC without grant' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 5: 自动同步类发布必须挂常设授权';
END $$;
INSERT INTO site_release (id, tenant_id, site_id, settings_snapshot, change_summary, publish_mode, autopilot_grant_id) VALUES
 ('aaaaaaaa-9999-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','{"schemaVersion":1}','[]','AUTO_SYNC',
  'aaaaaaaa-cccc-0000-0000-000000000001');

-- ---------- 6. 引用的事实被删除：已出结果的条目只置空引用 ----------
DELETE FROM fact WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM qa_finding WHERE fact_id IS NOT NULL) THEN
    RAISE EXCEPTION 'finding fact_id not cleared' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM qa_finding WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001') <> 3 THEN
    RAISE EXCEPTION 'findings lost' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6: 事实删除时，已出结果的质检条目只把引用置空，条目本身保留';
END $$;
RESET ROLE;

-- ---------- 7. 旧结构：引用草稿 SiteSpec 的发布照旧被拒 ----------
SET ROLE app_platform;
INSERT INTO site_spec_version (id, tenant_id, site_id, version, schema_version, spec, author_type, status) VALUES
 ('aaaaaaaa-4444-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001',1,'1.0','{}','AI','DRAFT');
DO $$ BEGIN
  BEGIN
    INSERT INTO site_release (tenant_id, site_id, spec_version_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-4444-0000-0000-000000000001');
    RAISE EXCEPTION 'release from draft spec' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 7: 旧结构的发布照旧只能引用已批准的 SiteSpec 版本';
END $$;
RESET ROLE;

-- ---------- 8. 商户只读，跨租户读不到 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM site_release) <> 5 THEN RAISE EXCEPTION 'release visible count wrong' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM qa_report) <> 3 OR (SELECT count(*) FROM qa_finding) <> 3 THEN
    RAISE EXCEPTION 'merchant cannot read own qa results' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM release_page) <> 3 OR (SELECT count(*) FROM release_artifact) <> 2 THEN
    RAISE EXCEPTION 'merchant cannot read own manifest' USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM site_release WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002')
     OR EXISTS (SELECT 1 FROM qa_report WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'cross-tenant release read' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 往别的租户的站点发布
    INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary, published_by)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-3333-0000-0000-000000000002','{"schemaVersion":1}','[]','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'cross-tenant release insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 本租户的版本挂到别的租户的站点
    INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary, published_by)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-3333-0000-0000-000000000002','{"schemaVersion":1}','[]','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'release attached to another tenant site' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 回滚源不能是别的租户的版本
    INSERT INTO site_release (tenant_id, site_id, settings_snapshot, change_summary, published_by, rollback_of_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','{"schemaVersion":1}','[]','aaaaaaaa-1111-0000-0000-000000000001',
            'bbbbbbbb-9999-0000-0000-000000000001');
    RAISE EXCEPTION 'rollback of another tenant release' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 8: 商户读得到本租户的版本、报告、清单、产物，读不到别的租户的；不能往别的租户发布或回滚';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
