-- 1202_company_profile_field_visibility.sql
-- /content/brand「是否在网站展示」：公司名、数字事实、公司故事、品牌视觉的选择落库（电话、邮箱、地址仍按 contacts 各项的 public 标记）。
-- 只加列、有默认值；company_profile 原有的行级安全与授权不变。
ALTER TABLE company_profile
  ADD COLUMN IF NOT EXISTS field_visibility jsonb NOT NULL DEFAULT '{}'::jsonb
  CHECK (jsonb_typeof(field_visibility) = 'object');
