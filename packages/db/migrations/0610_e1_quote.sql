-- =====================================================================
-- 0610_e1_quote.sql · E1 报价单与形式发票
-- 模块卡“数据”：quote、quote_line、quote_version、order_lite、terms_template（共用规范 §4 同一行）。
--
--   * quote          一个版本的报价单据（报价单 QT、形式发票 PI、样品单 SP），状态照 packages/core 的 quoteMachine。
--                    “已修订”是终态，所以修改一份已发出的单据 = 新建一行（revision + 1，revises_quote_id 指向旧版本），
--                    同号不同版；旧版本标为已修订（E1-07）。同一份单据同一时刻只有一个买家看得到的版本。
--                    编号连续（E1-05）：首次发送时由数据库按“租户 × 单据类型 × 年份（UTC）”分配，草稿没有编号，
--                    已发出的单据商户删不掉，所以号码不会断。
--                    发送（E1-04）只能由商户里有报价权限的成员本人批准：没有自动化入口，平台、工作流都发不了。
--                    发出之后内容冻结；买家看到的、下载的是同一事务里写下的发出版本 quote_version。
--   * quote_line     行项目：产品、变体或自定义一行，另有运费行（E1-02 样品单“样品费加运费”）。
--                    合计 = round(数量 × 单价) 由生成列算，单据总额 total_minor 由数据库按行累计，都能精确复算。
--                    AI 预填（E1-03）逐项记下取值来源；没有价格依据的单价留空，留空的行发不出去。
--   * quote_version  发出版本：发送那一刻冻结的单据内容（不含买家个人信息）、各语言 PDF、内容哈希、形式发票上收款账户的指纹。
--                    写入后任何角色都不能改；随报价删除。每个已发出的报价恰好一份（提交时核对）。
--   * terms_template 条款模板（E1-10）：质保、违约、争议解决等，商户维护自己的版本；报价里存的是拷贝，改模板不影响已发出的单据。
--   * order_lite     从已接受的报价转成的订单（E1-09、R-004）与订单跟踪（E3-10）：生产中 → 已发货（填运单号）→ 已完成。
--
-- 买家端（E1-06）：买家通过带签名的链接查看。链接里的令牌只存哈希（public_token_hash）；买家端进程在事务里
-- 用 set_config('app.buyer_token', 令牌, true) 交出令牌，策略按 tenant_id = app_tenant_id()、令牌哈希、状态三样限定，
-- 拿不到令牌的人什么也读不到，也列举不了别人的报价。买家只能把报价标为已查看、已接受和留言（策略加触发器限定）；
-- 链接过期（有效期已过）或被作废（版本已修订、令牌被换掉或清空）后不可访问。
-- 询盘（inquiry）与联系人（contact）在 D 域：这里只建列和索引，外键由集成迁移加（见结果里的 deferred_fks）。
-- 产品变体（product_variant）、阶梯价（price_tier）在 B 域，同样只建列。
-- =====================================================================

-- ---------- 0. 买家令牌 ----------
-- 买家端在事务里交出的令牌的 SHA-256；令牌不足 20 个字符（没交、交了空串）时为空，什么也匹配不上
CREATE FUNCTION e_buyer_token_hash() RETURNS bytea LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN length(current_setting('app.buyer_token', true)) >= 20
              THEN sha256(convert_to(current_setting('app.buyer_token', true), 'UTF8')) END
$$;
GRANT EXECUTE ON FUNCTION e_buyer_token_hash() TO app_user, app_public, app_platform;

-- ---------- 1. terms_template ----------
CREATE TABLE terms_template (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('WARRANTY', 'BREACH', 'DISPUTE_RESOLUTION', 'OTHER')),  -- 质保、违约、争议解决、其他
  locale      text NOT NULL CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  title       text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  body        text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 20000),
  is_default  boolean NOT NULL DEFAULT false,                       -- 新建报价时默认带上
  archived_at timestamptz,
  created_by  uuid REFERENCES user_account(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT terms_template_default_not_archived CHECK (NOT (is_default AND archived_at IS NOT NULL))
);
-- 同一种条款、同一种语言只有一个默认版本
CREATE UNIQUE INDEX terms_template_one_default ON terms_template (tenant_id, kind, locale) WHERE is_default;
CREATE TRIGGER terms_template_touch_updated_at BEFORE UPDATE ON terms_template
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE terms_template IS 'E1 条款模板（E1-10）：质保、违约、争议解决等常用条款，商户维护自己的版本（按语言）。报价里存的是条款文字的拷贝，改模板不影响已发出的单据';

SELECT app_secure_tenant_table('terms_template');

