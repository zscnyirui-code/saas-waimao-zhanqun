-- =====================================================================
-- 1015_i7_referral.sql · 开放注册与商户推荐返利（REFERRAL-DB / REFERRAL-SHARE-ACCRUAL）
-- 依据：所有者 2026-12-18 决定（rulings R-145 ~ R-153、docs/ADR/0009）、I7-05、A1-10、A5「推荐返利入账」、I1「推荐返利运营界面」。
--
-- 结构：
--   referral_code          每个租户一个推荐码（建租户时自动生成；存量租户在本迁移里补齐）；生成后不可改
--   referral               推荐关系：被推荐租户 → 推荐人租户。只在注册时绑定一次，之后不可改（R-149）
--   referral_share_config  平台级返利比例（万分比），只增不改、带生效时间的历史；每次调整写审计日志（R-146）
--   referral_accrual       返利计提：每条被推荐租户的消耗流水（USAGE）最多计提一次；被冲正时记一条相反的冲回（R-150）
--   referral_payout        返利发放：按美元累计、发放当天按参考汇率折成推荐人钱包币种（向下取整，R-147）
--   referral_payout_item   发放包含了哪些计提（每条计提最多被发放一次）
--   wallet_ledger          新增分录种类 REFERRAL_CREDIT（+）：能花、不能退（R-148；退款上限只算充值）
--
-- 返利基数 = 平台加价部分 = 商户价 − 供应商原价（usage_charge.price_micros − cost_micros，美元 micros）；
-- 金额 = floor(基数 × 比例 / 10000)。比例取这条消耗流水入账时刻生效的那一版（新比例只对之后的消耗生效）。
-- 触发器一律以调用者身份执行（不用 SECURITY DEFINER）；绑定、计提、发放都由平台角色（注册开通 / 后台任务）执行。
-- 自定义 SQLSTATE：RF001 推荐码不存在；RF002 自己推荐自己；RF003 两边有同一个成员；RF004 同一公司（法定名称相同）；
--                 RF005 推荐人已停用或被推荐租户已关闭；RF006 形成循环；RF007 绑定窗口已过（注册超过 24 小时或已有流水）。
-- =====================================================================

-- ---------------------------------------------------------------- referral_code
CREATE TABLE referral_code (
  tenant_id  uuid PRIMARY KEY REFERENCES tenant(id) ON DELETE CASCADE,
  code       text NOT NULL UNIQUE CHECK (code ~ '^[0-9A-F]{8}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
COMMENT ON TABLE referral_code IS 'I7-05 每个租户一个推荐码：建租户时由数据库生成（8 位大写十六进制），生成后不可改；分享链接 /join?ref=<code>';

CREATE FUNCTION i7_referral_code_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_code text;
  n int := 0;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '推荐码生成后不可改';
  END IF;
  -- 码一律由数据库生成，不接受调用方指定
  LOOP
    v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    EXIT WHEN NOT EXISTS (SELECT 1 FROM referral_code c WHERE c.code = v_code);
    n := n + 1;
    IF n > 20 THEN
      RAISE EXCEPTION '推荐码连续冲突，稍后重试';
    END IF;
  END LOOP;
  NEW.code := v_code;
  NEW.created_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER referral_code_guard BEFORE INSERT OR UPDATE ON referral_code
  FOR EACH ROW EXECUTE FUNCTION i7_referral_code_guard();

CREATE FUNCTION i7_tenant_referral_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- 租户由平台角色开通，推荐码随之生成；库所有者做数据修复时写不进（强制行级安全），不挡住开租户，事后可补
  BEGIN
    INSERT INTO referral_code (tenant_id, code) VALUES (NEW.id, '00000000') ON CONFLICT (tenant_id) DO NOTHING;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RETURN NULL;
END $$;
CREATE TRIGGER tenant_referral_code AFTER INSERT ON tenant
  FOR EACH ROW EXECUTE FUNCTION i7_tenant_referral_code();

SELECT app_secure_tenant_table('referral_code', 'SELECT');

-- ---------------------------------------------------------------- referral
CREATE TABLE referral (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id),              -- 推荐人租户（返利归它）
  referred_tenant_id uuid NOT NULL UNIQUE REFERENCES tenant(id),       -- 被推荐租户：最多被绑定一次
  code               text NOT NULL,                                    -- 注册时填的推荐码
  referred_label     text NOT NULL DEFAULT '***',                      -- 给推荐人看的打码名称（首字 + ***），由触发器生成
  bound_via          text NOT NULL DEFAULT 'SIGNUP' CHECK (bound_via = 'SIGNUP'),
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, code) REFERENCES referral_code (tenant_id, code),
  CONSTRAINT referral_not_self CHECK (tenant_id <> referred_tenant_id)
);
COMMENT ON TABLE referral IS 'I7-05 推荐关系：被推荐租户 → 推荐人租户。只在注册时绑定（24 小时内且还没有任何钱包流水），之后不可改、不可解绑；返利永久有效（R-149）。推荐人能看到自己推荐的租户，被推荐方看不到';
CREATE INDEX referral_by_referrer ON referral (tenant_id, created_at DESC);

