-- =====================================================================
-- 0720_f2_content_plan.sql 的断言：商户设定、内容计划、帖子（建立、内容版本、成员能做的事、终态）、
-- 帖子素材、拍摄清单，以及账号断开时取消待发帖子（F1-06）。跨租户读写被拒。
-- 闸门、授权、确认、发布尝试的规则在 0730 的断言里。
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
 ('aaaaaaaa-1111-0000-0000-000000000002','admin@lamp.example','A 管理员'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@fan.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002','ADMIN'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO product (id, tenant_id, name_zh, slug) VALUES
 ('a2000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','LED 吸顶灯','led-ceiling'),
 ('a2000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','壁灯','wall-lamp'),
 ('b2000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','落地扇','floor-fan');
INSERT INTO workflow_run (id, tenant_id, workflow_key, workflow_version, trigger_info, budget_micros) VALUES
 ('a3000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','W5_WEEKLY_BRIEF','1','{}',1000000),
 ('b3000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','W5_WEEKLY_BRIEF','1','{}',1000000);
INSERT INTO social_connection (id, tenant_id, provider, external_team_id) VALUES
 ('a1100000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','BUNDLE_SOCIAL','team-a'),
 ('b1100000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','BUNDLE_SOCIAL','team-b');
INSERT INTO social_account (id, tenant_id, connection_id, provider, platform, external_account_id) VALUES
 ('a1200000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','FACEBOOK','fb-a'),
 ('a1200000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','X','x-a'),
 ('a1200000-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','INSTAGRAM','ig-a'),
 ('a1200000-0000-0000-0000-000000000005','aaaaaaaa-0000-0000-0000-000000000001','a1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','PINTEREST','pin-a'),
 ('b1200000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','b1100000-0000-0000-0000-000000000001','BUNDLE_SOCIAL','FACEBOOK','fb-b');
UPDATE social_account SET status = 'ACTIVE';
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region) VALUES
 ('cccccccc-0000-0000-0000-000000000001','video-vendor-sg','video-vendor','video-gen-1','https://video.vendor.example/v1','VENDOR','SG');
INSERT INTO media_template (id, key, version, kind, name, aspect_ratios, layout, status) VALUES
 ('d4100000-0000-0000-0000-000000000001','card.spec_highlight',1,'CARD','{"zh-CN":"参数亮点","en":"Spec highlight"}',ARRAY['1:1','4:5'],'{}','ACTIVE');
-- 一个成功的渲染（含 AI 编辑素材）、一个还在跑的渲染
INSERT INTO render_job (id, tenant_id, template_id, kind, aspect_ratio, target_platform, input, contains_ai_media, idempotency_key) VALUES
 ('a4200000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','d4100000-0000-0000-0000-000000000001','CARD','1:1','FACEBOOK','{}',true,'render:a-1'),
 ('a4200000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','d4100000-0000-0000-0000-000000000001','CARD','1:1','FACEBOOK','{}',false,'render:a-2');
UPDATE render_job SET status = 'RUNNING';
UPDATE render_job SET status = 'SUCCEEDED', text_check = 'PASSED', spec_check = 'PASSED', ai_marker_written = true,
                      output_asset_id = 'a5000000-0000-0000-0000-000000000001'
WHERE id = 'a4200000-0000-0000-0000-000000000001';
RESET ROLE;

-- 一条成功的生成式视频：商户本人确认后才生成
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
                     output_asset_id = 'a5000000-0000-0000-0000-000000000010'
WHERE id = 'a4300000-0000-0000-0000-000000000001';
RESET ROLE;

-- ---------- 1. 商户设定 ----------
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO content_plan_setting (tenant_id, weekly_frequency, focus_product_ids, avoid_topics, blackout_dates, updated_by)
VALUES ('aaaaaaaa-0000-0000-0000-000000000001','{"PINTEREST":7,"X":0}',ARRAY['a2000000-0000-0000-0000-000000000001'::uuid],
        ARRAY['价格战'],ARRAY['2026-12-25'::date],'aaaaaaaa-1111-0000-0000-000000000002');
