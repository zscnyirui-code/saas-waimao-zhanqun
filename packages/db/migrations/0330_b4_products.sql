-- =====================================================================
-- 0330_b4_products.sql · B4 产品信息管理
-- 模块卡“数据”：product_category、product、product_variant、product_asset、product_copy、price_tier；方案 §6 同。
-- 规格参数不存在产品表里，全部是事实（B4-02）；包装与物流（B4-04）、公开价格（B4-05）也都是事实。
--
--   * product_category  分类树最多三级、不能成环（B4-01，触发器）；按代码对应行业包的品类（属性模板、认证提示从那里来）；
--                       各语言名称。
--   * product           价格展示方式（B4-05：默认按事实自动显示阶梯价或区间，可逐个产品改成“询价”）。
--   * product_variant   规格变体（B4-03）：自己的型号；同一产品里型号唯一、规格组合唯一。变体的参数是主体为 VARIANT 的事实。
--   * product_copy      各语言文案（B4-07）：标题、描述、卖点、应用场景；模型生成、商户可改。
--   * price_tier        阶梯价、价格区间（可公开，公开时挂一条已确认的价格事实，过期就回到“询价”），
--                       成本价、底价（内部，永远挂不上事实，B4-05“永不公开”）。
--   * product_relation  相关产品、配件、替代型号（B4-10，R2）。
--   * product_revision  产品的版本历史（B4-13）：每次修改一份快照，可对比与恢复；商户角色只能追加。模块卡没有单列。
--   * product_asset     角色加视频、说明书、光度文件（B4-06）；可挂到变体；图片归属的建议来源与商户确认（B1-10）；
--                       产品主图、证书图只能用实拍素材（B5 验收“AI 生成的图片无法被设为产品主图”），每个产品（变体）一张主图。
-- =====================================================================

