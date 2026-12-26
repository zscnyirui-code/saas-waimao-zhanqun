-- 1355 · A1-11 登录暂停：认证角色只能问“当前这个人的暂停到什么时候”，读不到 login_event。
-- 规则：locked_15m（暂停期间被挡下的尝试）不计数；只数上次成功登录之后的失败；最新一次失败前 15 分钟内满 5 次，暂停到它之后 15 分钟。
-- 不按 p_at 设上界：重叠请求或两台时钟略有差异的服务器记下的失败也要算。
-- 必须是 VOLATILE plpgsql：先拿按人的事务级咨询锁，下一条语句用新快照读，才看得到前一个事务刚提交的失败。
CREATE FUNCTION a1_login_paused_until(p_user_id uuid, p_at timestamptz) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_since  timestamptz;
  v_newest timestamptz;
  v_count  integer;
BEGIN
  IF p_user_id IS NULL OR p_at IS NULL OR p_user_id IS DISTINCT FROM app_user_id() THEN
    RAISE EXCEPTION 'a1_login_paused_until: only for the current user' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('merchant_login_attempt:' || p_user_id::text, 0));
  SELECT max(created_at) INTO v_since FROM login_event
   WHERE user_id = p_user_id AND app = 'ADMIN' AND event IN ('LOGIN', 'RECOVERY_CODE_USED') AND created_at > p_at - interval '30 minutes';
  SELECT max(created_at) INTO v_newest FROM login_event
   WHERE user_id = p_user_id AND app = 'ADMIN' AND event IN ('LOGIN_FAILED', 'MFA_FAILED') AND failure_reason IS DISTINCT FROM 'locked_15m'
     AND created_at > coalesce(v_since, '-infinity') AND created_at > p_at - interval '15 minutes';
  IF v_newest IS NULL THEN RETURN NULL; END IF;
  SELECT count(*) INTO v_count FROM login_event
   WHERE user_id = p_user_id AND app = 'ADMIN' AND event IN ('LOGIN_FAILED', 'MFA_FAILED') AND failure_reason IS DISTINCT FROM 'locked_15m'
     AND created_at > coalesce(v_since, '-infinity') AND created_at > v_newest - interval '15 minutes';
  RETURN CASE WHEN v_count >= 5 THEN v_newest + interval '15 minutes' END;
END $$;
COMMENT ON FUNCTION a1_login_paused_until(uuid, timestamptz) IS 'A1-11 app_auth 专用：当前用户的商户登录暂停到什么时候，没暂停为 NULL；同一人的判断排队';
REVOKE ALL ON FUNCTION a1_login_paused_until(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a1_login_paused_until(uuid, timestamptz) TO app_auth;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a1_login_paused_until(uuid, timestamptz) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
