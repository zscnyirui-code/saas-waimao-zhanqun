-- =====================================================================
-- 0320_b5_assets.sql · B5 素材库
-- 模块卡“数据”：asset、asset_rendition、asset_rights；方案 §6“修改 asset：来源加‘授权图库’；加权利确认字段”。
--
--   * asset            来源加 LICENSED_STOCK（授权图库，B5-01）；“AI 生成或编辑时必填模型”改成只约束两种 AI 来源；
--                      “AI 生成或编辑的素材不能充当实拍或证书”的约束原样保留（授权图库同样不能充当实拍）。
--                      来源只能从“实拍上传”改成别的（例如事后识别出 AI 标记），不能反过来把 AI 或图库素材改成实拍；
--                      当作产品主图、证书图在用的素材，不能改成非实拍。
--                      加：权利问题与确认（B5-07）、各语言替代文本（B5-03）、焦点（B5-02）、来自哪份原始资料（B1）、
--                      派生自哪张素材（B5-04 修图、B5-05 场景合成）、场景合成的产品区域比对结果（B5-05）、
--                      质量分（B1-10）、感知哈希（B5-09 相似图去重）、工厂与团队图库分组（B3-08）。
--   * asset_rendition  派生文件（B5-02 多尺寸与 WebP、AVIF；B5-08 转码、封面、字幕；B3-04 标志的浅色、深色版本与网站图标）。
--                      同一素材、同一用途、同一规格只有一份（重跑生成任务不重复）；自动字幕要商户确认后才用。
--   * asset_rights     权利记录（B5-01 图库授权、B5-07 第三方标志授权与肖像同意）：谁确认的、依据是什么。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. asset
-- ---------------------------------------------------------------------
-- 1.1 来源加“授权图库”；“必须记下模型”只约束 AI 生成与 AI 编辑。约束名从系统表里查。
SELECT b_drop_check('asset', ARRAY['origin', 'AI_EDITED']);
ALTER TABLE asset ADD CONSTRAINT asset_origin_check
  CHECK (origin IN ('UPLOADED', 'AI_GENERATED', 'AI_EDITED', 'LICENSED_STOCK'));
SELECT b_drop_check('asset', ARRAY['ai_model', 'UPLOADED']);
ALTER TABLE asset ADD CONSTRAINT asset_ai_needs_model
  CHECK (origin NOT IN ('AI_GENERATED', 'AI_EDITED') OR ai_model IS NOT NULL);
-- 基线的 CHECK (NOT (is_factual_depiction AND origin <> 'UPLOADED')) 不动：只有实拍上传的才能标为真实呈现

-- 1.2 新列
ALTER TABLE asset
  ADD COLUMN rights_issues           text[] NOT NULL DEFAULT '{}'
    CHECK (rights_issues <@ ARRAY['THIRD_PARTY_LOGO', 'FACE', 'THIRD_PARTY_WATERMARK']),
  ADD COLUMN rights_confirmed_by     uuid REFERENCES user_account(id),
  ADD COLUMN rights_confirmed_at     timestamptz,
  ADD COLUMN alt_text                jsonb NOT NULL DEFAULT '{}'
    CHECK (b_locale_map_ok(alt_text, app_site_locales())),
  ADD COLUMN focal_x                 numeric(4,3) CHECK (focal_x BETWEEN 0 AND 1),
  ADD COLUMN focal_y                 numeric(4,3) CHECK (focal_y BETWEEN 0 AND 1),
  ADD COLUMN source_file_id          uuid,
  ADD COLUMN derived_from_asset_id   uuid,
  ADD COLUMN product_integrity_check text CHECK (product_integrity_check IN ('PASSED', 'FAILED')),
  ADD COLUMN quality_score           numeric(4,3) CHECK (quality_score BETWEEN 0 AND 1),
  ADD COLUMN quality_detail          jsonb CHECK (quality_detail IS NULL OR jsonb_typeof(quality_detail) = 'object'),
  ADD COLUMN phash                   bigint,
  ADD COLUMN gallery_group           text CHECK (gallery_group IN ('WORKSHOP', 'EQUIPMENT', 'TESTING', 'WAREHOUSE', 'TEAM')),
  ADD COLUMN updated_at              timestamptz NOT NULL DEFAULT now();

