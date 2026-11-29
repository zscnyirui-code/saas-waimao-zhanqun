-- =====================================================================
-- 0925_i2_enforcement.sql · I2 信任与安全：处置记录与申诉
-- I2 模块卡没有列“数据”一栏；I2-03“处置分警告、下线页面、冻结站点、终止服务；全程留痕”与
-- I2-06“每种处置都可申诉一次，由另一人复核”要落库，新建 enforcement_action。
--
--   * 一行 = 对一个租户的一次处置。处置本身由员工操作执行（staff_action：原因、高危复核或延时生效、审计日志），
--     这里是商户看得到的那一面：处置类别、违反的政策条款、给商户的说明、状态与申诉。
--     登记处置时数据库核对：对应的员工操作已经生效、类别对得上、是同一个租户——高危处置绕不过复核（I1-08）。
--   * 申诉（I2-06）：商户成员以自己的名义提交，每个处置只能一次；复核由另一位员工做（不能是做出处置的人）；
--     申诉成立则处置撤销（OVERTURNED），不成立则维持（UPHELD）。员工也可以在商户整改后解除（LIFTED，要写理由）。
--   * 商户能读本租户的处置，只能写申诉那两列（申诉内容、申诉人），申诉时刻由数据库盖；读不到举报本身（保护举报人）。
-- 外键：page_id → page（C 域 0410）由集成迁移加。
-- =====================================================================

CREATE TABLE enforcement_action (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  kind                 text NOT NULL CHECK (kind IN ('WARNING', 'PAGE_TAKEDOWN', 'SITE_FREEZE', 'SERVICE_TERMINATION')),
  policy_code          text NOT NULL CHECK (policy_code IN ('COUNTERFEIT', 'PROHIBITED_GOODS', 'EXPORT_CONTROLLED', 'FRAUD',
                                                            'COPYRIGHT', 'TRADEMARK', 'IMPERSONATION', 'OTHER')),  -- 违反的可接受使用政策条款（I2-01）
  abuse_report_id      uuid,                                            -- 因哪条举报或检测而起（可以没有：员工巡查发现）
  staff_action_id      uuid NOT NULL UNIQUE,                            -- 执行这次处置的员工操作；一次操作只对应一次处置
  page_id              uuid,                                            -- 下线页面时是哪一页（C 域 page；外键集成时加）
  merchant_notice      text NOT NULL CHECK (length(btrim(merchant_notice)) BETWEEN 10 AND 5000),  -- 给商户看的说明：违反了什么、怎么整改、如何申诉
  status               text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'LIFTED', 'OVERTURNED')),
  decided_by           uuid NOT NULL REFERENCES user_account(id),       -- 做出处置的员工（即员工操作的发起人）
  decided_at           timestamptz NOT NULL DEFAULT now(),
  lifted_at            timestamptz,
  lift_reason          text CHECK (length(btrim(lift_reason)) BETWEEN 4 AND 2000),
  appeal_text          text CHECK (length(btrim(appeal_text)) BETWEEN 10 AND 5000),  -- 申诉内容
  appeal_submitted_by  uuid REFERENCES user_account(id),               -- 提交申诉的商户成员
  appeal_submitted_at  timestamptz,
  appeal_reviewed_by   uuid REFERENCES user_account(id),               -- 复核申诉的员工：不能是做出处置的人
  appeal_decided_at    timestamptz,
  appeal_outcome       text CHECK (appeal_outcome IN ('UPHELD', 'OVERTURNED')),
  appeal_decision_note text CHECK (length(btrim(appeal_decision_note)) BETWEEN 4 AND 5000),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, abuse_report_id) REFERENCES abuse_report (tenant_id, id),
  FOREIGN KEY (tenant_id, staff_action_id) REFERENCES staff_action (tenant_id, id),
  CONSTRAINT enforcement_page_required CHECK (kind <> 'PAGE_TAKEDOWN' OR page_id IS NOT NULL),
  CONSTRAINT enforcement_appeal_shape CHECK (
    (appeal_submitted_at IS NULL) = (appeal_text IS NULL) AND (appeal_submitted_at IS NULL) = (appeal_submitted_by IS NULL)),
  CONSTRAINT enforcement_appeal_decision_shape CHECK (
    (appeal_outcome IS NULL) = (appeal_decided_at IS NULL)
    AND (appeal_outcome IS NULL) = (appeal_reviewed_by IS NULL)
    AND (appeal_outcome IS NULL OR (appeal_submitted_at IS NOT NULL AND appeal_decision_note IS NOT NULL))),
  CONSTRAINT enforcement_appeal_other_reviewer CHECK (appeal_reviewed_by IS DISTINCT FROM decided_by),   -- I2-06 由另一人复核
  CONSTRAINT enforcement_status_shape CHECK (
    (status = 'ACTIVE') = (lifted_at IS NULL)
    AND (status = 'OVERTURNED') = (appeal_outcome IS NOT DISTINCT FROM 'OVERTURNED')
    AND (status <> 'LIFTED' OR lift_reason IS NOT NULL))
);
CREATE INDEX enforcement_action_by_tenant ON enforcement_action (tenant_id, decided_at DESC);
CREATE INDEX enforcement_action_by_page ON enforcement_action (tenant_id, page_id) WHERE page_id IS NOT NULL;   -- 集成时加的外键用得到
CREATE INDEX enforcement_action_appeals_pending ON enforcement_action (appeal_submitted_at)
  WHERE appeal_submitted_at IS NOT NULL AND appeal_outcome IS NULL AND status = 'ACTIVE';

