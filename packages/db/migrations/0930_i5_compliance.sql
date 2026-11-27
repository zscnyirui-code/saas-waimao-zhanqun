-- =====================================================================
-- 0930_i5_compliance.sql · I5 合规运营：保留期限、删除记录、数据主体请求、子处理方、泄露事件
-- I5 模块卡没有列“数据”一栏；下面几项功能点要系统落库，逐项新建：
--
--   * retention_policy      I5-08 保留期限配置（共用规范 5.5 的表）：每类数据一行默认值；企业验证文件按国家另配（数值线下确定，不预置）。
--                           迁移里按 5.5 预置默认值。商户可读（隐私说明、帮助里展示）。
--   * deletion_record       I5-08“到期自动删除并留删除记录”：保留期任务、租户终止、数据主体请求、商户主动删除，每跑完一次写一行；
--                           只记类别、租户、截止时刻与条数，不记被删的内容。只增不改，不随租户删除（租户彻底删除后它就是删除证明）。
--   * data_subject_request  I5-04 数据主体请求：查阅、更正、删除、带走，走工单（A7 的 ticket）并计时；I5-01 的角色界定落在 controller 列：
--                           买家数据的控制者是商户（平台转给商户并留痕，C10-06），商户账号数据的控制者是平台。
--                           商户能看买家的请求（他是控制者），看不到同事以个人身份提的请求（只有本人看得到）；
--                           买家端（app_public）只能按列提交买家请求（C10-06，R2）。
--   * subprocessor          I5-03 子处理方的公开清单，按版本存：每次新增或变更先公告（announced_at）再生效（effective_from），
--                           同一服务商同时只有一个未结束的版本。商户可读。
--   * breach_incident       I5-05 泄露响应：发现 → 定级 → 通知 → 结案；演练（每半年一次）也记在这里（is_drill）。
--   * breach_notification   每一项通知义务一行（监管机构按国家、当事人按国家、商户按租户），记期限与发出时刻；
--                           法定期限写进触发器：马来西亚、越南的监管机构不晚于发现后 72 小时，新加坡不晚于定级后 3 个日历日。
-- 外键：data_subject_request.ticket_id → ticket（A7，0140）由集成迁移加。
-- 取值来源（逐字一致）：数据级别 ← packages/core/src/data-level.ts 的 DATA_LEVELS。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. retention_policy：保留期限
-- ---------------------------------------------------------------------
CREATE TABLE retention_policy (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  data_category       text NOT NULL CHECK (data_category IN (
                        'SPAM_INQUIRY', 'INQUIRY_AND_CONTACT', 'INQUIRY_ATTACHMENT', 'SOURCE_FILE', 'KYB_DOCUMENT',
                        'PAYMENT_RECORD', 'WALLET_RECORD', 'AUDIT_LOG', 'ANALYTICS_EVENT', 'MODEL_CALL', 'CHAT_MESSAGE',
                        'TERMINATED_TENANT')),
  country             char(2) CHECK (country ~ '^[A-Z]{2}$'),          -- 为空是默认值；只有企业验证文件按国家另配
  retention           interval CHECK (retention > interval '0'),        -- 为空：随上级记录、租户存续期间，或数值待线下确定
  anchor              text NOT NULL CHECK (anchor IN ('CREATED_AT', 'LAST_ACTIVITY', 'PARENT_RECORD', 'TENANT_LIFETIME',
                                                      'RELATIONSHIP_END', 'TENANT_OFFBOARDED')),  -- 从什么时候起算
  is_minimum          boolean NOT NULL DEFAULT false,                   -- “不少于”：到期后才可以删，不要求恰好到期就删
  merchant_adjustable text NOT NULL DEFAULT 'NO' CHECK (merchant_adjustable IN ('NO', 'SHORTEN_ONLY', 'ANY')),
  note                text CHECK (length(note) <= 1000),
  updated_by          uuid REFERENCES user_account(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT retention_policy_period_shape CHECK (CASE
    WHEN anchor IN ('PARENT_RECORD', 'TENANT_LIFETIME') THEN retention IS NULL
    WHEN data_category = 'KYB_DOCUMENT' THEN true                       -- 各国期限线下确定，确定之前可以为空
    ELSE retention IS NOT NULL END),
  CONSTRAINT retention_policy_country_only_kyb CHECK (country IS NULL OR data_category = 'KYB_DOCUMENT')
);
CREATE UNIQUE INDEX retention_policy_key ON retention_policy (data_category, coalesce(country, ''));
CREATE TRIGGER retention_policy_touch BEFORE UPDATE ON retention_policy FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE retention_policy IS 'I5 保留期限配置（I5-08、共用规范 5.5）：每类数据一行默认值，企业验证文件按国家另配（数值线下确定）。保留期任务按它删除并写 deletion_record。商户可读';
COMMENT ON COLUMN retention_policy.data_category IS 'SPAM_INQUIRY 垃圾询盘；INQUIRY_AND_CONTACT 正常询盘与客户；INQUIRY_ATTACHMENT 询盘附件；SOURCE_FILE 原始资料；KYB_DOCUMENT 企业验证文件；PAYMENT_RECORD 支付事件与流水；WALLET_RECORD 钱包流水与充值记录；AUDIT_LOG 审计日志；ANALYTICS_EVENT 统计明细；MODEL_CALL 模型调用记录；CHAT_MESSAGE 聊天记录；TERMINATED_TENANT 已终止租户的全部数据';
COMMENT ON COLUMN retention_policy.anchor IS 'CREATED_AT 自创建起；LAST_ACTIVITY 自最后一次往来起；PARENT_RECORD 随上级记录；TENANT_LIFETIME 租户存续期间；RELATIONSHIP_END 关系终止后；TENANT_OFFBOARDED 租户下线后';
COMMENT ON COLUMN retention_policy.merchant_adjustable IS 'NO 商户不能调；SHORTEN_ONLY 只能调短（聊天记录）；ANY 可调（正常询盘与客户，决策 60）。商户自己的取值存在各模块的设置里（如 inquiry_setting）';

SELECT app_secure_platform_table('retention_policy', true);

-- 按共用规范 5.5 预置默认值（被强制的行级安全连库所有者也挡：以平台角色写入）
SET LOCAL ROLE app_platform;
INSERT INTO retention_policy (data_category, retention, anchor, is_minimum, merchant_adjustable, note) VALUES
  ('SPAM_INQUIRY',        interval '30 days',   'CREATED_AT',        false, 'NO',           '自动删除'),
  ('INQUIRY_AND_CONTACT', interval '12 months', 'LAST_ACTIVITY',     false, 'ANY',          '商户是控制者，可调（决策 60）'),
  ('INQUIRY_ATTACHMENT',  NULL,                 'PARENT_RECORD',     false, 'NO',           '随询盘'),
  ('SOURCE_FILE',         NULL,                 'TENANT_LIFETIME',   false, 'NO',           '商户可随时删'),
  ('KYB_DOCUMENT',        NULL,                 'RELATIONSHIP_END',  true,  'NO',           '关系终止后按各国期限；按国家另配，数值线下确定'),
  ('PAYMENT_RECORD',      interval '7 years',   'CREATED_AT',        true,  'NO',           '财务记录，不少于 7 年；各国年限由会计确认'),
  ('WALLET_RECORD',       interval '7 years',   'CREATED_AT',        true,  'NO',           '不少于 7 年'),
  ('AUDIT_LOG',           interval '24 months', 'CREATED_AT',        true,  'NO',           '不少于 24 个月；越南要求系统日志至少 12 个月'),
  ('ANALYTICS_EVENT',     interval '13 months', 'CREATED_AT',        false, 'NO',           '之后只留汇总'),
  ('MODEL_CALL',          interval '13 months', 'CREATED_AT',        false, 'NO',           '不含正文'),
  ('CHAT_MESSAGE',        interval '90 days',   'CREATED_AT',        false, 'SHORTEN_ONLY', 'R2；会话中枢里的副本同步删除'),
  ('TERMINATED_TENANT',   interval '90 days',   'TENANT_OFFBOARDED', false, 'NO',           '之后彻底删除并留删除证明');
RESET ROLE;

-- ---------------------------------------------------------------------
-- 2. deletion_record：删除记录
-- ---------------------------------------------------------------------
CREATE TABLE deletion_record (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_key                 text NOT NULL UNIQUE CHECK (run_key ~ '^[A-Za-z0-9_.:-]{8,200}$'),  -- 幂等键：同一次删除重跑只记一次
  basis                   text NOT NULL CHECK (basis IN ('RETENTION_EXPIRED', 'TENANT_TERMINATED', 'DATA_SUBJECT_REQUEST', 'MERCHANT_REQUEST')),
  data_category           text NOT NULL CHECK (data_category IN (
                            'SPAM_INQUIRY', 'INQUIRY_AND_CONTACT', 'INQUIRY_ATTACHMENT', 'SOURCE_FILE', 'KYB_DOCUMENT',
                            'PAYMENT_RECORD', 'WALLET_RECORD', 'AUDIT_LOG', 'ANALYTICS_EVENT', 'MODEL_CALL', 'CHAT_MESSAGE',
                            'TERMINATED_TENANT')),
  tenant_id               uuid,                                         -- 软引用：删除记录要比租户活得长
  data_subject_request_id uuid,                                         -- 软引用：因哪个数据主体请求而删
  cutoff                  timestamptz,                                  -- 早于这个时刻的数据被删（按保留期删除时必填）
  retention               interval,                                     -- 当时依据的保留期（快照）
  rows_deleted            bigint NOT NULL CHECK (rows_deleted >= 0),
  objects_deleted         bigint NOT NULL DEFAULT 0 CHECK (objects_deleted >= 0),  -- 对象存储里删掉的文件数
  outcome                 text NOT NULL CHECK (outcome IN ('SUCCEEDED', 'PARTIAL', 'FAILED')),
  error                   text CHECK (length(error) <= 2000),
  started_at              timestamptz NOT NULL,
  finished_at             timestamptz NOT NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deletion_record_timing CHECK (finished_at >= started_at),
  CONSTRAINT deletion_record_retention_shape CHECK (basis <> 'RETENTION_EXPIRED' OR (cutoff IS NOT NULL AND retention IS NOT NULL)),
  CONSTRAINT deletion_record_dsr_shape CHECK ((basis = 'DATA_SUBJECT_REQUEST') = (data_subject_request_id IS NOT NULL)),
  CONSTRAINT deletion_record_tenant_shape CHECK (basis = 'RETENTION_EXPIRED' OR tenant_id IS NOT NULL),
  CONSTRAINT deletion_record_outcome_shape CHECK (outcome = 'SUCCEEDED' OR error IS NOT NULL)
);
CREATE INDEX deletion_record_by_tenant ON deletion_record (tenant_id, finished_at DESC) WHERE tenant_id IS NOT NULL;
CREATE INDEX deletion_record_by_category ON deletion_record (data_category, finished_at DESC);

COMMENT ON TABLE deletion_record IS 'I5 删除记录（I5-08）：每次按保留期、租户终止、数据主体请求或商户要求删除数据后写一行，只记类别、租户、截止时刻与条数，不记内容。只增不改；租户与请求是软引用，租户彻底删除后它就是删除证明。平台表，商户不可见';
COMMENT ON COLUMN deletion_record.basis IS 'RETENTION_EXPIRED 保留期到了；TENANT_TERMINATED 租户下线满 90 天；DATA_SUBJECT_REQUEST 数据主体请求；MERCHANT_REQUEST 商户主动删除';
COMMENT ON COLUMN deletion_record.tenant_id IS '涉及的租户（软引用，不建外键：删除记录要比租户保留得久）；全平台按保留期清理时为空';
SELECT app_secure_platform_table('deletion_record');
SELECT app_make_append_only('deletion_record');

-- ---------------------------------------------------------------------
-- 3. data_subject_request：数据主体请求
-- ---------------------------------------------------------------------
CREATE TABLE data_subject_request (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  ticket_id            uuid,                                            -- 走哪张工单（A7 ticket；外键集成时加）
  request_type         text NOT NULL CHECK (request_type IN ('ACCESS', 'RECTIFICATION', 'ERASURE', 'PORTABILITY')),
  subject_kind         text NOT NULL CHECK (subject_kind IN ('BUYER', 'MERCHANT_USER')),
  controller           text GENERATED ALWAYS AS (CASE subject_kind WHEN 'BUYER' THEN 'MERCHANT' ELSE 'PLATFORM' END) STORED,  -- I5-01 角色界定
  jurisdiction         char(2) CHECK (jurisdiction ~ '^[A-Z]{2}$'),     -- 适用哪国的法律（决定期限）
  requester_name       text CHECK (length(btrim(requester_name)) BETWEEN 1 AND 200),
  requester_email      text NOT NULL CHECK (requester_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' AND length(requester_email) <= 320),
  subject_user_id      uuid REFERENCES user_account(id) ON DELETE SET NULL,  -- 商户成员本人的请求：他的账号（删除账号后置空）
  details              text CHECK (length(details) <= 5000),
  idempotency_key      text CHECK (idempotency_key ~ '^[A-Za-z0-9_.:-]{16,128}$'),  -- 买家页面提交带的幂等键
  status               text NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED', 'IN_PROGRESS', 'FORWARDED', 'COMPLETED', 'REJECTED')),
  received_at          timestamptz NOT NULL DEFAULT now(),
  identity_verified_at timestamptz,
  due_at               timestamptz,                                     -- 办结期限（按适用法律算，由应用写；计时从 received_at 起）
  completed_at         timestamptz,
  outcome_note         text CHECK (length(btrim(outcome_note)) BETWEEN 1 AND 4000),
  handled_by           uuid REFERENCES user_account(id),                -- 负责的员工
  pii_purge_after      date,                                            -- 请求人联系方式的清理日期（期限待定）
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),                                  -- 买家重复提交只算一条
  CONSTRAINT dsr_due_after_receipt CHECK (due_at IS NULL OR due_at > received_at),
  CONSTRAINT dsr_due_required CHECK (status = 'RECEIVED' OR due_at IS NOT NULL),
  CONSTRAINT dsr_closed_shape CHECK (
    (status IN ('COMPLETED', 'REJECTED')) = (completed_at IS NOT NULL)
    AND (status NOT IN ('COMPLETED', 'REJECTED') OR (outcome_note IS NOT NULL AND handled_by IS NOT NULL))),
  CONSTRAINT dsr_completed_verified CHECK (status <> 'COMPLETED' OR identity_verified_at IS NOT NULL),
  CONSTRAINT dsr_forward_only_buyer CHECK (status <> 'FORWARDED' OR subject_kind = 'BUYER'),
  CONSTRAINT dsr_subject_user_only_merchant CHECK (subject_user_id IS NULL OR subject_kind = 'MERCHANT_USER')
);
CREATE INDEX dsr_open ON data_subject_request (due_at) WHERE status IN ('RECEIVED', 'IN_PROGRESS', 'FORWARDED');
CREATE INDEX dsr_by_ticket ON data_subject_request (tenant_id, ticket_id) WHERE ticket_id IS NOT NULL;   -- 集成时加的外键用得到

COMMENT ON TABLE data_subject_request IS 'I5 数据主体请求（I5-04、I5-06、C10-06）：查阅、更正、删除、带走，走工单并计时。买家数据的控制者是商户（平台转给商户并留痕），商户账号数据的控制者是平台（I5-01）。商户看得到买家的请求，同事以个人身份提的请求只有本人看得到；买家端只能按列提交买家请求。清理依据：pii_purge_after';
COMMENT ON COLUMN data_subject_request.controller IS 'I5-01：BUYER 的请求由商户作为控制者处理（平台是处理者，转给商户）；MERCHANT_USER 的请求由平台作为控制者处理。由 subject_kind 算出';
COMMENT ON COLUMN data_subject_request.status IS 'RECEIVED 已收到；IN_PROGRESS 处理中；FORWARDED 已转给商户（只限买家请求）；COMPLETED 已办结（要先核实身份）；REJECTED 已拒绝。办结与拒绝要写结论和负责人，时刻由数据库盖';
COMMENT ON COLUMN data_subject_request.requester_name IS 'PII：请求人姓名';
COMMENT ON COLUMN data_subject_request.requester_email IS 'PII：请求人邮箱，用于回复与核实身份';
COMMENT ON COLUMN data_subject_request.details IS 'PII：请求人写的说明，可能含个人数据';
COMMENT ON COLUMN data_subject_request.ticket_id IS 'A7 ticket 的编号（category = DATA_SUBJECT_REQUEST）；外键 (tenant_id, ticket_id) → ticket (tenant_id, id) 由集成迁移加';

CREATE FUNCTION trg_data_subject_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'RECEIVED' OR NEW.completed_at IS NOT NULL THEN RAISE EXCEPTION '数据主体请求只能从“已收到”开始'; END IF;
    IF NEW.received_at > now() THEN RAISE EXCEPTION '收到时间不能晚于现在'; END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.tenant_id, NEW.request_type, NEW.subject_kind, NEW.requester_email, NEW.idempotency_key, NEW.received_at, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.request_type, OLD.subject_kind, OLD.requester_email, OLD.idempotency_key, OLD.received_at, OLD.created_at) THEN
    RAISE EXCEPTION '请求的类型、主体、请求人与收到时间不可改';
  END IF;
  IF OLD.identity_verified_at IS NOT NULL AND NEW.identity_verified_at IS DISTINCT FROM OLD.identity_verified_at THEN
    RAISE EXCEPTION '身份核实的时刻记下之后不可改';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'RECEIVED' AND NEW.status IN ('IN_PROGRESS', 'FORWARDED', 'COMPLETED', 'REJECTED'))
            OR (OLD.status = 'IN_PROGRESS' AND NEW.status IN ('FORWARDED', 'COMPLETED', 'REJECTED'))
            OR (OLD.status = 'FORWARDED' AND NEW.status IN ('COMPLETED', 'REJECTED'))) THEN
      RAISE EXCEPTION '数据主体请求不允许从 % 变成 %', OLD.status, NEW.status;
    END IF;
    IF NEW.status IN ('COMPLETED', 'REJECTED') THEN NEW.completed_at := now(); END IF;
  ELSIF OLD.status IN ('COMPLETED', 'REJECTED')
        AND ROW(NEW.completed_at, NEW.outcome_note, NEW.handled_by, NEW.due_at) IS DISTINCT FROM ROW(OLD.completed_at, OLD.outcome_note, OLD.handled_by, OLD.due_at) THEN
    RAISE EXCEPTION '办结的请求不可改';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER data_subject_request_guard BEFORE INSERT OR UPDATE ON data_subject_request
  FOR EACH ROW EXECUTE FUNCTION trg_data_subject_request_guard();

