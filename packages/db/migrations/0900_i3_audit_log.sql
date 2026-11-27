-- =====================================================================
-- 0900_i3_audit_log.sql · I3 审计日志
-- 模块卡“数据”：audit_log（基线表，归本域）。另加 audit_digest：I3-03“每日摘要写入不可改的存储”的登记。
--
-- audit_log 的改动（共用规范第 4 节把它列为“保留：结构与约束不变”；下面只加列、放宽取值、补拦截，不删不改已有的列）：
--   * actor_type 放宽到 packages/core/src/events.ts 的 ACTOR_TYPES：加 BUYER（买家）、PROVIDER（外部系统的回调）。
--     旧取值（USER、STAFF、AI、SYSTEM）都在新取值里，已有数据不需要映射。约束名从系统表里查，不靠猜。
--   * I3-02 的字段补齐：员工 staff_id、访问理由 access_reason、请求编号 request_id。
--     “变更摘要”就是基线的 metadata（只存编号与摘要，I3-06）：限定为对象、限长，防止把正文整段塞进来。
--     “来源地址”就是基线的 ip（PII，安全审计用）。
--   * 运营台跨租户访问的审计（I1-08、I1-09）：staff_id、access_reason 的默认值就是 app_staff_id()、app_access_reason()
--     （数据访问层 asPlatform 在每个事务开头设置）；插入前的触发器再兜一次底：
--       - 员工编号只能是当前会话的员工：不能冒用别的员工，没有员工会话也写不了员工编号（商户请求伪造不了员工记录）；
--       - app_platform 写入时必须带上员工与理由；
--       - actor_type = STAFF 的行必须有员工、理由，actor_id 就是这位员工；
--       - 时间由数据库盖（created_at 一律取 now()），不许回填。
--     应用要写审计，照常 INSERT 业务列即可，员工与理由由默认值和触发器带上，不需要另调函数。
--   * 只增不改：用 app_make_append_only 补上行级的改删拦截和 TRUNCATE 拦截（基线只收了应用角色的改删权限，
--     库所有者仍能 TRUNCATE）。
--   * 指向 tenant 的外键从 ON DELETE SET NULL 改为默认的限制删除（DATABASE.md 第 3 节第 9 条）：
--     只增不改之后，置空本身就是一次 UPDATE，会被拦下；审计日志要保留不少于 24 个月（I3-04），
--     有审计记录的租户行先留着，到期由保留期任务清理。
-- =====================================================================

-- ---------- 1. actor_type 放宽到 ACTOR_TYPES ----------
DO $$
DECLARE
  c text;
  n int := 0;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'audit_log'::regclass AND con.contype = 'c'
      AND con.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = con.conrelid AND a.attname = 'actor_type')]
  LOOP
    EXECUTE format('ALTER TABLE audit_log DROP CONSTRAINT %I', c);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN RAISE EXCEPTION 'audit_log.actor_type 上应当恰好有一条 CHECK 约束，实际找到 % 条', n; END IF;
END $$;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_actor_type_check
  CHECK (actor_type IN ('USER', 'STAFF', 'AI', 'SYSTEM', 'BUYER', 'PROVIDER'));

-- ---------- 2. 指向 tenant 的外键改为限制删除 ----------
DO $$
DECLARE
  c text;
  n int := 0;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'audit_log'::regclass AND con.contype = 'f' AND con.confrelid = 'tenant'::regclass
  LOOP
    EXECUTE format('ALTER TABLE audit_log DROP CONSTRAINT %I', c);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN RAISE EXCEPTION 'audit_log 上指向 tenant 的外键应当恰好有一条，实际找到 % 条', n; END IF;
END $$;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenant(id);

-- ---------- 3. 补齐 I3-02 的字段 ----------
ALTER TABLE audit_log
  ADD COLUMN staff_id      uuid DEFAULT app_staff_id(),                 -- 当时在运营台操作的员工（user_account.id）；不建外键：审计记录比员工账号活得长
  ADD COLUMN access_reason text DEFAULT app_access_reason(),            -- 员工给出的理由（I1-03、I1-09）
  ADD COLUMN request_id    text;                                        -- 请求编号，与结构化日志、链路追踪对得上（I6-01）
