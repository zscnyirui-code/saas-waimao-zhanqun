-- =====================================================================
-- FIX-A2-MEMBER-RLS（ADM-SET 安全预审）：成员相关表的写入在数据库层要求成员管理权
-- 原 0110 / 0154 对 membership、role_grant、member_invite、support_access_grant、ownership_transfer、
-- notification_pref 只按租户隔离：应用层守卫一旦漏掉（新仓库函数忘了校验、或别处出现 SQL 注入），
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
              AND (app_can_manage_members() OR app_transfer_swap_allowed(user_id, role)));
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
  USING (tenant_id = app_tenant_id() AND (app_can_manage_members() OR app_is_program_session()))
  WITH CHECK (tenant_id = app_tenant_id() AND (app_can_manage_members() OR (app_is_program_session() AND status = 'EXPIRED')));

-- ---------- support_access_grant ----------
CREATE POLICY manager_update ON support_access_grant AS RESTRICTIVE FOR UPDATE TO app_user
  USING (tenant_id = app_tenant_id() AND (app_can_manage_members() OR app_is_program_session()))
  WITH CHECK (tenant_id = app_tenant_id() AND (app_can_manage_members() OR (app_is_program_session() AND status = 'EXPIRED')));

-- ---------- ownership_transfer ----------
CREATE POLICY party_finishes ON ownership_transfer AS RESTRICTIVE FOR UPDATE TO app_user
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id()
              AND (status <> 'COMPLETED' OR app_user_id() IN (from_user_id, to_user_id))
              AND (status <> 'CANCELLED' OR app_user_id() IN (from_user_id, to_user_id) OR app_can_manage_members()));

-- ---------- notification_pref ----------
DROP POLICY own_or_system_delete ON notification_pref;
CREATE POLICY own_or_system_delete ON notification_pref AS RESTRICTIVE FOR DELETE TO app_user
  USING ((user_id IS NULL AND app_member_can(app_tenant_id(), 'member.manage')) OR user_id = app_user_id());
