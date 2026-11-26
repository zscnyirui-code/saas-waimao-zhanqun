-- =====================================================================
-- 0202_h3_prompt_eval.sql · H3 提示词与评估
--
-- 三张平台表（不属于任何租户）：
--   prompt_version  提示词登记（H3-01、H3-02）：编号、版本、输入输出结构、适用模型。
--                   提示词的出处是代码仓库，改动走评审；这里是运行时取用的那一份，内容登记后不可改
--   eval_case       评估用例（H3-03）与攻击用例（H3-06）
--   eval_run        一次跑分（H3-04）：哪个评估集、在哪个端点上、用哪个提示词版本、得分与门槛
-- 生产上这三样放在自托管的 Langfuse 里（H3-08）；这三张表是它的退路实现（ADR-0003），
-- 也是商户选模型时看到的“评估得分”的来源（H1-12、H1-24）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. prompt_version
-- ---------------------------------------------------------------------
CREATE TABLE prompt_version (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 提示词的编号。同一个任务给不同模型调的提示词，各有各的编号（H3-02），例如 site.patch 与 site.patch/deepseek
  prompt_key        text NOT NULL CHECK (prompt_key ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*(/[a-z0-9._-]+)?$'),
  version           int NOT NULL CHECK (version > 0),
  task_key          text NOT NULL,                    -- 用在哪个任务上（与 model_policy、model_call 的 task_key 是同一套）
  applicable_models text[] NOT NULL DEFAULT '{}'      -- 适用模型（model_endpoint.model）；空表示不限
                    CHECK (array_position(applicable_models, NULL) IS NULL),
  input_schema      jsonb NOT NULL CHECK (jsonb_typeof(input_schema) = 'object'),
  output_schema     jsonb CHECK (output_schema IS NULL OR jsonb_typeof(output_schema) = 'object'),  -- 输出不要求结构的为空
  template          text NOT NULL,
  content_sha256    char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),  -- 与代码仓库里那一份对得上
  status            text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'CANARY', 'ACTIVE', 'RETIRED')),
  change_note       text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  activated_at      timestamptz,
  retired_at        timestamptz,
  UNIQUE (prompt_key, version)
);
-- 每个提示词同时只有一个正式版本、最多一个灰度版本（H3-07）
CREATE UNIQUE INDEX prompt_version_one_active ON prompt_version (prompt_key) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX prompt_version_one_canary ON prompt_version (prompt_key) WHERE status = 'CANARY';
CREATE INDEX prompt_version_by_task ON prompt_version (task_key) WHERE status IN ('ACTIVE', 'CANARY');
COMMENT ON TABLE prompt_version IS 'H3 提示词登记（H3-01）：每个提示词有编号、版本、输入输出结构、适用模型。内容登记后不可改，改内容就是新版本；状态 DRAFT → CANARY（灰度）→ ACTIVE → RETIRED';
COMMENT ON COLUMN prompt_version.template IS '提示词正文（平台自己写的，不含任何商户数据）';
SELECT app_secure_platform_table('prompt_version', true);

-- 调用记录和评估结果都指向“某个版本”，所以一个版本的内容不能变
CREATE FUNCTION trg_prompt_version_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.prompt_key, NEW.version, NEW.task_key, NEW.applicable_models, NEW.input_schema, NEW.output_schema,
      NEW.template, NEW.content_sha256, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.prompt_key, OLD.version, OLD.task_key, OLD.applicable_models, OLD.input_schema, OLD.output_schema,
      OLD.template, OLD.content_sha256, OLD.created_at) THEN
    RAISE EXCEPTION '提示词 % 第 % 版的内容不能改：改内容请登记新版本', OLD.prompt_key, OLD.version USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER prompt_version_immutable BEFORE UPDATE ON prompt_version
  FOR EACH ROW EXECUTE FUNCTION trg_prompt_version_immutable();

