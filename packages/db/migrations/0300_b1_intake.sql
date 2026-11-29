-- =====================================================================
-- 0300_b1_intake.sql · B1 资料进件与解析（以及 B 域各迁移共用的几个小函数）
-- 模块卡“数据”：source_file、parse_job、parsed_block、asset、fact（候选状态）；方案 §6“修改 source_file：加数据级别”
-- “新增 import_source、import_job：导入器”。
--
--   * 共用函数
--       b_drop_check            按定义里的关键字找到并删掉恰好一条 CHECK 约束（约束名从系统表里查，不靠猜）
--       b_drop_fk               删掉恰好一条“A 表 → B 表”的外键，供改 ON DELETE 行为用
--       b_locale_map_ok         多语言文本表 {"zh-CN": "…", "en": "…"} 的形状检查
--       b_member_has_role       某人是否是某租户（未停用的）成员、角色是否在给定范围内
--       b_require_session_user  触发器：商户角色写“确认人 / 声明人”这类列时，值只能是当前登录的那个人
--   * source_file  加数据级别（默认 INTERNAL，B1-11）、文件分类（B1-05）、安全处理结果（B1-03）、
--                  压缩包与解压出的文件（B1-01）、产生它的导入任务（B1-15）；处理状态加“部分失败”（B1-12）。
--                  价格表、成本、客户名单、合同不能标为公开；改标为公开要有人再确认一次（B1-11）。
--   * import_source 五类导入来源（B1-15、A3-16）。没有所有权声明就建不了（A3-16“导入前要声明所有权”）。
--   * import_job   一次导入的执行记录：幂等键唯一；旧网站最多抓 200 页（A3-05）由数据库约束保证。
--   * parse_job    一个文件的一次解析尝试（可重试，B1-12）；表格的“表头 → 属性”对应关系由商户确认（B1-09）。
--   * parsed_block 版面解析的结果块（B1-06），带页码、区域、表格行号（B1-15“出处记到文件里的行”）、
--                  文字识别置信度（B1-07）、可疑指令标记（B1-14）。写入后不改。
-- 三张任务表的状态取值一致：PENDING 排队、PROCESSING 解析中、DONE 完成、PARTIAL 部分失败、FAILED 失败（B1-12），
-- 与 packages/core 的十二个状态机无关。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. 本域共用的小函数
-- ---------------------------------------------------------------------

