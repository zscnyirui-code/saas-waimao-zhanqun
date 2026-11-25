-- =====================================================================
-- 0150_a5_price_fx.sql · A5 价目表与参考汇率（平台级参考数据，商户只读）
--
-- 单位（ADR-0006）：价目与模型成本一律以美元 micros 计（1 美元 = 1,000,000）。
-- 规则落点：
--   A5-03 商户价 = 原价 ×（1 + 加价率）；加价率全平台统一，在两到五成之间。
--         price_item 的每个商户价都由 CHECK 按所在价目表的加价率算出来，向上取整到 1 micro
--         （与 packages/core/src/money.ts 的 applyMarkup 一致）。
--   A5-04 价目表公开、有版本号；已发生的用量按当时的价目结算：发布后的价目表与价目不许改、不许删，调价发新版本。
--         涨价提前 30 天通知、降价立即生效：发布时由触发器与“届时生效的那一版”逐项比较，
--         含涨价的版本，生效时间必须比发布时间晚 30 天以上。
--   A5-21 汇率每日一版、留版本：fx_rate 只增不改，同一天同一币种只有一行。
--   A5-24 第三方按次费用也列在价目表上（kind = THIRD_PARTY）。
-- 某一时刻生效的价目版本 = 已发布、effective_from 不晚于该时刻的版本里 effective_from 最大的那个
-- （相同时取版本号大的），见 a5_price_list_in_effect()。
-- 本域的函数一律带 a5_ / i4_ / a6_ 前缀，避免和别的域重名。
-- =====================================================================

-- ---------- 通用：运营动作必须记下是哪位员工做的 ----------
-- 三件事：填了人；这个人是平台员工；数据访问层给出了当前员工（asPlatform 的 staffId）时，两者必须是同一个人。
CREATE FUNCTION a5_require_staff(p_staff uuid, p_what text) RETURNS void LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF p_staff IS NULL THEN
    RAISE EXCEPTION '%：必须记下操作的员工', p_what;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM staff_account s WHERE s.user_id = p_staff) THEN
    RAISE EXCEPTION '%：% 不是平台员工', p_what, p_staff;
  END IF;
  IF app_staff_id() IS NOT NULL AND app_staff_id() <> p_staff THEN
    RAISE EXCEPTION '%：记录的员工与当前操作的员工不一致', p_what;
  END IF;
END $$;

-- =====================================================================
-- fx_rate：参考汇率
-- =====================================================================
CREATE TABLE fx_rate (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  effective_date date NOT NULL,                                   -- 哪一天的参考汇率；这就是“汇率版本”
  base_currency  text NOT NULL DEFAULT 'USD' CHECK (base_currency = 'USD'),   -- 价目以美元定价，所以基准币种固定是美元
  quote_currency text NOT NULL CHECK (quote_currency ~ '^[A-Z]{3}$' AND quote_currency <> 'USD'),
  rate           numeric(20,8) NOT NULL CHECK (rate > 0),         -- 1 美元 = rate 个 quote_currency；最多 8 位小数
  source         text NOT NULL CHECK (length(btrim(source)) > 0), -- 参考汇率的来源
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (effective_date, quote_currency),                        -- 每日一版
  UNIQUE (id, quote_currency, rate)                               -- 供 usage_charge 用组合外键把“所用汇率”钉死
);
COMMENT ON TABLE fx_rate IS 'A5 参考汇率：价目以美元定价，扣费时按当日参考汇率折成钱包币种。每日一版、只增不改；每笔消耗记下所用的那一行（A5-21）';
COMMENT ON COLUMN fx_rate.rate IS '1 美元等于多少 quote_currency。十进制、最多 8 位小数，与 packages/core/src/money.ts 的 FX_SCALE 一致';

SELECT app_secure_platform_table('fx_rate', true);
SELECT app_make_append_only('fx_rate');
CREATE INDEX fx_rate_latest ON fx_rate (quote_currency, effective_date DESC);

-- =====================================================================
-- price_list / price_item：价目表
-- =====================================================================
CREATE TABLE price_list (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version           int NOT NULL UNIQUE CHECK (version > 0),      -- 对外公布的版本号
  status            text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED')),
  markup_bps        int NOT NULL DEFAULT 3000 CHECK (markup_bps BETWEEN 2000 AND 5000),  -- 加价率，万分比；30% 是 3000
  effective_from    timestamptz NOT NULL,                         -- 从什么时候起按这一版计价
  contains_increase boolean NOT NULL DEFAULT false,               -- 相对届时生效的上一版有没有涨价；发布时由触发器算
  change_note       text,                                         -- 变更说明，随价目表公布
  published_at      timestamptz,                                  -- 发布（即通知商户）的时间，由触发器取数据库时钟
  published_by      uuid REFERENCES user_account(id),             -- 发布的员工
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, markup_bps),                                        -- 供 price_item、usage_charge 用组合外键锁定加价率
  CONSTRAINT price_list_published_fields CHECK ((status = 'PUBLISHED') = (published_at IS NOT NULL)
                                                AND (status <> 'PUBLISHED' OR published_by IS NOT NULL)),
  CONSTRAINT price_list_not_retroactive CHECK (status <> 'PUBLISHED' OR effective_from >= published_at),
  CONSTRAINT price_list_increase_notice CHECK (status <> 'PUBLISHED' OR NOT contains_increase
                                               OR effective_from - published_at >= interval '30 days')
);
COMMENT ON TABLE price_list IS 'A5 价目表的版本：公开、有版本号、全平台统一加价率。发布后不可改；涨价的版本要提前 30 天发布（A5-03、A5-04）';
COMMENT ON COLUMN price_list.markup_bps IS '加价率（万分比）。初始 3000，可在 2000 到 5000 之间调（决策 26、65）；与 packages/core/src/money.ts 的 MARKUP_BPS_* 一致';

