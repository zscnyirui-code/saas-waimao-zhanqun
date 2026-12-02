# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 61 |
| 就绪 | 9 |
| 外部阻塞 | 2 |
| 已通过 | 7 |
| 已完成 | 61 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 128。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000233 | 2026-12-02T07:32:31.793Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000232 | 2026-12-02T07:24:45.695Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000231 | 2026-12-02T07:12:19.678Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000230 | 2026-12-02T07:08:45.400Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000229 | 2026-12-01T22:15:09.972Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000228 | 2026-12-01T22:14:00.497Z | manual |  | feat(M-J5,M-I6): 替换九大系统真实官方镜像摘要；落地 J5 三表与 I6 演练账本真库、信封加密与 SSRF 防护并通过全仓 78/78 验收 |
| CP-000227 | 2026-12-01T22:10:11.016Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000226 | 2026-12-01T21:54:39.158Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000225 | 2026-12-01T21:51:52.681Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000224 | 2026-12-01T21:47:53.084Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000150 | 2026-12-02T07:34:31.575Z | M-J4 | migration-auditor | pass | pnpm --filter @platform/migration-auditor run test |
| TR-000149 | 2026-12-02T07:20:18.774Z | ENG-05 | drill-stack | pass | node tools/accept/drill-stack.mjs --crash |
| TR-000148 | 2026-12-02T07:17:53.401Z | M-J3 | launch-readiness | pass | pnpm --filter @platform/launch-readiness run test |
| TR-000147 | 2026-12-01T22:08:03.053Z | M-I6 | growth-ops | pass | pnpm --filter @platform/growth-ops run test |
| TR-000146 | 2026-12-01T22:03:45.738Z | M-J5 | oss-governance | pass | pnpm --filter @platform/oss-governance run test |
| TR-000145 | 2026-12-01T20:58:25.167Z | FRZ-06 | adapters | pass | pnpm --filter @platform/adapters run test |
| TR-000144 | 2026-12-01T20:53:51.229Z | FRZ-06 | adapters | pass | pnpm --filter @platform/adapters run test |
| TR-000143 | 2026-12-01T20:41:10.953Z | XR-FRZ-04 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-frz04-tests.json && pnpm --filter @platform/db run test && node tools/eng/collab.mjs verify-review docs/engineering/reviews/FRZ-04-cross-review.md" |
| TR-000142 | 2026-12-01T20:40:40.332Z | XR-ENG-15 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng15-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng15-trust-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng15-paths-tests.json && node --test tools/eng/tests/eng15-*.test.mjs && node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-15-cross-review.md" |
| TR-000141 | 2026-12-01T20:40:39.573Z | XR-ENG-13 | review | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng13-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng13-safety2-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng13-safety3-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng13-fleet-tests.json && node --test tools/eng/tests/eng13-*.test.mjs && node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-13-cross-review.md" |
<!-- eng:auto:end -->
