-- =====================================================================
-- 0105_a1_auth.sql · A1 注册与登录
-- 方案 §6“新增 session、auth_factor、invite_code、login_event”；A1-01 至 A1-15。
--
-- 登录发生在选定租户之前，没有租户上下文，app_user 用不上。所以另设一个行级安全角色：
--   app_auth  认证流程专用，不能登录。只碰身份相关的表，而且只有最小权限：
--               user_account   查找、新建；本人的邮箱、手机号、验证时间可改
--               session        按令牌哈希查找；只能给当前用户建、改当前用户的
--               auth_factor    只能读写当前用户的
--               login_event    只能追加
--               invite_code    查验、核销（只能动“已用次数”这一列）
--             成员邀请与成员表的权限在 0110 里给。它读不到任何业务数据。
--   “当前用户”指 app.user_id：认证流程认出是谁之后设置它，策略用 app_user_id() 限定。
--
-- 身份服务用 Logto 时（A1-13），这里的表是镜像：user_account.idp_subject 对上它的用户编号，
-- auth_factor 不存密钥、只记“有这个因子”（idp_ref）。本机档位的 builtin 实现则把密钥的密文存在这里。
-- =====================================================================

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_auth') THEN CREATE ROLE app_auth NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO app_auth;
GRANT EXECUTE ON FUNCTION app_user_id() TO app_auth;
-- 库所有者能切过去做数据修复和测试，但不继承它的权限（与 0006 对另外三个角色的做法一致）
GRANT app_auth TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
-- 还差一步，留给集成时做：把 app_auth 授予 app_login_admin、app_login_ops、app_login
--   GRANT app_auth TO app_login_admin, app_login_ops, app_login WITH INHERIT FALSE, SET TRUE;
-- 这一句必须和 src/connect.ts 的 DB_ENTRIES、src/client.ts 的入口、tests/invariants.test.ts 里
-- “各登录角色只能切到哪几个角色”的清单同一次改：它们现在把清单写死了，单独加这一句会让那两处的核对失败。

-- ---------- user_account：镜像身份服务，记下验证状态 ----------
ALTER TABLE user_account
  ADD COLUMN idp_subject       text,
  ADD COLUMN email_verified_at timestamptz,
  ADD COLUMN phone_verified_at timestamptz,
  ADD COLUMN time_zone         text CHECK (time_zone ~ '^[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+){0,2}$'),
  ADD COLUMN invite_code_id    uuid;
ALTER TABLE user_account ADD CONSTRAINT user_account_verified_needs_address
  CHECK ((email_verified_at IS NULL OR email IS NOT NULL) AND (phone_verified_at IS NULL OR phone IS NOT NULL));
CREATE UNIQUE INDEX user_account_idp_subject_uq ON user_account (idp_subject) WHERE idp_subject IS NOT NULL;

COMMENT ON TABLE user_account IS 'A1 全局身份：一个人可以属于多个租户。只对本人和同租户成员可见；身份服务（Logto）里账号的镜像。清理依据：账号注销时逐列抹掉个人数据';
COMMENT ON COLUMN user_account.email IS 'PII：登录邮箱';
COMMENT ON COLUMN user_account.phone IS 'PII：登录手机号（E.164）';
COMMENT ON COLUMN user_account.display_name IS 'PII：姓名或称呼';
COMMENT ON COLUMN user_account.idp_subject IS 'A1-13 身份服务里的用户编号；本机档位的 builtin 实现下为空';
COMMENT ON COLUMN user_account.email_verified_at IS 'A1-01 邮箱验证通过的时刻。T0 的含义就是“邮箱已验证”（A4-01）';
COMMENT ON COLUMN user_account.phone_verified_at IS 'A1-15 手机号验证通过的时刻';
COMMENT ON COLUMN user_account.time_zone IS 'A1-04 用户时区（IANA 名称）；时间按它显示，通知按它避开免打扰时段';
COMMENT ON COLUMN user_account.invite_code_id IS 'A1-10 注册时用的内测邀请码；经成员邀请加入的人为空。写入这一列就算核销一次（见下面的触发器）';

