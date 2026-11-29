-- =====================================================================
-- F3 发布闸门、D1 询盘页与 A4 信任条款的跨段收口（FRZ-04 整合）
--   R-135 发帖许可 f_post_send_allowed / R-132 前 N 条确认 f_post_requires_confirmation
--   R-084 一键确认不能指向 TikTok / R-120 挂报价的垃圾询盘 / R-113 处置下线页面不能删
-- =====================================================================

-- ---------- 1. 内容发布设置（R-040/R-132） ----------
-- 0720 已建 content_plan_setting；R-040/R-132 要求所有者能改确认条数，补写权限
GRANT SELECT, INSERT, UPDATE ON content_plan_setting TO app_user;

-- H6 的自主度设置原先只有程序可写；商户所有者调等级其实也要写（R-040），补上
GRANT SELECT, INSERT, UPDATE ON autonomy_setting TO app_user;

-- R-135：同一动作、同一对象的生效授权，只有“有效区间重叠”时才互斥（续签可提前签、旧的到期即让位）
DROP INDEX IF EXISTS autopilot_grant_one_active;
CREATE OR REPLACE FUNCTION trg_autopilot_grant_overlap() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.valid_until <= NEW.valid_from THEN RETURN NEW; END IF;
  IF NEW.status = 'ACTIVE' AND EXISTS (
    SELECT 1 FROM autopilot_grant g
     WHERE g.tenant_id = NEW.tenant_id AND g.action = NEW.action AND g.scope_key = NEW.scope_key
       AND g.status = 'ACTIVE' AND g.id <> NEW.id
       AND tstzrange(g.valid_from, g.valid_until, '[)') && tstzrange(NEW.valid_from, NEW.valid_until, '[)')) THEN
    RAISE EXCEPTION '同一动作与对象已有有效区间重叠的生效授权' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS autopilot_grant_overlap ON autopilot_grant;
CREATE TRIGGER autopilot_grant_overlap BEFORE INSERT OR UPDATE OF status, valid_from, valid_until ON autopilot_grant
  FOR EACH ROW EXECUTE FUNCTION trg_autopilot_grant_overlap();

-- ---------- 2. R-135 发帖许可 ----------
CREATE OR REPLACE FUNCTION f_post_send_allowed(p_tenant uuid, p_post uuid) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
DECLARE
  p record;
  g record;
BEGIN
  SELECT tenant_id, platform, autopilot_grant_id INTO p FROM social_post WHERE tenant_id = p_tenant AND id = p_post;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p.autopilot_grant_id IS NULL THEN RETURN false; END IF;
  SELECT tenant_id, action, scope_key, status, valid_from, valid_until INTO g
    FROM autopilot_grant WHERE tenant_id = p_tenant AND id = p.autopilot_grant_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF g.status <> 'ACTIVE' OR g.action <> 'social.post' OR g.scope_key IS DISTINCT FROM p.platform THEN
    RETURN false;
  END IF;
  IF now() < g.valid_from OR now() > g.valid_until THEN RETURN false; END IF;
  IF app_automation_paused_by(p_tenant, 'social.post') IS NOT NULL THEN RETURN false; END IF;
  RETURN true;
END $$;

-- ---------- 3. R-132 程序自动排期的确认门槛 ----------
CREATE OR REPLACE FUNCTION f_post_requires_confirmation(p_tenant uuid, p_post uuid) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
DECLARE
  p record;
  v_trust text;
  v_level text;
  v_need int;
  v_confirmed int;
BEGIN
  SELECT tenant_id, confirmed_at, confirmed_by INTO p FROM social_post WHERE tenant_id = p_tenant AND id = p_post;
  IF NOT FOUND THEN RETURN true; END IF;
  -- 成员本人确认过的帖子不受程序门槛限制
  IF p.confirmed_at IS NOT NULL THEN RETURN false; END IF;
  SELECT trust_level INTO v_trust FROM tenant WHERE id = p_tenant;
  IF v_trust IS DISTINCT FROM 'T1' THEN RETURN true; END IF;
  SELECT level INTO v_level FROM autonomy_setting WHERE tenant_id = p_tenant AND action = 'social.post';
  IF coalesce(v_level, 'L2') = 'L1' THEN RETURN true; END IF;
  SELECT initial_confirm_count INTO v_need FROM content_plan_setting WHERE tenant_id = p_tenant;
  v_need := coalesce(v_need, 10);
  IF v_need <= 0 THEN RETURN false; END IF;
  SELECT count(*) INTO v_confirmed FROM social_post
   WHERE tenant_id = p_tenant AND confirmed_at IS NOT NULL;
  RETURN v_confirmed < v_need;