-- 商户：只读；买家的请求都看得到（他是控制者），商户成员以个人身份提的请求只有本人看得到
SELECT app_secure_tenant_table('data_subject_request', 'SELECT');
CREATE POLICY buyer_or_self ON data_subject_request AS RESTRICTIVE FOR SELECT TO app_user
  USING (tenant_id = app_tenant_id() AND (subject_kind = 'BUYER' OR subject_user_id = app_user_id()));
-- 买家端（C10-06）：只能按列提交买家请求，限定当前租户、必须带幂等键；读不到任何请求
GRANT INSERT (tenant_id, request_type, subject_kind, jurisdiction, requester_name, requester_email, details, idempotency_key)
  ON data_subject_request TO app_public;
CREATE POLICY public_request ON data_subject_request FOR INSERT TO app_public
  WITH CHECK (tenant_id = app_tenant_id() AND subject_kind = 'BUYER' AND status = 'RECEIVED' AND idempotency_key IS NOT NULL);

-- ---------------------------------------------------------------------
-- 4. subprocessor：子处理方清单（按版本）
-- ---------------------------------------------------------------------
CREATE TABLE subprocessor (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_-]{1,62}$'),   -- 服务商的稳定代码，例如 cloudflare、aws
  version         int NOT NULL CHECK (version > 0),
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  purpose         text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 1000),
  data_levels     text[] NOT NULL CHECK (cardinality(data_levels) > 0
                                         AND data_levels <@ ARRAY['PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED']::text[]),
  locations       text[] NOT NULL DEFAULT '{}' CHECK (i_text_array_valid(locations, '^[A-Z]{2}$', 50)),  -- 数据处理与存放的国家
  announced_at    timestamptz NOT NULL DEFAULT now(),                  -- 向商户公告的时刻
  effective_from  timestamptz NOT NULL,                                -- 生效时刻：不早于公告（变更提前通知）
  effective_until timestamptz,                                         -- 停用时刻：同样要提前公告
  created_by      uuid REFERENCES user_account(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, version),
  CONSTRAINT subprocessor_notice CHECK (effective_from >= announced_at),
  CONSTRAINT subprocessor_period CHECK (effective_until IS NULL OR effective_until > effective_from)
);
CREATE UNIQUE INDEX subprocessor_one_open_version ON subprocessor (code) WHERE effective_until IS NULL;