-- 属性键值表：键必须是合法的属性键（行业包的键或 x_ 开头的自定义键）
CREATE FUNCTION b_attr_map_ok(m jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF m IS NULL THEN
    RETURN true;
  END IF;
  IF jsonb_typeof(m) <> 'object' THEN
    RETURN false;
  END IF;
  RETURN NOT EXISTS (SELECT 1 FROM jsonb_object_keys(m) AS k WHERE k !~ '^[a-z][a-z0-9_]{1,63}$');
END $$;

-- ---------------------------------------------------------------------
-- 1. product_category
-- ---------------------------------------------------------------------
ALTER TABLE product_category
  ADD COLUMN pack_category_code text CHECK (pack_category_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  ADD COLUMN names              jsonb NOT NULL DEFAULT '{}'
    CHECK (b_locale_map_ok(names, app_site_locales()));
ALTER TABLE product_category ADD CONSTRAINT product_category_parent_not_self CHECK (parent_id IS NULL OR parent_id <> id);
COMMENT ON TABLE product_category IS 'B4 产品分类（B4-01）：由行业包预置、商户可改，最多三级，不能成环';
COMMENT ON COLUMN product_category.pack_category_code IS 'B4-01、B6 对应行业包里的哪个品类（pack_category.code）：属性模板、必填属性、认证提示从那里取。按代码而不是编号引用，升级行业包版本时照样对得上';
COMMENT ON COLUMN product_category.names IS '各语言的分类名，站点上显示；name_zh 是商户后台的叫法';

-- 最多三级、不能成环：往上数祖先，往下量子树的高度
CREATE FUNCTION trg_product_category_tree() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  up   int := 0;
  down int := 0;
  cur  uuid := NEW.parent_id;
BEGIN
  WHILE cur IS NOT NULL LOOP
    IF cur = NEW.id THEN
      RAISE EXCEPTION '分类不能挂到它自己的下级下面' USING ERRCODE = '23514';
    END IF;
    up := up + 1;
    IF up >= 3 THEN
      RAISE EXCEPTION '产品分类最多三级' USING ERRCODE = '23514';
    END IF;
    SELECT c.parent_id INTO cur FROM product_category c WHERE c.tenant_id = NEW.tenant_id AND c.id = cur;
  END LOOP;
  IF TG_OP = 'UPDATE' THEN
    WITH RECURSIVE sub(id, depth) AS (
      SELECT c.id, 1 FROM product_category c WHERE c.tenant_id = NEW.tenant_id AND c.parent_id = NEW.id
      UNION ALL
      SELECT c.id, s.depth + 1 FROM product_category c JOIN sub s ON c.parent_id = s.id
      WHERE c.tenant_id = NEW.tenant_id AND s.depth < 5
    )
    SELECT coalesce(max(depth), 0) INTO down FROM sub;
  END IF;
  IF up + 1 + down > 3 THEN
    RAISE EXCEPTION '产品分类最多三级' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_category_tree BEFORE INSERT OR UPDATE OF parent_id ON product_category
  FOR EACH ROW EXECUTE FUNCTION trg_product_category_tree();

-- ---------------------------------------------------------------------
-- 2. product
-- ---------------------------------------------------------------------
ALTER TABLE product
  ADD COLUMN price_display text NOT NULL DEFAULT 'AUTO' CHECK (price_display IN ('AUTO', 'INQUIRY'));
COMMENT ON TABLE product IS 'B4 产品主数据（B4-02）：型号、名称、状态、分类。规格参数、包装与物流、原产地、公开价格都是事实（主体 PRODUCT 或 VARIANT），不存在这里';
COMMENT ON COLUMN product.status IS 'B4-02 DRAFT 草稿、ACTIVE 上架、DISCONTINUED 下架（与 packages/core 的十二个状态机无关）。完整度低于门槛不能上架（B4-08）由产品服务按行业包的必填属性判断';
COMMENT ON COLUMN product.price_display IS 'B4-05 价格展示：AUTO 有已确认且未过期的阶梯价就显示阶梯价，只有区间就显示区间，都没有显示“询价”；INQUIRY 这个产品一律显示“询价”';
CREATE TRIGGER product_touch BEFORE UPDATE ON product
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 3. product_variant
-- ---------------------------------------------------------------------
CREATE TABLE product_variant (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  product_id    uuid NOT NULL,
  model_no      text NOT NULL CHECK (btrim(model_no) <> ''),
  sku           text,
  option_values jsonb NOT NULL DEFAULT '{}' CHECK (b_attr_map_ok(option_values)),
  sort_order    int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, id),
  UNIQUE (tenant_id, product_id, model_no),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX product_variant_sku_uq ON product_variant (tenant_id, sku) WHERE sku IS NOT NULL;
-- 同一产品里同一种规格组合只有一个变体（还没填组合的不算）
CREATE UNIQUE INDEX product_variant_options_uq ON product_variant (tenant_id, product_id, option_values) WHERE option_values <> '{}'::jsonb;
COMMENT ON TABLE product_variant IS 'B4 规格变体（B4-03）：色温、功率、颜色、电压、插头类型等组合成变体，每个变体有自己的型号；变体的参数是主体为 VARIANT 的事实';
COMMENT ON COLUMN product_variant.option_values IS 'B4-03 区分变体的规格组合：属性键 → 取值，供变体矩阵用；对外显示的参数以事实为准';
SELECT app_secure_tenant_table('product_variant');
CREATE TRIGGER product_variant_touch BEFORE UPDATE ON product_variant
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 4. product_copy：各语言文案
-- ---------------------------------------------------------------------
CREATE TABLE product_copy (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  product_id     uuid NOT NULL,
  locale         text NOT NULL CHECK (locale = ANY (app_site_locales())),
  title          text NOT NULL CHECK (btrim(title) <> ''),
  description    text,
  selling_points text[] NOT NULL DEFAULT '{}',
  applications   text[] NOT NULL DEFAULT '{}',
  author_type    text NOT NULL CHECK (author_type IN ('AI', 'USER', 'SYSTEM')),
  edited_by      uuid REFERENCES user_account(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, locale),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id) ON DELETE CASCADE,
  -- 商户改过的文案要记下是谁改的
  CONSTRAINT product_copy_user_has_editor CHECK (author_type <> 'USER' OR edited_by IS NOT NULL)
);
COMMENT ON TABLE product_copy IS 'B4 产品的各语言文案（B4-07）：标题、描述、卖点、应用场景。由事实和术语库生成，商户可改；数值不写进文案，按地区格式显示事实';
COMMENT ON COLUMN product_copy.author_type IS '最后一次是谁写的：AI 模型生成、USER 商户改过、SYSTEM 导入。取值与页面版本的作者类型一致';
COMMENT ON COLUMN product_copy.edited_by IS '最后改这份文案的商户成员；商户角色下只能是当前登录用户本人';
SELECT app_secure_tenant_table('product_copy');
CREATE TRIGGER product_copy_session_user BEFORE INSERT OR UPDATE ON product_copy
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('edited_by');
CREATE TRIGGER product_copy_touch BEFORE UPDATE ON product_copy
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 5. price_tier：价格
-- ---------------------------------------------------------------------
CREATE TABLE price_tier (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  product_id      uuid NOT NULL,
  variant_id      uuid,
  kind            text NOT NULL CHECK (kind IN ('TIER', 'RANGE', 'COST', 'FLOOR')),
  currency        text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  min_qty         bigint CHECK (min_qty >= 1),
  price_minor     bigint NOT NULL CHECK (price_minor >= 0),
  price_max_minor bigint CHECK (price_max_minor >= 0),
  fact_id         uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id) ON DELETE CASCADE,
  -- 变体必须属于同一个产品
  FOREIGN KEY (tenant_id, product_id, variant_id) REFERENCES product_variant (tenant_id, product_id, id) ON DELETE CASCADE,
  -- 公开价格所依据的事实被删掉时置空：这档价格随之不再公开（显示“询价”），不会错显
  FOREIGN KEY (tenant_id, fact_id) REFERENCES fact (tenant_id, id) ON DELETE SET NULL (fact_id),
  CONSTRAINT price_tier_qty CHECK ((kind = 'TIER') = (min_qty IS NOT NULL)),
  CONSTRAINT price_tier_range CHECK ((kind = 'RANGE') = (price_max_minor IS NOT NULL)),
  CONSTRAINT price_tier_range_order CHECK (price_max_minor IS NULL OR price_max_minor >= price_minor),
  -- 成本和底价永不公开：挂不上事实（只有事实能出现在对外内容里）
  CONSTRAINT price_tier_internal_never_public CHECK (kind NOT IN ('COST', 'FLOOR') OR fact_id IS NULL),
  CONSTRAINT price_tier_uq UNIQUE NULLS NOT DISTINCT (tenant_id, product_id, variant_id, kind, currency, min_qty)
);
CREATE INDEX price_tier_by_fact ON price_tier (tenant_id, fact_id) WHERE fact_id IS NOT NULL;
COMMENT ON TABLE price_tier IS 'B4 价格（B4-05）：TIER 阶梯价（起订量 min_qty 起的单价）、RANGE 价格区间、COST 成本价、FLOOR 底价。金额是最小货币单位的整数加币种。公开的价格是事实：TIER、RANGE 挂上一条事实（fact_id），那条事实已确认且未过期才显示，过期自动回到“询价”；COST、FLOOR 属内部数据，挂不上事实，永不公开。报价（E1）从这里取阶梯价与底价';
COMMENT ON COLUMN price_tier.fact_id IS '这档价格对外显示所依据的事实（主体是同一个产品或变体）。为空表示不公开';
SELECT app_secure_tenant_table('price_tier');

