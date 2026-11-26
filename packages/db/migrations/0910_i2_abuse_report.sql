-- =====================================================================
-- 0910_i2_abuse_report.sql · I2 信任与安全：举报与侵权通知、官方来函
-- 共用规范第 4 节“新增 abuse_report”；I2 模块卡没有列“数据”一栏，I2-08“官方请求的受理流程与留档”要落库，新建 official_request。
--
--   * abuse_report      一张表装三种来路（I2-02、I2-03、I2-04、C10-05）：
--                         SITE_FOOTER       商户站点页脚的“举报此网站”（买家端 app_public 写入，见下）；
--                         EMAIL             举报邮箱，按邮件的 Message-ID 去重；
--                         PRE_PUBLISH_SCAN  发布前检测命中（仿牌关键词、知名品牌标志、仿冒登录页特征、域名形近），
--                                           阻断发布并进队列，按“发布版本 + 规则”去重；
--                         STAFF             员工手工登记（例如电话、线下收到的侵权投诉）。
--                       类别取 I2-01 可接受使用政策禁止的品类与行为；版权与商标投诉（I2-04）记下反通知收到的时刻，
--                       登记与对外文本线下处理。举报人的姓名、邮箱、描述、证据是个人数据；商户看不到举报（保护举报人），
--                       处置结果与申诉在 enforcement_action（0925）里给商户看。
--                       买家端只能按列 INSERT：策略限定当前租户（就是被举报的那个站点）、只能是 SITE_FOOTER、必须带幂等键；读不到任何举报。
--   * official_request  执法与监管机构的来函（I2-08）：受理、复核、答复或拒绝的流程与留档；可能禁止告知商户（保密令）。商户不可见。
-- 两张表都是平台表：被举报或被调查的租户可以为空（邮件举报分拣之前、或来函不针对某个租户）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. abuse_report
-- ---------------------------------------------------------------------
CREATE TABLE abuse_report (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid REFERENCES tenant(id) ON DELETE SET NULL,     -- 被举报的租户；邮件来的举报分拣前可能为空
  source            text NOT NULL CHECK (source IN ('SITE_FOOTER', 'EMAIL', 'PRE_PUBLISH_SCAN', 'STAFF')),
  category          text NOT NULL CHECK (category IN ('COUNTERFEIT', 'PROHIBITED_GOODS', 'EXPORT_CONTROLLED', 'FRAUD',
                                                      'COPYRIGHT', 'TRADEMARK', 'IMPERSONATION', 'OTHER')),
  target_url        text NOT NULL CHECK (target_url ~ '^https?://[^[:space:]]+$' AND length(target_url) <= 2048),  -- 被举报的网址
  description       text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 10000),
  evidence          jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(evidence) = 'array' AND length(evidence::text) <= 20000),  -- 链接、截图的对象键；检测命中时是命中的信号
  reporter_name     text CHECK (length(btrim(reporter_name)) BETWEEN 1 AND 200),
  reporter_email    text CHECK (reporter_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' AND length(reporter_email) <= 320),
  dedupe_key        text CHECK (dedupe_key ~ '^[A-Za-z0-9_.:@<>+=/-]{8,255}$'),  -- 幂等键：页脚表单的提交编号、邮件的 Message-ID、检测的“版本:规则”
  status            text NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW', 'IN_REVIEW', 'ACTIONED', 'DISMISSED')),
  assignee_id       uuid REFERENCES user_account(id),                  -- 接手的员工
  counter_notice_at timestamptz,                                       -- I2-04 收到被投诉商户反通知的时刻
  resolution_note   text CHECK (length(btrim(resolution_note)) BETWEEN 1 AND 4000),
  resolved_by       uuid REFERENCES user_account(id),
  resolved_at       timestamptz,
  received_at       timestamptz NOT NULL DEFAULT now(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),                                              -- 供处置记录用组合外键
  CONSTRAINT abuse_report_dedupe UNIQUE (source, dedupe_key),          -- 同一来路同一幂等键只入库一次（重放、重复拉取邮件）
  CONSTRAINT abuse_report_resolved_shape CHECK (
    (status IN ('ACTIONED', 'DISMISSED')) = (resolved_at IS NOT NULL)
    AND (resolved_at IS NULL) = (resolved_by IS NULL)
    AND (status NOT IN ('ACTIONED', 'DISMISSED') OR resolution_note IS NOT NULL)),
  CONSTRAINT abuse_report_counter_notice CHECK (counter_notice_at IS NULL OR (category IN ('COPYRIGHT', 'TRADEMARK') AND status = 'ACTIONED')),
  CONSTRAINT abuse_report_dedupe_required CHECK (source IN ('STAFF') OR dedupe_key IS NOT NULL)
);
CREATE INDEX abuse_report_queue ON abuse_report (status, received_at) WHERE status IN ('NEW', 'IN_REVIEW');
CREATE INDEX abuse_report_by_tenant ON abuse_report (tenant_id, received_at DESC) WHERE tenant_id IS NOT NULL;