-- 认证流程：按邮箱、手机号、身份服务编号查找；新建；验证通过后改本人的那几列
CREATE POLICY auth_lookup ON user_account FOR SELECT TO app_auth USING (true);
CREATE POLICY auth_register ON user_account FOR INSERT TO app_auth WITH CHECK (true);
CREATE POLICY auth_self_update ON user_account FOR UPDATE TO app_auth
  USING (id = app_user_id()) WITH CHECK (id = app_user_id());
GRANT SELECT, INSERT ON user_account TO app_auth;
GRANT UPDATE (email, phone, email_verified_at, phone_verified_at, idp_subject) ON user_account TO app_auth;

-- 商户请求里只能改本人的资料列。邮箱、手机号、验证时间要先过验证，只有认证流程能写
REVOKE UPDATE ON user_account FROM app_user;
GRANT UPDATE (display_name, preferred_locale, time_zone) ON user_account TO app_user;

-- ---------- legal_acceptance：五类法律文件，记下来源地址；接受记录不许改 ----------
-- 取值：基线的 AI_NOTICE 改名 AI_TERMS（AI 使用条款），加 AUP（可接受使用政策）。
-- 新值不在旧约束里，所以先撤旧约束、映射旧值、再加新约束。
DO $$
DECLARE
  c text;
  n int := 0;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'legal_acceptance'::regclass AND con.contype = 'c'
      AND con.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = con.conrelid AND a.attname = 'doc_type')]
  LOOP
    EXECUTE format('ALTER TABLE legal_acceptance DROP CONSTRAINT %I', c);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN RAISE EXCEPTION 'legal_acceptance.doc_type 上应当恰好有一条 CHECK 约束，实际找到 % 条', n; END IF;
END $$;
SET LOCAL ROLE app_platform;
UPDATE legal_acceptance SET doc_type = 'AI_TERMS' WHERE doc_type = 'AI_NOTICE';
RESET ROLE;
ALTER TABLE legal_acceptance ADD CONSTRAINT legal_acceptance_doc_type_check
  CHECK (doc_type IN ('TERMS', 'PRIVACY', 'DPA', 'AI_TERMS', 'AUP'));
ALTER TABLE legal_acceptance ADD COLUMN ip inet;

-- 接受记录是签约的证据：谁也不能改；商户不能删。平台保留删除权，只用于保留期清理和租户删除
REVOKE UPDATE, DELETE ON legal_acceptance FROM app_user;
REVOKE UPDATE ON legal_acceptance FROM app_platform;

COMMENT ON TABLE legal_acceptance IS 'A1-09 法律文件的接受记录：服务条款、隐私政策、数据处理协议、AI 使用条款、可接受使用政策，各有版本号；文件更新后要重新接受。记录不可改。清理依据：accepted_at';
COMMENT ON COLUMN legal_acceptance.doc_type IS 'TERMS 服务条款；PRIVACY 隐私政策；DPA 数据处理协议；AI_TERMS AI 使用条款；AUP 可接受使用政策';
COMMENT ON COLUMN legal_acceptance.ip IS 'PII：接受时的来源地址';

