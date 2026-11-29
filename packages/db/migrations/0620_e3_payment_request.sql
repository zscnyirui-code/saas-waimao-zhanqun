-- =====================================================================
-- 0620_e3_payment_request.sql · E3 收款单与里程碑
-- 模块卡“数据”：payment_plan、payment_request、payment_event（只增不改）、bank_transfer_claim（共用规范 §4 同一行）。
--
--   * payment_plan        由报价或形式发票生成的付款计划（E3-01）：样品费、定金（比例可设）、尾款或自定义里程碑。
--                         里程碑写在 milestones 里，金额之和必须等于报价总额；币种与总额用组合外键钉在报价上。
--   * payment_request     每个里程碑一条收款请求（E3-02、E3-03）：金额、币种、到期时间、可用的支付方式、备注，一次有效。
--                         三种收法：PSP 经商户自己的支付机构（托管结账页，卡号只在支付机构页面上输入）；
--                         BANK_TRANSFER 银行转账到已锁定的收款账户（E2-05）；PAYMENT_LINK 商户贴的付款链接（E2-13）。
--                         状态照 packages/core 的 paymentRequestMachine，流转在库里再核一遍：经支付机构的状态只能由回调
--                         （平台角色下的回调流程）推动；银行转账、付款链接由所有者或财务本人核销并填备注（E3-09、R-005），
--                         或由对账任务按金额与附言自动匹配。人工复核（E3-05）的结论只由平台给出。
--   * payment_event       支付机构的回调与对账查询到的事件，只增不改（E3-07）。同一支付机构同一事件编号只入库一次：
--                         同一回调重放 10 次，只有第一次落库，后面的 ON CONFLICT DO NOTHING，账目只变一次。
--                         只存事件编号、类型、金额、状态与经过筛选的载荷；载荷里出现卡号、有效期、安全码或个人信息的键，数据库拒收。
--   * bank_transfer_claim 买家上传的水单（或付款凭证）与商户代传的凭证（E3-09、E2-13）：只是待核对的申报，不推动收款状态（R-005）。
--
-- 另有两条 E2 的规则放在这里（要用到收款请求表）：
--   * 连接切到正式模式之前，这条连接在沙箱里至少收成功过一笔（E2-10）；
--   * 连接断开时，未付的支付链接立即作废（E2-09）。
-- 买家端：凭报价的链接令牌（见 0610）读对应报价的收款请求的必要列，状态与复核限定；能为待付的银行转账、付款链接上传水单。
-- =====================================================================

-- ---------- 0. 本文件用到的两个纯函数 ----------
-- 付款计划的里程碑：1 到 10 个，按 1、2、3 编号，金额为正整数，总和等于计划总额
CREATE FUNCTION e_milestones_ok(m jsonb, total bigint) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  e jsonb;
  i int := 0;
  s numeric := 0;
BEGIN
  IF m IS NULL OR total IS NULL OR jsonb_typeof(m) <> 'array' OR jsonb_array_length(m) NOT BETWEEN 1 AND 10 THEN
    RETURN false;
  END IF;
  FOR e IN SELECT x.value FROM jsonb_array_elements(m) AS x LOOP
    i := i + 1;
    IF jsonb_typeof(e) <> 'object' OR (e - ARRAY['seq', 'kind', 'label', 'percent_bps', 'amount_minor']) <> '{}'::jsonb THEN
      RETURN false;
    END IF;
    IF jsonb_typeof(e -> 'seq') IS DISTINCT FROM 'number' OR (e ->> 'seq') <> i::text THEN
      RETURN false;
    END IF;
    IF (e ->> 'kind') IS NULL OR (e ->> 'kind') NOT IN ('SAMPLE_FEE', 'DEPOSIT', 'BALANCE', 'CUSTOM') THEN
      RETURN false;
    END IF;
    IF jsonb_typeof(e -> 'label') IS DISTINCT FROM 'string' OR length(btrim(e ->> 'label')) NOT BETWEEN 1 AND 100 THEN
      RETURN false;
    END IF;
    IF jsonb_typeof(e -> 'amount_minor') IS DISTINCT FROM 'number' OR (e ->> 'amount_minor') !~ '^[1-9][0-9]{0,17}$' THEN
      RETURN false;
    END IF;
    IF e ? 'percent_bps' AND (jsonb_typeof(e -> 'percent_bps') IS DISTINCT FROM 'number'
                              OR (e ->> 'percent_bps') !~ '^[1-9][0-9]{0,4}$' OR (e ->> 'percent_bps')::int > 10000) THEN
      RETURN false;
    END IF;
    s := s + (e ->> 'amount_minor')::numeric;
  END LOOP;
  RETURN s = total;
END $$;

