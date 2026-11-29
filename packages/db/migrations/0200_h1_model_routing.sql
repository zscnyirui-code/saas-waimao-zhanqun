-- =====================================================================
-- 0200_h1_model_routing.sql · H1 模型网关与模型选择
--
-- 方案 V4.4 把“生产不接 Claude、GPT”（V2.4）改成了双路由（决策 4、29、63、67）：
--   默认走中国厂商的官方接口；非公开数据进境内要有同意书；Claude、GPT 只给核验合资格的商户。
-- 这个文件把这套规则落到数据库上（共用规范第 2 节的三道防线里，数据库是其中一道）：
--   1. model_endpoint  去掉两条按 V2.4 写的约束，加“限制类别”与端点登记项（H1-02、H1-03、H1-21）
--   2. provider_policy 受限供应商的地区政策（H1-04）
--   3. tenant_ai_eligibility  “商户 × 供应商”的资格（H1-05）；不合资格、已撤销不能一步改回合资格
--   4. cn_processing_consent  境内处理同意书（H1-22）
--   5. model_policy    数据级别加 RESTRICTED；按“数据级别 × 资格 × 同意书”配置路由（H1-13）
--   6. model_choice    商户按任务类别选的主模型与备用模型（H1-12）
--   7. model_call      数据级别加 RESTRICTED；计量字段补全；幂等键租户内唯一；写入时由触发器核验三条硬规则（H1-11）
--   8. gateway_key     每个租户在网关上的两把虚拟密钥（H1-23）
--
-- 限制类别 restriction_class 的三个取值（H1-03）：
--   OPEN               开放类：中国境外的端点，所有商户可选（含自托管、百炼国际站新加坡接入点、境外云上的开源权重）
--   CN_HOSTED          官方直连类：模型厂商设在中国境内的官方接口。判据是数据所在地为 CN——
--                      硬规则三管的是“数据进入中国境内”，所以凡是 data_region = 'CN' 的端点一律归这一类
--   RESTRICTED_VENDOR  受限类：有地区政策的供应商（Anthropic、OpenAI 等），只给核验合资格的商户。
--                      判据是该供应商在 provider_policy 里有记录
-- 类别由这两个判据推出，不由登记的人随手填：填错会被拒绝，留空则自动填上。
--
-- 触发器拦下违规写入时用的错误码（应用层据此映射成 packages/core 的错误码）：
--   MG001 → data_level_forbidden   RESTRICTED 数据不送任何第三方模型（硬规则一）
--   MG002 → consent_required       非公开数据进境内端点前没有有效的同意书（硬规则三）
--   MG003 → eligibility_required   受限类端点只给资格为 ELIGIBLE 的商户（硬规则四）
-- 硬规则二（个人数据先脱敏）在入模之前由网关做，数据库看不到正文，不在这里。
-- 硬规则四的后半句（发起者当时身在不支持的地区）由路由函数判断，数据库只存支持名单。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. model_endpoint
-- ---------------------------------------------------------------------

-- 1.1 去掉两条按 V2.4 写的约束：
--     “供应商不得为 Anthropic、OpenAI”——改由限制类别加调用守卫来管（H1-11）；
--     “可处理个人信息的端点不得在中国境内”——V4.4 里个人数据脱敏后与内部资料同等对待，
--     有同意书就可以进境内端点（§4.4、§4.7、决策 63），这条由同意书守卫取代。
DO $$
DECLARE
  c record;
  n int := 0;
BEGIN
  FOR c IN
    SELECT conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint
    WHERE conrelid = 'public.model_endpoint'::regclass AND contype = 'c'
  LOOP
    IF c.def ILIKE '%anthropic%' OR c.def ILIKE '%allows_personal_data%' THEN
      EXECUTE format('ALTER TABLE model_endpoint DROP CONSTRAINT %I', c.conname);
      n := n + 1;
    END IF;
  END LOOP;
  IF n <> 2 THEN
    RAISE EXCEPTION 'model_endpoint 上应该正好有两条待去掉的旧约束，实际找到 % 条', n;
  END IF;
END $$;

