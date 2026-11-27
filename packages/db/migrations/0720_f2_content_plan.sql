-- =====================================================================
-- 0720_f2_content_plan.sql · F2 内容计划
-- 模块卡“数据”：content_plan、social_post（计划状态）；共用规范 §4“新增 content_plan、social_post”。
-- 功能点：F2-01 输入、F2-02 四周日历、F2-03 多样性规则、F2-04 单条帖子的构成、F2-05 按平台改写、F2-06 链接策略、
--         F2-07 发布时间、F2-08 商户设定、F2-09 素材缺口；F3-10 每周预告、F3-16 新商户的默认设置（存在设定表里）。
--
--   * content_plan_setting  商户设定（F2-08）：重点产品、不想谈的话题、不发帖的日期；各平台每周条数的调整（F2-02 商户可调）；
--                           开通时选的“前 10 条要确认”还是“一开通就全自动”（F3-16）。每个租户一行。
--                           必用词与禁用词沿用 B3 的品牌语气（brand_voice，“社媒按它写”），这里不另存一份。
--   * content_plan          每周滚动生成的四周计划（F2-02）：一周一份，同一周不会生成两份（重试落到同一行）。
--                           记下生成时的输入快照（F2-01）与每周一预告的发送时间（F3-10）。由平台角色（计划工作流）写，商户只读。
--   * social_post           一条帖子 = 一个平台账号上的一条（F2-05 按平台分别改写，不是一稿多发）。
--                           构成（F2-04）：平台、类型、主题、关联产品、文案、话题标签、链接、发布时间；素材在 social_post_media；
--                           引用的事实记在 B2 的 fact_usage（consumer_type = SOCIAL_POST，B2 已备好 social_post_id 生成列）。
--                           · 状态取 packages/core 的 postMachine，取值逐字一致；流转在本文件的守卫里按 postMachine 核对：
--                             成员本人只能“确认排期”（闸门通过 → 已排期）和“取消”，其余流转只能由程序推动。
--                           · 内容每改一次，content_revision 加一（由数据库算）；闸门结果按版本记，过了闸门以后内容冻结——
--                             postMachine 没有退回“已生成”的流转，所以“改”（F3-10）就是取消这一条、另建一条替代它（replaces_post_id）。
--                           · F2-06：X 与 Instagram 的帖子不带链接（决策 51）。
--                           · 闸门、授权、确认、发布的硬规则在 0730（F3）。
--   * social_post_media     帖子的素材，按顺序（多图帖逐页）。来自渲染或生成式视频的，用组合外键锁定“素材就是那个任务的产出”；
--                           过了闸门后素材冻结；素材一变，帖子的内容版本加一。
--   * shot_list_item        素材缺口（F2-09）：计划需要但素材库没有的图，列成拍摄清单发给商户，附拍摄指引。
--   另外：账号断开时取消它的全部待发帖子（F1-06），触发器挂在 social_account 上。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. content_plan_setting：商户设定
-- ---------------------------------------------------------------------
-- 各平台每周条数：键是平台，值是 0 到 21 的整数（每天最多 3 条，防误填）
CREATE FUNCTION f_weekly_frequency_ok(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN jsonb_typeof(v) IS DISTINCT FROM 'object' THEN false
    ELSE NOT EXISTS (
      SELECT 1 FROM jsonb_each(v) AS e
      WHERE e.key NOT IN ('FACEBOOK', 'INSTAGRAM', 'LINKEDIN', 'PINTEREST', 'YOUTUBE', 'TIKTOK', 'X', 'THREADS')
         OR CASE WHEN jsonb_typeof(e.value) <> 'number' THEN true
                 ELSE (e.value)::numeric <> trunc((e.value)::numeric) OR (e.value)::numeric < 0 OR (e.value)::numeric > 21 END)
  END
$$;
COMMENT ON FUNCTION f_weekly_frequency_ok(jsonb) IS 'F2-02 各平台每周条数的写法：{"FACEBOOK":3,"PINTEREST":5}，键是平台、值是 0 到 21 的整数';

CREATE TABLE content_plan_setting (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL UNIQUE REFERENCES tenant(id) ON DELETE CASCADE,
  weekly_frequency      jsonb NOT NULL DEFAULT '{}' CHECK (f_weekly_frequency_ok(weekly_frequency)),   -- F2-02 商户调整过的平台；没写的按默认频率
  focus_product_ids     uuid[] NOT NULL DEFAULT '{}' CHECK (array_position(focus_product_ids, NULL) IS NULL AND cardinality(focus_product_ids) <= 50),  -- F2-08 重点产品
  avoid_topics          text[] NOT NULL DEFAULT '{}' CHECK (array_position(avoid_topics, NULL) IS NULL AND cardinality(avoid_topics) <= 100),       -- F2-08 不想谈的话题
  blackout_dates        date[] NOT NULL DEFAULT '{}' CHECK (array_position(blackout_dates, NULL) IS NULL AND cardinality(blackout_dates) <= 366),   -- F2-08 不发帖的日期（闸门六）
  -- F3-16（决策 52）：10 = 前 10 条要确认、之后自动（向导默认）；0 = 一开通就全自动。“每条都确认”是 H6 自主度里 social.post 调到 L1
  initial_confirm_count int NOT NULL DEFAULT 10 CHECK (initial_confirm_count IN (0, 10)),
  updated_by            uuid REFERENCES user_account(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
COMMENT ON TABLE content_plan_setting IS 'F2 内容计划的商户设定（F2-08、F2-02、F3-16）：重点产品、不想谈的话题、不发帖的日期、各平台每周条数、开通时的确认方式。每个租户一行。必用词与禁用词沿用 B3 品牌语气，不另存';
COMMENT ON COLUMN content_plan_setting.blackout_dates IS 'F2-08 不发帖的日期，按帖子目标市场的当地日期判断；闸门六（F3-07）据此拦';
COMMENT ON COLUMN content_plan_setting.focus_product_ids IS 'F2-08 重点产品（product.id）。计划生成时经 B4 的接口按当前租户读取，读不到的编号不起作用';
COMMENT ON COLUMN content_plan_setting.initial_confirm_count IS 'F3-16 开通时二选一：10 前 10 条要确认（向导预先选中）；0 一开通就全自动。两种都要先签常设授权、都过七道闸门';

CREATE FUNCTION trg_content_plan_setting_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND ROW(NEW.id, NEW.tenant_id, NEW.created_at) IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.created_at) THEN
    RAISE EXCEPTION '商户设定的租户不可改';
  END IF;
  -- 成员本人改的：记成本人，不能记在别人名下
  IF f_is_member_session() THEN
    NEW.updated_by := app_user_id();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER content_plan_setting_guard BEFORE INSERT OR UPDATE ON content_plan_setting
  FOR EACH ROW EXECUTE FUNCTION trg_content_plan_setting_guard();
CREATE TRIGGER content_plan_setting_touch_updated_at BEFORE UPDATE ON content_plan_setting
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
SELECT app_secure_tenant_table('content_plan_setting', 'SELECT, INSERT, UPDATE');

-- ---------------------------------------------------------------------
-- 2. content_plan：每周滚动生成的四周计划
-- ---------------------------------------------------------------------
CREATE TABLE content_plan (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  week_start      date NOT NULL CHECK (extract(isodow FROM week_start) = 1),   -- 这份计划从哪个周一开始
  horizon_end     date GENERATED ALWAYS AS (week_start + 27) STORED,          -- 覆盖四周（F2-02）
  status          text NOT NULL DEFAULT 'GENERATING' CHECK (status IN ('GENERATING', 'READY', 'FAILED')),
  inputs          jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(inputs) = 'object'),   -- F2-01 生成时的输入快照：行业包版本、频率、事实与素材的数目……不放个人数据
  workflow_run_id uuid,                                                        -- 生成它的那次工作流
  failure_reason  text CHECK (failure_reason IS NULL OR failure_reason ~ '^[a-z][a-z0-9_]{1,63}$'),
  generated_at    timestamptz,
  preview_sent_at timestamptz,                                                 -- F3-10 每周一的待发预告推给商户的时刻
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, week_start),                   -- 一周一份：重试不会生成第二份
  FOREIGN KEY (tenant_id, workflow_run_id) REFERENCES workflow_run (tenant_id, id),
  CONSTRAINT content_plan_ready_shape CHECK ((status = 'READY') = (generated_at IS NOT NULL)),
  CONSTRAINT content_plan_failed_has_reason CHECK (status <> 'FAILED' OR failure_reason IS NOT NULL),
  CONSTRAINT content_plan_preview_after_ready CHECK (preview_sent_at IS NULL OR status = 'READY')
);
COMMENT ON TABLE content_plan IS 'F2 内容计划（F2-01、F2-02、F3-10）：每周滚动生成未来四周的计划，一周一份（重试落到同一行）。记下输入快照与每周一预告的发送时间。由平台角色（计划工作流）写，商户只读；商户改计划就是改帖子与设定。清理依据：随租户删除';
COMMENT ON COLUMN content_plan.status IS 'GENERATING 生成中 → READY 已生成 / FAILED 失败；失败的可以重试（回到生成中）。已生成之后只能记预告发送时间';

