-- =====================================================================
-- 0201_h2_workflow.sql 的断言：工作流的键放开成格式约束、运行与步骤的幂等、
-- 状态取值、人工等待点、跨租户读写。任何一条不满足都以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子数据（以平台角色写入） ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','pump-vn','Pump VN Co., Ltd.','越南水泵厂','VN','machinery','1.0'),
 ('bbbbbbbb-0000-0000-0000-000000000002','furniture-my','Furniture MY Sdn Bhd','马来西亚家具厂','MY','furniture','1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('aaaaaaaa-1111-0000-0000-000000000001','boss@pump.example','A 老板'),
 ('bbbbbbbb-1111-0000-0000-000000000002','boss@furniture.example','B 老板');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','OWNER'),
 ('bbbbbbbb-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','OWNER');
-- 租户 B 的一次运行、一步
INSERT INTO workflow_run (id, tenant_id, workflow_key, workflow_version, trigger_info, budget_micros, idempotency_key, external_run_id) VALUES
 ('b1000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','W5_INQUIRY','1','{}',1000000,'inquiry:1','run_ext_b1');
INSERT INTO workflow_step (id, tenant_id, run_id, step_key, kind) VALUES
 ('b2000000-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','b1000000-0000-0000-0000-000000000001','summarize','AI');
RESET ROLE;

SET ROLE app_user;
SET app.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SET app.user_id   = 'aaaaaaaa-1111-0000-0000-000000000001';

-- ---------- 1. 工作流的键：格式约束，清单由代码登记 ----------
INSERT INTO workflow_run (id, tenant_id, workflow_key, workflow_version, trigger_info, budget_micros, idempotency_key, priority_class) VALUES
 ('a1000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','W4_PUBLISH','1','{"by":"member"}',1000000,'publish:release-1','INTERACTIVE'),
 ('a1000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','W12_SOCIAL_PUBLISH','1','{}',1000000,'social:post-1','BATCH');
-- 基线里的旧键照样能写；不填调度类别
INSERT INTO workflow_run (id, tenant_id, workflow_key, workflow_version, trigger_info, budget_micros, idempotency_key) VALUES
 ('a1000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','W1_INTAKE','1','{}',1000000,'intake:file-1');
DO $$
DECLARE bad text;
BEGIN
  FOREACH bad IN ARRAY ARRAY['w4_publish', 'W4-PUBLISH', '4_PUBLISH', 'W4 PUBLISH', ''] LOOP
    BEGIN
      INSERT INTO workflow_run (tenant_id, workflow_key, workflow_version, trigger_info, budget_micros, idempotency_key)
      VALUES ('aaaaaaaa-0000-0000-0000-000000000001', bad, '1', '{}', 1000000, 'bad-key:' || bad);
      RAISE EXCEPTION 'workflow_key % accepted', bad USING ERRCODE='T0001';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  IF (SELECT priority_class FROM workflow_run WHERE id = 'a1000000-0000-0000-0000-000000000003') <> 'BATCH' THEN
    RAISE EXCEPTION 'default priority_class is not BATCH' USING ERRCODE='T0001'; END IF;
  RAISE NOTICE 'ok 1: 新的工作流键（W4_PUBLISH、W12_SOCIAL_PUBLISH）和旧键都能写；小写、连字符、数字开头、带空格、空串被拒绝；调度类别默认是批处理';
END $$;

-- ---------- 2. 运行：幂等、取值、金额 ----------
DO $$ BEGIN
  BEGIN  -- 同一个幂等键只会启动一次
    INSERT INTO workflow_run (tenant_id, workflow_key, workflow_version, trigger_info, budget_micros, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','W4_PUBLISH','1','{}',1000000,'publish:release-1');
    RAISE EXCEPTION 'workflow started twice with one idempotency key' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN  -- 幂等键必填：不填就防不住重复启动
    INSERT INTO workflow_run (tenant_id, workflow_key, workflow_version, trigger_info, budget_micros)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','W4_PUBLISH','1','{}',1000000);
    RAISE EXCEPTION 'workflow started without idempotency key' USING ERRCODE='T0001';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO workflow_run (tenant_id, workflow_key, workflow_version, trigger_info, budget_micros, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','W4_PUBLISH','1','{}',1000000,'');
    RAISE EXCEPTION 'workflow started with empty idempotency key' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO workflow_run (tenant_id, workflow_key, workflow_version, trigger_info, budget_micros, priority_class, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','W4_PUBLISH','1','{}',1000000,'URGENT','publish:release-9');
    RAISE EXCEPTION 'unknown priority_class' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE workflow_run SET status = 'PAUSED' WHERE id = 'a1000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown run status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE workflow_run SET cost_micros = -1 WHERE id = 'a1000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'negative run cost' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 引擎里的一次运行不能对应两个租户的记录
    UPDATE workflow_run SET external_run_id = 'run_ext_b1' WHERE id = 'a1000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'one engine run mapped to two tenants' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  UPDATE workflow_run SET status = 'WAITING_APPROVAL', external_run_id = 'run_ext_a1' WHERE id = 'a1000000-0000-0000-0000-000000000001';
  RAISE NOTICE 'ok 2: 幂等键必填，同一个键不能启动两次；调度类别、状态取值受约束；成本不能为负；引擎里的运行编号全局唯一';
END $$;

-- ---------- 3. 步骤：幂等键、重试、成本、补偿 ----------
INSERT INTO workflow_step (id, tenant_id, run_id, step_key, kind, status, attempt) VALUES
 ('a2000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000001','render','PROGRAM','FAILED',1),
 ('a2000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000001','render','PROGRAM','SUCCEEDED',2),
 ('a2000000-0000-0000-0000-000000000003','aaaaaaaa-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000001','confirm','HUMAN','RUNNING',1);
DO $$ BEGIN
  IF (SELECT count(DISTINCT idempotency_key) FROM workflow_step WHERE step_key = 'render') <> 1
     OR (SELECT idempotency_key FROM workflow_step WHERE id = 'a2000000-0000-0000-0000-000000000002') <> 'a1000000-0000-0000-0000-000000000001:render'
     OR (SELECT idempotency_key FROM workflow_step WHERE id = 'a2000000-0000-0000-0000-000000000003') <> 'a1000000-0000-0000-0000-000000000001:confirm' THEN
    RAISE EXCEPTION 'step idempotency_key wrong' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 幂等键由数据库算，不能自己填
    INSERT INTO workflow_step (tenant_id, run_id, step_key, kind, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000001','upload','PROGRAM','my-own-key');
    RAISE EXCEPTION 'idempotency_key set by hand' USING ERRCODE='T0001';
  EXCEPTION WHEN generated_always THEN NULL;
  END;
  BEGIN
    UPDATE workflow_step SET idempotency_key = 'changed' WHERE id = 'a2000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'idempotency_key changed' USING ERRCODE='T0001';
  EXCEPTION WHEN generated_always THEN NULL;
  END;
  BEGIN  -- 同一次运行的同一步、同一次尝试只能有一条
    INSERT INTO workflow_step (tenant_id, run_id, step_key, kind, attempt)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000001','render','PROGRAM',2);
    RAISE EXCEPTION 'duplicate step attempt' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE workflow_step SET cost_micros = -1 WHERE id = 'a2000000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'negative step cost' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE workflow_step SET status = 'COMPENSATED' WHERE id = 'a2000000-0000-0000-0000-000000000002';
    RAISE EXCEPTION 'unknown step status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不能挂到别的租户的运行上
    INSERT INTO workflow_step (tenant_id, run_id, step_key, kind)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','b1000000-0000-0000-0000-000000000001','x','PROGRAM');
    RAISE EXCEPTION 'step attached to another tenant''s run' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  UPDATE workflow_step SET cost_micros = 1200, compensated_at = now() WHERE id = 'a2000000-0000-0000-0000-000000000002';
  RAISE NOTICE 'ok 3: 每一步的幂等键由数据库算出、重试时不变、不能手改；同一次尝试不重复；成本不能为负；状态取值受约束；不能挂到别的租户的运行上';
END $$;

-- ---------- 4. 人工等待点 ----------
INSERT INTO approval_request (id, tenant_id, run_id, step_id, subject_type, subject_id, requested_from, channel, summary_zh, expires_at, remind_at) VALUES
 ('a3000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000001','a2000000-0000-0000-0000-000000000003',
  'SITE_RELEASE','99999999-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','IN_APP','确认发布网站', now() + interval '2 days', now() + interval '1 day');
-- 不经工作流的审批、基线里没有的对象类型（报价）
INSERT INTO approval_request (id, tenant_id, subject_type, subject_id, requested_from, channel, summary_zh, expires_at, on_timeout) VALUES
 ('a3000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','QUOTE','99999999-0000-0000-0000-000000000002',
  'aaaaaaaa-1111-0000-0000-000000000001','IN_APP','确认发送报价', now() + interval '2 days', 'REJECT');
DO $$ BEGIN
  IF (SELECT on_timeout FROM approval_request WHERE id = 'a3000000-0000-0000-0000-000000000001') <> 'REJECT' THEN
    RAISE EXCEPTION 'default on_timeout is not REJECT' USING ERRCODE='T0001'; END IF;
  BEGIN  -- 这一步被重跑时不会再生成一个审批请求
    INSERT INTO approval_request (tenant_id, run_id, step_id, subject_type, subject_id, requested_from, channel, summary_zh, expires_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','a1000000-0000-0000-0000-000000000001','a2000000-0000-0000-0000-000000000003',
            'SITE_RELEASE','99999999-0000-0000-0000-000000000001','aaaaaaaa-1111-0000-0000-000000000001','IN_APP','确认发布网站', now() + interval '2 days');
    RAISE EXCEPTION 'two approvals for one step' USING ERRCODE='T0001';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO approval_request (tenant_id, subject_type, subject_id, requested_from, channel, summary_zh, expires_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','quote','99999999-0000-0000-0000-000000000002','aaaaaaaa-1111-0000-0000-000000000001','IN_APP','x', now() + interval '1 day');
    RAISE EXCEPTION 'lower-case subject_type' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO approval_request (tenant_id, subject_type, subject_id, requested_from, channel, summary_zh, expires_at, on_timeout)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','QUOTE','99999999-0000-0000-0000-000000000002','aaaaaaaa-1111-0000-0000-000000000001','IN_APP','x', now() + interval '1 day','IGNORE');
    RAISE EXCEPTION 'unknown on_timeout' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO approval_request (tenant_id, subject_type, subject_id, requested_from, channel, summary_zh, expires_at, remind_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','QUOTE','99999999-0000-0000-0000-000000000002','aaaaaaaa-1111-0000-0000-000000000001','IN_APP','x', now() + interval '1 day', now() + interval '3 days');
    RAISE EXCEPTION 'reminder after expiry' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN  -- 不能挂到别的租户的步骤上
    INSERT INTO approval_request (tenant_id, step_id, subject_type, subject_id, requested_from, channel, summary_zh, expires_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','b2000000-0000-0000-0000-000000000001','QUOTE','99999999-0000-0000-0000-000000000002',
            'aaaaaaaa-1111-0000-0000-000000000001','IN_APP','x', now() + interval '1 day');
    RAISE EXCEPTION 'approval attached to another tenant''s step' USING ERRCODE='T0001';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    UPDATE approval_request SET status = 'APPROVED' WHERE id = 'a3000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'approved without decided_at' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE approval_request SET status = 'SKIPPED' WHERE id = 'a3000000-0000-0000-0000-000000000001';
    RAISE EXCEPTION 'unknown approval status' USING ERRCODE='T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE approval_request SET status = 'APPROVED', decided_at = now(), decided_by = 'aaaaaaaa-1111-0000-0000-000000000001'
  WHERE id = 'a3000000-0000-0000-0000-000000000001';
  UPDATE approval_request SET status = 'EXPIRED', reminded_at = now() WHERE id = 'a3000000-0000-0000-0000-000000000002';
  RAISE NOTICE 'ok 4: 一步只有一个审批请求；对象类型放开成格式约束（报价可以，小写不行）；到期默认处理与状态取值受约束；提醒不能晚于到期；不能挂到别的租户的步骤上';
END $$;

-- ---------- 5. 跨租户：读不到、写不进 ----------
DO $$ BEGIN
  IF (SELECT count(*) FROM workflow_run WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') <> 0
     OR (SELECT count(*) FROM workflow_step WHERE tenant_id <> 'aaaaaaaa-0000-0000-0000-000000000001') <> 0 THEN
    RAISE EXCEPTION 'tenant A sees other tenants'' workflow rows' USING ERRCODE='T0001'; END IF;
END $$;
SET app.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000002';
SET app.user_id   = 'bbbbbbbb-1111-0000-0000-000000000002';
DO $$ BEGIN
  IF (SELECT count(*) FROM workflow_run) <> 1 OR (SELECT count(*) FROM workflow_step) <> 1 OR (SELECT count(*) FROM approval_request) <> 0 THEN
    RAISE EXCEPTION 'tenant B visibility wrong' USING ERRCODE='T0001'; END IF;
  UPDATE workflow_run SET status = 'CANCELLED' WHERE id = 'a1000000-0000-0000-0000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant run update' USING ERRCODE='T0001'; END IF;
  UPDATE approval_request SET status = 'REJECTED', decided_at = now() WHERE id = 'a3000000-0000-0000-0000-000000000002';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant approval update' USING ERRCODE='T0001'; END IF;
  DELETE FROM workflow_step WHERE run_id = 'a1000000-0000-0000-0000-000000000001';
  IF FOUND THEN RAISE EXCEPTION 'cross-tenant step delete' USING ERRCODE='T0001'; END IF;
  BEGIN
    INSERT INTO workflow_run (tenant_id, workflow_key, workflow_version, trigger_info, budget_micros, idempotency_key)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','W4_PUBLISH','1','{}',1000000,'publish:planted');
    RAISE EXCEPTION 'cross-tenant run insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO approval_request (tenant_id, subject_type, subject_id, requested_from, channel, summary_zh, expires_at)
    VALUES ('aaaaaaaa-0000-0000-0000-000000000001','QUOTE','99999999-0000-0000-0000-000000000002','bbbbbbbb-1111-0000-0000-000000000002','IN_APP','x', now() + interval '1 day');
    RAISE EXCEPTION 'cross-tenant approval insert' USING ERRCODE='T0001';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'ok 5: 租户 B 读不到、改不了、删不掉租户 A 的运行、步骤和审批，也写不进租户 A';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
