-- =====================================================================
-- 0152_a5_budget_invoice_outbox.sql · A5 预算、发票引用、与计费系统（Lago）的对应、用量事件发件箱；订阅表废弃
--
--   budget                A5-13 每月总预算与各项自动化的月预算；A5-22 买家触发的两项另有每日费用上限
--   invoice_ref           A5-19 发票与收据由计费系统生成，这里只留引用
--   billing_customer_map  A5-25 每个租户对应计费系统里的一个客户；每日把余额闸与它的钱包余额对平
--   usage_event_outbox    A5-25 每次模型调用、每笔按次费用是一条带幂等键的用量事件，和扣费在同一个事务里写入，再异步送出
--   subscription          方案 §6：不设订阅，由钱包取代。本轮不删，只标注
-- 预算用掉多少不另存：按 usage_charge 的 budget_scope 与发生时间汇总（在途的看 hold.budget_scope）。
-- =====================================================================

-- ---------- budget ----------
CREATE TABLE budget (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  currency     text NOT NULL,                                      -- 钱包币种（组合外键保证）
  scope        text NOT NULL CHECK (scope IN ('TOTAL', 'SOCIAL', 'INQUIRY', 'SITE_CHAT', 'WEEKLY_REPORT')),  -- 总预算，或社媒、询盘处理、站点客服、周报
  period       text NOT NULL CHECK (period IN ('MONTHLY', 'DAILY')),
  limit_micros bigint NOT NULL CHECK (limit_micros >= 0),          -- 上限；到了就暂停该项并通知
  updated_by   uuid REFERENCES user_account(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, scope, period),
  FOREIGN KEY (tenant_id, currency) REFERENCES wallet (tenant_id, currency) ON DELETE CASCADE,
  -- 每日费用上限只有买家触发的两项：询盘处理与站点客服（A5-22，决策 86）
  CONSTRAINT budget_daily_scopes CHECK (period = 'MONTHLY' OR scope IN ('INQUIRY', 'SITE_CHAT'))
);
COMMENT ON TABLE budget IS 'A5 预算：商户设的每月总预算、各项自动化的月预算，以及询盘处理与站点客服的每日费用上限。金额以钱包币种的 micros 计（A5-13、A5-22）';
COMMENT ON COLUMN budget.scope IS '与 usage_charge.budget_scope、hold.budget_scope 的取值对应；TOTAL 是全部消耗';
SELECT app_secure_tenant_table('budget');
CREATE TRIGGER budget_touch BEFORE UPDATE ON budget FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------- invoice_ref ----------
CREATE TABLE invoice_ref (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),            -- 财务记录：不随租户级联删除
  doc_type         text NOT NULL CHECK (doc_type IN ('INVOICE', 'RECEIPT')),
  source           text NOT NULL CHECK (source IN ('LAGO', 'BUILTIN')),   -- 由哪个计费系统生成
  external_id      text NOT NULL,                                  -- 计费系统里的编号
  number           text NOT NULL,                                  -- 票面上的号码
  currency         text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  total_minor      bigint NOT NULL CHECK (total_minor >= 0),       -- 含税总额，最小货币单位
  tax_minor        bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  issued_at        timestamptz NOT NULL,
  period_start     date,                                           -- 用量发票覆盖的期间
  period_end       date,
  topup_id         uuid,                                           -- 收据对应的那笔充值
  file_storage_key text,                                           -- 票据文件
  voided_at        timestamptz,                                    -- 作废时间
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (source, external_id),                                    -- 同步重放不重复登记
  UNIQUE (doc_type, number),
  FOREIGN KEY (tenant_id, topup_id) REFERENCES topup (tenant_id, id),
  CONSTRAINT invoice_ref_tax_within_total CHECK (tax_minor <= total_minor),
  CONSTRAINT invoice_ref_period CHECK ((period_start IS NULL) = (period_end IS NULL) AND (period_start IS NULL OR period_end >= period_start)),
  CONSTRAINT invoice_ref_receipt_for_topup CHECK (doc_type <> 'RECEIPT' OR topup_id IS NOT NULL)
);
COMMENT ON TABLE invoice_ref IS 'A5 发票与收据的引用：由马来西亚公司开具、计费系统生成，这里只登记号码、金额与文件位置；税率与开票口径是配置，不在这张表里（A5-19）';
SELECT app_secure_tenant_table('invoice_ref', 'SELECT');
CREATE INDEX invoice_ref_by_tenant ON invoice_ref (tenant_id, issued_at DESC);

