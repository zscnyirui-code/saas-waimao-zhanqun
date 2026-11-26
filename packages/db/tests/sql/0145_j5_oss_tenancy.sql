-- =====================================================================
-- 0145_j5_oss_tenancy.sql 的断言：组件清单、开户编排的执行记录、租户与外部系统的映射
-- 任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','lamp-vn','Lamp VN Co., Ltd.','越南灯具厂','VN','lighting','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','kettle-my','Kettle MY Sdn Bhd','马来西亚电水壶厂','MY','appliance','1.0'),
 ('cccccccc-0000-0000-0000-000000000003','fan-sg','Fan SG Pte Ltd','新加坡风扇厂','SG','appliance','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@lamp.example','A 老板'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@kettle.example','B 老板'),
 ('eeeeeeee-1111-0000-0000-000000000009','ops@platform.example','平台同事');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
INSERT INTO staff_account (user_id, role) VALUES ('eeeeeeee-1111-0000-0000-000000000009','OPERATIONS');

INSERT INTO oss_component (key, name, capability, kind, status, phase, purpose, repo_url, license_spdx, license_class, stars, stars_checked_on,
                           tenant_model, decision_reason, version, version_released_at, image_digest, pinned_at, stateful, max_data_level, owner, exit_plan) VALUES
 ('logto', 'Logto', '登录与组织', 'SYSTEM', 'ADOPTED', 'R1', '登录、验证码、两步验证、组织与成员邀请', 'https://github.com/logto-io/logto', 'MPL-2.0', 'PERMISSIVE', 10000, '2026-11-25',
  '组织对应租户', '许可、租户、活跃三关都过', '1.30.0', now() - interval '30 days', 'sha256:' || repeat('a', 64), now(), true, 'PERSONAL', '第 1 线', '退回 builtin 认证实现'),
 ('lago', 'Lago', '计量、价目、钱包、账单', 'SYSTEM', 'ADOPTED', 'R1', '计量与预付额度钱包', 'https://github.com/getlago/lago', 'AGPL-3.0-only', 'CONDITIONAL', NULL, NULL,
  '客户对应租户', 'AGPL：只经网络接口调用', '1.20.0', now() - interval '20 days', 'sha256:' || repeat('b', 64), now(), true, 'INTERNAL', '第 2 线', '退回自建账本');
INSERT INTO oss_component (key, name, capability, kind, status, phase, purpose, repo_url, license_spdx, license_class, decision_reason, version, version_released_at, pinned_at, stateful, max_data_level, owner, exit_plan) VALUES
 ('puck', 'Puck', '页面编辑器', 'LIBRARY', 'ADOPTED', 'R1', '作为库嵌入后台', 'https://github.com/puckeditor/puck', 'MIT', 'PERMISSIVE', 'MIT，嵌入无妨', '0.19.0', now() - interval '60 days', now(), false, 'INTERNAL', '第 9 线', '换别的编辑器要改组件定义');
INSERT INTO oss_component (key, name, capability, kind, status, phase, repo_url, license_spdx, license_class, decision_reason) VALUES
 ('dify', 'Dify', 'AI 工作流', 'SYSTEM', 'REJECTED', NULL, 'https://github.com/langgenius/dify', 'LicenseRef-Dify', 'FORBIDDEN', '许可写明未经授权不得运营多租户环境'),
 ('postiz', 'Postiz', '社媒直连', 'SYSTEM', 'CANDIDATE', 'R3', 'https://github.com/gitroomhq/postiz-app', 'AGPL-3.0-only', 'CONDITIONAL', NULL),
 ('oldchat', '已退出的旧系统', '收件箱', 'SYSTEM', 'RETIRED', 'R1', 'https://example.org/oldchat', 'MIT', 'PERMISSIVE', NULL);
RESET ROLE;

-- ---------- 1. 组件清单 ----------
SET ROLE app_platform;
DO $$ BEGIN
  BEGIN  -- J5-02：禁用许可的不能采用
    UPDATE oss_component SET status = 'ADOPTED', purpose = 'x', version = '1', version_released_at = now() - interval '30 days', pinned_at = now(),
           image_digest = 'sha256:' || repeat('c', 64), stateful = true, max_data_level = 'INTERNAL', owner = 'x', exit_plan = 'x'
     WHERE key = 'dify';
    RAISE EXCEPTION 'forbidden license adopted' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- J5-03：AGPL 不能当库嵌进来
    INSERT INTO oss_component (key, name, capability, kind, repo_url, license_spdx, license_class)
    VALUES ('agpl-lib', 'AGPL 库', '某能力', 'LIBRARY', 'https://example.org/agpl-lib', 'AGPL-3.0-only', 'CONDITIONAL');
    RAISE EXCEPTION 'copyleft library allowed' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1a: 许可禁用的组件不能采用；AGPL、GPL 只能作为独立系统，不能当库嵌入';

  BEGIN  -- J5-05：采用的自托管系统必须按镜像摘要锁定
    UPDATE oss_component SET image_digest = NULL WHERE key = 'logto';
    RAISE EXCEPTION 'adopted system without digest' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE oss_component SET image_digest = 'sha256:abc' WHERE key = 'logto';
    RAISE EXCEPTION 'malformed digest' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- J5-01：采用的组件，负责人、退出方案等都要填
    UPDATE oss_component SET exit_plan = NULL WHERE key = 'logto';
    RAISE EXCEPTION 'adopted without exit plan' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE oss_component SET owner = NULL WHERE key = 'puck';
    RAISE EXCEPTION 'adopted without owner' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1b: 采用的自托管系统按镜像摘要锁定；用途、版本、负责人、退出方案等都要填齐';

  BEGIN  -- J5-05：版本发布不满 14 天不能锁定
    UPDATE oss_component SET version = '1.31.0', version_released_at = now() - interval '13 days', pinned_at = now() WHERE key = 'logto';
    RAISE EXCEPTION 'version younger than 14 days pinned' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE oss_component SET version = '1.31.0', version_released_at = now() - interval '14 days', pinned_at = now() WHERE key = 'logto';
  RAISE NOTICE 'ok 1c: 发布不满 14 天的版本锁定不了，满 14 天的可以';

  BEGIN  -- J5-12：改过源码要写明补丁在哪
    UPDATE oss_component SET is_patched = true WHERE key = 'lago';
    RAISE EXCEPTION 'patched without repo' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE oss_component SET is_patched = true, patch_repo_url = 'https://github.com/example/lago-patches' WHERE key = 'lago';
  BEGIN  -- J5-15：不用也要写原因
    INSERT INTO oss_component (key, name, capability, kind, status, repo_url, license_spdx, license_class)
    VALUES ('n8n', 'n8n', 'AI 工作流', 'SYSTEM', 'REJECTED', 'https://github.com/n8n-io/n8n', 'LicenseRef-SUL', 'FORBIDDEN');
    RAISE EXCEPTION 'rejected without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 复查要有结论
    UPDATE oss_component SET last_reviewed_at = now() WHERE key = 'logto';
    RAISE EXCEPTION 'review without note' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE oss_component SET last_reviewed_at = now(), review_note = '维护活跃，许可未变，没有未修的通告' WHERE key = 'logto';
  RAISE NOTICE 'ok 1d: 改过源码要写补丁仓库；不用的组件要写原因；季度复查要写结论';
END $$;

DO $$
DECLARE v text;
BEGIN
  FOREACH v IN ARRAY ARRAY['Logto', 'logto_x', '-logto', 'logto-'] LOOP
    BEGIN
      INSERT INTO oss_component (key, name, capability, kind, repo_url, license_spdx, license_class) VALUES (v, 'x', 'x', 'SYSTEM', 'https://e.org/x', 'MIT', 'PERMISSIVE');
      RAISE EXCEPTION 'component key % allowed', v USING ERRCODE='T0001';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  BEGIN
    INSERT INTO oss_component (key, name, capability, kind, repo_url, license_spdx, license_class) VALUES ('logto', 'x', 'x', 'SYSTEM', 'https://e.org/x', 'MIT', 'PERMISSIVE');
    RAISE EXCEPTION 'duplicate component key' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  FOREACH v IN ARRAY ARRAY['kind', 'status', 'license_class', 'max_data_level', 'phase'] LOOP
    BEGIN
      EXECUTE format('UPDATE oss_component SET %I = %L WHERE key = %L', v, 'UNKNOWN', 'postiz');
      RAISE EXCEPTION 'oss_component.% accepts UNKNOWN', v USING ERRCODE='T0001';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  BEGIN
    UPDATE oss_component SET repo_url = 'http://insecure.example/x' WHERE key = 'postiz';
    RAISE EXCEPTION 'plain http repo url' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 1e: 组件键唯一且格式受约束；种类、状态、许可分类、数据级别、分期的取值受约束';
END $$;
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    PERFORM count(*) FROM oss_component;
    RAISE EXCEPTION 'tenant reads oss_component' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO oss_component (key, name, capability, kind, repo_url, license_spdx, license_class) VALUES ('evil', 'x', 'x', 'SYSTEM', 'https://e.org/x', 'MIT', 'PERMISSIVE');
    RAISE EXCEPTION 'tenant writes oss_component' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 1f: 商户读不到、写不进组件清单';
END $$;
RESET ROLE;

-- ---------- 2. 开户编排的执行记录 ----------
SET ROLE app_platform;
-- 租户甲：在 Logto 开户（第 1 步）
INSERT INTO provision_run (id, tenant_id, request_id, action, system, idempotency_key) VALUES
 ('aaaaaaaa-7777-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000001','PROVISION','logto','provision:aaaaaaaa:logto');
DO $$
DECLARE r record;
BEGIN
  BEGIN  -- 不能一建就是成功
    INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key, status, started_at, finished_at, attempts)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000009','PROVISION','lago','provision:aaaaaaaa:lago:x','SUCCEEDED', now(), now(), 1);
    RAISE EXCEPTION 'run inserted as succeeded' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 库不是独立系统，没有租户数据可编排
    INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000001','PROVISION','puck','provision:aaaaaaaa:puck');
    RAISE EXCEPTION 'library provisioned' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 还没采用的系统不能开户
    INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000001','PROVISION','postiz','provision:aaaaaaaa:postiz');
    RAISE EXCEPTION 'candidate provisioned' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 已退出的系统不能再开户……
    INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000001','PROVISION','oldchat','provision:aaaaaaaa:oldchat');
    RAISE EXCEPTION 'retired system provisioned' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 删除和停用要写原因
    INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000002','DELETE','oldchat','delete:aaaaaaaa:oldchat');
    RAISE EXCEPTION 'delete without reason' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- ……但那里还有租户数据时，删除照样要做
  INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key, reason)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000002','DELETE','oldchat','delete:aaaaaaaa:oldchat','旧系统退出，清掉残留数据');
  BEGIN
    INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000003','PROVISION','nosuch','provision:aaaaaaaa:nosuch');
    RAISE EXCEPTION 'unknown system provisioned' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception OR foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000003','MIGRATE','logto','migrate:aaaaaaaa:logto');
    RAISE EXCEPTION 'unknown action' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE NOTICE 'ok 2a: 编排步骤只能从“待执行”建起；库和没采用的系统不能开户；已退出的系统照样能删；删除要写原因；动作取值受约束';

  -- 执行、失败、重试、成功：次数和时间由数据库盖
  UPDATE provision_run SET status = 'RUNNING', attempts = 99 WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
  SELECT * INTO r FROM provision_run WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
  IF r.attempts <> 1 OR r.started_at IS NULL OR r.finished_at IS NOT NULL THEN
    RAISE EXCEPTION 'running shape wrong: attempts %', r.attempts USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE provision_run SET status = 'FAILED' WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
    RAISE EXCEPTION 'failed without error' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE provision_run SET status = 'FAILED', last_error = 'logto: 503' WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
  SELECT * INTO r FROM provision_run WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
  IF r.finished_at IS NULL THEN RAISE EXCEPTION 'failed without finished_at' USING ERRCODE='T0001'; END IF;
  UPDATE provision_run SET status = 'RUNNING' WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
  SELECT * INTO r FROM provision_run WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
  IF r.attempts <> 2 OR r.finished_at IS NOT NULL THEN RAISE EXCEPTION 'retry shape wrong: attempts %', r.attempts USING ERRCODE='T0001'; END IF;
  UPDATE provision_run SET status = 'SUCCEEDED', external_ref = 'org_A', finished_at = '2000-01-01' WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
  SELECT * INTO r FROM provision_run WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
  IF r.finished_at < now() - interval '1 minute' OR r.attempts <> 2 THEN RAISE EXCEPTION 'succeeded shape wrong' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 2b: 待执行 → 执行中 → 失败（要写原因）→ 重试 → 成功；尝试次数和时间由数据库盖，应用改不了';

  BEGIN  -- 成功的一步是凭证
    UPDATE provision_run SET external_ref = 'org_X' WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
    RAISE EXCEPTION 'succeeded run changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE provision_run SET status = 'RUNNING' WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
    RAISE EXCEPTION 'succeeded run rerun' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 没执行就成功
    UPDATE provision_run SET status = 'SUCCEEDED' WHERE system = 'oldchat';
    RAISE EXCEPTION 'pending run jumped to succeeded' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 动作、系统、幂等键、原因不可改
    UPDATE provision_run SET reason = '改个说法' WHERE system = 'oldchat';
    RAISE EXCEPTION 'run identity changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 2c: 成功的步骤不可改、不能重跑；没执行不能直接成功；步骤的动作、系统、幂等键、原因不可改';

  BEGIN  -- 重放同一个请求：同一个幂等键落不进第二行
    INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000005','PROVISION','logto','provision:aaaaaaaa:logto');
    RAISE EXCEPTION 'same idempotency key twice' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 一次编排里每个系统一步
    INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000001','PROVISION','logto','provision:aaaaaaaa:logto:again');
    RAISE EXCEPTION 'two steps for one system in one request' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 同一次编排只属于一个租户……
    INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','aaaaaaaa-8888-0000-0000-000000000001','PROVISION','lago','provision:bbbbbbbb:lago:x');
    RAISE EXCEPTION 'request id shared across tenants' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- ……一个动作
    INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000001','EXPORT','lago','export:aaaaaaaa:lago:x');
    RAISE EXCEPTION 'request id shared across actions' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 平台也删不掉执行记录
    DELETE FROM provision_run WHERE id = 'aaaaaaaa-7777-0000-0000-000000000001';
    RAISE EXCEPTION 'platform deleted provision_run' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 2d: 同一个幂等键只对应一步（重放无效）；一次编排里每个系统一步，且只属于一个租户、一个动作；平台也删不掉执行记录';
