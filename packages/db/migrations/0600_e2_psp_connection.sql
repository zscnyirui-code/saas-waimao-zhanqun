-- =====================================================================
-- 0600_e2_psp_connection.sql · E2 支付机构连接
-- 模块卡“数据”：psp_connection、psp_capability、payout_account（共用规范 §4 同一行）；另有 E2-13 的
-- payment_link（共用规范 §4“新增 payment_link：贴付款链接或收款码”）和它要求的域名白名单 payment_link_domain。
--
--   * psp_connection  商户自己的支付机构账户的接口级连接（E2-06）。记下走哪个适配器（E2-11、E2-16）：
--                     PayPal 经 Hyperswitch（凭据存在 Hyperswitch 里，这里只留它的连接器编号），Airwallex 直连
--                     （Client ID 与受限密钥存密文，RESTRICTED）。新连接一律从测试模式开始（E2-10），
--                     切正式模式要先在沙箱里收成功一笔（检查在 0620，那时收款请求表才建）。
--                     断开（E2-09）要两步验证，断开时凭据与回调密钥一并抹掉；未付的支付链接由 0620 的触发器作废。
--                     暂停（SUSPENDED）只由平台做：拒付率超过阈值时限制继续收款（E4-05）。
--   * psp_capability  回调同步来的能力状态（E2-07）：可收款 ACTIVE、受限 RESTRICTED、被停用 DISABLED。
--                     经 Hyperswitch 的连接不许开“卡”这种支付方式：卡号会经过我们自托管的 Hyperswitch（E2-12、E2-16）。
--   * payout_account  银行转账用的收款账户（E2-05、E2-08；万里汇、PingPong 的收款账户也按银行转账处理，E2-14）。
--                     完整账户信息只存密文，展示只露尾号，另存指纹（HMAC）供核对。改收款账户是 L0 动作：
--                     不改原行，新建一条替换它；要所有者或财务本人、两步验证、24 小时冷静期（冷静期由数据库计时），
--                     财务建的还要所有者同意；冷静期满启用时旧账户同时停用。每一版都是一行，改动全程留痕。
--   * payment_link    接口没接到的收款工具（万里汇、PingPong、Stripe 等）：商户贴自己的付款链接或上传收款码（E2-13）。
--                     链接的域名必须在平台维护的白名单 payment_link_domain 里（外键），防止被换成钓鱼链接；写定后不可改。
--
-- 平台不碰钱，也不碰卡号：这里没有任何卡号、有效期、安全码之类的列；卡号只在买家打开的支付机构页面上输入。
-- “两步验证”在库里记的是这次操作所在会话通过两步验证的时刻（*_mfa_at），由应用从会话取来；数据库要求它在 15 分钟以内。
-- 角色核对用基线的 membership：连接、改收款账户只有所有者、财务（packages/core 的 psp.manage）。
-- =====================================================================

