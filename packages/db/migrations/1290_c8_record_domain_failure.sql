-- =====================================================================
-- 1290_c8_record_domain_failure.sql · C8-06 一次没通过的检查要把原因留下来
-- 商户角色不能把自己的域名推到“异常”（0450 的触发器），后台进程也没有平台角色；
-- 这里只给一个函数：本租户、有域名管理写权限的成员，记下 DNS 检查没通过的原因。
-- =====================================================================

GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE OR REPLACE FUNCTION c8_record_domain_failure(p_domain_id uuid, p_reason text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n int;
BEGIN
  IF app_tenant_id() IS NULL
     OR p_reason IS NULL OR p_reason NOT IN ('DNS_RECORD_MISMATCH', 'CAA_RESTRICTED')
     OR NOT app_member_can(app_tenant_id(), 'domain.manage', 'write') THEN
    RETURN false;
  END IF;
  -- 已生效和已解绑的域名不动
  UPDATE site_domain
     SET status = 'FAILED', failure_reason = p_reason
   WHERE tenant_id = app_tenant_id() AND id = p_domain_id AND status IN ('PENDING_DNS', 'VERIFYING', 'FAILED');
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END $$;

COMMENT ON FUNCTION c8_record_domain_failure(uuid, text) IS
  'C8-06: records why the DNS check of one of the caller''s own, not yet live domains failed';

REVOKE ALL ON FUNCTION c8_record_domain_failure(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION c8_record_domain_failure(uuid, text) TO app_user;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
