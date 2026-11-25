-- =====================================================================
-- 0151_a5_wallet_ledger.sql · A5 钱包、余额闸、冻结、充值、补偿、退款、消耗明细、钱包流水
--
-- 单位（ADR-0006）
--   钱包流水、余额、冻结、消耗：<名称>_micros，钱包币种的百万分之一。
--   充值、退款：同时记支付侧的 <名称>_minor（最小货币单位）与入账的 <名称>_micros，两者由 CHECK 钉成严格相等。
--   成本与商户价（usage_charge.cost_micros、price_micros）：美元 micros。
--
-- 记账只有一条路：往 wallet_ledger 加一行。余额闸 balance_gate 由触发器带动，谁也不能直接改。
--   充值入账      UPDATE topup SET status = 'CREDITED' …          → 触发器记 TOPUP（+）
--   运营补偿      INSERT INTO credit_grant …                       → 触发器记 COMPENSATION（+）
--   退款          UPDATE refund_request SET status = 'APPROVED' …  → 触发器记 REFUND（−）
--   即时消耗      INSERT INTO usage_charge（hold_id 为空）          → 触发器记 USAGE（−）
--   冻结后结算    UPDATE hold SET status = 'SETTLED'                → 触发器按这笔冻结下的消耗明细之和记 USAGE（−）
--   冲正、调整    运营角色直接 INSERT INTO wallet_ledger（kind = 'ADJUSTMENT'，要有原因和员工）
--
-- 四条保证
--   1. 不透支：balance_gate 上的 CHECK（余额 ≥ 0、冻结 ≥ 0、冻结 ≤ 余额）。每次记账、冻结、释放都先锁住该租户
--      余额闸的那一行（行锁），同一租户的并发事务在这里排队，后到的看得见先到的结果，再过 CHECK。
--      50 个并发任务抢同一笔余额，放行的只会是余额够的那几个。
--   2. 重放不重复扣：usage_charge、hold、credit_grant、wallet_ledger 都有 UNIQUE (tenant_id, idempotency_key)；
--      充值按“币种 + 银行流水号”、“通道 + 通道侧支付编号”唯一；每张来源单据在流水里最多一行。
--      应用用 INSERT … ON CONFLICT DO NOTHING，重放的那一次不触发记账。
--   3. 流水只增不改：没有改删权限，另有触发器兜底。每行带租户内连续的 seq 和记账后的余额 balance_after_micros。
--   4. 商户侧不能给自己加钱：app_user 在流水上只能写 USAGE（RESTRICTIVE 策略），USAGE 必须是负数、必须对得上
--      一条消耗明细或一笔已结算的冻结；充值入账、补偿、冲正、退款只有 app_platform 能做。
--      补偿的额度也退不出去：批准退款时，累计退款不能超过累计充值（决策 88）。
--      余额闸虽然由触发器以调用者的身份更新，但它的守卫会核对“余额 = 最后一条流水的余额、冻结 = 在途冻结之和”，
--      直接改任何一个数都过不去。
--
-- 触发器函数都按调用者的身份执行（不是 SECURITY DEFINER），行级安全照常生效。
-- 一条 INSERT 语句对同一个租户只能记一行流水（多行会撞 seq 的唯一键）；上面几条路径都是一次一行。
-- =====================================================================

-- 一个最小货币单位合多少 micros。越南盾没有辅币；其余四种是两位小数（与 money.ts 的 currencyExponent 一致）
CREATE FUNCTION a5_micros_per_minor(p_currency text) RETURNS bigint LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  CASE p_currency
    WHEN 'VND' THEN RETURN 1000000;
    WHEN 'USD', 'MYR', 'SGD', 'CNY' THEN RETURN 10000;
    ELSE RAISE EXCEPTION '不是钱包开放的币种：%', p_currency;
  END CASE;
END $$;

-- =====================================================================
-- wallet：每个租户一个预付钱包、一种币种
-- =====================================================================
CREATE TABLE wallet (
  id                                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                         uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  currency                          text NOT NULL CHECK (currency IN ('USD', 'MYR', 'SGD', 'VND', 'CNY')),  -- money.ts 的 WALLET_CURRENCIES
  remittance_code                   text NOT NULL CHECK (remittance_code ~ '^[A-Z0-9]{6,16}$'),  -- 这家商户专用的转账附言码（A5-06），由触发器生成
  low_balance_threshold_micros      bigint NOT NULL DEFAULT 0 CHECK (low_balance_threshold_micros >= 0),   -- 低余额提醒阈值（A5-14）
  estimate_confirm_threshold_micros bigint CHECK (estimate_confirm_threshold_micros >= 0),                 -- 预估超过它要商户点确认（A5-09）；空 = 用平台默认
  -- 自动充值（A5-07，R2）：余额低于阈值时按设定金额充值，可设每月上限，可随时关
  auto_topup_enabled                boolean NOT NULL DEFAULT false,
  auto_topup_threshold_micros       bigint CHECK (auto_topup_threshold_micros > 0),
  auto_topup_amount_minor           bigint CHECK (auto_topup_amount_minor > 0),
  auto_topup_monthly_cap_minor      bigint CHECK (auto_topup_monthly_cap_minor > 0),
  auto_topup_payment_ref_enc        bytea,                         -- 充值通道里那份扣款授权的编号（密文）。平台不存卡号
  created_by                        uuid REFERENCES user_account(id),
  created_at                        timestamptz NOT NULL DEFAULT now(),
  updated_at                        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id),                                              -- 每个租户一个
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, currency),                                    -- 流水、冻结、充值等表用 (tenant_id, currency) 组合外键锁定币种
  UNIQUE (remittance_code),
  CONSTRAINT wallet_auto_topup_fields CHECK (NOT auto_topup_enabled
    OR (auto_topup_threshold_micros IS NOT NULL AND auto_topup_amount_minor IS NOT NULL AND auto_topup_payment_ref_enc IS NOT NULL))
);
COMMENT ON TABLE wallet IS 'A5 钱包：每个租户一个，第一次充值时选定币种，开户后不可改（A5-05）。余额不在这张表里，在 balance_gate';
COMMENT ON COLUMN wallet.currency IS '钱包币种，五种之一；开户后不可改（触发器拦，子表的组合外键也拦）。不提供币种之间的兑换（决策 83）';
COMMENT ON COLUMN wallet.auto_topup_payment_ref_enc IS '高敏：充值通道侧扣款授权的编号，应用层加密后的密文；不进日志、不进模型';

CREATE FUNCTION a5_wallet_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- 附言码一律由这里生成，不接受调用方指定（避免冒用别家的附言码）
    NEW.remittance_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
    RETURN NEW;
  END IF;
  IF NEW.currency <> OLD.currency THEN
    RAISE EXCEPTION '钱包币种开户后不可改（A5-05）：% → %', OLD.currency, NEW.currency;
  END IF;
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.remittance_code <> OLD.remittance_code THEN
    RAISE EXCEPTION '钱包的编号、所属租户与附言码不许改';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER wallet_guard BEFORE INSERT OR UPDATE ON wallet
  FOR EACH ROW EXECUTE FUNCTION a5_wallet_guard();