-- ---------- 2. quote ----------
CREATE TABLE quote (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  kind               text NOT NULL CHECK (kind IN ('QUOTE', 'PROFORMA', 'SAMPLE')),   -- 报价单、形式发票、样品单（E1-02）
  -- 与 packages/core 的 quoteMachine.states 逐字一致
  status             text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SENT', 'VIEWED', 'ACCEPTED', 'EXPIRED', 'REVISED')),
  number_year        smallint CHECK (number_year BETWEEN 2000 AND 2999),
  number_seq         int CHECK (number_seq >= 1),
  number             text GENERATED ALWAYS AS (
                       CASE kind WHEN 'QUOTE' THEN 'QT' WHEN 'PROFORMA' THEN 'PI' ELSE 'SP' END
                       || '-' || number_year::text || '-'
                       || CASE WHEN number_seq < 10000 THEN lpad(number_seq::text, 4, '0') ELSE number_seq::text END) STORED,
  revision           int NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 999),
  revises_quote_id   uuid,                                          -- 这个版本修订的是哪一版
  inquiry_id         uuid,                                          -- D 域 inquiry (tenant_id, id)，外键集成时加
  contact_id         uuid,                                          -- D 域 contact (tenant_id, id)，外键集成时加
  locale             text NOT NULL DEFAULT 'en' CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),   -- 单据的主语言
  currency           text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  total_minor        bigint NOT NULL DEFAULT 0 CHECK (total_minor >= 0),   -- 各行合计之和，由数据库维护，不能直接写
  incoterm           text CHECK (incoterm IN ('EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS', 'FOB', 'CFR', 'CIF')),
  incoterm_place     text CHECK (length(btrim(incoterm_place)) BETWEEN 1 AND 200),
  payment_terms      text CHECK (length(btrim(payment_terms)) BETWEEN 1 AND 2000),
  lead_time          text CHECK (length(btrim(lead_time)) BETWEEN 1 AND 200),
  valid_until        timestamptz,                                   -- 有效期；过了就由系统标为已过期
  packaging          text CHECK (length(packaging) <= 2000),
  container_loading  text CHECK (length(container_loading) <= 2000),
  notes              text CHECK (length(notes) <= 5000),
  terms              text CHECK (length(terms) <= 50000),           -- 条款文字（从模板拷贝来，可按单改）
  payout_account_id  uuid,                                          -- 形式发票上的收款账户（E1-08）
  prefill_sources    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(prefill_sources) = 'object' AND length(prefill_sources::text) <= 20000),
  public_token_hash  bytea CHECK (octet_length(public_token_hash) = 32),
  approved_by        uuid REFERENCES user_account(id),              -- 批准并发送的成员（E1-04）
  sent_at            timestamptz,
  first_viewed_at    timestamptz,
  last_viewed_at     timestamptz,
  accepted_at        timestamptz,
  expired_at         timestamptz,
  revised_at         timestamptz,
  pii_purge_after    date NOT NULL DEFAULT ((now() AT TIME ZONE 'UTC') + interval '12 months')::date,
  created_by         uuid REFERENCES user_account(id),              -- AI 预填的草稿为空
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, currency, total_minor),                    -- 付款计划用组合外键钉住币种与总额（0620）
  UNIQUE (tenant_id, kind, number_year, number_seq, revision),
  UNIQUE (tenant_id, revises_quote_id),                             -- 每个版本最多被修订一次：版本是一条直线
  FOREIGN KEY (tenant_id, revises_quote_id) REFERENCES quote (tenant_id, id),
  FOREIGN KEY (tenant_id, payout_account_id) REFERENCES payout_account (tenant_id, id),
  CONSTRAINT quote_number_pair CHECK ((number_year IS NULL) = (number_seq IS NULL)),
  CONSTRAINT quote_revision_shape CHECK ((revision = 1) = (revises_quote_id IS NULL) AND (revision = 1 OR number_seq IS NOT NULL)),
  CONSTRAINT quote_issued_shape CHECK (status = 'DRAFT'
                                       OR (number_seq IS NOT NULL AND approved_by IS NOT NULL AND sent_at IS NOT NULL AND valid_until IS NOT NULL)),
  CONSTRAINT quote_viewed_shape CHECK (status <> 'VIEWED' OR first_viewed_at IS NOT NULL),
  CONSTRAINT quote_accepted_shape CHECK ((status = 'ACCEPTED') = (accepted_at IS NOT NULL)),
  CONSTRAINT quote_expired_shape CHECK ((status = 'EXPIRED') = (expired_at IS NOT NULL)),
  CONSTRAINT quote_revised_shape CHECK ((status = 'REVISED') = (revised_at IS NOT NULL)),
  CONSTRAINT quote_incoterm_place_needs_term CHECK (incoterm_place IS NULL OR incoterm IS NOT NULL)
);
-- 同一份单据：买家看得到的版本同时只有一个；进行中的修订草稿同时只有一个；一个令牌只指向一个买家看得到的版本
CREATE UNIQUE INDEX quote_one_visible_version ON quote (tenant_id, kind, number_year, number_seq)
  WHERE status IN ('SENT', 'VIEWED', 'ACCEPTED');
CREATE UNIQUE INDEX quote_one_open_revision ON quote (tenant_id, kind, number_year, number_seq)
  WHERE status = 'DRAFT' AND number_seq IS NOT NULL;
CREATE UNIQUE INDEX quote_token_visible_uq ON quote (tenant_id, public_token_hash)
  WHERE status IN ('SENT', 'VIEWED', 'ACCEPTED');
