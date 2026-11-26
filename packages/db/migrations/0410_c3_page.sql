-- =====================================================================
-- 0410_c3_page.sql · 页面与页面版本（C1、C3、C5）、编辑锁（C3-07）、站内 301 跳转（C3-10、C9-01）
-- 依据：方案 §6“修改 site_spec_version：拆成 page 与 page_version，每页保存各语言的 Puck 数据”
--       “新增 edit_lock、redirect”；C1-01、C2-11、C3-06、C3-07、C3-08、C3-10、C5-01、C9-01。
--
--   * page：路由、类型、状态、当前草稿（C3 卡片里的 page.draft_data；C5 卡片里的 page.locale_data
--     就是草稿文档里的 locales 一项，不另建列）。draft_version 是乐观并发用的版本号：
--     内容变了版本号必须恰好加一，两个人基于同一版各自保存时，后到的被拒而不是覆盖（C3-06）。
--   * page_version：每次保存一行，存整份文档（各语言一份数据）、作者类型、锁定的区块。保存后不可改；
--     随页面、租户级联删除，所以不按“只增不改”登记（那类表对租户是限制删除）。
--   * edit_lock：一页同时只有一把锁；只有持锁人能续期、释放，过期之后谁都能接手。
--     别人持有未过期的锁时，商户角色改不了、删不了这个页面（页面上的触发器核对）。
--   * redirect：站内 301。路径一律是买家浏览器请求的完整路径（含语言前缀），目标只能是站内路径。
-- 取值来源（逐字一致）：
--   page.page_type、page_singleton_type   packages/sitespec/src/page.ts           PAGE_TYPES、SINGLETON_PAGE_TYPES
--   page.status                          packages/core/src/state-machines.ts     pageMachine
--   page_version.author_type             packages/core/src/events.ts             page.changed 事件的 author
--   文档里的语言键                        packages/core/src/locale.ts             SITE_LOCALES
-- =====================================================================