CREATE FUNCTION i7_referral_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_referrer uuid;
  ref_t      record;
  new_t      record;
BEGIN
  NEW.code := upper(regexp_replace(coalesce(NEW.code, ''), '[\s-]', '', 'g'));
  SELECT c.tenant_id INTO v_referrer FROM referral_code c WHERE c.code = NEW.code;
  IF v_referrer IS NULL THEN
    RAISE EXCEPTION '推荐码不存在' USING ERRCODE = 'RF001';
  END IF;
  NEW.tenant_id := v_referrer;   -- 推荐人只由推荐码决定，不接受调用方指定
  IF NEW.tenant_id = NEW.referred_tenant_id THEN
    RAISE EXCEPTION '不能用自己的推荐码' USING ERRCODE = 'RF002';
  END IF;
  SELECT t.status, t.legal_name INTO ref_t FROM tenant t WHERE t.id = NEW.tenant_id;
  SELECT t.status, t.legal_name, t.display_name_zh, t.created_at INTO new_t FROM tenant t WHERE t.id = NEW.referred_tenant_id;
  IF new_t IS NULL THEN
    RAISE EXCEPTION '被推荐租户不存在';
  END IF;
  IF EXISTS (SELECT 1 FROM membership a JOIN membership b ON b.user_id = a.user_id
              WHERE a.tenant_id = NEW.tenant_id AND b.tenant_id = NEW.referred_tenant_id) THEN
    RAISE EXCEPTION '推荐人与被推荐租户有同一个成员，不能互相推荐' USING ERRCODE = 'RF003';
  END IF;
  IF lower(regexp_replace(btrim(ref_t.legal_name), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(new_t.legal_name), '\s+', ' ', 'g')) THEN
    RAISE EXCEPTION '推荐人与被推荐租户是同一家公司' USING ERRCODE = 'RF004';
  END IF;
  IF ref_t.status IN ('SUSPENDED', 'CLOSED') OR new_t.status = 'CLOSED' THEN
    RAISE EXCEPTION '推荐人已停用或被推荐租户已关闭' USING ERRCODE = 'RF005';
  END IF;
  IF EXISTS (
    WITH RECURSIVE up(tid, depth) AS (
      SELECT r.tenant_id, 1 FROM referral r WHERE r.referred_tenant_id = NEW.tenant_id
      UNION ALL
      SELECT r.tenant_id, up.depth + 1 FROM referral r JOIN up ON r.referred_tenant_id = up.tid WHERE up.depth < 1000
    ) SELECT 1 FROM up WHERE up.tid = NEW.referred_tenant_id) THEN
    RAISE EXCEPTION '推荐关系不能形成循环' USING ERRCODE = 'RF006';
  END IF;
  IF new_t.created_at < now() - interval '24 hours'
     OR EXISTS (SELECT 1 FROM wallet_ledger l WHERE l.tenant_id = NEW.referred_tenant_id) THEN
    RAISE EXCEPTION '推荐码只能在注册时填写，已经过了绑定窗口' USING ERRCODE = 'RF007';
  END IF;
  NEW.bound_via := 'SIGNUP';
  -- 推荐人只看得到打码名称：租户表对商户角色只开放本租户，推荐人读不到被推荐方的名称
  NEW.referred_label := left(btrim(coalesce(nullif(btrim(new_t.display_name_zh), ''), new_t.legal_name)), 1) || '***';
  NEW.created_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER referral_guard BEFORE INSERT ON referral
  FOR EACH ROW EXECUTE FUNCTION i7_referral_guard();

