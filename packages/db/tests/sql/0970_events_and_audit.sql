-- =====================================================================
-- 0970_events_and_audit.sql 的断言：领域事件由库写入且一条不漏、不重；事件发送者核对；运营台写入由库写审计
--   1. R-083 第 1 款：topup 变 CREDITED → 同一事务写一条 wallet.topped_up（载荷带 topup_id）；余额闸从 EMPTY 变 FUNDED → wallet.restored；
--      同一笔入账重放（再标一次 CREDITED）不再多写事件；
--   2. R-083 第 2 款：event_outbox 按发送者核对——商户角色写不了平台判定类（kyb.decided、tenant.trust_level_changed、
--      ai_eligibility.changed）、买家类（quote.viewed）与目录外的事件；成员可发、程序可发的照常；平台判定类只许 app_platform；
--   3. R-047：运营台（app_platform）写 feature_flag、ops_queue_item、abuse_report 时库里自动写审计：操作者取 app_staff_id()、
--      理由取 app_access_reason()，action 是“表名.insert/update”，状态变化记“表名.status”；metadata 只记列名与状态前后值、不记内容；
--      feature_flag 主键是 key、写进 metadata；举报的审计行 tenant_id 置空、租户编号写进 metadata；每次写入恰好一条；
--   4. R-142：审计的 request_id 默认取 app.request_id；员工操作的理由收紧到 4–500 字。
-- 期望值来自 .eng/runtime/review/frz04-rulings-draft.md「### R-047」「### R-083」「### R-142」与 packages/core 的 EVENTS。
-- 规格没写错误码的拒绝接受 42501、23514、P0001，并核对没有写进去。任何一条不满足都会以 SQLSTATE T0001 报错退出。
-- =====================================================================
SET client_min_messages = notice;

-- ---------- 种子 ----------
SET ROLE app_platform;
INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
 ('a0970000-0000-4000-8000-000000000001', 'frz04-ev-a', 'Event A Sdn Bhd', '事件甲', 'MY', 'lighting', '1.0');
INSERT INTO user_account (id, email, display_name) VALUES
 ('a0970000-1111-4000-8000-000000000001', 'ev-owner@example.com', '甲老板'),
 ('e0970000-1111-4000-8000-000000000001', 'ev-staff@platform.example', '平台管理员');
INSERT INTO membership (tenant_id, user_id, role) VALUES
 ('a0970000-0000-4000-8000-000000000001', 'a0970000-1111-4000-8000-000000000001', 'OWNER');
INSERT INTO staff_account (user_id, role) VALUES ('e0970000-1111-4000-8000-000000000001', 'PLATFORM_ADMIN');
RESET ROLE;

-- 商户开美元钱包、报一笔 100.00 美元的银行转账充值
SET ROLE app_user;
SELECT set_config('app.tenant_id', 'a0970000-0000-4000-8000-000000000001', false),
       set_config('app.user_id', 'a0970000-1111-4000-8000-000000000001', false),
       set_config('app.initiator', 'MEMBER', false);
INSERT INTO wallet (tenant_id, currency, created_by) VALUES ('a0970000-0000-4000-8000-000000000001', 'USD', 'a0970000-1111-4000-8000-000000000001');
INSERT INTO topup (id, tenant_id, currency, method, amount_minor, created_by)
VALUES ('a0970000-7000-4000-8000-000000000001', 'a0970000-0000-4000-8000-000000000001', 'USD', 'MANUAL', 10000, 'a0970000-1111-4000-8000-000000000001');
SELECT set_config('app.tenant_id', '', false), set_config('app.user_id', '', false), set_config('app.initiator', '', false);
RESET ROLE;

-- ---------- 1. R-083：入账事件一条不漏、重放不重复 ----------
SET ROLE app_platform;
SELECT set_config('app.staff_id', 'e0970000-1111-4000-8000-000000000001', false),
       set_config('app.access_reason', 'FRZ-04 验收：人工入账', false);
