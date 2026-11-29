-- =====================================================================
-- 0154_a6_notification.sql 的断言：通知、送达记录、渠道绑定、网页推送订阅、通知偏好、一键操作链接
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出；满足时输出 ok N，最后一条是“全部测试通过”。
-- 角色约定：app_user 设了 app.user_id 是“商户请求”（本人）；不设 app.user_id 是“工作流、通知分发”（系统）。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-my','Lamp MY Sdn Bhd','甲：马来西亚灯饰厂','MY','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-sg','Kettle SG Pte Ltd','乙：新加坡小家电厂','SG','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','甲老板'),
 ('aaaaaaaa-1111-0000-0000-000000000003','sales@lamp.example','甲的业务员'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','乙老板'),
 ('cccccccc-1111-0000-0000-000000000004','outsider@example.com','不是甲的成员'),
 ('eeeeeeee-1111-0000-0000-000000000009','ops@platform.example','运营同事');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','SALES'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO staff_account (user_id, role) VALUES ('eeeeeeee-1111-0000-0000-000000000009','PLATFORM_ADMIN');
-- WhatsApp 通知按条计费（A6-10）：价目表里有它的单价；甲的钱包有 10 美元
INSERT INTO price_list (id, version, effective_from) VALUES ('d0000000-0000-0000-0000-000000000001', 1, now());
INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
VALUES ('d1000000-0000-0000-0000-000000000003','d0000000-0000-0000-0000-000000000001', 3000, 'THIRD_PARTY', 'whatsapp:my', 'COUNT', 'WHATSAPP_MESSAGE', 10000, 13000);
UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = 'eeeeeeee-1111-0000-0000-000000000009' WHERE version = 1;
INSERT INTO wallet (tenant_id, currency) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','USD');
INSERT INTO topup (id, tenant_id, currency, method, amount_minor) VALUES ('a0000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','USD','MANUAL', 1000);
UPDATE topup SET status = 'CREDITED', bank_reference = 'REF-A-1', credited_by = 'eeeeeeee-1111-0000-0000-000000000009' WHERE id = 'a0000000-0000-0000-0000-000000000001';
-- 乙的绑定、订阅、偏好、通知各一行，下面验证甲看不到
INSERT INTO notification_binding (tenant_id, user_id, channel, address, verified_at)
VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','EMAIL','boss@kettle.example', now());
INSERT INTO push_subscription (id, tenant_id, user_id, endpoint_hash, subscription_enc, device_label)
VALUES ('b6000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002',
        sha256('https://push.example/shared-endpoint'::bytea), '\x01'::bytea, 'Desktop · Chrome');
INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','*','{EMAIL}');
INSERT INTO notification (id, tenant_id, user_id, template_key, payload, dedupe_key, event_type)
VALUES ('b7000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002',
        'inquiry.received', '{"country":"DE"}', 'evt-b-1', 'inquiry.received');
-- 通知里的一键操作指向社媒帖子：造父数据（组合外键 (tenant_id, post_id)）
INSERT INTO social_connection (id, tenant_id, provider, external_team_id) VALUES
 ('f1100000-0000-4000-8000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'BUNDLE_SOCIAL', 'team-a6-notify'),
 ('f1100000-0000-4000-8000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', 'BUNDLE_SOCIAL', 'team-a6-notify-b');
INSERT INTO social_account (id, tenant_id, connection_id, provider, platform, external_account_id) VALUES
 ('f1200000-0000-4000-8000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'f1100000-0000-4000-8000-000000000001', 'BUNDLE_SOCIAL', 'FACEBOOK', 'fb-a6-notify'),
 ('f1200000-0000-4000-8000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', 'f1100000-0000-4000-8000-000000000002', 'BUNDLE_SOCIAL', 'FACEBOOK', 'fb-a6-notify-b');
INSERT INTO content_plan (id, tenant_id, week_start) VALUES
 ('f6000000-0000-4000-8000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '2026-11-30'),
 ('f6000000-0000-4000-8000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', '2026-11-30');
INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at) VALUES
 ('f1000000-0000-4000-8000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'f6000000-0000-4000-8000-000000000001',
  'f1200000-0000-4000-8000-000000000001', 'FACEBOOK', 'TEXT_ONLY', 'en', now() + interval '3 days'),
 ('f1000000-0000-4000-8000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'f6000000-0000-4000-8000-000000000001',
  'f1200000-0000-4000-8000-000000000001', 'FACEBOOK', 'TEXT_ONLY', 'en', now() + interval '4 days'),
 ('f1000000-0000-4000-8000-000000000003', 'bbbbbbbb-0000-0000-0000-000000000002', 'f6000000-0000-4000-8000-000000000002',
  'f1200000-0000-4000-8000-000000000002', 'FACEBOOK', 'TEXT_ONLY', 'en', now() + interval '5 days'),
 ('f1000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'f6000000-0000-4000-8000-000000000001',
  'f1200000-0000-4000-8000-000000000001', 'FACEBOOK', 'TEXT_ONLY', 'en', now() + interval '3 days'),
 ('f1000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'f6000000-0000-4000-8000-000000000001',
  'f1200000-0000-4000-8000-000000000001', 'FACEBOOK', 'TEXT_ONLY', 'en', now() + interval '4 days');

RESET ROLE;

-- =====================================================================
-- 1. 渠道绑定：渠道加了 Telegram；只能绑本租户成员；本人只能绑自己
-- =====================================================================
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO notification_binding (tenant_id, user_id, channel, address, verified_at) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','EMAIL','boss@lamp.example', now()),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','TELEGRAM','123456789', now());
DO $$ BEGIN
  IF (SELECT count(*) FROM notification_binding) <> 2 THEN RAISE EXCEPTION 'owner should see its own 2 bindings' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1a: 老板绑了邮箱和 Telegram（A6-13 新渠道）';
  BEGIN  -- 把自己的地址挂到业务员名下
    INSERT INTO notification_binding (tenant_id, user_id, channel, address)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','EMAIL','boss@lamp.example');
    RAISE EXCEPTION 'member bound a channel for someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 1b: 商户请求只能绑自己的渠道（挂不到别人名下）';
  END;
  BEGIN
    INSERT INTO notification_binding (tenant_id, user_id, channel, address)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','SMS','+60123456789');
    RAISE EXCEPTION 'unknown binding channel' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_binding (tenant_id, user_id, channel, address)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','WECHAT','   ');
    RAISE EXCEPTION 'blank address' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_binding (tenant_id, user_id, channel, address)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','EMAIL','other@lamp.example');
    RAISE EXCEPTION 'two addresses for one channel' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 1c: 渠道取值受约束，地址不能为空，每人每个渠道一个地址';
  END;
  BEGIN
    INSERT INTO notification_binding (tenant_id, user_id, channel, address)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','aaaaaaaa-1111-0000-0000-000000000001','EMAIL','boss@lamp.example');
    RAISE EXCEPTION 'cross-tenant binding' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 1d: 写不进别的租户';
  END;
END $$;
-- 系统（没有 app.user_id）：替验证通过的成员落绑定
RESET app.user_id;
SET app.initiator = 'SYSTEM';
INSERT INTO notification_binding (tenant_id, user_id, channel, address)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','WHATSAPP','+60123450003');
SET app.initiator = '';
DO $$ BEGIN
  BEGIN  -- 不是甲的成员
    INSERT INTO notification_binding (tenant_id, user_id, channel, address)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-1111-0000-0000-000000000004','EMAIL','outsider@example.com');
    RAISE EXCEPTION 'binding for a non-member' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation OR insufficient_privilege THEN RAISE NOTICE 'ok 1e: 空用户会话绑不了别人的渠道（R-041 收紧后由行级安全拦，组合外键仍兜底）';
  END;
  PERFORM set_config('app.initiator', 'SYSTEM', true);
  IF (SELECT count(*) FROM notification_binding) <> 3 THEN RAISE EXCEPTION 'system should see all 3 bindings of tenant A' USING ERRCODE='T0001'; END IF;
  PERFORM set_config('app.initiator', '', true);
END $$;
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000003';
DO $$
DECLARE n int;
BEGIN
  IF (SELECT count(*) FROM notification_binding) <> 1 OR (SELECT channel FROM notification_binding) <> 'WHATSAPP' THEN
    RAISE EXCEPTION 'sales should see only its own binding' USING ERRCODE='T0001'; END IF;
  UPDATE notification_binding SET address = 'sales-took-over@lamp.example' WHERE user_id = 'aaaaaaaa-1111-0000-0000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'sales changed the owner''s binding' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1f: 系统可以替成员落绑定；成员只看得到、改得了自己的绑定';
END $$;
RESET ROLE;

-- =====================================================================
-- 2. 通知偏好：每人按事件选渠道、摘要、免打扰；租户级默认与询盘升级
-- =====================================================================
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO notification_pref (tenant_id, user_id, event_type, channels, quiet_start_minute, quiet_end_minute) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','*','{WEB_PUSH,EMAIL}', 1320, 420);   -- 22:00 到 07:00
INSERT INTO notification_pref (tenant_id, user_id, event_type, channels, digest) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','inquiry.received','{WEB_PUSH,EMAIL,WHATSAPP}', false),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','content_plan.upcoming', NULL, true),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','site.published','{}', NULL);
-- 租户级：询盘 5 分钟未读再推一次、30 分钟未处理通知管理员（A6-05，可按租户调整）
INSERT INTO notification_pref (tenant_id, user_id, event_type, inquiry_remind_minutes, inquiry_escalate_minutes, updated_by)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001', NULL, '*', 5, 30, 'aaaaaaaa-1111-0000-0000-000000000001');
DO $$ BEGIN
  RAISE NOTICE 'ok 2a: 老板设了默认渠道与免打扰（跨夜 22:00–07:00）、按事件改渠道、周预告并入摘要、发布通知只看站内；租户级设了询盘升级';
  BEGIN
    INSERT INTO notification_pref (tenant_id, user_id, event_type, inquiry_remind_minutes) VALUES ('aaaaaaaa-0000-0000-0000-000000000001', NULL, '*', 10);
    RAISE EXCEPTION 'two tenant-level default rows' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_pref (tenant_id, user_id, event_type, channels)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','inquiry.received','{EMAIL}');
    RAISE EXCEPTION 'two rows for one user and event' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 2b: 同一个人（或租户级）同一事件只有一行，租户级的空 user_id 也算重复';
  END;
  BEGIN
    INSERT INTO notification_pref (tenant_id, user_id, event_type, channels)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','payment.succeeded','{SMS}');
    RAISE EXCEPTION 'unknown channel in preference' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 站内消息总是有的，不是可选的站外渠道
    INSERT INTO notification_pref (tenant_id, user_id, event_type, channels)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','payment.succeeded','{IN_APP}');
    RAISE EXCEPTION 'IN_APP as an optional channel' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_pref (tenant_id, user_id, event_type, channels)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','Payment Succeeded','{EMAIL}');
    RAISE EXCEPTION 'malformed event type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2c: 渠道只能是站外的六种；事件类型要合格式';
  END;
  BEGIN  -- CHECK 先于唯一键检查：老板已有的默认行不影响这里报的是 CHECK
    INSERT INTO notification_pref (tenant_id, user_id, event_type, quiet_start_minute)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','*', 1320);
    RAISE EXCEPTION 'quiet hours without an end' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_pref (tenant_id, user_id, event_type, quiet_start_minute, quiet_end_minute)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', NULL, 'inquiry.unattended', 600, 600);
    RAISE EXCEPTION 'empty quiet window' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_pref (tenant_id, user_id, event_type, channels, quiet_start_minute, quiet_end_minute)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', NULL, 'payment.failed', '{EMAIL}', 1320, 420);
    RAISE EXCEPTION 'quiet hours on an event row' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_pref (tenant_id, user_id, event_type, quiet_start_minute, quiet_end_minute)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', NULL, '*', 1440, 420);
    RAISE EXCEPTION 'minute of day out of range' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2d: 免打扰要成对、不能首尾相同、不能按事件设、分钟数在一天之内';
  END;
  BEGIN  -- 询盘升级按租户调整，不是个人偏好
    INSERT INTO notification_pref (tenant_id, user_id, event_type, inquiry_escalate_minutes)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','post.failed', 30);
    RAISE EXCEPTION 'escalation on a personal row' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_pref (tenant_id, user_id, event_type) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','post.failed');
    RAISE EXCEPTION 'empty preference row' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 2e: 询盘升级只能设在租户级；什么都没设的空行进不来';
  END;
  BEGIN  -- 老板替业务员改偏好
    INSERT INTO notification_pref (tenant_id, user_id, event_type, channels)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','inquiry.received','{}');
    RAISE EXCEPTION 'member set preferences for someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 2f: 个人偏好只有本人能设';
  END;
END $$;
-- 业务员：看得到租户级的行和自己的行，看不到老板的个人偏好
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000003';
INSERT INTO notification_pref (tenant_id, user_id, event_type, channels)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003','*','{WHATSAPP}');
DO $$
DECLARE n int;
BEGIN
  IF (SELECT count(*) FROM notification_pref) <> 2
     OR (SELECT count(*) FROM notification_pref WHERE user_id = 'aaaaaaaa-1111-0000-0000-000000000001') <> 0 THEN
    RAISE EXCEPTION 'sales should see the tenant row and its own row only' USING ERRCODE='T0001'; END IF;
  UPDATE notification_pref SET channels = '{}' WHERE user_id = 'aaaaaaaa-1111-0000-0000-000000000001';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'sales changed the owner''s preferences' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2g: 业务员看得到租户级设置和自己的偏好，看不到也改不了老板的';
END $$;
RESET app.user_id;
SET app.initiator = 'SYSTEM';
DO $$ BEGIN
  IF (SELECT count(*) FROM notification_pref) <> 6 THEN RAISE EXCEPTION 'dispatcher should read every preference row of tenant A' USING ERRCODE='T0001'; END IF;
  IF (SELECT channels FROM notification_pref WHERE user_id = 'aaaaaaaa-1111-0000-0000-000000000001' AND event_type = '*') <> '{WEB_PUSH,EMAIL}' THEN
    RAISE EXCEPTION 'owner preference was altered' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO notification_pref (tenant_id, user_id, event_type, channels)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','cccccccc-1111-0000-0000-000000000004','*','{EMAIL}');
    RAISE EXCEPTION 'preference for a non-member' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation OR insufficient_privilege THEN RAISE NOTICE 'ok 2h: 分发任务读得到全租户的偏好；非成员设不了偏好（R-041 后由行级安全拦）';
  END;
END $$;
RESET ROLE;

-- =====================================================================
-- 3. 网页推送订阅：每个浏览器一行；本人只能订阅自己；失效时间由数据库记
-- =====================================================================
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO push_subscription (id, tenant_id, user_id, endpoint_hash, subscription_enc, device_label)
VALUES ('a6000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001',
        sha256('https://push.example/shared-endpoint'::bytea), '\x0a0b'::bytea, 'Android · Chrome');
DO $$ BEGIN
  IF (SELECT status <> 'ACTIVE' OR disabled_at IS NOT NULL FROM push_subscription) THEN RAISE EXCEPTION 'new subscription should be active' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3a: 老板订阅了手机浏览器的推送（同一个推送地址在乙那边也有，不同租户互不影响）';
  BEGIN
    INSERT INTO push_subscription (tenant_id, user_id, endpoint_hash, subscription_enc)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001', sha256('https://push.example/shared-endpoint'::bytea), '\x01'::bytea);
    RAISE EXCEPTION 'same browser subscribed twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO push_subscription (tenant_id, user_id, endpoint_hash, subscription_enc)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001', '\x0102'::bytea, '\x01'::bytea);
    RAISE EXCEPTION 'endpoint hash of the wrong length' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO push_subscription (tenant_id, user_id, endpoint_hash, subscription_enc, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001', sha256('https://push.example/x'::bytea), '\x01'::bytea, 'PAUSED');
    RAISE EXCEPTION 'unknown subscription status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 3b: 同一浏览器在一个租户里只有一行；推送地址摘要必须是 32 字节；状态取值受约束';
  END;
  BEGIN  -- 把自己的手机挂到业务员名下
    INSERT INTO push_subscription (tenant_id, user_id, endpoint_hash, subscription_enc)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003', sha256('https://push.example/y'::bytea), '\x01'::bytea);
    RAISE EXCEPTION 'subscribed a device for someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok 3c: 商户请求只能给自己订阅推送';
  END;
  UPDATE push_subscription SET status = 'EXPIRED' WHERE id = 'a6000000-0000-0000-0000-000000000001';
  IF (SELECT disabled_at IS NULL FROM push_subscription WHERE id = 'a6000000-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'disabled_at not stamped' USING ERRCODE='T0001'; END IF;
  UPDATE push_subscription SET status = 'ACTIVE', subscription_enc = '\x0c0d'::bytea WHERE id = 'a6000000-0000-0000-0000-000000000001';
  IF (SELECT disabled_at IS NOT NULL FROM push_subscription WHERE id = 'a6000000-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'disabled_at not cleared on resubscribe' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE push_subscription SET endpoint_hash = sha256('https://push.example/other'::bytea) WHERE id = 'a6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'endpoint changed in place' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 3d: 失效、重新订阅时数据库记下或清掉失效时间；推送地址不许原地改';
  END;
END $$;
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000003';
INSERT INTO push_subscription (id, tenant_id, user_id, endpoint_hash, subscription_enc, device_label)
VALUES ('a6000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003',
        sha256('https://push.example/sales-phone'::bytea), '\x0e'::bytea, 'iPhone · 主屏幕');
DO $$ BEGIN
  IF (SELECT count(*) FROM push_subscription) <> 1 THEN RAISE EXCEPTION 'sales should see only its own subscription' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3e: 业务员只看得到自己的设备';
END $$;
RESET ROLE;

-- =====================================================================
-- 4. 通知：一人一行、去重键按人唯一且必填；就是站内消息；商户请求只看得到自己的
-- =====================================================================
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
RESET app.user_id;   -- 通知分发任务
SET app.initiator = 'SYSTEM';
INSERT INTO notification (id, tenant_id, user_id, template_key, payload, dedupe_key, event_type, event_id) VALUES
 ('a7000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001',
  'inquiry.received', '{"country":"DE","product":"LED 面板灯","qty":500}', 'evt-1', 'inquiry.received', 'e0000000-0000-0000-0000-000000000001'),
 ('a7000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000003',
  'inquiry.received', '{"country":"DE","product":"LED 面板灯","qty":500}', 'evt-1', 'inquiry.received', 'e0000000-0000-0000-0000-000000000001'),
 ('a7000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001',
  'payment.failed', '{}', 'evt-2', 'payment.failed', 'e0000000-0000-0000-0000-000000000002'),
 ('a7000000-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001',
  'site.published', '{}', 'evt-4', 'site.published', 'e0000000-0000-0000-0000-000000000004');
DO $$
DECLARE i int;
BEGIN
  -- 事件至少投递一次：同一个事件给同一个人重放 10 次
  FOR i IN 1..10 LOOP
    INSERT INTO notification (tenant_id, user_id, template_key, payload, dedupe_key, event_type)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','inquiry.received','{}','evt-1','inquiry.received')
    ON CONFLICT (tenant_id, user_id, dedupe_key) DO NOTHING;
  END LOOP;
  IF (SELECT count(*) FROM notification WHERE dedupe_key = 'evt-1') <> 2 THEN
    RAISE EXCEPTION 'replayed event notified a person more than once' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM notification WHERE channel <> 'IN_APP' OR status <> 'QUEUED') <> 0 THEN
    RAISE EXCEPTION 'new notifications should be in-app rows, queued' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4a: 同一事件发给两个人各一行；给同一个人重放 10 次只有一行；这一行就是站内消息';
  BEGIN
    INSERT INTO notification (tenant_id, user_id, template_key, payload) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','x.y','{}');
    RAISE EXCEPTION 'notification without dedupe key' USING ERRCODE='T0001';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  BEGIN  -- 旧写法：每个渠道一行
    INSERT INTO notification (tenant_id, user_id, channel, template_key, payload, dedupe_key) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','EMAIL','x.y','{}','legacy-1');
    RAISE EXCEPTION 'per-channel notification row accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification (tenant_id, user_id, template_key, payload, dedupe_key, event_type) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','x.y','{}','bad-type','NewInquiry');
    RAISE EXCEPTION 'malformed event type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification (tenant_id, user_id, template_key, payload, dedupe_key, status) VALUES
     ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','x.y','{}','bad-status','READ');
    RAISE EXCEPTION 'unknown notification status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 4b: 去重键必填；不能再按渠道一行；事件类型要合格式；状态取值受约束';
  END;
  IF (SELECT count(*) FROM notification) <> 4 THEN RAISE EXCEPTION 'dispatcher should see all notifications of tenant A' USING ERRCODE='T0001'; END IF;
END $$;
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000003';
DO $$
DECLARE n int;
BEGIN
  IF (SELECT count(*) FROM notification) <> 1 OR (SELECT user_id FROM notification) <> 'aaaaaaaa-1111-0000-0000-000000000003' THEN
    RAISE EXCEPTION 'sales should see only its own notification' USING ERRCODE='T0001'; END IF;
  UPDATE notification SET read_at = now() WHERE id = 'a7000000-0000-0000-0000-000000000001';   -- 老板的
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'sales marked the owner''s notification read' USING ERRCODE='T0001'; END IF;
  DELETE FROM notification WHERE id = 'a7000000-0000-0000-0000-000000000002';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'sales deleted the owner''s notification' USING ERRCODE='T0001'; END IF;
  UPDATE notification SET read_at = now() WHERE id = 'a7000000-0000-0000-0000-000000000003';
  IF (SELECT read_at IS NULL FROM notification WHERE id = 'a7000000-0000-0000-0000-000000000003') THEN
    RAISE EXCEPTION 'sales could not mark its own notification read' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4c: 站内消息只有本人看得到；本人能标已读，动不了别人的';
END $$;
RESET ROLE;

-- =====================================================================
-- 5. 送达记录：各渠道的状态；推送失败改发邮件；状态汇总回通知；WhatsApp 按条计费
-- =====================================================================
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
RESET app.user_id;
-- 新询盘通知老板：推到他的手机
INSERT INTO notification_delivery (id, tenant_id, notification_id, channel, idempotency_key, push_subscription_id)
VALUES ('a8000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001','WEB_PUSH',
        'a7000000-0000-0000-0000-000000000001:WEB_PUSH:a6000000-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001');
DO $$ BEGIN
  INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, push_subscription_id)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001','WEB_PUSH',
          'a7000000-0000-0000-0000-000000000001:WEB_PUSH:a6000000-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001')
  ON CONFLICT (tenant_id, idempotency_key) DO NOTHING;
  IF (SELECT count(*) FROM notification_delivery) <> 1 THEN RAISE EXCEPTION 'replayed dispatch created a second delivery' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5a: 分发重放按幂等键不重复建送达记录';
  BEGIN  -- 老板的通知推到业务员的手机上
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, push_subscription_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001','WEB_PUSH','wrong-device','a6000000-0000-0000-0000-000000000003');
    RAISE EXCEPTION 'pushed to another person''s device' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 5b: 推送只能发到收件人自己的设备';
  END;
  BEGIN
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001','WEB_PUSH','no-device');
    RAISE EXCEPTION 'queued push without a device' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, push_subscription_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001','EMAIL','email-with-device','a6000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'email delivery bound to a push subscription' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001','IN_APP','in-app');
    RAISE EXCEPTION 'IN_APP delivery row' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, status, sent_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001','EMAIL','born-sent','SENT', now());
    RAISE EXCEPTION 'delivery created as sent' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 5c: 待发的推送要指明设备；邮件不挂设备；站内消息不另记送达；送达记录只能以待发或跳过建立';
  END;