SELECT app_secure_tenant_table('referral', 'SELECT');
SELECT app_make_append_only('referral');

-- ---------------------------------------------------------------- referral_share_config
CREATE TABLE referral_share_config (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  share_bps      int NOT NULL CHECK (share_bps BETWEEN 0 AND 10000),  -- 返利占平台加价部分的万分比
  effective_from timestamptz NOT NULL,
  reason         text NOT NULL CHECK (length(btrim(reason)) BETWEEN 4 AND 500),
  created_by     uuid REFERENCES user_account(id),                    -- 调整的员工；初始那一版为空
  is_seed        boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT referral_share_config_staff CHECK (is_seed OR created_by IS NOT NULL)
);
COMMENT ON TABLE referral_share_config IS 'I7-05 / I1 平台级推荐返利比例（万分比，基数是平台加价部分）。只增不改：每次调整新增一版，带生效时间，不许追溯；调整写审计日志（R-146）。初始 2000（加价部分的 20%），待所有者确认';
CREATE UNIQUE INDEX referral_share_config_one_seed ON referral_share_config ((true)) WHERE is_seed;
CREATE INDEX referral_share_config_by_effective ON referral_share_config (effective_from DESC, created_at DESC);

CREATE FUNCTION i7_referral_share_config_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.created_at := now();
  IF NEW.is_seed THEN
    IF EXISTS (SELECT 1 FROM referral_share_config) THEN
      RAISE EXCEPTION '初始返利比例只能有一版';
    END IF;
    RETURN NEW;
  END IF;
  PERFORM a5_require_staff(NEW.created_by, '调整推荐返利比例');
  IF NEW.effective_from < now() THEN
    RAISE EXCEPTION '返利比例不许追溯生效：生效时间不能早于现在';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER referral_share_config_guard BEFORE INSERT ON referral_share_config
  FOR EACH ROW EXECUTE FUNCTION i7_referral_share_config_guard();

CREATE FUNCTION i7_referral_share_config_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_prev int;
BEGIN
  IF NEW.is_seed THEN
    RETURN NULL;
  END IF;
  SELECT c.share_bps INTO v_prev FROM referral_share_config c
   WHERE c.id <> NEW.id AND c.effective_from <= NEW.effective_from
   ORDER BY c.effective_from DESC, c.created_at DESC LIMIT 1;
  INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata)
  VALUES (NULL, 'STAFF', app_staff_id(), 'referral.share_rate.set', 'referral_share_config', NEW.id, NEW.reason,
          jsonb_build_object('share_bps', NEW.share_bps, 'previous_share_bps', v_prev, 'effective_from', NEW.effective_from));
  RETURN NULL;
END $$;
CREATE TRIGGER referral_share_config_audit AFTER INSERT ON referral_share_config
  FOR EACH ROW EXECUTE FUNCTION i7_referral_share_config_audit();

SELECT app_secure_platform_table('referral_share_config', false);
SELECT app_make_append_only('referral_share_config');
-- 商户能看当前比例与历史，看不到原因与经手员工
GRANT SELECT (id, share_bps, effective_from, created_at) ON referral_share_config TO app_user;
CREATE POLICY read_all ON referral_share_config FOR SELECT TO app_user USING (true);

