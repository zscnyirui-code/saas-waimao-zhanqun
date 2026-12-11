-- PostgreSQL 对 SELECT ... FOR SHARE 也检查 UPDATE 的 USING。
-- 商户业务在验权前锁住本人和租户，不能要求 EDITOR、SALES 先有成员管理权限。
-- 只让在职本人这一行参与锁定，保留 1006 的租户隔离和 UPDATE WITH CHECK。
ALTER POLICY manager_or_transfer_update ON membership
  USING (tenant_id = app_tenant_id() AND (
    app_can_manage_members() OR app_transfer_swap_allowed(user_id)
    OR (user_id = app_user_id() AND status = 'ACTIVE')
  ));

-- 行锁不触发 UPDATE 触发器。真实写入仍须满足 1006 对旧行的原始资格；
-- 即使是本人也不能借锁定资格修改成员。所有者转让和平台操作仍走原有规则。
CREATE FUNCTION trg_membership_update_actor_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'app_user' THEN RETURN NEW; END IF;
  IF (app_can_manage_members() OR app_transfer_swap_allowed(OLD.user_id)) IS NOT TRUE THEN
    RAISE EXCEPTION '修改成员需要成员管理权限或有效的所有权转让' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION trg_membership_update_actor_guard() FROM PUBLIC;
CREATE TRIGGER membership_update_actor_guard BEFORE UPDATE ON membership
  FOR EACH ROW EXECUTE FUNCTION trg_membership_update_actor_guard();
