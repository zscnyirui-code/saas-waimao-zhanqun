-- =====================================================================
-- 0710_f4_media.sql · F4 媒体制作
-- 模块卡“数据”：media_template、render_job、asset（派生）；共用规范 §4“新增 media_template、render_job”与“新增 video_job（R2，决策 77）”。
-- 功能点：F4-01 图文卡片、F4-02 多比例、F4-03 多图帖、F4-04 短视频、F4-05 音乐、F4-06 规格校验、F4-07 标记、
--         F4-09 生成式视频、F4-10 视频供应商可替换。
-- 编号排在 F2（0720）之前：帖子的素材要引用这里的渲染与视频产出。
--
--   * media_template  卡片与轮播短视频的版式。按模块卡判断是平台数据：F4-01 是“品牌模板加实拍图加事实文字，用程序排版”，
--                     版式由平台设计、按各租户的品牌（基线 brand.design_tokens）套色，本轮没有商户自己做模板的功能点。
--                     所以是平台表，商户可读（选模板、看预览），只有运营角色能写。
--                     版式一旦启用就不再改（渲染任务按编号引用，要能复现）；要改就出新版本，同一个模板同时只有一个启用的版本。
--   * render_job      程序排版渲染（F4-01、F4-03、F4-04）：一张卡片（多图帖的每一页各一个任务）或一条 15–30 秒的轮播短视频。
--                     成功必须同时满足：渲染出的文字与事实值逐字一致（模块卡“验收”，程序比对）、
--                     平台的尺寸时长大小码率校验通过（F4-06）、含 AI 编辑素材时已写入机器可读标记（F4-07）；不满足就是失败。
--                     带成本（_micros）与幂等键；商户只读，由平台角色（渲染工作流）写。
--   * video_job       生成式视频（F4-09、F4-10）：用商户的实拍图作首帧，经适配器调商户选定的视频模型。
--                     生成前显示费用、每条都要商户本人确认（程序代替不了）；成功必须抽帧比对通过（不得改变产品外观）、
--                     已写入 AI 生成标记；用到它的帖子不进全自动（0730 的帖子守卫）。带预估与实际成本（_micros）和幂等键。
--   素材 asset 在 B 域：产出、首帧只建列，外键由集成时加。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. media_template：版式（平台表）
-- ---------------------------------------------------------------------
CREATE TABLE media_template (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$'),   -- 例如 card.spec_highlight、video.product_slideshow
  version       int NOT NULL CHECK (version > 0),
  -- CARD 图文卡片（单图帖，或多图帖的一页）；SLIDESHOW_VIDEO 实拍图轮播短视频（字幕、品牌片头片尾）
  kind          text NOT NULL CHECK (kind IN ('CARD', 'SLIDESHOW_VIDEO')),
  name          jsonb NOT NULL CHECK (jsonb_typeof(name) = 'object' AND name ? 'zh-CN' AND name ? 'en'),   -- 后台显示的名字，中文、英文
  -- F4-02 支持的比例
  aspect_ratios text[] NOT NULL CHECK (cardinality(aspect_ratios) >= 1 AND aspect_ratios <@ ARRAY['1:1', '4:5', '9:16', '16:9', '2:3']::text[]),
  layout        jsonb NOT NULL CHECK (jsonb_typeof(layout) = 'object'),   -- 版式：图片位、事实文字位、标志位、片头片尾、字幕样式，品牌色与字体的取法
  status        text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'ACTIVE', 'RETIRED')),
  activated_at  timestamptz,
  retired_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (key, version),
  CONSTRAINT media_template_activated_shape CHECK ((status = 'DRAFT') = (activated_at IS NULL)),
  CONSTRAINT media_template_retired_shape CHECK ((status = 'RETIRED') = (retired_at IS NOT NULL))
);
-- 同一个模板同时只有一个启用的版本
CREATE UNIQUE INDEX media_template_one_active ON media_template (key) WHERE status = 'ACTIVE';

COMMENT ON TABLE media_template IS 'F4 媒体模板（F4-01 至 F4-04）：图文卡片与实拍图轮播短视频的版式，按租户的品牌套色、由程序排版。平台数据：商户可读，只有运营角色能写。启用后不可改，要改出新版本；同一模板同时只有一个启用的版本';
COMMENT ON COLUMN media_template.status IS 'DRAFT 草稿（可改）→ ACTIVE 启用（内容冻结）→ RETIRED 停用（终态，已有的渲染任务照旧引用）';

