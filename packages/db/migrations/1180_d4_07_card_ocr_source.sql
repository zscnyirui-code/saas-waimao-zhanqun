-- 1180 · D4-07 Google Cloud Vision 名片识别：在 company 与 contact 的 source 枚举中加入 CARD_OCR，严格区分真实 OCR 识别与手工录入（MANUAL）/ 批量导入（IMPORT）。
DO $$
DECLARE
  con_name text;
BEGIN
  FOR con_name IN
    SELECT c.conname
      FROM pg_constraint c
     WHERE c.conrelid = 'company'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%INQUIRY%'
       AND pg_get_constraintdef(c.oid) LIKE '%MANUAL%'
  LOOP
    EXECUTE format('ALTER TABLE company DROP CONSTRAINT %I', con_name);
  END LOOP;

  FOR con_name IN
    SELECT c.conname
      FROM pg_constraint c
     WHERE c.conrelid = 'contact'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%INQUIRY%'
       AND pg_get_constraintdef(c.oid) LIKE '%MANUAL%'
  LOOP
    EXECUTE format('ALTER TABLE contact DROP CONSTRAINT %I', con_name);
  END LOOP;
END $$;

ALTER TABLE company
  ADD CONSTRAINT company_source_v2_check
    CHECK (source IN ('INQUIRY', 'CHAT', 'IMPORT', 'MANUAL', 'CARD_OCR'));

ALTER TABLE contact
  ADD CONSTRAINT contact_source_v2_check
    CHECK (source IN ('INQUIRY', 'CHAT', 'IMPORT', 'MANUAL', 'CARD_OCR'));