END $$;
REVOKE ALL ON FUNCTION f_post_send_allowed(uuid, uuid), f_post_requires_confirmation(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION f_post_send_allowed(uuid, uuid), f_post_requires_confirmation(uuid, uuid) TO app_user, app_platform;

CREATE OR REPLACE FUNCTION trg_post_send_allowed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT f_post_send_allowed(NEW.tenant_id, NEW.id) THEN
    RAISE EXCEPTION '帖子要排期但没有有效的发帖授权（撤销、过期、平台不符或发帖被暂停）' USING ERRCODE = '23514';
  END IF;
  IF app_is_program_session() AND f_post_requires_confirmation(NEW.tenant_id, NEW.id) THEN
    RAISE EXCEPTION '程序自动排期还差成员本人确认（R-132：前 N 条 / L1 / T1）' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS social_post_send_allowed ON social_post;
CREATE TRIGGER social_post_send_allowed BEFORE UPDATE OF status ON social_post
  FOR EACH ROW WHEN (NEW.status = 'SCHEDULED' AND OLD.status IS DISTINCT FROM 'SCHEDULED')
  EXECUTE FUNCTION trg_post_send_allowed();

-- ---------- 4. 授权撤销后不能再有发布尝试（R-135） ----------
CREATE OR REPLACE FUNCTION trg_post_attempt_grant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'app_user' THEN RETURN NEW; END IF;
  IF NOT f_post_send_allowed(NEW.tenant_id, NEW.post_id) THEN
    RAISE EXCEPTION '发帖授权已失效，不能登记发布尝试' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS post_attempt_grant ON post_attempt;
CREATE TRIGGER post_attempt_grant BEFORE INSERT ON post_attempt
  FOR EACH ROW EXECUTE FUNCTION trg_post_attempt_grant();

-- ---------- 5. R-084 一键确认不能指向 TikTok 帖子 ----------
CREATE OR REPLACE FUNCTION trg_notification_action_post_confirm() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_platform text;
BEGIN
  IF NEW.action = 'POST_CONFIRM' THEN
    SELECT platform INTO v_platform FROM social_post WHERE tenant_id = NEW.tenant_id AND id = NEW.post_id;
    IF v_platform = 'TIKTOK' THEN
      RAISE EXCEPTION '一键确认链接不能指向 TikTok 帖子（TikTok 走预览后钩选同意，R-084）' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS notification_action_post_confirm ON notification_action;
CREATE TRIGGER notification_action_post_confirm BEFORE INSERT ON notification_action
  FOR EACH ROW EXECUTE FUNCTION trg_notification_action_post_confirm();

-- ---------- 6. R-120 挂着报价的垃圾询盘 ----------
CREATE OR REPLACE FUNCTION trg_inquiry_spam_purge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'SPAM' AND OLD.status IS DISTINCT FROM 'SPAM' AND NEW.pii_purge_after IS NOT DISTINCT FROM OLD.pii_purge_after THEN
    IF EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = NEW.tenant_id AND q.inquiry_id = NEW.id) THEN
      NEW.pii_purge_after := current_date + 365;
    ELSE
      NEW.pii_purge_after := current_date + 30;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS inquiry_spam_purge ON inquiry;
CREATE TRIGGER inquiry_spam_purge BEFORE UPDATE OF status ON inquiry
  FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION trg_inquiry_spam_purge();

CREATE OR REPLACE FUNCTION trg_inquiry_delete_quoted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = OLD.tenant_id AND q.inquiry_id = OLD.id) THEN
    RAISE EXCEPTION '挂着报价的询盘不能删除（先处理报价，R-120）' USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS inquiry_delete_quoted ON inquiry;