CREATE INDEX quote_list ON quote (tenant_id, status, updated_at DESC);
CREATE INDEX quote_by_inquiry ON quote (tenant_id, inquiry_id) WHERE inquiry_id IS NOT NULL;
CREATE INDEX quote_by_contact ON quote (tenant_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX quote_expiry_due ON quote (valid_until) WHERE status IN ('SENT', 'VIEWED');
CREATE INDEX quote_purge_due ON quote (pii_purge_after);

COMMENT ON TABLE quote IS 'E1 报价单据的一个版本：报价单 QT、形式发票 PI、样品单 SP。状态照 packages/core 的 quoteMachine；修改已发出的单据=新建下一版、旧版标为已修订（E1-07），同一份单据同时只有一个买家看得到的版本。编号首次发送时由数据库连续分配（E1-05）；发送只能由有报价权限的成员本人批准（E1-04）；发出后内容冻结、商户删不掉。买家凭链接令牌（只存哈希）查看，只能标已查看、已接受和留言（E1-06）。清理依据：pii_purge_after 到期时把买家留言置空，单据本身作为交易记录保留';
COMMENT ON COLUMN quote.status IS 'quoteMachine：DRAFT 草稿 → SENT 已发送 → VIEWED 已查看 → ACCEPTED 已接受 / EXPIRED 已过期 / REVISED 已修订（后三者是终态；“转为订单”是从已接受生成 order_lite 的动作，R-004）。查看、接受只能由买家推动';
COMMENT ON COLUMN quote.number IS '单据编号，例如 QT-2026-0001、PI-2026-0001、SP-2026-0001；由类型、年份、序号推出，各版本同号。序号在首次发送时按“租户 × 类型 × 年份（UTC）”连续分配';
COMMENT ON COLUMN quote.total_minor IS '各行合计（quote_line.amount_minor）之和，最小货币单位；草稿每次变动时由数据库重算，发出后冻结';
COMMENT ON COLUMN quote.public_token_hash IS '买家查看链接里令牌的 SHA-256（令牌本身不存）。新版本沿用上一版的令牌，所以链接永远指向最新版（E1-07）；换一个或清空就作废旧链接';
COMMENT ON COLUMN quote.prefill_sources IS 'E1-03 AI 预填时逐项的取值来源（字段 → 来源：询盘条目、阶梯价、事实、人工），没有依据的字段留空不填';
COMMENT ON COLUMN quote.payout_account_id IS 'E1-08 形式发票上的收款账户：只能选已锁定（冷静期已过、在用）的账户，发送时核对';
COMMENT ON COLUMN quote.pii_purge_after IS '清理依据：到期由保留期任务把买家留言等个人数据置空（单据本身是交易记录，按财务记录的期限保留）。默认 12 个月（§5.5 正常询盘与客户）';
COMMENT ON COLUMN quote.inquiry_id IS 'E1-01 关联的询盘：D 域 inquiry (tenant_id, id)，外键由集成迁移加（ON DELETE SET NULL (inquiry_id)）';
COMMENT ON COLUMN quote.contact_id IS 'E1-01 关联的客户：D 域 contact (tenant_id, id)，外键由集成迁移加（ON DELETE SET NULL (contact_id)）';
COMMENT ON COLUMN quote.valid_until IS '有效期（时刻）；发送时必须晚于现在。过了以后买家看不到、接受不了，由系统标为已过期';

-- 写定后不可改的列、状态流转、发送时的核对与编号分配
CREATE FUNCTION trg_quote_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  is_platform boolean := current_user = 'app_platform';
  is_buyer    boolean := current_user = 'app_public';
  r           record;
  v_lines     int;
  v_unpriced  int;
  v_year      smallint;
  -- 买家能动的列，以及由下面的流转来盖的时间
  buyer_cols  text[] := ARRAY['status', 'last_viewed_at', 'first_viewed_at', 'accepted_at',
                              'updated_at', 'number'];
  -- 已发出的版本里还能变的列：状态与流转时间、买家链接、清理日期、被删除时置空的询盘与联系人、平台抹掉的买家留言
  frozen_skip text[] := ARRAY['status', 'expired_at', 'revised_at', 'public_token_hash', 'pii_purge_after', 'inquiry_id',
                              'contact_id', 'updated_at', 'number'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION '报价只能从草稿开始';
    END IF;
    -- 人在后台建的草稿记下本人；AI 预填的草稿由工作流写入，没有登录用户，创建人为空
    IF current_user = 'app_user' AND NEW.created_by IS NOT NULL AND NEW.created_by IS DISTINCT FROM app_user_id() THEN
      RAISE EXCEPTION '报价的创建人必须是当前登录的成员' USING ERRCODE = '42501';
    END IF;
    -- 后台会话里的人要有“创建报价”的角色（packages/core 的 quote.create：所有者、管理员、业务、财务）
    IF current_user = 'app_user' AND app_user_id() IS NOT NULL THEN
      PERFORM e_require_member(NEW.tenant_id, app_user_id(), ARRAY['quote.create'], '创建报价');
    END IF;
    NEW.number_year := NULL;
    NEW.number_seq := NULL;
    NEW.revision := 1;
    IF NEW.revises_quote_id IS NOT NULL THEN
      SELECT q.kind, q.status, q.number_year, q.number_seq, q.revision, q.public_token_hash INTO r
      FROM quote q WHERE q.tenant_id = NEW.tenant_id AND q.id = NEW.revises_quote_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION '要修订的报价不存在' USING ERRCODE = '23503';
      END IF;
      IF r.status NOT IN ('SENT', 'VIEWED', 'EXPIRED') THEN
        RAISE EXCEPTION '只有已发送、已查看或已过期的报价能出新版本（草稿直接改；已接受、已修订的不能再改）';
      END IF;
      IF r.kind <> NEW.kind THEN
        RAISE EXCEPTION '新版本的单据类型要和上一版一样';
      END IF;
      NEW.number_year := r.number_year;
      NEW.number_seq := r.number_seq;
      NEW.revision := r.revision + 1;
      NEW.public_token_hash := r.public_token_hash;   -- 同一个链接，指向最新版
    END IF;
    NEW.approved_by := NULL;
    NEW.sent_at := NULL;
    NEW.first_viewed_at := NULL;
    NEW.last_viewed_at := NULL;
    NEW.accepted_at := NULL;
    NEW.expired_at := NULL;
    NEW.revised_at := NULL;
    NEW.total_minor := 0;
    NEW.created_at := now();
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.kind, NEW.revision, NEW.revises_quote_id, NEW.created_by, NEW.created_at, NEW.number_year, NEW.number_seq)
     IS DISTINCT FROM
     ROW(OLD.tenant_id, OLD.kind, OLD.revision, OLD.revises_quote_id, OLD.created_by, OLD.created_at, OLD.number_year, OLD.number_seq) THEN
    RAISE EXCEPTION '报价的租户、类型、版本、修订关系、创建人、编号不可改（编号由数据库在首次发送时分配）';
  END IF;

  -- ---- 买家：已发送 → 已查看、已接受；已查看 → 已接受；留言。其余一律不许动 ----
  IF is_buyer THEN
    IF (to_jsonb(NEW) - buyer_cols) IS DISTINCT FROM (to_jsonb(OLD) - buyer_cols) THEN
      RAISE EXCEPTION '买家只能查看、接受报价和留言' USING ERRCODE = '42501';
    END IF;
    NEW.first_viewed_at := OLD.first_viewed_at;
    NEW.accepted_at := OLD.accepted_at;
    NEW.last_viewed_at := now();
    -- 买家对已发送的报价有任何动作，都至少算“已查看”
    IF OLD.status = 'SENT' AND NEW.status = 'SENT' THEN
      NEW.status := 'VIEWED';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF NOT ((OLD.status = 'SENT' AND NEW.status IN ('VIEWED', 'ACCEPTED')) OR (OLD.status = 'VIEWED' AND NEW.status = 'ACCEPTED')) THEN
        RAISE EXCEPTION '买家只能把报价标为已查看或已接受' USING ERRCODE = '42501';
      END IF;
      NEW.first_viewed_at := coalesce(OLD.first_viewed_at, now());
      IF NEW.status = 'ACCEPTED' THEN
        IF now() >= OLD.valid_until THEN
          RAISE EXCEPTION '报价已过有效期，不能再接受';
        END IF;
        NEW.accepted_at := now();
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- ---- 商户与平台 ----
  -- 买家留下的痕迹只能由买家写；平台只能按保留期把买家留言置空
  IF ROW(NEW.first_viewed_at, NEW.last_viewed_at, NEW.accepted_at)
     IS DISTINCT FROM ROW(OLD.first_viewed_at, OLD.last_viewed_at, OLD.accepted_at) THEN
    RAISE EXCEPTION '买家的查看与接受只能由买家写' USING ERRCODE = '42501';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('VIEWED', 'ACCEPTED') THEN
    RAISE EXCEPTION '已查看、已接受只能由买家推动' USING ERRCODE = '42501';
  END IF;

  IF OLD.status <> 'DRAFT' THEN
    NEW.total_minor := OLD.total_minor;
    IF (to_jsonb(NEW) - frozen_skip) IS DISTINCT FROM (to_jsonb(OLD) - frozen_skip) THEN
      RAISE EXCEPTION '已发出的报价内容不可改：要改就出一个新版本（E1-07）';
    END IF;
    IF (NEW.inquiry_id IS DISTINCT FROM OLD.inquiry_id AND NEW.inquiry_id IS NOT NULL)
       OR (NEW.contact_id IS DISTINCT FROM OLD.contact_id AND NEW.contact_id IS NOT NULL) THEN
      RAISE EXCEPTION '已发出的报价不能改挂到别的询盘或联系人';
    END IF;
  ELSE
    -- 草稿：总额永远等于各行合计
    SELECT coalesce(sum(l.amount_minor), 0) INTO NEW.total_minor
    FROM quote_line l WHERE l.tenant_id = NEW.tenant_id AND l.quote_id = NEW.id;
    IF NEW.status = 'DRAFT' THEN
      NEW.approved_by := NULL;   -- 批准人只在发送那一刻写
    END IF;
  END IF;

  NEW.sent_at := OLD.sent_at;
  NEW.expired_at := OLD.expired_at;
  NEW.revised_at := OLD.revised_at;
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  IF OLD.status = 'DRAFT' AND NEW.status = 'SENT' THEN
    -- E1-04：发送前必须由有报价权限的成员本人确认；没有自动化选项
    IF is_platform THEN
      RAISE EXCEPTION '报价只能由商户里有报价权限的成员批准并发送' USING ERRCODE = '42501';
    END IF;
    PERFORM e_require_member(NEW.tenant_id, NEW.approved_by, ARRAY['quote.send'], '批准并发送报价');
    SELECT count(*), count(*) FILTER (WHERE l.unit_price_minor IS NULL) INTO v_lines, v_unpriced
    FROM quote_line l WHERE l.tenant_id = NEW.tenant_id AND l.quote_id = NEW.id;
    IF v_lines = 0 THEN
      RAISE EXCEPTION '报价至少要有一行才能发送';
    END IF;
    IF v_unpriced > 0 THEN
      RAISE EXCEPTION '还有 % 行没有单价：没有价格依据的要由人填上才能发送（E1-03）', v_unpriced;
    END IF;
    IF NEW.valid_until IS NULL OR NEW.valid_until <= now() THEN
      RAISE EXCEPTION '发送前要设有效期，并且要晚于现在';
    END IF;
    IF NEW.payout_account_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM payout_account p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.payout_account_id AND p.status = 'ACTIVE') THEN
      RAISE EXCEPTION '形式发票上的收款账户只能选已锁定（冷静期已过、在用）的账户（E1-08）';
    END IF;
    IF NEW.revises_quote_id IS NOT NULL THEN
      SELECT q.status, q.public_token_hash INTO r FROM quote q WHERE q.tenant_id = NEW.tenant_id AND q.id = NEW.revises_quote_id;
      IF r.status NOT IN ('REVISED', 'EXPIRED') THEN
        RAISE EXCEPTION '新版本发出之前，要先把上一版标为已修订';
      END IF;
      NEW.public_token_hash := coalesce(r.public_token_hash, NEW.public_token_hash);
    ELSE
      -- 首次发送：分配连续编号。同一租户、类型、年份的分配排队进行，号码不重、不跳
      v_year := extract(year FROM now() AT TIME ZONE 'UTC')::smallint;
      PERFORM pg_advisory_xact_lock(hashtextextended('e1.quote_number:' || NEW.tenant_id::text || ':' || NEW.kind || ':' || v_year::text, 0));
      SELECT coalesce(max(q.number_seq), 0) + 1 INTO NEW.number_seq
      FROM quote q WHERE q.tenant_id = NEW.tenant_id AND q.kind = NEW.kind AND q.number_year = v_year;
      NEW.number_year := v_year;
    END IF;
    IF NEW.public_token_hash IS NULL THEN
      RAISE EXCEPTION '发送前要生成买家查看链接（库里存令牌的哈希）';
    END IF;
    NEW.sent_at := now();
  ELSIF OLD.status IN ('SENT', 'VIEWED') AND NEW.status = 'REVISED' THEN
    -- 修订由有“创建报价”权限的成员本人做（quoteMachine：human、quote.create）
    IF is_platform THEN
      RAISE EXCEPTION '修订报价要由商户成员本人操作' USING ERRCODE = '42501';
    END IF;
    PERFORM e_require_member(NEW.tenant_id, app_user_id(), ARRAY['quote.create'], '修订报价');
    IF NOT EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = NEW.tenant_id AND q.revises_quote_id = NEW.id) THEN
      RAISE EXCEPTION '标为已修订之前要先建好新版本（E1-07）';
    END IF;
    NEW.revised_at := now();
  ELSIF OLD.status IN ('SENT', 'VIEWED') AND NEW.status = 'EXPIRED' THEN
    -- 由系统按有效期推动：没到点不能标
    IF now() < OLD.valid_until THEN
      RAISE EXCEPTION '还没到有效期（%），不能标为已过期', OLD.valid_until;
    END IF;
    NEW.expired_at := now();
  ELSE
    RAISE EXCEPTION '报价不允许从 % 变成 %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER quote_guard BEFORE INSERT OR UPDATE ON quote
  FOR EACH ROW EXECUTE FUNCTION trg_quote_guard();