-- 1.2 供应商代码一律小写、数据所在地一律两位大写：守卫按这两个字段判断，大小写不能成为漏洞。
--     业务表强制了行级安全，库所有者看不到行，修数据要切到运营角色。
SET LOCAL ROLE app_platform;
UPDATE model_endpoint SET provider = lower(provider) WHERE provider <> lower(provider);
UPDATE model_endpoint SET data_region = upper(data_region) WHERE data_region <> upper(data_region);
RESET ROLE;
ALTER TABLE model_endpoint
  ADD CONSTRAINT model_endpoint_provider_lower_check CHECK (provider = lower(provider)),
  ADD CONSTRAINT model_endpoint_data_region_check CHECK (data_region ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT model_endpoint_input_price_check CHECK (input_price_micros_per_mtok >= 0),
  ADD CONSTRAINT model_endpoint_output_price_check CHECK (output_price_micros_per_mtok >= 0);

-- 1.3 端点登记项（H1-02）与供应商条款台账（H1-21）
ALTER TABLE model_endpoint
  ADD COLUMN restriction_class                  text,
  ADD COLUMN modalities                         text[] NOT NULL DEFAULT ARRAY['TEXT']::text[]
    CHECK (cardinality(modalities) >= 1 AND modalities <@ ARRAY['TEXT','VISION','IMAGE','VIDEO','EMBEDDING']::text[]),
  ADD COLUMN context_window_tokens              int CHECK (context_window_tokens > 0),
  ADD COLUMN cached_input_price_per_mtok_micros bigint CHECK (cached_input_price_per_mtok_micros >= 0),
  ADD COLUMN price_per_image_micros             bigint CHECK (price_per_image_micros >= 0),
  ADD COLUMN price_per_second_micros            bigint CHECK (price_per_second_micros >= 0),
  ADD COLUMN dpa_ref                            text,
  ADD COLUMN trains_on_data                     boolean,
  ADD COLUMN retention_days                     int CHECK (retention_days >= 0),
  ADD COLUMN zero_retention_enabled             boolean,
  ADD COLUMN updated_at                         timestamptz NOT NULL DEFAULT now();

-- 1.4 已有端点补上限制类别：此刻还没有任何受限供应商的记录，所以只分境内与境外
SET LOCAL ROLE app_platform;
UPDATE model_endpoint SET restriction_class = CASE WHEN data_region = 'CN' THEN 'CN_HOSTED' ELSE 'OPEN' END;
RESET ROLE;
ALTER TABLE model_endpoint
  ALTER COLUMN restriction_class SET NOT NULL,
  ADD CONSTRAINT model_endpoint_restriction_class_check CHECK (restriction_class IN ('OPEN', 'CN_HOSTED', 'RESTRICTED_VENDOR')),
  ADD CONSTRAINT model_endpoint_cn_hosted_check CHECK ((restriction_class = 'CN_HOSTED') = (data_region = 'CN'));

COMMENT ON TABLE model_endpoint IS 'H1 模型端点登记（H1-02）：供应商、模型、数据所在地、限制类别、模态、价格、条款。全局配置，只有运营角色能写';
COMMENT ON COLUMN model_endpoint.provider IS '模型厂商的代码，小写。地区政策跟着厂商走：经云厂商转售的 Claude 也写 anthropic';
COMMENT ON COLUMN model_endpoint.restriction_class IS '限制类别（H1-03）：OPEN 开放类 / CN_HOSTED 官方直连类（数据在中国境内）/ RESTRICTED_VENDOR 受限类。由数据所在地和 provider_policy 推出，留空自动填，填错被拒绝';
COMMENT ON COLUMN model_endpoint.modalities IS '支持的模态，取值与 packages/core 的 Modality 一致';
COMMENT ON COLUMN model_endpoint.cached_input_price_per_mtok_micros IS '命中提示缓存的输入价：每百万 token 多少微美元';
COMMENT ON COLUMN model_endpoint.price_per_image_micros IS '图片模型按张计价：每张多少微美元';
COMMENT ON COLUMN model_endpoint.price_per_second_micros IS '视频模型按秒计价：每秒多少微美元';
COMMENT ON COLUMN model_endpoint.dpa_ref IS '条款台账（H1-21）：数据处理条款的出处或文档编号';
COMMENT ON COLUMN model_endpoint.trains_on_data IS '条款台账：供应商是否把输入用于训练；没核对过为空';
COMMENT ON COLUMN model_endpoint.retention_days IS '条款台账：供应商保留输入输出的天数；没核对过为空';
COMMENT ON COLUMN model_endpoint.zero_retention_enabled IS '条款台账：零保留是否已开；没核对过为空';

-- ---------------------------------------------------------------------
-- 2. provider_policy：受限供应商的地区政策（H1-04），每家一条
-- ---------------------------------------------------------------------
CREATE TABLE provider_policy (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider            text NOT NULL UNIQUE CHECK (provider ~ '^[a-z0-9][a-z0-9._-]{0,62}$'),
  display_name        text NOT NULL,
  -- 这家供应商看哪几项：使用者所在地、主体注册地或总部、持股与控制关系
  criteria            text[] NOT NULL
                      CHECK (cardinality(criteria) >= 1
                             AND criteria <@ ARRAY['USER_LOCATION','ENTITY_LOCATION','OWNERSHIP_CONTROL']::text[]),
  -- 支持名单（ISO 3166-1 两位大写）。不在名单里的一律按不支持，名单为空就是谁都不支持
  supported_countries text[] NOT NULL DEFAULT '{}'
                      CHECK (array_position(supported_countries, NULL) IS NULL
                             AND array_to_string(supported_countries, ',') ~ '^([A-Z]{2}(,[A-Z]{2})*)?$'),
  rule_version        text NOT NULL,          -- 我们这边判定规则的版本；资格记录上记下判定时用的是哪一版
  terms_url           text,                   -- 政策原文的出处
  terms_checked_on    date,                   -- 按哪一天的条款登记的（H1-04：接入前按当日条款登记）
  note                text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE provider_policy IS 'H1 受限供应商的地区政策（H1-04）：每家一条。有记录的供应商，它的端点就是受限类，只给资格为 ELIGIBLE 的商户';
SELECT app_secure_platform_table('provider_policy', true);
CREATE TRIGGER provider_policy_touch BEFORE UPDATE ON provider_policy
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 端点的限制类别由“数据所在地”和“供应商有没有地区政策”推出
CREATE FUNCTION trg_model_endpoint_classify() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  has_policy boolean;
  derived    text;
BEGIN
  has_policy := EXISTS (SELECT 1 FROM provider_policy p WHERE p.provider = NEW.provider);
  -- 原来的约束是“不得为 Anthropic、OpenAI”；现在是“这两家必须先登记地区政策”，登记后自动归入受限类
  IF NEW.provider IN ('anthropic', 'openai') AND NOT has_policy THEN
    RAISE EXCEPTION '供应商 % 属于受限类：先在 provider_policy 登记它的地区政策，再登记端点', NEW.provider
      USING ERRCODE = 'check_violation';
  END IF;
  IF has_policy AND NEW.data_region = 'CN' THEN
    RAISE EXCEPTION '受限供应商 % 不能登记中国境内的端点：一个端点只有一个限制类别', NEW.provider
      USING ERRCODE = 'check_violation';
  END IF;
  derived := CASE WHEN NEW.data_region = 'CN' THEN 'CN_HOSTED'
                  WHEN has_policy THEN 'RESTRICTED_VENDOR'
                  ELSE 'OPEN' END;
  IF NEW.restriction_class IS NULL
     OR (TG_OP = 'UPDATE' AND NEW.restriction_class IS NOT DISTINCT FROM OLD.restriction_class) THEN
    NEW.restriction_class := derived;       -- 没填，或者改了别的字段：按规则重新推
  ELSIF NEW.restriction_class <> derived THEN
    RAISE EXCEPTION '端点 % 的限制类别按规则应为 %，不能登记为 %', NEW.key, derived, NEW.restriction_class
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER model_endpoint_classify BEFORE INSERT OR UPDATE ON model_endpoint
  FOR EACH ROW EXECUTE FUNCTION trg_model_endpoint_classify();
CREATE TRIGGER model_endpoint_touch BEFORE UPDATE ON model_endpoint
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 新登记一家受限供应商时，它已有的端点立刻归入受限类
CREATE FUNCTION trg_provider_policy_reclassify() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE model_endpoint SET restriction_class = NULL WHERE provider = NEW.provider;
  RETURN NULL;
END $$;
CREATE TRIGGER provider_policy_reclassify AFTER INSERT ON provider_policy
  FOR EACH ROW EXECUTE FUNCTION trg_provider_policy_reclassify();

-- 政策记录不能改名；还有端点的供应商不能删（删了，它的端点就成了谁都能用的开放类）
CREATE FUNCTION trg_provider_policy_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.provider <> OLD.provider THEN
      RAISE EXCEPTION '供应商代码不能改：% → %', OLD.provider, NEW.provider USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM model_endpoint e WHERE e.provider = OLD.provider) THEN
    RAISE EXCEPTION '供应商 % 还有端点，不能删除它的地区政策', OLD.provider USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER provider_policy_guard BEFORE UPDATE OR DELETE ON provider_policy
  FOR EACH ROW EXECUTE FUNCTION trg_provider_policy_guard();

-- ---------------------------------------------------------------------
-- 3. tenant_ai_eligibility：“商户 × 供应商”的资格（H1-05、A4-09）
--    取值与流转见 packages/core/src/state-machines.ts 的 aiEligibilityMachine。
--    没有记录等同 UNKNOWN，UNKNOWN 等同不合资格（H1-08：不设临时资格）。
-- ---------------------------------------------------------------------
CREATE TABLE tenant_ai_eligibility (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  provider      text NOT NULL REFERENCES provider_policy(provider),
  status        text NOT NULL DEFAULT 'UNKNOWN'
                CHECK (status IN ('UNKNOWN', 'ELIGIBLE', 'INELIGIBLE', 'REVOKED')),
  basis         text,                          -- 依据：按哪几项、怎么判的
  evidence      jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(evidence) = 'array'),
  rule_version  text,                          -- 判定时用的规则版本（provider_policy.rule_version）
  decided_at    timestamptz,                   -- 判定时间
  decided_by    uuid REFERENCES user_account(id),   -- 判定的平台员工；规则自动判定为空
  review_due_on date,                          -- 复核日期：过了这一天，资格不再算数，等系统把它改回 UNKNOWN
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider),
  UNIQUE (tenant_id, id),
  -- 有了结论就要有据可查（决策 89）
  CHECK (status = 'UNKNOWN' OR (basis IS NOT NULL AND rule_version IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status <> 'ELIGIBLE' OR (review_due_on IS NOT NULL AND jsonb_array_length(evidence) > 0))
);
COMMENT ON TABLE tenant_ai_eligibility IS 'H1 模型使用资格（H1-05）：按“商户 × 供应商”逐条记录，附依据、证据、规则版本、判定时间、复核日期。商户只读，由平台员工或规则写入。清理依据：decided_at，随租户删除';
COMMENT ON COLUMN tenant_ai_eligibility.basis IS 'PII：可能写到所有者、实际控制人的所在地（H1-06）。不进日志、不进模型';
COMMENT ON COLUMN tenant_ai_eligibility.evidence IS '证据清单：只放编号与摘要（如企业验证案卷、文件的编号），不放证件内容——那些是 RESTRICTED，留在企业验证的存储里';
SELECT app_secure_tenant_table('tenant_ai_eligibility', 'SELECT');
CREATE TRIGGER tenant_ai_eligibility_touch BEFORE UPDATE ON tenant_ai_eligibility
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE INDEX tenant_ai_eligibility_review_due ON tenant_ai_eligibility (review_due_on) WHERE status = 'ELIGIBLE';

