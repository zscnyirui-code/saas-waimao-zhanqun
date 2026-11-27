-- =====================================================================
-- 0630_e4_ledger_refund_dispute.sql · E4 对账、退款与争议
-- 模块卡“数据”：ledger_entry、refund、dispute（共用规范 §4 同一行）。
--
--   * refund        退款（E4-03）：全额或部分，只退经支付机构的收款（原路退回）；要所有者或财务本人、两步验证（L0）；
--                   带幂等键调支付机构；没失败的退款加起来不超过收款金额。结果由平台角色下的回调流程写。
--   * dispute       争议与拒付（E4-04）：收到回调即建（平台写），给出证据清单（形式发票、沟通记录、物流签收）与提交截止时间；
--                   商户的所有者或财务整理证据并标记已提交；胜诉、败诉以支付机构的回调为准。拒付率（E4-05）按这张表算，
--                   超过阈值时由平台把连接设为暂停（0600 的 SUSPENDED）。
--   * ledger_entry  流水（E4-01），只增不改：每笔交易的总额、支付机构手续费、净额（生成列）、结算状态。
--                   一笔支付机构交易在“待结算”“已结算”两种状态下各至多一行（唯一键防重放）：回调先记待结算，
--                   结算报告到了再记已结算，两行的总额必须一致；按交易取最新的一行，就与支付机构的结算报告逐笔对上。
--                   平台不抽佣（决策 94）：流水里没有佣金这一项，没有这样的列，也没有这样的类型。
--
-- 另有两件事放在这里（要用到本文件的表）：
--   * payment_event.refund_id、dispute_id 的外键；
--   * 收款请求的“已退款”“争议中”等流转要有对应的退款、争议记录支撑。
-- =====================================================================

-- ---------- 0. 证据清单的形状 ----------
CREATE FUNCTION e_evidence_checklist_ok(c jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  e jsonb;
BEGIN
  IF c IS NULL OR jsonb_typeof(c) <> 'array' OR jsonb_array_length(c) > 20 OR length(c::text) > 8000 THEN
    RETURN false;
  END IF;
  FOR e IN SELECT x.value FROM jsonb_array_elements(c) AS x LOOP
    IF jsonb_typeof(e) <> 'object' OR (e - ARRAY['item', 'status', 'ref', 'note']) <> '{}'::jsonb THEN
      RETURN false;
    END IF;
    IF (e ->> 'item') IS NULL OR (e ->> 'item') NOT IN ('PROFORMA_INVOICE', 'COMMUNICATION', 'DELIVERY_PROOF', 'OTHER') THEN
      RETURN false;
    END IF;
    IF (e ->> 'status') IS NULL OR (e ->> 'status') NOT IN ('MISSING', 'READY') THEN
      RETURN false;
    END IF;
    IF (e ? 'ref' AND jsonb_typeof(e -> 'ref') IS DISTINCT FROM 'string') OR (e ? 'note' AND jsonb_typeof(e -> 'note') IS DISTINCT FROM 'string') THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END $$;

-- ---------- 1. refund ----------
CREATE TABLE refund (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  payment_request_id uuid NOT NULL,
  provider           text NOT NULL CHECK (provider IN ('PAYPAL', 'AIRWALLEX')),
  currency           text NOT NULL,
  amount_minor       bigint NOT NULL CHECK (amount_minor > 0),
  reason             text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  status             text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED')),
  requested_by       uuid NOT NULL REFERENCES user_account(id),
  requested_mfa_at   timestamptz NOT NULL,                                                     -- 发起那次操作的两步验证时刻
  idempotency_key    text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_.:-]{16,128}$'),      -- 调支付机构退款时用的幂等键
  provider_refund_id text CHECK (length(btrim(provider_refund_id)) BETWEEN 1 AND 200),
  failure_reason     text CHECK (length(btrim(failure_reason)) BETWEEN 1 AND 500),
  succeeded_at       timestamptz,
  failed_at          timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, provider, currency),                      -- 流水用组合外键钉“同一家支付机构、同一币种”
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, provider, provider_refund_id),
  -- 原路退回：只能退经支付机构的收款（银行转账、付款链接的收款 provider 为空，对不上这条外键），币种必须一致
  FOREIGN KEY (tenant_id, payment_request_id, provider, currency) REFERENCES payment_request (tenant_id, id, provider, currency),
  CONSTRAINT refund_succeeded_shape CHECK ((status = 'SUCCEEDED') = (succeeded_at IS NOT NULL)
                                           AND (status <> 'SUCCEEDED' OR provider_refund_id IS NOT NULL)),
  CONSTRAINT refund_failed_shape CHECK ((status = 'FAILED') = (failed_at IS NOT NULL) AND (status <> 'FAILED' OR failure_reason IS NOT NULL))
);
CREATE INDEX refund_by_request ON refund (tenant_id, payment_request_id);
CREATE INDEX refund_list ON refund (tenant_id, created_at DESC);
CREATE TRIGGER refund_touch_updated_at BEFORE UPDATE ON refund
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE refund IS 'E4 退款（E4-03）：全额或部分，原路退回（只退经支付机构的收款）。L0 动作：所有者或财务本人发起，要 15 分钟内的两步验证；带幂等键调支付机构；没失败的退款之和不超过收款金额。结果（成功、失败、支付机构的退款编号）由平台角色下的回调流程写。商户不能改、不能删';
COMMENT ON COLUMN refund.status IS 'PENDING 已发起 → SUCCEEDED 成功 / FAILED 失败（终态）。与 packages/core 的状态机无对应；收款请求在全额退款成功后由回调推到 REFUNDED';

