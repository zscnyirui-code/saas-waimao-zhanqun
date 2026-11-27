-- =====================================================================
-- 0207_h1_presets_caps.sql · H1 模型预设与保护性上限
--
-- 两个本轮功能点，模块卡的“数据”一栏没有列出对应的表，别的编号段也没有建；没有表就落不了地：
--   model_preset     “标准”“高质量”两个预设（H1-12，决策 82）：每个预设按任务类别各定一个主模型和一个备用模型。
--                    商户一键套用 = 把预设复制成自己的 model_choice；没选过的类别按“标准”走，所以新商户默认就是“标准”。
--                    预设里用了哪些模型，由价目表页面读这张表列在表下（A5-04）
--   model_spend_cap  保护性上限（H1-15；运营台“模型管理”里的预算，I1-05）：在钱包余额和商户预算（A5 的 budget）之外，
--                    平台另设的每租户、每任务、每日的上限，以及全平台总闸。防的是程序失控烧钱，不是商户自己的预算
--   gateway_key.daily_budget_micros  网关上每把密钥的每日预算（H1-15 的又一道闸），记下上次同步到网关的值
-- 金额一律是美元 micros（ADR-0006）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. model_preset
-- ---------------------------------------------------------------------
CREATE TABLE model_preset (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  preset_key           text NOT NULL CHECK (preset_key IN ('STANDARD', 'HIGH_QUALITY')),
  -- 任务类别：与 model_choice.task_category 是同一套取值
  task_category        text NOT NULL
                       CHECK (task_category IN ('SITE_WRITING', 'SITE_EDIT_ASSISTANT', 'REPLY_DRAFT', 'SITE_CHAT',
                                                'IMAGE', 'VIDEO', 'CHECK_CLAIM_SCAN', 'CHECK_GATE', 'CHECK_SPAM_FILTER')),
  primary_endpoint_id  uuid NOT NULL REFERENCES model_endpoint(id),
  fallback_endpoint_id uuid REFERENCES model_endpoint(id),
  updated_by           uuid REFERENCES user_account(id),     -- 改动的平台员工
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (preset_key, task_category),
  CHECK (fallback_endpoint_id IS NULL OR fallback_endpoint_id <> primary_endpoint_id)
);
COMMENT ON TABLE model_preset IS 'H1 模型预设（H1-12）：“标准”“高质量”两个预设各按任务类别定一个主模型和一个备用模型。商户一键套用即复制成自己的 model_choice；没选过的类别按“标准”走。“标准”是所有商户的默认，不能用受限类端点。全局配置，商户可读，只有运营角色能写';
COMMENT ON COLUMN model_preset.preset_key IS 'STANDARD 标准（新商户的默认，默认全部走厂商官方接口）/ HIGH_QUALITY 高质量（可含受限类端点，套用时要合资格）';
SELECT app_secure_platform_table('model_preset', true);
CREATE TRIGGER model_preset_touch BEFORE UPDATE ON model_preset
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 新商户默认用“标准”，而核验通过之前选不了受限类（H1-08）：“标准”的主备端点都不能是受限类。
-- “高质量”可以有受限类端点：套用时由 model_choice 的守卫核验资格。
CREATE FUNCTION trg_model_preset_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  eid uuid;
  e   record;
BEGIN
  FOREACH eid IN ARRAY ARRAY[NEW.primary_endpoint_id, NEW.fallback_endpoint_id] LOOP
    CONTINUE WHEN eid IS NULL;
    SELECT key, restriction_class INTO e FROM model_endpoint WHERE id = eid;
    IF NOT FOUND THEN                          -- 看不到端点就无从核验：按拒绝处理
      RAISE EXCEPTION '端点 % 不存在，或当前角色看不到它', eid USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF NEW.preset_key = 'STANDARD' AND e.restriction_class = 'RESTRICTED_VENDOR' THEN
      RAISE EXCEPTION '“标准”预设是所有商户的默认，不能用受限类端点 %', e.key USING ERRCODE = 'MG003';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER model_preset_guard BEFORE INSERT OR UPDATE ON model_preset
  FOR EACH ROW EXECUTE FUNCTION trg_model_preset_guard();