CREATE FUNCTION trg_content_plan_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'GENERATING' THEN
      RAISE EXCEPTION '内容计划只能从“生成中”建起';
    END IF;
    NEW.generated_at := NULL;
    NEW.preview_sent_at := NULL;
    RETURN NEW;
  END IF;
  IF ROW(NEW.id, NEW.tenant_id, NEW.week_start, NEW.created_at) IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.week_start, OLD.created_at) THEN
    RAISE EXCEPTION '内容计划的租户和起始周不可改';
  END IF;
  -- horizon_end 是生成列：在 BEFORE 触发器里还没算出来，不参与比较
  IF OLD.status = 'READY'
     AND (to_jsonb(NEW) - 'preview_sent_at' - 'updated_at' - 'horizon_end') IS DISTINCT FROM (to_jsonb(OLD) - 'preview_sent_at' - 'updated_at' - 'horizon_end') THEN
    RAISE EXCEPTION '已生成的内容计划只能记预告发送时间';
  END IF;
  IF OLD.preview_sent_at IS NOT NULL AND NEW.preview_sent_at IS DISTINCT FROM OLD.preview_sent_at THEN
    RAISE EXCEPTION '预告发送时间写定后不可改';
  END IF;
  NEW.generated_at := OLD.generated_at;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'GENERATING' AND NEW.status = 'READY' THEN
      NEW.generated_at := now();
      NEW.failure_reason := NULL;
    ELSIF OLD.status = 'GENERATING' AND NEW.status = 'FAILED' THEN
      NULL;
    ELSIF OLD.status = 'FAILED' AND NEW.status = 'GENERATING' THEN
      NEW.failure_reason := NULL;
    ELSE
      RAISE EXCEPTION '内容计划不允许从 % 变成 %', OLD.status, NEW.status;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER content_plan_guard BEFORE INSERT OR UPDATE ON content_plan
  FOR EACH ROW EXECUTE FUNCTION trg_content_plan_guard();
