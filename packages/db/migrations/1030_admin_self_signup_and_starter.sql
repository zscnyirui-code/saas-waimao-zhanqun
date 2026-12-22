-- =====================================================================
-- 1030_admin_self_signup_and_starter.sql · 商户自助开户建租户与新租户样板初始化通道
-- 依据：ADR-0009 开放注册（无需邀请码，推荐码选填）、R-037 SECURITY DEFINER 最小权限函数。
-- =====================================================================

CREATE OR REPLACE FUNCTION a1_self_service_provision_workspace(
  p_email            text,
  p_workspace_name   text,
  p_workspace_slug   text DEFAULT NULL,
  p_industry_pack    text DEFAULT 'lighting',
  p_preferred_locale text DEFAULT 'zh-CN',
  p_referral_code    text DEFAULT NULL,
  OUT out_tenant_id        uuid,
  OUT out_user_id          uuid,
  OUT out_workspace_slug   text,
  OUT out_workspace_name   text,
  OUT out_referral_bound   boolean,
  OUT out_referral_reason  text
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_email   text := lower(btrim(coalesce(p_email, '')));
  v_name    text := btrim(coalesce(p_workspace_name, ''));
  v_locale  text := CASE WHEN p_preferred_locale IN ('zh-CN', 'en', 'vi') THEN p_preferred_locale ELSE 'zh-CN' END;
  v_pack    text := CASE WHEN p_industry_pack IN ('lighting', 'appliances') THEN p_industry_pack ELSE 'lighting' END;
  v_slug    text := lower(btrim(coalesce(p_workspace_slug, '')));
  v_ref     text := upper(regexp_replace(btrim(coalesce(p_referral_code, '')), '[\s-]', '', 'g'));
  v_site_id uuid;
  v_try     int := 0;
  v_base    text;
BEGIN
  IF v_email = '' OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' THEN
    RAISE EXCEPTION '工作邮箱格式无效' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_name) < 2 OR char_length(v_name) > 120 THEN
    v_name := split_part(v_email, '@', 1) || ' Workspace';
  END IF;

  out_referral_bound := false;
  out_referral_reason := NULL;

  PERFORM set_config('app.lookup_email', v_email, true);
  SELECT u.id INTO out_user_id FROM user_account u WHERE lower(u.email) = v_email LIMIT 1;

  IF out_user_id IS NULL THEN
    INSERT INTO user_account (email, display_name, preferred_locale, email_verified_at)
    VALUES (v_email, left(v_name, 80), v_locale, now())
    RETURNING id INTO out_user_id;
  ELSE
    UPDATE user_account
       SET email_verified_at = coalesce(email_verified_at, now())
     WHERE id = out_user_id;
  END IF;

  -- 若显式传入了 workspace_slug，严格检查是否与其它租户冲突
  IF v_slug <> '' THEN
    IF v_slug !~ '^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$' THEN
      RAISE EXCEPTION '工作台标识格式不合法' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM tenant t WHERE t.slug = v_slug) THEN
      -- 如果该租户本就是此用户的活跃租户则幂等返回，否则报唯一键冲突
      SELECT t.id, t.slug, t.display_name_zh
        INTO out_tenant_id, out_workspace_slug, out_workspace_name
        FROM tenant t
        JOIN membership m ON m.tenant_id = t.id
       WHERE t.slug = v_slug AND m.user_id = out_user_id AND m.status = 'ACTIVE'
       LIMIT 1;
      IF out_tenant_id IS NOT NULL THEN
        RETURN;
      END IF;
      RAISE EXCEPTION '工作台子域名标识已被占用' USING ERRCODE = '23505';
    END IF;
  ELSE
    -- 未指定 slug（例如登录自动建档）：若已有活跃租户直接复用
    SELECT t.id, t.slug, t.display_name_zh
      INTO out_tenant_id, out_workspace_slug, out_workspace_name
      FROM membership m
      JOIN tenant t ON t.id = m.tenant_id
     WHERE m.user_id = out_user_id AND m.status = 'ACTIVE' AND t.status IN ('ACTIVE', 'ONBOARDING')
     ORDER BY m.created_at ASC
     LIMIT 1;
    IF out_tenant_id IS NOT NULL THEN
      RETURN;
    END IF;

    v_base := regexp_replace(lower(split_part(v_email, '@', 1)), '[^a-z0-9]+', '-', 'g');
    v_base := regexp_replace(v_base, '^-+|-+$', '', 'g');
    IF char_length(v_base) < 3 THEN
      v_base := 'merchant';
    END IF;
    v_base := left(v_base, 20);
    LOOP
      v_slug := v_base || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
      EXIT WHEN NOT EXISTS (SELECT 1 FROM tenant t WHERE t.slug = v_slug);
      v_try := v_try + 1;
      IF v_try > 15 THEN
        RAISE EXCEPTION '无法生成唯一工作台标识' USING ERRCODE = '23505';
      END IF;
    END LOOP;
  END IF;

  INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
  VALUES (v_slug, v_name, v_name, 'CN', v_pack, '1.0', 'ACTIVE')
  RETURNING id, slug, display_name_zh INTO out_tenant_id, out_workspace_slug, out_workspace_name;

  INSERT INTO membership (tenant_id, user_id, role, status)
  VALUES (out_tenant_id, out_user_id, 'OWNER', 'ACTIVE');

  INSERT INTO company_profile (tenant_id, business_models, target_markets, intro_zh)
  VALUES (out_tenant_id, ARRAY['OEM', 'ODM'], ARRAY['US', 'DE', 'GB'], v_name)
  ON CONFLICT (tenant_id) DO NOTHING;

  INSERT INTO site (tenant_id, default_locale, locales, status)
  VALUES (out_tenant_id, 'en', ARRAY['en'], 'DRAFT')
  ON CONFLICT (tenant_id) DO NOTHING
  RETURNING id INTO v_site_id;

  INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by)
  VALUES
    (out_tenant_id, 'TERMS', 'v2.0', out_user_id),
    (out_tenant_id, 'PRIVACY', 'v2.0', out_user_id),
    (out_tenant_id, 'DPA', 'v2.0', out_user_id),
    (out_tenant_id, 'AUP', 'v1.1', out_user_id)
  ON CONFLICT (tenant_id, doc_type, doc_version) DO NOTHING;

  IF v_ref <> '' THEN
    BEGIN
      INSERT INTO referral (tenant_id, referred_tenant_id, code)
      VALUES (out_tenant_id, out_tenant_id, v_ref);
      out_referral_bound := true;
    EXCEPTION
      WHEN SQLSTATE 'RF001' THEN out_referral_reason := 'NOT_FOUND';
      WHEN SQLSTATE 'RF002' THEN out_referral_reason := 'SELF_REFERRAL';
      WHEN SQLSTATE 'RF003' THEN out_referral_reason := 'SHARED_MEMBER';
      WHEN SQLSTATE 'RF004' THEN out_referral_reason := 'SAME_LEGAL_NAME';
      WHEN SQLSTATE 'RF005' THEN out_referral_reason := 'REFERRER_NOT_ACTIVE';
      WHEN SQLSTATE 'RF006' THEN out_referral_reason := 'CYCLE';
      WHEN SQLSTATE 'RF007' THEN out_referral_reason := 'WINDOW_EXPIRED';
      WHEN OTHERS THEN out_referral_reason := 'INVALID_CODE';
    END;
  END IF;

  INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
  VALUES (
    out_tenant_id,
    'USER',
    out_user_id,
    'tenant.self_signup.provisioned',
    'tenant',
    out_tenant_id,
    jsonb_build_object('slug', out_workspace_slug, 'industry_pack', v_pack, 'referral_bound', out_referral_bound)
  );
END $$;

COMMENT ON FUNCTION a1_self_service_provision_workspace(text, text, text, text, text, text) IS
  'ADR-0009 开放注册自助创建企业租户、OWNER 成员、初始站点草稿与协议签署记录；属主 app_platform，仅授 app_auth 调用';

REVOKE ALL ON FUNCTION a1_self_service_provision_workspace(text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a1_self_service_provision_workspace(text, text, text, text, text, text) TO app_auth;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a1_self_service_provision_workspace(text, text, text, text, text, text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
