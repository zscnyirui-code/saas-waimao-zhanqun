-- =====================================================================
-- 0440_c6_release_qa.sql · C6 发布、版本与自动质检
-- 依据：方案 §6“修改 site_release：‘顾问质检人’改为‘质检报告编号’；加发布人与变更摘要”“新增 qa_report、qa_finding”；
--       C6 卡片“数据：site_release、qa_report、qa_finding、release_artifact”；C6-01 至 C6-12；C7-02。
--
--   * qa_report / qa_finding：每次质检一份报告，每一项给出位置、原因、修复入口（C6-04），随版本保存。
--     报告由平台写（商户只读，不能自己造一份“通过”）。报告出结果时，阻断项、警告项的数目由触发器按条目重算，
--     有阻断项就不可能是“通过”；出了结果的报告与条目不能再增改。
--   * site_release：
--       - “顾问质检人” qa_passed_by 废弃不删，改用 qa_report_id；它和本表的 id 一起组成外键，只能指向本版本自己的报告。
--       - 基线触发器“发布只能引用已批准的 SiteSpec 版本”改成新结构下的等价规则：进入 READY（质检通过）及之后的状态，
--         必须挂着本版本已通过的质检报告。引用旧 site_spec_version 的发布照旧要求那个版本已批准。
--         基线的“READY、LIVE 必须有 fact_check”随之换成“必须有质检报告”（事实校验是质检的阻断项之一，C6-02）。
--       - 加发布方式、变更摘要（C6-11）、冻结的站点设置、内容哈希（C6-07）、定时发布（C6-10，R2）、
--         自动同步类发布的常设授权（C6-06，R2）。发布人沿用基线的 published_by 列。
--       - 不可变（C6-07）：新建只能是 BUILDING；质检通过后冻结的输入不能改；上线之后内容列一律不能改，只能被替代；
--         终态什么都不能改。状态流转与 packages/core 的 releaseMachine 一致。
--       - 商户角色只能新建候选版本（点“发布”），状态推进全部由发布流程（平台角色）做：收回 UPDATE、DELETE。
--       - 静态快照必须放在 releases/<租户>/ 之下（C7-02）：别的租户的快照不可能挂到这个租户的版本上。
--       - “同一站点只有一个 LIVE”的唯一索引保留。
--   * release_page：发布清单。冻结草稿时每个页面取哪一版（C6-01），候选阶段之后不能再改；回滚、变更摘要、增量构建都据此。
--   * release_artifact：渲染产物，一个文件一行（路径、对象键、内容哈希）；上线之后不能再增改。
-- 取值来源（逐字一致）：
--   site_release.status          packages/core/src/state-machines.ts  releaseMachine（与基线取值相同，约束不用换）
--   release_page.page_type       packages/sitespec/src/page.ts        PAGE_TYPES
--   qa_finding.locale、release_artifact.locale   packages/core/src/locale.ts   SITE_LOCALES
-- qa_report.status、qa_finding.severity、site_release.publish_mode 是本模块自己的取值，core 里没有对应的状态机。
-- =====================================================================

-- ---------- qa_report：质检报告 ----------
CREATE TABLE qa_report (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  release_id      uuid NOT NULL,
  status          text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'PASSED', 'FAILED')),
  checker_version text NOT NULL CHECK (char_length(checker_version) BETWEEN 1 AND 80),
  blocking_count  int  NOT NULL DEFAULT 0 CHECK (blocking_count >= 0),
  warning_count   int  NOT NULL DEFAULT 0 CHECK (warning_count >= 0),
  scores          jsonb CHECK (jsonb_typeof(scores) = 'object'),
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, release_id, id),
  FOREIGN KEY (tenant_id, release_id) REFERENCES site_release (tenant_id, id) ON DELETE CASCADE,
  CHECK ((status = 'RUNNING') = (finished_at IS NULL)),
  CHECK (finished_at IS NULL OR finished_at >= started_at),
  CHECK (status <> 'PASSED' OR blocking_count = 0)
);
CREATE INDEX qa_report_by_release ON qa_report (tenant_id, release_id, started_at DESC);
SELECT app_secure_tenant_table('qa_report', 'SELECT');

