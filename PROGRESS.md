# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 65 |
| 就绪 | 150 |
| 进行中 | 9 |
| 测试中 | 2 |
| 外部阻塞 | 17 |
| 已通过 | 16 |
| 已完成 | 136 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000381 | 2026-12-12T14:20:41.619Z | manual |  | ENG-21：同 PR 登记新任务、领取自动配置（3.18） |
| CP-000380 | 2026-12-09T23:13:07.682Z | manual | FU-M-J5-B-TAIL | 完成 FU-M-J5-B-TAIL（L1-L7 全部余项），锁定测试 16/16 + @platform/oss-governance 181/181 + pnpm accept 83/83 全绿（仅在进程内 PGlite 验证，未在真实 PostgreSQL 验证），登记 XR-FU-M-J5-B-TAIL |
| CP-000379 | 2026-12-09T23:03:55.632Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000378 | 2026-12-09T23:03:07.258Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000377 | 2026-12-09T22:58:55.959Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000376 | 2026-12-09T22:56:48.062Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000375 | 2026-12-09T22:30:17.512Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000374 | 2026-12-09T22:16:52.138Z | manual |  | XR-ADM-UI 交叉评审通过（APPROVED），推进 ADM-UI completed |
| CP-000373 | 2026-12-09T22:01:57.444Z | manual |  | XR-FU-ENG-17-DOCS 交叉评审通过（APPROVED），推进 FU-ENG-17-DOCS completed |
| CP-000372 | 2026-12-09T21:45:22.235Z | manual |  | XR-FU-FRZ-09-A 交叉评审通过（APPROVED），推进 FU-FRZ-09-A completed |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000285 | 2026-12-10T14:25:19.412Z | A6-MAIL-SUBJECT-LOCALE | a6-mail-envelope-crm-regression | pass | pnpm --filter @platform/crm-inquiries test |
| TR-000284 | 2026-12-10T11:32:55.547Z | D2-AUTO-ASSIGN-SQL | d2-package | pass | node tools/accept/run.mjs --only typecheck:db-repositories,test:db-repositories --json |
| TR-000283 | 2026-12-10T11:32:25.705Z | D2-AUTO-ASSIGN-SQL | d2-bridge | pass | pnpm --filter @platform/db-repositories exec vitest run tests/d2-auto-assign-sql.test.ts --reporter=dot |
| TR-000282 | 2026-12-10T15:04:32.581Z | B3-COMPANY-WARRANTY-AFTER-SALES-PG | existing-merchant-get | pass | ./node_modules/.bin/vitest run tests/b3-company-trade-terms-read.test.ts |
| TR-000281 | 2026-12-10T15:04:30.430Z | B3-COMPANY-WARRANTY-AFTER-SALES-PG | warranty-after-sales-pg-bridge | pass | TEST_DB=bridge ./node_modules/.bin/vitest run tests/b3-company-warranty-after-sales-pg.test.ts |
| TR-000280 | 2026-12-10T15:04:24.595Z | B3-COMPANY-WARRANTY-AFTER-SALES-PG | warranty-after-sales-pglite | pass | ./node_modules/.bin/vitest run && ./node_modules/.bin/tsc -p tsconfig.json |
| TR-000279 | 2026-12-10T15:03:39.473Z | B3-COMPANY-WARRANTY-AFTER-SALES-PG | warranty-after-sales-baseline | fail | ./node_modules/.bin/vitest run tests/b3-company-warranty-after-sales-pg.test.ts |
| TR-000278 | 2026-12-10T14:48:33.436Z | B3-COMPANY-STORY-REVIEW-READ | db-repositories-pglite | pass | ./node_modules/.bin/vitest run && ./node_modules/.bin/tsc -p tsconfig.json |
| TR-000277 | 2026-12-10T11:37:14.895Z | B2-FACT-USAGE-SQL | db-repositories | pass | node tools/accept/run.mjs --only typecheck:db-repositories,test:db-repositories --json |
| TR-000276 | 2026-12-10T11:32:58.669Z | B3-BRAND-VOICE-PG | B3-06 PostgreSQL 仓储及全包回归 | pass | cd packages/db-repositories && PLATFORM_DB_ONLY_RANGE=0001-0006 ../../node_modules/.bin/vitest run --maxWorkers=1 |
<!-- eng:auto:end -->
