-- =====================================================================
-- 0340_b2_fact_ledger.sql · B2 事实账本
-- 模块卡“数据”：fact、fact_evidence、fact_usage、certificate；方案 §6“新增 certificate、fact_evidence”。
-- 目标：所有对外内容的唯一事实来源。模型能读，不能写成“已确认”。
--
--   * certificate   证书管理（B2-09）：编号、标准、发证机构、适用型号、有效期、持证人。
--                   与证书类事实的关系：
--                     - certificate 是证书这份文件的管理记录（证书墙、到期提醒、一致性检查的依据），本身不对外显示；
--                     - 对外显示的是事实：主体为 CERTIFICATE、subject_id 指向这张证书的事实（例如“持有某认证”），
--                       一律高风险，确认前要有通过一致性检查的证据，有效期不晚于证书的到期日，到期自动过期（B2-10）；
--                     - 产品层面的认证声明（主体 PRODUCT 或 VARIANT）经 fact_evidence（kind = CERTIFICATE）引用证书，
--                       确认时有效期同样被截到证书的到期日；
--                     - 证书的到期日提前（被撤销、改正）时，依赖它的已确认事实的有效期同步提前；
--                     - 持证人不是本公司时只能说“由持证工厂生产”，除非上传了授权书（数据库约束）。
--   * fact          · 主体类型、来源类型、风险等级取 packages/core/src/fact.ts 的 FACT_SUBJECT_TYPES、FACT_ORIGINS、
--                     FACT_RISK_LEVELS；旧来源 CONSULTANT_INPUT 并入 OWNER_INPUT。
--                   · 值必须带类型标签 t，形状与 core 的 factValueSchema 一致（R-013）。基线注释里的无标签写法
--                     （{"n":…}、{"text":…}、{"min","max"}、{"list":[…]}）在写入时补上标签，补不出的照样被拒。
--                   · 抽取和导入的事实必须有原文件（B2-02）；原文件被删时不随之删除，记下“出处已删除”的时刻（B1-13）。
--                   · 风险等级（B2-04）：取行业包属性字典与租户自定义属性里的等级、品类的高风险规则（B6-06）作为下限，
--                     证书类与客户案例一律高风险——写入方给低了也会被抬上来。
--                   · 确认（B2-03）：只能是人。商户角色下确认人必须是当前登录用户本人，并且是有“事实确认”权限的成员
--                     （所有者、管理员、编辑）；工作流与模型在商户角色下没有登录用户，所以确认不了。
--                     高风险事实确认前必须有通过一致性检查的证据（B2-05、B2-06）。不能确认已经过期的事实。
--                   · 状态只按 core 的 factMachine 流转；已确认与已结束的事实内容冻结（有效期只能提前），
--                     要改就新建一条候选事实、确认后替代旧的。
--                   · 主体是产品、变体、证书时，经生成列挂外键：不可能指向别的租户或不存在的主体，主体删除时事实随之删除。
--                   · “同一主体同一属性只能有一条已确认事实”的唯一索引保留；“已确认必须有确认人和确认时间”的约束保留。
--   * fact_evidence 证据（B2-05、B2-06、B2-09、B6-05）：证据文件或证书 + 一致性检查的结果。
--                   检查结果只有平台角色（检查程序）能写，商户角色只能挂证据、写备注、删证据。
--   * fact_usage    使用追踪（B2-11）：原来只能指向 site_spec_version；改成记录页面版本、帖子、报价、回复对事实的引用
--                   （consumer_type + consumer_id + json_pointer，取值与 packages/core 的 FactUsageRecorder 一致）；
--                   旧列 spec_version_id 保留为可空。指向别的域新表的外键由集成时加。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. certificate
-- ---------------------------------------------------------------------
CREATE TABLE certificate (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  scheme_code           text NOT NULL CHECK (scheme_code ~ '^[A-Z0-9][A-Z0-9_]{1,31}$'),
  cert_number           text NOT NULL CHECK (btrim(cert_number) <> ''),
  standard              text,
  issuer                text,
  applicable_models     text[] NOT NULL DEFAULT '{}',
  holder_name           text NOT NULL CHECK (btrim(holder_name) <> ''),
  holder_is_self        boolean NOT NULL DEFAULT false,
  authorization_file_id uuid,
  claim_scope           text NOT NULL DEFAULT 'MADE_BY_HOLDER' CHECK (claim_scope IN ('AS_HOLDER', 'MADE_BY_HOLDER')),
  valid_from            date,
  valid_until           date,
  source_file_id        uuid,
  display_asset_id      uuid,
  recognized            jsonb CHECK (recognized IS NULL OR jsonb_typeof(recognized) = 'object'),
  created_by            uuid REFERENCES user_account(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- 同一张证书只登记一次
  UNIQUE (tenant_id, scheme_code, cert_number),
  FOREIGN KEY (tenant_id, authorization_file_id) REFERENCES source_file (tenant_id, id) ON DELETE SET NULL (authorization_file_id),
  FOREIGN KEY (tenant_id, source_file_id) REFERENCES source_file (tenant_id, id) ON DELETE SET NULL (source_file_id),
  FOREIGN KEY (tenant_id, display_asset_id) REFERENCES asset (tenant_id, id) ON DELETE SET NULL (display_asset_id),
  CONSTRAINT certificate_validity_order CHECK (valid_from IS NULL OR valid_until IS NULL OR valid_until > valid_from),
  -- B2-09：持证人不是本公司时，只允许“由持证工厂生产”之类的表述，或要求上传授权书
  CONSTRAINT certificate_claim_scope CHECK (claim_scope = 'MADE_BY_HOLDER' OR holder_is_self OR authorization_file_id IS NOT NULL)
);
CREATE INDEX certificate_expiring ON certificate (tenant_id, valid_until) WHERE valid_until IS NOT NULL;
COMMENT ON TABLE certificate IS 'B2 证书管理（B2-09）：证书文件的管理记录，供证书墙、到期提醒（30 天、7 天，B2-10）与一致性检查用，本身不对外显示。对外显示的是主体为 CERTIFICATE、subject_id 指向这里的事实（一律高风险）；产品的认证声明经 fact_evidence 引用这里。依赖它的事实，有效期不晚于它的到期日';
COMMENT ON COLUMN certificate.scheme_code IS '认证种类代码，如 CE、UL、ETL、FCC、UKCA、RCM、PSE、ENERGY_STAR、DLC（与 cert_matrix.cert_code 同一套写法）';
COMMENT ON COLUMN certificate.standard IS '依据的标准，如 EN 60598-1:2015';
COMMENT ON COLUMN certificate.issuer IS '发证机构；CE 这类自我声明的标志没有发证机构（B6-05）';
COMMENT ON COLUMN certificate.applicable_models IS '证书上写的适用型号，一致性检查时与产品、变体的型号核对（B2-05）';
COMMENT ON COLUMN certificate.holder_name IS '证书上的持证人';
COMMENT ON COLUMN certificate.holder_is_self IS '持证人是不是本公司（一致性检查与公司档案核对的结论）';
COMMENT ON COLUMN certificate.authorization_file_id IS 'B2-09 持证人不是本公司时的授权书；授权书被删时自动改回“由持证工厂生产”的表述';
COMMENT ON COLUMN certificate.claim_scope IS 'B2-09 对外怎么说：AS_HOLDER 以本公司名义（要么持证人就是本公司，要么有授权书）；MADE_BY_HOLDER 只能说“由持证工厂生产”';
COMMENT ON COLUMN certificate.valid_until IS '到期日：到期当天起不可对外使用（R-001）。改早了，依赖它的已确认事实的有效期同步提前';
COMMENT ON COLUMN certificate.display_asset_id IS '证书墙上展示的证书图，只能是实拍上传的素材';
COMMENT ON COLUMN certificate.recognized IS 'B2-05 从证书文件识别出的编号、持证人、型号、有效期，一致性检查拿它与登记的内容和事实核对';
COMMENT ON COLUMN certificate.created_by IS '登记这张证书的商户成员；商户角色下只能是当前登录用户本人';
SELECT app_secure_tenant_table('certificate');

CREATE FUNCTION trg_certificate_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- 授权书没了（被删或被清空），而持证人又不是本公司：退回“由持证工厂生产”的表述
  IF NEW.authorization_file_id IS NULL AND NOT NEW.holder_is_self AND NEW.claim_scope = 'AS_HOLDER'
     AND TG_OP = 'UPDATE' AND OLD.authorization_file_id IS NOT NULL THEN
    NEW.claim_scope := 'MADE_BY_HOLDER';
  END IF;
  IF NEW.display_asset_id IS NOT NULL AND NOT b_asset_is_real(NEW.tenant_id, NEW.display_asset_id) THEN
    RAISE EXCEPTION '证书图只能用实拍上传的素材' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER certificate_guard BEFORE INSERT OR UPDATE ON certificate
  FOR EACH ROW EXECUTE FUNCTION trg_certificate_guard();
CREATE TRIGGER certificate_session_user BEFORE INSERT OR UPDATE ON certificate
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('created_by');
CREATE TRIGGER certificate_touch BEFORE UPDATE ON certificate
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 证书图正在用的素材不能改成非实拍（并入 0320 的检查）
CREATE OR REPLACE FUNCTION trg_asset_origin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.origin IS DISTINCT FROM OLD.origin THEN
    IF NEW.origin = 'UPLOADED' THEN
      RAISE EXCEPTION '素材的来源不能从 % 改成实拍上传', OLD.origin USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM product_asset pa
               WHERE pa.tenant_id = NEW.tenant_id AND pa.asset_id = NEW.id AND pa.role IN ('MAIN', 'CERTIFICATE'))
       OR EXISTS (SELECT 1 FROM certificate c WHERE c.tenant_id = NEW.tenant_id AND c.display_asset_id = NEW.id) THEN
      RAISE EXCEPTION '素材正被用作产品主图、证书图，不能改成非实拍' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------