CREATE TRIGGER content_plan_touch_updated_at BEFORE UPDATE ON content_plan
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
SELECT app_secure_tenant_table('content_plan', 'SELECT');

-- ---------------------------------------------------------------------
-- 3. social_post：帖子
-- ---------------------------------------------------------------------
CREATE TABLE social_post (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  content_plan_id       uuid NOT NULL,
  social_account_id     uuid NOT NULL,
  platform              text NOT NULL CHECK (platform IN ('FACEBOOK', 'INSTAGRAM', 'LINKEDIN', 'PINTEREST', 'YOUTUBE', 'TIKTOK', 'X', 'THREADS')),
  -- F2-04 类型：单图、多图、短视频、纯文字
  media_type            text NOT NULL CHECK (media_type IN ('SINGLE_IMAGE', 'MULTI_IMAGE', 'SHORT_VIDEO', 'TEXT_ONLY')),
  pillar_key            text CHECK (pillar_key ~ '^[a-z][a-z0-9_]{1,63}$'),          -- 内容支柱（行业包 B6-13 的键）：F2-03 内容类型轮换
  is_promotional        boolean NOT NULL DEFAULT false,                               -- 促销类：F2-03 不超过三成
  topic                 text CHECK (topic IS NULL OR length(btrim(topic)) BETWEEN 1 AND 300),   -- 主题
  product_id            uuid,                                                         -- 关联的产品：F2-03 同一产品 14 天内不重复
  language              text NOT NULL CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  target_market         text CHECK (target_market ~ '^[A-Z]{2}$'),                     -- 目标市场：F2-07 按它的时区选时段
  caption               text,                                                         -- 文案
  hashtags              text[] NOT NULL DEFAULT '{}' CHECK (array_position(hashtags, NULL) IS NULL),
  link_url              text CHECK (link_url IS NULL OR link_url ~ '^https://'),      -- F2-06 带追踪参数的链接
  publish_at            timestamptz NOT NULL,                                         -- 发布时间
  ai_label              boolean NOT NULL DEFAULT false,                               -- 发布时打上平台的 AI 标签（F3-05）
  content_revision      int NOT NULL DEFAULT 1 CHECK (content_revision >= 1),         -- 内容版本：内容或素材每改一次加一，由数据库算
  status                text NOT NULL DEFAULT 'PLANNED'
                        CHECK (status IN ('PLANNED', 'GENERATED', 'GATE_PASSED', 'SCHEDULED', 'PUBLISHED', 'CANCELLED', 'BLOCKED', 'FAILED')),
  -- F3-15 留痕：生成用的模型与提示词版本。模型调用记录只留 13 个月，这两列自己存一份
  generation_model      text CHECK (generation_model IS NULL OR length(btrim(generation_model)) BETWEEN 1 AND 200),
  prompt_version        text CHECK (prompt_version IS NULL OR length(btrim(prompt_version)) BETWEEN 1 AND 200),
  model_call_id         uuid,                                                         -- 生成文案的那次模型调用（model_call，外键集成时加）
  autopilot_grant_id    uuid,                                                         -- 所依据的常设授权（H6 的 autopilot_grant，外键集成时加）
  confirmation_required boolean NOT NULL DEFAULT false,                               -- 要商户确认才能排期（F3-16 前 10 条、L1）
  confirmed_by          uuid REFERENCES user_account(id),                             -- 确认排期的商户成员
  confirmed_at          timestamptz,
  replaces_post_id      uuid,                                                         -- F3-10“改”：这一条替代了哪一条
  blocked_gate          text CHECK (blocked_gate IN ('FACT', 'PLATFORM_RULE', 'UNIQUENESS', 'MEDIA', 'QUOTA', 'CALENDAR', 'AUTHORIZATION')),
  cancel_reason         text CHECK (cancel_reason IN ('MERCHANT', 'REPLACED', 'ACCOUNT_DISCONNECTED', 'GRANT_ENDED', 'FACT_CHANGED')),
  cancelled_by          uuid REFERENCES user_account(id),
  cancelled_at          timestamptz,
  failure_reason        text CHECK (failure_reason IS NULL OR failure_reason ~ '^[a-z][a-z0-9_]{1,63}$'),
  published_at          timestamptz,                                                  -- 以成功的那次发布尝试为准（0730）
  published_url         text CHECK (published_url IS NULL OR published_url ~ '^https://'),   -- F3-15 平台返回的帖子地址
  external_post_id      text,
  platform_deleted_at   timestamptz,                                                  -- F3-14 已在平台上删除
  platform_deleted_by   uuid REFERENCES user_account(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, content_plan_id) REFERENCES content_plan (tenant_id, id),
  FOREIGN KEY (tenant_id, social_account_id, platform) REFERENCES social_account (tenant_id, id, platform),   -- 帖子的平台就是账号的平台
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id) ON DELETE SET NULL (product_id),
  FOREIGN KEY (tenant_id, replaces_post_id) REFERENCES social_post (tenant_id, id),
  -- F2-06：X 不带链接（决策 51，带链接每条 0.20 美元）；Instagram 不放链接
  CONSTRAINT social_post_no_link_on_x_instagram CHECK (platform NOT IN ('X', 'INSTAGRAM') OR link_url IS NULL),
  -- 生成之后必须有文案、模型与提示词版本（F3-15）
  CONSTRAINT social_post_generated_shape CHECK (
    status IN ('PLANNED', 'CANCELLED', 'BLOCKED', 'FAILED') OR (caption IS NOT NULL AND generation_model IS NOT NULL AND prompt_version IS NOT NULL)),
  -- 排期和发布都要有所依据的常设授权（F3-08、F3-15、F3-16：两种开通方式都要先签授权）
  CONSTRAINT social_post_scheduled_has_grant CHECK (status NOT IN ('SCHEDULED', 'PUBLISHED') OR autopilot_grant_id IS NOT NULL),
  CONSTRAINT social_post_confirm_pair CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL)),
  CONSTRAINT social_post_blocked_shape CHECK ((status = 'BLOCKED') = (blocked_gate IS NOT NULL)),
  CONSTRAINT social_post_cancelled_shape CHECK ((status = 'CANCELLED') = (cancel_reason IS NOT NULL) AND (status = 'CANCELLED') = (cancelled_at IS NOT NULL)),
  CONSTRAINT social_post_failed_shape CHECK ((status = 'FAILED') = (failure_reason IS NOT NULL)),
  CONSTRAINT social_post_published_shape CHECK ((status = 'PUBLISHED') = (published_at IS NOT NULL)),
  CONSTRAINT social_post_published_fields_shape CHECK ((published_url IS NULL AND external_post_id IS NULL) OR status = 'PUBLISHED'),
  CONSTRAINT social_post_platform_deleted_shape CHECK (platform_deleted_at IS NULL OR status = 'PUBLISHED'),
  CONSTRAINT social_post_platform_deleted_by_shape CHECK (platform_deleted_by IS NULL OR platform_deleted_at IS NOT NULL),
  CONSTRAINT social_post_not_replacing_self CHECK (replaces_post_id IS NULL OR replaces_post_id <> id)
);
CREATE INDEX social_post_by_plan ON social_post (tenant_id, content_plan_id);
-- 账号上还没发出去的帖子：断开时取消（F1-06）、各平台每日上限（F3-06）
CREATE INDEX social_post_open_by_account ON social_post (tenant_id, social_account_id, publish_at)
  WHERE status IN ('PLANNED', 'GENERATED', 'GATE_PASSED', 'SCHEDULED');
