-- =====================================================================
-- 0920_i1_ops_console.sql · I1 平台运营台：五个队列、员工操作、功能开关、站内公告
-- 模块卡“数据”：staff_account（基线，0100 已改到位，本段不动）、staff_action、feature_flag、ops_queue_item；
-- 另加 feature_flag_tenant（按租户开启，见下）与 announcement（I1-07 站内公告，R2）。
--
--   * ops_queue_item       五个队列（I1-02）：企业验证例外、支付风控复核（R2）、内容与滥用举报、工单、账单争议。
--                          每个条目指向它要处理的对象（企业验证案件、工单、举报；支付风控指向租户本身），
--                          同一个对象在同一个队列里同时只有一个未结的条目（重复入队被唯一索引挡下）。商户不可见。
--   * staff_action         运营台的每个处置与配置动作（I1-03 至 I1-07、I1-09、I2-03）：必须填原因；
--                          高危动作（冻结、下线、看验证文件等，I1-08）必须“第二个人复核”或“延时生效 + 事后复查”，
--                          状态只有三种：PENDING_REVIEW 待复核（等第二个人，或等预定的生效时刻）、EFFECTIVE 已生效、REVOKED 已撤销。
--                          发起、复核、撤销的员工都必须是当前会话的员工（app.staff_id），不能冒用、不能自己批自己。
--                          每次提交与每次状态变化都由触发器写一条审计日志（操作人与原因），I1 验收“每个写操作都能在审计日志里
--                          查到操作人与原因”在数据库这一层兜底；保密的动作（例如保密令下的官方来函）审计行不挂租户，商户看不到。
--                          处置与配置变更一律先记成 staff_action；运营台其余的写操作（处理队列、分拣举报等）由应用照常写审计日志，
--                          员工与理由由 audit_log 的默认值和触发器从会话上下文带上（0900）。
--                          延时生效到点后由定时任务推动，任务以一个登记在 staff_account 里的系统员工身份运行。
--                          表单重复提交靠必填的幂等键挡下。商户不可见。
--   * feature_flag         功能开关（I1-04）：总开关、按比例（按租户编号的稳定哈希分桶）、按行业（行业包代码）。
--                          商户可读（后台据此显隐功能）；里面不放任何租户编号。
--   * feature_flag_tenant  按租户强制开或关，覆盖比例与行业规则；商户只读自己的。
--   * announcement         站内公告（I1-07）：发给全部、按行业或国家圈定、或指定的若干商户；发布后经通知中心逐人投递（A6），
--                          公告本身商户不可见。发布后内容不可改，只能撤回。
-- 外键：ops_queue_item.kyb_case_id → kyb_case（A4，0130）、ticket_id → ticket（A7，0140）由集成迁移加。
-- 取值来源（逐字一致）：公告文字的语言键 ← packages/core/src/locale.ts 的 ADMIN_LOCALES。
-- =====================================================================

-- ---------- 本域共用的小函数：只在 CHECK 约束里用，都是纯函数 ----------
CREATE FUNCTION i_text_array_valid(a text[], pattern text, max_items int) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT cardinality(a) <= max_items
     AND array_position(a, NULL) IS NULL
     AND coalesce((SELECT bool_and(x ~ pattern) FROM unnest(a) AS x), true)
$$;
COMMENT ON FUNCTION i_text_array_valid(text[], text, int) IS 'I 域约束用：数组不超过 max_items 个元素、没有空值、每个元素都匹配 pattern';

CREATE FUNCTION i_locale_text_valid(j jsonb, max_len int) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  k text;
BEGIN
  IF jsonb_typeof(j) IS DISTINCT FROM 'object' OR NOT (j ?| ARRAY['zh-CN', 'en', 'vi']) THEN RETURN false; END IF;
  FOR k IN SELECT jsonb_object_keys(j) LOOP
    IF k NOT IN ('zh-CN', 'en', 'vi') OR jsonb_typeof(j -> k) <> 'string'
       OR btrim(j ->> k) = '' OR length(j ->> k) > max_len THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END $$;
COMMENT ON FUNCTION i_locale_text_valid(jsonb, int) IS 'I 域约束用：按后台语言（zh-CN、en、vi）存的文字，至少一种，每种非空且不超过 max_len 个字符';

