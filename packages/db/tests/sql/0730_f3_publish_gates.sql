-- =====================================================================
-- 0730_f3_publish_gates.sql 的断言：七道闸门的结果（只增不改、按轮按版本记）、帖子进入闸门通过及以后各状态的硬规则、
-- 要确认的帖子（F3-16、TikTok 预览同意、生成式视频）、发布尝试（幂等键、一次成功、一次在途、重试规则、外部编号唯一）、
-- 断开连接后一条也发不出去、按授权找排队帖子、已发帖子查得出过了哪些闸门；跨租户读写被拒。
-- 任何一条不满足都以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-vn','Lamp VN Co., Ltd.','越南灯饰厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','fan-my','Fan MY Sdn Bhd','马来西亚风扇厂','MY','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','A 老板'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@fan.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
-- FRZ-04 裁定：签社媒常设授权要 T1（R-062）并已接受当前版本的社媒自动化授权书（R-066）；T1 之前要有已通过的企业验证（0130）。
-- 原来的授权编号占位建成真实记录（0950 外键），并按平台各一份：排期时授权的 scope_key 必须等于帖子平台（R-135）。
-- 以平台程序（系统员工账号，固定编号）造数；另建一位平台管理员给钱包人工入账（R-046）。
INSERT INTO user_account (id, email, display_name) VALUES ('e7300000-1111-4000-8000-000000000001','finance@platform.example','平台管理员');
INSERT INTO staff_account (user_id, role) VALUES ('e7300000-1111-4000-8000-000000000001','PLATFORM_ADMIN');
SELECT set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', false), set_config('app.access_reason', 'system:frz04.seed:posting-0730', false);
INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address,
                      submitted_at, decided_at, approved_at) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','APPROVED','VN','0312345679','Lamp VN Co., Ltd.','Nguyen Van Den','9 Le Loi, Ho Chi Minh City', now(), now(), now()),
 ('bbbbbbbb-0000-0000-0000-000000000002','APPROVED','MY','202401234569','Fan MY Sdn Bhd','Tan Kipas','3 Jalan Ampang, Kuala Lumpur', now(), now(), now());
UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id IN ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002');
INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance) VALUES
 ('SOCIAL_AUTOMATION', '2026-11', now() - interval '1 day', true);
INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','SOCIAL_AUTOMATION','2026-11','aaaaaaaa-1111-0000-0000-000000000001'), ('bbbbbbbb-0000-0000-0000-000000000002','SOCIAL_AUTOMATION','2026-11','bbbbbbbb-1111-0000-0000-000000000002');
INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, valid_until, signed_by) VALUES
 ('a6600000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','social.post','FACEBOOK', now() + interval '60 days','aaaaaaaa-1111-0000-0000-000000000001'),
 ('a6600000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','social.post','INSTAGRAM', now() + interval '60 days','aaaaaaaa-1111-0000-0000-000000000001'),
 ('a6600000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','social.post','TIKTOK', now() + interval '60 days','aaaaaaaa-1111-0000-0000-000000000001'),
 ('b6600000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','social.post','FACEBOOK', now() + interval '60 days','bbbbbbbb-1111-0000-0000-000000000002');
SELECT set_config('app.staff_id', '', false), set_config('app.access_reason', '', false);
INSERT INTO social_connection (id, tenant_id, provider, external_team_id) VALUES
 ('a1100000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','BUNDLE_SOCIAL','team-a'),
 ('b1100000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','BUNDLE_SOCIAL','team-b');
INSERT INTO social_account (id, tenant_id, connection_id, provider, platform, external_account_id, tiktok_post_mode) VALUES
 ('a1200000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','FACEBOOK','fb-a',NULL),
 ('a1200000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','TIKTOK','tt-consent','CONSENT_PREVIEW'),
 ('a1200000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','TIKTOK','tt-inbox','DRAFT_INBOX'),
 ('a1200000-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','INSTAGRAM','ig-a',NULL),
 ('b1200000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','b1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','FACEBOOK','fb-b',NULL);
UPDATE social_account SET status = 'ACTIVE';
INSERT INTO content_plan (id, tenant_id, week_start) VALUES
 ('a6000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','2026-11-30'),
 ('b6000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','2026-11-30');
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region) VALUES
 ('cccccccc-0000-0000-0000-000000000001','video-vendor-sg','video-vendor','video-gen-1','https://video.vendor.example/v1','VENDOR','SG');
INSERT INTO media_template (id, key, version, kind, name, aspect_ratios, layout, status) VALUES
 ('d4100000-0000-0000-0000-000000000001','card.spec_highlight',1,'CARD','{"zh-CN":"参数亮点","en":"Spec highlight"}',ARRAY['1:1'],'{}','ACTIVE');
INSERT INTO render_job (id, tenant_id, template_id, kind, aspect_ratio, target_platform, input, contains_ai_media, idempotency_key) VALUES
 ('a4200000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','d4100000-0000-0000-0000-000000000001','CARD','1:1','FACEBOOK','{}',true,'render:a-ai');
UPDATE render_job SET status = 'RUNNING';
UPDATE render_job SET status = 'SUCCEEDED', text_check = 'PASSED', spec_check = 'PASSED', ai_marker_written = true, output_asset_id = 'a5000000-0000-0000-0000-000000000001';