ALTER TABLE asset
  ADD CONSTRAINT asset_rights_confirmed_pair CHECK ((rights_confirmed_by IS NULL) = (rights_confirmed_at IS NULL)),
  ADD CONSTRAINT asset_focal_pair CHECK ((focal_x IS NULL) = (focal_y IS NULL)),
  ADD CONSTRAINT asset_not_derived_from_self CHECK (derived_from_asset_id IS NULL OR derived_from_asset_id <> id),
  -- 产品区域比对只针对场景合成（AI 编辑）
  ADD CONSTRAINT asset_integrity_check_ai_edit CHECK (product_integrity_check IS NULL OR origin = 'AI_EDITED'),
  ADD CONSTRAINT asset_source_file_fk FOREIGN KEY (tenant_id, source_file_id)
    REFERENCES source_file (tenant_id, id) ON DELETE SET NULL (source_file_id),
  ADD CONSTRAINT asset_derived_from_fk FOREIGN KEY (tenant_id, derived_from_asset_id)
    REFERENCES asset (tenant_id, id) ON DELETE SET NULL (derived_from_asset_id);

CREATE INDEX asset_by_phash ON asset (tenant_id, phash) WHERE phash IS NOT NULL;
CREATE INDEX asset_by_sha256 ON asset (tenant_id, sha256);
CREATE INDEX asset_by_source_file ON asset (tenant_id, source_file_id) WHERE source_file_id IS NOT NULL;
CREATE INDEX asset_by_derived_from ON asset (tenant_id, derived_from_asset_id) WHERE derived_from_asset_id IS NOT NULL;
CREATE INDEX asset_gallery ON asset (tenant_id, gallery_group) WHERE gallery_group IS NOT NULL;

COMMENT ON TABLE asset IS 'B5 素材：图片、视频、文档。来源四种（B5-01）：UPLOADED 实拍上传（基础修图后仍算实拍，B5-04）、AI_EDITED AI 编辑（含场景合成 B5-05）、AI_GENERATED AI 生成、LICENSED_STOCK 授权图库。只有实拍上传的才能标为“真实呈现产品”，才能当产品主图与证书图';
COMMENT ON COLUMN asset.origin IS 'B5-01 来源。只能从 UPLOADED 改成别的（事后识别出 AI 标记时），不能把别的来源改成 UPLOADED；当作产品主图或证书图在用的素材不能改成非实拍';
COMMENT ON COLUMN asset.provenance IS 'B5-06 生成参数、来源素材、模型写入的机器可读标记（内容凭证），导出时不剥离';
COMMENT ON COLUMN asset.rights_issues IS 'B5-07 检测到的权利问题：第三方品牌标志、人脸、他人水印（B1-10）。有问题的素材要商户确认有权使用（rights_confirmed_*）后才能用于公开内容，由发布质检核对';
COMMENT ON COLUMN asset.rights_confirmed_by IS 'B5-07 确认有权使用的商户成员；商户角色下只能是当前登录用户本人。授权依据另记在 asset_rights';
COMMENT ON COLUMN asset.alt_text IS 'B5-03 各语言的替代文本：{"en": "…", "vi": "…"}，模型生成、商户可改；B5 验收要求公开图片都有替代文本（发布质检核对）';
COMMENT ON COLUMN asset.focal_x IS 'B5-02 焦点的横坐标（0 到 1，相对宽度），裁切时保住主体';
COMMENT ON COLUMN asset.focal_y IS 'B5-02 焦点的纵坐标（0 到 1，相对高度）';
COMMENT ON COLUMN asset.source_file_id IS 'B1 来自哪份原始资料（上传的图片、画册里抽出的图）；原始资料删除时置空，素材保留';
COMMENT ON COLUMN asset.derived_from_asset_id IS 'B5-04、B5-05 由哪张素材修图或合成而来；原素材删除时置空';
COMMENT ON COLUMN asset.product_integrity_check IS 'B5-05 场景合成前后产品区域的程序比对结果：FAILED 的合成图不能使用（产品本体不许改动，决策 93）';
COMMENT ON COLUMN asset.quality_score IS 'B1-10 质量分（分辨率、清晰度、是否带他人水印综合），0 到 1；明细在 quality_detail';
COMMENT ON COLUMN asset.phash IS 'B5-09 感知哈希（64 位），相似图去重用';
COMMENT ON COLUMN asset.gallery_group IS 'B3-08 工厂与团队图库的分组：车间、设备、检测、仓储、团队';