CREATE TRIGGER inquiry_delete_quoted BEFORE DELETE ON inquiry
  FOR EACH ROW EXECUTE FUNCTION trg_inquiry_delete_quoted();

-- ---------- 7. R-113 处置下线期间的页面不能删 ----------
CREATE OR REPLACE FUNCTION trg_page_takedown_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status text;
BEGIN
  SELECT status INTO v_status FROM tenant WHERE id = OLD.tenant_id;
  IF v_status IS NOT DISTINCT FROM 'CLOSED' THEN RETURN OLD; END IF;
  IF EXISTS (SELECT 1 FROM enforcement_action e
              WHERE e.tenant_id = OLD.tenant_id AND e.page_id = OLD.id
                AND e.kind = 'PAGE_TAKEDOWN' AND e.status = 'ACTIVE') THEN
    RAISE EXCEPTION '页面还挂着生效中的 PAGE_TAKEDOWN，不能删除（申诉期间要保全证据，R-113）' USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS page_takedown_guard ON page;
CREATE TRIGGER page_takedown_guard BEFORE DELETE ON page
  FOR EACH ROW EXECUTE FUNCTION trg_page_takedown_guard();

-- =====================================================================
-- 8. R-094/R-062/R-066/R-063/R-130/R-141/R-043/R-108 联动守卫
-- =====================================================================

-- 当前版本的社媒自动化授权书（最新生效的一版）
CREATE OR REPLACE FUNCTION app_current_legal_version(p_doc_type text) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT version FROM legal_document_version
   WHERE doc_type = p_doc_type AND effective_at <= now()
   ORDER BY effective_at DESC, version DESC LIMIT 1
$$;

-- 租户：行业包只能选已发布版本；冻结/暂停要挂生效的员工操作；站点状态同步边缘路由
CREATE OR REPLACE FUNCTION trg_tenant_guards() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_pack_status text;
  v_action record;
BEGIN
  IF (NEW.industry_pack, NEW.industry_pack_version) IS DISTINCT FROM (OLD.industry_pack, OLD.industry_pack_version) THEN
    SELECT status INTO v_pack_status FROM pack_version
     WHERE pack_code = NEW.industry_pack AND version = NEW.industry_pack_version;
    IF v_pack_status IS DISTINCT FROM 'PUBLISHED' THEN
      RAISE EXCEPTION '行业包版本 % % 不是已发布（PUBLISHED）版本，不能选', NEW.industry_pack, NEW.industry_pack_version
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.status = 'SUSPENDED' AND OLD.status IS DISTINCT FROM 'SUSPENDED'
     AND current_user = 'app_platform' AND app_staff_id() IS NOT NULL AND NOT coalesce(app_is_system_staff(), false) THEN
    SELECT * INTO v_action FROM staff_action
     WHERE id = nullif(current_setting('app.staff_action_id', true), '')::uuid;
    IF NOT FOUND OR v_action.status <> 'EFFECTIVE' OR v_action.action_type <> 'TENANT_FREEZE'
       OR v_action.tenant_id IS DISTINCT FROM NEW.id THEN
      RAISE EXCEPTION '暂停租户必须挂已生效的 TENANT_FREEZE 员工操作（R-044 第 2 款）' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.site_status = 'FROZEN' AND OLD.site_status IS DISTINCT FROM 'FROZEN'
     AND current_user = 'app_platform' AND app_staff_id() IS NOT NULL AND NOT coalesce(app_is_system_staff(), false) THEN
    SELECT * INTO v_action FROM staff_action
     WHERE id = nullif(current_setting('app.staff_action_id', true), '')::uuid;
    IF NOT FOUND OR v_action.status <> 'EFFECTIVE' OR v_action.action_type <> 'SITE_FREEZE'
       OR v_action.tenant_id IS DISTINCT FROM NEW.id THEN
      RAISE EXCEPTION '冻结站点必须挂已生效的 SITE_FREEZE 员工操作（R-044 第 2 款）' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.site_status IS DISTINCT FROM OLD.site_status THEN
    UPDATE edge_route SET site_status = NEW.site_status, updated_at = now() WHERE tenant_id = NEW.id;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS tenant_guards ON tenant;
