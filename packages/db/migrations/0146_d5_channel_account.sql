-- =====================================================================
-- 0146_d5_channel_account.sql · 租户与渠道账户的对应
-- 方案 §6 把 channel_account 和 J5 的租户映射放在同一行新增；表的含义出自 D5 的“数据”栏：
-- “channel_account（租户与渠道账户的对应）”。D5-07：每个商户用自己的 WhatsApp Business 号码，平台只做技术接入；
-- D5-08：会话中枢用 Chatwoot，每个租户对应它的一个账户（这一条记在 ext_tenant_map，系统 chatwoot、对象 ACCOUNT），
-- 每个渠道（聊天窗、WhatsApp、Telegram、邮件回流，§4.2）是那个账户下的一个收件箱，就是这里的一行。
-- J5-07：渠道的令牌按 RESTRICTED 保管。
--
--   * 渠道那头的同一个号码、机器人、邮箱，同一时间只能连在一个租户名下：进来的消息才不会串到别的租户。
--   * 令牌只存密文；商户角色连密文这一列都读不到；断开时令牌立即抹掉。
--   * 连接、断开有对外副作用，经工作流由平台角色写；商户只读（状态、最近一次检查、错误原因供自助诊断 A7-03 用）。
--   * 以后的会话表（D 段的 chat_session）按 (tenant_id, channel_account_id) 引用这里。
-- =====================================================================

CREATE TABLE channel_account (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  channel             text NOT NULL CHECK (channel IN ('WEB_FORM', 'WEB_CHAT', 'WHATSAPP', 'TELEGRAM', 'EMAIL')),
  label               text NOT NULL CHECK (length(btrim(label)) > 0),     -- 后台里显示的名字，例如“官网聊天窗”“越南主号”
  address             text,                                                -- 渠道那头的身份：WhatsApp 号码（E.164）、Telegram 机器人的用户名、回流用的收件邮箱；聊天窗为空
  provider_account_id text,                                                -- 渠道平台那边的编号：WhatsApp 的号码编号、Telegram 机器人编号
  hub_inbox_id        text,                                                -- 会话中枢（Chatwoot）里对应收件箱的编号
  credentials_enc     bytea,                                               -- 渠道令牌与回调校验密钥（密文）
  status              text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACTIVE', 'ERROR', 'DISCONNECTED')),
  last_error          text,                                                -- 最近一次出错的原因代码，例如 token_expired
  connected_by        uuid REFERENCES user_account(id),                    -- 发起连接的商户成员
  connected_at        timestamptz,                                         -- 第一次连通的时刻
  last_checked_at     timestamptz,                                         -- 最近一次连接状态检查（定时巡检、A7-03 自助诊断）
  disconnected_at     timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- 地址的形状按渠道定；没连通之前可以还不知道（为空）
  CONSTRAINT channel_account_address_shape CHECK (
    CASE channel
      WHEN 'WEB_CHAT' THEN address IS NULL
      WHEN 'WHATSAPP' THEN address ~ '^\+[0-9]{6,15}$'
      WHEN 'TELEGRAM' THEN address ~ '^[A-Za-z][A-Za-z0-9_]{4,31}$'
      WHEN 'EMAIL'    THEN address = lower(address) AND address LIKE '%_@_%'
    END),
  -- 连通了，就一定知道是哪个收件箱、渠道那头是谁
  CONSTRAINT channel_account_active_shape CHECK (
    status <> 'ACTIVE' OR (hub_inbox_id IS NOT NULL AND connected_at IS NOT NULL AND (channel = 'WEB_CHAT' OR address IS NOT NULL))),
  CONSTRAINT channel_account_error_has_reason CHECK (status <> 'ERROR' OR last_error IS NOT NULL),
  CONSTRAINT channel_account_disconnected_shape CHECK ((status = 'DISCONNECTED') = (disconnected_at IS NOT NULL)),
  -- 断开之后不留令牌（J5-07、数据最少保留）
  CONSTRAINT channel_account_disconnected_no_secret CHECK (status <> 'DISCONNECTED' OR credentials_enc IS NULL)
);
-- 同一个号码、机器人、邮箱，同一时间只连在一个租户名下
CREATE UNIQUE INDEX channel_account_address_live_uq ON channel_account (channel, address)
  WHERE address IS NOT NULL AND status <> 'DISCONNECTED';
CREATE UNIQUE INDEX channel_account_provider_live_uq ON channel_account (channel, provider_account_id)
  WHERE provider_account_id IS NOT NULL AND status <> 'DISCONNECTED';