COMMENT ON TABLE abuse_report IS 'I2 举报与侵权通知（I2-02、I2-03、I2-04、C10-05）：站点页脚、举报邮箱、发布前检测、员工登记四种来路，进运营台的“内容与滥用举报”队列。商户看不到举报（保护举报人），处置与申诉见 enforcement_action。买家端只能按列写入本站点的页脚举报。清理依据：received_at（举报人个人数据的保留期限待定）';
COMMENT ON COLUMN abuse_report.category IS 'I2-01 可接受使用政策：COUNTERFEIT 仿冒品牌；PROHIBITED_GOODS 违禁品；EXPORT_CONTROLLED 受出口管制的物项；FRAUD 欺诈；COPYRIGHT 版权侵权；TRADEMARK 商标侵权；IMPERSONATION 仿冒他人网站（含钓鱼登录页、形近域名）；OTHER 其他';
COMMENT ON COLUMN abuse_report.source IS 'SITE_FOOTER 站点页脚“举报此网站”（C10-05）；EMAIL 举报邮箱；PRE_PUBLISH_SCAN 发布前检测命中（I2-02，阻断发布）；STAFF 员工手工登记';
COMMENT ON COLUMN abuse_report.status IS 'NEW 新进；IN_REVIEW 处理中；ACTIONED 已处置（处置记录见 enforcement_action）；DISMISSED 不成立。处置与不成立都要写处理说明，时刻由数据库盖';
COMMENT ON COLUMN abuse_report.description IS 'PII：举报人写的描述，可能含个人数据';
COMMENT ON COLUMN abuse_report.evidence IS 'PII：截图与链接可能含个人数据';
COMMENT ON COLUMN abuse_report.reporter_name IS 'PII：举报人姓名，可不填';
COMMENT ON COLUMN abuse_report.reporter_email IS 'PII：举报人邮箱，用于回复处理结果；版权与商标投诉必须线下核实身份';

