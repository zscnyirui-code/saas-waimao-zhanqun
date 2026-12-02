# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 61 |
| 就绪 | 10 |
| 外部阻塞 | 2 |
| 已通过 | 8 |
| 已完成 | 61 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 129。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000241 | 2026-12-02T17:13:05.528Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000240 | 2026-12-02T17:06:57.220Z | manual | FRZ-07 | feat(FRZ-07): 在云主机拉起全部9个@sha256自托管开源容器并完成租户生命周期与隔离验证，解除B-004 |
| CP-000239 | 2026-12-02T16:59:38.398Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000238 | 2026-12-02T13:43:47.309Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000237 | 2026-12-02T11:44:43.323Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000236 | 2026-12-02T07:40:28.879Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000235 | 2026-12-02T07:39:50.244Z | manual |  | feat(M-J3,ENG-05,M-J4): 落地九层测试门禁与跨九系统隔离、补跑本机 PG18.7 全量72迁移与强杀恢复演练、落地四套环境与真库功能开关及金丝雀回滚并通过 78/78 验收 |
| CP-000234 | 2026-12-02T07:36:14.710Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000233 | 2026-12-02T07:32:31.793Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000232 | 2026-12-02T07:24:45.695Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000151 | 2026-12-02T16:57:15.730Z | FRZ-07 | selfhosted-9-systems | pass | sh -c "pnpm --filter @platform/oss-governance test && node tools/accept/drill-selfhosted.mjs --verify-report infra/selfhosted/verification-report.json" |
| TR-000150 | 2026-12-02T07:34:31.575Z | M-J4 | migration-auditor | pass | pnpm --filter @platform/migration-auditor run test |
| TR-000149 | 2026-12-02T07:20:18.774Z | ENG-05 | drill-stack | pass | node tools/accept/drill-stack.mjs --crash |
| TR-000148 | 2026-12-02T07:17:53.401Z | M-J3 | launch-readiness | pass | pnpm --filter @platform/launch-readiness run test |
| TR-000147 | 2026-12-01T22:08:03.053Z | M-I6 | growth-ops | pass | pnpm --filter @platform/growth-ops run test |
| TR-000146 | 2026-12-01T22:03:45.738Z | M-J5 | oss-governance | pass | pnpm --filter @platform/oss-governance run test |
| TR-000145 | 2026-12-01T20:58:25.167Z | FRZ-06 | adapters | pass | pnpm --filter @platform/adapters run test |
| TR-000144 | 2026-12-01T20:53:51.229Z | FRZ-06 | adapters | pass | pnpm --filter @platform/adapters run test |
| TR-000143 | 2026-12-01T20:41:10.953Z | XR-FRZ-04 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-frz04-tests.json && pnpm --filter @platform/db run test && node tools/eng/collab.mjs verify-review docs/engineering/reviews/FRZ-04-cross-review.md" |
| TR-000142 | 2026-12-01T20:40:40.332Z | XR-ENG-15 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng15-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng15-trust-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng15-paths-tests.json && node --test tools/eng/tests/eng15-*.test.mjs && node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-15-cross-review.md" |
<!-- eng:auto:end -->