-- 价格事实必须是同一个产品（或变体）的
CREATE FUNCTION trg_price_tier_fact_subject() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  st  text;
  sid uuid;
BEGIN
  IF NEW.fact_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT f.subject_type, f.subject_id INTO st, sid FROM fact f WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.fact_id;
  IF NOT FOUND THEN
    RETURN NEW;  -- 外键会报
  END IF;
  IF NOT ((NEW.variant_id IS NULL AND st = 'PRODUCT' AND sid = NEW.product_id)
          OR (NEW.variant_id IS NOT NULL AND st = 'VARIANT' AND sid = NEW.variant_id)) THEN
    RAISE EXCEPTION '价格所依据的事实必须是同一个产品或变体的' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER price_tier_fact_subject BEFORE INSERT OR UPDATE OF fact_id, product_id, variant_id ON price_tier
  FOR EACH ROW EXECUTE FUNCTION trg_price_tier_fact_subject();
CREATE TRIGGER price_tier_touch BEFORE UPDATE ON price_tier
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 6. product_relation：相关产品、配件、替代型号（B4-10）
-- ---------------------------------------------------------------------
CREATE TABLE product_relation (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  product_id         uuid NOT NULL,
  related_product_id uuid NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('RELATED', 'ACCESSORY', 'ALTERNATIVE')),
  sort_order         int NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, related_product_id, kind),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, related_product_id) REFERENCES product (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT product_relation_not_self CHECK (product_id <> related_product_id)
);
CREATE INDEX product_relation_reverse ON product_relation (tenant_id, related_product_id);
COMMENT ON TABLE product_relation IS 'B4 产品之间的关联（B4-10，R2）：RELATED 相关产品、ACCESSORY 配件、ALTERNATIVE 替代型号';
SELECT app_secure_tenant_table('product_relation');

