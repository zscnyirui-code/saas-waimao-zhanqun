# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 64 |
| 就绪 | 29 |
| 进行中 | 2 |
| 外部阻塞 | 16 |
| 已通过 | 17 |
| 已完成 | 85 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000275 | 2026-12-03T10:58:34.419Z | manual |  | XR-FIX-M-J3 评审完成：CHANGES_REQUESTED，FIX-M-J3 重开，登记 FIX-M-J3-B |
| CP-000274 | 2026-12-03T10:52:03.108Z | manual |  | XR-FIX-FRZ-09 APPROVED（TR-000217），FIX-FRZ-09 完成 |
| CP-000273 | 2026-12-03T10:32:41.218Z | manual |  | 合并 main 后重新登记 FIX-M-J5-F（TR-000215）；FIX-M-I6-E 通过（TR-000216），登记 XR-FIX-M-J5-F、XR-FIX-M-I6-E、FIX-M-I6-F |
| CP-000272 | 2026-12-03T10:07:14.049Z | manual |  | DSN-SEO、DSN-BLK3 设计稿通过（TR-000208、TR-000209）；C7-08 两级脚本预算；FIX-FRZ-09 通过（TR-000210..TR-000212），待 XR-FIX-FRZ-09 |
| CP-000271 | 2026-12-03T09:50:58.102Z | manual |  | XR-FIX-M-I6 评审完成：CHANGES_REQUESTED，FIX-M-I6 重开，登记 FIX-M-I6-E |
| CP-000270 | 2026-12-03T09:33:49.644Z | manual |  | 合并最新 main 后重新登记：FIX-M-J5-B（TR-000204）、FIX-M-J5-D（TR-000205）、FU-M-J4-BOOT（TR-000206）通过；FIX-M-J5-E 拆出另开 PR |
| CP-000269 | 2026-12-03T09:16:09.668Z | manual |  | FU-FRZ-09-A 通过：验证码表与会话表上限、CLI 拒符号链接；登记 XR-FU-FRZ-09-A |
| CP-000268 | 2026-12-03T09:15:51.224Z | manual |  | XR-ENG-16 要求修改（高2 中2）、XR-C1-VAR 通过；登记 FIX-ENG-16 |
| CP-000267 | 2026-12-03T09:15:33.878Z | manual |  | XR-ENG-19（高2 中2）、XR-ENG-18（中1）交叉评审均要求修改；登记 FIX-ENG-19、FIX-ENG-18、B-018 |
| CP-000266 | 2026-12-03T09:15:02.537Z | manual |  | XR-FIX-FRZ-06、XR-FIX-M-J5 要求修改，XR-FRZ-09 通过；登记 FIX-FRZ-06-B、FIX-M-J5-F、FU-FRZ-09-A、B-017（在最新 main 上重放） |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000220 | 2026-12-03T11:57:25.182Z | XR-FIX-M-J5-D | xr-fix-m-j5-d | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J5-D-cross-review.md && for f in .eng/test-locks/locks-fix-m-j5-d*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && pnpm --filter @platform/adapters --filter @platform/oss-governance run test" |
| TR-000219 | 2026-12-03T11:56:21.288Z | XR-FIX-M-J5-B | xr-fix-m-j5-b-d | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J5-B-cross-review.md && node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J5-D-cross-review.md && for f in .eng/test-locks/locks-fix-m-j5-b*.json .eng/test-locks/locks-fix-m-j5-d*.json .eng/test-locks/locks-adapters-tests.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && pnpm --filter @platform/adapters --filter @platform/oss-governance --filter @platform/perf-and-chaos run test" |
| TR-000218 | 2026-12-03T10:58:20.948Z | XR-FIX-M-J3 | xr-fix-m-j3-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J3-cross-review.md && for f in .eng/test-locks/locks-m-j3-tests.json .eng/test-locks/locks-fix-m-j3-tests.json .eng/test-locks/locks-fix-m-j3-remaining-tests.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && pnpm --filter @platform/launch-readiness --filter @platform/guards exec vitest run" |
| TR-000217 | 2026-12-03T10:52:01.926Z | XR-FIX-FRZ-09 | xr-fix-frz-09-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-FRZ-09-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-frz09-tests.json >/dev/null && pnpm --filter ./apps/admin run test" |
| TR-000216 | 2026-12-03T10:32:22.245Z | FIX-M-I6-E | fix-m-i6-e | pass | sh -c "for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/growth-ops --filter @platform/api-server --filter @platform/launch-readiness --filter @platform/marketing-funnel --filter @platform/orchestration --filter @platform/rpc-client --filter @platform/transactional-docs --filter @platform/webhooks-and-channels --filter ./apps/storefront-worker run test && pnpm -r --workspace-concurrency=4 run typecheck && pnpm lint && pnpm gate:secrets" |
| TR-000215 | 2026-12-03T10:31:20.415Z | FIX-M-J5-F | fix-m-j5-f | pass | sh -c "for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/oss-governance --filter @platform/adapters --filter @platform/tenancy run test && pnpm -r --workspace-concurrency=4 run typecheck && pnpm lint && pnpm gate:secrets" |
| TR-000214 | 2026-12-03T10:29:23.843Z | FIX-M-I6-E | fix-m-i6-e | fail | sh -c "for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/growth-ops --filter @platform/api-server --filter @platform/launch-readiness --filter @platform/marketing-funnel --filter @platform/orchestration --filter @platform/rpc-client --filter @platform/transactional-docs --filter @platform/webhooks-and-channels --filter storefront-worker... run test && pnpm -r --workspace-concurrency=4 run typecheck && pnpm lint && pnpm gate:secrets" |
| TR-000213 | 2026-12-03T10:29:09.482Z | FIX-M-J5-F | fix-m-j5-f | fail | sh -c "for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/oss-governance --filter @platform/adapters --filter @platform/tenancy run test && pnpm -r --workspace-concurrency=4 run typecheck && pnpm lint && pnpm gate:secrets" |
| TR-000212 | 2026-12-03T10:07:12.930Z | FIX-FRZ-09 | next-start-smoke | pass |  |
| TR-000211 | 2026-12-03T10:07:12.807Z | FIX-FRZ-09 | admin-typecheck | pass | pnpm --filter @platform/admin run typecheck |
<!-- eng:auto:end -->