-- ---------- 约束用的纯函数 ----------
-- 与 packages/sitespec/src/page.ts 的 isValidRoute 一致：路由相对于语言根目录；首页且只有首页是 /；
-- 每段是小写字母数字加连字符或 :slug；不以 / 结尾、不超过 200 字符；不占保留前缀；第一段不和语言前缀撞；
-- 模板页（分类、产品、文章）恰好一个 :slug 且在最后，其余页面没有 :slug。
CREATE FUNCTION c_page_route_ok(route text, page_type text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN route = '/' THEN page_type = 'HOME'
    WHEN page_type = 'HOME' THEN false
    WHEN char_length(route) > 200 THEN false
    WHEN route !~ '^(/([a-z0-9]+(-[a-z0-9]+)*|:slug))+$' THEN false
    -- 保留前缀 /_api、/_assets、/_next 含下划线，上面那条已经拦下；/cdn-cgi 要单独拦
    WHEN route = '/cdn-cgi' OR route LIKE '/cdn-cgi/%' THEN false
    WHEN split_part(route, '/', 2) IN ('en', 'zh-cn', 'zh-tw', 'es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id', 'ms', 'th', 'ko') THEN false
    WHEN page_type IN ('CATEGORY', 'PRODUCT', 'ARTICLE') THEN route ~ '^(/[a-z0-9]+(-[a-z0-9]+)*)*/:slug$'
    ELSE strpos(route, ':slug') = 0
  END
$$;
COMMENT ON FUNCTION c_page_route_ok(text, text) IS 'C 域约束用：页面路由合法，规则与 packages/sitespec 的 isValidRoute 一致';

-- 页面文档（pageDocumentSchema）的骨架：只有 schemaVersion 与 locales 两个键，结构版本是 1，语言键在给定清单里。
-- 每种语言里的区块结构由程序校验。
CREATE FUNCTION c_page_document_ok(doc jsonb, locales text[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(
    c_jsonb_keys_within(doc, ARRAY['schemaVersion', 'locales'])
    AND doc -> 'schemaVersion' = '1'::jsonb
    AND c_jsonb_keys_within(doc -> 'locales', locales),
  false)
$$;
COMMENT ON FUNCTION c_page_document_ok(jsonb, text[]) IS 'C 域约束用：页面文档的骨架（结构版本、语言键）';

-- 区块编号的清单：不重复、没有空元素，每个编号都符合 componentSchema 的 id 写法
CREATE FUNCTION c_block_ids_ok(ids text[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT c_text_array_distinct(ids)
     AND NOT EXISTS (SELECT 1 FROM unnest(ids) AS x WHERE x IS NULL OR x !~ '^[A-Za-z0-9_-]{1,80}$')
$$;
COMMENT ON FUNCTION c_block_ids_ok(text[]) IS 'C 域约束用：区块编号清单合法';

-- ---------- page ----------
CREATE TABLE page (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  site_id       uuid NOT NULL,
  route         text NOT NULL,
  page_type     text NOT NULL CHECK (page_type IN ('HOME', 'CATEGORY', 'PRODUCT', 'ABOUT', 'FACTORY', 'OEM', 'DOWNLOADS',
                                                   'CONTACT', 'FAQ', 'ARTICLE_LIST', 'ARTICLE', 'PRIVACY', 'TERMS', 'LEGAL',
                                                   'NOT_FOUND', 'CUSTOM')),
  status        text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'READY', 'PUBLISHED')),
  draft_data    jsonb NOT NULL DEFAULT '{"schemaVersion": 1, "locales": {}}',
  draft_version int  NOT NULL DEFAULT 0 CHECK (draft_version >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (site_id, route),
  FOREIGN KEY (tenant_id, site_id) REFERENCES site (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT page_route_check CHECK (c_page_route_ok(route, page_type)),
  CONSTRAINT page_draft_document_check
    CHECK (c_page_document_ok(draft_data, ARRAY['en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id', 'ms', 'th', 'ko']::text[]))
);
-- 一个站点只能有一个的页面（SINGLETON_PAGE_TYPES：除 LEGAL、CUSTOM 以外的类型）
CREATE UNIQUE INDEX page_singleton_type ON page (site_id, page_type)
  WHERE page_type IN ('HOME', 'CATEGORY', 'PRODUCT', 'ABOUT', 'FACTORY', 'OEM', 'DOWNLOADS', 'CONTACT', 'FAQ',
                      'ARTICLE_LIST', 'ARTICLE', 'PRIVACY', 'TERMS', 'NOT_FOUND');
SELECT app_secure_tenant_table('page');

CREATE FUNCTION trg_page_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- C3-07：别人持有未过期的编辑锁时，商户角色改不了、删不了这个页面（其他人只读）
  IF TG_OP IN ('UPDATE', 'DELETE') AND current_user = 'app_user' AND EXISTS (
       SELECT 1 FROM edit_lock l
       WHERE l.page_id = OLD.id AND l.expires_at > now() AND l.holder_user_id IS DISTINCT FROM app_user_id()) THEN
    RAISE EXCEPTION '页面正被别人编辑，当前只读' USING ERRCODE = '55P03';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  -- pageMachine：READY → PUBLISHED 只由发布流程（平台角色）推动，商户角色不能自己标成已发布
  IF current_user = 'app_user' AND NEW.status = 'PUBLISHED' AND (TG_OP = 'INSERT' OR OLD.status <> 'PUBLISHED') THEN
    RAISE EXCEPTION '页面只能由发布流程标为已发布' USING ERRCODE = '42501';
  END IF;
  -- C3-06：草稿内容或版本号变了，版本号必须恰好加一
  IF TG_OP = 'UPDATE' AND (NEW.draft_data IS DISTINCT FROM OLD.draft_data OR NEW.draft_version <> OLD.draft_version)
     AND NEW.draft_version <> OLD.draft_version + 1 THEN
    RAISE EXCEPTION '页面草稿版本冲突：库里是第 % 版，这次写入的是第 % 版（应为第 % 版）',
      OLD.draft_version, NEW.draft_version, OLD.draft_version + 1 USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER page_guard BEFORE INSERT OR UPDATE OR DELETE ON page
  FOR EACH ROW EXECUTE FUNCTION trg_page_guard();
CREATE TRIGGER page_touch_updated_at BEFORE UPDATE ON page
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE page IS 'C1-01 页面：路由、类型、状态与当前草稿。每次保存另存一行 page_version；上线的是发布清单（release_page）里冻结的那一版';
COMMENT ON COLUMN page.route IS 'C1-01 路由，相对于语言根目录（/、/about、/products/:slug），语言前缀由渲染器加；同一站点内不重复';
COMMENT ON COLUMN page.page_type IS 'C2-04 页面类型，取值与 packages/sitespec 的 PAGE_TYPES 一致；首页、联系、隐私等每站只能一个';
COMMENT ON COLUMN page.status IS 'pageMachine：DRAFT 草稿 ⇄ READY 待发布 → PUBLISHED 已发布；已发布再改回到草稿。标成已发布只由发布流程做';
COMMENT ON COLUMN page.draft_data IS 'C3 当前草稿：整份页面文档（pageDocumentSchema），locales 下每种语言一份 Puck 数据（即 C5 卡片说的 page.locale_data）';
COMMENT ON COLUMN page.draft_version IS 'C3-06 草稿版本号：每次保存加一并另存 page_version；写入时带上读到的号，对不上就提示冲突而不是覆盖。0 表示还没保存过';

-- ---------- page_version ----------
CREATE TABLE page_version (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  page_id          uuid NOT NULL,
  version          int  NOT NULL CHECK (version > 0),
  data             jsonb NOT NULL,
  author_type      text NOT NULL CHECK (author_type IN ('AI', 'USER', 'SYSTEM')),
  author_id        uuid REFERENCES user_account(id),
  locked_block_ids text[] NOT NULL DEFAULT '{}' CHECK (c_block_ids_ok(locked_block_ids)),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, page_id, id),
  UNIQUE (page_id, version),
  FOREIGN KEY (tenant_id, page_id) REFERENCES page (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT page_version_document_check
    CHECK (c_page_document_ok(data, ARRAY['en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id', 'ms', 'th', 'ko']::text[])),
  CHECK (author_type <> 'USER' OR author_id IS NOT NULL)
);
CREATE INDEX page_version_history ON page_version (tenant_id, page_id, version DESC);
-- 商户可以读、可以存新版本，不能改、不能删；平台也不能改（保留期清理要删除，所以平台保留删除权）
SELECT app_secure_tenant_table('page_version', 'SELECT, INSERT');
REVOKE UPDATE ON page_version FROM app_platform;
CREATE TRIGGER page_version_immutable BEFORE UPDATE ON page_version
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();

-- 商户角色不能替别人署名：作者类型是 USER 时，作者必须是当前用户
CREATE FUNCTION trg_page_version_author() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'app_user' AND NEW.author_type = 'USER' AND NEW.author_id IS DISTINCT FROM app_user_id() THEN
    RAISE EXCEPTION '页面版本的作者必须是当前用户' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER page_version_author BEFORE INSERT ON page_version
  FOR EACH ROW EXECUTE FUNCTION trg_page_version_author();

COMMENT ON TABLE page_version IS 'C3-08 页面版本：每次保存一行，存整份文档（各语言一份数据）、作者类型、锁定的区块。保存后不可修改（触发器拦一切 UPDATE），恢复旧版本就是另存一个新版本；随页面、租户级联删除';
COMMENT ON COLUMN page_version.version IS '同一页面内从 1 起递增，与保存时 page.draft_version 的新值相同';
COMMENT ON COLUMN page_version.data IS '整份页面文档（pageDocumentSchema）：{ schemaVersion: 1, locales: { en: {root, content}, … } }';
COMMENT ON COLUMN page_version.author_type IS '作者类型 AI、USER、SYSTEM，与 page.changed 事件的 author 一致';
COMMENT ON COLUMN page_version.author_id IS '作者账号；USER 必填且必须是当前用户，AI 版本可记下点“应用”的人';
COMMENT ON COLUMN page_version.locked_block_ids IS 'C2-11 锁定的区块编号：商户手改过的区块默认锁定，局部重新生成和对话改站都不许覆盖';

-- ---------- edit_lock ----------
CREATE TABLE edit_lock (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  page_id        uuid NOT NULL,
  holder_user_id uuid NOT NULL,
  acquired_at    timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (page_id),
  FOREIGN KEY (tenant_id, page_id) REFERENCES page (tenant_id, id) ON DELETE CASCADE,
  -- 持锁人必须是本租户的成员；成员被移除时锁随之消失
  FOREIGN KEY (tenant_id, holder_user_id) REFERENCES membership (tenant_id, user_id) ON DELETE CASCADE,
  CHECK (expires_at > acquired_at)
);
SELECT app_secure_tenant_table('edit_lock');
-- 只能给自己拿锁；只有持锁人能续期、释放；锁过期之后谁都能接手（INSERT … ON CONFLICT (page_id) DO UPDATE … WHERE 已过期）
CREATE POLICY lock_holder_insert ON edit_lock AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (holder_user_id = app_user_id());
CREATE POLICY lock_holder_update ON edit_lock AS RESTRICTIVE FOR UPDATE TO app_user
  USING (holder_user_id = app_user_id() OR expires_at <= now())
  WITH CHECK (holder_user_id = app_user_id());
CREATE POLICY lock_holder_delete ON edit_lock AS RESTRICTIVE FOR DELETE TO app_user
  USING (holder_user_id = app_user_id() OR expires_at <= now());

COMMENT ON TABLE edit_lock IS 'C3-07 编辑锁：同一页面同一时间只允许一人编辑，其他人只读并看到是谁在编辑。靠心跳续期，过期即失效';
COMMENT ON COLUMN edit_lock.holder_user_id IS '持锁人，必须是本租户成员';
COMMENT ON COLUMN edit_lock.expires_at IS '过期时刻；持锁人心跳续期，过期之后别人可以接手';

-- ---------- redirect ----------
CREATE TABLE redirect (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  site_id    uuid NOT NULL,
  from_path  text NOT NULL,
  to_path    text NOT NULL,
  source     text NOT NULL CHECK (source IN ('ROUTE_CHANGE', 'MANUAL', 'IMPORT')),
  page_id    uuid,
  created_by uuid REFERENCES user_account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (site_id, from_path),
  FOREIGN KEY (tenant_id, site_id) REFERENCES site (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, page_id) REFERENCES page (tenant_id, id) ON DELETE SET NULL (page_id),
  -- 都是站内的绝对路径：以 / 开头，第二个字符不能是 / 或 \（否则 //evil.com 会被浏览器当成别的网站，成了开放跳转），不含空白
  CONSTRAINT redirect_from_path_check CHECK (char_length(from_path) <= 2000 AND from_path ~ '^/([^/\\[:space:]][^\\[:space:]]*)?$'),
  CONSTRAINT redirect_to_path_check CHECK (char_length(to_path) <= 2000 AND to_path ~ '^/([^/\\[:space:]][^\\[:space:]]*)?$'),
  CHECK (from_path <> to_path)
);
SELECT app_secure_tenant_table('redirect');
CREATE TRIGGER redirect_touch_updated_at BEFORE UPDATE ON redirect
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE redirect IS 'C3-10、C9-01、C7-03 站内 301 跳转：改路由时自动加，商户可手工管理，旧站导入的旧地址也在这里。一律 301；随发布写进版本，由边缘按完整路径匹配';
COMMENT ON COLUMN redirect.from_path IS '买家浏览器请求的完整路径（含语言前缀，可带查询串）；同一站点内不重复';
COMMENT ON COLUMN redirect.to_path IS '跳转目标：只能是站内的绝对路径，不能指向别的网站';
COMMENT ON COLUMN redirect.source IS 'ROUTE_CHANGE 改路由自动生成（C3-10）；MANUAL 商户手工添加（C9-01）；IMPORT 旧站导入的旧地址（C7-03）';
COMMENT ON COLUMN redirect.page_id IS '目标页面；页面删除时置空，跳转本身保留';

-- ---------- 登记 ----------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('page', 'TENANT', 'C1', false, false, '页面：路由、类型、状态、当前草稿；标成已发布只由平台做'),
  ('page_version', 'TENANT', 'C3', false, false, '保存后不可改（触发器拦 UPDATE），随页面与租户级联删除，故不按只增不改登记'),
  ('edit_lock', 'TENANT', 'C3', false, false, '一页一把锁；持锁人才能续期与释放（限制性策略）'),
  ('redirect', 'TENANT', 'C3', false, false, '站内 301，目标只能是站内路径');
