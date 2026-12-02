# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 62 |
| 就绪 | 10 |
| 进行中 | 1 |
| 外部阻塞 | 3 |
| 已通过 | 14 |
| 已完成 | 68 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000244 | 2026-12-02T23:09:08.564Z | recover |  | 恢复前保全未提交改动 |
| CP-000243 | 2026-12-02T22:45:42.672Z | manual |  | XR-FRZ-06/M-J3/M-J4/M-J5/M-I6/FRZ-07/ENG-10 交叉评审完成，均 CHANGES_REQUESTED，原任务重开，登记 FIX-* |
| CP-000242 | 2026-12-02T22:10:03.451Z | manual |  | feat(ENG-17): 工位自驱 PR 策略检查认 agents-auto 标记，绑定工位身份并保护锁定清单 |
| CP-000241 | 2026-12-02T17:13:05.528Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000240 | 2026-12-02T17:06:57.220Z | manual | FRZ-07 | feat(FRZ-07): 在云主机拉起全部9个@sha256自托管开源容器并完成租户生命周期与隔离验证，解除B-004 |
| CP-000239 | 2026-12-02T16:59:38.398Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000238 | 2026-12-02T13:43:47.309Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000237 | 2026-12-02T11:44:43.323Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000236 | 2026-12-02T07:40:28.879Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000235 | 2026-12-02T07:39:50.244Z | manual |  | feat(M-J3,ENG-05,M-J4): 落地九层测试门禁与跨九系统隔离、补跑本机 PG18.7 全量72迁移与强杀恢复演练、落地四套环境与真库功能开关及金丝雀回滚并通过 78/78 验收 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000171 | 2026-12-02T23:19:28.768Z | M-I6 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-prereview-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-i6-tests.json && pnpm --filter @platform/growth-ops run test" |
| TR-000170 | 2026-12-02T23:19:25.459Z | FIX-M-I6 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-prereview-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-i6-tests.json && pnpm --filter @platform/growth-ops run test" |
| TR-000169 | 2026-12-02T23:11:50.757Z | M-J3 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j3-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j3-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-launch-readiness-tests.json && pnpm --filter @platform/launch-readiness run test" |
| TR-000168 | 2026-12-02T23:11:41.997Z | FIX-M-J3 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j3-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j3-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-launch-readiness-tests.json && pnpm --filter @platform/launch-readiness run test" |
| TR-000167 | 2026-12-02T23:11:26.506Z | ENG-10 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-eng10-tests.json && node --test tools/eng/tests/fix-eng10-token-drift.test.mjs && node tools/eng/cli.mjs figma show" |
| TR-000166 | 2026-12-02T23:11:16.609Z | FIX-ENG-10 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-eng10-tests.json && node --test tools/eng/tests/fix-eng10-token-drift.test.mjs && pnpm test:eng" |
| TR-000165 | 2026-12-02T23:03:14.815Z | M-J4 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-prereview-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j4-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-migration-auditor-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-local-server-tests.json && pnpm --filter @platform/migration-auditor run test && pnpm --filter @platform/local-server run test" |
| TR-000164 | 2026-12-02T23:03:08.867Z | FIX-M-J4 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-prereview-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j4-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-migration-auditor-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-local-server-tests.json && pnpm --filter @platform/migration-auditor run test && pnpm --filter @platform/local-server run test" |
| TR-000163 | 2026-12-02T23:02:27.630Z | M-J5 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j5-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j5-tests.json && pnpm --filter @platform/oss-governance run test" |
| TR-000162 | 2026-12-02T23:02:23.834Z | FIX-M-J5 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j5-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j5-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-oss-governance-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-frz07-tests.json && pnpm --filter @platform/oss-governance run test" |
<!-- eng:auto:end -->
