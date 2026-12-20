# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 110 |
| 就绪 | 1257 |
| 进行中 | 9 |
| 测试中 | 6 |
| 外部阻塞 | 18 |
| 已通过 | 20 |
| 已完成 | 136 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000386 | 2026-12-13T01:21:01.160Z | manual |  | ENG-22 同步 #348 后重放台账，119/119 验收测试通过（TR-000290），待 XR-ENG-22 独立交叉评审 |
| CP-000384 | 2026-12-12T23:04:38.060Z | manual | A6-INQUIRY-ESCALATION-THRESHOLDS-PG | dot4：#267 原锁定验收双驱动各 6/6；仅保存询盘提醒与升级时限，未在原生 PostgreSQL 或测试服验证。待独立交叉评审。 |
| CP-000383 | 2026-12-12T17:55:28.723Z | manual | ENG-DEPLOY-RECEIPT | dot1：部署回执机制离线验收 TR-000287 通过；待独立交叉评审，真实环境未验证。 |
| CP-000382 | 2026-12-12T17:29:36.225Z | manual | J4-MIGRATION-UPGRADE-PREFLIGHT | dot1：迁移前滚离线预检和运行手册；TR-000286 通过，待独立交叉评审与实际环境历史核验。 |
| CP-000381 | 2026-12-12T14:20:41.619Z | manual |  | ENG-21：同 PR 登记新任务、领取自动配置（3.18） |
| CP-000380 | 2026-12-09T23:13:07.682Z | manual | FU-M-J5-B-TAIL | 完成 FU-M-J5-B-TAIL（L1-L7 全部余项），锁定测试 16/16 + @platform/oss-governance 181/181 + pnpm accept 83/83 全绿（仅在进程内 PGlite 验证，未在真实 PostgreSQL 验证），登记 XR-FU-M-J5-B-TAIL |
| CP-000379 | 2026-12-09T23:03:55.632Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000378 | 2026-12-09T23:03:07.258Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000377 | 2026-12-09T22:58:55.959Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000376 | 2026-12-09T22:56:48.062Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000290 | 2026-12-13T01:20:58.656Z | ENG-22 | eng-22-automation | pass | node --test tools/eng/tests/eng22-inbox-rollup.test.mjs tools/eng/tests/eng22-automerge.test.mjs tools/eng/tests/eng-policy-self-label.test.mjs tools/eng/tests/eng19-claimed-pr.test.mjs tools/eng/tests/fix-eng19-hardening.test.mjs |
| TR-000289 | 2026-12-12T23:02:57.653Z | A6-INQUIRY-ESCALATION-THRESHOLDS-PG | dot4-267-node-pg-bridge | pass | env TEST_DB=bridge pnpm --filter @platform/admin exec vitest run tests/a6-inquiry-escalation-thresholds.test.ts --maxWorkers=1 |
| TR-000288 | 2026-12-12T23:02:54.063Z | A6-INQUIRY-ESCALATION-THRESHOLDS-PG | dot4-267-pglite | pass | env TEST_DB=pglite pnpm --filter @platform/admin exec vitest run tests/a6-inquiry-escalation-thresholds.test.ts --maxWorkers=1 |
| TR-000287 | 2026-12-12T17:55:09.229Z | ENG-DEPLOY-RECEIPT | eng-deploy-receipt | pass | node --test tools/accept/tests/eng-deploy-receipt.test.mjs tools/accept/tests/eng-deploy-workflow-receipt.test.mjs tools/accept/tests/fix-eng16-deploy-hardening.test.mjs && bash -n infra/deploy/deploy.sh && node --check infra/deploy/check-deploy-run.mjs && node tools/eng/collab.mjs verify-tests .eng/test-locks/eng-deploy-receipt-tests.json --json && node tools/eng/collab.mjs verify-tests .eng/test-locks/eng-deploy-workflow-receipt-tests.json --json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-eng-16-tests.json --json |
| TR-000286 | 2026-12-12T17:28:37.853Z | J4-MIGRATION-UPGRADE-PREFLIGHT | j4-migration-upgrade-preflight | pass | node --test tools/accept/tests/migration-upgrade-preflight.test.mjs && node tools/eng/collab.mjs verify-tests .eng/test-locks/j4-migration-upgrade-preflight-tests.json --json && git diff --check HEAD~3...HEAD |
| TR-000285 | 2026-12-10T14:25:19.412Z | A6-MAIL-SUBJECT-LOCALE | a6-mail-envelope-crm-regression | pass | pnpm --filter @platform/crm-inquiries test |
| TR-000284 | 2026-12-10T11:32:55.547Z | D2-AUTO-ASSIGN-SQL | d2-package | pass | node tools/accept/run.mjs --only typecheck:db-repositories,test:db-repositories --json |
| TR-000283 | 2026-12-10T11:32:25.705Z | D2-AUTO-ASSIGN-SQL | d2-bridge | pass | pnpm --filter @platform/db-repositories exec vitest run tests/d2-auto-assign-sql.test.ts --reporter=dot |
| TR-000282 | 2026-12-10T15:04:32.581Z | B3-COMPANY-WARRANTY-AFTER-SALES-PG | existing-merchant-get | pass | ./node_modules/.bin/vitest run tests/b3-company-trade-terms-read.test.ts |
| TR-000281 | 2026-12-10T15:04:30.430Z | B3-COMPANY-WARRANTY-AFTER-SALES-PG | warranty-after-sales-pg-bridge | pass | TEST_DB=bridge ./node_modules/.bin/vitest run tests/b3-company-warranty-after-sales-pg.test.ts |
<!-- eng:auto:end -->