-- ---------- invite_code：内测邀请码（A1-10） ----------
CREATE TABLE invite_code (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash   bytea NOT NULL UNIQUE CHECK (octet_length(code_hash) = 32),  -- 邀请码的 SHA-256；明文只在生成时给运营看一次
  code_hint   text CHECK (length(code_hint) <= 8),                         -- 末几位，运营台里辨认用
  note        text,                                                        -- 发给谁、哪一批
  max_uses    int NOT NULL DEFAULT 1 CHECK (max_uses >= 1),                -- 限次数
  used_count  int NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  expires_at  timestamptz,                                                 -- 限有效期；为空不过期
  disabled_at timestamptz,                                                 -- 运营手工作废
  created_by  uuid REFERENCES user_account(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invite_code_not_over_used CHECK (used_count <= max_uses)
);
COMMENT ON TABLE invite_code IS 'A1-10 内测邀请码：R1 只接受邀请码注册，可限次数与有效期。只存哈希；核销由数据库计数，超次、过期、作废的码用不了';

-- 核销规则写在数据库里：一次加一，只增不减；过期、作废的不能再用；超过次数由 CHECK 拦
CREATE FUNCTION trg_invite_code_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code_hash IS DISTINCT FROM OLD.code_hash THEN
    RAISE EXCEPTION '邀请码本身不可改，作废后另发一个';
  END IF;
  IF NEW.used_count < OLD.used_count THEN
    RAISE EXCEPTION '邀请码的已用次数只增不减';
  END IF;
  IF NEW.used_count > OLD.used_count THEN
    IF NEW.used_count <> OLD.used_count + 1 THEN RAISE EXCEPTION '邀请码一次只能核销一次'; END IF;
    IF OLD.disabled_at IS NOT NULL THEN RAISE EXCEPTION '邀请码已作废'; END IF;
    IF OLD.expires_at IS NOT NULL AND OLD.expires_at <= now() THEN RAISE EXCEPTION '邀请码已过期'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invite_code_guard BEFORE UPDATE ON invite_code
  FOR EACH ROW EXECUTE FUNCTION trg_invite_code_guard();

SELECT app_secure_platform_table('invite_code');
CREATE POLICY auth_lookup ON invite_code FOR SELECT TO app_auth USING (true);
CREATE POLICY auth_redeem ON invite_code FOR UPDATE TO app_auth USING (true) WITH CHECK (true);
GRANT SELECT ON invite_code TO app_auth;
GRANT UPDATE (used_count) ON invite_code TO app_auth;

-- 带着邀请码建账号，就在同一个事务里核销一次：重放同一次注册会先撞上邮箱或手机号的唯一键，不会多扣
ALTER TABLE user_account ADD CONSTRAINT user_account_invite_code_id_fkey
  FOREIGN KEY (invite_code_id) REFERENCES invite_code (id);
CREATE FUNCTION trg_user_account_redeem_invite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE invite_code SET used_count = used_count + 1 WHERE id = NEW.invite_code_id;
  IF NOT FOUND THEN RAISE EXCEPTION '邀请码不存在或当前角色无权核销'; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER user_account_redeem_invite AFTER INSERT ON user_account
  FOR EACH ROW WHEN (NEW.invite_code_id IS NOT NULL) EXECUTE FUNCTION trg_user_account_redeem_invite();
-- 账号建好之后，邀请码这一列不再变（没有哪个角色需要改它；防止借改这一列绕过计数）
CREATE FUNCTION trg_user_account_invite_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '账号用的邀请码不可改';
END $$;
CREATE TRIGGER user_account_invite_immutable BEFORE UPDATE OF invite_code_id ON user_account
  FOR EACH ROW WHEN (NEW.invite_code_id IS DISTINCT FROM OLD.invite_code_id) EXECUTE FUNCTION trg_user_account_invite_immutable();

-- ---------- session：服务端会话（A1-05、A1-07） ----------
CREATE TABLE session (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES user_account(id) ON DELETE CASCADE,
  app              text NOT NULL DEFAULT 'ADMIN' CHECK (app IN ('ADMIN', 'OPS')),     -- 商户后台与运营台各用各的域名和 Cookie，会话互不通用
  token_hash       bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),       -- 会话令牌的 SHA-256；令牌本身只在 Cookie 里
  login_method     text NOT NULL CHECK (login_method IN ('EMAIL_CODE', 'PHONE_CODE', 'GOOGLE', 'APPLE', 'WECHAT')),
  mfa_verified_at  timestamptz,                                                       -- 两步验证通过的时刻（A1-06）；运营台的会话必须有
  reauth_at        timestamptz,                                                       -- 最近一次“敏感操作再验证”（A1-07）
  ip               inet,
  country          char(2) CHECK (country ~ '^[A-Z]{2}$'),
  user_agent       text,
  device_label     text,                                                              -- 设备管理页上显示的名字，例如“iPhone · Safari”
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_seen_at     timestamptz NOT NULL DEFAULT now(),
  idle_expires_at  timestamptz NOT NULL,                                              -- 空闲过期：每次活动往后推
  expires_at       timestamptz NOT NULL,                                              -- 最长有效期：建会话时定死
  revoked_at       timestamptz,
  revoked_reason   text CHECK (revoked_reason IN ('LOGOUT', 'KICKED', 'MEMBER_REMOVED', 'MEMBER_SUSPENDED', 'SECURITY', 'ROTATED')),
  CONSTRAINT session_max_60_days CHECK (expires_at - created_at <= interval '60 days'),
  CONSTRAINT session_idle_14_days CHECK (idle_expires_at - last_seen_at <= interval '14 days' AND idle_expires_at <= expires_at),
  CONSTRAINT session_revoked_has_reason CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL)),
  CONSTRAINT session_ops_requires_mfa CHECK (app <> 'OPS' OR mfa_verified_at IS NOT NULL)
);
CREATE INDEX session_by_user ON session (user_id, created_at DESC);
CREATE INDEX session_expiry ON session (expires_at);

