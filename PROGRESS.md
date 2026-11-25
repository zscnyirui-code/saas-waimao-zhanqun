# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 76 |
| 就绪 | 5 |
| 进行中 | 2 |
| 待审查 | 1 |
| 已通过 | 2 |

需求覆盖：本轮 596 个功能点，已验证 0，已验收 0，覆盖率 0.0%。已实现待验证 0。

### 最近的检查点

还没有。

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000007 | 2026-11-25T18:39:34.524Z | FRZ-03 | db-pglite | pass | pnpm --filter @platform/db run test |
| TR-000006 | 2026-11-25T18:39:24.980Z | FRZ-03 | db-real-pg18 | pass | node tools/dev/with-db-env.mjs --real -- pnpm --filter @platform/db run test |
| TR-000005 | 2026-11-25T18:39:12.471Z | FRZ-03 | db-real-pg18 | pass | node tools/dev/with-db-env.mjs --real -- pnpm --filter @platform/db run test |
| TR-000004 | 2026-11-25T18:39:04.279Z | FRZ-03 | db-pglite | pass | pnpm --filter @platform/db run test |
| TR-000003 | 2026-11-25T18:39:01.276Z | FRZ-02 | spec-import | pass | sh -c "node tools/accept/check-links.mjs docs/spec && test \"$(ls docs/spec/modules \| wc -l \| tr -d \" \")\" = 60 && test \"$(ls docs/spec/lines \| wc -l \| tr -d \" \")\" = 19 && test \"$(ls docs/spec/later \| wc -l \| tr -d \" \")\" = 9 && cmp -s docs/spec/manifest.json claude/任务卡/manifest.json && echo \"60 个模块卡、19 张线卡、9 张以后再做的卡、manifest 与原件一致\"" |
| TR-000002 | 2026-11-25T18:39:00.965Z | FRZ-01 | toolchain | pass | sh -c "node_modules/.bin/tsc --version && node_modules/.bin/biome --version && node_modules/.bin/vitest --version && node_modules/.bin/turbo --version && pnpm --filter @platform/db run typecheck" |
| TR-000001 | 2026-11-25T18:38:18.076Z | FRZ-01 | toolchain | pass | sh -c "node_modules/.bin/tsc --version && node_modules/.bin/biome --version && node_modules/.bin/vitest --version && node_modules/.bin/turbo --version && pnpm --filter @platform/db run typecheck" |
<!-- eng:auto:end -->
