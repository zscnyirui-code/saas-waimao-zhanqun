-- =====================================================================
-- 0145_j5_oss_tenancy.sql · J5 开源组件的选用与治理：组件清单、租户映射、开户编排的执行记录
-- 模块卡“数据”：oss_component、ext_tenant_map、provision_run；方案 §6 同一行。J5-01、J5-02、J5-03、J5-04、J5-05、
-- J5-08、J5-09、J5-12、J5-13、J5-15；A1-02 的开户编排。
--
--   * oss_component   组件清单（J5-01）兼选型记录（J5-15）：查过的、采用的、不用的都登记。
--                     数据库守住四条：许可在禁用清单里的不能“采用”（J5-02）；AGPL、GPL 只能作为独立系统经网络接口调用，
--                     不能当库嵌进来（J5-03）；采用的自托管系统必须按镜像摘要锁定（J5-05）；
--                     锁定的版本要发布满 14 天才能用（J5-05）。
--   * ext_tenant_map  租户与各开源系统里的对象（组织、团队、客户、账户……）一一对应（J5-08）。
--                     外部的一个对象只能挂在一个租户名下；状态的每一次变化（开户、停用、恢复、删除）和每一次对账，
--                     都必须有同一租户、同一系统、相应动作的一次成功执行（provision_run）支撑。
--                     不随租户级联删除：外部系统里的数据删干净、留下记录之前，租户删不掉（J5-09）。
--   * provision_run   开户编排的执行记录：一次编排（开户、停用、恢复、删除、导出、按保留期清理、对账）
--                     在每个系统上一步。可重试（同一步沿用同一个幂等键）；成功的一步是凭证，不可改，任何应用角色都删不掉。
--
-- 说明：
--   * 方案 §6 同一行里的 gateway_key（每个租户在网关上的虚拟密钥）归 H1，已在 0200_h1_model_routing.sql 建好，这里不重复建；
--     LiteLLM 里租户对应的团队记在 ext_tenant_map。计费系统（Lago）里客户的余额对平在 billing_customer_map（A5，0152），
--     这里只管它的开户、停用、删除。channel_account 在 0146。
--   * 三张表都只由平台角色写（开户编排跑在工作流进程里）。商户角色没有任何权限：外部系统的编号是内部的接线，商户用不上。
-- =====================================================================

