# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 61 |
| 就绪 | 18 |
| 进行中 | 1 |
| 外部阻塞 | 8 |
| 已通过 | 16 |
| 已完成 | 66 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000253 | 2026-12-03T07:03:09.736Z | manual |  | FIX-M-J3、FIX-M-J4 通过（含 main 版评审余项）；登记 XR-FIX-M-J3/M-J4、FU-M-J4-BOOT |
| CP-000252 | 2026-12-03T04:44:38.795Z | manual |  | FIX-M-I6-B 通过：保留地址段、多语言文件与嗅探、脱敏误遮与截断残留、告警零宽全角、Webhook 仅 https 与拦截审计（无真实网络与对象存储验证） |
| CP-000251 | 2026-12-03T03:23:24.946Z | manual |  | FIX-M-I6 通过：脱敏、出站与上传安全判定接入真实路径（无真实网络与对象存储验证） |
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
| TR-000181 | 2026-12-03T07:13:08.015Z | FU-M-J4-BOOT | fu-m-j4-boot | pass | node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-m-j4-boot-tests.json && pnpm --filter @platform/admin --filter @platform/www --filter @platform/ops run test && pnpm --filter @platform/admin --filter @platform/www --filter @platform/ops exec tsc --noEmit -p . |
| TR-000180 | 2026-12-03T07:13:01.790Z | FIX-M-J5-D | fix-m-j5-d-retention | pass | for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/adapters --filter @platform/oss-governance --filter @platform/perf-and-chaos --filter @platform/tenancy --filter @platform/orchestration --filter @platform/renderer run test && pnpm lint && pnpm gate:secrets |
| TR-000179 | 2026-12-03T07:12:15.643Z | FIX-M-J5-B | fix-m-j5-b-export | pass | for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/adapters --filter @platform/oss-governance --filter @platform/perf-and-chaos --filter @platform/tenancy --filter @platform/orchestration --filter @platform/renderer --filter @platform/launch-readiness run test && pnpm -r --workspace-concurrency=4 run typecheck && pnpm lint && pnpm gate:secrets && pnpm test:gates |
| TR-000178 | 2026-12-03T07:02:42.589Z | FIX-M-J4 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-prereview-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-honesty-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j4-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-migration-auditor-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-local-server-tests.json && pnpm --filter @platform/migration-auditor run test && pnpm --filter @platform/local-server run test" |
| TR-000177 | 2026-12-03T07:02:36.531Z | FIX-M-J3 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j3-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j3-remaining-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j3-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-launch-readiness-tests.json && pnpm --filter @platform/launch-readiness run test && pnpm --filter @platform/guards run test" |
| TR-000176 | 2026-12-03T06:56:54.319Z | ENG-10 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-eng10-tests.json && node --test tools/eng/tests/fix-eng10-token-drift.test.mjs && node tools/eng/cli.mjs figma show" |
| TR-000175 | 2026-12-03T06:56:50.547Z | FIX-ENG-10 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-eng10-tests.json && node --test tools/eng/tests/fix-eng10-token-drift.test.mjs" |
| TR-000174 | 2026-12-03T06:56:28.669Z | XR-ENG-10 | review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-10-cross-review.md" |
| TR-000173 | 2026-12-03T06:56:28.335Z | XR-FRZ-07 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-frz07-tests.json && node tools/eng/collab.mjs verify-review docs/engineering/reviews/FRZ-07-cross-review.md" |
| TR-000172 | 2026-12-03T04:43:56.707Z | FIX-M-I6-B | parser | pass | pnpm --filter @platform/parser run test |
<!-- eng:auto:end -->