INSERT INTO staff_action (id, staff_id, tenant_id, action_type, target_type, target_ref, reason, idempotency_key) VALUES
 ('a0970000-5a00-4000-8000-000000000001', 'e0970000-1111-4000-8000-000000000001', 'a0970000-0000-4000-8000-000000000001',
  'MANUAL_TOPUP', 'topup', 'a0970000-7000-4000-8000-000000000001', '验收：银行流水已到账', 'frz04-0970-manual-topup-01');
SELECT set_config('app.staff_action_id', 'a0970000-5a00-4000-8000-000000000001', false);
UPDATE topup SET status = 'CREDITED', bank_reference = 'FRZ04-0970-0001', credited_by = 'e0970000-1111-4000-8000-000000000001'
 WHERE id = 'a0970000-7000-4000-8000-000000000001';
DO $$
DECLARE
  n_top int;
  n_restored int;
BEGIN
  SELECT count(*) INTO n_top FROM event_outbox
   WHERE tenant_id = 'a0970000-0000-4000-8000-000000000001' AND type = 'wallet.topped_up'
     AND payload ->> 'topup_id' = 'a0970000-7000-4000-8000-000000000001';
  IF n_top <> 1 THEN
    RAISE EXCEPTION '充值入账应在同一事务写恰好一条 wallet.topped_up（载荷带 topup_id），实际 %', n_top USING ERRCODE = 'T0001';
  END IF;
  SELECT count(*) INTO n_restored FROM event_outbox WHERE tenant_id = 'a0970000-0000-4000-8000-000000000001' AND type = 'wallet.restored';
  IF n_restored <> 1 THEN
    RAISE EXCEPTION '余额从 EMPTY 变 FUNDED 应写一条 wallet.restored，实际 %', n_restored USING ERRCODE = 'T0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM event_delivery d JOIN event_outbox o ON o.id = d.event_id
                  WHERE o.tenant_id = 'a0970000-0000-4000-8000-000000000001' AND o.type = 'wallet.topped_up' AND d.status = 'PENDING') THEN
    RAISE EXCEPTION '库里写的事件也要有待投递的状态行' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 1a: 充值入账由库写 wallet.topped_up 与 wallet.restored，各一条，待投递';
END $$;
-- 重放：再标一次 CREDITED
UPDATE topup SET status = 'CREDITED' WHERE id = 'a0970000-7000-4000-8000-000000000001';
DO $$
BEGIN
  IF (SELECT count(*) FROM event_outbox WHERE tenant_id = 'a0970000-0000-4000-8000-000000000001' AND type = 'wallet.topped_up') <> 1
     OR (SELECT count(*) FROM event_outbox WHERE tenant_id = 'a0970000-0000-4000-8000-000000000001' AND type = 'wallet.restored') <> 1 THEN
    RAISE EXCEPTION '同一笔入账重放后事件写了不止一条' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 1b: 同一笔入账重放多次，事件只有一条';
END $$;
SELECT set_config('app.staff_action_id', '', false);
RESET ROLE;

-- ---------- 2. R-083：事件发送者核对 ----------
SET ROLE app_user;
DO $$
DECLARE
  t text;
