-- 1160 · D4-07 名片识别：名片上的职位存到联系人上。只加可空列，旧代码不受影响。
ALTER TABLE contact ADD COLUMN job_title text CHECK (length(btrim(job_title)) BETWEEN 1 AND 200);
COMMENT ON COLUMN contact.job_title IS 'PII：买家职位（名片识别或手工录入）';
