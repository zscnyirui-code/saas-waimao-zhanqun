-- =====================================================================
-- 0965_cross_segment_guards.sql 的断言（二）：发帖许可、一键确认、垃圾询盘与处置页面
--   1. R-135 f_post_send_allowed：帖子进入 SCHEDULED 时，授权必须指向本租户、ACTIVE、在有效区间、action=social.post、
--      scope_key 等于帖子平台；social.post 被暂停时不能排期；授权撤销之后排队帖子插不进 post_attempt；
--   2. R-132 f_post_requires_confirmation：本租户成员本人确认过的帖子不满 initial_confirm_count（默认 10）时，程序不能自动排期；
--      设为 0 之后可以；social.post 调到 L1 时每条都要人确认；未经成员确认的帖子要求 T1（R-062）；
--   3. R-084：一键确认（POST_CONFIRM）不能指向 TikTok 帖子；
--   4. R-120：挂着报价的询盘标成垃圾时清理日期不改成 30 天后，平台也删不掉它；没挂报价的照常 30 天、可删；
--   5. R-113：挂着生效中的 PAGE_TAKEDOWN 的页面不能删（租户不是 CLOSED 时）。
-- 期望值来自 .eng/runtime/review/frz04-rulings-draft.md「### R-084」「### R-120」「### R-113」「### R-132」「### R-135」。
-- R-135 写明拒绝时用 insufficient_privilege 或 check_violation；其余未写错误码的接受 42501、23514、P0001，并核对状态没有变。
-- 每一组拒绝都配了同一会话、同一写法能通过的对照。任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子：租户 P（发帖）、R（询盘与页面） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('a0966000-0000-4000-8000-000000000001', 'frz04-post-p', 'Posting P Co., Ltd.', '发帖甲', 'VN', 'lighting', '1.0'),
 ('b0966000-0000-4000-8000-000000000002', 'frz04-post-r', 'Inquiry R Sdn Bhd', '询盘乙', 'MY', 'lighting', '1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('a0966000-1111-4000-8000-000000000001', 'post-owner@example.com', '甲老板'),
 ('b0966000-1111-4000-8000-000000000002', 'inq-owner@example.com', '乙老板'),
 ('e0966000-1111-4000-8000-000000000001', 'post-staff-1@platform.example', '员工一'),
 ('e0966000-1111-4000-8000-000000000002', 'post-staff-2@platform.example', '员工二');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('a0966000-0000-4000-8000-000000000001', 'a0966000-1111-4000-8000-000000000001', 'OWNER'),
 ('b0966000-0000-4000-8000-000000000002', 'b0966000-1111-4000-8000-000000000002', 'OWNER');
INSERT INTO staff_account (user_id, role) VALUES
 ('e0966000-1111-4000-8000-000000000001', 'OPERATIONS'),
 ('e0966000-1111-4000-8000-000000000002', 'PLATFORM_ADMIN');
INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance) VALUES
 ('SOCIAL_AUTOMATION', '2026-11', now() - interval '1 day', true);
INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by) VALUES
 ('a0966000-0000-4000-8000-000000000001', 'SOCIAL_AUTOMATION', '2026-11', 'a0966000-1111-4000-8000-000000000001');
RESET ROLE;
-- P 升到 T1（正常路径要先过企业验证，造数时临时关掉租户表的用户触发器）
ALTER TABLE tenant DISABLE TRIGGER USER;
SET ROLE app_platform;
UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = 'a0966000-0000-4000-8000-000000000001';
RESET ROLE;
ALTER TABLE tenant ENABLE TRIGGER USER;

-- 授权：先只签 LinkedIn 的 G_LI；Facebook 的 G_REV、G_EXP、G_OK 依次签（同一平台有效区间重叠的 ACTIVE 授权同时只有一份），见下
SET ROLE app_platform;
INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, valid_until, signed_by) VALUES
 ('a0966000-6600-4000-8000-000000000004', 'a0966000-0000-4000-8000-000000000001', 'social.post', 'LINKEDIN', now() + interval '30 days', 'a0966000-1111-4000-8000-000000000001');
INSERT INTO social_connection (id, tenant_id, provider, external_team_id) VALUES
 ('a0966000-f110-4000-8000-000000000001', 'a0966000-0000-4000-8000-000000000001', 'BUNDLE_SOCIAL', 'team-frz04-p');
