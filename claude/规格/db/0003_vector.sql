-- =====================================================================
-- 0003_vector.sql · 检索用向量表（需要 pgvector 扩展）
-- 维度取决于所选 embedding 模型，这里以 1024 为例；换模型时新建列并批量重建。
-- =====================================================================
BEGIN;
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE knowledge_chunk (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  source_type     text NOT NULL CHECK (source_type IN ('FACT','SOURCE_FILE')),
  source_id       uuid NOT NULL,
  locale          text NOT NULL,
  content         text NOT NULL,
  embedding       vector(1024) NOT NULL,
  embedding_model text NOT NULL,                    -- 向量与模型版本绑定
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX knowledge_chunk_hnsw ON knowledge_chunk USING hnsw (embedding vector_cosine_ops);
CREATE INDEX knowledge_chunk_tenant ON knowledge_chunk (tenant_id, source_type, source_id);

ALTER TABLE knowledge_chunk ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_chunk FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON knowledge_chunk TO app_user
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
CREATE POLICY platform_all ON knowledge_chunk TO app_platform USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON knowledge_chunk TO app_user, app_platform;
COMMIT;