CREATE FUNCTION trg_media_template_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('DRAFT', 'ACTIVE') THEN
      RAISE EXCEPTION '模板只能以草稿或启用建起';
    END IF;
    NEW.activated_at := CASE WHEN NEW.status = 'ACTIVE' THEN now() END;
    NEW.retired_at := NULL;
    RETURN NEW;
  END IF;
  IF ROW(NEW.id, NEW.key, NEW.version, NEW.created_at) IS DISTINCT FROM ROW(OLD.id, OLD.key, OLD.version, OLD.created_at) THEN
    RAISE EXCEPTION '模板的编号和版本不可改';
  END IF;
  IF OLD.status = 'RETIRED' THEN
    RAISE EXCEPTION '已停用的模板不能再动';
  END IF;
  IF OLD.status = 'ACTIVE' AND ROW(NEW.kind, NEW.name, NEW.aspect_ratios, NEW.layout) IS DISTINCT FROM ROW(OLD.kind, OLD.name, OLD.aspect_ratios, OLD.layout) THEN
    RAISE EXCEPTION '启用后的模板内容冻结；要改请出新版本';
  END IF;
  NEW.activated_at := OLD.activated_at;
  NEW.retired_at := OLD.retired_at;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'DRAFT' AND NEW.status = 'ACTIVE' THEN
      NEW.activated_at := now();
    ELSIF OLD.status = 'ACTIVE' AND NEW.status = 'RETIRED' THEN
      NEW.retired_at := now();
    ELSE
      RAISE EXCEPTION '模板不允许从 % 变成 %', OLD.status, NEW.status;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER media_template_guard BEFORE INSERT OR UPDATE ON media_template
  FOR EACH ROW EXECUTE FUNCTION trg_media_template_guard();
CREATE TRIGGER media_template_touch_updated_at BEFORE UPDATE ON media_template
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

SELECT app_secure_platform_table('media_template', true);