-- ---------- 0. 本域共用的两个守卫函数 ----------
-- 这次操作必须出自商户成员本人的后台会话（app_user 且 app.user_id 就是这个人），并且他在本租户里是给定角色之一
CREATE FUNCTION e_require_member(p_tenant uuid, p_user uuid, p_roles text[], p_action text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'app_user' THEN
    RAISE EXCEPTION '%只能由商户成员本人在后台操作', p_action USING ERRCODE = '42501';
  END IF;
  IF p_user IS NULL OR app_user_id() IS DISTINCT FROM p_user THEN
    RAISE EXCEPTION '%必须由当前登录的成员本人操作', p_action USING ERRCODE = '42501';
  END IF;
  -- 停用的成员不算：A2（0110）给 membership 加了 status（ACTIVE、SUSPENDED）。这里经 to_jsonb 取这一列，
  -- 这样在只应用“基线加本段”的测试库里（还没有这一列）也能执行，那时视为在用
  IF NOT EXISTS (SELECT 1 FROM membership m
                 WHERE m.tenant_id = p_tenant AND m.user_id = p_user AND m.role = ANY (p_roles)
                   AND coalesce(to_jsonb(m) ->> 'status', 'ACTIVE') = 'ACTIVE') THEN
    RAISE EXCEPTION '%需要以下角色之一（且成员未被停用）：%', p_action, array_to_string(p_roles, '、') USING ERRCODE = '42501';
  END IF;
END $$;

-- 两步验证要在 15 分钟以内（允许 1 分钟的时钟偏差）
CREATE FUNCTION e_require_recent_mfa(p_at timestamptz, p_action text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_at IS NULL OR p_at > now() + interval '1 minute' OR p_at < now() - interval '15 minutes' THEN
    RAISE EXCEPTION '%需要 15 分钟内通过的两步验证', p_action USING ERRCODE = '42501';
  END IF;
END $$;

GRANT EXECUTE ON FUNCTION e_require_member(uuid, uuid, text[], text), e_require_recent_mfa(timestamptz, text)
  TO app_user, app_platform;

-- ---------- 1. psp_connection ----------
CREATE TABLE psp_connection (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  provider            text NOT NULL CHECK (provider IN ('PAYPAL', 'AIRWALLEX')),        -- 首批两条通道（E2-14）
  adapter             text NOT NULL CHECK (adapter IN ('HYPERSWITCH', 'DIRECT')),       -- 走哪个适配器（E2-11、E2-16）
  mode                text NOT NULL DEFAULT 'TEST' CHECK (mode IN ('TEST', 'LIVE')),    -- E2-10 测试模式
  status              text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DISCONNECTED')),
  external_account_id text CHECK (length(btrim(external_account_id)) BETWEEN 1 AND 200),  -- 支付机构那边的商户账户编号
  connector_ref       text CHECK (length(btrim(connector_ref)) BETWEEN 1 AND 200),        -- 经 Hyperswitch 时它的商户连接器编号
  credentials_enc     bytea CHECK (octet_length(credentials_enc) BETWEEN 16 AND 8192),    -- 直连时的接口凭据密文
  webhook_secret_enc  bytea CHECK (octet_length(webhook_secret_enc) BETWEEN 16 AND 4096), -- 回调验签密钥的密文（E3-07）
  credential_last4    text CHECK (credential_last4 ~ '^[A-Za-z0-9]{4}$'),                 -- 界面上只露尾号（E2-06）
  connected_by        uuid NOT NULL REFERENCES user_account(id),
  live_at             timestamptz,                                                         -- 切到正式模式的时刻
  suspended_at        timestamptz,
  suspended_reason    text CHECK (length(btrim(suspended_reason)) BETWEEN 1 AND 500),
  disconnected_at     timestamptz,
  disconnected_by     uuid REFERENCES user_account(id),
  disconnect_mfa_at   timestamptz,                                                         -- 断开那次操作的两步验证时刻（E2-09）
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, provider),                                  -- 供收款请求、支付事件、争议用组合外键钉住“同一家支付机构”
  -- Airwallex 不经 Hyperswitch（E2-16：它的连接器没有支付宝、微信支付；卡会经过我们的服务器）
  CONSTRAINT psp_connection_airwallex_direct CHECK (provider <> 'AIRWALLEX' OR adapter = 'DIRECT'),
  -- 经 Hyperswitch：凭据存在 Hyperswitch 里，库里只有它的连接器编号
  CONSTRAINT psp_connection_hyperswitch_shape CHECK (
    adapter <> 'HYPERSWITCH' OR (credentials_enc IS NULL AND (status = 'DISCONNECTED' OR connector_ref IS NOT NULL))),
  -- 直连：凭据存我们的密钥库（密文）
  CONSTRAINT psp_connection_direct_shape CHECK (adapter <> 'DIRECT' OR status = 'DISCONNECTED' OR credentials_enc IS NOT NULL),
  CONSTRAINT psp_connection_live_shape CHECK ((mode = 'LIVE') = (live_at IS NOT NULL)),
  CONSTRAINT psp_connection_suspended_shape CHECK ((status = 'SUSPENDED') = (suspended_at IS NOT NULL)
                                                   AND (status = 'SUSPENDED') = (suspended_reason IS NOT NULL)),
  -- 断开：要两步验证，凭据与回调密钥抹掉
  CONSTRAINT psp_connection_disconnected_shape CHECK (
    (status = 'DISCONNECTED') = (disconnected_at IS NOT NULL)
    AND (status <> 'DISCONNECTED' OR (disconnected_by IS NOT NULL AND disconnect_mfa_at IS NOT NULL
                                      AND credentials_enc IS NULL AND webhook_secret_enc IS NULL)))
);
-- 一个租户在一家支付机构同时只有一条没断开的连接；断开后重连是新的一行
CREATE UNIQUE INDEX psp_connection_one_per_provider ON psp_connection (tenant_id, provider) WHERE status <> 'DISCONNECTED';

COMMENT ON TABLE psp_connection IS 'E2 支付机构连接：商户用自己的支付机构账户收款（E2-06）。provider 是哪家，adapter 是走哪个适配器（HYPERSWITCH 上的 PayPal，或 DIRECT 直连 Airwallex）。凭据 RESTRICTED：直连的存密文，经 Hyperswitch 的存在 Hyperswitch 里；界面只露尾号。从测试模式开始，沙箱里收成功一笔才能切正式（E2-10）；断开要两步验证、凭据抹掉、未付的链接作废（E2-09）；SUSPENDED 是平台限制收款（E4-05）';
COMMENT ON COLUMN psp_connection.adapter IS 'HYPERSWITCH：经自托管的 Hyperswitch（首批只带 PayPal，E2-16）；DIRECT：直连支付机构（Airwallex 的托管结账页；Hyperswitch 最小验证不顺利时 PayPal 也改直连）';
COMMENT ON COLUMN psp_connection.credentials_enc IS '高敏、RESTRICTED：直连时商户的 Client ID 与受限密钥（只勾收款与对账的权限范围，不要提现权限），应用层用密钥库加密后的密文；不进日志、不进模型。断开时抹掉';
COMMENT ON COLUMN psp_connection.webhook_secret_enc IS '高敏、RESTRICTED：回调验签用的密钥密文（E3-07 校验签名）。断开时抹掉';
COMMENT ON COLUMN psp_connection.status IS 'ACTIVE 在用；SUSPENDED 平台暂停收款（E4-05 拒付率超阈值，只有平台能设和解除）；DISCONNECTED 已断开（终态）。与 packages/core 的状态机无对应';
COMMENT ON COLUMN psp_connection.mode IS 'TEST 沙箱 → LIVE 正式，只能单向切换（E2-10）';

CREATE FUNCTION trg_psp_connection_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  is_platform boolean := current_user = 'app_platform';
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM e_require_member(NEW.tenant_id, NEW.connected_by, ARRAY['OWNER', 'FINANCE'], '连接支付机构');
    IF NEW.status <> 'ACTIVE' OR NEW.mode <> 'TEST' THEN
      RAISE EXCEPTION '新连接只能以“测试模式、在用”建立：先用沙箱走通全流程再切正式（E2-10）';
    END IF;
    NEW.live_at := NULL;
    NEW.suspended_at := NULL;
    NEW.suspended_reason := NULL;
    NEW.disconnected_at := NULL;
    NEW.disconnected_by := NULL;
    NEW.disconnect_mfa_at := NULL;
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.provider, NEW.adapter, NEW.connected_by, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.provider, OLD.adapter, OLD.connected_by, OLD.created_at) THEN
    RAISE EXCEPTION '连接的租户、支付机构、适配器、连接人写定后不可改；换通道就断开后重新连接';
  END IF;
  IF OLD.status = 'DISCONNECTED' THEN
    RAISE EXCEPTION '已断开的连接不能再改；要用就重新连接';
  END IF;

  -- 凭据：只有商户的所有者或财务本人能换；平台碰不到商户的凭据（断开时由下面统一抹掉）
  IF NEW.status <> 'DISCONNECTED'
     AND ROW(NEW.credentials_enc, NEW.credential_last4) IS DISTINCT FROM ROW(OLD.credentials_enc, OLD.credential_last4) THEN
    IF is_platform THEN
      RAISE EXCEPTION '平台不能改商户的支付机构凭据' USING ERRCODE = '42501';
    END IF;
    PERFORM e_require_member(NEW.tenant_id, app_user_id(), ARRAY['OWNER', 'FINANCE'], '更换支付机构凭据');
  END IF;
  -- 外部编号与回调密钥：平台的开户流程可以写；商户这边同样只有所有者、财务
  IF NEW.status <> 'DISCONNECTED' AND NOT is_platform
     AND ROW(NEW.webhook_secret_enc, NEW.connector_ref, NEW.external_account_id)
         IS DISTINCT FROM ROW(OLD.webhook_secret_enc, OLD.connector_ref, OLD.external_account_id) THEN
    PERFORM e_require_member(NEW.tenant_id, app_user_id(), ARRAY['OWNER', 'FINANCE'], '修改支付机构连接');
  END IF;

  -- 模式：只能从测试切到正式，由商户的所有者或财务本人切（沙箱里是否收成功过由 0620 的触发器核对）
  IF NEW.mode IS DISTINCT FROM OLD.mode THEN
    IF NOT (OLD.mode = 'TEST' AND NEW.mode = 'LIVE') THEN
      RAISE EXCEPTION '只能从测试模式切到正式模式';
    END IF;
    IF is_platform THEN
      RAISE EXCEPTION '切到正式模式要由商户的所有者或财务本人操作' USING ERRCODE = '42501';
    END IF;
    PERFORM e_require_member(NEW.tenant_id, app_user_id(), ARRAY['OWNER', 'FINANCE'], '切到正式模式');
    IF OLD.status <> 'ACTIVE' OR NEW.status <> 'ACTIVE' THEN
      RAISE EXCEPTION '只有在用的连接能切到正式模式';
    END IF;
    NEW.live_at := now();
  ELSE
    NEW.live_at := OLD.live_at;
  END IF;

  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    NEW.suspended_at := OLD.suspended_at;
    IF NEW.suspended_reason IS DISTINCT FROM OLD.suspended_reason AND NOT is_platform THEN
      RAISE EXCEPTION '暂停原因只由平台写' USING ERRCODE = '42501';
    END IF;
    NEW.disconnected_at := OLD.disconnected_at;
    NEW.disconnected_by := OLD.disconnected_by;
    NEW.disconnect_mfa_at := OLD.disconnect_mfa_at;
    RETURN NEW;
  END IF;

  IF OLD.status = 'ACTIVE' AND NEW.status = 'SUSPENDED' THEN
    IF NOT is_platform THEN
      RAISE EXCEPTION '暂停收款只能由平台做（E4-05）' USING ERRCODE = '42501';
    END IF;
    NEW.suspended_at := now();
  ELSIF OLD.status = 'SUSPENDED' AND NEW.status = 'ACTIVE' THEN
    IF NOT is_platform THEN
      RAISE EXCEPTION '解除暂停只能由平台做（E4-05 复核之后）' USING ERRCODE = '42501';
    END IF;
    NEW.suspended_at := NULL;
    NEW.suspended_reason := NULL;
  ELSIF NEW.status = 'DISCONNECTED' THEN
    IF is_platform THEN
      -- 平台断开（租户停用、删除）：写明是哪位员工
      IF NEW.disconnected_by IS NULL THEN
        RAISE EXCEPTION '平台断开连接要写明操作的员工';
      END IF;
    ELSE
      PERFORM e_require_member(NEW.tenant_id, NEW.disconnected_by, ARRAY['OWNER', 'FINANCE'], '断开支付机构');
    END IF;
    PERFORM e_require_recent_mfa(NEW.disconnect_mfa_at, '断开支付机构');
    NEW.disconnected_at := now();
    NEW.credentials_enc := NULL;
    NEW.webhook_secret_enc := NULL;
    NEW.suspended_at := NULL;
    NEW.suspended_reason := NULL;
  ELSE
    RAISE EXCEPTION '连接不允许从 % 变成 %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER psp_connection_guard BEFORE INSERT OR UPDATE ON psp_connection
  FOR EACH ROW EXECUTE FUNCTION trg_psp_connection_guard();