-- 2. fact
-- ---------------------------------------------------------------------
-- 2.1 事实值：基线写法补标签；带标签的按 core 的 factValueSchema 校验形状
CREATE FUNCTION b_fact_value_upgrade(v jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN v IS NULL OR jsonb_typeof(v) <> 'object' OR v ? 't' THEN v
    WHEN v ? 'n'                 THEN jsonb_build_object('t', 'number') || v
    WHEN v ? 'text'              THEN jsonb_build_object('t', 'text') || v
    WHEN v ? 'min' OR v ? 'max'  THEN jsonb_build_object('t', 'range') || v
    WHEN v ? 'list'              THEN jsonb_build_object('t', 'list', 'items', v -> 'list') || (v - 'list')
    ELSE v
  END
$$;

CREATE FUNCTION b_fact_value_ok(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  t       text;
  allowed text[];
  d       date;
BEGIN
  IF v IS NULL OR jsonb_typeof(v) <> 'object' OR NOT (v ? 't') OR jsonb_typeof(v -> 't') <> 'string' THEN
    RETURN false;
  END IF;
  t := v ->> 't';
  allowed := CASE t
    WHEN 'text'    THEN ARRAY['t', 'text', 'lang']
    WHEN 'number'  THEN ARRAY['t', 'n', 'unit']
    WHEN 'range'   THEN ARRAY['t', 'min', 'max', 'unit']
    WHEN 'enum'    THEN ARRAY['t', 'code']
    WHEN 'date'    THEN ARRAY['t', 'date']
    WHEN 'boolean' THEN ARRAY['t', 'b']
    WHEN 'list'    THEN ARRAY['t', 'items']
  END;
  IF allowed IS NULL THEN
    RETURN false;
  END IF;
  -- 与 core 的 strictObject 一样：不认识的键一律不收
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v) AS k WHERE NOT (k = ANY (allowed))) THEN
    RETURN false;
  END IF;
  IF v ? 'unit' AND NOT (jsonb_typeof(v -> 'unit') = 'string' AND length(v ->> 'unit') BETWEEN 1 AND 32) THEN
    RETURN false;
  END IF;
  -- 注意：缺了键时 jsonb_typeof 得到空值，而 CHECK 把空值当作通过。下面一律用 IS DISTINCT FROM 或 coalesce 兜成 false
  IF t = 'text' THEN
    RETURN coalesce(jsonb_typeof(v -> 'text') = 'string' AND length(v ->> 'text') BETWEEN 1 AND 4000
                    AND (NOT v ? 'lang' OR (jsonb_typeof(v -> 'lang') = 'string' AND length(v ->> 'lang') BETWEEN 2 AND 12)), false);
  ELSIF t = 'number' THEN
    RETURN coalesce(jsonb_typeof(v -> 'n') = 'number', false);
  ELSIF t = 'range' THEN
    IF NOT (v ? 'min' OR v ? 'max') THEN RETURN false; END IF;
    IF v ? 'min' AND jsonb_typeof(v -> 'min') <> 'number' THEN RETURN false; END IF;
    IF v ? 'max' AND jsonb_typeof(v -> 'max') <> 'number' THEN RETURN false; END IF;
    RETURN NOT (v ? 'min' AND v ? 'max') OR (v ->> 'min')::numeric <= (v ->> 'max')::numeric;
  ELSIF t = 'enum' THEN
    RETURN coalesce(jsonb_typeof(v -> 'code') = 'string' AND (v ->> 'code') ~ '^[a-z0-9][a-z0-9_-]{0,63}$', false);
  ELSIF t = 'date' THEN
    IF jsonb_typeof(v -> 'date') IS DISTINCT FROM 'string' OR (v ->> 'date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RETURN false; END IF;
    BEGIN
      d := (v ->> 'date')::date;
    EXCEPTION WHEN OTHERS THEN
      RETURN false;
    END;
    RETURN coalesce(to_char(d, 'YYYY-MM-DD') = v ->> 'date', false);
  ELSIF t = 'boolean' THEN
    RETURN coalesce(jsonb_typeof(v -> 'b') = 'boolean', false);
  ELSE  -- list
    IF jsonb_typeof(v -> 'items') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
    IF jsonb_array_length(v -> 'items') NOT BETWEEN 1 AND 200 THEN RETURN false; END IF;
    RETURN NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v -> 'items') AS e
      WHERE NOT ((jsonb_typeof(e) = 'string' AND length(e #>> '{}') BETWEEN 1 AND 400) OR jsonb_typeof(e) = 'number'));
  END IF;
END $$;

-- 2.2 先把旧数据映射成新取值（业务表强制了行级安全，库所有者看不到行，切到运营角色）
SET LOCAL ROLE app_platform;
UPDATE fact SET origin = 'OWNER_INPUT' WHERE origin = 'CONSULTANT_INPUT';
UPDATE fact SET value = b_fact_value_upgrade(value) WHERE jsonb_typeof(value) = 'object' AND NOT (value ? 't');
RESET ROLE;

-- 2.3 换约束（约束名从系统表里查）
SELECT b_drop_check('fact', ARRAY['origin', 'CONSULTANT_INPUT']);
ALTER TABLE fact ADD CONSTRAINT fact_origin_check
  CHECK (origin IN ('OWNER_INPUT', 'EXTRACTED', 'IMPORTED', 'DERIVED'));
SELECT b_drop_check('fact', ARRAY['subject_type', 'FACTORY']);
ALTER TABLE fact ADD CONSTRAINT fact_subject_type_check
  CHECK (subject_type IN ('COMPANY', 'BRAND', 'PRODUCT', 'VARIANT', 'CERTIFICATE', 'CASE', 'FACTORY'));
-- 基线：CHECK (origin <> 'EXTRACTED' OR source_file_id IS NOT NULL)。扩到“导入”，并允许原文件被删除之后的状态
SELECT b_drop_check('fact', ARRAY['EXTRACTED', 'source_file_id']);
-- 原文件被删时事实不跟着删，外键改成只把 source_file_id 置空
SELECT b_drop_fk('fact', 'source_file');

-- 2.4 新列
ALTER TABLE fact
  ADD COLUMN risk_level        text NOT NULL DEFAULT 'MEDIUM' CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH')),
  ADD COLUMN source_deleted_at timestamptz,
  ADD COLUMN derivation        jsonb CHECK (derivation IS NULL OR jsonb_typeof(derivation) = 'object'),
  ADD COLUMN product_id        uuid GENERATED ALWAYS AS (CASE WHEN subject_type = 'PRODUCT' THEN subject_id END) STORED,
  ADD COLUMN variant_id        uuid GENERATED ALWAYS AS (CASE WHEN subject_type = 'VARIANT' THEN subject_id END) STORED,
  ADD COLUMN certificate_id    uuid GENERATED ALWAYS AS (CASE WHEN subject_type = 'CERTIFICATE' THEN subject_id END) STORED;

ALTER TABLE fact
  ADD CONSTRAINT fact_source_file_fk FOREIGN KEY (tenant_id, source_file_id)
    REFERENCES source_file (tenant_id, id) ON DELETE SET NULL (source_file_id),
  ADD CONSTRAINT fact_product_fk FOREIGN KEY (tenant_id, product_id)
    REFERENCES product (tenant_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fact_variant_fk FOREIGN KEY (tenant_id, variant_id)
    REFERENCES product_variant (tenant_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fact_certificate_fk FOREIGN KEY (tenant_id, certificate_id)
    REFERENCES certificate (tenant_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT fact_value_typed CHECK (value ? 't' AND b_fact_value_ok(value)),
  -- B2-02：抽取和导入的事实必须关联原文件；原文件后来被删除的，记有删除时刻（B1-13）
  ADD CONSTRAINT fact_sourced_origin_has_file
    CHECK (origin NOT IN ('EXTRACTED', 'IMPORTED') OR source_file_id IS NOT NULL OR source_deleted_at IS NOT NULL),
  ADD CONSTRAINT fact_source_deleted_means_no_file CHECK (source_deleted_at IS NULL OR source_file_id IS NULL),
  -- 换算来的事实要说清楚从哪些事实、按什么规则换算（B2-02）
  ADD CONSTRAINT fact_derived_has_derivation CHECK (origin <> 'DERIVED' OR derivation IS NOT NULL);

CREATE INDEX fact_by_source_file ON fact (tenant_id, source_file_id) WHERE source_file_id IS NOT NULL;
CREATE INDEX fact_source_deleted ON fact (tenant_id) WHERE source_deleted_at IS NOT NULL;
CREATE INDEX fact_by_product ON fact (tenant_id, product_id) WHERE product_id IS NOT NULL;
CREATE INDEX fact_by_variant ON fact (tenant_id, variant_id) WHERE variant_id IS NOT NULL;
CREATE INDEX fact_by_certificate ON fact (tenant_id, certificate_id) WHERE certificate_id IS NOT NULL;

COMMENT ON TABLE fact IS 'B2 事实账本：所有对外内容的唯一事实来源。只有 CONFIRMED 且未过期的才能被发布（B2-12）；确认只能是人（商户角色下确认人必须是当前登录用户本人、且有事实确认权限），高风险事实确认前要有通过一致性检查的证据；已确认的事实内容冻结，改值要新建候选事实再替代';
COMMENT ON COLUMN fact.subject_type IS 'B2-01 主体：COMPANY 公司（subject_id 为空）、BRAND 品牌、PRODUCT 产品、VARIANT 规格变体、CERTIFICATE 证书、CASE 客户案例、FACTORY 工厂。取值与 packages/core 的 FACT_SUBJECT_TYPES 一致';
COMMENT ON COLUMN fact.subject_id IS '主体编号。PRODUCT、VARIANT、CERTIFICATE 经生成列 product_id、variant_id、certificate_id 挂外键（同租户、主体删除时事实随之删除）；BRAND、CASE、FACTORY 目前没有对应的表，不挂外键';
COMMENT ON COLUMN fact.attribute_key IS '属性键：行业包属性字典（attribute_def.key）或租户自定义属性（custom_attribute_def.key，以 x_ 开头）';
COMMENT ON COLUMN fact.value IS 'B2-01 带类型标签的值：{"t":"text","text":…,"lang"?} / {"t":"number","n":…,"unit"?} / {"t":"range","min"?,"max"?,"unit"?} / {"t":"enum","code":…} / {"t":"date","date":"YYYY-MM-DD"} / {"t":"boolean","b":…} / {"t":"list","items":[…]}，与 packages/core 的 factValueSchema 一致（R-013）。基线的无标签写法在写入时补上标签';
COMMENT ON COLUMN fact.unit IS '基线保留的列；单位以 value 里的 unit 为准';
COMMENT ON COLUMN fact.origin IS 'B2-02 来源：OWNER_INPUT 商户录入（基线的 CONSULTANT_INPUT 已并入）、EXTRACTED 从文件抽取、IMPORTED 从旧站或店铺导入、DERIVED 由其他事实换算。取值与 packages/core 的 FACT_ORIGINS 一致';
COMMENT ON COLUMN fact.risk_level IS 'B2-04 风险等级：LOW 颜色、尺寸；MEDIUM 功率、材质、起订量、交期；HIGH 认证证书、专利、产能、成立年份、客户案例、原产地、“最大”“第一”。写入时按属性字典、自定义属性、品类升级规则抬到下限，证书类与客户案例一律 HIGH；已确认后不再变。取值与 packages/core 的 FACT_RISK_LEVELS 一致';
COMMENT ON COLUMN fact.source_region IS '出处在原文里的位置：PDF 与图片是页内坐标框，表格是 {"sheet":…,"row":…,"col":…}（B1-08、B1-15）';
COMMENT ON COLUMN fact.source_deleted_at IS 'B1-13 原文件被删除的时刻（外键把 source_file_id 置空时自动记下）。再没有别的有效证据的事实即“证据缺失”，要列出受影响的页面';
COMMENT ON COLUMN fact.derivation IS 'B2-02 换算来的事实的依据：{"from":[事实编号…],"rule":"…"}';
COMMENT ON COLUMN fact.valid_until IS '到期日：到期当天起不可对外使用（R-001），由定时任务改为 EXPIRED。依赖证书的事实，确认时截到证书的到期日';
COMMENT ON COLUMN fact.confirmed_by IS 'B2-03 确认人：只能是有事实确认权限的成员（所有者、管理员、编辑）；商户角色下只能是当前登录用户本人';

-- 2.5 风险等级的下限
CREATE FUNCTION b_fact_risk_floor(p_tenant uuid, p_subject_type text, p_subject_id uuid, p_key text) RETURNS text
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_rank     int := 0;     -- 0 LOW、1 MEDIUM、2 HIGH
  v_version  uuid;
  v_product  uuid;
  v_tcat     uuid;
  v_code     text;
  v_pcat     uuid;
  v_chain    uuid[] := '{}';
  v_level    text;
  i          int;
BEGIN
  -- 证书与客户案例一律高风险（B2-04）
  IF p_subject_type IN ('CERTIFICATE', 'CASE') THEN
    RETURN 'HIGH';
  END IF;
  -- 租户锁定的行业包版本（tenant.industry_pack + industry_pack_version）
  SELECT pv.id INTO v_version
  FROM tenant t
  JOIN industry_pack ip ON ip.code = t.industry_pack
  JOIN pack_version pv ON pv.pack_id = ip.id AND pv.version = t.industry_pack_version
  WHERE t.id = p_tenant;
  IF v_version IS NOT NULL THEN
    SELECT a.risk_level INTO v_level FROM attribute_def a WHERE a.pack_version_id = v_version AND a.key = p_key;
    v_rank := greatest(v_rank, CASE v_level WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 1 ELSE 0 END);
    -- 产品所在的分类往上找到第一个对应了行业包品类的，再取该品类及其上级（B6-06 的品类升级规则）
    IF p_subject_type = 'PRODUCT' THEN
      v_product := p_subject_id;
    ELSIF p_subject_type = 'VARIANT' THEN
      SELECT v.product_id INTO v_product FROM product_variant v WHERE v.tenant_id = p_tenant AND v.id = p_subject_id;
    END IF;
    IF v_product IS NOT NULL THEN
      SELECT p.category_id INTO v_tcat FROM product p WHERE p.tenant_id = p_tenant AND p.id = v_product;
      i := 0;
      WHILE v_tcat IS NOT NULL AND v_code IS NULL AND i < 3 LOOP
        SELECT c.pack_category_code, c.parent_id INTO v_code, v_tcat FROM product_category c WHERE c.tenant_id = p_tenant AND c.id = v_tcat;
        i := i + 1;
      END LOOP;
      IF v_code IS NOT NULL THEN
        SELECT pc.id INTO v_pcat FROM pack_category pc WHERE pc.pack_version_id = v_version AND pc.code = v_code;
        i := 0;
        WHILE v_pcat IS NOT NULL AND i < 3 LOOP
          v_chain := v_chain || v_pcat;
          SELECT pc.parent_id INTO v_pcat FROM pack_category pc WHERE pc.id = v_pcat;
          i := i + 1;
        END LOOP;
      END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM claim_rule cr
               WHERE cr.pack_version_id = v_version AND cr.kind = 'RISK_ESCALATION' AND cr.attribute_key = p_key
                 AND (cr.pack_category_id IS NULL OR cr.pack_category_id = ANY (v_chain))) THEN
      v_rank := 2;
    END IF;
  END IF;
  -- 租户自定义属性（默认中风险，B6-07）
  SELECT c.risk_level INTO v_level FROM custom_attribute_def c WHERE c.tenant_id = p_tenant AND c.key = p_key;
  IF FOUND THEN
    v_rank := greatest(v_rank, CASE v_level WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 1 ELSE 0 END);
  END IF;
  RETURN (ARRAY['LOW', 'MEDIUM', 'HIGH'])[v_rank + 1];
END $$;

-- 2.6 守门的触发器
CREATE FUNCTION trg_fact_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_floor     text;
  v_cap       date;
  v_confirm   boolean;
  v_unfrozen  text[] := ARRAY['status', 'valid_until', 'source_file_id', 'source_deleted_at', 'updated_at',
                              'product_id', 'variant_id', 'certificate_id'];
BEGIN
  -- 1) 基线写法的值补上类型标签（补不出的交给 CHECK 拒绝）
  NEW.value := b_fact_value_upgrade(NEW.value);

  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('DRAFT', 'CONFIRMED') THEN
      RAISE EXCEPTION '新事实只能是候选（DRAFT），或由人当场确认（CONFIRMED），不能是 %', NEW.status USING ERRCODE = '23514';
    END IF;
    IF NEW.source_deleted_at IS NOT NULL THEN
      RAISE EXCEPTION '新事实不能带“出处已删除”的标记' USING ERRCODE = '23514';
    END IF;
  ELSE
    -- 2) 状态只按 factMachine 流转：DRAFT → CONFIRMED、REJECTED；CONFIRMED → SUPERSEDED、EXPIRED
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
         (OLD.status = 'DRAFT' AND NEW.status IN ('CONFIRMED', 'REJECTED'))
      OR (OLD.status = 'CONFIRMED' AND NEW.status IN ('SUPERSEDED', 'EXPIRED'))) THEN
      RAISE EXCEPTION '事实的状态不能从 % 改成 %', OLD.status, NEW.status USING ERRCODE = '23514';
    END IF;
    -- 拒绝同样只能是人：商户角色下要有登录用户，并且他有事实确认权限
    IF OLD.status = 'DRAFT' AND NEW.status = 'REJECTED' AND current_user = 'app_user'
       AND NOT b_member_has_role(NEW.tenant_id, app_user_id(), ARRAY['fact.manage']) THEN
      RAISE EXCEPTION '候选事实只能由有事实确认权限的人拒绝（工作流和模型不能拒绝）' USING ERRCODE = '42501';
    END IF;
    -- 3) 原文件被删除（外键置空）时记下时刻；这个标记不能另外伪造
    IF OLD.source_file_id IS NOT NULL AND NEW.source_file_id IS NULL AND NEW.source_deleted_at IS NULL THEN
      NEW.source_deleted_at := now();
    END IF;
    IF NEW.source_deleted_at IS DISTINCT FROM OLD.source_deleted_at
       AND NOT (OLD.source_file_id IS NOT NULL AND NEW.source_file_id IS NULL)
       AND NOT (OLD.status = 'DRAFT' AND NEW.source_deleted_at IS NULL AND NEW.source_file_id IS NOT NULL) THEN
      RAISE EXCEPTION '“出处已删除”的标记只在原文件被删除时记下' USING ERRCODE = '23514';
    END IF;
    -- 4) 已确认与已结束的事实：内容冻结；有效期只能提前；出处只能因原文件删除而清空
    IF OLD.status <> 'DRAFT' THEN
      IF (to_jsonb(NEW) - v_unfrozen) IS DISTINCT FROM (to_jsonb(OLD) - v_unfrozen) THEN
        RAISE EXCEPTION '已确认或已结束的事实不能改内容；要改请新建一条候选事实，确认后替代这一条' USING ERRCODE = '23514';
      END IF;
      IF NEW.source_file_id IS DISTINCT FROM OLD.source_file_id AND NEW.source_file_id IS NOT NULL THEN
        RAISE EXCEPTION '已确认或已结束的事实不能换出处' USING ERRCODE = '23514';
      END IF;
      IF NEW.valid_until IS DISTINCT FROM OLD.valid_until
         AND (OLD.status <> 'CONFIRMED' OR NEW.valid_until IS NULL OR (OLD.valid_until IS NOT NULL AND NEW.valid_until > OLD.valid_until)) THEN
        RAISE EXCEPTION '已确认的事实只能把有效期提前，不能延长或取消' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  -- 5) 风险等级的下限（新事实与候选事实；已确认的不再变）
  --    写入的取值本身不合法时不替它纠正，交给 CHECK 拒绝
  IF (TG_OP = 'INSERT' OR OLD.status = 'DRAFT') AND NEW.risk_level IN ('LOW', 'MEDIUM', 'HIGH') THEN
    v_floor := b_fact_risk_floor(NEW.tenant_id, NEW.subject_type, NEW.subject_id, NEW.attribute_key);
    IF (CASE v_floor WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 1 ELSE 0 END)
       > (CASE NEW.risk_level WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 1 ELSE 0 END) THEN
      NEW.risk_level := v_floor;
    END IF;
  END IF;

  -- 6) 变成已确认的这一刻
  v_confirm := NEW.status = 'CONFIRMED' AND (TG_OP = 'INSERT' OR OLD.status <> 'CONFIRMED');
  IF v_confirm AND NEW.confirmed_by IS NOT NULL AND NEW.confirmed_at IS NOT NULL THEN
    -- 只有人能确认：商户角色下确认人就是当前登录用户本人
    IF current_user = 'app_user' AND (app_is_program_session() OR NEW.confirmed_by <> app_user_id()) THEN
      RAISE EXCEPTION '事实只能由当前登录的人本人确认（工作流和模型不能确认事实）' USING ERRCODE = '42501';
    END IF;
    -- 确认人必须是这个租户里有事实确认权限的成员（权限矩阵“资料上传、事实确认”：所有者、管理员、编辑）
    IF NOT b_member_has_role(NEW.tenant_id, NEW.confirmed_by, ARRAY['fact.manage']) THEN
      RAISE EXCEPTION '确认人不是这个租户里有事实确认权限的成员' USING ERRCODE = '42501';
    END IF;
    -- 高风险事实：要有通过一致性检查、而且文件或证书还在的证据（B2-05、B2-06）
    IF NEW.risk_level = 'HIGH' AND NOT EXISTS (
         SELECT 1 FROM fact_evidence e
         WHERE e.tenant_id = NEW.tenant_id AND e.fact_id = NEW.id AND e.check_status = 'PASSED'
           AND (e.source_file_id IS NOT NULL OR e.certificate_id IS NOT NULL)) THEN
      RAISE EXCEPTION '高风险事实确认前必须有通过一致性检查的证据' USING ERRCODE = '23514';
    END IF;
    -- 依赖证书的事实：有效期截到证书的到期日（B2-10）
    SELECT least(
             (SELECT c.valid_until FROM certificate c
              WHERE NEW.subject_type = 'CERTIFICATE' AND c.tenant_id = NEW.tenant_id AND c.id = NEW.subject_id),
             (SELECT min(c.valid_until) FROM fact_evidence e
              JOIN certificate c ON c.tenant_id = e.tenant_id AND c.id = e.certificate_id
              WHERE e.tenant_id = NEW.tenant_id AND e.fact_id = NEW.id AND e.check_status = 'PASSED'))
      INTO v_cap;
    IF v_cap IS NOT NULL THEN
      NEW.valid_until := least(coalesce(NEW.valid_until, v_cap), v_cap);
    END IF;
    -- 已经过期的不能确认（到期当天起就不可用，R-001）
    IF NEW.valid_until IS NOT NULL AND NEW.valid_until <= current_date THEN
      RAISE EXCEPTION '这条事实的有效期已过（%），不能确认', NEW.valid_until USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fact_guard BEFORE INSERT OR UPDATE ON fact
  FOR EACH ROW EXECUTE FUNCTION trg_fact_guard();
