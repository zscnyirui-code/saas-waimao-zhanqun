-- =====================================================================
-- FIX-A2-MEMBER-RLS（ADM-SET 安全预审）：成员相关表的写入在数据库层要求成员管理权
-- 原 0110 / 0154 对 membership、role_grant、member_invite、support_access_grant、ownership_transfer、
-- notification_pref 只按租户隔离：应用层守卫一旦漏掉（新仓库函数忘了校验），
-- 任何角色都能直接把自己改成管理员、删掉别人的授权、批准平台代入。这里补限制性策略（与按租户的宽松策略同时生效）：
--   * membership、role_grant、member_invite 的写入要求 member.manage 写权限；
--     例外：所有权转让冷静期满后，转让双方可以把两人的角色在“所有者 / 管理员”之间交换（完成转让，A2-06）；
--     member_invite 另允许系统程序会话把过期邀请标为 EXPIRED；
--   * support_access_grant 的同意、拒绝、撤销要求 member.manage 写权限（系统程序会话可标过期）；
--   * ownership_transfer 标“已完成”只能由转让双方执行；标“已取消”只能由双方或有成员管理权的人执行；
--   * notification_pref 租户级默认那一行（user_id 为空）的删除也要求 member.manage。
-- app_member_can 只认本租户在任（ACTIVE）成员。只作用于 app_user，平台（app_platform）与认证流程（app_auth）不受影响。
-- =====================================================================

-- ---------- 共用：当前用户能否管理成员 ----------
CREATE FUNCTION app_can_manage_members() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT app_tenant_id() IS NOT NULL AND app_member_can(app_tenant_id(), 'member.manage', 'write')
$$;
REVOKE ALL ON FUNCTION app_can_manage_members() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_can_manage_members() TO app_user;

-- 冷静期已满、当前用户是转让一方，且被改的成员也是转让一方：完成转让时交换两人的角色。
-- new_role 为空时只判“能不能动这一行”（UPDATE 的 USING），否则还要求改成的角色是所有者或管理员（WITH CHECK）
CREATE FUNCTION app_transfer_swap_allowed(target_user uuid, new_role text DEFAULT NULL) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT (new_role IS NULL OR new_role IN ('OWNER', 'ADMIN')) AND EXISTS (
    SELECT 1 FROM ownership_transfer t
     WHERE t.tenant_id = app_tenant_id()
       AND t.status = 'COOLING_OFF' AND t.cooling_off_until IS NOT NULL AND t.cooling_off_until <= now()
       AND app_user_id() IN (t.from_user_id, t.to_user_id)
       AND target_user IN (t.from_user_id, t.to_user_id))
$$;
REVOKE ALL ON FUNCTION app_transfer_swap_allowed(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_transfer_swap_allowed(uuid, text) TO app_user;

-- ---------- membership ----------
CREATE POLICY manager_insert ON membership AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_tenant_id() AND app_can_manage_members());
CREATE POLICY manager_or_transfer_update ON membership AS RESTRICTIVE FOR UPDATE TO app_user
  USING (tenant_id = app_tenant_id() AND (app_can_manage_members() OR app_transfer_swap_allowed(user_id)))
  WITH CHECK (tenant_id = app_tenant_id()
              AND (app_can_manage_members()
                   OR (app_transfer_swap_allowed(user_id, role) AND status = 'ACTIVE' AND suspended_at IS NULL)));
CREATE POLICY manager_delete ON membership AS RESTRICTIVE FOR DELETE TO app_user
  USING (tenant_id = app_tenant_id() AND app_can_manage_members());

-- ---------- role_grant ----------
CREATE POLICY manager_insert ON role_grant AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_tenant_id() AND app_can_manage_members());
CREATE POLICY manager_update ON role_grant AS RESTRICTIVE FOR UPDATE TO app_user
  USING (tenant_id = app_tenant_id() AND app_can_manage_members())
  WITH CHECK (tenant_id = app_tenant_id() AND app_can_manage_members());