-- =====================================================================
-- balance_gate：余额闸。先过闸再开工（A5-10、A5-25）
-- =====================================================================
CREATE TABLE balance_gate (
  tenant_id        uuid PRIMARY KEY REFERENCES tenant(id) ON DELETE CASCADE,
  currency         text NOT NULL,
  balance_micros   bigint NOT NULL DEFAULT 0,                      -- 已入账的余额 = 最后一条流水的 balance_after_micros
  held_micros      bigint NOT NULL DEFAULT 0,                      -- 在途冻结 = 所有 ACTIVE 的 hold 之和
  available_micros bigint GENERATED ALWAYS AS (balance_micros - held_micros) STORED,   -- 可用余额
  ledger_seq       bigint NOT NULL DEFAULT 0,                      -- 已经记到第几条流水
  updated_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, currency) REFERENCES wallet (tenant_id, currency) ON DELETE CASCADE,
  CONSTRAINT balance_gate_balance_not_negative CHECK (balance_micros >= 0),
  CONSTRAINT balance_gate_held_not_negative CHECK (held_micros >= 0),
  CONSTRAINT balance_gate_not_overdrawn CHECK (held_micros <= balance_micros)
);
COMMENT ON TABLE balance_gate IS 'A5 余额闸：每个钱包一行，记着余额与在途冻结；CHECK 保证不透支，行锁让同一租户的并发排队。只由流水与冻结的触发器带动，不许直接改';

-- 开钱包时一并开余额闸
CREATE FUNCTION a5_wallet_open_gate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO balance_gate (tenant_id, currency) VALUES (NEW.tenant_id, NEW.currency);
  RETURN NULL;
END $$;
CREATE TRIGGER wallet_open_gate AFTER INSERT ON wallet
  FOR EACH ROW EXECUTE FUNCTION a5_wallet_open_gate();

-- 余额闸的守卫：从零开始；每次变动之后，数字必须和流水、冻结记录对得上
CREATE FUNCTION a5_balance_gate_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_held    bigint;
  v_seq     bigint;
  v_balance bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.balance_micros <> 0 OR OLD.held_micros <> 0 OR OLD.ledger_seq <> 0 THEN
      RAISE EXCEPTION '余额闸有过流水或还有冻结，不许删除';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.balance_micros <> 0 OR NEW.held_micros <> 0 OR NEW.ledger_seq <> 0 THEN
      RAISE EXCEPTION '余额闸只能从零开始：余额只经钱包流水变动';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.currency <> OLD.currency THEN
    RAISE EXCEPTION '余额闸的租户与币种不许改';
  END IF;
  -- 这一行此刻已被本事务锁住；下面两条查询各取新的快照，看得见排在前面的事务已提交的结果
  SELECT COALESCE(sum(h.amount_micros), 0) INTO v_held
    FROM hold h WHERE h.tenant_id = NEW.tenant_id AND h.status = 'ACTIVE';
  SELECT l.seq, l.balance_after_micros INTO v_seq, v_balance
    FROM wallet_ledger l WHERE l.tenant_id = NEW.tenant_id ORDER BY l.seq DESC LIMIT 1;
  IF NEW.held_micros <> v_held OR NEW.ledger_seq <> COALESCE(v_seq, 0) OR NEW.balance_micros <> COALESCE(v_balance, 0) THEN
    RAISE EXCEPTION '余额闸只能由钱包流水与冻结记录带动，不许直接改';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER balance_gate_guard BEFORE INSERT OR UPDATE OR DELETE ON balance_gate
  FOR EACH ROW EXECUTE FUNCTION a5_balance_gate_guard();

-- =====================================================================
-- hold：冻结。长任务开始时先冻结预估金额，结束后按实际结算（A5-10）
-- =====================================================================
CREATE TABLE hold (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  currency        text NOT NULL,
  status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SETTLED', 'RELEASED')),
  amount_micros   bigint NOT NULL CHECK (amount_micros > 0),       -- 冻结的金额（预估）
  ceiling_micros  bigint NOT NULL,                                 -- 最多结算到多少；不填时取冻结金额的 1.5 倍（决策 85）
  settled_micros  bigint,                                          -- 实际结算的金额 = 这笔冻结下消耗明细之和，由触发器填
  task_key        text NOT NULL CHECK (task_key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$'),
  budget_scope    text CHECK (budget_scope IN ('SOCIAL', 'INQUIRY', 'SITE_CHAT', 'WEEKLY_REPORT')),  -- 算在哪一项自动化的预算里（A5-13）
  run_id          uuid,                                            -- 所属的工作流运行（软引用，见文末说明）
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  created_at      timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, currency) REFERENCES wallet (tenant_id, currency) ON DELETE CASCADE,
  CONSTRAINT hold_ceiling_covers_amount CHECK (ceiling_micros >= amount_micros),
  CONSTRAINT hold_closed_fields CHECK ((status = 'ACTIVE') = (closed_at IS NULL)),
  CONSTRAINT hold_settled_fields CHECK ((status = 'SETTLED') = (settled_micros IS NOT NULL) AND (settled_micros IS NULL OR settled_micros > 0)),
  CONSTRAINT hold_settle_within_ceiling CHECK (settled_micros IS NULL OR settled_micros <= ceiling_micros)
);
COMMENT ON TABLE hold IS 'A5 冻结：任务开工前先占住预估金额，结束时按实际结算或释放。在途的冻结计入 balance_gate.held_micros（A5-10）';
COMMENT ON COLUMN hold.ceiling_micros IS '结算上限。实际消耗超过它时结算不过，要先让商户确认、调高上限再结算（决策 85：超过预估上限 1.5 倍停下来问商户）';
CREATE INDEX hold_active ON hold (tenant_id) WHERE status = 'ACTIVE';
CREATE INDEX hold_run ON hold (tenant_id, run_id) WHERE run_id IS NOT NULL;