END $$;
-- 推送重试一次，再失败：订阅已失效（410）
UPDATE notification_delivery SET attempts = attempts + 1, error_code = 'TIMEOUT', not_before = now() + interval '1 minute'
WHERE id = 'a8000000-0000-0000-0000-000000000001';
UPDATE notification_delivery SET status = 'FAILED', attempts = attempts + 1, error_code = 'SUBSCRIPTION_GONE', error = 'push service answered 410'
WHERE id = 'a8000000-0000-0000-0000-000000000001';
UPDATE push_subscription SET status = 'EXPIRED' WHERE id = 'a6000000-0000-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT failed_at IS NULL OR attempts <> 2 FROM notification_delivery WHERE id = 'a8000000-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'failure not recorded' USING ERRCODE='T0001'; END IF;
  IF (SELECT status FROM notification WHERE id = 'a7000000-0000-0000-0000-000000000001') <> 'FAILED' THEN
    RAISE EXCEPTION 'only channel failed: notification should roll up to FAILED' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5d: 重试记次数与退避；失败记时间与错误码；唯一的渠道失败时通知汇总为 FAILED';
END $$;
DO $$ BEGIN
  BEGIN  -- 订阅已失效，不能再往上推
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, push_subscription_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000002','WEB_PUSH','push-to-expired','a6000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'push queued to an expired subscription' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 5d2: 已失效的推送订阅不能再排队推送';
  END;