COMMENT ON TABLE subprocessor IS 'I5 子处理方清单（I5-03）：按版本存，新增或变更先公告再生效（effective_from 不早于 announced_at），停用也要提前定好时刻；同一服务商同时只有一个未结束的版本。公开清单取当前生效的版本；商户可读';
COMMENT ON COLUMN subprocessor.data_levels IS '它接触的数据级别，取值与 packages/core 的 DATA_LEVELS 一致';

CREATE FUNCTION trg_subprocessor_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.announced_at > now() THEN RAISE EXCEPTION '公告时刻不能晚于现在'; END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.code, NEW.version, NEW.name, NEW.purpose, NEW.data_levels, NEW.locations, NEW.announced_at, NEW.effective_from, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.code, OLD.version, OLD.name, OLD.purpose, OLD.data_levels, OLD.locations, OLD.announced_at, OLD.effective_from, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '已公告的子处理方版本不可改；有变化请公告一个新版本';
  END IF;
  IF NEW.effective_until IS DISTINCT FROM OLD.effective_until THEN
    IF OLD.effective_until IS NOT NULL THEN RAISE EXCEPTION '停用时刻定下之后不可改'; END IF;
    IF NEW.effective_until < now() THEN RAISE EXCEPTION '停用要提前定好时刻，不能追溯'; END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER subprocessor_guard BEFORE INSERT OR UPDATE ON subprocessor
  FOR EACH ROW EXECUTE FUNCTION trg_subprocessor_guard();

