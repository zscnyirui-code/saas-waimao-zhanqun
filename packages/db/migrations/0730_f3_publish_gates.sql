-- =====================================================================
-- 0730_f3_publish_gates.sql · F3 自动发布与闸门
-- 模块卡“数据”：autopilot_grant、social_post、gate_result、post_attempt。autopilot_grant 归 H6，已在 0204 建好，
-- 这里只在帖子上记授权编号（social_post.autopilot_grant_id，外键集成时加）。
-- 功能点：F3-02 至 F3-08 七道闸门、F3-06 幂等、F3-09 TikTok 例外、F3-11 发布与重试、F3-12 自动暂停（账号上的暂停见 0700）、
--         F3-14 事后处理（平台上删帖的记录见 0720）、F3-15 留痕、F3-16 前 10 条确认。
--
--   * gate_result   七道闸门的结果：每道一条（哪道闸门、通过与否、原因、规则版本），只增不改。
--                   按“轮”记：同一轮检查共用一个 run_id，七道闸门在一轮里各一条；结果记在帖子的当前内容版本上，
--                   内容一改（版本加一），旧版本上的结果就不再算数。发布前的复查另起一轮。
--                   闸门结论只由程序（平台角色）写，商户只读，任何角色都改不了、删不掉；不随租户级联删除。
--   * post_attempt  每次发布尝试（F3-11）。幂等键由数据库按帖子生成：一条帖子就是一个平台上的一条，
--                   所以“每条帖子对每个平台只有一个幂等键”，重试沿用同一个，聚合商据此去重（F3-06）；
--                   一条帖子最多一次成功、同一时间最多一次在途；首次加最多 3 次重试，只有上一次是“可重试的失败”才能再试；
--                   聚合商返回的外部编号唯一。只有已排期的帖子、可用且没被暂停的账号才能发（断开的账号一条也发不出去）。
--                   由平台角色（发布工作流）写，商户只读，结果写定后不可改，任何角色都删不掉。
--   * 帖子的硬规则（social_post_publish_rules，排在 0720 的守卫之后执行）：
--       - 进入 GATE_PASSED、SCHEDULED、PUBLISHED：当前内容版本上必须有一轮七道闸门全过的记录（过了闸门内容就冻结，这一轮一直算数）；
--       - 进入 GATE_PASSED：素材张数与类型对得上；有 AI 编辑或生成的素材就必须打 AI 标签（F3-05）；
--       - 进入 SCHEDULED：账号可用且没被暂停；要确认的帖子必须由成员本人确认——商户选了要确认（F3-16 前 10 条、L1）、
--         TikTok 选了“预览后勾选同意”（F3-09）、用了生成式视频（F4-09 不进全自动）；授权编号必填（0720 的约束）；
--       - 进入 PUBLISHED：必须有一次成功的发布尝试，发布时间、地址、外部编号以它为准；
--       - 进入 BLOCKED：当前版本上被拦的那道闸门必须有一条没通过的记录。
--   * 撤销授权后 1 分钟内不再发帖由应用层做；数据库提供按授权查排队帖子的索引。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. gate_result：七道闸门的结果（只增不改）
-- ---------------------------------------------------------------------
CREATE TABLE gate_result (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id),        -- 只增不改：不随租户级联删除，清理走保留期任务
  post_id       uuid NOT NULL,
  post_revision int NOT NULL CHECK (post_revision >= 1),    -- 检查的是帖子的第几版内容
  run_id        uuid NOT NULL,                              -- 同一轮检查共用一个编号
  -- 七道闸门：FACT 事实（F3-02）、PLATFORM_RULE 平台规则（F3-03）、UNIQUENESS 独特性（F3-04）、MEDIA 素材（F3-05）、
  -- QUOTA 额度与幂等（F3-06）、CALENDAR 日历（F3-07）、AUTHORIZATION 授权与状态（F3-08）
  gate          text NOT NULL CHECK (gate IN ('FACT', 'PLATFORM_RULE', 'UNIQUENESS', 'MEDIA', 'QUOTA', 'CALENDAR', 'AUTHORIZATION')),
  passed        boolean NOT NULL,
  reason_code   text CHECK (reason_code IS NULL OR reason_code ~ '^[a-z][a-z0-9_]{1,63}$'),   -- 原因，例如 unconfirmed_fact、too_long、grant_missing
  detail        jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object'),        -- 依据：核对过的事实编号、相似度、命中的规则……不放个人数据
  rule_version  text NOT NULL CHECK (length(btrim(rule_version)) BETWEEN 1 AND 100),        -- 规则版本，例如 platform-rules@2026.11.1
  evaluated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, post_id, run_id, gate),                 -- 一轮里每道闸门只有一条
  FOREIGN KEY (tenant_id, post_id) REFERENCES social_post (tenant_id, id),
  CONSTRAINT gate_result_failure_has_reason CHECK (passed OR reason_code IS NOT NULL)
);
CREATE INDEX gate_result_by_post ON gate_result (tenant_id, post_id, post_revision, run_id);

