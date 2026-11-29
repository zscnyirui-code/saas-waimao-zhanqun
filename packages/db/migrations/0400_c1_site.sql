-- =====================================================================
-- 0400_c1_site.sql · C1 站点配置与组件库：站点、主题、组件登记
-- 依据：方案 §6（共用规范第 4 节）“修改 site：语言数上限放开”“修改 site_spec_version：拆成 page 与 page_version”
--       “新增 theme、component_registry”；C1-01、C1-02、C1-04、C1-08；C5-01、C5-09。
--
--   * site：去掉“最多 2 种语言”，取值换成 packages/core/src/locale.ts 的 SITE_LOCALES；
--     加站点设置 settings（结构见 packages/sitespec/src/site.ts 的 siteSettingsSchema）、updated_at。
--     商户的写权限收窄到资料列：站点状态（下线由平台做）、当前版本指针只有平台能改。
--   * theme、component_registry：平台维护的目录，商户只读。
--   * site_spec_version：废弃不删（方案 J4：先加新结构，再迁数据，最后删旧结构），由 0410 的 page、page_version 取代。
-- 取值来源（逐字一致）：
--   site.locales                          packages/core/src/locale.ts      SITE_LOCALES
--   theme.industry                        packages/sitespec/src/theme.ts   INDUSTRIES
--   component_registry.block_group        packages/sitespec/src/block.ts   BLOCK_GROUPS
--   component_registry.requires           packages/sitespec/src/block.ts   BlockRequirement
-- 被强制的行级安全连库所有者也挡：迁移里改数据要先切到 app_platform，改完切回来。
-- =====================================================================