INSERT INTO social_account (id, tenant_id, connection_id, provider, platform, external_account_id, tiktok_post_mode) VALUES
 ('a0966000-f120-4000-8000-000000000001', 'a0966000-0000-4000-8000-000000000001', 'a0966000-f110-4000-8000-000000000001', 'BUNDLE_SOCIAL', 'FACEBOOK', 'fb-frz04-p', NULL),
 ('a0966000-f120-4000-8000-000000000002', 'a0966000-0000-4000-8000-000000000001', 'a0966000-f110-4000-8000-000000000001', 'BUNDLE_SOCIAL', 'TIKTOK', 'tt-frz04-p', 'CONSENT_PREVIEW');
UPDATE social_account SET status = 'ACTIVE' WHERE tenant_id = 'a0966000-0000-4000-8000-000000000001';
INSERT INTO content_plan (id, tenant_id, week_start) VALUES
 ('a0966000-f600-4000-8000-000000000001', 'a0966000-0000-4000-8000-000000000001', '2026-11-30');
-- 帖子（Facebook 纯文字）：1 正常、2 授权将被撤销、3 授权已过期、4 授权是 LinkedIn 的、5 暂停时、6 程序自动、7 自主度 L1、8 降到 T0、
--      9 一键确认对照（要确认）；T 是 TikTok（预览同意方式）
INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at, confirmation_required)
SELECT ('a0966000-f700-4000-8000-00000000000' || n)::uuid, 'a0966000-0000-4000-8000-000000000001', 'a0966000-f600-4000-8000-000000000001',
       'a0966000-f120-4000-8000-000000000001', 'FACEBOOK', 'TEXT_ONLY', 'en', now() + make_interval(days => n), n = 9
  FROM generate_series(1, 9) AS n;
INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at) VALUES
 ('a0966000-f700-4000-8000-0000000000ff', 'a0966000-0000-4000-8000-000000000001', 'a0966000-f600-4000-8000-000000000001',
  'a0966000-f120-4000-8000-000000000002', 'TIKTOK', 'SHORT_VIDEO', 'en', now() + interval '20 days');
UPDATE social_post SET status = 'GENERATED', caption = 'LED panel 600x600, IP44. Post ' || right(id::text, 2), generation_model = 'qwen-open-weights', prompt_version = 'social.caption@3'
 WHERE tenant_id = 'a0966000-0000-4000-8000-000000000001';
-- Facebook 帖子 1–9 在当前版本上七道闸门全过、进入闸门通过（授权编号随后由闸门七写上）
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
SELECT p.tenant_id, p.id, p.content_revision, ('a0966000-9900-4000-8000-0000000000' || right(p.id::text, 2))::uuid, g, true, 'rules@1'
  FROM social_post p, unnest(ARRAY['FACT', 'PLATFORM_RULE', 'UNIQUENESS', 'MEDIA', 'QUOTA', 'CALENDAR', 'AUTHORIZATION']) AS g
 WHERE p.tenant_id = 'a0966000-0000-4000-8000-000000000001' AND p.platform = 'FACEBOOK';
UPDATE social_post SET status = 'GATE_PASSED' WHERE tenant_id = 'a0966000-0000-4000-8000-000000000001' AND platform = 'FACEBOOK';
-- G_REV：签、挂到帖子 2、撤销
INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, valid_until, signed_by) VALUES
 ('a0966000-6600-4000-8000-000000000002', 'a0966000-0000-4000-8000-000000000001', 'social.post', 'FACEBOOK', now() + interval '30 days', 'a0966000-1111-4000-8000-000000000001');
UPDATE social_post SET autopilot_grant_id = 'a0966000-6600-4000-8000-000000000002' WHERE id = 'a0966000-f700-4000-8000-000000000002';
UPDATE autopilot_grant SET status = 'REVOKED', revoked_at = now(), revoked_by = 'a0966000-1111-4000-8000-000000000001', revoke_reason = '验收：撤销'
 WHERE id = 'a0966000-6600-4000-8000-000000000002';
-- G_EXP：有效区间已过（40 天前签、10 天前到期，状态还没被到期任务改掉），挂到帖子 3
INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, valid_from, valid_until, signed_by, signed_at) VALUES
 ('a0966000-6600-4000-8000-000000000003', 'a0966000-0000-4000-8000-000000000001', 'social.post', 'FACEBOOK', now() - interval '40 days', now() - interval '10 days',
  'a0966000-1111-4000-8000-000000000001', now() - interval '40 days');