-- =====================================================================
-- topup：充值。在线或人工入账（A5-06，决策 103）
-- =====================================================================
CREATE TABLE topup (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id),         -- 财务记录：保留不少于 7 年，不随租户级联删除
  currency            text NOT NULL,                               -- 与钱包币种相同（组合外键保证）
  method              text NOT NULL CHECK (method IN ('ONLINE', 'MANUAL')),   -- 入账方式：在线通道回调、同事对着银行流水人工入账
  status              text NOT NULL DEFAULT 'PENDING'
                      CHECK (status IN ('PENDING', 'CREDITED', 'FAILED', 'CANCELLED', 'EXPIRED', 'REVERSED')),
  amount_minor        bigint NOT NULL CHECK (amount_minor > 0),    -- 支付侧的金额，最小货币单位
  fee_minor           bigint NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),   -- 充值当时的支付手续费；退款时从退款里扣（决策 72）
  credited_micros     bigint,                                      -- 入账到钱包的金额，由触发器按 amount_minor 折算
  is_auto             boolean NOT NULL DEFAULT false,              -- 是不是自动充值发起的（A5-07）
  provider            text CHECK (provider ~ '^[a-z][a-z0-9_]{1,39}$'),   -- 在线通道的适配器代码
  provider_payment_id text,                                        -- 通道侧的支付编号，回调幂等用
  bank_reference      text CHECK (length(btrim(bank_reference)) > 0),      -- 银行流水号（人工入账必填）
  slip_storage_key    text,                                        -- 商户上传的水单
  note                text,
  created_by          uuid REFERENCES user_account(id),            -- 发起充值的成员
  credited_by         uuid REFERENCES user_account(id),            -- 入账的员工（人工入账必填）
  created_at          timestamptz NOT NULL DEFAULT now(),
  credited_at         timestamptz,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, currency) REFERENCES wallet (tenant_id, currency),
  CONSTRAINT topup_online_fields CHECK (method <> 'ONLINE' OR (provider IS NOT NULL AND bank_reference IS NULL AND slip_storage_key IS NULL)),
  CONSTRAINT topup_manual_fields CHECK (method <> 'MANUAL' OR (provider IS NULL AND provider_payment_id IS NULL AND NOT is_auto)),
  CONSTRAINT topup_online_needs_payment_id CHECK (method <> 'ONLINE' OR status NOT IN ('CREDITED', 'REVERSED') OR provider_payment_id IS NOT NULL),
  CONSTRAINT topup_fee_within_amount CHECK (fee_minor <= amount_minor),
  CONSTRAINT topup_credited_fields CHECK ((status IN ('CREDITED', 'REVERSED')) = (credited_micros IS NOT NULL)
    AND (status IN ('CREDITED', 'REVERSED')) = (credited_at IS NOT NULL)),
  CONSTRAINT topup_credited_exact CHECK (credited_micros IS NULL OR credited_micros = amount_minor * a5_micros_per_minor(currency)),
  CONSTRAINT topup_manual_needs_reference CHECK (method <> 'MANUAL' OR status NOT IN ('CREDITED', 'REVERSED')
    OR (bank_reference IS NOT NULL AND credited_by IS NOT NULL)),
  CONSTRAINT topup_reference_only_when_credited CHECK (bank_reference IS NULL OR status IN ('CREDITED', 'REVERSED'))
);
COMMENT ON TABLE topup IS 'A5 充值：在线或人工入账。人工入账必须填银行流水号并记下入账的员工，同一笔流水只能入一次（A5-06，决策 103）';
COMMENT ON COLUMN topup.bank_reference IS '银行流水号。同一币种下、有效入账里唯一（忽略大小写与首尾空白）；入错了先冲正，才能改入别家';
COMMENT ON COLUMN topup.slip_storage_key IS 'PII：商户上传的转账水单，文件里有付款人姓名与账号。随充值记录保留，清理依据 created_at（不少于 7 年）';
-- 同一笔银行流水只能入一次。被冲正的那一笔不占用流水号
CREATE UNIQUE INDEX topup_bank_reference_once ON topup (currency, upper(btrim(bank_reference))) WHERE status = 'CREDITED';
-- 同一笔通道支付只对应一笔充值：回调重放不重复入账
CREATE UNIQUE INDEX topup_provider_payment_once ON topup (provider, provider_payment_id) WHERE provider_payment_id IS NOT NULL;
CREATE INDEX topup_by_tenant ON topup (tenant_id, created_at DESC);
CREATE INDEX topup_pending ON topup (method, created_at) WHERE status = 'PENDING';
CREATE INDEX topup_manual_daily ON topup (credited_at) WHERE method = 'MANUAL' AND status = 'CREDITED';   -- 每日入账清单

-- =====================================================================
-- credit_grant：运营补偿（只用于补偿；注册不送额度，决策 30）
-- =====================================================================
CREATE TABLE credit_grant (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  currency        text NOT NULL,
  amount_micros   bigint NOT NULL CHECK (amount_micros > 0),
  reason          text NOT NULL CHECK (length(btrim(reason)) > 0),  -- 运营动作必须填原因（I1-03）
  granted_by      uuid NOT NULL REFERENCES user_account(id),        -- 发放的员工
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, currency) REFERENCES wallet (tenant_id, currency)
);
COMMENT ON TABLE credit_grant IS 'A5 运营补偿：平台员工给商户钱包补的额度，只增不改；补偿额度不可退（决策 88）';

