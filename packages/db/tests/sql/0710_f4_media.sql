-- =====================================================================
-- 0710_f4_media.sql 的断言：媒体模板、渲染任务、生成式视频（F4）。
-- 模板是平台数据（商户只读、启用后冻结）；渲染任务商户只读，成功必须文字逐字一致、规格通过、AI 素材已标记，
-- 幂等键防重放；生成式视频每条要商户本人确认、程序代替不了，确认后输入冻结，成功必须抽帧比对通过；
-- 成本非负；跨租户读写被拒。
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
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region) VALUES
 ('cccccccc-0000-0000-0000-000000000001','video-vendor-sg','video-vendor','video-gen-1','https://video.vendor.example/v1','VENDOR','SG');
INSERT INTO media_template (id, key, version, kind, name, aspect_ratios, layout, status) VALUES
 ('d4100000-0000-0000-0000-000000000001','card.spec_highlight',1,'CARD','{"zh-CN":"参数亮点","en":"Spec highlight"}',ARRAY['1:1','4:5'],'{"slots":[{"type":"photo"},{"type":"fact_text"}]}','ACTIVE'),
 ('d4100000-0000-0000-0000-000000000002','video.product_slideshow',1,'SLIDESHOW_VIDEO','{"zh-CN":"产品轮播","en":"Product slideshow"}',ARRAY['9:16'],'{"intro":true,"outro":true,"subtitles":true}','ACTIVE'),
 ('d4100000-0000-0000-0000-000000000003','card.factory',1,'CARD','{"zh-CN":"工厂实力","en":"Factory"}',ARRAY['1:1'],'{"slots":[]}','DRAFT');
RESET ROLE;

-- ---------- 1. 媒体模板：平台数据，商户只读；启用后冻结 ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN  -- 同一个模板同时只有一个启用的版本
    INSERT INTO media_template (key, version, kind, name, aspect_ratios, layout, status)
    VALUES ('card.spec_highlight',2,'CARD','{"zh-CN":"参数亮点","en":"Spec highlight"}',ARRAY['1:1'],'{}','ACTIVE');
    RAISE EXCEPTION 'two active versions of one template' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 只支持五种比例（F4-02）
    INSERT INTO media_template (key, version, kind, name, aspect_ratios, layout)
    VALUES ('card.odd',1,'CARD','{"zh-CN":"怪比例","en":"Odd"}',ARRAY['3:7'],'{}');
    RAISE EXCEPTION 'unknown aspect ratio accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 后台文案中文、英文都要有
    INSERT INTO media_template (key, version, kind, name, aspect_ratios, layout)
    VALUES ('card.no_en',1,'CARD','{"zh-CN":"只有中文"}',ARRAY['1:1'],'{}');
    RAISE EXCEPTION 'template without english name' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 启用后内容冻结
    UPDATE media_template SET layout = '{"slots":[]}' WHERE id = 'd4100000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'active template layout changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  -- 草稿可改、可启用
  UPDATE media_template SET layout = '{"slots":[{"type":"photo"}]}' WHERE id = 'd4100000-0000-0000-0000-000000000003';
  UPDATE media_template SET status = 'ACTIVE' WHERE id = 'd4100000-0000-0000-0000-000000000003';
  IF (SELECT activated_at FROM media_template WHERE id = 'd4100000-0000-0000-0000-000000000003') IS NULL THEN
    RAISE EXCEPTION 'activated_at not stamped' USING ERRCODE='T0001'; END IF;
  UPDATE media_template SET status = 'RETIRED' WHERE id = 'd4100000-0000-0000-0000-000000000003';
  BEGIN  -- 停用是终态
    UPDATE media_template SET status = 'ACTIVE' WHERE id = 'd4100000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'retired template reactivated' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 1a: 模板同一编号只有一个启用版本；比例与中英文名受约束；启用后冻结，停用是终态';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM media_template) <> 3 THEN RAISE EXCEPTION 'tenant cannot read templates' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO media_template (key, version, kind, name, aspect_ratios, layout)
    VALUES ('card.mine',1,'CARD','{"zh-CN":"我的","en":"Mine"}',ARRAY['1:1'],'{}');
    RAISE EXCEPTION 'tenant inserted a template' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE media_template SET status = 'RETIRED';
    RAISE EXCEPTION 'tenant changed a template' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1b: 商户读得到模板，不能新建、不能改';
