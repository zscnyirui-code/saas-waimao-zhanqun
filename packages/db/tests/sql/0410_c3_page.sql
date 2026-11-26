-- =====================================================================
-- 0410_c3_page.sql 的断言：页面（路由规则、每站唯一的页面类型、状态、草稿文档、乐观并发的版本号）、
-- 页面版本（不可改、不能替别人署名、锁定区块的写法）、编辑锁（一页一把、只有持锁人能续期释放、
-- 过期可接手、别人持锁时只读）、站内跳转（不能开放跳转），以及跨租户读写。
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
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@furniture.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','ADMIN'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO site (id, tenant_id, locales) VALUES
 ('aaaaaaaa-3333-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001', ARRAY['en','zh-CN','zh-TW']),
 ('bbbbbbbb-3333-0000-0000-000000000002','bbbbbbbb-0000-0000-0000-000000000002', ARRAY['en']);
INSERT INTO page (id, tenant_id, site_id, route, page_type) VALUES
 ('bbbbbbbb-5555-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-3333-0000-0000-000000000002','/','HOME');
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';

-- ---------- 1. 页面路由与类型 ----------
INSERT INTO page (id, tenant_id, site_id, route, page_type, draft_data) VALUES
 ('aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/','HOME',
  '{"schemaVersion":1,"locales":{"en":{"root":{"props":{"title":"Home"}},"content":[]},"zh-TW":{"root":{"props":{"title":"首頁"}},"content":[]}}}'),
 ('aaaaaaaa-5555-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/products/:slug','PRODUCT', DEFAULT),
 ('aaaaaaaa-5555-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/about-us','ABOUT', DEFAULT),
 ('aaaaaaaa-5555-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/legal/imprint','LEGAL', DEFAULT),
 ('aaaaaaaa-5555-0000-0000-000000000005','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/legal/accessibility','LEGAL', DEFAULT),
 ('aaaaaaaa-5555-0000-0000-000000000006','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/:slug','ARTICLE', DEFAULT);
DO $$
DECLARE
  bad record;
