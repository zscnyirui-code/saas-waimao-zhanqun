-- =====================================================================
-- FIX-B5-RIGHTS（ADM-ASSET 安全预审 C3、P1）：素材权利确认的数据库兜底
--   * C3：确认有权使用之后又检测出新的权利问题（rights_issues 多了原来没有的项），确认状态自动复位，
--     要商户针对新问题重新确认；问题只减不增（例如人工核实后去掉误报）时不复位。
--   * P1：挂产品媒体、设证书展示图时，守卫触发器读素材改为 FOR SHARE 加行锁，与“改标来源”（UPDATE asset，
--     其守卫查引用）串行，消除两边各自检查通过、合起来违规的写偏斜。
-- 本任务未做（需先改规格或锁定测试口径，或需定时任务）：
--   * C2 问题与授权种类逐项对应（锁定测试按“有一条确认即可”断言）；
--   * 授权正常到期后确认复位（需按日运行的任务，发布质检已按 valid_until 核对）；
--   * P2 品牌标志、证书展示图等其他引用处的权利检查（证书图上常带认证机构标志，口径待规格确定）。
-- =====================================================================

-- ---------- C3：出现新问题时复位确认 ----------
CREATE FUNCTION trg_asset_rights_reset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.rights_confirmed_at IS NOT NULL AND NOT (NEW.rights_issues <@ OLD.rights_issues) THEN
    NEW.rights_confirmed_by := NULL;
    NEW.rights_confirmed_at := NULL;
  END IF;
  RETURN NEW;
END $$;
-- 名字排在 asset_session_user 之前（触发器按名字顺序执行）：先复位，再由它核对确认人是不是本人
CREATE TRIGGER asset_rights_reset BEFORE UPDATE OF rights_issues ON asset
  FOR EACH ROW EXECUTE FUNCTION trg_asset_rights_reset();

-- ---------- P1：守卫读素材加 FOR SHARE ----------
CREATE OR REPLACE FUNCTION trg_product_asset_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  k text;
  o text;
BEGIN
  SELECT a.kind, a.origin INTO k, o FROM asset a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.asset_id FOR SHARE;
  IF NOT FOUND THEN
    RETURN NEW;  -- 外键会报
  END IF;
  IF NEW.role IN ('MAIN', 'CERTIFICATE') AND o <> 'UPLOADED' THEN
    RAISE EXCEPTION '产品主图和证书图只能用实拍上传的素材（AI 生成、AI 编辑、图库图都不行）' USING ERRCODE = '23514';
  END IF;
  IF NEW.role = 'MAIN' AND k <> 'IMAGE' THEN
    RAISE EXCEPTION '产品主图必须是图片' USING ERRCODE = '23514';
  END IF;
  IF NEW.role = 'VIDEO' AND k <> 'VIDEO' THEN
    RAISE EXCEPTION '视频角色必须是视频素材' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION trg_certificate_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o text;
BEGIN
  -- 授权书没了（被删或被清空），而持证人又不是本公司：退回“由持证工厂生产”的表述
  IF NEW.authorization_file_id IS NULL AND NOT NEW.holder_is_self AND NEW.claim_scope = 'AS_HOLDER'
     AND TG_OP = 'UPDATE' AND OLD.authorization_file_id IS NOT NULL THEN
    NEW.claim_scope := 'MADE_BY_HOLDER';
  END IF;
  IF NEW.display_asset_id IS NOT NULL THEN
    SELECT a.origin INTO o FROM asset a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.display_asset_id FOR SHARE;
    IF o IS DISTINCT FROM 'UPLOADED' THEN
      RAISE EXCEPTION '证书图只能用实拍上传的素材' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