-- ---------- oss_component：组件清单与选型记录 ----------
CREATE TABLE oss_component (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key                 text NOT NULL UNIQUE CHECK (key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),   -- 例如 logto、litellm、trigger-dev
  name                text NOT NULL CHECK (length(btrim(name)) > 0),
  capability          text NOT NULL CHECK (length(btrim(capability)) > 0),             -- 解决哪项能力：模型网关、登录与组织……（J5-15 按能力查找）
  kind                text NOT NULL CHECK (kind IN ('SYSTEM', 'LIBRARY')),            -- SYSTEM 独立部署、经网络接口调用；LIBRARY 作为库嵌进我们的代码
  status              text NOT NULL DEFAULT 'CANDIDATE' CHECK (status IN ('CANDIDATE', 'ADOPTED', 'REJECTED', 'RETIRED')),
  phase               text CHECK (phase IN ('R1', 'R2', 'R3')),                         -- 分期引入（J5-14）
  purpose             text,                                                            -- 用途（J5-01）
  repo_url            text NOT NULL CHECK (repo_url ~ '^https://'),
  license_spdx        text NOT NULL CHECK (length(btrim(license_spdx)) > 0),           -- SPDX 写法，例如 MIT、Apache-2.0、AGPL-3.0-only
  license_class       text NOT NULL CHECK (license_class IN ('PERMISSIVE', 'CONDITIONAL', 'FORBIDDEN')),
  excluded_paths      text[] NOT NULL DEFAULT '{}',                                    -- 构建时排除的目录，例如 enterprise/（J5-04）
  stars               int CHECK (stars >= 0),                                          -- J5-15：星数
  stars_checked_on    date,                                                            -- 星数是哪天查的
  last_commit_at      timestamptz,                                                     -- J5-15：最近的提交（“活跃”一关）
  tenant_model        text,                                                            -- J5-15：它的租户模型，能否和我们一对一映射、按租户导出和删除
  decision_reason     text,                                                            -- 选或不选的原因
  version             text,                                                            -- 锁定的版本
  version_released_at timestamptz,                                                     -- 这个版本的发布时间
  image_digest        text CHECK (image_digest ~ '^sha256:[0-9a-f]{64}$'),             -- 镜像摘要（J5-05）
  pinned_at           timestamptz,                                                     -- 锁定到这个版本的时刻
  is_patched          boolean NOT NULL DEFAULT false,                                  -- 改过源码（J5-12：以补丁形式维护）
  patch_repo_url      text CHECK (patch_repo_url ~ '^https://'),                       -- 补丁所在的仓库；AGPL、GPL 的改动按许可公开（J5-03）
  stateful            boolean,                                                         -- 有没有状态（J5-01）
  max_data_level      text CHECK (max_data_level IN ('PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED')),  -- 存的数据最高到哪一级
  owner               text,                                                            -- 负责人
  exit_plan           text,                                                            -- 退出方案：换掉它要动哪些地方、退路是什么（J5-11、J5-14）
  last_reviewed_at    timestamptz,                                                     -- 最近一次季度复查（J5-13）
  review_note         text,                                                            -- 复查结论：维护是否活跃、许可有没有改、有没有未修的安全通告
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  -- 采用的组件，J5-01 要求登记的各项都要填齐
  CONSTRAINT oss_component_adopted_complete CHECK (
    status <> 'ADOPTED'
    OR (purpose IS NOT NULL AND version IS NOT NULL AND version_released_at IS NOT NULL AND pinned_at IS NOT NULL
        AND stateful IS NOT NULL AND max_data_level IS NOT NULL AND owner IS NOT NULL AND exit_plan IS NOT NULL)),
  -- J5-02：许可在禁用清单里的不能采用
  CONSTRAINT oss_component_no_forbidden_license CHECK (status <> 'ADOPTED' OR license_class <> 'FORBIDDEN'),
  -- J5-03：AGPL、GPL 只能作为独立系统、经网络接口调用，不能和我们的代码合在一起
  CONSTRAINT oss_component_copyleft_only_as_system CHECK (license_class <> 'CONDITIONAL' OR kind = 'SYSTEM'),
  -- J5-05：采用的自托管系统按镜像摘要锁定
  CONSTRAINT oss_component_system_pinned_by_digest CHECK (status <> 'ADOPTED' OR kind <> 'SYSTEM' OR image_digest IS NOT NULL),
  -- J5-05：选发布满 14 天的版本
  CONSTRAINT oss_component_version_aged_14_days CHECK (
    pinned_at IS NULL OR version_released_at IS NULL OR pinned_at >= version_released_at + interval '14 days'),
  -- J5-12：改过源码的要写明补丁在哪
  CONSTRAINT oss_component_patch_has_repo CHECK (NOT is_patched OR patch_repo_url IS NOT NULL),
  -- J5-15：选或不选都要写原因
  CONSTRAINT oss_component_decision_has_reason CHECK (status NOT IN ('ADOPTED', 'REJECTED') OR decision_reason IS NOT NULL),
  CONSTRAINT oss_component_review_pair CHECK ((last_reviewed_at IS NULL) = (review_note IS NULL))
);
CREATE TRIGGER oss_component_touch_updated_at BEFORE UPDATE ON oss_component
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
-- 季度复查的待办：按最近一次复查时间找采用中的组件
CREATE INDEX oss_component_review_due ON oss_component (last_reviewed_at NULLS FIRST) WHERE status = 'ADOPTED';