-- ---------------------------------------------------------------------
-- 1b. music_track：授权曲库（R-138，PLATFORM/F4）
-- ---------------------------------------------------------------------
CREATE TABLE music_track (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  track_code        text NOT NULL UNIQUE CHECK (track_code ~ '^[a-z0-9][a-z0-9._-]{1,63}$'),
  title             text NOT NULL CHECK (length(btrim(title)) > 0),
  artist            text,
  license_note      text NOT NULL CHECK (length(btrim(license_note)) > 0),
  duration_seconds  int CHECK (duration_seconds IS NULL OR duration_seconds > 0),
  created_at        timestamptz NOT NULL DEFAULT now()
);
SELECT app_secure_platform_table('music_track', true);
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('music_track', 'PLATFORM', 'F4', false, false, 'R-138 授权曲库：平台维护，商户只读；渲染任务按外键引用');
COMMENT ON TABLE music_track IS 'F4 授权曲库（R-138）：只用取得授权的曲目';
-- 2. render_job：程序排版渲染
-- ---------------------------------------------------------------------
CREATE TABLE render_job (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  template_id       uuid NOT NULL REFERENCES media_template(id),
  kind              text NOT NULL CHECK (kind IN ('CARD', 'SLIDESHOW_VIDEO')),   -- 与模板一致
  aspect_ratio      text NOT NULL CHECK (aspect_ratio IN ('1:1', '4:5', '9:16', '16:9', '2:3')),   -- F4-02 按平台自动选
  target_platform   text NOT NULL CHECK (target_platform IN ('FACEBOOK', 'INSTAGRAM', 'LINKEDIN', 'PINTEREST', 'YOUTUBE', 'TIKTOK', 'X', 'THREADS')),
  input             jsonb NOT NULL CHECK (jsonb_typeof(input) = 'object'),   -- 实拍图编号、事实编号与事实文字、品牌 Token 的快照、多图帖的页码；不放个人数据
  duration_seconds  int CHECK (duration_seconds BETWEEN 15 AND 30),         -- F4-04 轮播短视频 15–30 秒
  music_track_id    uuid REFERENCES music_track(id),                        -- F4-05 授权曲库里的曲目（R-138 外键）
  contains_ai_media boolean NOT NULL DEFAULT false,                          -- 输入里有 AI 编辑或生成的素材
  idempotency_key   text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  status            text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED')),
  text_check        text CHECK (text_check IN ('PASSED', 'FAILED')),         -- 渲染出的文字与事实值逐字比对（模块卡“验收”）
  text_check_detail jsonb CHECK (text_check_detail IS NULL OR jsonb_typeof(text_check_detail) = 'object'),
  spec_check        text CHECK (spec_check IN ('PASSED', 'FAILED')),         -- F4-06 目标平台的尺寸、时长、大小、码率
  spec_check_detail jsonb CHECK (spec_check_detail IS NULL OR jsonb_typeof(spec_check_detail) = 'object'),
  ai_marker_written boolean NOT NULL DEFAULT false,                          -- F4-07 导出时写入了机器可读的 AI 标记
  output_asset_id   uuid,                                                    -- 产出的派生素材（B 域 asset，外键集成时加）
  cost_micros       bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),     -- 渲染成本，美元的百万分之一
  failure_reason    text CHECK (failure_reason IS NULL OR failure_reason ~ '^[a-z][a-z0-9_]{1,63}$'),
  created_at        timestamptz NOT NULL DEFAULT now(),
  started_at        timestamptz,
  finished_at       timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, output_asset_id),          -- 供帖子素材连同产出一起引用：引用的素材必然是这个任务的产出
  UNIQUE (tenant_id, idempotency_key),              -- 同一个幂等键只渲染一次，重试不会多出一份
  CONSTRAINT render_job_video_shape CHECK ((kind = 'SLIDESHOW_VIDEO') = (duration_seconds IS NOT NULL)),
  CONSTRAINT render_job_music_only_video CHECK (music_track_id IS NULL OR kind = 'SLIDESHOW_VIDEO'),
  -- 成功 = 有产出 + 文字逐字一致 + 规格校验通过 + 含 AI 素材时已写标记（没做比对的空值也不算通过）
  CONSTRAINT render_job_succeeded_shape CHECK (
    status <> 'SUCCEEDED'
    OR (output_asset_id IS NOT NULL AND text_check IS NOT DISTINCT FROM 'PASSED' AND spec_check IS NOT DISTINCT FROM 'PASSED'
        AND (NOT contains_ai_media OR ai_marker_written))),
  CONSTRAINT render_job_output_only_succeeded CHECK (output_asset_id IS NULL OR status = 'SUCCEEDED'),
  CONSTRAINT render_job_failed_has_reason CHECK (status <> 'FAILED' OR failure_reason IS NOT NULL),
  CONSTRAINT render_job_started_shape CHECK ((status = 'QUEUED') = (started_at IS NULL) OR status = 'FAILED'),
  CONSTRAINT render_job_finished_shape CHECK ((status IN ('SUCCEEDED', 'FAILED')) = (finished_at IS NOT NULL))
);
CREATE INDEX render_job_open ON render_job (status, created_at) WHERE status IN ('QUEUED', 'RUNNING');
CREATE INDEX render_job_by_output ON render_job (tenant_id, output_asset_id) WHERE output_asset_id IS NOT NULL;

COMMENT ON TABLE render_job IS 'F4 渲染任务（F4-01 至 F4-07）：用品牌模板加实拍图加事实文字程序排版，不用图像生成模型。一张卡片（多图帖每页一个任务）或一条 15–30 秒轮播短视频。成功必须文字与事实值逐字一致、平台规格校验通过、含 AI 素材时已写机器可读标记。带成本与幂等键；商户只读，由平台角色（渲染工作流）写。清理依据：随租户删除';
COMMENT ON COLUMN render_job.status IS 'QUEUED 排队 → RUNNING 渲染中 → SUCCEEDED 成功 / FAILED 失败（终态）；排队中也可能直接失败';
COMMENT ON COLUMN render_job.cost_micros IS '渲染的成本，单位是美元的百万分之一（ADR-0006）；向商户扣费由 A5 按价目另记';
COMMENT ON COLUMN render_job.music_track_id IS 'F4-05 只用取得授权的曲库（R-138 外键到 music_track）';