BEGIN
  IF (SELECT status FROM page WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001') <> 'DRAFT' THEN
    RAISE EXCEPTION 'new page is not DRAFT' USING ERRCODE='T0001'; END IF;
  FOR bad IN SELECT * FROM (VALUES
      ('/home', 'HOME'),            -- 首页必须是 /
      ('/', 'ABOUT'),               -- 只有首页是 /
      ('/about/', 'CUSTOM'),        -- 不以 / 结尾
      ('about', 'CUSTOM'),          -- 必须以 / 开头
      ('/About', 'CUSTOM'),         -- 只用小写
      ('/about_us', 'CUSTOM'),      -- 不用下划线
      ('/-about', 'CUSTOM'),        -- 连字符不在开头
      ('/a//b', 'CUSTOM'),          -- 没有空段
      ('/_api/x', 'CUSTOM'),        -- 保留前缀
      ('/cdn-cgi', 'CUSTOM'),
      ('/cdn-cgi/trace', 'CUSTOM'),
      ('/en/about', 'CUSTOM'),      -- 第一段不和语言前缀撞
      ('/zh-tw', 'CUSTOM'),
      ('/products', 'CATEGORY'),    -- 模板页要有 :slug
      ('/:slug/items', 'CATEGORY'), -- :slug 必须在最后
      ('/:slug/:slug', 'ARTICLE'),  -- 只能一个 :slug
      ('/team/:slug', 'CUSTOM'),    -- 普通页面不能带 :slug
      ('/' || repeat('a', 200), 'CUSTOM'),  -- 超过 200 字符
      ('/x', 'BLOG')                -- 不认识的类型
    ) AS v(route, page_type)
  LOOP
    BEGIN
      INSERT INTO page (tenant_id, site_id, route, page_type)
      VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001', bad.route, bad.page_type);
      RAISE EXCEPTION 'bad route accepted: % %', bad.route, bad.page_type USING ERRCODE='T0001';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 1: 路由规则与 isValidRoute 一致：首页、保留前缀、语言前缀、模板页的 :slug、写法与长度';
END $$;

DO $$ BEGIN
  BEGIN  -- 首页每站只能一个
    INSERT INTO page (tenant_id, site_id, route, page_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/','HOME');
    RAISE EXCEPTION 'second home page' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 关于我们也只能一个（换了路由也不行）
    INSERT INTO page (tenant_id, site_id, route, page_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/company','ABOUT');
    RAISE EXCEPTION 'second about page' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 同一站点内路由不重复
    INSERT INTO page (tenant_id, site_id, route, page_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/legal/imprint','CUSTOM');
    RAISE EXCEPTION 'duplicate route' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  IF (SELECT count(*) FROM page WHERE page_type = 'LEGAL') <> 2 THEN
    RAISE EXCEPTION 'two legal pages should be allowed' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2: 首页、关于等每站一个，法律页可以多个；路由在站内唯一';
END $$;

-- ---------- 3. 草稿文档与乐观并发的版本号 ----------
DO $$ BEGIN
  BEGIN  -- 结构版本不对
    INSERT INTO page (tenant_id, site_id, route, page_type, draft_data)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/x1','CUSTOM','{"schemaVersion":2,"locales":{}}');
    RAISE EXCEPTION 'wrong schemaVersion accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不认识的语言键
    INSERT INTO page (tenant_id, site_id, route, page_type, draft_data)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/x2','CUSTOM','{"schemaVersion":1,"locales":{"zh-cn":{}}}');
    RAISE EXCEPTION 'unknown locale key accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 文档只有两个键
    INSERT INTO page (tenant_id, site_id, route, page_type, draft_data)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/x3','CUSTOM','{"schemaVersion":1,"locales":{},"zones":{}}');
    RAISE EXCEPTION 'extra document key accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- locales 不是对象
    INSERT INTO page (tenant_id, site_id, route, page_type, draft_data)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/x4','CUSTOM','{"schemaVersion":1,"locales":[]}');
    RAISE EXCEPTION 'locales array accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3a: 草稿文档的骨架：结构版本、语言键在 SITE_LOCALES 里、只有两个键';
END $$;

-- 第 1 次保存：版本号 0 → 1
UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,root,props,title}', '"Welcome"'), draft_version = 1
 WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN  -- 另一个人也基于第 0 版保存：版本号同样写 1，被拒
    UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,root,props,title}', '"Hello"'), draft_version = 1
     WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
    RAISE EXCEPTION 'lost update accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 改了内容却不改版本号
    UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,root,props,title}', '"Hello"')
     WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
    RAISE EXCEPTION 'content change without version bump' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 跳号
    UPDATE page SET draft_version = 3 WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
    RAISE EXCEPTION 'version jump accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT draft_data #>> '{locales,en,root,props,title}' FROM page WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001') <> 'Welcome' THEN
    RAISE EXCEPTION 'first save lost' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3b: 草稿内容变了版本号必须恰好加一：后到的保存被拒，不会覆盖';
END $$;

