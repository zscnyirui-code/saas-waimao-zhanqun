-- =====================================================================
-- 0310_b6_industry_pack.sql · B6 行业包（灯饰与小家电全品类）
-- 模块卡“数据”：industry_pack、attribute_def（含租户自定义）、cert_matrix、claim_rule、pack_version；方案 §6 同。
-- 目标：行业知识是数据不是代码——只加数据就能接第三个行业（B6 验收），所以行业代码只做格式约束，不写死取值。
--
--   * industry_pack     行业包（lighting、small_appliance……）。
--   * pack_version      行业包的版本（B6-15）：草稿可改；发布后内容冻结，只能退役；租户锁定在某个版本上
--                       （tenant.industry_pack + tenant.industry_pack_version，基线已有），升级要有差异说明。
--   * pack_category     品类树（B6-01 的品类族与细分品类、B4-01 的预置分类最多三级），带高风险品类标记（B6-06）、
--                       “未经评估”标记（B6-09）、页面与区块预设（B6-10）、询价表单字段（B6-11）。
--                       这张表模块卡没有单列：属性、认证矩阵、声明规则都要按品类挂，没有它就挂不上。
--   * attribute_def     属性字典（B6-01 三层：全行业通用、品类族、细分品类）：键名、类型、单位与换算、可选值、
--                       是否必填、风险等级、各语言显示名。
--   * custom_attribute_def  租户自定义属性（B6-07）。**拆成两张表**而不是“一张表两类行”：
--                       全库不变量要求租户表的 tenant_id 非空、平台表对商户最多只读——同一张表里既有没有租户的
--                       行业包属性、又有商户能写的自定义属性，两条都守不住。自定义属性的键一律以 x_ 开头，
--                       与行业包的键分开，以后平台把它收进行业包（adopted_key）时不会撞名。
--   * cert_matrix       “市场 × 品类 → 常见认证”（B6-04），只做提示（B4-11）。
--   * claim_rule        声明措辞规则（B6-05）与高风险品类的声明升级（B6-06），供声明扫描（B2-13）和事实的风险等级用。
--   * pack_term         行业术语种子（B6-12、B7-01），商户的术语库（glossary_term）从这里取种子。模块卡也没有单列。
-- 除自定义属性外都是平台表：商户可读，只有运营角色能写。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. industry_pack
-- ---------------------------------------------------------------------
CREATE TABLE industry_pack (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code       text NOT NULL UNIQUE CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  names      jsonb NOT NULL CHECK (b_locale_map_ok(names, app_site_locales())
                                   AND names ? 'zh-CN' AND names ? 'en'),
  enabled    boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE industry_pack IS 'B6 行业包。code 与 tenant.industry_pack 对应；取值是数据不是枚举，加一个行业只加数据（B6 验收）';
COMMENT ON COLUMN industry_pack.names IS '各语言名称，至少有简体中文与英文';
SELECT app_secure_platform_table('industry_pack', true);
CREATE TRIGGER industry_pack_touch BEFORE UPDATE ON industry_pack
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 2. pack_version
-- ---------------------------------------------------------------------
CREATE TABLE pack_version (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_id             uuid NOT NULL REFERENCES industry_pack(id) ON DELETE CASCADE,
  version             text NOT NULL CHECK (version ~ '^[0-9]+\.[0-9]+(\.[0-9]+)?$'),
  status              text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'RETIRED')),
  based_on_version_id uuid,
  changelog           jsonb NOT NULL DEFAULT '{}'
                      CHECK (b_locale_map_ok(changelog, app_site_locales())),
  content_pillars     jsonb CHECK (content_pillars IS NULL OR jsonb_typeof(content_pillars) = 'array'),
  published_at        timestamptz,
  published_by        uuid REFERENCES user_account(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pack_id, version),
  UNIQUE (pack_id, id),
  -- 基于同一个行业包的上一个版本
  FOREIGN KEY (pack_id, based_on_version_id) REFERENCES pack_version (pack_id, id),
  CONSTRAINT pack_version_not_based_on_self CHECK (based_on_version_id IS NULL OR based_on_version_id <> id),
  CONSTRAINT pack_version_published_time CHECK ((status = 'DRAFT') = (published_at IS NULL)),
  -- 升级有差异说明（B6-15）：发布出去的版本必须写
  CONSTRAINT pack_version_changelog_required CHECK (status = 'DRAFT' OR changelog <> '{}'::jsonb)
);
COMMENT ON TABLE pack_version IS 'B6 行业包的版本（B6-15）：更新行业包不需要发版。DRAFT 可改；PUBLISHED 内容冻结（属性、品类、认证矩阵、声明规则、术语种子都改不了），只能退役；RETIRED 不再给新租户选，已锁定的租户照用';
COMMENT ON COLUMN pack_version.changelog IS 'B6-15 升级的差异说明，各语言；发布时必填';
COMMENT ON COLUMN pack_version.content_pillars IS 'B6-13 社媒内容支柱（产品亮点、应用案例、工厂实力、认证知识、安装与使用技巧、展会动态），供 F2 内容计划用';
COMMENT ON COLUMN pack_version.published_by IS '发布这一版本的平台员工';
SELECT app_secure_platform_table('pack_version', true);

