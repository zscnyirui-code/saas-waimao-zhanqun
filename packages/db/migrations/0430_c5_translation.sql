-- =====================================================================
-- 0430_c5_translation.sql · C5 多语言与本地化：翻译状态
-- 依据：方案 §6 / C5 卡片“数据：page.locale_data、translation_status”；C5-05、C5-09（R1 提前做英文、简体、繁体的翻译状态）、
--       C3-15（源语言改动后译文标记为过期）、C6-03（译文过期是发布质检的警告项）。
--
--   * 每个页面的每种译文一行：最新、过期、人工锁定。源文改了标过期；人工改过的译文不被自动覆盖。
--   * 译文本身就在页面文档的 locales 里（page.draft_data / page_version.data），这里只记状态与依据的源文版本。
--   * 源语言按行记：R1 里繁体可以由简体按地区转换而来（C5-09），不一定都从英文来。
-- 取值来源（逐字一致）：locale、source_locale   packages/core/src/locale.ts   SITE_LOCALES
-- 状态取值：本模块自己的，packages/core 里没有对应的状态机。
-- =====================================================================

CREATE TABLE translation_status (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  page_id           uuid NOT NULL,
  locale            text NOT NULL
                    CHECK (locale IN ('en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id', 'ms', 'th', 'ko')),
  source_locale     text NOT NULL
                    CHECK (source_locale IN ('en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id', 'ms', 'th', 'ko')),
  status            text NOT NULL CHECK (status IN ('UP_TO_DATE', 'STALE', 'MANUAL_LOCKED')),
  source_version_id uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (page_id, locale),
  FOREIGN KEY (tenant_id, page_id) REFERENCES page (tenant_id, id) ON DELETE CASCADE,
  -- 依据的源文版本必须是同一个页面的版本；版本被清理时置空
  FOREIGN KEY (tenant_id, page_id, source_version_id) REFERENCES page_version (tenant_id, page_id, id)
    ON DELETE SET NULL (source_version_id),
  CHECK (locale <> source_locale)
);
SELECT app_secure_tenant_table('translation_status');
CREATE TRIGGER translation_status_touch_updated_at BEFORE UPDATE ON translation_status
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE translation_status IS 'C5-05 翻译状态：每个页面的每种译文一行。源文改了标过期，人工改过的译文锁定、不被自动翻译覆盖；过期的译文在发布质检里是警告项（C6-03）';
COMMENT ON COLUMN translation_status.locale IS '译文的语言，取值与 packages/core 的 SITE_LOCALES 一致';
COMMENT ON COLUMN translation_status.source_locale IS '这份译文从哪种语言来（英文主文案，或繁体由简体按地区转换）';
COMMENT ON COLUMN translation_status.status IS 'UP_TO_DATE 最新；STALE 过期（源文改过）；MANUAL_LOCKED 人工改过，自动翻译不覆盖';
COMMENT ON COLUMN translation_status.source_version_id IS '译文依据的源文所在的页面版本；源文再改就据此判定过期';

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('translation_status', 'TENANT', 'C5', false, false, '页面 × 语言的翻译状态');
