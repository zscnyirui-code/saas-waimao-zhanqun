-- =====================================================================
-- 0201_h2_workflow.sql · H2 工作流：运行与步骤的状态镜像、人工等待点
--
-- 三张表都是基线里的，这里按 H2 的功能点补齐：
--   workflow_run      工作流的键放开成格式约束（清单 W1–W15 由代码登记，H2-01、H2-02）；
--                     调度类别（H2-08）；引擎里的运行编号（H2-05、H2-10）
--   workflow_step     每一步的幂等键（H2-03）；这一步的模型成本（H2-09）；补偿记录（H2-07）
--   approval_request  挂在哪一步上、谁决定的、到期前的提醒与到期后的默认处理（H2-06）；
--                     审批对象的类型放开成格式约束（各域的审批对象由代码登记）
-- 运行、步骤、审批的状态取值不变。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. workflow_run
-- ---------------------------------------------------------------------
-- 1.1 原来的 CHECK 只允许五个按 V2.4 命名的键。放开成格式约束：大写字母、数字、下划线，字母开头。
--     旧的五个键都符合新格式，已有数据不用改。
DO $$
DECLARE
  c record;
  n int := 0;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.workflow_run'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%workflow_key%'
  LOOP
    EXECUTE format('ALTER TABLE workflow_run DROP CONSTRAINT %I', c.conname);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN
    RAISE EXCEPTION 'workflow_run 上应该正好有一条 workflow_key 的取值约束，实际找到 % 条', n;
  END IF;
END $$;
ALTER TABLE workflow_run
  ADD CONSTRAINT workflow_run_workflow_key_check CHECK (workflow_key ~ '^[A-Z][A-Z0-9_]{0,62}$');

-- 1.2 幂等键必填（H2-03）：同一个键只会启动一次（基线已有 UNIQUE (tenant_id, idempotency_key)），
--     原来可以不填，不填就防不住重放。启动接口 WorkflowStarter.start 本来就要求幂等键。已有的行补一个不会撞上的键
SET LOCAL ROLE app_platform;
UPDATE workflow_run SET idempotency_key = 'legacy:' || id::text WHERE idempotency_key IS NULL;
RESET ROLE;
ALTER TABLE workflow_run
  ALTER COLUMN idempotency_key SET NOT NULL,
  ADD CONSTRAINT workflow_run_idempotency_key_check CHECK (length(idempotency_key) BETWEEN 1 AND 200);

-- 1.3 调度类别、引擎里的运行编号、最后一次同步状态的时间
ALTER TABLE workflow_run
  ADD COLUMN priority_class  text NOT NULL DEFAULT 'BATCH' CHECK (priority_class IN ('INTERACTIVE', 'BATCH')),
  ADD COLUMN external_run_id text,
  ADD COLUMN updated_at      timestamptz NOT NULL DEFAULT now();
-- 引擎里的一次运行只对应一个租户的一条记录
CREATE UNIQUE INDEX workflow_run_external_run_uq ON workflow_run (external_run_id) WHERE external_run_id IS NOT NULL;
-- 取下一个要跑的：交互类先于批处理，同类里先来先跑
CREATE INDEX workflow_run_queue ON workflow_run (priority_class, started_at) WHERE status = 'QUEUED';
CREATE TRIGGER workflow_run_touch BEFORE UPDATE ON workflow_run
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE workflow_run IS 'H2 工作流的一次运行（状态镜像，H2-05）：商户界面和运营台只读这里，不读工作流引擎。同一个幂等键只会启动一次';
COMMENT ON COLUMN workflow_run.workflow_key IS '哪条工作流。清单（W1–W15）由代码登记，这里只约束格式：大写字母、数字、下划线';
COMMENT ON COLUMN workflow_run.priority_class IS '调度类别（H2-08）：INTERACTIVE 有人在等结果，优先于 BATCH';
COMMENT ON COLUMN workflow_run.external_run_id IS '工作流引擎里的运行编号（当前实现是 Trigger.dev）；进程内的实现为空';
COMMENT ON COLUMN workflow_run.input IS '只放租户与对象的编号（H2-04），不放业务数据';
COMMENT ON COLUMN workflow_run.idempotency_key IS '必填，租户内唯一（H2-03）：同一个键只会启动一次，重复启动拿到的是已有的那次运行';

