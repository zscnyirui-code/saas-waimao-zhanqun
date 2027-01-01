-- =====================================================================
-- 1451_d1_inquiry_shipping_and_call_time.sql · D1 样品收货地址与预约通话时间列级落库
--
--   * shipping_address：Purchase/sample-checkout 买家样品收货地址（PII：VIEWER 只读角色脱敏，DSAR 导出与擦除覆盖）。
--   * preferred_call_time：Consult/book-a-call 买家预约通话时间段（DSAR 导出与擦除覆盖）。
--   * app_public 仅授予两列的列级 INSERT 权限，保持零 SELECT / UPDATE / DELETE 权限。
-- =====================================================================

ALTER TABLE inquiry
  ADD COLUMN shipping_address text,
  ADD COLUMN preferred_call_time text,
  ADD CONSTRAINT inquiry_shipping_address_shape CHECK (btrim(shipping_address) <> '' AND length(shipping_address) <= 512),
  ADD CONSTRAINT inquiry_preferred_call_time_shape CHECK (btrim(preferred_call_time) <> '' AND length(preferred_call_time) <= 200);

COMMENT ON COLUMN inquiry.shipping_address IS 'PII：买家样品收货地址（Purchase/sample-checkout）；只读角色脱敏，DSAR 导出与擦除覆盖';
COMMENT ON COLUMN inquiry.preferred_call_time IS 'D1 买家预约通话时间段（Consult/book-a-call）；DSAR 导出与擦除覆盖';

GRANT INSERT (shipping_address, preferred_call_time) ON inquiry TO app_public;