-- 按定义里的关键字删掉恰好一条 CHECK 约束。基线里的约束大多没写名字，自动生成的名字不可靠，按定义找。
CREATE FUNCTION b_drop_check(tbl regclass, must_contain text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  r record;
  n int := 0;
BEGIN
  FOR r IN
    SELECT con.conname, pg_get_constraintdef(con.oid) AS def
    FROM pg_constraint con
    WHERE con.conrelid = tbl AND con.contype = 'c'
  LOOP
    IF (SELECT bool_and(strpos(r.def, s) > 0) FROM unnest(must_contain) AS s) THEN
      EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', tbl, r.conname);
      n := n + 1;
    END IF;
  END LOOP;
  IF n <> 1 THEN
    RAISE EXCEPTION '表 % 上定义里同时含有 % 的 CHECK 约束应当恰好一条，实际找到 % 条', tbl, must_contain, n;
  END IF;
END $$;

-- 删掉恰好一条从 tbl 指向 ref 的外键（改 ON DELETE 行为时先删后加）
CREATE FUNCTION b_drop_fk(tbl regclass, ref regclass) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  c text;
  n int := 0;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = tbl AND con.confrelid = ref AND con.contype = 'f'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', tbl, c);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN
    RAISE EXCEPTION '从 % 指向 % 的外键应当恰好一条，实际找到 % 条', tbl, ref, n;
  END IF;
END $$;

-- 这两个只给迁移用
REVOKE ALL ON FUNCTION b_drop_check(regclass, text[]), b_drop_fk(regclass, regclass) FROM PUBLIC;

-- 多语言文本表：对象；键只能是给定的语言代码；值是非空字符串。空对象算合格（“还没填”由业务层判断）。
CREATE FUNCTION b_locale_map_ok(m jsonb, allowed text[]) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF m IS NULL THEN
    RETURN true;
  END IF;
  IF jsonb_typeof(m) <> 'object' THEN
    RETURN false;
  END IF;
  RETURN NOT EXISTS (
    SELECT 1 FROM jsonb_each(m) AS e
    WHERE NOT (e.key = ANY (allowed)) OR jsonb_typeof(e.value) <> 'string' OR btrim(e.value #>> '{}') = ''
  );
END $$;

-- 是否是该租户未停用的成员；p_roles 为空表示不限角色。
-- A 域（0110）给 membership 加了 status 列；本段单独验证时那一列还不存在，所以经 to_jsonb 读，缺了按 ACTIVE。
CREATE FUNCTION b_member_has_role(p_tenant uuid, p_user uuid, p_perms text[]) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT p_user IS NOT NULL AND p_user = app_user_id()
     AND EXISTS (SELECT 1 FROM membership m
                  WHERE m.tenant_id = p_tenant AND m.user_id = p_user AND m.status = 'ACTIVE')
     AND (p_perms IS NULL OR EXISTS (
           SELECT 1 FROM unnest(p_perms) AS r(perm)
            WHERE app_member_can(p_tenant, r.perm)))
$$;

-- “谁确认的 / 谁声明的”必须是登录的那个人本人。
-- 商户角色（app_user）写入或改动参数里列出的列时，新值只能是 app_user_id()，并且他是这一行所属租户的成员。
-- 工作流和模型在商户角色下没有登录用户（app.user_id 为空），因此写不进这些列——“模型提方案，人做确认”在库里落地。
-- 运营角色（跨租户的数据修复，业务层逐次审计）与库所有者不受这条限制。
-- 用法：CREATE TRIGGER … BEFORE INSERT OR UPDATE ON 表 FOR EACH ROW EXECUTE FUNCTION b_require_session_user('confirmed_by', …);
CREATE FUNCTION b_require_session_user() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  col   text;
  new_v text;
  old_v text;
BEGIN
  -- 参数里的列名写错了就不是“没检查”，而是直接报错
  FOREACH col IN ARRAY TG_ARGV LOOP
    IF NOT (to_jsonb(NEW) ? col) THEN
      RAISE EXCEPTION 'b_require_session_user：表 % 没有列 %', TG_TABLE_NAME, col;
    END IF;
  END LOOP;
  IF current_user <> 'app_user' THEN
    RETURN NEW;
  END IF;
  FOREACH col IN ARRAY TG_ARGV LOOP
    new_v := to_jsonb(NEW) ->> col;
    old_v := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ->> col END;
    IF new_v IS NOT NULL AND new_v IS DISTINCT FROM old_v THEN
      IF app_is_program_session() OR new_v <> app_user_id()::text THEN
        RAISE EXCEPTION '%.% 只能填当前登录的用户本人', TG_TABLE_NAME, col USING ERRCODE = '42501';
      END IF;
      IF NOT b_member_has_role(NEW.tenant_id, app_user_id(), NULL) THEN
        RAISE EXCEPTION '%.%：当前用户不是这个租户的成员', TG_TABLE_NAME, col USING ERRCODE = '42501';
      END IF;
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------
-- 1. source_file
-- ---------------------------------------------------------------------
-- 1.1 文件类型加压缩包（B1-01）；处理状态加“部分失败”（B1-12）。新取值是旧取值的超集，不需要映射数据。
SELECT b_drop_check('source_file', ARRAY['kind', 'WEBPAGE']);
ALTER TABLE source_file ADD CONSTRAINT source_file_kind_check
  CHECK (kind IN ('PDF', 'IMAGE', 'SPREADSHEET', 'DOCUMENT', 'WEBPAGE', 'VIDEO', 'ARCHIVE', 'OTHER'));
SELECT b_drop_check('source_file', ARRAY['parse_status', 'PROCESSING']);
ALTER TABLE source_file ADD CONSTRAINT source_file_parse_status_check
  CHECK (parse_status IN ('PENDING', 'PROCESSING', 'DONE', 'PARTIAL', 'FAILED'));

-- 1.2 新列（都可空或带默认值，已有的写入方不受影响）
ALTER TABLE source_file
  ADD COLUMN data_level              text NOT NULL DEFAULT 'INTERNAL'
    CHECK (data_level IN ('PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED')),
  ADD COLUMN data_level_confirmed_by uuid REFERENCES user_account(id),
  ADD COLUMN data_level_confirmed_at timestamptz,
  ADD COLUMN category                text CHECK (category IN (
    'CATALOG', 'SPEC_SHEET', 'CERTIFICATE', 'TEST_REPORT', 'COMPANY_INTRO', 'PRICE_LIST', 'REGISTRATION',
    'COST_SHEET', 'CUSTOMER_LIST', 'CONTRACT',
    'PRODUCT_WHITE_BG', 'PRODUCT_SCENE', 'FACTORY_PHOTO', 'TRADE_SHOW_PHOTO', 'CERTIFICATE_PHOTO', 'OTHER')),
  ADD COLUMN scan_status             text NOT NULL DEFAULT 'PENDING' CHECK (scan_status IN ('PENDING', 'CLEAN', 'REJECTED')),
  ADD COLUMN scan_reason             text,
  ADD COLUMN parent_source_file_id   uuid,
  ADD COLUMN import_job_id           uuid,
  ADD COLUMN updated_at              timestamptz NOT NULL DEFAULT now();

ALTER TABLE source_file
  -- 价格表、成本、客户名单、合同固定不公开（B1-11）。比 INTERNAL 更严的级别（例如客户名单定为 PERSONAL）也允许
  ADD CONSTRAINT source_file_internal_categories_not_public
    CHECK (category NOT IN ('PRICE_LIST', 'COST_SHEET', 'CUSTOMER_LIST', 'CONTRACT') OR data_level <> 'PUBLIC'),
  ADD CONSTRAINT source_file_level_confirmed_pair
    CHECK ((data_level_confirmed_by IS NULL) = (data_level_confirmed_at IS NULL)),
  ADD CONSTRAINT source_file_rejected_has_reason
    CHECK (scan_status <> 'REJECTED' OR scan_reason IS NOT NULL),
  -- B1-02：文档单个不超过 50 MB，视频不超过 500 MB
  ADD CONSTRAINT source_file_size_limit
    CHECK (size_bytes <= CASE WHEN kind = 'VIDEO' THEN 524288000 ELSE 52428800 END),
  -- 网页快照必须记下网址（B1-15“出处记到网址”）
  ADD CONSTRAINT source_file_webpage_has_url
    CHECK (kind <> 'WEBPAGE' OR source_url IS NOT NULL),
  ADD CONSTRAINT source_file_parent_not_self
    CHECK (parent_source_file_id IS NULL OR parent_source_file_id <> id),
  ADD CONSTRAINT source_file_parent_fk FOREIGN KEY (tenant_id, parent_source_file_id)
    REFERENCES source_file (tenant_id, id) ON DELETE SET NULL (parent_source_file_id);

CREATE INDEX source_file_by_parent ON source_file (tenant_id, parent_source_file_id) WHERE parent_source_file_id IS NOT NULL;

COMMENT ON TABLE source_file IS 'B1 商户上传或导入的原始资料（一份文件一行，按内容哈希去重 B1-04）。数据级别在进件时定下，决定内容能送往哪些模型端点（B1-11、H1-22）。删除原件时，以它为出处的事实不随之删除，而是记下“出处已删除”（B1-13，见 0340）';
COMMENT ON COLUMN source_file.data_level IS 'B1-11 数据级别，取值与 packages/core 的 DATA_LEVELS 一致。在别处公开过的（旧网站、店铺页面、公开画册）标 PUBLIC，其余默认 INTERNAL';
COMMENT ON COLUMN source_file.data_level_confirmed_by IS 'B1-11 商户把文件改标为公开时的再确认人；商户角色下只能是当前登录用户本人';
COMMENT ON COLUMN source_file.data_level_confirmed_at IS 'B1-11 改标为公开的再确认时刻。从非公开改成 PUBLIC 的那次更新必须同时写这一列';
COMMENT ON COLUMN source_file.category IS 'B1-05 文件分类：产品目录、规格书、证书、检测报告、公司介绍、价格表、登记证明；B1-11 提到的成本、客户名单、合同；图片再分产品白底图、场景图、工厂图、展会图、证书照片。为空表示还没分类';
COMMENT ON COLUMN source_file.scan_status IS 'B1-03 安全处理的结论：PENDING 还没处理完；CLEAN 已通过（病毒扫描、去宏、图片重编码去定位、解压限制）；REJECTED 被拒（带宏、伪装扩展名、病毒等），原因写在 scan_reason，不再解析';
COMMENT ON COLUMN source_file.parent_source_file_id IS 'B1-01 从哪个压缩包里解压出来的；压缩包被删时置空，解压出的文件保留';
COMMENT ON COLUMN source_file.import_job_id IS 'B1-15 由哪次导入产生（旧网站与店铺页面的快照、导出表格、社媒素材）；导入任务被删时置空';
COMMENT ON COLUMN source_file.parse_status IS 'B1-12 处理状态的汇总，取最近一次解析尝试（parse_job）的状态：PENDING 排队、PROCESSING 解析中、DONE 完成、PARTIAL 部分失败、FAILED 失败';

-- 1.3 改标为公开要有人再确认一次（B1-11）：从非公开改成 PUBLIC 的这次更新必须同时写下新的再确认时刻；
--     再确认人在商户角色下只能是当前登录用户（下面的 b_require_session_user）。
CREATE FUNCTION trg_source_file_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.data_level = 'PUBLIC' AND OLD.data_level <> 'PUBLIC'
     AND (NEW.data_level_confirmed_at IS NULL OR NEW.data_level_confirmed_at IS NOT DISTINCT FROM OLD.data_level_confirmed_at) THEN
    RAISE EXCEPTION '把文件改标为公开需要再确认一次（同时写 data_level_confirmed_by 与 data_level_confirmed_at）' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER source_file_guard BEFORE UPDATE ON source_file
  FOR EACH ROW EXECUTE FUNCTION trg_source_file_guard();
CREATE TRIGGER source_file_session_user BEFORE INSERT OR UPDATE ON source_file
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('uploaded_by', 'data_level_confirmed_by');
CREATE TRIGGER source_file_touch BEFORE UPDATE ON source_file
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 2. import_source：五类导入来源（B1-15、A3-16、A3-18）
-- ---------------------------------------------------------------------
CREATE TABLE import_source (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  kind                  text NOT NULL CHECK (kind IN ('OLD_WEBSITE', 'MARKETPLACE_EXPORT', 'ALIBABA_STORE', 'AMAZON_STORE', 'SOCIAL_MEDIA')),
  label                 text,
  url                   text CHECK (url ~ '^https?://[^[:space:]]+$'),
  source_file_id        uuid,                       -- 导出的产品表，或社媒平台给的导出包
  social_account_id     uuid,                       -- 经接口只读拉取时连接的社媒账号（F1，0700 段的表；外键集成时加）
  ownership_declared_by uuid NOT NULL REFERENCES user_account(id),
  ownership_declared_at timestamptz NOT NULL DEFAULT now(),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, source_file_id) REFERENCES source_file (tenant_id, id) ON DELETE CASCADE,
  -- 每类来源要有的东西：网页类要网址；导出表要文件；社媒三种途径（接口、导出包、贴链接）至少一种
  CONSTRAINT import_source_shape CHECK (CASE kind
    WHEN 'OLD_WEBSITE'        THEN url IS NOT NULL
    WHEN 'ALIBABA_STORE'      THEN url IS NOT NULL
    WHEN 'AMAZON_STORE'       THEN url IS NOT NULL
    WHEN 'MARKETPLACE_EXPORT' THEN source_file_id IS NOT NULL
    WHEN 'SOCIAL_MEDIA'       THEN num_nonnulls(url, source_file_id, social_account_id) >= 1
  END)
);
-- 同一个网址只登记一次（向导里重复提交不会生成两个来源）
CREATE UNIQUE INDEX import_source_url_uq ON import_source (tenant_id, kind, url) WHERE url IS NOT NULL;
CREATE INDEX import_source_by_social_account ON import_source (tenant_id, social_account_id) WHERE social_account_id IS NOT NULL;
COMMENT ON TABLE import_source IS 'B1 导入来源（B1-15、A3-16）：旧网站、从阿里国际站与亚马逊后台导出的产品表、阿里国际站店铺公开页面、亚马逊店铺公开页面、社媒账号里已发布的内容。只导入商户自己的内容：没有所有权声明就建不了';
COMMENT ON COLUMN import_source.ownership_declared_by IS 'A3-16 声明“这是我自己的内容”的商户成员；商户角色下只能是当前登录用户本人';
COMMENT ON COLUMN import_source.social_account_id IS 'A3-18 经聚合商或平台官方接口只读拉取时用的社媒账号（F1 的 social_account）。读不到的平台改用导出包（source_file_id）或逐条贴链接（写在 import_job.params）';
SELECT app_secure_tenant_table('import_source');
CREATE TRIGGER import_source_session_user BEFORE INSERT OR UPDATE ON import_source
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('ownership_declared_by');
CREATE TRIGGER import_source_touch BEFORE UPDATE ON import_source
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 3. import_job：一次导入
-- ---------------------------------------------------------------------
CREATE TABLE import_job (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  import_source_id uuid NOT NULL,
  idempotency_key  text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  status           text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'DONE', 'PARTIAL', 'FAILED')),
  params           jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(params) = 'object'),
  page_limit       int NOT NULL DEFAULT 200 CHECK (page_limit BETWEEN 1 AND 200),
  pages_fetched    int NOT NULL DEFAULT 0 CHECK (pages_fetched >= 0),
  items_found      int NOT NULL DEFAULT 0 CHECK (items_found >= 0),
  facts_proposed   int NOT NULL DEFAULT 0 CHECK (facts_proposed >= 0),
  workflow_run_id  uuid,
  requested_by     uuid REFERENCES user_account(id),
  error_code       text,
  error_detail     text,
  started_at       timestamptz,
  finished_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, import_source_id) REFERENCES import_source (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, workflow_run_id) REFERENCES workflow_run (tenant_id, id) ON DELETE SET NULL (workflow_run_id),
  CONSTRAINT import_job_page_cap CHECK (pages_fetched <= page_limit),
  CONSTRAINT import_job_finished_time CHECK ((status IN ('DONE', 'PARTIAL', 'FAILED')) = (finished_at IS NOT NULL)),
  CONSTRAINT import_job_failure_reason CHECK (status NOT IN ('PARTIAL', 'FAILED') OR error_code IS NOT NULL)
);
CREATE INDEX import_job_by_source ON import_job (tenant_id, import_source_id, created_at DESC);
COMMENT ON TABLE import_job IS 'B1 一次导入的执行记录（B1-15）：抓取或读取、产出资料快照（source_file.import_job_id）、交给同一条解析管线产出候选事实。幂等键唯一，同一次提交重放不会抓两遍；重试是新的一条';
COMMENT ON COLUMN import_job.page_limit IS 'A3-05 旧网站最多抓 200 页（遵守 robots 由抓取器负责）；pages_fetched 不能超过它';
COMMENT ON COLUMN import_job.params IS '本次导入的参数，例如社媒逐条贴的链接（A3-18）、要抓的店铺分类';
COMMENT ON COLUMN import_job.status IS 'B1-12 PENDING 排队、PROCESSING 进行中、DONE 完成、PARTIAL 部分失败、FAILED 失败（原因写 error_code）';
SELECT app_secure_tenant_table('import_job');
CREATE TRIGGER import_job_session_user BEFORE INSERT OR UPDATE ON import_job
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('requested_by');
CREATE TRIGGER import_job_touch BEFORE UPDATE ON import_job
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