CREATE TRIGGER quote_touch_updated_at BEFORE UPDATE ON quote
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 已发出的单据商户删不掉（号码因此不会断）；平台的保留期任务与租户删除的级联不受此限
CREATE FUNCTION trg_quote_delete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'DRAFT' AND current_user = 'app_user' THEN
    RAISE EXCEPTION '已发出的报价不能删除：它是发给买家的单据（要改就出新版本）';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER quote_delete_guard BEFORE DELETE ON quote
  FOR EACH ROW EXECUTE FUNCTION trg_quote_delete_guard();

SELECT app_secure_tenant_table('quote');

-- 买家端：凭令牌读到“已发送之后”且仍有效的版本（已接受的一直看得到，好去付款）；只能标已查看、已接受和留言
CREATE POLICY buyer_read ON quote FOR SELECT TO app_public
  USING (tenant_id = app_tenant_id() AND public_token_hash = e_buyer_token_hash()
         AND (status = 'ACCEPTED' OR (status IN ('SENT', 'VIEWED') AND valid_until > now())));
CREATE POLICY buyer_respond ON quote FOR UPDATE TO app_public
  USING (tenant_id = app_tenant_id() AND public_token_hash = e_buyer_token_hash()
         AND (status = 'ACCEPTED' OR (status IN ('SENT', 'VIEWED') AND valid_until > now())))
  WITH CHECK (tenant_id = app_tenant_id() AND public_token_hash = e_buyer_token_hash() AND status IN ('VIEWED', 'ACCEPTED'));