CREATE TRIGGER fact_touch BEFORE UPDATE ON fact
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 3. fact_evidence
-- ---------------------------------------------------------------------
CREATE TABLE fact_evidence (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  fact_id        uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('CERTIFICATE', 'TEST_REPORT', 'ORIGIN_PROOF', 'AUTHORIZATION_LETTER',
                                               'PURCHASE_PROOF', 'DIRECTORY_LISTING', 'PATENT', 'REGISTRATION', 'OTHER')),
  source_file_id uuid,
  certificate_id uuid,
  note           text,
  check_status   text NOT NULL DEFAULT 'PENDING' CHECK (check_status IN ('PENDING', 'PASSED', 'FAILED')),
  check_result   jsonb CHECK (check_result IS NULL OR jsonb_typeof(check_result) = 'object'),
  checked_at     timestamptz,
  created_by     uuid REFERENCES user_account(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, fact_id) REFERENCES fact (tenant_id, id) ON DELETE CASCADE,
  -- 证据文件、证书被删时证据记录保留（看得出曾经有过、检查结论是什么），但不再算数
  FOREIGN KEY (tenant_id, source_file_id) REFERENCES source_file (tenant_id, id) ON DELETE SET NULL (source_file_id),
  FOREIGN KEY (tenant_id, certificate_id) REFERENCES certificate (tenant_id, id) ON DELETE SET NULL (certificate_id),
  CONSTRAINT fact_evidence_checked_time CHECK ((check_status = 'PENDING') = (checked_at IS NULL)),
  CONSTRAINT fact_evidence_result_when_checked CHECK (check_status = 'PENDING' OR check_result IS NOT NULL)
);
CREATE INDEX fact_evidence_by_fact ON fact_evidence (tenant_id, fact_id);
CREATE INDEX fact_evidence_by_file ON fact_evidence (tenant_id, source_file_id) WHERE source_file_id IS NOT NULL;
CREATE INDEX fact_evidence_by_certificate ON fact_evidence (tenant_id, certificate_id) WHERE certificate_id IS NOT NULL;
COMMENT ON TABLE fact_evidence IS 'B2 事实的证据（B2-05、B2-06、B2-09、B6-05）：证据文件或证书，加一致性检查的结论。高风险事实确认前必须有一条 PASSED、且文件或证书还在的证据。一致性检查的结论只有平台角色（检查程序）能写；商户角色能挂证据、改备注、删证据';
COMMENT ON COLUMN fact_evidence.kind IS 'CERTIFICATE 认证证书（必须指向 certificate）；TEST_REPORT 检测报告；ORIGIN_PROOF 原产地证或等效证明（B2-06）；AUTHORIZATION_LETTER 授权书（B2-09）；PURCHASE_PROOF 采购或授权证明（品牌光源、驱动，B6-05）；DIRECTORY_LISTING 公开名录的截取（Energy Star、DLC）；PATENT 专利证书；REGISTRATION 登记证明；OTHER 其他。与 claim_rule.required_evidence 同一套取值';
COMMENT ON COLUMN fact_evidence.check_status IS 'B2-05 一致性检查：证书编号、持证人、型号、有效期与识别结果是否相符。PENDING 未检查、PASSED 相符、FAILED 不符（明细在 check_result）';
COMMENT ON COLUMN fact_evidence.created_by IS '挂上这份证据的商户成员；商户角色下只能是当前登录用户本人';
-- 商户：读、删全表；写入与修改按列授权，一致性检查的三列不给
SELECT app_secure_tenant_table('fact_evidence', 'SELECT, DELETE');
GRANT INSERT (id, tenant_id, fact_id, kind, source_file_id, certificate_id, note, created_by) ON fact_evidence TO app_user;
GRANT UPDATE (note) ON fact_evidence TO app_user;

