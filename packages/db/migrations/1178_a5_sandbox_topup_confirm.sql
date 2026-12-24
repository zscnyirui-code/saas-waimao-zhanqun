-- 1178_a5_sandbox_topup_confirm.sql
-- 沙盒支付确认：把本租户一笔 provider = 'sandbox' 的待支付充值标为已入账。
-- 应用角色对 topup 只有读和新建（0151），入账是平台的事，所以走这个只认沙盒单据的函数；真实通道的单据它碰不到。
-- 只有 PENDING 能变成 CREDITED，余额由 0151 的触发器记一条 TOPUP 流水：重复确认、并发确认都只入账一次。
CREATE FUNCTION a5_confirm_sandbox_topup(p_payment_id text)
RETURNS TABLE (topup_id uuid, status text, credited_at timestamptz, newly_credited boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := app_tenant_id();
  v_new    boolean;
BEGIN
  IF v_tenant IS NULL OR NOT EXISTS (
    SELECT 1 FROM membership m
     WHERE m.tenant_id = v_tenant AND m.user_id = app_user_id() AND m.status = 'ACTIVE' AND m.role IN ('OWNER', 'ADMIN', 'FINANCE')
  ) THEN
    RAISE EXCEPTION 'finance role in this workspace required' USING ERRCODE = '42501';
  END IF;

  UPDATE topup t SET status = 'CREDITED'
   WHERE t.tenant_id = v_tenant AND t.method = 'ONLINE' AND t.provider = 'sandbox'
     AND t.provider_payment_id = p_payment_id AND t.status = 'PENDING';
  v_new := FOUND;

  RETURN QUERY
    SELECT t.id, t.status, t.credited_at, v_new FROM topup t
     WHERE t.tenant_id = v_tenant AND t.method = 'ONLINE' AND t.provider = 'sandbox' AND t.provider_payment_id = p_payment_id;
END $$;

REVOKE ALL ON FUNCTION a5_confirm_sandbox_topup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a5_confirm_sandbox_topup(text) TO app_user;
GRANT EXECUTE ON FUNCTION app_user_id() TO app_platform;

-- 换属主要求新属主在 schema 上有 CREATE，只在本事务里临时给
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a5_confirm_sandbox_topup(text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
