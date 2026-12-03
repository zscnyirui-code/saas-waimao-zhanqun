# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 63 |
| 就绪 | 25 |
| 进行中 | 1 |
| 外部阻塞 | 13 |
| 已通过 | 14 |
| 已完成 | 76 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000265 | 2026-12-03T09:05:48.598Z | manual |  | XR-ENG-16 要求修改（高2 中2）、XR-C1-VAR 通过；登记 FIX-ENG-16 |
| CP-000264 | 2026-12-03T09:01:47.080Z | manual |  | XR-ENG-19（高2 中2）、XR-ENG-18（中1）交叉评审均要求修改；登记 FIX-ENG-19、FIX-ENG-18、B-018 |
| CP-000263 | 2026-12-03T08:54:08.239Z | manual |  | XR-FIX-FRZ-06、XR-FIX-M-J5 要求修改，XR-FRZ-09 通过；登记 FIX-FRZ-06-B、FIX-M-J5-F、FU-FRZ-09-A、B-017（在最新 main 上重放） |
| CP-000260 | 2026-12-03T08:35:55.437Z | manual |  | 接续 PR #14：C1-VAR、DSN-BLK 通过（TR-000190..TR-000193、TR-000194），待 XR-C1-VAR |
| CP-000259 | 2026-12-03T08:21:02.111Z | manual |  | FIX-M-I6-C 通过（TR-000189），登记 XR-FIX-M-I6-C、FU-M-I6-PDF-NORMALIZE（在含 #34 的 main 上重放） |
| CP-000258 | 2026-12-03T08:16:02.860Z | manual |  | 合入最新 main（ENG-18/19）后重放三项裁定的工程记录，accept 82/82 |
| CP-000257 | 2026-12-03T08:00:31.946Z | manual |  | ENG-19 标为 passed（TR-000181） |
| CP-000256 | 2026-12-03T08:00:05.089Z | manual |  | ENG-19 领取即授权通过，登记 XR-ENG-19 |
| CP-000255 | 2026-12-03T07:35:55.461Z | manual | ENG-18 | ENG-18 跨分支领取锁通过（TR-000180），登记 XR-ENG-18 |
| CP-000254 | 2026-12-03T07:13:05.469Z | manual |  | ENG-16 测试服务器自动部署核对通过（TR-000179），登记 XR-ENG-16 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000201 | 2026-12-03T09:05:47.226Z | XR-C1-VAR | xr-c1var-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/C1-VAR-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c1-var-tests.json >/dev/null && pnpm --filter @platform/sitespec exec vitest run && pnpm --filter @platform/renderer exec vitest run && pnpm --filter @platform/editor-engine exec vitest run && pnpm --filter @platform/guards exec vitest run" --actor claude |
| TR-000200 | 2026-12-03T09:05:39.843Z | XR-ENG-16 | xr-eng16-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-16-cross-review.md && test -f .eng/evidence/TR-000179.log && bash -n infra/deploy/deploy.sh && bash -n infra/deploy/server-init.sh" --actor claude |
| TR-000199 | 2026-12-03T09:01:45.218Z | XR-ENG-19 | xr-eng19-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-19-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng19-tests.json >/dev/null && node --test tools/eng/tests/eng19-claimed-pr.test.mjs" --actor claude |
| TR-000198 | 2026-12-03T09:01:44.768Z | XR-ENG-18 | xr-eng18-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-18-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/ENG-18-tests.json >/dev/null && node --test tools/eng/tests/eng18-remote-claims.test.mjs" --actor claude |
| TR-000197 | 2026-12-03T08:54:05.273Z | XR-FRZ-09 | xr-frz09-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FRZ-09-cross-review.md && for f in .eng/test-locks/locks-frz09-*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && cd apps/admin && pnpm exec vitest run && cd ../www && pnpm exec vitest run && cd ../ops && pnpm exec vitest run && cd ../storefront-worker && pnpm exec vitest run && cd ../renderer && pnpm exec vitest run && cd ../../packages/i18n && pnpm exec vitest run" --actor claude |
| TR-000196 | 2026-12-03T08:53:53.481Z | XR-FIX-M-J5 | xr-fix-m-j5-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J5-cross-review.md && for f in ; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f >/dev/null \|\| exit 1; done && pnpm --filter @platform/oss-governance exec vitest run" --actor claude |
| TR-000195 | 2026-12-03T08:53:37.076Z | XR-FIX-FRZ-06 | xr-fix-frz06-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-FRZ-06-cross-review.md && for f in locks-frz06-full-contract-tests locks-fix-frz06-tests locks-fix-frz06-round2-tests; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f.json >/dev/null \|\| exit 1; done && pnpm --filter @platform/adapters exec vitest run && pnpm --filter @platform/orchestration exec vitest run && pnpm --filter @platform/storefront-worker exec vitest run" --actor claude |
| TR-000194 | 2026-12-03T08:35:53.493Z | DSN-BLK | figma-structure-check | pass |  |
| TR-000193 | 2026-12-03T08:35:53.345Z | C1-VAR | typecheck | pass | sh -c "pnpm --filter @platform/sitespec --filter @platform/renderer --filter @platform/editor-engine --filter @platform/guards run typecheck" |
| TR-000192 | 2026-12-03T08:35:47.745Z | C1-VAR | editor-engine+guards | pass | sh -c "pnpm --filter @platform/editor-engine run test && pnpm --filter @platform/guards run test" |
<!-- eng:auto:end -->