COMMENT ON TABLE session IS 'A1-05 服务端会话：只存令牌的哈希。空闲 14 天、最长 60 天过期；可逐个吊销（踢掉设备、成员被移除）。清理依据：expires_at';
COMMENT ON COLUMN session.ip IS 'PII：建立会话时的来源地址';
COMMENT ON COLUMN session.user_agent IS 'PII：浏览器标识';
COMMENT ON COLUMN session.country IS 'A1-04 建立会话时所在的国家；异地登录提醒按它比对';

-- 归属、令牌、最长有效期建好就不能动；吊销是终局
CREATE FUNCTION trg_session_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.user_id, NEW.app, NEW.token_hash, NEW.created_at, NEW.expires_at)
     IS DISTINCT FROM ROW(OLD.user_id, OLD.app, OLD.token_hash, OLD.created_at, OLD.expires_at) THEN
    RAISE EXCEPTION '会话的归属、令牌和最长有效期不可改；要换就吊销旧的、另建新的';
  END IF;
  IF OLD.revoked_at IS NOT NULL
     AND ROW(NEW.revoked_at, NEW.revoked_reason, NEW.idle_expires_at, NEW.mfa_verified_at, NEW.reauth_at)
         IS DISTINCT FROM ROW(OLD.revoked_at, OLD.revoked_reason, OLD.idle_expires_at, OLD.mfa_verified_at, OLD.reauth_at) THEN
    RAISE EXCEPTION '已吊销的会话不能恢复';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER session_guard BEFORE UPDATE ON session
  FOR EACH ROW EXECUTE FUNCTION trg_session_guard();

SELECT app_secure_platform_table('session');
-- 按令牌哈希查找发生在认出用户之前，所以读不设限；写只能是当前用户的
CREATE POLICY auth_lookup ON session FOR SELECT TO app_auth USING (true);
CREATE POLICY auth_create ON session FOR INSERT TO app_auth WITH CHECK (user_id = app_user_id());
CREATE POLICY auth_touch ON session FOR UPDATE TO app_auth
  USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT ON session TO app_auth;
GRANT UPDATE (last_seen_at, idle_expires_at, mfa_verified_at, reauth_at, revoked_at, revoked_reason) ON session TO app_auth;

-- ---------- auth_factor：两步验证的因子与恢复码（A1-06、A1-08） ----------
CREATE TABLE auth_factor (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES user_account(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('TOTP', 'PASSKEY', 'RECOVERY_CODE')),
  label         text,                                             -- 用户起的名字
  secret_enc    bytea,                                            -- 验证器应用的共享密钥（密文）
  credential_id bytea,                                            -- 通行密钥的凭据编号
  public_key    bytea,                                            -- 通行密钥的公钥
  sign_count    bigint NOT NULL DEFAULT 0 CHECK (sign_count >= 0),
  code_hash     bytea CHECK (octet_length(code_hash) = 32),       -- 恢复码的哈希；一个恢复码一行
  idp_ref       text,                                             -- 因子由身份服务保管时，它那边的编号；这时本表不存密钥
  verified_at   timestamptz,                                      -- 绑定时验证通过的时刻；为空表示还没启用
  last_used_at  timestamptz,
  used_at       timestamptz,                                      -- 恢复码用掉的时刻
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auth_factor_shape CHECK (
    CASE kind
      WHEN 'TOTP' THEN credential_id IS NULL AND public_key IS NULL AND code_hash IS NULL
                       AND (secret_enc IS NOT NULL OR idp_ref IS NOT NULL)
      WHEN 'PASSKEY' THEN secret_enc IS NULL AND code_hash IS NULL
                       AND ((credential_id IS NOT NULL AND public_key IS NOT NULL) OR idp_ref IS NOT NULL)
      WHEN 'RECOVERY_CODE' THEN secret_enc IS NULL AND credential_id IS NULL AND public_key IS NULL
                       AND (code_hash IS NOT NULL OR idp_ref IS NOT NULL)
    END),
  CONSTRAINT auth_factor_used_only_recovery CHECK (used_at IS NULL OR kind = 'RECOVERY_CODE')
);
CREATE UNIQUE INDEX auth_factor_one_totp ON auth_factor (user_id) WHERE kind = 'TOTP';
CREATE UNIQUE INDEX auth_factor_passkey_uq ON auth_factor (credential_id) WHERE credential_id IS NOT NULL;
CREATE UNIQUE INDEX auth_factor_recovery_uq ON auth_factor (user_id, code_hash) WHERE code_hash IS NOT NULL;
CREATE INDEX auth_factor_by_user ON auth_factor (user_id);