SELECT app_secure_platform_table('subprocessor', true);

-- ---------------------------------------------------------------------
-- 5. breach_incident 与 breach_notification：泄露事件与通知义务
-- ---------------------------------------------------------------------
CREATE TABLE breach_incident (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title                  text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  description            text CHECK (length(description) <= 10000),     -- 经过与处置；不写个人数据正文
  is_drill               boolean NOT NULL DEFAULT false,                -- 演练（I5-05 每半年一次）
  discovered_at          timestamptz NOT NULL,                          -- 发现时刻：各国期限的起点
  reported_by            uuid REFERENCES user_account(id),
  status                 text NOT NULL DEFAULT 'DISCOVERED' CHECK (status IN ('DISCOVERED', 'ASSESSED', 'NOTIFYING', 'CLOSED')),
  severity               text CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  notifiable             boolean,                                       -- 是否达到报告门槛
  assessed_at            timestamptz,
  assessed_by            uuid REFERENCES user_account(id),
  affected_countries     text[] NOT NULL DEFAULT '{}' CHECK (i_text_array_valid(affected_countries, '^[A-Z]{2}$', 250)),
  affected_data_levels   text[] NOT NULL DEFAULT '{}' CHECK (affected_data_levels <@ ARRAY['PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED']::text[]),
  affected_tenant_count  int CHECK (affected_tenant_count >= 0),
  affected_subject_count int CHECK (affected_subject_count >= 0),       -- 估计的当事人人数
  contained_at           timestamptz,                                   -- 控制住的时刻
  closed_at              timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT breach_assessed_shape CHECK (status = 'DISCOVERED'
    OR (severity IS NOT NULL AND notifiable IS NOT NULL AND assessed_at IS NOT NULL AND assessed_by IS NOT NULL)),
  CONSTRAINT breach_assessed_after_discovery CHECK (assessed_at IS NULL OR assessed_at >= discovered_at),
  CONSTRAINT breach_contained_after_discovery CHECK (contained_at IS NULL OR contained_at >= discovered_at),
  CONSTRAINT breach_closed_shape CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL)),
  CONSTRAINT breach_notifying_only_notifiable CHECK (status <> 'NOTIFYING' OR notifiable IS TRUE)
);
CREATE INDEX breach_incident_open ON breach_incident (discovered_at) WHERE status <> 'CLOSED';