-- ---------------------------------------------------------------------
-- 7. product_revision：版本历史（B4-13）
-- ---------------------------------------------------------------------
CREATE TABLE product_revision (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  product_id             uuid NOT NULL,
  revision               int NOT NULL CHECK (revision > 0),
  snapshot               jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  author_type            text NOT NULL CHECK (author_type IN ('AI', 'USER', 'SYSTEM')),
  author_id              uuid REFERENCES user_account(id),
  change_note            text,
  restored_from_revision int CHECK (restored_from_revision > 0),
  created_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, revision),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT product_revision_user_has_author CHECK (author_type <> 'USER' OR author_id IS NOT NULL),
  CONSTRAINT product_revision_restore_earlier CHECK (restored_from_revision IS NULL OR restored_from_revision < revision)
);
COMMENT ON TABLE product_revision IS 'B4 产品的版本历史（B4-13）：每次修改留一份快照（主数据、各语言文案、变体、价格），可对比；恢复也是生成一个新版本（restored_from_revision 记下恢复自哪一版）。商户角色只能追加、不能改删；随产品删除。规格参数的历史在事实账本里（被替代的旧事实）';
COMMENT ON COLUMN product_revision.author_id IS '做这次修改的商户成员；商户角色下只能是当前登录用户本人';
SELECT app_secure_tenant_table('product_revision', 'SELECT, INSERT');
CREATE TRIGGER product_revision_session_user BEFORE INSERT ON product_revision
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('author_id');

-- ---------------------------------------------------------------------
-- 8. product_asset
-- ---------------------------------------------------------------------
-- 8.1 角色加视频、说明书、光度文件（IES、LDT）。新取值是旧取值的超集，不需要映射数据。
SELECT b_drop_check('product_asset', ARRAY['role', 'DATASHEET']);
ALTER TABLE product_asset ADD CONSTRAINT product_asset_role_check
  CHECK (role IN ('MAIN', 'GALLERY', 'VIDEO', 'DATASHEET', 'MANUAL', 'PHOTOMETRIC', 'CERTIFICATE'));

ALTER TABLE product_asset
  ADD COLUMN variant_id       uuid,
  ADD COLUMN match_method     text CHECK (match_method IN ('FILENAME', 'FOLDER', 'SIMILARITY', 'MANUAL')),
  ADD COLUMN match_confidence numeric(4,3) CHECK (match_confidence BETWEEN 0 AND 1),
  ADD COLUMN confirmed_by     uuid REFERENCES user_account(id),
  ADD COLUMN confirmed_at     timestamptz,
  ADD COLUMN created_at       timestamptz NOT NULL DEFAULT now();
ALTER TABLE product_asset
  ADD CONSTRAINT product_asset_variant_fk FOREIGN KEY (tenant_id, product_id, variant_id)
    REFERENCES product_variant (tenant_id, product_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT product_asset_confirmed_pair CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL));