-- ---------- member_invite ----------
CREATE POLICY manager_insert ON member_invite AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_tenant_id() AND app_can_manage_members());
CREATE POLICY manager_update ON member_invite AS RESTRICTIVE FOR UPDATE TO app_user
  USING (tenant_id = app_tenant_id() AND (app_can_manage_members() OR (app_is_program_session() AND app_initiator() IS NOT DISTINCT FROM 'SYSTEM')))
  WITH CHECK (tenant_id = app_tenant_id() AND (app_can_manage_members() OR (app_is_program_session() AND app_initiator() IS NOT DISTINCT FROM 'SYSTEM' AND status = 'EXPIRED')));

-- ---------- support_access_grant ----------
CREATE POLICY manager_update ON support_access_grant AS RESTRICTIVE FOR UPDATE TO app_user
  USING (tenant_id = app_tenant_id() AND (app_can_manage_members() OR (app_is_program_session() AND app_initiator() IS NOT DISTINCT FROM 'SYSTEM')))
  WITH CHECK (tenant_id = app_tenant_id() AND (app_can_manage_members() OR (app_is_program_session() AND app_initiator() IS NOT DISTINCT FROM 'SYSTEM' AND status = 'EXPIRED')));

-- ---------- ownership_transfer ----------
CREATE POLICY party_finishes ON ownership_transfer AS RESTRICTIVE FOR UPDATE TO app_user
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id()
              AND (status <> 'COMPLETED' OR app_user_id() IN (from_user_id, to_user_id))
              AND (status <> 'CANCELLED'
                   OR ((app_user_id() IN (from_user_id, to_user_id) OR app_can_manage_members())
                       AND cancelled_by IS NOT DISTINCT FROM app_user_id())));

-- ---------- notification_pref ----------
DROP POLICY own_or_system_delete ON notification_pref;
CREATE POLICY own_or_system_delete ON notification_pref AS RESTRICTIVE FOR DELETE TO app_user
  USING ((user_id IS NULL AND app_member_can(app_tenant_id(), 'member.manage')) OR user_id = app_user_id());

-- ---------- 安全审查补充（同一任务）：所有者与管理员这一档的规则也落到数据库 ----------
-- 上面的策略只判 member.manage，而管理员本身就有这项权限；“管理员不能动所有者和其他管理员”“财务只能由所有者指派
-- （所有者 2026-12-04 裁定）”“所有者只能经转让变更”此前只在应用层。这里用 AFTER 行触发器补上（AFTER：让唯一所有者
-- 索引等原有约束先报错），只约束商户角色 app_user：
--   * 不能新增所有者，不能删除所有者；新增或改成管理员、财务，删除或改动管理员，要求执行人是所有者；
--   * 所有者这一行的角色变化只能是转让交换：冷静期满、执行人是转让一方、只改角色（状态、停用时间、用户不变），
--     且只能“原所有者 → 管理员”“接手方 → 所有者”，反方向（换回去）不行。
CREATE FUNCTION trg_membership_role_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  actor text;
  t     record;
  swap  boolean := false;