CREATE TRIGGER psp_connection_touch_updated_at BEFORE UPDATE ON psp_connection
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 商户能连、能改、能断开，不能删（留痕）；平台的删除只给保留期任务。
-- 凭据与回调密钥对商户角色“只写不读”：后台能填、能换，读不回密文（调用支付机构的是平台角色下的工作流）
SELECT app_secure_tenant_table('psp_connection', 'INSERT, UPDATE');
GRANT SELECT (id, tenant_id, provider, adapter, mode, status, external_account_id, connector_ref, credential_last4,
              connected_by, live_at, suspended_at, suspended_reason, disconnected_at, disconnected_by, disconnect_mfa_at,
              created_at, updated_at)
  ON psp_connection TO app_user;

-- ---------- 2. psp_capability ----------
CREATE TABLE psp_capability (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  psp_connection_id uuid NOT NULL,
  -- PAYMENTS 收款、REFUNDS 退款；METHOD:<代码> 是商户账户里开通的某种支付方式（METHOD:CARD、METHOD:ALIPAY、METHOD:WECHAT_PAY、METHOD:PAYPAL ……）
  capability        text NOT NULL CHECK (capability IN ('PAYMENTS', 'REFUNDS') OR capability ~ '^METHOD:[A-Z][A-Z0-9_]{1,39}$'),
  status            text NOT NULL CHECK (status IN ('ACTIVE', 'RESTRICTED', 'DISABLED')),
  detail            text CHECK (length(detail) <= 500),            -- 支付机构给出的原因（例如“需补充资料”），不放个人数据
  synced_at         timestamptz NOT NULL DEFAULT now(),             -- 最近一次同步的时刻，由数据库盖
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (psp_connection_id, capability),
  FOREIGN KEY (tenant_id, psp_connection_id) REFERENCES psp_connection (tenant_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE psp_capability IS 'E2 支付机构能力（E2-07）：经回调同步的“可收款 ACTIVE、受限 RESTRICTED、被停用 DISABLED”，按连接与能力各一行。商户只读，由平台的回调流程写；PAYMENTS 不是 ACTIVE 时不能新建收款请求（0620），受限时由工作流停用支付链接并通知商户';
COMMENT ON COLUMN psp_capability.status IS 'ACTIVE 可收款；RESTRICTED 受限；DISABLED 被停用。与 packages/core 的状态机无对应';

CREATE FUNCTION trg_psp_capability_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_adapter text;
BEGIN
  IF TG_OP = 'UPDATE' AND ROW(NEW.tenant_id, NEW.psp_connection_id, NEW.capability, NEW.created_at)
                         IS DISTINCT FROM ROW(OLD.tenant_id, OLD.psp_connection_id, OLD.capability, OLD.created_at) THEN
    RAISE EXCEPTION '能力记录的连接与能力名不可改';
  END IF;
  -- E2-12、E2-16：经自托管 Hyperswitch 的连接不开“卡”：卡号会经过我们的服务器
  IF NEW.capability = 'METHOD:CARD' AND NEW.status = 'ACTIVE' THEN
    SELECT c.adapter INTO v_adapter FROM psp_connection c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.psp_connection_id;
    IF v_adapter = 'HYPERSWITCH' THEN
      RAISE EXCEPTION '经 Hyperswitch 的连接不开卡支付：卡号会经过平台自托管的服务器（E2-12）' USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.synced_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER psp_capability_guard BEFORE INSERT OR UPDATE ON psp_capability
  FOR EACH ROW EXECUTE FUNCTION trg_psp_capability_guard();
CREATE TRIGGER psp_capability_touch_updated_at BEFORE UPDATE ON psp_capability
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

SELECT app_secure_tenant_table('psp_capability', 'SELECT');

-- ---------- 3. payout_account ----------
CREATE TABLE payout_account (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  label             text CHECK (length(btrim(label)) BETWEEN 1 AND 100),              -- 商户起的名字，例如“美元主账户”
  holder_name       text NOT NULL CHECK (length(btrim(holder_name)) BETWEEN 1 AND 200), -- 户名，一般是商户的法定名称
  bank_name         text NOT NULL CHECK (length(btrim(bank_name)) BETWEEN 1 AND 200),   -- 开户行或收款服务（万里汇、PingPong）
  bank_country      char(2) NOT NULL CHECK (bank_country ~ '^[A-Z]{2}$'),
  swift_bic         text CHECK (swift_bic ~ '^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$'),
  currency          text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  account_last4     text NOT NULL CHECK (account_last4 ~ '^[A-Za-z0-9]{4}$'),           -- 展示只露尾号（E2-08）
  details_enc       bytea NOT NULL CHECK (octet_length(details_enc) BETWEEN 16 AND 8192),  -- 完整账户信息的密文
  fingerprint       bytea NOT NULL CHECK (octet_length(fingerprint) = 32),              -- 收款账户指纹（E2-08）
  status            text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACTIVE', 'RETIRED', 'CANCELLED')),
  replaces_id       uuid,                                                                -- 这一条要替换的旧账户
  created_by        uuid NOT NULL REFERENCES user_account(id),
  created_mfa_at    timestamptz NOT NULL,                                                -- 新建那次操作的两步验证时刻
  cooling_off_until timestamptz NOT NULL,                                                -- 冷静期结束：建立时刻 + 24 小时（数据库盖）
  owner_approved_by uuid REFERENCES user_account(id),                                    -- 财务建的要所有者同意
  owner_approved_at timestamptz,
  activated_at      timestamptz,
  activated_by      uuid REFERENCES user_account(id),                                    -- 启用人（成员本人或平台员工；定时任务自动启用时为空）
  retired_at        timestamptz,
  retired_by        uuid REFERENCES user_account(id),
  cancelled_at      timestamptz,
  cancelled_by      uuid REFERENCES user_account(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, replaces_id) REFERENCES payout_account (tenant_id, id),
  CONSTRAINT payout_account_not_self CHECK (replaces_id IS DISTINCT FROM id),
  CONSTRAINT payout_account_cooling_off_24h CHECK (cooling_off_until >= created_at + interval '24 hours'),
  CONSTRAINT payout_account_activated_shape CHECK ((status IN ('ACTIVE', 'RETIRED')) = (activated_at IS NOT NULL)),
  CONSTRAINT payout_account_not_before_cooling_off CHECK (activated_at IS NULL OR activated_at >= cooling_off_until),
  CONSTRAINT payout_account_activated_by_shape CHECK (activated_by IS NULL OR activated_at IS NOT NULL),
  CONSTRAINT payout_account_retired_shape CHECK ((status = 'RETIRED') = (retired_at IS NOT NULL)),
  CONSTRAINT payout_account_cancelled_shape CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL)),
  CONSTRAINT payout_account_approval_pair CHECK ((owner_approved_by IS NULL) = (owner_approved_at IS NULL))
);
-- 同一个账户（指纹相同）同时只有一条在用；一条在用的旧账户同时只有一条进行中的替换
CREATE UNIQUE INDEX payout_account_fingerprint_active ON payout_account (tenant_id, fingerprint) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX payout_account_one_open_replacement ON payout_account (tenant_id, replaces_id)
  WHERE status = 'PENDING' AND replaces_id IS NOT NULL;
