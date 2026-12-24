-- =====================================================================
-- 1190_track5_g5_g6_webhook_dispatch.sql · Track 5 v8 Real-Flow Fixes
-- 1. F8-03 / D6-02 / G5-01: edge_record_public_pageview SECURITY DEFINER RPC (app_public + app_user)
--    recording public storefront PAGE_VIEW events with normalized page_path, sanitized utm, and ORGANIC_SEARCH / PAID / SOCIAL / REFERRAL channel attribution;
-- 2. G6-03: tenant_webhook_delivery HTTP delivery status columns (http_status_code, response_excerpt, delivered_at)
--    + g6_list_active_webhooks_for_event & g6_record_webhook_delivery_result SECURITY DEFINER RPCs (app_public + app_user).
-- =====================================================================

ALTER TABLE tenant_webhook_delivery
  ADD COLUMN IF NOT EXISTS http_status_code int,
  ADD COLUMN IF NOT EXISTS response_excerpt text,
  ADD COLUMN IF NOT EXISTS delivered_at     timestamptz;

COMMENT ON COLUMN tenant_webhook_delivery.http_status_code IS 'G6-03 HTTP response status code from merchant HTTPS webhook endpoint (NULL when blocked by SSRF/DNS or dry-run)';
COMMENT ON COLUMN tenant_webhook_delivery.response_excerpt IS 'G6-03 Truncated response excerpt or failure diagnostic reason';
COMMENT ON COLUMN tenant_webhook_delivery.delivered_at IS 'G6-03 Timestamp when 2xx delivery completed';

SELECT analytics_event_ensure_partitions(3);

GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

-- 1. Public storefront PAGE_VIEW recorder (invoked by storefront-worker under app_public or admin under app_user)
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

  v_visitor_hash := encode(
    sha256(
      convert_to(
        to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD') || ':' || v_tenant::text || ':' || v_path || ':' || coalesce(v_ref_host, ''),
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

COMMENT ON FUNCTION edge_record_public_pageview(uuid, text, text, jsonb) IS
  'F8-03/D6-02/G5-01: Records privacy-safe public storefront PAGE_VIEW into analytics_event with sanitized page_path, utm, and referrer channel classification';

REVOKE ALL ON FUNCTION edge_record_public_pageview(uuid, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION edge_record_public_pageview(uuid, text, text, jsonb) TO app_public, app_user;

-- 2. G6-03: List active webhook endpoints for (tenant, event_type) across edge (app_public) & admin (app_user)
CREATE OR REPLACE FUNCTION g6_list_active_webhooks_for_event(
  p_tenant_id  uuid,
  p_event_type text
)
RETURNS TABLE (
  webhook_id         uuid,
  target_url         text,
  signing_secret_ref text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ctx_tenant uuid := app_tenant_id();
  v_tenant     uuid := COALESCE(app_tenant_id(), p_tenant_id);
BEGIN
  IF v_tenant IS NULL OR (v_ctx_tenant IS NOT NULL AND p_tenant_id IS NOT NULL AND p_tenant_id <> v_ctx_tenant) THEN
    RETURN;
  END IF;
  IF p_event_type IS NULL OR p_event_type NOT IN ('inquiry.created', 'payment.received', 'site.published', 'quote.sent') THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT w.id, w.target_url, w.signing_secret_ref
    FROM tenant_webhook_endpoint w
   WHERE w.tenant_id = v_tenant
     AND w.active = true
     AND p_event_type = ANY (w.subscribed_events)
   ORDER BY w.created_at DESC
   LIMIT 20;
END $$;

COMMENT ON FUNCTION g6_list_active_webhooks_for_event(uuid, text) IS
  'G6-03: Lists active tenant HTTPS webhook endpoints subscribed to p_event_type for scoped delivery dispatch';

REVOKE ALL ON FUNCTION g6_list_active_webhooks_for_event(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION g6_list_active_webhooks_for_event(uuid, text) TO app_public, app_user;

-- 3. G6-03: Persist webhook delivery outcome (DELIVERED / FAILED / SIGNED_OUTBOX_QUEUED) & update endpoint status
CREATE OR REPLACE FUNCTION g6_record_webhook_delivery_result(
  p_delivery_id      uuid,
  p_tenant_id        uuid,
  p_webhook_id       uuid,
  p_event_type       text,
  p_payload          jsonb,
  p_signature_header text,
  p_delivery_status  text,
  p_http_status_code int DEFAULT NULL,
  p_response_excerpt text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ctx_tenant uuid := app_tenant_id();
  v_tenant     uuid := COALESCE(app_tenant_id(), p_tenant_id);
  v_id         uuid := COALESCE(p_delivery_id, gen_random_uuid());
BEGIN
  IF v_tenant IS NULL OR (v_ctx_tenant IS NOT NULL AND p_tenant_id IS NOT NULL AND p_tenant_id <> v_ctx_tenant) THEN
    RAISE EXCEPTION 'tenant context mismatch in g6_record_webhook_delivery_result' USING ERRCODE = '42501';
  END IF;
  IF p_event_type NOT IN ('inquiry.created', 'payment.received', 'site.published', 'quote.sent') THEN
    RAISE EXCEPTION 'unsupported webhook event_type: %', p_event_type USING ERRCODE = '22023';
  END IF;
  IF p_delivery_status NOT IN ('SIGNED_OUTBOX_QUEUED', 'DELIVERED', 'FAILED') THEN
    RAISE EXCEPTION 'unsupported webhook delivery_status: %', p_delivery_status USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM tenant_webhook_endpoint w WHERE w.tenant_id = v_tenant AND w.id = p_webhook_id) THEN
    RAISE EXCEPTION 'webhook endpoint not found for tenant' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO tenant_webhook_delivery (
    id,
    tenant_id,
    webhook_id,
    event_type,
    payload,
    signature_header,
    delivery_status,
    http_status_code,
    response_excerpt,
    delivered_at
  ) VALUES (
    v_id,
    v_tenant,
    p_webhook_id,
    p_event_type,
    COALESCE(p_payload, '{}'::jsonb),
    p_signature_header,
    p_delivery_status,
    p_http_status_code,
    CASE WHEN p_response_excerpt IS NULL THEN NULL ELSE left(p_response_excerpt, 500) END,
    CASE WHEN p_delivery_status = 'DELIVERED' THEN now() ELSE NULL END
  );

  UPDATE tenant_webhook_endpoint
     SET last_status_code = COALESCE(p_http_status_code, last_status_code),
         delivery_verified = CASE WHEN p_delivery_status = 'DELIVERED' THEN true ELSE delivery_verified END,
         last_dry_run_at = now(),
         last_dry_run_signature = p_signature_header
   WHERE tenant_id = v_tenant
     AND id = p_webhook_id;

  RETURN v_id;
END $$;

COMMENT ON FUNCTION g6_record_webhook_delivery_result(uuid, uuid, uuid, text, jsonb, text, text, int, text) IS
  'G6-03: Records signed webhook delivery outcome (DELIVERED/FAILED) and updates endpoint last_status_code & delivery_verified';

REVOKE ALL ON FUNCTION g6_record_webhook_delivery_result(uuid, uuid, uuid, text, jsonb, text, text, int, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION g6_record_webhook_delivery_result(uuid, uuid, uuid, text, jsonb, text, text, int, text) TO app_public, app_user;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