-- 支付事件的载荷里不许出现卡号、有效期、安全码、磁道，也不许出现个人信息的键（只增不改的表删不掉，个人信息进来就清不掉）
CREATE FUNCTION e_payload_is_clean(p jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT p::text !~* ('"(number|card_?number|card_?num|card_?no|pan|cvv2?|cvc2?|cvn|security_?code|exp_?month|exp_?year'
                      || '|expiry_?month|expiry_?year|expiration_?month|expiration_?year|track_?1|track_?2|track_?data|magstripe'
                      || '|email|email_?address|phone|phone_?number|first_?name|last_?name|full_?name|given_?name|surname'
                      || '|address|billing_?address|shipping_?address|billing_?details|payer|ip_?address|date_?of_?birth)"\s*:')
$$;

-- paymentRequestMachine 的流转（与 packages/core/src/state-machines.ts 逐条一致）
CREATE FUNCTION e_payment_request_transition_ok(f text, t text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT (f, t) IN (('PENDING', 'PROCESSING'), ('PENDING', 'SUCCEEDED'), ('PENDING', 'FAILED'), ('PENDING', 'EXPIRED'),
                    ('PROCESSING', 'SUCCEEDED'), ('PROCESSING', 'FAILED'), ('PROCESSING', 'EXPIRED'),
                    ('SUCCEEDED', 'REFUNDED'), ('SUCCEEDED', 'DISPUTED'), ('DISPUTED', 'SUCCEEDED'), ('DISPUTED', 'REFUNDED'))
$$;

-- ---------- 1. payment_plan ----------
CREATE TABLE payment_plan (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  quote_id     uuid NOT NULL,                                      -- 由哪一版报价或形式发票生成
  currency     text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  total_minor  bigint NOT NULL CHECK (total_minor > 0),
  milestones   jsonb NOT NULL CHECK (e_milestones_ok(milestones, total_minor)),
  status       text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED')),
  created_by   uuid REFERENCES user_account(id),
  cancelled_at timestamptz,
  cancelled_by uuid REFERENCES user_account(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, quote_id, currency),                      -- 收款请求用组合外键钉住报价与币种
  -- 币种与总额必须就是那一版报价的（报价发出后两者冻结）
  FOREIGN KEY (tenant_id, quote_id, currency, total_minor) REFERENCES quote (tenant_id, id, currency, total_minor),
  CONSTRAINT payment_plan_cancelled_shape CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL))
);
-- 一版报价同时只有一个在用的付款计划
CREATE UNIQUE INDEX payment_plan_one_active ON payment_plan (tenant_id, quote_id) WHERE status = 'ACTIVE';
CREATE TRIGGER payment_plan_touch_updated_at BEFORE UPDATE ON payment_plan
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE payment_plan IS 'E3 付款计划（E3-01）：由已发出的报价或形式发票生成，里程碑是样品费、定金（比例可设）、尾款或自定义；里程碑金额之和等于报价总额，币种与总额用组合外键钉在那一版报价上。写定后只能取消（取消前要先作废进行中的收款请求），要改就取消后重建';
COMMENT ON COLUMN payment_plan.milestones IS '里程碑数组：[{seq: 1.., kind: SAMPLE_FEE|DEPOSIT|BALANCE|CUSTOM, label, percent_bps?, amount_minor}]。按 1、2、3 编号，金额为正整数、总和等于 total_minor；定金比例 percent_bps 是万分比，金额由应用按 packages/core 的 mulDiv 算好，最后一项吸收取整差';
COMMENT ON COLUMN payment_plan.status IS 'ACTIVE 在用 → CANCELLED 已取消（终态）。与 packages/core 的状态机无对应';

CREATE FUNCTION trg_payment_plan_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'ACTIVE' THEN
      RAISE EXCEPTION '付款计划只能以“在用”建立';
    END IF;
    IF current_user = 'app_user' AND NEW.created_by IS NOT NULL AND NEW.created_by IS DISTINCT FROM app_user_id() THEN
      RAISE EXCEPTION '付款计划的创建人必须是当前登录的成员' USING ERRCODE = '42501';
    END IF;
    -- 后台会话里的人要有“创建收款请求”的角色（packages/core 的 payment_request.create：所有者、管理员、业务、财务）
    IF current_user = 'app_user' AND app_user_id() IS NOT NULL THEN
      PERFORM e_require_member(NEW.tenant_id, app_user_id(), ARRAY['payment_request.create'], '生成付款计划');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = NEW.tenant_id AND q.id = NEW.quote_id AND q.status IN ('SENT', 'VIEWED', 'ACCEPTED')) THEN
      RAISE EXCEPTION '只能由已发出且仍有效的报价或形式发票生成付款计划（E3-01）';
    END IF;
    NEW.cancelled_at := NULL;
    NEW.cancelled_by := NULL;
    NEW.created_at := now();
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.quote_id, NEW.currency, NEW.total_minor, NEW.milestones, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.quote_id, OLD.currency, OLD.total_minor, OLD.milestones, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '付款计划写定后不可改：要改就取消后重建';
  END IF;
  IF OLD.status = 'CANCELLED' THEN
    RAISE EXCEPTION '已取消的付款计划不能再改';
  END IF;
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    NEW.cancelled_at := OLD.cancelled_at;
    NEW.cancelled_by := OLD.cancelled_by;
    RETURN NEW;
  END IF;
  -- 只剩 ACTIVE → CANCELLED
  IF EXISTS (SELECT 1 FROM payment_request pr WHERE pr.tenant_id = NEW.tenant_id AND pr.plan_id = NEW.id AND pr.status IN ('PENDING', 'PROCESSING')) THEN
    RAISE EXCEPTION '还有进行中的收款请求：先把它们作废，再取消付款计划';
  END IF;
  NEW.cancelled_at := now();
  NEW.cancelled_by := coalesce(app_user_id(), app_staff_id());
  RETURN NEW;
END $$;
CREATE TRIGGER payment_plan_guard BEFORE INSERT OR UPDATE ON payment_plan
  FOR EACH ROW EXECUTE FUNCTION trg_payment_plan_guard();

SELECT app_secure_tenant_table('payment_plan', 'SELECT, INSERT, UPDATE');

