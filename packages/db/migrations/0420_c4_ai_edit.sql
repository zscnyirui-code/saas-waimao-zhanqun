-- =====================================================================
-- 0420_c4_ai_edit.sql · C4 AI 对话改站：改站请求
-- 依据：方案 §6“新增 ai_edit_request”；C4-01 至 C4-09（C4-10 语音输入是 R3，本轮不做）。
--
--   * 一条指令一行：范围（选中的区块、当前页、全站）、识别出的意图、模型与提示词版本、补丁（按页列出）、
--     前后对比的摘要与截图、是否被采纳、失败原因。供评估使用（C4-09），商户不能删。
--   * 补丁校验失败自动重试一次（C4-08）：尝试次数最多 2。
--   * “把功率改成 50 瓦”这类指令不改页面，而是建一条候选事实（C4-05）：proposed_fact_id 指向它。
--   * 采纳后生成的页面版本记在 page_version.ai_edit_request_id（批量指令一次生成多页，C4-07）。
--   * 商户角色不能替别人发起或采纳：发起人、采纳人必须是当前用户。
-- 状态取值：本模块自己的流程，packages/core 里没有对应的状态机。
-- =====================================================================

CREATE TABLE ai_edit_request (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  site_id          uuid NOT NULL,
  requested_by     uuid NOT NULL REFERENCES user_account(id),
  instruction      text NOT NULL CHECK (char_length(instruction) BETWEEN 1 AND 4000),
  scope            text NOT NULL CHECK (scope IN ('BLOCK', 'PAGE', 'SITE')),
  page_id          uuid,
  block_ids        text[] NOT NULL DEFAULT '{}' CHECK (c_block_ids_ok(block_ids)),
  intent           text CHECK (intent IN ('EDIT_COPY', 'REPLACE_IMAGE', 'ADD_REMOVE_BLOCK', 'CHANGE_STYLE',
                                          'EDIT_NAVIGATION', 'EDIT_SEO', 'SITE_WIDE_REPLACE')),
  status           text NOT NULL DEFAULT 'PENDING'
                   CHECK (status IN ('PENDING', 'PROPOSED', 'APPLIED', 'DISCARDED', 'FAILED', 'REVERTED')),
  endpoint_id      uuid REFERENCES model_endpoint(id),
  prompt_version_id uuid,
  workflow_run_id  uuid,
  patches          jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(patches) = 'array'),
  summary          text CHECK (char_length(summary) <= 4000),
  preview          jsonb CHECK (jsonb_typeof(preview) = 'object'),
  proposed_fact_id uuid,
  attempts         int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 2),
  failure_reason   text CHECK (char_length(failure_reason) <= 2000),
  applied_by       uuid REFERENCES user_account(id),
  applied_at       timestamptz,
  reverted_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES site (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, page_id) REFERENCES page (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, workflow_run_id) REFERENCES workflow_run (tenant_id, id) ON DELETE SET NULL (workflow_run_id),
  FOREIGN KEY (tenant_id, proposed_fact_id) REFERENCES fact (tenant_id, id) ON DELETE SET NULL (proposed_fact_id),
  -- C4-01 范围：全站不指定页面；选中区块必须给出区块，其余范围不带区块
  CHECK ((scope = 'SITE') = (page_id IS NULL)),
  CHECK ((scope = 'BLOCK') = (cardinality(block_ids) > 0)),
  -- C4-09 给出了方案就要记下模型与提示词版本
  CHECK (status IN ('PENDING', 'FAILED') OR (endpoint_id IS NOT NULL AND prompt_version_id IS NOT NULL)),
  CHECK (status <> 'FAILED' OR failure_reason IS NOT NULL),
  CHECK (status NOT IN ('APPLIED', 'REVERTED') OR (applied_by IS NOT NULL AND applied_at IS NOT NULL)),
  CHECK ((status = 'REVERTED') = (reverted_at IS NOT NULL))
);
CREATE INDEX ai_edit_request_recent ON ai_edit_request (tenant_id, site_id, created_at DESC);
-- 提示词版本在 H3 的 prompt_version 里：本段只建列和索引，外键由跨域收尾迁移统一加
CREATE INDEX ai_edit_request_prompt_version ON ai_edit_request (prompt_version_id) WHERE prompt_version_id IS NOT NULL;
-- 商户可以发起、看结果、点“应用”或“撤回”；记录要留作评估，不能删
SELECT app_secure_tenant_table('ai_edit_request', 'SELECT, INSERT, UPDATE');