-- ---------- 本域共用的小函数：只在 CHECK 约束里用，都是纯函数 ----------
CREATE FUNCTION c_text_array_distinct(a text[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT count(*) = count(DISTINCT x) FROM unnest(a) AS x
$$;
COMMENT ON FUNCTION c_text_array_distinct(text[]) IS 'C 域约束用：数组里没有重复、也没有空元素';

CREATE FUNCTION c_jsonb_keys_within(j jsonb, allowed text[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN jsonb_typeof(j) = 'object'
              THEN NOT EXISTS (SELECT 1 FROM jsonb_object_keys(j) AS k WHERE NOT (k = ANY (allowed)))
              ELSE false END
$$;
COMMENT ON FUNCTION c_jsonb_keys_within(jsonb, text[]) IS 'C 域约束用：j 是对象，并且每个键都在 allowed 里';

-- ---------- site：语言 ----------
-- 基线里只涉及 locales 一列的 CHECK 有两条：数量 1–2、取值清单。约束名从系统表里查，不靠猜。
-- 旧清单（en、vi、ms、th、id、ar、es、fr、de、ru、pt、ja、ko）全部包含在新清单里，已有数据不需要先映射。
DO $$
DECLARE
  c text;
  n int := 0;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'site'::regclass AND con.contype = 'c'
      AND con.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = 'site'::regclass AND a.attname = 'locales')]
  LOOP
    EXECUTE format('ALTER TABLE site DROP CONSTRAINT %I', c);
    n := n + 1;
  END LOOP;
  IF n <> 2 THEN RAISE EXCEPTION 'site.locales 上应当恰好有两条只涉及该列的 CHECK 约束，实际找到 % 条', n; END IF;
END $$;

ALTER TABLE site
  ADD CONSTRAINT site_locales_check
    CHECK (locales <@ app_site_locales()),
  ADD CONSTRAINT site_locales_not_empty CHECK (cardinality(locales) >= 1),
  ADD CONSTRAINT site_locales_distinct CHECK (c_text_array_distinct(locales));
-- 基线的 CHECK (default_locale = ANY (locales)) 保留：默认语言必须是已开的语言之一。

-- ---------- site：站点设置 ----------
ALTER TABLE site
  ADD COLUMN settings   jsonb,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

-- 只守最要紧的几条，完整结构由 siteSettingsSchema 校验：结构版本对得上、选了主题、
-- 设置里的语言和 site.locales / default_locale 两列逐项一致（两份数据不许各说各的）。
ALTER TABLE site ADD CONSTRAINT site_settings_shape CHECK (
  settings IS NULL OR coalesce(
    jsonb_typeof(settings) = 'object'
    AND settings -> 'schemaVersion' = '1'::jsonb
    AND (settings -> 'theme' ->> 'id') ~ '^[a-z][a-z0-9-]{2,39}$'
    AND settings ->> 'defaultLocale' = default_locale
    AND settings -> 'locales' = to_jsonb(locales),
  false));

CREATE TRIGGER site_touch_updated_at BEFORE UPDATE ON site
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 商户只能写资料列：站点状态（SUSPENDED 是平台的处置）和当前版本指针（发布流程切换）不归商户改
REVOKE INSERT, UPDATE ON site FROM app_user;
GRANT INSERT (id, tenant_id, default_locale, locales, settings) ON site TO app_user;
GRANT UPDATE (default_locale, locales, settings) ON site TO app_user;

COMMENT ON TABLE site IS 'C1 站点：每个租户一个主站。语言、站点设置由商户编辑；状态与当前版本指针由平台和发布流程维护';
COMMENT ON COLUMN site.locales IS 'C5-01 站点开的语言：取值与 packages/core 的 SITE_LOCALES 一致，至少一种、不重复，不再限制数量（方案 §6）';
COMMENT ON COLUMN site.default_locale IS 'C5 默认语言，必须是 locales 之一';
COMMENT ON COLUMN site.settings IS 'C1-01 站点设置：主题、导航、页脚、语言、默认搜索信息、第三方统计，结构见 packages/sitespec 的 siteSettingsSchema。这是编辑中的草稿，上线的那份冻结在 site_release.settings_snapshot。联系方式一项可能含 PII（个人手机号、邮箱），随租户存续保留';
COMMENT ON COLUMN site.status IS '站点自身的状态 DRAFT、LIVE、SUSPENDED（基线取值，没有对应的 core 状态机）。买家站点按 tenant.site_status 与 edge_route 判定是否可访问';
COMMENT ON COLUMN site.current_release_id IS 'C6 当前上线的发布版本；只由发布流程（平台角色）切换';

-- ---------- theme：主题目录（平台表，商户只读） ----------
CREATE TABLE theme (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key        text NOT NULL CHECK (key ~ '^[a-z][a-z0-9-]{2,39}$'),          -- themeSchema.id，例如 lighting-studio
  version    int  NOT NULL CHECK (version > 0),
  industry   text NOT NULL CHECK (industry IN ('lighting', 'small_appliance')),
  definition jsonb NOT NULL,                                                -- 整份主题：设计变量、版式、区块变体
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (key, version),
  CHECK (coalesce(
    jsonb_typeof(definition) = 'object'
    AND definition ->> 'id' = key
    AND definition -> 'version' = to_jsonb(version)
    AND definition ->> 'industry' = industry
    AND jsonb_typeof(definition -> 'tokens') = 'object'
    AND jsonb_typeof(definition -> 'layout') = 'object',
  false))
);
SELECT app_secure_platform_table('theme', true);
COMMENT ON TABLE theme IS 'C1-04 主题目录：设计变量（颜色、字体、圆角、间距）、区块变体、版式；每个行业 3 套。平台维护，商户只读；商户的改动（品牌色、字体）存在 site.settings.theme.overrides';
COMMENT ON COLUMN theme.key IS '主题编号，站点设置里 settings.theme.id 引用它';
COMMENT ON COLUMN theme.version IS '主题的版本；同一编号改了内容就加一，旧版本保留';
COMMENT ON COLUMN theme.industry IS '所属行业，取值与 packages/sitespec 的 INDUSTRIES 一致';
COMMENT ON COLUMN theme.definition IS '整份主题，结构见 packages/sitespec 的 themeSchema；其中的 id、version、industry 必须与本行三列一致';

-- ---------- component_registry：组件（区块）登记（平台表，商户只读） ----------
CREATE TABLE component_registry (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  block_type    text NOT NULL CHECK (block_type ~ '^[A-Z][A-Za-z0-9]{1,39}$'),
  version       int  NOT NULL CHECK (version > 0),
  block_group   text NOT NULL CHECK (block_group IN ('layout', 'navigation', 'hero', 'product', 'trust', 'conversion', 'content', 'company', 'compliance')),
  label_zh      text NOT NULL CHECK (char_length(label_zh) BETWEEN 1 AND 60),
  label_en      text NOT NULL CHECK (char_length(label_en) BETWEEN 1 AND 60),
  props_schema  jsonb NOT NULL CHECK (jsonb_typeof(props_schema) = 'object'),
  defaults      jsonb NOT NULL CHECK (jsonb_typeof(defaults) = 'object'),
  slots         text[] NOT NULL DEFAULT '{}' CHECK (c_text_array_distinct(slots)),
  variants      text[] NOT NULL DEFAULT '{}' CHECK (c_text_array_distinct(variants)),
  requires      text[] NOT NULL DEFAULT '{}'
                CHECK (requires <@ ARRAY['testimonial_evidence', 'factory_photos', 'customer_logo_consent', 'certificates', 'products']::text[]),
  inquiry_entry boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (block_type, version)
);
SELECT app_secure_platform_table('component_registry', true);
COMMENT ON TABLE component_registry IS 'C1-02、C1-08 组件登记：每个区块类型的每个属性结构版本一行，由部署时从 packages/sitespec 的区块定义同步。平台维护，商户只读';
COMMENT ON COLUMN component_registry.block_type IS '区块类型名，大驼峰，定下来不改（BlockDefinition.type）';
COMMENT ON COLUMN component_registry.version IS '属性结构的版本，从 1 开始；改属性时加一并附迁移函数（C1-08）';
COMMENT ON COLUMN component_registry.block_group IS '分组，取值与 packages/sitespec 的 BLOCK_GROUPS 一致';
COMMENT ON COLUMN component_registry.props_schema IS 'C1-02 由 Zod 结构生成的 JSON Schema：编辑器字段、模型输出约束、发布校验共用这一份';
COMMENT ON COLUMN component_registry.requires IS 'C2-06 放这个区块之前租户必须已有的东西，取值与 packages/sitespec 的 BlockRequirement 一致';
COMMENT ON COLUMN component_registry.inquiry_entry IS 'C1-06 是否算一个询盘入口（站点至少要有一个）';

-- ---------- site_spec_version：废弃 ----------
COMMENT ON TABLE site_spec_version IS 'C1 已废弃（方案 §6）：整站一份的 SiteSpec 拆成 page（路由、类型、状态、当前草稿）与 page_version（每次保存的各语言数据）。保留不删，新数据不再写入；旧发布记录仍可引用';

-- ---------- 登记 ----------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('theme', 'PLATFORM', 'C1', false, false, '主题目录，商户只读'),
  ('component_registry', 'PLATFORM', 'C1', false, false, '组件登记，部署时从代码同步，商户只读');
UPDATE table_registry SET note = '商户只能写语言与站点设置；状态、当前版本指针归平台（0400）' WHERE table_name = 'site';
UPDATE table_registry SET note = '已废弃（0400）：由 page 与 page_version 取代，保留不删' WHERE table_name = 'site_spec_version';


-- ---------- R-108：site.status 废弃不删，站点状态以 tenant.site_status 为准 ----------
COMMENT ON COLUMN site.status IS '废弃（R-108）：站点状态统一看 tenant.site_status；本列保留但不再读写';
