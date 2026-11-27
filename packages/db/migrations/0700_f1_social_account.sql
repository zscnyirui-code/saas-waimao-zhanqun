-- =====================================================================
-- 0700_f1_social_account.sql · F1 社媒账号连接
-- 模块卡“数据”：social_connection、social_account；共用规范 §4“新增 social_connection、social_account……”。
-- 功能点：F1-01 接入方式、F1-02 八个平台、F1-03 租户映射、F1-04 前置检查、F1-05 健康监控、F1-06 断开、F1-07 接口抽象。
--
--   * social_connection  租户与社媒接入方的对应（F1-03、F1-07）：首期全部经聚合商 bundle.social，
--                        每个租户对应它的一个团队；同一租户同一接入方同时只有一条在用的连接，
--                        聚合商那边的一个团队同一时间只挂在一个租户名下。
--                        开通、断开有对外副作用，经工作流由平台角色写；商户只读。
--   * social_account     连接上的一个平台账号（Facebook 主页、Instagram 专业账号、LinkedIn 公司页……）。
--                        平台保存账号名称、头像、平台、状态、授权范围（F1-03）。
--                        · 令牌属 RESTRICTED（docs/SECURITY.md）：只存应用层加密后的密文（_enc），商户角色连这两列都读不到；
--                          经聚合商接入时平台不保存令牌（F1-03），数据库直接拦；断开时令牌立即抹掉。
--                          令牌列只在自建直连（provider = DIRECT，F1-09，R3）时才可能有值。
--                        · 状态：PENDING 已连上待验证（F1-04 连接后验证能否发帖）→ ACTIVE 可发帖；
--                          EXPIRING 授权即将过期、RESTRICTED 被平台限制或验证不通过、REVOKED 权限被撤销（F1-05）；
--                          任意 → DISCONNECTED 已断开（终态，重新连接另建一行）。只有 ACTIVE 且没有被暂停的账号能发帖（闸门七）。
--                        · 商户能做的只有三件事：选 TikTok 的发布方式（F3-09）、断开（F1-06）、解除自动暂停（F3-12）；
--                          健康状态、验证结果、令牌由平台角色（工作流、巡检）写，商户改不了。
--                        · 同一个平台账号同一时间只连在一个租户名下：帖子不会发到别的租户的账号上。
--   断开后取消该账号全部待发帖子（F1-06）的触发器挂在帖子表建好之后（0720）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. F 段共用的小函数
-- ---------------------------------------------------------------------
-- 当前会话是不是“商户成员本人”在操作：商户角色并且带着登录用户。
-- 工作流在商户角色下没有登录用户，算程序（与 B2、A6 的约定一致）；平台角色也算程序。
CREATE FUNCTION f_is_member_session() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT current_user = 'app_user' AND app_user_id() IS NOT NULL
$$;
COMMENT ON FUNCTION f_is_member_session() IS 'F 段：当前会话是不是商户成员本人（app_user 且带 app.user_id）。工作流在商户角色下不带登录用户，算程序';

-- 两行之间变了哪些列（按列名排序）；守卫触发器用它核对“这一方只能改哪几列”
CREATE FUNCTION f_changed_columns(o jsonb, n jsonb) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(array_agg(k ORDER BY k), '{}'::text[]) FROM jsonb_object_keys(n) AS k WHERE (n -> k) IS DISTINCT FROM (o -> k)
$$;
COMMENT ON FUNCTION f_changed_columns(jsonb, jsonb) IS 'F 段：to_jsonb(OLD) 与 to_jsonb(NEW) 之间变了的列名';