-- ---------- qa_finding：质检条目 ----------
CREATE TABLE qa_finding (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  report_id  uuid NOT NULL,
  severity   text NOT NULL CHECK (severity IN ('BLOCKER', 'WARNING')),
  code       text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,63}$'),
  page_id    uuid,
  locale     text CHECK (locale IN ('en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id', 'ms', 'th', 'ko')),
  pointer    text CHECK (char_length(pointer) <= 600 AND (pointer = '' OR pointer LIKE '/%')),
  message    text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 2000),
  fix_url    text CHECK (char_length(fix_url) <= 2000 AND fix_url ~ '^/([^/\\[:space:]][^\\[:space:]]*)?$'),
  fact_id    uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, report_id) REFERENCES qa_report (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, page_id) REFERENCES page (tenant_id, id) ON DELETE SET NULL (page_id),
  FOREIGN KEY (tenant_id, fact_id) REFERENCES fact (tenant_id, id) ON DELETE SET NULL (fact_id)
);
CREATE INDEX qa_finding_by_report ON qa_finding (tenant_id, report_id, severity);
SELECT app_secure_tenant_table('qa_finding', 'SELECT');

-- 报告：新建时只能是 RUNNING；出结果时按条目重算数目（有阻断项就过不了 PASSED 的约束）；出了结果就不能再改
CREATE FUNCTION trg_qa_report_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'RUNNING' THEN
      RAISE EXCEPTION '质检报告新建时只能是 RUNNING：条目要先写进来，再出结果' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'RUNNING' THEN
    RAISE EXCEPTION '质检报告 % 已出结果（%），不能再修改', OLD.id, OLD.status USING ERRCODE = 'P0001';
  END IF;
  IF NEW.release_id IS DISTINCT FROM OLD.release_id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION '质检报告不能换到别的发布版本' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status <> 'RUNNING' THEN
    SELECT count(*) FILTER (WHERE f.severity = 'BLOCKER'), count(*) FILTER (WHERE f.severity = 'WARNING')
      INTO NEW.blocking_count, NEW.warning_count
      FROM qa_finding f WHERE f.report_id = NEW.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER qa_report_guard BEFORE INSERT OR UPDATE ON qa_report
  FOR EACH ROW EXECUTE FUNCTION trg_qa_report_guard();

