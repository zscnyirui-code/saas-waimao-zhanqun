# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 61 |
| 就绪 | 19 |
| 进行中 | 1 |
| 外部阻塞 | 8 |
| 已通过 | 18 |
| 已完成 | 66 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000255 | 2026-12-03T07:35:55.461Z | manual | ENG-18 | ENG-18 跨分支领取锁通过（TR-000180），登记 XR-ENG-18 |
| CP-000254 | 2026-12-03T07:13:05.469Z | manual |  | ENG-16 测试服务器自动部署核对通过（TR-000179），登记 XR-ENG-16 |
| CP-000253 | 2026-12-03T07:03:09.736Z | manual |  | FIX-M-J3、FIX-M-J4 通过（含 main 版评审余项）；登记 XR-FIX-M-J3/M-J4、FU-M-J4-BOOT |
| CP-000252 | 2026-12-03T04:44:38.795Z | manual |  | FIX-M-I6-B 通过：保留地址段、多语言文件与嗅探、脱敏误遮与截断残留、告警零宽全角、Webhook 仅 https 与拦截审计（无真实网络与对象存储验证） |
| CP-000251 | 2026-12-03T03:23:24.946Z | manual |  | FIX-M-I6 通过：脱敏、出站与上传安全判定接入真实路径（无真实网络与对象存储验证） |
| CP-000250 | 2026-12-03T02:08:51.693Z | manual |  | FIX-M-J5 通过：M-J5 租户编排按租户与动作核对、删除复核、逐步提交、墓碑与租约（PGlite，未在真库验证） |
| CP-000249 | 2026-12-03T01:07:50.575Z | manual |  | review(XR-M-I6): M-I6 交叉评审 CHANGES_REQUESTED，退回 M-I6，登记 FIX-M-I6 |
| CP-000248 | 2026-12-03T00:53:21.687Z | manual |  | review(XR-M-J5): M-J5 交叉评审 CHANGES_REQUESTED，退回 M-J5，登记 FIX-M-J5 |
| CP-000247 | 2026-12-03T00:38:38.591Z | manual |  | review(XR-M-J4): M-J4 交叉评审 CHANGES_REQUESTED，退回 M-J4，登记 FIX-M-J4 |
| CP-000246 | 2026-12-03T00:21:26.347Z | manual |  | review(XR-M-J3): M-J3 交叉评审 CHANGES_REQUESTED，退回 M-J3，登记 FIX-M-J3 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000184 | 2026-12-03T07:55:34.626Z | FIX-M-J5-D | fix-m-j5-bd-after-revert | pass | for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/adapters --filter @platform/oss-governance --filter @platform/perf-and-chaos --filter @platform/tenancy --filter @platform/orchestration --filter @platform/renderer --filter @platform/db run test && pnpm -r --workspace-concurrency=4 run typecheck && pnpm lint && pnpm gate:secrets && pnpm test:gates |
| TR-000183 | 2026-12-03T07:52:28.203Z | FU-M-J4-BOOT | fu-m-j4-boot | pass | node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-m-j4-boot-tests.json && pnpm --filter @platform/admin --filter @platform/www --filter @platform/ops run test && pnpm --filter @platform/admin --filter @platform/www --filter @platform/ops exec tsc --noEmit -p . |
| TR-000182 | 2026-12-03T07:52:19.900Z | FIX-M-J5-D | fix-m-j5-d-retention | pass | for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/adapters --filter @platform/oss-governance --filter @platform/perf-and-chaos --filter @platform/tenancy --filter @platform/orchestration --filter @platform/renderer run test && pnpm lint && pnpm gate:secrets |
| TR-000181 | 2026-12-03T07:51:21.935Z | FIX-M-J5-B | fix-m-j5-b-export | pass | for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/adapters --filter @platform/oss-governance --filter @platform/perf-and-chaos --filter @platform/tenancy --filter @platform/orchestration --filter @platform/renderer --filter @platform/launch-readiness run test && pnpm -r --workspace-concurrency=4 run typecheck && pnpm lint && pnpm gate:secrets && pnpm test:gates |
| TR-000180 | 2026-12-03T07:35:48.715Z | ENG-18 | eng18-remote-claims | pass | node --test tools/eng/tests/eng18-remote-claims.test.mjs |
| TR-000179 | 2026-12-03T07:12:39.142Z | ENG-16 | deploy-run | pass | node infra/deploy/check-deploy-run.mjs |
| TR-000178 | 2026-12-03T07:02:42.589Z | FIX-M-J4 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-prereview-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-honesty-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j4-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-migration-auditor-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-local-server-tests.json && pnpm --filter @platform/migration-auditor run test && pnpm --filter @platform/local-server run test" |
| TR-000177 | 2026-12-03T07:02:36.531Z | FIX-M-J3 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j3-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j3-remaining-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j3-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-launch-readiness-tests.json && pnpm --filter @platform/launch-readiness run test && pnpm --filter @platform/guards run test" |
| TR-000176 | 2026-12-03T06:56:54.319Z | ENG-10 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-eng10-tests.json && node --test tools/eng/tests/fix-eng10-token-drift.test.mjs && node tools/eng/cli.mjs figma show" |
| TR-000175 | 2026-12-03T06:56:50.547Z | FIX-ENG-10 | unit | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-eng10-tests.json && node --test tools/eng/tests/fix-eng10-token-drift.test.mjs" |
<!-- eng:auto:end -->