-- =====================================================================
-- refund_request：钱包余额的退款申请（A5-17）
-- =====================================================================
CREATE TABLE refund_request (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),
  currency           text NOT NULL,
  status             text NOT NULL DEFAULT 'REQUESTED'
                     CHECK (status IN ('REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'PAID', 'FAILED')),
  requested_micros   bigint NOT NULL CHECK (requested_micros > 0), -- 商户申请退的余额
  reason             text,
  topup_id           uuid,                                         -- 对着哪一笔充值退（原路退回时必填）
  route              text CHECK (route IN ('ORIGINAL_PAYMENT', 'ORIGINAL_BANK_ACCOUNT', 'SAME_NAME_BANK_ACCOUNT')),
  approved_micros    bigint CHECK (approved_micros > 0),           -- 批准从钱包扣掉的金额
  fee_minor          bigint CHECK (fee_minor >= 0),                -- 从退款里扣除的、充值当时的支付手续费（决策 72）
  payout_minor       bigint CHECK (payout_minor > 0),              -- 实际退给商户的金额，支付侧最小货币单位
  payout_account_enc bytea,                                        -- 转账退款的收款账户（密文）
  provider_refund_id text,                                         -- 通道侧的退款编号
  bank_reference     text,                                         -- 转账退款的银行流水号
  decision_note      text,
  requested_by       uuid REFERENCES user_account(id),
  decided_by         uuid REFERENCES user_account(id),             -- 处理的员工
  created_at         timestamptz NOT NULL DEFAULT now(),
  decided_at         timestamptz,
  paid_at            timestamptz,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, currency) REFERENCES wallet (tenant_id, currency),
  FOREIGN KEY (tenant_id, topup_id) REFERENCES topup (tenant_id, id),
  CONSTRAINT refund_request_decided_fields CHECK ((status IN ('REQUESTED', 'CANCELLED')) = (decided_at IS NULL)
    AND (status IN ('REQUESTED', 'CANCELLED')) = (decided_by IS NULL)),
  CONSTRAINT refund_request_approved_fields CHECK ((status IN ('APPROVED', 'PAID', 'FAILED')) = (approved_micros IS NOT NULL)
    AND (approved_micros IS NULL) = (payout_minor IS NULL) AND (approved_micros IS NULL) = (fee_minor IS NULL)
    AND (approved_micros IS NULL) = (route IS NULL)),
  -- 钱包里扣掉的 = 退给商户的 + 手续费，一分不差；余额折回最小货币单位时不多退
  CONSTRAINT refund_request_amounts CHECK (approved_micros IS NULL
    OR (approved_micros <= requested_micros AND approved_micros = (payout_minor + fee_minor) * a5_micros_per_minor(currency))),
  CONSTRAINT refund_request_original_payment CHECK (route IS DISTINCT FROM 'ORIGINAL_PAYMENT' OR topup_id IS NOT NULL),
  CONSTRAINT refund_request_rejected_note CHECK (status <> 'REJECTED' OR COALESCE(length(btrim(decision_note)), 0) > 0),   -- 拒绝必须写原因
  CONSTRAINT refund_request_paid_fields CHECK (status <> 'PAID' OR paid_at IS NOT NULL)
);
COMMENT ON TABLE refund_request IS 'A5 钱包退款申请：商户申请退还未用的余额，平台员工处理。原路退回并扣除充值当时的手续费；转账入账的退到原付款账户或同名账户（A5-17，决策 72、88）';
COMMENT ON COLUMN refund_request.route IS '怎么退：ORIGINAL_PAYMENT 原路退回；ORIGINAL_BANK_ACCOUNT 退到原付款账户；SAME_NAME_BANK_ACCOUNT 超过通道退款期限，转到与付款方同名的账户';
COMMENT ON COLUMN refund_request.payout_account_enc IS '高敏、PII：转账退款的收款银行账户（户名、开户行、账号），应用层加密后的密文。清理依据 created_at（财务记录不少于 7 年）';
CREATE INDEX refund_request_by_tenant ON refund_request (tenant_id, created_at DESC);
CREATE INDEX refund_request_open ON refund_request (status, created_at) WHERE status IN ('REQUESTED', 'APPROVED');

-- =====================================================================
-- usage_charge：消耗明细。每次模型调用、每笔第三方按次费用一行（A5-11、A5-12、A5-24）
-- =====================================================================
CREATE TABLE usage_charge (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id),
  currency        text NOT NULL,                                   -- 钱包币种
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  occurred_at     timestamptz NOT NULL DEFAULT now(),              -- 消耗发生的时间；按这个时间取价目版本
  charge_kind     text NOT NULL CHECK (charge_kind IN ('MODEL', 'THIRD_PARTY')),   -- 模型用量；第三方按次费用（单列）
  task_key        text NOT NULL CHECK (task_key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$'),   -- 功能，如 inquiry.summarize
  budget_scope    text CHECK (budget_scope IN ('SOCIAL', 'INQUIRY', 'SITE_CHAT', 'WEEKLY_REPORT')),
  run_id          uuid,                                            -- 所属任务（workflow_run，软引用）
  model_call_id   uuid,                                            -- 对应的模型调用（model_call，软引用）
  hold_id         uuid,                                            -- 挂在哪笔冻结下；为空表示即时扣费
  user_id         uuid REFERENCES user_account(id),                -- 发起的成员；系统任务与买家触发的为空
  price_list_id   uuid NOT NULL,                                   -- 所用的价目版本
  price_item_id   uuid NOT NULL,                                   -- 所用的价目（哪个模型、哪种费用）
  input_tokens    bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens   bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cached_tokens   bigint NOT NULL DEFAULT 0 CHECK (cached_tokens >= 0),
  quantity        bigint NOT NULL DEFAULT 0 CHECK (quantity >= 0), -- 图片张数、视频秒数、按次费用的次数
  is_retry        boolean NOT NULL DEFAULT false,                  -- 失败后的重试（照实计费，A5-12）
  is_blocked      boolean NOT NULL DEFAULT false,                  -- 产出被闸门拦下（照实计费，A5-12）
  cost_micros     bigint NOT NULL CHECK (cost_micros > 0),         -- 供应商原价，美元 micros
  markup_bps      int NOT NULL,                                    -- 所用价目版本的加价率
  price_micros    bigint NOT NULL,                                 -- 商户价，美元 micros
  fx_rate_id      uuid,                                            -- 所用的汇率版本；美元钱包为空
  fx_rate         numeric(20,8),                                   -- 所用的汇率（与 fx_rate 那一行相同）
  amount_micros   bigint NOT NULL CHECK (amount_micros > 0),       -- 折成钱包币种后向商户收的金额
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, currency) REFERENCES wallet (tenant_id, currency),
  FOREIGN KEY (tenant_id, hold_id) REFERENCES hold (tenant_id, id),
  FOREIGN KEY (price_list_id, price_item_id, charge_kind) REFERENCES price_item (price_list_id, id, kind),
  FOREIGN KEY (price_list_id, markup_bps) REFERENCES price_list (id, markup_bps),
  FOREIGN KEY (fx_rate_id, currency, fx_rate) REFERENCES fx_rate (id, quote_currency, rate),
  CONSTRAINT usage_charge_has_usage CHECK (input_tokens + output_tokens + cached_tokens + quantity > 0),
  CONSTRAINT usage_charge_third_party_fields CHECK (charge_kind = 'MODEL'
    OR (input_tokens = 0 AND output_tokens = 0 AND cached_tokens = 0 AND model_call_id IS NULL)),
  -- 商户价 = 原价 ×（1 + 加价率），向上取整到 1 micro（money.ts 的 applyMarkup）
  CONSTRAINT usage_charge_markup CHECK (price_micros = (cost_micros * (10000 + markup_bps) + 9999) / 10000),
  -- 折成钱包币种：美元钱包不折算；其余按所记的汇率折算，向上取整到 1 micro（money.ts 的 convertMicros，rounding = up）
  CONSTRAINT usage_charge_fx CHECK (
    (currency = 'USD' AND fx_rate_id IS NULL AND fx_rate IS NULL AND amount_micros = price_micros)
    OR (currency <> 'USD' AND fx_rate_id IS NOT NULL AND fx_rate IS NOT NULL AND amount_micros = ceil(price_micros * fx_rate))),
  CONSTRAINT usage_charge_not_from_future CHECK (occurred_at <= created_at + interval '5 minutes')
);
COMMENT ON TABLE usage_charge IS 'A5/I4 消耗明细：每次模型调用、每笔第三方按次费用一行，记下用量、所用价目版本与汇率版本、原价、商户价、扣费金额。只增不改；重试与被拦下的照实计费（A5-11、A5-12、A5-21）';
COMMENT ON COLUMN usage_charge.hold_id IS '为空：这一行自己记一条流水，立即扣费。不为空：先挂在冻结下，冻结结算时按明细之和一次扣';
CREATE INDEX usage_charge_by_time ON usage_charge (tenant_id, occurred_at DESC);
CREATE INDEX usage_charge_by_hold ON usage_charge (tenant_id, hold_id) WHERE hold_id IS NOT NULL;
CREATE INDEX usage_charge_by_run ON usage_charge (tenant_id, run_id) WHERE run_id IS NOT NULL;
CREATE INDEX usage_charge_by_budget ON usage_charge (tenant_id, budget_scope, occurred_at) WHERE budget_scope IS NOT NULL;
CREATE INDEX usage_charge_by_model_call ON usage_charge (model_call_id) WHERE model_call_id IS NOT NULL;