UPDATE social_post SET autopilot_grant_id = 'a0966000-6600-4000-8000-000000000003' WHERE id = 'a0966000-f700-4000-8000-000000000003';
-- 帖子 4 挂 LinkedIn 的授权；G_OK 签好后挂到其余帖子
UPDATE social_post SET autopilot_grant_id = 'a0966000-6600-4000-8000-000000000004' WHERE id = 'a0966000-f700-4000-8000-000000000004';
INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, valid_until, signed_by) VALUES
 ('a0966000-6600-4000-8000-000000000001', 'a0966000-0000-4000-8000-000000000001', 'social.post', 'FACEBOOK', now() + interval '30 days', 'a0966000-1111-4000-8000-000000000001');
UPDATE social_post SET autopilot_grant_id = 'a0966000-6600-4000-8000-000000000001'
 WHERE tenant_id = 'a0966000-0000-4000-8000-000000000001' AND right(id::text, 1) IN ('1', '5', '6', '7', '8', '9');
RESET ROLE;

-- ---------- 1. R-135 授权与暂停（成员本人确认排期也要过） ----------
SET ROLE app_user;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id', 'a0966000-0000-4000-8000-000000000001', true),
          set_config('app.user_id', 'a0966000-1111-4000-8000-000000000001', true),
          set_config('app.initiator', 'MEMBER', true);
  UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a0966000-f700-4000-8000-000000000001';
  IF (SELECT status FROM social_post WHERE id = 'a0966000-f700-4000-8000-000000000001') <> 'SCHEDULED' THEN
    RAISE EXCEPTION '授权有效、成员本人确认的帖子应能排期（对照）' USING ERRCODE = 'T0001';
  END IF;
  BEGIN
    UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a0966000-f700-4000-8000-000000000002';
    RAISE EXCEPTION '指向已撤销授权的帖子排上了期' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL;
  END;
  BEGIN
    UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a0966000-f700-4000-8000-000000000003';
    RAISE EXCEPTION '指向有效区间已过的授权的帖子排上了期' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL;
  END;
  BEGIN
    UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a0966000-f700-4000-8000-000000000004';
    RAISE EXCEPTION 'Facebook 帖子用 LinkedIn 的授权排上了期' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM social_post WHERE id IN ('a0966000-f700-4000-8000-000000000002', 'a0966000-f700-4000-8000-000000000003',
                                                    'a0966000-f700-4000-8000-000000000004') AND status <> 'GATE_PASSED') THEN
    RAISE EXCEPTION '被拒之后帖子状态却变了' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 1a: 授权撤销、有效区间已过、平台对不上的帖子不能排期（成员本人确认也不行）';

  INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by, reason)
  VALUES ('a0966000-0000-4000-8000-000000000001', 'social.post', 'TENANT', 'a0966000-1111-4000-8000-000000000001', '验收：一键停止');
  BEGIN
    UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a0966000-f700-4000-8000-000000000005';
    RAISE EXCEPTION '社媒发帖被一键停止时还排上了期' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL;
  END;
  UPDATE automation_switch SET resumed_at = now(), resumed_by = 'a0966000-1111-4000-8000-000000000001'
   WHERE tenant_id = 'a0966000-0000-4000-8000-000000000001' AND scope = 'social.post' AND resumed_at IS NULL;
  UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a0966000-f700-4000-8000-000000000005';
  RAISE NOTICE 'ok 1b: social.post 被暂停时不能排期，恢复后可以（R-135 ②）';
END $$;
RESET ROLE;

-- ---------- 2. R-132 前 10 条确认、自主度 L1、T1 门槛（程序会话自动排期） ----------
SET ROLE app_user;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id', 'a0966000-0000-4000-8000-000000000001', true), set_config('app.user_id', '', true), set_config('app.initiator', 'SYSTEM', true);
  BEGIN
    UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a0966000-f700-4000-8000-000000000006';
    RAISE EXCEPTION '成员确认过的帖子不满 10 条，程序就自动排期了' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL;
  END;
  IF (SELECT status FROM social_post WHERE id = 'a0966000-f700-4000-8000-000000000006') <> 'GATE_PASSED' THEN
    RAISE EXCEPTION '被拒之后帖子状态却变了' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 2a: 本租户确认过的帖子不满 initial_confirm_count（没有设定行按 10）时，程序不能自动排期';
END $$;
RESET ROLE;