CREATE FUNCTION trg_refund_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
  v_refunded bigint;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- L0：只能人做，而且是所有者或财务本人、刚过两步验证（E4-03）
    PERFORM e_require_member(NEW.tenant_id, NEW.requested_by, ARRAY['OWNER', 'FINANCE'], '退款');
    PERFORM e_require_recent_mfa(NEW.requested_mfa_at, '退款');
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION '退款只能从“已发起”开始';
    END IF;
    -- 锁住这笔收款，并发的两笔退款排队核对总额
    SELECT pr.status, pr.amount_minor INTO r FROM payment_request pr
    WHERE pr.tenant_id = NEW.tenant_id AND pr.id = NEW.payment_request_id FOR UPDATE;
    IF FOUND THEN
      IF r.status <> 'SUCCEEDED' THEN
        RAISE EXCEPTION '只能退已成功的收款（争议中、已退款的不行）';
      END IF;
      SELECT coalesce(sum(f.amount_minor), 0) INTO v_refunded FROM refund f
      WHERE f.tenant_id = NEW.tenant_id AND f.payment_request_id = NEW.payment_request_id AND f.status <> 'FAILED';
      IF v_refunded + NEW.amount_minor > r.amount_minor THEN
        RAISE EXCEPTION '退款总额（已退或在退 %，本次 %）超过收款金额 %', v_refunded, NEW.amount_minor, r.amount_minor USING ERRCODE = '23514';
      END IF;
    END IF;
    NEW.succeeded_at := NULL;
    NEW.failed_at := NULL;
    NEW.failure_reason := NULL;
    NEW.created_at := now();
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.payment_request_id, NEW.provider, NEW.currency, NEW.amount_minor, NEW.reason, NEW.requested_by,
         NEW.requested_mfa_at, NEW.idempotency_key, NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.tenant_id, OLD.payment_request_id, OLD.provider, OLD.currency, OLD.amount_minor, OLD.reason, OLD.requested_by,
         OLD.requested_mfa_at, OLD.idempotency_key, OLD.created_at) THEN
    RAISE EXCEPTION '退款写定后不可改';
  END IF;
  IF current_user <> 'app_platform' THEN
    RAISE EXCEPTION '退款的结果只由支付机构的回调写' USING ERRCODE = '42501';
  END IF;
  IF OLD.provider_refund_id IS NOT NULL AND NEW.provider_refund_id IS DISTINCT FROM OLD.provider_refund_id THEN
    RAISE EXCEPTION '支付机构的退款编号写定后不可改';
  END IF;
  IF OLD.status <> 'PENDING' AND ROW(NEW.status, NEW.failure_reason) IS DISTINCT FROM ROW(OLD.status, OLD.failure_reason) THEN
    RAISE EXCEPTION '退款已经有了结果（%），不能再改', OLD.status;
  END IF;
  NEW.succeeded_at := OLD.succeeded_at;
  NEW.failed_at := OLD.failed_at;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'SUCCEEDED' THEN
      NEW.succeeded_at := now();
    ELSIF NEW.status = 'FAILED' THEN
      NEW.failed_at := now();
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER refund_guard BEFORE INSERT OR UPDATE ON refund
  FOR EACH ROW EXECUTE FUNCTION trg_refund_guard();