-- ---------------------------------------------------------------------
-- 1. ops_queue_item：五个队列
-- ---------------------------------------------------------------------
CREATE TABLE ops_queue_item (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  queue           text NOT NULL CHECK (queue IN ('KYB_EXCEPTION', 'PAYMENT_RISK', 'ABUSE_REPORT', 'TICKET', 'BILLING_DISPUTE')),
  tenant_id       uuid REFERENCES tenant(id) ON DELETE CASCADE,        -- 涉及的租户；举报分拣前可以为空
  kyb_case_id     uuid,                                                -- 企业验证例外：A4 kyb_case；外键集成时加
  ticket_id       uuid,                                                -- 工单、账单争议：A7 ticket；外键集成时加
  abuse_report_id uuid REFERENCES abuse_report(id) ON DELETE CASCADE,  -- 内容与滥用举报
  title           text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),  -- 队列里显示的一句话（中文），不放个人数据
  context         jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(context) = 'object' AND length(context::text) <= 8000),  -- 支付风控的拒付率等指标、相关对象的编号
  priority        text NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
  status          text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'WAITING', 'RESOLVED', 'DISMISSED')),
  assignee_id     uuid REFERENCES user_account(id),                    -- 接手的员工
  due_at          timestamptz,                                         -- 处理期限（按马来西亚时区的工作时间算，由应用写）
  opened_at       timestamptz NOT NULL DEFAULT now(),
  resolved_by     uuid REFERENCES user_account(id),
  resolved_at     timestamptz,
  resolution      text CHECK (length(btrim(resolution)) BETWEEN 1 AND 4000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- 每个队列指向它的对象，别的对象列为空
  CONSTRAINT ops_queue_item_subject CHECK (CASE queue
    WHEN 'KYB_EXCEPTION'   THEN kyb_case_id IS NOT NULL AND tenant_id IS NOT NULL AND ticket_id IS NULL AND abuse_report_id IS NULL
    WHEN 'TICKET'          THEN ticket_id IS NOT NULL AND tenant_id IS NOT NULL AND kyb_case_id IS NULL AND abuse_report_id IS NULL
    WHEN 'BILLING_DISPUTE' THEN ticket_id IS NOT NULL AND tenant_id IS NOT NULL AND kyb_case_id IS NULL AND abuse_report_id IS NULL
    WHEN 'ABUSE_REPORT'    THEN abuse_report_id IS NOT NULL AND kyb_case_id IS NULL AND ticket_id IS NULL
    WHEN 'PAYMENT_RISK'    THEN tenant_id IS NOT NULL AND kyb_case_id IS NULL AND ticket_id IS NULL AND abuse_report_id IS NULL
  END),
  CONSTRAINT ops_queue_item_closed_shape CHECK (
    (status IN ('RESOLVED', 'DISMISSED')) = (resolved_at IS NOT NULL)
    AND (resolved_at IS NULL) = (resolved_by IS NULL)
    AND (status NOT IN ('RESOLVED', 'DISMISSED') OR resolution IS NOT NULL))
);
-- 同一个对象在同一个队列里同时只有一个未结的条目：重复入队（事件重放、两个规则同时命中）被挡下；结案后可以重新入队
CREATE UNIQUE INDEX ops_queue_item_one_open ON ops_queue_item (queue, coalesce(kyb_case_id, ticket_id, abuse_report_id, tenant_id))
  WHERE status IN ('OPEN', 'IN_PROGRESS', 'WAITING');
CREATE INDEX ops_queue_item_worklist ON ops_queue_item (queue, priority, opened_at) WHERE status IN ('OPEN', 'IN_PROGRESS', 'WAITING');
CREATE INDEX ops_queue_item_by_tenant ON ops_queue_item (tenant_id, opened_at DESC) WHERE tenant_id IS NOT NULL;
-- 集成时要加的两条外键用得到的索引
CREATE INDEX ops_queue_item_by_ticket ON ops_queue_item (tenant_id, ticket_id) WHERE ticket_id IS NOT NULL;
CREATE INDEX ops_queue_item_by_kyb_case ON ops_queue_item (tenant_id, kyb_case_id) WHERE kyb_case_id IS NOT NULL;

COMMENT ON TABLE ops_queue_item IS 'I1 运营台的五个队列（I1-02）：企业验证例外、支付风控复核（R2）、内容与滥用举报、工单、账单争议。由一位在马来西亚的同事用中文处理；同一对象在同一队列里同时只有一个未结条目。平台表，商户不可见';
COMMENT ON COLUMN ops_queue_item.queue IS 'KYB_EXCEPTION 企业验证例外（指向 kyb_case）；PAYMENT_RISK 支付风控复核（指向租户，拒付率等写在 context）；ABUSE_REPORT 内容与滥用举报（指向 abuse_report）；TICKET 工单（指向 ticket）；BILLING_DISPUTE 账单争议（指向 category = BILLING_DISPUTE 的 ticket）';
COMMENT ON COLUMN ops_queue_item.kyb_case_id IS 'A4 kyb_case 的编号；外键 (tenant_id, kyb_case_id) → kyb_case (tenant_id, id) 由集成迁移加';
COMMENT ON COLUMN ops_queue_item.ticket_id IS 'A7 ticket 的编号；外键 (tenant_id, ticket_id) → ticket (tenant_id, id) 由集成迁移加';
COMMENT ON COLUMN ops_queue_item.status IS 'OPEN 待处理；IN_PROGRESS 处理中；WAITING 等对方（商户、举报人、第三方）；RESOLVED 已解决；DISMISSED 不予处理。结案要写处理结果，时刻与处理人由数据库盖；结案后不能重开（另起一条）';

