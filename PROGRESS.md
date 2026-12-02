# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 61 |
| 就绪 | 11 |
| 进行中 | 7 |
| 外部阻塞 | 2 |
| 已通过 | 2 |
| 已完成 | 68 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 129。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000243 | 2026-12-02T22:45:42.672Z | manual |  | XR-FRZ-06/M-J3/M-J4/M-J5/M-I6/FRZ-07/ENG-10 交叉评审完成，均 CHANGES_REQUESTED，原任务重开，登记 FIX-* |
| CP-000242 | 2026-12-02T22:10:03.451Z | manual |  | feat(ENG-17): 工位自驱 PR 策略检查认 agents-auto 标记，绑定工位身份并保护锁定清单 |
| CP-000241 | 2026-12-02T17:13:05.528Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000240 | 2026-12-02T17:06:57.220Z | manual | FRZ-07 | feat(FRZ-07): 在云主机拉起全部9个@sha256自托管开源容器并完成租户生命周期与隔离验证，解除B-004 |
| CP-000239 | 2026-12-02T16:59:38.398Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000238 | 2026-12-02T13:43:47.309Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000237 | 2026-12-02T11:44:43.323Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000236 | 2026-12-02T07:40:28.879Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000235 | 2026-12-02T07:39:50.244Z | manual |  | feat(M-J3,ENG-05,M-J4): 落地九层测试门禁与跨九系统隔离、补跑本机 PG18.7 全量72迁移与强杀恢复演练、落地四套环境与真库功能开关及金丝雀回滚并通过 78/78 验收 |
| CP-000234 | 2026-12-02T07:36:14.710Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000159 | 2026-12-02T22:45:02.523Z | XR-ENG-10 | review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-10-cross-review.md" |
| TR-000158 | 2026-12-02T22:45:02.135Z | XR-FRZ-07 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-frz07-tests.json && node tools/eng/collab.mjs verify-review docs/engineering/reviews/FRZ-07-cross-review.md" |
| TR-000157 | 2026-12-02T22:45:01.740Z | XR-M-I6 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-i6-tests.json && node tools/eng/collab.mjs verify-review docs/engineering/reviews/M-I6-cross-review.md" |
| TR-000156 | 2026-12-02T22:45:01.350Z | XR-M-J5 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j5-tests.json && node tools/eng/collab.mjs verify-review docs/engineering/reviews/M-J5-cross-review.md" |
| TR-000155 | 2026-12-02T22:45:00.974Z | XR-M-J4 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j4-tests.json && node tools/eng/collab.mjs verify-review docs/engineering/reviews/M-J4-cross-review.md" |
| TR-000154 | 2026-12-02T22:45:00.623Z | XR-M-J3 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j3-tests.json && node tools/eng/collab.mjs verify-review docs/engineering/reviews/M-J3-cross-review.md" |
| TR-000153 | 2026-12-02T22:45:00.251Z | XR-FRZ-06 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-frz06-full-contract-tests.json && node tools/eng/collab.mjs verify-review docs/engineering/reviews/FRZ-06-cross-review.md" |
| TR-000152 | 2026-12-02T22:09:41.414Z | ENG-17 | acceptance | pass | node --test tools/eng/tests/eng17-auto-pr.test.mjs tools/eng/tests/eng15-github-plan.test.mjs tools/eng/tests/eng15-github-trust.test.mjs tools/eng/tests/eng15-github-paths.test.mjs |
| TR-000151 | 2026-12-02T16:57:15.730Z | FRZ-07 | selfhosted-9-systems | pass | sh -c "pnpm --filter @platform/oss-governance test && node tools/accept/drill-selfhosted.mjs --verify-report infra/selfhosted/verification-report.json" |
| TR-000150 | 2026-12-02T07:34:31.575Z | M-J4 | migration-auditor | pass | pnpm --filter @platform/migration-auditor run test |
<!-- eng:auto:end -->