END $$;
-- 推送失败自动改发邮件（A6-06）
INSERT INTO notification_delivery (id, tenant_id, notification_id, channel, idempotency_key, fallback_of_id)
VALUES ('a8000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001','EMAIL',
        'a7000000-0000-0000-0000-000000000001:EMAIL:fallback','a8000000-0000-0000-0000-000000000001');
DO $$ BEGIN
  IF (SELECT status FROM notification WHERE id = 'a7000000-0000-0000-0000-000000000001') <> 'QUEUED' THEN
    RAISE EXCEPTION 'fallback queued: notification should be QUEUED again' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, fallback_of_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001','TELEGRAM','second-fallback','a8000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'two fallbacks for one failed delivery' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 邮件还在待发，不能“替”它
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, fallback_of_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001','TELEGRAM','fallback-of-queued','a8000000-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'fallback of a delivery that has not failed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 5e: 推送失败改发邮件，通知回到待发；一条失败只改走一次；不能替还没失败的';
  END;
END $$;
UPDATE notification_delivery SET status = 'SENT', provider = 'novu', provider_message_id = 'novu-msg-0001' WHERE id = 'a8000000-0000-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT status <> 'SENT' OR sent_at IS NULL FROM notification WHERE id = 'a7000000-0000-0000-0000-000000000001')
     OR (SELECT sent_at FROM notification WHERE id = 'a7000000-0000-0000-0000-000000000001')
        IS DISTINCT FROM (SELECT sent_at FROM notification_delivery WHERE id = 'a8000000-0000-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'notification should be SENT with the first send time' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5f: 邮件发出：通知汇总为 SENT，sent_at 是第一个站外渠道发出的时刻（询盘到通知的时延指标）';
END $$;
UPDATE notification_delivery SET status = 'DELIVERED' WHERE provider = 'novu' AND provider_message_id = 'novu-msg-0001';
DO $$ BEGIN
  IF (SELECT status FROM notification WHERE id = 'a7000000-0000-0000-0000-000000000001') <> 'DELIVERED'
     OR (SELECT delivered_at IS NULL FROM notification_delivery WHERE id = 'a8000000-0000-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'delivery receipt should roll up to DELIVERED' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5g: 渠道回执按“系统 + 对方编号”找回送达记录，通知汇总为 DELIVERED';
  BEGIN
    UPDATE notification_delivery SET status = 'QUEUED' WHERE id = 'a8000000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'delivered went back to queued' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE notification_delivery SET error = '改一下' WHERE id = 'a8000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'terminal delivery modified' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE notification_delivery SET idempotency_key = 'renamed' WHERE id = 'a8000000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'idempotency key changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 5h: 终态不能倒退、不能再改；幂等键不能改';
  END;
END $$;
-- 收款失败通知老板：邮件失败、WhatsApp 因余额为零跳过 → 所有渠道都失败
INSERT INTO notification_delivery (id, tenant_id, notification_id, channel, idempotency_key) VALUES
 ('a8000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000002','EMAIL','a7000000-0000-0000-0000-000000000002:EMAIL');
DO $$ BEGIN
  BEGIN
    UPDATE notification_delivery SET status = 'FAILED' WHERE id = 'a8000000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'failed without an error code' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000002','WHATSAPP','skip-no-reason','SKIPPED');
    RAISE EXCEPTION 'skipped without a reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000002','SMS','sms','QUEUED');
    RAISE EXCEPTION 'unknown delivery channel' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 5i: 失败要有错误码，跳过要有原因，渠道取值受约束';
  END;
