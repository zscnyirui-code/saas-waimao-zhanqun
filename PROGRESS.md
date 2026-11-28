# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 76 |
| 进行中 | 4 |
| 外部阻塞 | 1 |
| 已完成 | 22 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 0。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000078 | 2026-11-28T05:29:43.445Z | manual |  | 完成第14至17批核心交付（storefront-worker/api-server/renderer/oss-governance）并通过全仓 54/54 pnpm accept 统一门禁 |
| CP-000077 | 2026-11-28T05:25:43.763Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000076 | 2026-11-28T05:22:38.281Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000075 | 2026-11-28T05:21:50.082Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000074 | 2026-11-28T05:20:16.628Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000073 | 2026-11-28T05:18:21.383Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000072 | 2026-11-28T05:17:06.732Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000071 | 2026-11-28T05:16:21.857Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000070 | 2026-11-28T05:15:48.623Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000069 | 2026-11-28T05:14:48.414Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000078 | 2026-11-28T05:24:04.899Z | PKG-16 | renderer | pass | ./apps/renderer/node_modules/.bin/vitest run --root apps/renderer |
| TR-000077 | 2026-11-28T05:20:31.847Z | PKG-15 | api-server | pass | ./packages/api-server/node_modules/.bin/vitest run --root packages/api-server |
| TR-000076 | 2026-11-28T05:18:04.960Z | PKG-14 | storefront-worker | pass | ./apps/storefront-worker/node_modules/.bin/vitest run --root apps/storefront-worker |
| TR-000075 | 2026-11-28T05:16:10.185Z | PKG-17 | oss-governance | pass | ./packages/oss-governance/node_modules/.bin/vitest run --root packages/oss-governance |
| TR-000074 | 2026-11-28T04:58:04.555Z | PKG-13 | orchestration | pass | ./packages/orchestration/node_modules/.bin/vitest run --root packages/orchestration |
| TR-000073 | 2026-11-28T04:56:55.588Z | PKG-13 | orchestration | fail | ./packages/orchestration/node_modules/.bin/vitest run --root packages/orchestration |
| TR-000072 | 2026-11-27T22:39:47.632Z | PKG-11 | trade-payments | pass | ./packages/trade-payments/node_modules/.bin/vitest run --root packages/trade-payments |
| TR-000071 | 2026-11-27T22:34:04.737Z | PKG-10 | crm-inquiries | pass | ./packages/crm-inquiries/node_modules/.bin/vitest run --root packages/crm-inquiries |
| TR-000070 | 2026-11-27T22:33:19.341Z | PKG-12 | growth-ops | pass | ./packages/growth-ops/node_modules/.bin/vitest run --root packages/growth-ops |
| TR-000069 | 2026-11-27T22:33:18.917Z | PKG-09 | site-engine | pass | ./packages/site-engine/node_modules/.bin/vitest run --root packages/site-engine |
<!-- eng:auto:end -->