-- ---------------------------------------------------------------- referral_accrual
CREATE TABLE referral_accrual (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES tenant(id),          -- 推荐人租户
  referral_id            uuid NOT NULL,
  referred_tenant_id     uuid NOT NULL REFERENCES tenant(id),
  kind                   text NOT NULL DEFAULT 'ACCRUAL' CHECK (kind IN ('ACCRUAL', 'REVERSAL')),
  source_ledger_entry_id uuid NOT NULL,   -- 被推荐租户的 wallet_ledger.id（USAGE 或冲正它的 ADJUSTMENT）；软引用：两边是不同租户
  reverses_accrual_id    uuid,
  markup_usd_micros      bigint NOT NULL,  -- 平台加价部分（美元 micros）；冲回为负
  share_bps              int NOT NULL CHECK (share_bps BETWEEN 0 AND 10000),
  share_config_id        uuid NOT NULL REFERENCES referral_share_config(id),
  amount_usd_micros      bigint NOT NULL,  -- floor(markup × bps / 10000)；冲回为负
  source_occurred_at     timestamptz NOT NULL,   -- 来源流水的入账时间
  created_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (referred_tenant_id, source_ledger_entry_id),   -- 每条来源流水最多计提一次（重放安静跳过）
  UNIQUE (tenant_id, reverses_accrual_id),               -- 每条计提最多被冲回一次
  FOREIGN KEY (tenant_id, referral_id) REFERENCES referral (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_accrual_id) REFERENCES referral_accrual (tenant_id, id),
  CONSTRAINT referral_accrual_sign CHECK (
    (kind = 'ACCRUAL' AND reverses_accrual_id IS NULL AND markup_usd_micros >= 0 AND amount_usd_micros >= 0)
    OR (kind = 'REVERSAL' AND reverses_accrual_id IS NOT NULL AND markup_usd_micros <= 0 AND amount_usd_micros <= 0))
);
COMMENT ON TABLE referral_accrual IS 'I7-05 / A5 推荐返利计提：被推荐租户每条消耗流水一行（金额 = 加价部分 × 当时比例，向下取整到 1 micro），被冲正时一行相反的冲回。只增不改；字段全部由触发器按来源流水算出';
COMMENT ON COLUMN referral_accrual.source_ledger_entry_id IS '软引用被推荐租户的 wallet_ledger.id：跨租户不建外键（租户表之间的外键必须带同一个 tenant_id）';
CREATE INDEX referral_accrual_by_referrer ON referral_accrual (tenant_id, created_at DESC);

CREATE FUNCTION i7_referral_accrual_compute() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  l   record;
  r   record;
  c   record;
  o   record;
  v_markup bigint;
