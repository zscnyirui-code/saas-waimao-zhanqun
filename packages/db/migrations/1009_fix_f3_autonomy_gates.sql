-- =====================================================================
-- FIX-F3-AUTONOMY-GATES（ADM-MKT 安全预审 C1、C2、P4 与纵深防御）：自动发帖闸门在数据库层加固
--   * C2：自主度 L0（只建议）与 L1（逐条确认）都要求成员本人确认；TikTok 帖子按 social.post_tiktok 的等级判断
--     （其上限就是 L1，所以 TikTok 帖子永远要本人确认，R-084）。
--   * C1：登记发布尝试时读帖子加 FOR SHARE，与取消帖子串行；帖子有在途（SENDING）的发布尝试时不能转为已取消。
--   * P4：授权区间重叠检查按“租户 + 动作 + 对象”取事务级咨询锁，并发签两份重叠的授权不会都成功
--     （不用 EXCLUDE USING gist：需要 btree_gist 扩展，进程内测试库不带）。
--   * 纵深防御：商户（app_user，非程序会话）签授权、改自主度、改“前 N 条确认”、恢复停止开关，
--     都要求 autopilot.grant 写权限（所有者、管理员）；自主度的删除、改任何列也算；只有系统发起的程序会话例外，
--     买家发起的不行。按“停止”任何成员都可以，不受限。
--   * 账号断开时级联取消待发帖子（0720，F1-06）跳过正在发布中的帖子，免得断开整体失败；那条帖子等这次发布有结果再说。
-- 未做（P1）：登记发布尝试时对平台的发布任务（app_platform）也查授权——0730 的断言脚本以平台身份给没挂授权的帖子造发布尝试，
-- 收紧会与之冲突，待所有者裁定后另行处理。注意：商户角色对 post_attempt 只有读权限，0965 的授权检查实际上从不触发，
-- 仓库里也还没有写发布尝试的发布任务代码；所以在发布任务落地前，过期或撤销的授权下已排期的帖子在数据库层没有拦截，
-- 发布任务必须在登记尝试前调用 f_post_send_allowed（记为后续事项）。
-- 未做：平台角色（app_platform）代为排期也查“前 N 条确认”——原有断言脚本（tests/sql/0730）与后台锁定测试都由平台身份
-- 直接排期造数，收紧会与之冲突，待所有者裁定后另行处理。
-- 未做：到期任务把过期授权下仍排队的帖子以 GRANT_ENDED 取消（需要定时任务）。
-- =====================================================================

-- ---------- C2 ----------
CREATE OR REPLACE FUNCTION f_post_requires_confirmation(p_tenant uuid, p_post uuid) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
DECLARE
  p record;
  v_trust text;
  v_action text;
  v_level text;
  v_need int;
  v_confirmed int;
BEGIN
  SELECT tenant_id, platform, confirmed_at, confirmed_by INTO p FROM social_post WHERE tenant_id = p_tenant AND id = p_post;
  IF NOT FOUND THEN RETURN true; END IF;
  -- 成员本人确认过的帖子不受程序门槛限制
  IF p.confirmed_at IS NOT NULL THEN RETURN false; END IF;
  SELECT trust_level INTO v_trust FROM tenant WHERE id = p_tenant;
  IF v_trust IS DISTINCT FROM 'T1' THEN RETURN true; END IF;
  v_action := CASE WHEN p.platform = 'TIKTOK' THEN 'social.post_tiktok' ELSE 'social.post' END;
  SELECT level INTO v_level FROM autonomy_setting WHERE tenant_id = p_tenant AND action = v_action;
  v_level := coalesce(v_level, CASE WHEN v_action = 'social.post_tiktok' THEN 'L1' ELSE 'L2' END);
  IF v_action = 'social.post_tiktok' OR v_level IN ('L0', 'L1') THEN RETURN true; END IF;
  SELECT initial_confirm_count INTO v_need FROM content_plan_setting WHERE tenant_id = p_tenant;
  v_need := coalesce(v_need, 10);
  IF v_need <= 0 THEN RETURN false; END IF;
  SELECT count(*) INTO v_confirmed FROM social_post
   WHERE tenant_id = p_tenant AND confirmed_at IS NOT NULL;
  RETURN v_confirmed < v_need;
END $$;

-- ---------- 排期（与 0965 相同，只更新提示文字） ----------
CREATE OR REPLACE FUNCTION trg_post_send_allowed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT f_post_send_allowed(NEW.tenant_id, NEW.id) THEN
    RAISE EXCEPTION '帖子要排期但没有有效的发帖授权（撤销、过期、平台不符或发帖被暂停）' USING ERRCODE = '23514';
  END IF;
  IF app_is_program_session() AND f_post_requires_confirmation(NEW.tenant_id, NEW.id) THEN
    RAISE EXCEPTION '程序自动排期还差成员本人确认（R-132：前 N 条 / L0、L1 / TikTok / T1）' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- ---------- C1 ----------
