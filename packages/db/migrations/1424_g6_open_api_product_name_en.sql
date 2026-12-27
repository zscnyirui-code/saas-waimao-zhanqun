-- =====================================================================
-- 1424 · G6-02 open API products carry the English name
-- Same function as 1193 with one added field, name_en (the English product copy title); signature, owner,
-- grants and key and scope checks are unchanged.
-- =====================================================================

GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE OR REPLACE FUNCTION g6_export_open_api_dataset(p_key_sha256 text, p_dataset text)
RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_hash   text := lower(btrim(coalesce(p_key_sha256, '')));
  v_tenant uuid;
BEGIN
  IF v_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;

  SELECT k.tenant_id INTO v_tenant
    FROM tenant_open_api_key k
   WHERE k.key_sha256 = v_hash
     AND k.revoked_at IS NULL
     AND replace(p_dataset, '-', '_') || ':read' = ANY (k.scopes);
  IF v_tenant IS NULL THEN
    RETURN;
  END IF;

  IF p_dataset = 'facts' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT f.id::text AS id,
             f.subject_type,
             COALESCE(f.subject_id::text, '') AS subject_id,
             f.attribute_key,
             f.value::text AS value_json,
             f.status,
             f.risk_level,
             f.origin,
             COALESCE(f.valid_until::text, '') AS valid_until,
             f.created_at,
             COALESCE(p.slug, '') AS product_slug
        FROM fact f
        LEFT JOIN product_variant v ON v.tenant_id = f.tenant_id AND v.id = f.subject_id AND f.subject_type = 'VARIANT'
        LEFT JOIN product p ON p.tenant_id = f.tenant_id
             AND p.id = CASE f.subject_type WHEN 'PRODUCT' THEN f.subject_id ELSE v.product_id END
       WHERE f.tenant_id = v_tenant
       ORDER BY f.created_at DESC, f.id DESC) r;
  ELSIF p_dataset = 'products' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT p.sku, p.model_no, p.name_zh, p.slug, p.status,
             (SELECT c.title FROM product_copy c
               WHERE c.tenant_id = p.tenant_id AND c.product_id = p.id AND c.locale = 'en') AS name_en
        FROM product p
       WHERE p.tenant_id = v_tenant
       ORDER BY p.created_at DESC) r;
  ELSIF p_dataset = 'inquiries' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT i.id::text AS id, i.channel, i.buyer_name, i.buyer_company, i.buyer_country, i.subject, i.created_at,
             i.buyer_email, i.buyer_phone, i.status, i.message
        FROM inquiry i
       WHERE i.tenant_id = v_tenant
         AND i.is_test = false
       ORDER BY i.created_at DESC, i.id DESC) r;
  ELSIF p_dataset = 'customers' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT c.id::text AS id,
             COALESCE(c.name, '') AS name,
             COALESCE(c.email, '') AS email,
             COALESCE(c.phone, '') AS phone,
             COALESCE(co.name, '') AS company_name,
             COALESCE(btrim(c.country), btrim(co.country), '') AS country,
             c.source,
             COALESCE(c.data_source, '') AS data_source,
             array_to_string(c.tags, ';') AS tags,
             c.created_at
        FROM contact c
        LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
       WHERE c.tenant_id = v_tenant
       ORDER BY c.created_at DESC, c.id DESC) r;
  ELSIF p_dataset = 'ledger' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT entry_id, ledger_source, kind, currency, amount_micros, balance_after_micros,
             gross_minor, net_minor, settlement_status, reference, created_at
        FROM (
          SELECT wl.id::text AS entry_id,
                 'WALLET_LEDGER'::text AS ledger_source,
                 wl.kind,
                 wl.currency,
                 wl.amount_micros::text AS amount_micros,
                 wl.balance_after_micros::text AS balance_after_micros,
                 ''::text AS gross_minor,
                 ''::text AS net_minor,
                 'POSTED'::text AS settlement_status,
                 COALESCE(wl.reason, wl.idempotency_key, '') AS reference,
                 wl.created_at
            FROM wallet_ledger wl
           WHERE wl.tenant_id = v_tenant
          UNION ALL
          SELECT le.id::text AS entry_id,
                 'PAYMENT_LEDGER'::text AS ledger_source,
                 le.entry_type AS kind,
                 le.currency,
                 ''::text AS amount_micros,
                 ''::text AS balance_after_micros,
                 le.gross_minor::text AS gross_minor,
                 COALESCE(le.net_minor::text, '') AS net_minor,
                 le.settlement_status,
                 le.provider || ':' || le.provider_txn_id AS reference,
                 le.occurred_at AS created_at
            FROM ledger_entry le
           WHERE le.tenant_id = v_tenant
        ) combined
       ORDER BY created_at DESC, entry_id DESC) r;
  ELSIF p_dataset = 'quotes' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT q.number, q.kind, q.status, q.currency, q.total_minor::text AS total_minor, q.incoterm, q.created_at
        FROM quote q
       WHERE q.tenant_id = v_tenant
       ORDER BY q.created_at DESC) r;
  ELSIF p_dataset = 'trade-show-leads' THEN
    RETURN QUERY SELECT to_jsonb(r) FROM (
      SELECT l.buyer_name, l.buyer_company, l.buyer_email, l.buyer_country, l.country_verified, l.source_method, l.created_at
        FROM trade_show_lead l
       WHERE l.tenant_id = v_tenant
       ORDER BY l.created_at DESC) r;
  END IF;
END $$;

COMMENT ON FUNCTION g6_export_open_api_dataset(text, text) IS
  'G6-01/G6-02: Read-only tenant dataset rows (facts, products, inquiries, customers, ledger, quotes, trade-show-leads) authorised by active scoped SHA-256 API key';

REVOKE ALL ON FUNCTION g6_export_open_api_dataset(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION g6_export_open_api_dataset(text, text) TO app_auth;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