CREATE FUNCTION trg_ops_queue_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.resolved_at IS NOT NULL OR NEW.resolved_by IS NOT NULL THEN
      RAISE EXCEPTION '队列条目只能从“待处理”开始';
    END IF;
    NEW.opened_at := now();
    RETURN NEW;
  END IF;
  IF ROW(NEW.queue, NEW.kyb_case_id, NEW.ticket_id, NEW.abuse_report_id, NEW.opened_at, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.queue, OLD.kyb_case_id, OLD.ticket_id, OLD.abuse_report_id, OLD.opened_at, OLD.created_at) THEN
    RAISE EXCEPTION '队列条目的队列与对象不可改';
  END IF;
  IF OLD.tenant_id IS NOT NULL AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION '队列条目的租户填上之后不可改';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status IN ('RESOLVED', 'DISMISSED') THEN
      RAISE EXCEPTION '已结案的条目不能重开，请另起一条';
    END IF;
    IF NEW.status = 'OPEN' THEN RAISE EXCEPTION '处理过的条目不能退回“待处理”'; END IF;
    IF NEW.status IN ('RESOLVED', 'DISMISSED') THEN
      NEW.resolved_at := now();
      NEW.resolved_by := coalesce(NEW.resolved_by, app_staff_id());
    END IF;
  ELSIF ROW(NEW.resolved_at, NEW.resolved_by, NEW.resolution) IS DISTINCT FROM ROW(OLD.resolved_at, OLD.resolved_by, OLD.resolution) THEN
    RAISE EXCEPTION '处理结果只在结案时写一次';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER ops_queue_item_guard BEFORE INSERT OR UPDATE ON ops_queue_item
  FOR EACH ROW EXECUTE FUNCTION trg_ops_queue_item_guard();

SELECT app_secure_platform_table('ops_queue_item');