-- 1.3 来源只能从“实拍上传”改走，不能改回“实拍上传”；当产品主图、证书图在用的素材不能改成非实拍。
--     （证书的展示图在 0340 建表后并入这条检查）
CREATE FUNCTION trg_asset_origin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.origin IS DISTINCT FROM OLD.origin THEN
    IF NEW.origin = 'UPLOADED' THEN
      RAISE EXCEPTION '素材的来源不能从 % 改成实拍上传', OLD.origin USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM product_asset pa
               WHERE pa.tenant_id = NEW.tenant_id AND pa.asset_id = NEW.id AND pa.role IN ('MAIN', 'CERTIFICATE')) THEN
      RAISE EXCEPTION '素材正被用作产品主图或证书图，不能改成非实拍' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER asset_origin_guard BEFORE UPDATE OF origin ON asset
  FOR EACH ROW EXECUTE FUNCTION trg_asset_origin_guard();
CREATE TRIGGER asset_session_user BEFORE INSERT OR UPDATE ON asset
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('rights_confirmed_by');
CREATE TRIGGER asset_touch BEFORE UPDATE ON asset
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 1.4 给后面的表用：这张素材是不是实拍上传（产品主图、证书图、证书展示图只能用实拍）
CREATE FUNCTION b_asset_is_real(p_tenant uuid, p_asset uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM asset a WHERE a.tenant_id = p_tenant AND a.id = p_asset AND a.origin = 'UPLOADED')
$$;

-- ---------------------------------------------------------------------
-- 2. asset_rendition：派生文件
-- ---------------------------------------------------------------------
CREATE TABLE asset_rendition (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  asset_id     uuid NOT NULL,
  purpose      text NOT NULL CHECK (purpose IN ('RESPONSIVE', 'TRANSCODE', 'POSTER', 'SUBTITLE', 'LOGO_LIGHT', 'LOGO_DARK', 'FAVICON')),
  format       text NOT NULL CHECK (format IN ('WEBP', 'AVIF', 'JPEG', 'PNG', 'SVG', 'ICO', 'MP4', 'WEBM', 'VTT')),
  width        int CHECK (width > 0),
  height       int CHECK (height > 0),
  locale       text CHECK (locale = ANY (app_site_locales())),
  storage_key  text NOT NULL,
  mime_type    text NOT NULL,
  size_bytes   bigint NOT NULL CHECK (size_bytes >= 0),
  confirmed_by uuid REFERENCES user_account(id),
  confirmed_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, asset_id) REFERENCES asset (tenant_id, id) ON DELETE CASCADE,
  -- 幂等：同一素材、同一用途、同一格式与尺寸（字幕再加语言）只有一份
  CONSTRAINT asset_rendition_uq UNIQUE NULLS NOT DISTINCT (asset_id, purpose, format, width, height, locale),
  CONSTRAINT asset_rendition_format_fits CHECK (CASE purpose
    WHEN 'RESPONSIVE' THEN format IN ('WEBP', 'AVIF', 'JPEG', 'PNG')
    WHEN 'POSTER'     THEN format IN ('WEBP', 'AVIF', 'JPEG', 'PNG')
    WHEN 'TRANSCODE'  THEN format IN ('MP4', 'WEBM')
    WHEN 'SUBTITLE'   THEN format = 'VTT'
    WHEN 'LOGO_LIGHT' THEN format IN ('PNG', 'SVG', 'WEBP')
    WHEN 'LOGO_DARK'  THEN format IN ('PNG', 'SVG', 'WEBP')
    WHEN 'FAVICON'    THEN format IN ('ICO', 'PNG', 'SVG')
  END),
  CONSTRAINT asset_rendition_subtitle_locale CHECK ((purpose = 'SUBTITLE') = (locale IS NOT NULL)),
  CONSTRAINT asset_rendition_confirmed_pair CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL)),
  -- 只有自动字幕需要商户确认（B5-08）
  CONSTRAINT asset_rendition_confirm_subtitles_only CHECK (confirmed_at IS NULL OR purpose = 'SUBTITLE')
);
COMMENT ON TABLE asset_rendition IS 'B5 素材的派生文件：多尺寸与 WebP、AVIF（B5-02）；视频转码、封面、自动字幕（B5-08）；标志的浅色、深色版本与网站图标（B3-04）。派生文件沿用原素材的来源标记。由生成任务写入，重跑不重复';
COMMENT ON COLUMN asset_rendition.confirmed_by IS 'B5-08 自动字幕由商户确认后才使用；商户角色下只能是当前登录用户本人';
SELECT app_secure_tenant_table('asset_rendition');
CREATE TRIGGER asset_rendition_session_user BEFORE INSERT OR UPDATE ON asset_rendition
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('confirmed_by');