-- 条目：只能在报告进行中增改；报告出结果之后，只允许“引用的页面或事实被删除时置空”这一种变化
CREATE FUNCTION trg_qa_finding_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  report_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.report_id IS DISTINCT FROM OLD.report_id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id) THEN
    RAISE EXCEPTION '质检条目不能换到别的报告' USING ERRCODE = 'P0001';
  END IF;
  SELECT r.status INTO report_status FROM qa_report r WHERE r.id = NEW.report_id;
  IF NOT FOUND OR report_status = 'RUNNING' THEN
    RETURN NEW;  -- 报告不存在时交给外键报错
  END IF;
  IF TG_OP = 'UPDATE'
     AND (NEW.page_id IS NULL OR NEW.page_id = OLD.page_id)
     AND (NEW.fact_id IS NULL OR NEW.fact_id = OLD.fact_id)
     AND (to_jsonb(NEW) - 'page_id' - 'fact_id') = (to_jsonb(OLD) - 'page_id' - 'fact_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '质检报告已出结果（%），条目不能再增改', report_status USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER qa_finding_guard BEFORE INSERT OR UPDATE ON qa_finding
  FOR EACH ROW EXECUTE FUNCTION trg_qa_finding_guard();

COMMENT ON TABLE qa_report IS 'C6-04 质检报告：每次质检一份，随发布版本保存。平台写入，商户只读；出了结果不可修改';
COMMENT ON COLUMN qa_report.status IS 'RUNNING 进行中；PASSED 通过（没有阻断项）；FAILED 未通过';
COMMENT ON COLUMN qa_report.checker_version IS '质检规则的版本，结果可复现';
COMMENT ON COLUMN qa_report.blocking_count IS 'C6-02 阻断项数目；出结果时由触发器按条目重算';
COMMENT ON COLUMN qa_report.warning_count IS 'C6-03 警告项数目；出结果时由触发器按条目重算';
COMMENT ON COLUMN qa_report.scores IS 'C6-03 性能、无障碍、搜索等评分';
COMMENT ON TABLE qa_finding IS 'C6-04 质检条目：每一项给出位置（页面、语言、文档内指针）、原因、修复入口。平台写入，商户只读';
COMMENT ON COLUMN qa_finding.severity IS 'BLOCKER 阻断项（C6-02）；WARNING 警告项（C6-03）';
COMMENT ON COLUMN qa_finding.code IS '条目代码，小写下划线，例如 unconfirmed_fact、broken_link、missing_privacy_page；清单由质检程序定义';
COMMENT ON COLUMN qa_finding.pointer IS '页面文档里的位置（RFC 6901 指针）';
COMMENT ON COLUMN qa_finding.fix_url IS '修复入口：后台里的站内路径（例如去事实账本确认这条事实）';
COMMENT ON COLUMN qa_finding.fact_id IS '涉及的事实（引用了未确认或过期的事实、高风险声明未绑定事实）';

-- ---------- site_release：结构调整 ----------
-- 新结构的发布不再引用 site_spec_version
ALTER TABLE site_release ALTER COLUMN spec_version_id DROP NOT NULL;

ALTER TABLE site_release
  ADD COLUMN qa_report_id       uuid,
  ADD COLUMN change_summary     jsonb,
  ADD COLUMN settings_snapshot  jsonb,
  ADD COLUMN content_hash       text,
  ADD COLUMN publish_mode       text NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN scheduled_at       timestamptz,
  ADD COLUMN autopilot_grant_id uuid,
  ADD COLUMN updated_at         timestamptz NOT NULL DEFAULT now();

-- 基线的“READY、LIVE 必须有 fact_check”换成“必须有质检报告”。约束名从系统表里查。
DO $$
DECLARE
  c text;
  n int := 0;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'site_release'::regclass AND con.contype = 'c' AND pg_get_constraintdef(con.oid) LIKE '%fact_check%'
  LOOP
    EXECUTE format('ALTER TABLE site_release DROP CONSTRAINT %I', c);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN RAISE EXCEPTION 'site_release 上应当恰好有一条涉及 fact_check 的 CHECK 约束，实际找到 % 条', n; END IF;
END $$;

ALTER TABLE site_release
  -- 只能指向本版本自己的质检报告
  ADD CONSTRAINT site_release_qa_report_fk FOREIGN KEY (tenant_id, id, qa_report_id) REFERENCES qa_report (tenant_id, release_id, id),
  ADD CONSTRAINT site_release_publish_mode_check CHECK (publish_mode IN ('MANUAL', 'SCHEDULED', 'AUTO_SYNC')),
  ADD CONSTRAINT site_release_content_hash_check CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT site_release_change_summary_check CHECK (jsonb_typeof(change_summary) IN ('object', 'array')),
  ADD CONSTRAINT site_release_settings_snapshot_check CHECK (
    settings_snapshot IS NULL OR coalesce(jsonb_typeof(settings_snapshot) = 'object' AND settings_snapshot -> 'schemaVersion' = '1'::jsonb, false)),
  -- C7-02 静态快照只能在本租户的 releases/<租户>/ 之下
  ADD CONSTRAINT site_release_storage_prefix_check CHECK (
    starts_with(storage_prefix, 'releases/' || tenant_id::text || '/') AND storage_prefix ~ '^releases/[0-9a-f-]{36}/[A-Za-z0-9_-]{1,128}/$'),
  -- C6-05 质检通过及之后的状态必须挂着质检报告（报告必须已通过，由触发器核对）
  ADD CONSTRAINT site_release_qa_required CHECK (status NOT IN ('READY', 'LIVE', 'SUPERSEDED') OR qa_report_id IS NOT NULL),
  ADD CONSTRAINT site_release_live_published CHECK (status NOT IN ('LIVE', 'SUPERSEDED') OR published_at IS NOT NULL),
  -- C6-06 自动同步类发布必须有商户签署的常设授权（方案原则三）
  ADD CONSTRAINT site_release_auto_sync_grant CHECK (publish_mode <> 'AUTO_SYNC' OR autopilot_grant_id IS NOT NULL),
  -- C6-10 定时发布要有时间
  ADD CONSTRAINT site_release_scheduled_at CHECK ((publish_mode = 'SCHEDULED') = (scheduled_at IS NOT NULL)),
  -- 新结构的发布（不引用 site_spec_version）：冻结了站点设置、有变更摘要、不再用顾问质检人、人工发起的记下发布人
  ADD CONSTRAINT site_release_new_structure CHECK (spec_version_id IS NOT NULL OR (
    settings_snapshot IS NOT NULL AND change_summary IS NOT NULL AND qa_passed_by IS NULL
    AND (publish_mode = 'AUTO_SYNC' OR published_by IS NOT NULL))),
  -- 新结构的发布上线时必须已经有快照位置和内容哈希
  ADD CONSTRAINT site_release_live_has_content CHECK (spec_version_id IS NOT NULL OR status NOT IN ('LIVE', 'SUPERSEDED')
    OR (storage_prefix IS NOT NULL AND content_hash IS NOT NULL));
CREATE INDEX site_release_by_site ON site_release (tenant_id, site_id, created_at DESC);
-- 常设授权在 H6 的 autopilot_grant 里：本段只建列和索引，外键由跨域收尾迁移统一加
CREATE INDEX site_release_autopilot_grant ON site_release (tenant_id, autopilot_grant_id) WHERE autopilot_grant_id IS NOT NULL;

-- 基线触发器换成新的守卫
DROP TRIGGER release_requires_approved_spec ON site_release;
DROP FUNCTION trg_release_requires_approved_spec();

CREATE FUNCTION trg_site_release_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  qa_status text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- releaseMachine 的初始状态：新建只能是候选
    IF NEW.status <> 'BUILDING' THEN
      RAISE EXCEPTION '新建的发布版本只能是 BUILDING，这次是 %', NEW.status USING ERRCODE = '23514';
    END IF;
    -- 商户角色：不能替别人发布；自动同步类发布只由平台在常设授权内发起
    IF current_user = 'app_user' THEN
      IF NEW.published_by IS NOT NULL AND NEW.published_by IS DISTINCT FROM app_user_id() THEN
        RAISE EXCEPTION '发布人必须是当前用户' USING ERRCODE = '42501';
      END IF;
      IF NEW.publish_mode = 'AUTO_SYNC' THEN
        RAISE EXCEPTION '自动同步类发布只由平台在常设授权内发起' USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSE
    -- C6-07 不可变：终态的版本什么都不能改
    IF OLD.status IN ('SUPERSEDED', 'FAILED')
       AND (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
      RAISE EXCEPTION '发布版本 % 已是终态 %，不能再修改', OLD.id, OLD.status USING ERRCODE = 'P0001';
    END IF;
    -- 上线之后内容列一律不能改，只能被新版本替代
    IF OLD.status = 'LIVE'
       AND (to_jsonb(NEW) - 'status' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'updated_at') THEN
      RAISE EXCEPTION '已上线的发布版本 % 不可修改，只能被新版本替代', OLD.id USING ERRCODE = 'P0001';
    END IF;
    -- 质检通过之后，冻结的输入不能再改：质检看过的就是要上线的（渲染、上传的产物列在 READY 阶段写入）
    IF OLD.status = 'READY' AND (
         NEW.site_id IS DISTINCT FROM OLD.site_id OR NEW.spec_version_id IS DISTINCT FROM OLD.spec_version_id
      OR NEW.qa_report_id IS DISTINCT FROM OLD.qa_report_id OR NEW.settings_snapshot IS DISTINCT FROM OLD.settings_snapshot
      OR NEW.change_summary IS DISTINCT FROM OLD.change_summary OR NEW.rollback_of_id IS DISTINCT FROM OLD.rollback_of_id
      OR NEW.publish_mode IS DISTINCT FROM OLD.publish_mode OR NEW.published_by IS DISTINCT FROM OLD.published_by
      OR NEW.autopilot_grant_id IS DISTINCT FROM OLD.autopilot_grant_id OR NEW.scheduled_at IS DISTINCT FROM OLD.scheduled_at) THEN
      RAISE EXCEPTION '质检通过后，发布版本 % 冻结的输入不能再改', OLD.id USING ERRCODE = 'P0001';
    END IF;
    -- 状态流转与 packages/core 的 releaseMachine 一致
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
         (OLD.status = 'BUILDING' AND NEW.status IN ('READY', 'FAILED'))
      OR (OLD.status = 'READY' AND NEW.status IN ('LIVE', 'FAILED'))
      OR (OLD.status = 'LIVE' AND NEW.status = 'SUPERSEDED')) THEN
      RAISE EXCEPTION '发布版本不能从 % 变成 %', OLD.status, NEW.status USING ERRCODE = '23514';
    END IF;
  END IF;
  -- 旧结构的发布照旧只能引用已批准的 SiteSpec 版本（基线规则，报错方式不变）
  IF NEW.spec_version_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.spec_version_id IS DISTINCT FROM OLD.spec_version_id)
     AND NOT EXISTS (SELECT 1 FROM site_spec_version v WHERE v.id = NEW.spec_version_id AND v.status = 'APPROVED') THEN
    RAISE EXCEPTION 'site_release must reference an APPROVED site_spec_version';
  END IF;
  -- 新结构下的等价规则：质检通过及之后的状态，必须挂着本版本已通过的质检报告
  IF NEW.status IN ('READY', 'LIVE', 'SUPERSEDED') THEN
    SELECT r.status INTO qa_status FROM qa_report r
     WHERE r.id = NEW.qa_report_id AND r.release_id = NEW.id AND r.tenant_id = NEW.tenant_id;
    IF qa_status IS DISTINCT FROM 'PASSED' THEN
      RAISE EXCEPTION '发布版本进入 % 之前，必须挂着本版本已通过的质检报告', NEW.status USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER site_release_guard BEFORE INSERT OR UPDATE ON site_release
  FOR EACH ROW EXECUTE FUNCTION trg_site_release_guard();