-- =====================================================================
-- wallet_ledger：钱包流水。只增不改
-- =====================================================================
CREATE TABLE wallet_ledger (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id),        -- 财务记录：不随租户级联删除
  currency             text NOT NULL,
  seq                  bigint NOT NULL CHECK (seq > 0),            -- 租户内从 1 起连续编号，由触发器在锁内分配
  kind                 text NOT NULL CHECK (kind IN ('TOPUP', 'COMPENSATION', 'ADJUSTMENT', 'REFUND', 'USAGE')),
  amount_micros        bigint NOT NULL,                            -- 有符号：入账为正，扣费为负
  balance_after_micros bigint NOT NULL,                            -- 记完这一条之后的余额，由触发器算
  idempotency_key      text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  -- 来源单据：每种分录对得上一张单据
  topup_id             uuid,
  credit_grant_id      uuid,
  refund_request_id    uuid,
  usage_charge_id      uuid,
  hold_id              uuid,
  reverses_entry_id    uuid,                                       -- 冲正的是哪一条流水（金额必须正好相反）
  reason               text,
  staff_id             uuid REFERENCES user_account(id),           -- 经手的员工
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),                             -- 重放不重复记
  UNIQUE (tenant_id, seq),
  UNIQUE (tenant_id, topup_id),                                    -- 以下五条：一张单据最多记一条流水；一条流水最多被冲正一次
  UNIQUE (tenant_id, credit_grant_id),
  UNIQUE (tenant_id, refund_request_id),
  UNIQUE (tenant_id, usage_charge_id),
  UNIQUE (tenant_id, hold_id),
  UNIQUE (tenant_id, reverses_entry_id),
  FOREIGN KEY (tenant_id, currency) REFERENCES wallet (tenant_id, currency),
  FOREIGN KEY (tenant_id, topup_id) REFERENCES topup (tenant_id, id),
  FOREIGN KEY (tenant_id, credit_grant_id) REFERENCES credit_grant (tenant_id, id),
  FOREIGN KEY (tenant_id, refund_request_id) REFERENCES refund_request (tenant_id, id),
  FOREIGN KEY (tenant_id, usage_charge_id) REFERENCES usage_charge (tenant_id, id),
  FOREIGN KEY (tenant_id, hold_id) REFERENCES hold (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_entry_id) REFERENCES wallet_ledger (tenant_id, id),
  CONSTRAINT wallet_ledger_no_overdraft CHECK (balance_after_micros >= 0),
  CONSTRAINT wallet_ledger_sign CHECK ((kind IN ('TOPUP', 'COMPENSATION') AND amount_micros > 0)
    OR (kind IN ('REFUND', 'USAGE') AND amount_micros < 0)
    OR (kind = 'ADJUSTMENT' AND amount_micros <> 0)),
  CONSTRAINT wallet_ledger_source CHECK ((kind = 'TOPUP') = (topup_id IS NOT NULL)
    AND (kind = 'COMPENSATION') = (credit_grant_id IS NOT NULL)
    AND (kind = 'REFUND') = (refund_request_id IS NOT NULL)
    AND (kind = 'USAGE') = (num_nonnulls(usage_charge_id, hold_id) = 1)
    AND (reverses_entry_id IS NULL OR kind = 'ADJUSTMENT')),
  -- 冲正、调整、补偿必须有原因和经手的员工（I1-03：每个动作必须填原因）；消耗分录不带这两项
  CONSTRAINT wallet_ledger_staff_fields CHECK (
    (kind NOT IN ('ADJUSTMENT', 'COMPENSATION') OR (staff_id IS NOT NULL AND COALESCE(length(btrim(reason)), 0) > 0))
    AND (kind <> 'USAGE' OR (staff_id IS NULL AND reason IS NULL)))
);
COMMENT ON TABLE wallet_ledger IS 'A5 钱包流水：只增不改，每条带幂等键、租户内连续编号和记账后的余额。商户侧只能记消耗（USAGE）；充值、补偿、冲正、退款只有平台能记。保留不少于 7 年';
COMMENT ON COLUMN wallet_ledger.kind IS 'TOPUP 充值入账（+）；COMPENSATION 运营补偿（+）；ADJUSTMENT 冲正与调整（±，要有原因和员工）；REFUND 退还余额（−）；USAGE 消耗（−）';
CREATE INDEX wallet_ledger_by_time ON wallet_ledger (tenant_id, created_at DESC);

-- ---------------------------------------------------------------- 保护与策略
SELECT app_secure_tenant_table('wallet', 'SELECT, INSERT, UPDATE');
SELECT app_secure_tenant_table('balance_gate', 'SELECT, INSERT, UPDATE');   -- 写权限只为让触发器能以调用者的身份带动它；守卫拦住一切直接改动
SELECT app_secure_tenant_table('hold', 'SELECT, INSERT, UPDATE');
SELECT app_secure_tenant_table('topup', 'SELECT, INSERT');                  -- 商户只能发起；入账是平台的事
SELECT app_secure_tenant_table('credit_grant', 'SELECT');
SELECT app_secure_tenant_table('refund_request', 'SELECT, INSERT');         -- 商户只能申请；处理是平台的事
SELECT app_secure_tenant_table('usage_charge', 'SELECT, INSERT');
SELECT app_secure_tenant_table('wallet_ledger', 'SELECT, INSERT');
SELECT app_make_append_only('credit_grant');
SELECT app_make_append_only('usage_charge');
SELECT app_make_append_only('wallet_ledger');

-- 商户侧在流水上只能记消耗：充值入账、补偿、冲正、退款一律写不进
CREATE POLICY merchant_usage_only ON wallet_ledger AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_tenant_id() AND kind = 'USAGE');
-- 商户发起的充值只能是待入账的；商户提交的退款只能是待处理的
CREATE POLICY merchant_pending_only ON topup AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_tenant_id() AND status = 'PENDING' AND credited_by IS NULL AND credited_micros IS NULL);
CREATE POLICY merchant_request_only ON refund_request AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_tenant_id() AND status = 'REQUESTED' AND decided_by IS NULL AND approved_micros IS NULL);

