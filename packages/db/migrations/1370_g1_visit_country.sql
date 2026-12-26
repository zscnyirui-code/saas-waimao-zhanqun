-- ----------------------------------------------------------------------------
-- 1370_g1_visit_country.sql · 浏览记录带上国家（G1-03：只到国家）
-- CDN 按来源地址给出两位国家代码，业务代码在事务里设 app.visitor_country；地址本身不落库。
-- ----------------------------------------------------------------------------
CREATE FUNCTION trg_analytics_visit_country() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_setting('app.visitor_country', true) ~ '^[A-Z]{2}$' THEN
    NEW.country := current_setting('app.visitor_country', true);
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER analytics_event_visit_country BEFORE INSERT ON analytics_event
  FOR EACH ROW WHEN (NEW.country IS NULL)
  EXECUTE FUNCTION trg_analytics_visit_country();