CREATE INDEX payout_account_cooling_off_due ON payout_account (cooling_off_until) WHERE status = 'PENDING';

COMMENT ON TABLE payout_account IS 'E2 收款账户（E2-05、E2-08）：银行转账用的账户，完整信息只存密文，展示只露尾号，另存指纹供核对。改收款账户是 L0 动作：新建一条替换旧的，要所有者或财务本人、两步验证、24 小时冷静期（期间通知全部管理员，可取消），财务建的还要所有者同意；冷静期满启用时旧账户同时停用。每一版一行、只能推进状态，改动全程留痕；商户删不掉。形式发票与收款请求只能选 ACTIVE 的账户（E1-08）。清理依据：retired_at、cancelled_at（财务记录，按 §5.5 不少于 7 年）';
COMMENT ON COLUMN payout_account.details_enc IS '高敏、RESTRICTED：完整收款账户信息（户名、账号或 IBAN、银行代码、开户行地址、中转行），应用层加密后的密文；不进日志、不进模型。只在生成形式发票 PDF 时解密';
COMMENT ON COLUMN payout_account.fingerprint IS 'E2-08 收款账户指纹：规整后的账号加银行代码，用服务端密钥做 HMAC-SHA256（不是可逆的明文，也不是裸哈希）。同一账户同时只能有一条在用；形式发票上记下它，买家扫码核对时比对';
COMMENT ON COLUMN payout_account.holder_name IS '户名，一般是商户的法定名称；个体经营者的户名是人名（PII）';
COMMENT ON COLUMN payout_account.status IS 'PENDING 冷静期中 → ACTIVE 已锁定可用 → RETIRED 已停用；PENDING → CANCELLED 冷静期内取消。与 packages/core 的状态机无对应';
COMMENT ON COLUMN payout_account.created_mfa_at IS '新建（改收款账户）那次操作所在会话通过两步验证的时刻，数据库要求在 15 分钟以内';
COMMENT ON COLUMN payout_account.cooling_off_until IS '冷静期结束的时刻，由数据库按建立时刻 + 24 小时盖，应用传什么都不算；到点之前启用不了';

