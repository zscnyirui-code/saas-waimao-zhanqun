-- 1353 · A5-04 公开价目表：官网匿名访客（app_auth）只能经这个函数读当前生效的已发布价目与参考汇率。
-- 只回商户价；原价、加价率、草稿、变更说明和任何租户数据都不在结果里，也不给任何表授权。
CREATE FUNCTION a5_public_price_list() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'list', (
      SELECT jsonb_build_object(
        'version', l.version,
        'effectiveFrom', to_char(l.effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'items', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
                   'kind', i.kind, 'code', i.code, 'unit', i.unit, 'provider', i.provider, 'model', i.model,
                   'dataRegion', i.data_region, 'feeType', i.fee_type,
                   'inputPrice', i.input_price_per_mtok_micros::text, 'outputPrice', i.output_price_per_mtok_micros::text,
                   'cachedPrice', i.cached_price_per_mtok_micros::text, 'unitPrice', i.unit_price_micros::text)
                 ORDER BY i.kind, i.code)
            FROM price_item i WHERE i.price_list_id = l.id), '[]'::jsonb))
        FROM price_list l
       WHERE l.id = a5_price_list_in_effect(now()) AND l.status = 'PUBLISHED'
    ),
    'rates', coalesce((
      SELECT jsonb_agg(jsonb_build_object('currency', r.quote_currency, 'date', to_char(r.effective_date, 'YYYY-MM-DD'),
                                          'rate', trim_scale(r.rate)::text, 'source', r.source) ORDER BY r.quote_currency)
        FROM (SELECT DISTINCT ON (quote_currency) quote_currency, effective_date, rate, source
                FROM fx_rate WHERE effective_date <= current_date
               ORDER BY quote_currency, effective_date DESC) r), '[]'::jsonb))
$$;
COMMENT ON FUNCTION a5_public_price_list() IS 'A5-04 app_auth 只读 RPC：当前生效的公开价目（只含商户价）与各币种最新参考汇率';
REVOKE ALL ON FUNCTION a5_public_price_list() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a5_public_price_list() TO app_auth;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a5_public_price_list() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