-- 发布后冻结：DRAFT → PUBLISHED → RETIRED，除了状态什么都不能改；发布过的版本不能删
CREATE FUNCTION trg_pack_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION '行业包版本 % 已发布，不能删除（只能退役）', OLD.version USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> NEW.status AND NOT (OLD.status = 'DRAFT' AND NEW.status = 'PUBLISHED')
                               AND NOT (OLD.status = 'PUBLISHED' AND NEW.status = 'RETIRED') THEN
    RAISE EXCEPTION '行业包版本的状态不能从 % 改成 %', OLD.status, NEW.status USING ERRCODE = '55000';
  END IF;
  IF OLD.status <> 'DRAFT'
     AND (to_jsonb(NEW) - ARRAY['status', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'updated_at']) THEN
    RAISE EXCEPTION '行业包版本 % 已发布，内容冻结', OLD.version USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pack_version_guard BEFORE UPDATE OR DELETE ON pack_version
  FOR EACH ROW EXECUTE FUNCTION trg_pack_version_guard();
CREATE TRIGGER pack_version_touch BEFORE UPDATE ON pack_version
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 版本里的内容（品类、属性、认证矩阵、声明规则、术语种子）只能在草稿版本里增删改。
-- 级联删除草稿版本时，父行已经不在了，查不到就放行（父行的删除已经由上面的触发器把过关）。
CREATE FUNCTION trg_pack_content_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT status INTO s FROM pack_version WHERE id = OLD.pack_version_id;
    IF s IS NOT NULL AND s <> 'DRAFT' THEN
      RAISE EXCEPTION '%：所属的行业包版本已发布，内容冻结', TG_TABLE_NAME USING ERRCODE = '55000';
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT status INTO s FROM pack_version WHERE id = NEW.pack_version_id;
    IF s IS NOT NULL AND s <> 'DRAFT' THEN
      RAISE EXCEPTION '%：所属的行业包版本已发布，内容冻结', TG_TABLE_NAME USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END $$;