BEGIN
  IF current_user <> 'app_user' THEN RETURN NULL; END IF;
  actor := app_member_role(app_tenant_id(), app_user_id());

  IF TG_OP = 'DELETE' THEN
    IF OLD.role = 'OWNER' THEN
      RAISE EXCEPTION '所有者不能被删除，只能经所有权转让变更' USING ERRCODE = '42501';
    END IF;
    IF OLD.role = 'ADMIN' AND actor IS DISTINCT FROM 'OWNER' THEN
      RAISE EXCEPTION '只有所有者能移除管理员' USING ERRCODE = '42501';
    END IF;
    RETURN NULL;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.role = 'OWNER' THEN
      RAISE EXCEPTION '商户不能新增所有者' USING ERRCODE = '42501';
    END IF;
    IF NEW.role IN ('ADMIN', 'FINANCE') AND actor IS DISTINCT FROM 'OWNER' THEN
      RAISE EXCEPTION '只有所有者能新增管理员或财务' USING ERRCODE = '42501';
    END IF;
    RETURN NULL;
  END IF;

  -- UPDATE
  IF OLD.role IS DISTINCT FROM NEW.role AND 'OWNER' IN (OLD.role, NEW.role) THEN
    SELECT from_user_id, to_user_id INTO t FROM ownership_transfer
     WHERE tenant_id = NEW.tenant_id AND status = 'COOLING_OFF'
       AND cooling_off_until IS NOT NULL AND cooling_off_until <= now()
       AND app_user_id() IN (from_user_id, to_user_id);
    swap := FOUND
      AND NEW.user_id = OLD.user_id AND NEW.tenant_id = OLD.tenant_id
      AND NEW.status = OLD.status AND NEW.suspended_at IS NOT DISTINCT FROM OLD.suspended_at
      AND ((OLD.role = 'OWNER' AND NEW.role = 'ADMIN' AND OLD.user_id = t.from_user_id)
        OR (NEW.role = 'OWNER' AND OLD.user_id = t.to_user_id));
    IF NOT swap THEN
      RAISE EXCEPTION '所有者只能经所有权转让变更' USING ERRCODE = '42501';
    END IF;
    RETURN NULL;
  END IF;
  IF OLD.role = 'OWNER' AND actor IS DISTINCT FROM 'OWNER' THEN
    RAISE EXCEPTION '只有所有者本人能改所有者这一行' USING ERRCODE = '42501';
  END IF;
  IF 'ADMIN' IN (OLD.role, NEW.role) AND actor IS DISTINCT FROM 'OWNER' THEN
    RAISE EXCEPTION '只有所有者能任免或改动管理员' USING ERRCODE = '42501';
  END IF;
  IF NEW.role = 'FINANCE' AND OLD.role IS DISTINCT FROM 'FINANCE' AND actor IS DISTINCT FROM 'OWNER' THEN
    RAISE EXCEPTION '只有所有者能指派财务' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER membership_role_guard AFTER INSERT OR UPDATE OR DELETE ON membership
  FOR EACH ROW EXECUTE FUNCTION trg_membership_role_guard();

-- 邀请的“管理员、财务只能由所有者发或撤”目前仍只在应用层：本任务的锁定验收测试要求管理员在库层能发 ADMIN 邀请，
-- 收紧需先改该测试，记为后续事项。

-- notification_pref：0154 的 UPDATE 策略允许任何成员改租户级默认行（含把 user_id 改成自己再删掉，绕过上面的删除限制）。
-- 改为：租户级默认行只有 member.manage 能改；个人行只能本人改；系统程序会话照旧
DROP POLICY own_or_system_update ON notification_pref;
CREATE POLICY own_or_system_update ON notification_pref AS RESTRICTIVE FOR UPDATE TO app_user
  USING (app_is_program_session() OR (user_id IS NULL AND app_member_can(app_tenant_id(), 'member.manage')) OR user_id = app_user_id())
  WITH CHECK (app_is_program_session() OR (user_id IS NULL AND app_member_can(app_tenant_id(), 'member.manage')) OR user_id = app_user_id());

-- ---------- 安全复审补充（同一任务） ----------
-- C-1：成员行的身份列对商户不可改。否则管理员可以在一条语句里删掉自己、把所有者那一行的 user_id 改成自己：
-- 行级安全按语句开始时的快照放行，语句结束后的 AFTER 触发器读到的执行人已是所有者。
CREATE FUNCTION trg_membership_identity_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'app_user'
     AND (NEW.id, NEW.tenant_id, NEW.user_id, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.user_id, OLD.created_at) THEN
    RAISE EXCEPTION '成员行的编号、租户、用户和加入时间不可改' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER membership_identity_immutable BEFORE UPDATE ON membership
  FOR EACH ROW EXECUTE FUNCTION trg_membership_identity_immutable();

-- C-2：所有者变化在提交时核对“这个租户恰好一位所有者”。转让交换只做一半就提交（原所有者已降为管理员、
-- 接手方还没升）会被拒，租户不会落到没有所有者、只能由平台恢复的状态。延迟到提交时检查，
-- 同一事务里先降后升的正常交换不受影响。
CREATE FUNCTION trg_membership_one_owner_at_commit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM membership WHERE tenant_id = NEW.tenant_id AND role = 'OWNER';
  IF n <> 1 THEN
    RAISE EXCEPTION '租户必须恰好有一位所有者（提交时有 % 位）；所有者只能经完整的所有权转让变更', n USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER membership_one_owner_at_commit AFTER UPDATE OF role ON membership
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.role IS DISTINCT FROM NEW.role AND (OLD.role = 'OWNER' OR NEW.role = 'OWNER'))
  EXECUTE FUNCTION trg_membership_one_owner_at_commit();
