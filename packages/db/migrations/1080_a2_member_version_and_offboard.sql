-- 1080_a2_member_version_and_offboard.sql
-- Track 2 A2 (#127 ADMIN:/team/member-offboard & #128 ADMIN:/team/roles-invite):
-- 1) membership.version 乐观锁版本号（从 1 起单调递增），防并发角色任免与离任交接互相覆盖；
-- 2) a2_revoke_offboarded_member_sessions(uuid, text)：在成员已被停用或移出本租户后，若其在全平台已无任何在任 ACTIVE 成员身份，立即吊销其活跃 ADMIN 会话（严守 R-037 最小权限）。

ALTER TABLE membership
  ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 1 CHECK (version >= 1);

COMMENT ON COLUMN membership.version IS
  'A2 成员行乐观锁版本号（从 1 起单调递增），用于并发角色变更与成员离任交接的 expectedVersion 核验';

CREATE OR REPLACE FUNCTION a2_revoke_offboarded_member_sessions(
  p_target_user_id uuid,
  p_reason         text DEFAULT 'MEMBER_SUSPENDED'
)
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant_id uuid := app_tenant_id();
  v_actor_id  uuid := app_user_id();
  v_revoked   int  := 0;
BEGIN
  IF v_tenant_id IS NULL OR v_actor_id IS NULL THEN
    RAISE EXCEPTION 'tenant member context required' USING ERRCODE = '42501';
  END IF;

  IF p_reason NOT IN ('MEMBER_SUSPENDED', 'MEMBER_REMOVED') THEN
    RAISE EXCEPTION 'unsupported session revocation reason: %', p_reason USING ERRCODE = '22023';
  END IF;

  IF NOT app_member_can(v_tenant_id, 'member.manage', 'write') THEN
    RAISE EXCEPTION 'member.manage write permission required' USING ERRCODE = '42501';
  END IF;

  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'target user_id is required' USING ERRCODE = '22023';
  END IF;

  -- 调用方必须在同一事务内先将该成员停用（SUSPENDED）或从本租户移除，禁止对仍在任成员误调
  IF EXISTS (
    SELECT 1
      FROM membership m
     WHERE m.tenant_id = v_tenant_id
       AND m.user_id = p_target_user_id
       AND m.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'target member is still active in current tenant' USING ERRCODE = '22023';
  END IF;

  -- 若该用户在其他租户仍有 ACTIVE 成员身份，则保留其跨租户登录会话（本租户访问已由 membership 状态即时阻断）；
  -- 若其在全平台已无任何在任成员身份，则立即吊销全部未过期的 ADMIN 会话。
  IF NOT EXISTS (
    SELECT 1
      FROM membership m
     WHERE m.user_id = p_target_user_id
       AND m.status = 'ACTIVE'
  ) THEN
    UPDATE session
       SET revoked_at = now(),
           revoked_reason = p_reason
     WHERE user_id = p_target_user_id
       AND app = 'ADMIN'
       AND revoked_at IS NULL;
    GET DIAGNOSTICS v_revoked = ROW_COUNT;
  END IF;

  RETURN v_revoked;
END;
$$;

COMMENT ON FUNCTION a2_revoke_offboarded_member_sessions(uuid, text) IS
  'Track 2 A2: 成员离任停用或移出后，最小权限吊销已无任何在任租户身份的活跃 ADMIN 会话（R-037 合规）';

REVOKE ALL ON FUNCTION a2_revoke_offboarded_member_sessions(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a2_revoke_offboarded_member_sessions(uuid, text) TO app_user;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a2_revoke_offboarded_member_sessions(uuid, text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