COMMENT ON TABLE oss_component IS 'J5-01 开源组件清单，兼 J5-15 的选型记录：查过的、采用的、不用的、已退出的都登记。许可禁用的不能采用；AGPL、GPL 只能作为独立系统；采用的自托管系统按镜像摘要锁定，版本要发布满 14 天。平台表，商户不可见';
COMMENT ON COLUMN oss_component.license_class IS 'J5-02 许可闸门的分类：PERMISSIVE 直接可用（MIT、Apache-2.0、BSD、ISC、MPL-2.0）；CONDITIONAL 有条件（AGPL、GPL，按 J5-03 使用）；FORBIDDEN 禁用（带“不得多租户”“只限内部使用”“不得对外托管”一类条款）';
COMMENT ON COLUMN oss_component.status IS 'CANDIDATE 查过、未定；ADOPTED 采用；REJECTED 不用（原因写在 decision_reason）；RETIRED 已退出。已退出的系统里若还有租户数据，删除与清理照样要逐个执行（J5-09）';
COMMENT ON COLUMN oss_component.owner IS 'PII：负责人的姓名或岗位';
COMMENT ON COLUMN oss_component.max_data_level IS '取值与 packages/core 的 DATA_LEVELS 一致';

SELECT app_secure_platform_table('oss_component');

-- ---------- provision_run：开户编排的执行记录 ----------
CREATE TABLE provision_run (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id),             -- 不级联：删除记录要比租户留得久（J5-09、共用规范 §5.5）
  request_id      uuid NOT NULL,                                   -- 同一次编排请求的各系统步骤共用；“这次请求做完了”= 每个系统的那一步都成功
  action          text NOT NULL CHECK (action IN ('PROVISION', 'SUSPEND', 'RESUME', 'DELETE', 'EXPORT', 'PURGE', 'RECONCILE')),
  system          text NOT NULL REFERENCES oss_component (key),
  status          text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED')),
  attempts        int NOT NULL DEFAULT 0 CHECK (attempts >= 0),    -- 开始执行过几次；失败后重试加一
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200),  -- 发给外部系统的幂等键；重试沿用同一个
  external_ref    text,                                            -- 外部系统给的编号或回执（新建对象的编号、删除回执、导出文件的编号）
  result          jsonb CHECK (result IS NULL OR jsonb_typeof(result) = 'object'),  -- 对账的差异、导出文件的对象键与哈希；不放个人数据
  last_error      text,
  requested_by    uuid REFERENCES user_account(id),                -- 发起的人：所有者删除租户、平台员工停用；系统发起（注册开户、保留期清理、对账）为空
  reason          text,                                            -- 停用、删除的原因
  created_at      timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,                                     -- 最近一次开始执行的时刻
  finished_at     timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (request_id, system),                                     -- 一次编排里，每个系统一步
  UNIQUE (system, idempotency_key),                                -- 同一个幂等键只对应一步：重放的请求落不进第二行，外部也不会建出第二个对象
  CONSTRAINT provision_run_finished_shape CHECK ((status IN ('SUCCEEDED', 'FAILED')) = (finished_at IS NOT NULL)),
  CONSTRAINT provision_run_started_shape CHECK ((status = 'PENDING') = (started_at IS NULL) AND (status = 'PENDING') = (attempts = 0)),
  CONSTRAINT provision_run_failed_has_error CHECK (status <> 'FAILED' OR last_error IS NOT NULL),
  CONSTRAINT provision_run_destructive_has_reason CHECK (action NOT IN ('SUSPEND', 'DELETE') OR reason IS NOT NULL)
);
CREATE INDEX provision_run_by_tenant ON provision_run (tenant_id, created_at DESC);
CREATE INDEX provision_run_by_request ON provision_run (request_id);
-- 没做完的步骤：待执行、执行中、失败待重试
CREATE INDEX provision_run_open ON provision_run (status, updated_at) WHERE status <> 'SUCCEEDED';