-- ---------------------------------------------------------------------
-- 2. staff_action：员工操作
-- ---------------------------------------------------------------------
CREATE TABLE staff_action (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id          uuid NOT NULL REFERENCES user_account(id),           -- 发起的员工（必须是当前会话的员工）
  tenant_id         uuid REFERENCES tenant(id),                          -- 针对的租户；平台级动作为空。不随租户删除：操作记录要留
  action_type       text NOT NULL CHECK (action_type IN (
                      -- I1-03 处置动作
                      'TENANT_FREEZE', 'TENANT_UNFREEZE', 'SITE_TAKEDOWN', 'SITE_RESTORE', 'AUTOMATION_PAUSE', 'AUTOMATION_RESUME',
                      'FREE_LIMIT_ADJUST', 'CREDIT_GRANT', 'LEDGER_REVERSAL', 'REFUND_REQUEST_DECISION', 'MANUAL_TOPUP',
                      -- I2-03、I2-06 信任与安全的处置与申诉复核
                      'ENFORCEMENT_WARNING', 'PAGE_TAKEDOWN', 'PAGE_RESTORE', 'SITE_FREEZE', 'SERVICE_TERMINATION', 'APPEAL_DECISION',
                      -- I1-02 队列里的判定：企业验证例外
                      'KYB_DECISION',
                      -- I1-04 至 I1-07 配置与发布
                      'FEATURE_FLAG_CHANGE', 'MODEL_ENDPOINT_TOGGLE', 'MODEL_ROUTING_CHANGE', 'MODEL_BUDGET_CHANGE',
                      'AI_ELIGIBILITY_DECISION', 'INDUSTRY_PACK_RELEASE', 'ANNOUNCEMENT_PUBLISH',
                      -- I1-09 查看商户数据（逐次申请理由）
                      'TENANT_DATA_ACCESS', 'KYB_DOCUMENT_VIEW',
                      -- I2-08 官方来函的披露；I5 数据主体请求的导出与删除、合规配置
                      'AUTHORITY_DISCLOSURE', 'DATA_EXPORT', 'DATA_ERASURE', 'COMPLIANCE_CONFIG_CHANGE')),
  target_type       text CHECK (target_type ~ '^[a-z][a-z0-9_]*$' AND length(target_type) <= 63),  -- 动作落在哪类对象上：site、page、wallet_ledger、model_endpoint、feature_flag ……
  target_ref        text CHECK (length(btrim(target_ref)) BETWEEN 1 AND 200),                    -- 那个对象的编号或键
  params            jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(params) = 'object' AND length(params::text) <= 8000),  -- 动作参数（新的上限、关联的流水编号等；金额一律用整数的最小单位）
  reason            text NOT NULL CHECK (length(btrim(reason)) BETWEEN 4 AND 2000),               -- I1-03 每个动作必须填原因
  risk_level        text NOT NULL DEFAULT 'NORMAL' CHECK (risk_level IN ('NORMAL', 'HIGH')),
  review_mode       text NOT NULL DEFAULT 'NONE' CHECK (review_mode IN ('NONE', 'SECOND_PERSON', 'DELAYED')),
  status            text NOT NULL DEFAULT 'PENDING_REVIEW' CHECK (status IN ('PENDING_REVIEW', 'EFFECTIVE', 'REVOKED')),
  confidential      boolean NOT NULL DEFAULT false,                      -- 保密：审计行不挂租户，商户在自己的审计日志里看不到
  idempotency_key   text NOT NULL UNIQUE CHECK (idempotency_key ~ '^[A-Za-z0-9_.:-]{16,128}$'),  -- 表单每次提交带的幂等键，重复提交只算一次
  ops_queue_item_id uuid REFERENCES ops_queue_item(id),                -- 由哪个队列条目而来（限制删除：操作记录要留）
  requested_at      timestamptz NOT NULL DEFAULT now(),
  effective_at      timestamptz,                                         -- 生效时刻；延时生效时是预定的时刻
  reviewed_by       uuid REFERENCES user_account(id),                    -- 第二个人（SECOND_PERSON），或事后复查的人（DELAYED）
  reviewed_at       timestamptz,
  review_note       text CHECK (length(btrim(review_note)) BETWEEN 1 AND 2000),
  revoked_by        uuid REFERENCES user_account(id),
  revoked_at        timestamptz,
  revoke_reason     text CHECK (length(btrim(revoke_reason)) BETWEEN 4 AND 2000),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),                                              -- 供处置记录（enforcement_action）用组合外键
  CONSTRAINT staff_action_target_pair CHECK ((target_type IS NULL) = (target_ref IS NULL)),
  -- I1-08 列明的高危动作（冻结、下线、看验证文件“等”）：必须标为高危
  CONSTRAINT staff_action_high_risk_listed CHECK (
    action_type NOT IN ('TENANT_FREEZE', 'SITE_FREEZE', 'SITE_TAKEDOWN', 'PAGE_TAKEDOWN', 'SERVICE_TERMINATION',
                        'KYB_DOCUMENT_VIEW', 'AUTHORITY_DISCLOSURE', 'DATA_ERASURE')
    OR risk_level = 'HIGH'),
  -- 高危动作要第二个人复核，或延时生效加事后复查
  CONSTRAINT staff_action_high_risk_reviewed CHECK (risk_level = 'NORMAL' OR review_mode <> 'NONE'),
  -- 针对某个租户的动作必须写明租户
  CONSTRAINT staff_action_tenant_required CHECK (tenant_id IS NOT NULL OR action_type NOT IN (
    'TENANT_FREEZE', 'TENANT_UNFREEZE', 'SITE_TAKEDOWN', 'SITE_RESTORE', 'FREE_LIMIT_ADJUST', 'CREDIT_GRANT', 'LEDGER_REVERSAL',
    'REFUND_REQUEST_DECISION', 'MANUAL_TOPUP', 'ENFORCEMENT_WARNING', 'PAGE_TAKEDOWN', 'PAGE_RESTORE', 'SITE_FREEZE',
    'SERVICE_TERMINATION', 'APPEAL_DECISION', 'KYB_DECISION', 'AI_ELIGIBILITY_DECISION', 'TENANT_DATA_ACCESS', 'KYB_DOCUMENT_VIEW',
    'DATA_EXPORT', 'DATA_ERASURE')),
  CONSTRAINT staff_action_confidential_scope CHECK (NOT confidential OR action_type IN ('AUTHORITY_DISCLOSURE', 'TENANT_DATA_ACCESS')),
  CONSTRAINT staff_action_no_review_not_pending CHECK (review_mode <> 'NONE' OR status <> 'PENDING_REVIEW'),
  CONSTRAINT staff_action_delayed_schedule CHECK (review_mode <> 'DELAYED' OR (effective_at IS NOT NULL AND effective_at > requested_at)),
  CONSTRAINT staff_action_effective_shape CHECK (status <> 'EFFECTIVE' OR effective_at IS NOT NULL),
  CONSTRAINT staff_action_review_pair CHECK ((reviewed_by IS NULL) = (reviewed_at IS NULL)),
  CONSTRAINT staff_action_second_person CHECK (
    review_mode <> 'SECOND_PERSON'
    OR (reviewed_by IS DISTINCT FROM staff_id AND (status <> 'EFFECTIVE' OR reviewed_by IS NOT NULL))),
  CONSTRAINT staff_action_revoked_shape CHECK (
    (status = 'REVOKED') = (revoked_at IS NOT NULL)
    AND (revoked_at IS NULL) = (revoked_by IS NULL)
    AND (status <> 'REVOKED' OR revoke_reason IS NOT NULL))
);
CREATE INDEX staff_action_pending ON staff_action (review_mode, effective_at) WHERE status = 'PENDING_REVIEW';
CREATE INDEX staff_action_by_tenant ON staff_action (tenant_id, requested_at DESC) WHERE tenant_id IS NOT NULL;
CREATE INDEX staff_action_by_staff ON staff_action (staff_id, requested_at DESC);
CREATE INDEX staff_action_post_review_due ON staff_action (effective_at) WHERE review_mode = 'DELAYED' AND status = 'EFFECTIVE' AND reviewed_by IS NULL;