END $$;
RESET ROLE;

-- ---------- 2. 渲染任务 ----------
SET ROLE app_platform;
INSERT INTO render_job (id, tenant_id, template_id, kind, aspect_ratio, target_platform, input, idempotency_key) VALUES
 ('a4200000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','d4100000-0000-0000-0000-000000000001','CARD','4:5','INSTAGRAM','{"facts":[{"id":"f1","text":"IP65"}]}','render:post-1:page-1'),
 ('a4200000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','d4100000-0000-0000-0000-000000000001','CARD','1:1','FACEBOOK','{}','render:post-2:page-1');
INSERT INTO render_job (id, tenant_id, template_id, kind, aspect_ratio, target_platform, input, duration_seconds, music_track_id, contains_ai_media, idempotency_key) VALUES
 ('a4200000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','d4100000-0000-0000-0000-000000000002','SLIDESHOW_VIDEO','9:16','TIKTOK','{}',20,'e7100000-0000-4000-8000-000000000001',true,'render:post-3:video');
-- 另一个租户可以用同样写法的幂等键
INSERT INTO render_job (id, tenant_id, template_id, kind, aspect_ratio, target_platform, input, idempotency_key) VALUES
 ('b4200000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','d4100000-0000-0000-0000-000000000001','CARD','1:1','FACEBOOK','{}','render:post-1:page-1');