-- 端点因为供应商新登记了地区政策而变成受限类时，“标准”预设若还在用它，这次变更不成立：先换掉预设里的端点。
-- 否则“所有商户的默认”会悄悄变成多数商户用不了的模型。
CREATE FUNCTION trg_model_endpoint_standard_preset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM model_preset p
             WHERE p.preset_key = 'STANDARD' AND NEW.id IN (p.primary_endpoint_id, p.fallback_endpoint_id)) THEN
    RAISE EXCEPTION '端点 % 变成了受限类，但“标准”预设还在用它：先把它从“标准”预设里换掉', NEW.key
      USING ERRCODE = 'MG003';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER model_endpoint_standard_preset AFTER UPDATE ON model_endpoint
  FOR EACH ROW
  WHEN (NEW.restriction_class = 'RESTRICTED_VENDOR' AND OLD.restriction_class IS DISTINCT FROM NEW.restriction_class)
  EXECUTE FUNCTION trg_model_endpoint_standard_preset();

-- ---------------------------------------------------------------------
-- 2. model_spend_cap：保护性上限（H1-15）
-- ---------------------------------------------------------------------
CREATE TABLE model_spend_cap (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 管到哪：PER_TENANT 每个租户各算各的当日用量；PLATFORM_TOTAL 全平台所有租户合计的当日用量（总闸）
  scope              text NOT NULL CHECK (scope IN ('PER_TENANT', 'PLATFORM_TOTAL')),
  -- PER_TENANT 时：为空是对所有租户的默认值；填了是对这一个租户的单独上限，取代同一任务键的默认值（I1-05）
  tenant_id          uuid REFERENCES tenant(id) ON DELETE CASCADE,
  -- 哪个任务，与 model_call.task_key 同一套；'*' 是全部任务合计。'*' 与具体任务的上限同时生效，各管各的
  task_key           text NOT NULL DEFAULT '*'
                     CHECK (task_key = '*' OR task_key ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$'),
  -- 当日（按 UTC 切日）模型成本的上限，美元 micros；0 即关闸
  daily_limit_micros bigint NOT NULL CHECK (daily_limit_micros >= 0),
  reason             text NOT NULL CHECK (length(btrim(reason)) > 0),   -- 平台的处置动作必须填原因（I1-03）
  updated_by         uuid REFERENCES user_account(id),                   -- 设定的平台员工；规则自动设的为空
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (scope = 'PER_TENANT' OR tenant_id IS NULL)
);
-- 同一个范围、同一个租户（或默认）、同一个任务键只有一条
CREATE UNIQUE INDEX model_spend_cap_key ON model_spend_cap
  (scope, coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), task_key);
CREATE INDEX model_spend_cap_by_tenant ON model_spend_cap (tenant_id) WHERE tenant_id IS NOT NULL;
COMMENT ON TABLE model_spend_cap IS 'H1 保护性上限（H1-15、I1-05）：平台在钱包余额和商户预算之外另设的每租户、每任务、每日的模型成本上限，以及全平台总闸。网关调用前按 model_call 的当日成本核对；全平台合计由平台任务与网关的全局预算核对。商户只读得到对所有租户的默认值和对自己的单独上限，只有运营角色能写';
COMMENT ON COLUMN model_spend_cap.reason IS '设定的原因。商户读得到默认值与自己那一行的原因：填给商户看的说明，内部备注写在审计日志里';
SELECT app_secure_platform_table('model_spend_cap', true);
-- 商户只看得到对所有租户的默认值、对自己的单独上限；别的租户的单独上限和全平台总闸都看不到
CREATE POLICY own_or_default_only ON model_spend_cap AS RESTRICTIVE FOR SELECT TO app_user
  USING (scope = 'PER_TENANT' AND (tenant_id IS NULL OR tenant_id = app_tenant_id()));
CREATE TRIGGER model_spend_cap_touch BEFORE UPDATE ON model_spend_cap
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 3. gateway_key：每把密钥的每日预算
-- ---------------------------------------------------------------------
ALTER TABLE gateway_key
  ADD COLUMN daily_budget_micros bigint CHECK (daily_budget_micros >= 0);
COMMENT ON COLUMN gateway_key.daily_budget_micros IS 'H1-15：这把密钥在网关上的每日预算（美元 micros），上次同步到网关时的值；为空表示网关上没设';

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('model_preset',    'PLATFORM', 'H1', false, false, '“标准”“高质量”两个预设；商户可读'),
  ('model_spend_cap', 'PLATFORM', 'H1', false, false, '保护性上限；商户只读得到默认值和自己的单独上限');
