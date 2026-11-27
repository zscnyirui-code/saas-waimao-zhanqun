-- =====================================================================
-- 0460_c7_edge_route.sql · C7 买家站点渲染与托管：边缘路由；买家端角色的读权限
-- 依据：C7 卡片“数据：KV 的‘域名 → 租户、版本、状态’映射；site_release”；C7-03、C7-05、C7-09；C8-07、C8-08。
--
--   * edge_route：线上 KV 的本机等价物。买家打开站点时还没有租户上下文，路由先按域名查这张平台表，
--     得到租户、站点、当前发布版本、站点状态、首选域；由发布与域名流程（平台角色）维护。
--       - 买家端角色 app_public 只能读它（登记簿 public_read 为真），按列授权；商户角色看不到。
--       - 指向的发布版本必须是本站点已上线（LIVE）的；自有域名必须属于本站点、生效过、没解绑，
--         主机名与域名记录一致；首选域必须是本租户的另一条路由（不会把买家跳到别的商户的站点）。
--       - 一个版本被路由（或站点的当前版本指针 site.current_release_id）指着的时候不能离开 LIVE，
--         除非在同一个事务里把指针切走（提交时核对的约束触发器）。
--         发布流程在一个事务里做：旧版本 LIVE → SUPERSEDED、新版本 READY → LIVE、路由与站点指针切到新版本。
--       - 平台子域名的路由不挂 site_domain（domain_id 为空）；站点、自有域名、租户删除时路由随之删除。
--   * site_release：买家端角色能读已上线版本的必要元数据（按列授权），策略限定 tenant_id = app_tenant_id() 且状态为 LIVE。
-- edge_route.site_status 的取值与 0100 给 tenant.site_status 定的一致（C7-09），core 里没有对应的状态机。
-- =====================================================================

-- 组合外键要用：路由的主机名必须与它挂的域名记录一致
ALTER TABLE site_domain ADD CONSTRAINT site_domain_tenant_id_id_hostname_key UNIQUE (tenant_id, id, hostname);

CREATE TABLE edge_route (
  hostname           text PRIMARY KEY
                     CHECK (char_length(hostname) <= 253 AND hostname = lower(hostname) AND hostname ~ '^[a-z0-9.-]+\.[a-z]{2,}$'),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  site_id            uuid NOT NULL,
  domain_id          uuid,
  release_id         uuid,
  site_status        text NOT NULL CHECK (site_status IN ('NORMAL', 'SUBDOMAIN_ONLY', 'FROZEN', 'OFFLINE')),
  canonical_hostname text,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, hostname),
  FOREIGN KEY (tenant_id, site_id) REFERENCES site (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, domain_id, hostname) REFERENCES site_domain (tenant_id, id, hostname) ON DELETE CASCADE,
  -- 被路由指着的发布版本不能删
  FOREIGN KEY (tenant_id, release_id) REFERENCES site_release (tenant_id, id),
  -- 首选域只能是本租户的另一条路由；那条路由删掉时这里置空（回到直接出内容）
  FOREIGN KEY (tenant_id, canonical_hostname) REFERENCES edge_route (tenant_id, hostname) ON DELETE SET NULL (canonical_hostname),
  CHECK (canonical_hostname IS DISTINCT FROM hostname),
  -- C7-09、A4-02：“仅平台子域名”的站点不经自有域名出内容
  CONSTRAINT edge_route_subdomain_only CHECK (site_status <> 'SUBDOMAIN_ONLY' OR domain_id IS NULL)
);
CREATE INDEX edge_route_by_release ON edge_route (release_id) WHERE release_id IS NOT NULL;
CREATE INDEX edge_route_by_site ON edge_route (tenant_id, site_id);
SELECT app_secure_platform_table('edge_route');
-- 买家端：按域名查路由。还没有租户上下文，所以策略不按租户限定；只授路由要用的列
CREATE POLICY edge_lookup ON edge_route FOR SELECT TO app_public USING (true);
GRANT SELECT (hostname, tenant_id, site_id, release_id, site_status, canonical_hostname) ON edge_route TO app_public;

-- 只在相关的列变了时核对：改站点状态、首选域被置空这类更新不重新核对版本与域名
CREATE FUNCTION trg_edge_route_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  IF NEW.release_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.release_id IS DISTINCT FROM OLD.release_id OR NEW.site_id IS DISTINCT FROM OLD.site_id) THEN
    SELECT s.status, s.site_id INTO r FROM site_release s WHERE s.id = NEW.release_id AND s.tenant_id = NEW.tenant_id;
    IF FOUND AND (r.site_id <> NEW.site_id OR r.status <> 'LIVE') THEN
      RAISE EXCEPTION '边缘路由只能指向本站点已上线（LIVE）的发布版本' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.domain_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.domain_id IS DISTINCT FROM OLD.domain_id OR NEW.site_id IS DISTINCT FROM OLD.site_id) THEN
    SELECT d.status, d.site_id, d.activated_at INTO r FROM site_domain d WHERE d.id = NEW.domain_id AND d.tenant_id = NEW.tenant_id;
    IF FOUND AND (r.site_id <> NEW.site_id OR r.status = 'REMOVED' OR r.activated_at IS NULL) THEN
      RAISE EXCEPTION '边缘路由只能挂本站点生效过、没有解绑的自有域名' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;  -- 找不到的交给外键报错