GRANT SELECT (id, tenant_id, kind, number, revision, status, locale, currency, total_minor, valid_until, sent_at,
              first_viewed_at, last_viewed_at, accepted_at)
  ON quote TO app_public;
GRANT UPDATE (status, last_viewed_at) ON quote TO app_public;

-- ---------- 3. quote_line ----------
CREATE TABLE quote_line (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  quote_id         uuid NOT NULL,
  position         smallint NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 199),
  kind             text NOT NULL DEFAULT 'ITEM' CHECK (kind IN ('ITEM', 'SHIPPING')),   -- 货品（产品、变体或自定义）；运费
  product_id       uuid,                                              -- 为空即自定义行
  variant_id       uuid,                                              -- B 域 product_variant，外键集成时加
  description      text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 2000),  -- 单据上显示的品名与规格
  quantity         numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit             text CHECK (length(btrim(unit)) BETWEEN 1 AND 30),                    -- pcs、sets、cartons……
  unit_price_minor bigint CHECK (unit_price_minor >= 0),                                 -- 没有价格依据时留空（E1-03）
  amount_minor     bigint GENERATED ALWAYS AS (round(quantity * unit_price_minor)::bigint) STORED,  -- 合计 = 数量 × 单价，四舍五入到最小货币单位
  price_source     text CHECK (price_source IN ('PRICE_TIER', 'MANUAL')),
  price_tier_id    uuid,                                              -- B 域 price_tier，外键集成时加
  source_refs      jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(source_refs) = 'object' AND length(source_refs::text) <= 4000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, quote_id) REFERENCES quote (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id) ON DELETE SET NULL (product_id),
  CONSTRAINT quote_line_price_source CHECK ((unit_price_minor IS NULL) = (price_source IS NULL)),
  CONSTRAINT quote_line_shipping_no_product CHECK (kind <> 'SHIPPING' OR (product_id IS NULL AND variant_id IS NULL))
);
CREATE INDEX quote_line_by_quote ON quote_line (tenant_id, quote_id, position);
CREATE INDEX quote_line_by_product ON quote_line (tenant_id, product_id) WHERE product_id IS NOT NULL;
CREATE INDEX quote_line_by_variant ON quote_line (tenant_id, variant_id) WHERE variant_id IS NOT NULL;
CREATE INDEX quote_line_by_price_tier ON quote_line (tenant_id, price_tier_id) WHERE price_tier_id IS NOT NULL;
CREATE TRIGGER quote_line_touch_updated_at BEFORE UPDATE ON quote_line
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE quote_line IS 'E1 报价的行项目（E1-01）：产品、变体或自定义一行，另有运费行（E1-02 样品单）。合计由生成列按 round(数量 × 单价) 算；只有草稿能改，发出后冻结（被引用的产品、变体、价格档删除时引用置空，文字与价格照旧）';
COMMENT ON COLUMN quote_line.amount_minor IS '合计 = round(quantity × unit_price_minor)，最小货币单位，四舍五入（离零取整，与 packages/core 的 mulDiv half_up 一致）；单价为空时为空';
COMMENT ON COLUMN quote_line.price_source IS 'E1-03 单价的依据：PRICE_TIER 取自阶梯价（要记下 price_tier_id）；MANUAL 人工填。AI 不编价格：没有依据就留空';
COMMENT ON COLUMN quote_line.source_refs IS 'E1-03 AI 预填时这一行各项的取值来源（品名 → 询盘条目或产品文案、数量 → 询盘条目、单价 → 阶梯价……）';
COMMENT ON COLUMN quote_line.variant_id IS 'B 域 product_variant：外键由集成迁移加，(tenant_id, product_id, variant_id) → product_variant (tenant_id, product_id, id)，ON DELETE SET NULL (variant_id)';
COMMENT ON COLUMN quote_line.price_tier_id IS 'B 域 price_tier：外键由集成迁移加，ON DELETE SET NULL (price_tier_id)';