CREATE FUNCTION trg_abuse_report_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'NEW' OR NEW.resolved_at IS NOT NULL OR NEW.resolved_by IS NOT NULL OR NEW.counter_notice_at IS NOT NULL THEN
      RAISE EXCEPTION '举报只能从“新进”开始';
    END IF;
    IF NEW.received_at > now() THEN RAISE EXCEPTION '收到时间不能晚于现在'; END IF;
    RETURN NEW;
  END IF;

  IF ROW(NEW.source, NEW.category, NEW.target_url, NEW.description, NEW.evidence, NEW.reporter_name, NEW.reporter_email,
         NEW.dedupe_key, NEW.received_at, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.source, OLD.category, OLD.target_url, OLD.description, OLD.evidence, OLD.reporter_name, OLD.reporter_email,
         OLD.dedupe_key, OLD.received_at, OLD.created_at) THEN
    RAISE EXCEPTION '举报的来路、内容与举报人不可改';
  END IF;
  -- 被举报的租户：分拣时由空填上；已填的不能改成别的租户（租户删除时外键置空除外）
  IF OLD.tenant_id IS NOT NULL AND NEW.tenant_id IS NOT NULL AND NEW.tenant_id <> OLD.tenant_id THEN
    RAISE EXCEPTION '被举报的租户填上之后不能改成别的租户';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'NEW' AND NEW.status IN ('IN_REVIEW', 'ACTIONED', 'DISMISSED'))
            OR (OLD.status = 'IN_REVIEW' AND NEW.status IN ('ACTIONED', 'DISMISSED'))) THEN
      RAISE EXCEPTION '举报不允许从 % 变成 %', OLD.status, NEW.status;
    END IF;
    IF NEW.status IN ('ACTIONED', 'DISMISSED') THEN
      NEW.resolved_at := now();
      NEW.resolved_by := coalesce(NEW.resolved_by, app_staff_id());
    END IF;
  ELSIF ROW(NEW.resolved_at, NEW.resolved_by, NEW.resolution_note) IS DISTINCT FROM ROW(OLD.resolved_at, OLD.resolved_by, OLD.resolution_note) THEN
    RAISE EXCEPTION '处理结果只在结案时写一次';
  END IF;
  IF OLD.counter_notice_at IS NOT NULL AND NEW.counter_notice_at IS DISTINCT FROM OLD.counter_notice_at THEN
    RAISE EXCEPTION '反通知的收到时刻记下之后不可改';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER abuse_report_guard BEFORE INSERT OR UPDATE ON abuse_report
  FOR EACH ROW EXECUTE FUNCTION trg_abuse_report_guard();

SELECT app_secure_platform_table('abuse_report');
-- 买家端：只能按列写入本站点的页脚举报，读不到任何举报
GRANT INSERT (tenant_id, source, category, target_url, description, evidence, reporter_name, reporter_email, dedupe_key)
  ON abuse_report TO app_public;
CREATE POLICY public_report ON abuse_report FOR INSERT TO app_public
  WITH CHECK (tenant_id = app_tenant_id() AND source = 'SITE_FOOTER' AND status = 'NEW' AND dedupe_key IS NOT NULL);

-- ---------------------------------------------------------------------
-- 2. official_request
-- ---------------------------------------------------------------------
CREATE TABLE official_request (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid REFERENCES tenant(id) ON DELETE SET NULL,  -- 涉及的租户；不针对某个租户时为空
  authority               text NOT NULL CHECK (length(btrim(authority)) BETWEEN 2 AND 300),  -- 来函机构
  jurisdiction            char(2) NOT NULL CHECK (jurisdiction ~ '^[A-Z]{2}$'),              -- 来函机构所在国
  request_type            text NOT NULL CHECK (request_type IN ('DATA_DISCLOSURE', 'CONTENT_REMOVAL', 'DATA_PRESERVATION', 'OTHER')),
  reference_no            text CHECK (length(btrim(reference_no)) BETWEEN 1 AND 200),        -- 对方的文号
  received_via            text NOT NULL CHECK (received_via IN ('EMAIL', 'POST', 'PORTAL', 'IN_PERSON', 'OTHER')),
  received_at             timestamptz NOT NULL DEFAULT now(),
  due_at                  timestamptz,                                    -- 对方要求的答复期限
  summary                 text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 4000),
  document_keys           text[] NOT NULL DEFAULT '{}',                   -- 来函与答复文件在对象存储里的键（留档）
  status                  text NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED', 'IN_REVIEW', 'RESPONDED', 'DECLINED')),
  handled_by              uuid REFERENCES user_account(id),               -- 负责的员工
  responded_at            timestamptz,
  response_summary        text CHECK (length(btrim(response_summary)) BETWEEN 1 AND 4000),
  notification_prohibited boolean NOT NULL DEFAULT false,                 -- 来函要求保密、不得告知商户
  merchant_notified_at    timestamptz,                                    -- 告知了涉及的商户的时刻
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT official_request_due_after_receipt CHECK (due_at IS NULL OR due_at > received_at),
  CONSTRAINT official_request_closed_shape CHECK (
    (status IN ('RESPONDED', 'DECLINED')) = (responded_at IS NOT NULL)
    AND (status NOT IN ('RESPONDED', 'DECLINED') OR (response_summary IS NOT NULL AND handled_by IS NOT NULL))),
  CONSTRAINT official_request_gag CHECK (NOT notification_prohibited OR merchant_notified_at IS NULL),
  CONSTRAINT official_request_notice_needs_tenant CHECK (merchant_notified_at IS NULL OR tenant_id IS NOT NULL),
  CONSTRAINT official_request_documents CHECK (cardinality(document_keys) <= 50 AND array_position(document_keys, NULL) IS NULL)
);
CREATE INDEX official_request_open ON official_request (due_at) WHERE status IN ('RECEIVED', 'IN_REVIEW');