-- ---------------------------------------------------------------------
-- 3. pack_category：品类树
-- ---------------------------------------------------------------------
CREATE TABLE pack_category (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_version_id uuid NOT NULL REFERENCES pack_version(id) ON DELETE CASCADE,
  code            text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,63}$'),
  parent_id       uuid,
  level           smallint NOT NULL CHECK (level BETWEEN 1 AND 3),
  names           jsonb NOT NULL CHECK (b_locale_map_ok(names, app_site_locales())
                                        AND names ? 'zh-CN' AND names ? 'en'),
  risk_flags      text[] NOT NULL DEFAULT '{}'
                  CHECK (risk_flags <@ ARRAY['LITHIUM_BATTERY','WIRELESS','FOOD_CONTACT','HEALTH_CLAIM','HEATING','BLADE','CHILDREN']),
  evaluated       boolean NOT NULL DEFAULT false,
  page_presets    jsonb CHECK (page_presets IS NULL OR jsonb_typeof(page_presets) = 'object'),
  inquiry_fields  jsonb CHECK (inquiry_fields IS NULL OR jsonb_typeof(inquiry_fields) = 'array'),
  sort_order      int NOT NULL DEFAULT 0,
  UNIQUE (pack_version_id, code),
  UNIQUE (pack_version_id, id),
  -- 父品类在同一个版本里
  FOREIGN KEY (pack_version_id, parent_id) REFERENCES pack_category (pack_version_id, id),
  CONSTRAINT pack_category_root_level CHECK ((level = 1) = (parent_id IS NULL))
);
CREATE INDEX pack_category_by_parent ON pack_category (pack_version_id, parent_id);
COMMENT ON TABLE pack_category IS 'B6 行业包的品类树：第 1 级是品类族（如商业照明、厨房电器），往下是细分品类，最多三级（B4-01）。商户的产品分类按 code 引用它（product_category.pack_category_code），换版本时按 code 对上';
COMMENT ON COLUMN pack_category.level IS '层级，由父品类推出（父品类的层级加一），不用手填；超过三级被拒';
COMMENT ON COLUMN pack_category.risk_flags IS 'B6-06 声明风险高的品类：带锂电池、带无线功能、接触食品、声称健康或除菌净化功效、发热、带刀具、给儿童用。这些品类的相关声明按高风险处理（具体到哪些属性由 claim_rule 的 RISK_ESCALATION 规则定）';
COMMENT ON COLUMN pack_category.evaluated IS 'B6-09 评估集是否覆盖了这个细分品类；false 即“未经评估”：建站可用，社媒自动发布默认改为逐条确认';
COMMENT ON COLUMN pack_category.page_presets IS 'B6-10 页面与区块预设：分类页布局、产品页的规格分组顺序、常见问题种子';
COMMENT ON COLUMN pack_category.inquiry_fields IS 'B6-11 询价表单的行业字段（灯饰：项目类型、数量、色温、调光需求、目标认证；小家电：电压与插头、贴牌需求、标志与包装定制）';
SELECT app_secure_platform_table('pack_category', true);

-- 层级由父品类推出；已有下级的品类不能挪到别处（否则下级的层级会对不上）
CREATE FUNCTION trg_pack_category_level() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent_level smallint;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.parent_id IS DISTINCT FROM OLD.parent_id
     AND EXISTS (SELECT 1 FROM pack_category c WHERE c.parent_id = OLD.id) THEN
    RAISE EXCEPTION '品类 % 下面还有子品类，不能移动', OLD.code USING ERRCODE = '23514';
  END IF;
  IF NEW.parent_id IS NULL THEN
    NEW.level := 1;
  ELSE
    SELECT c.level INTO parent_level FROM pack_category c WHERE c.id = NEW.parent_id AND c.pack_version_id = NEW.pack_version_id;
    NEW.level := coalesce(parent_level, 0) + 1;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pack_category_frozen BEFORE INSERT OR UPDATE OR DELETE ON pack_category
  FOR EACH ROW EXECUTE FUNCTION trg_pack_content_frozen();
CREATE TRIGGER pack_category_level BEFORE INSERT OR UPDATE ON pack_category
  FOR EACH ROW EXECUTE FUNCTION trg_pack_category_level();

