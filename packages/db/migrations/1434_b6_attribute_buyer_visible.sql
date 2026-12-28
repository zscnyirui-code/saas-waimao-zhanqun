-- =====================================================================
-- 1434 · B6-07: the merchant decides whether buyers see a field of their own. NULL = the built-in rule decides
--   (cost, margin and supplier names stay with the merchant); true or false = the merchant decided. Adds only.
-- =====================================================================
ALTER TABLE custom_attribute_def ADD COLUMN buyer_visible boolean;
COMMENT ON COLUMN custom_attribute_def.buyer_visible IS 'B6-07 买家能否看到这个字段的值：空=按内置规则（成本、利润、供应商不给买家看），真或假=商户自己定';
-- row level security of the table already applies; merchants write by column
GRANT INSERT (buyer_visible), UPDATE (buyer_visible) ON custom_attribute_def TO app_user;
