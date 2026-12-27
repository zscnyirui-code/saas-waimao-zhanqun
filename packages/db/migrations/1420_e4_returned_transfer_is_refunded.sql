-- E4-03: a bank transfer returned in full stayed SUCCEEDED, so its milestone stayed taken
-- (payment_request_one_live_per_milestone) and the merchant could not ask for that payment again. The last bank_return
-- now moves the request to REFUNDED in the same transaction, as a full provider refund does. A partial return does not.

-- everything that arrived (the amount asked, or more if the accepted slips say so) has been recorded as sent back
CREATE FUNCTION e_bank_returned_in_full(p_tenant uuid, p_request uuid, p_amount bigint) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT (SELECT coalesce(sum(b.amount_minor), 0) FROM bank_return b WHERE b.tenant_id = p_tenant AND b.payment_request_id = p_request)
         >= greatest(p_amount, (SELECT coalesce(sum(c.amount_minor), 0) FROM bank_transfer_claim c
                                 WHERE c.tenant_id = p_tenant AND c.payment_request_id = p_request AND c.status = 'ACCEPTED'))
$$;

-- as in 0620, except that a bank transfer may go from SUCCEEDED to REFUNDED
CREATE OR REPLACE FUNCTION trg_payment_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
    -- 银行转账收款全部退回后标为已退款（1420）；退回金额够不够由 payment_request_money_evidence 按 bank_return 核对
    IF NEW.status NOT IN ('SUCCEEDED', 'EXPIRED')
       AND NOT (NEW.method = 'BANK_TRANSFER' AND OLD.status = 'SUCCEEDED' AND NEW.status = 'REFUNDED') THEN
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
    ELSIF NEW.status = 'EXPIRED' AND NOT is_platform AND OLD.status <> 'PENDING' THEN
      RAISE EXCEPTION '只能作废待付的收款请求';
    END IF;
  END IF;
  NEW.status_changed_at := now();
  IF NEW.status = 'SUCCEEDED' AND OLD.status IN ('PENDING', 'PROCESSING') THEN
    NEW.paid_at := now();
  END IF;
  RETURN NEW;
END $$;

-- as in 0630, except that a bank transfer's evidence is its recorded returns
CREATE OR REPLACE FUNCTION trg_payment_request_money_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_refunded bigint;
BEGIN
  IF OLD.status = 'SUCCEEDED' AND NEW.status = 'REFUNDED' AND NEW.method = 'BANK_TRANSFER' THEN
    IF NOT e_bank_returned_in_full(NEW.tenant_id, NEW.id, NEW.amount_minor) THEN
      RAISE EXCEPTION '登记的银行退款还不到实收金额，不能标为已退款' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status = 'SUCCEEDED' AND NEW.status = 'REFUNDED' THEN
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

CREATE FUNCTION trg_bank_return_closes_request() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE payment_request SET status = 'REFUNDED'
   WHERE tenant_id = NEW.tenant_id AND id = NEW.payment_request_id AND status = 'SUCCEEDED'
     AND e_bank_returned_in_full(tenant_id, id, amount_minor);
  RETURN NULL;
END $$;
CREATE TRIGGER bank_return_closes_request AFTER INSERT ON bank_return
  FOR EACH ROW EXECUTE FUNCTION trg_bank_return_closes_request();

-- requests already returned in full. Migrations run as app_owner under FORCE RLS, which sees no tenant rows.
SET LOCAL ROLE app_platform;
UPDATE payment_request SET status = 'REFUNDED'
 WHERE method = 'BANK_TRANSFER' AND status = 'SUCCEEDED' AND e_bank_returned_in_full(tenant_id, id, amount_minor);
RESET ROLE;