COMMENT ON TABLE staff_action IS 'I1 员工操作（I1-03 至 I1-09、I2-03）：每个动作必须填原因；高危动作（冻结、下线、看验证文件等）要第二个人复核，单人运营时改为延时生效加事后复查（I1-08）。状态：PENDING_REVIEW 待复核、EFFECTIVE 已生效、REVOKED 已撤销。每次提交与状态变化由触发器写审计日志。平台表，商户不可见；不随租户删除';
COMMENT ON COLUMN staff_action.review_mode IS 'NONE 不需复核，提交即生效；SECOND_PERSON 另一位员工复核后生效（复核人不能是发起人）；DELAYED 到了预定时刻才生效（由定时任务推动），生效后补一次事后复查';
COMMENT ON COLUMN staff_action.status IS 'PENDING_REVIEW 待复核（等第二个人，或等预定的生效时刻）；EFFECTIVE 已生效；REVOKED 已撤销（复核驳回、发起人撤回，或生效后经事后复查撤销，撤销的实际回滚由应用另行执行）。由触发器按复核方式推进，不能跳步';
COMMENT ON COLUMN staff_action.confidential IS '保密动作（只允许 AUTHORITY_DISCLOSURE、TENANT_DATA_ACCESS，例如保密令下的官方来函）：审计行的 tenant_id 置空、租户编号写在摘要里，商户在自己的审计日志里看不到';
COMMENT ON COLUMN staff_action.risk_level IS 'HIGH 高危。I1-08 列明的动作（冻结、下线、看验证文件，以及同样不可逆或涉及披露的终止服务、官方披露、数据删除）约束为 HIGH；其余由应用判断';