-- ---------------------------------------------------------------------
-- 2. workflow_step
-- ---------------------------------------------------------------------
ALTER TABLE workflow_step
  -- 幂等键由“哪次运行的哪一步”决定，重试（attempt 加一）时不变：下游凭它认出这是同一次副作用
  ADD COLUMN idempotency_key    text GENERATED ALWAYS AS (run_id::text || ':' || step_key) STORED,
  ADD COLUMN cost_micros        bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),
  ADD COLUMN compensated_at     timestamptz,
  ADD COLUMN compensation_error text;

COMMENT ON TABLE workflow_step IS 'H2 工作流的一步（状态镜像）：每一步有幂等键，记录耗时与模型成本；有副作用的步骤失败后的撤回记在这里';
COMMENT ON COLUMN workflow_step.idempotency_key IS '这一步的幂等键（H2-03）：运行编号加步骤键，重试时不变。调用适配器、写下游表时带上它，重跑不产生重复的副作用';
COMMENT ON COLUMN workflow_step.cost_micros IS '这一步的模型成本（H2-09），微美元；耗时由 started_at 与 finished_at 得出';
COMMENT ON COLUMN workflow_step.compensated_at IS '补偿（H2-07）：后面的步骤失败后，这一步的副作用在什么时候撤回了';
COMMENT ON COLUMN workflow_step.compensation_error IS '补偿没做成的原因；不为空表示需要人工处理';

-- ---------------------------------------------------------------------
-- 3. approval_request：人工等待点（H2-06）
-- ---------------------------------------------------------------------
-- 3.1 审批对象的类型：原来的 CHECK 只有六种按 V2.4 定的对象。报价、页面、助手的待确认卡片等
--     各域的对象由代码登记，这里放开成格式约束。旧的六个值都符合新格式。
DO $$
DECLARE
  c record;
  n int := 0;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.approval_request'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%subject_type%'
  LOOP
    EXECUTE format('ALTER TABLE approval_request DROP CONSTRAINT %I', c.conname);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN
    RAISE EXCEPTION 'approval_request 上应该正好有一条 subject_type 的取值约束，实际找到 % 条', n;
  END IF;
END $$;
ALTER TABLE approval_request
  ADD CONSTRAINT approval_request_subject_type_check CHECK (subject_type ~ '^[A-Z][A-Z0-9_]{0,62}$');

-- 3.2 挂在哪一步上、谁决定的、提醒与到期后的默认处理
ALTER TABLE approval_request
  ADD COLUMN step_id     uuid,
  ADD COLUMN decided_by  uuid REFERENCES user_account(id),
  ADD COLUMN on_timeout  text NOT NULL DEFAULT 'REJECT' CHECK (on_timeout IN ('APPROVE', 'REJECT')),
  ADD COLUMN remind_at   timestamptz,
  ADD COLUMN reminded_at timestamptz,
  ADD CONSTRAINT approval_request_tenant_id_id_key UNIQUE (tenant_id, id),
  ADD CONSTRAINT approval_request_step_fk FOREIGN KEY (tenant_id, step_id) REFERENCES workflow_step (tenant_id, id),
  ADD CONSTRAINT approval_request_remind_check CHECK (remind_at IS NULL OR remind_at <= expires_at);
-- 一步只生成一个审批请求：这一步被重跑时不会再生成一个
CREATE UNIQUE INDEX approval_request_one_per_step ON approval_request (tenant_id, step_id) WHERE step_id IS NOT NULL;
-- 到期与提醒的定时任务按时间取
CREATE INDEX approval_request_due ON approval_request (expires_at) WHERE status = 'PENDING';

COMMENT ON TABLE approval_request IS 'H2 人工等待点（H2-06）：需要人确认的地方生成一条审批请求并挂起工作流；到期前提醒，到期后按 on_timeout 处理';
COMMENT ON COLUMN approval_request.subject_type IS '审批的是什么对象。对象类型由各域的代码登记，这里只约束格式：大写字母、数字、下划线';
COMMENT ON COLUMN approval_request.step_id IS '挂起的是工作流的哪一步；不经工作流生成的审批为空';
COMMENT ON COLUMN approval_request.decided_by IS '实际做决定的人（不一定是 requested_from）；到期自动处理的为空';
COMMENT ON COLUMN approval_request.on_timeout IS '到期没人处理时的默认处理：REJECT 不做（默认），APPROVE 照做（只用于常设授权内的动作，如每周预告）。状态一律记为 EXPIRED';
COMMENT ON COLUMN approval_request.remind_at IS '什么时候提醒一次；不提醒为空';
COMMENT ON COLUMN approval_request.reminded_at IS '提醒发出的时间：不为空就不再发';
