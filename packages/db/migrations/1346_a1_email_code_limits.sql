-- 1346 · A1-11 邮箱验证码限额：认证角色只能问“这个邮箱最早什么时候能再要一个验证码”，读不到 login_event。
-- 参数是登录邮箱的 SHA-256；有没有账号答案一样。规则：15 分钟内最多发 5 个（上次用验证码登录成功之后算起）；没发出去的（failure_reason = 'mail_failed' 的补记行，时间同预订行）退回名额；一小时内输错满 15 次，从最新一次起停 15 分钟。
-- locked_15m 也算（账号暂停期间的错误尝试）。VOLATILE：先拿按邮箱的事务级咨询锁，再用新快照读。
CREATE FUNCTION a1_email_code_refused_until(p_identifier_hash bytea, p_at timestamptz) RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_since  timestamptz;
  v_unsent integer;
  v_fifth  timestamptz;
  v_newest timestamptz;
  v_count  integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('merchant_email_code:' || encode(p_identifier_hash, 'hex'), 0));
  -- 用验证码登录成功说明收件人就是本人：之前发过的不再计
  SELECT max(created_at) INTO v_since FROM login_event
   WHERE identifier_hash = p_identifier_hash AND app = 'ADMIN' AND event = 'LOGIN' AND method = 'EMAIL_CODE'
     AND created_at > p_at - interval '15 minutes';
  SELECT count(*) INTO v_unsent FROM login_event
   WHERE identifier_hash = p_identifier_hash AND app = 'ADMIN' AND event = 'CODE_SENT' AND method = 'EMAIL_CODE'
     AND failure_reason = 'mail_failed' AND created_at > p_at - interval '15 minutes' AND created_at > coalesce(v_since, '-infinity');
  -- 跳过的个数随没发出去的次数加大：实际发出的满 5 个才算满
  SELECT created_at INTO v_fifth FROM login_event
   WHERE identifier_hash = p_identifier_hash AND app = 'ADMIN' AND event = 'CODE_SENT' AND method = 'EMAIL_CODE'
     AND failure_reason IS NULL AND created_at > p_at - interval '15 minutes' AND created_at > coalesce(v_since, '-infinity')
   ORDER BY created_at DESC OFFSET 4 + v_unsent LIMIT 1;
  SELECT max(created_at) INTO v_newest FROM login_event
   WHERE identifier_hash = p_identifier_hash AND app = 'ADMIN' AND event = 'LOGIN_FAILED' AND method = 'EMAIL_CODE'
     AND failure_reason IN ('wrong_code', 'locked_15m') AND created_at > p_at - interval '15 minutes';
  SELECT count(*) INTO v_count FROM login_event
   WHERE identifier_hash = p_identifier_hash AND app = 'ADMIN' AND event = 'LOGIN_FAILED' AND method = 'EMAIL_CODE'
     AND failure_reason IN ('wrong_code', 'locked_15m') AND created_at > v_newest - interval '1 hour';
  -- greatest() 忽略 NULL；两条都没到就是 NULL
  RETURN greatest(v_fifth + interval '15 minutes', CASE WHEN v_count >= 15 THEN v_newest + interval '15 minutes' END);
END $$;
COMMENT ON FUNCTION a1_email_code_refused_until(bytea, timestamptz) IS 'A1-11 app_auth 专用：这个邮箱最早什么时候能再要一个登录验证码，现在就能要为 NULL；同一邮箱的判断排队';
REVOKE ALL ON FUNCTION a1_email_code_refused_until(bytea, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a1_email_code_refused_until(bytea, timestamptz) TO app_auth;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a1_email_code_refused_until(bytea, timestamptz) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