COMMENT ON TABLE enforcement_action IS 'I2 处置记录与申诉（I2-03、I2-06）：警告、下线页面、冻结站点、终止服务。处置由已生效的员工操作执行（高危的必须先过复核或延时生效）；商户能看本租户的处置并申诉一次，由另一位员工复核。清理依据：随租户';
COMMENT ON COLUMN enforcement_action.kind IS 'WARNING 警告；PAGE_TAKEDOWN 下线页面；SITE_FREEZE 冻结站点；SERVICE_TERMINATION 终止服务。对应的员工操作类别分别是 ENFORCEMENT_WARNING、PAGE_TAKEDOWN、SITE_FREEZE、SERVICE_TERMINATION';
COMMENT ON COLUMN enforcement_action.status IS 'ACTIVE 生效中；LIFTED 员工解除（商户已整改，要写理由）；OVERTURNED 申诉成立、处置撤销';
COMMENT ON COLUMN enforcement_action.appeal_text IS 'PII：商户写的申诉内容，可能含个人数据';
COMMENT ON COLUMN enforcement_action.page_id IS 'C 域 page 的编号；外键 (tenant_id, page_id) → page (tenant_id, id) 由集成迁移加';

CREATE FUNCTION trg_enforcement_action_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_sa record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT s.staff_id, s.status, s.action_type INTO v_sa FROM staff_action s WHERE s.id = NEW.staff_action_id;
    IF NOT FOUND THEN RAISE EXCEPTION '找不到执行这次处置的员工操作'; END IF;
    IF v_sa.status <> 'EFFECTIVE' THEN
      RAISE EXCEPTION '执行处置的员工操作还没生效（状态 %），高危处置要先过复核或延时', v_sa.status;
    END IF;
    IF v_sa.action_type <> (CASE NEW.kind WHEN 'WARNING' THEN 'ENFORCEMENT_WARNING' ELSE NEW.kind END) THEN
      RAISE EXCEPTION '处置类别 % 与员工操作 % 对不上', NEW.kind, v_sa.action_type;
    END IF;
    IF NEW.decided_by IS DISTINCT FROM v_sa.staff_id THEN
      RAISE EXCEPTION '做出处置的人必须是员工操作的发起人';
    END IF;
    IF NEW.status <> 'ACTIVE' OR NEW.lifted_at IS NOT NULL OR NEW.appeal_text IS NOT NULL OR NEW.appeal_submitted_at IS NOT NULL
       OR NEW.appeal_outcome IS NOT NULL OR NEW.appeal_reviewed_by IS NOT NULL THEN
      RAISE EXCEPTION '处置只能从“生效中”开始，不能自带申诉或解除';
    END IF;
    NEW.decided_at := now();
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.kind, NEW.policy_code, NEW.abuse_report_id, NEW.staff_action_id, NEW.page_id, NEW.merchant_notice,
         NEW.decided_by, NEW.decided_at, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.kind, OLD.policy_code, OLD.abuse_report_id, OLD.staff_action_id, OLD.page_id, OLD.merchant_notice,
         OLD.decided_by, OLD.decided_at, OLD.created_at) THEN
    RAISE EXCEPTION '处置的内容与依据不可改';
  END IF;
  IF OLD.status <> 'ACTIVE' THEN RAISE EXCEPTION '已解除或已撤销的处置不能再改'; END IF;

  -- 申诉：只能提交一次，提交后内容不可改
  IF ROW(NEW.appeal_text, NEW.appeal_submitted_by, NEW.appeal_submitted_at)
     IS DISTINCT FROM ROW(OLD.appeal_text, OLD.appeal_submitted_by, OLD.appeal_submitted_at) THEN
    IF OLD.appeal_submitted_at IS NOT NULL THEN RAISE EXCEPTION '每个处置只能申诉一次'; END IF;
    IF current_user <> 'app_user' OR app_is_program_session() OR NEW.appeal_submitted_by IS DISTINCT FROM app_user_id() THEN
      RAISE EXCEPTION '申诉只能由商户成员以自己的名义提交' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM membership m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.appeal_submitted_by) THEN
      RAISE EXCEPTION '申诉人不是这个租户的成员' USING ERRCODE = '42501';
    END IF;
    NEW.appeal_submitted_at := now();
  END IF;
  -- 商户请求除了提交申诉什么也改不了
  IF current_user = 'app_user'
     AND ROW(NEW.status, NEW.lifted_at, NEW.lift_reason, NEW.appeal_reviewed_by, NEW.appeal_decided_at, NEW.appeal_outcome, NEW.appeal_decision_note)
         IS DISTINCT FROM ROW(OLD.status, OLD.lifted_at, OLD.lift_reason, OLD.appeal_reviewed_by, OLD.appeal_decided_at, OLD.appeal_outcome, OLD.appeal_decision_note) THEN
    RAISE EXCEPTION '商户只能提交申诉' USING ERRCODE = '42501';
  END IF;

  -- 申诉复核：另一位员工，只做一次；成立则撤销处置
  IF ROW(NEW.appeal_reviewed_by, NEW.appeal_decided_at, NEW.appeal_outcome, NEW.appeal_decision_note)
     IS DISTINCT FROM ROW(OLD.appeal_reviewed_by, OLD.appeal_decided_at, OLD.appeal_outcome, OLD.appeal_decision_note) THEN
    IF OLD.appeal_outcome IS NOT NULL THEN RAISE EXCEPTION '申诉已经有了结论'; END IF;
    IF OLD.appeal_submitted_at IS NULL THEN RAISE EXCEPTION '还没有申诉，无从复核'; END IF;
    IF app_staff_id() IS NULL OR NEW.appeal_reviewed_by IS DISTINCT FROM app_staff_id()
       OR NOT EXISTS (SELECT 1 FROM staff_account s WHERE s.user_id = NEW.appeal_reviewed_by) THEN
      RAISE EXCEPTION '申诉复核人必须是当前会话的平台员工' USING ERRCODE = '42501';
    END IF;
    IF NEW.appeal_reviewed_by = OLD.decided_by THEN
      RAISE EXCEPTION '申诉要由另一人复核，不能是做出处置的人' USING ERRCODE = '42501';
    END IF;
    NEW.appeal_decided_at := now();
    IF NEW.appeal_outcome = 'OVERTURNED' THEN
      NEW.status := 'OVERTURNED';
      NEW.lifted_at := now();
    END IF;
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    -- 员工解除：商户已整改
    IF NEW.status <> 'LIFTED' THEN RAISE EXCEPTION '处置只能经申诉撤销，或由员工解除'; END IF;
    IF app_staff_id() IS NULL THEN RAISE EXCEPTION '解除处置必须在员工会话里进行' USING ERRCODE = '42501'; END IF;
    NEW.lifted_at := now();
  ELSIF ROW(NEW.lifted_at, NEW.lift_reason) IS DISTINCT FROM ROW(OLD.lifted_at, OLD.lift_reason) THEN
    RAISE EXCEPTION '解除信息只在解除时写一次';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER enforcement_action_guard BEFORE INSERT OR UPDATE ON enforcement_action
  FOR EACH ROW EXECUTE FUNCTION trg_enforcement_action_guard();

-- 商户：读本租户的处置；只能写申诉的两列（申诉时刻由数据库盖）
SELECT app_secure_tenant_table('enforcement_action', 'SELECT');
GRANT UPDATE (appeal_text, appeal_submitted_by) ON enforcement_action TO app_user;

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('enforcement_action', 'TENANT', 'I2', false, false, '处置记录与申诉；处置须对应已生效的员工操作；商户只读并可申诉一次，由另一位员工复核');
