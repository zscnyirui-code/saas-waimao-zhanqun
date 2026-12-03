# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 61 |
| 就绪 | 16 |
| 外部阻塞 | 7 |
| 已通过 | 12 |
| 已完成 | 66 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 129。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000254 | 2026-12-03T02:51:41.335Z | manual |  | FIX-M-J5-B 通过：租户数据逐系统导出、导出与删除互斥；登记 XR-FIX-M-J5-B、FIX-M-J5-D |
| CP-000253 | 2026-12-03T02:32:13.627Z | manual |  | FIX-M-J3 通过：覆盖按验收栏对账、模型评估与注入层去恒真、视觉回归入库基线（部分移植自 PR #22）；登记 XR-FIX-M-J3 |
| CP-000252 | 2026-12-03T02:25:28.224Z | manual |  | FIX-M-J4、FU-M-J4-BOOT 通过：金丝雀终态与非法指标回滚、迁移词法判定、启动守卫接入 local-server 与后台/官网/运营台；登记 XR-FIX-M-J4、XR-FU-M-J4-BOOT |
| CP-000250 | 2026-12-03T02:08:51.693Z | manual |  | FIX-M-J5 通过：M-J5 租户编排按租户与动作核对、删除复核、逐步提交、墓碑与租约（PGlite，未在真库验证） |
| CP-000249 | 2026-12-03T01:07:50.575Z | manual |  | review(XR-M-I6): M-I6 交叉评审 CHANGES_REQUESTED，退回 M-I6，登记 FIX-M-I6 |
| CP-000248 | 2026-12-03T00:53:21.687Z | manual |  | review(XR-M-J5): M-J5 交叉评审 CHANGES_REQUESTED，退回 M-J5，登记 FIX-M-J5 |
| CP-000247 | 2026-12-03T00:38:38.591Z | manual |  | review(XR-M-J4): M-J4 交叉评审 CHANGES_REQUESTED，退回 M-J4，登记 FIX-M-J4 |
| CP-000246 | 2026-12-03T00:21:26.347Z | manual |  | review(XR-M-J3): M-J3 交叉评审 CHANGES_REQUESTED，退回 M-J3，登记 FIX-M-J3 |
| CP-000245 | 2026-12-03T00:04:45.979Z | manual |  | fix(FIX-FRZ-06): 修复 FRZ-06 交叉评审与安全复核发现，登记 XR-FIX-FRZ-06 |
| CP-000244 | 2026-12-02T23:25:59.131Z | manual |  | review(XR-FRZ-06): FRZ-06 交叉评审 CHANGES_REQUESTED，退回 FRZ-06，登记 FIX-FRZ-06 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000167 | 2026-12-03T03:13:42.907Z | FIX-M-J5-D | fix-m-j5-d-retention | pass | sh -c "for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/adapters --filter @platform/oss-governance --filter @platform/perf-and-chaos --filter @platform/tenancy --filter @platform/orchestration --filter @platform/launch-readiness --filter @platform/renderer run test && pnpm -r --workspace-concurrency=4 run typecheck && pnpm lint && pnpm gate:secrets && pnpm test:gates" |
| TR-000166 | 2026-12-03T02:51:17.194Z | FIX-M-J5-B | fix-m-j5-b-export | pass | sh -c "for f in locks-fix-m-j5-b-export-tests.json locks-fix-m-j5-b-export-race-tests.json; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f \|\| exit 1; done && pnpm --filter @platform/adapters --filter @platform/oss-governance --filter @platform/perf-and-chaos --filter @platform/tenancy --filter @platform/orchestration --filter @platform/launch-readiness run test && pnpm --filter @platform/adapters --filter @platform/oss-governance --filter @platform/perf-and-chaos --filter @platform/tenancy --filter @platform/orchestration exec tsc --noEmit -p . && pnpm lint && pnpm gate:secrets && pnpm test:gates" |
| TR-000165 | 2026-12-03T02:49:44.447Z | FIX-M-J5-B | fix-m-j5-b-export | fail | sh -c "for f in locks-fix-m-j5-b-export-tests.json locks-fix-m-j5-b-export-race-tests.json; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f \|\| exit 1; done && pnpm --filter @platform/adapters --filter @platform/oss-governance --filter @platform/perf-and-chaos --filter @platform/tenancy --filter @platform/orchestration --filter @platform/launch-readiness run test && pnpm --filter @platform/adapters --filter @platform/oss-governance --filter @platform/perf-and-chaos --filter @platform/tenancy --filter @platform/orchestration exec tsc --noEmit -p . && pnpm lint && pnpm gate:secrets" |
| TR-000164 | 2026-12-03T02:31:58.385Z | FIX-M-J3 | fix-m-j3 | pass | sh -c "for f in locks-fix-m-j3-tests.json locks-fix-m-j3-visual-tests.json locks-m-j3-tests.json; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f \|\| exit 1; done && pnpm --filter @platform/launch-readiness run test && cd packages/launch-readiness && pnpm exec tsc --noEmit -p ." |
| TR-000163 | 2026-12-03T02:29:45.496Z | FIX-M-J3 | fix-m-j3 | pass | sh -c "for f in locks-fix-m-j3-tests.json locks-fix-m-j3-visual-tests.json locks-m-j3-tests.json; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f \|\| exit 1; done && pnpm --filter @platform/launch-readiness run test && cd packages/launch-readiness && pnpm exec tsc --noEmit -p ." |
| TR-000162 | 2026-12-03T02:25:19.022Z | FU-M-J4-BOOT | fu-m-j4-boot | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-m-j4-boot-tests.json && pnpm --filter @platform/admin --filter @platform/www --filter @platform/ops run test && pnpm --filter @platform/admin --filter @platform/www --filter @platform/ops exec tsc --noEmit -p ." |
| TR-000161 | 2026-12-03T02:25:04.455Z | FIX-M-J4 | fix-m-j4 | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-prereview-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j4-tests.json && pnpm --filter @platform/migration-auditor run test && pnpm --filter @platform/local-server run test && pnpm --filter @platform/migration-auditor --filter @platform/local-server exec tsc --noEmit -p ." |
| TR-000160 | 2026-12-03T02:03:20.679Z | FIX-M-J5 | oss-governance | pass | pnpm --filter @platform/oss-governance run test |
| TR-000159 | 2026-12-03T01:07:35.615Z | XR-M-I6 | xr-m-i6-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/M-I6-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-i6-tests.json && pnpm --filter @platform/growth-ops run test && cd packages/growth-ops && pnpm exec vitest run --dir ../../docs/engineering/reviews/m-i6" |
| TR-000158 | 2026-12-03T00:53:07.013Z | XR-M-J5 | xr-m-j5-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/M-J5-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j5-tests.json && pnpm --filter @platform/oss-governance run test && cd packages/oss-governance && pnpm exec vitest run --dir ../../docs/engineering/reviews/m-j5" |
<!-- eng:auto:end -->