CREATE TRIGGER site_release_touch_updated_at BEFORE UPDATE ON site_release
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 商户角色只能新建候选版本（点“发布”）；状态推进、产物写入、清理都由发布流程（平台角色）做
REVOKE UPDATE, DELETE ON site_release FROM app_user;

COMMENT ON TABLE site_release IS 'C6 发布版本：一次发布一行，内容寻址、不可变（C6-07）。商户只能新建候选，状态由发布流程推进；同一站点同一时刻只有一个 LIVE';
COMMENT ON COLUMN site_release.status IS 'releaseMachine：BUILDING 候选 → READY 质检通过 → LIVE 已上线 → SUPERSEDED 已被替代；BUILDING、READY → FAILED';
COMMENT ON COLUMN site_release.spec_version_id IS '已废弃：旧结构引用的 SiteSpec 版本。新结构的发布为空，页面取自 release_page';
COMMENT ON COLUMN site_release.qa_passed_by IS '已废弃（C6-05）：原“顾问质检人”，改用 qa_report_id；新结构的发布必须为空';
COMMENT ON COLUMN site_release.fact_check IS '已废弃：原发布前事实校验报告，并入质检报告（qa_report、qa_finding）';
COMMENT ON COLUMN site_release.qa_report_id IS 'C6-05 质检报告编号：只能是本版本自己的报告，进入 READY 之前必须是已通过的';
COMMENT ON COLUMN site_release.published_by IS 'C6-05 发布人：点“发布”（或定时发布）的成员，必须是当前用户；自动同步类发布为空';
COMMENT ON COLUMN site_release.change_summary IS 'C6-11 变更摘要：自上次发布以来的全部改动（页面增删改、站点设置的改动），发布前给人看';
COMMENT ON COLUMN site_release.settings_snapshot IS 'C6-01 冻结的站点设置（siteSettingsSchema）；页面版本见 release_page';
COMMENT ON COLUMN site_release.content_hash IS 'C6-07 整个版本内容的 SHA-256（按产物清单计算），内容寻址';
COMMENT ON COLUMN site_release.storage_prefix IS 'C7-02 静态快照在边缘存储里的目录，必须在 releases/<租户>/ 之下';
COMMENT ON COLUMN site_release.publish_mode IS 'MANUAL 人工发布（含回滚）；SCHEDULED 定时发布（C6-10，R2）；AUTO_SYNC 证书到期撤徽章、事实更新后的自动同步（C6-06，R2，须有常设授权）';
COMMENT ON COLUMN site_release.scheduled_at IS 'C6-10 定时发布的时间；到点重新跑质检（新的一份 qa_report）';
COMMENT ON COLUMN site_release.autopilot_grant_id IS 'C6-06 自动同步类发布依据的常设授权（H6 的 autopilot_grant）。外键由跨域收尾迁移统一加';
COMMENT ON COLUMN site_release.rollback_of_id IS 'C6-08 回滚：用哪个旧版本的内容生成了这个新版本';