CREATE FUNCTION trg_quote_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- 删报价时的级联、平台的保留期任务不受此限
    IF current_user = 'app_user' THEN
      SELECT q.status INTO v_status FROM quote q WHERE q.tenant_id = OLD.tenant_id AND q.id = OLD.quote_id;
      IF v_status IS NOT NULL AND v_status <> 'DRAFT' THEN
        RAISE EXCEPTION '已发出的报价的行项目不能删：要改就出新版本（E1-07）';
      END IF;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- 被引用的产品、变体、价格档删除时外键把引用置空：只是置空引用的更新照常放行
    IF ROW(NEW.tenant_id, NEW.quote_id, NEW.position, NEW.kind, NEW.description, NEW.quantity, NEW.unit,
           NEW.unit_price_minor, NEW.price_source, NEW.source_refs, NEW.created_at)
       IS NOT DISTINCT FROM
       ROW(OLD.tenant_id, OLD.quote_id, OLD.position, OLD.kind, OLD.description, OLD.quantity, OLD.unit,
           OLD.unit_price_minor, OLD.price_source, OLD.source_refs, OLD.created_at)
       AND (NEW.product_id IS NOT DISTINCT FROM OLD.product_id OR NEW.product_id IS NULL)
       AND (NEW.variant_id IS NOT DISTINCT FROM OLD.variant_id OR NEW.variant_id IS NULL)
       AND (NEW.price_tier_id IS NOT DISTINCT FROM OLD.price_tier_id OR NEW.price_tier_id IS NULL) THEN
      RETURN NEW;
    END IF;
    IF ROW(NEW.tenant_id, NEW.quote_id, NEW.created_at) IS DISTINCT FROM ROW(OLD.tenant_id, OLD.quote_id, OLD.created_at) THEN
      RAISE EXCEPTION '行项目不能挪到别的报价';
    END IF;
  END IF;

  SELECT q.status INTO v_status FROM quote q WHERE q.tenant_id = NEW.tenant_id AND q.id = NEW.quote_id;
  IF v_status IS NOT NULL AND v_status <> 'DRAFT' THEN
    RAISE EXCEPTION '只有草稿能改行项目：已发出的报价要出新版本（E1-07）';
  END IF;
  -- 只在草稿里核对的规则（以后被引用的东西删除、引用置空时不再核对）
  IF NEW.variant_id IS NOT NULL AND NEW.product_id IS NULL THEN
    RAISE EXCEPTION '指定了变体就要同时指定它所属的产品' USING ERRCODE = '23514';
  END IF;
  IF NEW.price_source = 'PRICE_TIER' AND NEW.price_tier_id IS NULL THEN
    RAISE EXCEPTION '取自阶梯价的单价要记下是哪一档（E1-03）' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER quote_line_guard BEFORE INSERT OR UPDATE OR DELETE ON quote_line
  FOR EACH ROW EXECUTE FUNCTION trg_quote_line_guard();

-- 行项目变了，让草稿重算总额（报价的守卫在每次更新草稿时按各行合计重写 total_minor）
CREATE FUNCTION trg_quote_line_total() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE quote SET updated_at = now() WHERE tenant_id = NEW.tenant_id AND id = NEW.quote_id AND status = 'DRAFT';
  END IF;
  IF TG_OP = 'DELETE' THEN
    UPDATE quote SET updated_at = now() WHERE tenant_id = OLD.tenant_id AND id = OLD.quote_id AND status = 'DRAFT';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER quote_line_total AFTER INSERT OR DELETE OR UPDATE OF quantity, unit_price_minor ON quote_line
  FOR EACH ROW EXECUTE FUNCTION trg_quote_line_total();

SELECT app_secure_tenant_table('quote_line');

-- ---------- 4. quote_version：发出版本 ----------
CREATE TABLE quote_version (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  quote_id           uuid NOT NULL,
  kind               text NOT NULL,                                  -- 以下几列由数据库从报价拷贝，应用传什么都不算
  number             text NOT NULL,
  revision           int NOT NULL,
  currency           text NOT NULL,
  total_minor        bigint NOT NULL CHECK (total_minor >= 0),
  approved_by        uuid NOT NULL REFERENCES user_account(id),
  payout_account_id  uuid,
  payout_fingerprint bytea CHECK (octet_length(payout_fingerprint) = 32),   -- 发出时收款账户的指纹（E1-08 买家扫码核对）
  document           jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object' AND length(document::text) <= 200000),
  content_sha256     bytea NOT NULL CHECK (octet_length(content_sha256) = 32),    -- document 的 SHA-256，由数据库算
  pdf_files          jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(pdf_files) = 'object' AND length(pdf_files::text) <= 8000),
  issued_at          timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),             -- 只会在补登 PDF 时变一次
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, quote_id),                                      -- 每个已发出的报价恰好一份发出版本
  FOREIGN KEY (tenant_id, quote_id) REFERENCES quote (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, payout_account_id) REFERENCES payout_account (tenant_id, id),
  CONSTRAINT quote_version_payout_pair CHECK ((payout_account_id IS NULL) = (payout_fingerprint IS NULL))
);