-- ---------------------------------------------------------------------
-- 4. attribute_def：属性字典
-- ---------------------------------------------------------------------
CREATE TABLE attribute_def (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_version_id  uuid NOT NULL REFERENCES pack_version(id) ON DELETE CASCADE,
  key              text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,63}$' AND key !~ '^x_'),
  layer            text NOT NULL CHECK (layer IN ('COMMON', 'FAMILY', 'SUBCATEGORY')),
  pack_category_id uuid,
  subject_types    text[] NOT NULL
                   CHECK (cardinality(subject_types) >= 1
                          AND subject_types <@ ARRAY['COMPANY','BRAND','PRODUCT','VARIANT','CERTIFICATE','CASE','FACTORY']),
  value_type       text NOT NULL CHECK (value_type IN ('text', 'number', 'range', 'enum', 'date', 'boolean', 'list')),
  unit             text CHECK (length(unit) BETWEEN 1 AND 32),
  unit_conversions jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(unit_conversions) = 'object'),
  enum_options     jsonb,
  required         boolean NOT NULL DEFAULT false,
  risk_level       text NOT NULL CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH')),
  names            jsonb NOT NULL CHECK (b_locale_map_ok(names, app_site_locales())
                                         AND names ? 'zh-CN' AND names ? 'en'),
  sort_order       int NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pack_version_id, key),
  FOREIGN KEY (pack_version_id, pack_category_id) REFERENCES pack_category (pack_version_id, id),
  -- 全行业通用的属性不挂品类；品类族与细分品类的属性必须挂
  CONSTRAINT attribute_def_layer_category CHECK ((layer = 'COMMON') = (pack_category_id IS NULL)),
  -- 枚举必须给出可选值；别的类型不给
  CONSTRAINT attribute_def_enum_options CHECK (CASE WHEN value_type = 'enum'
                                                    THEN coalesce(jsonb_typeof(enum_options) = 'array' AND enum_options <> '[]'::jsonb, false)
                                                    ELSE enum_options IS NULL END),
  -- 单位与换算只属于数值和范围
  CONSTRAINT attribute_def_unit_numeric CHECK (value_type IN ('number', 'range') OR (unit IS NULL AND unit_conversions = '{}'::jsonb))
);
CREATE INDEX attribute_def_by_category ON attribute_def (pack_version_id, pack_category_id);
COMMENT ON TABLE attribute_def IS 'B6 属性字典（B6-01）：事实的 attribute_key 就是这里的 key。风险等级是事实风险等级的下限（0340 的触发器据此把事实的风险等级抬上来，B2-04）；required 用于产品完整度（B4-08）';
COMMENT ON COLUMN attribute_def.layer IS 'B6-01 三层：COMMON 全行业通用（型号、尺寸、重量、材质、颜色、质保、认证、包装）；FAMILY 品类族；SUBCATEGORY 细分品类';
COMMENT ON COLUMN attribute_def.value_type IS '值的类型，与事实值的类型标签 t 逐字一致（packages/core 的 factValueSchema，小写）';
COMMENT ON COLUMN attribute_def.unit_conversions IS 'B1-09 单位统一换算：可接受的单位 → 换算到 unit 的乘数，例如 {"kW": 1000}';
COMMENT ON COLUMN attribute_def.enum_options IS '可选值：[{"code":"warm_white","names":{"zh-CN":"暖白","en":"Warm white"}}, …]，code 与事实值 {"t":"enum","code":…} 对应';
SELECT app_secure_platform_table('attribute_def', true);
CREATE TRIGGER attribute_def_frozen BEFORE INSERT OR UPDATE OR DELETE ON attribute_def
  FOR EACH ROW EXECUTE FUNCTION trg_pack_content_frozen();

-- ---------------------------------------------------------------------
-- 5. custom_attribute_def：租户自定义属性（B6-07）
-- ---------------------------------------------------------------------
CREATE TABLE custom_attribute_def (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  key           text NOT NULL CHECK (key ~ '^x_[a-z0-9_]{1,61}$'),
  names         jsonb NOT NULL CHECK (b_locale_map_ok(names, app_site_locales())
                                      AND names <> '{}'::jsonb),
  subject_types text[] NOT NULL DEFAULT ARRAY['PRODUCT','VARIANT']
                CHECK (cardinality(subject_types) >= 1
                       AND subject_types <@ ARRAY['COMPANY','BRAND','PRODUCT','VARIANT','CERTIFICATE','CASE','FACTORY']),
  value_type    text NOT NULL CHECK (value_type IN ('text', 'number', 'range', 'enum', 'date', 'boolean', 'list')),
  unit          text CHECK (length(unit) BETWEEN 1 AND 32),
  enum_options  jsonb,
  risk_level    text NOT NULL DEFAULT 'MEDIUM' CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH')),
  adopted_key   text CHECK (adopted_key ~ '^[a-z][a-z0-9_]{1,63}$' AND adopted_key !~ '^x_'),
  adopted_at    timestamptz,
  created_by    uuid REFERENCES user_account(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key),
  CONSTRAINT custom_attribute_def_enum_options CHECK (CASE WHEN value_type = 'enum'
                                                           THEN coalesce(jsonb_typeof(enum_options) = 'array' AND enum_options <> '[]'::jsonb, false)
                                                           ELSE enum_options IS NULL END),
  CONSTRAINT custom_attribute_def_unit_numeric CHECK (value_type IN ('number', 'range') OR unit IS NULL),
  CONSTRAINT custom_attribute_def_adopted_pair CHECK ((adopted_key IS NULL) = (adopted_at IS NULL))
);
COMMENT ON TABLE custom_attribute_def IS 'B6 租户自定义属性（B6-07）：字典里没有的参数，商户自建（名称、类型、单位）。键以 x_ 开头，与行业包的键分开。默认中风险，照样过声明扫描；被多家商户用到的由平台审核后收进行业包';
COMMENT ON COLUMN custom_attribute_def.adopted_key IS 'B6-07 平台审核后收进行业包时，行业包里对应的键。只有运营角色能写（商户角色没有这一列的写权限）';
COMMENT ON COLUMN custom_attribute_def.created_by IS '建这个属性的商户成员；商户角色下只能是当前登录用户本人';
-- 商户可读、可删；写入与修改按列授权，平台审核的两列（adopted_key、adopted_at）不给
SELECT app_secure_tenant_table('custom_attribute_def', 'SELECT, DELETE');
GRANT INSERT (id, tenant_id, key, names, subject_types, value_type, unit, enum_options, risk_level, created_by)
  ON custom_attribute_def TO app_user;