CREATE TRIGGER tenant_guards BEFORE UPDATE ON tenant
  FOR EACH ROW EXECUTE FUNCTION trg_tenant_guards();

-- 写边缘路由时站点状态一律取租户上的值（R-108）
CREATE OR REPLACE FUNCTION trg_edge_route_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_status text;
BEGIN
  SELECT site_status INTO v_status FROM tenant WHERE id = NEW.tenant_id;
  IF v_status IS NOT NULL THEN NEW.site_status := v_status; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS edge_route_status ON edge_route;
CREATE TRIGGER edge_route_status BEFORE INSERT ON edge_route
  FOR EACH ROW EXECUTE FUNCTION trg_edge_route_status();

-- 自有域名：T0 不能绑；其余按未解绑的数量限制（默认 2 个）
CREATE OR REPLACE FUNCTION trg_site_domain_t0_quota() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_trust text;
  v_limit int;
  v_count int;
BEGIN
  SELECT trust_level, coalesce(free_limit_custom_domains, 2) INTO v_trust, v_limit FROM tenant WHERE id = NEW.tenant_id;
  IF v_trust = 'T0' THEN
    RAISE EXCEPTION 'T0 租户不能绑定自有域名（R-062）' USING ERRCODE = '42501';
  END IF;
  SELECT count(*) INTO v_count FROM site_domain
   WHERE tenant_id = NEW.tenant_id AND status <> 'REMOVED' AND id IS DISTINCT FROM NEW.id;
  IF v_count >= v_limit THEN
    RAISE EXCEPTION '自有域名数量已达上限 %（T1 默认 2 个，R-061）', v_limit USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS site_domain_t0_quota ON site_domain;
CREATE TRIGGER site_domain_t0_quota BEFORE INSERT ON site_domain
  FOR EACH ROW EXECUTE FUNCTION trg_site_domain_t0_quota();

-- 社媒常设授权：T0 不能签；签之前必须接受当前版本的 SOCIAL_AUTOMATION（R-062、R-066）
CREATE OR REPLACE FUNCTION trg_autopilot_grant_trust() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_trust text;
  v_version text;
BEGIN
  IF NEW.action NOT LIKE 'social.%' THEN RETURN NEW; END IF;
  SELECT trust_level INTO v_trust FROM tenant WHERE id = NEW.tenant_id;
  IF v_trust IS NULL OR v_trust = 'T0' THEN
    RAISE EXCEPTION 'T0 租户不能签社媒常设授权（R-062）' USING ERRCODE = '42501';
  END IF;
  v_version := app_current_legal_version('SOCIAL_AUTOMATION');
  IF v_version IS NULL OR NOT EXISTS (
       SELECT 1 FROM legal_acceptance a
        WHERE a.tenant_id = NEW.tenant_id AND a.doc_type = 'SOCIAL_AUTOMATION' AND a.doc_version = v_version) THEN
    RAISE EXCEPTION '签社媒常设授权前要先接受当前版本的 SOCIAL_AUTOMATION（R-066）' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS autopilot_grant_trust ON autopilot_grant;
CREATE TRIGGER autopilot_grant_trust BEFORE INSERT ON autopilot_grant
  FOR EACH ROW EXECUTE FUNCTION trg_autopilot_grant_trust();

-- 企业验证：首次充值入账（CREDITED 的 topup）之后才能提交（R-063）
CREATE OR REPLACE FUNCTION trg_kyb_submit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'app_user' AND NEW.status IN ('IN_REVIEW', 'SUBMITTED') AND OLD.status NOT IN ('IN_REVIEW', 'SUBMITTED') THEN
    IF NOT EXISTS (SELECT 1 FROM topup t WHERE t.tenant_id = NEW.tenant_id AND t.status = 'CREDITED') THEN
      RAISE EXCEPTION '企业验证要先有一笔已入账的充值（R-063）' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS kyb_submit_guard ON kyb_case;
