# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 63 |
| 就绪 | 29 |
| 进行中 | 2 |
| 外部阻塞 | 15 |
| 已通过 | 18 |
| 已完成 | 86 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000300 | 2026-12-03T13:14:48.912Z | manual |  | FIX-M-I6-CI-B passed（TR-000223，PR #70），登记 XR |
| CP-000297 | 2026-12-03T12:36:39.252Z | manual |  | FIX-M-I6-F passed（TR-000221，PR #65），登记 XR-FIX-M-I6-F |
| CP-000289 | 2026-12-03T11:35:53.896Z | manual |  | XR-FIX-M-I6-E APPROVED（TR-000219），FIX-M-I6-E 完成，余项补进 FIX-M-I6-F |
| CP-000275 | 2026-12-03T10:58:34.419Z | manual |  | XR-FIX-M-J3 评审完成：CHANGES_REQUESTED，FIX-M-J3 重开，登记 FIX-M-J3-B |
| CP-000274 | 2026-12-03T10:52:03.108Z | manual |  | XR-FIX-FRZ-09 APPROVED（TR-000217），FIX-FRZ-09 完成 |
| CP-000273 | 2026-12-03T10:32:41.218Z | manual |  | 合并 main 后重新登记 FIX-M-J5-F（TR-000215）；FIX-M-I6-E 通过（TR-000216），登记 XR-FIX-M-J5-F、XR-FIX-M-I6-E、FIX-M-I6-F |
| CP-000272 | 2026-12-03T10:07:14.049Z | manual |  | DSN-SEO、DSN-BLK3 设计稿通过（TR-000208、TR-000209）；C7-08 两级脚本预算；FIX-FRZ-09 通过（TR-000210..TR-000212），待 XR-FIX-FRZ-09 |
| CP-000271 | 2026-12-03T09:50:58.102Z | manual |  | XR-FIX-M-I6 评审完成：CHANGES_REQUESTED，FIX-M-I6 重开，登记 FIX-M-I6-E |
| CP-000270 | 2026-12-03T09:33:49.644Z | manual |  | 合并最新 main 后重新登记：FIX-M-J5-B（TR-000204）、FIX-M-J5-D（TR-000205）、FU-M-J4-BOOT（TR-000206）通过；FIX-M-J5-E 拆出另开 PR |
| CP-000269 | 2026-12-03T09:16:09.668Z | manual |  | FU-FRZ-09-A 通过：验证码表与会话表上限、CLI 拒符号链接；登记 XR-FU-FRZ-09-A |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000223 | 2026-12-03T13:14:31.784Z | FIX-M-I6-CI-B | fix-m-i6-ci-b-r2 | pass | sh -c "cd packages/growth-ops && npx vitest run && cd ../.. && pnpm --filter @platform/growth-ops run typecheck && pnpm gate:license && for f in FIX-M-I6-CI-B FIX-M-I6-CI-B-round2; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f.json \|\| exit 1; done" |
| TR-000222 | 2026-12-03T13:00:13.362Z | FIX-M-I6-CI-B | fix-m-i6-ci-b | pass | sh -c "cd packages/growth-ops && npx vitest run && cd ../.. && pnpm --filter @platform/growth-ops run typecheck && node tools/eng/collab.mjs verify-tests .eng/test-locks/FIX-M-I6-CI-B.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/FIX-M-I6-F-round3.json" |
| TR-000221 | 2026-12-03T12:28:57.897Z | FIX-M-I6-F | fix-m-i6-f-r3 | pass | sh -c "cd packages/growth-ops && npx vitest run && cd ../.. && node tools/eng/collab.mjs verify-tests .eng/test-locks/FIX-M-I6-F-round2.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/FIX-M-I6-F-round3.json" |
| TR-000220 | 2026-12-03T12:07:30.061Z | FIX-M-I6-F | fix-m-i6-f | pass | sh -c "pnpm --filter @platform/growth-ops run test && pnpm --filter @platform/launch-readiness run test" |
| TR-000219 | 2026-12-03T11:35:39.104Z | XR-FIX-M-I6-E | xr-fix-m-i6-e | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-I6-E-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-e-tests.json >/dev/null && pnpm --filter @platform/growth-ops run test" |
| TR-000218 | 2026-12-03T10:58:20.948Z | XR-FIX-M-J3 | xr-fix-m-j3-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J3-cross-review.md && for f in .eng/test-locks/locks-m-j3-tests.json .eng/test-locks/locks-fix-m-j3-tests.json .eng/test-locks/locks-fix-m-j3-remaining-tests.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && pnpm --filter @platform/launch-readiness --filter @platform/guards exec vitest run" |
| TR-000217 | 2026-12-03T10:52:01.926Z | XR-FIX-FRZ-09 | xr-fix-frz-09-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-FRZ-09-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-frz09-tests.json >/dev/null && pnpm --filter ./apps/admin run test" |
| TR-000216 | 2026-12-03T10:32:22.245Z | FIX-M-I6-E | fix-m-i6-e | pass | sh -c "for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/growth-ops --filter @platform/api-server --filter @platform/launch-readiness --filter @platform/marketing-funnel --filter @platform/orchestration --filter @platform/rpc-client --filter @platform/transactional-docs --filter @platform/webhooks-and-channels --filter ./apps/storefront-worker run test && pnpm -r --workspace-concurrency=4 run typecheck && pnpm lint && pnpm gate:secrets" |
| TR-000215 | 2026-12-03T10:31:20.415Z | FIX-M-J5-F | fix-m-j5-f | pass | sh -c "for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/oss-governance --filter @platform/adapters --filter @platform/tenancy run test && pnpm -r --workspace-concurrency=4 run typecheck && pnpm lint && pnpm gate:secrets" |
| TR-000214 | 2026-12-03T10:29:23.843Z | FIX-M-I6-E | fix-m-i6-e | fail | sh -c "for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/growth-ops --filter @platform/api-server --filter @platform/launch-readiness --filter @platform/marketing-funnel --filter @platform/orchestration --filter @platform/rpc-client --filter @platform/transactional-docs --filter @platform/webhooks-and-channels --filter storefront-worker... run test && pnpm -r --workspace-concurrency=4 run typecheck && pnpm lint && pnpm gate:secrets" |
<!-- eng:auto:end -->