COMMENT ON TABLE breach_incident IS 'I5 泄露事件（I5-05、I5-06）：发现 → 定级 → 通知 → 结案；演练也记在这里（is_drill）。每项通知义务及其期限见 breach_notification。平台表，商户不可见';
COMMENT ON COLUMN breach_incident.status IS 'DISCOVERED 已发现；ASSESSED 已定级（要写级别、是否达到报告门槛、定级人）；NOTIFYING 通知中（只限达到门槛的）；CLOSED 已结案';

CREATE FUNCTION trg_breach_incident_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DISCOVERED' OR NEW.closed_at IS NOT NULL THEN RAISE EXCEPTION '泄露事件只能从“已发现”开始'; END IF;
    IF NEW.discovered_at > now() THEN RAISE EXCEPTION '发现时刻不能晚于现在'; END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.discovered_at, NEW.is_drill, NEW.created_at) IS DISTINCT FROM ROW(OLD.discovered_at, OLD.is_drill, OLD.created_at) THEN
    RAISE EXCEPTION '发现时刻与是否演练不可改（各国期限从发现时刻起算）';
  END IF;
  IF OLD.status <> 'DISCOVERED'
     AND ROW(NEW.severity, NEW.notifiable, NEW.assessed_at, NEW.assessed_by) IS DISTINCT FROM ROW(OLD.severity, OLD.notifiable, OLD.assessed_at, OLD.assessed_by) THEN
    RAISE EXCEPTION '定级之后级别与门槛结论不可改；情况变化请在说明里写明';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'DISCOVERED' AND NEW.status = 'ASSESSED')
            OR (OLD.status = 'ASSESSED' AND NEW.status IN ('NOTIFYING', 'CLOSED'))
            OR (OLD.status = 'NOTIFYING' AND NEW.status = 'CLOSED')) THEN
      RAISE EXCEPTION '泄露事件不允许从 % 变成 %', OLD.status, NEW.status;
    END IF;
    IF NEW.status = 'ASSESSED' THEN NEW.assessed_at := now(); END IF;
    IF NEW.status = 'CLOSED' THEN
      IF EXISTS (SELECT 1 FROM breach_notification n WHERE n.incident_id = NEW.id AND n.sent_at IS NULL) THEN
        RAISE EXCEPTION '还有没发出的通知，不能结案';
      END IF;
      NEW.closed_at := now();
    END IF;
  ELSIF OLD.status = 'CLOSED' THEN
    RAISE EXCEPTION '已结案的事件不可改';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE TABLE breach_notification (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id  uuid NOT NULL REFERENCES breach_incident(id) ON DELETE CASCADE,
  recipient    text NOT NULL CHECK (recipient IN ('REGULATOR', 'DATA_SUBJECTS', 'MERCHANT')),
  jurisdiction char(2) CHECK (jurisdiction ~ '^[A-Z]{2}$'),            -- 监管机构、当事人：哪一国
  tenant_id    uuid REFERENCES tenant(id) ON DELETE CASCADE,            -- 商户：哪一家（平台作为处理者要及时通知商户）
  due_at       timestamptz NOT NULL,                                    -- 期限
  sent_at      timestamptz,                                             -- 发出时刻
  reference    text CHECK (length(btrim(reference)) BETWEEN 1 AND 200), -- 对方的受理编号等
  note         text CHECK (length(note) <= 2000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT breach_notification_target CHECK (CASE recipient
    WHEN 'MERCHANT' THEN tenant_id IS NOT NULL AND jurisdiction IS NULL
    ELSE jurisdiction IS NOT NULL AND tenant_id IS NULL END)
);
-- 同一事件对同一对象只有一项通知义务
CREATE UNIQUE INDEX breach_notification_one ON breach_notification
  (incident_id, recipient, coalesce(jurisdiction, ''), coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX breach_notification_due ON breach_notification (due_at) WHERE sent_at IS NULL;

COMMENT ON TABLE breach_notification IS 'I5 泄露事件的通知义务（I5-05）：监管机构（按国家）、当事人（按国家）、商户（按租户）各一行，记期限与发出时刻。法定期限由触发器守住：马来西亚、越南的监管机构不晚于发现后 72 小时；新加坡不晚于定级后 3 个日历日。平台表，商户不可见';
COMMENT ON COLUMN breach_notification.due_at IS '期限（由应用按规则算，触发器核对不晚于法定期限）。马来西亚当事人“达到门槛的再于 7 天内”、商户“及时”，期限由应用定';

CREATE FUNCTION trg_breach_notification_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_inc record;
  v_latest timestamptz;
BEGIN
  SELECT i.discovered_at, i.assessed_at, i.status INTO v_inc FROM breach_incident i WHERE i.id = NEW.incident_id;
  IF TG_OP = 'UPDATE' THEN
    IF ROW(NEW.incident_id, NEW.recipient, NEW.jurisdiction, NEW.tenant_id, NEW.created_at)
       IS DISTINCT FROM ROW(OLD.incident_id, OLD.recipient, OLD.jurisdiction, OLD.tenant_id, OLD.created_at) THEN
      RAISE EXCEPTION '通知义务的对象不可改';
    END IF;
    IF OLD.sent_at IS NOT NULL AND ROW(NEW.sent_at, NEW.due_at) IS DISTINCT FROM ROW(OLD.sent_at, OLD.due_at) THEN
      RAISE EXCEPTION '发出之后发出时刻与期限不可改';
    END IF;
  ELSIF v_inc.status = 'CLOSED' THEN
    RAISE EXCEPTION '已结案的事件不能再加通知义务';
  END IF;
  IF NEW.sent_at IS NOT NULL AND NEW.sent_at > now() THEN RAISE EXCEPTION '发出时刻不能晚于现在'; END IF;
  -- 法定期限：期限不能比法律要求的更晚
  IF NEW.recipient = 'REGULATOR' THEN
    v_latest := CASE NEW.jurisdiction
                  WHEN 'MY' THEN v_inc.discovered_at + interval '72 hours'
                  WHEN 'VN' THEN v_inc.discovered_at + interval '72 hours'
                  WHEN 'SG' THEN coalesce(v_inc.assessed_at, v_inc.discovered_at) + interval '3 days'
                END;
    IF v_latest IS NOT NULL AND NEW.due_at > v_latest THEN
      RAISE EXCEPTION '% 监管机构的通知期限不能晚于 %', NEW.jurisdiction, v_latest;
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER breach_notification_guard BEFORE INSERT OR UPDATE ON breach_notification
  FOR EACH ROW EXECUTE FUNCTION trg_breach_notification_guard();
-- 事件表的触发器要查通知表，所以等通知表建好再挂
CREATE TRIGGER breach_incident_guard BEFORE INSERT OR UPDATE ON breach_incident
  FOR EACH ROW EXECUTE FUNCTION trg_breach_incident_guard();

SELECT app_secure_platform_table('breach_incident');
SELECT app_secure_platform_table('breach_notification');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('retention_policy', 'PLATFORM', 'I5', false, false, '保留期限配置，按共用规范 5.5 预置；企业验证文件按国家另配；商户可读'),
  ('deletion_record', 'PLATFORM', 'I5', true, false, '删除记录（删除证明）；只增不改，租户与请求是软引用；商户不可见'),
  ('data_subject_request', 'TENANT', 'I5', false, true, '数据主体请求；商户只读买家请求（同事个人请求只有本人可见）；买家端只能按列提交买家请求'),
  ('subprocessor', 'PLATFORM', 'I5', false, false, '子处理方清单，按版本、先公告后生效；商户可读'),
  ('breach_incident', 'PLATFORM', 'I5', false, false, '泄露事件与演练；商户不可见'),
  ('breach_notification', 'PLATFORM', 'I5', false, false, '泄露事件的通知义务与期限；法定期限由触发器守住；商户不可见');