CREATE FUNCTION trg_payout_account_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  is_platform boolean := current_user = 'app_platform';
  actor uuid := coalesce(app_user_id(), app_staff_id());
  v_old_status text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM e_require_member(NEW.tenant_id, NEW.created_by, ARRAY['OWNER', 'FINANCE'], '新增或更换收款账户');
    PERFORM e_require_recent_mfa(NEW.created_mfa_at, '新增或更换收款账户');
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION '收款账户只能从冷静期开始，24 小时后才能用';
    END IF;
    IF NEW.replaces_id IS NOT NULL THEN
      SELECT p.status INTO v_old_status FROM payout_account p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.replaces_id;
      IF v_old_status IS DISTINCT FROM 'ACTIVE' THEN
        RAISE EXCEPTION '只能替换在用的收款账户';
      END IF;
    END IF;
    NEW.created_at := now();
    NEW.cooling_off_until := now() + interval '24 hours';
    NEW.owner_approved_by := NULL;
    NEW.owner_approved_at := NULL;
    NEW.activated_at := NULL;
    NEW.activated_by := NULL;
    NEW.retired_at := NULL;
    NEW.retired_by := NULL;
    NEW.cancelled_at := NULL;
    NEW.cancelled_by := NULL;
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.holder_name, NEW.bank_name, NEW.bank_country, NEW.swift_bic, NEW.currency, NEW.account_last4,
         NEW.details_enc, NEW.fingerprint, NEW.replaces_id, NEW.created_by, NEW.created_mfa_at, NEW.cooling_off_until, NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.tenant_id, OLD.holder_name, OLD.bank_name, OLD.bank_country, OLD.swift_bic, OLD.currency, OLD.account_last4,
         OLD.details_enc, OLD.fingerprint, OLD.replaces_id, OLD.created_by, OLD.created_mfa_at, OLD.cooling_off_until, OLD.created_at) THEN
    RAISE EXCEPTION '收款账户的内容写定后不可改：要改就新建一条替换它（同样要两步验证和 24 小时冷静期）';
  END IF;
  IF OLD.status IN ('RETIRED', 'CANCELLED') THEN
    RAISE EXCEPTION '已停用或已取消的收款账户不能再改';
  END IF;

  -- 所有者同意：只能在冷静期中给、只能由所有者本人给、给了不能收回；时间由数据库盖
  IF ROW(NEW.owner_approved_by, NEW.owner_approved_at) IS DISTINCT FROM ROW(OLD.owner_approved_by, OLD.owner_approved_at) THEN
    IF OLD.owner_approved_by IS NOT NULL OR NEW.owner_approved_by IS NULL THEN
      RAISE EXCEPTION '所有者的同意给出后不能改';
    END IF;
    IF OLD.status <> 'PENDING' THEN
      RAISE EXCEPTION '只有冷静期中的账户需要所有者同意';
    END IF;
    PERFORM e_require_member(NEW.tenant_id, NEW.owner_approved_by, ARRAY['OWNER'], '同意启用收款账户');
    NEW.owner_approved_at := now();
  END IF;

  -- 名称只是显示用；同样只有所有者、财务能改
  IF NEW.label IS DISTINCT FROM OLD.label THEN
    IF is_platform THEN
      RAISE EXCEPTION '平台不改商户收款账户的名称' USING ERRCODE = '42501';
    END IF;
    PERFORM e_require_member(NEW.tenant_id, app_user_id(), ARRAY['OWNER', 'FINANCE'], '修改收款账户名称');
  END IF;

  -- 状态时间与操作人只由下面的流转来盖
  NEW.activated_at := OLD.activated_at;
  NEW.activated_by := OLD.activated_by;
  NEW.retired_at := OLD.retired_at;
  NEW.cancelled_at := OLD.cancelled_at;
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    NEW.retired_by := OLD.retired_by;
    NEW.cancelled_by := OLD.cancelled_by;
    RETURN NEW;
  END IF;

  IF OLD.status = 'PENDING' AND NEW.status = 'ACTIVE' THEN
    IF now() < OLD.cooling_off_until THEN
      RAISE EXCEPTION '冷静期还没结束（到 %），收款账户还不能用', OLD.cooling_off_until;
    END IF;
    IF NOT is_platform THEN
      PERFORM e_require_member(NEW.tenant_id, app_user_id(), ARRAY['OWNER', 'FINANCE'], '启用收款账户');
    END IF;
    IF NEW.owner_approved_by IS NULL
       AND NOT EXISTS (SELECT 1 FROM membership m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.created_by AND m.role = 'OWNER') THEN
      RAISE EXCEPTION '财务新增的收款账户要所有者同意后才能启用' USING ERRCODE = '42501';
    END IF;
    -- 先停用被替换的旧账户：新旧两条不会同时在用
    IF NEW.replaces_id IS NOT NULL THEN
      UPDATE payout_account SET status = 'RETIRED' WHERE tenant_id = NEW.tenant_id AND id = NEW.replaces_id AND status = 'ACTIVE';
    END IF;
    NEW.activated_at := now();
    NEW.activated_by := actor;
  ELSIF OLD.status = 'PENDING' AND NEW.status = 'CANCELLED' THEN
    -- 冷静期内发现可疑：所有者、管理员、财务都能取消（通知的就是全部管理员），平台也能
    IF NOT is_platform THEN
      PERFORM e_require_member(NEW.tenant_id, app_user_id(), ARRAY['OWNER', 'ADMIN', 'FINANCE'], '取消更换收款账户');
    END IF;
    NEW.cancelled_at := now();
    NEW.cancelled_by := actor;
  ELSIF OLD.status = 'ACTIVE' AND NEW.status = 'RETIRED' THEN
    IF NOT is_platform THEN
      PERFORM e_require_member(NEW.tenant_id, app_user_id(), ARRAY['OWNER', 'FINANCE'], '停用收款账户');
    END IF;
    NEW.retired_at := now();
    NEW.retired_by := actor;
  ELSE
    RAISE EXCEPTION '收款账户不允许从 % 变成 %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payout_account_guard BEFORE INSERT OR UPDATE ON payout_account
  FOR EACH ROW EXECUTE FUNCTION trg_payout_account_guard();