ALTER TABLE audit_log
  ADD CONSTRAINT audit_log_access_reason_length CHECK (access_reason IS NULL OR length(btrim(access_reason)) BETWEEN 4 AND 500),
  ADD CONSTRAINT audit_log_request_id_shape CHECK (request_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  ADD CONSTRAINT audit_log_staff_shape CHECK (actor_type <> 'STAFF' OR (staff_id IS NOT NULL AND access_reason IS NOT NULL AND actor_id IS NOT DISTINCT FROM staff_id)),
  ADD CONSTRAINT audit_log_metadata_shape CHECK (metadata IS NULL OR (jsonb_typeof(metadata) = 'object' AND length(metadata::text) <= 8000));

CREATE INDEX audit_log_by_staff ON audit_log (staff_id, created_at DESC) WHERE staff_id IS NOT NULL;
CREATE INDEX audit_log_by_request ON audit_log (request_id) WHERE request_id IS NOT NULL;

-- ---------- 4. 插入前：员工与理由从会话上下文带上，并核对 ----------
CREATE FUNCTION trg_audit_log_context() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- 员工编号只能是当前会话的员工（数据访问层 asPlatform 设置的 app.staff_id）
  IF NEW.staff_id IS DISTINCT FROM app_staff_id() THEN
    IF NEW.staff_id IS NOT NULL THEN
      RAISE EXCEPTION '审计日志里的员工必须是当前会话的员工，不能冒用' USING ERRCODE = '42501';
    END IF;
    NEW.staff_id := app_staff_id();
  END IF;
  NEW.access_reason := coalesce(NEW.access_reason, app_access_reason());
  IF NEW.actor_type = 'STAFF' THEN
    NEW.actor_id := coalesce(NEW.actor_id, NEW.staff_id);
  END IF;
  IF current_user = 'app_platform' AND (NEW.staff_id IS NULL OR NEW.access_reason IS NULL) THEN
    RAISE EXCEPTION '平台角色写审计日志必须带上员工与理由（app.staff_id、app.access_reason）' USING ERRCODE = '42501';
  END IF;
  NEW.created_at := now();   -- 时间由数据库盖，不许回填
  RETURN NEW;
END $$;
CREATE TRIGGER audit_log_context BEFORE INSERT ON audit_log
  FOR EACH ROW EXECUTE FUNCTION trg_audit_log_context();

-- ---------- 5. 只增不改：行级改删与 TRUNCATE 都拦（库所有者也不行） ----------
SELECT app_make_append_only('audit_log');

COMMENT ON TABLE audit_log IS 'I3 审计日志：登录与认证、权限变更、事实确认、发布、每一个自动化动作、收款配置变更、数据导出与删除、员工访问（I3-01）。只增不改，任何角色都改不了、删不了、清空不了（I3-03）；保留不少于 24 个月（I3-04）；商户能看、能导出本租户的（I3-05）；只存编号与摘要，不存个人数据正文和密钥（I3-06）。平台级操作的 tenant_id 为空。清理依据：created_at，由保留期任务按期限清理';
COMMENT ON COLUMN audit_log.actor_type IS '操作者类型，取值与 packages/core 的 ACTOR_TYPES 一致：USER 商户成员；STAFF 平台员工；AI 模型；SYSTEM 平台程序；BUYER 买家；PROVIDER 外部系统的回调';
COMMENT ON COLUMN audit_log.actor_id IS 'USER、STAFF 是账号编号（STAFF 时必须等于 staff_id）；其余为空';
COMMENT ON COLUMN audit_log.staff_id IS '当时在运营台操作的员工：默认取 app_staff_id()，触发器核对它就是当前会话的员工；平台角色写入时必填。不建外键：审计记录比员工账号保留得久';
COMMENT ON COLUMN audit_log.access_reason IS '员工给出的理由：默认取 app_access_reason()（会话级的跨租户理由），具体动作可以写得更细；平台角色写入时必填';
COMMENT ON COLUMN audit_log.request_id IS 'I3-02 请求编号：与结构化日志和链路追踪里的编号一致（I6-01）';
COMMENT ON COLUMN audit_log.metadata IS 'I3-02 变更摘要：对象，限 8000 字符；只放编号、字段名与前后取值的摘要，不放个人数据正文和密钥（I3-06）';
COMMENT ON COLUMN audit_log.ip IS 'PII：I3-02 来源地址，安全审计用；随审计日志保留不少于 24 个月';
COMMENT ON COLUMN audit_log.created_at IS '由数据库盖的时刻（插入时一律取 now()），不许回填';

UPDATE table_registry SET module = 'I3',
  note = '只增不改（0900 补了改删与 TRUNCATE 拦截）；平台级操作的 tenant_id 为空；员工与理由由会话上下文带上'
WHERE table_name = 'audit_log';

-- ---------- 6. audit_digest：每日摘要 ----------
-- 按 UTC 日期算当天全部审计记录的摘要：按 (created_at, id) 排序后逐行转成 JSON 文本、换行拼接，取 SHA-256。
-- 函数内固定时区为 UTC，摘要与会话时区无关；以调用者的权限执行（平台角色读得到全部行）。
CREATE FUNCTION audit_log_day_digest(p_day date) RETURNS TABLE (row_count bigint, digest text)
LANGUAGE sql STABLE SET TimeZone = 'UTC' AS $$
  SELECT count(*),
         encode(sha256(convert_to(coalesce(string_agg(to_jsonb(a)::text, E'\n' ORDER BY a.created_at, a.id), ''), 'UTF8')), 'hex')
    FROM audit_log a
   WHERE a.created_at >= (p_day::timestamp AT TIME ZONE 'UTC')
     AND a.created_at <  ((p_day + 1)::timestamp AT TIME ZONE 'UTC')
$$;
REVOKE ALL ON FUNCTION audit_log_day_digest(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit_log_day_digest(date) TO app_platform;
COMMENT ON FUNCTION audit_log_day_digest(date) IS 'I3-03 某个 UTC 日期全部审计记录的行数与 SHA-256 摘要（按 created_at、id 排序，逐行 JSON 文本换行拼接）；只授权给 app_platform';

CREATE TABLE audit_digest (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  day         date NOT NULL UNIQUE,                                   -- UTC 日期；同一天只登记一次
  row_count   bigint NOT NULL CHECK (row_count >= 0),
  digest      text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),        -- audit_log_day_digest 算出的 SHA-256
  storage_key text NOT NULL CHECK (length(btrim(storage_key)) BETWEEN 1 AND 1024),  -- 摘要文件在不可改存储（对象锁）里的位置
  created_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE audit_digest IS 'I3 审计日志的每日摘要（I3-03）：每个 UTC 日期一行，记下当天的行数、SHA-256 与摘要文件在不可改存储里的位置，用于事后核对审计日志没有被动过。只增不改；平台写入，商户不可见';
SELECT app_secure_platform_table('audit_digest');
SELECT app_make_append_only('audit_digest');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('audit_digest', 'PLATFORM', 'I3', true, false, '审计日志每日摘要的登记；只增不改，商户不可见');