CREATE FUNCTION trg_staff_action_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_actor uuid := app_staff_id();
BEGIN
  -- 发起、复核、撤销都必须在员工会话里，并且就是这位在职员工本人
  IF v_actor IS NULL OR NOT EXISTS (SELECT 1 FROM staff_account s WHERE s.user_id = v_actor) THEN
    RAISE EXCEPTION '员工操作必须在员工会话里进行（app.staff_id 是平台员工）' USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.staff_id IS DISTINCT FROM v_actor THEN
      RAISE EXCEPTION '只能以当前会话的员工发起操作' USING ERRCODE = '42501';
    END IF;
    IF NEW.reviewed_by IS NOT NULL OR NEW.reviewed_at IS NOT NULL OR NEW.review_note IS NOT NULL
       OR NEW.revoked_by IS NOT NULL OR NEW.revoked_at IS NOT NULL OR NEW.revoke_reason IS NOT NULL THEN
      RAISE EXCEPTION '操作提交时不能自带复核或撤销';
    END IF;
    NEW.requested_at := now();
    NEW.created_at := now();
    NEW.updated_at := now();
    IF NEW.review_mode = 'NONE' THEN
      NEW.status := 'EFFECTIVE';
      NEW.effective_at := now();
    ELSIF NEW.review_mode = 'SECOND_PERSON' THEN
      NEW.status := 'PENDING_REVIEW';
      NEW.effective_at := NULL;
    ELSE
      NEW.status := 'PENDING_REVIEW';
      IF NEW.effective_at IS NULL OR NEW.effective_at <= now() THEN
        RAISE EXCEPTION '延时生效要给出将来的生效时刻';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF ROW(NEW.staff_id, NEW.tenant_id, NEW.action_type, NEW.target_type, NEW.target_ref, NEW.params, NEW.reason, NEW.risk_level,
         NEW.review_mode, NEW.confidential, NEW.idempotency_key, NEW.ops_queue_item_id, NEW.requested_at, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.staff_id, OLD.tenant_id, OLD.action_type, OLD.target_type, OLD.target_ref, OLD.params, OLD.reason, OLD.risk_level,
         OLD.review_mode, OLD.confidential, OLD.idempotency_key, OLD.ops_queue_item_id, OLD.requested_at, OLD.created_at) THEN
    RAISE EXCEPTION '员工操作的内容、对象、理由、复核方式与来由提交后不可改';
  END IF;
  IF OLD.status = 'REVOKED' THEN
    RAISE EXCEPTION '已撤销的操作不能再改';
  END IF;

  IF NEW.status = OLD.status THEN
    IF ROW(NEW.effective_at, NEW.revoked_by, NEW.revoked_at, NEW.revoke_reason)
       IS DISTINCT FROM ROW(OLD.effective_at, OLD.revoked_by, OLD.revoked_at, OLD.revoke_reason) THEN
      RAISE EXCEPTION '状态没变时不能改生效与撤销信息';
    END IF;
    IF ROW(NEW.reviewed_by, NEW.reviewed_at, NEW.review_note) IS DISTINCT FROM ROW(OLD.reviewed_by, OLD.reviewed_at, OLD.review_note) THEN
      -- 只有延时生效的操作在生效之后补一次事后复查
      IF OLD.review_mode <> 'DELAYED' OR OLD.status <> 'EFFECTIVE' OR OLD.reviewed_by IS NOT NULL THEN
        RAISE EXCEPTION '只有延时生效且已生效的操作能补一次事后复查';
      END IF;
      IF NEW.reviewed_by IS DISTINCT FROM v_actor THEN
        RAISE EXCEPTION '事后复查人必须是当前会话的员工' USING ERRCODE = '42501';
      END IF;
      NEW.reviewed_at := now();
    END IF;
  ELSIF OLD.status = 'PENDING_REVIEW' AND NEW.status = 'EFFECTIVE' THEN
    IF OLD.review_mode = 'SECOND_PERSON' THEN
      IF NEW.reviewed_by IS DISTINCT FROM v_actor THEN
        RAISE EXCEPTION '复核人必须是当前会话的员工' USING ERRCODE = '42501';
      END IF;
      IF v_actor = OLD.staff_id THEN
        RAISE EXCEPTION '高危操作要由另一位员工复核，不能自己批自己' USING ERRCODE = '42501';
      END IF;
      NEW.reviewed_at := now();
      NEW.effective_at := now();
    ELSE
      -- 延时生效：用真实时钟判断是否到了预定时刻
      IF clock_timestamp() < OLD.effective_at THEN
        RAISE EXCEPTION '还没到预定的生效时刻 %', OLD.effective_at;
      END IF;
      IF NEW.reviewed_by IS NOT NULL OR NEW.reviewed_at IS NOT NULL OR NEW.review_note IS NOT NULL THEN
        RAISE EXCEPTION '事后复查要在生效之后另做';
      END IF;
      NEW.effective_at := OLD.effective_at;
    END IF;
  ELSIF NEW.status = 'REVOKED' THEN
    -- 待复核时驳回或撤回；已生效后经事后复查撤销
    IF NEW.revoked_by IS DISTINCT FROM v_actor THEN
      RAISE EXCEPTION '撤销人必须是当前会话的员工' USING ERRCODE = '42501';
    END IF;
    IF ROW(NEW.reviewed_by, NEW.reviewed_at, NEW.review_note) IS DISTINCT FROM ROW(OLD.reviewed_by, OLD.reviewed_at, OLD.review_note) THEN
      RAISE EXCEPTION '撤销时不能改复核信息';
    END IF;
    NEW.revoked_at := now();
    NEW.effective_at := OLD.effective_at;
  ELSE
    RAISE EXCEPTION '员工操作不允许从 % 变成 %', OLD.status, NEW.status;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER staff_action_guard BEFORE INSERT OR UPDATE ON staff_action
  FOR EACH ROW EXECUTE FUNCTION trg_staff_action_guard();

-- 每次提交、生效、撤销、事后复查都写一条审计日志：操作人是当前会话的员工，理由是动作的原因（撤销时是撤销理由）
CREATE FUNCTION trg_staff_action_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_action text;
  v_reason text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_action := CASE WHEN NEW.status = 'EFFECTIVE' THEN 'staff_action.execute' ELSE 'staff_action.request' END;
    v_reason := NEW.reason;
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    v_action := CASE NEW.status WHEN 'EFFECTIVE' THEN 'staff_action.effective' ELSE 'staff_action.revoke' END;
    v_reason := CASE NEW.status WHEN 'REVOKED' THEN NEW.revoke_reason ELSE NEW.reason END;
  ELSE
    v_action := 'staff_action.post_review';
    v_reason := NEW.reason;
  END IF;
  INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata)
  VALUES (CASE WHEN NEW.confidential THEN NULL ELSE NEW.tenant_id END,
          'STAFF', app_staff_id(), v_action, 'staff_action', NEW.id, v_reason,
          jsonb_strip_nulls(jsonb_build_object(
            'action_type', NEW.action_type, 'status', NEW.status, 'review_mode', NEW.review_mode, 'risk_level', NEW.risk_level,
            'target_type', NEW.target_type, 'target_ref', NEW.target_ref, 'review_note', NEW.review_note,
            'tenant_id', CASE WHEN NEW.confidential THEN NEW.tenant_id END)));
  RETURN NULL;
END $$;
CREATE TRIGGER staff_action_audit_insert AFTER INSERT ON staff_action
  FOR EACH ROW EXECUTE FUNCTION trg_staff_action_audit();
CREATE TRIGGER staff_action_audit_update AFTER UPDATE ON staff_action
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.reviewed_by IS DISTINCT FROM NEW.reviewed_by)
  EXECUTE FUNCTION trg_staff_action_audit();

SELECT app_secure_platform_table('staff_action');