COMMENT ON TABLE gate_result IS 'F3 闸门结果（F3-02 至 F3-08、F3-15）：七道闸门每道一条，记哪道闸门、通过与否、原因、规则版本。按轮记、按帖子内容版本记，当前版本上一轮七道全过才算闸门通过。只由程序写，只增不改，商户只读，不随租户级联删除；任何已发帖子都能据此查出它过了哪些闸门。清理依据：evaluated_at，按审计日志的期限（不少于 24 个月）';
COMMENT ON COLUMN gate_result.run_id IS '一轮检查的编号，由发起检查的程序生成。发布前对时效性闸门（额度、日历、授权）的复查另起一轮';
COMMENT ON COLUMN gate_result.post_revision IS '检查时帖子的内容版本（social_post.content_revision）；只能是写入时的当前版本';

CREATE FUNCTION trg_gate_result_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p record;
BEGIN
  SELECT s.status, s.content_revision INTO p FROM social_post s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.post_id;
  IF NOT FOUND THEN
    RETURN NEW;   -- 交给组合外键拒绝
  END IF;
  IF p.status NOT IN ('GENERATED', 'GATE_PASSED', 'SCHEDULED') THEN
    RAISE EXCEPTION '帖子是 %，不在过闸门的阶段', p.status;
  END IF;
  IF NEW.post_revision <> p.content_revision THEN
    RAISE EXCEPTION '闸门结果只能记在帖子的当前内容版本（第 % 版）上，不能记在第 % 版上', p.content_revision, NEW.post_revision;
  END IF;
  IF EXISTS (SELECT 1 FROM gate_result g
             WHERE g.tenant_id = NEW.tenant_id AND g.post_id = NEW.post_id AND g.run_id = NEW.run_id AND g.post_revision <> NEW.post_revision) THEN
    RAISE EXCEPTION '这一轮检查开始后帖子内容变了，请另起一轮';
  END IF;
  NEW.evaluated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER gate_result_guard BEFORE INSERT ON gate_result
  FOR EACH ROW EXECUTE FUNCTION trg_gate_result_guard();

-- 商户只读；程序（平台角色）只能追加
SELECT app_secure_tenant_table('gate_result', 'SELECT');
SELECT app_make_append_only('gate_result');

-- 帖子的某一版内容上，有没有一轮七道闸门全过
CREATE FUNCTION f_post_gates_passed(p_tenant_id uuid, p_post_id uuid, p_revision int) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM gate_result g
    WHERE g.tenant_id = p_tenant_id AND g.post_id = p_post_id AND g.post_revision = p_revision
    GROUP BY g.run_id
    HAVING count(DISTINCT g.gate) = 7 AND bool_and(g.passed))
