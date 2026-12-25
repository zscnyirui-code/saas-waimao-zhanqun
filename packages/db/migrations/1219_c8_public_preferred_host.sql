-- =====================================================================
-- 1219_c8_public_preferred_host.sql · C8-07 首选域 301
-- 买家端角色读不到 site_domain（0460），这里只给一个函数：本租户当前生效的首选主机名。
-- =====================================================================

GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

-- p_host 是买家访问的主机名。只有本租户的平台子域名或它另一个没解绑的自有域名才跳转（品牌子站不跳）；
-- 首选域必须已生效且有 NORMAL 状态的边缘路由。
CREATE OR REPLACE FUNCTION c8_public_preferred_host(p_host text, p_platform_root text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT d.hostname
    FROM site_domain d
    JOIN tenant t ON t.id = d.tenant_id
    JOIN edge_route e ON e.tenant_id = d.tenant_id AND e.hostname = d.hostname AND e.site_status = 'NORMAL'
   WHERE d.tenant_id = app_tenant_id()
     AND d.is_primary AND d.status = 'ACTIVE' AND d.hostname <> p_host
     AND (p_host IN (t.slug || '.' || p_platform_root, 'merchant-' || left(t.id::text, 8) || '.' || p_platform_root)
          OR EXISTS (SELECT 1 FROM site_domain o
                      WHERE o.tenant_id = d.tenant_id AND o.site_id = d.site_id AND o.hostname = p_host AND o.status <> 'REMOVED'))
   LIMIT 1
$$;

COMMENT ON FUNCTION c8_public_preferred_host(text, text) IS
  'C8-07: preferred hostname the storefront 301s to for app_tenant_id(), or NULL when the requested host serves itself';

REVOKE ALL ON FUNCTION c8_public_preferred_host(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION c8_public_preferred_host(text, text) TO app_public;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
