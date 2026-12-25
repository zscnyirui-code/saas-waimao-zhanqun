-- ----------------------------------------------------------------------------
-- 1216_g1_product_view.sql · 买家打开产品详情页时记一条 PRODUCT_VIEW（G1-01、G1-05）
-- 发布站点只经 edge_record_public_pageview 记 PAGE_VIEW，热门产品与产品浏览阶段一直是空的。
-- 产品页路由是 /products/<slug>，重名时编译器加产品编号前 6 位。
-- ----------------------------------------------------------------------------
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE FUNCTION trg_analytics_product_view() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_seg text := substring(NEW.page_path FROM '^(?:/[A-Za-z-]+)?/products/([a-z0-9-]+)$');
BEGIN
  INSERT INTO analytics_event (tenant_id, occurred_at, event_type, visitor_hash, channel, referrer_host, utm, page_path, locale, country, product_id)
  SELECT NEW.tenant_id, NEW.occurred_at, 'PRODUCT_VIEW', NEW.visitor_hash, NEW.channel, NEW.referrer_host, NEW.utm, NEW.page_path, NEW.locale, NEW.country, p.id
    FROM product p
   WHERE p.tenant_id = NEW.tenant_id AND v_seg IN (p.slug, p.slug || '-' || left(p.id::text, 6))
   ORDER BY (p.slug = v_seg) DESC
   LIMIT 1;
  RETURN NULL;
END $$;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;

CREATE TRIGGER analytics_event_product_page_view AFTER INSERT ON analytics_event
  FOR EACH ROW WHEN (NEW.event_type = 'PAGE_VIEW' AND NEW.page_path LIKE '%/products/%')
  EXECUTE FUNCTION trg_analytics_product_view();