COMMENT ON TABLE provision_run IS 'J5-08、J5-09 开户编排的执行记录：开户、停用、恢复、删除、导出、按保留期清理、对账，在每个系统上一步。可重试，同一步沿用同一个幂等键；成功的一步是凭证（删除证明就是各系统 DELETE 那一步的成功记录），不可改，任何应用角色都删不掉；不随租户级联删除。清理依据：created_at，按审计日志的期限';
COMMENT ON COLUMN provision_run.action IS 'PROVISION 开户；SUSPEND 停用；RESUME 恢复；DELETE 删除租户在该系统里的全部数据；EXPORT 导出；PURGE 按保留期清理；RECONCILE 对账';
COMMENT ON COLUMN provision_run.status IS 'PENDING 待执行 → RUNNING 执行中 → SUCCEEDED 成功（终态）或 FAILED 失败；失败的可以重试（回到 RUNNING，尝试次数加一）';

CREATE FUNCTION trg_provision_run_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' OR NEW.attempts <> 0 OR num_nonnulls(NEW.started_at, NEW.finished_at, NEW.external_ref, NEW.result, NEW.last_error) <> 0 THEN
      RAISE EXCEPTION '编排步骤只能从“待执行”建起，执行结果由后面的流转写';
    END IF;
    SELECT o.kind, o.status INTO c FROM oss_component o WHERE o.key = NEW.system;
    IF c.kind IS DISTINCT FROM 'SYSTEM' THEN
      RAISE EXCEPTION '% 不是独立部署的系统，没有租户数据可编排', NEW.system;
    END IF;
    -- 开户、恢复只对采用中的系统做；停用、删除、导出、清理、对账对已退出的系统照样要做（那里可能还有租户数据）
    IF NEW.action IN ('PROVISION', 'RESUME') AND c.status <> 'ADOPTED' THEN
      RAISE EXCEPTION '系统 % 不在采用中（%），不能开户或恢复', NEW.system, c.status;
    END IF;
    IF c.status NOT IN ('ADOPTED', 'RETIRED') THEN
      RAISE EXCEPTION '系统 % 没有采用过（%），不能编排', NEW.system, c.status;
    END IF;
    -- 同一次编排只属于一个租户、一个动作：“这次请求做完了没有”才问得清楚
    IF EXISTS (SELECT 1 FROM provision_run p
               WHERE p.request_id = NEW.request_id AND (p.tenant_id <> NEW.tenant_id OR p.action <> NEW.action)) THEN
      RAISE EXCEPTION '编排请求 % 已用于别的租户或别的动作', NEW.request_id;
    END IF;
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.request_id, NEW.action, NEW.system, NEW.idempotency_key, NEW.requested_by, NEW.reason, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.request_id, OLD.action, OLD.system, OLD.idempotency_key, OLD.requested_by, OLD.reason, OLD.created_at) THEN
    RAISE EXCEPTION '编排步骤的租户、请求、动作、系统、幂等键和发起信息不可改';
  END IF;
  IF OLD.status = 'SUCCEEDED' THEN
    RAISE EXCEPTION '已成功的编排步骤是执行记录，不可改';
  END IF;

  -- 尝试次数和时间只由下面的流转来盖，应用传什么都不算
  NEW.attempts := OLD.attempts;
  NEW.started_at := OLD.started_at;
  NEW.finished_at := OLD.finished_at;
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF NEW.status = 'RUNNING' AND OLD.status IN ('PENDING', 'FAILED') THEN
    NEW.attempts := OLD.attempts + 1;
    NEW.started_at := now();
    NEW.finished_at := NULL;
  ELSIF OLD.status = 'RUNNING' AND NEW.status IN ('SUCCEEDED', 'FAILED') THEN
    NEW.finished_at := now();
  ELSE
    RAISE EXCEPTION '编排步骤不允许从 % 变成 %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER provision_run_guard BEFORE INSERT OR UPDATE ON provision_run
  FOR EACH ROW EXECUTE FUNCTION trg_provision_run_guard();
CREATE TRIGGER provision_run_touch_updated_at BEFORE UPDATE ON provision_run
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 商户角色没有任何权限；平台能建、能推进，但删不掉（执行记录是凭证，清理走保留期任务）
SELECT app_secure_tenant_table('provision_run', '');
REVOKE DELETE ON provision_run FROM app_platform;