-- 登记发布尝试前先对帖子加共享锁：名字排在 post_attempt_grant、post_attempt_guard 之前，后面两个触发器读到的是锁住后的帖子
CREATE FUNCTION trg_post_attempt_lock_post() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM social_post s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.post_id FOR SHARE;
  RETURN NEW;
END $$;
CREATE TRIGGER post_attempt_a_lock_post BEFORE INSERT ON post_attempt
  FOR EACH ROW EXECUTE FUNCTION trg_post_attempt_lock_post();

CREATE FUNCTION trg_social_post_no_cancel_while_sending() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM post_attempt t WHERE t.tenant_id = NEW.tenant_id AND t.post_id = NEW.id AND t.status = 'SENDING') THEN
    RAISE EXCEPTION '帖子正在发布中，等这次发布有结果后再取消' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER social_post_no_cancel_while_sending BEFORE UPDATE OF status ON social_post
  FOR EACH ROW WHEN (NEW.status = 'CANCELLED' AND OLD.status IS DISTINCT FROM 'CANCELLED')
  EXECUTE FUNCTION trg_social_post_no_cancel_while_sending();

-- ---------- P4 ----------
CREATE OR REPLACE FUNCTION trg_autopilot_grant_overlap() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.valid_until <= NEW.valid_from THEN RETURN NEW; END IF;
  IF NEW.status <> 'ACTIVE' THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('autopilot_grant:' || NEW.tenant_id::text || ':' || NEW.action || ':' || coalesce(NEW.scope_key, '')));
  IF EXISTS (
    SELECT 1 FROM autopilot_grant g
     WHERE g.tenant_id = NEW.tenant_id AND g.action = NEW.action AND g.scope_key IS NOT DISTINCT FROM NEW.scope_key
       AND g.status = 'ACTIVE' AND g.id <> NEW.id
       AND tstzrange(g.valid_from, g.valid_until, '[)') && tstzrange(NEW.valid_from, NEW.valid_until, '[)')) THEN
    RAISE EXCEPTION '同一动作与对象已有有效区间重叠的生效授权' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;

-- ---------- 纵深防御：授权类写入要求 autopilot.grant ----------
-- 只放行系统发起的程序会话；买家发起的程序会话（例如买家聊天里的助手）不能恢复停止开关、不能调高自主度
CREATE FUNCTION f_require_autopilot_granter() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  t uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
BEGIN
  IF current_user = 'app_user'
     AND NOT (app_is_program_session() AND current_setting('app.initiator', true) = 'SYSTEM')
     AND NOT app_member_can(t, 'autopilot.grant', 'write') THEN
    RAISE EXCEPTION '签署或调整自动化授权需要“签署与撤销常设授权”权限（%）', TG_TABLE_NAME USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER autopilot_grant_granter BEFORE INSERT ON autopilot_grant
  FOR EACH ROW EXECUTE FUNCTION f_require_autopilot_granter();
-- 任何列的改动和删除都算（删掉一行等于回到默认等级，改 action 等于挪走设置）
CREATE TRIGGER autonomy_setting_granter BEFORE INSERT OR UPDATE OR DELETE ON autonomy_setting
  FOR EACH ROW EXECUTE FUNCTION f_require_autopilot_granter();
CREATE TRIGGER content_plan_setting_confirm_count_granter BEFORE UPDATE OF initial_confirm_count ON content_plan_setting
  FOR EACH ROW WHEN (NEW.initial_confirm_count IS DISTINCT FROM OLD.initial_confirm_count)
  EXECUTE FUNCTION f_require_autopilot_granter();
CREATE TRIGGER content_plan_setting_confirm_count_granter_ins BEFORE INSERT ON content_plan_setting
  FOR EACH ROW WHEN (NEW.initial_confirm_count <> 10)
  EXECUTE FUNCTION f_require_autopilot_granter();
CREATE TRIGGER automation_switch_resume_granter BEFORE UPDATE OF resumed_at ON automation_switch
  FOR EACH ROW WHEN (NEW.resumed_at IS NOT NULL AND OLD.resumed_at IS NULL)
  EXECUTE FUNCTION f_require_autopilot_granter();

-- ---------- F1-06 断开时跳过发布中的帖子 ----------
CREATE OR REPLACE FUNCTION trg_social_account_cancel_posts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE social_post p SET status = 'CANCELLED', cancel_reason = 'ACCOUNT_DISCONNECTED'
  WHERE p.tenant_id = NEW.tenant_id AND p.social_account_id = NEW.id
    AND p.status IN ('PLANNED', 'GENERATED', 'GATE_PASSED', 'SCHEDULED')
    AND NOT EXISTS (SELECT 1 FROM post_attempt t WHERE t.tenant_id = p.tenant_id AND t.post_id = p.id AND t.status = 'SENDING');
  RETURN NULL;
END $$;
