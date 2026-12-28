-- R-046: a5_require_staff now checks the staff member's role for the duties the ruling names. Publishing a price list belongs
-- to PLATFORM_ADMIN; manual top-ups, refund decisions, reversals and adjustments to FINANCE_OPS or PLATFORM_ADMIN;
-- compensation also to OPERATIONS. The duty is told apart by the label each trigger already passes; other labels keep
-- "any staff member" (referral rate and payout, processing activities). Same list as packages/core/src/authz.ts.
-- The system account is stored as PLATFORM_ADMIN but decides none of the money duties (compensation, reversal, manual
-- credit, refund); publishing a price list is not one of those.
CREATE OR REPLACE FUNCTION a5_require_staff(p_staff uuid, p_what text) RETURNS void LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_role   text;
  v_system boolean;
  v_roles text[] := CASE p_what
    WHEN '发布价目表' THEN ARRAY['PLATFORM_ADMIN']
    WHEN '人工入账' THEN ARRAY['PLATFORM_ADMIN', 'FINANCE_OPS']
    WHEN '处理退款申请' THEN ARRAY['PLATFORM_ADMIN', 'FINANCE_OPS']
    WHEN '冲正或调整钱包流水' THEN ARRAY['PLATFORM_ADMIN', 'FINANCE_OPS']
    WHEN '发放补偿额度' THEN ARRAY['PLATFORM_ADMIN', 'FINANCE_OPS', 'OPERATIONS']
  END;
BEGIN
  IF p_staff IS NULL THEN
    RAISE EXCEPTION '%：必须记下操作的员工', p_what;
  END IF;
  SELECT s.role, s.is_system INTO v_role, v_system FROM staff_account s WHERE s.user_id = p_staff;
  IF v_role IS NULL THEN
    RAISE EXCEPTION '%：% 不是平台员工', p_what, p_staff;
  END IF;
  IF v_roles IS NOT NULL AND NOT v_role = ANY (v_roles) THEN
    RAISE EXCEPTION '%：员工角色 % 不能做这件事（R-046）', p_what, v_role USING ERRCODE = '42501';
  END IF;
  IF v_system AND p_what IN ('人工入账', '处理退款申请', '冲正或调整钱包流水', '发放补偿额度') THEN
    RAISE EXCEPTION '%：系统账号不能做这件事（R-046）', p_what USING ERRCODE = '42501';
  END IF;
  IF app_staff_id() IS NOT NULL AND app_staff_id() <> p_staff THEN
    RAISE EXCEPTION '%：记录的员工与当前操作的员工不一致', p_what;
  END IF;
END $$;