COMMENT ON TABLE quote_version IS 'E1 报价的发出版本（E1-05、E1-07）：发送那一刻冻结的单据内容、各语言 PDF、内容哈希、收款账户指纹。买家查看、下载、扫码核对都以它为准；与报价同一事务写下（提交时核对），写入后任何角色都不能改，只有 PDF 由平台渲染后补登一次；随报价删除，所以不登记为只增不改';
COMMENT ON COLUMN quote_version.document IS '冻结的单据内容：商户法定名称与品牌、行项目、贸易术语、付款条款、交期、条款、总额、收款账户的脱敏信息（户名、开户行、尾号）。不放买家的个人信息（只在 PDF 里），不放完整账号';
COMMENT ON COLUMN quote_version.content_sha256 IS 'document 的 SHA-256（document::text 按 UTF-8 编码），由数据库计算；验证二维码与平台核对页据此判断单据是否被改过';
COMMENT ON COLUMN quote_version.pdf_files IS 'PII：E1-05 各语言的 PDF：语言 → {storage_key, sha256}。PDF 上要印发送时才分配的编号，所以可以先空着，由平台的渲染流程生成后补登一次，登记后不能改。PDF 里有买家的姓名与联系方式和完整收款账户，存私有桶，按报价的 pii_purge_after 由保留期任务处理';

CREATE FUNCTION trg_quote_version_fill() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  SELECT q.status, q.kind, q.number, q.revision, q.currency, q.total_minor, q.approved_by, q.payout_account_id INTO r
  FROM quote q WHERE q.tenant_id = NEW.tenant_id AND q.id = NEW.quote_id;
  IF NOT FOUND THEN
    RETURN NEW;  -- 外键会报
  END IF;
  IF r.status = 'DRAFT' THEN
    RAISE EXCEPTION '草稿还没有发出版本：先批准并发送';
  END IF;
  NEW.kind := r.kind;
  NEW.number := r.number;
  NEW.revision := r.revision;
  NEW.currency := r.currency;
  NEW.total_minor := r.total_minor;
  NEW.approved_by := r.approved_by;
  NEW.payout_account_id := r.payout_account_id;
  NEW.payout_fingerprint := NULL;
  IF r.payout_account_id IS NOT NULL THEN
    SELECT p.fingerprint INTO NEW.payout_fingerprint FROM payout_account p WHERE p.tenant_id = NEW.tenant_id AND p.id = r.payout_account_id;
  END IF;
  NEW.content_sha256 := sha256(convert_to(NEW.document::text, 'UTF8'));
  NEW.issued_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER quote_version_fill BEFORE INSERT ON quote_version
  FOR EACH ROW EXECUTE FUNCTION trg_quote_version_fill();

-- 写入后不可改；唯一的例外：PDF 要用到发送时才分配的编号，由平台的渲染流程生成后补登一次（之前是空对象）
CREATE FUNCTION trg_quote_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'pdf_files') IS DISTINCT FROM (to_jsonb(OLD) - 'pdf_files') THEN
    RAISE EXCEPTION '发出版本写入后任何角色都不能改（只有 PDF 可以在生成后补登一次）';
  END IF;
  IF NEW.pdf_files IS DISTINCT FROM OLD.pdf_files THEN
    IF current_user <> 'app_platform' THEN
      RAISE EXCEPTION 'PDF 只能由平台的渲染流程补登' USING ERRCODE = '42501';
    END IF;
    IF OLD.pdf_files <> '{}'::jsonb OR NEW.pdf_files = '{}'::jsonb THEN
      RAISE EXCEPTION 'PDF 只能补登一次，登记后不能改';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER quote_version_guard BEFORE UPDATE ON quote_version
  FOR EACH ROW EXECUTE FUNCTION trg_quote_version_guard();
-- 同一时机的触发器按名字顺序执行：守卫（guard）先于盖时间（touch），应用自己改 updated_at 会被守卫拦下
CREATE TRIGGER quote_version_touch_updated_at BEFORE UPDATE ON quote_version
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 发出的报价必须在同一个事务里写下发出版本：提交时核对（核对在本事务的租户上下文里读发出版本，
-- 一个事务只服务一个租户，这正是数据访问层的用法）
CREATE FUNCTION trg_quote_issued_has_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM quote_version v WHERE v.tenant_id = NEW.tenant_id AND v.quote_id = NEW.id) THEN
    RAISE EXCEPTION '报价 % 发出时要在同一个事务里写下发出版本（quote_version）', NEW.id USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER quote_issued_has_version AFTER UPDATE OF status ON quote
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.status = 'DRAFT' AND NEW.status <> 'DRAFT')
  EXECUTE FUNCTION trg_quote_issued_has_version();

SELECT app_secure_tenant_table('quote_version', 'SELECT, INSERT');
-- 买家端：读得到它能看到的报价的发出版本（渲染查看页、下载 PDF）
CREATE POLICY buyer_read ON quote_version FOR SELECT TO app_public
  USING (tenant_id = app_tenant_id()
         AND EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = quote_version.tenant_id AND q.id = quote_version.quote_id));
GRANT SELECT (id, tenant_id, quote_id, kind, number, revision, currency, total_minor, document, content_sha256, pdf_files, issued_at)
  ON quote_version TO app_public;

-- ---------- 5. order_lite ----------
CREATE TABLE order_lite (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  quote_id        uuid NOT NULL,                                     -- 由哪一版已接受的报价转来
  status          text NOT NULL DEFAULT 'IN_PRODUCTION' CHECK (status IN ('IN_PRODUCTION', 'SHIPPED', 'COMPLETED', 'CANCELLED')),
  carrier         text CHECK (length(btrim(carrier)) BETWEEN 1 AND 100),
  tracking_number text CHECK (tracking_number ~ '^[A-Za-z0-9][A-Za-z0-9 ._/-]{2,63}$'),   -- 运单号（E3-10）
  shipped_at      timestamptz,
  completed_at    timestamptz,
  cancelled_at    timestamptz,
  cancel_reason   text CHECK (length(btrim(cancel_reason)) BETWEEN 1 AND 1000),
  created_by      uuid REFERENCES user_account(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, quote_id),                                      -- 一份报价只转一次订单
  FOREIGN KEY (tenant_id, quote_id) REFERENCES quote (tenant_id, id),
  CONSTRAINT order_lite_shipped_shape CHECK ((status IN ('SHIPPED', 'COMPLETED')) = (shipped_at IS NOT NULL)
                                             AND (shipped_at IS NULL OR tracking_number IS NOT NULL)),
  CONSTRAINT order_lite_completed_shape CHECK ((status = 'COMPLETED') = (completed_at IS NOT NULL)),
  CONSTRAINT order_lite_cancelled_shape CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL)
                                               AND (status <> 'CANCELLED' OR cancel_reason IS NOT NULL))
);
CREATE INDEX order_lite_list ON order_lite (tenant_id, status, updated_at DESC);