BEGIN
  SELECT w.id, w.kind, w.usage_charge_id, w.hold_id, w.reverses_entry_id, w.created_at INTO l
    FROM wallet_ledger w WHERE w.tenant_id = NEW.referred_tenant_id AND w.id = NEW.source_ledger_entry_id;
  IF l.id IS NULL THEN
    RAISE EXCEPTION '来源流水不存在';
  END IF;
  SELECT x.id, x.tenant_id, x.created_at INTO r FROM referral x WHERE x.referred_tenant_id = NEW.referred_tenant_id;
  IF r.id IS NULL THEN
    RAISE EXCEPTION '这个租户没有推荐人';
  END IF;
  NEW.tenant_id := r.tenant_id;
  NEW.referral_id := r.id;
  NEW.source_occurred_at := l.created_at;
  NEW.created_at := now();
  IF l.kind = 'USAGE' THEN
    IF l.created_at < r.created_at THEN
      RAISE EXCEPTION '绑定推荐关系之前的消耗不计提';
    END IF;
    IF l.usage_charge_id IS NOT NULL THEN
      SELECT u.price_micros - u.cost_micros INTO v_markup FROM usage_charge u
       WHERE u.tenant_id = NEW.referred_tenant_id AND u.id = l.usage_charge_id;
    ELSE
      SELECT COALESCE(sum(u.price_micros - u.cost_micros), 0) INTO v_markup FROM usage_charge u
       WHERE u.tenant_id = NEW.referred_tenant_id AND u.hold_id = l.hold_id;
    END IF;
    SELECT s.id, s.share_bps INTO c FROM referral_share_config s
     WHERE s.effective_from <= l.created_at ORDER BY s.effective_from DESC, s.created_at DESC LIMIT 1;
    IF c.id IS NULL THEN
      RAISE EXCEPTION '这条消耗入账时没有生效的返利比例';
    END IF;
    NEW.kind := 'ACCRUAL';
    NEW.reverses_accrual_id := NULL;
    NEW.markup_usd_micros := GREATEST(COALESCE(v_markup, 0), 0);
    NEW.share_bps := c.share_bps;
    NEW.share_config_id := c.id;
    NEW.amount_usd_micros := (NEW.markup_usd_micros * c.share_bps) / 10000;   -- 整数除法：非负数向下取整
  ELSIF l.kind = 'ADJUSTMENT' AND l.reverses_entry_id IS NOT NULL THEN
    SELECT a.id, a.markup_usd_micros, a.share_bps, a.share_config_id, a.amount_usd_micros INTO o
      FROM referral_accrual a
     WHERE a.referred_tenant_id = NEW.referred_tenant_id AND a.source_ledger_entry_id = l.reverses_entry_id AND a.kind = 'ACCRUAL';
    IF o.id IS NULL THEN
      RAISE EXCEPTION '被冲正的那条流水没有计提过返利';
    END IF;
    NEW.kind := 'REVERSAL';
    NEW.reverses_accrual_id := o.id;
    NEW.markup_usd_micros := -o.markup_usd_micros;
    NEW.share_bps := o.share_bps;
    NEW.share_config_id := o.share_config_id;
    NEW.amount_usd_micros := -o.amount_usd_micros;
  ELSE
    RAISE EXCEPTION '只有消耗流水和冲正消耗的流水参与返利计提';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER referral_accrual_compute BEFORE INSERT ON referral_accrual
  FOR EACH ROW EXECUTE FUNCTION i7_referral_accrual_compute();

SELECT app_secure_tenant_table('referral_accrual', 'SELECT');
SELECT app_make_append_only('referral_accrual');

-- ---------------------------------------------------------------- referral_payout / referral_payout_item
CREATE TABLE referral_payout (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id),   -- 推荐人租户
  currency          text NOT NULL,                         -- 推荐人钱包币种
  amount_usd_micros bigint NOT NULL CHECK (amount_usd_micros > 0),
  fx_rate_id        uuid,
  fx_rate           numeric(20,8),
  amount_micros     bigint NOT NULL CHECK (amount_micros > 0),   -- 入钱包的金额（钱包币种 micros）
  idempotency_key   text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  created_by        uuid NOT NULL REFERENCES user_account(id),   -- 执行发放的员工（后台任务是系统员工）
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, currency) REFERENCES wallet (tenant_id, currency),
  FOREIGN KEY (fx_rate_id, currency, fx_rate) REFERENCES fx_rate (id, quote_currency, rate),
  -- 美元钱包不折算；其余按发放当天的参考汇率折算，向下取整到 1 micro（R-147）
  CONSTRAINT referral_payout_fx CHECK (
    (currency = 'USD' AND fx_rate_id IS NULL AND fx_rate IS NULL AND amount_micros = amount_usd_micros)
    OR (currency <> 'USD' AND fx_rate_id IS NOT NULL AND fx_rate IS NOT NULL AND amount_micros = floor(amount_usd_micros * fx_rate)))
);
COMMENT ON TABLE referral_payout IS 'I7-05 / A5 推荐返利发放：把推荐人尚未发放、合计为正的计提一次入到它的钱包（REFERRAL_CREDIT）。币种与汇率由触发器按钱包与发放当天的参考汇率确定。只增不改';
CREATE INDEX referral_payout_by_time ON referral_payout (tenant_id, created_at DESC);

CREATE FUNCTION i7_referral_payout_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
  f record;
