-- 1429 · A5-06: a merchant may attach the bank slip to a pending bank transfer that has none yet.
-- Column grant plus a restrictive policy: only slip_storage_key, only MANUAL + PENDING, only while it is empty.
-- Amount, status and every other column stay platform-only; an attached slip cannot be replaced.

GRANT UPDATE (slip_storage_key) ON topup TO app_user;

CREATE POLICY merchant_attach_slip_only ON topup AS RESTRICTIVE FOR UPDATE TO app_user
  USING (tenant_id = app_tenant_id() AND method = 'MANUAL' AND status = 'PENDING' AND slip_storage_key IS NULL)
  WITH CHECK (tenant_id = app_tenant_id() AND method = 'MANUAL' AND status = 'PENDING' AND slip_storage_key IS NOT NULL);
