-- =====================================================================
-- 0154_a6_notification.sql · A6 通知中心
--
-- 模块卡“数据”：notification、notification_pref、push_subscription、notification_delivery（与方案 §6 同名）。
-- 另加一张 notification_action：A6-08 一键操作链接要“15 分钟内有效、只能用一次”，“用过了”必须落在库里。
--
--   notification           一条通知 = 发给一个人的一件事；这一行本身就是那个人的站内消息（A6-01），已读记在 read_at。
--                          基线表，改：加事件类型、事件编号、已读时间；去重键必填、改成“同一个人”内唯一
--                          （同一个事件发给几个人，各有一行；同一个人只有一行，A6 的 Notifier.notify 按 dedupeKey 去重）；
--                          channel 固定为 IN_APP，站外渠道一律记在 notification_delivery；状态由各渠道的送达记录汇总。
--   notification_delivery  这条通知在每个站外渠道上的送达记录（A6-06）：网页推送每台设备一行；推送失败改发邮件时，
--                          新的一行记下它替的是哪一行。社区版 Novu 没有活动追踪，送达状态我们自己记（A6-14）。
--   notification_binding   基线表，改：渠道加 TELEGRAM（A6-13）；只能绑本租户的成员，成员被移除时一起删除。
--   push_subscription      网页推送的订阅（A6-02），每个浏览器一行；推送服务说订阅已失效时标 EXPIRED。
--   notification_pref      个人偏好（A6-04）：每人按事件选渠道、是否并入每日摘要（A6-09）、免打扰时段；
--                          租户级的默认值与询盘升级的分钟数（A6-05）。时区用 user_account.time_zone（A1-04，0105 加的），这里不另存。
--   notification_action    一键操作链接（A6-08）：只存令牌的哈希；只允许低风险动作；15 分钟内有效；只能用一次。
--
-- 事件类型取 packages/core/src/events.ts 里 notify 为真的事件（A6-03）。用文本列，只约束格式，不写死清单。
-- “本人或系统”：商户请求（数据访问层设了 app.user_id）只能读写自己的通知、偏好、推送订阅、渠道绑定；
--   工作流与通知分发（没有 app.user_id）照常按租户隔离读写。同事不能把自己的设备、邮箱挂到老板名下收他的通知。
-- 渠道取值：站内消息 IN_APP；网页推送 WEB_PUSH；邮件 EMAIL（以上 R1）；WHATSAPP、TELEGRAM、WECHAT（R2）；
--   ZALO 是基线已有的取值，随越南上线（A6-12，R3），保留不删。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. notification（基线，改）
-- ---------------------------------------------------------------------
-- 旧写法是“每个渠道一行”；新写法里这一行就是站内消息，站外渠道另记。先迁数据（以运营角色执行，库所有者被行级安全挡住），再换约束
SET LOCAL ROLE app_platform;
UPDATE notification SET channel = 'IN_APP' WHERE channel <> 'IN_APP';
UPDATE notification SET dedupe_key = 'legacy:' || id::text WHERE dedupe_key IS NULL;
RESET ROLE;

DO $$
DECLARE
  c text;
  n int := 0;
BEGIN
  -- channel 上的 CHECK：查出实际的名字再删，不靠猜
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'notification'::regclass AND con.contype = 'c'
      AND con.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = con.conrelid AND a.attname = 'channel')]
  LOOP
    EXECUTE format('ALTER TABLE notification DROP CONSTRAINT %I', c);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN RAISE EXCEPTION 'notification.channel 上应当恰好有一条 CHECK 约束，实际找到 % 条', n; END IF;
  -- 基线的 UNIQUE (tenant_id, dedupe_key)：同一个事件发给几个人时会互相撞，换成按人唯一
  n := 0;
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'notification'::regclass AND con.contype = 'u'
      AND con.conkey::int[] @> ARRAY(SELECT a.attnum::int FROM pg_attribute a WHERE a.attrelid = con.conrelid AND a.attname IN ('tenant_id', 'dedupe_key'))
      AND cardinality(con.conkey) = 2
  LOOP
    EXECUTE format('ALTER TABLE notification DROP CONSTRAINT %I', c);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN RAISE EXCEPTION 'notification 上应当恰好有一条 UNIQUE (tenant_id, dedupe_key)，实际找到 % 条', n; END IF;
END $$;

