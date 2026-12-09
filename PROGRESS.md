# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 65 |
| 就绪 | 32 |
| 进行中 | 2 |
| 外部阻塞 | 18 |
| 已通过 | 20 |
| 已完成 | 101 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000318 | 2026-12-09T08:00:21.772Z | manual |  | FIX-FRZ-06-AMT-B 合并 main@b532c12 重锁并通过（TR-000243） |
| CP-000317 | 2026-12-09T08:00:14.419Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000316 | 2026-12-09T00:23:04.021Z | manual |  | ADM-UI 合并 main@96f1639 重放通过（TR-000242） |
| CP-000314 | 2026-12-08T23:34:30.813Z | manual |  | XR-FIX-M-I6-E 合并 main@a4cf0c3 重放通过（TR-000240） |
| CP-000308 | 2026-12-08T23:20:48.339Z | manual |  | FU-ENG-17-DOCS 合并 main@a89c9ea 重放通过（TR-000239） |
| CP-000307 | 2026-12-08T23:10:00.971Z | manual |  | FIX-ENG-18 合并 main@83e0b21 重放通过（TR-000237） |
| CP-000306 | 2026-12-08T23:09:27.138Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000305 | 2026-12-08T22:58:02.211Z | manual |  | XR-FU-M-J4-BOOT 完成与 FIX-M-J4-BOOT-B 通过（合并 main@153795d 重放，TR-000235..236） |
| CP-000304 | 2026-12-08T22:56:38.562Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000303 | 2026-12-08T22:56:18.070Z | manual |  | XR-FU-M-J4-BOOT 完成（CHANGES_REQUESTED，登记 FIX-M-J4-BOOT-B） |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000243 | 2026-12-09T08:00:21.171Z | FIX-FRZ-06-AMT-B | fix-frz-06-amt-b | pass | sh -c "pnpm --filter @platform/migration-auditor exec vitest run && pnpm --filter @platform/launch-readiness run typecheck && pnpm --filter @platform/launch-readiness exec vitest run && pnpm --filter @platform/adapters exec vitest run && pnpm --filter @platform/trade-payments exec vitest run" |
| TR-000242 | 2026-12-09T00:23:03.372Z | ADM-UI | adm-ui | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/ADM-UI.json && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/admin exec vitest run" |
| TR-000241 | 2026-12-09T00:22:29.695Z | ADM-UI | adm-ui | fail | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/ADM-UI.json && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/admin exec vitest run" |
| TR-000240 | 2026-12-08T23:34:28.389Z | XR-FIX-M-I6-E | xr-fix-m-i6-e | pass | node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-I6-E-cross-review.md |
| TR-000239 | 2026-12-08T23:20:46.325Z | FU-ENG-17-DOCS | fu-eng-17-docs | pass | sh -c "node tools/eng/cli.mjs verify && node tools/accept/check-links.mjs && node --test tools/eng/tests/github-*.test.mjs" |
| TR-000238 | 2026-12-08T23:20:28.028Z | FU-ENG-17-DOCS | fu-eng-17-docs | fail | sh -c "node tools/eng/cli.mjs verify && node tools/accept/check-links.mjs && node --test tools/eng/tests/github-policy.test.mjs" |
| TR-000237 | 2026-12-08T23:09:41.382Z | FIX-ENG-18 | fix-eng-18 | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/FIX-ENG-18.json && node --test tools/eng/tests/fix-eng-18.test.mjs tools/eng/tests/claims.test.mjs" |
| TR-000236 | 2026-12-08T22:57:27.912Z | FIX-M-J4-BOOT-B | fix-m-j4-boot-b | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-boot-b-tests.json && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/www exec vitest run && pnpm --filter @platform/ops exec vitest run && pnpm --filter @platform/launch-readiness exec vitest run" |
| TR-000235 | 2026-12-08T22:56:01.968Z | XR-FU-M-J4-BOOT | xr-fu-m-j4-boot | pass | node tools/eng/collab.mjs verify-review docs/engineering/reviews/FU-M-J4-BOOT-cross-review.md |
| TR-000234 | 2026-12-08T22:41:08.005Z | XR-FIX-M-J5-D | xr-fix-m-j5-d | pass | node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J5-D-cross-review.md |
<!-- eng:auto:end -->