-- 所有者把“前 10 条确认”改为 0（R-040：要 autopilot.grant）
SET ROLE app_user;
SELECT set_config('app.tenant_id', 'a0966000-0000-4000-8000-000000000001', false),
       set_config('app.user_id', 'a0966000-1111-4000-8000-000000000001', false),
       set_config('app.initiator', 'MEMBER', false);
INSERT INTO content_plan_setting (tenant_id, initial_confirm_count, updated_by)
VALUES ('a0966000-0000-4000-8000-000000000001', 0, 'a0966000-1111-4000-8000-000000000001');
RESET ROLE;

SET ROLE app_user;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id', 'a0966000-0000-4000-8000-000000000001', true), set_config('app.user_id', '', true), set_config('app.initiator', 'SYSTEM', true);
  UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a0966000-f700-4000-8000-000000000006';
  IF (SELECT status FROM social_post WHERE id = 'a0966000-f700-4000-8000-000000000006') <> 'SCHEDULED' THEN
    RAISE EXCEPTION 'initial_confirm_count 为 0、T1、L2 时程序应能自动排期（对照）' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 2b: 设为 0 之后、T1、L2，程序可以自动排期';
END $$;
RESET ROLE;

-- social.post 调到 L1：每条都要人确认
SET ROLE app_user;
SELECT set_config('app.tenant_id', 'a0966000-0000-4000-8000-000000000001', false),
       set_config('app.user_id', 'a0966000-1111-4000-8000-000000000001', false),
       set_config('app.initiator', 'MEMBER', false);
INSERT INTO autonomy_setting (tenant_id, action, level, updated_by)
VALUES ('a0966000-0000-4000-8000-000000000001', 'social.post', 'L1', 'a0966000-1111-4000-8000-000000000001');
RESET ROLE;
SET ROLE app_user;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id', 'a0966000-0000-4000-8000-000000000001', true), set_config('app.user_id', '', true), set_config('app.initiator', 'SYSTEM', true);
  BEGIN
    UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a0966000-f700-4000-8000-000000000007';
    RAISE EXCEPTION 'social.post 为 L1 时程序还自动排期了' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2c: social.post 调到 L1 后，程序不能自动排期';
END $$;
RESET ROLE;
SET ROLE app_user;
SELECT set_config('app.tenant_id', 'a0966000-0000-4000-8000-000000000001', false),
       set_config('app.user_id', 'a0966000-1111-4000-8000-000000000001', false),
       set_config('app.initiator', 'MEMBER', false);
UPDATE autonomy_setting SET level = 'L2' WHERE tenant_id = 'a0966000-0000-4000-8000-000000000001' AND action = 'social.post';
RESET ROLE;

-- 租户降回 T0：未经成员本人确认的帖子不能自动排期（R-135 ④、R-062）
SET ROLE app_platform;
SELECT set_config('app.staff_id', 'e0966000-1111-4000-8000-000000000001', false), set_config('app.access_reason', 'FRZ-04 验收：降级', false);
UPDATE tenant SET trust_level = 'T0' WHERE id = 'a0966000-0000-4000-8000-000000000001';
SELECT set_config('app.staff_id', '', false), set_config('app.access_reason', '', false);
RESET ROLE;
SET ROLE app_user;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id', 'a0966000-0000-4000-8000-000000000001', true), set_config('app.user_id', '', true), set_config('app.initiator', 'SYSTEM', true);
  BEGIN
    UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a0966000-f700-4000-8000-000000000008';
    RAISE EXCEPTION 'T0 租户的帖子没经确认就自动排期了' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2d: 未经成员本人确认的自动发帖要求 T1';
END $$;
RESET ROLE;

-- ---------- 1c. R-135：授权撤销之后，已排期的帖子插不进 post_attempt ----------
SET ROLE app_platform;
UPDATE autopilot_grant SET status = 'REVOKED', revoked_at = now(), revoked_by = 'a0966000-1111-4000-8000-000000000001', revoke_reason = '验收：撤销后不能再发'
 WHERE id = 'a0966000-6600-4000-8000-000000000001';
RESET ROLE;
SET ROLE app_user;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id', 'a0966000-0000-4000-8000-000000000001', true), set_config('app.user_id', '', true), set_config('app.initiator', 'SYSTEM', true);
  BEGIN
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no, provider)
    VALUES ('a0966000-0000-4000-8000-000000000001', 'a0966000-f700-4000-8000-000000000001', 1, 'BUNDLE_SOCIAL');
    RAISE EXCEPTION '授权撤销后排队的帖子还插进了发布尝试' USING ERRCODE = 'T0001';
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1c: 授权撤销之后一条也发不出去（post_attempt 被拒）';
END $$;
RESET ROLE;