GRANT UPDATE (names, subject_types, value_type, unit, enum_options, risk_level)
  ON custom_attribute_def TO app_user;
CREATE TRIGGER custom_attribute_def_session_user BEFORE INSERT OR UPDATE ON custom_attribute_def
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('created_by');
CREATE TRIGGER custom_attribute_def_touch BEFORE UPDATE ON custom_attribute_def
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 6. cert_matrix：市场 × 品类 → 常见认证（B6-04）
-- ---------------------------------------------------------------------
CREATE TABLE cert_matrix (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_version_id  uuid NOT NULL REFERENCES pack_version(id) ON DELETE CASCADE,
  market           text NOT NULL CHECK (market ~ '^[A-Z]{2}$'),
  pack_category_id uuid,
  cert_code        text NOT NULL CHECK (cert_code ~ '^[A-Z0-9][A-Z0-9_]{1,31}$'),
  notes            jsonb NOT NULL DEFAULT '{}'
                   CHECK (b_locale_map_ok(notes, app_site_locales())),
  sort_order       int NOT NULL DEFAULT 0,
  FOREIGN KEY (pack_version_id, pack_category_id) REFERENCES pack_category (pack_version_id, id),
  CONSTRAINT cert_matrix_uq UNIQUE NULLS NOT DISTINCT (pack_version_id, market, pack_category_id, cert_code)
);
COMMENT ON TABLE cert_matrix IS 'B6 认证矩阵（B6-04）：某个市场、某个品类常见的认证，如欧盟 CE、RoHS，美国 UL 或 ETL、FCC，英国 UKCA，澳大利亚 RCM，日本 PSE。只用于提示（B4-11），以商户实际持有的证书为准';
COMMENT ON COLUMN cert_matrix.market IS '两位大写的市场代码：ISO 国家代码，或 EU 这类区域';
COMMENT ON COLUMN cert_matrix.pack_category_id IS '适用的品类；为空表示本行业包的全部品类';
SELECT app_secure_platform_table('cert_matrix', true);
CREATE TRIGGER cert_matrix_frozen BEFORE INSERT OR UPDATE OR DELETE ON cert_matrix
  FOR EACH ROW EXECUTE FUNCTION trg_pack_content_frozen();