CREATE TRIGGER payout_account_touch_updated_at BEFORE UPDATE ON payout_account
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 商户：读、新建、推进状态；不能删（留痕）。完整账户信息的密文对商户角色只写不读（展示只用尾号）
SELECT app_secure_tenant_table('payout_account', 'INSERT, UPDATE');
GRANT SELECT (id, tenant_id, label, holder_name, bank_name, bank_country, swift_bic, currency, account_last4, fingerprint,
              status, replaces_id, created_by, created_mfa_at, cooling_off_until, owner_approved_by, owner_approved_at,
              activated_at, activated_by, retired_at, retired_by, cancelled_at, cancelled_by, created_at, updated_at)
  ON payout_account TO app_user;

-- ---------- 4. payment_link_domain：付款链接的域名白名单（平台维护） ----------
CREATE TABLE payment_link_domain (
  host           text PRIMARY KEY CHECK (host = lower(host) AND length(host) <= 253
                                         AND host ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
  provider_label text NOT NULL CHECK (length(btrim(provider_label)) BETWEEN 1 AND 100),   -- 例如 WorldFirst、PingPong、Stripe
  enabled        boolean NOT NULL DEFAULT true,                                              -- 停用后不能再用于新链接
  note           text CHECK (length(note) <= 500),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER payment_link_domain_touch_updated_at BEFORE UPDATE ON payment_link_domain
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
COMMENT ON TABLE payment_link_domain IS 'E2-13 付款链接的域名白名单：只有这里列出的主机名（逐字相等，不按后缀匹配）才能出现在商户贴的付款链接或收款码里，防止被换成钓鱼链接。平台维护，商户只读';

SELECT app_secure_platform_table('payment_link_domain', true);

-- ---------- 5. payment_link：商户贴的付款链接或收款码 ----------
CREATE TABLE payment_link (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('URL', 'QR_CODE')),
  label       text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 100),   -- 例如“万里汇美元收款链接”
  -- 链接本身；收款码时是解码出来的链接。只许 https，不许带用户名、端口、反斜杠（“https://白名单域名@钓鱼域名/”这类伪装）
  url         text NOT NULL CHECK (url ~ '^https://[^[:space:]]+$' AND length(url) <= 2048 AND url !~ '^https://[^/?#]*[@:\\]'),
  url_host    text NOT NULL GENERATED ALWAYS AS (lower(substring(url from '^https://([^/?#]+)'))) STORED,
  qr_asset_id uuid,                                                           -- 收款码图片（素材库里商户上传的图）
  status      text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  created_by  uuid REFERENCES user_account(id),
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (url_host) REFERENCES payment_link_domain (host),
  FOREIGN KEY (tenant_id, qr_asset_id) REFERENCES asset (tenant_id, id),
  CONSTRAINT payment_link_qr_has_image CHECK ((kind = 'QR_CODE') = (qr_asset_id IS NOT NULL)),
  CONSTRAINT payment_link_archived_shape CHECK ((status = 'ARCHIVED') = (archived_at IS NOT NULL))
);