END $$;
UPDATE notification_delivery SET status = 'FAILED', error_code = 'HARD_BOUNCE' WHERE id = 'a8000000-0000-0000-0000-000000000003';
INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, status, skip_reason)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000002','WHATSAPP','a7000000-0000-0000-0000-000000000002:WHATSAPP','SKIPPED','INSUFFICIENT_BALANCE');
DO $$ BEGIN
  BEGIN  -- 拿别的通知（收款失败那条）的失败记录，来给新询盘那条通知改走渠道
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, fallback_of_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001','TELEGRAM','foreign-fallback','a8000000-0000-0000-0000-000000000003');
    RAISE EXCEPTION 'fallback across notifications' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'ok 5e2: 改走渠道只能替同一条通知里的失败记录（组合外键）';
  END;
END $$;
RESET ROLE;
SET ROLE app_platform;
DO $$ BEGIN
  IF (SELECT status FROM notification WHERE id = 'a7000000-0000-0000-0000-000000000002') <> 'FAILED' THEN
    RAISE EXCEPTION 'all channels failed: notification should be FAILED' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM notification WHERE status = 'FAILED') <> 1 THEN
    RAISE EXCEPTION 'ops alert query should find exactly the one notification that reached nobody' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5j: 邮件失败、WhatsApp 因余额为零跳过：通知汇总为 FAILED，运营台跨租户查得到（告警）';
  BEGIN  -- 甲的送达记录挂到乙的通知上
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','b7000000-0000-0000-0000-000000000001','EMAIL','x-tenant');
    RAISE EXCEPTION 'delivery attached to another tenant''s notification' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'ok 5k: 送达记录挂不到别的租户的通知上（组合外键）';
  END;
