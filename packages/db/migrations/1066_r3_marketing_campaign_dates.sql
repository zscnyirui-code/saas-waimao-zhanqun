-- 1066_r3_marketing_campaign_dates.sql
-- Track 4 P0: 为 marketing_campaign 增加 start_date / end_date 日期字段及顺序约束，持久化投放周期并阻止倒置日期。

ALTER TABLE marketing_campaign
  ADD COLUMN IF NOT EXISTS start_date date,
  ADD COLUMN IF NOT EXISTS end_date   date;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'marketing_campaign_date_order'
       AND conrelid = 'marketing_campaign'::regclass
  ) THEN
    ALTER TABLE marketing_campaign
      ADD CONSTRAINT marketing_campaign_date_order
      CHECK (start_date IS NULL OR end_date IS NULL OR end_date >= start_date);
  END IF;
END $$;