ALTER TABLE notification ADD CONSTRAINT notification_channel_in_app CHECK (channel = 'IN_APP');
ALTER TABLE notification ALTER COLUMN channel SET DEFAULT 'IN_APP';
ALTER TABLE notification ALTER COLUMN dedupe_key SET NOT NULL;
ALTER TABLE notification ADD CONSTRAINT notification_dedupe_per_user UNIQUE (tenant_id, user_id, dedupe_key);
ALTER TABLE notification ADD CONSTRAINT notification_dedupe_key_length CHECK (length(dedupe_key) BETWEEN 1 AND 200);
ALTER TABLE notification ADD CONSTRAINT notification_tenant_id_id_key UNIQUE (tenant_id, id);   -- 供送达记录、操作链接用组合外键
ALTER TABLE notification
  ADD COLUMN event_type text CHECK (event_type ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  ADD COLUMN event_id   uuid,
  ADD COLUMN read_at    timestamptz,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
CREATE TRIGGER notification_touch BEFORE UPDATE ON notification FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE INDEX notification_inbox ON notification (tenant_id, user_id, created_at DESC);
CREATE INDEX notification_unread ON notification (tenant_id, user_id) WHERE read_at IS NULL;
CREATE INDEX notification_all_failed ON notification (created_at) WHERE status = 'FAILED';   -- 运营台告警：所有渠道都失败

COMMENT ON TABLE notification IS 'A6 通知：发给一个人的一件事，一人一行；这一行就是他的站内消息（A6-01）。站外各渠道的送达记在 notification_delivery，状态由它汇总（A6-06）';
COMMENT ON COLUMN notification.channel IS '固定为 IN_APP：这一行是站内消息。基线时“每个渠道一行”的写法已废弃，站外渠道看 notification_delivery';
COMMENT ON COLUMN notification.status IS '由送达记录汇总：有一个渠道送达就是 DELIVERED，否则有一个已发出就是 SENT，否则还有待发的就是 QUEUED，全部失败或跳过是 FAILED（运营台告警）。没有站外送达记录的（只发站内），由写入方直接写 DELIVERED';
COMMENT ON COLUMN notification.sent_at IS '第一个站外渠道发出的时刻。指标：询盘入库到第一条通知发出的时延（A6 验收：95% 在 60 秒内）';
COMMENT ON COLUMN notification.event_type IS 'A6-03 触发它的事件类型，取 packages/core 里 notify 为真的事件；每日摘要、周报这类不由单个事件触发的为空';
COMMENT ON COLUMN notification.event_id IS '触发它的领域事件编号（event_outbox.id，软引用：事件发件箱的保留期与通知不同，不建外键）';
COMMENT ON COLUMN notification.dedupe_key IS '幂等键：同一个人、同一个键只有一条通知。事件至少投递一次，重放时 ON CONFLICT DO NOTHING';
COMMENT ON COLUMN notification.payload IS 'PII：渲染模板用的变量，可能含买家公司名、国家、产品；不放联系方式与正文。清理依据 created_at';
COMMENT ON COLUMN notification.provider_message_id IS '废弃：基线“每个渠道一行”时的渠道侧编号，改记在 notification_delivery';
COMMENT ON COLUMN notification.error IS '废弃：基线“每个渠道一行”时的失败原因，改记在 notification_delivery';

-- 本人或系统：商户请求只读得到、改得了自己的通知；分发任务（没有 app.user_id）照常
CREATE POLICY own_or_system_read ON notification AS RESTRICTIVE FOR SELECT TO app_user
  USING (app_is_program_session() OR user_id = app_user_id());
CREATE POLICY own_or_system_update ON notification AS RESTRICTIVE FOR UPDATE TO app_user
  USING (app_is_program_session() OR user_id = app_user_id()) WITH CHECK (app_is_program_session() OR user_id = app_user_id());
CREATE POLICY own_or_system_delete ON notification AS RESTRICTIVE FOR DELETE TO app_user
  USING (app_is_program_session() OR user_id = app_user_id());

UPDATE table_registry SET module = 'A6', note = '通知：一人一行，就是站内消息；站外送达看 notification_delivery。商户请求只看得到自己的' WHERE table_name = 'notification';

-- ---------------------------------------------------------------------
-- 2. notification_binding（基线，改）
-- ---------------------------------------------------------------------
DO $$
DECLARE
  c text;
  n int := 0;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'notification_binding'::regclass AND con.contype = 'c'
      AND con.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = con.conrelid AND a.attname = 'channel')]
  LOOP
    EXECUTE format('ALTER TABLE notification_binding DROP CONSTRAINT %I', c);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN RAISE EXCEPTION 'notification_binding.channel 上应当恰好有一条 CHECK 约束，实际找到 % 条', n; END IF;