-- ---------------------------------------------------------------------
-- 7. claim_rule：声明措辞规则（B6-05）与高风险品类的声明升级（B6-06）
-- ---------------------------------------------------------------------
CREATE TABLE claim_rule (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_version_id   uuid NOT NULL REFERENCES pack_version(id) ON DELETE CASCADE,
  rule_key          text NOT NULL CHECK (rule_key ~ '^[a-z][a-z0-9_.]{1,79}$'),
  kind              text NOT NULL CHECK (kind IN ('FORBIDDEN_WORDING', 'REQUIRED_EVIDENCE', 'DIRECTORY_LISTING', 'RISK_ESCALATION')),
  pack_category_id  uuid,
  cert_code         text CHECK (cert_code ~ '^[A-Z0-9][A-Z0-9_]{1,31}$'),
  attribute_key     text CHECK (attribute_key ~ '^[a-z][a-z0-9_]{1,63}$'),
  pattern           text,
  required_evidence text[] NOT NULL DEFAULT '{}'
                    CHECK (required_evidence <@ ARRAY['CERTIFICATE','TEST_REPORT','ORIGIN_PROOF','AUTHORIZATION_LETTER',
                                                      'PURCHASE_PROOF','DIRECTORY_LISTING','PATENT','REGISTRATION','OTHER']),
  severity          text NOT NULL DEFAULT 'BLOCK' CHECK (severity IN ('BLOCK', 'WARN')),
  message           jsonb NOT NULL CHECK (b_locale_map_ok(message, app_site_locales())
                                          AND message ? 'zh-CN' AND message ? 'en'),
  UNIQUE (pack_version_id, rule_key),
  FOREIGN KEY (pack_version_id, pack_category_id) REFERENCES pack_category (pack_version_id, id),
  CONSTRAINT claim_rule_wording_has_pattern CHECK (kind <> 'FORBIDDEN_WORDING' OR pattern IS NOT NULL),
  CONSTRAINT claim_rule_evidence_listed CHECK (kind <> 'REQUIRED_EVIDENCE' OR cardinality(required_evidence) >= 1),
  CONSTRAINT claim_rule_listing_has_cert CHECK (kind <> 'DIRECTORY_LISTING' OR cert_code IS NOT NULL),
  -- 升级到高风险的规则要说清楚管哪些声明：至少按属性、按品类、按认证之一
  CONSTRAINT claim_rule_escalation_scope CHECK (kind <> 'RISK_ESCALATION' OR num_nonnulls(attribute_key, pack_category_id, cert_code) >= 1)
);
CREATE INDEX claim_rule_by_attribute ON claim_rule (pack_version_id, attribute_key) WHERE attribute_key IS NOT NULL;
COMMENT ON TABLE claim_rule IS 'B6 声明规则：FORBIDDEN_WORDING 禁用措辞（如 UL Listed 与 UL Recognized 混用、“颁发的 CE 证书”、小家电写 FDA approved）；REQUIRED_EVIDENCE 某类声明要的证据（功效类要检测报告、品牌光源或驱动要采购或授权证明）；DIRECTORY_LISTING 必须在公开名录内（Energy Star、DLC）；RISK_ESCALATION 高风险品类的相关声明一律按高风险（B6-06）。供声明扫描（B2-13）与事实风险等级（0340）用';
COMMENT ON COLUMN claim_rule.pattern IS '识别这类措辞的正则（声明扫描用）';
COMMENT ON COLUMN claim_rule.required_evidence IS '要的证据种类，取值与 fact_evidence.kind 一致';
COMMENT ON COLUMN claim_rule.message IS '给商户看的说明与改写建议，各语言，至少简体中文与英文';
SELECT app_secure_platform_table('claim_rule', true);
CREATE TRIGGER claim_rule_frozen BEFORE INSERT OR UPDATE OR DELETE ON claim_rule
  FOR EACH ROW EXECUTE FUNCTION trg_pack_content_frozen();