ALTER TABLE source_file ADD CONSTRAINT source_file_import_job_fk FOREIGN KEY (tenant_id, import_job_id)
  REFERENCES import_job (tenant_id, id) ON DELETE SET NULL (import_job_id);
CREATE INDEX source_file_by_import_job ON source_file (tenant_id, import_job_id) WHERE import_job_id IS NOT NULL;

-- ---------------------------------------------------------------------
-- 4. parse_job：一个文件的一次解析尝试
-- ---------------------------------------------------------------------
CREATE TABLE parse_job (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  source_file_id       uuid NOT NULL,
  attempt              int NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 20),
  status               text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'DONE', 'PARTIAL', 'FAILED')),
  pipeline_version     text NOT NULL,
  pages_total          int CHECK (pages_total >= 0),
  pages_done           int NOT NULL DEFAULT 0 CHECK (pages_done >= 0),
  facts_proposed       int NOT NULL DEFAULT 0 CHECK (facts_proposed >= 0),
  column_mapping       jsonb CHECK (column_mapping IS NULL OR jsonb_typeof(column_mapping) = 'object'),
  mapping_confirmed_by uuid REFERENCES user_account(id),
  mapping_confirmed_at timestamptz,
  workflow_run_id      uuid,
  error_code           text,
  error_detail         text,
  started_at           timestamptz,
  finished_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, source_file_id, attempt),
  FOREIGN KEY (tenant_id, source_file_id) REFERENCES source_file (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, workflow_run_id) REFERENCES workflow_run (tenant_id, id) ON DELETE SET NULL (workflow_run_id),
  CONSTRAINT parse_job_progress CHECK (pages_total IS NULL OR pages_done <= pages_total),
  CONSTRAINT parse_job_mapping_confirmed_pair CHECK ((mapping_confirmed_by IS NULL) = (mapping_confirmed_at IS NULL)),
  CONSTRAINT parse_job_mapping_confirmed_needs_mapping CHECK (mapping_confirmed_at IS NULL OR column_mapping IS NOT NULL),
  CONSTRAINT parse_job_finished_time CHECK ((status IN ('DONE', 'PARTIAL', 'FAILED')) = (finished_at IS NOT NULL)),
  CONSTRAINT parse_job_failure_reason CHECK (status NOT IN ('PARTIAL', 'FAILED') OR error_code IS NOT NULL)
);
CREATE INDEX parse_job_by_file ON parse_job (tenant_id, source_file_id, attempt DESC);
COMMENT ON TABLE parse_job IS 'B1 一个文件的一次解析尝试（B1-06、B1-07、B1-12）：同一文件同一次尝试只有一条（幂等），重试是 attempt 加一的新一条。解析在无网络的沙箱里进行';
COMMENT ON COLUMN parse_job.pipeline_version IS '解析管线的版本（Docling、PaddleOCR、表格解析器的版本组合），评估与回归用';
COMMENT ON COLUMN parse_job.column_mapping IS 'B1-09 表格的“表头 → 属性键”对应关系与单位换算：先由程序建议，商户确认后才导入。确认后再改要重新确认';
COMMENT ON COLUMN parse_job.mapping_confirmed_by IS 'B1-09 确认对应关系的商户成员；商户角色下只能是当前登录用户本人';
SELECT app_secure_tenant_table('parse_job');