-- ---------- 4. 页面状态 ----------
UPDATE page SET status = 'READY' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN  -- 商户角色不能标成已发布
    UPDATE page SET status = 'PUBLISHED' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
    RAISE EXCEPTION 'merchant published a page' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO page (tenant_id, site_id, route, page_type, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/x5','CUSTOM','PUBLISHED');
    RAISE EXCEPTION 'merchant inserted a published page' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE page SET status = 'LIVE' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown page status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 4a: 页面状态取 pageMachine 的值；商户角色不能标成已发布';
END $$;
RESET ROLE;
SET ROLE app_platform;
UPDATE page SET status = 'PUBLISHED' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
RESET ROLE;
SET ROLE app_user;
UPDATE page SET status = 'DRAFT' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
DO $$ BEGIN RAISE NOTICE 'ok 4b: 发布流程（平台角色）标成已发布；商户再改回到草稿'; END $$;

-- ---------- 5. 页面版本 ----------
INSERT INTO page_version (id, tenant_id, page_id, version, data, author_type, author_id, locked_block_ids) VALUES
 ('aaaaaaaa-6666-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001',1,
  '{"schemaVersion":1,"locales":{"en":{"root":{"props":{"title":"Welcome"}},"content":[]}}}','USER','aaaaaaaa-1111-0000-0000-000000000001', ARRAY['hero-1','Specs_2']),
 ('aaaaaaaa-6666-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001',2,
  '{"schemaVersion":1,"locales":{}}','AI', NULL, '{}');
DO $$
DECLARE n int;
BEGIN
  BEGIN  -- 保存后不可改：商户没有改的权限
    UPDATE page_version SET locked_block_ids = '{}' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
    RAISE EXCEPTION 'merchant updated a page version' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 也不能删
    DELETE FROM page_version WHERE id = 'aaaaaaaa-6666-0000-0000-000000000001';
    RAISE EXCEPTION 'merchant deleted a page version' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 同一页面同一版本号只有一行
    INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001',1,'{"schemaVersion":1,"locales":{}}','USER','aaaaaaaa-1111-0000-0000-000000000001');
    RAISE EXCEPTION 'duplicate page version' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 不能替别人署名
    INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001',3,'{"schemaVersion":1,"locales":{}}','USER','aaaaaaaa-1111-0000-0000-000000000003');
    RAISE EXCEPTION 'version signed as someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- USER 版本必须有作者
    INSERT INTO page_version (tenant_id, page_id, version, data, author_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001',3,'{"schemaVersion":1,"locales":{}}','USER');
    RAISE EXCEPTION 'USER version without author' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 不认识的作者类型
    INSERT INTO page_version (tenant_id, page_id, version, data, author_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001',3,'{"schemaVersion":1,"locales":{}}','OWNER');
    RAISE EXCEPTION 'unknown author type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 锁定区块：重复
    INSERT INTO page_version (tenant_id, page_id, version, data, author_type, locked_block_ids)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001',3,'{"schemaVersion":1,"locales":{}}','SYSTEM', ARRAY['a','a']);
    RAISE EXCEPTION 'duplicate locked block' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 锁定区块：编号写法不对
    INSERT INTO page_version (tenant_id, page_id, version, data, author_type, locked_block_ids)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001',3,'{"schemaVersion":1,"locales":{}}','SYSTEM', ARRAY['a,b']);
    RAISE EXCEPTION 'malformed locked block id' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 锁定区块：空元素
    INSERT INTO page_version (tenant_id, page_id, version, data, author_type, locked_block_ids)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001',3,'{"schemaVersion":1,"locales":{}}','SYSTEM', ARRAY['a', NULL]);
    RAISE EXCEPTION 'null locked block id' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 文档骨架同样要对
    INSERT INTO page_version (tenant_id, page_id, version, data, author_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001',3,'{"locales":{}}','SYSTEM');
    RAISE EXCEPTION 'version document without schemaVersion' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  SELECT count(*) INTO n FROM page_version WHERE page_id = 'aaaaaaaa-5555-0000-0000-000000000001';
  IF n <> 2 THEN RAISE EXCEPTION 'page versions count wrong: %', n USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5a: 页面版本：商户能存新版本，不能改、不能删、不能替别人署名；锁定区块与文档的写法受约束';
END $$;
RESET ROLE;
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN  -- 平台角色同样改不了（没有改的权限）
    UPDATE page_version SET author_type = 'SYSTEM' WHERE id = 'aaaaaaaa-6666-0000-0000-000000000002';
    RAISE EXCEPTION 'platform updated a page version' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5b: 平台角色也改不了页面版本';
END $$;
RESET ROLE;
-- 权限之外还有触发器兜底：哪个角色有了改的权限也改不了
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'page_version'::regclass AND tgname = 'page_version_immutable' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'page_version immutability trigger missing' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5c: 页面版本挂着拦截 UPDATE 的触发器';
END $$;

-- ---------- 6. 编辑锁 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
-- 老板给首页拿锁
INSERT INTO edit_lock (tenant_id, page_id, holder_user_id, expires_at)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001', now() + interval '2 minutes');
DO $$ BEGIN
  BEGIN  -- 不能替别人拿锁
    INSERT INTO edit_lock (tenant_id, page_id, holder_user_id, expires_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000003','aaaaaaaa-1111-0000-0000-000000000003', now() + interval '2 minutes');
    RAISE EXCEPTION 'lock taken on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 过期时刻必须晚于拿锁时刻
    INSERT INTO edit_lock (tenant_id, page_id, holder_user_id, acquired_at, expires_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000003','aaaaaaaa-1111-0000-0000-000000000001', now(), now());
    RAISE EXCEPTION 'empty lock accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 持锁人自己可以改页面、续期
  UPDATE page SET route = '/' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
  UPDATE edit_lock SET expires_at = now() + interval '3 minutes' WHERE page_id = 'aaaaaaaa-5555-0000-0000-000000000001';
  RAISE NOTICE 'ok 6a: 只能给自己拿锁；持锁人能改页面、能续期';
END $$;

-- 换成管理员：只读
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000003';
DO $$
DECLARE n int;
BEGIN
  IF (SELECT holder_user_id FROM edit_lock WHERE page_id = 'aaaaaaaa-5555-0000-0000-000000000001') <> 'aaaaaaaa-1111-0000-0000-000000000001' THEN
    RAISE EXCEPTION 'others cannot see who holds the lock' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 同一页面只能有一把锁
    INSERT INTO edit_lock (tenant_id, page_id, holder_user_id, expires_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003', now() + interval '2 minutes');
    RAISE EXCEPTION 'second lock on a page' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  -- 抢不走、删不掉别人未过期的锁
  UPDATE edit_lock SET holder_user_id = 'aaaaaaaa-1111-0000-0000-000000000003' WHERE page_id = 'aaaaaaaa-5555-0000-0000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'live lock stolen' USING ERRCODE='T0001'; END IF;
  DELETE FROM edit_lock WHERE page_id = 'aaaaaaaa-5555-0000-0000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'live lock released by someone else' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 别人持锁时改不了这个页面
    UPDATE page SET status = 'READY' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
    RAISE EXCEPTION 'edited a page locked by someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN lock_not_available THEN NULL;
  END;
  BEGIN  -- 也删不了
    DELETE FROM page WHERE id = 'aaaaaaaa-5555-0000-0000-000000000001';
    RAISE EXCEPTION 'deleted a page locked by someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN lock_not_available THEN NULL;
  END;
  -- 没被锁的页面照常能改
  UPDATE page SET status = 'READY' WHERE id = 'aaaaaaaa-5555-0000-0000-000000000003';
  RAISE NOTICE 'ok 6b: 别人持锁时只读：看得到谁在编辑，抢不走、删不掉锁，改不了页面';
END $$;

-- 管理员在“关于我们”上有一把已经过期的锁；老板可以接手
INSERT INTO edit_lock (tenant_id, page_id, holder_user_id, acquired_at, expires_at)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000003','aaaaaaaa-1111-0000-0000-000000000003', now() - interval '1 hour', now() - interval '30 minutes');
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO edit_lock (tenant_id, page_id, holder_user_id, expires_at)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000003','aaaaaaaa-1111-0000-0000-000000000001', now() + interval '2 minutes')
ON CONFLICT (page_id) DO UPDATE SET holder_user_id = EXCLUDED.holder_user_id, acquired_at = now(), expires_at = EXCLUDED.expires_at
WHERE edit_lock.expires_at <= now();
DO $$ BEGIN
  IF (SELECT holder_user_id FROM edit_lock WHERE page_id = 'aaaaaaaa-5555-0000-0000-000000000003') <> 'aaaaaaaa-1111-0000-0000-000000000001' THEN
    RAISE EXCEPTION 'expired lock not taken over' USING ERRCODE='T0001'; END IF;
  -- 持锁人释放
  DELETE FROM edit_lock WHERE page_id = 'aaaaaaaa-5555-0000-0000-000000000003';
  IF EXISTS (SELECT 1 FROM edit_lock WHERE page_id = 'aaaaaaaa-5555-0000-0000-000000000003') THEN
    RAISE EXCEPTION 'holder cannot release lock' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 持锁人必须是本租户成员（B 老板不是）
    INSERT INTO edit_lock (tenant_id, page_id, holder_user_id, expires_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000003','bbbbbbbb-1111-0000-0000-000000000002', now() + interval '2 minutes');
    RAISE EXCEPTION 'non-member holds a lock' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege OR foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 6c: 过期的锁可以接手；持锁人能释放；持锁人必须是本租户成员';
END $$;

-- ---------- 7. 站内跳转 ----------
INSERT INTO redirect (tenant_id, site_id, from_path, to_path, source, page_id, created_by) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/about','/about-us','ROUTE_CHANGE','aaaaaaaa-5555-0000-0000-000000000003','aaaaaaaa-1111-0000-0000-000000000001'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/products.php?id=3','/products/pump-a','IMPORT', NULL, NULL);
DO $$ BEGIN
  BEGIN  -- 开放跳转：//evil.com 会被浏览器当成别的网站
    INSERT INTO redirect (tenant_id, site_id, from_path, to_path, source)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/go','//evil.example','MANUAL');
    RAISE EXCEPTION 'protocol-relative redirect accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO redirect (tenant_id, site_id, from_path, to_path, source)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/go','/\evil.example','MANUAL');
    RAISE EXCEPTION 'backslash redirect accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO redirect (tenant_id, site_id, from_path, to_path, source)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/go','https://evil.example/','MANUAL');
    RAISE EXCEPTION 'absolute URL redirect accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 指向自己
    INSERT INTO redirect (tenant_id, site_id, from_path, to_path, source)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/loop','/loop','MANUAL');
    RAISE EXCEPTION 'self redirect accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 同一来源路径只有一条
    INSERT INTO redirect (tenant_id, site_id, from_path, to_path, source)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/about','/','MANUAL');
    RAISE EXCEPTION 'duplicate redirect source' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 不认识的来源
    INSERT INTO redirect (tenant_id, site_id, from_path, to_path, source)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/old','/','AUTO');
    RAISE EXCEPTION 'unknown redirect source' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不能指向别的租户的页面
    INSERT INTO redirect (tenant_id, site_id, from_path, to_path, source, page_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-3333-0000-0000-000000000001','/b','/','MANUAL','bbbbbbbb-5555-0000-0000-000000000001');
    RAISE EXCEPTION 'redirect to another tenant page' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 7a: 跳转只能指向站内路径、不能指向自己、来源路径唯一、不能引用别的租户的页面';
END $$;

-- 删掉目标页面：跳转保留，页面引用置空；页面的版本与锁随之删除
INSERT INTO edit_lock (tenant_id, page_id, holder_user_id, expires_at)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-5555-0000-0000-000000000003','aaaaaaaa-1111-0000-0000-000000000001', now() + interval '2 minutes');
DELETE FROM page WHERE id = 'aaaaaaaa-5555-0000-0000-000000000003';
DO $$ BEGIN
  IF (SELECT page_id FROM redirect WHERE from_path = '/about') IS NOT NULL THEN
    RAISE EXCEPTION 'redirect page_id not cleared' USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM edit_lock WHERE page_id = 'aaaaaaaa-5555-0000-0000-000000000003') THEN
    RAISE EXCEPTION 'lock survived page deletion' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 7b: 删页面时跳转保留、页面引用置空，编辑锁随之删除';
END $$;

-- ---------- 8. 跨租户读写 ----------
DO $$
DECLARE n int;
BEGIN
  IF EXISTS (SELECT 1 FROM page WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'cross-tenant page read' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 往别的租户的站点里建页面
    INSERT INTO page (tenant_id, site_id, route, page_type)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-3333-0000-0000-000000000002','/about','ABOUT');
    RAISE EXCEPTION 'cross-tenant page insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 本租户的行挂到别的租户的站点上
    INSERT INTO page (tenant_id, site_id, route, page_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-3333-0000-0000-000000000002','/about','ABOUT');
    RAISE EXCEPTION 'page attached to another tenant site' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 给别的租户的页面存版本
    INSERT INTO page_version (tenant_id, page_id, version, data, author_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-5555-0000-0000-000000000001',1,'{"schemaVersion":1,"locales":{}}','SYSTEM');
    RAISE EXCEPTION 'version for another tenant page' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 锁别的租户的页面
    INSERT INTO edit_lock (tenant_id, page_id, holder_user_id, expires_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-5555-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001', now() + interval '1 minute');
    RAISE EXCEPTION 'lock on another tenant page' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  UPDATE page SET status = 'READY' WHERE id = 'bbbbbbbb-5555-0000-0000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'cross-tenant page update' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 8: 别的租户的页面读不到、改不了，不能往别的租户的站点、页面上挂页面、版本、锁';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
