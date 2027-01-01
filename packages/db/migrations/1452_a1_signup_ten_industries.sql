-- A1 / B6：自助开户可选十个行业（与模板、演示站、行业包字典同一份清单，见 packages/core/src/industries.ts）。
--   1. 补齐缺少的六个行业包及其已发布 1.0 版（做法同 0310；幂等，不改已有的行）。
--   2. a1_self_service_provision_workspace 接受全部十个行业：传 NULL 仍是 lighting，未知值以 22023 拒绝（原来静默改成 lighting）；
--      点名的行业已停用、或所开行业没有已发布版本时以 IND01 拒绝（不再有写死的版本兜底）。
-- 除行业取值与版本选取外与 1402 相同；CREATE OR REPLACE 保留原有授权。已有租户不改。

SET LOCAL ROLE app_platform;
INSERT INTO industry_pack (code, names) VALUES
  ('textiles', '{"zh-CN":"纺织服饰","en":"Textiles & Apparel"}'),
  ('electronics', '{"zh-CN":"电子电气","en":"Electronics"}'),
  ('beauty_personal_care', '{"zh-CN":"美妆个护","en":"Beauty & Personal Care"}'),
  ('building_materials', '{"zh-CN":"建筑建材","en":"Building Materials"}'),
  ('auto_parts', '{"zh-CN":"汽车配件","en":"Auto Parts"}'),
  ('packaging', '{"zh-CN":"包装制品","en":"Packaging"}')
ON CONFLICT (code) DO NOTHING;
INSERT INTO pack_version (pack_id, version, status, changelog, published_at)
SELECT p.id, '1.0', 'PUBLISHED', '{"zh-CN":"初始版本","en":"Initial release"}', now()
  FROM industry_pack p
 WHERE p.code IN ('textiles', 'electronics', 'beauty_personal_care', 'building_materials', 'auto_parts', 'packaging')
   -- 只给一个版本都没有的包：运营已建过版本（任何状态）的不插手
   AND NOT EXISTS (SELECT 1 FROM pack_version v WHERE v.pack_id = p.id)
ON CONFLICT (pack_id, version) DO NOTHING;
RESET ROLE;

GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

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
  v_pack    text := coalesce(p_industry_pack, 'lighting');
  v_slug    text := lower(btrim(coalesce(p_workspace_slug, '')));
  v_ref     text := upper(regexp_replace(btrim(coalesce(p_referral_code, '')), '[\s-]', '', 'g'));
  v_site_id uuid;
  v_try     int := 0;
  v_base    text;
  v_version text;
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

  -- 以下两项只管新开的工作台：已有工作台的重复调用在上面已返回，不受行业停用或版本退役影响
  IF v_pack NOT IN ('lighting', 'small_appliance', 'machinery', 'furniture', 'textiles', 'electronics', 'beauty_personal_care', 'building_materials', 'auto_parts', 'packaging') THEN
    RAISE EXCEPTION '行业不在可选清单内' USING ERRCODE = '22023';
  END IF;
  -- 版本只在这里取一次：点名的行业须启用，传 NULL（照旧按 lighting 开户）不看启用开关；两种都须有已发布版本。
  -- 锁住该版本行直到开户提交，运营同时退役时两边排队；锁等到后若它已退役，顺延到下一个已发布版本。
  SELECT v.version INTO v_version FROM industry_pack p JOIN pack_version v ON v.pack_id = p.id
   WHERE p.code = v_pack AND (p.enabled OR p_industry_pack IS NULL) AND v.status = 'PUBLISHED'
   ORDER BY v.published_at DESC, v.version COLLATE "C" DESC
   LIMIT 1
     FOR SHARE OF v;
  IF v_version IS NULL THEN
    RAISE EXCEPTION '该行业暂未开放' USING ERRCODE = 'IND01';
  END IF;

  INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
  VALUES (v_slug, v_name, v_name, 'CN', v_pack, v_version, 'ACTIVE')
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

  -- legal_acceptance 由调用方在同一事务内经 a1_record_signup_legal_acceptance() 写入已确认的生效版本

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

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