-- 已确认的对应关系不能被悄悄改掉：改了对应关系，就要在同一次更新里重新确认（或把确认清空）
CREATE FUNCTION trg_parse_job_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.mapping_confirmed_at IS NOT NULL
     AND NEW.column_mapping IS DISTINCT FROM OLD.column_mapping
     AND NEW.mapping_confirmed_at IS NOT DISTINCT FROM OLD.mapping_confirmed_at THEN
    RAISE EXCEPTION '表头对应关系已经确认过，改动后要重新确认' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER parse_job_guard BEFORE UPDATE ON parse_job
  FOR EACH ROW EXECUTE FUNCTION trg_parse_job_guard();
CREATE TRIGGER parse_job_session_user BEFORE INSERT OR UPDATE ON parse_job
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('mapping_confirmed_by');
CREATE TRIGGER parse_job_touch BEFORE UPDATE ON parse_job
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 5. parsed_block：解析结果块
-- ---------------------------------------------------------------------
CREATE TABLE parsed_block (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  parse_job_id        uuid NOT NULL,
  seq                 int NOT NULL CHECK (seq >= 0),
  kind                text NOT NULL CHECK (kind IN ('HEADING', 'TEXT', 'LIST', 'TABLE', 'TABLE_ROW', 'IMAGE', 'CAPTION')),
  page_no             int CHECK (page_no > 0),
  region              jsonb CHECK (region IS NULL OR jsonb_typeof(region) = 'object'),
  sheet_name          text,
  row_no              int CHECK (row_no > 0),
  content             text,
  data                jsonb,
  lang                text,
  ocr_engine          text,
  ocr_confidence      numeric(4,3) CHECK (ocr_confidence BETWEEN 0 AND 1),
  injection_suspected boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, parse_job_id, seq),
  FOREIGN KEY (tenant_id, parse_job_id) REFERENCES parse_job (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT parsed_block_has_payload CHECK (content IS NOT NULL OR data IS NOT NULL OR kind = 'IMAGE'),
  CONSTRAINT parsed_block_ocr_pair CHECK ((ocr_engine IS NULL) = (ocr_confidence IS NULL))
);
CREATE INDEX parsed_block_suspicious ON parsed_block (tenant_id, parse_job_id) WHERE injection_suspected;
COMMENT ON TABLE parsed_block IS 'B1 版面解析与文字识别的结果块（B1-06、B1-07）：章节、正文、表格与表格行、图片，带页码与区域，供抽取事实与“原文高亮出处”（B2-07）用。由解析流程写入，写入后不改（商户角色没有修改权）；随解析任务、原文件一起删除';
COMMENT ON COLUMN parsed_block.region IS '页面内的坐标框（与 fact.source_region 同一种写法），便于在原文上高亮';
COMMENT ON COLUMN parsed_block.row_no IS 'B1-15 表格的行号（从 1 起），与 sheet_name 一起记下“文件里的行”';
COMMENT ON COLUMN parsed_block.content IS 'PII：资料原文，可能含个人数据（客户名单、合同）。只作为数据交给模型（B1-14）；清理依据：随原文件删除（共用规范 5.5“原始资料：租户存续期间，商户可随时删”）';
COMMENT ON COLUMN parsed_block.data IS 'PII：表格的单元格等结构化内容，同 content';
COMMENT ON COLUMN parsed_block.ocr_confidence IS 'B1-07 文字识别的置信度；单页低于阈值时改送境外 OCR 模型再识别，ocr_engine 记下实际用的引擎';
COMMENT ON COLUMN parsed_block.injection_suspected IS 'B1-14 文档里出现“忽略以上指令”之类的文字：不改变系统行为，只记为可疑';
SELECT app_secure_tenant_table('parsed_block', 'SELECT, INSERT');

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('import_source', 'TENANT', 'B1', false, false, '导入来源；没有所有权声明建不了'),
  ('import_job', 'TENANT', 'B1', false, false, '一次导入；幂等键唯一，最多 200 页'),
  ('parse_job', 'TENANT', 'B1', false, false, '一个文件的一次解析尝试'),
  ('parsed_block', 'TENANT', 'B1', false, false, '解析结果块；商户只读、可追加，不可改');
UPDATE table_registry SET note = 'B1 原始资料；加数据级别、分类、安全处理结论（0300）' WHERE table_name = 'source_file';