DO $$ BEGIN
  IF (SELECT updated_by FROM content_plan_setting) IS DISTINCT FROM 'aaaaaaaa-1111-0000-0000-000000000001' THEN
    RAISE EXCEPTION 'updated_by not forced to the member' USING ERRCODE='T0001'; END IF;
  IF (SELECT initial_confirm_count FROM content_plan_setting) <> 10 THEN
    RAISE EXCEPTION 'default is not "first 10 need confirmation"' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 不认识的平台
    UPDATE content_plan_setting SET weekly_frequency = '{"MYSPACE":3}';
    RAISE EXCEPTION 'unknown platform in frequency' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 每周条数是整数
    UPDATE content_plan_setting SET weekly_frequency = '{"FACEBOOK":2.5}';
    RAISE EXCEPTION 'fractional frequency' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 每周最多 21 条
    UPDATE content_plan_setting SET weekly_frequency = '{"FACEBOOK":50}';
    RAISE EXCEPTION 'frequency over cap' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE content_plan_setting SET weekly_frequency = '{"FACEBOOK":"3"}';
    RAISE EXCEPTION 'string frequency' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE content_plan_setting SET weekly_frequency = '[3]';
    RAISE EXCEPTION 'array frequency' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- F3-16 只有两种开通方式
    UPDATE content_plan_setting SET initial_confirm_count = 5;
    RAISE EXCEPTION 'confirm count other than 0/10' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 一个租户一行
    INSERT INTO content_plan_setting (tenant_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'two settings rows for one tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO content_plan_setting (tenant_id) VALUES ('bbbbbbbb-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'cross-tenant settings insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE content_plan_setting SET initial_confirm_count = 0, weekly_frequency = '{"FACEBOOK":3,"PINTEREST":5}';
  RAISE NOTICE 'ok 1: 商户设定每租户一行；各平台每周条数只认八个平台、0 到 21 的整数；开通方式只有前 10 条确认或全自动；修改人记为本人；写不进别的租户';
END $$;

-- ---------- 2. 内容计划：商户只读 ----------
DO $$ BEGIN
  BEGIN
    INSERT INTO content_plan (tenant_id, week_start) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-11-30');
    RAISE EXCEPTION 'tenant inserted a content plan' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2a: 商户不能自己写内容计划';
END $$;
RESET ROLE;

SET ROLE app_platform;
INSERT INTO content_plan (id, tenant_id, week_start, inputs, workflow_run_id) VALUES
 ('a6000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','2026-11-30','{"pack_version":"lighting@1.0"}','a3000000-0000-0000-0000-000000000001'),
 ('b6000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','2026-11-30','{}','b3000000-0000-0000-0000-000000000001');
DO $$ BEGIN
  IF (SELECT horizon_end FROM content_plan WHERE id = 'a6000000-0000-0000-0000-000000000001') <> '2026-12-27'::date THEN
    RAISE EXCEPTION 'plan does not cover four weeks' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 计划从周一开始
    INSERT INTO content_plan (tenant_id, week_start) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-12-02');
    RAISE EXCEPTION 'plan starting on a Wednesday' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 一周一份：重试不会生成第二份
    INSERT INTO content_plan (tenant_id, week_start) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-11-30');
    RAISE EXCEPTION 'two plans for one week' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 不能挂到别的租户的工作流上
    INSERT INTO content_plan (tenant_id, week_start, workflow_run_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-12-07','b3000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'plan linked to another tenant''s workflow run' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 只能从“生成中”建起
    INSERT INTO content_plan (tenant_id, week_start, status, generated_at) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','2026-12-07','READY',now());
    RAISE EXCEPTION 'plan created READY' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 没生成好不能记预告
    UPDATE content_plan SET preview_sent_at = now() WHERE id = 'a6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'preview before plan ready' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 失败要原因
    UPDATE content_plan SET status = 'FAILED' WHERE id = 'b6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'plan failed without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE content_plan SET status = 'FAILED', failure_reason = 'model_timeout' WHERE id = 'b6000000-0000-0000-0000-000000000001';
  UPDATE content_plan SET status = 'GENERATING' WHERE id = 'b6000000-0000-0000-0000-000000000001';
  UPDATE content_plan SET status = 'READY' WHERE id = 'a6000000-0000-0000-0000-000000000001';
  IF (SELECT generated_at FROM content_plan WHERE id = 'a6000000-0000-0000-0000-000000000001') IS NULL THEN
    RAISE EXCEPTION 'generated_at not stamped' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 已生成的计划只能记预告发送时间
    UPDATE content_plan SET inputs = '{"tampered":true}' WHERE id = 'a6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'ready plan inputs changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE content_plan SET preview_sent_at = now() WHERE id = 'a6000000-0000-0000-0000-000000000001';
  BEGIN
    UPDATE content_plan SET preview_sent_at = now() + interval '1 day' WHERE id = 'a6000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'preview time rewritten' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 2b: 计划从周一起覆盖四周、一周一份；只能从生成中建起，失败要原因、可以重试；已生成后只能记一次预告时间；工作流引用锁定在本租户';
END $$;

-- ---------- 3. 帖子的建立 ----------
INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, pillar_key, product_id, language, target_market, link_url, publish_at) VALUES
 ('a7000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000001','FACEBOOK','SINGLE_IMAGE','product_highlight','a2000000-0000-0000-0000-000000000001','en','US','https://lamp.example/p/led?utm_source=facebook','2026-12-01 14:00+00'),
 ('a7000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000001','FACEBOOK','MULTI_IMAGE','factory_strength',NULL,'en','DE',NULL,'2026-12-02 09:00+00'),
 ('a7000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000005','PINTEREST','SINGLE_IMAGE','application_case','a2000000-0000-0000-0000-000000000002','en','US',NULL,'2026-12-03 18:00+00'),
 ('a7000000-0000-0000-0000-000000000004','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000003','X','TEXT_ONLY','cert_knowledge',NULL,'en','GB',NULL,'2026-12-04 10:00+00');
INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at) VALUES
 ('b7000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','b6000000-0000-0000-0000-000000000001','b1200000-0000-0000-0000-000000000001','FACEBOOK','TEXT_ONLY','en','2026-12-01 10:00+00');