CREATE TABLE price_item (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  price_list_id     uuid NOT NULL,
  markup_bps        int NOT NULL,                                 -- 与所在价目表相同（组合外键保证），供下面的 CHECK 计算商户价
  kind              text NOT NULL CHECK (kind IN ('MODEL', 'THIRD_PARTY')),
  code              text NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9._:/-]{0,99}$'),  -- 模型类是端点的 key；第三方费用如 x_post、sms:my
  unit              text NOT NULL CHECK (unit IN ('TOKEN', 'IMAGE', 'VIDEO_SECOND', 'COUNT')),  -- 按 token、按张、按秒、按次（A5-02）
  -- 模型类：价目表按模型列出供应商、数据所在地（A5-04）。发布后是快照，不随端点登记变化
  model_endpoint_id uuid REFERENCES model_endpoint(id),
  provider          text,
  model             text,
  data_region       text CHECK (data_region ~ '^[A-Z]{2}$'),
  -- 第三方按次费用（A5-24）：X 发帖、聚合费、企业验证、短信、WhatsApp 通知
  fee_type          text CHECK (fee_type IN ('X_POST', 'AGGREGATOR_POST', 'KYB_CHECK', 'SMS', 'WHATSAPP_MESSAGE')),
  -- 原价（供应商公开价）与商户价，美元 micros。按 token 计的是每百万 token 的价格，输入、输出、缓存分列
  input_cost_per_mtok_micros    bigint CHECK (input_cost_per_mtok_micros >= 0),
  output_cost_per_mtok_micros   bigint CHECK (output_cost_per_mtok_micros >= 0),
  cached_cost_per_mtok_micros   bigint CHECK (cached_cost_per_mtok_micros >= 0),
  input_price_per_mtok_micros   bigint,
  output_price_per_mtok_micros  bigint,
  cached_price_per_mtok_micros  bigint,
  -- 按张、按秒、按次计的单价
  unit_cost_micros              bigint CHECK (unit_cost_micros >= 0),
  unit_price_micros             bigint,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (price_list_id, code),
  UNIQUE (price_list_id, id, kind),                               -- 供 usage_charge 用组合外键同时记下价目、价目版本与类别
  FOREIGN KEY (price_list_id, markup_bps) REFERENCES price_list (id, markup_bps) ON DELETE CASCADE,
  CONSTRAINT price_item_kind_fields CHECK (
    (kind = 'MODEL' AND unit <> 'COUNT' AND fee_type IS NULL
       AND model_endpoint_id IS NOT NULL AND provider IS NOT NULL AND model IS NOT NULL AND data_region IS NOT NULL)
    OR (kind = 'THIRD_PARTY' AND unit = 'COUNT' AND fee_type IS NOT NULL
       AND model_endpoint_id IS NULL AND provider IS NULL AND model IS NULL AND data_region IS NULL)),
  CONSTRAINT price_item_unit_fields CHECK (
    (unit = 'TOKEN' AND input_cost_per_mtok_micros IS NOT NULL AND output_cost_per_mtok_micros IS NOT NULL AND unit_cost_micros IS NULL)
    OR (unit <> 'TOKEN' AND unit_cost_micros IS NOT NULL
        AND input_cost_per_mtok_micros IS NULL AND output_cost_per_mtok_micros IS NULL AND cached_cost_per_mtok_micros IS NULL)),
  -- 商户价 = 原价 ×（1 + 加价率），向上取整到 1 micro；没有原价的那一项也没有商户价
  CONSTRAINT price_item_markup_input CHECK (input_price_per_mtok_micros IS NOT DISTINCT FROM (input_cost_per_mtok_micros * (10000 + markup_bps) + 9999) / 10000),
  CONSTRAINT price_item_markup_output CHECK (output_price_per_mtok_micros IS NOT DISTINCT FROM (output_cost_per_mtok_micros * (10000 + markup_bps) + 9999) / 10000),
  CONSTRAINT price_item_markup_cached CHECK (cached_price_per_mtok_micros IS NOT DISTINCT FROM (cached_cost_per_mtok_micros * (10000 + markup_bps) + 9999) / 10000),
  CONSTRAINT price_item_markup_unit CHECK (unit_price_micros IS NOT DISTINCT FROM (unit_cost_micros * (10000 + markup_bps) + 9999) / 10000)
);
COMMENT ON TABLE price_item IS 'A5 价目：某一版价目表里的一行。模型类按模型列出供应商、数据所在地、原价、商户价；第三方按次费用单列（A5-04、A5-24）';
COMMENT ON COLUMN price_item.code IS '模型类是 model_endpoint.key；第三方费用是费用代码，可带国家后缀（如 sms:my）。同一版里唯一，跨版本用它对比涨跌';

