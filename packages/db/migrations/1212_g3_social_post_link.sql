-- ----------------------------------------------------------------------------
-- 1212_g3_social_post_link.sql · G3-02 商户自己发出的帖子与它的追踪链接
-- social_post 要先有已连接的社媒账号和程序生成的内容计划；没有发帖服务商时商户仍是自己发帖。
-- 这里记一条帖子，链接的 utm_content 就是本行 id；访问与询盘按它现算，不另存数字。
-- ----------------------------------------------------------------------------
CREATE TABLE social_post_link (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  platform    text NOT NULL CHECK (platform IN ('FACEBOOK', 'INSTAGRAM', 'LINKEDIN', 'PINTEREST', 'YOUTUBE', 'TIKTOK', 'X', 'THREADS')),
  title       text NOT NULL CHECK (btrim(title) <> '' AND char_length(title) <= 200),
  target_path text NOT NULL CHECK (target_path ~ '^/[^?#[:space:]]*$' AND length(target_path) <= 1024),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX social_post_link_recent ON social_post_link (tenant_id, created_at DESC);
SELECT app_secure_tenant_table('social_post_link', 'SELECT, INSERT');

COMMENT ON TABLE social_post_link IS 'G3-02 商户自己发出的帖子与追踪链接（utm_content = id）。清理依据：随租户删除';

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('social_post_link', 'TENANT', 'G3', false, false, '商户自己发出的帖子与追踪链接');