-- F2-03 同一产品 14 天内不重复
CREATE INDEX social_post_by_product ON social_post (tenant_id, product_id, publish_at) WHERE product_id IS NOT NULL;
-- 一条帖子最多被替代一次：同一个“改”重放不会多出一条
CREATE UNIQUE INDEX social_post_one_replacement ON social_post (tenant_id, replaces_post_id) WHERE replaces_post_id IS NOT NULL;

COMMENT ON TABLE social_post IS 'F2、F3 帖子：一个平台账号上的一条（按平台分别改写）。状态取 packages/core 的 postMachine；成员本人只能确认排期与取消，其余流转由程序推动。内容按版本记，过了闸门冻结，“改”就是取消后另建一条替代它。引用的事实记在 B2 的 fact_usage（consumer_type = SOCIAL_POST）。留痕：模型、提示词版本、授权编号、闸门结果（gate_result）、平台返回的地址。清理依据：随租户删除（有闸门结果的帖子随闸门结果按审计期限保留）';
COMMENT ON COLUMN social_post.status IS 'postMachine：PLANNED 已计划 → GENERATED 已生成 → GATE_PASSED 闸门通过 → SCHEDULED 已排期 → PUBLISHED 已发布；任意非终态 → CANCELLED 已取消 / BLOCKED 被拦截 / FAILED 失败。终态：PUBLISHED、CANCELLED、BLOCKED、FAILED';
COMMENT ON COLUMN social_post.content_revision IS '内容版本：文案、标签、链接、类型、发布时间、语言、AI 标签或素材每改一次加一（数据库算，应用传什么都不算）。闸门结果按版本记，只有当前版本的一轮七道全过才算数';
COMMENT ON COLUMN social_post.autopilot_grant_id IS 'F3-15、H6-03 所依据的常设授权（H6 的 autopilot_grant (tenant_id, id)，外键由集成时加）。排期与发布时必填；撤销授权后按它找出排队中的帖子（0730 的索引）';
COMMENT ON COLUMN social_post.prompt_version IS 'F3-15 生成文案的提示词版本，写成 提示词编号@版本号，例如 social.caption@3';
COMMENT ON COLUMN social_post.cancel_reason IS 'MERCHANT 商户取消或从每周预告里移除；REPLACED 被修改后的新帖子替代；ACCOUNT_DISCONNECTED 账号断开（F1-06）；GRANT_ENDED 授权撤销或到期；FACT_CHANGED 相关事实被撤销或证书过期（F3-12）';
COMMENT ON COLUMN social_post.replaces_post_id IS 'F3-10 每周预告里商户点了“改”：被改的那条以 REPLACED 取消，改后的内容作为新的一条从头过闸门';

