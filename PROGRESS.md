# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 64 |
| 就绪 | 31 |
| 进行中 | 2 |
| 外部阻塞 | 16 |
| 已通过 | 16 |
| 已完成 | 93 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000288 | 2026-12-07T11:16:11.744Z | manual |  | review: 完成 XR-FIX-FRZ-06-AMT、XR-FIX-M-I6-CI、XR-FIX-M-I6-B、XR-FIX-M-I6-DNS（4项APPROVED）与 XR-FIX-M-I6-C（CHANGES_REQUESTED，登记 FIX-M-I6-C-R2） |
| CP-000287 | 2026-12-07T11:08:34.460Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000286 | 2026-12-03T11:14:25.255Z | manual |  | C3-PUCK-C 通过（合并上游后重放） |
| CP-000285 | 2026-12-03T11:14:09.471Z | manual |  | C3-PUCK-B 通过（合并上游后重放） |
| CP-000284 | 2026-12-03T11:13:44.948Z | manual |  | C3-PUCK 通过（合并上游后重放） |
| CP-000275 | 2026-12-03T10:58:34.419Z | manual |  | XR-FIX-M-J3 评审完成：CHANGES_REQUESTED，FIX-M-J3 重开，登记 FIX-M-J3-B |
| CP-000274 | 2026-12-03T10:52:03.108Z | manual |  | XR-FIX-FRZ-09 APPROVED（TR-000217），FIX-FRZ-09 完成 |
| CP-000273 | 2026-12-03T10:32:41.218Z | manual |  | 合并 main 后重新登记 FIX-M-J5-F（TR-000215）；FIX-M-I6-E 通过（TR-000216），登记 XR-FIX-M-J5-F、XR-FIX-M-I6-E、FIX-M-I6-F |
| CP-000272 | 2026-12-03T10:07:14.049Z | manual |  | DSN-SEO、DSN-BLK3 设计稿通过（TR-000208、TR-000209）；C7-08 两级脚本预算；FIX-FRZ-09 通过（TR-000210..TR-000212），待 XR-FIX-FRZ-09 |
| CP-000271 | 2026-12-03T09:50:58.102Z | manual |  | XR-FIX-M-I6 评审完成：CHANGES_REQUESTED，FIX-M-I6 重开，登记 FIX-M-I6-E |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000227 | 2026-12-08T16:18:59.216Z | FIX-FRZ-06-B | fix-frz06b | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-frz-06-b-tests.json && pnpm --filter @platform/adapters exec vitest run && PLATFORM_DB_ONLY_RANGE=0001-0006 pnpm --filter @platform/local-server exec vitest run && pnpm --filter @platform/orchestration exec vitest run && pnpm --filter @platform/storefront-worker exec vitest run && pnpm --filter @platform/trade-payments exec vitest run" |
| TR-000226 | 2026-12-07T11:07:17.820Z | XR-FIX-M-I6-C | xr-fix-m-i6-c-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-I6-C-cross-review.md && for f in .eng/test-locks/locks-fix-m-i6-c*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && pnpm --filter @platform/storage-and-media test" |
| TR-000225 | 2026-12-07T11:07:14.741Z | XR-FIX-M-I6-DNS | xr-fix-m-i6-dns-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-I6-DNS-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-dns-tests.json >/dev/null && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-pkg32-tests.json >/dev/null && pnpm --filter @platform/crm-inquiries test" |
| TR-000224 | 2026-12-07T11:07:11.024Z | XR-FIX-M-I6-B | xr-fix-m-i6-b-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-I6-B-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-b-tests.json >/dev/null && pnpm --filter @platform/core test" |
| TR-000223 | 2026-12-07T11:07:05.169Z | XR-FIX-M-I6-CI | xr-fix-m-i6-ci-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-I6-CI-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-ci-tests.json >/dev/null && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-ci-gcm-tests.json >/dev/null && node tools/accept/run.mjs --only check:workflows" |
| TR-000222 | 2026-12-07T11:05:24.204Z | XR-FIX-FRZ-06-AMT | xr-fix-frz-06-amt-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-FRZ-06-AMT-cross-review.md && for f in .eng/test-locks/locks-fix-frz06-amt*.json .eng/test-locks/locks-fix-frz06-round2-tests.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && pnpm --filter @platform/trade-payments --filter @platform/adapters test" |
| TR-000221 | 2026-12-03T11:14:24.058Z | C3-PUCK-C | c3-puck-c | pass | sh -c "for f in locks-c3-puck-c-tests locks-c3-puck-c-hardening-tests locks-c3-puck-b-tests locks-c3-puck-b-facts-tests locks-c3-puck-tests locks-c3-puck-hardening-tests; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f.json \|\| exit 1; done && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000220 | 2026-12-03T11:14:08.467Z | C3-PUCK-B | c3-puck-b | pass | sh -c "for f in locks-c3-puck-b-tests locks-c3-puck-b-facts-tests locks-c3-puck-tests locks-c3-puck-hardening-tests; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f.json \|\| exit 1; done && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000219 | 2026-12-03T11:13:43.940Z | C3-PUCK | c3-puck | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-hardening-tests.json && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000218 | 2026-12-03T10:58:20.948Z | XR-FIX-M-J3 | xr-fix-m-j3-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J3-cross-review.md && for f in .eng/test-locks/locks-m-j3-tests.json .eng/test-locks/locks-fix-m-j3-tests.json .eng/test-locks/locks-fix-m-j3-remaining-tests.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && pnpm --filter @platform/launch-readiness --filter @platform/guards exec vitest run" |
<!-- eng:auto:end -->