-- ---------- ext_tenant_map：租户与各系统里对象的对应 ----------
CREATE TABLE ext_tenant_map (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id),            -- 不级联：外部系统里的数据删干净之前，租户删不掉（J5-09）
  system           text NOT NULL REFERENCES oss_component (key),
  object_kind      text NOT NULL CHECK (object_kind IN ('ORGANIZATION', 'TEAM', 'PROJECT', 'CUSTOMER', 'ACCOUNT', 'MERCHANT', 'WEBSITE', 'TENANT')),
  external_id      text NOT NULL CHECK (length(btrim(external_id)) > 0),  -- 外部系统里这个对象的编号
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'DELETED')),
  last_run_id      uuid NOT NULL,                                  -- 最近一次作用于这条映射的编排步骤
  provisioned_at   timestamptz NOT NULL DEFAULT now(),
  suspended_at     timestamptz,
  deleted_at       timestamptz,                                    -- 外部系统里的数据已删除的时刻
  reconciled_at    timestamptz,                                    -- 最近一次对账
  reconcile_result text CHECK (reconcile_result IN ('MATCH', 'MISMATCH', 'MISSING')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, last_run_id) REFERENCES provision_run (tenant_id, id),
  CONSTRAINT ext_tenant_map_suspended_shape CHECK ((status = 'SUSPENDED') = (suspended_at IS NOT NULL)),
  CONSTRAINT ext_tenant_map_deleted_shape CHECK ((status = 'DELETED') = (deleted_at IS NOT NULL)),
  CONSTRAINT ext_tenant_map_reconcile_pair CHECK ((reconciled_at IS NULL) = (reconcile_result IS NULL))
);
-- 一一对应：一个租户在一个系统里每类对象只有一个在用的；外部的一个对象只能属于一个租户
CREATE UNIQUE INDEX ext_tenant_map_one_per_tenant ON ext_tenant_map (tenant_id, system, object_kind) WHERE status <> 'DELETED';
CREATE UNIQUE INDEX ext_tenant_map_external_uq ON ext_tenant_map (system, object_kind, external_id);
CREATE INDEX ext_tenant_map_reconcile_due ON ext_tenant_map (system, reconciled_at NULLS FIRST) WHERE status <> 'DELETED';

COMMENT ON TABLE ext_tenant_map IS 'J5-08 租户与九个开源系统里的组织、团队、客户、账户一一对应。外部的一个对象只能挂在一个租户名下；状态的每一次变化和每一次对账都要有同一租户、同一系统、相应动作的一次成功执行（provision_run）支撑。删除后留一行作凭证，不随租户级联删除。商户不可见';
COMMENT ON COLUMN ext_tenant_map.object_kind IS '外部对象的种类：Logto 的 ORGANIZATION、LiteLLM 的 TEAM、Lago 的 CUSTOMER、Chatwoot 的 ACCOUNT、Hyperswitch 的 MERCHANT、Umami 的 WEBSITE、Langfuse 的 PROJECT 等；各系统用哪种由适配器决定';
COMMENT ON COLUMN ext_tenant_map.status IS 'ACTIVE 在用 ⇄ SUSPENDED 已停用；→ DELETED 外部数据已删除（终态）。新建对应 PROVISION、停用对应 SUSPEND、恢复对应 RESUME、删除对应 DELETE 的成功执行';