BEGIN
  PERFORM set_config('app.tenant_id', 'a0970000-0000-4000-8000-000000000001', true),
          set_config('app.user_id', 'a0970000-1111-4000-8000-000000000001', true),
          set_config('app.initiator', 'MEMBER', true);
  FOREACH t IN ARRAY ARRAY['kyb.decided', 'tenant.trust_level_changed', 'ai_eligibility.changed', 'quote.viewed', 'frz04.not_in_catalog'] LOOP
    BEGIN
      INSERT INTO event_outbox (tenant_id, type, occurred_at, actor_type, actor_id, payload)
      VALUES ('a0970000-0000-4000-8000-000000000001', t, now(), 'USER', 'a0970000-1111-4000-8000-000000000001', '{}');
      RAISE EXCEPTION '商户成员会话写进了 % 事件', t USING ERRCODE = 'T0001';
    EXCEPTION WHEN check_violation OR insufficient_privilege OR raise_exception THEN NULL;
    END;
  END LOOP;
  IF EXISTS (SELECT 1 FROM event_outbox WHERE tenant_id = 'a0970000-0000-4000-8000-000000000001'
                AND type IN ('kyb.decided', 'tenant.trust_level_changed', 'ai_eligibility.changed', 'quote.viewed', 'frz04.not_in_catalog')) THEN
    RAISE EXCEPTION '被拒的事件却留在了发件箱里' USING ERRCODE = 'T0001';
  END IF;
  INSERT INTO event_outbox (tenant_id, type, occurred_at, actor_type, actor_id, payload)
  VALUES ('a0970000-0000-4000-8000-000000000001', 'fact.confirmed', now(), 'USER', 'a0970000-1111-4000-8000-000000000001',
          '{"fact_id":"a0970000-fac0-4000-8000-000000000001","superseded_fact_id":null}');
  PERFORM set_config('app.user_id', '', true), set_config('app.initiator', 'SYSTEM', true);
  BEGIN
    INSERT INTO event_outbox (tenant_id, type, occurred_at, actor_type, payload)
    VALUES ('a0970000-0000-4000-8000-000000000001', 'kyb.decided', now(), 'SYSTEM', '{"case_id":"a0970000-4400-4000-8000-000000000001","result":"APPROVED"}');
    RAISE EXCEPTION '租户内程序会话写进了平台判定类事件 kyb.decided' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation OR insufficient_privilege OR raise_exception THEN NULL;
  END;
  INSERT INTO event_outbox (tenant_id, type, occurred_at, actor_type, payload)
  VALUES ('a0970000-0000-4000-8000-000000000001', 'inquiry.received', now(), 'SYSTEM',
          '{"inquiry_id":"a0970000-d100-4000-8000-000000000001","channel":"WEB_FORM","spam":false}');
  RAISE NOTICE 'ok 2a: 商户角色写不了平台判定类、买家类与目录外的事件；成员可发（fact.confirmed）、程序可发（inquiry.received）的照常';
END $$;
RESET ROLE;

SET ROLE app_platform;
DO $$
BEGIN
  PERFORM set_config('app.staff_id', 'e0970000-1111-4000-8000-000000000001', true), set_config('app.access_reason', 'FRZ-04 验收：平台判定事件', true);
  INSERT INTO event_outbox (tenant_id, type, occurred_at, actor_type, actor_id, payload)
  VALUES ('a0970000-0000-4000-8000-000000000001', 'kyb.decided', now(), 'STAFF', 'e0970000-1111-4000-8000-000000000001',
          '{"case_id":"a0970000-4400-4000-8000-000000000001","result":"APPROVED"}');
  RAISE NOTICE 'ok 2b: 平台判定类事件由 app_platform 写（对照）';
END $$;
RESET ROLE;

-- ---------- 3. R-047：运营台写入由库写审计；R-142：request_id ----------
SET ROLE app_platform;
SELECT set_config('app.staff_id', 'e0970000-1111-4000-8000-000000000001', false),
       set_config('app.access_reason', 'FRZ-04 验收：运营台写审计', false),
       set_config('app.request_id', 'req-frz04-0970-0001', false);
INSERT INTO feature_flag (key, description, enabled) VALUES ('frz04.audit_probe', 'FRZ04-FLAG-DESCRIPTION-CONTENT', false);
UPDATE feature_flag SET description = 'FRZ04-SECRET-NEW-DESCRIPTION', enabled = true WHERE key = 'frz04.audit_probe';
INSERT INTO ops_queue_item (id, queue, tenant_id, title) VALUES
 ('a0970000-0e00-4000-8000-000000000001', 'PAYMENT_RISK', 'a0970000-0000-4000-8000-000000000001', '拒付率偏高（验收）');