END $$;

-- 后面要用的几步：甲在 Logto 的停用、恢复、删除、对账，乙在 Logto、Lago 的开户
INSERT INTO provision_run (id, tenant_id, request_id, action, system, idempotency_key, reason) VALUES
 ('aaaaaaaa-7777-0000-0000-000000000011','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000011','SUSPEND','logto','suspend:aaaaaaaa:logto:1','违规冻结'),
 ('aaaaaaaa-7777-0000-0000-000000000012','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000012','RESUME','logto','resume:aaaaaaaa:logto:1',NULL),
 ('aaaaaaaa-7777-0000-0000-000000000013','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000013','RECONCILE','logto','reconcile:aaaaaaaa:logto:1',NULL),
 ('aaaaaaaa-7777-0000-0000-000000000014','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000014','DELETE','logto','delete:aaaaaaaa:logto:1','所有者删除租户'),
 ('aaaaaaaa-7777-0000-0000-000000000015','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000015','PROVISION','logto','provision:aaaaaaaa:logto:2',NULL),
 ('aaaaaaaa-7777-0000-0000-000000000016','aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000016','PROVISION','lago','provision:aaaaaaaa:lago',NULL),
 ('bbbbbbbb-7777-0000-0000-000000000021','bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-8888-0000-0000-000000000021','PROVISION','logto','provision:bbbbbbbb:logto',NULL),
 ('cccccccc-7777-0000-0000-000000000031','cccccccc-0000-0000-0000-000000000003','cccccccc-8888-0000-0000-000000000031','PROVISION','logto','provision:cccccccc:logto',NULL);
