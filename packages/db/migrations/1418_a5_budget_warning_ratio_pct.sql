-- 1418_a5_budget_warning_ratio_pct.sql
-- A5-13 / D-13: persist custom budget warning ratio percentage and zero/low-balance toast & in-app inbox toggles on budget.

ALTER TABLE budget
  ADD COLUMN IF NOT EXISTS warning_ratio_pct integer NOT NULL DEFAULT 80 CHECK (warning_ratio_pct >= 1 AND warning_ratio_pct <= 100),
  ADD COLUMN IF NOT EXISTS zero_balance_toast_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS zero_balance_inbox_enabled boolean NOT NULL DEFAULT true;