CREATE FUNCTION trg_fact_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF num_nonnulls(NEW.source_file_id, NEW.certificate_id) = 0 THEN
    RAISE EXCEPTION '证据必须指向一份文件或一张证书' USING ERRCODE = '23514';
  END IF;
  IF NEW.kind = 'CERTIFICATE' AND NEW.certificate_id IS NULL THEN
    RAISE EXCEPTION '证书类证据必须指向登记过的证书' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fact_evidence_guard BEFORE INSERT ON fact_evidence
  FOR EACH ROW EXECUTE FUNCTION trg_fact_evidence_guard();
CREATE TRIGGER fact_evidence_session_user BEFORE INSERT OR UPDATE ON fact_evidence
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('created_by');

-- 证书的到期日提前了：依赖它的已确认事实的有效期同步提前（有效期只许提前，见 fact_guard）
CREATE FUNCTION trg_certificate_expiry_propagate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.valid_until IS NOT NULL AND (OLD.valid_until IS NULL OR NEW.valid_until < OLD.valid_until) THEN
    UPDATE fact f SET valid_until = NEW.valid_until
    WHERE f.tenant_id = NEW.tenant_id AND f.status = 'CONFIRMED'
      AND (f.valid_until IS NULL OR f.valid_until > NEW.valid_until)
      AND (f.certificate_id = NEW.id
           OR EXISTS (SELECT 1 FROM fact_evidence e
                      WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.certificate_id = NEW.id AND e.check_status = 'PASSED'));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER certificate_expiry_propagate AFTER UPDATE OF valid_until ON certificate
  FOR EACH ROW EXECUTE FUNCTION trg_certificate_expiry_propagate();