COMMENT ON TABLE official_request IS 'I2 执法与监管机构的来函（I2-08）：受理、复核、答复或拒绝，来函与答复文件留档；来函要求保密时不得告知商户。平台表，商户不可见。清理依据：received_at（留档期限待定）';
COMMENT ON COLUMN official_request.request_type IS 'DATA_DISCLOSURE 要求提供数据；CONTENT_REMOVAL 要求删除内容；DATA_PRESERVATION 要求保全数据；OTHER 其他';
COMMENT ON COLUMN official_request.summary IS 'PII：来函要点，可能涉及个人数据；只写要点，原件存对象存储';
COMMENT ON COLUMN official_request.document_keys IS 'PII：来函与答复的原件，可能含个人数据；按 RESTRICTED 级别保管';
COMMENT ON COLUMN official_request.status IS 'RECEIVED 已受理；IN_REVIEW 复核中；RESPONDED 已答复；DECLINED 已拒绝。答复与拒绝都要写要点和负责人，时刻由数据库盖';

CREATE FUNCTION trg_official_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'RECEIVED' OR NEW.responded_at IS NOT NULL THEN RAISE EXCEPTION '来函只能从“已受理”开始'; END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.authority, NEW.jurisdiction, NEW.request_type, NEW.received_via, NEW.received_at, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.authority, OLD.jurisdiction, OLD.request_type, OLD.received_via, OLD.received_at, OLD.created_at) THEN
    RAISE EXCEPTION '来函的机构、类型与收到时间不可改';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'RECEIVED' AND NEW.status IN ('IN_REVIEW', 'RESPONDED', 'DECLINED'))
            OR (OLD.status = 'IN_REVIEW' AND NEW.status IN ('RESPONDED', 'DECLINED'))) THEN
      RAISE EXCEPTION '来函不允许从 % 变成 %', OLD.status, NEW.status;
    END IF;
    IF NEW.status IN ('RESPONDED', 'DECLINED') THEN NEW.responded_at := now(); END IF;
  ELSIF OLD.status IN ('RESPONDED', 'DECLINED')
        AND ROW(NEW.responded_at, NEW.response_summary, NEW.handled_by) IS DISTINCT FROM ROW(OLD.responded_at, OLD.response_summary, OLD.handled_by) THEN
    RAISE EXCEPTION '答复记下之后不可改';
  END IF;
  -- 留档只增不删：文件键只能追加
  IF NOT (OLD.document_keys <@ NEW.document_keys) THEN RAISE EXCEPTION '留档的文件只能追加，不能删'; END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER official_request_guard BEFORE INSERT OR UPDATE ON official_request
  FOR EACH ROW EXECUTE FUNCTION trg_official_request_guard();

SELECT app_secure_platform_table('official_request');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('abuse_report', 'PLATFORM', 'I2', false, true, '举报与侵权通知；商户不可见；买家端只能按列 INSERT 本站点的页脚举报（带幂等键）'),
  ('official_request', 'PLATFORM', 'I2', false, false, '执法与监管机构来函的受理与留档；商户不可见');
