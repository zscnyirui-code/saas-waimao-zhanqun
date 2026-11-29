-- =====================================================================
-- 0945_platform_tables_and_fks.sql 的断言：
--   1. restricted_destination（0945，R-140）登记、预置四国与读写权限；
--   2. platform_site（0946，R-141）登记、单行 singleton 主键与读写权限；
--   3. 0950_cross_domain_fks.sql 跨域组合外键防跨租户引用及渠道一致约束（R-051）。
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 1. restricted_destination（0945，R-140） ----------
SET ROLE app_platform;
DO $$
DECLARE
  reg_count int;
  seed_count int;
BEGIN
  SELECT count(*) INTO reg_count
  FROM table_registry
  WHERE table_name = 'restricted_destination' AND kind = 'PLATFORM' AND module = 'I2';
  IF reg_count <> 1 THEN
    RAISE EXCEPTION 'restricted_destination not registered in table_registry as PLATFORM/I2' USING ERRCODE = 'T0001';
  END IF;

  SELECT count(*) INTO seed_count
  FROM restricted_destination
  WHERE country IN ('KP', 'IR', 'SY', 'CU') AND level = 'WARN';
  IF seed_count <> 4 THEN
    RAISE EXCEPTION 'restricted_destination missing default KP/IR/SY/CU WARN rows, got %', seed_count USING ERRCODE = 'T0001';
  END IF;

  INSERT INTO restricted_destination (country, level, basis) VALUES ('XX', 'WARN', '占位测试规则');
  UPDATE restricted_destination SET basis = '占位测试更新' WHERE country = 'XX';
  DELETE FROM restricted_destination WHERE country = 'XX';
  RAISE NOTICE 'ok 1a: restricted_destination 已按 PLATFORM/I2 登记、预置 KP/IR/SY/CU WARN 且 app_platform 可写';
END $$;
RESET ROLE;

SET ROLE app_user;
DO $$
DECLARE
  stmt text;
  n int;
BEGIN
  SELECT count(*) INTO n FROM restricted_destination WHERE country IN ('KP', 'IR', 'SY', 'CU') AND level = 'WARN';
  IF n <> 4 THEN
    RAISE EXCEPTION 'app_user cannot read restricted_destination' USING ERRCODE = 'T0001';
  END IF;
  FOREACH stmt IN ARRAY ARRAY[
    $q$INSERT INTO restricted_destination (country, level, basis) VALUES ('YY', 'WARN', 'unauthorized')$q$,
    $q$UPDATE restricted_destination SET basis = 'tampered' WHERE country = 'KP'$q$,
    $q$DELETE FROM restricted_destination WHERE country = 'KP'$q$
  ] LOOP
    BEGIN
      EXECUTE stmt;
      RAISE EXCEPTION 'app_user was allowed to mutate restricted_destination: %', stmt USING ERRCODE = 'T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 1b: restricted_destination 对 app_user 只读不可写';
END $$;
RESET ROLE;

-- ---------- 2. platform_site（0946，R-141） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001', 'lamp-vn', 'Lamp VN Co., Ltd.', '甲租户', 'VN', 'lighting', '1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002', 'kettle-my', 'Kettle MY Sdn Bhd', '乙租户', 'MY', 'appliance', '1.0');

DO $$
DECLARE
  reg_count int;
  existing_count int;