CREATE FUNCTION trg_social_post_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  is_member boolean := f_is_member_session();
  changed text[];
  content_changed boolean;
  v_account_status text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PLANNED' THEN
      RAISE EXCEPTION '帖子只能从“已计划”建起（postMachine 的初始状态）';
    END IF;
    IF num_nonnulls(NEW.confirmed_by, NEW.confirmed_at, NEW.blocked_gate, NEW.cancel_reason, NEW.cancelled_by, NEW.cancelled_at,
                    NEW.failure_reason, NEW.published_at, NEW.published_url, NEW.external_post_id, NEW.platform_deleted_at,
                    NEW.platform_deleted_by) <> 0 THEN
      RAISE EXCEPTION '确认、取消、拦截、发布的结果由后面的流转写，不能建帖子时就带上';
    END IF;
    IF is_member AND NEW.autopilot_grant_id IS NOT NULL THEN
      RAISE EXCEPTION '所依据的常设授权由程序（闸门七）判定后写入' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT a.status INTO v_account_status FROM social_account a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.social_account_id;
    IF v_account_status = 'DISCONNECTED' THEN
      RAISE EXCEPTION '这个账号已断开，不能再为它排帖子（F1-06）';
    END IF;
    NEW.content_revision := 1;
    RETURN NEW;
  END IF;

  IF ROW(NEW.id, NEW.tenant_id, NEW.content_plan_id, NEW.social_account_id, NEW.platform, NEW.replaces_post_id, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.content_plan_id, OLD.social_account_id, OLD.platform, OLD.replaces_post_id, OLD.created_at) THEN
    RAISE EXCEPTION '帖子的租户、计划、账号、平台和替代关系不可改';
  END IF;
  changed := f_changed_columns(to_jsonb(OLD) - 'updated_at', to_jsonb(NEW) - 'updated_at');

  -- 终态：只有这几种变化——产品被删、模型调用记录过了保留期被清理时引用置空；
  -- 已发布的帖子记下已在平台上删除（F3-14，由工作流执行后写）
  IF OLD.status IN ('PUBLISHED', 'CANCELLED', 'BLOCKED', 'FAILED') THEN
    IF NOT changed <@ ARRAY['product_id', 'model_call_id', 'platform_deleted_at', 'platform_deleted_by']
       OR (NEW.product_id IS NOT NULL AND NEW.product_id IS DISTINCT FROM OLD.product_id)
       OR (NEW.model_call_id IS NOT NULL AND NEW.model_call_id IS DISTINCT FROM OLD.model_call_id) THEN
      RAISE EXCEPTION '帖子已是 %，不能再改', OLD.status;
    END IF;
    IF ROW(NEW.platform_deleted_at, NEW.platform_deleted_by) IS DISTINCT FROM ROW(OLD.platform_deleted_at, OLD.platform_deleted_by) THEN
      IF is_member THEN
        RAISE EXCEPTION '平台上删帖由工作流执行并记录' USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF OLD.platform_deleted_at IS NOT NULL THEN
        RAISE EXCEPTION '平台上删除的记录写定后不可改';
      END IF;
      IF NEW.platform_deleted_at IS NOT NULL THEN
        NEW.platform_deleted_at := now();
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- 成员本人能改的：内容与计划信息（计划中、已生成时）、状态（确认排期、取消）与取消原因。
  -- “要不要确认”由程序按自主度与开通方式算（改策略要 autopilot.grant 权限），成员不能逐条改掉
  IF is_member AND NOT changed <@ ARRAY['caption', 'hashtags', 'link_url', 'media_type', 'publish_at', 'language', 'ai_label', 'topic',
                                        'pillar_key', 'is_promotional', 'target_market', 'product_id',
                                        'content_revision', 'status', 'cancel_reason'] THEN
    RAISE EXCEPTION '商户不能改帖子的这些列：%', changed USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- 内容：改了就是新的一版，由数据库加一；过了闸门以后冻结
  content_changed := ROW(NEW.caption, NEW.hashtags, NEW.link_url, NEW.media_type, NEW.publish_at, NEW.language, NEW.ai_label)
                     IS DISTINCT FROM ROW(OLD.caption, OLD.hashtags, OLD.link_url, OLD.media_type, OLD.publish_at, OLD.language, OLD.ai_label);
  IF content_changed OR NEW.content_revision IS DISTINCT FROM OLD.content_revision THEN
    IF OLD.status NOT IN ('PLANNED', 'GENERATED') THEN
      RAISE EXCEPTION '帖子过了闸门后内容冻结；要改请取消这一条、另建一条替代它（replaces_post_id）';
    END IF;
    IF NEW.content_revision NOT IN (OLD.content_revision, OLD.content_revision + 1) THEN
      RAISE EXCEPTION '内容版本只能加一，由数据库算';
    END IF;
    NEW.content_revision := OLD.content_revision + 1;
  END IF;
  -- 生成留痕：过了闸门以后不可改（模型调用记录过了 13 个月的保留期被清理时，引用可以置空；模型与提示词版本这两列本身留着）
  IF OLD.status NOT IN ('PLANNED', 'GENERATED')
     AND (ROW(NEW.generation_model, NEW.prompt_version) IS DISTINCT FROM ROW(OLD.generation_model, OLD.prompt_version)
          OR (NEW.model_call_id IS NOT NULL AND NEW.model_call_id IS DISTINCT FROM OLD.model_call_id)) THEN
    RAISE EXCEPTION '生成用的模型与提示词版本写定后不可改';
  END IF;
  IF OLD.status = 'SCHEDULED' AND NEW.confirmation_required IS DISTINCT FROM OLD.confirmation_required THEN
    RAISE EXCEPTION '已排期的帖子不能再改“要不要确认”';
  END IF;

  -- 确认、取消的人与时间只由下面的流转来盖；发布时间、地址、外部编号只由 0730 的发布规则按成功的尝试来写
  NEW.confirmed_by := OLD.confirmed_by;
  NEW.confirmed_at := OLD.confirmed_at;
  NEW.cancelled_by := OLD.cancelled_by;
  NEW.cancelled_at := OLD.cancelled_at;
  NEW.published_at := OLD.published_at;
  NEW.published_url := OLD.published_url;
  NEW.external_post_id := OLD.external_post_id;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    -- 按 packages/core 的 postMachine 核对：谁能推动哪一步
    IF OLD.status = 'PLANNED' AND NEW.status = 'GENERATED' THEN
      IF is_member THEN RAISE EXCEPTION '生成由程序推动' USING ERRCODE = 'insufficient_privilege'; END IF;
    ELSIF OLD.status = 'GENERATED' AND NEW.status = 'GATE_PASSED' THEN
      IF is_member THEN RAISE EXCEPTION '闸门结论由程序推动' USING ERRCODE = 'insufficient_privilege'; END IF;
    ELSIF OLD.status = 'GATE_PASSED' AND NEW.status = 'SCHEDULED' THEN
      -- L2 由程序自动排期；L1（如 TikTok）由成员本人确认排期，记下确认人
      IF is_member THEN
        NEW.confirmed_by := app_user_id();
        NEW.confirmed_at := now();
      END IF;
    ELSIF OLD.status = 'SCHEDULED' AND NEW.status = 'PUBLISHED' THEN
      IF is_member THEN RAISE EXCEPTION '发布由程序或平台回调推动' USING ERRCODE = 'insufficient_privilege'; END IF;
    ELSIF NEW.status = 'CANCELLED' THEN
      NEW.cancelled_at := now();
      IF is_member THEN NEW.cancelled_by := app_user_id(); END IF;
    ELSIF NEW.status IN ('BLOCKED', 'FAILED') THEN
      IF is_member THEN RAISE EXCEPTION '拦截与失败只能由程序判定' USING ERRCODE = 'insufficient_privilege'; END IF;
    ELSE
      RAISE EXCEPTION '帖子不允许从 % 变成 %（postMachine）', OLD.status, NEW.status;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER social_post_guard BEFORE INSERT OR UPDATE ON social_post
  FOR EACH ROW EXECUTE FUNCTION trg_social_post_guard();