UPDATE ops_queue_item SET status = 'IN_PROGRESS' WHERE id = 'a0970000-0e00-4000-8000-000000000001';
INSERT INTO abuse_report (id, tenant_id, source, category, target_url, description, evidence) VALUES
 ('a0970000-ab00-4000-8000-000000000001', 'a0970000-0000-4000-8000-000000000001', 'STAFF', 'TRADEMARK',
  'https://frz04-ev-a.sites.example/products/x', 'FRZ04-REPORT-DESCRIPTION-CONTENT', '[]');
DO $$
DECLARE
  r record;
  n int;
BEGIN
  -- feature_flag：插入与修改各一条，key 进 metadata，内容不进
  SELECT count(*) INTO n FROM audit_log WHERE action = 'feature_flag.insert' AND metadata::text LIKE '%frz04.audit_probe%';
  IF n <> 1 THEN
    RAISE EXCEPTION 'feature_flag 插入应由库写恰好一条审计（action=feature_flag.insert，metadata 带 key），实际 %', n USING ERRCODE = 'T0001';
  END IF;
  SELECT * INTO r FROM audit_log WHERE action = 'feature_flag.insert' AND metadata::text LIKE '%frz04.audit_probe%';
  IF r.staff_id IS DISTINCT FROM 'e0970000-1111-4000-8000-000000000001'::uuid OR r.access_reason IS DISTINCT FROM 'FRZ-04 验收：运营台写审计'
     OR r.actor_type <> 'STAFF' OR r.target_type <> 'feature_flag' OR r.target_id IS NOT NULL THEN
    RAISE EXCEPTION '审计行的操作者、理由、对象不对：staff=% reason=% actor=% target=%/%', r.staff_id, r.access_reason, r.actor_type, r.target_type, r.target_id USING ERRCODE = 'T0001';
  END IF;
  IF r.request_id IS DISTINCT FROM 'req-frz04-0970-0001' THEN
    RAISE EXCEPTION 'audit_log.request_id 应默认取 app.request_id（R-142），实际 %', r.request_id USING ERRCODE = 'T0001';
  END IF;
  SELECT count(*) INTO n FROM audit_log WHERE action = 'feature_flag.update' AND metadata::text LIKE '%frz04.audit_probe%';
  IF n <> 1 THEN
    RAISE EXCEPTION 'feature_flag 修改应写恰好一条 feature_flag.update 审计，实际 %', n USING ERRCODE = 'T0001';
  END IF;
  IF EXISTS (SELECT 1 FROM audit_log WHERE metadata::text LIKE '%FRZ04-FLAG-DESCRIPTION-CONTENT%' OR metadata::text LIKE '%FRZ04-SECRET-NEW-DESCRIPTION%') THEN
    RAISE EXCEPTION '审计 metadata 里记了字段内容（只该记改了哪些列与状态前后值）' USING ERRCODE = 'T0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_log WHERE action = 'feature_flag.update' AND metadata::text LIKE '%description%') THEN
    RAISE EXCEPTION 'feature_flag 修改的审计应记下改了哪些列（description）' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 3a: feature_flag 的插入与修改各写一条审计：员工、理由、request_id 取自会话，key 进 metadata，内容不进';

  -- ops_queue_item：状态变化记“表名.status”与前后值
  IF NOT EXISTS (SELECT 1 FROM audit_log WHERE action = 'ops_queue_item.insert' AND target_id = 'a0970000-0e00-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'ops_queue_item 插入没有审计' USING ERRCODE = 'T0001';
  END IF;
  SELECT * INTO r FROM audit_log WHERE action = 'ops_queue_item.status' AND target_id = 'a0970000-0e00-4000-8000-000000000001';
  IF NOT FOUND OR r.metadata::text NOT LIKE '%OPEN%' OR r.metadata::text NOT LIKE '%IN_PROGRESS%' THEN
    RAISE EXCEPTION 'ops_queue_item 状态变化应写 ops_queue_item.status 审计并记前后值（OPEN → IN_PROGRESS）' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 3b: 队列条目的状态变化记 ops_queue_item.status 与前后值';

  -- abuse_report：审计行不挂租户（商户看不出被举报），租户编号写进 metadata
  SELECT * INTO r FROM audit_log WHERE action = 'abuse_report.insert' AND target_id = 'a0970000-ab00-4000-8000-000000000001';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'abuse_report 插入没有审计' USING ERRCODE = 'T0001';
  END IF;
  IF r.tenant_id IS NOT NULL OR r.metadata::text NOT LIKE '%a0970000-0000-4000-8000-000000000001%' THEN
    RAISE EXCEPTION '举报的审计行 tenant_id 应为空、租户编号写进 metadata，实际 tenant_id=%', r.tenant_id USING ERRCODE = 'T0001';
  END IF;
  IF r.metadata::text LIKE '%FRZ04-REPORT-DESCRIPTION-CONTENT%' THEN
    RAISE EXCEPTION '举报的审计记了举报内容' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 3c: 举报的审计行不挂租户、租户编号写进 metadata、不记内容';
END $$;
SELECT set_config('app.request_id', '', false);
RESET ROLE;

-- 商户看自己的审计日志时看不到被举报的那一行
SET ROLE app_user;
DO $$
BEGIN
  PERFORM set_config('app.tenant_id', 'a0970000-0000-4000-8000-000000000001', true),
          set_config('app.user_id', 'a0970000-1111-4000-8000-000000000001', true),
          set_config('app.initiator', 'MEMBER', true);
  IF EXISTS (SELECT 1 FROM audit_log WHERE action LIKE 'abuse_report.%') THEN
    RAISE EXCEPTION '商户在自己的审计日志里看到了举报' USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 3d: 商户在本租户审计日志里看不出被举报（I3-05）';
END $$;
RESET ROLE;

-- ---------- 4. R-142 第 1 款：员工操作的理由 4–500 字（约束本身收紧，不靠写审计时失败兜底） ----------
DO $$
DECLARE
  defs text;
BEGIN
  SELECT string_agg(pg_get_constraintdef(con.oid), ' | ') INTO defs
    FROM pg_constraint con JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = ANY (con.conkey)
   WHERE con.conrelid = 'staff_action'::regclass AND con.contype = 'c' AND a.attname IN ('reason', 'revoke_reason');
  IF defs IS NULL OR defs LIKE '%2000%' OR defs NOT LIKE '%500%' THEN
    RAISE EXCEPTION 'staff_action.reason、revoke_reason 的长度约束应收紧到 4–500 字，实际：%', defs USING ERRCODE = 'T0001';
  END IF;
  RAISE NOTICE 'ok 4a: 员工操作的理由与撤销理由约束为 4–500 字';
END $$;
SET ROLE app_platform;
DO $$
BEGIN
  PERFORM set_config('app.staff_id', 'e0970000-1111-4000-8000-000000000001', true), set_config('app.access_reason', 'FRZ-04 验收：理由长度', true);
  BEGIN
    INSERT INTO staff_action (staff_id, tenant_id, action_type, reason, idempotency_key)
    VALUES ('e0970000-1111-4000-8000-000000000001', 'a0970000-0000-4000-8000-000000000001', 'FREE_LIMIT_ADJUST', repeat('长', 501), 'frz04-0970-reason-too-long');
    RAISE EXCEPTION '501 字的员工操作理由被接受了' USING ERRCODE = 'T0001';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO staff_action (staff_id, tenant_id, action_type, reason, idempotency_key)
  VALUES ('e0970000-1111-4000-8000-000000000001', 'a0970000-0000-4000-8000-000000000001', 'FREE_LIMIT_ADJUST', repeat('长', 500), 'frz04-0970-reason-max-ok');
  RAISE NOTICE 'ok 4b: 员工操作理由超过 500 字被拒，正好 500 字可以（审计照常写得进去）';
END $$;
RESET ROLE;

DO $$ BEGIN RAISE NOTICE '全部测试通过'; END $$;
