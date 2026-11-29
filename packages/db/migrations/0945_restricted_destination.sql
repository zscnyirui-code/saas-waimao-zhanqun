-- =====================================================================
-- 0945_restricted_destination.sql · 受限目的地（I2，R-140）
--   平台维护的国别名单：WARN 提醒、BLOCK 阻断；预置 KP/IR/SY/CU 为 WARN。
--   商户只读，平台可写；登记为 PLATFORM/I2。
-- =====================================================================
CREATE TABLE restricted_destination (
  country     char(2) PRIMARY KEY CHECK (country ~ '^[A-Z]{2}$'),
  level       text NOT NULL DEFAULT 'WARN' CHECK (level IN ('ALLOW', 'WARN', 'BLOCK')),
  basis       text NOT NULL CHECK (length(btrim(basis)) > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
SELECT app_secure_platform_table('restricted_destination', true);
SET LOCAL ROLE app_platform;
INSERT INTO restricted_destination (country, level, basis) VALUES
  ('KP', 'WARN', 'R-140：制裁与出口管制高风险国别，人工复核'),
  ('IR', 'WARN', 'R-140：制裁与出口管制高风险国别，人工复核'),
  ('SY', 'WARN', 'R-140：制裁与出口管制高风险国别，人工复核'),
  ('CU', 'WARN', 'R-140：制裁与出口管制高风险国别，人工复核');
RESET ROLE;
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('restricted_destination', 'PLATFORM', 'I2', false, false, 'R-140 受限目的地名单：WARN 提醒 / BLOCK 阻断；平台写，商户只读');
COMMENT ON TABLE restricted_destination IS 'I2 受限目的地名单（R-140）：平台维护；商户只读';

-- ---------- R-142：模型调用记录发起者与幂等键 ----------
ALTER TABLE model_call
  ADD COLUMN initiator_kind text NOT NULL DEFAULT 'SYSTEM' CHECK (initiator_kind IN ('MEMBER', 'SYSTEM', 'BUYER', 'STAFF')),
  ADD COLUMN initiator_id uuid;
COMMENT ON COLUMN model_call.initiator_kind IS 'R-142 发起者类型：MEMBER/SYSTEM/BUYER/STAFF；平台判定类调用记 STAFF 与员工编号';