-- ---------- billing_customer_map ----------
CREATE TABLE billing_customer_map (
  tenant_id             uuid PRIMARY KEY REFERENCES tenant(id) ON DELETE CASCADE,   -- 每个租户对应计费系统里的一个客户
  currency              text NOT NULL,                             -- 计费系统里这个客户的币种：就是钱包币种，建客户时定死（组合外键保证，钱包币种又不可改）
  provider              text NOT NULL DEFAULT 'LAGO' CHECK (provider IN ('LAGO')),
  external_customer_id  text NOT NULL CHECK (length(btrim(external_customer_id)) > 0),  -- 我们交给计费系统的客户标识
  provider_customer_id  text,                                      -- 计费系统内部的客户编号
  provider_wallet_id    text,                                      -- 计费系统里的钱包编号
  reconciled_at         timestamptz,                               -- 最近一次与计费系统对平的时间
  reconcile_diff_micros bigint,                                    -- 那一次的差额：余额闸的余额 − 计费系统的钱包余额（钱包币种的 micros）；应当为 0
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, external_customer_id),
  FOREIGN KEY (tenant_id, currency) REFERENCES wallet (tenant_id, currency) ON DELETE CASCADE,
  CONSTRAINT billing_customer_map_reconcile_fields CHECK ((reconciled_at IS NULL) = (reconcile_diff_micros IS NULL))
);
COMMENT ON TABLE billing_customer_map IS 'A5 租户与计费系统（Lago）里客户、钱包的对应，以及余额闸与它每日对平的结果。先开钱包（定币种）才能建客户，客户币种等于钱包币种、之后不可改。自建账本的档位下没有行（A5-25）';
SELECT app_secure_tenant_table('billing_customer_map', 'SELECT');
CREATE TRIGGER billing_customer_map_touch BEFORE UPDATE ON billing_customer_map FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------- usage_event_outbox ----------
CREATE TABLE usage_event_outbox (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  transaction_id  text NOT NULL CHECK (length(transaction_id) BETWEEN 1 AND 200),   -- 幂等键：交给计费系统的 transaction_id
  event_code      text NOT NULL CHECK (event_code ~ '^[a-z][a-z0-9_]*$'),           -- 计费系统里的计量项代码
  occurred_at     timestamptz NOT NULL,
  payload         jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),          -- 事件的属性（用量、模型代码等）；不放个人数据和正文
  usage_charge_id uuid,                                            -- 对应的消耗明细
  status          text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'FAILED')),
  attempts        int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error      text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, transaction_id),                              -- 重放不重复发
  UNIQUE (tenant_id, usage_charge_id),                             -- 一条消耗明细最多一条用量事件
  FOREIGN KEY (tenant_id, usage_charge_id) REFERENCES usage_charge (tenant_id, id),
  CONSTRAINT usage_event_outbox_sent_fields CHECK ((status = 'SENT') = (sent_at IS NOT NULL))
);
COMMENT ON TABLE usage_event_outbox IS 'A5 用量事件的发件箱：和扣费在同一个事务里写入，由投递任务送给计费系统，至少一次；计费系统按 transaction_id 去重（A5-25）';
SELECT app_secure_tenant_table('usage_event_outbox', 'SELECT, INSERT');   -- 商户侧只管写入待发的事件；投递与改状态是平台任务的事
CREATE POLICY merchant_pending_only ON usage_event_outbox AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_tenant_id() AND status = 'PENDING' AND attempts = 0);
CREATE INDEX usage_event_outbox_due ON usage_event_outbox (next_attempt_at) WHERE status = 'PENDING';

-- ---------- subscription：废弃不删，只标注 ----------
COMMENT ON TABLE subscription IS 'A5 废弃：不设订阅、没有套餐，由预付钱包取代（方案 §6、A5-01）。本轮不删表、不再写入；数据迁移与删表留到之后的迁移';
UPDATE table_registry SET module = 'A5', note = '废弃：不设订阅，由钱包取代；本轮不删，不再写入' WHERE table_name = 'subscription';

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('budget', 'TENANT', 'A5', false, false, '商户设的预算与每日费用上限'),
  ('invoice_ref', 'TENANT', 'A5', false, false, '发票与收据的引用；商户只读；财务记录，不随租户级联删除'),
  ('billing_customer_map', 'TENANT', 'A5', false, false, '租户与计费系统客户的对应、对平结果；商户只读'),
  ('usage_event_outbox', 'TENANT', 'A5', false, false, '用量事件发件箱；商户侧只能写入待发的');


-- ---------- R-075：计费控制表（PLATFORM，A5） ----------
CREATE TABLE billing_control (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  control_key   text NOT NULL UNIQUE CHECK (control_key ~ '^[a-z][a-z0-9_]{1,63}$'),
  enabled       boolean NOT NULL DEFAULT false,
  threshold_micros bigint CHECK (threshold_micros IS NULL OR threshold_micros >= 0),
  note          text,
  updated_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
SELECT app_secure_platform_table('billing_control');
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('billing_control', 'PLATFORM', 'A5', false, false, 'R-075 计费控制：平台维护的闸门与阈值；商户不可见');
COMMENT ON TABLE billing_control IS 'A5 计费控制（R-075）：平台维护的开关与阈值';