DO $$ BEGIN
  BEGIN  -- 只能从“已计划”建起（postMachine 的初始状态）
    INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at, status, caption, generation_model, prompt_version)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000001','FACEBOOK','TEXT_ONLY','en',now(),'GENERATED','x','m','p@1');
    RAISE EXCEPTION 'post created as GENERATED' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 不认识的状态
    UPDATE social_post SET status = 'DRAFT' WHERE id = 'a7000000-0000-0000-0000-000000000004';
    RAISE EXCEPTION 'unknown post status accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception OR check_violation THEN NULL;
  END;
  -- 状态的取值约束与 packages/core 的 postMachine.states 逐字一致
  IF (SELECT array_agg(m[1] ORDER BY m[1]) FROM pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([A-Z_]+)''', 'g') AS m
      WHERE c.conrelid = 'social_post'::regclass AND c.conname = 'social_post_status_check')
     IS DISTINCT FROM ARRAY['BLOCKED','CANCELLED','FAILED','GATE_PASSED','GENERATED','PLANNED','PUBLISHED','SCHEDULED'] THEN
    RAISE EXCEPTION 'social_post status values differ from postMachine' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 帖子的平台必须是账号的平台
    INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000001','LINKEDIN','TEXT_ONLY','en',now());
    RAISE EXCEPTION 'post platform differs from account' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 不能排到别的租户的账号上
    INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','b1200000-0000-0000-0000-000000000001','FACEBOOK','TEXT_ONLY','en',now());
    RAISE EXCEPTION 'post on another tenant''s account' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 不能关联别的租户的产品
    INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at, product_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000001','FACEBOOK','TEXT_ONLY','en',now(),'b2000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'post linked to another tenant''s product' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- F2-06 X 的帖子不带链接（决策 51）
    INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at, link_url)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000003','X','TEXT_ONLY','en',now(),'https://lamp.example');
    RAISE EXCEPTION 'X post with a link' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- Instagram 不放链接
    INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at, link_url)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000004','INSTAGRAM','SINGLE_IMAGE','en',now(),'https://lamp.example');
    RAISE EXCEPTION 'Instagram post with a link' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 结果不能建帖子时就带上
    INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at, published_url)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000001','FACEBOOK','TEXT_ONLY','en',now(),'https://facebook.com/x');
    RAISE EXCEPTION 'post created with a published url' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 平台、账号不可改
    UPDATE social_post SET social_account_id = 'a1200000-0000-0000-0000-000000000005', platform = 'PINTEREST' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'post moved to another account' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3: 帖子只能从已计划建起、状态取值受约束；平台与账号、产品锁定在本租户且平台一致；X 与 Instagram 不带链接；结果字段建时为空；平台与账号不可改';
END $$;

-- ---------- 4. 内容版本与生成 ----------
UPDATE social_post SET topic = '新品吸顶灯' WHERE id = 'a7000000-0000-0000-0000-000000000001';
UPDATE social_post SET caption = 'Draft' WHERE id = 'a7000000-0000-0000-0000-000000000001';
DO $$ BEGIN
  -- 主题是计划信息，不算内容；文案算内容
  IF (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001') <> 2 THEN
    RAISE EXCEPTION 'content revision not bumped exactly once' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 内容版本只能由数据库加一
    UPDATE social_post SET content_revision = 9 WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'content revision jumped' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 生成之后必须有文案、模型与提示词版本（F3-15）
    UPDATE social_post SET status = 'GENERATED' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'generated without model and prompt version' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 已计划不能跳过生成直接排期
    UPDATE social_post SET status = 'SCHEDULED', autopilot_grant_id = gen_random_uuid() WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'PLANNED jumped to SCHEDULED' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE social_post SET status = 'GENERATED', caption = 'Meet our new LED ceiling light.', hashtags = ARRAY['#led','#lighting'],
                         generation_model = 'qwen-open-weights', prompt_version = 'social.caption@3', model_call_id = gen_random_uuid()
  WHERE id = 'a7000000-0000-0000-0000-000000000001';
  UPDATE social_post SET status = 'GENERATED', caption = 'Inside our factory.', generation_model = 'qwen-open-weights', prompt_version = 'social.caption@3'
  WHERE id IN ('a7000000-0000-0000-0000-000000000002','a7000000-0000-0000-0000-000000000003','a7000000-0000-0000-0000-000000000004');
  IF (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001') <> 3 THEN
    RAISE EXCEPTION 'content revision not bumped on generation' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4a: 内容（文案等）每改一次版本加一，由数据库算、不能跳；计划信息（主题）不算内容；生成必须带模型与提示词版本；不能跳过生成';
END $$;
RESET ROLE;

-- 成员本人：能改已生成帖子的内容；改不了留痕；推动不了程序的流转
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000002';
UPDATE social_post SET caption = 'Meet our new LED ceiling light — IP44 rated.' WHERE id = 'a7000000-0000-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001') <> 4 THEN
    RAISE EXCEPTION 'member edit did not bump revision' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 留痕不能改
    UPDATE social_post SET prompt_version = 'social.caption@9' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'member changed prompt version' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 所依据的授权由程序写
    UPDATE social_post SET autopilot_grant_id = gen_random_uuid() WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'member set the grant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 闸门结论由程序推动
    UPDATE social_post SET status = 'GATE_PASSED' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'member marked gates passed' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 拦截只能由程序判定
    UPDATE social_post SET status = 'BLOCKED', blocked_gate = 'FACT' WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'member blocked a post' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 取消要写原因
    UPDATE social_post SET status = 'CANCELLED' WHERE id = 'a7000000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'cancel without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不能新建带授权的帖子
    INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at, autopilot_grant_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000001','FACEBOOK','TEXT_ONLY','en',now(),gen_random_uuid());
    RAISE EXCEPTION 'member inserted a post with a grant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'member deleted a post' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- 从每周预告里移除一条（F3-10）
  UPDATE social_post SET status = 'CANCELLED', cancel_reason = 'MERCHANT' WHERE id = 'a7000000-0000-0000-0000-000000000003';
  IF (SELECT cancelled_by FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000003') IS DISTINCT FROM 'aaaaaaaa-1111-0000-0000-000000000002'
     OR (SELECT cancelled_at FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000003') IS NULL THEN
    RAISE EXCEPTION 'cancel not recorded' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 已取消是终态
    UPDATE social_post SET caption = 'again' WHERE id = 'a7000000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'cancelled post edited' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE social_post SET status = 'PLANNED', cancel_reason = NULL WHERE id = 'a7000000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'cancelled post revived' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 4b: 成员能改已生成帖子的内容（版本加一）、能取消（记下取消人与时间，要原因）；改不了留痕与授权，推动不了闸门、拦截；删不掉帖子；取消后是终态';
END $$;

-- “改”：取消原帖、另建一条替代它
INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at, replaces_post_id, caption, generation_model, prompt_version)
VALUES ('a7000000-0000-0000-0000-000000000011','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000005','PINTEREST','SINGLE_IMAGE','en','2026-12-05 18:00+00','a7000000-0000-0000-0000-000000000003','Our wall lamp in a hotel lobby.','qwen-open-weights','social.caption@3');
DO $$ BEGIN
  BEGIN  -- 一条帖子最多被替代一次（重放的“改”不会多出一条）
    INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at, replaces_post_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000005','PINTEREST','SINGLE_IMAGE','en',now(),'a7000000-0000-0000-0000-000000000003');
    RAISE EXCEPTION 'post replaced twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 4c: 商户“改”一条帖子 = 另建一条替代它；同一条只能被替代一次';
END $$;
RESET ROLE;

-- ---------- 5. 帖子的素材 ----------
SET ROLE app_platform;
INSERT INTO social_post_media (tenant_id, post_id, position, asset_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000002',1,'a5000000-0000-0000-0000-000000000021');
INSERT INTO social_post_media (tenant_id, post_id, position, asset_id, render_job_id) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000002',2,'a5000000-0000-0000-0000-000000000001','a4200000-0000-0000-0000-000000000001');
DO $$ BEGIN
  IF (SELECT content_revision FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000002') <> 4 THEN
    RAISE EXCEPTION 'media change did not bump the post revision' USING ERRCODE='T0001'; END IF;
  -- 渲染输入里有 AI 素材：数据库补上 AI 标记
  IF NOT (SELECT ai_generated FROM social_post_media WHERE post_id = 'a7000000-0000-0000-0000-000000000002' AND position = 2) THEN
    RAISE EXCEPTION 'AI render not flagged' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 引用渲染任务时，素材必须是它的产出
    INSERT INTO social_post_media (tenant_id, post_id, position, asset_id, render_job_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000002',3,'a5000000-0000-0000-0000-000000000099','a4200000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'media claims a render job it did not come from' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 还没渲染完的任务没有产出可引用
    INSERT INTO social_post_media (tenant_id, post_id, position, asset_id, render_job_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000002',3,'a5000000-0000-0000-0000-000000000001','a4200000-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'media from an unfinished render job' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN  -- 同一页只有一张
    INSERT INTO social_post_media (tenant_id, post_id, position, asset_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000002',1,'a5000000-0000-0000-0000-000000000022');
    RAISE EXCEPTION 'two media at one position' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 不能挂到别的租户的帖子上
    INSERT INTO social_post_media (tenant_id, post_id, position, asset_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','b7000000-0000-0000-0000-000000000001',1,'a5000000-0000-0000-0000-000000000022');
    RAISE EXCEPTION 'media on another tenant''s post' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  -- 生成式视频：一定标成 AI
  INSERT INTO social_post_media (tenant_id, post_id, position, asset_id, video_job_id, ai_generated)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000011',1,'a5000000-0000-0000-0000-000000000010','a4300000-0000-0000-0000-000000000001',false);
  IF NOT (SELECT ai_generated FROM social_post_media WHERE post_id = 'a7000000-0000-0000-0000-000000000011') THEN
    RAISE EXCEPTION 'generative video not flagged as AI' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 素材不能挪到别的帖子
    UPDATE social_post_media SET post_id = 'a7000000-0000-0000-0000-000000000001' WHERE post_id = 'a7000000-0000-0000-0000-000000000011';
    RAISE EXCEPTION 'media moved between posts' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 已取消的帖子，素材冻结
    INSERT INTO social_post_media (tenant_id, post_id, position, asset_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000003',1,'a5000000-0000-0000-0000-000000000022');
    RAISE EXCEPTION 'media added to a cancelled post' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 5: 素材一变帖子版本加一；引用渲染或视频任务时素材必须是它已成功的产出；AI 标记由数据库按来源补上；页序唯一；不能挂到别的租户的帖子上、不能挪帖子；终态的帖子素材冻结';
END $$;

-- 产品被删：帖子上的关联置空（已取消的帖子也一样）
UPDATE social_post SET product_id = 'a2000000-0000-0000-0000-000000000002' WHERE id = 'a7000000-0000-0000-0000-000000000002';
DELETE FROM product WHERE id = 'a2000000-0000-0000-0000-000000000002';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM social_post WHERE product_id = 'a2000000-0000-0000-0000-000000000002') THEN
    RAISE EXCEPTION 'product reference kept after delete' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 6: 产品删除后帖子上的关联置空，终态帖子也一样';
END $$;
RESET ROLE;

-- ---------- 7. 拍摄清单 ----------
SET ROLE app_platform;
INSERT INTO shot_list_item (id, tenant_id, content_plan_id, post_id, product_id, description, guidance, aspect_ratio) VALUES
 ('a8000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001','a2000000-0000-0000-0000-000000000001','吸顶灯点亮后的客厅场景','傍晚拍，开主灯，横向构图，避开人脸和别家商标','4:5'),
 ('a8000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001',NULL,NULL,'车间流水线全景','白天拍，人员背对镜头','16:9');
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN  -- 补上要附素材
    UPDATE shot_list_item SET status = 'FULFILLED' WHERE id = 'a8000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'fulfilled without asset' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 清单内容商户改不了
    UPDATE shot_list_item SET guidance = '随便拍' WHERE id = 'a8000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'member rewrote shot guidance' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO shot_list_item (tenant_id, content_plan_id, description, guidance) VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','x','y');
    RAISE EXCEPTION 'member inserted a shot item' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE shot_list_item SET status = 'FULFILLED', fulfilled_asset_id = 'a5000000-0000-0000-0000-000000000031' WHERE id = 'a8000000-0000-0000-0000-000000000001';
  UPDATE shot_list_item SET status = 'DISMISSED' WHERE id = 'a8000000-0000-0000-0000-000000000002';
  IF (SELECT resolved_by FROM shot_list_item WHERE id = 'a8000000-0000-0000-0000-000000000001') IS DISTINCT FROM 'aaaaaaaa-1111-0000-0000-000000000001' THEN
    RAISE EXCEPTION 'resolver not recorded' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 处理过的不能重开
    UPDATE shot_list_item SET status = 'OPEN', fulfilled_asset_id = NULL WHERE id = 'a8000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'shot item reopened' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 7: 拍摄清单由计划写、附拍摄指引；商户只能标已补上（必须附素材）或不拍，记下处理人；处理过的不能重开';
END $$;

-- ---------- 8. 跨租户 ----------
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM social_post) <> 1 OR (SELECT count(*) FROM content_plan) <> 1 OR (SELECT count(*) FROM social_post_media) <> 0
     OR (SELECT count(*) FROM shot_list_item) <> 0 OR (SELECT count(*) FROM content_plan_setting) <> 0 THEN
    RAISE EXCEPTION 'tenant B visibility wrong' USING ERRCODE='T0001'; END IF;
  UPDATE social_post SET status = 'CANCELLED', cancel_reason = 'MERCHANT' WHERE id = 'a7000000-0000-0000-0000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant post cancel' USING ERRCODE='T0001'; END IF;
  UPDATE content_plan_setting SET initial_confirm_count = 10;
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant settings update' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000001','FACEBOOK','TEXT_ONLY','en',now());
    RAISE EXCEPTION 'cross-tenant post insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO social_post_media (tenant_id, post_id, position, asset_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a7000000-0000-0000-0000-000000000001',1,gen_random_uuid());
    RAISE EXCEPTION 'cross-tenant media insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 8: 租户 B 读不到租户 A 的帖子、计划、素材、清单、设定，也改不了、写不进';
END $$;

-- ---------- 9. 账号断开：取消该账号全部待发帖子（F1-06） ----------
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
UPDATE social_account SET status = 'DISCONNECTED' WHERE id = 'a1200000-0000-0000-0000-000000000001';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM social_post WHERE social_account_id = 'a1200000-0000-0000-0000-000000000001' AND status <> 'CANCELLED') THEN
    RAISE EXCEPTION 'open posts left on a disconnected account' USING ERRCODE='T0001'; END IF;
  IF EXISTS (SELECT 1 FROM social_post WHERE social_account_id = 'a1200000-0000-0000-0000-000000000001'
             AND (cancel_reason <> 'ACCOUNT_DISCONNECTED' OR cancelled_by IS DISTINCT FROM 'aaaaaaaa-1111-0000-0000-000000000001')) THEN
    RAISE EXCEPTION 'disconnect cancel not recorded' USING ERRCODE='T0001'; END IF;
  -- 别的账号上的帖子不受影响
  IF (SELECT status FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000004') <> 'GENERATED' THEN
    RAISE EXCEPTION 'posts on other accounts were touched' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 断开的账号上不能再排帖子
    INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a6000000-0000-0000-0000-000000000001','a1200000-0000-0000-0000-000000000001','FACEBOOK','TEXT_ONLY','en',now());
    RAISE EXCEPTION 'post planned on a disconnected account' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 9: 账号一断开，它的待发帖子全部取消（原因与操作人记下），别的账号不受影响；断开的账号上不能再排帖子';
END $$;
RESET ROLE;

-- ---------- 10. 终态帖子：模型调用记录过了保留期被清理时引用可以置空，但不能改指别的调用 ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN
    UPDATE social_post SET model_call_id = gen_random_uuid() WHERE id = 'a7000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'terminal post repointed to another model call' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE social_post SET model_call_id = NULL WHERE id = 'a7000000-0000-0000-0000-000000000001';
  IF (SELECT prompt_version FROM social_post WHERE id = 'a7000000-0000-0000-0000-000000000001') IS NULL THEN
    RAISE EXCEPTION 'prompt version lost with the model call' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 10: 终态帖子的模型调用引用只能置空（保留期清理），模型与提示词版本留着';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