-- ---------------------------------------------------------------------
-- 1. social_connection：租户与接入方（聚合商团队）的对应
-- ---------------------------------------------------------------------
CREATE TABLE social_connection (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  -- 接入方（F1-07：内部统一为“连接、发布、删除、取数据”，聚合商只是其中一个适配器）
  provider          text NOT NULL CHECK (provider IN ('BUNDLE_SOCIAL', 'DIRECT')),
  external_team_id  text CHECK (external_team_id IS NULL OR length(btrim(external_team_id)) BETWEEN 1 AND 200),  -- 聚合商里团队的编号
  status            text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISCONNECTED')),
  connected_at      timestamptz NOT NULL DEFAULT now(),
  disconnected_at   timestamptz,
  disconnect_reason text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, provider),                 -- 供 social_account 连同接入方一起引用
  -- 经聚合商接入的，必须知道对应的是哪个团队（F1-03）
  CONSTRAINT social_connection_team_required CHECK (provider <> 'BUNDLE_SOCIAL' OR external_team_id IS NOT NULL),
  CONSTRAINT social_connection_disconnected_shape CHECK ((status = 'DISCONNECTED') = (disconnected_at IS NOT NULL))
);
-- 每个租户在一个接入方那里同时只有一条在用的连接（F1-03：一个租户对应聚合商里的一个团队）
CREATE UNIQUE INDEX social_connection_one_active ON social_connection (tenant_id, provider) WHERE status = 'ACTIVE';
-- 聚合商的一个团队同一时间只挂在一个租户名下：回调按团队找到租户
CREATE UNIQUE INDEX social_connection_team_live_uq ON social_connection (provider, external_team_id)
  WHERE external_team_id IS NOT NULL AND status = 'ACTIVE';

COMMENT ON TABLE social_connection IS 'F1 社媒连接（F1-03、F1-07）：租户与接入方的对应。首期全部经聚合商 bundle.social，每个租户对应它的一个团队；同一租户同一接入方同时只有一条在用的连接，一个团队同一时间只属于一个租户。开通与断开经工作流由平台角色写，商户只读；断开时其下账号全部断开。清理依据：随租户删除';
COMMENT ON COLUMN social_connection.provider IS 'BUNDLE_SOCIAL 聚合商 bundle.social（F1-01，R2 全部走它）；DIRECT 自建直连（F1-09，R3 才启用）';
COMMENT ON COLUMN social_connection.status IS 'ACTIVE 在用 → DISCONNECTED 已断开（终态，重新开通另建一行）';

CREATE FUNCTION trg_social_connection_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'ACTIVE' THEN
      RAISE EXCEPTION '社媒连接只能以“在用”建起';
    END IF;
    NEW.connected_at := now();
    NEW.disconnected_at := NULL;
    RETURN NEW;
  END IF;
  IF ROW(NEW.id, NEW.tenant_id, NEW.provider, NEW.external_team_id, NEW.connected_at, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.provider, OLD.external_team_id, OLD.connected_at, OLD.created_at) THEN
    RAISE EXCEPTION '社媒连接的租户、接入方和团队编号不可改；换团队就断开旧的、另建一条';
  END IF;
  IF OLD.status = 'DISCONNECTED' THEN
    RAISE EXCEPTION '已断开的社媒连接不能再动；重新开通另建一条';
  END IF;
  NEW.disconnected_at := OLD.disconnected_at;
  IF NEW.status = 'DISCONNECTED' AND OLD.status <> 'DISCONNECTED' THEN
    NEW.disconnected_at := now();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER social_connection_guard BEFORE INSERT OR UPDATE ON social_connection
  FOR EACH ROW EXECUTE FUNCTION trg_social_connection_guard();
CREATE TRIGGER social_connection_touch_updated_at BEFORE UPDATE ON social_connection
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 商户只读；开通、断开由平台角色（工作流）写
SELECT app_secure_tenant_table('social_connection', 'SELECT');

