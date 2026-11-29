# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 66 |
| 就绪 | 3 |
| 进行中 | 1 |
| 已中断 | 1 |
| 外部阻塞 | 1 |
| 已完成 | 53 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 116。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000190 | 2026-11-29T05:29:21.755Z | manual |  | ENG-12 已提交（e102da7）；保全 FRZ-04 半成品：core 常量、0007_core_mirror、生成器、测试作者补齐并锁定的测试与裁定修正中的测试 |
| CP-000189 | 2026-11-29T05:22:50.436Z | turn_end |  | 回合结束自动保存 |
| CP-000188 | 2026-11-29T05:17:04.478Z | turn_end |  | 回合结束自动保存 |
| CP-000187 | 2026-11-29T05:12:29.667Z | turn_end |  | 回合结束自动保存 |
| CP-000186 | 2026-11-29T00:21:51.397Z | turn_end |  | 回合结束自动保存 |
| CP-000185 | 2026-11-29T00:16:16.780Z | turn_end |  | 回合结束自动保存 |
| CP-000184 | 2026-11-28T21:04:46.189Z | turn_end |  | 回合结束自动保存 |
| CP-000183 | 2026-11-28T21:02:21.612Z | turn_end |  | 回合结束自动保存 |
| CP-000182 | 2026-11-28T20:51:06.252Z | turn_end |  | 回合结束自动保存 |
| CP-000181 | 2026-11-28T20:44:20.871Z | manual |  | 接手前保全 Gemini（额度耗尽）在 FRZ-04 的未提交成果：裁定并入规格文档、验收测试编写中 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000130 | 2026-11-29T05:27:53.287Z | ENG-12 | accept(跳过受 FRZ-04 半成品影响的 test:db、test:migration-auditor) | pass | pnpm accept --skip test:db,test:migration-auditor |
| TR-000129 | 2026-11-29T05:22:22.849Z | ENG-12 | eng12-file-activity-r2 | pass | node --test tools/eng/tests/eng12-file-activity.test.mjs |
| TR-000128 | 2026-11-29T00:18:28.364Z | ENG-12 | accept(跳过受 FRZ-04 半成品影响的 test:db、test:migration-auditor) | pass | pnpm accept --skip test:db,test:migration-auditor |
| TR-000127 | 2026-11-29T00:14:49.820Z | ENG-12 | accept(跳过受 FRZ-04 半成品影响的 test:db、test:migration-auditor、test:core) | fail | pnpm accept --skip test:db,test:migration-auditor,test:core |
| TR-000126 | 2026-11-28T21:03:34.714Z | ENG-12 | test:eng | pass | pnpm test:eng |
| TR-000125 | 2026-11-28T21:01:39.144Z | ENG-12 | eng12-file-activity | pass | node --test tools/eng/tests/eng12-file-activity.test.mjs |
| TR-000124 | 2026-11-28T20:04:38.285Z | FRZ-03 | accept | pass | pnpm accept |
| TR-000123 | 2026-11-28T20:01:21.512Z | FRZ-03 | db-real-pg18-full | pass | node /Users/shao/.gemini/antigravity/brain/75a6bf1e-44d6-41cc-b37e-2246eafc4019/scratch/run-ephemeral-pg18.mjs -- pnpm --filter @platform/db run test |
| TR-000122 | 2026-11-28T19:45:11.892Z | FRZ-03 | db-real-pg18-r6 | pass | sh -c "PLATFORM_DB_ONLY_RANGE=0001-0006 node /Users/shao/.gemini/antigravity/brain/75a6bf1e-44d6-41cc-b37e-2246eafc4019/scratch/run-ephemeral-pg18.mjs -- pnpm --filter @platform/db run test" |
| TR-000121 | 2026-11-28T19:44:32.575Z | FRZ-03 | db-bridge-r6 | pass | sh -c "PLATFORM_DB_ONLY_RANGE=0001-0006 TEST_DB=bridge pnpm --filter @platform/db run test" |
<!-- eng:auto:end -->