-- ---------- release_page：发布清单 ----------
CREATE TABLE release_page (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  release_id      uuid NOT NULL,
  page_id         uuid NOT NULL,
  page_version_id uuid NOT NULL,
  route           text NOT NULL,
  page_type       text NOT NULL CHECK (page_type IN ('HOME', 'CATEGORY', 'PRODUCT', 'ABOUT', 'FACTORY', 'OEM', 'DOWNLOADS',
                                                   'CONTACT', 'FAQ', 'ARTICLE_LIST', 'ARTICLE', 'PRIVACY', 'TERMS', 'LEGAL',
                                                   'NOT_FOUND', 'CUSTOM')),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, release_id, id),
  UNIQUE (release_id, page_id),
  UNIQUE (release_id, route),
  FOREIGN KEY (tenant_id, release_id) REFERENCES site_release (tenant_id, id) ON DELETE CASCADE,
  -- 取的必须是这个页面自己的版本；被发布清单引用的版本不能删
  FOREIGN KEY (tenant_id, page_id, page_version_id) REFERENCES page_version (tenant_id, page_id, id),
  CONSTRAINT release_page_route_check CHECK (c_page_route_ok(route, page_type))
);
SELECT app_secure_tenant_table('release_page', 'SELECT');

CREATE FUNCTION trg_release_page_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  rel record;
BEGIN
  SELECT r.status, r.site_id INTO rel FROM site_release r WHERE r.id = NEW.release_id AND r.tenant_id = NEW.tenant_id;
  IF NOT FOUND THEN
    RETURN NEW;  -- 交给外键报错
  END IF;
  IF rel.status <> 'BUILDING' THEN
    RAISE EXCEPTION '发布清单在候选阶段冻结：版本已是 %，不能再增改', rel.status USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM page p WHERE p.id = NEW.page_id AND p.tenant_id = NEW.tenant_id AND p.site_id = rel.site_id) THEN
    RAISE EXCEPTION '页面不属于这个发布版本的站点' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER release_page_guard BEFORE INSERT OR UPDATE ON release_page
  FOR EACH ROW EXECUTE FUNCTION trg_release_page_guard();