CREATE FUNCTION trg_ai_edit_request_actor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'app_user' THEN
    IF TG_OP = 'INSERT' AND NEW.requested_by IS DISTINCT FROM app_user_id() THEN
      RAISE EXCEPTION '改站请求的发起人必须是当前用户' USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.requested_by IS DISTINCT FROM OLD.requested_by THEN
      RAISE EXCEPTION '改站请求的发起人不能改' USING ERRCODE = '42501';
    END IF;
    IF NEW.applied_by IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.applied_by IS DISTINCT FROM OLD.applied_by)
       AND NEW.applied_by IS DISTINCT FROM app_user_id() THEN
      RAISE EXCEPTION '改站请求的采纳人必须是当前用户' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_edit_request_actor BEFORE INSERT OR UPDATE ON ai_edit_request
  FOR EACH ROW EXECUTE FUNCTION trg_ai_edit_request_actor();
CREATE TRIGGER ai_edit_request_touch_updated_at BEFORE UPDATE ON ai_edit_request
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE ai_edit_request IS 'C4 AI 对话改站的请求：指令、范围、意图、模型与提示词版本、补丁、是否被采纳。对话改站只改草稿，不能发布（C4-06）；记录留作评估（C4-09），商户不能删';
COMMENT ON COLUMN ai_edit_request.instruction IS 'C4-01 商户的原话；送模型前按数据级别处理。PII：可能含商户写进指令里的联系方式、人名，清理依据 created_at（随评估记录的保留期）';
COMMENT ON COLUMN ai_edit_request.scope IS 'C4-01 范围：BLOCK 选中的区块、PAGE 当前页、SITE 全站';
COMMENT ON COLUMN ai_edit_request.intent IS 'C4-02 识别出的意图：改文案、换图、增删区块、改样式、改导航、改搜索信息、全站替换；识别之前为空';
COMMENT ON COLUMN ai_edit_request.status IS 'PENDING 生成中 → PROPOSED 已给出方案（先看后应用）→ APPLIED 已采纳、DISCARDED 未采纳；APPLIED → REVERTED 一键撤回；FAILED 重试后仍做不到（说明原因）';
COMMENT ON COLUMN ai_edit_request.endpoint_id IS 'C4-09 出方案用的模型端点';
COMMENT ON COLUMN ai_edit_request.prompt_version_id IS 'C4-09 用的提示词版本（H3 的 prompt_version）。外键由跨域收尾迁移统一加';
COMMENT ON COLUMN ai_edit_request.patches IS 'C4-03、C4-07 模型输出的 JSON Patch，按页列出：[{ "pageId": …, "baseVersion": …, "ops": [ … ] }]，程序校验后套到草稿的副本';
COMMENT ON COLUMN ai_edit_request.summary IS 'C4-04 修改前后的文字摘要';
COMMENT ON COLUMN ai_edit_request.preview IS 'C4-04 修改前后截图的存储位置';
COMMENT ON COLUMN ai_edit_request.proposed_fact_id IS 'C4-05 指令要改的是事实值时，不改页面，建一条候选事实请商户确认';
COMMENT ON COLUMN ai_edit_request.attempts IS 'C4-08 补丁校验失败自动重试一次：最多两次尝试';
COMMENT ON COLUMN ai_edit_request.applied_by IS 'C4-04 点“应用”的人，必须是当前用户';

-- ---------- page_version：AI 版本记下来自哪条改站请求 ----------
ALTER TABLE page_version
  ADD COLUMN ai_edit_request_id uuid,
  ADD FOREIGN KEY (tenant_id, ai_edit_request_id) REFERENCES ai_edit_request (tenant_id, id),
  ADD CONSTRAINT page_version_ai_request_is_ai CHECK (ai_edit_request_id IS NULL OR author_type = 'AI');
COMMENT ON COLUMN page_version.ai_edit_request_id IS 'C4-04 由哪条改站请求采纳后生成；只有 AI 版本可以有';

-- ---------- 登记 ----------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('ai_edit_request', 'TENANT', 'C4', false, false, '改站请求；商户可发起、采纳、撤回，不能删；发起人与采纳人必须是当前用户');
