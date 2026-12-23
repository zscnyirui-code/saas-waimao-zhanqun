-- =====================================================================
-- 1130_r3r4_growth_evidence.sql · Track 5 (D6 / G5 / G6) follow-up to 1110
-- 1. trade_show_lead.capture_key: durable identity of one capture, so a retry adds nothing;
-- 2. search_query_metric: page deletion no longer nulls tenant_id; provider-verified claims that came from a form are downgraded;
-- 3. g6_export_open_api_dataset: tenant export authorised by the API key itself, for the admin process (app_auth only).
-- =====================================================================

ALTER TABLE trade_show_lead ADD COLUMN capture_key text CHECK (capture_key ~ '^[0-9a-f]{64}$');
CREATE UNIQUE INDEX trade_show_lead_capture_key_uq ON trade_show_lead (tenant_id, capture_key) WHERE capture_key IS NOT NULL;
COMMENT ON COLUMN trade_show_lead.capture_key IS 'D6 SHA-256 of the submitted capture fields; the same submission is stored once. NULL on rows from before 1130';

ALTER TABLE search_query_metric
  DROP CONSTRAINT search_query_metric_bound_page_fk,
  ADD CONSTRAINT search_query_metric_bound_page_fk
    FOREIGN KEY (tenant_id, bound_page_id) REFERENCES page (tenant_id, id) ON DELETE SET NULL (bound_page_id);

SET LOCAL ROLE app_platform;
-- No provider import exists yet: every "verified" row was typed into the form
UPDATE search_query_metric SET telemetry_provenance = 'MANUAL_UNVERIFIED' WHERE telemetry_provenance IN ('GSC_VERIFIED', 'BING_VERIFIED');
-- Advice generated before 1110 made unsupported certification claims
UPDATE search_query_metric SET optimization_hint = NULL WHERE telemetry_provenance = 'LEGACY_UNSOURCED';
RESET ROLE;

CREATE FUNCTION g6_export_open_api_dataset(p_key_sha256 text, p_dataset text)
RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT k.tenant_id INTO v_tenant
    FROM tenant_open_api_key k
   WHERE k.key_sha256 = p_key_sha256
     AND k.revoked_at IS NULL
     AND replace(p_dataset, '-', '_') || ':read' = ANY (k.scopes);
  IF v_tenant IS NULL THEN
    RETURN;
  END IF;

  IF p_dataset = 'products' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT p.sku, p.model_no, p.name_zh, p.slug, p.status
        FROM product p WHERE p.tenant_id = v_tenant ORDER BY p.created_at DESC LIMIT 1000) r;
  ELSIF p_dataset = 'quotes' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT q.number, q.kind, q.status, q.currency, q.total_minor::text AS total_minor, q.incoterm, q.created_at
        FROM quote q WHERE q.tenant_id = v_tenant ORDER BY q.created_at DESC LIMIT 1000) r;
  ELSIF p_dataset = 'trade-show-leads' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT l.buyer_name, l.buyer_company, l.buyer_email, l.buyer_country, l.country_verified, l.source_method, l.created_at
        FROM trade_show_lead l WHERE l.tenant_id = v_tenant ORDER BY l.created_at DESC LIMIT 1000) r;
  ELSIF p_dataset = 'inquiries' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT i.id, i.channel, i.buyer_name, i.buyer_company, i.buyer_country, i.subject, i.created_at
        FROM inquiry i WHERE i.tenant_id = v_tenant ORDER BY i.created_at DESC LIMIT 1000) r;
  END IF;
END $$;
COMMENT ON FUNCTION g6_export_open_api_dataset(text, text) IS
  'G6-02 rows of one dataset for the tenant that owns an active key holding that dataset''s scope; no rows otherwise';
REVOKE ALL ON FUNCTION g6_export_open_api_dataset(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION g6_export_open_api_dataset(text, text) TO app_auth;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION g6_export_open_api_dataset(text, text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