END $$;
RESET ROLE;
-- WhatsApp：发出去的每一条都要先在钱包里记一笔消耗（A6-10、A5-24）
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
RESET app.user_id;
INSERT INTO notification_delivery (id, tenant_id, notification_id, channel, idempotency_key) VALUES
 ('a8000000-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000004','WHATSAPP','a7000000-0000-0000-0000-000000000004:WHATSAPP'),
 ('a8000000-0000-0000-0000-000000000005','aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000004','EMAIL','a7000000-0000-0000-0000-000000000004:EMAIL');
DO $$ BEGIN
  BEGIN
    UPDATE notification_delivery SET status = 'SENT' WHERE id = 'a8000000-0000-0000-0000-000000000004';
    RAISE EXCEPTION 'WhatsApp sent without a charge' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO usage_charge (id, tenant_id, currency, idempotency_key, charge_kind, task_key, price_list_id, price_item_id,
                            quantity, cost_micros, markup_bps, price_micros, amount_micros)
  VALUES ('a5000000-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','USD','notification_delivery:a8000000-0000-0000-0000-000000000004',
          'THIRD_PARTY','notify.whatsapp','d0000000-0000-0000-0000-000000000001','d1000000-0000-0000-0000-000000000003', 1, 10000, 3000, 13000, 13000);
  BEGIN
    UPDATE notification_delivery SET usage_charge_id = 'a5000000-0000-0000-0000-000000000004' WHERE id = 'a8000000-0000-0000-0000-000000000005';
    RAISE EXCEPTION 'charge attached to an email delivery' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE notification_delivery SET usage_charge_id = 'a5000000-0000-0000-0000-000000000004', status = 'SENT', provider = 'novu', provider_message_id = 'novu-wa-0001'
  WHERE id = 'a8000000-0000-0000-0000-000000000004';
  IF (SELECT balance_micros FROM balance_gate) <> 10000000 - 13000 THEN
    RAISE EXCEPTION 'WhatsApp message should cost 13,000 micros from the wallet' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE notification_delivery SET usage_charge_id = NULL WHERE id = 'a8000000-0000-0000-0000-000000000004';
    RAISE EXCEPTION 'charge detached from a sent WhatsApp message' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, provider, provider_message_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000004','TELEGRAM','dup-provider-id','novu','novu-wa-0001');
    RAISE EXCEPTION 'provider message id reused' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'ok 5l: WhatsApp 先记消耗（0.013 美元）才能标已发；邮件不挂计费；计费明细记下后不能摘掉；对方编号全局唯一';
  END;
