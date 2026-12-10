-- B7-04：商户确认的是属于某种语言对的译文，不是脱离语言的两段文本。
-- 扩充 0360 的确认条件；保留原触发器、身份检查和行级策略，不改动存量记录。
CREATE OR REPLACE FUNCTION trg_translation_memory_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.source_locale, NEW.source_text, NEW.target_locale, NEW.target_text)
       IS DISTINCT FROM (OLD.source_locale, OLD.source_text, OLD.target_locale, OLD.target_text)
     AND NEW.confirmed_at IS NOT DISTINCT FROM OLD.confirmed_at THEN
    RAISE EXCEPTION '句段或语言对改了要重新确认' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
