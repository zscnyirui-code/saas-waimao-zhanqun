-- =====================================================================
-- 0204_h6_autonomy.sql · H6 自主度与常设授权
--
--   autopilot_grant             常设授权（H6-03、F3-01）：范围、限额、有效期、签署人、签署时间。
--                               取值与流转见 packages/core/src/state-machines.ts 的 autopilotGrantMachine：
--                               ACTIVE → EXPIRED、REVOKED，后两个是终态。签了以后内容不能改，只能到期或撤销
--   autonomy_setting            商户把某个动作调到哪个等级（H6-02 表里“可否调整”的那一列、H6-05）。
--                               没有记录的动作按 packages/core 里 ACTION_AUTONOMY 的默认等级
--   automation_switch           停止开关（H6-04）里落在某一个租户头上的暂停：
--                               商户自己按的（“暂停全部自动化”或只停某个动作），和平台对这个租户按的（I1-03）
--   platform_automation_switch  停止开关里跨租户的暂停：平台按功能、按行业、按全平台
--   workflow_step.autopilot_grant_id  每个自动动作记下所依据的授权编号（H6-03）
--
-- 为什么停止开关是两张表：商户自己的开关要由商户角色写，所以是租户表（tenant_id 非空）；
-- 全平台的开关没有租户，只能是平台表（商户只读）。一张表做不到两头都满足。
-- 一次暂停一行：插入即暂停，填上 resumed_at 即恢复；谁在什么时候、为什么停的，都留在行上。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. autopilot_grant
-- ---------------------------------------------------------------------
CREATE TABLE autopilot_grant (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  -- 授权的是哪个动作：packages/core 里 ACTION_AUTONOMY 的键，例如 social.post、site.publish_fact_sync
  action        text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  -- 这份授权管到哪个对象，例如某个社媒平台或账号（F3-01：按平台逐个签署）；'*' 表示这个动作下全部
  scope_key     text NOT NULL DEFAULT '*' CHECK (scope_key <> '' AND length(scope_key) <= 200),
  scope         jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(scope) = 'object'),    -- 范围：内容类型、语言、时间窗、是否允许 AI 编辑的图片……
  limits        jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(limits) = 'object'),   -- 限额：每周上限……
  valid_from    timestamptz NOT NULL DEFAULT now(),
  valid_until   timestamptz NOT NULL,              -- 有效期：社媒发帖的授权是 90 天（F3-01）
  signed_by     uuid NOT NULL REFERENCES user_account(id),
  signed_at     timestamptz NOT NULL DEFAULT now(),
  status        text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'EXPIRED', 'REVOKED')),
  revoked_at    timestamptz,
  revoked_by    uuid REFERENCES user_account(id),
  revoke_reason text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (valid_until > valid_from),
  CHECK ((status = 'REVOKED') = (revoked_at IS NOT NULL)),
  CHECK ((status = 'REVOKED') = (revoked_by IS NOT NULL))
);
-- 同一个动作、同一个对象，同时只有一份生效的授权；续签要先让旧的失效
CREATE UNIQUE INDEX autopilot_grant_one_active ON autopilot_grant (tenant_id, action, scope_key) WHERE status = 'ACTIVE';
CREATE INDEX autopilot_grant_expiring ON autopilot_grant (valid_until) WHERE status = 'ACTIVE';
COMMENT ON TABLE autopilot_grant IS 'H6 常设授权（H6-03）：商户书面授权某个动作在规则内自动执行。保存范围、限额、有效期、签署人、签署时间；签署后内容不可改，只能到期或撤销；商户不能删';
COMMENT ON COLUMN autopilot_grant.status IS 'ACTIVE 生效 / EXPIRED 已到期（系统到期后标记）/ REVOKED 已撤销。是否真的还有效，还要看 valid_until：过了期但还没被标成 EXPIRED 的授权同样不算数';
SELECT app_secure_tenant_table('autopilot_grant', 'SELECT, INSERT, UPDATE');
CREATE TRIGGER autopilot_grant_touch BEFORE UPDATE ON autopilot_grant
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE FUNCTION trg_autopilot_grant_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'ACTIVE' THEN
      RAISE EXCEPTION '常设授权签署时只能是 ACTIVE' USING ERRCODE = 'check_violation';
    END IF;
    -- 商户自己签：签署人就是当前登录的成员
    IF current_user = 'app_user' AND NEW.signed_by IS DISTINCT FROM app_user_id() THEN
      RAISE EXCEPTION '常设授权的签署人必须是当前登录的成员' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'ACTIVE' THEN
    RAISE EXCEPTION '常设授权 % 已是 %，不能再改；要恢复请重新签一份', OLD.id, OLD.status USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.action, NEW.scope_key, NEW.scope, NEW.limits, NEW.valid_from, NEW.valid_until,
      NEW.signed_by, NEW.signed_at, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.action, OLD.scope_key, OLD.scope, OLD.limits, OLD.valid_from, OLD.valid_until,
      OLD.signed_by, OLD.signed_at, OLD.created_at) THEN
    RAISE EXCEPTION '常设授权签署后不能修改范围、限额、有效期和签署人；要改请撤销后重新签' USING ERRCODE = 'P0001';
  END IF;
  -- 提前结束是撤销（要留下撤销人），不是到期
  IF NEW.status = 'EXPIRED' AND NEW.valid_until > now() THEN
    RAISE EXCEPTION '常设授权还没到期，不能标成 EXPIRED；提前结束请撤销' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status = 'REVOKED' AND current_user = 'app_user' AND NEW.revoked_by IS DISTINCT FROM app_user_id() THEN
    RAISE EXCEPTION '常设授权的撤销人必须是当前登录的成员' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER autopilot_grant_guard BEFORE INSERT OR UPDATE ON autopilot_grant
  FOR EACH ROW EXECUTE FUNCTION trg_autopilot_grant_guard();

