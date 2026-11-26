-- =====================================================================
-- 0350_b3_profile.sql 的断言：公司档案的各语言名称、贸易条款、联系方式（每项是否公开）的形状、
-- 公司故事的确认与改动后重新确认、品牌语气（一个租户一份、预设与词表的形状）、跨租户隔离。
-- 任何一条不满足都以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据 ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-vn','Lamp VN Co., Ltd.','越南灯具厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-my','Kettle MY Sdn Bhd','马来西亚水壶厂','MY','small_appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','A 老板'),
 ('aaaaaaaa-1111-0000-0000-000000000002','admin@lamp.example','A 管理员'),
 ('bbbbbbbb-1111-0000-0000-000000000001','boss@kettle.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000002','ADMIN'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000001','OWNER');
INSERT INTO company_profile (tenant_id, contacts) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002','{"phone":{"value":"+60123456789","public":false}}');
INSERT INTO brand_voice (tenant_id, preset) VALUES ('bbbbbbbb-0000-0000-0000-000000000002','FRIENDLY');
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';

-- ---------- 1. 公司档案的形状 ----------
INSERT INTO company_profile (tenant_id, business_models, legal_names, short_names, registered_address, factory_address, trade_terms, contacts) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','{OEM,ODM}','{"en":"Lamp VN Co., Ltd.","vi":"Công ty TNHH Lamp VN","zh-CN":"越南灯具有限公司"}','{"en":"Lamp VN"}',
  'Lot A1, Bac Ninh, Vietnam','Lot A1, Bac Ninh, Vietnam',
  '{"incoterms":["FOB","EXW"],"ports":["Hai Phong"],"payment_methods":["T/T"],"sample_policy":"7 天内寄样"}',
  '{"email":{"value":"sales@lamp.example","public":true},"whatsapp":{"value":"+84901234567","public":true},"wechat":{"value":"lampvn","public":false}}');
DO $$
DECLARE
  bad jsonb;
BEGIN
  BEGIN
    UPDATE company_profile SET legal_names = '{"xx":"Lamp"}' WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'legal name in unknown locale' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 贸易术语只认 Incoterms 2020
    UPDATE company_profile SET trade_terms = '{"incoterms":["FOB","C&F"]}' WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown incoterm accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 交期、起订量是事实，不放在贸易条款里
    UPDATE company_profile SET trade_terms = '{"lead_time_days":30}' WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown trade term key accepted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  FOREACH bad IN ARRAY ARRAY[
    '{"fax":{"value":"123","public":true}}',                 -- 不认识的项目
    '{"email":{"value":"sales@lamp.example"}}',              -- 没说公开与否
    '{"email":{"public":true}}',                             -- 没有值
    '{"email":"sales@lamp.example"}',                        -- 不是对象
    '{"email":{"value":"Sales@Lamp.example","public":true}}',-- 邮箱要小写
    '{"phone":{"value":"0901234567","public":true}}',        -- 电话要 E.164
    '{"wechat":{"value":"  ","public":true}}',               -- 空值
    '{"email":{"value":"a@b.co","public":true,"note":"x"}}'  -- 多余的键
  ]::jsonb[] LOOP
    BEGIN
      UPDATE company_profile SET contacts = bad WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
      RAISE EXCEPTION 'bad contacts accepted: %', bad USING ERRCODE='T0001';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  -- 只拿公开的那几项
  IF (SELECT string_agg(key, ',' ORDER BY key) FROM company_profile, jsonb_each(contacts)
      WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' AND (value ->> 'public')::boolean) <> 'email,whatsapp' THEN
    RAISE EXCEPTION 'public contacts not selectable' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1: 公司档案：各语言名称限定语言；贸易术语只认 Incoterms 2020、键限定；联系方式每项要有值和“是否公开”，电话 E.164、邮箱小写，项目限定';
END $$;

-- ---------- 2. 公司故事：本人确认，改动后要重新确认 ----------
DO $$ BEGIN
  BEGIN  -- 没有故事就确认
    UPDATE company_profile SET story_confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001', story_confirmed_at = now()
    WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'empty story confirmed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 替别人确认
    UPDATE company_profile SET story = '{"en":"Founded in 2008 in Bac Ninh."}',
           story_confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000002', story_confirmed_at = now()
    WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'story confirmed on behalf of someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE company_profile SET story = '{"en":"Founded in 2008 in Bac Ninh."}',
         story_confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001', story_confirmed_at = now()
  WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  BEGIN  -- 确认后改故事却不重新确认
    UPDATE company_profile SET story = '{"en":"The largest lamp maker in Vietnam."}' WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'confirmed story silently changed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- 改了并把确认清空（等待重新确认），可以
  UPDATE company_profile SET story = '{"en":"Founded in 2008; 3 production lines."}', story_confirmed_by = NULL, story_confirmed_at = NULL
  WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  RAISE NOTICE 'ok 2: 公司故事要有内容才能确认、只能由本人确认；确认后改动必须重新确认或清空确认';
END $$;
-- 没有登录用户的流程（模型起草）不能替人确认
RESET app.user_id;
DO $$ BEGIN
  BEGIN
    UPDATE company_profile SET story_confirmed_by = 'aaaaaaaa-1111-0000-0000-000000000001', story_confirmed_at = now()
    WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'model confirmed the story' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2b: 模型起草的公司故事不能由模型自己确认';
END $$;
SET app.user_id = 'aaaaaaaa-1111-0000-0000-000000000001';

-- ---------- 3. 品牌与品牌语气 ----------
INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256) VALUES
 ('a3510000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','IMAGE','UPLOADED','a/logo.png','image/png',100, repeat('1',64));