-- ---------------------------------------------------------------------
-- 2. social_account：连接上的平台账号
-- ---------------------------------------------------------------------
CREATE TABLE social_account (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  connection_id       uuid NOT NULL,
  provider            text NOT NULL,                          -- 随所属连接，由组合外键保证一致
  -- F1-02 八个平台
  platform            text NOT NULL CHECK (platform IN ('FACEBOOK', 'INSTAGRAM', 'LINKEDIN', 'PINTEREST', 'YOUTUBE', 'TIKTOK', 'X', 'THREADS')),
  external_account_id text NOT NULL CHECK (length(btrim(external_account_id)) BETWEEN 1 AND 200),  -- 接入方那边这个账号的编号
  display_name        text,                                   -- 账号名称（F1-03）
  avatar_url          text CHECK (avatar_url IS NULL OR avatar_url ~ '^https://'),  -- 头像（F1-03）
  scopes              text[] NOT NULL DEFAULT '{}' CHECK (array_position(scopes, NULL) IS NULL),   -- 授权范围（F1-03）
  status              text NOT NULL DEFAULT 'PENDING'
                      CHECK (status IN ('PENDING', 'ACTIVE', 'EXPIRING', 'RESTRICTED', 'REVOKED', 'DISCONNECTED')),
  last_error          text CHECK (last_error IS NULL OR last_error ~ '^[a-z][a-z0-9_]{1,63}$'),  -- 最近一次出问题的原因代码，例如 ig_not_professional
  auth_expires_at     timestamptz,                            -- 授权到期时间：巡检据此标 EXPIRING（F1-05）
  access_token_enc    bytea CHECK (access_token_enc IS NULL OR octet_length(access_token_enc) > 0),
  refresh_token_enc   bytea CHECK (refresh_token_enc IS NULL OR octet_length(refresh_token_enc) > 0),
  -- F3-09 TikTok 的两种方式，由商户自选：CONSENT_PREVIEW 商户看预览并勾选同意后发布；DRAFT_INBOX 发到 TikTok 草稿箱，由商户在 TikTok 里点发布
  tiktok_post_mode    text CHECK (tiktok_post_mode IN ('CONSENT_PREVIEW', 'DRAFT_INBOX')),
  -- F3-12 这个账号的自动发布被暂停：连续失败 3 次、平台发出警告、帖子被大量举报或隐藏
  paused_at           timestamptz,
  pause_reason        text CHECK (pause_reason IN ('CONSECUTIVE_FAILURES', 'PLATFORM_WARNING', 'REPORTED_OR_HIDDEN')),
  connected_by        uuid REFERENCES user_account(id),       -- 发起连接的商户成员
  connected_at        timestamptz NOT NULL DEFAULT now(),
  verified_at         timestamptz,                            -- 最近一次验证能发帖的时刻（F1-04）
  last_checked_at     timestamptz,                            -- 最近一次健康巡检（F1-05）
  disconnected_at     timestamptz,
  disconnected_by     uuid REFERENCES user_account(id),       -- 断开的商户成员；系统断开（连接整体断开）为空
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, platform),                           -- 供帖子连同平台一起引用：帖子的平台必然是账号的平台
  FOREIGN KEY (tenant_id, connection_id, provider) REFERENCES social_connection (tenant_id, id, provider),
  -- F1-03：经聚合商接入时平台不保存令牌
  CONSTRAINT social_account_aggregator_no_token CHECK (provider <> 'BUNDLE_SOCIAL' OR (access_token_enc IS NULL AND refresh_token_enc IS NULL)),
  -- 断开之后不留令牌
  CONSTRAINT social_account_disconnected_no_token CHECK (status <> 'DISCONNECTED' OR (access_token_enc IS NULL AND refresh_token_enc IS NULL)),
  -- TikTok 账号必须选定发布方式；别的平台没有这一项
  CONSTRAINT social_account_tiktok_mode CHECK ((platform = 'TIKTOK') = (tiktok_post_mode IS NOT NULL)),
  -- 验证过能发帖才算可用（F1-04）
  CONSTRAINT social_account_active_verified CHECK (status <> 'ACTIVE' OR verified_at IS NOT NULL),
  CONSTRAINT social_account_unhealthy_has_reason CHECK (status NOT IN ('RESTRICTED', 'REVOKED') OR last_error IS NOT NULL),
  CONSTRAINT social_account_disconnected_shape CHECK ((status = 'DISCONNECTED') = (disconnected_at IS NOT NULL)),
  CONSTRAINT social_account_disconnected_by_shape CHECK (disconnected_by IS NULL OR status = 'DISCONNECTED'),
  CONSTRAINT social_account_pause_pair CHECK ((paused_at IS NULL) = (pause_reason IS NULL))
);
-- 同一个平台账号同一时间只连在一个租户名下（也防止同一租户重复连接同一个账号）
CREATE UNIQUE INDEX social_account_external_live_uq ON social_account (provider, platform, external_account_id)
  WHERE status <> 'DISCONNECTED';