-- ---------------------------------------------------------------------
-- 4. fact_usage
-- ---------------------------------------------------------------------
ALTER TABLE fact_usage ALTER COLUMN spec_version_id DROP NOT NULL;
ALTER TABLE fact_usage
  ADD COLUMN consumer_type text CHECK (consumer_type IN ('PAGE_VERSION', 'SOCIAL_POST', 'QUOTE', 'REPLY')),
  ADD COLUMN consumer_id   uuid,
  ADD COLUMN created_at    timestamptz NOT NULL DEFAULT now();
ALTER TABLE fact_usage
  ADD CONSTRAINT fact_usage_consumer_pair CHECK ((consumer_type IS NULL) = (consumer_id IS NULL)),
  ADD CONSTRAINT fact_usage_has_consumer CHECK (consumer_type IS NOT NULL OR spec_version_id IS NOT NULL),
  ADD CONSTRAINT fact_usage_json_pointer CHECK (json_pointer = '' OR json_pointer LIKE '/%');
-- 同一份内容的同一个位置只引用一条事实（FactUsageRecorder.replaceUsages 整份替换）
CREATE UNIQUE INDEX fact_usage_consumer_uq ON fact_usage (tenant_id, consumer_type, consumer_id, json_pointer) WHERE consumer_type IS NOT NULL;
COMMENT ON TABLE fact_usage IS 'B2 使用追踪（B2-11）：哪份内容的哪个位置引用了哪条事实。事实被替代、过期时据此列出受影响的页面、帖子、报价、回复并一键同步（B3 验收“档案里的数字改动后，引用它的页面进入待同步清单”）';
COMMENT ON COLUMN fact_usage.consumer_type IS '引用方的种类：PAGE_VERSION 页面版本、SOCIAL_POST 帖子、QUOTE 报价、REPLY 回复。取值与 packages/core 的 FactUsageRecorder 一致';
COMMENT ON COLUMN fact_usage.consumer_id IS '引用方的编号（page_version、social_post、quote、reply_draft 在别的域，外键由集成时按种类加）';
COMMENT ON COLUMN fact_usage.spec_version_id IS '基线的旧列：只能指向 site_spec_version（已废弃，拆成 page 与 page_version）。保留为可空，新写入用 consumer_type + consumer_id';
COMMENT ON COLUMN fact_usage.json_pointer IS 'RFC 6901 JSON Pointer，相对于引用方内容的根，例如 /content/3/props/specs/0';
CREATE INDEX fact_usage_by_consumer ON fact_usage (tenant_id, consumer_type, consumer_id) WHERE consumer_type IS NOT NULL;

