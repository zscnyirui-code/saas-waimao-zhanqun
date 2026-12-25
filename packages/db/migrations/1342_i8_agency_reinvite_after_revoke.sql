-- 1342_i8_agency_reinvite_after_revoke.sql · I8-01 / I8-04
-- 与 1162 相同，只改最后的条件：APPROVED 的邀请只在它给出的访问权还在时才算定局。
-- 商户撤销之后，新邀请重新打开，要商户在 /partners 再次同意；这里不建任何授权，旧的授权记录与审计日志原样保留。
-- 函数属于 app_platform，由它自己替换，原来的属主与授权不变；替换需要的 CREATE 权限只在本事务里临时给。
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;
CREATE OR REPLACE FUNCTION a2_agency_invite_save(p_email text, p_company text, p_agency text, p_scope text, p_bps int, p_status text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'user context required' USING ERRCODE = '42501'; END IF;
  IF p_status NOT IN ('SENT', 'FAILED') THEN RAISE EXCEPTION 'agency_invite_status' USING ERRCODE = '22023'; END IF;
  -- 先锁住已有的邀请：与商户同时点同意时，下面的条件要看到同意之后的授权。
  PERFORM 1 FROM agency_client_invite WHERE agency_user_id = app_user_id() AND client_email = lower(p_email) FOR UPDATE;
  INSERT INTO agency_client_invite (agency_user_id, agency_name, client_email, company_name, access_scope, revenue_share_bps, status)
  VALUES (app_user_id(), p_agency, lower(p_email), p_company, p_scope, p_bps, p_status)
  ON CONFLICT (agency_user_id, client_email) DO UPDATE
    -- 换新 id：页面上旧的同意按钮只带旧 id，不能用来同意它没显示过的新条款。
    SET id = gen_random_uuid(), agency_name = excluded.agency_name, company_name = excluded.company_name, access_scope = excluded.access_scope,
        revenue_share_bps = excluded.revenue_share_bps, status = excluded.status
    WHERE agency_client_invite.status <> 'APPROVED'
       OR NOT EXISTS (SELECT 1 FROM partner_agency_link l
                       WHERE l.tenant_id = agency_client_invite.client_tenant_id AND l.agency_user_id = agency_client_invite.agency_user_id
                         AND l.status = 'ACTIVE' AND l.membership_id IS NOT NULL);
END $$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