-- 状态流转（aiEligibilityMachine）：合资格只能从“未知”判定而来。不合资格、已撤销的，
-- 要先由平台员工重新核验、改回 UNKNOWN，不能一步改回 ELIGIBLE——H1-08 不设临时资格，每次合资格都要有一次完整的核验。
-- 没有记录等同 UNKNOWN，所以新插入的记录可以直接是任何结论；记录的租户和供应商不能换。
CREATE FUNCTION trg_tenant_ai_eligibility_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.provider <> OLD.provider THEN
    RAISE EXCEPTION '资格记录的租户和供应商不能改' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'ELIGIBLE' AND OLD.status IN ('INELIGIBLE', 'REVOKED') THEN
    RAISE EXCEPTION '资格不能从 % 直接改成 ELIGIBLE：先由平台员工重新核验，改回 UNKNOWN', OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tenant_ai_eligibility_transition BEFORE UPDATE ON tenant_ai_eligibility
  FOR EACH ROW EXECUTE FUNCTION trg_tenant_ai_eligibility_transition();

-- ---------------------------------------------------------------------
-- 4. cn_processing_consent：境内处理同意书（H1-22）
--    写明哪几类数据、由哪些供应商处理；记录签署人、时间、版本；随时可以撤回。
--    签了以后内容不能改，只能撤回；要换内容（比如多了一家供应商）就撤回旧的、签一份新的。
-- ---------------------------------------------------------------------
CREATE TABLE cn_processing_consent (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  doc_version text NOT NULL,                   -- 同意书文本的版本
  data_levels text[] NOT NULL                  -- 同意交给境内端点处理的数据级别（公开内容不需要同意）
              CHECK (cardinality(data_levels) >= 1 AND data_levels <@ ARRAY['INTERNAL','PERSONAL']::text[]),
  providers   text[] NOT NULL                  -- 同意书里写明的供应商代码（与 model_endpoint.provider 对应）
              CHECK (cardinality(providers) >= 1 AND array_position(providers, NULL) IS NULL),
  signed_by   uuid NOT NULL REFERENCES user_account(id),
  signed_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz,
  revoked_by  uuid REFERENCES user_account(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
  CHECK (revoked_at IS NULL OR revoked_at >= signed_at)
);
-- 每个租户同时只有一份有效的同意书
CREATE UNIQUE INDEX cn_processing_consent_one_active ON cn_processing_consent (tenant_id) WHERE revoked_at IS NULL;
COMMENT ON TABLE cn_processing_consent IS 'H1 境内处理同意书（H1-22）：非公开数据进中国境内端点的依据。revoked_at 为空即有效；签署后只能撤回，不能改内容';
SELECT app_secure_tenant_table('cn_processing_consent', 'SELECT, INSERT, UPDATE');

CREATE FUNCTION trg_cn_processing_consent_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- 商户自己签：签署人就是当前登录的成员，不能替别人签
    IF current_user = 'app_user' AND NEW.signed_by IS DISTINCT FROM app_user_id() THEN
      RAISE EXCEPTION '同意书的签署人必须是当前登录的成员' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION '已撤回的同意书不能再改；要恢复请重新签一份' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.doc_version, NEW.data_levels, NEW.providers, NEW.signed_by, NEW.signed_at, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.doc_version, OLD.data_levels, OLD.providers, OLD.signed_by, OLD.signed_at, OLD.created_at) THEN
    RAISE EXCEPTION '同意书签署后只能撤回，不能修改内容' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.revoked_at IS NOT NULL AND current_user = 'app_user' AND NEW.revoked_by IS DISTINCT FROM app_user_id() THEN
    RAISE EXCEPTION '同意书的撤回人必须是当前登录的成员' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cn_processing_consent_guard BEFORE INSERT OR UPDATE ON cn_processing_consent
  FOR EACH ROW EXECUTE FUNCTION trg_cn_processing_consent_guard();