$$;
COMMENT ON FUNCTION f_post_gates_passed(uuid, uuid, int) IS 'F3：帖子的这一版内容上有没有一轮七道闸门全过的记录。以调用者的身份执行，商户会话里只看得到本租户';
REVOKE ALL ON FUNCTION f_post_gates_passed(uuid, uuid, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION f_post_gates_passed(uuid, uuid, int) TO app_user, app_platform;

-- ---------------------------------------------------------------------
-- 2. post_attempt：发布尝试
-- ---------------------------------------------------------------------
CREATE TABLE post_attempt (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  post_id           uuid NOT NULL,
  attempt_no        int NOT NULL CHECK (attempt_no BETWEEN 1 AND 4),     -- 首次加最多 3 次重试（F3-11）
  -- F3-06：每条帖子（= 一个平台上的一条）只有一个幂等键，重试沿用；由数据库生成，应用改不了
  idempotency_key   text GENERATED ALWAYS AS ('social_post:' || post_id::text) STORED,
  provider          text NOT NULL CHECK (provider IN ('BUNDLE_SOCIAL', 'DIRECT')),   -- 随账号所属的连接，由数据库填
  status            text NOT NULL DEFAULT 'SENDING' CHECK (status IN ('SENDING', 'SUCCEEDED', 'FAILED')),
  retryable         boolean,                                             -- 失败时：可重试（网络、限流）还是不可重试（内容被拒、权限）
  external_post_id  text CHECK (external_post_id IS NULL OR length(btrim(external_post_id)) BETWEEN 1 AND 200),   -- 聚合商返回的编号
  platform_post_url text CHECK (platform_post_url IS NULL OR platform_post_url ~ '^https://'),                   -- 平台返回的帖子地址
  error_code        text CHECK (error_code IS NULL OR error_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  error_detail      text CHECK (error_detail IS NULL OR length(error_detail) <= 1000),
  started_at        timestamptz NOT NULL DEFAULT now(),
  finished_at       timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, post_id, attempt_no),
  FOREIGN KEY (tenant_id, post_id) REFERENCES social_post (tenant_id, id),
  CONSTRAINT post_attempt_finished_shape CHECK ((status = 'SENDING') = (finished_at IS NULL)),
  CONSTRAINT post_attempt_failed_shape CHECK ((status = 'FAILED') = (retryable IS NOT NULL) AND (status <> 'FAILED' OR error_code IS NOT NULL)),
  CONSTRAINT post_attempt_succeeded_shape CHECK (status <> 'SUCCEEDED' OR external_post_id IS NOT NULL)
);
-- 聚合商返回的外部编号唯一：回调按它找到尝试
CREATE UNIQUE INDEX post_attempt_external_uq ON post_attempt (provider, external_post_id) WHERE external_post_id IS NOT NULL;
-- 同一帖子同一平台不会发两次：最多一次成功、同一时间最多一次在途
CREATE UNIQUE INDEX post_attempt_one_success ON post_attempt (tenant_id, post_id) WHERE status = 'SUCCEEDED';
CREATE UNIQUE INDEX post_attempt_one_in_flight ON post_attempt (tenant_id, post_id) WHERE status = 'SENDING';
CREATE INDEX post_attempt_in_flight ON post_attempt (started_at) WHERE status = 'SENDING';

COMMENT ON TABLE post_attempt IS 'F3 发布尝试（F3-06、F3-11、F3-15）：每次调接入方发布一条。幂等键由数据库按帖子生成、重试沿用；一条帖子最多一次成功、同时最多一次在途、最多 4 次（首次加 3 次重试），只有上一次是可重试的失败才能再试；外部编号唯一。只有已排期的帖子、可用且没暂停的账号才能发。由平台角色写，商户只读；结果写定后不可改，任何角色都删不掉。清理依据：随租户删除';
COMMENT ON COLUMN post_attempt.status IS 'SENDING 在途 → SUCCEEDED 成功 / FAILED 失败（终态，结果不可改）。失败分可重试与不可重试（retryable）';
COMMENT ON COLUMN post_attempt.idempotency_key IS 'F3-06 每条帖子对每个平台只有一个幂等键：social_post:<帖子编号>，由数据库生成；所有重试都带同一个，接入方据此去重';

CREATE FUNCTION trg_post_attempt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p record;
  a record;
  prev record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT s.status, s.social_account_id INTO p FROM social_post s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.post_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION '帖子 % 不存在或不属于这个租户', NEW.post_id USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF p.status <> 'SCHEDULED' THEN
      RAISE EXCEPTION '只有已排期的帖子能发布（这条是 %）', p.status;
    END IF;
    SELECT x.status, x.paused_at, x.provider INTO a FROM social_account x WHERE x.tenant_id = NEW.tenant_id AND x.id = p.social_account_id;
    IF a.status <> 'ACTIVE' OR a.paused_at IS NOT NULL THEN
      RAISE EXCEPTION '账号现在不能发帖（状态 %，暂停 %）', a.status, a.paused_at IS NOT NULL;
    END IF;
    IF NEW.status <> 'SENDING' OR num_nonnulls(NEW.retryable, NEW.external_post_id, NEW.platform_post_url, NEW.error_code, NEW.error_detail, NEW.finished_at) <> 0 THEN
      RAISE EXCEPTION '发布尝试只能以“在途”建起，结果由后面的更新写';
    END IF;
    IF EXISTS (SELECT 1 FROM post_attempt t WHERE t.tenant_id = NEW.tenant_id AND t.post_id = NEW.post_id AND t.status = 'SUCCEEDED') THEN
      RAISE EXCEPTION '这条帖子已经发布成功，不会再发第二次';
    END IF;
    SELECT t.attempt_no, t.status, t.retryable INTO prev FROM post_attempt t
    WHERE t.tenant_id = NEW.tenant_id AND t.post_id = NEW.post_id ORDER BY t.attempt_no DESC LIMIT 1;
    IF NOT FOUND THEN
      IF NEW.attempt_no <> 1 THEN
        RAISE EXCEPTION '第一次发布尝试的序号是 1';
      END IF;
    ELSE
      IF prev.status <> 'FAILED' OR NOT prev.retryable THEN
        RAISE EXCEPTION '上一次尝试不是可重试的失败，不能再试';
      END IF;
      IF NEW.attempt_no <> prev.attempt_no + 1 THEN
        RAISE EXCEPTION '尝试序号要接着上一次（下一次是第 % 次）', prev.attempt_no + 1;
      END IF;
    END IF;
    NEW.provider := a.provider;
    NEW.started_at := now();
    RETURN NEW;
  END IF;

  IF ROW(NEW.id, NEW.tenant_id, NEW.post_id, NEW.attempt_no, NEW.provider, NEW.started_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.post_id, OLD.attempt_no, OLD.provider, OLD.started_at) THEN
    RAISE EXCEPTION '发布尝试的帖子、序号和接入方不可改';
  END IF;
  IF OLD.status <> 'SENDING' THEN
    RAISE EXCEPTION '发布尝试的结果写定后不可改';
  END IF;
  NEW.finished_at := OLD.finished_at;
  IF NEW.status <> 'SENDING' THEN
    NEW.finished_at := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER post_attempt_guard BEFORE INSERT OR UPDATE ON post_attempt
  FOR EACH ROW EXECUTE FUNCTION trg_post_attempt_guard();

-- 商户只读；发布工作流（平台角色）写；尝试记录是对外副作用的凭证，谁都删不掉
SELECT app_secure_tenant_table('post_attempt', 'SELECT');
REVOKE DELETE ON post_attempt FROM app_platform;

-- ---------------------------------------------------------------------
-- 3. 帖子的发布规则（在 0720 的守卫之后执行：触发器按名字排序，guard < publish_rules）
-- ---------------------------------------------------------------------
CREATE FUNCTION trg_social_post_publish_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  n_media int;
  has_ai boolean;
  has_video boolean;
  acct record;
  att record;
BEGIN
  -- 进入闸门通过及以后的状态：当前内容版本上必须有一轮七道闸门全过（闸门通过后内容冻结，这一轮一直算数）
  IF NEW.status IN ('GATE_PASSED', 'SCHEDULED', 'PUBLISHED') AND NOT f_post_gates_passed(NEW.tenant_id, NEW.id, NEW.content_revision) THEN
    RAISE EXCEPTION '帖子第 % 版还没有一轮七道闸门全过的记录，不能进入 %', NEW.content_revision, NEW.status;
  END IF;

  IF NEW.status = 'GATE_PASSED' THEN
    SELECT count(*), coalesce(bool_or(m.ai_generated), false) INTO n_media, has_ai
    FROM social_post_media m WHERE m.tenant_id = NEW.tenant_id AND m.post_id = NEW.id;
    IF NOT (CASE NEW.media_type WHEN 'TEXT_ONLY' THEN n_media = 0
                                WHEN 'SINGLE_IMAGE' THEN n_media = 1
                                WHEN 'SHORT_VIDEO' THEN n_media = 1
                                WHEN 'MULTI_IMAGE' THEN n_media >= 2 END) THEN
      RAISE EXCEPTION '帖子类型 % 与素材张数 % 对不上', NEW.media_type, n_media;
    END IF;
    IF has_ai AND NOT NEW.ai_label THEN
      RAISE EXCEPTION '有 AI 编辑或生成的素材，必须打上平台的 AI 标签并在文案里披露（F3-05）';
    END IF;
  END IF;

  IF NEW.status = 'SCHEDULED' THEN
    SELECT x.status, x.paused_at, x.platform, x.tiktok_post_mode INTO acct
    FROM social_account x WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.social_account_id;
    IF acct.status <> 'ACTIVE' OR acct.paused_at IS NOT NULL THEN
      RAISE EXCEPTION '账号现在不能发帖（%），不能排期', acct.status;
    END IF;
    SELECT EXISTS (SELECT 1 FROM social_post_media m WHERE m.tenant_id = NEW.tenant_id AND m.post_id = NEW.id AND m.video_job_id IS NOT NULL)
      INTO has_video;
    IF (NEW.confirmation_required OR (acct.platform = 'TIKTOK' AND acct.tiktok_post_mode = 'CONSENT_PREVIEW') OR has_video)
       AND NEW.confirmed_at IS NULL THEN
      RAISE EXCEPTION '这条帖子要商户本人确认才能排期（要确认的设置、TikTok 预览同意、生成式视频不进全自动）';
    END IF;
  END IF;

  IF NEW.status = 'PUBLISHED' THEN
    SELECT t.external_post_id, t.platform_post_url, t.finished_at INTO att
    FROM post_attempt t WHERE t.tenant_id = NEW.tenant_id AND t.post_id = NEW.id AND t.status = 'SUCCEEDED';
    IF NOT FOUND THEN
      RAISE EXCEPTION '没有成功的发布尝试，帖子不能标成已发布';
    END IF;
    NEW.published_at := att.finished_at;
    NEW.published_url := att.platform_post_url;
    NEW.external_post_id := att.external_post_id;
  END IF;

  IF NEW.status = 'BLOCKED' AND NOT EXISTS (
       SELECT 1 FROM gate_result g
       WHERE g.tenant_id = NEW.tenant_id AND g.post_id = NEW.id AND g.post_revision = NEW.content_revision
         AND g.gate = NEW.blocked_gate AND NOT g.passed) THEN
    RAISE EXCEPTION '被拦截要有闸门 % 在当前版本上没通过的记录', NEW.blocked_gate;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER social_post_publish_rules BEFORE UPDATE OF status ON social_post
  FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION trg_social_post_publish_rules();

-- 撤销授权后 1 分钟内不再发帖（应用层）：按授权找出排队中的帖子
CREATE INDEX social_post_queued_by_grant ON social_post (tenant_id, autopilot_grant_id)
  WHERE autopilot_grant_id IS NOT NULL AND status IN ('GATE_PASSED', 'SCHEDULED');
-- 到点发布：发布进程按发布时间取已排期的帖子
CREATE INDEX social_post_due ON social_post (publish_at) WHERE status = 'SCHEDULED';
-- 闸门三的比对范围：本租户近 90 天与平台内其他租户已发的帖子
CREATE INDEX social_post_published_recent ON social_post (platform, published_at) WHERE status = 'PUBLISHED';

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('gate_result', 'TENANT', 'F3', true, false, '七道闸门的结果，按轮、按帖子内容版本记；只由程序写；只增不改；不随租户级联删除'),
  ('post_attempt', 'TENANT', 'F3', false, false, '发布尝试；幂等键按帖子生成；一次成功、一次在途、最多 4 次；外部编号唯一；商户只读，谁都删不掉');


-- ---------- R-134：发布尝试的投递方式只有直接发布 / 草稿箱 ----------
ALTER TABLE post_attempt ADD COLUMN delivery text NOT NULL DEFAULT 'PUBLISH' CHECK (delivery IN ('PUBLISH', 'DRAFT_INBOX'));
COMMENT ON COLUMN post_attempt.delivery IS 'R-134 投递方式：PUBLISH 直接发布；DRAFT_INBOX 发到平台草稿箱等人工确认';