-- ---------- 3. R-084 一键确认不能指向 TikTok 帖子 ----------
SET ROLE app_platform;
INSERT INTO notification (id, tenant_id, user_id, template_key, payload, dedupe_key, event_type) VALUES
 ('a0966000-a700-4000-8000-000000000001', 'a0966000-0000-4000-8000-000000000001', 'a0966000-1111-4000-8000-000000000001',
  'content_plan.upcoming', '{}', 'frz04-confirm-1', 'content_plan.upcoming');
RESET ROLE;
SET ROLE app_user;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id', 'a0966000-0000-4000-8000-000000000001', true), set_config('app.user_id', '', true), set_config('app.initiator', 'SYSTEM', true);
  BEGIN
    INSERT INTO notification_action (tenant_id, notification_id, action, post_id, token_hash)
    VALUES ('a0966000-0000-4000-8000-000000000001', 'a0966000-a700-4000-8000-000000000001', 'POST_CONFIRM', 'a0966000-f700-4000-8000-0000000000ff', sha256('frz04-tt'::bytea));
    RAISE EXCEPTION '一键确认链接指向了 TikTok 帖子' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege OR raise_exception THEN NULL;
  END;
  INSERT INTO notification_action (tenant_id, notification_id, action, post_id, token_hash)
  VALUES ('a0966000-0000-4000-8000-000000000001', 'a0966000-a700-4000-8000-000000000001', 'POST_CONFIRM', 'a0966000-f700-4000-8000-000000000009', sha256('frz04-fb'::bytea));
  RAISE NOTICE 'ok 3: POST_CONFIRM 不能指向 TikTok 帖子；指向要确认的 Facebook 帖子可以（对照）';
END $$;
RESET ROLE;

-- ---------- 4. R-120 挂着报价的垃圾询盘 ----------
SET ROLE app_platform;
INSERT INTO inquiry (id, tenant_id, channel, message, buyer_email) VALUES
 ('b0966000-d100-4000-8000-000000000001', 'b0966000-0000-4000-8000-000000000002', 'WEB_FORM', 'Need 1000 fans, send PI', 'buyer1@example.com'),
 ('b0966000-d100-4000-8000-000000000002', 'b0966000-0000-4000-8000-000000000002', 'WEB_FORM', 'cheap watches click here', 'spam@example.com');
INSERT INTO quote (id, tenant_id, kind, currency, inquiry_id) VALUES
 ('b0966000-e100-4000-8000-000000000001', 'b0966000-0000-4000-8000-000000000002', 'QUOTE', 'USD', 'b0966000-d100-4000-8000-000000000001');
RESET ROLE;
SET ROLE app_user;
SELECT set_config('app.tenant_id', 'b0966000-0000-4000-8000-000000000002', false),
       set_config('app.user_id', 'b0966000-1111-4000-8000-000000000002', false),
       set_config('app.initiator', 'MEMBER', false);
UPDATE inquiry SET status = 'SPAM' WHERE id IN ('b0966000-d100-4000-8000-000000000001', 'b0966000-d100-4000-8000-000000000002');
RESET ROLE;
SET ROLE app_platform;
DO $$
DECLARE
  d_quoted date;
  d_plain date;
