-- =====================================================================
-- 1068_a5_invoice_profile.sql · A5-19 租户税务开票抬头持久化表
-- 严格遵守 invariants.test.ts：table_registry 登记、强制行级安全、租户唯一键与 timestamptz。
-- =====================================================================

CREATE TABLE IF NOT EXISTS invoice_profile (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_name         text NOT NULL CHECK (char_length(btrim(legal_name)) BETWEEN 1 AND 200),
  tax_id             text NOT NULL CHECK (char_length(btrim(tax_id)) BETWEEN 1 AND 80),
  registered_address text NOT NULL CHECK (char_length(btrim(registered_address)) BETWEEN 1 AND 400),
  billing_email      text NOT NULL CHECK (char_length(btrim(billing_email)) BETWEEN 3 AND 200),
  version            int NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id),
  UNIQUE (tenant_id, id)
);

SELECT app_secure_tenant_table('invoice_profile');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note)
VALUES ('invoice_profile', 'TENANT', 'A5', false, false, 'A5 租户税务开票抬头与账单接收邮箱')
ON CONFLICT (table_name) DO NOTHING;