END $$;
CREATE TRIGGER edge_route_guard BEFORE INSERT OR UPDATE ON edge_route
  FOR EACH ROW EXECUTE FUNCTION trg_edge_route_guard();
CREATE TRIGGER edge_route_touch_updated_at BEFORE UPDATE ON edge_route
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 站点上的“当前版本”指针（基线的 site.current_release_id）守同一条规则：只能指向本站点的 LIVE 版本
CREATE FUNCTION trg_site_current_release_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  IF NEW.current_release_id IS NOT NULL AND NEW.current_release_id IS DISTINCT FROM OLD.current_release_id THEN
    SELECT s.status, s.site_id INTO r FROM site_release s WHERE s.id = NEW.current_release_id AND s.tenant_id = NEW.tenant_id;
    IF FOUND AND (r.site_id <> NEW.id OR r.status <> 'LIVE') THEN
      RAISE EXCEPTION '站点的当前版本只能指向本站点已上线（LIVE）的发布版本' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER site_current_release_guard BEFORE UPDATE OF current_release_id ON site
  FOR EACH ROW EXECUTE FUNCTION trg_site_current_release_guard();

-- 版本离开 LIVE 时，提交前不许还有路由或站点的当前版本指针指着它。按提交时的状态核对，所以同一个事务里
-- 先替代旧版本、再上线新版本、最后切指针是合法的。核对以提交时的角色运行：发布流程用平台角色（SET LOCAL ROLE 到事务结束）。
CREATE FUNCTION trg_site_release_pointer_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT s.status FROM site_release s WHERE s.id = NEW.id) IS DISTINCT FROM 'LIVE'
     AND (EXISTS (SELECT 1 FROM edge_route er WHERE er.release_id = NEW.id)
          OR EXISTS (SELECT 1 FROM site st WHERE st.current_release_id = NEW.id)) THEN
    RAISE EXCEPTION '发布版本 % 已不是 LIVE，但还有边缘路由或站点的当前版本指着它：要在同一个事务里把指针切到新版本', NEW.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER site_release_pointer_check AFTER UPDATE OF status ON site_release
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.status = 'LIVE' AND NEW.status <> 'LIVE')
  EXECUTE FUNCTION trg_site_release_pointer_check();

COMMENT ON TABLE edge_route IS 'C7-03 边缘路由：线上 KV 的本机等价物，“域名 → 租户、站点、当前发布版本、站点状态、首选域”。发布与域名流程（平台角色）维护；买家端只读，商户不可见';
COMMENT ON COLUMN edge_route.hostname IS '买家访问的主机名：平台子域名或商户的自有域名';
COMMENT ON COLUMN edge_route.domain_id IS '对应的自有域名记录；平台子域名为空';
COMMENT ON COLUMN edge_route.release_id IS '当前出内容的发布版本，必须是本站点的 LIVE 版本；还没上线过为空（显示占位页）';
COMMENT ON COLUMN edge_route.site_status IS 'C7-09 站点状态：NORMAL 正常；SUBDOMAIN_ONLY 仅平台子域名（T0，一律 noindex）；FROZEN 已冻结（显示中性的停用页）；OFFLINE 已下线。取值与 tenant.site_status 一致，发布与处置时同步';
COMMENT ON COLUMN edge_route.canonical_hostname IS 'C8-07 首选域：不为空时 301 到它；为空表示本主机名直接出内容';

-- ---------- site_release：买家端读已上线版本的元数据 ----------
CREATE POLICY public_live_read ON site_release FOR SELECT TO app_public
  USING (tenant_id = app_tenant_id() AND status = 'LIVE');
GRANT SELECT (id, tenant_id, site_id, status, storage_prefix, content_hash, published_at) ON site_release TO app_public;

-- ---------- 登记 ----------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('edge_route', 'PLATFORM', 'C7', false, true, '买家端按域名查路由（按列授 SELECT）；平台维护，商户不可见');
UPDATE table_registry SET public_read = true,
       note = '商户只能新建候选；状态与内容由发布流程推进，上线后不可变（0440）。买家端只读本租户 LIVE 版本的元数据列（0460）'
 WHERE table_name = 'site_release';
