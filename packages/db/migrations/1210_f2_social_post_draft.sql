-- ----------------------------------------------------------------------------
-- 1210_f2_social_post_draft.sql · 商户自己写的帖子草稿
-- social_post 要先有已连接的社媒账号和程序生成的内容计划；没有发帖服务商时商户仍要能写草稿。
-- 草稿不会被任何程序发出，所以没有“已排期”“已发布”两种状态；planned_at 只是商户自己记的计划时间。
-- ----------------------------------------------------------------------------
CREATE TABLE social_post_draft (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  platform   text NOT NULL CHECK (platform IN ('FACEBOOK', 'INSTAGRAM', 'LINKEDIN', 'PINTEREST', 'YOUTUBE', 'TIKTOK', 'X', 'THREADS')),
  body       text NOT NULL CHECK (btrim(body) <> '' AND char_length(body) <= 5000),
  planned_at timestamptz,
  status     text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'WITHDRAWN')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX social_post_draft_recent ON social_post_draft (tenant_id, created_at DESC);
CREATE TRIGGER social_post_draft_touch_updated_at BEFORE UPDATE ON social_post_draft
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
SELECT app_secure_tenant_table('social_post_draft', 'SELECT, INSERT, UPDATE');

COMMENT ON TABLE social_post_draft IS '商户手写的帖子草稿；撤回改状态、不删行。清理依据：随租户删除';
COMMENT ON COLUMN social_post_draft.status IS 'DRAFT 草稿 → WITHDRAWN 已撤回（终态）';

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('social_post_draft', 'TENANT', 'F2', false, false, '商户手写的帖子草稿；不会自动发出');
