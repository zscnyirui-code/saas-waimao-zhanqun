-- =====================================================================
-- 1165_track4_f5_engagement_autoreply.sql · Track 4 F5 社媒互动管理全闭环加固（F5-01..05）
-- 1. social_autoreply_grant: 常见问题自动回复的独立常设授权表（faq_only = true，默认关闭）；
-- 2. social_interaction: 补充垃圾/恶意过滤原因（spam_reason）、自动回复标识（auto_replied）与私信自动化策略说明（dm_policy_note）；
-- 3. social_interaction_rule: 补充常见问题分类（faq_category）并扩展 action_kind 支持 AUTO_REPLY_FAQ。
-- 严格遵守 invariants.test.ts：table_registry 登记、强制行级安全、复合租户约束与 timestamptz。
-- =====================================================================

CREATE TABLE social_autoreply_grant (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  standing_grant_active boolean NOT NULL DEFAULT false,
  granted_by            uuid REFERENCES user_account(id),
  granted_at            timestamptz,
  faq_only              boolean NOT NULL DEFAULT true CHECK (faq_only = true),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id),
  CHECK (NOT standing_grant_active OR (granted_by IS NOT NULL AND granted_at IS NOT NULL))
);

SELECT app_secure_tenant_table('social_autoreply_grant');

COMMENT ON TABLE social_autoreply_grant IS 'F5-05 常见问题社媒自动回复的独立常设授权记录（默认关闭，仅限常见问题）';

ALTER TABLE social_interaction
  ADD COLUMN IF NOT EXISTS spam_reason    text,
  ADD COLUMN IF NOT EXISTS auto_replied   boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS dm_policy_note text;

COMMENT ON COLUMN social_interaction.spam_reason IS 'F5-04 垃圾与恶意评论或私信的过滤/隐藏依据';
COMMENT ON COLUMN social_interaction.auto_replied IS 'F5-05 是否经独立常设授权按常见问题规则自动批准入队';
COMMENT ON COLUMN social_interaction.dm_policy_note IS 'F5-05 各社媒平台对私信自动化的限制核验说明';

DO $$
DECLARE
  con_name text;
BEGIN
  FOR con_name IN
    SELECT c.conname
      FROM pg_constraint c
     WHERE c.conrelid = 'social_interaction_rule'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%DRAFT_REPLY%'
  LOOP
    EXECUTE format('ALTER TABLE social_interaction_rule DROP CONSTRAINT %I', con_name);
  END LOOP;
END $$;

ALTER TABLE social_interaction_rule
  ADD COLUMN IF NOT EXISTS faq_category text,
  ADD CONSTRAINT social_interaction_rule_action_kind_v2_check
    CHECK (action_kind IN ('DRAFT_REPLY', 'AUTO_REPLY_FAQ', 'FLAG_HIGH_INTENT', 'HIDE_SPAM'));

COMMENT ON COLUMN social_interaction_rule.faq_category IS 'F5-05 常见问题自动回复规则所属 FAQ 分类';

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note)
VALUES ('social_autoreply_grant', 'TENANT', 'F5', false, false, 'F5 常见问题社媒自动回复独立常设授权');