-- ---------- 2. payment_request ----------
CREATE TABLE payment_request (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  plan_id                 uuid NOT NULL,
  quote_id                uuid NOT NULL,
  milestone_seq           smallint NOT NULL CHECK (milestone_seq BETWEEN 1 AND 10),
  milestone_kind          text NOT NULL CHECK (milestone_kind IN ('SAMPLE_FEE', 'DEPOSIT', 'BALANCE', 'CUSTOM')),   -- 由数据库从计划拷贝
  label                   text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 100),                            -- 由数据库从计划拷贝
  method                  text NOT NULL CHECK (method IN ('PSP', 'BANK_TRANSFER', 'PAYMENT_LINK')),
  psp_connection_id       uuid,
  provider                text CHECK (provider IN ('PAYPAL', 'AIRWALLEX')),
  payout_account_id       uuid,
  payment_link_id         uuid,
  currency                text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor            bigint NOT NULL CHECK (amount_minor > 0),                                                -- 由数据库从计划拷贝
  -- 与 packages/core 的 paymentRequestMachine.states 逐字一致
  status                  text NOT NULL DEFAULT 'PENDING'
                          CHECK (status IN ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'EXPIRED', 'REFUNDED', 'DISPUTED')),
  livemode                boolean,                                                                                  -- 经支付机构时：是否正式模式（由数据库按连接填）
  expires_at              timestamptz NOT NULL,                                                                     -- E3-03 到期时间
  allowed_payment_methods text[] NOT NULL DEFAULT '{}'                                                              -- E3-03 可用的支付方式；空 = 商户账户里开通的全部
                          CHECK (cardinality(allowed_payment_methods) <= 10
                                 AND array_to_string(allowed_payment_methods, ',') ~ '^([A-Z][A-Z0-9_]{1,39}(,[A-Z][A-Z0-9_]{1,39})*)?$'),
  note                    text CHECK (length(note) <= 500),                                                         -- E3-03 备注，买家看得到
  idempotency_key         text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_.:-]{16,128}$'),                      -- 到支付机构创建收款时用的幂等键
  provider_payment_id     text CHECK (length(btrim(provider_payment_id)) BETWEEN 1 AND 200),                       -- 支付机构那边的收款编号
  checkout_url            text CHECK (checkout_url ~ '^https://[^[:space:]]+$' AND length(checkout_url) <= 2048),   -- 托管结账页
  transfer_reference      text CHECK (transfer_reference ~ '^[A-Z0-9][A-Z0-9-]{5,34}$'),                           -- 银行转账的附言码，自动匹配用
  review_status           text NOT NULL DEFAULT 'NOT_REQUIRED' CHECK (review_status IN ('NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED')),
  review_reasons          jsonb CHECK (review_reasons IS NULL OR (jsonb_typeof(review_reasons) = 'array' AND length(review_reasons::text) <= 4000)),
  reviewed_by             uuid REFERENCES user_account(id),
  reviewed_at             timestamptz,
  reconciled_by           uuid REFERENCES user_account(id),                                                         -- E3-09 商户标记已收的人
  reconcile_note          text CHECK (length(btrim(reconcile_note)) BETWEEN 1 AND 1000),
  bank_txn_ref            text CHECK (length(btrim(bank_txn_ref)) BETWEEN 1 AND 200),                              -- 自动匹配到的那笔流水
  paid_at                 timestamptz,
  status_changed_at       timestamptz NOT NULL DEFAULT now(),
  created_by              uuid REFERENCES user_account(id),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, currency),                                -- 水单用组合外键钉币种
  UNIQUE (tenant_id, id, provider, currency),                      -- 退款、争议、流水用组合外键钉“同一家支付机构、同一币种”
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, provider, provider_payment_id),
  UNIQUE (tenant_id, transfer_reference),
  FOREIGN KEY (tenant_id, plan_id, quote_id, currency) REFERENCES payment_plan (tenant_id, id, quote_id, currency),
  FOREIGN KEY (tenant_id, psp_connection_id, provider) REFERENCES psp_connection (tenant_id, id, provider),
  FOREIGN KEY (tenant_id, payout_account_id) REFERENCES payout_account (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_link_id) REFERENCES payment_link (tenant_id, id),
  CONSTRAINT payment_request_method_refs CHECK (CASE method
    WHEN 'PSP' THEN psp_connection_id IS NOT NULL AND provider IS NOT NULL AND livemode IS NOT NULL
                    AND payout_account_id IS NULL AND payment_link_id IS NULL AND transfer_reference IS NULL
    WHEN 'BANK_TRANSFER' THEN payout_account_id IS NOT NULL AND transfer_reference IS NOT NULL
                    AND psp_connection_id IS NULL AND provider IS NULL AND livemode IS NULL AND payment_link_id IS NULL
    WHEN 'PAYMENT_LINK' THEN payment_link_id IS NOT NULL
                    AND psp_connection_id IS NULL AND provider IS NULL AND livemode IS NULL AND payout_account_id IS NULL
  END),
  CONSTRAINT payment_request_psp_fields CHECK (method = 'PSP'
                                               OR (provider_payment_id IS NULL AND checkout_url IS NULL AND cardinality(allowed_payment_methods) = 0)),
  -- E2-12：PayPal 通道只开 PayPal 钱包一种支付方式
  CONSTRAINT payment_request_paypal_wallet_only CHECK (provider IS DISTINCT FROM 'PAYPAL' OR allowed_payment_methods <@ ARRAY['PAYPAL']::text[]),
  CONSTRAINT payment_request_paid_shape CHECK ((status IN ('SUCCEEDED', 'REFUNDED', 'DISPUTED')) = (paid_at IS NOT NULL)),
  CONSTRAINT payment_request_review_shape CHECK ((review_status IN ('APPROVED', 'REJECTED')) = (reviewed_at IS NOT NULL)
                                                 AND (review_status <> 'PENDING' OR review_reasons IS NOT NULL)),
  CONSTRAINT payment_request_reconcile_pair CHECK ((reconciled_by IS NULL) = (reconcile_note IS NULL))
);
-- 一个里程碑同时只有一条有效的收款请求（失败、过期、已全额退款的可以重发）
CREATE UNIQUE INDEX payment_request_one_live_per_milestone ON payment_request (tenant_id, plan_id, milestone_seq)
  WHERE status IN ('PENDING', 'PROCESSING', 'SUCCEEDED', 'DISPUTED');