-- 商户只能发起与查看；结果由平台写
SELECT app_secure_tenant_table('refund', 'SELECT, INSERT');

-- ---------- 2. dispute ----------
CREATE TABLE dispute (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  payment_request_id    uuid NOT NULL,
  provider              text NOT NULL CHECK (provider IN ('PAYPAL', 'AIRWALLEX')),
  provider_dispute_id   text NOT NULL CHECK (length(btrim(provider_dispute_id)) BETWEEN 1 AND 200),
  currency              text NOT NULL,
  amount_minor          bigint NOT NULL CHECK (amount_minor > 0),
  reason_code           text CHECK (length(btrim(reason_code)) BETWEEN 1 AND 100),             -- 支付机构给的原因代码
  status                text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'SUBMITTED', 'WON', 'LOST')),
  evidence_due_at       timestamptz,                                                           -- 证据提交截止时间（E4-04）
  evidence_checklist    jsonb NOT NULL DEFAULT '[]' CHECK (e_evidence_checklist_ok(evidence_checklist)),
  evidence_submitted_at timestamptz,
  submitted_by          uuid REFERENCES user_account(id),
  opened_at             timestamptz NOT NULL,                                                  -- 支付机构给的发起时间
  closed_at             timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, provider, currency),                      -- 流水用组合外键钉“同一家支付机构、同一币种”
  UNIQUE (tenant_id, provider, provider_dispute_id),               -- 同一争议的回调重放只建一条
  FOREIGN KEY (tenant_id, payment_request_id, provider, currency) REFERENCES payment_request (tenant_id, id, provider, currency),
  CONSTRAINT dispute_submitted_shape CHECK ((evidence_submitted_at IS NULL) = (submitted_by IS NULL)
                                            AND (status <> 'SUBMITTED' OR evidence_submitted_at IS NOT NULL)),
  CONSTRAINT dispute_closed_shape CHECK ((status IN ('WON', 'LOST')) = (closed_at IS NOT NULL))
);
CREATE INDEX dispute_by_request ON dispute (tenant_id, payment_request_id);
CREATE INDEX dispute_open_due ON dispute (evidence_due_at) WHERE status IN ('OPEN', 'SUBMITTED');
-- 拒付率监控（E4-05）按租户、时间扫
CREATE INDEX dispute_rate ON dispute (tenant_id, opened_at);
CREATE TRIGGER dispute_touch_updated_at BEFORE UPDATE ON dispute
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE dispute IS 'E4 争议与拒付（E4-04）：收到支付机构的回调即由平台建一条并告警，带证据清单（形式发票、沟通记录、物流签收）与提交截止时间；商户的所有者或财务整理证据、标记已提交；胜诉、败诉以支付机构的回调为准（平台写）。拒付率（E4-05）按这张表算，超过阈值时平台把连接设为暂停并进入复核';
COMMENT ON COLUMN dispute.status IS 'OPEN 待处理 → SUBMITTED 证据已提交 → WON 胜诉 / LOST 败诉（终态；也可以不提交证据直接有结果）。与 packages/core 的状态机无对应';
COMMENT ON COLUMN dispute.evidence_checklist IS 'E4-04 证据清单：[{item: PROFORMA_INVOICE|COMMUNICATION|DELIVERY_PROOF|OTHER, status: MISSING|READY, ref?, note?}]；新建时没给就由数据库填上三项标准清单。ref 指向发出版本、会话、运单等记录的编号，不放个人数据';