END $$;
-- 本人或系统：业务员（商户请求）只看得到、写得进自己那条通知的送达记录
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000003';
DO $$ BEGIN
  IF (SELECT count(*) FROM notification_delivery) <> 0 THEN RAISE EXCEPTION 'sales sees deliveries of the owner''s notifications' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001','EMAIL','sales-meddles');
    RAISE EXCEPTION 'sales queued a delivery for the owner''s notification' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- 自己的通知：发一条测试推送到自己的手机
  INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key, push_subscription_id)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000003','WEB_PUSH','sales-test-push','a6000000-0000-0000-0000-000000000003');
  IF (SELECT count(*) FROM notification_delivery) <> 1 THEN RAISE EXCEPTION 'sales should see its own delivery' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 5m: 商户请求只能看、写自己那条通知的送达记录';
END $$;
RESET ROLE;

-- =====================================================================
-- 6. 一键操作链接：只允许低风险动作；15 分钟内有效；只能用一次
-- =====================================================================
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
RESET app.user_id;
INSERT INTO notification_action (id, tenant_id, notification_id, action, post_id, token_hash) VALUES
 ('a9000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000004','POST_CANCEL',
  'f1000000-0000-0000-0000-000000000001', sha256('token-0001'::bytea));
-- 20 分钟前生成、5 分钟前就过期的链接
INSERT INTO notification_action (id, tenant_id, notification_id, action, post_id, token_hash, created_at, expires_at) VALUES
 ('a9000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000004','POST_CONFIRM',
  'f1000000-0000-0000-0000-000000000002', sha256('token-0002'::bytea), now() - interval '20 minutes', now() - interval '5 minutes');