CREATE INDEX payment_request_by_quote ON payment_request (tenant_id, quote_id);
CREATE INDEX payment_request_list ON payment_request (tenant_id, status, created_at DESC);
CREATE INDEX payment_request_by_connection ON payment_request (tenant_id, psp_connection_id) WHERE psp_connection_id IS NOT NULL;
-- 每小时对账兜底（E3-07）、到期作废（E3-03）扫这里
CREATE INDEX payment_request_open ON payment_request (status, expires_at) WHERE status IN ('PENDING', 'PROCESSING');
CREATE INDEX payment_request_review_queue ON payment_request (created_at) WHERE review_status = 'PENDING';
CREATE TRIGGER payment_request_touch_updated_at BEFORE UPDATE ON payment_request
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE payment_request IS 'E3 收款请求：付款计划里一个里程碑的一条支付链接（E3-02、E3-03），一次有效。经支付机构（托管结账页，卡号只在支付机构页面输入）、银行转账到已锁定的收款账户、或商户贴的付款链接。状态照 paymentRequestMachine，流转在库里再核一遍：经支付机构的状态只由平台角色下的回调推动；银行转账与付款链接由所有者或财务本人核销并填备注，或由对账任务按流水自动匹配（E3-09）。人工复核（E3-05）的结论只由平台给出，复核中、被拒的买家看不到。商户不能删';
COMMENT ON COLUMN payment_request.status IS 'paymentRequestMachine：PENDING 待付 → PROCESSING 处理中 → SUCCEEDED 成功 / FAILED 失败 / EXPIRED 过期；SUCCEEDED → REFUNDED 已退款、DISPUTED 争议中；DISPUTED → SUCCEEDED（胜诉）/ REFUNDED（败诉）。回调乱序时，处理程序用带条件的更新（WHERE status IN 可流出的状态），不合规的倒退被数据库拒绝';
COMMENT ON COLUMN payment_request.review_status IS 'E3-05 额度与风控：NOT_REQUIRED 不需复核；PENDING 进入人工复核（必须写 review_reasons）→ APPROVED 放行 / REJECTED 拒绝（随后由系统作废）。只有平台能给结论。与 packages/core 的状态机无对应';
COMMENT ON COLUMN payment_request.idempotency_key IS '到支付机构创建这笔收款时的幂等键（对外副作用都带幂等键）；同一租户内唯一，重试时沿用';
COMMENT ON COLUMN payment_request.livemode IS '经支付机构时：创建时连接是否在正式模式（由数据库按连接填）；沙箱里成功过的请求是切正式模式的前提（E2-10）。银行转账、付款链接为空';
COMMENT ON COLUMN payment_request.transfer_reference IS '银行转账时请买家写在附言里的码（租户内唯一），对账任务按金额与附言自动匹配流水（E3-09）';