CREATE INDEX social_account_by_connection ON social_account (tenant_id, connection_id);
-- 巡检：即将过期的授权（F1-05）
CREATE INDEX social_account_auth_expiring ON social_account (auth_expires_at) WHERE status <> 'DISCONNECTED' AND auth_expires_at IS NOT NULL;

COMMENT ON TABLE social_account IS 'F1 社媒账号（F1-02 至 F1-06）：连接上的一个平台账号。保存名称、头像、平台、状态、授权范围；令牌属 RESTRICTED，只存密文、商户读不到，经聚合商接入时不保存令牌，断开即抹掉。同一个平台账号同一时间只属于一个租户。商户只能选 TikTok 发布方式、断开、解除自动暂停；健康状态与验证由平台角色写。清理依据：随租户删除；断开时令牌即抹掉，名称与头像随断开时间 disconnected_at 由保留期任务清理';
COMMENT ON COLUMN social_account.display_name IS 'PII：账号名称；个体经营的商户可能用的是个人账号';
COMMENT ON COLUMN social_account.avatar_url IS 'PII：头像地址；个人账号的头像可能是本人照片';
COMMENT ON COLUMN social_account.access_token_enc IS '高敏（RESTRICTED）：访问令牌，应用层加密后的密文；不进日志、不进模型；商户角色无权读取。经聚合商接入时必须为空（F1-03），只在自建直连（F1-09）时使用';
COMMENT ON COLUMN social_account.refresh_token_enc IS '高敏（RESTRICTED）：刷新令牌，应用层加密后的密文；规则同 access_token_enc';
COMMENT ON COLUMN social_account.status IS 'PENDING 已连上待验证（F1-04）→ ACTIVE 验证通过可发帖；ACTIVE ⇄ EXPIRING 授权即将过期 / RESTRICTED 被平台限制或验证不通过 / REVOKED 权限被撤销（F1-05，三者都暂停该账号的自动发布）；任意 → DISCONNECTED 已断开（终态）。只有 ACTIVE 且没有暂停的账号能发帖';
COMMENT ON COLUMN social_account.tiktok_post_mode IS 'F3-09（决策 49）TikTok 的发布方式，商户自选：CONSENT_PREVIEW 每条看预览勾选同意后才发；DRAFT_INBOX 发到 TikTok 草稿箱，由商户在 TikTok 里点发布。只有 TikTok 账号有这一项';
COMMENT ON COLUMN social_account.pause_reason IS 'F3-12 自动暂停的原因：CONSECUTIVE_FAILURES 连续失败 3 次；PLATFORM_WARNING 平台发出警告；REPORTED_OR_HIDDEN 帖子被大量举报或隐藏。由程序设置，商户可以解除';