END $$;
-- 旧的四个取值都在新的取值里，不需要映射数据
ALTER TABLE notification_binding ADD CONSTRAINT notification_binding_channel_check
  CHECK (channel IN ('EMAIL', 'WHATSAPP', 'TELEGRAM', 'WECHAT', 'ZALO'));
ALTER TABLE notification_binding ADD CONSTRAINT notification_binding_address_not_blank CHECK (length(btrim(address)) > 0);
ALTER TABLE notification_binding
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
-- 只能绑本租户的成员；成员被移除时，他的绑定一起删除（之后不会再收到这个租户的通知）
ALTER TABLE notification_binding ADD CONSTRAINT notification_binding_member_fkey
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id) ON DELETE CASCADE;
CREATE TRIGGER notification_binding_touch BEFORE UPDATE ON notification_binding FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE POLICY own_or_system ON notification_binding AS RESTRICTIVE FOR ALL TO app_user
  USING (app_is_program_session() OR user_id = app_user_id()) WITH CHECK (app_is_program_session() OR user_id = app_user_id());

COMMENT ON TABLE notification_binding IS 'A6 成员绑定的站外通知渠道：邮件、WhatsApp、Telegram、微信（A6-01、A6-10、A6-11、A6-13）。每人每个渠道一个地址；网页推送不在这里，在 push_subscription';
COMMENT ON COLUMN notification_binding.address IS 'PII：邮箱、手机号（E.164）、Telegram 的 chat_id 或微信的 openid。清理依据：绑定解除即删除；成员被移除时级联删除';
COMMENT ON COLUMN notification_binding.verified_at IS '验证通过的时刻；没验证的地址不发（送达记录记 UNVERIFIED 跳过）';
UPDATE table_registry SET module = 'A6', note = '成员绑定的站外通知渠道；只能绑本租户成员；商户请求只能绑自己的' WHERE table_name = 'notification_binding';

-- ---------------------------------------------------------------------
-- 3. push_subscription：网页推送的订阅（A6-02）
-- ---------------------------------------------------------------------
CREATE TABLE push_subscription (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL,
  endpoint_hash    bytea NOT NULL CHECK (octet_length(endpoint_hash) = 32),       -- 推送地址的 SHA-256，用来去重；地址本身在密文里
  subscription_enc bytea NOT NULL CHECK (octet_length(subscription_enc) > 0),     -- 浏览器给的订阅（推送地址与两把密钥），应用层加密
  device_label     text CHECK (length(device_label) BETWEEN 1 AND 100),           -- 给人看的设备名，在设置里认设备、删设备
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'EXPIRED', 'REVOKED')),
  disabled_at      timestamptz,                                                   -- 失效或被撤销的时刻，由触发器记
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, endpoint_hash),                                              -- 同一个浏览器在一个租户里只有一行；重新订阅就更新这一行
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id) ON DELETE CASCADE,
  CONSTRAINT push_subscription_disabled_fields CHECK ((status = 'ACTIVE') = (disabled_at IS NULL))
);
COMMENT ON TABLE push_subscription IS 'A6 网页推送的订阅：每个浏览器一行（安卓与桌面直接可用，苹果手机要先添加到主屏幕，A6-02）。推送服务回 404/410 时标 EXPIRED，不再往这里推，改发邮件';
COMMENT ON COLUMN push_subscription.subscription_enc IS '高敏：浏览器 PushSubscription 的推送地址、p256dh 公钥、auth 密钥，应用层加密后的密文；不进日志、不进模型';
COMMENT ON COLUMN push_subscription.status IS 'ACTIVE 可用；EXPIRED 推送服务说已失效；REVOKED 用户在设置里删掉了这台设备。同一浏览器重新订阅时改回 ACTIVE';

CREATE FUNCTION a6_push_subscription_stamp() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.disabled_at := CASE WHEN NEW.status = 'ACTIVE' THEN NULL ELSE now() END;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.endpoint_hash <> OLD.endpoint_hash THEN
    RAISE EXCEPTION '推送订阅的租户与推送地址不许改：换了地址就是另一个订阅';
  END IF;
  IF NEW.status <> OLD.status THEN
    NEW.disabled_at := CASE WHEN NEW.status = 'ACTIVE' THEN NULL ELSE now() END;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER push_subscription_stamp BEFORE INSERT OR UPDATE ON push_subscription
  FOR EACH ROW EXECUTE FUNCTION a6_push_subscription_stamp();