CREATE TRIGGER kyb_submit_guard BEFORE UPDATE ON kyb_case
  FOR EACH ROW EXECUTE FUNCTION trg_kyb_submit_guard();

-- 租户可收款判断（R-130）：买家端也能调用
CREATE OR REPLACE FUNCTION e_tenant_can_collect(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM tenant t
                  WHERE t.id = p_tenant AND t.status = 'ACTIVE'
                    AND t.site_status NOT IN ('FROZEN', 'OFFLINE'))
$$;
-- 定义者执行，属主用平台角色（tenant 表强制 RLS，库所有者没有策略也读不到）
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION e_tenant_can_collect(uuid) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
REVOKE ALL ON FUNCTION e_tenant_can_collect(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION e_tenant_can_collect(uuid) TO app_public, app_user, app_platform;

-- 服务端注册漏斗事件由程序会话以 app_user 写入（R-141）；行级安全仍按租户隔离
GRANT INSERT ON analytics_event TO app_user;

-- R-083：商户成员不能直接写统计事件（买家端 app_public 与程序会话除外）
CREATE OR REPLACE FUNCTION trg_analytics_merchant_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'app_user' AND NOT app_is_program_session() THEN
    RAISE EXCEPTION '商户成员不能写统计事件（R-083）' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS analytics_merchant_guard ON analytics_event;
CREATE TRIGGER analytics_merchant_guard BEFORE INSERT ON analytics_event
  FOR EACH ROW EXECUTE FUNCTION trg_analytics_merchant_guard();

-- 注册漏斗事件只能写进官网租户（R-141）
CREATE OR REPLACE FUNCTION trg_analytics_funnel_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_official uuid;
BEGIN
  IF NEW.event_type IN ('SIGNUP', 'ONBOARDING_COMPLETED', 'FIRST_TOPUP') THEN
    SELECT tenant_id INTO v_official FROM platform_site WHERE singleton;
    IF v_official IS NULL OR NEW.tenant_id IS DISTINCT FROM v_official THEN
      RAISE EXCEPTION '% 只能写进 platform_site 指定的官网租户（R-141）', NEW.event_type USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS analytics_funnel_guard ON analytics_event;
CREATE TRIGGER analytics_funnel_guard BEFORE INSERT ON analytics_event
  FOR EACH ROW EXECUTE FUNCTION trg_analytics_funnel_guard();

-- 数据主体请求只能挂 DATA_SUBJECT_REQUEST 类工单（R-043）
CREATE OR REPLACE FUNCTION trg_dsr_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_category text;
BEGIN
  IF NEW.ticket_id IS NULL THEN RETURN NEW; END IF;
  SELECT category INTO v_category FROM ticket WHERE id = NEW.ticket_id;
  IF v_category IS DISTINCT FROM 'DATA_SUBJECT_REQUEST' THEN
    RAISE EXCEPTION '数据主体请求只能挂 DATA_SUBJECT_REQUEST 类工单（R-043）' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS data_subject_request_ticket_guard ON data_subject_request;
CREATE TRIGGER data_subject_request_ticket_guard BEFORE INSERT ON data_subject_request
  FOR EACH ROW EXECUTE FUNCTION trg_dsr_guard();

-- 账单争议队列条目只能挂 BILLING_DISPUTE 类工单（R-043）
CREATE OR REPLACE FUNCTION trg_queue_ticket_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_category text;
BEGIN
  IF NEW.queue = 'BILLING_DISPUTE' AND NEW.ticket_id IS NOT NULL THEN
    SELECT category INTO v_category FROM ticket WHERE id = NEW.ticket_id;
    IF v_category IS DISTINCT FROM 'BILLING_DISPUTE' THEN
      RAISE EXCEPTION '账单争议队列条目只能挂 BILLING_DISPUTE 类工单（R-043）' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS ops_queue_item_ticket_guard ON ops_queue_item;
CREATE TRIGGER ops_queue_item_ticket_guard BEFORE INSERT OR UPDATE ON ops_queue_item
  FOR EACH ROW EXECUTE FUNCTION trg_queue_ticket_guard();

GRANT EXECUTE ON FUNCTION app_is_program_session() TO app_user, app_public;