-- 由 (consumer_type, consumer_id) 推出的四个引用列：写入方照旧只填那两列，数据库算出这几列，
-- 集成时（0950）在它们上面挂指向别的域新表的外键（同 knowledge_chunk 的做法），本段只建列和索引
ALTER TABLE fact_usage
  ADD COLUMN page_version_id uuid GENERATED ALWAYS AS (CASE WHEN consumer_type = 'PAGE_VERSION' THEN consumer_id END) STORED,
  ADD COLUMN social_post_id  uuid GENERATED ALWAYS AS (CASE WHEN consumer_type = 'SOCIAL_POST' THEN consumer_id END) STORED,
  ADD COLUMN quote_id        uuid GENERATED ALWAYS AS (CASE WHEN consumer_type = 'QUOTE' THEN consumer_id END) STORED,
  ADD COLUMN reply_draft_id  uuid GENERATED ALWAYS AS (CASE WHEN consumer_type = 'REPLY' THEN consumer_id END) STORED;
CREATE INDEX fact_usage_by_page_version ON fact_usage (tenant_id, page_version_id) WHERE page_version_id IS NOT NULL;
CREATE INDEX fact_usage_by_social_post ON fact_usage (tenant_id, social_post_id) WHERE social_post_id IS NOT NULL;
CREATE INDEX fact_usage_by_quote ON fact_usage (tenant_id, quote_id) WHERE quote_id IS NOT NULL;
CREATE INDEX fact_usage_by_reply_draft ON fact_usage (tenant_id, reply_draft_id) WHERE reply_draft_id IS NOT NULL;
COMMENT ON COLUMN fact_usage.page_version_id IS '由 consumer_type、consumer_id 推出，不能直接写；外键 → page_version（C 域）由集成时加';
COMMENT ON COLUMN fact_usage.social_post_id IS '由 consumer_type、consumer_id 推出，不能直接写；外键 → social_post（F 域）由集成时加';
COMMENT ON COLUMN fact_usage.quote_id IS '由 consumer_type、consumer_id 推出，不能直接写；外键 → quote（E 域）由集成时加';
COMMENT ON COLUMN fact_usage.reply_draft_id IS '由 consumer_type、consumer_id 推出，不能直接写；外键 → reply_draft（D 域）由集成时加';
COMMENT ON COLUMN fact.source_quote IS 'PII：资料原文的片段，可能含个人数据；随事实删除（原文件删除时片段保留，作为这条事实的出处说明）';

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('certificate', 'TENANT', 'B2', false, false, '证书管理记录；对外显示的是主体为 CERTIFICATE 的事实'),
  ('fact_evidence', 'TENANT', 'B2', false, false, '事实的证据与一致性检查；检查结论只有平台能写');
