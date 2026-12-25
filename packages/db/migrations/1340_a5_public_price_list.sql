-- 1340_a5_public_price_list.sql
-- A5-04 / A5-24: the public rate card shows the price list in effect. The site logs in as app_auth, which has no read
-- on price_list / price_item. This read-only function returns only the published list in effect now: the public
-- provider list price (原价), the merchant price and the columns the rate card names. No ids, markup, change note or
-- publisher; no table grant.
-- A list the old metered charge published by itself (1185, stopped by 1208) is not the official price list: while it
-- is the one in effect the function returns no rows. It is recognised by the note only that function wrote.
CREATE FUNCTION a5_public_price_list()
RETURNS TABLE (
  version                        int,
  effective_from                 timestamptz,
  kind                           text,
  code                           text,
  unit                           text,
  provider                       text,
  model                          text,
  data_region                    text,
  fee_type                       text,
  input_cost_per_mtok_micros     bigint,
  output_cost_per_mtok_micros    bigint,
  cached_cost_per_mtok_micros    bigint,
  input_price_per_mtok_micros    bigint,
  output_price_per_mtok_micros   bigint,
  cached_price_per_mtok_micros   bigint,
  unit_cost_micros               bigint,
  unit_price_micros              bigint
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT l.version, l.effective_from, i.kind, i.code, i.unit, i.provider, i.model, i.data_region, i.fee_type,
         i.input_cost_per_mtok_micros, i.output_cost_per_mtok_micros, i.cached_cost_per_mtok_micros,
         i.input_price_per_mtok_micros, i.output_price_per_mtok_micros, i.cached_price_per_mtok_micros,
         i.unit_cost_micros, i.unit_price_micros
    FROM price_list l
    JOIN price_item i ON i.price_list_id = l.id
   WHERE l.id = a5_price_list_in_effect(now())
     AND l.change_note IS DISTINCT FROM 'Standard platform metered model & pass-through tariff'
   ORDER BY i.kind, i.provider, i.model, i.code;
$$;

COMMENT ON FUNCTION a5_public_price_list() IS
  'A5-04: the published price list in effect now, for the public rate card; read only, granted to app_auth';

REVOKE ALL ON FUNCTION a5_public_price_list() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a5_public_price_list() TO app_auth;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a5_public_price_list() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