BEGIN
  SELECT count(*) INTO reg_count
  FROM table_registry
  WHERE table_name = 'platform_site' AND kind = 'PLATFORM' AND module = 'I7';
  IF reg_count <> 1 THEN
    RAISE EXCEPTION 'platform_site not registered in table_registry as PLATFORM/I7' USING ERRCODE = 'T0001';
  END IF;

  BEGIN
    INSERT INTO platform_site (singleton, tenant_id) VALUES (false, 'aaaaaaaa-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'platform_site accepted singleton = false' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  SELECT count(*) INTO existing_count FROM platform_site;
  IF existing_count = 0 THEN
    INSERT INTO platform_site (singleton, tenant_id) VALUES (true, 'aaaaaaaa-0000-0000-0000-000000000001');
  END IF;

  BEGIN
    INSERT INTO platform_site (singleton, tenant_id) VALUES (true, 'bbbbbbbb-0000-0000-0000-000000000002');
    RAISE EXCEPTION 'platform_site accepted more than one row' USING ERRCODE = 'T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2a: platform_site 已按 PLATFORM/I7 登记，singleton 主键拒绝 false 且最多一行';
END $$;
RESET ROLE;

SET ROLE app_user;
DO $$
DECLARE
  stmt text;
  n int;
BEGIN
  SELECT count(*) INTO n FROM platform_site;
  IF n <> 1 THEN
    RAISE EXCEPTION 'app_user cannot read platform_site, got %', n USING ERRCODE = 'T0001';
  END IF;
  FOREACH stmt IN ARRAY ARRAY[
    $q$INSERT INTO platform_site (singleton, tenant_id) VALUES (true, 'bbbbbbbb-0000-0000-0000-000000000002')$q$,
    $q$UPDATE platform_site SET tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002'$q$,
    $q$DELETE FROM platform_site$q$
  ] LOOP
    BEGIN
      EXECUTE stmt;
      RAISE EXCEPTION 'app_user was allowed to mutate platform_site: %', stmt USING ERRCODE = 'T0001';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  RAISE NOTICE 'ok 2b: platform_site 对 app_user 只读不可写';
END $$;
RESET ROLE;

-- ---------- 3. 0950 跨域组合外键防跨租户引用及渠道一致性 ----------
SET ROLE app_platform;
-- 以平台程序（系统员工账号，固定编号，0960）造数：运营台写入的审计要员工与理由（R-047），清理日期只许平台程序写（R-056）
SELECT set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', false),
       set_config('app.access_reason', 'system:frz04.seed:fk-0945', false);
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001', 'boss-a@lamp.example', '甲老板'),
 ('bbbbbbbb-1111-0000-0000-000000000002', 'boss-b@kettle.example', '乙老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-1111-0000-0000-000000000001', 'OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002', 'bbbbbbbb-1111-0000-0000-000000000002', 'OWNER');

-- 供 feedback、notification_action、quote、social_post、conversation、ops_queue_item 测试使用的父表数据
INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region) VALUES
 ('cccccccc-0000-0000-0000-000000000001', 'deepseek-fk-sg', 'deepseek', 'deepseek-v4', 'https://api.deepseek.example', 'VENDOR', 'SG');
INSERT INTO model_call (id, tenant_id, endpoint_id, task_key, data_level, prompt_version, status, idempotency_key, initiator_kind) VALUES
 ('bbbbbbbb-1818-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', 'cccccccc-0000-0000-0000-000000000001',
  'site.patch', 'PUBLIC', 'site.patch@1', 'OK', 'mc-b-fk-1', 'SYSTEM');

INSERT INTO notification (id, tenant_id, user_id, template_key, payload, dedupe_key, event_type) VALUES
 ('aaaaaaaa-a700-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-1111-0000-0000-000000000001',
  'inquiry.received', '{}', 'fk-evt-1', 'inquiry.received');

