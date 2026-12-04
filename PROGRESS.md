# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 63 |
| 就绪 | 36 |
| 进行中 | 2 |
| 外部阻塞 | 15 |
| 已通过 | 22 |
| 已完成 | 84 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000287 | 2026-12-04T06:37:52.234Z | manual |  | 合并 main 后重新登记 FIX-M-J3-B（TR-000222），登记 XR-FIX-M-J3-B、FIX-M-J3-C |
| CP-000286 | 2026-12-03T11:14:25.255Z | manual |  | C3-PUCK-C 通过（合并上游后重放） |
| CP-000285 | 2026-12-03T11:14:09.471Z | manual |  | C3-PUCK-B 通过（合并上游后重放） |
| CP-000284 | 2026-12-03T11:13:44.948Z | manual |  | C3-PUCK 通过（合并上游后重放） |
| CP-000275 | 2026-12-03T10:58:34.419Z | manual |  | XR-FIX-M-J3 评审完成：CHANGES_REQUESTED，FIX-M-J3 重开，登记 FIX-M-J3-B |
| CP-000274 | 2026-12-03T10:52:03.108Z | manual |  | XR-FIX-FRZ-09 APPROVED（TR-000217），FIX-FRZ-09 完成 |
| CP-000273 | 2026-12-03T10:32:41.218Z | manual |  | 合并 main 后重新登记 FIX-M-J5-F（TR-000215）；FIX-M-I6-E 通过（TR-000216），登记 XR-FIX-M-J5-F、XR-FIX-M-I6-E、FIX-M-I6-F |
| CP-000272 | 2026-12-03T10:07:14.049Z | manual |  | DSN-SEO、DSN-BLK3 设计稿通过（TR-000208、TR-000209）；C7-08 两级脚本预算；FIX-FRZ-09 通过（TR-000210..TR-000212），待 XR-FIX-FRZ-09 |
| CP-000271 | 2026-12-03T09:50:58.102Z | manual |  | XR-FIX-M-I6 评审完成：CHANGES_REQUESTED，FIX-M-I6 重开，登记 FIX-M-I6-E |
| CP-000270 | 2026-12-03T09:33:49.644Z | manual |  | 合并最新 main 后重新登记：FIX-M-J5-B（TR-000204）、FIX-M-J5-D（TR-000205）、FU-M-J4-BOOT（TR-000206）通过；FIX-M-J5-E 拆出另开 PR |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000224 | 2026-12-04T07:07:51.069Z | FU-SITESPEC-PATCH-SIZE | fu-sitespec-patch-size | pass | sh -c "for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/editor-engine --filter @platform/guards --filter @platform/local-server --filter @platform/marketing-funnel --filter @platform/orchestration --filter @platform/site-engine --filter @platform/sitespec --filter @platform/admin --filter @platform/renderer  run test && pnpm -r --workspace-concurrency=4 run typecheck && pnpm lint && pnpm gate:secrets" |
| TR-000223 | 2026-12-04T06:50:14.333Z | FU-SITESPEC-PATCH-SIZE | fu-sitespec-patch-size | pass | sh -c "for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/editor-engine --filter @platform/guards --filter @platform/local-server --filter @platform/marketing-funnel --filter @platform/orchestration --filter @platform/site-engine --filter @platform/sitespec --filter @platform/admin --filter @platform/renderer  run test && pnpm -r --workspace-concurrency=4 run typecheck && pnpm lint && pnpm gate:secrets" |
| TR-000222 | 2026-12-04T06:36:56.264Z | FIX-M-J3-B | fix-m-j3-b | pass | pnpm --filter @platform/guards --filter @platform/launch-readiness --filter @platform/ai-gateway --filter @platform/crm-inquiries --filter @platform/webhooks-and-channels --filter ./apps/parser run test |
| TR-000221 | 2026-12-03T11:14:24.058Z | C3-PUCK-C | c3-puck-c | pass | sh -c "for f in locks-c3-puck-c-tests locks-c3-puck-c-hardening-tests locks-c3-puck-b-tests locks-c3-puck-b-facts-tests locks-c3-puck-tests locks-c3-puck-hardening-tests; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f.json \|\| exit 1; done && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000220 | 2026-12-03T11:14:08.467Z | C3-PUCK-B | c3-puck-b | pass | sh -c "for f in locks-c3-puck-b-tests locks-c3-puck-b-facts-tests locks-c3-puck-tests locks-c3-puck-hardening-tests; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f.json \|\| exit 1; done && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000219 | 2026-12-03T11:13:43.940Z | C3-PUCK | c3-puck | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-hardening-tests.json && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000218 | 2026-12-03T10:58:20.948Z | XR-FIX-M-J3 | xr-fix-m-j3-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J3-cross-review.md && for f in .eng/test-locks/locks-m-j3-tests.json .eng/test-locks/locks-fix-m-j3-tests.json .eng/test-locks/locks-fix-m-j3-remaining-tests.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && pnpm --filter @platform/launch-readiness --filter @platform/guards exec vitest run" |
| TR-000217 | 2026-12-03T10:52:01.926Z | XR-FIX-FRZ-09 | xr-fix-frz-09-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-FRZ-09-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-frz09-tests.json >/dev/null && pnpm --filter ./apps/admin run test" |
| TR-000216 | 2026-12-03T10:32:22.245Z | FIX-M-I6-E | fix-m-i6-e | pass | sh -c "for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/growth-ops --filter @platform/api-server --filter @platform/launch-readiness --filter @platform/marketing-funnel --filter @platform/orchestration --filter @platform/rpc-client --filter @platform/transactional-docs --filter @platform/webhooks-and-channels --filter ./apps/storefront-worker run test && pnpm -r --workspace-concurrency=4 run typecheck && pnpm lint && pnpm gate:secrets" |
| TR-000215 | 2026-12-03T10:31:20.415Z | FIX-M-J5-F | fix-m-j5-f | pass | sh -c "for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| { echo BAD $f; exit 1; }; done && pnpm --filter @platform/oss-governance --filter @platform/adapters --filter @platform/tenancy run test && pnpm -r --workspace-concurrency=4 run typecheck && pnpm lint && pnpm gate:secrets" |
<!-- eng:auto:end -->