COMMENT ON TABLE order_lite IS 'E1 轻量订单：从已接受的报价“转为订单”（E1-09、R-004），订单跟踪（E3-10）：IN_PRODUCTION 生产中 → SHIPPED 已发货（必须填运单号）→ COMPLETED 已完成；生产中可取消（要写原因）。发货前提醒尾款由工作流按付款计划做';
COMMENT ON COLUMN order_lite.status IS 'IN_PRODUCTION 生产中 → SHIPPED 已发货 → COMPLETED 已完成；IN_PRODUCTION → CANCELLED 已取消。与 packages/core 的状态机无对应';

CREATE FUNCTION trg_order_lite_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT q.status INTO v_status FROM quote q WHERE q.tenant_id = NEW.tenant_id AND q.id = NEW.quote_id;
    IF v_status IS DISTINCT FROM 'ACCEPTED' THEN
      RAISE EXCEPTION '只有已接受的报价能转为订单（R-004）';
    END IF;
    IF NEW.status <> 'IN_PRODUCTION' THEN
      RAISE EXCEPTION '订单从“生产中”开始';
    END IF;
    IF current_user = 'app_user' AND NEW.created_by IS NOT NULL AND NEW.created_by IS DISTINCT FROM app_user_id() THEN
      RAISE EXCEPTION '订单的创建人必须是当前登录的成员' USING ERRCODE = '42501';
    END IF;
    NEW.shipped_at := NULL;
    NEW.completed_at := NULL;
    NEW.cancelled_at := NULL;
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.quote_id, NEW.created_by, NEW.created_at) IS DISTINCT FROM ROW(OLD.tenant_id, OLD.quote_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '订单对应的报价、创建人不可改';
  END IF;
  IF OLD.status IN ('COMPLETED', 'CANCELLED') THEN
    RAISE EXCEPTION '已完成或已取消的订单不能再改';
  END IF;
  NEW.shipped_at := OLD.shipped_at;
  NEW.completed_at := OLD.completed_at;
  NEW.cancelled_at := OLD.cancelled_at;
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'IN_PRODUCTION' AND NEW.status = 'SHIPPED' THEN
    NEW.shipped_at := now();
  ELSIF OLD.status = 'SHIPPED' AND NEW.status = 'COMPLETED' THEN
    NEW.completed_at := now();
  ELSIF OLD.status = 'IN_PRODUCTION' AND NEW.status = 'CANCELLED' THEN
    NEW.cancelled_at := now();
  ELSE
    RAISE EXCEPTION '订单不允许从 % 变成 %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_lite_guard BEFORE INSERT OR UPDATE ON order_lite
  FOR EACH ROW EXECUTE FUNCTION trg_order_lite_guard();
CREATE TRIGGER order_lite_touch_updated_at BEFORE UPDATE ON order_lite
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

SELECT app_secure_tenant_table('order_lite', 'SELECT, INSERT, UPDATE');

-- ---------- 6. 登记 ----------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('terms_template', 'TENANT', 'E1', false, false, '条款模板，商户维护；报价里存拷贝'),
  ('quote', 'TENANT', 'E1', false, true, '报价单据的一个版本（quoteMachine）；发出后冻结、商户删不掉。买家端凭令牌哈希按列读、只能标已查看与已接受和留言（策略加触发器）'),
  ('quote_line', 'TENANT', 'E1', false, false, '行项目：合计由生成列精确复算；只有草稿能改'),
  ('quote_version', 'TENANT', 'E1', false, true, '发出版本：写入后任何角色不能改；随报价删除。买家端凭报价的令牌按列读'),
  ('order_lite', 'TENANT', 'E1', false, false, '从已接受的报价转成的订单与跟踪；商户不能删');


-- ---------- R-123：quote 的 (tenant_id, id, payout_account_id) 唯一约束（payment_request 三列外键的目标） ----------
ALTER TABLE quote ADD CONSTRAINT quote_tenant_id_id_payout_account_id_key UNIQUE (tenant_id, id, payout_account_id);


-- ---------- R-128：报价留言独立成表（TENANT，E1；买家端可写） ----------
CREATE TABLE quote_comment (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  quote_id    uuid NOT NULL,
  body        text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, quote_id) REFERENCES quote (tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE quote_comment ENABLE ROW LEVEL SECURITY;
ALTER TABLE quote_comment FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_all ON quote_comment TO app_platform USING (true) WITH CHECK (true);
CREATE POLICY tenant_rows ON quote_comment TO app_user USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
CREATE POLICY buyer_insert ON quote_comment FOR INSERT TO app_public WITH CHECK (tenant_id = app_tenant_id());
CREATE POLICY buyer_read ON quote_comment FOR SELECT TO app_public USING (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, DELETE ON quote_comment TO app_platform;
GRANT SELECT, INSERT ON quote_comment TO app_user;
REVOKE ALL ON quote_comment FROM app_public;
GRANT SELECT ON quote_comment TO app_public;
GRANT INSERT (tenant_id, quote_id, body) ON quote_comment TO app_public;
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('quote_comment', 'TENANT', 'E1', false, true, 'R-128 报价留言：买家按列插入 tenant_id/quote_id/body，不能改不能删');
COMMENT ON TABLE quote_comment IS 'E1 报价查看页的买家留言（R-128）：从 quote 拆出来，买家只能插入；平台只能按保留期删除、不能改写';
REVOKE UPDATE ON quote_comment FROM app_platform;