CREATE FUNCTION trg_dispute_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  is_platform boolean := current_user = 'app_platform';
  r record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT is_platform THEN
      RAISE EXCEPTION '争议只由支付机构的回调建立' USING ERRCODE = '42501';
    END IF;
    IF NEW.status <> 'OPEN' THEN
      RAISE EXCEPTION '争议只能以“待处理”建立';
    END IF;
    SELECT pr.status, pr.amount_minor INTO r FROM payment_request pr WHERE pr.tenant_id = NEW.tenant_id AND pr.id = NEW.payment_request_id;
    IF FOUND THEN
      IF r.status NOT IN ('SUCCEEDED', 'DISPUTED', 'REFUNDED') THEN
        RAISE EXCEPTION '只有已付款的收款才会有争议';
      END IF;
      IF NEW.amount_minor > r.amount_minor THEN
        RAISE EXCEPTION '争议金额超过收款金额' USING ERRCODE = '23514';
      END IF;
    END IF;
    IF NEW.evidence_checklist = '[]'::jsonb THEN
      NEW.evidence_checklist := '[{"item": "PROFORMA_INVOICE", "status": "MISSING"},
                                  {"item": "COMMUNICATION", "status": "MISSING"},
                                  {"item": "DELIVERY_PROOF", "status": "MISSING"}]'::jsonb;
    END IF;
    NEW.evidence_submitted_at := NULL;
    NEW.submitted_by := NULL;
    NEW.closed_at := NULL;
    NEW.created_at := now();
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.payment_request_id, NEW.provider, NEW.provider_dispute_id, NEW.currency, NEW.amount_minor, NEW.opened_at, NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.tenant_id, OLD.payment_request_id, OLD.provider, OLD.provider_dispute_id, OLD.currency, OLD.amount_minor, OLD.opened_at, OLD.created_at) THEN
    RAISE EXCEPTION '争议的收款、支付机构编号、金额、发起时间不可改';
  END IF;
  IF OLD.status IN ('WON', 'LOST') THEN
    RAISE EXCEPTION '争议已经有了结果（%），不能再改', OLD.status;
  END IF;
  -- 原因代码、截止时间：支付机构说了算
  IF ROW(NEW.reason_code, NEW.evidence_due_at) IS DISTINCT FROM ROW(OLD.reason_code, OLD.evidence_due_at) AND NOT is_platform THEN
    RAISE EXCEPTION '争议的原因与截止时间只由支付机构的回调写' USING ERRCODE = '42501';
  END IF;
  -- 证据清单：商户的所有者或财务整理（提交之后就不改了）
  IF NEW.evidence_checklist IS DISTINCT FROM OLD.evidence_checklist THEN
    IF OLD.status <> 'OPEN' THEN
      RAISE EXCEPTION '证据已经提交，清单不能再改';
    END IF;
    IF NOT is_platform THEN
      PERFORM e_require_member(NEW.tenant_id, app_user_id(), ARRAY['OWNER', 'FINANCE'], '整理争议证据');
    END IF;
  END IF;
  NEW.evidence_submitted_at := OLD.evidence_submitted_at;
  NEW.closed_at := OLD.closed_at;
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    NEW.submitted_by := OLD.submitted_by;
    RETURN NEW;
  END IF;
  IF OLD.status = 'OPEN' AND NEW.status = 'SUBMITTED' THEN
    IF is_platform THEN
      IF NEW.submitted_by IS NULL THEN
        RAISE EXCEPTION '标记已提交要写明是谁提交的';
      END IF;
    ELSE
      PERFORM e_require_member(NEW.tenant_id, NEW.submitted_by, ARRAY['OWNER', 'FINANCE'], '提交争议证据');
    END IF;
    IF OLD.evidence_due_at IS NOT NULL AND now() > OLD.evidence_due_at THEN
      RAISE EXCEPTION '已过证据提交截止时间（%）', OLD.evidence_due_at;
    END IF;
    NEW.evidence_submitted_at := now();
  ELSIF NEW.status IN ('WON', 'LOST') THEN
    IF NOT is_platform THEN
      RAISE EXCEPTION '争议的结果只由支付机构的回调写' USING ERRCODE = '42501';
    END IF;
    NEW.submitted_by := OLD.submitted_by;
    NEW.closed_at := now();
  ELSE
    RAISE EXCEPTION '争议不允许从 % 变成 %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dispute_guard BEFORE INSERT OR UPDATE ON dispute
  FOR EACH ROW EXECUTE FUNCTION trg_dispute_guard();