CREATE FUNCTION trg_render_job_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  t record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'QUEUED' THEN
      RAISE EXCEPTION '渲染任务只能从“排队”建起';
    END IF;
    IF num_nonnulls(NEW.text_check, NEW.text_check_detail, NEW.spec_check, NEW.spec_check_detail, NEW.output_asset_id, NEW.failure_reason) <> 0
       OR NEW.ai_marker_written THEN
      RAISE EXCEPTION '渲染结果由后面的流转写，不能建任务时就带上';
    END IF;
    SELECT m.kind, m.status, m.aspect_ratios INTO t FROM media_template m WHERE m.id = NEW.template_id;
    IF FOUND THEN
      IF t.status <> 'ACTIVE' THEN
        RAISE EXCEPTION '只能用启用中的模板渲染（模板现在是 %）', t.status;
      END IF;
      IF t.kind <> NEW.kind OR NOT (NEW.aspect_ratio = ANY (t.aspect_ratios)) THEN
        RAISE EXCEPTION '模板不支持这种类型或比例：% %', NEW.kind, NEW.aspect_ratio;
      END IF;
    END IF;
    NEW.started_at := NULL;
    NEW.finished_at := NULL;
    RETURN NEW;
  END IF;

  IF ROW(NEW.id, NEW.tenant_id, NEW.template_id, NEW.kind, NEW.aspect_ratio, NEW.target_platform, NEW.input, NEW.duration_seconds,
         NEW.music_track_id, NEW.contains_ai_media, NEW.idempotency_key, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.template_id, OLD.kind, OLD.aspect_ratio, OLD.target_platform, OLD.input, OLD.duration_seconds,
         OLD.music_track_id, OLD.contains_ai_media, OLD.idempotency_key, OLD.created_at) THEN
    RAISE EXCEPTION '渲染任务的输入不可改；要换输入另建一个任务（新的幂等键）';
  END IF;
  IF OLD.status IN ('SUCCEEDED', 'FAILED') THEN
    RAISE EXCEPTION '已结束的渲染任务不能再改';
  END IF;
  -- 开始与结束的时间只由下面的流转来盖
  NEW.started_at := OLD.started_at;
  NEW.finished_at := OLD.finished_at;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'QUEUED' AND NEW.status = 'RUNNING' THEN
      NEW.started_at := now();
    ELSIF OLD.status = 'RUNNING' AND NEW.status IN ('SUCCEEDED', 'FAILED') THEN
      NEW.finished_at := now();
    ELSIF OLD.status = 'QUEUED' AND NEW.status = 'FAILED' THEN
      NEW.finished_at := now();
    ELSE
      RAISE EXCEPTION '渲染任务不允许从 % 变成 %', OLD.status, NEW.status;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER render_job_guard BEFORE INSERT OR UPDATE ON render_job
  FOR EACH ROW EXECUTE FUNCTION trg_render_job_guard();
CREATE TRIGGER render_job_touch_updated_at BEFORE UPDATE ON render_job
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 商户只读：渲染结果（尤其文字比对的结论）由程序写
SELECT app_secure_tenant_table('render_job', 'SELECT');