DO $$
DECLARE n int;
BEGIN
  IF (SELECT expires_at - created_at FROM notification_action WHERE id = 'a9000000-0000-0000-0000-000000000001') <> interval '15 minutes' THEN
    RAISE EXCEPTION 'default lifetime should be 15 minutes' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 高风险动作不能做成一键链接
    INSERT INTO notification_action (tenant_id, notification_id, action, post_id, token_hash)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000004','REFUND_CREATE', 'f1000000-0000-4000-8000-000000000002', sha256('token-x1'::bytea));
    RAISE EXCEPTION 'high-risk one-click action accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_action (tenant_id, notification_id, action, post_id, token_hash, expires_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000004','POST_CANCEL', 'f1000000-0000-4000-8000-000000000002', sha256('token-x2'::bytea), now() + interval '16 minutes');
    RAISE EXCEPTION 'link valid for more than 15 minutes' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_action (tenant_id, notification_id, action, post_id, token_hash)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000004','POST_CANCEL', 'f1000000-0000-4000-8000-000000000002', sha256('token-0001'::bytea));
    RAISE EXCEPTION 'token reused' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_action (tenant_id, notification_id, action, post_id, token_hash, created_at, expires_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000004','POST_CANCEL', 'f1000000-0000-4000-8000-000000000002', sha256('token-x3'::bytea),
            now() + interval '1 hour', now() + interval '1 hour 10 minutes');
    RAISE EXCEPTION 'link created in the future' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_action (tenant_id, notification_id, action, post_id, token_hash)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000004','POST_CANCEL', 'f1000000-0000-4000-8000-000000000002', '\x00'::bytea);
    RAISE EXCEPTION 'token hash of the wrong length' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'ok 6a: 只允许撤下帖子、确认发布；最长 15 分钟；令牌只存 32 字节哈希且不重复；生成时间不能在将来';
  END;
  -- 用掉：调用方回填的时间不算，取数据库时钟
  UPDATE notification_action SET used_at = now() - interval '1 hour'
  WHERE token_hash = sha256('token-0001'::bytea) AND used_at IS NULL AND expires_at > now();
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 OR (SELECT used_at <> now() FROM notification_action WHERE id = 'a9000000-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'first use should succeed and be stamped by the database' USING ERRCODE='T0001'; END IF;
  -- 第二次点：按“未用过”匹配不到；硬改也不行
  UPDATE notification_action SET used_at = now()
  WHERE token_hash = sha256('token-0001'::bytea) AND used_at IS NULL AND expires_at > now();
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 0 THEN RAISE EXCEPTION 'link used twice' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE notification_action SET used_at = now() WHERE id = 'a9000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'used link reused by force' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE notification_action SET used_at = NULL WHERE id = 'a9000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'used link reset' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 6b: 链接只能用一次：第二次匹配不到，硬改、清空都被拒绝';
  END;
  BEGIN
    UPDATE notification_action SET used_at = now() WHERE id = 'a9000000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'expired link used' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE notification_action SET post_id = 'f1000000-0000-4000-8000-000000000002' WHERE id = 'a9000000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'link retargeted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN RAISE NOTICE 'ok 6c: 过期的链接用不了；链接指向的帖子不许改';
  END;
END $$;
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000003';
DO $$
DECLARE n int;
BEGIN
  IF (SELECT count(*) FROM notification_action) <> 0 THEN RAISE EXCEPTION 'sales sees the owner''s action links' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6d: 操作链接只有那条通知的收件人看得到';
END $$;
RESET ROLE;

-- =====================================================================
-- 7. 成员被移除：他的绑定、订阅、偏好随成员关系一起删除；通知记录保留
-- =====================================================================
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DELETE FROM membership WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND user_id = 'aaaaaaaa-1111-0000-0000-000000000003';
-- 老板在设置里删掉已失效的那台手机：已是终态（FAILED）的送达记录也只是摘掉设备
DELETE FROM push_subscription WHERE id = 'a6000000-0000-0000-0000-000000000001';
RESET app.user_id;
DO $$ BEGIN
  IF (SELECT (status, push_subscription_id IS NULL) IS DISTINCT FROM ('FAILED', true)
        FROM notification_delivery WHERE id = 'a8000000-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'terminal delivery should keep its status and drop the deleted device' USING ERRCODE='T0001'; END IF;
END $$;
DO $$ BEGIN
  IF (SELECT count(*) FROM notification_binding WHERE user_id = 'aaaaaaaa-1111-0000-0000-000000000003') <> 0
     OR (SELECT count(*) FROM push_subscription WHERE user_id = 'aaaaaaaa-1111-0000-0000-000000000003') <> 0
     OR (SELECT count(*) FROM notification_pref WHERE user_id = 'aaaaaaaa-1111-0000-0000-000000000003') <> 0 THEN
    RAISE EXCEPTION 'removed member should leave no binding, subscription or preference behind' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM notification WHERE user_id = 'aaaaaaaa-1111-0000-0000-000000000003') <> 1 THEN
    RAISE EXCEPTION 'notification history should stay' USING ERRCODE='T0001'; END IF;
  IF (SELECT push_subscription_id IS NOT NULL FROM notification_delivery WHERE idempotency_key = 'sales-test-push') THEN
    RAISE EXCEPTION 'delivery should drop the deleted subscription' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM notification_binding) <> 2 OR (SELECT count(*) FROM notification_pref WHERE user_id = 'aaaaaaaa-1111-0000-0000-000000000001') <> 4 THEN
    RAISE EXCEPTION 'other members must be untouched' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 7: 移除成员时他的渠道绑定、推送订阅、个人偏好一起删除（不再收到通知）；通知记录保留，送达记录摘掉已删的设备';