COMMENT ON TABLE auth_factor IS 'A1-06 两步验证的因子（验证器应用、通行密钥）与 A1-08 的恢复码。密钥只存密文，恢复码只存哈希且只能用一次。随账号删除';
COMMENT ON COLUMN auth_factor.secret_enc IS '高敏：验证器应用的共享密钥，应用层加密后的密文';

CREATE FUNCTION trg_auth_factor_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.user_id, NEW.kind) IS DISTINCT FROM ROW(OLD.user_id, OLD.kind) THEN
    RAISE EXCEPTION '验证因子的归属和种类不可改';
  END IF;
  IF OLD.used_at IS NOT NULL AND NEW.used_at IS DISTINCT FROM OLD.used_at THEN
    RAISE EXCEPTION '恢复码只能用一次';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER auth_factor_guard BEFORE UPDATE ON auth_factor
  FOR EACH ROW EXECUTE FUNCTION trg_auth_factor_guard();

SELECT app_secure_platform_table('auth_factor');
CREATE POLICY auth_own ON auth_factor FOR ALL TO app_auth
  USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, DELETE ON auth_factor TO app_auth;
GRANT UPDATE (label, sign_count, verified_at, last_used_at, used_at) ON auth_factor TO app_auth;

-- ---------- login_event：登录与认证事件，只增不改（A1-04、A1-11、A2-09） ----------
CREATE TABLE login_event (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid REFERENCES user_account(id),               -- 认不出账号的失败尝试为空
  session_id      uuid,                                           -- 相关的会话；不设外键：会话到期会被清理，事件要留着
  event           text NOT NULL CHECK (event IN ('SIGNUP', 'LOGIN', 'LOGIN_FAILED', 'CODE_SENT', 'MFA_FAILED', 'REAUTH', 'REAUTH_FAILED',
                                                 'LOGOUT', 'SESSION_REVOKED', 'RECOVERY_CODE_USED', 'FACTOR_ADDED', 'FACTOR_REMOVED')),
  method          text CHECK (method IN ('EMAIL_CODE', 'PHONE_CODE', 'GOOGLE', 'APPLE', 'WECHAT', 'TOTP', 'PASSKEY', 'RECOVERY_CODE')),
  app             text NOT NULL DEFAULT 'ADMIN' CHECK (app IN ('ADMIN', 'OPS')),
  identifier_hash bytea CHECK (octet_length(identifier_hash) = 32), -- 登录时填的邮箱或手机号的哈希：限速和撞库检测按它数，不存明文
  failure_reason  text,                                           -- 失败原因的代码，例如 wrong_code、rate_limited
  ip              inet,
  country         char(2) CHECK (country ~ '^[A-Z]{2}$'),         -- A1-04 国家
  accept_language text,                                           -- A1-04 浏览器语言
  time_zone       text,                                           -- A1-04 时区
  user_agent      text,
  device_hash     bytea CHECK (octet_length(device_hash) = 32),   -- 设备标识的哈希（A1-03：同一设备 24 小时内最多建 3 个租户）
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT login_event_failure_has_reason CHECK (event NOT IN ('LOGIN_FAILED', 'MFA_FAILED', 'REAUTH_FAILED') OR failure_reason IS NOT NULL)
);
CREATE INDEX login_event_by_user ON login_event (user_id, created_at DESC);
CREATE INDEX login_event_by_identifier ON login_event (identifier_hash, created_at DESC) WHERE identifier_hash IS NOT NULL;
CREATE INDEX login_event_by_ip ON login_event (ip, created_at DESC);
CREATE INDEX login_event_signup_device ON login_event (device_hash, created_at DESC) WHERE event = 'SIGNUP';

