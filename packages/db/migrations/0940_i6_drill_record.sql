-- =====================================================================
-- 0940_i6_drill_record.sql · I6 可观测性、备份与安全工程：演练记录
-- I6 模块卡没有列“数据”一栏；I6-04“每季度做一次恢复演练并记录用时”要落库，新建 drill_record。
-- I5-05 的泄露响应演练（每半年一次）也记在这里：演练本身走 breach_incident（is_drill），这里记演练的结果与用时。
-- 监控、告警、日志、追踪、备份本身都在基础设施里（infra/），不进业务库。
--
--   * 一行 = 一次演练：类别、开始与结束、用时（由数据库算）、是否通过、发现的问题。
--     恢复演练要写恢复方式（时间点恢复或每日快照）与恢复到的时刻；通过的恢复演练必须核对过数据。
--   * 演练记录是凭证：只增不改。平台表，商户不可见。
-- =====================================================================

CREATE TABLE drill_record (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind               text NOT NULL CHECK (kind IN ('BACKUP_RESTORE', 'BREACH_RESPONSE')),
  breach_incident_id uuid REFERENCES breach_incident(id),                -- 泄露响应演练对应的演练事件（is_drill）
  backup_type        text CHECK (backup_type IN ('PITR', 'SNAPSHOT')),    -- 恢复演练：时间点恢复，或跨区域的每日快照
  recovery_point     timestamptz,                                         -- 恢复演练：恢复到的时刻
  started_at         timestamptz NOT NULL,
  finished_at        timestamptz NOT NULL,
  duration           interval GENERATED ALWAYS AS (finished_at - started_at) STORED,  -- I6-04 记录用时
  outcome            text NOT NULL CHECK (outcome IN ('PASSED', 'FAILED')),
  data_verified      boolean NOT NULL DEFAULT false,                      -- 恢复后核对了数据（行数、校验和、抽查）
  findings           text CHECK (length(findings) <= 10000),              -- 发现的问题与改进项
  performed_by       uuid REFERENCES user_account(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT drill_record_timing CHECK (finished_at >= started_at),
  -- 恢复演练要写恢复方式与恢复到的时刻（不晚于开始演练）；泄露响应演练不写这两项，可以挂一个演练事件
  CONSTRAINT drill_record_kind_shape CHECK (CASE kind
    WHEN 'BACKUP_RESTORE'  THEN backup_type IS NOT NULL AND recovery_point IS NOT NULL AND recovery_point <= started_at
                                AND breach_incident_id IS NULL
    WHEN 'BREACH_RESPONSE' THEN backup_type IS NULL AND recovery_point IS NULL
  END),
  CONSTRAINT drill_record_restore_verified CHECK (kind <> 'BACKUP_RESTORE' OR outcome <> 'PASSED' OR data_verified),
  CONSTRAINT drill_record_failed_findings CHECK (outcome <> 'FAILED' OR length(btrim(coalesce(findings, ''))) > 0)
);
CREATE INDEX drill_record_latest ON drill_record (kind, finished_at DESC);

COMMENT ON TABLE drill_record IS 'I6 演练记录：每季度的恢复演练（I6-04，记录用时）与每半年的泄露响应演练（I5-05）。用时由数据库算；通过的恢复演练必须核对过数据；失败要写发现的问题。只增不改；平台表，商户不可见';
COMMENT ON COLUMN drill_record.backup_type IS 'PITR 时间点恢复（保留 7 天以上）；SNAPSHOT 跨区域的每日快照';
COMMENT ON COLUMN drill_record.duration IS '用时 = 结束 - 开始，由数据库算（I6-04 记录用时）';

-- 泄露响应演练只能挂在演练事件上，不能挂在真实事件上
CREATE FUNCTION trg_drill_record_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.breach_incident_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM breach_incident i WHERE i.id = NEW.breach_incident_id AND i.is_drill) THEN
    RAISE EXCEPTION '演练记录只能关联演练事件（is_drill），不能关联真实的泄露事件';
  END IF;
  IF NEW.finished_at > now() THEN RAISE EXCEPTION '演练还没结束，不能记结束时刻'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER drill_record_guard BEFORE INSERT ON drill_record
  FOR EACH ROW EXECUTE FUNCTION trg_drill_record_guard();

SELECT app_secure_platform_table('drill_record');
SELECT app_make_append_only('drill_record');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('drill_record', 'PLATFORM', 'I6', true, false, '恢复演练与泄露响应演练的记录与用时；只增不改；商户不可见');