END $$;
RESET ROLE;

-- =====================================================================
-- 8. 跨租户与买家端
-- =====================================================================
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
DO $$
DECLARE t text; n bigint;
BEGIN
  FOREACH t IN ARRAY ARRAY['notification','notification_binding','push_subscription','notification_pref','notification_delivery','notification_action'] LOOP
    EXECUTE format('SELECT count(*) FROM %I WHERE tenant_id <> %L', t, 'aaaaaaaa-0000-0000-0000-000000000001') INTO n;
    IF n <> 0 THEN RAISE EXCEPTION 'cross-tenant read on %', t USING ERRCODE='T0001'; END IF;
  END LOOP;
  BEGIN
    INSERT INTO notification (tenant_id, user_id, template_key, payload, dedupe_key)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','x.y','{}','x-tenant');
    RAISE EXCEPTION 'cross-tenant notification' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO push_subscription (tenant_id, user_id, endpoint_hash, subscription_enc)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002', sha256('https://push.example/z'::bytea), '\x01'::bytea);
    RAISE EXCEPTION 'cross-tenant subscription' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES ('bbbbbbbb-0000-0000-0000-000000000002', NULL, '*', '{}');
    RAISE EXCEPTION 'cross-tenant preference' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_delivery (tenant_id, notification_id, channel, idempotency_key)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','b7000000-0000-0000-0000-000000000001','EMAIL','x-tenant');
    RAISE EXCEPTION 'cross-tenant delivery' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_action (tenant_id, notification_id, action, post_id, token_hash)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','b7000000-0000-0000-0000-000000000001','POST_CANCEL', 'f1000000-0000-4000-8000-000000000003', sha256('x-tenant'::bytea));
    RAISE EXCEPTION 'cross-tenant action link' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE notification SET read_at = now() WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
  UPDATE push_subscription SET status = 'REVOKED' WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
  DELETE FROM notification_pref WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
  RAISE NOTICE 'ok 8a: 六张表都只读得到本租户的行；往别的租户写，全被行级安全拒绝';
END $$;
RESET app.tenant_id;
DO $$ BEGIN
  IF (SELECT count(*) FROM notification) <> 0 OR (SELECT count(*) FROM notification_delivery) <> 0 OR (SELECT count(*) FROM push_subscription) <> 0
     OR (SELECT count(*) FROM notification_pref) <> 0 OR (SELECT count(*) FROM notification_binding) <> 0 OR (SELECT count(*) FROM notification_action) <> 0 THEN
    RAISE EXCEPTION 'visible without tenant' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 8b: 没设置租户时什么也读不到';
END $$;
RESET ROLE;
SET ROLE app_platform;
DO $$ BEGIN
  IF (SELECT read_at IS NOT NULL FROM notification WHERE id = 'b7000000-0000-0000-0000-000000000001')
     OR (SELECT status FROM push_subscription WHERE id = 'b6000000-0000-0000-0000-000000000001') <> 'ACTIVE'
     OR (SELECT count(*) FROM notification_pref WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 1 THEN
    RAISE EXCEPTION 'cross-tenant update took effect' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 8c: 甲对乙的通知、订阅、偏好发出的修改一行也没碰到';
END $$;
RESET ROLE;
SET ROLE app_public;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notification','notification_binding','push_subscription','notification_pref','notification_delivery','notification_action'] LOOP
    BEGIN
      EXECUTE format('SELECT count(*) FROM %I', t);
      RAISE EXCEPTION 'app_public can read %', t USING ERRCODE='T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 8d: 买家端角色碰不到通知域的任何一张表';
END $$;
RESET app.tenant_id;
RESET ROLE;

-- =====================================================================
-- 9. 登记簿与注释；库所有者不切角色读不到
-- =====================================================================
DO $$ BEGIN
  IF (SELECT count(*) FROM table_registry WHERE module = 'A6'
        AND table_name IN ('notification','notification_binding','push_subscription','notification_pref','notification_delivery','notification_action')) <> 6 THEN
    RAISE EXCEPTION 'A6 tables should be registered under A6' USING ERRCODE='T0001'; END IF;
  IF obj_description('notification'::regclass, 'pg_class') NOT LIKE 'A6 %' OR obj_description('notification_binding'::regclass, 'pg_class') NOT LIKE 'A6 %' THEN
    RAISE EXCEPTION 'baseline tables should be re-commented under A6' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM notification) <> 0 OR (SELECT count(*) FROM push_subscription) <> 0 OR (SELECT count(*) FROM notification_delivery) <> 0 THEN
    RAISE EXCEPTION 'owner sees rows without switching role' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 9: 六张表登记在 A6 名下，基线两张表的注释改成 A6；库所有者不切角色一行也读不到';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