-- 帖子：P1 主流程（纯文字）；P2 单图、AI 素材；P3 商户要求确认；P4 TikTok 预览同意；P5 TikTok 草稿箱；
--       P6 生成式视频；P7 独特性重写；P8 Instagram（断开账号）；B1 租户 B
INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at, confirmation_required) VALUES
 ('a7000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000001','FACEBOOK','TEXT_ONLY','en','2026-12-01 14:00+00',false),
 ('a7000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000001','FACEBOOK','SINGLE_IMAGE','en','2026-12-02 14:00+00',false),
 ('a7000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000001','FACEBOOK','TEXT_ONLY','en','2026-12-03 14:00+00',true),
 ('a7000000-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000002','TIKTOK','SHORT_VIDEO','en','2026-12-04 14:00+00',false),
 ('a7000000-0000-0000-0000-000000000005','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000003','TIKTOK','SHORT_VIDEO','en','2026-12-05 14:00+00',false),
 ('a7000000-0000-0000-0000-000000000006','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000001','FACEBOOK','SHORT_VIDEO','en','2026-12-06 14:00+00',false),
 ('a7000000-0000-0000-0000-000000000007','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000001','FACEBOOK','TEXT_ONLY','en','2026-12-07 14:00+00',false),
 ('a7000000-0000-0000-0000-000000000008','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000004','INSTAGRAM','TEXT_ONLY','en','2026-12-08 14:00+00',false),
 ('b7000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','b6000000-0000-0000-0000-000000000001','b1200000-0000-0000-0000-000000000001','FACEBOOK','TEXT_ONLY','en','2026-12-01 10:00+00',false);