UPDATE table_registry SET note = 'B2 事实账本；只有人能确认、高风险要证据、已确认的冻结（0340）' WHERE table_name = 'fact';
UPDATE table_registry SET note = 'B2 使用追踪；consumer_type + consumer_id，旧列 spec_version_id 可空（0340）' WHERE table_name = 'fact_usage';


-- ---------- R-098：事实推导来源（TENANT，B2） ----------
CREATE TABLE fact_derivation_source (
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  fact_id         uuid NOT NULL,
  source_fact_id  uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (fact_id, source_fact_id),
  CONSTRAINT fact_derivation_source_not_self CHECK (fact_id <> source_fact_id),
  CONSTRAINT fact_derivation_source_fact_fkey FOREIGN KEY (tenant_id, fact_id)
    REFERENCES fact (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fact_derivation_source_source_fkey FOREIGN KEY (tenant_id, source_fact_id)
    REFERENCES fact (tenant_id, id)
);
SELECT app_secure_tenant_table('fact_derivation_source');
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('fact_derivation_source', 'TENANT', 'B2', false, false, 'R-098 事实推导来源：fact_id 随事实级联删，source_fact_id 限制删除，禁止自引用');
COMMENT ON TABLE fact_derivation_source IS 'B2 事实推导来源（R-098）：哪些来源事实推导出了这条事实';