BEGIN
  PERFORM a5_require_staff(NEW.created_by, '发放推荐返利');
  SELECT t.status INTO v_status FROM tenant t WHERE t.id = NEW.tenant_id;
  IF v_status IS DISTINCT FROM 'ONBOARDING' AND v_status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION '推荐人已停用或关闭，返利暂停发放';
  END IF;
  SELECT w.currency INTO NEW.currency FROM wallet w WHERE w.tenant_id = NEW.tenant_id;
  IF NEW.currency IS NULL THEN
    RAISE EXCEPTION '推荐人还没有开钱包，返利先累计';
  END IF;
  IF NEW.currency = 'USD' THEN
    NEW.fx_rate_id := NULL;
    NEW.fx_rate := NULL;
    NEW.amount_micros := NEW.amount_usd_micros;
  ELSE
    SELECT x.id, x.rate INTO f FROM fx_rate x
     WHERE x.quote_currency = NEW.currency AND x.effective_date <= (now() AT TIME ZONE 'UTC')::date
     ORDER BY x.effective_date DESC LIMIT 1;
    IF f.id IS NULL THEN
      RAISE EXCEPTION '没有 % 的参考汇率，返利先累计', NEW.currency;
    END IF;
    NEW.fx_rate_id := f.id;
    NEW.fx_rate := f.rate;
    NEW.amount_micros := floor(NEW.amount_usd_micros * f.rate)::bigint;
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER referral_payout_guard BEFORE INSERT ON referral_payout
  FOR EACH ROW EXECUTE FUNCTION i7_referral_payout_guard();

CREATE TABLE referral_payout_item (
  tenant_id  uuid NOT NULL REFERENCES tenant(id),
  payout_id  uuid NOT NULL,
  accrual_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, accrual_id),                      -- 每条计提最多被发放一次
  FOREIGN KEY (tenant_id, payout_id) REFERENCES referral_payout (tenant_id, id),
  FOREIGN KEY (tenant_id, accrual_id) REFERENCES referral_accrual (tenant_id, id)
);
COMMENT ON TABLE referral_payout_item IS 'I7-05 一次返利发放包含了哪些计提（含冲回）。只增不改；发放入账之后不能再往里加';
CREATE INDEX referral_payout_item_by_payout ON referral_payout_item (tenant_id, payout_id);

CREATE FUNCTION i7_referral_payout_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM wallet_ledger l WHERE l.tenant_id = NEW.tenant_id AND l.referral_payout_id = NEW.payout_id) THEN
    RAISE EXCEPTION '这次返利发放已经入账，不能再加计提';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER referral_payout_item_guard BEFORE INSERT ON referral_payout_item
  FOR EACH ROW EXECUTE FUNCTION i7_referral_payout_item_guard();

SELECT app_secure_tenant_table('referral_payout', 'SELECT');
SELECT app_secure_tenant_table('referral_payout_item', 'SELECT');
SELECT app_make_append_only('referral_payout');
SELECT app_make_append_only('referral_payout_item');

-- ---------------------------------------------------------------- wallet_ledger：新分录 REFERRAL_CREDIT
ALTER TABLE wallet_ledger ADD COLUMN referral_payout_id uuid;
ALTER TABLE wallet_ledger ADD CONSTRAINT wallet_ledger_referral_payout_once UNIQUE (tenant_id, referral_payout_id);
ALTER TABLE wallet_ledger ADD CONSTRAINT wallet_ledger_referral_payout_fk
  FOREIGN KEY (tenant_id, referral_payout_id) REFERENCES referral_payout (tenant_id, id);
ALTER TABLE wallet_ledger DROP CONSTRAINT wallet_ledger_kind_check;
ALTER TABLE wallet_ledger DROP CONSTRAINT wallet_ledger_sign;
ALTER TABLE wallet_ledger DROP CONSTRAINT wallet_ledger_source;
ALTER TABLE wallet_ledger ADD CONSTRAINT wallet_ledger_kind_check
  CHECK (kind IN ('TOPUP', 'COMPENSATION', 'ADJUSTMENT', 'REFUND', 'USAGE', 'REFERRAL_CREDIT'));