CREATE FUNCTION trg_social_account_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_conn_status text;
  changed text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION '社媒账号只能从“待验证”建起，验证通过后再改成可用（F1-04）';
    END IF;
    -- 找不到（别的租户的、不存在的）交给组合外键拒绝
    SELECT c.status INTO v_conn_status FROM social_connection c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.connection_id;
    IF v_conn_status <> 'ACTIVE' THEN
      RAISE EXCEPTION '所属的社媒连接已断开，不能再挂账号';
    END IF;
    NEW.connected_at := now();
    NEW.verified_at := NULL;
    NEW.disconnected_at := NULL;
    NEW.disconnected_by := NULL;
    RETURN NEW;
  END IF;

  IF ROW(NEW.id, NEW.tenant_id, NEW.connection_id, NEW.provider, NEW.platform, NEW.external_account_id, NEW.connected_by, NEW.connected_at, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.connection_id, OLD.provider, OLD.platform, OLD.external_account_id, OLD.connected_by, OLD.connected_at, OLD.created_at) THEN
    RAISE EXCEPTION '社媒账号的租户、连接、平台和外部编号不可改；换账号就断开旧的、另建一行';
  END IF;
  IF OLD.status = 'DISCONNECTED' THEN
    RAISE EXCEPTION '已断开的社媒账号不能再动；重新连接另建一行';
  END IF;

  -- 商户角色（成员本人或租户里的工作流）只有三件事可做；列级授权已经挡住了别的列，这里管取值
  IF current_user = 'app_user' THEN
    changed := f_changed_columns(to_jsonb(OLD) - 'updated_at', to_jsonb(NEW) - 'updated_at');
    IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status <> 'DISCONNECTED' THEN
      RAISE EXCEPTION '商户只能断开账号；健康状态由平台巡检写' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.paused_at IS NOT NULL AND ROW(NEW.paused_at, NEW.pause_reason) IS DISTINCT FROM ROW(OLD.paused_at, OLD.pause_reason) THEN
      RAISE EXCEPTION '商户只能解除自动暂停，不能设置暂停原因' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT changed <@ ARRAY['tiktok_post_mode', 'status', 'paused_at', 'pause_reason'] THEN
      RAISE EXCEPTION '商户不能改社媒账号的这些列：%', changed USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  -- 验证与断开的时间只由下面的流转来盖
  NEW.disconnected_at := OLD.disconnected_at;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'PENDING' THEN
      RAISE EXCEPTION '社媒账号不能退回“待验证”';
    ELSIF NEW.status = 'ACTIVE' THEN
      -- 重新验证通过：没带验证时间就记成现在；原因代码清掉
      IF NEW.verified_at IS NOT DISTINCT FROM OLD.verified_at THEN
        NEW.verified_at := now();
      END IF;
      NEW.last_error := NULL;
    ELSIF NEW.status = 'DISCONNECTED' THEN
      NEW.disconnected_at := now();
      NEW.access_token_enc := NULL;
      NEW.refresh_token_enc := NULL;
      IF f_is_member_session() THEN
        NEW.disconnected_by := app_user_id();
      END IF;
    END IF;
  END IF;
  IF NEW.status <> 'DISCONNECTED' THEN
    NEW.disconnected_by := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER social_account_guard BEFORE INSERT OR UPDATE ON social_account
  FOR EACH ROW EXECUTE FUNCTION trg_social_account_guard();
CREATE TRIGGER social_account_touch_updated_at BEFORE UPDATE ON social_account
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 连接整体断开：其下的账号全部断开（账号断开再触发取消待发帖子，见 0720）
CREATE FUNCTION trg_social_connection_cascade() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE social_account a SET status = 'DISCONNECTED'
  WHERE a.tenant_id = NEW.tenant_id AND a.connection_id = NEW.id AND a.status <> 'DISCONNECTED';
  RETURN NULL;
END $$;
CREATE TRIGGER social_connection_cascade AFTER UPDATE OF status ON social_connection
  FOR EACH ROW WHEN (NEW.status = 'DISCONNECTED' AND OLD.status <> 'DISCONNECTED')
  EXECUTE FUNCTION trg_social_connection_cascade();

-- 商户：读得到除令牌以外的列；只能改发布方式、断开、解除暂停。连接、验证、巡检、令牌由平台角色写
SELECT app_secure_tenant_table('social_account', '');
GRANT SELECT (id, tenant_id, connection_id, provider, platform, external_account_id, display_name, avatar_url, scopes, status,
              last_error, auth_expires_at, tiktok_post_mode, paused_at, pause_reason, connected_by, connected_at, verified_at,
              last_checked_at, disconnected_at, disconnected_by, created_at, updated_at)
  ON social_account TO app_user;
GRANT UPDATE (tiktok_post_mode, status, paused_at, pause_reason) ON social_account TO app_user;

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('social_connection', 'TENANT', 'F1', false, false, '租户与聚合商团队的对应；同一租户同一接入方一条在用；商户只读，平台写'),
  ('social_account', 'TENANT', 'F1', false, false, '平台账号；令牌存密文且商户读不到，经聚合商时不存令牌；商户只能选 TikTok 方式、断开、解除暂停');