-- ---------------------------------------------------------------- 流水：编号、核对来源、带动余额闸
CREATE FUNCTION a5_wallet_ledger_number() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  g     record;
  prior record;
BEGIN
  -- 同一租户的记账在这里排队
  SELECT b.balance_micros, b.ledger_seq INTO g FROM balance_gate b WHERE b.tenant_id = NEW.tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    IF current_user = 'app_user' AND NEW.tenant_id IS DISTINCT FROM app_tenant_id() THEN
      -- 别的租户：留给紧接着的行级安全检查去拒绝
      NEW.seq := 1;
      NEW.balance_after_micros := 0;
      RETURN NEW;
    END IF;
    RAISE EXCEPTION '租户 % 还没有开钱包，不能记流水', NEW.tenant_id;
  END IF;
  SELECT l.seq, l.balance_after_micros INTO prior
    FROM wallet_ledger l WHERE l.tenant_id = NEW.tenant_id AND l.idempotency_key = NEW.idempotency_key;
  IF FOUND THEN
    -- 重放：照抄已有那一行的编号与余额，交给唯一键判重（ON CONFLICT DO NOTHING 时安静地跳过，不会误报余额不足）
    NEW.seq := prior.seq;
    NEW.balance_after_micros := prior.balance_after_micros;
    RETURN NEW;
  END IF;
  NEW.seq := g.ledger_seq + 1;
  NEW.balance_after_micros := g.balance_micros + NEW.amount_micros;
  NEW.created_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER wallet_ledger_number BEFORE INSERT ON wallet_ledger
  FOR EACH ROW EXECUTE FUNCTION a5_wallet_ledger_number();

CREATE FUNCTION a5_wallet_ledger_apply() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  -- 1. 每种分录都要对得上它的来源单据，金额一致
  IF NEW.kind = 'TOPUP' THEN
    SELECT t.status, t.credited_micros INTO r FROM topup t WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.topup_id;
    IF r.status IS DISTINCT FROM 'CREDITED' OR r.credited_micros IS DISTINCT FROM NEW.amount_micros THEN
      RAISE EXCEPTION '充值分录必须对应一笔已入账的充值，金额一致';
    END IF;
  ELSIF NEW.kind = 'COMPENSATION' THEN
    SELECT c.amount_micros INTO r FROM credit_grant c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.credit_grant_id;
    IF r.amount_micros IS DISTINCT FROM NEW.amount_micros THEN
      RAISE EXCEPTION '补偿分录必须对应一条补偿记录，金额一致';
    END IF;
  ELSIF NEW.kind = 'REFUND' THEN
    SELECT f.status, f.approved_micros INTO r FROM refund_request f WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.refund_request_id;
    IF r.status IS DISTINCT FROM 'APPROVED' OR r.approved_micros IS DISTINCT FROM -NEW.amount_micros THEN
      RAISE EXCEPTION '退款分录必须对应一份刚批准的退款申请，金额一致';
    END IF;
  ELSIF NEW.kind = 'USAGE' AND NEW.usage_charge_id IS NOT NULL THEN
    SELECT u.amount_micros, u.hold_id INTO r FROM usage_charge u WHERE u.tenant_id = NEW.tenant_id AND u.id = NEW.usage_charge_id;
    IF r.amount_micros IS DISTINCT FROM -NEW.amount_micros OR r.hold_id IS NOT NULL THEN
      RAISE EXCEPTION '消耗分录必须对应一条即时扣费的消耗明细，金额一致';
    END IF;
  ELSIF NEW.kind = 'USAGE' THEN
    SELECT h.status, h.settled_micros INTO r FROM hold h WHERE h.tenant_id = NEW.tenant_id AND h.id = NEW.hold_id;
    IF r.status IS DISTINCT FROM 'SETTLED' OR r.settled_micros IS DISTINCT FROM -NEW.amount_micros THEN
      RAISE EXCEPTION '结算分录必须对应一笔已结算的冻结，金额等于它名下的消耗明细之和';
    END IF;
  ELSE  -- ADJUSTMENT：冲正与调整，平台员工经手
    PERFORM a5_require_staff(NEW.staff_id, '冲正或调整钱包流水');
    IF NEW.reverses_entry_id IS NOT NULL THEN
      SELECT o.kind, o.amount_micros, o.topup_id, o.refund_request_id, o.reverses_entry_id INTO r
        FROM wallet_ledger o WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.reverses_entry_id;
      IF r.amount_micros IS DISTINCT FROM -NEW.amount_micros THEN
        RAISE EXCEPTION '冲正的金额必须与被冲正的那条流水正好相反';
      END IF;
      IF r.reverses_entry_id IS NOT NULL THEN
        RAISE EXCEPTION '冲正分录本身不能再被冲正';
      END IF;
      -- 冲正了入账流水的充值、冲正了扣款流水的退款，单据状态跟着变
      IF r.kind = 'TOPUP' THEN
        UPDATE topup SET status = 'REVERSED' WHERE tenant_id = NEW.tenant_id AND id = r.topup_id;
      ELSIF r.kind = 'REFUND' THEN
        UPDATE refund_request SET status = 'FAILED' WHERE tenant_id = NEW.tenant_id AND id = r.refund_request_id;
      END IF;
    END IF;
  END IF;
  -- 2. 带动余额闸；不够扣时由它的 CHECK 拒绝
  UPDATE balance_gate SET balance_micros = NEW.balance_after_micros, ledger_seq = NEW.seq WHERE tenant_id = NEW.tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '租户 % 没有余额闸', NEW.tenant_id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER wallet_ledger_apply AFTER INSERT ON wallet_ledger
  FOR EACH ROW EXECUTE FUNCTION a5_wallet_ledger_apply();

-- ---------------------------------------------------------------- 冻结：建立、调整、结算、释放
CREATE FUNCTION a5_hold_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_used bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'ACTIVE' THEN
      RAISE EXCEPTION '在途的冻结不许删除：先结算或释放';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'ACTIVE' THEN
      RAISE EXCEPTION '冻结只能以 ACTIVE 建立';
    END IF;
    NEW.ceiling_micros := COALESCE(NEW.ceiling_micros, NEW.amount_micros + NEW.amount_micros / 2);
    RETURN NEW;
  END IF;
  IF OLD.status <> 'ACTIVE' THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION '冻结已经%，不许再改', CASE OLD.status WHEN 'SETTLED' THEN '结算' ELSE '释放' END;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.currency <> OLD.currency OR NEW.idempotency_key <> OLD.idempotency_key THEN
    RAISE EXCEPTION '冻结的编号、租户、币种、幂等键不许改';
  END IF;
  IF NEW.status = 'ACTIVE' THEN
    RETURN NEW;   -- 在途期间可以调整冻结金额与结算上限（例如商户确认了更高的预估）
  END IF;
  IF NEW.amount_micros <> OLD.amount_micros THEN
    RAISE EXCEPTION '结算或释放时不许同时改冻结金额';
  END IF;
  -- 结束：先排队，再看这笔冻结名下记了多少消耗
  PERFORM 1 FROM balance_gate b WHERE b.tenant_id = NEW.tenant_id FOR UPDATE;
  SELECT COALESCE(sum(u.amount_micros), 0) INTO v_used
    FROM usage_charge u WHERE u.tenant_id = NEW.tenant_id AND u.hold_id = NEW.id;
  IF NEW.status = 'SETTLED' THEN
    IF v_used = 0 THEN
      RAISE EXCEPTION '这笔冻结名下没有消耗明细：应当释放，不是结算';
    END IF;
    NEW.settled_micros := v_used;
  ELSE
    IF v_used <> 0 THEN
      RAISE EXCEPTION '这笔冻结名下已经记了消耗，必须结算，不能释放';
    END IF;
    NEW.settled_micros := NULL;
  END IF;
  NEW.closed_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER hold_guard BEFORE INSERT OR UPDATE OR DELETE ON hold
  FOR EACH ROW EXECUTE FUNCTION a5_hold_guard();