INSERT INTO social_connection (id, tenant_id, provider, external_team_id) VALUES
 ('aaaaaaaa-f110-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'BUNDLE_SOCIAL', 'team-fk-a'),
 ('bbbbbbbb-f110-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002', 'BUNDLE_SOCIAL', 'team-fk-b');
INSERT INTO social_account (id, tenant_id, connection_id, provider, platform, external_account_id) VALUES
 ('aaaaaaaa-f120-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-f110-0000-0000-000000000001', 'BUNDLE_SOCIAL', 'FACEBOOK', 'fb-fk-a'),
 ('bbbbbbbb-f120-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002', 'bbbbbbbb-f110-0000-0000-000000000001', 'BUNDLE_SOCIAL', 'FACEBOOK', 'fb-fk-b');
UPDATE social_account SET status = 'ACTIVE';
INSERT INTO content_plan (id, tenant_id, week_start) VALUES
 ('aaaaaaaa-f600-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '2026-11-30'),
 ('bbbbbbbb-f600-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002', '2026-11-30');
INSERT INTO social_post (id, tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at) VALUES
 ('bbbbbbbb-f700-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002', 'bbbbbbbb-f600-0000-0000-000000000001',
  'bbbbbbbb-f120-0000-0000-000000000001', 'FACEBOOK', 'TEXT_ONLY', 'en', now() + interval '1 day');

INSERT INTO inquiry (id, tenant_id, channel, message) VALUES
 ('bbbbbbbb-d100-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002', 'WEB_FORM', 'Need kettles');
INSERT INTO contact (id, tenant_id, name, email) VALUES
 ('bbbbbbbb-c000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002', 'Buyer B', 'buyer-b@example.com');

-- 升 T1 之前先有一件已通过的企业验证（0130 的 tenant_trust_requires_kyb）；由平台程序直接登记为已通过
INSERT INTO kyb_case (id, tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address,
                      submitted_at, decided_at, approved_at) VALUES
 ('bbbbbbbb-4400-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002', 'APPROVED', 'MY', '202401234567', 'Kettle MY Sdn Bhd',
  'Lim Ah Kow', '1 Jalan Ampang, Kuala Lumpur', now(), now(), now());
UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = 'bbbbbbbb-0000-0000-0000-000000000002';
-- 签社媒常设授权前要接受当前版本的社媒自动化授权书（R-066）：先建这一版
INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance) VALUES
 ('SOCIAL_AUTOMATION', '2026-11', now() - interval '1 day', true);
INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000002', 'SOCIAL_AUTOMATION', '2026-11', 'bbbbbbbb-1111-0000-0000-000000000002');
INSERT INTO autopilot_grant (id, tenant_id, action, scope_key, valid_until, signed_by) VALUES
 ('bbbbbbbb-6600-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002', 'social.post', 'FACEBOOK',
  now() + interval '30 days', 'bbbbbbbb-1111-0000-0000-000000000002');

INSERT INTO channel_account (id, tenant_id, channel, label, address, hub_inbox_id) VALUES
 ('aaaaaaaa-ca00-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'TELEGRAM', 'TG Bot', 'test_lamp_bot', 'inbox-tg-fk');

INSERT INTO ticket (id, tenant_id, category, subject, source, opened_by) VALUES
 ('bbbbbbbb-1717-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002', 'GENERAL', 'B 工单', 'ADMIN', 'bbbbbbbb-1111-0000-0000-000000000002');

DO $$ BEGIN
  -- 3a. feedback (tenant_id, model_call_id) 跨租户被拒
  BEGIN
    INSERT INTO feedback (tenant_id, user_id, task_key, model_call_id, reason)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-1111-0000-0000-000000000001',
            'site.patch', 'bbbbbbbb-1818-0000-0000-000000000002', 'INACCURATE');
    RAISE EXCEPTION 'feedback referenced another tenant model_call' USING ERRCODE = 'T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3a: feedback (tenant_id, model_call_id) 拒绝跨租户引用';

  -- 3b. notification_action (tenant_id, post_id) 跨租户与不存在帖子被拒
  -- 拒绝可能来自组合外键（23503），也可能先被 0965 的一键操作守卫拦下（42501、23514、P0001）；都要核对没有写进去
  BEGIN
    INSERT INTO notification_action (tenant_id, notification_id, action, post_id, token_hash)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-a700-0000-0000-000000000001',
            'POST_CANCEL', 'bbbbbbbb-f700-0000-0000-000000000001', sha256('fk-cross-post'::bytea));
    RAISE EXCEPTION 'notification_action referenced another tenant social_post' USING ERRCODE = 'T0001';
  EXCEPTION WHEN foreign_key_violation OR insufficient_privilege OR check_violation OR raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO notification_action (tenant_id, notification_id, action, post_id, token_hash)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-a700-0000-0000-000000000001',
            'POST_CANCEL', '00000000-0000-4000-8000-000000009999', sha256('fk-missing-post'::bytea));
    RAISE EXCEPTION 'notification_action referenced nonexistent social_post' USING ERRCODE = 'T0001';
  EXCEPTION WHEN foreign_key_violation OR insufficient_privilege OR check_violation OR raise_exception THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM notification_action WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001'
                AND post_id IN ('bbbbbbbb-f700-0000-0000-000000000001', '00000000-0000-4000-8000-000000009999')) THEN
    RAISE EXCEPTION 'rejected notification_action rows were written anyway' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 3b: notification_action (tenant_id, post_id) 拒绝跨租户或不存在帖子引用';

  -- 3c. quote (tenant_id, inquiry_id) 与 quote (tenant_id, contact_id) 跨租户被拒
  BEGIN
    INSERT INTO quote (tenant_id, kind, currency, inquiry_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'QUOTE', 'USD', 'bbbbbbbb-d100-0000-0000-000000000001');
    RAISE EXCEPTION 'quote referenced another tenant inquiry' USING ERRCODE = 'T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO quote (tenant_id, kind, currency, contact_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'QUOTE', 'USD', 'bbbbbbbb-c000-0000-0000-000000000001');
    RAISE EXCEPTION 'quote referenced another tenant contact' USING ERRCODE = 'T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3c: quote (tenant_id, inquiry_id) 与 (tenant_id, contact_id) 拒绝跨租户引用';

  -- 3d. social_post (tenant_id, autopilot_grant_id) 跨租户被拒
  BEGIN
    INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at, autopilot_grant_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-f600-0000-0000-000000000001', 'aaaaaaaa-f120-0000-0000-000000000001',
            'FACEBOOK', 'TEXT_ONLY', 'en', now() + interval '1 day', 'bbbbbbbb-6600-0000-0000-000000000001');
    RAISE EXCEPTION 'social_post referenced another tenant autopilot_grant' USING ERRCODE = 'T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3d: social_post (tenant_id, autopilot_grant_id) 拒绝跨租户引用';

  -- 3e. conversation (tenant_id, channel_account_id, channel) 渠道不一致被三列外键拒绝（R-051）
  BEGIN
    INSERT INTO conversation (tenant_id, channel, channel_account_id, pii_purge_after)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'WHATSAPP', 'aaaaaaaa-ca00-0000-0000-000000000001', current_date + 90);
    RAISE EXCEPTION 'WHATSAPP conversation attached to TELEGRAM channel_account' USING ERRCODE = 'T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 3e: conversation (tenant_id, channel_account_id, channel) 三列外键拒绝渠道不一致（R-051）';

  -- 3f. ops_queue_item (tenant_id, kyb_case_id) 与 (tenant_id, ticket_id) 跨租户被拒
  -- 拒绝可能来自组合外键（23503），也可能先被 0965 的工单类别核对拦下（42501、23514、P0001）；都要核对没有写进去
  BEGIN
    INSERT INTO ops_queue_item (queue, tenant_id, kyb_case_id, title)
    VALUES ('KYB_EXCEPTION', 'aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-4400-0000-0000-000000000001', '跨租户 KYB 队列');
    RAISE EXCEPTION 'ops_queue_item referenced another tenant kyb_case' USING ERRCODE = 'T0001';
  EXCEPTION WHEN foreign_key_violation OR insufficient_privilege OR check_violation OR raise_exception THEN NULL;
  END;
  BEGIN
    INSERT INTO ops_queue_item (queue, tenant_id, ticket_id, title)
    VALUES ('TICKET', 'aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-1717-0000-0000-000000000001', '跨租户工单队列');
    RAISE EXCEPTION 'ops_queue_item referenced another tenant ticket' USING ERRCODE = 'T0001';
  EXCEPTION WHEN foreign_key_violation OR insufficient_privilege OR check_violation OR raise_exception THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM ops_queue_item WHERE tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001'
                AND (kyb_case_id = 'bbbbbbbb-4400-0000-0000-000000000001' OR ticket_id = 'bbbbbbbb-1717-0000-0000-000000000001')) THEN
    RAISE EXCEPTION 'rejected ops_queue_item rows were written anyway' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 3f: ops_queue_item (tenant_id, kyb_case_id) 与 (tenant_id, ticket_id) 拒绝跨租户引用';
END $$;
SELECT set_config('app.staff_id', '', false), set_config('app.access_reason', '', false);
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
