-- =====================================================================
-- 1017_ops_processing_activity.sql · O30 数据地图处理活动记录只追加表（OPS-MIG-PROCESSING-ACTIVITY）
-- 依据：DISPATCH-2026-12-15 §2-M2、0930_i5_compliance.sql（I5 合规运营）、UI-OP-12a（O30 / O46.MAP）。
--
-- 说明：
--   1. 新建平台级只追加表 processing_activity，按 (code, version) 版本化记录每项数据处理活动的名称、处理用途、
--      合法性依据、数据分类（DATA_LEVELS 子集）、数据主体类别、关联保留期限策略、子处理方代码列表、处理/存放国家及生效窗口；
--   2. BEFORE INSERT 触发器 trg_processing_activity_guard 强制核验：
--      - created_by 必须为当前会话在任平台员工（a5_require_staff）；
--      - 同一 code 首版 version 必须为 1，后续改版必须连续递增为 prev.version + 1；
--      - 同一 code 新版本的 effective_from 不得早于上一版的 effective_from；
--      - subprocessor_codes 中引用的每一项服务商代码必须已存在于 subprocessor.code；
--   3. 启用并强制行级安全（app_secure_platform_table(..., false)）且设为只增不改（app_make_append_only）：
--      app_user 与 app_public 无任何读写权限；app_platform 仅保留 SELECT 与 INSERT，严禁 UPDATE / DELETE / TRUNCATE；
--   4. 同迁移登记 table_registry（kind = 'PLATFORM', module = 'I5', append_only = true, public_read = false）。
-- =====================================================================

CREATE TABLE processing_activity (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_-]{1,62}$'),
  version             int NOT NULL CHECK (version > 0),
  name                text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  purpose             text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 1000),
  legal_basis         text NOT NULL CHECK (legal_basis IN ('CONTRACT', 'LEGITIMATE_INTEREST', 'CONSENT', 'LEGAL_OBLIGATION')),
  data_categories     text[] NOT NULL CHECK (
                        cardinality(data_categories) > 0
                        AND array_position(data_categories, NULL) IS NULL
                        AND data_categories <@ ARRAY['PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED']::text[]
                      ),
  data_subjects       text[] NOT NULL CHECK (
                        cardinality(data_subjects) > 0
                        AND i_text_array_valid(data_subjects, '^[^[:cntrl:]]{1,100}$', 50)
                      ),
  retention_policy_id uuid REFERENCES retention_policy(id),
  subprocessor_codes  text[] NOT NULL DEFAULT '{}' CHECK (i_text_array_valid(subprocessor_codes, '^[a-z][a-z0-9_-]{1,62}$', 50)),
  locations           text[] NOT NULL DEFAULT '{}' CHECK (i_text_array_valid(locations, '^[A-Z]{2}$', 50)),
  effective_from      timestamptz NOT NULL,
  effective_until     timestamptz,
  created_by          uuid NOT NULL REFERENCES user_account(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, version),
  CONSTRAINT processing_activity_period CHECK (effective_until IS NULL OR effective_until > effective_from)
);

CREATE INDEX processing_activity_by_code_version ON processing_activity (code, version DESC);
CREATE INDEX processing_activity_by_effective ON processing_activity (effective_from DESC, created_at DESC);

COMMENT ON TABLE processing_activity IS 'I5 / O30 数据处理活动登记（数据地图）：按 (code, version) 只追加不修改，改版则追加新版本；平台表，商户与买家端不可直读（1017）';
COMMENT ON COLUMN processing_activity.data_categories IS '涉及的数据分级，取值严格为 packages/core DATA_LEVELS 的非空子集';
COMMENT ON COLUMN processing_activity.subprocessor_codes IS '引用的子处理方稳定代码列表，插入时由触发器逐项核验存在于 subprocessor.code';
COMMENT ON COLUMN processing_activity.locations IS '数据处理与存放的 ISO 3166-1 alpha-2 国家代码列表';

CREATE FUNCTION trg_processing_activity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_prev        record;
  v_missing_sub text;
BEGIN
  PERFORM a5_require_staff(NEW.created_by, '登记数据处理活动');

  SELECT p.version, p.effective_from
    INTO v_prev
    FROM processing_activity p
   WHERE p.code = NEW.code
   ORDER BY p.version DESC
   LIMIT 1;

  IF v_prev.version IS NULL THEN
    IF NEW.version <> 1 THEN
      RAISE EXCEPTION '处理活动 % 的首个版本号必须为 1（收到 %）', NEW.code, NEW.version USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.version <> v_prev.version + 1 THEN
      RAISE EXCEPTION '处理活动 % 的新版本号必须连续递增为 %（收到 %）', NEW.code, v_prev.version + 1, NEW.version USING ERRCODE = '23514';
    END IF;
    IF NEW.effective_from < v_prev.effective_from THEN
      RAISE EXCEPTION '处理活动 % 新版本的生效时间（%）不能早于上一版（%）', NEW.code, NEW.effective_from, v_prev.effective_from USING ERRCODE = '23514';
    END IF;
  END IF;

  IF cardinality(NEW.subprocessor_codes) > 0 THEN
    SELECT u.sc
      INTO v_missing_sub
      FROM unnest(NEW.subprocessor_codes) AS u(sc)
     WHERE NOT EXISTS (SELECT 1 FROM subprocessor s WHERE s.code = u.sc)
     LIMIT 1;
    IF v_missing_sub IS NOT NULL THEN
      RAISE EXCEPTION '处理活动 % 引用了未登记的子处理方代码：%', NEW.code, v_missing_sub USING ERRCODE = '23503';
    END IF;
  END IF;

  NEW.created_at := now();
  RETURN NEW;
END $$;

COMMENT ON FUNCTION trg_processing_activity_guard() IS 'processing_activity 追加守卫：核验在任平台员工、连续版本号、单调不倒退的生效时间及已登记子处理方引用';

CREATE TRIGGER processing_activity_guard BEFORE INSERT ON processing_activity
  FOR EACH ROW EXECUTE FUNCTION trg_processing_activity_guard();

SELECT app_secure_platform_table('processing_activity', false);
SELECT app_make_append_only('processing_activity');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('processing_activity', 'PLATFORM', 'I5', true, false, 'O30 数据处理活动登记（数据地图）：按 (code, version) 只增不改；平台只读投影供 O46.MAP 引用');