UPDATE provision_run SET status = 'RUNNING' WHERE id IN ('aaaaaaaa-7777-0000-0000-000000000011','aaaaaaaa-7777-0000-0000-000000000012','aaaaaaaa-7777-0000-0000-000000000013',
  'aaaaaaaa-7777-0000-0000-000000000014','aaaaaaaa-7777-0000-0000-000000000015','bbbbbbbb-7777-0000-0000-000000000021','cccccccc-7777-0000-0000-000000000031');
UPDATE provision_run SET status = 'SUCCEEDED' WHERE id IN ('aaaaaaaa-7777-0000-0000-000000000011','aaaaaaaa-7777-0000-0000-000000000012','aaaaaaaa-7777-0000-0000-000000000013',
  'aaaaaaaa-7777-0000-0000-000000000014','aaaaaaaa-7777-0000-0000-000000000015','bbbbbbbb-7777-0000-0000-000000000021','cccccccc-7777-0000-0000-000000000031');
RESET ROLE;

-- ---------- 3. 租户与外部系统的映射 ----------
SET ROLE app_platform;
DO $$
DECLARE r record;
BEGIN
  BEGIN  -- 没成功的开户撑不起一条映射（甲在 Lago 的那一步还是待执行）
    INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, last_run_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','lago','CUSTOMER','cus_A','aaaaaaaa-7777-0000-0000-000000000016');
    RAISE EXCEPTION 'map backed by pending run' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 别的系统的执行记录不算
    INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, last_run_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','lago','CUSTOMER','cus_A','aaaaaaaa-7777-0000-0000-000000000001');
    RAISE EXCEPTION 'map backed by run of another system' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 别的动作的执行记录不算
    INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, last_run_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','logto','ORGANIZATION','org_A','aaaaaaaa-7777-0000-0000-000000000013');
    RAISE EXCEPTION 'map backed by reconcile run' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 只能以“在用”建起
    INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, last_run_id, status, suspended_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','logto','ORGANIZATION','org_A','aaaaaaaa-7777-0000-0000-000000000001','SUSPENDED', now());
    RAISE EXCEPTION 'map inserted as suspended' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 跨租户：拿甲的执行记录给乙建映射
    INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, last_run_id)
    VALUES ('bbbbbbbb-0000-0000-0000-000000000002','logto','ORGANIZATION','org_B','aaaaaaaa-7777-0000-0000-000000000001');
    RAISE EXCEPTION 'cross-tenant run reference' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception OR foreign_key_violation THEN NULL;
  END;
  INSERT INTO ext_tenant_map (id, tenant_id, system, object_kind, external_id, last_run_id, provisioned_at)
  VALUES ('aaaaaaaa-9999-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','logto','ORGANIZATION','org_A','aaaaaaaa-7777-0000-0000-000000000001','2000-01-01');
  SELECT * INTO r FROM ext_tenant_map WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  IF r.provisioned_at < now() - interval '1 minute' OR r.status <> 'ACTIVE' THEN RAISE EXCEPTION 'provisioned_at not stamped' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3a: 映射要有同一租户、同一系统一次成功的开户支撑，只能以“在用”建起，开户时间由数据库盖；挂不上别的租户的执行记录';

  INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, last_run_id)
  VALUES ('bbbbbbbb-0000-0000-0000-000000000002','logto','ORGANIZATION','org_B','bbbbbbbb-7777-0000-0000-000000000021');
  BEGIN  -- 外部的一个对象只能属于一个租户
    INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, last_run_id)
    VALUES ('cccccccc-0000-0000-0000-000000000003','logto','ORGANIZATION','org_A','cccccccc-7777-0000-0000-000000000031');
    RAISE EXCEPTION 'external object mapped to two tenants' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 一个租户在一个系统里每类对象只有一个在用的
    INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, last_run_id)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','logto','ORGANIZATION','org_A2','aaaaaaaa-7777-0000-0000-000000000015');
    RAISE EXCEPTION 'two active organizations for one tenant' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, last_run_id)
    VALUES ('cccccccc-0000-0000-0000-000000000003','logto','GROUP','grp_C','cccccccc-7777-0000-0000-000000000031');
    RAISE EXCEPTION 'unknown object kind' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 外部编号不可改
    UPDATE ext_tenant_map SET external_id = 'org_A_new' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'external id changed' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN  -- 指向的编排步骤必须是同一系统的
    UPDATE ext_tenant_map SET last_run_id = 'aaaaaaaa-7777-0000-0000-000000000016' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'map points at a run of another system' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3b: 外部的一个对象只能挂在一个租户名下；一个租户在一个系统里每类对象只有一个在用的；外部编号不可改；只能指向同一系统的编排步骤';

  -- 停用、恢复：各要一次成功的停用、恢复
  BEGIN
    UPDATE ext_tenant_map SET status = 'SUSPENDED' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'suspended without a suspend run' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE ext_tenant_map SET status = 'SUSPENDED', last_run_id = 'aaaaaaaa-7777-0000-0000-000000000011' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  SELECT * INTO r FROM ext_tenant_map WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  IF r.suspended_at IS NULL THEN RAISE EXCEPTION 'suspended_at not stamped' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE ext_tenant_map SET status = 'ACTIVE', last_run_id = 'aaaaaaaa-7777-0000-0000-000000000015' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'resumed by a provision run' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE ext_tenant_map SET status = 'ACTIVE', last_run_id = 'aaaaaaaa-7777-0000-0000-000000000012' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  SELECT * INTO r FROM ext_tenant_map WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  IF r.suspended_at IS NOT NULL THEN RAISE EXCEPTION 'suspended_at not cleared' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 3c: 停用要有一次成功的停用、恢复要有一次成功的恢复；停用时间由数据库盖、恢复时清掉';

  -- 对账：只能由一次成功的对账写，时间由数据库盖
  BEGIN
    UPDATE ext_tenant_map SET reconcile_result = 'MATCH', reconciled_at = now() WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'reconciled without a reconcile run' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE ext_tenant_map SET reconcile_result = 'MATCH', reconciled_at = '2000-01-01', last_run_id = 'aaaaaaaa-7777-0000-0000-000000000013'
   WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  SELECT * INTO r FROM ext_tenant_map WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  IF r.reconciled_at < now() - interval '1 minute' THEN RAISE EXCEPTION 'reconciled_at not stamped' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE ext_tenant_map SET reconcile_result = NULL, reconciled_at = NULL WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'reconcile result erased' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    UPDATE ext_tenant_map SET reconcile_result = 'MAYBE', reconciled_at = now() WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown reconcile result' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation OR raise_exception THEN NULL;
  END;
  RAISE NOTICE 'ok 3d: 对账结论只能由一次成功的对账写，时间由数据库盖，写了不能抹掉';

  -- 删除：要一次成功的删除；删完是凭证，不能再动；同一系统可以另建新的映射
  BEGIN
    UPDATE ext_tenant_map SET status = 'DELETED', last_run_id = 'aaaaaaaa-7777-0000-0000-000000000011' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'deleted by a suspend run' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  UPDATE ext_tenant_map SET status = 'DELETED', last_run_id = 'aaaaaaaa-7777-0000-0000-000000000014' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  SELECT * INTO r FROM ext_tenant_map WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
  IF r.deleted_at IS NULL THEN RAISE EXCEPTION 'deleted_at not stamped' USING ERRCODE='T0001'; END IF;
  BEGIN
    UPDATE ext_tenant_map SET status = 'ACTIVE', last_run_id = 'aaaaaaaa-7777-0000-0000-000000000012' WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'deleted map revived' USING ERRCODE='T0001';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  BEGIN
    DELETE FROM ext_tenant_map WHERE id = 'aaaaaaaa-9999-0000-0000-000000000001';
    RAISE EXCEPTION 'platform deleted ext_tenant_map' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  INSERT INTO ext_tenant_map (tenant_id, system, object_kind, external_id, last_run_id)
  VALUES ('aaaaaaaa-0000-0000-0000-000000000001','logto','ORGANIZATION','org_A2','aaaaaaaa-7777-0000-0000-000000000015');
  RAISE NOTICE 'ok 3e: 删除要有一次成功的删除；删完的映射是凭证，不能复活、平台也删不掉；之后可以另建新的映射';

  -- 外部数据没删干净（还有映射、执行记录）时，租户删不掉
  BEGIN
    DELETE FROM tenant WHERE id = 'cccccccc-0000-0000-0000-000000000003';
    RAISE EXCEPTION 'tenant deleted while provision records exist' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM pg_constraint
             WHERE contype = 'f' AND confrelid = 'tenant'::regclass AND conrelid IN ('ext_tenant_map'::regclass, 'provision_run'::regclass)
               AND confdeltype NOT IN ('a', 'r')) THEN
    RAISE EXCEPTION 'ext_tenant_map or provision_run cascades from tenant' USING ERRCODE='T0001';
  END IF;
  RAISE NOTICE 'ok 3f: 映射和执行记录不随租户级联删除：还有记录时租户删不掉';