-- 商户：看、整理证据、标记已提交；建立与结果由平台写
SELECT app_secure_tenant_table('dispute', 'SELECT, UPDATE');

-- ---------- 3. ledger_entry：只增不改 ----------
CREATE TABLE ledger_entry (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),          -- 不级联：财务记录比租户留得久（§5.5 不少于 7 年）
  psp_connection_id   uuid NOT NULL,
  provider            text NOT NULL CHECK (provider IN ('PAYPAL', 'AIRWALLEX')),
  entry_type          text NOT NULL CHECK (entry_type IN ('CHARGE', 'REFUND', 'DISPUTE', 'DISPUTE_REVERSAL', 'ADJUSTMENT')),
  settlement_status   text NOT NULL CHECK (settlement_status IN ('PENDING', 'SETTLED')),
  provider_txn_id     text NOT NULL CHECK (length(btrim(provider_txn_id)) BETWEEN 1 AND 200),   -- 支付机构那边这笔交易的编号
  payment_request_id  uuid,
  refund_id           uuid,
  dispute_id          uuid,
  payment_event_id    uuid,                                          -- 由哪个支付事件记下（来自结算报告的为空）
  currency            text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  gross_minor         bigint NOT NULL,                               -- 总额：收进为正，退款、拒付为负
  fee_minor           bigint CHECK (fee_minor >= 0),                 -- 支付机构手续费；待结算时可能还不知道
  net_minor           bigint GENERATED ALWAYS AS (gross_minor - fee_minor) STORED,   -- 净额 = 总额 − 手续费
  settlement_batch_id text CHECK (length(btrim(settlement_batch_id)) BETWEEN 1 AND 200), -- 支付机构的结算批次
  settled_on          date,                                           -- 结算日（支付机构结算报告上的日期）
  source              text NOT NULL CHECK (source IN ('WEBHOOK', 'RECONCILE', 'SETTLEMENT_REPORT')),
  occurred_at         timestamptz NOT NULL,                           -- 交易发生时间（支付机构给的）
  recorded_at         timestamptz NOT NULL DEFAULT now(),             -- 记账时刻，由数据库盖
  UNIQUE (tenant_id, id),
  -- 防重放：一笔支付机构交易在每种结算状态下只记一行（回调与对账查询都来记，也只落一次）
  UNIQUE (tenant_id, provider, provider_txn_id, settlement_status),
  FOREIGN KEY (tenant_id, psp_connection_id, provider) REFERENCES psp_connection (tenant_id, id, provider),
  FOREIGN KEY (tenant_id, payment_request_id, provider, currency) REFERENCES payment_request (tenant_id, id, provider, currency),
  FOREIGN KEY (tenant_id, refund_id, provider, currency) REFERENCES refund (tenant_id, id, provider, currency),
  FOREIGN KEY (tenant_id, dispute_id, provider, currency) REFERENCES dispute (tenant_id, id, provider, currency),
  FOREIGN KEY (tenant_id, payment_event_id) REFERENCES payment_event (tenant_id, id),
  CONSTRAINT ledger_entry_settled_shape CHECK (settlement_status <> 'SETTLED'
                                               OR (fee_minor IS NOT NULL AND settlement_batch_id IS NOT NULL AND settled_on IS NOT NULL)),
  CONSTRAINT ledger_entry_pending_shape CHECK (settlement_status <> 'PENDING' OR (settlement_batch_id IS NULL AND settled_on IS NULL)),
  CONSTRAINT ledger_entry_sign CHECK (CASE entry_type
    WHEN 'CHARGE' THEN gross_minor > 0
    WHEN 'REFUND' THEN gross_minor < 0
    WHEN 'DISPUTE' THEN gross_minor < 0
    WHEN 'DISPUTE_REVERSAL' THEN gross_minor > 0
    ELSE true END),
  CONSTRAINT ledger_entry_refs CHECK (CASE entry_type
    WHEN 'CHARGE' THEN payment_request_id IS NOT NULL AND refund_id IS NULL AND dispute_id IS NULL
    WHEN 'REFUND' THEN payment_request_id IS NOT NULL AND refund_id IS NOT NULL AND dispute_id IS NULL
    WHEN 'DISPUTE' THEN payment_request_id IS NOT NULL AND dispute_id IS NOT NULL AND refund_id IS NULL
    WHEN 'DISPUTE_REVERSAL' THEN payment_request_id IS NOT NULL AND dispute_id IS NOT NULL AND refund_id IS NULL
    ELSE true END)
);
-- 报表（E4-02）按日、按月汇总；导出给会计
CREATE INDEX ledger_entry_report ON ledger_entry (tenant_id, occurred_at);
CREATE INDEX ledger_entry_settlement ON ledger_entry (tenant_id, settled_on) WHERE settlement_status = 'SETTLED';
CREATE INDEX ledger_entry_by_request ON ledger_entry (tenant_id, payment_request_id) WHERE payment_request_id IS NOT NULL;
CREATE INDEX ledger_entry_by_refund ON ledger_entry (tenant_id, refund_id) WHERE refund_id IS NOT NULL;
CREATE INDEX ledger_entry_by_dispute ON ledger_entry (tenant_id, dispute_id) WHERE dispute_id IS NOT NULL;
CREATE INDEX ledger_entry_by_event ON ledger_entry (tenant_id, payment_event_id) WHERE payment_event_id IS NOT NULL;