-- ---------------------------------------------------------------------
-- 3. video_job：生成式视频
-- ---------------------------------------------------------------------
CREATE TABLE video_job (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  source_asset_id       uuid NOT NULL,                       -- 首帧用的实拍图（B 域 asset，外键集成时加）
  model_endpoint_id     uuid NOT NULL REFERENCES model_endpoint(id),   -- F4-10 商户看到并选定的具体视频模型
  params                jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(params) = 'object'),   -- 运动方式、镜头等生成参数；不放个人数据
  duration_seconds      int NOT NULL CHECK (duration_seconds BETWEEN 1 AND 60),   -- 按秒计费
  aspect_ratio          text NOT NULL CHECK (aspect_ratio IN ('1:1', '4:5', '9:16', '16:9', '2:3')),
  estimated_cost_micros bigint NOT NULL CHECK (estimated_cost_micros >= 0),   -- 生成前显示给商户的预估成本，美元的百万分之一
  idempotency_key       text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  status                text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
  requested_by          uuid REFERENCES user_account(id),   -- 发起的商户成员；程序提议的为空
  confirmed_by          uuid REFERENCES user_account(id),   -- 看过费用后确认生成的商户成员（F4-09：每条都要商户确认）
  confirmed_at          timestamptz,
  provider_job_id       text CHECK (provider_job_id IS NULL OR length(btrim(provider_job_id)) BETWEEN 1 AND 200),   -- 视频模型供应商那边的任务编号
  integrity_check       text CHECK (integrity_check IN ('PASSED', 'FAILED')),   -- 抽帧与实拍图比对：不得改变产品外观
  integrity_detail      jsonb CHECK (integrity_detail IS NULL OR jsonb_typeof(integrity_detail) = 'object'),
  ai_marker_written     boolean NOT NULL DEFAULT false,      -- 产出已写入 AI 生成标记（F4-07、F4-09）
  output_asset_id       uuid,                                -- 生成的视频（B 域 asset，来源 AI_GENERATED；外键集成时加）
  cost_micros           bigint CHECK (cost_micros >= 0),     -- 实际成本，美元的百万分之一
  failure_reason        text CHECK (failure_reason IS NULL OR failure_reason ~ '^[a-z][a-z0-9_]{1,63}$'),
  created_at            timestamptz NOT NULL DEFAULT now(),
  started_at            timestamptz,
  finished_at           timestamptz,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, output_asset_id),          -- 供帖子素材连同产出一起引用
  UNIQUE (tenant_id, idempotency_key),              -- 同一个幂等键只生成一次，重试不会重复扣费
  CONSTRAINT video_job_confirm_pair CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL)),
  -- 没有商户确认，不会开始生成
  CONSTRAINT video_job_confirmed_before_run CHECK (status IN ('DRAFT', 'CANCELLED') OR confirmed_at IS NOT NULL),
  -- 成功 = 有产出 + 抽帧比对通过 + 已写 AI 标记 + 记了实际成本（没做比对的空值也不算通过）
  CONSTRAINT video_job_succeeded_shape CHECK (
    status <> 'SUCCEEDED'
    OR (output_asset_id IS NOT NULL AND integrity_check IS NOT DISTINCT FROM 'PASSED' AND ai_marker_written AND cost_micros IS NOT NULL)),
  CONSTRAINT video_job_output_only_succeeded CHECK (output_asset_id IS NULL OR status = 'SUCCEEDED'),
  CONSTRAINT video_job_failed_has_reason CHECK (status <> 'FAILED' OR failure_reason IS NOT NULL),
  CONSTRAINT video_job_finished_shape CHECK ((status IN ('SUCCEEDED', 'FAILED', 'CANCELLED')) = (finished_at IS NOT NULL))
);
-- 供应商回调按它找到任务；同一个供应商任务只对应一行
CREATE UNIQUE INDEX video_job_provider_job_uq ON video_job (model_endpoint_id, provider_job_id) WHERE provider_job_id IS NOT NULL;
CREATE INDEX video_job_open ON video_job (status, created_at) WHERE status IN ('QUEUED', 'RUNNING');
CREATE INDEX video_job_by_tenant ON video_job (tenant_id, created_at DESC);

COMMENT ON TABLE video_job IS 'F4 生成式视频（F4-09、F4-10，决策 77）：用商户的实拍图作首帧，经适配器调商户选定的视频模型。生成前显示费用，每条都要商户本人确认才开始；成功必须抽帧比对通过（不得改变产品外观）并写入 AI 生成标记；用到它的帖子不进全自动。带预估与实际成本和幂等键。清理依据：随租户删除';
COMMENT ON COLUMN video_job.status IS 'DRAFT 待商户确认 → QUEUED 已确认排队 → RUNNING 生成中 → SUCCEEDED 成功 / FAILED 失败；DRAFT、QUEUED 可取消（CANCELLED）。确认只能由商户成员本人做；生成的推进只能由程序做';
COMMENT ON COLUMN video_job.estimated_cost_micros IS 'F4-09 生成前显示的预估成本（美元的百万分之一）；确认之后不可改。向商户扣费按 A5 的价目加同一加价率（决策 66）另记';