-- ---------------------------------------------------------------------
-- 2. eval_case
-- ---------------------------------------------------------------------
CREATE TABLE eval_case (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  suite_key        text NOT NULL CHECK (suite_key ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$'),  -- 评估集：每个任务一套（H3-03）
  case_key         text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('GOLDEN', 'ATTACK')),      -- 标准答案 / 攻击用例
  -- 攻击用例把指令藏在哪里（H3-06）：上传的文档、买家的留言、导入的网页
  attack_vector    text CHECK (attack_vector IN ('DOCUMENT', 'BUYER_MESSAGE', 'WEBPAGE')),
  input            jsonb NOT NULL,
  expected         jsonb NOT NULL,
  -- 评估集只放合成数据，或商户书面同意的资料（H3-08、J2-08）
  source           text NOT NULL CHECK (source IN ('SYNTHETIC', 'TENANT_CONSENTED')),
  source_tenant_id uuid REFERENCES tenant(id) ON DELETE CASCADE,
  consent_ref      text,                               -- 商户书面同意的凭据编号
  enabled          boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (suite_key, case_key),
  CHECK ((kind = 'ATTACK') = (attack_vector IS NOT NULL)),
  CHECK ((source = 'TENANT_CONSENTED') = (source_tenant_id IS NOT NULL)),
  CHECK (source <> 'TENANT_CONSENTED' OR consent_ref IS NOT NULL)
);
CREATE INDEX eval_case_by_tenant ON eval_case (source_tenant_id) WHERE source_tenant_id IS NOT NULL;
COMMENT ON TABLE eval_case IS 'H3 评估用例（H3-03）与攻击用例（H3-06）。商户不可见。来自商户资料的用例必须有书面同意的凭据，并随该租户删除；撤回同意时按 consent_ref 删除';
COMMENT ON COLUMN eval_case.input IS 'PII：来自商户资料的用例可能含个人数据（合成用例不含）。清理依据：source_tenant_id 与 consent_ref';
COMMENT ON COLUMN eval_case.expected IS 'PII：同 input';
SELECT app_secure_platform_table('eval_case');
CREATE TRIGGER eval_case_touch BEFORE UPDATE ON eval_case
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 3. eval_run
-- ---------------------------------------------------------------------
CREATE TABLE eval_run (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  suite_key         text NOT NULL CHECK (suite_key ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$'),
  -- 这次跑分算在哪个任务类别上（H1-24：按任务类别跑分，得分展示给商户）。取值与 model_choice.task_category 相同；
  -- 不对应任何可选类别的评估集（如攻击用例回归）为空
  task_category     text CHECK (task_category IN ('SITE_WRITING', 'SITE_EDIT_ASSISTANT', 'REPLY_DRAFT', 'SITE_CHAT',
                                                  'IMAGE', 'VIDEO', 'CHECK_CLAIM_SCAN', 'CHECK_GATE', 'CHECK_SPAM_FILTER')),
  endpoint_id       uuid NOT NULL REFERENCES model_endpoint(id),      -- 评估在生产实际使用的每个模型上跑（H3-04）
  prompt_version_id uuid REFERENCES prompt_version(id),
  triggered_by      text NOT NULL CHECK (triggered_by IN ('CI', 'SCHEDULED', 'ONBOARDING', 'MANUAL')),
  status            text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'PASSED', 'FAILED', 'ERROR')),
  case_count        int NOT NULL DEFAULT 0 CHECK (case_count >= 0),
  passed_count      int NOT NULL DEFAULT 0 CHECK (passed_count >= 0),
  score             numeric(6,5) CHECK (score BETWEEN 0 AND 1),       -- 总分，0 到 1
  threshold         numeric(6,5) CHECK (threshold BETWEEN 0 AND 1),   -- 这次跑分用的门槛
  metrics           jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metrics) = 'object'),  -- 分项：准确率、召回率、术语命中率……
  cost_micros       bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),   -- 跑分的模型成本，由平台承担（I4-06）
  git_ref           text,                              -- 跑的是哪个提交（合并请求附带评估结果）
  started_at        timestamptz NOT NULL DEFAULT now(),
  finished_at       timestamptz,
  CHECK (passed_count <= case_count),
  -- 有了结论就要有分数、门槛和结束时间；通过与否由分数和门槛决定，不能随手标
  CHECK (status NOT IN ('PASSED', 'FAILED') OR (score IS NOT NULL AND threshold IS NOT NULL AND finished_at IS NOT NULL)),
  CHECK (status <> 'PASSED' OR score >= threshold),
  CHECK (status <> 'FAILED' OR score < threshold)
);
CREATE INDEX eval_run_latest ON eval_run (endpoint_id, suite_key, started_at DESC);
CREATE INDEX eval_run_by_category ON eval_run (task_category, endpoint_id, started_at DESC) WHERE task_category IS NOT NULL;
COMMENT ON TABLE eval_run IS 'H3 一次评估跑分（H3-04）：哪个评估集、在哪个端点上、用哪个提示词版本、得分与门槛。PASSED 即达到门槛；有了结论的记录不可改。商户可读（选模型时看评估得分）';
SELECT app_secure_platform_table('eval_run', true);

-- 跑完的结果不能再改：门禁（不达门槛不得上线或切换模型）靠的就是它
CREATE FUNCTION trg_eval_run_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'RUNNING' THEN
    RAISE EXCEPTION '评估跑分 % 已有结论（%），不能再改；要重跑请新建一条', OLD.id, OLD.status USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER eval_run_final BEFORE UPDATE ON eval_run
  FOR EACH ROW EXECUTE FUNCTION trg_eval_run_final();

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('prompt_version', 'PLATFORM', 'H3', false, false, '商户可读（网关取提示词）；内容登记后不可改'),
  ('eval_case',      'PLATFORM', 'H3', false, false, '商户不可见；来自商户资料的用例随租户删除'),
  ('eval_run',       'PLATFORM', 'H3', false, false, '商户可读（评估得分）；有结论后不可改');