-- ---------------------------------------------------------------------
-- 3. asset_rights：权利记录
-- ---------------------------------------------------------------------
CREATE TABLE asset_rights (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  asset_id                uuid NOT NULL,
  kind                    text NOT NULL CHECK (kind IN ('STOCK_LICENSE', 'LOGO_PERMISSION', 'PORTRAIT_CONSENT')),
  licensor                text,
  license_ref             text,
  scope                   text,
  valid_until             date,
  evidence_source_file_id uuid,
  confirmed_by            uuid NOT NULL REFERENCES user_account(id),
  confirmed_at            timestamptz NOT NULL DEFAULT now(),
  note                    text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, asset_id) REFERENCES asset (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, evidence_source_file_id) REFERENCES source_file (tenant_id, id) ON DELETE SET NULL (evidence_source_file_id),
  -- 图库授权要写明图库与授权编号
  CONSTRAINT asset_rights_stock_license CHECK (kind <> 'STOCK_LICENSE' OR (licensor IS NOT NULL AND license_ref IS NOT NULL))
);
CREATE INDEX asset_rights_by_asset ON asset_rights (tenant_id, asset_id);
COMMENT ON TABLE asset_rights IS 'B5 素材的权利记录：STOCK_LICENSE 图库授权（B5-01）；LOGO_PERMISSION 第三方品牌标志的使用授权、PORTRAIT_CONSENT 肖像同意（B5-07）。每条都要有商户成员确认（只能是登录的本人），可附授权书或许可证明';
COMMENT ON COLUMN asset_rights.valid_until IS '授权到期日：到期当天起不可再用于公开内容（与事实的有效期同一口径，R-001）';
COMMENT ON COLUMN asset_rights.evidence_source_file_id IS '授权书、图库许可证明等原件；原件删除时置空';
SELECT app_secure_tenant_table('asset_rights');
CREATE TRIGGER asset_rights_session_user BEFORE INSERT OR UPDATE ON asset_rights
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('confirmed_by');

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('asset_rendition', 'TENANT', 'B5', false, false, '素材的派生文件；同一规格只一份'),
  ('asset_rights', 'TENANT', 'B5', false, false, '素材的权利记录');
UPDATE table_registry SET note = 'B5 素材；来源加授权图库，加权利确认、替代文本、焦点等（0320）' WHERE table_name = 'asset';


-- ---------- R-131：asset 的 (tenant_id, id, sha256) 唯一约束（供跨域组合外键） ----------
ALTER TABLE asset ADD CONSTRAINT asset_tenant_id_id_sha256_key UNIQUE (tenant_id, id, sha256);