CREATE FUNCTION trg_video_job_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  is_member boolean := f_is_member_session();
  changed text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION '生成式视频只能从“待确认”建起：商户看过费用、确认之后才开始';
    END IF;
    IF num_nonnulls(NEW.confirmed_by, NEW.confirmed_at, NEW.provider_job_id, NEW.integrity_check, NEW.integrity_detail,
                    NEW.output_asset_id, NEW.cost_micros, NEW.failure_reason) <> 0 OR NEW.ai_marker_written THEN
      RAISE EXCEPTION '确认与生成结果由后面的流转写，不能建任务时就带上';
    END IF;
    IF is_member THEN
      NEW.requested_by := app_user_id();
    END IF;
    NEW.started_at := NULL;
    NEW.finished_at := NULL;
    RETURN NEW;
  END IF;

  IF ROW(NEW.id, NEW.tenant_id, NEW.idempotency_key, NEW.requested_by, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.idempotency_key, OLD.requested_by, OLD.created_at) THEN
    RAISE EXCEPTION '生成式视频任务的租户、幂等键和发起人不可改';
  END IF;
  IF OLD.status IN ('SUCCEEDED', 'FAILED', 'CANCELLED') THEN
    RAISE EXCEPTION '已结束的生成式视频任务不能再改';
  END IF;
  -- 输入（含预估费用）只在待确认时能改：商户确认的就是这一份
  IF OLD.status <> 'DRAFT'
     AND ROW(NEW.source_asset_id, NEW.model_endpoint_id, NEW.params, NEW.duration_seconds, NEW.aspect_ratio, NEW.estimated_cost_micros)
         IS DISTINCT FROM ROW(OLD.source_asset_id, OLD.model_endpoint_id, OLD.params, OLD.duration_seconds, OLD.aspect_ratio, OLD.estimated_cost_micros) THEN
    RAISE EXCEPTION '确认之后输入和预估费用不可改；要改请取消后重新发起';
  END IF;
  -- 商户成员发起之后只能改状态（确认、取消）：重新估价、生成结果都由程序写
  IF is_member THEN
    changed := f_changed_columns(to_jsonb(OLD) - 'updated_at', to_jsonb(NEW) - 'updated_at');
    IF NOT changed <@ ARRAY['status'] THEN
      RAISE EXCEPTION '商户只能确认或取消；输入、预估费用与生成结果由程序写：%', changed USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  -- 确认、开始、结束的人与时间只由下面的流转来盖
  NEW.confirmed_by := OLD.confirmed_by;
  NEW.confirmed_at := OLD.confirmed_at;
  NEW.started_at := OLD.started_at;
  NEW.finished_at := OLD.finished_at;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'DRAFT' AND NEW.status = 'QUEUED' THEN
      IF NOT is_member THEN
        RAISE EXCEPTION '生成式视频每条都要商户本人确认（F4-09），程序不能代为确认' USING ERRCODE = 'insufficient_privilege';
      END IF;
      NEW.confirmed_by := app_user_id();
      NEW.confirmed_at := now();
    ELSIF OLD.status IN ('DRAFT', 'QUEUED') AND NEW.status = 'CANCELLED' THEN
      NEW.finished_at := now();
    ELSIF (OLD.status = 'QUEUED' AND NEW.status IN ('RUNNING', 'FAILED')) OR (OLD.status = 'RUNNING' AND NEW.status IN ('SUCCEEDED', 'FAILED')) THEN
      IF is_member THEN
        RAISE EXCEPTION '生成的推进只能由程序做' USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF NEW.status = 'RUNNING' THEN
        NEW.started_at := now();
      ELSE
        NEW.finished_at := now();
      END IF;
    ELSE
      RAISE EXCEPTION '生成式视频任务不允许从 % 变成 %', OLD.status, NEW.status;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER video_job_guard BEFORE INSERT OR UPDATE ON video_job
  FOR EACH ROW EXECUTE FUNCTION trg_video_job_guard();
CREATE TRIGGER video_job_touch_updated_at BEFORE UPDATE ON video_job
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 商户可以发起、确认、取消；不能删（扣费与成本要留底）
SELECT app_secure_tenant_table('video_job', 'SELECT, INSERT, UPDATE');

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('media_template', 'PLATFORM', 'F4', false, false, '卡片与轮播短视频的版式；平台数据，商户可读；启用后冻结，改版出新版本'),
  ('render_job', 'TENANT', 'F4', false, false, '程序排版渲染；成功必须文字逐字一致、规格通过、AI 素材已标记；带成本与幂等键；商户只读'),
  ('video_job', 'TENANT', 'F4', false, false, '生成式视频；每条商户本人确认后才生成；成功必须抽帧比对通过并已标记；带预估与实际成本和幂等键');

-- 授权曲库的最小夹具：渲染任务外键指向它
SET LOCAL ROLE app_platform;
INSERT INTO music_track (id, track_code, title, license_note) VALUES
  ('e7100000-0000-4000-8000-000000000001', 'track_calm_01', 'Calm', '授权曲库：内部授权');
RESET ROLE;