-- ---------------------------------------------------------------------
-- 守卫共用的两个判断。以调用者的身份执行（受行级安全约束）：看不到就是没有，按拒绝处理。
-- ---------------------------------------------------------------------
CREATE FUNCTION app_tenant_ai_eligible(p_tenant_id uuid, p_provider text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM tenant_ai_eligibility t
    WHERE t.tenant_id = p_tenant_id AND t.provider = p_provider
      AND t.status = 'ELIGIBLE' AND t.review_due_on >= current_date)
$$;
COMMENT ON FUNCTION app_tenant_ai_eligible(uuid, text) IS 'H1 这个租户对这家受限供应商此刻是否合资格：状态为 ELIGIBLE 且没过复核日期';

CREATE FUNCTION app_cn_consent_covers(p_tenant_id uuid, p_provider text, p_data_level text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM cn_processing_consent c
    WHERE c.tenant_id = p_tenant_id AND c.revoked_at IS NULL
      AND p_data_level = ANY (c.data_levels) AND p_provider = ANY (c.providers))
$$;
COMMENT ON FUNCTION app_cn_consent_covers(uuid, text, text) IS 'H1 这个租户有没有一份有效的同意书，覆盖了这个数据级别和这家供应商';

REVOKE ALL ON FUNCTION app_tenant_ai_eligible(uuid, text), app_cn_consent_covers(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_tenant_ai_eligible(uuid, text), app_cn_consent_covers(uuid, text, text) TO app_user, app_platform;

-- ---------------------------------------------------------------------
-- 5. model_policy：平台的路由配置。每个任务按“数据级别 × 资格 × 同意书”配置主端点与备用端点（H1-13）
-- ---------------------------------------------------------------------
-- 5.1 数据级别加 RESTRICTED（取值见 packages/core/src/data-level.ts）
DO $$
DECLARE
  c record;
  n int := 0;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.model_policy'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%data_level%'
  LOOP
    EXECUTE format('ALTER TABLE model_policy DROP CONSTRAINT %I', c.conname);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN
    RAISE EXCEPTION 'model_policy 上应该正好有一条 data_level 的取值约束，实际找到 % 条', n;
  END IF;
END $$;
ALTER TABLE model_policy
  ADD CONSTRAINT model_policy_data_level_check CHECK (data_level IN ('PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED'));

-- 5.2 两个条件列：这条路由要求租户有同意书、要求租户合资格。
--     路由函数从“要求最多、租户又都满足”的那一条取起；两个都为假的是谁都能走的底线路由。
ALTER TABLE model_policy
  ADD COLUMN requires_cn_consent  boolean NOT NULL DEFAULT false,
  ADD COLUMN requires_eligibility boolean NOT NULL DEFAULT false,
  ADD COLUMN updated_at           timestamptz NOT NULL DEFAULT now();

-- 已有的路由里，把非公开数据指向境内端点的，标成“要求同意书”（原来没有这个概念）
SET LOCAL ROLE app_platform;
UPDATE model_policy p SET requires_cn_consent = true
WHERE p.data_level <> 'PUBLIC'
  AND EXISTS (SELECT 1 FROM model_endpoint e
              WHERE e.id IN (p.primary_endpoint_id, p.fallback_endpoint_id) AND e.restriction_class = 'CN_HOSTED');
RESET ROLE;

-- 5.3 唯一键从“任务 × 数据级别”扩成“任务 × 数据级别 × 同意书 × 资格”
DO $$
DECLARE
  c record;
  n int := 0;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.model_policy'::regclass AND contype = 'u'
      AND pg_get_constraintdef(oid) = 'UNIQUE (task_key, data_level)'
  LOOP
    EXECUTE format('ALTER TABLE model_policy DROP CONSTRAINT %I', c.conname);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN
    RAISE EXCEPTION 'model_policy 上应该正好有一条 (task_key, data_level) 的唯一约束，实际找到 % 条', n;
  END IF;
END $$;
ALTER TABLE model_policy
  ADD CONSTRAINT model_policy_route_key UNIQUE (task_key, data_level, requires_cn_consent, requires_eligibility);

COMMENT ON TABLE model_policy IS 'H1 平台的模型路由配置（H1-13）：每个任务按“数据级别 × 资格 × 同意书”配置主端点与备用端点。全局配置，只有运营角色能写';
COMMENT ON COLUMN model_policy.requires_cn_consent IS '这条路由只给有有效境内处理同意书的租户用。把非公开数据指向境内端点的路由必须为真';
COMMENT ON COLUMN model_policy.requires_eligibility IS '这条路由只给对所用受限供应商合资格的租户用。用到受限类端点的路由必须为真';

-- 5.4 路由配置本身不许违反硬规则：配置错了，在登记时就拦下，而不是等到某次调用
CREATE FUNCTION trg_model_policy_route_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  eid uuid;
  e   record;
BEGIN
  IF NOT NEW.enabled THEN
    RETURN NEW;                                -- 停用的路由不校验；重新启用时校验
  END IF;
  FOREACH eid IN ARRAY ARRAY[NEW.primary_endpoint_id, NEW.fallback_endpoint_id] LOOP
    CONTINUE WHEN eid IS NULL;
    SELECT key, hosting, restriction_class INTO e FROM model_endpoint WHERE id = eid;
    IF NOT FOUND THEN                          -- 看不到端点就无从核验：按拒绝处理
      RAISE EXCEPTION '端点 % 不存在，或当前角色看不到它', eid USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF NEW.data_level = 'RESTRICTED' AND NOT (e.hosting = 'SELF_HOSTED' AND e.restriction_class = 'OPEN') THEN
      RAISE EXCEPTION '路由 %（RESTRICTED）不能用端点 %：高敏数据不送任何第三方模型', NEW.task_key, e.key
        USING ERRCODE = 'MG001';
    END IF;
    IF e.restriction_class = 'CN_HOSTED' AND NEW.data_level <> 'PUBLIC' AND NOT NEW.requires_cn_consent THEN
      RAISE EXCEPTION '路由 %（%）把非公开数据指向境内端点 %，必须标成 requires_cn_consent', NEW.task_key, NEW.data_level, e.key
        USING ERRCODE = 'MG002';
    END IF;
    IF e.restriction_class = 'RESTRICTED_VENDOR' AND NOT NEW.requires_eligibility THEN
      RAISE EXCEPTION '路由 % 用到受限类端点 %，必须标成 requires_eligibility', NEW.task_key, e.key
        USING ERRCODE = 'MG003';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER model_policy_route_guard BEFORE INSERT OR UPDATE ON model_policy
  FOR EACH ROW EXECUTE FUNCTION trg_model_policy_route_guard();
CREATE TRIGGER model_policy_touch BEFORE UPDATE ON model_policy
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 5.5 端点的类别或托管方式变了（改了数据所在地、供应商新登记了地区政策）：
--     因此变得不合规的路由先停用，等运营改好再启用。宁可没有路由，不留一条指错地方的。
CREATE FUNCTION trg_model_endpoint_requalify_policies() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE model_policy p SET enabled = false
  WHERE p.enabled
    AND NEW.id IN (p.primary_endpoint_id, p.fallback_endpoint_id)
    AND ((p.data_level = 'RESTRICTED' AND NOT (NEW.hosting = 'SELF_HOSTED' AND NEW.restriction_class = 'OPEN'))
      OR (NEW.restriction_class = 'CN_HOSTED' AND p.data_level <> 'PUBLIC' AND NOT p.requires_cn_consent)
      OR (NEW.restriction_class = 'RESTRICTED_VENDOR' AND NOT p.requires_eligibility));
  RETURN NULL;
END $$;
CREATE TRIGGER model_endpoint_requalify_policies AFTER UPDATE ON model_endpoint
  FOR EACH ROW
  WHEN (OLD.restriction_class IS DISTINCT FROM NEW.restriction_class OR OLD.hosting IS DISTINCT FROM NEW.hosting)
  EXECUTE FUNCTION trg_model_endpoint_requalify_policies();

-- ---------------------------------------------------------------------
-- 6. model_choice：商户按任务类别各选一个主模型和一个备用模型（H1-12、H1-13）
--    任务类别：建站与写作、对话改站与助手、回复草稿、站点客服、图片、视频，
--    以及三项检查类：声明扫描、闸门里用到模型的检查、垃圾询盘过滤。
--    没有记录的类别按平台的“标准”预设走。
-- ---------------------------------------------------------------------
CREATE TABLE model_choice (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  task_category        text NOT NULL
                       CHECK (task_category IN ('SITE_WRITING', 'SITE_EDIT_ASSISTANT', 'REPLY_DRAFT', 'SITE_CHAT',
                                                'IMAGE', 'VIDEO', 'CHECK_CLAIM_SCAN', 'CHECK_GATE', 'CHECK_SPAM_FILTER')),
  primary_endpoint_id  uuid NOT NULL REFERENCES model_endpoint(id),
  fallback_endpoint_id uuid REFERENCES model_endpoint(id),
  updated_by           uuid REFERENCES user_account(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, task_category),
  UNIQUE (tenant_id, id),
  CHECK (fallback_endpoint_id IS NULL OR fallback_endpoint_id <> primary_endpoint_id)
);
COMMENT ON TABLE model_choice IS 'H1 商户按任务类别选的主模型与备用模型（H1-12）。每个类别一行；选受限类端点要先合资格';
SELECT app_secure_tenant_table('model_choice');
CREATE TRIGGER model_choice_touch BEFORE UPDATE ON model_choice
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 核验通过之前选不了受限类（H1-08）。资格以后被撤销时，已有的选择留着，由路由函数和调用守卫拦。
CREATE FUNCTION trg_model_choice_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  eid uuid;
  e   record;
BEGIN
  FOREACH eid IN ARRAY ARRAY[NEW.primary_endpoint_id, NEW.fallback_endpoint_id] LOOP
    CONTINUE WHEN eid IS NULL;
    SELECT key, provider, restriction_class INTO e FROM model_endpoint WHERE id = eid;
    IF NOT FOUND THEN
      RAISE EXCEPTION '端点 % 不存在，或当前角色看不到它', eid USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF e.restriction_class = 'RESTRICTED_VENDOR' AND NOT app_tenant_ai_eligible(NEW.tenant_id, e.provider) THEN
      RAISE EXCEPTION '端点 % 属于受限类，租户对供应商 % 的资格不是 ELIGIBLE，不能选', e.key, e.provider
        USING ERRCODE = 'MG003';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER model_choice_guard BEFORE INSERT OR UPDATE OF tenant_id, primary_endpoint_id, fallback_endpoint_id ON model_choice
  FOR EACH ROW EXECUTE FUNCTION trg_model_choice_guard();

-- ---------------------------------------------------------------------
-- 7. model_call：每次模型调用的计量（H1-16），以及写入时的守卫（H1-11）
-- ---------------------------------------------------------------------
-- 7.1 数据级别加 RESTRICTED
DO $$
DECLARE
  c record;
  n int := 0;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.model_call'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%data_level%'
  LOOP
    EXECUTE format('ALTER TABLE model_call DROP CONSTRAINT %I', c.conname);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN
    RAISE EXCEPTION 'model_call 上应该正好有一条 data_level 的取值约束，实际找到 % 条', n;
  END IF;
END $$;
ALTER TABLE model_call
  ADD CONSTRAINT model_call_data_level_check CHECK (data_level IN ('PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED'));

-- 7.2 计量字段补全：缓存命中的输入、图片张数、音视频秒数；幂等键；供别的表做组合外键的唯一键
ALTER TABLE model_call
  ADD COLUMN cached_input_tokens int NOT NULL DEFAULT 0 CHECK (cached_input_tokens >= 0),
  ADD COLUMN image_count         int NOT NULL DEFAULT 0 CHECK (image_count >= 0),
  ADD COLUMN media_seconds       numeric(12,3) NOT NULL DEFAULT 0 CHECK (media_seconds >= 0),
  ADD COLUMN idempotency_key     text,
  ADD CONSTRAINT model_call_tenant_id_id_key UNIQUE (tenant_id, id),
  ADD CONSTRAINT model_call_idempotency_key UNIQUE (tenant_id, idempotency_key);
-- 调用记录是计费的依据（H1-16），重放不能记两次：网关每次都带幂等键（ModelRequest.idempotencyKey 必填），
-- 数据库按租户唯一。基线表新加的列按约定可空（别的段的断言脚本照常能写），但不许是空串：空串会让不相干的调用互相“去重”
ALTER TABLE model_call
  ADD CONSTRAINT model_call_idempotency_key_check CHECK (length(idempotency_key) BETWEEN 1 AND 200);

COMMENT ON TABLE model_call IS 'H1 每次模型调用的计量（H1-16）：端点、任务、数据级别、提示词版本、实际用量、成本、延迟、结果。不存提示词与回复正文。写入时由触发器核验三条硬规则（H1-11）。保留 13 个月，清理依据 created_at';
COMMENT ON COLUMN model_call.cached_input_tokens IS '命中提示缓存的输入 token 数（包含在 input_tokens 之内，单独列出是因为价格不同）';
COMMENT ON COLUMN model_call.image_count IS '图片模型：生成或编辑的张数';
COMMENT ON COLUMN model_call.media_seconds IS '视频模型：生成的秒数';
COMMENT ON COLUMN model_call.idempotency_key IS '每次实际发往供应商的调用一个键，租户内唯一：同一个键重放不会记两次。重试、切到备用端点各用自己的键。网关写入时必带；列本身可空是基线表加列的约定';

-- 7.3 守卫：按“数据级别 × 端点类别”和“商户资格 × 端点类别”核验。不符直接报错，这次写入不成立。
CREATE FUNCTION trg_model_call_admission() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  e record;
BEGIN
  SELECT key, provider, hosting, restriction_class INTO e FROM model_endpoint WHERE id = NEW.endpoint_id;
  IF NOT FOUND THEN                            -- 看不到端点就无从核验：按拒绝处理，不放行
    RAISE EXCEPTION 'model_call 被拒绝：端点 % 不存在，或当前角色看不到它', NEW.endpoint_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  -- 硬规则一：RESTRICTED 数据不送任何第三方模型，只能记在自托管的端点上
  IF NEW.data_level = 'RESTRICTED' AND NOT (e.hosting = 'SELF_HOSTED' AND e.restriction_class = 'OPEN') THEN
    RAISE EXCEPTION 'model_call 被拒绝：RESTRICTED 数据不送任何第三方模型（端点 %）', e.key
      USING ERRCODE = 'MG001';
  END IF;
  -- 硬规则三：非公开数据进入中国境内的端点之前，租户必须有有效的同意书
  IF e.restriction_class = 'CN_HOSTED' AND NEW.data_level <> 'PUBLIC'
     AND NOT app_cn_consent_covers(NEW.tenant_id, e.provider, NEW.data_level) THEN
    RAISE EXCEPTION 'model_call 被拒绝：租户没有覆盖 % 数据、供应商 % 的有效境内处理同意书（端点 %）', NEW.data_level, e.provider, e.key
      USING ERRCODE = 'MG002';
  END IF;
  -- 硬规则四：受限类只给核验合资格的商户
  IF e.restriction_class = 'RESTRICTED_VENDOR' AND NOT app_tenant_ai_eligible(NEW.tenant_id, e.provider) THEN
    RAISE EXCEPTION 'model_call 被拒绝：租户对供应商 % 的资格不是 ELIGIBLE（端点 %）', e.provider, e.key
      USING ERRCODE = 'MG003';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER model_call_admission BEFORE INSERT OR UPDATE OF tenant_id, endpoint_id, data_level ON model_call
  FOR EACH ROW EXECUTE FUNCTION trg_model_call_admission();

-- ---------------------------------------------------------------------
-- 8. gateway_key：每个租户在网关上的两把虚拟密钥（H1-23，第二道防线）
--    一把挂境内端点，一把挂境外端点；资格或同意被撤回时由平台同步改白名单。
-- ---------------------------------------------------------------------
CREATE TABLE gateway_key (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  scope                 text NOT NULL CHECK (scope IN ('CN', 'OVERSEAS')),
  external_key_id       text NOT NULL UNIQUE,  -- 网关里这把密钥的标识（不是密钥本身）
  key_enc               bytea NOT NULL,        -- 虚拟密钥的密文
  allowed_endpoint_keys text[] NOT NULL DEFAULT '{}',   -- 这把密钥上挂的端点（model_endpoint.key），上次同步时的快照
  status                text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
  synced_at             timestamptz,           -- 上次把白名单同步到网关的时间
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, scope),
  UNIQUE (tenant_id, id)
);
COMMENT ON TABLE gateway_key IS 'H1 租户在模型网关上的虚拟密钥（H1-23）：境内、境外各一把，密钥上挂模型白名单。商户只读，由开户编排和平台同步任务写入';
COMMENT ON COLUMN gateway_key.key_enc IS '高敏：应用层加密后的密文，不存明文，不进日志、不进模型';
SELECT app_secure_tenant_table('gateway_key', 'SELECT');
CREATE TRIGGER gateway_key_touch BEFORE UPDATE ON gateway_key
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('provider_policy',       'PLATFORM', 'H1', false, false, '受限供应商的地区政策；商户可读'),
  ('tenant_ai_eligibility', 'TENANT',   'H1', false, false, '商户只读，由平台员工或规则写入'),
  ('cn_processing_consent', 'TENANT',   'H1', false, false, '签署后只能撤回，不能改内容；商户不能删'),
  ('model_choice',          'TENANT',   'H1', false, false, NULL),
  ('gateway_key',           'TENANT',   'H1', false, false, '商户只读；key_enc 是密文');


-- ---------- §6“修改” R-062：数据级别含 RESTRICTED；端点有限制类别 ----------
DO $$
DECLARE r record; n int;
BEGIN
  FOR r IN SELECT con.conname, con.conrelid::regclass::text AS tbl
    FROM pg_constraint con
    WHERE con.contype = 'c' AND con.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = con.conrelid AND a.attname = 'data_level')]
      AND con.conrelid IN ('model_policy'::regclass, 'model_call'::regclass)
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END $$;
ALTER TABLE model_policy ADD CONSTRAINT model_policy_data_level_check
  CHECK (data_level IN ('PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED'));
ALTER TABLE model_call ADD CONSTRAINT model_call_data_level_check
  CHECK (data_level IN ('PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED'));
