-- =====================================================================
-- 0203_h4_knowledge.sql · H4 检索与知识
--
--   knowledge_chunk     租户资料的检索片段（基线表）。补上：
--                       · 页码——返回的片段带文件名与页码（H4-02；文件名经来源文件取）
--                       · 全文索引——全文加向量的混合检索（H4-02）
--                       · 指向来源的外键——删除文件、删除事实时片段同步删除（H4-05）；
--                         顺带保证片段的来源一定是本租户的
--                       · (tenant_id, id) 唯一键——供别的表保存片段编号时做组合外键（H4-06）
--                       · 数据级别——检索结果送模型时按级别路由（H1-09）；买家侧只取公开片段（H5-06）
--   platform_knowledge  平台知识库（H4-04）：认证规则、各社媒平台的政策、帮助文档；带出处与更新日期，过期告警
--
-- 全文检索用 simple 分词：对英文、越南文按空白切词可用；中文要应用层先切词（见 COMMENT）。
-- 装中文分词扩展需要超级权限，不放在迁移里。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. knowledge_chunk
-- ---------------------------------------------------------------------
-- 1.1 来源已经不存在的片段先清掉（按 H4-05 它们本来就该随来源删除）；否则下面的外键加不上。
--     业务表强制了行级安全，库所有者看不到行，要切到运营角色。
SET LOCAL ROLE app_platform;
DELETE FROM knowledge_chunk k
WHERE (k.source_type = 'SOURCE_FILE'
       AND NOT EXISTS (SELECT 1 FROM source_file s WHERE s.tenant_id = k.tenant_id AND s.id = k.source_id))
   OR (k.source_type = 'FACT'
       AND NOT EXISTS (SELECT 1 FROM fact f WHERE f.tenant_id = k.tenant_id AND f.id = k.source_id));
RESET ROLE;

-- 1.2 页码、全文向量，以及由 (source_type, source_id) 推出的两个来源列。
--     写入方照旧只填 source_type 和 source_id；两个来源列由数据库算，用来挂外键。
ALTER TABLE knowledge_chunk
  ADD COLUMN page_no        int CHECK (page_no > 0),
  ADD COLUMN source_file_id uuid GENERATED ALWAYS AS (CASE WHEN source_type = 'SOURCE_FILE' THEN source_id END) STORED,
  ADD COLUMN fact_id        uuid GENERATED ALWAYS AS (CASE WHEN source_type = 'FACT' THEN source_id END) STORED,
  ADD COLUMN tsv            tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED;

ALTER TABLE knowledge_chunk
  ADD CONSTRAINT knowledge_chunk_tenant_id_id_key UNIQUE (tenant_id, id),
  ADD CONSTRAINT knowledge_chunk_source_file_fk FOREIGN KEY (tenant_id, source_file_id)
    REFERENCES source_file (tenant_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT knowledge_chunk_fact_fk FOREIGN KEY (tenant_id, fact_id)
    REFERENCES fact (tenant_id, id) ON DELETE CASCADE;

-- 1.3 数据级别（方案 §4.4，取值见 packages/core/src/data-level.ts）：切片时取来源的级别，拿不准按 INTERNAL。
--     检索出的片段要送模型时，这次调用整体按其中最高的级别路由（H1-09，maxDataLevel）；
--     买家可触发的模型调用，上下文只能取 PUBLIC 的片段（H5-06）。没有这一列，就只能回表去猜来源的级别
ALTER TABLE knowledge_chunk
  ADD COLUMN data_level text NOT NULL DEFAULT 'INTERNAL'
    CHECK (data_level IN ('PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED'));

CREATE INDEX knowledge_chunk_tsv ON knowledge_chunk USING gin (tsv);
CREATE INDEX knowledge_chunk_by_source_file ON knowledge_chunk (tenant_id, source_file_id) WHERE source_file_id IS NOT NULL;
CREATE INDEX knowledge_chunk_by_fact ON knowledge_chunk (tenant_id, fact_id) WHERE fact_id IS NOT NULL;

COMMENT ON TABLE knowledge_chunk IS 'H4 租户资料的检索片段：全文加向量的混合检索（H4-02），在租户的行级安全会话里执行（H4-03）。来源文件或事实删除时片段同步删除（H4-05）；原文件变动后由应用删掉旧片段、重新切片';
COMMENT ON COLUMN knowledge_chunk.page_no IS '片段在来源文件里的页码（H4-02）；来自事实的片段为空';
COMMENT ON COLUMN knowledge_chunk.data_level IS '片段的数据级别，切片时取来源的级别，拿不准按 INTERNAL。送模型时按片段里最高的级别路由（H1-09）；买家可触发的调用只取 PUBLIC（H5-06）';
COMMENT ON COLUMN knowledge_chunk.source_file_id IS '由 source_type、source_id 推出，不能直接写：来源是文件时等于 source_id';
COMMENT ON COLUMN knowledge_chunk.fact_id IS '由 source_type、source_id 推出，不能直接写：来源是事实时等于 source_id';
COMMENT ON COLUMN knowledge_chunk.tsv IS '全文检索向量（simple 分词，按空白切词）。中文内容要应用层先切词再入库，否则整段汉字只算一个词';

-- ---------------------------------------------------------------------
-- 2. platform_knowledge：平台知识库（H4-04）
-- ---------------------------------------------------------------------
CREATE TABLE platform_knowledge (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind              text NOT NULL CHECK (kind IN ('CERT_RULE', 'SOCIAL_POLICY', 'HELP_DOC')),  -- 认证规则 / 社媒平台政策 / 帮助文档
  entry_key         text NOT NULL CHECK (entry_key ~ '^[a-z0-9][a-z0-9._/-]{0,119}$'),
  locale            text NOT NULL CHECK (locale IN ('zh-CN', 'en', 'vi')),   -- 与 packages/core 的 ADMIN_LOCALES 一致
  title             text NOT NULL,
  content           text NOT NULL,
  source_ref        text NOT NULL,                   -- 出处：官方文件的地址或文号
  source_updated_on date NOT NULL,                   -- 出处的更新日期
  review_due_on     date NOT NULL,                   -- 过了这一天算过期：要告警，并重新核对出处
  embedding         vector(1024),
  embedding_model   text,                            -- 向量与模型版本绑定
  tsv               tsvector GENERATED ALWAYS AS (to_tsvector('simple', title || ' ' || content)) STORED,
  enabled           boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, entry_key, locale),
  CHECK ((embedding IS NULL) = (embedding_model IS NULL)),
  CHECK (review_due_on >= source_updated_on)
);
CREATE INDEX platform_knowledge_hnsw ON platform_knowledge USING hnsw (embedding vector_cosine_ops);
CREATE INDEX platform_knowledge_tsv ON platform_knowledge USING gin (tsv);
CREATE INDEX platform_knowledge_review_due ON platform_knowledge (review_due_on) WHERE enabled;
COMMENT ON TABLE platform_knowledge IS 'H4 平台知识库（H4-04）：认证规则、各社媒平台的政策、帮助文档。每条带出处与更新日期，过了 review_due_on 的条目告警。不含任何租户的数据；商户可读，只有运营角色能写';
COMMENT ON COLUMN platform_knowledge.tsv IS '全文检索向量（simple 分词）；中文内容同 knowledge_chunk.tsv 的说明';
SELECT app_secure_platform_table('platform_knowledge', true);
CREATE TRIGGER platform_knowledge_touch BEFORE UPDATE ON platform_knowledge
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('platform_knowledge', 'PLATFORM', 'H4', false, false, '平台知识库；商户可读');