END $$;
RESET ROLE;

-- 商户角色：映射与执行记录一概碰不到
SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';
DO $$ BEGIN
  BEGIN
    PERFORM count(*) FROM ext_tenant_map;
    RAISE EXCEPTION 'tenant reads ext_tenant_map' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM count(*) FROM provision_run;
    RAISE EXCEPTION 'tenant reads provision_run' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO provision_run (tenant_id, request_id, action, system, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-8888-0000-0000-000000000077','EXPORT','logto','export:aaaaaaaa:logto');
    RAISE EXCEPTION 'tenant writes provision_run' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE ext_tenant_map SET status = 'SUSPENDED';
    RAISE EXCEPTION 'tenant updates ext_tenant_map' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 4a: 商户读不到、写不进映射与执行记录';
END $$;
RESET ROLE;

-- 平台角色能跨租户看全部，用来对账与运营
SET ROLE app_platform;
DO $$ BEGIN
  IF (SELECT count(DISTINCT tenant_id) FROM ext_tenant_map) <> 2 OR (SELECT count(DISTINCT tenant_id) FROM provision_run) <> 3 THEN
    RAISE EXCEPTION 'platform cross-tenant view wrong' USING ERRCODE='T0001';
  END IF;
  RAISE NOTICE 'ok 4b: 平台角色能跨租户读映射与执行记录';
END $$;
RESET ROLE;

DO $$ BEGIN
  IF (SELECT count(*) FROM table_registry
      WHERE (table_name, kind, module, append_only, public_read) IN
            (('oss_component', 'PLATFORM', 'J5', false, false), ('provision_run', 'TENANT', 'J5', false, false), ('ext_tenant_map', 'TENANT', 'J5', false, false))) <> 3 THEN
    RAISE EXCEPTION 'registry rows wrong' USING ERRCODE='T0001';
  END IF;
  RAISE NOTICE 'ok 5: 三张表都登记在 J5 名下，买家端没有任何权限';
END $$;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