CREATE FUNCTION trg_payment_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  is_platform boolean := current_user = 'app_platform';
  r record;
  m jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION '收款请求只能从“待付”开始';
    END IF;
    IF NEW.review_status NOT IN ('NOT_REQUIRED', 'PENDING') THEN
      RAISE EXCEPTION '人工复核的结论只能由平台给出（E3-05）' USING ERRCODE = '42501';
    END IF;
    IF current_user = 'app_user' AND NEW.created_by IS NOT NULL AND NEW.created_by IS DISTINCT FROM app_user_id() THEN
      RAISE EXCEPTION '收款请求的创建人必须是当前登录的成员' USING ERRCODE = '42501';
    END IF;
    -- 后台会话里的人要有“创建收款请求”的角色（packages/core 的 payment_request.create：所有者、管理员、业务、财务）
    IF current_user = 'app_user' AND app_user_id() IS NOT NULL THEN
      PERFORM e_require_member(NEW.tenant_id, app_user_id(), ARRAY['payment_request.create'], '创建收款请求');
    END IF;
    IF NEW.expires_at <= now() THEN
      RAISE EXCEPTION '到期时间要晚于现在（E3-03）';
    END IF;
    -- 里程碑的金额、类型、名称以付款计划为准
    SELECT p.status, p.milestones INTO r FROM payment_plan p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.plan_id;
    IF FOUND THEN
      IF r.status <> 'ACTIVE' THEN
        RAISE EXCEPTION '付款计划已取消，不能再发起收款';
      END IF;
      SELECT x.value INTO m FROM jsonb_array_elements(r.milestones) AS x WHERE (x.value ->> 'seq')::int = NEW.milestone_seq;
      IF m IS NULL THEN
        RAISE EXCEPTION '付款计划里没有第 % 个里程碑', NEW.milestone_seq;
      END IF;
      NEW.milestone_kind := m ->> 'kind';
      NEW.label := m ->> 'label';
      NEW.amount_minor := (m ->> 'amount_minor')::bigint;
    END IF;
    -- 报价已作废或已过期，就不能再对它收款（报价不存在时由外键报错）
    IF EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = NEW.tenant_id AND q.id = NEW.quote_id AND q.status NOT IN ('SENT', 'VIEWED', 'ACCEPTED')) THEN
      RAISE EXCEPTION '报价已作废或已过期，不能再对它发起收款';
    END IF;
    IF NEW.method = 'PSP' THEN
      SELECT c.status, c.mode, c.adapter INTO r FROM psp_connection c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.psp_connection_id;
      IF FOUND THEN
        IF r.status <> 'ACTIVE' THEN
          RAISE EXCEPTION '支付机构连接已暂停或已断开，不能发起收款（E2-09、E4-05）' USING ERRCODE = '23514';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM psp_capability k WHERE k.tenant_id = NEW.tenant_id AND k.psp_connection_id = NEW.psp_connection_id
                                                        AND k.capability = 'PAYMENTS' AND k.status = 'ACTIVE') THEN
          RAISE EXCEPTION '支付机构那边现在不能收款（受限或被停用，E2-07）' USING ERRCODE = '23514';
        END IF;
        IF r.adapter = 'HYPERSWITCH' AND 'CARD' = ANY (NEW.allowed_payment_methods) THEN
          RAISE EXCEPTION '经 Hyperswitch 的通道不开卡支付：卡号会经过平台自托管的服务器（E2-12）' USING ERRCODE = '23514';
        END IF;
        IF EXISTS (SELECT 1 FROM unnest(NEW.allowed_payment_methods) AS a(code)
                   WHERE NOT EXISTS (SELECT 1 FROM psp_capability k
                                     WHERE k.tenant_id = NEW.tenant_id AND k.psp_connection_id = NEW.psp_connection_id
                                       AND k.capability = 'METHOD:' || a.code AND k.status = 'ACTIVE')) THEN
          RAISE EXCEPTION '可用的支付方式里有商户账户没开通的（E3-03）' USING ERRCODE = '23514';
        END IF;
        NEW.livemode := (r.mode = 'LIVE');
      END IF;
    ELSE
      NEW.livemode := NULL;
      IF NEW.method = 'BANK_TRANSFER' AND NOT EXISTS (
           SELECT 1 FROM payout_account p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.payout_account_id AND p.status = 'ACTIVE') THEN
        RAISE EXCEPTION '银行转账只能收到已锁定（冷静期已过、在用）的收款账户（E1-08、E2-08）';
      END IF;
      IF NEW.method = 'PAYMENT_LINK' AND NOT EXISTS (
           SELECT 1 FROM payment_link l WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.payment_link_id AND l.status = 'ACTIVE') THEN
        RAISE EXCEPTION '付款链接已停用，不能再用于收款';
      END IF;
    END IF;
    NEW.reviewed_by := NULL;
    NEW.reviewed_at := NULL;
    NEW.reconciled_by := NULL;
    NEW.reconcile_note := NULL;
    NEW.bank_txn_ref := NULL;
    NEW.paid_at := NULL;
    NEW.status_changed_at := now();
    NEW.created_at := now();
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.plan_id, NEW.quote_id, NEW.milestone_seq, NEW.milestone_kind, NEW.label, NEW.method, NEW.psp_connection_id,
         NEW.provider, NEW.payout_account_id, NEW.payment_link_id, NEW.currency, NEW.amount_minor, NEW.livemode, NEW.expires_at,
         NEW.allowed_payment_methods, NEW.note, NEW.idempotency_key, NEW.transfer_reference, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.tenant_id, OLD.plan_id, OLD.quote_id, OLD.milestone_seq, OLD.milestone_kind, OLD.label, OLD.method, OLD.psp_connection_id,
         OLD.provider, OLD.payout_account_id, OLD.payment_link_id, OLD.currency, OLD.amount_minor, OLD.livemode, OLD.expires_at,
         OLD.allowed_payment_methods, OLD.note, OLD.idempotency_key, OLD.transfer_reference, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '收款请求写定后不可改（金额、币种、通道、到期时间、幂等键……）：要改就作废它、另发一条';
  END IF;
  -- 支付机构那边的收款编号与结账页地址：只能补写一次
  IF (OLD.provider_payment_id IS NOT NULL AND NEW.provider_payment_id IS DISTINCT FROM OLD.provider_payment_id)
     OR (OLD.checkout_url IS NOT NULL AND NEW.checkout_url IS DISTINCT FROM OLD.checkout_url) THEN
    RAISE EXCEPTION '支付机构的收款编号与结账页地址写定后不可改';
  END IF;

  -- 人工复核（E3-05）：结论只由平台给出
  IF ROW(NEW.review_status, NEW.review_reasons, NEW.reviewed_by, NEW.reviewed_at)
     IS DISTINCT FROM ROW(OLD.review_status, OLD.review_reasons, OLD.reviewed_by, OLD.reviewed_at) THEN
    IF NOT is_platform THEN
      RAISE EXCEPTION '人工复核的结论只能由平台给出（E3-05）' USING ERRCODE = '42501';
    END IF;
    IF NEW.review_status IS DISTINCT FROM OLD.review_status THEN
      IF NOT ((OLD.review_status = 'NOT_REQUIRED' AND NEW.review_status = 'PENDING')
              OR (OLD.review_status = 'PENDING' AND NEW.review_status IN ('APPROVED', 'REJECTED'))) THEN
        RAISE EXCEPTION '复核状态不允许从 % 变成 %', OLD.review_status, NEW.review_status;
      END IF;
      IF NEW.review_status IN ('APPROVED', 'REJECTED') THEN
        NEW.reviewed_at := now();
        NEW.reviewed_by := coalesce(NEW.reviewed_by, app_staff_id());
      ELSE
        NEW.reviewed_at := NULL;
        NEW.reviewed_by := NULL;
      END IF;
    ELSE
      NEW.reviewed_at := OLD.reviewed_at;
      NEW.reviewed_by := OLD.reviewed_by;
    END IF;
  END IF;

  -- 核销信息只能在“待付 → 成功”那一下写
  IF ROW(NEW.reconciled_by, NEW.reconcile_note, NEW.bank_txn_ref) IS DISTINCT FROM ROW(OLD.reconciled_by, OLD.reconcile_note, OLD.bank_txn_ref)
     AND NOT (OLD.status = 'PENDING' AND NEW.status = 'SUCCEEDED') THEN
    RAISE EXCEPTION '核销信息只能在把待付标为成功时写';
  END IF;

  NEW.paid_at := OLD.paid_at;
  NEW.status_changed_at := OLD.status_changed_at;
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  IF NOT e_payment_request_transition_ok(OLD.status, NEW.status) THEN
    RAISE EXCEPTION '收款请求不允许从 % 变成 %（paymentRequestMachine）', OLD.status, NEW.status;
  END IF;

  IF NEW.method = 'PSP' THEN
    -- 经支付机构：状态由回调推动（平台角色下的回调与对账流程）；商户自己只能把还没人付的链接作废
    IF NOT is_platform AND NOT (OLD.status = 'PENDING' AND NEW.status = 'EXPIRED') THEN
      RAISE EXCEPTION '经支付机构的收款状态只能由支付机构的回调推动' USING ERRCODE = '42501';
    END IF;
    IF NEW.reconciled_by IS NOT NULL OR NEW.bank_txn_ref IS NOT NULL THEN
      RAISE EXCEPTION '经支付机构的收款不做人工核销';
    END IF;
  ELSE
    IF NEW.status NOT IN ('SUCCEEDED', 'EXPIRED') THEN
      RAISE EXCEPTION '银行转账、付款链接只有“成功”（核销）与“过期”两种结果';
    END IF;
    IF NEW.status = 'SUCCEEDED' THEN
      IF NEW.reconciled_by IS NOT NULL THEN
        -- E3-09、R-005：商户标记已收要所有者或财务本人，并填备注（备注与核销人成对，见约束）
        PERFORM e_require_member(NEW.tenant_id, NEW.reconciled_by, ARRAY['payment.reconcile'], '核销收款');
      ELSIF NEW.bank_txn_ref IS NOT NULL AND NEW.method = 'BANK_TRANSFER' THEN
        -- E3-09：按金额与附言自动匹配到流水（接了 Airwallex 的商户），由平台的对账任务写
        IF NOT is_platform THEN
          RAISE EXCEPTION '自动匹配流水只能由平台的对账任务写' USING ERRCODE = '42501';
        END IF;
      ELSE
        RAISE EXCEPTION '银行转账、付款链接要由所有者或财务核销并填备注，或由对账任务按流水自动匹配（E3-09）';
      END IF;
    ELSIF NOT is_platform AND OLD.status <> 'PENDING' THEN
      RAISE EXCEPTION '只能作废待付的收款请求';
    END IF;
  END IF;
  NEW.status_changed_at := now();
  IF NEW.status = 'SUCCEEDED' AND OLD.status IN ('PENDING', 'PROCESSING') THEN
    NEW.paid_at := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_request_guard BEFORE INSERT OR UPDATE ON payment_request
  FOR EACH ROW EXECUTE FUNCTION trg_payment_request_guard();