COMMENT ON TABLE release_page IS 'C6-01 发布清单：冻结草稿时每个页面取哪一版、当时的路由与类型。候选阶段之后不能再改；回滚（C6-08）、变更摘要（C6-11）、增量构建（C6-12）据此。平台写入，商户只读';
COMMENT ON COLUMN release_page.page_version_id IS '上线的是这个页面的哪一版；被清单引用的版本不能删除';
COMMENT ON COLUMN release_page.route IS '发布时的路由（页面后来改路由不影响这个版本）';

-- ---------- release_artifact：渲染产物 ----------
CREATE TABLE release_artifact (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  release_id      uuid NOT NULL,
  path            text NOT NULL,
  storage_key     text NOT NULL,
  sha256          char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes      bigint NOT NULL CHECK (size_bytes >= 0),
  content_type    text NOT NULL CHECK (char_length(content_type) <= 200 AND content_type ~ '^[a-z]+/[A-Za-z0-9.+-]+(;.*)?$'),
  release_page_id uuid,
  locale          text CHECK (locale IN ('en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id', 'ms', 'th', 'ko')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (release_id, path),
  FOREIGN KEY (tenant_id, release_id) REFERENCES site_release (tenant_id, id) ON DELETE CASCADE,
  -- 由哪个清单页面渲染而来，只能是同一个版本的清单
  FOREIGN KEY (tenant_id, release_id, release_page_id) REFERENCES release_page (tenant_id, release_id, id) ON DELETE CASCADE,
  CONSTRAINT release_artifact_path_check CHECK (char_length(path) <= 1000 AND path ~ '^/([^/\\[:space:]][^\\[:space:]]*)?$'),
  -- C7-02 对象只能在本租户的 releases/<租户>/ 之下，不许 .. 跳出去
  CONSTRAINT release_artifact_storage_key_check CHECK (
    char_length(storage_key) <= 1200 AND starts_with(storage_key, 'releases/' || tenant_id::text || '/')
    AND storage_key !~ '(^|/)\.\.(/|$)')
);
SELECT app_secure_tenant_table('release_artifact', 'SELECT');

CREATE FUNCTION trg_release_artifact_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  release_status text;
BEGIN
  SELECT r.status INTO release_status FROM site_release r WHERE r.id = NEW.release_id AND r.tenant_id = NEW.tenant_id;
  IF FOUND AND release_status NOT IN ('BUILDING', 'READY') THEN
    RAISE EXCEPTION '发布版本已是 %，产物不能再增改', release_status USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER release_artifact_guard BEFORE INSERT OR UPDATE ON release_artifact
  FOR EACH ROW EXECUTE FUNCTION trg_release_artifact_guard();

COMMENT ON TABLE release_artifact IS 'C6-07、C7-02 渲染产物：一个文件一行（站内路径、对象键、内容哈希）。渲染、上传在 READY 阶段写入，上线之后不能再增改。平台写入，商户只读';
COMMENT ON COLUMN release_artifact.path IS '买家请求的站内路径，例如 /en/about/index.html、/_assets/app.3f2a9c.css（静态资源文件名带哈希）';
COMMENT ON COLUMN release_artifact.storage_key IS '边缘存储里的对象键，必须在 releases/<租户>/ 之下';
COMMENT ON COLUMN release_artifact.release_page_id IS 'C6-12 由清单里的哪个页面渲染而来（静态资源为空），增量构建据此只重渲受影响的页面';

-- ---------- 登记 ----------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('qa_report', 'TENANT', 'C6', false, false, '平台写、商户只读；出了结果不可改，数目由触发器按条目重算'),
  ('qa_finding', 'TENANT', 'C6', false, false, '平台写、商户只读；报告出结果后不能增改'),
  ('release_page', 'TENANT', 'C6', false, false, '发布清单：平台写、商户只读；候选阶段之后冻结'),
  ('release_artifact', 'TENANT', 'C6', false, false, '渲染产物：平台写、商户只读；上线之后冻结');
UPDATE table_registry SET note = '商户只能新建候选；状态与内容由发布流程推进，上线后不可变（0440）' WHERE table_name = 'site_release';
