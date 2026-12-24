-- 1186_i8_agency_statement_excludes_sandbox.sql · I8-01
-- 与 1162 相同，只多一条：沙盒测试扣费（1178）没有真实收款，不进代理商分润基数。
-- 沙盒余额只能由 task_key = 'sandbox.test_charge' 的扣费花掉（1178 的 sandbox_credit_guard），所以这一条就覆盖了全部沙盒消耗。
-- 函数属于 app_platform，由它自己替换，原来的属主与授权不变；替换需要的 CREATE 权限只在本事务里临时给。
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;
CREATE OR REPLACE FUNCTION a2_agency_statement(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (company text, currency text, basis_micros bigint, revenue_share_bps int, share_micros bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(t.display_name_zh, t.legal_name), c.currency, sum(c.amount_micros)::bigint, l.revenue_share_bps,
         (sum(c.amount_micros) * l.revenue_share_bps / 10000)::bigint
    FROM partner_agency_link l
    JOIN membership m ON m.id = l.membership_id AND m.status = 'ACTIVE'
    JOIN tenant t ON t.id = l.tenant_id
    JOIN usage_charge c ON c.tenant_id = l.tenant_id AND c.occurred_at >= greatest(p_from, l.accepted_at) AND c.occurred_at < p_to
     AND c.task_key <> 'sandbox.test_charge'
   WHERE l.status = 'ACTIVE' AND l.agency_user_id = app_user_id()
   GROUP BY l.id, t.id, c.currency
   ORDER BY 1, 2
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