INSERT INTO brand (tenant_id, logo_asset_id, design_tokens) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a3510000-0000-0000-0000-000000000001','{"color":{"primary":"#0055aa"}}');
-- 标志的浅色、深色版本与网站图标是它的派生文件（B3-04）
INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, width, height, storage_key, mime_type, size_bytes) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','a3510000-0000-0000-0000-000000000001','LOGO_DARK','PNG',400,120,'a/logo-dark.png','image/png',10),
 ('aaaaaaaa-0000-0000-0000-000000000001','a3510000-0000-0000-0000-000000000001','FAVICON','ICO',32,32,'a/favicon.ico','image/x-icon',2);
INSERT INTO brand_voice (tenant_id, preset, banned_terms, required_terms, updated_by) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','TECHNICAL','{"en":["cheapest","No.1"]}','{"en":["LED"],"vi":["đèn LED"]}','aaaaaaaa-1111-0000-0000-000000000001');
DO $$ BEGIN
  BEGIN  -- 一个租户一份
    INSERT INTO brand_voice (tenant_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'second brand voice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE brand_voice SET preset = 'SARCASTIC' WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown preset' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE brand_voice SET banned_terms = '{"en":"cheapest"}' WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'term list not an array' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE brand_voice SET required_terms = '{"xx":["LED"]}' WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'term list in unknown locale' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE brand_voice SET banned_terms = '{"en":[""]}' WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'empty banned term' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE brand_voice SET guidance = '多用数据', updated_by = 'aaaaaaaa-1111-0000-0000-000000000002' WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'brand voice change attributed to someone else' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- 基线的 tone 取值照旧可用（已由 brand_voice 取代）
  UPDATE brand SET tone = 'TECHNICAL' WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  RAISE NOTICE 'ok 3: 品牌语气一个租户一份；预设受约束；禁用词、必用词按语言、是非空字符串的列表；修改人只能是本人；标志的深色版本与网站图标作为派生文件挂在标志上';
END $$;

-- ---------- 4. 跨租户 ----------
DO $$ BEGIN
  IF (SELECT count(*) FROM company_profile) <> 1 OR (SELECT count(*) FROM brand_voice) <> 1
     OR (SELECT count(*) FROM company_profile WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 0 THEN
    RAISE EXCEPTION 'cross-tenant read' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO brand_voice (tenant_id) VALUES ('bbbbbbbb-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'cross-tenant brand voice insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE company_profile SET contacts = '{}' WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant profile update' USING ERRCODE='T0001'; END IF;
  DELETE FROM brand_voice WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant brand voice delete' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 4: 租户 A 读不到、写不进、改删不了租户 B 的公司档案与品牌语气';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$ BEGIN
  IF (SELECT contacts -> 'phone' ->> 'value' FROM company_profile WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> '+60123456789'
     OR (SELECT preset FROM brand_voice WHERE tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002') <> 'FRIENDLY' THEN
    RAISE EXCEPTION 'tenant B data affected' USING ERRCODE='T0001'; END IF;
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
