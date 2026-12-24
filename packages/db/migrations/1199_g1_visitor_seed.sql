-- ----------------------------------------------------------------------------
-- 1199_g1_visitor_seed.sql · 访客去重按来源地址与浏览器标识（G1-02、G1-05）
-- 1190 里的访客哈希只含页面路径与来源域名：同一页的两个浏览器算一位，一个浏览器看两页算两位。
-- 签名与授权不变。
-- ----------------------------------------------------------------------------
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE OR REPLACE FUNCTION edge_record_public_pageview(
  p_site_id   uuid,
  p_page_path text,
  p_referrer  text,
  p_utm       jsonb DEFAULT '{}'::jsonb
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ctx_tenant     uuid := app_tenant_id();
  v_tenant         uuid;
  v_default_locale text;
  v_path           text;
  v_utm            jsonb := '{}'::jsonb;
  v_k              text;
  v_raw_ref        text;
  v_ref_host       text;
  v_medium         text;
  v_channel        text;
  v_seg            text;
  v_locale         text;
  v_visitor_hash   text;
BEGIN
  IF p_site_id IS NOT NULL THEN
    SELECT s.tenant_id, s.default_locale
      INTO v_tenant, v_default_locale
      FROM site s
     WHERE s.id = p_site_id
     LIMIT 1;
  END IF;

  IF v_tenant IS NULL THEN
    SELECT s.tenant_id, s.default_locale
      INTO v_tenant, v_default_locale
      FROM site s
     WHERE s.tenant_id = COALESCE(v_ctx_tenant, p_site_id)
     ORDER BY s.created_at ASC
     LIMIT 1;
  END IF;

  IF v_tenant IS NULL THEN
    SELECT t.id
      INTO v_tenant
      FROM tenant t
     WHERE t.id = COALESCE(v_ctx_tenant, p_site_id)
     LIMIT 1;
  END IF;

  IF v_tenant IS NULL OR (v_ctx_tenant IS NOT NULL AND v_tenant <> v_ctx_tenant) THEN
    RETURN false;
  END IF;

  v_path := split_part(split_part(btrim(coalesce(p_page_path, '/')), '?', 1), '#', 1);
  IF v_path = '' THEN
    v_path := '/';
  ELSIF left(v_path, 1) <> '/' THEN
    v_path := '/' || v_path;
  END IF;
  IF length(v_path) > 1 AND right(v_path, 1) = '/' THEN
    v_path := left(v_path, length(v_path) - 1);
  END IF;
  v_path := left(v_path, 1024);
  IF v_path !~ '^/[^?#[:space:]]*$' THEN
    RETURN false;
  END IF;

  IF p_utm IS NOT NULL AND jsonb_typeof(p_utm) = 'object' THEN
    FOREACH v_k IN ARRAY ARRAY['source', 'medium', 'campaign', 'term', 'content'] LOOP
      IF jsonb_typeof(p_utm -> v_k) = 'string' AND length(btrim(p_utm ->> v_k)) > 0 THEN
        v_utm := v_utm || jsonb_build_object(v_k, left(btrim(p_utm ->> v_k), 200));
      END IF;
    END LOOP;
  END IF;

  v_raw_ref := lower(regexp_replace(regexp_replace(btrim(coalesce(p_referrer, '')), '^https?://', '', 'i'), '[/:?#].*$', ''));
  IF length(v_raw_ref) <= 253 AND v_raw_ref ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' THEN
    v_ref_host := v_raw_ref;
  ELSE
    v_ref_host := NULL;
  END IF;

  v_medium := lower(coalesce(v_utm ->> 'medium', ''));
  IF v_medium IN ('cpc', 'ppc', 'paid', 'paid_social', 'display') THEN
    v_channel := 'PAID';
  ELSIF v_ref_host IS NOT NULL AND v_ref_host ~ '(^|\.)(google|bing|yahoo|duckduckgo|yandex|baidu)\.' THEN
    v_channel := 'ORGANIC_SEARCH';
  ELSIF v_medium = 'social' OR (v_ref_host IS NOT NULL AND v_ref_host ~ '(^|\.)(linkedin|facebook|instagram|youtube|tiktok|twitter|x|t\.co)\.') THEN
    v_channel := 'SOCIAL';
  ELSIF v_medium = 'email' THEN
    v_channel := 'EMAIL';
  ELSIF v_ref_host IS NOT NULL THEN
    v_channel := 'REFERRAL';
  ELSE
    v_channel := 'DIRECT';
  END IF;

  v_seg := split_part(substr(v_path, 2), '/', 1);
  IF v_seg <> '' AND v_seg = ANY (app_site_locales()) THEN
    v_locale := v_seg;
  ELSIF v_default_locale IS NOT NULL AND v_default_locale = ANY (app_site_locales()) THEN
    v_locale := v_default_locale;
  ELSE
    v_locale := NULL;
  END IF;

  -- G1-02：服务端用当日的盐、来源地址与浏览器标识算出种子，经事务级设置传入；原始值不进库。
  -- 旧版服务不设置它，仍按页面路径与来源域名计算。
  v_visitor_hash := encode(
    sha256(
      convert_to(
        to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD') || ':' || v_tenant::text || ':'
          || coalesce(nullif(current_setting('app.visitor_seed', true), ''), v_path || ':' || coalesce(v_ref_host, '')),
        'UTF8'
      )
    ),
    'hex'
  );

  INSERT INTO analytics_event (
    tenant_id,
    event_type,
    visitor_hash,
    channel,
    referrer_host,
    utm,
    page_path,
    locale
  ) VALUES (
    v_tenant,
    'PAGE_VIEW',
    v_visitor_hash,
    v_channel,
    v_ref_host,
    v_utm,
    v_path,
    v_locale
  );

  RETURN true;
END $$;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