ALTER TABLE wallet_ledger ADD CONSTRAINT wallet_ledger_sign CHECK ((kind IN ('TOPUP', 'COMPENSATION', 'REFERRAL_CREDIT') AND amount_micros > 0)
    OR (kind IN ('REFUND', 'USAGE') AND amount_micros < 0)
    OR (kind = 'ADJUSTMENT' AND amount_micros <> 0));
ALTER TABLE wallet_ledger ADD CONSTRAINT wallet_ledger_source CHECK ((kind = 'TOPUP') = (topup_id IS NOT NULL)
    AND (kind = 'COMPENSATION') = (credit_grant_id IS NOT NULL)
    AND (kind = 'REFUND') = (refund_request_id IS NOT NULL)
    AND (kind = 'USAGE') = (num_nonnulls(usage_charge_id, hold_id) = 1)
    AND (kind = 'REFERRAL_CREDIT') = (referral_payout_id IS NOT NULL)
    AND (reverses_entry_id IS NULL OR kind = 'ADJUSTMENT'));
COMMENT ON COLUMN wallet_ledger.kind IS 'TOPUP 充值入账（+）；COMPENSATION 运营补偿（+）；ADJUSTMENT 冲正与调整（±，要有原因和员工）；REFUND 退还余额（−）；USAGE 消耗（−）；REFERRAL_CREDIT 推荐返利（+，能花、不能退，1015）';
COMMENT ON COLUMN wallet_ledger.referral_payout_id IS 'REFERRAL_CREDIT 分录对应的返利发放（1015）';

CREATE OR REPLACE FUNCTION a5_wallet_ledger_apply() RETURNS trigger LANGUAGE plpgsql AS $$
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
  ELSIF NEW.kind = 'REFERRAL_CREDIT' THEN
    -- 1015：推荐返利入账，必须对应一次返利发放：金额、币种一致，且它包含的计提之和等于发放的美元金额
    SELECT p.amount_micros, p.currency, p.amount_usd_micros,
           (SELECT COALESCE(sum(a.amount_usd_micros), 0) FROM referral_payout_item i
              JOIN referral_accrual a ON a.tenant_id = i.tenant_id AND a.id = i.accrual_id
             WHERE i.tenant_id = p.tenant_id AND i.payout_id = p.id) AS items_usd
      INTO r FROM referral_payout p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.referral_payout_id;
    IF r.amount_micros IS DISTINCT FROM NEW.amount_micros OR r.currency IS DISTINCT FROM NEW.currency
       OR r.items_usd IS DISTINCT FROM r.amount_usd_micros THEN
      RAISE EXCEPTION '返利分录必须对应一次返利发放：金额、币种一致，发放包含的计提之和等于发放金额';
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

-- ---------------------------------------------------------------- 初始数据：存量租户补推荐码；初始返利比例
SET LOCAL ROLE app_platform;
INSERT INTO referral_code (tenant_id, code) SELECT t.id, '00000000' FROM tenant t ON CONFLICT (tenant_id) DO NOTHING;
INSERT INTO referral_share_config (share_bps, effective_from, reason, is_seed)
VALUES (2000, '2026-01-01 00:00:00+00', '初始返利比例：平台加价部分的 20%（R-146，待所有者确认）', true);
RESET ROLE;

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('referral_code', 'TENANT', 'I7', false, false, '每个租户一个推荐码；建租户时生成，不可改'),
  ('referral', 'TENANT', 'I7', true, false, '推荐关系：只在注册时绑定，不可改；tenant_id 是推荐人'),
  ('referral_share_config', 'PLATFORM', 'I7', true, false, '平台级返利比例历史；商户只能读比例与生效时间（列级授权）'),
  ('referral_accrual', 'TENANT', 'I7', true, false, '返利计提与冲回；来源流水是被推荐租户的，软引用'),
  ('referral_payout', 'TENANT', 'I7', true, false, '返利发放：入推荐人钱包（REFERRAL_CREDIT）'),
  ('referral_payout_item', 'TENANT', 'I7', true, false, '返利发放包含的计提');