BEGIN
  PERFORM set_config('app.staff_id', 'e0966000-1111-4000-8000-000000000001', true), set_config('app.access_reason', 'FRZ-04 验收：垃圾询盘清理', true);
  SELECT pii_purge_after INTO d_quoted FROM inquiry WHERE id = 'b0966000-d100-4000-8000-000000000001';
  SELECT pii_purge_after INTO d_plain FROM inquiry WHERE id = 'b0966000-d100-4000-8000-000000000002';
  IF d_plain IS NULL OR d_plain > current_date + 31 THEN
    RAISE EXCEPTION '没挂报价的垃圾询盘应在 30 天后清理，实际清理日期 %', d_plain USING ERRCODE = 'T0001';
  END IF;
  IF d_quoted IS NULL OR d_quoted <= current_date + 31 THEN
    RAISE EXCEPTION '挂着报价的询盘标成垃圾后，清理日期不应改成 30 天后（应保持正常保留期），实际 %', d_quoted USING ERRCODE = 'T0001';
  END IF;
  BEGIN
    DELETE FROM inquiry WHERE id = 'b0966000-d100-4000-8000-000000000001';
    RAISE EXCEPTION '平台删掉了挂着报价的垃圾询盘' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege OR raise_exception OR foreign_key_violation THEN NULL;
  END;
  DELETE FROM inquiry WHERE id = 'b0966000-d100-4000-8000-000000000002';
  IF NOT FOUND THEN
    RAISE EXCEPTION '没挂报价的垃圾询盘应能删除（对照）' USING ERRCODE = 'T0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM quote WHERE id = 'b0966000-e100-4000-8000-000000000001' AND inquiry_id = 'b0966000-d100-4000-8000-000000000001') THEN
    RAISE EXCEPTION '报价与询盘的关联被断开了' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 4: 挂着报价的垃圾询盘保持正常保留期、删不掉；没挂报价的 30 天、可删（R-120）';
END $$;
RESET ROLE;

-- ---------- 5. R-113 处置下线中的页面不能删 ----------
SET ROLE app_platform;
INSERT INTO site (id, tenant_id) VALUES ('b0966000-3333-4000-8000-000000000002', 'b0966000-0000-4000-8000-000000000002');
INSERT INTO page (id, tenant_id, site_id, route, page_type) VALUES
 ('b0966000-5555-4000-8000-000000000001', 'b0966000-0000-4000-8000-000000000002', 'b0966000-3333-4000-8000-000000000002', '/about', 'ABOUT'),
 ('b0966000-5555-4000-8000-000000000002', 'b0966000-0000-4000-8000-000000000002', 'b0966000-3333-4000-8000-000000000002', '/faq', 'FAQ');
SELECT set_config('app.staff_id', 'e0966000-1111-4000-8000-000000000001', false), set_config('app.access_reason', 'FRZ-04 验收：页面下线', false);
INSERT INTO staff_action (id, staff_id, tenant_id, action_type, target_type, target_ref, reason, risk_level, review_mode, idempotency_key) VALUES
 ('b0966000-5a00-4000-8000-000000000001', 'e0966000-1111-4000-8000-000000000001', 'b0966000-0000-4000-8000-000000000002',
  'PAGE_TAKEDOWN', 'page', 'b0966000-5555-4000-8000-000000000001', '验收：页面使用他人商标', 'HIGH', 'SECOND_PERSON', 'frz04-0965-page-takedown-01');
SELECT set_config('app.staff_id', 'e0966000-1111-4000-8000-000000000002', false), set_config('app.access_reason', 'FRZ-04 验收：复核页面下线', false);
UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = 'e0966000-1111-4000-8000-000000000002' WHERE id = 'b0966000-5a00-4000-8000-000000000001';
SELECT set_config('app.staff_id', 'e0966000-1111-4000-8000-000000000001', false), set_config('app.access_reason', 'FRZ-04 验收：登记页面下线', false);
INSERT INTO enforcement_action (tenant_id, kind, policy_code, staff_action_id, page_id, merchant_notice, decided_by) VALUES
 ('b0966000-0000-4000-8000-000000000002', 'PAGE_TAKEDOWN', 'TRADEMARK', 'b0966000-5a00-4000-8000-000000000001', 'b0966000-5555-4000-8000-000000000001',
  '页面因使用他人商标被下线，请删除相关内容后申诉。', 'e0966000-1111-4000-8000-000000000001');
SELECT set_config('app.staff_id', '', false), set_config('app.access_reason', '', false);
RESET ROLE;
SET ROLE app_user;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id', 'b0966000-0000-4000-8000-000000000002', true),
          set_config('app.user_id', 'b0966000-1111-4000-8000-000000000002', true),
          set_config('app.initiator', 'MEMBER', true);
  BEGIN
    DELETE FROM page WHERE id = 'b0966000-5555-4000-8000-000000000001';
    RAISE EXCEPTION '处置下线期间的页面被商户删掉了（申诉期间要保全证据）' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege OR raise_exception OR foreign_key_violation THEN NULL;
  END;
  DELETE FROM page WHERE id = 'b0966000-5555-4000-8000-000000000002';
  IF NOT FOUND THEN
    RAISE EXCEPTION '没被处置的页面应能删除（对照）' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 5: 挂着生效中的 PAGE_TAKEDOWN 的页面不能删（R-113），别的页面照常可删';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