-- ---------------------------------------------------------------------
-- 3. feature_flag 与 feature_flag_tenant：功能开关
-- ---------------------------------------------------------------------
CREATE TABLE feature_flag (
  key             text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$' AND length(key) <= 100),
  description     text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 500),
  enabled         boolean NOT NULL DEFAULT false,                       -- 总开关：关着时谁都不开（包括按租户强制开的）
  rollout_percent int NOT NULL DEFAULT 0 CHECK (rollout_percent BETWEEN 0 AND 100),  -- 按比例：在圈定的行业里开给多少比例的租户
  industries      text[] NOT NULL DEFAULT '{}',                         -- 按行业：行业包代码；为空表示不限行业
  updated_by      uuid REFERENCES user_account(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT feature_flag_industries_shape CHECK (i_text_array_valid(industries, '^[a-z0-9][a-z0-9_-]{0,63}$', 50))
);
CREATE TRIGGER feature_flag_touch BEFORE UPDATE ON feature_flag FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
COMMENT ON TABLE feature_flag IS 'I1 功能开关（I1-04）：总开关、按比例、按行业；按租户强制开关在 feature_flag_tenant。商户可读（后台据此显隐功能），表里不放任何租户编号。判定统一用 feature_enabled()';
COMMENT ON COLUMN feature_flag.rollout_percent IS '按比例：租户落在哪个桶由 feature_flag_bucket(键, 租户编号) 决定（0–99，稳定不变），桶号小于这个数的开。100 表示圈定范围内全开';
COMMENT ON COLUMN feature_flag.industries IS '按行业：tenant.industry_pack 在这个清单里的租户才参与比例；为空表示不限行业';
SELECT app_secure_platform_table('feature_flag', true);

CREATE TABLE feature_flag_tenant (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  flag_key   text NOT NULL REFERENCES feature_flag(key) ON DELETE CASCADE,
  enabled    boolean NOT NULL,                                          -- 对这个租户强制开（true）或强制关（false）
  reason     text NOT NULL CHECK (length(btrim(reason)) BETWEEN 4 AND 500),
  set_by     uuid NOT NULL REFERENCES user_account(id),                 -- 设置的员工
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, flag_key),
  UNIQUE (tenant_id, id)
);
CREATE TRIGGER feature_flag_tenant_touch BEFORE UPDATE ON feature_flag_tenant FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
COMMENT ON TABLE feature_flag_tenant IS 'I1 功能开关的按租户设置（I1-04 按租户开启）：对某个租户强制开或关，覆盖比例与行业规则（总开关关着时仍然不开）。商户只读自己的，平台写入';
SELECT app_secure_tenant_table('feature_flag_tenant', 'SELECT');

-- 稳定分桶：同一个开关、同一个租户永远落在同一个桶（0–99）
CREATE FUNCTION feature_flag_bucket(p_key text, p_tenant uuid) RETURNS int LANGUAGE sql IMMUTABLE AS $$
  SELECT (('x' || substr(md5(p_key || ':' || p_tenant::text), 1, 7))::bit(28)::int) % 100
$$;
COMMENT ON FUNCTION feature_flag_bucket(text, uuid) IS 'I1-04 按比例开启的分桶：md5(键:租户编号) 的前 28 位取模 100，结果 0–99，稳定不变';

-- 判定：总开关开着，并且（有按租户设置就按设置；否则行业命中且桶号小于比例）。以调用者的权限执行：
-- 商户请求只能判定自己（读不到别的租户，返回 false）；平台角色可以判定任何租户
CREATE FUNCTION feature_enabled(p_key text, p_tenant uuid DEFAULT app_tenant_id()) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((
    SELECT f.enabled AND coalesce(o.enabled,
             (cardinality(f.industries) = 0 OR t.industry_pack = ANY (f.industries))
             AND feature_flag_bucket(f.key, t.id) < f.rollout_percent)
      FROM feature_flag f
      JOIN tenant t ON t.id = p_tenant
      LEFT JOIN feature_flag_tenant o ON o.tenant_id = t.id AND o.flag_key = f.key
     WHERE f.key = p_key), false)