COMMENT ON TABLE ledger_entry IS 'E4 流水（E4-01）：每笔支付机构交易的总额、手续费、净额与结算状态，只增不改、不随租户级联删除（§5.5 不少于 7 年）。一笔交易在待结算、已结算下各至多一行（唯一键防重放，回调重放、对账查询都只落一次），两行总额必须一致；按交易取最新的一行，与支付机构的结算报告逐笔一致。平台不抽佣（决策 94）：没有佣金这一项。商户只读，由平台角色下的回调、对账、结算报告导入流程写；报表（E4-02）按 occurred_at、settled_on 汇总';
COMMENT ON COLUMN ledger_entry.entry_type IS 'CHARGE 收款（+）；REFUND 退款（−）；DISPUTE 拒付扣回（−）；DISPUTE_REVERSAL 争议胜诉退回（+）；ADJUSTMENT 支付机构的其他调整（±，例如单独收的争议手续费）。没有佣金：平台不抽佣';
COMMENT ON COLUMN ledger_entry.settlement_status IS 'PENDING 待结算（回调先记）；SETTLED 已结算（结算报告到了再记一行，要有结算批次与结算日）。同一笔交易两行并存时以 SETTLED 为准';

CREATE FUNCTION trg_ledger_entry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
  v_gross bigint;
BEGIN
  -- 与所指的收款、退款、争议对得上：同一条连接；金额逐笔一致
  IF NEW.payment_request_id IS NOT NULL THEN
    SELECT pr.psp_connection_id, pr.amount_minor INTO r FROM payment_request pr WHERE pr.tenant_id = NEW.tenant_id AND pr.id = NEW.payment_request_id;
    IF FOUND THEN
      IF r.psp_connection_id IS DISTINCT FROM NEW.psp_connection_id THEN
        RAISE EXCEPTION '流水的连接与收款请求的连接不一致' USING ERRCODE = '23514';
      END IF;
      IF NEW.entry_type = 'CHARGE' AND NEW.gross_minor <> r.amount_minor THEN
        RAISE EXCEPTION '收款流水的总额（%）与收款请求的金额（%）不一致', NEW.gross_minor, r.amount_minor USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  IF NEW.refund_id IS NOT NULL THEN
    SELECT f.payment_request_id, f.amount_minor INTO r FROM refund f WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.refund_id;
    IF FOUND AND (r.payment_request_id IS DISTINCT FROM NEW.payment_request_id OR NEW.gross_minor <> -r.amount_minor) THEN
      RAISE EXCEPTION '退款流水与退款记录对不上（收款或金额）' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.dispute_id IS NOT NULL THEN
    SELECT d.payment_request_id, d.amount_minor INTO r FROM dispute d WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.dispute_id;
    IF FOUND AND (r.payment_request_id IS DISTINCT FROM NEW.payment_request_id OR abs(NEW.gross_minor) <> r.amount_minor) THEN
      RAISE EXCEPTION '争议流水与争议记录对不上（收款或金额）' USING ERRCODE = '23514';
    END IF;
  END IF;
  -- 已结算的那一行与待结算的那一行：同一笔交易，总额、类型、币种必须一致
  IF NEW.settlement_status = 'SETTLED' THEN
    SELECT l.gross_minor, l.entry_type, l.currency INTO r FROM ledger_entry l
    WHERE l.tenant_id = NEW.tenant_id AND l.provider = NEW.provider AND l.provider_txn_id = NEW.provider_txn_id AND l.settlement_status = 'PENDING';
    IF FOUND AND ROW(r.gross_minor, r.entry_type, r.currency) IS DISTINCT FROM ROW(NEW.gross_minor, NEW.entry_type, NEW.currency) THEN
      RAISE EXCEPTION '结算报告上的这笔交易与待结算的记录对不上（总额、类型或币种）' USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.recorded_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER ledger_entry_guard BEFORE INSERT ON ledger_entry
  FOR EACH ROW EXECUTE FUNCTION trg_ledger_entry_guard();