SELECT app_secure_tenant_table('payment_request', 'SELECT, INSERT, UPDATE');

-- 买家端：凭报价的链接令牌读对应报价的收款请求（报价本身的可见性由 0610 的策略按令牌、状态、有效期限定）；
-- 复核中与被拒的、失败与过期的、过了到期时间还没付的都看不到
CREATE POLICY buyer_read ON payment_request FOR SELECT TO app_public
  USING (tenant_id = app_tenant_id()
         AND status IN ('PENDING', 'PROCESSING', 'SUCCEEDED', 'REFUNDED', 'DISPUTED')
         AND review_status IN ('NOT_REQUIRED', 'APPROVED')
         AND (status <> 'PENDING' OR expires_at > now())
         AND EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = payment_request.tenant_id AND q.id = payment_request.quote_id));
GRANT SELECT (id, tenant_id, quote_id, milestone_seq, milestone_kind, label, method, currency, amount_minor, status, expires_at,
              allowed_payment_methods, note, checkout_url, transfer_reference, paid_at)
  ON payment_request TO app_public;

-- ---------- 3. E2 的两条规则：切正式模式要先走通沙箱；断开时作废未付的链接 ----------
CREATE FUNCTION trg_psp_connection_live_requires_sandbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.mode = 'TEST' AND NEW.mode = 'LIVE' AND NOT EXISTS (
       SELECT 1 FROM payment_request pr
       WHERE pr.tenant_id = NEW.tenant_id AND pr.psp_connection_id = NEW.id AND pr.livemode = false
         AND pr.status IN ('SUCCEEDED', 'REFUNDED')) THEN
    RAISE EXCEPTION '切到正式模式之前，要先用支付机构的沙箱走通一笔收款（E2-10）';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER psp_connection_live_requires_sandbox BEFORE UPDATE OF mode ON psp_connection
  FOR EACH ROW EXECUTE FUNCTION trg_psp_connection_live_requires_sandbox();

CREATE FUNCTION trg_psp_connection_disconnect_expire() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE payment_request SET status = 'EXPIRED'
  WHERE tenant_id = NEW.tenant_id AND psp_connection_id = NEW.id AND status = 'PENDING';
  RETURN NULL;
END $$;
CREATE TRIGGER psp_connection_disconnect_expire AFTER UPDATE OF status ON psp_connection
  FOR EACH ROW WHEN (NEW.status = 'DISCONNECTED' AND OLD.status IS DISTINCT FROM 'DISCONNECTED')
  EXECUTE FUNCTION trg_psp_connection_disconnect_expire();

-- ---------- 4. payment_event：只增不改 ----------
CREATE TABLE payment_event (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),         -- 不级联：财务记录比租户留得久（§5.5 不少于 7 年）
  psp_connection_id   uuid NOT NULL,
  provider            text NOT NULL CHECK (provider IN ('PAYPAL', 'AIRWALLEX')),
  provider_event_id   text NOT NULL CHECK (length(btrim(provider_event_id)) BETWEEN 1 AND 200),   -- 支付机构的事件编号
  source              text NOT NULL CHECK (source IN ('WEBHOOK', 'RECONCILE')),                     -- 回调，或每小时对账查询补来的
  event_type          text NOT NULL CHECK (length(btrim(event_type)) BETWEEN 1 AND 100),             -- 支付机构原样的事件类型
  kind                text NOT NULL CHECK (kind IN ('PAYMENT_PROCESSING', 'PAYMENT_SUCCEEDED', 'PAYMENT_FAILED', 'PAYMENT_CANCELLED',
                                                    'REFUND_SUCCEEDED', 'REFUND_FAILED', 'DISPUTE_OPENED', 'DISPUTE_UPDATED',
                                                    'DISPUTE_WON', 'DISPUTE_LOST', 'CAPABILITY_UPDATED', 'OTHER')),
  provider_object_id  text CHECK (length(btrim(provider_object_id)) BETWEEN 1 AND 200),             -- 事件说的是哪笔收款、退款或争议
  payment_request_id  uuid,
  refund_id           uuid,                                         -- 外键在 0630 随 refund 表一起加
  dispute_id          uuid,                                         -- 外键在 0630 随 dispute 表一起加
  amount_minor        bigint CHECK (amount_minor >= 0),
  currency            text CHECK (currency ~ '^[A-Z]{3}$'),
  provider_status     text CHECK (length(btrim(provider_status)) BETWEEN 1 AND 100),
  occurred_at         timestamptz NOT NULL,                        -- 支付机构给的发生时间：乱序时据此判断先后
  received_at         timestamptz NOT NULL DEFAULT now(),          -- 入库时刻，由数据库盖
  payload             jsonb NOT NULL DEFAULT '{}'
                      CHECK (jsonb_typeof(payload) = 'object' AND length(payload::text) <= 8000 AND e_payload_is_clean(payload)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, provider, provider_event_id),                 -- 防重放：同一支付机构同一事件编号只入库一次
  FOREIGN KEY (tenant_id, psp_connection_id, provider) REFERENCES psp_connection (tenant_id, id, provider),
  FOREIGN KEY (tenant_id, payment_request_id) REFERENCES payment_request (tenant_id, id),
  CONSTRAINT payment_event_amount_has_currency CHECK ((amount_minor IS NULL) = (currency IS NULL))
);
CREATE INDEX payment_event_by_request ON payment_event (tenant_id, payment_request_id, occurred_at) WHERE payment_request_id IS NOT NULL;
CREATE INDEX payment_event_by_refund ON payment_event (tenant_id, refund_id) WHERE refund_id IS NOT NULL;
CREATE INDEX payment_event_by_dispute ON payment_event (tenant_id, dispute_id) WHERE dispute_id IS NOT NULL;
CREATE INDEX payment_event_by_connection ON payment_event (tenant_id, psp_connection_id, received_at DESC);