CREATE FUNCTION trg_ext_tenant_map_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
  need text;           -- 这次写入要求的成功执行是哪种动作；为空表示不要求
  run_changed boolean; -- 指向的编排步骤换了
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'ACTIVE' OR NEW.reconciled_at IS NOT NULL THEN
      RAISE EXCEPTION '映射只能以“在用”建起';
    END IF;
    need := 'PROVISION';
    run_changed := true;
    NEW.provisioned_at := now();
    NEW.suspended_at := NULL;
    NEW.deleted_at := NULL;
  ELSE
    run_changed := NEW.last_run_id IS DISTINCT FROM OLD.last_run_id;
    IF ROW(NEW.tenant_id, NEW.system, NEW.object_kind, NEW.external_id, NEW.provisioned_at, NEW.created_at)
       IS DISTINCT FROM ROW(OLD.tenant_id, OLD.system, OLD.object_kind, OLD.external_id, OLD.provisioned_at, OLD.created_at) THEN
      RAISE EXCEPTION '映射的租户、系统、对象种类和外部编号不可改；外部对象换了，就把旧的删掉、另建一条';
    END IF;
    IF OLD.status = 'DELETED' THEN
      RAISE EXCEPTION '已删除的映射是凭证，不能再动';
    END IF;
    NEW.suspended_at := OLD.suspended_at;
    NEW.deleted_at := OLD.deleted_at;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF OLD.status = 'ACTIVE' AND NEW.status = 'SUSPENDED' THEN
        need := 'SUSPEND';
        NEW.suspended_at := now();
      ELSIF OLD.status = 'SUSPENDED' AND NEW.status = 'ACTIVE' THEN
        need := 'RESUME';
        NEW.suspended_at := NULL;
      ELSIF NEW.status = 'DELETED' THEN
        need := 'DELETE';
        NEW.suspended_at := NULL;
        NEW.deleted_at := now();
      ELSE
        RAISE EXCEPTION '映射不允许从 % 变成 %', OLD.status, NEW.status;
      END IF;
    END IF;
    -- 对账的时间与结论：只能由一次成功的对账写，时间由数据库盖。
    -- 应用对账时把 last_run_id 指向那次对账、reconciled_at 写成 now()（结论与上次相同也照写），数据库据此记一次对账
    IF ROW(NEW.reconciled_at, NEW.reconcile_result) IS DISTINCT FROM ROW(OLD.reconciled_at, OLD.reconcile_result) THEN
      IF need IS NOT NULL THEN
        RAISE EXCEPTION '状态变化和对账结论要分两次写';
      END IF;
      IF NEW.reconcile_result IS NULL THEN
        RAISE EXCEPTION '对账结论不能抹掉';
      END IF;
      need := 'RECONCILE';
      NEW.reconciled_at := now();
    END IF;
  END IF;

  -- 指向的编排步骤必须是同一租户、同一系统的（同一租户由组合外键保证）；状态变化与对账还要求是相应动作的一次成功执行
  IF need IS NOT NULL OR run_changed THEN
    SELECT p.action, p.status, p.system INTO r FROM provision_run p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.last_run_id;
    IF NOT FOUND OR r.system <> NEW.system THEN
      RAISE EXCEPTION '映射只能指向同一租户在 % 上的编排步骤', NEW.system;
    END IF;
    IF need IS NOT NULL AND (r.status <> 'SUCCEEDED' OR r.action <> need) THEN
      RAISE EXCEPTION '映射的这次变化要有同一租户在 % 上一次成功的 % 执行记录', NEW.system, need;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ext_tenant_map_guard BEFORE INSERT OR UPDATE ON ext_tenant_map
  FOR EACH ROW EXECUTE FUNCTION trg_ext_tenant_map_guard();
CREATE TRIGGER ext_tenant_map_touch_updated_at BEFORE UPDATE ON ext_tenant_map
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 商户角色没有任何权限；平台能建、能推进状态，但删不掉
SELECT app_secure_tenant_table('ext_tenant_map', '');
REVOKE DELETE ON ext_tenant_map FROM app_platform;

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('oss_component', 'PLATFORM', 'J5', false, false, '开源组件清单与选型记录；商户不可见'),
  ('provision_run', 'TENANT', 'J5', false, false, '开户编排的执行记录；成功的一步不可改；任何应用角色都删不掉；不随租户级联删除；商户无权限'),
  ('ext_tenant_map', 'TENANT', 'J5', false, false, '租户与各开源系统里对象的一一对应；状态变化要有成功的编排步骤支撑；任何应用角色都删不掉；不随租户级联删除；商户无权限');