-- 中枢里的一个收件箱只对应一行：回调按它找到租户
CREATE UNIQUE INDEX channel_account_hub_inbox_uq ON channel_account (hub_inbox_id) WHERE hub_inbox_id IS NOT NULL;
CREATE INDEX channel_account_by_tenant ON channel_account (tenant_id, channel);

COMMENT ON TABLE channel_account IS 'D5 租户与渠道账户的对应（D5-07、D5-08）：聊天窗、WhatsApp 号码、Telegram 机器人、回流邮箱各一行，对应会话中枢里的一个收件箱。同一个号码同一时间只属于一个租户；令牌只存密文，商户读不到令牌列，断开即抹掉。按方案 §6 与 J5 的租户映射一起建。清理依据：随租户删除；断开时令牌即抹掉';
COMMENT ON COLUMN channel_account.address IS 'PII：WhatsApp 号码、收件邮箱可能是个人的（个体经营的商户）';
COMMENT ON COLUMN channel_account.credentials_enc IS '高敏（RESTRICTED，J5-07）：渠道令牌与回调校验密钥，应用层加密后的密文；不进日志、不进模型；商户角色无权读取';
COMMENT ON COLUMN channel_account.status IS 'PENDING 待连通 → ACTIVE 已连通 ⇄ ERROR 出错（令牌过期、被撤销等）；→ DISCONNECTED 已断开（终态，重新连接另建一行）';

CREATE FUNCTION trg_channel_account_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION '渠道账户只能从“待连通”建起';
    END IF;
    NEW.connected_at := NULL;
    NEW.disconnected_at := NULL;
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.channel, NEW.created_at) IS DISTINCT FROM ROW(OLD.tenant_id, OLD.channel, OLD.created_at) THEN
    RAISE EXCEPTION '渠道账户的租户和渠道不可改';
  END IF;
  IF OLD.status = 'DISCONNECTED' THEN
    RAISE EXCEPTION '已断开的渠道账户不能再动；重新连接就另建一行';
  END IF;
  -- 渠道那头的身份和中枢里的收件箱：写定之后不可改。换号码就是另一个渠道账户
  IF (OLD.address IS NOT NULL AND NEW.address IS DISTINCT FROM OLD.address)
     OR (OLD.provider_account_id IS NOT NULL AND NEW.provider_account_id IS DISTINCT FROM OLD.provider_account_id)
     OR (OLD.hub_inbox_id IS NOT NULL AND NEW.hub_inbox_id IS DISTINCT FROM OLD.hub_inbox_id) THEN
    RAISE EXCEPTION '号码、渠道编号和收件箱编号写定后不可改；换号码就断开旧的、另建一行';
  END IF;

  -- 连通与断开的时间只由下面的流转来盖
  NEW.connected_at := OLD.connected_at;
  NEW.disconnected_at := OLD.disconnected_at;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'ACTIVE' THEN
      NEW.connected_at := coalesce(OLD.connected_at, now());
      NEW.last_error := NULL;
    ELSIF NEW.status = 'DISCONNECTED' THEN
      NEW.disconnected_at := now();
      NEW.credentials_enc := NULL;
    ELSIF NEW.status = 'PENDING' THEN
      RAISE EXCEPTION '渠道账户不能退回“待连通”';
    END IF;
    -- ERROR：待连通或已连通都可能出错，原因由约束要求必填；不认识的取值交给约束拦
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER channel_account_guard BEFORE INSERT OR UPDATE ON channel_account
  FOR EACH ROW EXECUTE FUNCTION trg_channel_account_guard();
CREATE TRIGGER channel_account_touch_updated_at BEFORE UPDATE ON channel_account
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 商户只读，而且读不到令牌那一列；连接、断开、巡检由平台角色（工作流）写
SELECT app_secure_tenant_table('channel_account', '');
GRANT SELECT (id, tenant_id, channel, label, address, provider_account_id, hub_inbox_id, status, last_error,
              connected_by, connected_at, last_checked_at, disconnected_at, created_at, updated_at)
  ON channel_account TO app_user;

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('channel_account', 'TENANT', 'D5', false, false, '租户与渠道账户的对应（按方案 §6 与 J5 的租户映射一起建）；令牌存密文，商户读不到令牌列；只由平台写');


-- ---------- R-051：渠道账户增加 WEB_FORM，并给会话的三列外键提供 UNIQUE 目标 ----------
ALTER TABLE channel_account ADD CONSTRAINT channel_account_tenant_id_id_channel_key UNIQUE (tenant_id, id, channel);
COMMENT ON COLUMN channel_account.channel IS 'D3/D5 渠道：WEB_FORM 网站询盘表单；WEB_CHAT 站点聊天窗；WHATSAPP；TELEGRAM；EMAIL';