-- 每个产品（或每个变体）只有一张主图
CREATE UNIQUE INDEX product_asset_one_main ON product_asset (product_id, variant_id) NULLS NOT DISTINCT WHERE role = 'MAIN';
CREATE INDEX product_asset_by_asset ON product_asset (tenant_id, asset_id);

COMMENT ON TABLE product_asset IS 'B4 产品的媒体与文件（B4-06）：主图、图集、视频、规格书、说明书、光度文件（IES、LDT）、证书图；可挂到某个变体。主图与证书图只能用实拍上传的素材，每个产品（变体）一张主图';
COMMENT ON COLUMN product_asset.match_method IS 'B1-10 图片归属的来源：按文件名、所在目录、图像相似度自动建议，或商户手动挂上';
COMMENT ON COLUMN product_asset.match_confidence IS 'B1-10 自动建议的置信度';
COMMENT ON COLUMN product_asset.confirmed_by IS 'B1-10 确认这张图属于这个产品的商户成员；商户角色下只能是当前登录用户本人。未确认的建议不用于公开内容';

-- 8.2 主图、证书图只能是实拍；主图必须是图片，视频角色必须是视频
CREATE FUNCTION trg_product_asset_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  k text;
BEGIN
  SELECT a.kind INTO k FROM asset a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.asset_id;
  IF NOT FOUND THEN
    RETURN NEW;  -- 外键会报
  END IF;
  IF NEW.role IN ('MAIN', 'CERTIFICATE') AND NOT b_asset_is_real(NEW.tenant_id, NEW.asset_id) THEN
    RAISE EXCEPTION '产品主图和证书图只能用实拍上传的素材（AI 生成、AI 编辑、图库图都不行）' USING ERRCODE = '23514';
  END IF;
  IF NEW.role = 'MAIN' AND k <> 'IMAGE' THEN
    RAISE EXCEPTION '产品主图必须是图片' USING ERRCODE = '23514';
  END IF;
  IF NEW.role = 'VIDEO' AND k <> 'VIDEO' THEN
    RAISE EXCEPTION '视频角色必须是视频素材' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_asset_guard BEFORE INSERT OR UPDATE ON product_asset
  FOR EACH ROW EXECUTE FUNCTION trg_product_asset_guard();
CREATE TRIGGER product_asset_session_user BEFORE INSERT OR UPDATE ON product_asset
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('confirmed_by');

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('product_variant', 'TENANT', 'B4', false, false, '规格变体'),
  ('product_copy', 'TENANT', 'B4', false, false, '产品的各语言文案'),
  ('price_tier', 'TENANT', 'B4', false, false, '阶梯价、区间（可公开，挂事实）与成本、底价（永不公开）'),
  ('product_relation', 'TENANT', 'B4', false, false, '产品关联（R2）'),
  ('product_revision', 'TENANT', 'B4', false, false, '产品版本历史；商户只能追加');
UPDATE table_registry SET note = 'B4 产品分类；最多三级，按代码对应行业包品类（0330）' WHERE table_name = 'product_category';
UPDATE table_registry SET note = 'B4 产品主数据；参数都是事实（0330）' WHERE table_name = 'product';
UPDATE table_registry SET note = 'B4 产品媒体；主图与证书图只能用实拍（0330）' WHERE table_name = 'product_asset';


-- ---------- R-131：price_tier 的 (tenant_id, product_id, id) 唯一约束 ----------
ALTER TABLE price_tier ADD CONSTRAINT price_tier_tenant_id_product_id_id_key UNIQUE (tenant_id, product_id, id);


-- ---------- R-095：产品设置（TENANT，B4） ----------
CREATE TABLE product_setting (
  tenant_id      uuid PRIMARY KEY REFERENCES tenant(id) ON DELETE CASCADE,
  price_display  text NOT NULL DEFAULT 'AUTO' CHECK (price_display IN ('AUTO', 'INQUIRY')),
  show_moq       boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
SELECT app_secure_tenant_table('product_setting');
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('product_setting', 'TENANT', 'B4', false, false, 'R-095 产品设置：每租户一行，价格展示 AUTO/INQUIRY');
COMMENT ON TABLE product_setting IS 'B4 产品设置（R-095）：每租户一行；price_display 默认 AUTO';
