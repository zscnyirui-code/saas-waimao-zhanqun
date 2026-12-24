-- 1164 · I7-05 官网邀请页核验商户推荐码：注册角色只能问“这个码存不存在”，读不到它属于哪个租户。
CREATE FUNCTION i7_referral_code_exists(p_code text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM referral_code WHERE code = p_code);
$$;
COMMENT ON FUNCTION i7_referral_code_exists(text) IS 'I7-05 app_auth 只读 RPC：推荐码是否存在，不返回所属租户';
REVOKE ALL ON FUNCTION i7_referral_code_exists(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION i7_referral_code_exists(text) TO app_auth;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION i7_referral_code_exists(text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
