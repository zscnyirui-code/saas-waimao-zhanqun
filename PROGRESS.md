# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 65 |
| 就绪 | 33 |
| 进行中 | 2 |
| 外部阻塞 | 17 |
| 已通过 | 19 |
| 已完成 | 96 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000299 | 2026-12-08T22:41:14.265Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000298 | 2026-12-08T22:41:07.152Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000297 | 2026-12-08T22:19:42.942Z | manual |  | XR-FIX-M-J5-F 完成与 FIX-M-J5-G 通过（合并 main@39d6fba 重放，TR-000231..232） |
| CP-000296 | 2026-12-08T22:19:17.922Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000295 | 2026-12-08T22:19:03.248Z | manual |  | XR-FIX-M-J5-F 通过（合并 main@39d6fba 重放） |
| CP-000294 | 2026-12-08T22:06:55.141Z | manual |  | FU-FRZ-06-SEEDS + FU-EDITOR-PREVIEW-KEY + FU-HMAC-CTRL-CHARS 合并 main@ae5727d 重放通过（TR-000228..230） |
| CP-000293 | 2026-12-08T22:05:55.453Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000289 | 2026-12-08T16:19:47.628Z | manual |  | FIX-FRZ-06-B 合并 main@96a3723 后重放通过（TR-000227） |
| CP-000288 | 2026-12-07T11:16:11.744Z | manual |  | review: 完成 XR-FIX-FRZ-06-AMT、XR-FIX-M-I6-CI、XR-FIX-M-I6-B、XR-FIX-M-I6-DNS（4项APPROVED）与 XR-FIX-M-I6-C（CHANGES_REQUESTED，登记 FIX-M-I6-C-R2） |
| CP-000287 | 2026-12-07T11:08:34.460Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000234 | 2026-12-08T22:41:08.005Z | XR-FIX-M-J5-D | xr-fix-m-j5-d | pass | node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J5-D-cross-review.md |
| TR-000233 | 2026-12-08T22:41:05.415Z | XR-FIX-M-J5-B | xr-fix-m-j5-b | pass | node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J5-B-cross-review.md |
| TR-000232 | 2026-12-08T22:19:22.413Z | FIX-M-J5-G | fix-m-j5-g | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j5-g-round2-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j5-g-tests.json && pnpm --filter @platform/oss-governance exec vitest run" |
| TR-000231 | 2026-12-08T22:19:02.579Z | XR-FIX-M-J5-F | xr-fix-m-j5-f | pass | node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J5-F-cross-review.md |
| TR-000230 | 2026-12-08T22:06:34.420Z | FU-HMAC-CTRL-CHARS | fu-hmac-ctrl-chars | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-hmac-ctrl-chars-tests.json && pnpm --filter @platform/adapters exec vitest run && pnpm --filter @platform/perf-and-chaos exec vitest run && pnpm --filter @platform/editor-engine exec vitest run" |
| TR-000229 | 2026-12-08T22:06:14.244Z | FU-EDITOR-PREVIEW-KEY | fu-editor-preview-key | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-editor-preview-key-tests.json && pnpm --filter @platform/editor-engine exec vitest run && PLATFORM_DB_ONLY_RANGE=0001-0006 pnpm --filter @platform/local-server exec vitest run" |
| TR-000228 | 2026-12-08T22:06:11.745Z | FU-FRZ-06-SEEDS | fu-frz06-seeds | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-frz-06-seeds-tests.json && for p in adapters trade-payments site-engine webhooks-and-channels storage-and-media orchestration storefront-worker launch-readiness; do pnpm --filter @platform/$p exec vitest run \|\| exit 1; done && PLATFORM_DB_ONLY_RANGE=0001-0006 pnpm --filter @platform/local-server exec vitest run && pnpm gate:secrets" |
| TR-000227 | 2026-12-08T16:18:59.216Z | FIX-FRZ-06-B | fix-frz06b | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-frz-06-b-tests.json && pnpm --filter @platform/adapters exec vitest run && PLATFORM_DB_ONLY_RANGE=0001-0006 pnpm --filter @platform/local-server exec vitest run && pnpm --filter @platform/orchestration exec vitest run && pnpm --filter @platform/storefront-worker exec vitest run && pnpm --filter @platform/trade-payments exec vitest run" |
| TR-000226 | 2026-12-07T11:07:17.820Z | XR-FIX-M-I6-C | xr-fix-m-i6-c-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-I6-C-cross-review.md && for f in .eng/test-locks/locks-fix-m-i6-c*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && pnpm --filter @platform/storage-and-media test" |
| TR-000225 | 2026-12-07T11:07:14.741Z | XR-FIX-M-I6-DNS | xr-fix-m-i6-dns-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-I6-DNS-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-dns-tests.json >/dev/null && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-pkg32-tests.json >/dev/null && pnpm --filter @platform/crm-inquiries test" |
<!-- eng:auto:end -->
