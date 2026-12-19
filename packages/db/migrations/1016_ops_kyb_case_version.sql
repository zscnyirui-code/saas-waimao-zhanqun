-- =====================================================================
-- 1016_ops_kyb_case_version.sql · 企业验证案件乐观并发版本号列与单调递增触发器（OPS-MIG-KYB-CASE-VERSION）
-- 依据：DISPATCH-2026-12-15 §2-M4、0130_a4_kyb.sql（kyb_case）、UI-OP-03（F07 并发复核 409 冲突消解）。
--
-- 说明：
--   1. 为 kyb_case 新增乐观锁版本号列 version（int NOT NULL DEFAULT 1 CHECK (version >= 1)），存量行自动回填为 1；
--   2. 新增 BEFORE INSERT OR UPDATE 触发器 kyb_case_z_version_bump（按字母序排在 kyb_case_guard 与
--      kyb_case_touch_updated_at 之后执行）：INSERT 时强制置 NEW.version := 1（防止调用方伪造初值），
--      每次有效 UPDATE 强制置 NEW.version := OLD.version + 1（防止跳号或覆盖），供运营台仓储按
--      WHERE id = $1 AND version = $2 实现原子乐观并发控制。
-- =====================================================================

ALTER TABLE kyb_case
  ADD COLUMN version int NOT NULL DEFAULT 1
  CONSTRAINT kyb_case_version_positive CHECK (version >= 1);

COMMENT ON COLUMN kyb_case.version IS '乐观并发复核版本号：新建与存量回填均为 1，每次更新由触发器自动递增 1（1016 · OPS-MIG-KYB-CASE-VERSION）';

CREATE FUNCTION trg_kyb_case_version_bump() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.version := 1;
  ELSE
    NEW.version := OLD.version + 1;
  END IF;
  RETURN NEW;
END $$;

COMMENT ON FUNCTION trg_kyb_case_version_bump() IS 'kyb_case 乐观锁版本号单调递增守卫：新建固定为 1，每次更新在旧版基础上加 1';

CREATE TRIGGER kyb_case_z_version_bump BEFORE INSERT OR UPDATE ON kyb_case
  FOR EACH ROW EXECUTE FUNCTION trg_kyb_case_version_bump();
