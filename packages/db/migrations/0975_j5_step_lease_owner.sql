-- =====================================================================
-- FIX-M-J5-C 步骤租约持有者
-- 编排步骤处于 RUNNING 且租约（started_at 起 15 分钟，按数据库时间）未过期时，只有同一持有者
-- （SystemCtx 的 workflowKey + runId）可以原样再进；别的持有者不得再调外部适配器、不得改该步骤。
-- 只加一列：provision_run 的表级权限、行级安全策略与“不可删”的约束沿用 0145，不新增任何应用角色权限。
-- 租户、请求、动作、系统等不可改的字段清单（trg_provision_run_guard）不变；持有者只在步骤转入 RUNNING 时由服务写入。
-- =====================================================================
ALTER TABLE provision_run ADD COLUMN lease_owner text CHECK (lease_owner IS NULL OR length(lease_owner) BETWEEN 1 AND 300);
COMMENT ON COLUMN provision_run.lease_owner IS 'FIX-M-J5-C 当前（或最近一次）执行该步骤的持有者：<workflowKey>:<runId>。RUNNING 且租约内时，别的持有者不得接手；租约过期后任何持有者可接手';