CREATE FUNCTION a5_hold_apply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status = OLD.status AND NEW.amount_micros = OLD.amount_micros THEN
    RETURN NULL;   -- 与余额闸无关的改动
  END IF;
  -- 先锁住余额闸，再用新的快照重算在途冻结之和：一条语句改多笔冻结、并发的事务，算出来的都是对的
  PERFORM 1 FROM balance_gate b WHERE b.tenant_id = NEW.tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '租户 % 还没有开钱包，不能冻结', NEW.tenant_id;
  END IF;
  UPDATE balance_gate b
     SET held_micros = (SELECT COALESCE(sum(h.amount_micros), 0) FROM hold h WHERE h.tenant_id = NEW.tenant_id AND h.status = 'ACTIVE')
   WHERE b.tenant_id = NEW.tenant_id;
  -- 先放开冻结（上面），再扣实际消耗（下面）：顺序反了会被“冻结 ≤ 余额”的 CHECK 误拦
  IF TG_OP = 'UPDATE' AND OLD.status = 'ACTIVE' AND NEW.status = 'SETTLED' THEN
    INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, hold_id, idempotency_key)
    VALUES (NEW.tenant_id, NEW.currency, 'USAGE', -NEW.settled_micros, NEW.id, 'hold:' || NEW.id);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER hold_apply AFTER INSERT OR UPDATE ON hold
  FOR EACH ROW EXECUTE FUNCTION a5_hold_apply();

-- ---------------------------------------------------------------- 消耗明细：核对价目版本；即时扣费或挂到冻结名下
CREATE FUNCTION a5_usage_charge_stamp() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.created_at := now();   -- 入库时间取数据库时钟；occurred_at 不许比它晚出 5 分钟
  RETURN NEW;
END $$;
CREATE TRIGGER usage_charge_stamp BEFORE INSERT ON usage_charge
  FOR EACH ROW EXECUTE FUNCTION a5_usage_charge_stamp();

-- 核对都放在 AFTER：重放（ON CONFLICT DO NOTHING）的那一次不触发，不会因为状态变了而误报
CREATE FUNCTION a5_usage_charge_apply() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
BEGIN
  IF NEW.price_list_id IS DISTINCT FROM a5_price_list_in_effect(NEW.occurred_at) THEN
    RAISE EXCEPTION '这笔消耗没有按发生时生效的价目版本计价（A5-04：已发生的用量按当时的价目结算）';
  END IF;
  PERFORM 1 FROM balance_gate b WHERE b.tenant_id = NEW.tenant_id FOR UPDATE;
  IF NEW.hold_id IS NOT NULL THEN
    SELECT h.status INTO v_status FROM hold h WHERE h.tenant_id = NEW.tenant_id AND h.id = NEW.hold_id;
    IF v_status IS DISTINCT FROM 'ACTIVE' THEN
      RAISE EXCEPTION '冻结已经结束，不能再往它名下记消耗';
    END IF;
  ELSE
    INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, usage_charge_id, idempotency_key)
    VALUES (NEW.tenant_id, NEW.currency, 'USAGE', -NEW.amount_micros, NEW.id, 'usage_charge:' || NEW.id);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER usage_charge_apply AFTER INSERT ON usage_charge
  FOR EACH ROW EXECUTE FUNCTION a5_usage_charge_apply();

-- ---------------------------------------------------------------- 充值：状态流转与入账
CREATE FUNCTION a5_topup_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION '充值只能以 PENDING 建立，入账走状态变更';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.currency <> OLD.currency OR NEW.method <> OLD.method THEN
    RAISE EXCEPTION '充值的编号、租户、币种、入账方式不许改';
  END IF;
  IF OLD.status = 'PENDING' AND NEW.status = 'PENDING' THEN
    NULL;   -- 待入账期间，平台可以更正金额、手续费、备注
  ELSIF OLD.status = 'PENDING' AND NEW.status = 'CREDITED' THEN
    IF NEW.method = 'MANUAL' THEN
      PERFORM a5_require_staff(NEW.credited_by, '人工入账');
    END IF;
    NEW.credited_micros := NEW.amount_minor * a5_micros_per_minor(NEW.currency);   -- 精确折算，不丢位
    NEW.credited_at := now();
  ELSIF OLD.status = 'PENDING' AND NEW.status IN ('FAILED', 'CANCELLED', 'EXPIRED') THEN
    NULL;
  ELSIF OLD.status = 'CREDITED' AND NEW.status = 'REVERSED' THEN
    IF (to_jsonb(NEW) - 'status' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'updated_at') THEN
      RAISE EXCEPTION '冲正时不许改充值的其他内容';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM wallet_ledger o JOIN wallet_ledger r ON r.tenant_id = o.tenant_id AND r.reverses_entry_id = o.id
                   WHERE o.tenant_id = NEW.tenant_id AND o.topup_id = NEW.id) THEN
      RAISE EXCEPTION '充值只有在它的入账流水被冲正之后才算 REVERSED：请冲正那条流水';
    END IF;
  ELSIF NEW.status = OLD.status THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION '充值已经结束（%），不许再改', OLD.status;
    END IF;
    RETURN NEW;
  ELSE
    RAISE EXCEPTION '充值不能从 % 变成 %', OLD.status, NEW.status;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER topup_guard BEFORE INSERT OR UPDATE ON topup
  FOR EACH ROW EXECUTE FUNCTION a5_topup_guard();

CREATE FUNCTION a5_topup_apply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'PENDING' AND NEW.status = 'CREDITED' THEN
    INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, topup_id, staff_id, idempotency_key)
    VALUES (NEW.tenant_id, NEW.currency, 'TOPUP', NEW.credited_micros, NEW.id, NEW.credited_by, 'topup:' || NEW.id);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER topup_apply AFTER UPDATE ON topup
  FOR EACH ROW EXECUTE FUNCTION a5_topup_apply();

