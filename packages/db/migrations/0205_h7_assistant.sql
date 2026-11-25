-- =====================================================================
-- 0205_h7_assistant.sql · H7 经营助手（对话入口）
--
--   assistant_thread   一个成员和助手的一段对话。助手以这个成员的身份办事（H7-04）
--   assistant_message  对话里的每一条：成员的指令，或助手的回复。
--                      助手的回复上留存意图路由的结果和是否被采纳（H7-03、H7-08），
--                      以及它启动的工作流、生成的待确认卡片（H7-05）、用到的检索片段（H4-06）
-- 对话历史最多保留 30 天，成员可以随时清除（H7-06）。数据库只隔离到租户；
-- 同一租户里“各人只看自己的对话”由应用层按 user_id 过滤。
-- =====================================================================

CREATE TABLE assistant_thread (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES user_account(id) ON DELETE CASCADE,
  title           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX assistant_thread_by_user ON assistant_thread (tenant_id, user_id, last_message_at DESC);
COMMENT ON TABLE assistant_thread IS 'H7 经营助手的一段对话：属于某个成员，助手以他的身份办事（H7-04）。清理依据：last_message_at——里面的消息清完后，这段对话随之删除';
COMMENT ON COLUMN assistant_thread.title IS 'PII：可能带出指令里的内容（买家姓名等）';
SELECT app_secure_tenant_table('assistant_thread');

CREATE TABLE assistant_message (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  thread_id              uuid NOT NULL,
  seq                    bigint GENERATED ALWAYS AS IDENTITY,          -- 对话内的先后顺序
  role                   text NOT NULL CHECK (role IN ('USER', 'ASSISTANT')),
  content                text NOT NULL,
  -- 意图路由的结果（H7-03）：ROUTED 归到了已有的工作流或能力；UNROUTABLE 归不到，直接说做不到；
  -- FORBIDDEN 这个成员没有权限（H7-04）
  route_outcome          text CHECK (route_outcome IN ('ROUTED', 'UNROUTABLE', 'FORBIDDEN')),
  route_target           text CHECK (route_target ~ '^[A-Za-z][A-Za-z0-9_.]{0,119}$'),   -- 归到了哪条工作流或哪个能力
  route_params           jsonb CHECK (route_params IS NULL OR jsonb_typeof(route_params) = 'object'),  -- 模型输出的结构化参数
  adopted                boolean,                    -- 成员是否采纳了助手给的结果；还没表态为空
  adopted_at             timestamptz,
  run_id                 uuid,                       -- 这条回复启动的工作流
  approval_request_id    uuid,                       -- 这条回复生成的待确认卡片（H7-05）
  model_call_id          uuid,                       -- 生成这条回复的模型调用
  knowledge_chunk_ids    uuid[] NOT NULL DEFAULT '{}',     -- 用到的检索片段（H4-06）；片段以后被重新切片或删除时，编号查不到属于正常
  platform_knowledge_ids uuid[] NOT NULL DEFAULT '{}',     -- 用到的平台知识条目
  created_at             timestamptz NOT NULL DEFAULT now(),
  -- 对话历史保留 30 天（H7-06）：到这一天清除，只能更早、不能更晚
  purge_after            date NOT NULL DEFAULT ((now() AT TIME ZONE 'UTC')::date + 30),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, thread_id) REFERENCES assistant_thread (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, run_id) REFERENCES workflow_run (tenant_id, id) ON DELETE SET NULL (run_id),
  FOREIGN KEY (tenant_id, approval_request_id) REFERENCES approval_request (tenant_id, id) ON DELETE SET NULL (approval_request_id),
  FOREIGN KEY (tenant_id, model_call_id) REFERENCES model_call (tenant_id, id) ON DELETE SET NULL (model_call_id),
  CHECK (purge_after <= (created_at AT TIME ZONE 'UTC')::date + 30),
  -- 路由结果、采纳与否、启动的工作流和卡片，只出现在助手的回复上
  CHECK (role = 'ASSISTANT' OR (route_outcome IS NULL AND route_target IS NULL AND route_params IS NULL AND adopted IS NULL
                                AND run_id IS NULL AND approval_request_id IS NULL AND model_call_id IS NULL)),
  CHECK ((route_outcome IS NOT DISTINCT FROM 'ROUTED') = (route_target IS NOT NULL)),
  CHECK (route_params IS NULL OR route_outcome IS NOT DISTINCT FROM 'ROUTED'),
  -- 归不到、没权限的指令不产生任何动作，也谈不上采纳
  CHECK (route_outcome IS NOT DISTINCT FROM 'ROUTED' OR (adopted IS NULL AND run_id IS NULL AND approval_request_id IS NULL)),
  CHECK ((adopted IS NULL) = (adopted_at IS NULL))
);
CREATE INDEX assistant_message_thread ON assistant_message (tenant_id, thread_id, seq);
CREATE INDEX assistant_message_purge ON assistant_message (purge_after);
COMMENT ON TABLE assistant_message IS 'H7 经营助手对话里的一条：成员的指令或助手的回复。助手的回复上留存路由结果与是否被采纳（H7-08）。保留 30 天，清理依据 purge_after；成员可随时清除';
COMMENT ON COLUMN assistant_message.content IS 'PII：指令和回复的正文，可能含买家个人数据（入模前先脱敏，H7-07）。不进日志';
COMMENT ON COLUMN assistant_message.route_params IS 'PII：结构化参数里可能带买家姓名等';
SELECT app_secure_tenant_table('assistant_message');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('assistant_thread',  'TENANT', 'H7', false, false, '一个成员和助手的一段对话'),
  ('assistant_message', 'TENANT', 'H7', false, false, '保留 30 天，按 purge_after 清理');