CREATE TRIGGER social_post_touch_updated_at BEFORE UPDATE ON social_post
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 商户可以改帖子与取消、确认（守卫限定列与流转）；“改”时另建替代的一条；不能删（帖子是留痕）
SELECT app_secure_tenant_table('social_post', 'SELECT, INSERT, UPDATE');

-- F1-06 断开：立即取消该账号全部待发帖子
CREATE FUNCTION trg_social_account_cancel_posts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE social_post p SET status = 'CANCELLED', cancel_reason = 'ACCOUNT_DISCONNECTED'
  WHERE p.tenant_id = NEW.tenant_id AND p.social_account_id = NEW.id
    AND p.status IN ('PLANNED', 'GENERATED', 'GATE_PASSED', 'SCHEDULED');
  RETURN NULL;
END $$;
CREATE TRIGGER social_account_cancel_posts AFTER UPDATE OF status ON social_account
  FOR EACH ROW WHEN (NEW.status = 'DISCONNECTED' AND OLD.status <> 'DISCONNECTED')
  EXECUTE FUNCTION trg_social_account_cancel_posts();

-- ---------------------------------------------------------------------
-- 4. social_post_media：帖子的素材
-- ---------------------------------------------------------------------
CREATE TABLE social_post_media (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  post_id       uuid NOT NULL,
  position      int NOT NULL CHECK (position BETWEEN 1 AND 20),   -- 多图帖的页序（F4-03）
  asset_id      uuid NOT NULL,                                     -- 素材（B 域 asset，外键集成时加）
  render_job_id uuid,                                              -- 来自程序排版渲染（F4）
  video_job_id  uuid,                                              -- 来自生成式视频（F4-09）：帖子因此不进全自动
  ai_generated  boolean NOT NULL DEFAULT false,                    -- AI 编辑或生成的素材：帖子要打 AI 标签（F3-05）
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, post_id, position),
  FOREIGN KEY (tenant_id, post_id) REFERENCES social_post (tenant_id, id) ON DELETE CASCADE,
  -- 引用渲染或视频任务时，素材必然是那个任务（已成功）的产出
  FOREIGN KEY (tenant_id, render_job_id, asset_id) REFERENCES render_job (tenant_id, id, output_asset_id),
  FOREIGN KEY (tenant_id, video_job_id, asset_id) REFERENCES video_job (tenant_id, id, output_asset_id),
  CONSTRAINT social_post_media_one_source CHECK (num_nonnulls(render_job_id, video_job_id) <= 1),
  CONSTRAINT social_post_media_video_is_ai CHECK (video_job_id IS NULL OR ai_generated)
);
CREATE INDEX social_post_media_by_asset ON social_post_media (tenant_id, asset_id);
CREATE INDEX social_post_media_by_video ON social_post_media (tenant_id, video_job_id) WHERE video_job_id IS NOT NULL;