COMMENT ON TABLE payment_link IS 'E2-13 商户贴的付款链接或收款码：接口没接到的收款工具（万里汇、PingPong、Stripe 等）。买家到对方的页面付款，平台不自动对账，由商户核销或买家上传凭证（0620）。链接的主机名必须在白名单 payment_link_domain 里（外键）；链接、种类、收款码写定后不可改，要换就停用后新建';
COMMENT ON COLUMN payment_link.url IS '付款链接；收款码时是应用解码出来的链接，同样要过白名单';
COMMENT ON COLUMN payment_link.url_host IS '由 url 推出的主机名（小写），外键指向白名单；不能直接写';
COMMENT ON COLUMN payment_link.status IS 'ACTIVE 可用 → ARCHIVED 已停用（终态）。与 packages/core 的状态机无对应';

CREATE FUNCTION trg_payment_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_enabled boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'ACTIVE' THEN
      RAISE EXCEPTION '付款链接只能以“可用”新建';
    END IF;
    IF current_user = 'app_user' THEN
      IF NEW.created_by IS DISTINCT FROM app_user_id() THEN
        RAISE EXCEPTION '付款链接的创建人必须是当前登录的成员' USING ERRCODE = '42501';
      END IF;
    END IF;
    -- 生成列在 BEFORE 触发器里还没算出来：这里按同一个表达式自己算主机名
    SELECT d.enabled INTO v_enabled FROM payment_link_domain d WHERE d.host = lower(substring(NEW.url from '^https://([^/?#]+)'));
    IF v_enabled IS FALSE THEN
      RAISE EXCEPTION '这个域名已经从白名单停用，不能再用于新的付款链接' USING ERRCODE = '23514';
    END IF;
    NEW.archived_at := NULL;
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.kind, NEW.url, NEW.qr_asset_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.kind, OLD.url, OLD.qr_asset_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '付款链接写定后不可改：要换就停用这一条、另建一条';
  END IF;
  IF OLD.status = 'ARCHIVED' THEN
    RAISE EXCEPTION '已停用的付款链接不能再改';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.archived_at := now();  -- 只剩 ACTIVE → ARCHIVED 一种
  ELSE
    NEW.archived_at := OLD.archived_at;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_link_guard BEFORE INSERT OR UPDATE ON payment_link
  FOR EACH ROW EXECUTE FUNCTION trg_payment_link_guard();
CREATE TRIGGER payment_link_touch_updated_at BEFORE UPDATE ON payment_link
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

SELECT app_secure_tenant_table('payment_link', 'SELECT, INSERT, UPDATE');

-- ---------- 6. 登记 ----------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('psp_connection', 'TENANT', 'E2', false, false, '支付机构连接：适配器、测试或正式模式；凭据 RESTRICTED（密文或存在 Hyperswitch）；商户不能删，断开即抹掉凭据'),
  ('psp_capability', 'TENANT', 'E2', false, false, '支付机构能力同步（可收款、受限、被停用）；商户只读，平台回调流程写；Hyperswitch 连接不开卡'),
  ('payout_account', 'TENANT', 'E2', false, false, '收款账户：密文加尾号加指纹；改动=新建一条替换，两步验证 + 24 小时冷静期；商户不能删，全程留痕'),
  ('payment_link_domain', 'PLATFORM', 'E2', false, false, '付款链接的域名白名单（E2-13）；平台维护，商户只读。模块卡“数据”栏没有列，为 E2-13 的白名单补的'),
  ('payment_link', 'TENANT', 'E2', false, false, '商户贴的付款链接或收款码（共用规范 §4 新增）；主机名外键指向白名单；写定后不可改');