COMMENT ON TABLE payment_event IS 'E3 支付事件（E3-07）：支付机构的回调（验签通过的）与每小时对账查询补来的事件。只增不改，任何角色都改不了、删不掉，不随租户级联删除（§5.5 不少于 7 年）。同一支付机构同一事件编号只入库一次（处理程序 INSERT … ON CONFLICT DO NOTHING，只有真正插进去的那一次才去推动收款状态与流水），同一回调重放 10 次账目只变一次。商户只读，由平台角色下的回调流程写';
COMMENT ON COLUMN payment_event.payload IS '经过筛选的载荷：只留对账要用的字段。数据库拒收含卡号、有效期、安全码、磁道或个人信息（邮箱、电话、姓名、地址、付款人）键的载荷：这张表删不掉，敏感数据进来就清不掉';
COMMENT ON COLUMN payment_event.kind IS '归一后的事件种类，回调流程据此推动收款请求、退款、争议的状态；不认识的归为 OTHER，只留档';

CREATE FUNCTION trg_payment_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  IF NEW.payment_request_id IS NOT NULL THEN
    SELECT pr.psp_connection_id, pr.currency INTO r FROM payment_request pr WHERE pr.tenant_id = NEW.tenant_id AND pr.id = NEW.payment_request_id;
    IF FOUND AND r.psp_connection_id IS DISTINCT FROM NEW.psp_connection_id THEN
      RAISE EXCEPTION '事件所属的连接与收款请求的连接不一致' USING ERRCODE = '23514';
    END IF;
    IF FOUND AND NEW.currency IS NOT NULL AND NEW.currency <> r.currency THEN
      RAISE EXCEPTION '事件的币种与收款请求不一致' USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.received_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER payment_event_guard BEFORE INSERT ON payment_event
  FOR EACH ROW EXECUTE FUNCTION trg_payment_event_guard();

SELECT app_secure_tenant_table('payment_event', 'SELECT');
SELECT app_make_append_only('payment_event');

-- ---------- 5. bank_transfer_claim ----------
CREATE TABLE bank_transfer_claim (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  payment_request_id uuid NOT NULL,
  source             text NOT NULL DEFAULT 'BUYER' CHECK (source IN ('BUYER', 'MERCHANT')),   -- 买家上传；商户代传
  currency           text NOT NULL,
  amount_minor       bigint NOT NULL CHECK (amount_minor > 0),                               -- 买家申报的金额
  payer_reference    text CHECK (length(btrim(payer_reference)) BETWEEN 1 AND 140),          -- 买家填的附言
  paid_on            date,                                                                    -- 买家申报的付款日期
  slip_storage_key   text NOT NULL CHECK (length(slip_storage_key) BETWEEN 1 AND 1024),      -- 水单文件在私有桶里的位置
  slip_sha256        char(64) NOT NULL CHECK (slip_sha256 ~ '^[0-9a-f]{64}$'),
  slip_mime_type     text NOT NULL CHECK (slip_mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  slip_size_bytes    bigint NOT NULL CHECK (slip_size_bytes BETWEEN 1 AND 10485760),
  status             text NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED', 'ACCEPTED', 'REJECTED')),
  submitted_by       uuid REFERENCES user_account(id),                                       -- 商户代传时的成员；买家上传的为空
  reviewed_by        uuid REFERENCES user_account(id),
  reviewed_at        timestamptz,
  review_note        text CHECK (length(btrim(review_note)) BETWEEN 1 AND 1000),
  pii_purge_after    date NOT NULL DEFAULT ((now() AT TIME ZONE 'UTC') + interval '7 years')::date,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, slip_storage_key),
  FOREIGN KEY (tenant_id, payment_request_id, currency) REFERENCES payment_request (tenant_id, id, currency),
  CONSTRAINT bank_transfer_claim_reviewed_shape CHECK ((status = 'SUBMITTED') = (reviewed_at IS NULL)
                                                       AND (status = 'SUBMITTED') = (reviewed_by IS NULL)),
  CONSTRAINT bank_transfer_claim_rejected_note CHECK (status <> 'REJECTED' OR review_note IS NOT NULL),
  CONSTRAINT bank_transfer_claim_source_shape CHECK ((source = 'MERCHANT') = (submitted_by IS NOT NULL))
);
CREATE INDEX bank_transfer_claim_by_request ON bank_transfer_claim (tenant_id, payment_request_id, created_at);
CREATE INDEX bank_transfer_claim_open ON bank_transfer_claim (tenant_id, created_at) WHERE status = 'SUBMITTED';
CREATE INDEX bank_transfer_claim_purge_due ON bank_transfer_claim (pii_purge_after);

COMMENT ON TABLE bank_transfer_claim IS 'E3 水单与付款凭证（E3-09、E2-05、E2-13）：买家为待付的银行转账或付款链接上传水单，或商户代传。只是待核对的申报，不推动收款状态（R-005）；由所有者或财务审核（接受或驳回，驳回要写原因）。清理依据：pii_purge_after（付款凭证，按 §5.5 财务记录不少于 7 年）';
COMMENT ON COLUMN bank_transfer_claim.slip_storage_key IS 'PII：水单上有付款人姓名、账号等个人信息；文件存私有桶，按 pii_purge_after 由保留期任务删除';
COMMENT ON COLUMN bank_transfer_claim.payer_reference IS 'PII：买家填的附言，可能含个人信息';
COMMENT ON COLUMN bank_transfer_claim.status IS 'SUBMITTED 待核对 → ACCEPTED 已确认 / REJECTED 已驳回（终态）。与 packages/core 的状态机无对应';