-- ---------------------------------------------------------------- 运营补偿：发放即入账
CREATE FUNCTION a5_credit_grant_apply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM a5_require_staff(NEW.granted_by, '发放补偿额度');
  INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, credit_grant_id, reason, staff_id, idempotency_key)
  VALUES (NEW.tenant_id, NEW.currency, 'COMPENSATION', NEW.amount_micros, NEW.id, NEW.reason, NEW.granted_by, 'credit_grant:' || NEW.id);
  RETURN NULL;
END $$;
CREATE TRIGGER credit_grant_apply AFTER INSERT ON credit_grant
  FOR EACH ROW EXECUTE FUNCTION a5_credit_grant_apply();

-- ---------------------------------------------------------------- 退款申请：状态流转与扣款
CREATE FUNCTION a5_refund_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_topped_up bigint;
  v_refunded  bigint;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'REQUESTED' THEN
      RAISE EXCEPTION '退款申请只能以 REQUESTED 建立，处理走状态变更';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.currency <> OLD.currency OR NEW.requested_micros <> OLD.requested_micros THEN
    RAISE EXCEPTION '退款申请的编号、租户、币种、申请金额不许改';
  END IF;
  IF OLD.status = 'REQUESTED' AND NEW.status = 'REQUESTED' THEN
    NULL;
  ELSIF OLD.status = 'REQUESTED' AND NEW.status IN ('APPROVED', 'REJECTED') THEN
    PERFORM a5_require_staff(NEW.decided_by, '处理退款申请');
    NEW.decided_at := now();
    IF NEW.status = 'APPROVED' THEN
      -- 运营补偿的额度不可退（决策 88）：累计退款不超过累计充值，两边都不算被冲正的流水。
      -- 等价于“补偿额度先花掉”：可退的 = min(可用余额, 累计充值 − 已退)；可用余额那一半由余额闸的 CHECK 管。
      -- 先锁住余额闸，同一租户的两笔退款审批在这里排队，后一笔看得见前一笔
      PERFORM 1 FROM balance_gate b WHERE b.tenant_id = NEW.tenant_id FOR UPDATE;
      SELECT COALESCE(sum(l.amount_micros) FILTER (WHERE l.kind = 'TOPUP'), 0),
             COALESCE(-sum(l.amount_micros) FILTER (WHERE l.kind = 'REFUND'), 0)
        INTO v_topped_up, v_refunded
        FROM wallet_ledger l
       WHERE l.tenant_id = NEW.tenant_id AND l.kind IN ('TOPUP', 'REFUND')
         AND NOT EXISTS (SELECT 1 FROM wallet_ledger r WHERE r.tenant_id = l.tenant_id AND r.reverses_entry_id = l.id);
      IF v_refunded + NEW.approved_micros > v_topped_up THEN
        RAISE EXCEPTION '退款超出可退金额：累计充值 %、已退 %、本次 % micros。运营补偿的额度不可退（决策 88）',
          v_topped_up, v_refunded, NEW.approved_micros;
      END IF;
    END IF;
  ELSIF OLD.status = 'REQUESTED' AND NEW.status = 'CANCELLED' THEN
    NULL;
  ELSIF OLD.status = 'APPROVED' AND NEW.status = 'PAID' THEN
    IF (NEW.approved_micros, NEW.fee_minor, NEW.payout_minor, NEW.route, NEW.decided_by) IS DISTINCT FROM
       (OLD.approved_micros, OLD.fee_minor, OLD.payout_minor, OLD.route, OLD.decided_by) THEN
      RAISE EXCEPTION '批准之后不许改退款金额、手续费、退法和经手人';
    END IF;
    NEW.paid_at := COALESCE(NEW.paid_at, now());
  ELSIF OLD.status IN ('APPROVED', 'PAID') AND NEW.status = 'FAILED' THEN
    IF (to_jsonb(NEW) - 'status' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'updated_at') THEN
      RAISE EXCEPTION '标记退款失败时不许改其他内容';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM wallet_ledger o JOIN wallet_ledger r ON r.tenant_id = o.tenant_id AND r.reverses_entry_id = o.id
                   WHERE o.tenant_id = NEW.tenant_id AND o.refund_request_id = NEW.id) THEN
      RAISE EXCEPTION '退款只有在它的扣款流水被冲正之后才算 FAILED：请冲正那条流水，钱回到钱包';
    END IF;
  ELSIF NEW.status = OLD.status THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION '退款申请已经处理（%），不许再改', OLD.status;
    END IF;
    RETURN NEW;
  ELSE
    RAISE EXCEPTION '退款申请不能从 % 变成 %', OLD.status, NEW.status;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER refund_request_guard BEFORE INSERT OR UPDATE ON refund_request
  FOR EACH ROW EXECUTE FUNCTION a5_refund_request_guard();

CREATE FUNCTION a5_refund_request_apply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'REQUESTED' AND NEW.status = 'APPROVED' THEN
    -- 批准即从钱包扣掉；冻结着的钱退不了（余额闸的 CHECK 拦）
    INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, refund_request_id, staff_id, idempotency_key)
    VALUES (NEW.tenant_id, NEW.currency, 'REFUND', -NEW.approved_micros, NEW.id, NEW.decided_by, 'refund_request:' || NEW.id);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER refund_request_apply AFTER UPDATE ON refund_request
  FOR EACH ROW EXECUTE FUNCTION a5_refund_request_apply();

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('wallet', 'TENANT', 'A5', false, false, '每个租户一个，币种开户后不可改'),
  ('balance_gate', 'TENANT', 'A5', false, false, '余额闸：余额与在途冻结；只由触发器带动'),
  ('hold', 'TENANT', 'A5', false, false, '冻结：预估金额先占住，结束时结算或释放'),
  ('topup', 'TENANT', 'A5', false, false, '充值：在线或人工入账；财务记录，不随租户级联删除'),
  ('credit_grant', 'TENANT', 'A5', true, false, '运营补偿：只增不改，只有平台能写'),
  ('refund_request', 'TENANT', 'A5', false, false, '钱包退款申请；财务记录，不随租户级联删除'),
  ('usage_charge', 'TENANT', 'A5', true, false, '消耗明细：只增不改；I4 的成本归集也读它'),
  ('wallet_ledger', 'TENANT', 'A5', true, false, '钱包流水：只增不改；商户侧只能记消耗');

-- 软引用的说明：hold.run_id、usage_charge.run_id 指向 workflow_run，usage_charge.model_call_id 指向 model_call，都不建外键。
-- 财务记录要留 7 年以上，工作流记录与模型调用记录的保留期短得多（模型调用 13 个月）；建了外键，到期清理就会被挡住。