SELECT app_secure_tenant_table('ledger_entry', 'SELECT');
SELECT app_make_append_only('ledger_entry');

-- ---------- 4. 支付事件的退款、争议外键 ----------
ALTER TABLE payment_event
  ADD CONSTRAINT payment_event_refund_fk FOREIGN KEY (tenant_id, refund_id) REFERENCES refund (tenant_id, id),
  ADD CONSTRAINT payment_event_dispute_fk FOREIGN KEY (tenant_id, dispute_id) REFERENCES dispute (tenant_id, id);

-- ---------- 5. 收款请求的“已退款”“争议中”要有退款、争议记录支撑 ----------
CREATE FUNCTION trg_payment_request_money_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_refunded bigint;
BEGIN
  IF OLD.status = 'SUCCEEDED' AND NEW.status = 'REFUNDED' THEN
    SELECT coalesce(sum(f.amount_minor), 0) INTO v_refunded FROM refund f
    WHERE f.tenant_id = NEW.tenant_id AND f.payment_request_id = NEW.id AND f.status = 'SUCCEEDED';
    IF v_refunded < NEW.amount_minor THEN
      RAISE EXCEPTION '退款成功的总额（%）还不到收款金额（%），不能标为已退款', v_refunded, NEW.amount_minor USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status = 'SUCCEEDED' AND NEW.status = 'DISPUTED' THEN
    IF NOT EXISTS (SELECT 1 FROM dispute d WHERE d.tenant_id = NEW.tenant_id AND d.payment_request_id = NEW.id AND d.status IN ('OPEN', 'SUBMITTED')) THEN
      RAISE EXCEPTION '没有进行中的争议记录，不能标为争议中' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status = 'DISPUTED' AND NEW.status = 'SUCCEEDED' THEN
    IF EXISTS (SELECT 1 FROM dispute d WHERE d.tenant_id = NEW.tenant_id AND d.payment_request_id = NEW.id AND d.status IN ('OPEN', 'SUBMITTED'))
       OR NOT EXISTS (SELECT 1 FROM dispute d WHERE d.tenant_id = NEW.tenant_id AND d.payment_request_id = NEW.id AND d.status = 'WON') THEN
      RAISE EXCEPTION '争议胜诉之后才能回到成功' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status = 'DISPUTED' AND NEW.status = 'REFUNDED' THEN
    IF NOT EXISTS (SELECT 1 FROM dispute d WHERE d.tenant_id = NEW.tenant_id AND d.payment_request_id = NEW.id AND d.status = 'LOST') THEN
      RAISE EXCEPTION '争议败诉之后才能标为已退款' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_request_money_evidence BEFORE UPDATE OF status ON payment_request
  FOR EACH ROW EXECUTE FUNCTION trg_payment_request_money_evidence();

-- ---------- 6. 登记 ----------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('refund', 'TENANT', 'E4', false, false, '退款：所有者或财务本人加两步验证发起（L0）；原路退回；总额不超过收款；结果由平台回调写；商户不能改删'),
  ('dispute', 'TENANT', 'E4', false, false, '争议与拒付：平台按回调建立与定结果；商户整理证据、标记已提交'),
  ('ledger_entry', 'TENANT', 'E4', true, false, '流水：只增不改；(tenant_id, provider, provider_txn_id, settlement_status) 唯一防重放；没有佣金；不随租户级联删除；商户只读');