COMMENT ON TABLE login_event IS 'A1-04、A1-11 登录与认证事件：注册、每次登录、失败的尝试、发出的验证码、两步验证与设备变动。只增不改；限速、撞库检测、异地登录提醒、成员最近登录（A2-09）都读它。清理依据：created_at（按审计日志的期限，不少于 24 个月）';
COMMENT ON COLUMN login_event.ip IS 'PII：来源地址';
COMMENT ON COLUMN login_event.user_agent IS 'PII：浏览器标识';
COMMENT ON COLUMN login_event.identifier_hash IS 'PII（已做哈希）：登录时填的邮箱或手机号';

SELECT app_secure_platform_table('login_event');
SELECT app_make_append_only('login_event');
-- 认证流程只能追加，连读都不给：限速计数走缓存，不靠翻这张表
CREATE POLICY auth_append ON login_event FOR INSERT TO app_auth WITH CHECK (true);
GRANT INSERT ON login_event TO app_auth;
-- 商户请求里能看本人的，以及本租户成员在商户后台的登录记录（A2-09，供所有者查看）
CREATE POLICY member_logins ON login_event FOR SELECT TO app_user
  USING (app = 'ADMIN'
         AND (user_id = app_user_id()
              OR EXISTS (SELECT 1 FROM membership m WHERE m.user_id = login_event.user_id AND m.tenant_id = app_tenant_id())));
GRANT SELECT ON login_event TO app_user;

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('invite_code', 'PLATFORM', 'A1', false, false, '内测邀请码；商户不可见，认证流程可查验与核销'),
  ('session', 'PLATFORM', 'A1', false, false, '服务端会话，只存令牌哈希；商户角色不可见，由认证流程读写'),
  ('auth_factor', 'PLATFORM', 'A1', false, false, '两步验证因子与恢复码；认证流程只能读写当前用户的'),
  ('login_event', 'PLATFORM', 'A1', true, false, '登录与认证事件，只增不改；商户可读本人和本租户成员的');
UPDATE table_registry SET note = '全局身份：只对本人和同租户成员可见。商户请求只能改资料列；认证流程可查找、新建（0105）' WHERE table_name = 'user_account';
UPDATE table_registry SET note = '法律文件的接受记录：不可改，商户不可删（0105）' WHERE table_name = 'legal_acceptance';


-- ---------- R-066：法务文档版本表（PLATFORM，A1/I5）与签字类型扩充 ----------
CREATE TABLE legal_document_version (
  doc_type               text NOT NULL CHECK (doc_type IN ('TERMS', 'DPA', 'PRIVACY', 'AI_NOTICE', 'AUP', 'SOCIAL_AUTOMATION', 'PAYMENT_TERMS')),
  version                text NOT NULL CHECK (length(btrim(version)) > 0),
  effective_at           timestamptz NOT NULL,
  requires_reacceptance  boolean NOT NULL DEFAULT false,
  summary                text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (doc_type, version)
);
SELECT app_secure_platform_table('legal_document_version', true);
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('legal_document_version', 'PLATFORM', 'A1', false, false, 'R-066 法务文档版本：条款、DPA、隐私、AI 说明、AUP、社媒自动化、支付条款；商户可读');
COMMENT ON TABLE legal_document_version IS 'A1/I5 法务文档版本（R-066）：平台维护，商户可读；签字记在 legal_acceptance';
DO $$
DECLARE c text; n int := 0;
BEGIN
  FOR c IN SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'legal_acceptance'::regclass AND con.contype = 'c'
      AND con.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = con.conrelid AND a.attname = 'doc_type')]
  LOOP EXECUTE format('ALTER TABLE legal_acceptance DROP CONSTRAINT %I', c); n := n + 1; END LOOP;
  IF n <> 1 THEN RAISE EXCEPTION 'legal_acceptance.doc_type 上应恰好一条 CHECK，实际 %', n; END IF;
END $$;
ALTER TABLE legal_acceptance ADD CONSTRAINT legal_acceptance_doc_type_check
  CHECK (doc_type IN ('TERMS', 'DPA', 'PRIVACY', 'AI_NOTICE', 'AUP', 'SOCIAL_AUTOMATION', 'PAYMENT_TERMS'));
ALTER TABLE legal_acceptance ALTER COLUMN doc_type DROP NOT NULL;