$$;
REVOKE ALL ON FUNCTION feature_enabled(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION feature_enabled(text, uuid) TO app_user, app_platform;
COMMENT ON FUNCTION feature_enabled(text, uuid) IS 'I1-04 某个开关对某个租户是否开启：总开关开着，并且有按租户设置时按设置，否则行业命中且分桶小于比例。不认识的开关、看不到的租户一律 false';

-- ---------------------------------------------------------------------
-- 4. announcement：站内公告（R2）
-- ---------------------------------------------------------------------
CREATE TABLE announcement (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title             jsonb NOT NULL,                                     -- 按后台语言：{"zh-CN": "...", "en": "..."}
  body              jsonb NOT NULL,
  audience          text NOT NULL CHECK (audience IN ('ALL', 'SEGMENT', 'TENANTS')),
  target_industries text[] NOT NULL DEFAULT '{}',                       -- SEGMENT：行业包代码
  target_countries  text[] NOT NULL DEFAULT '{}',                       -- SEGMENT：商户所在国
  target_tenant_ids uuid[] NOT NULL DEFAULT '{}',                       -- TENANTS：指定的商户（平台表，商户看不到这个清单）
  status            text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'WITHDRAWN')),
  created_by        uuid NOT NULL REFERENCES user_account(id),
  published_by      uuid REFERENCES user_account(id),
  published_at      timestamptz,
  withdrawn_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT announcement_text_shape CHECK (i_locale_text_valid(title, 200) AND i_locale_text_valid(body, 5000)),
  CONSTRAINT announcement_targets_shape CHECK (
    i_text_array_valid(target_industries, '^[a-z0-9][a-z0-9_-]{0,63}$', 50)
    AND i_text_array_valid(target_countries, '^[A-Z]{2}$', 250)
    AND array_position(target_tenant_ids, NULL) IS NULL AND cardinality(target_tenant_ids) <= 5000),
  CONSTRAINT announcement_audience_shape CHECK (CASE audience
    WHEN 'ALL'     THEN cardinality(target_industries) = 0 AND cardinality(target_countries) = 0 AND cardinality(target_tenant_ids) = 0
    WHEN 'SEGMENT' THEN (cardinality(target_industries) > 0 OR cardinality(target_countries) > 0) AND cardinality(target_tenant_ids) = 0
    WHEN 'TENANTS' THEN cardinality(target_tenant_ids) > 0 AND cardinality(target_industries) = 0 AND cardinality(target_countries) = 0
  END),
  CONSTRAINT announcement_published_shape CHECK (
    (status IN ('PUBLISHED', 'WITHDRAWN')) = (published_at IS NOT NULL)
    AND (published_at IS NULL) = (published_by IS NULL)
    AND (status = 'WITHDRAWN') = (withdrawn_at IS NOT NULL))
);
COMMENT ON TABLE announcement IS 'I1 站内公告（I1-07，R2）：发给全部商户、按行业或国家圈定的商户、或指定的商户；发布后经通知中心逐人投递成站内消息（A6，去重键 announcement:<编号>）。发布后内容不可改，只能撤回。平台表，商户不可见';
COMMENT ON COLUMN announcement.audience IS 'ALL 全部商户；SEGMENT 按行业和/或国家圈定（两者都给时取交集）；TENANTS 指定的商户';

CREATE FUNCTION trg_announcement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' OR NEW.published_at IS NOT NULL OR NEW.withdrawn_at IS NOT NULL THEN
      RAISE EXCEPTION '公告只能从草稿开始';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION '公告的起草人不可改';
  END IF;
  IF OLD.status <> 'DRAFT' AND ROW(NEW.title, NEW.body, NEW.audience, NEW.target_industries, NEW.target_countries, NEW.target_tenant_ids)
     IS DISTINCT FROM ROW(OLD.title, OLD.body, OLD.audience, OLD.target_industries, OLD.target_countries, OLD.target_tenant_ids) THEN
    RAISE EXCEPTION '公告发布后内容与对象不可改，只能撤回';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'DRAFT' AND NEW.status = 'PUBLISHED' THEN
      NEW.published_at := now();
      NEW.published_by := coalesce(NEW.published_by, app_staff_id());
    ELSIF OLD.status = 'PUBLISHED' AND NEW.status = 'WITHDRAWN' THEN
      NEW.withdrawn_at := now();
    ELSE
      RAISE EXCEPTION '公告不允许从 % 变成 %', OLD.status, NEW.status;
    END IF;
  ELSIF ROW(NEW.published_at, NEW.published_by, NEW.withdrawn_at) IS DISTINCT FROM ROW(OLD.published_at, OLD.published_by, OLD.withdrawn_at) THEN
    RAISE EXCEPTION '发布与撤回的时刻由数据库盖';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER announcement_guard BEFORE INSERT OR UPDATE ON announcement
  FOR EACH ROW EXECUTE FUNCTION trg_announcement_guard();

SELECT app_secure_platform_table('announcement');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('ops_queue_item', 'PLATFORM', 'I1', false, false, '五个队列；同一对象同一队列只有一个未结条目；商户不可见。指向 kyb_case、ticket 的外键集成时加'),
  ('staff_action', 'PLATFORM', 'I1', false, false, '员工操作：必填原因，高危要复核或延时生效；每次变化写审计日志；商户不可见'),
  ('feature_flag', 'PLATFORM', 'I1', false, false, '功能开关：总开关、按比例、按行业；商户可读'),
  ('feature_flag_tenant', 'TENANT', 'I1', false, false, '功能开关的按租户强制开关；商户只读自己的'),
  ('announcement', 'PLATFORM', 'I1', false, false, '站内公告（R2）；经通知中心投递，公告本身商户不可见');