COMMENT ON TABLE social_post_media IS 'F2、F4 帖子的素材（F2-04），按页序。来自渲染或生成式视频的，组合外键保证素材就是那个任务的产出；AI 素材的标记由数据库按来源补上。帖子过了闸门后素材冻结；素材一变帖子内容版本加一。清理依据：随帖子';

CREATE FUNCTION trg_social_post_media_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
  v_ai boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    r := OLD;
  ELSE
    r := NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND ROW(NEW.id, NEW.tenant_id, NEW.post_id, NEW.created_at) IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.post_id, OLD.created_at) THEN
    RAISE EXCEPTION '素材不能挪到别的帖子上';
  END IF;
  IF EXISTS (SELECT 1 FROM social_post p WHERE p.tenant_id = r.tenant_id AND p.id = r.post_id AND p.status NOT IN ('PLANNED', 'GENERATED')) THEN
    RAISE EXCEPTION '帖子过了闸门后素材冻结；要换素材请取消后另建一条';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  -- AI 素材的标记按来源补上：生成式视频一定是；渲染输入里有 AI 素材的也是
  IF NEW.video_job_id IS NOT NULL THEN
    NEW.ai_generated := true;
  ELSIF NEW.render_job_id IS NOT NULL THEN
    SELECT j.contains_ai_media INTO v_ai FROM render_job j WHERE j.tenant_id = NEW.tenant_id AND j.id = NEW.render_job_id;
    IF v_ai THEN
      NEW.ai_generated := true;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER social_post_media_guard BEFORE INSERT OR UPDATE OR DELETE ON social_post_media
  FOR EACH ROW EXECUTE FUNCTION trg_social_post_media_guard();

