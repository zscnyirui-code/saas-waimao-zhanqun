-- =====================================================================
-- 1380_a5_public_price_list_list_price.sql · A5-04: the public price list shows the provider list price
--
-- 1353 returned the merchant price only. A5-04 lists, per model: provider, data region, list price and merchant price.
-- The list price is the stored *_cost_* column; nothing is computed or filled in here.
--
-- What 1185 published by itself before 1208 stopped it is not an official price and is not returned:
--   the price list with its fixed change note, and exchange rates with source 'platform-reference-fx'.
-- When such a row is the one in force, nothing older is shown in its place (charges do not use the older one);
-- 'withheld' / 'ratesWithheld' tell the page not to say that there is nothing in force.
--
-- Same shape of access as 1353: SECURITY DEFINER, EXECUTE for app_auth only, no table grants.
-- =====================================================================

DROP FUNCTION a5_public_price_list();

CREATE FUNCTION a5_public_price_list() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH in_force AS (
    SELECT l.id, l.version, l.effective_from,
           l.change_note IS NOT DISTINCT FROM 'Standard platform metered model & pass-through tariff' AS self_published
      FROM price_list l
     WHERE l.id = a5_price_list_in_effect(now()) AND l.status = 'PUBLISHED'
  ), latest_rate AS (
    SELECT DISTINCT ON (quote_currency) quote_currency, effective_date, rate, source
      FROM fx_rate
     WHERE effective_date <= current_date
     ORDER BY quote_currency, effective_date DESC
  )
  SELECT jsonb_build_object(
    'list', (
      SELECT jsonb_build_object(
        'version', l.version,
        'effectiveFrom', to_char(l.effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'items', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
                   'kind', i.kind, 'code', i.code, 'unit', i.unit,
                   'provider', i.provider, 'model', i.model, 'dataRegion', i.data_region, 'feeType', i.fee_type,
                   'inputListPrice', i.input_cost_per_mtok_micros::text,
                   'outputListPrice', i.output_cost_per_mtok_micros::text,
                   'cachedListPrice', i.cached_cost_per_mtok_micros::text,
                   'unitListPrice', i.unit_cost_micros::text,
                   'inputPrice', i.input_price_per_mtok_micros::text,
                   'outputPrice', i.output_price_per_mtok_micros::text,
                   'cachedPrice', i.cached_price_per_mtok_micros::text,
                   'unitPrice', i.unit_price_micros::text
                 ) ORDER BY i.kind, i.code)
            FROM price_item i
           WHERE i.price_list_id = l.id), '[]'::jsonb))
        FROM in_force l
       WHERE NOT l.self_published),
    'rates', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'currency', r.quote_currency, 'date', to_char(r.effective_date, 'YYYY-MM-DD'),
               'rate', trim_scale(r.rate)::text, 'source', r.source
             ) ORDER BY r.quote_currency)
        FROM latest_rate r
       WHERE r.source <> 'platform-reference-fx'), '[]'::jsonb))
    || CASE WHEN EXISTS (SELECT 1 FROM in_force WHERE self_published)
            THEN jsonb_build_object('withheld', true) ELSE '{}'::jsonb END
    || CASE WHEN EXISTS (SELECT 1 FROM latest_rate WHERE source = 'platform-reference-fx')
            THEN jsonb_build_object('ratesWithheld', true) ELSE '{}'::jsonb END
$$;
COMMENT ON FUNCTION a5_public_price_list() IS 'A5-04: the official published price list in force (provider list price and merchant price) and the latest reference rates, for the public website';

REVOKE ALL ON FUNCTION a5_public_price_list() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a5_public_price_list() TO app_auth;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a5_public_price_list() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
