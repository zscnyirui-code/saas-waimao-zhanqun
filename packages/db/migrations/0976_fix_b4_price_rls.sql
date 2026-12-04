-- =====================================================================
-- FIX-B4-PRICE-RLS（ADM-PROD 安全预审 F2）：price_tier、product_revision 按角色收紧
-- 原 0330 只按租户隔离，“成本价、底价只给产品写权限的人”“只有写权限的人能改价格、留版本”全靠应用层。
-- 这里补数据库层的纵深防御（限制性策略，与原有按租户的宽松策略同时生效）：
--   * price_tier 的写入（INSERT / UPDATE / DELETE）要求 product.manage 写权限；
--   * price_tier 中 COST、FLOOR 两类内部价格，只有 product.manage 写权限的成员和系统发起的程序会话
--     （app.initiator = SYSTEM；买家发起的程序会话不行，免得内部价流进对买家的回复）看得到；
--     TIER、RANGE 照旧对本租户成员可见；
--   * product_revision 的追加要求 product.manage 写权限；读取要求 product.manage 至少读权限（财务看不到），
--     程序会话只放行系统发起的（买家发起的读不到快照）。
--     已知余项：快照里含成本价、底价，读权限的人（业务、只读）直接查库仍读得到；读权限的人又要看版本列表，
--     需把内部价拆到单独的列再按角色保护，记为后续任务 FU-B4-REVISION-INTERNAL，目前靠应用层只给写权限的人返回快照。
--   * 程序会话（导入、AI 改写）目前没有写价格和版本的代码路径，这里不放行；以后需要时单独加策略。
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
  USING (tenant_id = app_tenant_id() AND (kind IN ('TIER', 'RANGE') OR (app_is_program_session() AND current_setting('app.initiator', true) = 'SYSTEM') OR app_member_can(app_tenant_id(), 'product.manage', 'write')));

CREATE POLICY product_writer_insert ON product_revision AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_tenant_id() AND app_member_can(app_tenant_id(), 'product.manage', 'write'));
CREATE POLICY product_reader_select ON product_revision AS RESTRICTIVE FOR SELECT TO app_user
  USING (tenant_id = app_tenant_id()
         AND ((app_is_program_session() AND current_setting('app.initiator', true) = 'SYSTEM')
              OR app_member_can(app_tenant_id(), 'product.manage', 'read')));
