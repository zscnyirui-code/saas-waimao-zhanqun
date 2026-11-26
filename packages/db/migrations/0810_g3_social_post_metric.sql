-- =====================================================================
-- 0810_g3_social_post_metric.sql · G3 社媒效果回流：帖子数据的每日快照
-- 模块卡没有列“数据”一栏；G3-01“触达、互动、点击，来自聚合商的数据接口，每日拉取”要落库，新建 social_post_metric。
--
--   * 一行 = 一条帖子截至某一天（UTC）的累计数据，由平台任务经第 15 线的聚合商适配器每日拉取后 upsert，
--     同一条帖子同一天只有一行（重拉覆盖，不重复）。商户只读。
--   * G3-05 缺口说明：平台不提供的指标存 NULL，不存 0、不估算；界面据此标“平台不提供”。
--   * 站内转化（G3-02）不在这里：访问记在 analytics_event.social_post_id，询盘记在 inquiry.source_post_id（D1），
--     汇总进 analytics_daily 的 POST 维度。回写计划（G3-03）与平台对比（G3-04）由这几张表算出，不另存。
--   * social_post 是 F 域的表（0700 段），外键由集成迁移加：(tenant_id, social_post_id) → social_post (tenant_id, id)。
-- =====================================================================

CREATE TABLE social_post_metric (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  social_post_id uuid NOT NULL,                                       -- F 域 social_post；外键集成时加
  as_of_date     date NOT NULL,                                       -- 截至哪一天（UTC）的累计数
  reach          bigint CHECK (reach >= 0),                           -- 触达人数；NULL = 平台不提供
  engagements    bigint CHECK (engagements >= 0),                     -- 互动（点赞、评论、转发、收藏之和，口径以聚合商为准）；NULL = 平台不提供
  clicks         bigint CHECK (clicks >= 0),                          -- 链接点击；NULL = 平台不提供
  source_ref     text CHECK (length(btrim(source_ref)) BETWEEN 1 AND 200),  -- 聚合商这次接口调用的批次或请求编号，便于对账
  fetched_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, social_post_id, as_of_date),                     -- 每日拉取按这个键 upsert，重拉不重复
  UNIQUE (tenant_id, id)
);
CREATE INDEX social_post_metric_by_day ON social_post_metric (tenant_id, as_of_date);
CREATE TRIGGER social_post_metric_touch BEFORE UPDATE ON social_post_metric FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE social_post_metric IS 'G3 社媒帖子数据的每日快照（G3-01）：触达、互动、点击，经聚合商适配器每日拉取，一条帖子一天一行。平台不提供的指标存 NULL、不估算（G3-05）。商户只读，平台任务写入';
COMMENT ON COLUMN social_post_metric.social_post_id IS 'F 域 social_post 的编号；外键 (tenant_id, social_post_id) → social_post (tenant_id, id) 由集成迁移加';
COMMENT ON COLUMN social_post_metric.reach IS '截至 as_of_date 的累计触达；NULL 表示这个平台的接口不提供这项（不是 0，也不是还没拉到）';
COMMENT ON COLUMN social_post_metric.engagements IS '截至 as_of_date 的累计互动；NULL 表示平台不提供';
COMMENT ON COLUMN social_post_metric.clicks IS '截至 as_of_date 的累计链接点击；NULL 表示平台不提供。站内的访问与询盘另由追踪参数关联（G3-02）';

SELECT app_secure_tenant_table('social_post_metric', 'SELECT');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('social_post_metric', 'TENANT', 'G3', false, false, '帖子数据每日快照；商户只读，平台任务按（租户、帖子、日期）upsert。指向 social_post 的外键集成时加');
