-- =====================================================================
-- 0360_b7_glossary.sql · B7 术语库与翻译记忆
-- 模块卡“数据”：glossary_term、translation_memory。
--
--   * glossary_term       基线只有“中文原词 → 目标语言”。资料的源语言不只中文（种子商户是中文和英文，决策 70；B6-12），
--                         所以 source_zh 改名为 source_term，另加源语言 source_locale（默认 zh-CN，存量数据就是中文）。
--                         加禁译词（B7-02：品牌名、型号、专有名词保持原样）、来源（行业包种子、商户自建、来自已确认的事实，B7-01）。
--                         唯一键从 (租户, 原词, 目标语言) 换成 (租户, 源语言, 原词, 目标语言)。
--   * translation_memory  翻译记忆（B7-04，R2）：商户确认过的句段入库，同样的句子不再重译。只收有确认人的句段，
--                         确认人只能是登录的本人；同一租户、同一语言对、同一原句只有一条；译文改了要重新确认。
-- 术语命中检查（B7-03）、变更联动（B7-05）是程序的事，库里提供按语言对与原词的查询。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. glossary_term
-- ---------------------------------------------------------------------
ALTER TABLE glossary_term RENAME COLUMN source_zh TO source_term;

-- 旧的唯一键 (tenant_id, source_term, locale) 换成带源语言的。约束名从系统表里查。
DO $$
DECLARE
  c text;
  n int := 0;
BEGIN
  FOR c IN SELECT con.conname FROM pg_constraint con WHERE con.conrelid = 'glossary_term'::regclass AND con.contype = 'u' LOOP
    EXECUTE format('ALTER TABLE glossary_term DROP CONSTRAINT %I', c);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN RAISE EXCEPTION 'glossary_term 上应当恰好有一个唯一约束，实际找到 % 个', n; END IF;
END $$;

ALTER TABLE glossary_term
  ADD COLUMN source_locale    text NOT NULL DEFAULT 'zh-CN'
    CHECK (source_locale IN ('en','zh-CN','zh-TW','es','de','fr','pt','ar','ru','ja','vi','id','ms','th','ko')),
  ADD COLUMN do_not_translate boolean NOT NULL DEFAULT false,
  ADD COLUMN origin           text NOT NULL DEFAULT 'MERCHANT' CHECK (origin IN ('PACK_SEED', 'MERCHANT', 'FACT')),
  ADD COLUMN created_at       timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN updated_at       timestamptz NOT NULL DEFAULT now();
ALTER TABLE glossary_term
  ADD CONSTRAINT glossary_term_locale_check
    CHECK (locale IN ('en','zh-CN','zh-TW','es','de','fr','pt','ar','ru','ja','vi','id','ms','th','ko')),
  ADD CONSTRAINT glossary_term_cross_language CHECK (locale <> source_locale),
  ADD CONSTRAINT glossary_term_not_blank CHECK (btrim(source_term) <> '' AND btrim(target) <> ''),
  -- 禁译词（B7-02）：译法就是原词
  ADD CONSTRAINT glossary_term_dnt_keeps_source CHECK (NOT do_not_translate OR target = source_term),
  ADD CONSTRAINT glossary_term_uq UNIQUE (tenant_id, source_locale, source_term, locale);

COMMENT ON TABLE glossary_term IS 'B7 术语库（B7-01）：源语言原词 → 各语言的标准译法；行业包提供种子（pack_term），商户可增改。翻译和文案生成后由程序检查术语是否命中（B7-03）';
COMMENT ON COLUMN glossary_term.source_term IS '源语言的原词（基线叫 source_zh，0360 改名：源语言不只中文）';
COMMENT ON COLUMN glossary_term.source_locale IS '原词的语言；存量数据都是中文，默认 zh-CN';
COMMENT ON COLUMN glossary_term.locale IS '目标语言，取值与 packages/core 的 SITE_LOCALES 一致';
COMMENT ON COLUMN glossary_term.do_not_translate IS 'B7-02 禁译词：品牌名、型号、专有名词保持原样（target 必须等于 source_term）';
COMMENT ON COLUMN glossary_term.origin IS 'B7-01 来源：PACK_SEED 行业包种子、MERCHANT 商户自建或改过、FACT 来自已确认的事实（如品牌名、型号）';
CREATE TRIGGER glossary_term_touch BEFORE UPDATE ON glossary_term
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 2. translation_memory
-- ---------------------------------------------------------------------
CREATE TABLE translation_memory (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  source_locale text NOT NULL CHECK (source_locale IN ('en','zh-CN','zh-TW','es','de','fr','pt','ar','ru','ja','vi','id','ms','th','ko')),
  source_text   text NOT NULL CHECK (btrim(source_text) <> ''),
  target_locale text NOT NULL CHECK (target_locale IN ('en','zh-CN','zh-TW','es','de','fr','pt','ar','ru','ja','vi','id','ms','th','ko')),
  target_text   text NOT NULL CHECK (btrim(target_text) <> ''),
  confirmed_by  uuid NOT NULL REFERENCES user_account(id),
  confirmed_at  timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT translation_memory_cross_language CHECK (source_locale <> target_locale)
);
-- 同一个句子、同一个语言对只有一条（按原句的摘要建索引：句段可能很长，超出普通索引的长度上限）
CREATE UNIQUE INDEX translation_memory_segment_uq ON translation_memory (tenant_id, source_locale, target_locale, md5(source_text));
COMMENT ON TABLE translation_memory IS 'B7 翻译记忆（B7-04，R2）：商户确认过的句段，同样的句子不再重译、保证前后一致。查找按 (租户, 源语言, 目标语言, md5(原句)) 再核对原句。只收有确认人的句段';
COMMENT ON COLUMN translation_memory.confirmed_by IS '确认这条译文的商户成员；商户角色下只能是当前登录用户本人（模型的译文没人确认就进不来）';
SELECT app_secure_tenant_table('translation_memory');

-- 译文改了要在同一次更新里重新确认
CREATE FUNCTION trg_translation_memory_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.target_text IS DISTINCT FROM OLD.target_text OR NEW.source_text IS DISTINCT FROM OLD.source_text)
     AND NEW.confirmed_at IS NOT DISTINCT FROM OLD.confirmed_at THEN
    RAISE EXCEPTION '句段改了要重新确认' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER translation_memory_guard BEFORE UPDATE ON translation_memory
  FOR EACH ROW EXECUTE FUNCTION trg_translation_memory_guard();
CREATE TRIGGER translation_memory_session_user BEFORE INSERT OR UPDATE ON translation_memory
  FOR EACH ROW EXECUTE FUNCTION b_require_session_user('confirmed_by');
CREATE TRIGGER translation_memory_touch BEFORE UPDATE ON translation_memory
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('translation_memory', 'TENANT', 'B7', false, false, '翻译记忆；只收商户本人确认过的句段');
UPDATE table_registry SET note = 'B7 术语库；source_zh 改名 source_term，加源语言与禁译词（0360）' WHERE table_name = 'glossary_term';