SELECT app_secure_tenant_table('push_subscription');
CREATE POLICY own_or_system ON push_subscription AS RESTRICTIVE FOR ALL TO app_user
  USING (app_is_program_session() OR user_id = app_user_id()) WITH CHECK (app_is_program_session() OR user_id = app_user_id());
CREATE INDEX push_subscription_by_user ON push_subscription (tenant_id, user_id) WHERE status = 'ACTIVE';

-- ---------------------------------------------------------------------
-- 4. notification_pref：个人偏好、租户默认、询盘升级（A6-04、A6-05、A6-09）
-- ---------------------------------------------------------------------
-- 取值顺序：某人某事件的行 → 某人的默认行（event_type = '*'）→ 租户某事件的行 → 租户默认行 → 系统默认。
-- 某一列为空表示“沿用上一级”。
CREATE TABLE notification_pref (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  user_id                  uuid,                                                -- 空 = 租户级（所有者或管理员设的默认）
  event_type               text NOT NULL DEFAULT '*'
                           CHECK (event_type = '*' OR event_type ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  channels                 text[] CHECK (channels <@ ARRAY['WEB_PUSH', 'EMAIL', 'WHATSAPP', 'TELEGRAM', 'WECHAT', 'ZALO']::text[]),
  digest                   boolean,                                             -- true = 不即时推送，并入每日摘要（A6-09）
  quiet_start_minute       smallint CHECK (quiet_start_minute BETWEEN 0 AND 1439),   -- 免打扰开始，本地时刻（从 0 点起的分钟数）
  quiet_end_minute         smallint CHECK (quiet_end_minute BETWEEN 0 AND 1439),     -- 免打扰结束；比开始小表示跨夜（如 22:00 到 07:00）
  inquiry_remind_minutes   int CHECK (inquiry_remind_minutes BETWEEN 1 AND 1440),    -- A6-05 新询盘多少分钟未读再推一次（系统默认 5）
  inquiry_escalate_minutes int CHECK (inquiry_escalate_minutes BETWEEN 1 AND 10080), -- A6-05 多少分钟未处理通知管理员（系统默认 30）
  updated_by               uuid REFERENCES user_account(id),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT notification_pref_one_row UNIQUE NULLS NOT DISTINCT (tenant_id, user_id, event_type),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id) ON DELETE CASCADE,
  CONSTRAINT notification_pref_quiet_pair CHECK ((quiet_start_minute IS NULL) = (quiet_end_minute IS NULL)
                                                 AND (quiet_start_minute IS NULL OR quiet_start_minute <> quiet_end_minute)),
  -- 免打扰与询盘升级是“默认行”上的设置，不按事件分
  CONSTRAINT notification_pref_defaults_row_only CHECK (event_type = '*'
    OR (quiet_start_minute IS NULL AND inquiry_remind_minutes IS NULL AND inquiry_escalate_minutes IS NULL)),
  -- 询盘升级按租户调整（A6-05），不是个人偏好
  CONSTRAINT notification_pref_escalation_tenant_only CHECK (user_id IS NULL OR (inquiry_remind_minutes IS NULL AND inquiry_escalate_minutes IS NULL)),
  CONSTRAINT notification_pref_not_empty CHECK (num_nonnulls(channels, digest, quiet_start_minute, inquiry_remind_minutes, inquiry_escalate_minutes) > 0)
);
COMMENT ON TABLE notification_pref IS 'A6 通知偏好：每人按事件选站外渠道、是否并入每日摘要、免打扰时段（A6-04、A6-09）；租户级的默认值与询盘升级的分钟数（A6-05）。时区取 user_account.time_zone';
COMMENT ON COLUMN notification_pref.channels IS '选了哪些站外渠道；空数组 = 这件事不往站外推（站内消息照常）；为空 = 沿用上一级';
COMMENT ON COLUMN notification_pref.event_type IS '''*'' 是默认行；其余取 packages/core 里 notify 为真的事件类型';
CREATE TRIGGER notification_pref_touch BEFORE UPDATE ON notification_pref FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

SELECT app_secure_tenant_table('notification_pref');
-- 本人或系统：租户级的行谁都能读（管理员才能改，由接口按权限守）；个人的行只有本人能读写
-- R-041：租户级行（user_id 为空）人人可读，但只有 member.manage 或程序会话能写；个人行只有本人能写
CREATE POLICY own_or_system ON notification_pref AS RESTRICTIVE FOR SELECT TO app_user
  USING (app_is_program_session() OR user_id IS NULL OR user_id = app_user_id());
CREATE POLICY own_or_system_write ON notification_pref AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (app_is_program_session()
         OR (user_id IS NULL AND app_member_can(app_tenant_id(), 'member.manage'))
         OR user_id = app_user_id());
CREATE POLICY own_or_system_update ON notification_pref AS RESTRICTIVE FOR UPDATE TO app_user
  USING (user_id IS NULL OR user_id = app_user_id())
  WITH CHECK (app_is_program_session()
         OR (user_id IS NULL AND app_member_can(app_tenant_id(), 'member.manage'))
         OR user_id = app_user_id());
CREATE POLICY own_or_system_delete ON notification_pref AS RESTRICTIVE FOR DELETE TO app_user
  USING (user_id IS NULL OR user_id = app_user_id());

-- ---------------------------------------------------------------------
-- 5. notification_delivery：每个站外渠道的送达记录（A6-06）
-- ---------------------------------------------------------------------
CREATE TABLE notification_delivery (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  notification_id      uuid NOT NULL,
  channel              text NOT NULL CHECK (channel IN ('WEB_PUSH', 'EMAIL', 'WHATSAPP', 'TELEGRAM', 'WECHAT', 'ZALO')),
  status               text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'SENT', 'DELIVERED', 'FAILED', 'SKIPPED')),
  idempotency_key      text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),   -- 如 <通知编号>:WEB_PUSH:<订阅编号>、<通知编号>:remind:EMAIL
  push_subscription_id uuid,                                                -- 网页推送发往哪个订阅（哪台设备）
  fallback_of_id       uuid,                                                -- 替的是哪一条失败或跳过的送达（推送失败改发邮件）
  attempts             int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  not_before           timestamptz NOT NULL DEFAULT now(),                  -- 不早于这个时刻发：免打扰时段内的推迟到结束之后；重试的退避
  provider             text CHECK (provider ~ '^[a-z][a-z0-9_]{1,39}$'),    -- 经哪个系统发的：novu，或渠道直连的适配器代码
  provider_message_id  text CHECK (length(provider_message_id) BETWEEN 1 AND 200),   -- 对方的消息编号，回执按它找回这一行
  skip_reason          text CHECK (skip_reason IN ('NO_BINDING', 'UNVERIFIED', 'SUBSCRIPTION_EXPIRED', 'INSUFFICIENT_BALANCE', 'CHANNEL_UNAVAILABLE')),
  error_code           text CHECK (length(error_code) BETWEEN 1 AND 100),
  error                text CHECK (length(error) <= 2000),                 -- 失败原因；不放通知内容和联系方式
  usage_charge_id      uuid,                                                -- 按条计费的渠道（WhatsApp，A6-10）对应的那笔消耗
  created_at           timestamptz NOT NULL DEFAULT now(),
  sent_at              timestamptz,
  delivered_at         timestamptz,
  failed_at            timestamptz,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, notification_id, id),                                  -- 供“替代关系必须在同一条通知内”的组合外键
  UNIQUE (tenant_id, idempotency_key),                                      -- 分发重放不重复建
  UNIQUE (tenant_id, fallback_of_id),                                       -- 一条失败的送达最多改走一次
  UNIQUE (tenant_id, usage_charge_id),                                      -- 一笔消耗只对应一条送达
  FOREIGN KEY (tenant_id, notification_id) REFERENCES notification (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, notification_id, fallback_of_id) REFERENCES notification_delivery (tenant_id, notification_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, push_subscription_id) REFERENCES push_subscription (tenant_id, id) ON DELETE SET NULL (push_subscription_id),
  FOREIGN KEY (tenant_id, usage_charge_id) REFERENCES usage_charge (tenant_id, id),
  CONSTRAINT notification_delivery_push_target CHECK (push_subscription_id IS NULL OR channel = 'WEB_PUSH'),
  CONSTRAINT notification_delivery_not_self CHECK (fallback_of_id IS DISTINCT FROM id),
  CONSTRAINT notification_delivery_skip_fields CHECK ((status = 'SKIPPED') = (skip_reason IS NOT NULL)),
  CONSTRAINT notification_delivery_sent_fields CHECK ((status IN ('SENT', 'DELIVERED') AND sent_at IS NOT NULL)
                                                      OR (status IN ('QUEUED', 'SKIPPED') AND sent_at IS NULL)
                                                      OR status = 'FAILED'),
  CONSTRAINT notification_delivery_delivered_fields CHECK ((status = 'DELIVERED') = (delivered_at IS NOT NULL)),
  CONSTRAINT notification_delivery_failed_fields CHECK ((status = 'FAILED') = (failed_at IS NOT NULL) AND (status <> 'FAILED' OR error_code IS NOT NULL)),
  -- 按条计费的渠道：发出去的每一条都要有对应的消耗（费用从商户钱包扣，A6-10、A5-24）
  CONSTRAINT notification_delivery_whatsapp_charged CHECK (channel <> 'WHATSAPP' OR status NOT IN ('SENT', 'DELIVERED') OR usage_charge_id IS NOT NULL),
  CONSTRAINT notification_delivery_charge_channel CHECK (usage_charge_id IS NULL OR channel = 'WHATSAPP')
);
COMMENT ON TABLE notification_delivery IS 'A6 送达记录：一条通知在每个站外渠道（网页推送按设备）上的发送与送达状态；推送失败自动改发邮件，新的一行记下替的是哪一行（A6-06、A6-14）';
COMMENT ON COLUMN notification_delivery.status IS 'QUEUED 待发（含重试中）→ SENT 已交给渠道 → DELIVERED 渠道确认送达；QUEUED 或 SENT → FAILED（终态，要有错误码）；QUEUED → SKIPPED（没绑定、未验证、订阅失效、余额为零停用付费渠道、渠道未开通）';
COMMENT ON COLUMN notification_delivery.skip_reason IS 'NO_BINDING 没绑这个渠道；UNVERIFIED 地址未验证；SUBSCRIPTION_EXPIRED 推送订阅已失效；INSUFFICIENT_BALANCE 余额为零，付费渠道停用（A5-14、A6-10）；CHANNEL_UNAVAILABLE 渠道还没开通（如微信公众号未批，A6-11）';
CREATE INDEX notification_delivery_due ON notification_delivery (not_before) WHERE status = 'QUEUED';
CREATE INDEX notification_delivery_by_notification ON notification_delivery (tenant_id, notification_id);
-- 渠道回执（Novu、各渠道的回调）不带租户：按“系统 + 对方编号”跨租户找回这一行，重放不重复处理
CREATE UNIQUE INDEX notification_delivery_provider_message ON notification_delivery (provider, provider_message_id)
  WHERE provider_message_id IS NOT NULL;

-- 状态流转与时间戳
CREATE FUNCTION a6_delivery_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_prev text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('QUEUED', 'SKIPPED') THEN
      RAISE EXCEPTION '送达记录只能以 QUEUED 或 SKIPPED 建立，发送结果走状态变更';
    END IF;
    IF NEW.fallback_of_id IS NOT NULL THEN
      SELECT d.status INTO v_prev FROM notification_delivery d WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.fallback_of_id;
      IF v_prev IS NOT NULL AND v_prev NOT IN ('FAILED', 'SKIPPED') THEN
        RAISE EXCEPTION '只有失败或跳过的送达才能改走别的渠道（被替的那一条现在是 %）', v_prev;
      END IF;
    END IF;
    IF NEW.channel = 'WEB_PUSH' AND NEW.status = 'QUEUED' AND NEW.push_subscription_id IS NULL THEN
      RAISE EXCEPTION '待发的网页推送必须指明发往哪个订阅（哪台设备）';
    END IF;
    -- 推送只能发到这条通知收件人自己的设备上：发错人就是把别人的通知内容送了出去
    IF NEW.push_subscription_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM push_subscription s JOIN notification n ON n.tenant_id = s.tenant_id AND n.user_id = s.user_id
         WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.push_subscription_id AND n.id = NEW.notification_id) THEN
      RAISE EXCEPTION '推送订阅必须属于这条通知的收件人';
    END IF;
    -- 已失效或被撤销的订阅不再往上推（应当记 SKIPPED，改走别的渠道）
    IF NEW.status = 'QUEUED' AND NEW.push_subscription_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM push_subscription s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.push_subscription_id AND s.status <> 'ACTIVE') THEN
      RAISE EXCEPTION '推送订阅已失效或被撤销，不能再往上推';
    END IF;
    NEW.created_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.notification_id <> OLD.notification_id OR NEW.channel <> OLD.channel
     OR NEW.idempotency_key <> OLD.idempotency_key OR NEW.fallback_of_id IS DISTINCT FROM OLD.fallback_of_id
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION '送达记录的编号、所属通知、渠道、幂等键、替代关系不许改';
  END IF;
  IF NEW.push_subscription_id IS NOT NULL AND NEW.push_subscription_id IS DISTINCT FROM OLD.push_subscription_id THEN
    RAISE EXCEPTION '送达记录的推送订阅不许改（订阅被删除时自动置空）';
  END IF;
  IF OLD.usage_charge_id IS NOT NULL AND NEW.usage_charge_id IS DISTINCT FROM OLD.usage_charge_id THEN
    RAISE EXCEPTION '已经记下的计费明细不许改';
  END IF;
  IF OLD.status IN ('DELIVERED', 'FAILED', 'SKIPPED') THEN
    -- 终态：只有“订阅被删除时置空”这一种改动
    IF (to_jsonb(NEW) - 'push_subscription_id' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'push_subscription_id' - 'updated_at') THEN
      RAISE EXCEPTION '送达记录已经是终态（%），不许再改', OLD.status;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'QUEUED' AND NEW.status = 'QUEUED' THEN
    NULL;   -- 重试中：记次数、退避时间、错误、对方编号、计费明细
  ELSIF OLD.status = 'QUEUED' AND NEW.status = 'SENT' THEN
    NEW.sent_at := COALESCE(NEW.sent_at, now());
  ELSIF OLD.status IN ('QUEUED', 'SENT') AND NEW.status = 'DELIVERED' THEN
    NEW.sent_at := COALESCE(NEW.sent_at, OLD.sent_at, now());
    NEW.delivered_at := COALESCE(NEW.delivered_at, now());
  ELSIF OLD.status IN ('QUEUED', 'SENT') AND NEW.status = 'FAILED' THEN
    NEW.failed_at := COALESCE(NEW.failed_at, now());
  ELSIF OLD.status = 'QUEUED' AND NEW.status = 'SKIPPED' THEN
    NULL;
  ELSIF OLD.status = 'SENT' AND NEW.status = 'SENT' THEN
    IF NEW.sent_at IS DISTINCT FROM OLD.sent_at THEN
      RAISE EXCEPTION '发出时间记下之后不许改';
    END IF;
  ELSE
    RAISE EXCEPTION '送达记录不能从 % 变成 %', OLD.status, NEW.status;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER notification_delivery_guard BEFORE INSERT OR UPDATE ON notification_delivery
  FOR EACH ROW EXECUTE FUNCTION a6_delivery_guard();

-- 汇总到通知：有一个送达就是 DELIVERED；否则有一个发出就是 SENT；否则还有待发就是 QUEUED；全部失败或跳过就是 FAILED
CREATE FUNCTION a6_delivery_rollup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE notification n
     SET status = s.status, sent_at = s.first_sent
    FROM (SELECT CASE WHEN bool_or(d.status = 'DELIVERED') THEN 'DELIVERED'
                      WHEN bool_or(d.status = 'SENT') THEN 'SENT'
                      WHEN bool_or(d.status = 'QUEUED') THEN 'QUEUED'
                      ELSE 'FAILED' END AS status,
                 min(d.sent_at) AS first_sent
            FROM notification_delivery d
           WHERE d.tenant_id = NEW.tenant_id AND d.notification_id = NEW.notification_id) s
   WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.notification_id
     AND (n.status, n.sent_at) IS DISTINCT FROM (s.status, s.first_sent);
  RETURN NULL;
END $$;
CREATE TRIGGER notification_delivery_rollup AFTER INSERT OR UPDATE OF status, sent_at ON notification_delivery
  FOR EACH ROW EXECUTE FUNCTION a6_delivery_rollup();

SELECT app_secure_tenant_table('notification_delivery', 'SELECT, INSERT, UPDATE');
-- 本人或系统：商户请求只能动自己那条通知的送达记录（例如“发一条测试通知”）
CREATE POLICY own_or_system ON notification_delivery AS RESTRICTIVE FOR ALL TO app_user
  USING (app_is_program_session() OR EXISTS (SELECT 1 FROM notification n WHERE n.tenant_id = notification_delivery.tenant_id
                                          AND n.id = notification_delivery.notification_id AND n.user_id = app_user_id()))
  WITH CHECK (app_is_program_session() OR EXISTS (SELECT 1 FROM notification n WHERE n.tenant_id = notification_delivery.tenant_id
                                               AND n.id = notification_delivery.notification_id AND n.user_id = app_user_id()));

-- ---------------------------------------------------------------------
-- 6. notification_action：一键操作链接（A6-08）
-- ---------------------------------------------------------------------
CREATE TABLE notification_action (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  notification_id uuid NOT NULL,                                            -- 链接出现在哪条通知里；只有这条通知的收件人能用
  action          text NOT NULL CHECK (action IN ('POST_CANCEL', 'POST_CONFIRM')),   -- 撤下这条帖子；确认发布（TikTok 等 L1 的帖子）
  post_id         uuid NOT NULL,                                            -- 目标帖子（social_post，F 域；外键在集成时加）
  token_hash      bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),   -- 短链里随机令牌的 SHA-256；明文不落库
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT (now() + interval '15 minutes'),
  used_at         timestamptz,                                              -- 用掉的时刻；记下之后不许再改
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, notification_id) REFERENCES notification (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT notification_action_ttl CHECK (expires_at > created_at AND expires_at <= created_at + interval '15 minutes'),
  CONSTRAINT notification_action_used_in_time CHECK (used_at IS NULL OR (used_at >= created_at AND used_at <= expires_at))
);
COMMENT ON TABLE notification_action IS 'A6 一键操作链接：邮件与推送里的低风险操作（撤下帖子、确认发布）用短链，15 分钟内有效、只能用一次（A6-08）。退款、改收款账户、域名、删数据这类动作永远不做成一键链接';
COMMENT ON COLUMN notification_action.action IS '只允许低风险动作。加新动作要改这条约束并经评审；自主度为 L0 的动作（packages/core 的 ACTION_AUTONOMY）不许加进来';
CREATE INDEX notification_action_by_notification ON notification_action (tenant_id, notification_id);
CREATE INDEX notification_action_expired ON notification_action (expires_at) WHERE used_at IS NULL;   -- 清理过期链接

CREATE FUNCTION a6_notification_action_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.created_at > now() THEN
      RAISE EXCEPTION '操作链接的生成时间不能在将来';
    END IF;
    IF NEW.used_at IS NOT NULL THEN
      RAISE EXCEPTION '操作链接不能以“已用过”建立';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.used_at IS NOT NULL THEN
    RAISE EXCEPTION '这条操作链接已经用过了，只能用一次';
  END IF;
  IF (to_jsonb(NEW) - 'used_at') IS DISTINCT FROM (to_jsonb(OLD) - 'used_at') THEN
    RAISE EXCEPTION '操作链接只能被“用掉”，别的内容不许改';
  END IF;
  IF NEW.used_at IS NOT NULL THEN
    NEW.used_at := now();   -- 取数据库时钟，不接受调用方回填；过了有效期由 CHECK 拒绝
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER notification_action_guard BEFORE INSERT OR UPDATE ON notification_action
  FOR EACH ROW EXECUTE FUNCTION a6_notification_action_guard();

SELECT app_secure_tenant_table('notification_action', 'SELECT, INSERT, UPDATE');   -- 不给删除：过期链接由平台任务清理
CREATE POLICY own_or_system ON notification_action AS RESTRICTIVE FOR ALL TO app_user
  USING (app_is_program_session() OR EXISTS (SELECT 1 FROM notification n WHERE n.tenant_id = notification_action.tenant_id
                                          AND n.id = notification_action.notification_id AND n.user_id = app_user_id()))
  WITH CHECK (app_is_program_session() OR EXISTS (SELECT 1 FROM notification n WHERE n.tenant_id = notification_action.tenant_id
                                               AND n.id = notification_action.notification_id AND n.user_id = app_user_id()));

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('push_subscription', 'TENANT', 'A6', false, false, '网页推送的订阅，每个浏览器一行；成员被移除时级联删除；商户请求只能动自己的'),
  ('notification_pref', 'TENANT', 'A6', false, false, '通知偏好：个人按事件选渠道、摘要、免打扰；租户默认与询盘升级'),
  ('notification_delivery', 'TENANT', 'A6', false, false, '每条通知在各站外渠道的送达记录；状态汇总回 notification'),
  ('notification_action', 'TENANT', 'A6', false, false, '一键操作链接：只存令牌哈希，15 分钟内有效，只能用一次');
