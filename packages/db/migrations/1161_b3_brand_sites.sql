-- 1161_b3_brand_sites.sql · B3-09 多品牌：每个子品牌自己的标志、语气与站点地址（在 1060 的 tenant_brand_profile 上加列）
ALTER TABLE tenant_brand_profile
  ADD COLUMN logo_asset_id uuid,
  ADD COLUMN site_slug     text UNIQUE CHECK (site_slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  ADD COLUMN tagline       text CHECK (length(tagline) <= 160),
  ADD COLUMN accent_color  text CHECK (accent_color ~ '^#[0-9a-fA-F]{6}$'),
  ADD COLUMN published_at  timestamptz,
  ADD COLUMN updated_at    timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT tenant_brand_profile_logo_fk FOREIGN KEY (tenant_id, logo_asset_id) REFERENCES asset (tenant_id, id);

-- 品牌地址与租户地址共用同一个子域名空间：两个方向都不许撞名。要跨租户读，所以是属主 app_platform 的 SECURITY DEFINER。
CREATE FUNCTION b3_guard_brand_site_slug() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.site_slug IS NOT NULL AND EXISTS (SELECT 1 FROM tenant t WHERE t.slug = NEW.site_slug) THEN
    RAISE EXCEPTION 'site address is already taken' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION b3_guard_tenant_slug() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM tenant_brand_profile b WHERE b.site_slug = NEW.slug) THEN
    RAISE EXCEPTION 'workspace address is already taken' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;

GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION b3_guard_brand_site_slug() OWNER TO app_platform;
ALTER FUNCTION b3_guard_tenant_slug() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;

CREATE TRIGGER tenant_brand_profile_site_slug BEFORE INSERT OR UPDATE OF site_slug ON tenant_brand_profile
  FOR EACH ROW EXECUTE FUNCTION b3_guard_brand_site_slug();
CREATE TRIGGER tenant_slug_not_brand_site BEFORE INSERT OR UPDATE OF slug ON tenant
  FOR EACH ROW EXECUTE FUNCTION b3_guard_tenant_slug();