CREATE FUNCTION trg_bank_transfer_claim_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT pr.method, pr.status INTO r FROM payment_request pr WHERE pr.tenant_id = NEW.tenant_id AND pr.id = NEW.payment_request_id;
    IF FOUND AND (r.method NOT IN ('BANK_TRANSFER', 'PAYMENT_LINK') OR r.status <> 'PENDING') THEN
      RAISE EXCEPTION '只能为待付的银行转账或付款链接上传水单';
    END IF;
    IF NEW.status <> 'SUBMITTED' THEN
      RAISE EXCEPTION '水单只能以“待核对”提交';
    END IF;
    IF current_user = 'app_public' AND (NEW.source <> 'BUYER' OR NEW.submitted_by IS NOT NULL) THEN
      RAISE EXCEPTION '买家端只能以买家的名义上传' USING ERRCODE = '42501';
    END IF;
    IF current_user = 'app_user' AND (NEW.source <> 'MERCHANT' OR NEW.submitted_by IS DISTINCT FROM app_user_id()) THEN
      RAISE EXCEPTION '商户代传的水单要记下当前登录的成员' USING ERRCODE = '42501';
    END IF;
    NEW.reviewed_by := NULL;
    NEW.reviewed_at := NULL;
    NEW.created_at := now();
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.payment_request_id, NEW.source, NEW.currency, NEW.amount_minor, NEW.paid_on, NEW.slip_storage_key,
         NEW.slip_sha256, NEW.slip_mime_type, NEW.slip_size_bytes, NEW.submitted_by, NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.tenant_id, OLD.payment_request_id, OLD.source, OLD.currency, OLD.amount_minor, OLD.paid_on, OLD.slip_storage_key,
         OLD.slip_sha256, OLD.slip_mime_type, OLD.slip_size_bytes, OLD.submitted_by, OLD.created_at) THEN
    RAISE EXCEPTION '水单的内容写定后不可改';
  END IF;
  -- 附言、清理日期：只有平台的保留期任务能动（置空个人信息）
  IF ROW(NEW.payer_reference, NEW.pii_purge_after) IS DISTINCT FROM ROW(OLD.payer_reference, OLD.pii_purge_after)
     AND NOT (current_user = 'app_platform' AND (NEW.payer_reference IS NULL OR NEW.payer_reference = OLD.payer_reference)) THEN
    RAISE EXCEPTION '水单的附言只有保留期任务能置空' USING ERRCODE = '42501';
  END IF;
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    IF ROW(NEW.reviewed_by, NEW.reviewed_at, NEW.review_note) IS DISTINCT FROM ROW(OLD.reviewed_by, OLD.reviewed_at, OLD.review_note) THEN
      RAISE EXCEPTION '审核结论给出后不能改';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT (OLD.status = 'SUBMITTED' AND NEW.status IN ('ACCEPTED', 'REJECTED')) THEN
    RAISE EXCEPTION '水单不允许从 % 变成 %', OLD.status, NEW.status;
  END IF;
  -- 审核水单就是核销的一部分：所有者或财务本人（R-005）
  PERFORM e_require_member(NEW.tenant_id, NEW.reviewed_by, ARRAY['payment.reconcile'], '审核水单');
  NEW.reviewed_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER bank_transfer_claim_guard BEFORE INSERT OR UPDATE ON bank_transfer_claim
  FOR EACH ROW EXECUTE FUNCTION trg_bank_transfer_claim_guard();
CREATE TRIGGER bank_transfer_claim_touch_updated_at BEFORE UPDATE ON bank_transfer_claim
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

SELECT app_secure_tenant_table('bank_transfer_claim', 'SELECT, INSERT, UPDATE');
-- 买家端：只能为自己凭令牌看得到的、待付的银行转账或付款链接上传水单；读不回来
GRANT INSERT (tenant_id, payment_request_id, currency, amount_minor, payer_reference, paid_on,
              slip_storage_key, slip_sha256, slip_mime_type, slip_size_bytes)
  ON bank_transfer_claim TO app_public;
CREATE POLICY buyer_submit ON bank_transfer_claim FOR INSERT TO app_public
  WITH CHECK (tenant_id = app_tenant_id() AND source = 'BUYER' AND status = 'SUBMITTED' AND submitted_by IS NULL
              AND EXISTS (SELECT 1 FROM payment_request pr
                          WHERE pr.tenant_id = bank_transfer_claim.tenant_id AND pr.id = bank_transfer_claim.payment_request_id
                            AND pr.status = 'PENDING' AND pr.method IN ('BANK_TRANSFER', 'PAYMENT_LINK')));

-- ---------- 6. 登记 ----------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('payment_plan', 'TENANT', 'E3', false, false, '付款计划：里程碑之和等于报价总额，币种与总额用组合外键钉在报价上；写定后只能取消'),
  ('payment_request', 'TENANT', 'E3', false, true, '收款请求（paymentRequestMachine）：回调推动、人工核销、平台复核；商户不能删。买家端凭报价令牌按列读，状态与复核限定'),
  ('payment_event', 'TENANT', 'E3', true, false, '支付事件：只增不改；(tenant_id, provider, provider_event_id) 唯一防重放；载荷拒收卡号与个人信息；不随租户级联删除；商户只读'),
  ('bank_transfer_claim', 'TENANT', 'E3', false, true, '水单与付款凭证：不推动收款状态；所有者或财务审核。买家端只能按列 INSERT（策略限定租户、待付、令牌可见），读不到');


-- ---------- R-126：每租户收款限额（TENANT，E3；平台写、商户只读） ----------
CREATE TABLE payment_limit (
  tenant_id              uuid PRIMARY KEY REFERENCES tenant(id) ON DELETE CASCADE,
  basis                  text NOT NULL DEFAULT 'NEW_MERCHANT' CHECK (basis IN ('NEW_MERCHANT', 'HISTORY', 'STAFF_OVERRIDE')),
  single_max_usd_minor   bigint NOT NULL DEFAULT 0 CHECK (single_max_usd_minor >= 0),
  daily_max_usd_minor    bigint NOT NULL DEFAULT 0 CHECK (daily_max_usd_minor >= 0),
  staff_action_id        uuid,
  collection_paused_at   timestamptz,
  pause_reason           text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
SELECT app_secure_tenant_table('payment_limit', 'SELECT');
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('payment_limit', 'TENANT', 'E3', false, false, 'R-126 每租户一行收款限额：美元最小单位，basis NEW_MERCHANT/HISTORY/STAFF_OVERRIDE；平台写商户只读');
COMMENT ON TABLE payment_limit IS 'E3 收款限额（R-126）：每租户一行，平台写，商户只读';
