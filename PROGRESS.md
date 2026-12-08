# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 65 |
| 就绪 | 33 |
| 进行中 | 2 |
| 外部阻塞 | 18 |
| 已通过 | 17 |
| 已完成 | 99 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000305 | 2026-12-08T22:58:02.211Z | manual |  | XR-FU-M-J4-BOOT 完成与 FIX-M-J4-BOOT-B 通过（合并 main@153795d 重放，TR-000235..236） |
| CP-000304 | 2026-12-08T22:56:38.562Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000303 | 2026-12-08T22:56:18.070Z | manual |  | XR-FU-M-J4-BOOT 完成（CHANGES_REQUESTED，登记 FIX-M-J4-BOOT-B） |
| CP-000302 | 2026-12-08T22:42:48.317Z | manual |  | XR-FIX-M-J5-B 与 XR-FIX-M-J5-D 合并 main@2a8e579 重放通过（TR-000233..234） |
| CP-000301 | 2026-12-08T22:41:45.240Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000300 | 2026-12-08T22:41:41.652Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000299 | 2026-12-08T22:41:14.265Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000298 | 2026-12-08T22:41:07.152Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000297 | 2026-12-08T22:19:42.942Z | manual |  | XR-FIX-M-J5-F 完成与 FIX-M-J5-G 通过（合并 main@39d6fba 重放，TR-000231..232） |
| CP-000296 | 2026-12-08T22:19:17.922Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000236 | 2026-12-08T22:57:27.912Z | FIX-M-J4-BOOT-B | fix-m-j4-boot-b | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-boot-b-tests.json && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/www exec vitest run && pnpm --filter @platform/ops exec vitest run && pnpm --filter @platform/launch-readiness exec vitest run" |
| TR-000235 | 2026-12-08T22:56:01.968Z | XR-FU-M-J4-BOOT | xr-fu-m-j4-boot | pass | node tools/eng/collab.mjs verify-review docs/engineering/reviews/FU-M-J4-BOOT-cross-review.md |
| TR-000234 | 2026-12-08T22:41:08.005Z | XR-FIX-M-J5-D | xr-fix-m-j5-d | pass | node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J5-D-cross-review.md |
| TR-000233 | 2026-12-08T22:41:05.415Z | XR-FIX-M-J5-B | xr-fix-m-j5-b | pass | node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J5-B-cross-review.md |
| TR-000232 | 2026-12-08T22:19:22.413Z | FIX-M-J5-G | fix-m-j5-g | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j5-g-round2-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j5-g-tests.json && pnpm --filter @platform/oss-governance exec vitest run" |
| TR-000231 | 2026-12-08T22:19:02.579Z | XR-FIX-M-J5-F | xr-fix-m-j5-f | pass | node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J5-F-cross-review.md |
| TR-000230 | 2026-12-08T22:06:34.420Z | FU-HMAC-CTRL-CHARS | fu-hmac-ctrl-chars | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-hmac-ctrl-chars-tests.json && pnpm --filter @platform/adapters exec vitest run && pnpm --filter @platform/perf-and-chaos exec vitest run && pnpm --filter @platform/editor-engine exec vitest run" |
| TR-000229 | 2026-12-08T22:06:14.244Z | FU-EDITOR-PREVIEW-KEY | fu-editor-preview-key | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-editor-preview-key-tests.json && pnpm --filter @platform/editor-engine exec vitest run && PLATFORM_DB_ONLY_RANGE=0001-0006 pnpm --filter @platform/local-server exec vitest run" |
| TR-000228 | 2026-12-08T22:06:11.745Z | FU-FRZ-06-SEEDS | fu-frz06-seeds | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-frz-06-seeds-tests.json && for p in adapters trade-payments site-engine webhooks-and-channels storage-and-media orchestration storefront-worker launch-readiness; do pnpm --filter @platform/$p exec vitest run \|\| exit 1; done && PLATFORM_DB_ONLY_RANGE=0001-0006 pnpm --filter @platform/local-server exec vitest run && pnpm gate:secrets" |
| TR-000227 | 2026-12-08T16:18:59.216Z | FIX-FRZ-06-B | fix-frz06b | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-frz-06-b-tests.json && pnpm --filter @platform/adapters exec vitest run && PLATFORM_DB_ONLY_RANGE=0001-0006 pnpm --filter @platform/local-server exec vitest run && pnpm --filter @platform/orchestration exec vitest run && pnpm --filter @platform/storefront-worker exec vitest run && pnpm --filter @platform/trade-payments exec vitest run" |
<!-- eng:auto:end -->