INSERT INTO social_post_media (tenant_id, post_id, position, asset_id, render_job_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000002',1,'a5000000-0000-0000-0000-000000000001','a4200000-0000-0000-0000-000000000001');
INSERT INTO social_post_media (tenant_id, post_id, position, asset_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000004',1,'a5000000-0000-0000-0000-000000000041'),
 ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000005',1,'a5000000-0000-0000-0000-000000000051');
-- 全部生成（文案、模型、提示词版本）
UPDATE social_post SET status = 'GENERATED', caption = 'Caption for ' || id::text, generation_model = 'qwen-open-weights', prompt_version = 'social.caption@3';
RESET ROLE;

-- 生成式视频：商户本人确认后生成，挂到 P6 上
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO video_job (id, tenant_id, source_asset_id, model_endpoint_id, duration_seconds, aspect_ratio, estimated_cost_micros, idempotency_key)
VALUES ('a4300000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a5000000-0000-0000-0000-000000000009','cccccccc-0000-0000-0000-000000000001',6,'9:16',900000,'video:a-1');
UPDATE video_job SET status = 'QUEUED' WHERE id = 'a4300000-0000-0000-0000-000000000001';
RESET ROLE;
SET ROLE app_platform;
UPDATE video_job SET status = 'RUNNING' WHERE id = 'a4300000-0000-0000-0000-000000000001';
UPDATE video_job SET status = 'SUCCEEDED', integrity_check = 'PASSED', ai_marker_written = true, cost_micros = 1000000,
                     output_asset_id = 'a5000000-0000-0000-0000-000000000060'
WHERE id = 'a4300000-0000-0000-0000-000000000001';
INSERT INTO social_post_media (tenant_id, post_id, position, asset_id, video_job_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000006',1,'a5000000-0000-0000-0000-000000000060','a4300000-0000-0000-0000-000000000001');
UPDATE social_post SET ai_label = true WHERE id = 'a7000000-0000-0000-0000-000000000006';
RESET ROLE;

-- FRZ-04 裁定（R-135 ⑤）：插入发布尝试要钱包可用余额大于 0：两个租户各开美元钱包、人工入账 50 美元（入账挂员工操作，R-044）
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO wallet (tenant_id, currency, created_by) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','USD','aaaaaaaa-1111-0000-0000-000000000001');
INSERT INTO topup (id, tenant_id, currency, method, amount_minor, created_by) VALUES ('a7300000-7000-4000-8000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','USD','MANUAL',5000,'aaaaaaaa-1111-0000-0000-000000000001');
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
INSERT INTO wallet (tenant_id, currency, created_by) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','USD','bbbbbbbb-1111-0000-0000-000000000002');
INSERT INTO topup (id, tenant_id, currency, method, amount_minor, created_by) VALUES ('b7300000-7000-4000-8000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','USD','MANUAL',5000,'bbbbbbbb-1111-0000-0000-000000000002');
-- 乙开通时选“一开始就全自动”（R-132：initial_confirm_count 只有 10 或 0）：乙的帖子仍由程序排期
INSERT INTO content_plan_setting (tenant_id, initial_confirm_count, updated_by) VALUES ('bbbbbbbb-0000-0000-0000-000000000002', 0, 'bbbbbbbb-1111-0000-0000-000000000002');
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
RESET ROLE;
SET ROLE app_platform;
SELECT set_config('app.staff_id', 'e7300000-1111-4000-8000-000000000001', false), set_config('app.access_reason', 'FRZ-04 验收造数：人工入账', false);
INSERT INTO staff_action (id, staff_id, tenant_id, action_type, target_type, target_ref, reason, idempotency_key) VALUES
 ('a7300000-5a00-4000-8000-000000000001','e7300000-1111-4000-8000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','MANUAL_TOPUP','topup','a7300000-7000-4000-8000-000000000001','造数：银行流水已到账','frz04-0730-topup-a-0001'),
 ('b7300000-5a00-4000-8000-000000000001','e7300000-1111-4000-8000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','MANUAL_TOPUP','topup','b7300000-7000-4000-8000-000000000001','造数：银行流水已到账','frz04-0730-topup-b-0001');
SELECT set_config('app.staff_action_id', 'a7300000-5a00-4000-8000-000000000001', false);
UPDATE topup SET status = 'CREDITED', bank_reference = 'FRZ04-0730-A-0001', credited_by = 'e7300000-1111-4000-8000-000000000001' WHERE id = 'a7300000-7000-4000-8000-000000000001';
SELECT set_config('app.staff_action_id', 'b7300000-5a00-4000-8000-000000000001', false);
UPDATE topup SET status = 'CREDITED', bank_reference = 'FRZ04-0730-B-0001', credited_by = 'e7300000-1111-4000-8000-000000000001' WHERE id = 'b7300000-7000-4000-8000-000000000001';
SELECT set_config('app.staff_action_id', '', false), set_config('app.staff_id', '', false), set_config('app.access_reason', '', false);
RESET ROLE;

-- ---------- 1. 闸门结果：形状、按版本、只增不改 ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN  -- 没通过要写原因
    INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',
            (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001'),gen_random_uuid(),'FACT',false,'rules@1');
    RAISE EXCEPTION 'failed gate without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 只有七道闸门
    INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',
            (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001'),gen_random_uuid(),'VIBES',true,'rules@1');
    RAISE EXCEPTION 'unknown gate accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 要写规则版本
    INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',
            (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001'),gen_random_uuid(),'FACT',true);
    RAISE EXCEPTION 'gate result without rule version' USING ERRCODE='T0001';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  BEGIN  -- 只能记在当前内容版本上
    INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',1,gen_random_uuid(),'FACT',true,'rules@1');
    RAISE EXCEPTION 'gate result on a stale revision' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 不能记到别的租户的帖子上
    INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','b7000000-0000-0000-0000-000000000001',2,gen_random_uuid(),'FACT',true,'rules@1');
    RAISE EXCEPTION 'gate result on another tenant''s post' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1a: 闸门结果只有七道、没通过要原因、要规则版本；只能记在帖子当前版本上、记不到别的租户';
END $$;
INSERT INTO gate_result (id, tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
SELECT 'a9100000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',
       (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001'),'a9900000-0000-0000-0000-000000000001','FACT',true,'rules@1';
DO $$ BEGIN
  BEGIN  -- 一轮里每道闸门只有一条
    INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, reason_code, rule_version)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',
            (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001'),'a9900000-0000-0000-0000-000000000001','FACT',false,'unconfirmed_fact','rules@1');
    RAISE EXCEPTION 'same gate twice in one run' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 只增不改：平台也改不了
    UPDATE gate_result SET passed = false, reason_code = 'tampered' WHERE id = 'a9100000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'gate result updated' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM gate_result WHERE id = 'a9100000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'gate result deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1b: 一轮里每道闸门一条；闸门结果只增不改，平台角色也改不了、删不掉';
END $$;
RESET ROLE;

-- 表所有者也改不了：触发器兜底
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'gate_result'::regclass AND tgname = 'gate_result_append_only')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'gate_result'::regclass AND tgname = 'gate_result_no_truncate') THEN
    RAISE EXCEPTION 'append-only triggers missing on gate_result' USING ERRCODE='T0001'; END IF;
  BEGIN
    TRUNCATE gate_result;
    RAISE EXCEPTION 'gate_result truncated' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception OR insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1c: 只增不改的触发器在，表所有者也清空不了';
END $$;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM gate_result) <> 1 THEN RAISE EXCEPTION 'tenant cannot read own gate results' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 商户写不了闸门结论
    INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',
            (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001'),gen_random_uuid(),'QUOTA',true,'rules@1');
    RAISE EXCEPTION 'tenant wrote a gate result' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1d: 商户读得到本租户的闸门结果，写不了';
END $$;
RESET ROLE;

-- ---------- 2. 没有“七道闸门全过”的记录，进不了闸门通过 ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN  -- 只过了一道
    UPDATE social_post SET status = 'GATE_PASSED' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'GATE_PASSED with one gate' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
END $$;
-- 同一轮再过五道：六道
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
SELECT 'aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',
       (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001'),'a9900000-0000-0000-0000-000000000001',g,true,'rules@1'
FROM unnest(ARRAY['PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR']) AS g;
-- 另一轮里单独过第七道：拼不成一轮
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',
        (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001'),'a9900000-0000-0000-0000-000000000002','AUTHORIZATION',true,'rules@1');
DO $$ BEGIN
  BEGIN
    UPDATE social_post SET status = 'GATE_PASSED' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'GATE_PASSED with six gates in one run and the seventh in another' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
END $$;
-- 第三轮：七道都有，但授权那道没过（缺授权）
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, reason_code, rule_version)
SELECT 'aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',
       (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001'),'a9900000-0000-0000-0000-000000000003',
       g, g <> 'AUTHORIZATION', CASE WHEN g = 'AUTHORIZATION' THEN 'grant_missing' END,'rules@1'
FROM unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g;
DO $$ BEGIN
  BEGIN
    UPDATE social_post SET status = 'GATE_PASSED' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'GATE_PASSED with a failed gate in the run' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  IF f_post_gates_passed('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',
                         (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001')) THEN
    RAISE EXCEPTION 'f_post_gates_passed true without a full passing run' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2a: 只过一道、六道加另一轮的第七道、七道里有一道没过（缺授权）——都进不了闸门通过';
END $$;
-- 第四轮：七道全过，但随后内容被改（版本加一）：旧版本上的结果不再算数
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
SELECT 'aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',
       (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001'),'a9900000-0000-0000-0000-000000000004',g,true,'rules@1'
FROM unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g;
UPDATE social_post SET caption = 'Rewritten caption with an unconfirmed 50,000 hours claim' WHERE id = 'a7000000-0000-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    UPDATE social_post SET status = 'GATE_PASSED' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'GATE_PASSED on gates of an older revision' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 在旧版本那一轮（第一轮缺第七道）里补记第七道也不行：一轮只对应一个版本
    INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',
            (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001'),'a9900000-0000-0000-0000-000000000001','AUTHORIZATION',true,'rules@1');
    RAISE EXCEPTION 'run spans two revisions' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 2b: 内容一改，旧版本上七道全过的记录不再算数；一轮检查只对应一个版本';
END $$;
-- 新版本上：闸门一（事实）拦下未确认的数字
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, reason_code, detail, rule_version)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',
        (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001'),'a9900000-0000-0000-0000-000000000005','FACT',false,'unconfirmed_fact','{"claim":"50,000 hours"}','claims@1');
-- 程序改回事实一致的文案，再完整过一轮
UPDATE social_post SET caption = 'Our LED ceiling light: IP44, 3-year warranty.' WHERE id = 'a7000000-0000-0000-0000-000000000001';
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
SELECT 'aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',
       (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001'),'a9900000-0000-0000-0000-000000000006',g,true,'rules@1'
FROM unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g;
UPDATE social_post SET status = 'GATE_PASSED' WHERE id = 'a7000000-0000-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN  -- 过了闸门，内容冻结
    UPDATE social_post SET caption = 'Sneaky edit' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'content edited after gates passed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 发布时间也冻结（闸门六看日期）
    UPDATE social_post SET publish_at = '2026-12-25 14:00+00' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'publish time moved after gates passed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 素材也冻结
    INSERT INTO social_post_media (tenant_id, post_id, position, asset_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',1,gen_random_uuid());
    RAISE EXCEPTION 'media added after gates passed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 2c: 当前版本上一轮七道全过才进闸门通过；之后文案、发布时间、素材都冻结';
END $$;

-- 素材与类型对得上；有 AI 素材必须打 AI 标签（F3-05）
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
SELECT 'aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000002',
       (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000002'),'a9900000-0000-0000-0000-000000000021',g,true,'rules@1'
FROM unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g;
DO $$ BEGIN
  BEGIN
    UPDATE social_post SET status = 'GATE_PASSED' WHERE id = 'a7000000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'AI media without AI label passed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
END $$;
UPDATE social_post SET ai_label = true, caption = caption || ' (AI-edited image)' WHERE id = 'a7000000-0000-0000-0000-000000000002';
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
SELECT 'aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000002',
       (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000002'),'a9900000-0000-0000-0000-000000000022',g,true,'rules@1'
FROM unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g;
UPDATE social_post SET status = 'GATE_PASSED' WHERE id = 'a7000000-0000-0000-0000-000000000002';
-- 类型是单图却没有素材
INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at) VALUES
 ('a7000000-0000-0000-0000-000000000009','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000001','FACEBOOK','SINGLE_IMAGE','en','2026-12-09 14:00+00');
UPDATE social_post SET status = 'GENERATED', caption = 'Image missing', generation_model = 'qwen-open-weights', prompt_version = 'social.caption@3'
WHERE id = 'a7000000-0000-0000-0000-000000000009';
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
SELECT 'aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000009',
       (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000009'),'a9900000-0000-0000-0000-000000000091',g,true,'rules@1'
FROM unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g;
DO $$ BEGIN
  BEGIN
    UPDATE social_post SET status = 'GATE_PASSED' WHERE id = 'a7000000-0000-0000-0000-000000000009';
    RAISE EXCEPTION 'single-image post without media passed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 2d: 有 AI 素材必须打 AI 标签才能过；类型与素材张数对不上过不了';
END $$;

-- ---------- 3. 被拦截：要有那道闸门没通过的记录；独特性重写 ----------
DO $$ BEGIN
  BEGIN
    UPDATE social_post SET status = 'BLOCKED', blocked_gate = 'UNIQUENESS' WHERE id = 'a7000000-0000-0000-0000-000000000007';
    RAISE EXCEPTION 'BLOCKED without a failed gate' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
END $$;
-- 闸门三：过于相似，重写两次仍不过 → 放弃这一条（F3-04）
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, reason_code, detail, rule_version)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000007',
        (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000007'),gen_random_uuid(),'UNIQUENESS',false,'too_similar','{"similarity":0.93}','uniq@1');
UPDATE social_post SET caption = 'Rewrite 1' WHERE id = 'a7000000-0000-0000-0000-000000000007';
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, reason_code, rule_version)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000007',
        (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000007'),gen_random_uuid(),'UNIQUENESS',false,'too_similar','uniq@1');
UPDATE social_post SET caption = 'Rewrite 2' WHERE id = 'a7000000-0000-0000-0000-000000000007';
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, reason_code, rule_version)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000007',
        (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000007'),gen_random_uuid(),'UNIQUENESS',false,'too_similar','uniq@1');
UPDATE social_post SET status = 'BLOCKED', blocked_gate = 'UNIQUENESS' WHERE id = 'a7000000-0000-0000-0000-000000000007';
DO $$ BEGIN
  IF (SELECT count(*) FROM gate_result WHERE post_id = 'a7000000-0000-0000-0000-000000000007' AND NOT passed) <> 3 THEN
    RAISE EXCEPTION 'rewrite history lost' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 被拦截是终态
    UPDATE social_post SET status = 'GENERATED', blocked_gate = NULL WHERE id = 'a7000000-0000-0000-0000-000000000007';
    RAISE EXCEPTION 'blocked post revived' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 终态的帖子不能再记闸门结果
    INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000007',
            (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000007'),gen_random_uuid(),'UNIQUENESS',true,'uniq@1');
    RAISE EXCEPTION 'gate result on a blocked post' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3: 被拦截要有那道闸门在当前版本上没通过的记录；重写两次仍不过就拦下，每一版的结论都留着；被拦截是终态';
END $$;

-- FRZ-04 裁定（R-132）：本租户成员本人确认过的帖子满 10 条（initial_confirm_count 默认 10），程序才能自动排期。
-- 先让甲的成员确认 10 条（确认即排期，之后取消；取消的也计入），不挂到下面断言用到的帖子上
INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at)
SELECT ('a7300000-c000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid, 'aaaaaaaa-0000-0000-0000-000000000001', 'a6000000-0000-0000-0000-000000000001',
       'a1200000-0000-0000-0000-000000000001', 'FACEBOOK', 'TEXT_ONLY', 'en', timestamptz '2026-12-01 01:00+00' + make_interval(hours => n)
  FROM generate_series(1, 10) AS n;
UPDATE social_post SET status = 'GENERATED', caption = 'Confirmed seed ' || right(id::text, 2), generation_model = 'qwen-open-weights', prompt_version = 'social.caption@3'
 WHERE id::text LIKE 'a7300000-c000-%';
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
SELECT p.tenant_id, p.id, p.content_revision, ('a7390000-c000-4000-8000-' || right(p.id::text, 12))::uuid, g, true, 'rules@1'
  FROM social_post p, unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g
 WHERE p.id::text LIKE 'a7300000-c000-%';
UPDATE social_post SET status = 'GATE_PASSED', autopilot_grant_id = 'a6600000-0000-0000-0000-000000000001' WHERE id::text LIKE 'a7300000-c000-%';
RESET ROLE;
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
UPDATE social_post SET status = 'SCHEDULED' WHERE id::text LIKE 'a7300000-c000-%';
UPDATE social_post SET status = 'CANCELLED', cancel_reason = 'MERCHANT' WHERE id::text LIKE 'a7300000-c000-%';
DO $$ BEGIN
  IF (SELECT count(*) FROM social_post WHERE id::text LIKE 'a7300000-c000-%' AND confirmed_at IS NOT NULL AND status = 'CANCELLED') <> 10 THEN
    RAISE EXCEPTION 'seed: ten member-confirmed posts expected' USING ERRCODE='T0001'; END IF;
END $$;
RESET ROLE;
SET ROLE app_platform;

-- ---------- 4. 排期：授权必填；要确认的帖子必须成员本人确认 ----------
DO $$ BEGIN
  BEGIN  -- 没有所依据的常设授权
    UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'scheduled without a grant' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 闸门通过之前不能排期
    UPDATE social_post SET status = 'SCHEDULED', autopilot_grant_id = 'a6600000-0000-0000-0000-000000000001' WHERE id = 'a7000000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'scheduled straight from GENERATED' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
END $$;
-- 授权编号由程序（闸门七）写入；P1 由程序自动排期（L2）
UPDATE social_post SET autopilot_grant_id = 'a6600000-0000-0000-0000-000000000001' WHERE id = 'a7000000-0000-0000-0000-000000000001';
UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a7000000-0000-0000-0000-000000000001';
-- P3（商户要求确认）、P4（TikTok 预览同意）、P5（TikTok 草稿箱）、P6（生成式视频）、P8（Instagram）都过闸门
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
SELECT 'aaaaaaaa-0000-0000-0000-000000000001', p.id, p.content_revision,
       ('a99' || substr(p.id::text, 4))::uuid, g, true, 'rules@1'
FROM social_post p, unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g
WHERE p.id IN ('a7000000-0000-0000-0000-000000000003','a7000000-0000-0000-0000-000000000004','a7000000-0000-0000-0000-000000000005',
               'a7000000-0000-0000-0000-000000000006','a7000000-0000-0000-0000-000000000008');
UPDATE social_post SET status = 'GATE_PASSED',
       autopilot_grant_id = CASE platform WHEN 'TIKTOK' THEN 'a6600000-0000-0000-0000-000000000003'::uuid
                                          WHEN 'INSTAGRAM' THEN 'a6600000-0000-0000-0000-000000000002'::uuid
                                          ELSE 'a6600000-0000-0000-0000-000000000001'::uuid END
WHERE id IN ('a7000000-0000-0000-0000-000000000003','a7000000-0000-0000-0000-000000000004','a7000000-0000-0000-0000-000000000005',
             'a7000000-0000-0000-0000-000000000006','a7000000-0000-0000-0000-000000000008');
DO $$ BEGIN
  BEGIN  -- 商户要求确认（F3-16 前 10 条 / L1）：程序不能自动排期
    UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a7000000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'confirmation-required post auto-scheduled' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- TikTok 选了“预览后勾选同意”（F3-09）：程序不能自动排期
    UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a7000000-0000-0000-0000-000000000004';
    RAISE EXCEPTION 'TikTok consent post auto-scheduled' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 用了生成式视频（F4-09 不进全自动）：程序不能自动排期，即使商户没要求确认
    UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a7000000-0000-0000-0000-000000000006';
    RAISE EXCEPTION 'generative video post auto-scheduled' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  -- TikTok 发到草稿箱：由商户在 TikTok 里点发布，程序可以排期
  UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a7000000-0000-0000-0000-000000000005';
  RAISE NOTICE 'ok 4a: 排期要有授权编号、要先过闸门；要确认的、TikTok 预览同意的、用了生成式视频的，程序都不能自动排期；TikTok 草稿箱方式可以';
END $$;
-- 账号被暂停时不能排期
UPDATE social_account SET paused_at = now(), pause_reason = 'PLATFORM_WARNING' WHERE id = 'a1200000-0000-0000-0000-000000000004';
DO $$ BEGIN
  BEGIN
    UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a7000000-0000-0000-0000-000000000008';
    RAISE EXCEPTION 'scheduled on a paused account' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 4b: 账号的自动发布被暂停时不能排期';
END $$;
UPDATE social_account SET paused_at = NULL, pause_reason = NULL WHERE id = 'a1200000-0000-0000-0000-000000000004';
UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a7000000-0000-0000-0000-000000000008';
RESET ROLE;

-- 成员本人确认排期
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN  -- “要不要确认”由程序按策略算，成员不能逐条改掉（改策略要 autopilot.grant 权限，走 H6）
    UPDATE social_post SET confirmation_required = false WHERE id = 'a7000000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'member switched off confirmation on a post' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
UPDATE social_post SET status = 'SCHEDULED'
WHERE id IN ('a7000000-0000-0000-0000-000000000003','a7000000-0000-0000-0000-000000000004','a7000000-0000-0000-0000-000000000006');
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM social_post WHERE id IN ('a7000000-0000-0000-0000-000000000003','a7000000-0000-0000-0000-000000000004','a7000000-0000-0000-0000-000000000006')
             AND (status <> 'SCHEDULED' OR confirmed_by IS DISTINCT FROM 'aaaaaaaa-1111-0000-0000-000000000001' OR confirmed_at IS NULL)) THEN
    RAISE EXCEPTION 'member confirmation not recorded' USING ERRCODE='T0001'; END IF;
  IF (SELECT confirmed_by FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001') IS NOT NULL THEN
    RAISE EXCEPTION 'auto-scheduled post shows a confirmer' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 成员不能把帖子标成已发布
    UPDATE social_post SET status = 'PUBLISHED' WHERE id = 'a7000000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'member published a post' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 商户写不了发布尝试
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no, provider) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000003',1,'BUNDLE_SOCIAL');
    RAISE EXCEPTION 'tenant inserted a post attempt' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4c: 成员本人确认排期，记下确认人与时间；程序自动排期的没有确认人；成员不能标已发布、写不了发布尝试';
END $$;
RESET ROLE;

-- ---------- 5. 发布尝试：幂等键、重试、一次成功、外部编号唯一 ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN  -- 没排期的帖子不能发
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000002',1);
    RAISE EXCEPTION 'attempt on a non-scheduled post' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 第一次的序号是 1
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',2);
    RAISE EXCEPTION 'first attempt numbered 2' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 幂等键由数据库生成，应用填不进
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no, idempotency_key) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',1,'my-own-key');
    RAISE EXCEPTION 'application supplied an idempotency key' USING ERRCODE='T0001';
  EXCEPTION WHEN SQLSTATE '428C9' THEN NULL;
  END;
  BEGIN  -- 不能挂到别的租户的帖子上
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','b7000000-0000-0000-0000-000000000001',1);
    RAISE EXCEPTION 'attempt on another tenant''s post' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 5a: 只有已排期的帖子能发；第一次序号是 1；幂等键由数据库生成；记不到别的租户的帖子上';
END $$;
INSERT INTO post_attempt (id, tenant_id, post_id, attempt_no) VALUES
 ('a9200000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',1);
DO $$ BEGIN
  IF (SELECT idempotency_key FROM post_attempt WHERE id = 'a9200000-0000-0000-0000-000000000001') <> 'social_post:a7000000-0000-0000-0000-000000000001'
     OR (SELECT provider FROM post_attempt WHERE id = 'a9200000-0000-0000-0000-000000000001') <> 'BUNDLE_SOCIAL' THEN
    RAISE EXCEPTION 'idempotency key or provider wrong' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 同一时间只有一次在途
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',2);
    RAISE EXCEPTION 'second attempt while first in flight' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception OR unique_violation THEN NULL;
  END;
  BEGIN  -- 失败要分可重试与否、要原因代码
    UPDATE post_attempt SET status = 'FAILED' WHERE id = 'a9200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'failure without classification' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 5b: 幂等键是 social_post:<帖子编号>、接入方随账号；同一时间只有一次在途；失败要分可重试与否';
END $$;
-- 第一次：可重试的失败（限流）；第二次：带同一个幂等键重试
UPDATE post_attempt SET status = 'FAILED', retryable = true, error_code = 'rate_limited' WHERE id = 'a9200000-0000-0000-0000-000000000001';
INSERT INTO post_attempt (id, tenant_id, post_id, attempt_no) VALUES
 ('a9200000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',2);
DO $$ BEGIN
  IF (SELECT count(DISTINCT idempotency_key) FROM post_attempt WHERE post_id = 'a7000000-0000-0000-0000-000000000001') <> 1 THEN
    RAISE EXCEPTION 'retry used a different idempotency key' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 结果写定后不可改
    UPDATE post_attempt SET retryable = false WHERE id = 'a9200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'attempt result rewritten' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 成功必须有外部编号
    UPDATE post_attempt SET status = 'SUCCEEDED' WHERE id = 'a9200000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'success without external id' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 没有成功的尝试，帖子不能标已发布
    UPDATE social_post SET status = 'PUBLISHED' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'published without a successful attempt' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 尝试记录谁都删不掉
    DELETE FROM post_attempt WHERE id = 'a9200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'attempt deleted' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5c: 可重试的失败之后带同一个幂等键重试；结果写定后不可改；成功要外部编号；没有成功的尝试不能标已发布；尝试记录删不掉';
END $$;
UPDATE post_attempt SET status = 'SUCCEEDED', external_post_id = 'bundle-post-1', platform_post_url = 'https://facebook.com/lampvn/posts/1'
WHERE id = 'a9200000-0000-0000-0000-000000000002';
UPDATE social_post SET status = 'PUBLISHED', published_url = 'https://evil.example/forged' WHERE id = 'a7000000-0000-0000-0000-000000000001';
DO $$
DECLARE r record;
BEGIN
  SELECT status, published_at, published_url, external_post_id INTO r FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001';
  IF r.status <> 'PUBLISHED' OR r.published_at IS NULL OR r.published_url <> 'https://facebook.com/lampvn/posts/1' OR r.external_post_id <> 'bundle-post-1' THEN
    RAISE EXCEPTION 'published fields not taken from the attempt' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 发布成功后不会再发第二次
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',3);
    RAISE EXCEPTION 'attempt after success' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 5d: 发布成功后帖子的发布时间、地址、外部编号以那次尝试为准（应用传的地址不算）；成功之后不会再发';
END $$;
-- 不可重试的失败之后不能再试；最多 4 次（首次加 3 次重试）
INSERT INTO post_attempt (id, tenant_id, post_id, attempt_no) VALUES
 ('a9200000-0000-0000-0000-000000000051','aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000005',1);
UPDATE post_attempt SET status = 'FAILED', retryable = false, error_code = 'content_rejected' WHERE id = 'a9200000-0000-0000-0000-000000000051';
DO $$ BEGIN
  BEGIN
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000005',2);
    RAISE EXCEPTION 'retry after a permanent failure' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 序号不能跳
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000003',1);
    UPDATE post_attempt SET status = 'FAILED', retryable = true, error_code = 'timeout' WHERE post_id = 'a7000000-0000-0000-0000-000000000003' AND attempt_no = 1;
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000003',3);
    RAISE EXCEPTION 'attempt number skipped' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  -- 首次加 3 次重试都是可重试的失败之后，第 5 次不允许
  FOR i IN 1..4 LOOP
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000003',i);
    UPDATE post_attempt SET status = 'FAILED', retryable = true, error_code = 'timeout' WHERE post_id = 'a7000000-0000-0000-0000-000000000003' AND attempt_no = i;
  END LOOP;
  BEGIN
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000003',5);
    RAISE EXCEPTION 'fifth attempt allowed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 不可重试的失败：帖子判为失败，要写原因
  BEGIN
    UPDATE social_post SET status = 'FAILED' WHERE id = 'a7000000-0000-0000-0000-000000000005';
    RAISE EXCEPTION 'post failed without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE social_post SET status = 'FAILED', failure_reason = 'content_rejected' WHERE id = 'a7000000-0000-0000-0000-000000000005';
  RAISE NOTICE 'ok 5e: 不可重试的失败之后不能再试；最多 4 次；帖子判为失败要写原因';
END $$;
-- 租户 B 的帖子：同一个聚合商的外部编号不能重复
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
SELECT 'bbbbbbbb-0000-0000-0000-000000000002','b7000000-0000-0000-0000-000000000001',
       (SELECT content_revision FROM social_post WHERE id = 'b7000000-0000-0000-0000-000000000001'),'b9900000-0000-0000-0000-000000000001',g,true,'rules@1'
FROM unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g;
UPDATE social_post SET status = 'GATE_PASSED', autopilot_grant_id = 'b6600000-0000-0000-0000-000000000001' WHERE id = 'b7000000-0000-0000-0000-000000000001';
UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'b7000000-0000-0000-0000-000000000001';
INSERT INTO post_attempt (id, tenant_id, post_id, attempt_no) VALUES
 ('b9200000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','b7000000-0000-0000-0000-000000000001',1);
DO $$ BEGIN
  BEGIN
    UPDATE post_attempt SET status = 'SUCCEEDED', external_post_id = 'bundle-post-1' WHERE id = 'b9200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'external post id reused' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 5f: 聚合商返回的外部编号唯一';
END $$;
RESET ROLE;

-- ---------- 6. 已发布：终态；平台上删帖由工作流记录（F3-14）；查得出过了哪些闸门（F3-15） ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    UPDATE social_post SET status = 'CANCELLED', cancel_reason = 'MERCHANT' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'published post cancelled' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 平台上删帖由工作流执行后记录，成员不能直接写
    UPDATE social_post SET platform_deleted_at = now() WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'member recorded a platform deletion' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- 任何已发帖子都能查出它过了哪些闸门：有一轮七道全过，规则版本都记着
  IF NOT EXISTS (
       SELECT 1 FROM social_post p JOIN gate_result g ON g.tenant_id = p.tenant_id AND g.post_id = p.id AND g.post_revision = p.content_revision
       WHERE p.id = 'a7000000-0000-0000-0000-000000000001' AND p.status = 'PUBLISHED'
       GROUP BY g.run_id HAVING count(DISTINCT g.gate) = 7 AND bool_and(g.passed) AND bool_and(g.rule_version IS NOT NULL)) THEN
    RAISE EXCEPTION 'published post without a traceable passing run' USING ERRCODE='T0001'; END IF;
  IF (SELECT autopilot_grant_id FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001') IS NULL
     OR (SELECT prompt_version FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001') IS NULL THEN
    RAISE EXCEPTION 'published post lost its trace' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6a: 已发布是终态；平台上删帖只能由工作流记录；已发帖子查得出它过的那一轮七道闸门、规则版本、授权编号与提示词版本';
END $$;
RESET ROLE;
SET ROLE app_platform;
UPDATE social_post SET platform_deleted_at = now(), platform_deleted_by = 'aaaaaaaa-1111-0000-0000-000000000001' WHERE id = 'a7000000-0000-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN  -- 记录写定后不可改
    UPDATE social_post SET platform_deleted_at = now() - interval '1 day' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'platform deletion rewritten' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 没发布的帖子谈不上平台上删除
    UPDATE social_post SET platform_deleted_at = now() WHERE id = 'a7000000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'platform deletion on an unpublished post' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 6b: 已发布的帖子由工作流记下平台上已删除，写定后不可改；没发布的不能记';
END $$;

-- ---------- 7. 撤销授权：按授权找出排队中的帖子（应用层 1 分钟内取消） ----------
DO $$
DECLARE n int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'social_post' AND indexname = 'social_post_queued_by_grant'
                 AND indexdef LIKE '%autopilot_grant_id%' AND indexdef LIKE '%GATE_PASSED%' AND indexdef LIKE '%SCHEDULED%') THEN
    RAISE EXCEPTION 'queued-by-grant index missing' USING ERRCODE='T0001'; END IF;
  -- 授权按平台各一份（R-135）：撤销甲的 Facebook、Instagram、TikTok 三份授权，按授权取消排队中的帖子
  UPDATE social_post SET status = 'CANCELLED', cancel_reason = 'GRANT_ENDED'
  WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001'
    AND autopilot_grant_id IN ('a6600000-0000-0000-0000-000000000001', 'a6600000-0000-0000-0000-000000000002', 'a6600000-0000-0000-0000-000000000003')
    AND status IN ('GATE_PASSED', 'SCHEDULED');
  GET DIAGNOSTICS n = ROW_COUNT;
  -- P3、P4、P6、P8 排队中；P1 已发布、P5 已失败、P2 还没有授权编号
  IF n <> 4 THEN RAISE EXCEPTION 'expected 4 queued posts under the grant, got %', n USING ERRCODE='T0001'; END IF;
  -- 已发布的不动；取消之后一条也发不出去
  IF (SELECT status FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001') <> 'PUBLISHED' THEN
    RAISE EXCEPTION 'published post touched by grant revoke' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000003',1);
    RAISE EXCEPTION 'attempt after grant revoke' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 7: 有按授权查排队帖子的索引；撤销授权时按它取消排队中的帖子，已发布的不动，取消后一条也发不出去';
END $$;
RESET ROLE;

-- ---------- 8. 断开连接后，没有任何一条帖子再发到该账号（F1 验收） ----------
SET ROLE app_platform;
-- 在 Instagram 账号上再排一条
INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at) VALUES
 ('a7000000-0000-0000-0000-000000000010','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000004','INSTAGRAM','TEXT_ONLY','en','2026-12-10 14:00+00');
UPDATE social_post SET status = 'GENERATED', caption = 'IG post', generation_model = 'qwen-open-weights', prompt_version = 'social.caption@3'
WHERE id = 'a7000000-0000-0000-0000-000000000010';
INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
SELECT 'aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000010',
       (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000010'),'a9900000-0000-0000-0000-000000000101',g,true,'rules@1'
FROM unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g;
UPDATE social_post SET status = 'GATE_PASSED', autopilot_grant_id = 'a6600000-0000-0000-0000-000000000002' WHERE id = 'a7000000-0000-0000-0000-000000000010';
UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a7000000-0000-0000-0000-000000000010';
-- 账号被平台限制：已排期的帖子也发不出去
UPDATE social_account SET status = 'RESTRICTED', last_error = 'ig_action_blocked' WHERE id = 'a1200000-0000-0000-0000-000000000004';
DO $$ BEGIN
  BEGIN
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000010',1);
    RAISE EXCEPTION 'attempt on a restricted account' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
END $$;
UPDATE social_account SET status = 'ACTIVE' WHERE id = 'a1200000-0000-0000-0000-000000000004';
RESET ROLE;

-- 商户断开 Instagram 账号
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
UPDATE social_account SET status = 'DISCONNECTED' WHERE id = 'a1200000-0000-0000-0000-000000000004';
RESET ROLE;
SET ROLE app_platform;
DO $$ BEGIN
  IF (SELECT status FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000010') <> 'CANCELLED' THEN
    RAISE EXCEPTION 'scheduled post survived disconnect' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 发不出去
    INSERT INTO post_attempt (tenant_id, post_id, attempt_no) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000010',1);
    RAISE EXCEPTION 'attempt after disconnect' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 也排不回去
    UPDATE social_post SET status = 'SCHEDULED' WHERE id = 'a7000000-0000-0000-0000-000000000010';
    RAISE EXCEPTION 'cancelled post rescheduled after disconnect' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 断开的账号上也建不了新帖子
    INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000004','INSTAGRAM','TEXT_ONLY','en',now());
    RAISE EXCEPTION 'new post on a disconnected account' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 8: 账号被限制时已排期的帖子发不出去；账号断开后待发帖子全部取消，发不出去、排不回去、也建不了新的——没有任何一条帖子再发到该账号';
END $$;
RESET ROLE;

-- ---------- 9. 跨租户 ----------
SET ROLE app_user;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM gate_result WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001') <> 0
     OR (SELECT count(*) FROM gate_result) <> 7 THEN
    RAISE EXCEPTION 'tenant B gate result visibility wrong' USING ERRCODE='T0001'; END IF;
  IF (SELECT count(*) FROM post_attempt) <> 1 THEN RAISE EXCEPTION 'tenant B attempt visibility wrong' USING ERRCODE='T0001'; END IF;
  UPDATE social_post SET status = 'CANCELLED', cancel_reason = 'MERCHANT' WHERE id = 'a7000000-0000-0000-0000-000000000006';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant cancel' USING ERRCODE='T0001'; END IF;
  IF f_post_gates_passed('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',
                         (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001')) THEN
    RAISE EXCEPTION 'tenant B saw tenant A gate results through the function' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 9: 租户 B 读不到租户 A 的闸门结果和发布尝试（经函数也看不到），改不了租户 A 的帖子';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
