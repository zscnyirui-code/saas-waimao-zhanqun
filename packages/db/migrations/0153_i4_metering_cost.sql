-- =====================================================================
-- 0153_i4_metering_cost.sql · I4 计量与成本
--
--   usage_record（基线，改）  每个租户每天各计量项的用量。计量项补齐 I4-01、I4-08 要归集的那几样；加 updated_at
--   cost_daily（新）          成本日汇总：每个租户逐项归集成本与收回的金额（I4-01、I4-02、I4-08）；
--                             归不到任何商户头上的另列（I4-06）。这是平台自己的账，商户看不见
--   provider_usage_daily（新）供应商的每日用量报告，用来和平台自己记的 token 核对（I4-03）
-- 金额一律是美元 micros（ADR-0006）。商户看自己花了多少，读 usage_charge，不读这里。
-- =====================================================================

-- ---------- usage_record：补计量项 ----------
-- 取值只增不减，所以不需要先迁数据。约束名查出来再换，不靠猜
DO $$
DECLARE
  v_name text;
BEGIN
  SELECT c.conname INTO STRICT v_name
    FROM pg_constraint c
   WHERE c.conrelid = 'usage_record'::regclass AND c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE '%meter%';
  EXECUTE format('ALTER TABLE usage_record DROP CONSTRAINT %I', v_name);
END $$;
ALTER TABLE usage_record ADD CONSTRAINT usage_record_meter_values CHECK (meter IN (
  -- 基线已有的
  'AI_COST_MICROS', 'STORAGE_BYTES', 'INQUIRIES', 'WHATSAPP_MESSAGES', 'STAFF_MINUTES', 'PAGEVIEWS',
  -- I4-01 成本归集、I4-08 第三方按次费用、A5-15 免费资源上限要用的
  'BANDWIDTH_BYTES', 'OCR_PAGES', 'CUSTOM_DOMAINS', 'EMAILS', 'SMS_MESSAGES', 'X_POSTS', 'AGGREGATOR_POSTS', 'KYB_CHECKS'));
ALTER TABLE usage_record ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
CREATE TRIGGER usage_record_touch BEFORE UPDATE ON usage_record FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
COMMENT ON TABLE usage_record IS 'I4 用量日计数：每个租户每天各计量项的用量，由平台任务累加，商户只读。成本归集（I4-01）、第三方按次费用（I4-08）、免费资源上限（A5-15）都从这里取数';
COMMENT ON COLUMN usage_record.meter IS '计量项。STAFF_MINUTES 是顾问交付时代留下的，已废弃、不再写入（决策 5：不设顾问交付）';
UPDATE table_registry SET module = 'I4', note = '用量日计数；商户只读，由平台任务写入' WHERE table_name = 'usage_record';

-- ---------- cost_daily：成本日汇总 ----------
CREATE TABLE cost_daily (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  day             date NOT NULL,
  tenant_id       uuid REFERENCES tenant(id),                      -- 为空 = 归不到任何商户头上、由平台承担（I4-06）
  cost_item       text NOT NULL CHECK (cost_item IN ('MODEL', 'OCR', 'STORAGE', 'BANDWIDTH', 'DOMAIN', 'EMAIL',
                                                     'AGGREGATOR', 'X_POST', 'KYB', 'SMS', 'WHATSAPP')),
  task_key        text NOT NULL DEFAULT '',                        -- 功能；只有模型成本按功能、按模型细分（I4-02）
  model_code      text NOT NULL DEFAULT '',                        -- 模型，取价目的 code（即 model_endpoint.key）
  platform_reason text CHECK (platform_reason IN ('EVAL', 'MONITORING', 'AGGREGATOR_SHORTFALL', 'SIGNUP_SMS')),
  quantity        bigint NOT NULL DEFAULT 0 CHECK (quantity >= 0), -- 用量，单位随成本项：token、字节、页、条、次
  cost_micros     bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),      -- 平台付出的成本，美元 micros
  revenue_micros  bigint NOT NULL DEFAULT 0 CHECK (revenue_micros >= 0),   -- 向商户收回的金额（商户价），美元 micros
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cost_daily_platform_reason CHECK ((tenant_id IS NULL) = (platform_reason IS NOT NULL)),
  -- 平台承担的只有这几种：评估集跑分、平台自身的监控（模型调用）；聚合商月费没用满的部分；租户建立之前的注册短信
  CONSTRAINT cost_daily_reason_matches_item CHECK (platform_reason IS NULL
    OR (platform_reason IN ('EVAL', 'MONITORING') AND cost_item = 'MODEL')
    OR (platform_reason = 'AGGREGATOR_SHORTFALL' AND cost_item = 'AGGREGATOR')
    OR (platform_reason = 'SIGNUP_SMS' AND cost_item = 'SMS')),
  CONSTRAINT cost_daily_platform_no_revenue CHECK (tenant_id IS NOT NULL OR revenue_micros = 0),
  CONSTRAINT cost_daily_model_dimensions CHECK (cost_item = 'MODEL' OR (task_key = '' AND model_code = ''))
);
COMMENT ON TABLE cost_daily IS 'I4 成本日汇总：每个租户每天逐项归集的成本与收回的金额（美元 micros），平台承担的另列。平台自己的账，商户不可见（I4-01、I4-02、I4-06、I4-08）';
COMMENT ON COLUMN cost_daily.platform_reason IS '平台承担的原因：EVAL 评估集跑分；MONITORING 平台自身的监控；AGGREGATOR_SHORTFALL 聚合商月费没用满、平台先垫的部分（决策 108）；SIGNUP_SMS 租户建立之前的注册短信（A1-15）';
-- 汇总任务按这个键 upsert；tenant_id 可为空，所以用表达式索引
CREATE UNIQUE INDEX cost_daily_key ON cost_daily
  (day, COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), cost_item, task_key, model_code, COALESCE(platform_reason, ''));
CREATE INDEX cost_daily_by_tenant ON cost_daily (tenant_id, day) WHERE tenant_id IS NOT NULL;
SELECT app_secure_platform_table('cost_daily');
CREATE TRIGGER cost_daily_touch BEFORE UPDATE ON cost_daily FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------- provider_usage_daily：供应商的每日用量报告 ----------
CREATE TABLE provider_usage_daily (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  day           date NOT NULL,
  provider      text NOT NULL CHECK (length(btrim(provider)) > 0),  -- 供应商，与 model_endpoint.provider 的写法一致
  model         text NOT NULL CHECK (length(btrim(model)) > 0),
  input_tokens  bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cached_tokens bigint NOT NULL DEFAULT 0 CHECK (cached_tokens >= 0),
  quantity      bigint NOT NULL DEFAULT 0 CHECK (quantity >= 0),    -- 图片张数、视频秒数
  cost_micros   bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0), -- 供应商账单上的金额，美元 micros
  report_ref    text,                                               -- 报告的出处（接口批次、账单文件）
  fetched_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (day, provider, model)
);
COMMENT ON TABLE provider_usage_daily IS 'I4 供应商的每日用量报告：按供应商与模型登记它那边记的 token 与金额，每日与平台自己记的核对，差异超过 1% 告警（I4-03）。商户不可见';
SELECT app_secure_platform_table('provider_usage_daily');
CREATE TRIGGER provider_usage_daily_touch BEFORE UPDATE ON provider_usage_daily FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('cost_daily', 'PLATFORM', 'I4', false, false, '成本日汇总；平台自己的账，商户不可见。tenant_id 为空的行是平台承担的'),
  ('provider_usage_daily', 'PLATFORM', 'I4', false, false, '供应商的每日用量报告，用于计量对账；商户不可见');