DO $$ BEGIN
  BEGIN  -- 同一个幂等键只渲染一次
    INSERT INTO render_job (tenant_id, template_id, kind, aspect_ratio, target_platform, input, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','d4100000-0000-0000-0000-000000000001','CARD','4:5','INSTAGRAM','{}','render:post-1:page-1');
    RAISE EXCEPTION 'render replayed with same idempotency key' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 停用的模板不能再用
    INSERT INTO render_job (tenant_id, template_id, kind, aspect_ratio, target_platform, input, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','d4100000-0000-0000-0000-000000000003','CARD','1:1','FACEBOOK','{}','render:retired-template');
    RAISE EXCEPTION 'render with a retired template' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 模板不支持的比例
    INSERT INTO render_job (tenant_id, template_id, kind, aspect_ratio, target_platform, input, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','d4100000-0000-0000-0000-000000000001','CARD','16:9','YOUTUBE','{}','render:bad-ratio');
    RAISE EXCEPTION 'render with an unsupported ratio' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 轮播短视频 15–30 秒
    INSERT INTO render_job (tenant_id, template_id, kind, aspect_ratio, target_platform, input, duration_seconds, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','d4100000-0000-0000-0000-000000000002','SLIDESHOW_VIDEO','9:16','TIKTOK','{}',45,'render:too-long');
    RAISE EXCEPTION 'slideshow longer than 30s' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 卡片没有音乐
    INSERT INTO render_job (tenant_id, template_id, kind, aspect_ratio, target_platform, input, music_track_id, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','d4100000-0000-0000-0000-000000000001','CARD','1:1','FACEBOOK','{}','e7100000-0000-4000-8000-000000000001','render:card-music');
    RAISE EXCEPTION 'card with music' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 结果不能建任务时就带上
    INSERT INTO render_job (tenant_id, template_id, kind, aspect_ratio, target_platform, input, idempotency_key, text_check)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','d4100000-0000-0000-0000-000000000001','CARD','1:1','FACEBOOK','{}','render:preset','PASSED');
    RAISE EXCEPTION 'render created with a result' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO render_job (tenant_id, template_id, kind, aspect_ratio, target_platform, input, idempotency_key, cost_micros)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','d4100000-0000-0000-0000-000000000001','CARD','1:1','FACEBOOK','{}','render:neg-cost',-1);
    RAISE EXCEPTION 'negative render cost' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 排队中不能直接成功
    UPDATE render_job SET status = 'SUCCEEDED', text_check = 'PASSED', spec_check = 'PASSED', output_asset_id = gen_random_uuid()
    WHERE id = 'a4200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'render jumped from QUEUED to SUCCEEDED' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE render_job SET status = 'RUNNING' WHERE id IN ('a4200000-0000-0000-0000-000000000001','a4200000-0000-0000-0000-000000000002','a4200000-0000-0000-0000-000000000003');
  BEGIN  -- 文字与事实值不一致（比对没过）不能算成功
    UPDATE render_job SET status = 'SUCCEEDED', text_check = 'FAILED', spec_check = 'PASSED', output_asset_id = gen_random_uuid()
    WHERE id = 'a4200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'render succeeded with text mismatch' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 没做文字比对也不能算成功
    UPDATE render_job SET status = 'SUCCEEDED', spec_check = 'PASSED', output_asset_id = gen_random_uuid()
    WHERE id = 'a4200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'render succeeded without text check' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 规格校验没过不能算成功（F4-06）
    UPDATE render_job SET status = 'SUCCEEDED', text_check = 'PASSED', spec_check = 'FAILED', output_asset_id = gen_random_uuid()
    WHERE id = 'a4200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'render succeeded with spec failure' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 含 AI 素材却没写机器可读标记，不能算成功（F4-07）
    UPDATE render_job SET status = 'SUCCEEDED', text_check = 'PASSED', spec_check = 'PASSED', output_asset_id = gen_random_uuid()
    WHERE id = 'a4200000-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'AI render succeeded without marker' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 失败要写原因
    UPDATE render_job SET status = 'FAILED', text_check = 'FAILED' WHERE id = 'a4200000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'render failed without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 输入不可改
    UPDATE render_job SET input = '{"facts":[{"id":"f1","text":"IP68"}]}' WHERE id = 'a4200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'render input changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE render_job SET status = 'SUCCEEDED', text_check = 'PASSED', spec_check = 'PASSED', cost_micros = 1200,
                        output_asset_id = 'a5000000-0000-0000-0000-000000000001'
  WHERE id = 'a4200000-0000-0000-0000-000000000001';
  UPDATE render_job SET status = 'SUCCEEDED', text_check = 'PASSED', spec_check = 'PASSED', ai_marker_written = true, cost_micros = 8000,
                        output_asset_id = 'a5000000-0000-0000-0000-000000000003'
  WHERE id = 'a4200000-0000-0000-0000-000000000003';
  UPDATE render_job SET status = 'FAILED', text_check = 'FAILED', failure_reason = 'text_mismatch' WHERE id = 'a4200000-0000-0000-0000-000000000002';
  IF (SELECT finished_at FROM render_job WHERE id = 'a4200000-0000-0000-0000-000000000001') IS NULL THEN
    RAISE EXCEPTION 'finished_at not stamped' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 已结束的任务不能再改
    UPDATE render_job SET cost_micros = 0 WHERE id = 'a4200000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'finished render edited' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 2a: 渲染任务幂等键租户内唯一；只能用启用的模板与它支持的比例；成功必须文字逐字一致、规格通过、AI 素材已写标记；失败要原因；输入不可改；结束后冻结；成本非负';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM render_job) <> 3 THEN RAISE EXCEPTION 'tenant A render visibility wrong' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 商户只读：渲染结论由程序写
    INSERT INTO render_job (tenant_id, template_id, kind, aspect_ratio, target_platform, input, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','d4100000-0000-0000-0000-000000000001','CARD','1:1','FACEBOOK','{}','render:by-tenant');
    RAISE EXCEPTION 'tenant inserted a render job' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE render_job SET text_check = 'PASSED' WHERE id = 'a4200000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'tenant wrote a render verdict' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2b: 商户只读到本租户的渲染任务，不能新建，也写不了比对结论';
END $$;

-- ---------- 3. 生成式视频 ----------
INSERT INTO video_job (id, tenant_id, source_asset_id, model_endpoint_id, duration_seconds, aspect_ratio, estimated_cost_micros, idempotency_key, requested_by)
VALUES ('a4300000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a5000000-0000-0000-0000-000000000009',
        'cccccccc-0000-0000-0000-000000000001',6,'9:16',900000,'video:product-1:v1',NULL);
DO $$ BEGIN
  IF (SELECT requested_by FROM video_job WHERE id = 'a4300000-0000-0000-0000-000000000001') IS DISTINCT FROM 'aaaaaaaa-1111-0000-0000-000000000001' THEN
    RAISE EXCEPTION 'requested_by not forced to the member' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 不能一建就跳过确认
    INSERT INTO video_job (tenant_id, source_asset_id, model_endpoint_id, duration_seconds, aspect_ratio, estimated_cost_micros, idempotency_key, status)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001',gen_random_uuid(),'cccccccc-0000-0000-0000-000000000001',6,'9:16',900000,'video:skip-confirm','QUEUED');
    RAISE EXCEPTION 'video created already confirmed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 生成前必须有预估费用
    INSERT INTO video_job (tenant_id, source_asset_id, model_endpoint_id, duration_seconds, aspect_ratio, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001',gen_random_uuid(),'cccccccc-0000-0000-0000-000000000001',6,'9:16','video:no-estimate');
    RAISE EXCEPTION 'video without estimate' USING ERRCODE='T0001';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO video_job (tenant_id, source_asset_id, model_endpoint_id, duration_seconds, aspect_ratio, estimated_cost_micros, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001',gen_random_uuid(),'cccccccc-0000-0000-0000-000000000001',6,'9:16',-5,'video:neg-estimate');
    RAISE EXCEPTION 'negative estimate' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 同一个幂等键只生成一次
    INSERT INTO video_job (tenant_id, source_asset_id, model_endpoint_id, duration_seconds, aspect_ratio, estimated_cost_micros, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001',gen_random_uuid(),'cccccccc-0000-0000-0000-000000000001',6,'9:16',900000,'video:product-1:v1');
    RAISE EXCEPTION 'video replayed with same idempotency key' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 写不进别的租户
    INSERT INTO video_job (tenant_id, source_asset_id, model_endpoint_id, duration_seconds, aspect_ratio, estimated_cost_micros, idempotency_key)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002',gen_random_uuid(),'cccccccc-0000-0000-0000-000000000001',6,'9:16',900000,'video:cross');
    RAISE EXCEPTION 'cross-tenant video insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 发起之后，预估费用只由程序重算：商户改不了
    UPDATE video_job SET estimated_cost_micros = 1 WHERE id = 'a4300000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'member rewrote the estimate' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3a: 商户发起生成式视频：只能从待确认建起、必须有预估费用、发起人记为本人、幂等键防重放、写不进别的租户；发起后改不了预估费用';
END $$;
RESET ROLE;

-- 待确认时程序可以按新的时长重算预估费用；但不能代商户确认
SET ROLE app_platform;
UPDATE video_job SET duration_seconds = 8, estimated_cost_micros = 1200000 WHERE id = 'a4300000-0000-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    UPDATE video_job SET status = 'QUEUED' WHERE id = 'a4300000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'platform confirmed a video on behalf of the merchant' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3b: 待确认时程序可以重算预估费用；程序（平台角色）不能代商户确认生成';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
-- 租户里的工作流（商户角色、不带登录用户）也不能确认
RESET app.user_id;
DO $$ BEGIN
  BEGIN
    UPDATE video_job SET status = 'QUEUED' WHERE id = 'a4300000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'workflow confirmed a video' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000001';
UPDATE video_job SET status = 'QUEUED' WHERE id = 'a4300000-0000-0000-0000-000000000001';
DO $$
DECLARE r record;
BEGIN
  SELECT confirmed_by, confirmed_at INTO r FROM video_job WHERE id = 'a4300000-0000-0000-0000-000000000001';
  IF r.confirmed_by IS DISTINCT FROM 'aaaaaaaa-1111-0000-0000-000000000001' OR r.confirmed_at IS NULL THEN
    RAISE EXCEPTION 'confirmation not recorded' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 确认之后输入和预估费用不可改
    UPDATE video_job SET estimated_cost_micros = 100 WHERE id = 'a4300000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'estimate changed after confirmation' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 商户不能推进生成
    UPDATE video_job SET status = 'RUNNING' WHERE id = 'a4300000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'member started generation' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN  -- 商户写不了比对结论
    UPDATE video_job SET integrity_check = 'PASSED' WHERE id = 'a4300000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'member wrote integrity check' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM video_job WHERE id = 'a4300000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'member deleted a video job' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 3c: 商户本人确认后记下确认人与时间，工作流不能代为确认；确认后输入冻结；商户不能推进生成、写不了结论、删不掉';
END $$;
RESET ROLE;

SET ROLE app_platform;
UPDATE video_job SET status = 'RUNNING', provider_job_id = 'vendor-job-1' WHERE id = 'a4300000-0000-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN  -- 抽帧比对没过（产品外观被改），不能算成功
    UPDATE video_job SET status = 'SUCCEEDED', integrity_check = 'FAILED', ai_marker_written = true, cost_micros = 1100000,
                         output_asset_id = 'a5000000-0000-0000-0000-000000000010'
    WHERE id = 'a4300000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'video succeeded with changed product appearance' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 没写 AI 生成标记，不能算成功
    UPDATE video_job SET status = 'SUCCEEDED', integrity_check = 'PASSED', cost_micros = 1100000,
                         output_asset_id = 'a5000000-0000-0000-0000-000000000010'
    WHERE id = 'a4300000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'video succeeded without AI marker' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 实际成本非负
    UPDATE video_job SET cost_micros = -1 WHERE id = 'a4300000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'negative video cost' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE video_job SET status = 'SUCCEEDED', integrity_check = 'PASSED', ai_marker_written = true, cost_micros = 1100000,
                       output_asset_id = 'a5000000-0000-0000-0000-000000000010'
  WHERE id = 'a4300000-0000-0000-0000-000000000001';
  BEGIN  -- 同一个供应商任务只对应一行
    INSERT INTO video_job (tenant_id, source_asset_id, model_endpoint_id, duration_seconds, aspect_ratio, estimated_cost_micros, idempotency_key)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002',gen_random_uuid(),'cccccccc-0000-0000-0000-000000000001',6,'9:16',900000,'video:b-1');
    UPDATE video_job SET provider_job_id = 'vendor-job-1' WHERE idempotency_key = 'video:b-1';
    RAISE EXCEPTION 'provider job id reused' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 已结束的任务不能再改
    UPDATE video_job SET cost_micros = 1 WHERE id = 'a4300000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'finished video edited' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3d: 生成成功必须抽帧比对通过、已写 AI 标记、记了实际成本；供应商任务编号唯一；结束后冻结';
END $$;
-- 租户 B 一条待确认的任务
INSERT INTO video_job (id, tenant_id, source_asset_id, model_endpoint_id, duration_seconds, aspect_ratio, estimated_cost_micros, idempotency_key)
VALUES ('b4300000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002',gen_random_uuid(),'cccccccc-0000-0000-0000-000000000001',6,'9:16',900000,'video:b-2');
RESET ROLE;

-- 租户 A 看不到、确认不了租户 B 的任务；可以取消自己待确认的任务
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
INSERT INTO video_job (id, tenant_id, source_asset_id, model_endpoint_id, duration_seconds, aspect_ratio, estimated_cost_micros, idempotency_key)
VALUES ('a4300000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001',gen_random_uuid(),'cccccccc-0000-0000-0000-000000000001',6,'9:16',900000,'video:product-2:v1');
UPDATE video_job SET status = 'CANCELLED' WHERE id = 'a4300000-0000-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM video_job WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 0 THEN
    RAISE EXCEPTION 'cross-tenant video read' USING ERRCODE='T0001'; END IF;
  UPDATE video_job SET status = 'QUEUED' WHERE id = 'b4300000-0000-0000-0000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant video confirm' USING ERRCODE='T0001'; END IF;
  IF (SELECT finished_at FROM video_job WHERE id = 'a4300000-0000-0000-0000-000000000002') IS NULL THEN
    RAISE EXCEPTION 'cancel not stamped' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE video_job SET status = 'QUEUED' WHERE id = 'a4300000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'cancelled video confirmed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3e: 租户 A 读不到也确认不了租户 B 的任务；可以取消自己待确认的任务，取消后是终态';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