-- 每个自动动作记下所依据的授权编号（H6-03）：对外的副作用都经工作流，所以记在做这件事的那一步上
ALTER TABLE workflow_step
  ADD COLUMN autopilot_grant_id uuid,
  ADD CONSTRAINT workflow_step_autopilot_grant_fk FOREIGN KEY (tenant_id, autopilot_grant_id)
    REFERENCES autopilot_grant (tenant_id, id);
CREATE INDEX workflow_step_by_grant ON workflow_step (tenant_id, autopilot_grant_id) WHERE autopilot_grant_id IS NOT NULL;
COMMENT ON COLUMN workflow_step.autopilot_grant_id IS '这一步是自动动作时，它依据的常设授权（H6-03）；人批准后执行的步骤为空';

-- ---------------------------------------------------------------------
-- 2. autonomy_setting
-- ---------------------------------------------------------------------
CREATE TABLE autonomy_setting (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  action     text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  -- L0 只能人做；L1 AI 起草、人批准；L2 在常设授权内自动执行。L3 本方案不提供
  level      text NOT NULL CHECK (level IN ('L0', 'L1', 'L2')),
  updated_by uuid REFERENCES user_account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, action),
  UNIQUE (tenant_id, id)
);
COMMENT ON TABLE autonomy_setting IS 'H6 商户给某个动作定的自主度等级（H6-02、H6-05）。每个动作一行；没有记录的按默认等级。等级能不能调、最高调到几级由 packages/core 的 ACTION_AUTONOMY 决定，这里只保存结果';
SELECT app_secure_tenant_table('autonomy_setting');
CREATE TRIGGER autonomy_setting_touch BEFORE UPDATE ON autonomy_setting
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 3. automation_switch：落在一个租户头上的暂停
-- ---------------------------------------------------------------------
CREATE TABLE automation_switch (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  -- 停什么：ALL 是全部自动化（H6-04）；也可以只停某个动作，例如 social.post（F3-13：暂停全部自动发布）
  scope          text NOT NULL DEFAULT 'ALL' CHECK (scope = 'ALL' OR scope ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  -- 谁按的：TENANT 商户自己；PLATFORM 平台对这个租户按的（I1-03）。与事件 automation.paused 的 by 一致
  paused_by_type text NOT NULL CHECK (paused_by_type IN ('TENANT', 'PLATFORM')),
  paused_by      uuid REFERENCES user_account(id),     -- 操作的成员或平台员工；程序自动按的为空
  reason         text,
  paused_at      timestamptz NOT NULL DEFAULT now(),
  resumed_at     timestamptz,
  resumed_by     uuid REFERENCES user_account(id),
  UNIQUE (tenant_id, id),
  CHECK (paused_by_type <> 'PLATFORM' OR reason IS NOT NULL),      -- 平台的每个处置动作必须填原因
  CHECK (resumed_at IS NULL OR resumed_at >= paused_at),
  CHECK (resumed_by IS NULL OR resumed_at IS NOT NULL)
);
-- 同一个范围，同一方同时只有一次未恢复的暂停（重复点“暂停”不会多出一行）
CREATE UNIQUE INDEX automation_switch_one_active ON automation_switch (tenant_id, scope, paused_by_type) WHERE resumed_at IS NULL;
COMMENT ON TABLE automation_switch IS 'H6 停止开关（H6-04）里落在一个租户头上的暂停：商户自己按的，或平台对这个租户按的。resumed_at 为空即仍在暂停；平台按的只有平台能恢复；商户不能删';
COMMENT ON COLUMN automation_switch.reason IS '暂停的原因。商户读得到这一列：平台填的是给商户看的说明，内部备注写在审计日志里';
SELECT app_secure_tenant_table('automation_switch', 'SELECT, INSERT, UPDATE');

-- ---------------------------------------------------------------------
-- 4. platform_automation_switch：跨租户的暂停
-- ---------------------------------------------------------------------
CREATE TABLE platform_automation_switch (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 按什么停：ALL 全平台；FEATURE 某个功能（动作键，如 social.post）；INDUSTRY 某个行业（行业包代码，对 tenant.industry_pack）
  scope_type text NOT NULL CHECK (scope_type IN ('ALL', 'FEATURE', 'INDUSTRY')),
  scope_key  text NOT NULL DEFAULT '*',
  reason     text NOT NULL,
  paused_at  timestamptz NOT NULL DEFAULT now(),
  paused_by  uuid REFERENCES user_account(id),          -- 操作的平台员工；程序自动按的为空
  resumed_at timestamptz,
  resumed_by uuid REFERENCES user_account(id),
  CHECK ((scope_type = 'ALL') = (scope_key = '*')),
  CHECK (scope_type <> 'FEATURE' OR scope_key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  CHECK (scope_type <> 'INDUSTRY' OR scope_key ~ '^[a-z0-9][a-z0-9_-]*$'),
  CHECK (resumed_at IS NULL OR resumed_at >= paused_at),
  CHECK (resumed_by IS NULL OR resumed_at IS NOT NULL)
);
CREATE UNIQUE INDEX platform_automation_switch_one_active ON platform_automation_switch (scope_type, scope_key) WHERE resumed_at IS NULL;
COMMENT ON TABLE platform_automation_switch IS 'H6 停止开关（H6-04）里跨租户的暂停：平台按功能、按行业、按全平台。resumed_at 为空即仍在暂停。商户只读（自动动作执行前要查它），只有运营角色能写';
COMMENT ON COLUMN platform_automation_switch.reason IS '暂停的原因。所有商户都读得到这一列：填给商户看的说明，内部备注写在审计日志里';
SELECT app_secure_platform_table('platform_automation_switch', true);

-- 两张开关表共用：一次暂停登记后只能“恢复”，而且只能恢复一次；平台按的只有平台能动
CREATE FUNCTION trg_automation_switch_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o jsonb;
  n jsonb;
BEGIN
  IF TG_TABLE_NAME = 'automation_switch' AND current_user <> 'app_platform' THEN
    IF NEW.paused_by_type = 'PLATFORM' OR (TG_OP = 'UPDATE' AND OLD.paused_by_type = 'PLATFORM') THEN
      RAISE EXCEPTION '平台对这个租户按下的暂停只有平台能登记和恢复' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  -- 商户自己按的：记下的操作人就是当前登录的成员，不能记成别人（程序在租户会话里自动按的，两边都为空）
  IF TG_TABLE_NAME = 'automation_switch' AND current_user = 'app_user' THEN
    IF TG_OP = 'INSERT' AND NEW.paused_by IS DISTINCT FROM app_user_id() THEN
      RAISE EXCEPTION '暂停的操作人必须是当前登录的成员' USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.resumed_at IS NULL AND NEW.resumed_at IS NOT NULL
       AND NEW.resumed_by IS DISTINCT FROM app_user_id() THEN
      RAISE EXCEPTION '恢复的操作人必须是当前登录的成员' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;
  IF OLD.resumed_at IS NOT NULL THEN
    RAISE EXCEPTION '这次暂停已经恢复，记录不能再改；要再停请新登记一次' USING ERRCODE = 'P0001';
  END IF;
  o := to_jsonb(OLD) - 'resumed_at' - 'resumed_by';
  n := to_jsonb(NEW) - 'resumed_at' - 'resumed_by';
  IF o IS DISTINCT FROM n THEN
    RAISE EXCEPTION '暂停记录登记后只能填恢复时间和恢复人' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER automation_switch_guard BEFORE INSERT OR UPDATE ON automation_switch
  FOR EACH ROW EXECUTE FUNCTION trg_automation_switch_guard();
CREATE TRIGGER platform_automation_switch_guard BEFORE UPDATE ON platform_automation_switch
  FOR EACH ROW EXECUTE FUNCTION trg_automation_switch_guard();

-- 自动动作执行前问一句：这个租户的这个动作现在被谁停了。
-- 返回 'PLATFORM'（平台停的，优先）、'TENANT'（商户自己停的）或空（没停）。
-- 以调用者的身份执行：在商户会话里只对当前租户有意义。
CREATE FUNCTION app_automation_paused_by(p_tenant_id uuid, p_action text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN EXISTS (
           SELECT 1 FROM platform_automation_switch s
           WHERE s.resumed_at IS NULL
             AND (s.scope_type = 'ALL'
                  OR (s.scope_type = 'FEATURE' AND s.scope_key = p_action)
                  OR (s.scope_type = 'INDUSTRY'
                      AND s.scope_key = (SELECT t.industry_pack FROM tenant t WHERE t.id = p_tenant_id))))
      OR EXISTS (
           SELECT 1 FROM automation_switch s
           WHERE s.tenant_id = p_tenant_id AND s.resumed_at IS NULL
             AND s.paused_by_type = 'PLATFORM' AND s.scope IN ('ALL', p_action))
      THEN 'PLATFORM'
    WHEN EXISTS (
           SELECT 1 FROM automation_switch s
           WHERE s.tenant_id = p_tenant_id AND s.resumed_at IS NULL
             AND s.paused_by_type = 'TENANT' AND s.scope IN ('ALL', p_action))
      THEN 'TENANT'
  END
$$;
COMMENT ON FUNCTION app_automation_paused_by(uuid, text) IS 'H6 停止开关（H6-04）：这个租户的这个动作现在被谁停了——PLATFORM、TENANT 或空';
REVOKE ALL ON FUNCTION app_automation_paused_by(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_automation_paused_by(uuid, text) TO app_user, app_platform;

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('autopilot_grant',            'TENANT',   'H6', false, false, '签署后内容不可改，只能到期或撤销；商户不能删'),
  ('autonomy_setting',           'TENANT',   'H6', false, false, NULL),
  ('automation_switch',          'TENANT',   'H6', false, false, '一次暂停一行；平台按的只有平台能恢复；商户不能删'),
  ('platform_automation_switch', 'PLATFORM', 'H6', false, false, '按功能、按行业、按全平台的暂停；商户可读');
