-- =====================================================================
-- FIX-B4-PRICE-RLS（ADM-PROD 安全预审 F2）：price_tier、product_revision 按角色收紧
-- 原 0330 只按租户隔离，“成本价、底价只给产品写权限的人”“只有写权限的人能改价格、留版本”全靠应用层。
-- 这里补数据库层的纵深防御（限制性策略，与原有按租户的宽松策略同时生效）：
--   * price_tier 的写入（INSERT / UPDATE / DELETE）要求 product.manage 写权限；
--   * price_tier 中 COST、FLOOR 两类内部价格，只有 product.manage 写权限的成员和系统程序会话看得到；
--     TIER、RANGE 照旧对本租户成员可见；
--   * product_revision 的追加要求 product.manage 写权限（快照列的读限制仍在应用层：读权限的人要看版本列表）。
-- app_member_can 只认本租户在任（ACTIVE）成员，被停用的成员一律不通过。只作用于 app_user，平台与买家端不受影响。
-- =====================================================================

CREATE POLICY product_writer_insert ON price_tier AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_tenant_id() AND app_member_can(app_tenant_id(), 'product.manage', 'write'));
CREATE POLICY product_writer_update ON price_tier AS RESTRICTIVE FOR UPDATE TO app_user
  USING (tenant_id = app_tenant_id() AND app_member_can(app_tenant_id(), 'product.manage', 'write'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_member_can(app_tenant_id(), 'product.manage', 'write'));
CREATE POLICY product_writer_delete ON price_tier AS RESTRICTIVE FOR DELETE TO app_user
  USING (tenant_id = app_tenant_id() AND app_member_can(app_tenant_id(), 'product.manage', 'write'));
CREATE POLICY internal_price_read ON price_tier AS RESTRICTIVE FOR SELECT TO app_user
  USING (tenant_id = app_tenant_id() AND (kind IN ('TIER', 'RANGE') OR app_is_program_session() OR app_member_can(app_tenant_id(), 'product.manage', 'write')));

CREATE POLICY product_writer_insert ON product_revision AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_tenant_id() AND app_member_can(app_tenant_id(), 'product.manage', 'write'));