SELECT app_secure_platform_table('price_list', true);
SELECT app_secure_platform_table('price_item', true);
-- 商户看得见已发布的版本（包括已公布、尚未生效的），看不见还在起草的
CREATE POLICY published_only ON price_list AS RESTRICTIVE FOR SELECT TO app_user USING (status = 'PUBLISHED');
CREATE POLICY published_only ON price_item AS RESTRICTIVE FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM price_list l WHERE l.id = price_item.price_list_id AND l.status = 'PUBLISHED'));
CREATE INDEX price_list_effective ON price_list (effective_from DESC, version DESC) WHERE status = 'PUBLISHED';
CREATE INDEX price_item_endpoint ON price_item (model_endpoint_id) WHERE model_endpoint_id IS NOT NULL;

-- 某一时刻按哪一版计价。按调用者的身份执行：商户角色也能用（只看得见已发布的）
CREATE FUNCTION a5_price_list_in_effect(p_at timestamptz) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT l.id FROM price_list l
  WHERE l.status = 'PUBLISHED' AND l.effective_from <= p_at
  ORDER BY l.effective_from DESC, l.version DESC
  LIMIT 1
$$;

-- 价目表：只能以草稿建立；发布时记时间、算有没有涨价；发布后不许改、不许删
CREATE FUNCTION a5_price_list_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_prev uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION '价目表只能以草稿建立，填好价目后再发布';
    END IF;
    NEW.contains_increase := false;
    RETURN NEW;
  END IF;
  IF OLD.status = 'PUBLISHED' THEN
    RAISE EXCEPTION '已发布的价目表（版本 %）不许%：已发生的用量按当时的价目结算，调价请发新版本',
      OLD.version, CASE TG_OP WHEN 'DELETE' THEN '删除' ELSE '修改' END;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF NEW.id <> OLD.id OR NEW.version <> OLD.version THEN
    RAISE EXCEPTION '价目表的编号和版本号不许改';
  END IF;
  NEW.contains_increase := false;
  IF NEW.status = 'PUBLISHED' THEN
    PERFORM a5_require_staff(NEW.published_by, '发布价目表');
    IF NOT EXISTS (SELECT 1 FROM price_item i WHERE i.price_list_id = NEW.id) THEN
      RAISE EXCEPTION '价目表（版本 %）还没有任何价目，不能发布', NEW.version;
    END IF;
    NEW.published_at := now();   -- 取数据库时钟，不接受调用方回填：通知期从真正发布的那一刻起算
    -- 与“这一版生效时正在生效的那一版”逐项比较商户价；同一个 code 有任何一项价格变高就算涨价
    v_prev := a5_price_list_in_effect(NEW.effective_from);
    NEW.contains_increase := v_prev IS NOT NULL AND EXISTS (
      SELECT 1 FROM price_item n JOIN price_item o ON o.price_list_id = v_prev AND o.code = n.code
      WHERE n.price_list_id = NEW.id
        AND (n.input_price_per_mtok_micros > o.input_price_per_mtok_micros
          OR n.output_price_per_mtok_micros > o.output_price_per_mtok_micros
          OR n.cached_price_per_mtok_micros > o.cached_price_per_mtok_micros
          OR n.unit_price_micros > o.unit_price_micros));
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER price_list_guard BEFORE INSERT OR UPDATE OR DELETE ON price_list
  FOR EACH ROW EXECUTE FUNCTION a5_price_list_guard();

-- 价目：所在的价目表发布之后，不许增、改、删
CREATE FUNCTION a5_price_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_list uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.price_list_id ELSE NEW.price_list_id END;
  v_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.price_list_id <> OLD.price_list_id THEN
    RAISE EXCEPTION '价目不能挪到别的价目表';
  END IF;
  SELECT l.status INTO v_status FROM price_list l WHERE l.id = v_list;
  IF v_status = 'PUBLISHED' THEN
    RAISE EXCEPTION '所在的价目表已发布，价目不许增、改、删；调价请发新版本';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER price_item_guard BEFORE INSERT OR UPDATE OR DELETE ON price_item
  FOR EACH ROW EXECUTE FUNCTION a5_price_item_guard();

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('fx_rate', 'PLATFORM', 'A5', true, false, '参考汇率，每日一版，只增不改；商户只读'),
  ('price_list', 'PLATFORM', 'A5', false, false, '价目表的版本；发布后不可改；商户只读已发布的'),
  ('price_item', 'PLATFORM', 'A5', false, false, '价目；发布后不可改；商户只读已发布的');