-- 素材变了：帖子的内容版本加一（旧版本上的闸门结果不再算数）
CREATE FUNCTION trg_social_post_media_bump() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE social_post p SET content_revision = p.content_revision + 1
  WHERE p.tenant_id = (CASE WHEN TG_OP = 'DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END)
    AND p.id = (CASE WHEN TG_OP = 'DELETE' THEN OLD.post_id ELSE NEW.post_id END);
  RETURN NULL;
END $$;
CREATE TRIGGER social_post_media_bump AFTER INSERT OR UPDATE OR DELETE ON social_post_media
  FOR EACH ROW EXECUTE FUNCTION trg_social_post_media_bump();

SELECT app_secure_tenant_table('social_post_media');

-- ---------------------------------------------------------------------
-- 5. shot_list_item：拍摄清单
-- ---------------------------------------------------------------------
CREATE TABLE shot_list_item (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  content_plan_id    uuid NOT NULL,
  post_id            uuid,                                   -- 等这张图的帖子
  product_id         uuid,
  description        text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 500),   -- 要拍什么
  guidance           text NOT NULL CHECK (length(btrim(guidance)) BETWEEN 1 AND 4000),    -- 拍摄指引
  aspect_ratio       text CHECK (aspect_ratio IN ('1:1', '4:5', '9:16', '16:9', '2:3')),
  status             text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'FULFILLED', 'DISMISSED')),
  fulfilled_asset_id uuid,                                   -- 商户补上的那张图（B 域 asset，外键集成时加）
  resolved_by        uuid REFERENCES user_account(id),
  resolved_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, content_plan_id) REFERENCES content_plan (tenant_id, id),
  FOREIGN KEY (tenant_id, post_id) REFERENCES social_post (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id) ON DELETE SET NULL (product_id),
  CONSTRAINT shot_list_item_fulfilled_shape CHECK ((status = 'FULFILLED') = (fulfilled_asset_id IS NOT NULL)),
  CONSTRAINT shot_list_item_resolved_shape CHECK ((status = 'OPEN') = (resolved_at IS NULL))
);
CREATE INDEX shot_list_item_open ON shot_list_item (tenant_id, created_at) WHERE status = 'OPEN';
CREATE INDEX shot_list_item_by_plan ON shot_list_item (tenant_id, content_plan_id);

COMMENT ON TABLE shot_list_item IS 'F2 素材缺口（F2-09）：计划需要但素材库没有的图，列成拍摄清单发给商户并附拍摄指引。由计划工作流（平台角色）写；商户只能把一项标成已补上（附上素材）或不拍了。清理依据：随租户删除';
COMMENT ON COLUMN shot_list_item.status IS 'OPEN 待拍 → FULFILLED 已补上（附素材）/ DISMISSED 不拍了（终态）';

CREATE FUNCTION trg_shot_list_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' THEN
      RAISE EXCEPTION '拍摄清单的一项只能以“待拍”建起';
    END IF;
    NEW.resolved_by := NULL;
    NEW.resolved_at := NULL;
    RETURN NEW;
  END IF;
  IF ROW(NEW.id, NEW.tenant_id, NEW.content_plan_id, NEW.description, NEW.guidance, NEW.aspect_ratio, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.content_plan_id, OLD.description, OLD.guidance, OLD.aspect_ratio, OLD.created_at)
     OR (NEW.post_id IS NOT NULL AND NEW.post_id IS DISTINCT FROM OLD.post_id)
     OR (NEW.product_id IS NOT NULL AND NEW.product_id IS DISTINCT FROM OLD.product_id) THEN
    RAISE EXCEPTION '拍摄清单的内容不可改';
  END IF;
  IF OLD.status <> 'OPEN' AND ROW(NEW.status, NEW.fulfilled_asset_id) IS DISTINCT FROM ROW(OLD.status, OLD.fulfilled_asset_id) THEN
    RAISE EXCEPTION '这一项已经处理过了';
  END IF;
  NEW.resolved_by := OLD.resolved_by;
  NEW.resolved_at := OLD.resolved_at;
  IF OLD.status = 'OPEN' AND NEW.status <> 'OPEN' THEN
    NEW.resolved_at := now();
    IF f_is_member_session() THEN NEW.resolved_by := app_user_id(); END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shot_list_item_guard BEFORE INSERT OR UPDATE ON shot_list_item
  FOR EACH ROW EXECUTE FUNCTION trg_shot_list_item_guard();
CREATE TRIGGER shot_list_item_touch_updated_at BEFORE UPDATE ON shot_list_item
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 商户只读，只能处理（标已补上或不拍）；清单由计划工作流写
SELECT app_secure_tenant_table('shot_list_item', 'SELECT');
GRANT UPDATE (status, fulfilled_asset_id) ON shot_list_item TO app_user;

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('content_plan_setting', 'TENANT', 'F2', false, false, '商户设定与开通时的确认方式；每个租户一行；必用词与禁用词沿用 B3 品牌语气'),
  ('content_plan', 'TENANT', 'F2', false, false, '每周滚动的四周计划，一周一份；商户只读，计划工作流写'),
  ('social_post', 'TENANT', 'F2', false, false, '帖子；状态取 core 的 postMachine；内容按版本记、过闸门后冻结；闸门与发布规则见 0730'),
  ('social_post_media', 'TENANT', 'F2', false, false, '帖子素材；渲染与视频产出由组合外键锁定；过闸门后冻结'),
  ('shot_list_item', 'TENANT', 'F2', false, false, '素材缺口的拍摄清单；商户只能处理');