-- ---------------------------------------------------------------------
-- 8. pack_term：行业术语种子（B6-12）
-- ---------------------------------------------------------------------
CREATE TABLE pack_term (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_version_id  uuid NOT NULL REFERENCES pack_version(id) ON DELETE CASCADE,
  source_locale    text NOT NULL CHECK (source_locale = ANY (app_site_locales())),
  source_term      text NOT NULL CHECK (btrim(source_term) <> ''),
  locale           text NOT NULL CHECK (locale = ANY (app_site_locales())),
  target           text NOT NULL CHECK (btrim(target) <> ''),
  do_not_translate boolean NOT NULL DEFAULT false,
  note             text,
  UNIQUE (pack_version_id, source_locale, source_term, locale),
  CONSTRAINT pack_term_cross_language CHECK (locale <> source_locale),
  -- 禁译词（B7-02）：译法就是原词
  CONSTRAINT pack_term_dnt_keeps_source CHECK (NOT do_not_translate OR target = source_term)
);
COMMENT ON TABLE pack_term IS 'B6 行业术语种子（B6-12）：资料的源语言 → 各目标语言的标准译法；商户的术语库（glossary_term）从这里取种子后可增改（B7-01）';
SELECT app_secure_platform_table('pack_term', true);
CREATE TRIGGER pack_term_frozen BEFORE INSERT OR UPDATE OR DELETE ON pack_term
  FOR EACH ROW EXECUTE FUNCTION trg_pack_content_frozen();

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('industry_pack', 'PLATFORM', 'B6', false, false, '行业包；商户可读'),
  ('pack_version', 'PLATFORM', 'B6', false, false, '行业包版本；发布后冻结；商户可读'),
  ('pack_category', 'PLATFORM', 'B6', false, false, '行业包品类树；商户可读'),
  ('attribute_def', 'PLATFORM', 'B6', false, false, '属性字典（行业包部分）；商户可读'),
  ('custom_attribute_def', 'TENANT', 'B6', false, false, '属性字典（租户自定义部分，B6-07）'),
  ('cert_matrix', 'PLATFORM', 'B6', false, false, '认证矩阵；商户可读'),
  ('claim_rule', 'PLATFORM', 'B6', false, false, '声明措辞规则；商户可读'),
  ('pack_term', 'PLATFORM', 'B6', false, false, '行业术语种子；商户可读');


-- ---------- R-094：pack_version 增加 pack_code 与 (pack_code, version) 唯一约束 ----------
ALTER TABLE pack_version ADD COLUMN pack_code text;
UPDATE pack_version v SET pack_code = p.code FROM industry_pack p WHERE p.id = v.pack_id;
ALTER TABLE pack_version ALTER COLUMN pack_code SET NOT NULL;
CREATE OR REPLACE FUNCTION trg_pack_version_fill_pack_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.pack_code IS NULL THEN
    SELECT code INTO NEW.pack_code FROM industry_pack WHERE id = NEW.pack_id;
  END IF;
  IF NEW.pack_code IS NULL THEN
    RAISE EXCEPTION 'pack_version.pack_code 无法从行业包补全' USING ERRCODE = '23502';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pack_version_fill_pack_code BEFORE INSERT ON pack_version
  FOR EACH ROW EXECUTE FUNCTION trg_pack_version_fill_pack_code();
ALTER TABLE pack_version ADD CONSTRAINT pack_version_pack_code_version_key UNIQUE (pack_code, version);
ALTER TABLE industry_pack ADD CONSTRAINT industry_pack_id_code_key UNIQUE (id, code);
ALTER TABLE pack_version ADD CONSTRAINT pack_version_pack_code_fkey
  FOREIGN KEY (pack_id, pack_code) REFERENCES industry_pack (id, code);
COMMENT ON COLUMN pack_version.pack_code IS 'R-094 冗余的行业包代码：跨域外键与按代码查版本用；插入时由行业包补全';


-- ---------- R-094 第 5 款：测试与开发公共夹具的五个行业包（PUBLISHED 1.0） ----------
SET LOCAL ROLE app_platform;
INSERT INTO industry_pack (code, names) VALUES
  ('lighting', '{"zh-CN":"灯饰","en":"Lighting"}'),
  ('small_appliance', '{"zh-CN":"小家电","en":"Small appliance"}'),
  ('appliance', '{"zh-CN":"家电","en":"Home appliance"}'),
  ('machinery', '{"zh-CN":"机械","en":"Machinery"}'),
  ('furniture', '{"zh-CN":"家具","en":"Furniture"}')
ON CONFLICT (code) DO NOTHING;
INSERT INTO pack_version (pack_id, version, status, changelog, published_at)
SELECT p.id, '1.0', 'PUBLISHED', '{"zh-CN":"初始版本","en":"Initial release"}', now()
  FROM industry_pack p
 WHERE p.code IN ('lighting', 'small_appliance', 'appliance', 'machinery', 'furniture')
ON CONFLICT (pack_id, version) DO NOTHING;
RESET ROLE;
